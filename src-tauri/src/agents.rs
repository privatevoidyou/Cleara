use crate::model::{AgentInfo, ModelInfo, ProbeResult, Settings};
use futures_util::StreamExt;
use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const OLLAMA_URL: &str = "http://127.0.0.1:11434/v1";
pub const LMSTUDIO_URL: &str = "http://127.0.0.1:1234/v1";
pub const MAGPIE_DEFAULT_URL: &str = "http://127.0.0.1:3425/v1";
pub const CCSWITCH_DEFAULT_URL: &str = "http://127.0.0.1:15721/v1";
const MAX_PROBE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
pub enum ResolvedProvider {
    Http {
        id: &'static str,
        base_url: String,
        api_key: String,
    },
    AntigravityCli {
        bin: PathBuf,
        default_model: String,
    },
    CodexCli {
        bin: PathBuf,
        default_model: String,
    },
    ClaudeCli {
        bin: PathBuf,
    },
    OpenCodeCli {
        bin: PathBuf,
    },
    WorkBuddyCli {
        bin: PathBuf,
    },
    Offline {
        reason: String,
    },
}

impl fmt::Debug for ResolvedProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Http { id, base_url, api_key } => f
                .debug_struct("Http")
                .field("id", id)
                .field("base_url", base_url)
                .field("api_key", &if api_key.is_empty() { "" } else { "[REDACTED]" })
                .finish(),
            Self::AntigravityCli { bin, default_model } => f
                .debug_struct("AntigravityCli")
                .field("bin", bin)
                .field("default_model", default_model)
                .finish(),
            Self::CodexCli { bin, default_model } => f
                .debug_struct("CodexCli")
                .field("bin", bin)
                .field("default_model", default_model)
                .finish(),
            Self::ClaudeCli { bin } => f.debug_struct("ClaudeCli").field("bin", bin).finish(),
            Self::OpenCodeCli { bin } => f.debug_struct("OpenCodeCli").field("bin", bin).finish(),
            Self::WorkBuddyCli { bin } => f.debug_struct("WorkBuddyCli").field("bin", bin).finish(),
            Self::Offline { reason } => f.debug_struct("Offline").field("reason", reason).finish(),
        }
    }
}

static PROBE_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

fn probe_client() -> Result<&'static reqwest::Client, String> {
    PROBE_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))
        })
        .as_ref()
        .map_err(|e| e.clone())
}

fn is_safe_cli_path(p: &Path) -> bool {
    if !p.is_absolute() || !p.is_file() {
        return false;
    }
    if crate::util::has_reparse_ancestor_or_self(p) {
        return false;
    }
    let Some(s) = p.to_str() else {
        return false;
    };
    !s.is_empty() && !s.chars().any(|c| "&|<>^%!\"\r\n\0".contains(c))
}

/// 在 PATH 及常见 Windows 安装目录查找真正可执行的绝对路径 CLI（.exe 优先于 .cmd，拒绝相对路径与重解析点）
pub fn find_cli_binary(name: &str) -> Option<PathBuf> {
    let mut dirs_to_check: Vec<PathBuf> = Vec::new();
    if let Some(path_os) = std::env::var_os("PATH") {
        for d in std::env::split_paths(&path_os) {
            if d.is_absolute() {
                dirs_to_check.push(d);
            }
        }
    }
    if let Some(roaming) = dirs::config_dir() {
        dirs_to_check.push(roaming.join("npm"));
    }
    if let Some(home) = dirs::home_dir() {
        dirs_to_check.push(home.join(".local").join("bin"));
        dirs_to_check.push(home.join(format!(".{name}")).join("local"));
        dirs_to_check.push(home.join(".volta").join("bin"));
        dirs_to_check.push(home.join("scoop").join("shims"));
    }
    if let Some(local) = dirs::data_local_dir() {
        dirs_to_check.push(local.join("Programs").join(name));
        dirs_to_check.push(local.join("pnpm"));
    }

    let exts = if cfg!(windows) {
        [".exe", ".cmd"]
    } else {
        ["", ""]
    };
    for ext in exts {
        let fname = format!("{name}{ext}");
        for dir in &dirs_to_check {
            if !dir.is_absolute() {
                continue;
            }
            let cand = dir.join(&fname);
            if is_safe_cli_path(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

fn normalize_effort_token(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" => Some("none"),
        "minimal" => Some("minimal"),
        "low" => Some("low"),
        "medium" | "med" => Some("medium"),
        "high" => Some("high"),
        "xhigh" | "extra_high" | "extra-high" => Some("xhigh"),
        "max" => Some("max"),
        "ultra" => Some("ultra"),
        "persistent" => Some("persistent"),
        _ => None,
    }
}

fn effort_rank(lv: &str) -> usize {
    match lv {
        "none" => 0,
        "minimal" => 1,
        "low" => 2,
        "medium" => 3,
        "high" => 4,
        "xhigh" => 5,
        "max" => 6,
        "ultra" => 7,
        "persistent" => 8,
        _ => 99,
    }
}

fn sort_and_dedup_efforts(levels: &mut Vec<String>) {
    let mut out: Vec<String> = Vec::new();
    for lv in levels.drain(..) {
        if let Some(norm) = normalize_effort_token(&lv) {
            let s = norm.to_string();
            if !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out.sort_by_key(|s| effort_rank(s));
    *levels = out;
}

fn parse_models(v: &serde_json::Value) -> Vec<ModelInfo> {
    let mut out = Vec::new();
    let Some(arr) = v.get("data").and_then(|d| d.as_array()) else {
        return out;
    };
    for m in arr.iter().take(300) {
        let Some(id) = m.get("id").and_then(|s| s.as_str()) else {
            continue;
        };
        let label = m
            .get("magpie_label")
            .or_else(|| m.get("display_name"))
            .and_then(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(id)
            .to_string();
        let tools = m
            .get("supported_parameters")
            .and_then(|p| p.as_array())
            .map(|a| a.iter().any(|x| x.as_str() == Some("tools")))
            .unwrap_or_else(|| m.get("tool_call").and_then(|b| b.as_bool()).unwrap_or(false));
        let context = m
            .get("context_length")
            .or_else(|| m.get("context_window"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);

        let reasoning = m
            .get("reasoning")
            .and_then(|b| b.as_bool())
            .unwrap_or(false);

        let mut levels: Vec<String> = m
            .get("reasoning_levels")
            .and_then(|a| a.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        if levels.is_empty() {
            levels = m
                .get("supported_reasoning_levels")
                .and_then(|a| a.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| {
                            x.as_str()
                                .or_else(|| x.get("effort").and_then(|e| e.as_str()))
                                .map(|s| s.to_string())
                        })
                        .collect()
                })
                .unwrap_or_default();
        }
        sort_and_dedup_efforts(&mut levels);
        let default_reasoning_level = m
            .get("default_reasoning_level")
            .and_then(|s| s.as_str())
            .and_then(normalize_effort_token)
            .unwrap_or("")
            .to_string();

        out.push(ModelInfo {
            id: id.to_string(),
            label,
            tools,
            context,
            reasoning: reasoning || !levels.is_empty(),
            reasoning_levels: levels,
            default_reasoning_level,
        });
    }
    out
}

async fn read_body_capped(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut raw = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("读取响应中断：{e}"))?;
        if raw.len().saturating_add(bytes.len()) > max_bytes {
            return Err("端点响应体积超出安全上限，已中止读取".into());
        }
        raw.extend_from_slice(&bytes);
    }
    Ok(raw)
}

/// 探测一个 OpenAI 兼容端点，返回模型列表（非本机回环强制 HTTPS，且响应体限 2 MB）
pub async fn probe(base_url: &str, api_key: &str) -> ProbeResult {
    if let Err(err) = crate::util::validate_endpoint_url(base_url) {
        return ProbeResult {
            ok: false,
            status: 0,
            models: vec![],
            error: err,
        };
    }
    let client = match probe_client() {
        Ok(c) => c,
        Err(e) => {
            return ProbeResult {
                ok: false,
                status: 0,
                models: vec![],
                error: e,
            };
        }
    };
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let mut req = client.get(&url);
    if !api_key.trim().is_empty() {
        req = req.bearer_auth(api_key.trim());
    }
    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let is_ok = resp.status().is_success();
            let raw = match read_body_capped(resp, MAX_PROBE_BYTES).await {
                Ok(b) => b,
                Err(e) => {
                    return ProbeResult {
                        ok: false,
                        status,
                        models: vec![],
                        error: e,
                    };
                }
            };
            if !is_ok {
                let txt = String::from_utf8_lossy(&raw);
                // 火山方舟（豆包）等部分云服务商不开放 GET /models（返回 404），友好提示用户直接填接入点 ID / 模型名
                let low_url = base_url.to_ascii_lowercase();
                if status == 404 && (low_url.contains("volces.com") || low_url.contains("ark.")) {
                    return ProbeResult {
                        ok: true,
                        status,
                        models: vec![],
                        error: "火山方舟支持直接调用：请在「默认模型」填入你的推理接入点 ID（ep-...）或模型名后保存即可使用。".into(),
                    };
                }
                return ProbeResult {
                    ok: false,
                    status,
                    models: vec![],
                    error: format!("HTTP {} · {}", status, txt.chars().take(160).collect::<String>()),
                };
            }
            match serde_json::from_slice::<serde_json::Value>(&raw) {
                Ok(v) => ProbeResult {
                    ok: true,
                    status,
                    models: parse_models(&v),
                    error: String::new(),
                },
                Err(e) => ProbeResult {
                    ok: false,
                    status,
                    models: vec![],
                    error: format!("响应不是合法的模型列表：{}", e),
                },
            }
        }
        Err(e) => ProbeResult {
            ok: false,
            status: 0,
            models: vec![],
            error: format!("连接失败：{}", e),
        },
    }
}

/// 严格读取顶层 TOML 键值（仅匹配精确键名，忽略 [section] 内部与行尾 # 注释）
fn read_top_level_toml_kv(content: &str, target_key: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            break;
        }
        let Some((k, rest)) = trimmed.split_once('=') else {
            continue;
        };
        if k.trim() != target_key {
            continue;
        }
        let mut val = rest.trim();
        if let Some(stripped) = val.strip_prefix('"') {
            if let Some(end) = stripped.find('"') {
                return Some(stripped[..end].trim().to_string());
            }
        } else if let Some(stripped) = val.strip_prefix('\'') {
            if let Some(end) = stripped.find('\'') {
                return Some(stripped[..end].trim().to_string());
            }
        } else {
            if let Some(hash) = val.find('#') {
                val = &val[..hash];
            }
            let v = val.trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

pub fn codex_configured_prefs() -> (String, String) {
    let cfg = dirs::home_dir()
        .unwrap_or_default()
        .join(".codex")
        .join("config.toml");
    if crate::util::has_reparse_ancestor_or_self(&cfg) {
        return (String::new(), String::new());
    }
    let Ok(md) = std::fs::symlink_metadata(&cfg) else {
        return (String::new(), String::new());
    };
    if !md.file_type().is_file() || md.len() > 256 * 1024 {
        return (String::new(), String::new());
    }
    let Ok(s) = std::fs::read_to_string(&cfg) else {
        return (String::new(), String::new());
    };
    let model = read_top_level_toml_kv(&s, "model").unwrap_or_default();
    let effort = read_top_level_toml_kv(&s, "model_reasoning_effort")
        .and_then(|e| normalize_effort_token(&e).map(|x| x.to_string()))
        .unwrap_or_default();
    (model, effort)
}

fn codex_configured_model() -> String {
    codex_configured_prefs().0
}

fn read_json_file_capped(path: &Path, max_bytes: u64) -> Option<serde_json::Value> {
    if crate::util::has_reparse_ancestor_or_self(path) {
        return None;
    }
    let md = std::fs::symlink_metadata(path).ok()?;
    if !md.file_type().is_file() || md.len() > max_bytes {
        return None;
    }
    let s = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()
}

fn bare_model_slug(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.rsplit('/').next().unwrap_or(trimmed)
}

fn parse_codex_models_cache(v: &serde_json::Value, configured_model: &str) -> Vec<ModelInfo> {
    let Some(arr) = v
        .get("models")
        .or_else(|| v.get("data"))
        .and_then(|a| a.as_array())
    else {
        return vec![];
    };
    let mut out: Vec<ModelInfo> = Vec::new();
    let cfg_trimmed = configured_model.trim();
    let cfg_low = cfg_trimmed.to_ascii_lowercase();
    let cfg_bare = bare_model_slug(&cfg_low);
    for m in arr.iter().take(200) {
        let Some(id) = m
            .get("slug")
            .or_else(|| m.get("id"))
            .and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let visibility = m
            .get("visibility")
            .and_then(|s| s.as_str())
            .unwrap_or("list");
        let id_low = id.to_ascii_lowercase();
        let id_bare = bare_model_slug(&id_low);
        let is_configured = !cfg_low.is_empty() && (id_low == cfg_low || id_bare == cfg_bare);
        if visibility.eq_ignore_ascii_case("hide") && !is_configured {
            continue;
        }
        let label = m
            .get("display_name")
            .and_then(|s| s.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(id)
            .to_string();
        let context = m
            .get("context_window")
            .or_else(|| m.get("context_length"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        let mut levels: Vec<String> = m
            .get("supported_reasoning_levels")
            .or_else(|| m.get("reasoning_levels"))
            .and_then(|a| a.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| {
                        x.as_str()
                            .or_else(|| x.get("effort").and_then(|e| e.as_str()))
                            .map(|s| s.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        sort_and_dedup_efforts(&mut levels);
        let default_reasoning_level = m
            .get("default_reasoning_level")
            .and_then(|s| s.as_str())
            .and_then(normalize_effort_token)
            .unwrap_or("")
            .to_string();
        let item = ModelInfo {
            id: if is_configured && !cfg_trimmed.is_empty() {
                cfg_trimmed.to_string()
            } else {
                id.to_string()
            },
            label,
            tools: true,
            context,
            reasoning: !levels.is_empty(),
            reasoning_levels: levels,
            default_reasoning_level,
        };
        if is_configured {
            out.insert(0, item);
        } else {
            out.push(item);
        }
    }
    if !cfg_low.is_empty()
        && !out.iter().any(|m| {
            let ml = m.id.to_ascii_lowercase();
            ml == cfg_low || bare_model_slug(&ml) == cfg_bare
        })
    {
        out.insert(
            0,
            ModelInfo {
                id: configured_model.trim().to_string(),
                label: configured_model.trim().to_string(),
                tools: true,
                context: 0,
                reasoning: true,
                reasoning_levels: vec![
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                    "xhigh".into(),
                ],
                default_reasoning_level: "medium".into(),
            },
        );
    }
    out
}

fn codex_local_catalog(configured_model: &str) -> Vec<ModelInfo> {
    let cache_path = dirs::home_dir()
        .unwrap_or_default()
        .join(".codex")
        .join("models_cache.json");
    if let Some(v) = read_json_file_capped(&cache_path, 4 * 1024 * 1024) {
        let parsed = parse_codex_models_cache(&v, configured_model);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    if !configured_model.trim().is_empty() {
        return vec![ModelInfo {
            id: configured_model.trim().to_string(),
            label: configured_model.trim().to_string(),
            tools: true,
            context: 0,
            reasoning: true,
            reasoning_levels: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
            default_reasoning_level: "medium".into(),
        }];
    }
    vec![]
}

#[derive(Clone, Default)]
pub struct AgyCatalog {
    pub models: Vec<ModelInfo>,
    /// (family_id_lower, effort_lower) -> exact agy variant model id (e.g. ("gemini-4-neon", "xhigh") -> "gemini-4-neon-xhigh")
    pub variants: HashMap<(String, String), String>,
    /// family_id_lower -> default agy variant model id (e.g. "gemini-4-neon" -> "gemini-4-neon-high")
    pub default_variants: HashMap<String, String>,
    /// raw_variant_id_lower -> family_id (e.g. "gemini-4-neon-high" -> "gemini-4-neon")
    pub variant_to_family: HashMap<String, String>,
}

static AGY_CATALOG_CACHE: OnceLock<Mutex<Option<(Instant, AgyCatalog)>>> = OnceLock::new();

fn split_agy_effort_variant(raw_id: &str, raw_label: &str) -> Option<(String, String, &'static str)> {
    let dash = raw_id.rfind('-')?;
    let suffix = &raw_id[dash + 1..];
    let eff = normalize_effort_token(suffix)?;
    let family_id = raw_id[..dash].trim();
    if family_id.is_empty() {
        return None;
    }
    // 校验展示名结尾是否带有对应档位括号（如 "Gemini Neon (High)"），避免把 Orchestrator (Neon) 误拆
    let trimmed_lbl = raw_label.trim();
    let family_label = if let Some(lp) = trimmed_lbl.rfind('(') {
        let inside = trimmed_lbl[lp + 1..].trim_end_matches(')').trim();
        if normalize_effort_token(inside) == Some(eff) {
            trimmed_lbl[..lp].trim()
        } else {
            return None;
        }
    } else {
        trimmed_lbl
    };
    if family_label.is_empty() {
        return None;
    }
    Some((family_id.to_string(), family_label.to_string(), eff))
}

/// 解析 `agy models` 输出（每行 `model_id\tDisplay Name`），自动聚合各模型族并精确提取每模型支持的推理档位
pub fn parse_agy_models_output(stdout: &str) -> AgyCatalog {
    struct FamilyAcc {
        id: String,
        label: String,
        raw_efforts: Vec<(String, String)>, // (effort, exact_variant_id)
    }

    let mut order: Vec<String> = Vec::new();
    let mut families: HashMap<String, FamilyAcc> = HashMap::new();
    let mut standalone: HashMap<String, ModelInfo> = HashMap::new();
    let mut variants: HashMap<(String, String), String> = HashMap::new();
    let mut variant_to_family: HashMap<String, String> = HashMap::new();

    for line in stdout.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.starts_with("Fetching ")
            || t.starts_with("Usage")
            || t.starts_with("Error")
        {
            continue;
        }
        let (raw_id, raw_label) = if let Some((a, b)) = t.split_once('\t') {
            (a.trim(), b.trim())
        } else {
            let mut it = t.splitn(2, char::is_whitespace);
            let a = it.next().unwrap_or("").trim();
            let b = it.next().unwrap_or(a).trim();
            (a, b)
        };
        if raw_id.is_empty()
            || raw_id.len() > 128
            || !raw_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':'))
        {
            continue;
        }

        if let Some((fam_id, fam_label, eff)) = split_agy_effort_variant(raw_id, raw_label) {
            let key = fam_id.to_ascii_lowercase();
            if !families.contains_key(&key) {
                order.push(format!("fam:{key}"));
                families.insert(
                    key.clone(),
                    FamilyAcc {
                        id: fam_id.clone(),
                        label: fam_label,
                        raw_efforts: Vec::new(),
                    },
                );
            }
            let acc = families.get_mut(&key).unwrap();
            if !acc.raw_efforts.iter().any(|(e, _)| e == eff) {
                acc.raw_efforts.push((eff.to_string(), raw_id.to_string()));
            }
            variants.insert((key.clone(), eff.to_string()), raw_id.to_string());
            variant_to_family.insert(raw_id.to_ascii_lowercase(), fam_id);
        } else {
            let key = raw_id.to_ascii_lowercase();
            if !standalone.contains_key(&key) {
                order.push(format!("one:{key}"));
                standalone.insert(
                    key,
                    ModelInfo {
                        id: raw_id.to_string(),
                        label: if raw_label.is_empty() {
                            raw_id.to_string()
                        } else {
                            raw_label.to_string()
                        },
                        tools: true,
                        context: 0,
                        reasoning: false,
                        reasoning_levels: vec![],
                        default_reasoning_level: String::new(),
                    },
                );
            }
        }
    }

    let mut models: Vec<ModelInfo> = Vec::new();
    let mut default_variants: HashMap<String, String> = HashMap::new();
    for tag in order {
        if let Some(key) = tag.strip_prefix("fam:") {
            if let Some(acc) = families.remove(key) {
                let first_eff = acc
                    .raw_efforts
                    .first()
                    .map(|(e, _)| e.clone())
                    .unwrap_or_default();
                let mut levels: Vec<String> = acc.raw_efforts.iter().map(|(e, _)| e.clone()).collect();
                let is_strictly_asc_from_low = first_eff == "low"
                    && levels.len() >= 2
                    && levels.windows(2).all(|w| effort_rank(&w[0]) < effort_rank(&w[1]));
                sort_and_dedup_efforts(&mut levels);
                let default_eff = if is_strictly_asc_from_low && levels.iter().any(|l| l == "high") {
                    "high".to_string()
                } else if !first_eff.is_empty() {
                    first_eff
                } else {
                    levels.last().cloned().unwrap_or_default()
                };
                if let Some(def_var) = variants.get(&(key.to_string(), default_eff.clone())) {
                    default_variants.insert(key.to_string(), def_var.clone());
                } else if let Some((_, v)) = acc.raw_efforts.first() {
                    default_variants.insert(key.to_string(), v.clone());
                }
                models.push(ModelInfo {
                    id: acc.id,
                    label: acc.label,
                    tools: true,
                    context: 0,
                    reasoning: !levels.is_empty(),
                    reasoning_levels: levels,
                    default_reasoning_level: default_eff,
                });
            }
        } else if let Some(key) = tag.strip_prefix("one:") {
            if let Some(m) = standalone.remove(key) {
                models.push(m);
            }
        }
    }

    AgyCatalog {
        models,
        variants,
        default_variants,
        variant_to_family,
    }
}

fn run_cli_capture_timeout(bin: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    use std::io::Read;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    if !is_safe_cli_path(bin) {
        return None;
    }
    let work_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
    let mut child = Command::new(bin)
        .args(args)
        .current_dir(&work_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .ok()?;
    let job = crate::chat::KillOnCloseJob::create_and_assign(child.as_raw_handle() as *mut std::ffi::c_void);
    let out_handle = child.stdout.take().map(|mut r| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 4096];
            while let Ok(n) = r.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if buf.len() + n > 256 * 1024 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    if let Some(ref j) = job {
                        j.terminate_all();
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => {
                if let Some(ref j) = job {
                    j.terminate_all();
                }
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    }?;
    if let Some(ref j) = job {
        j.terminate_all();
    }

    let raw = out_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if !status.success() && raw.is_empty() {
        return None;
    }
    Some(crate::util::decode_windows_bytes(&raw))
}

pub fn get_agy_catalog(bin: &Path, force_refresh: bool) -> AgyCatalog {
    let cache = AGY_CATALOG_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((at, ref cat)) = *guard {
                if at.elapsed() < Duration::from_secs(300) && !cat.models.is_empty() {
                    return cat.clone();
                }
            }
        }
    }
    // 实测 agy models 冷启动常在 7~9 秒，给足 16 秒上限避免频繁超时回落到旧预设
    if let Some(stdout) = run_cli_capture_timeout(bin, &["models"], Duration::from_secs(16)) {
        let parsed = parse_agy_models_output(&stdout);
        if !parsed.models.is_empty() {
            if let Ok(mut guard) = cache.lock() {
                *guard = Some((Instant::now(), parsed.clone()));
            }
            return parsed;
        }
    }
    if let Ok(guard) = cache.lock() {
        if let Some((_, ref cat)) = *guard {
            return cat.clone();
        }
    }
    AgyCatalog::default()
}

/// 将用户选择的模型族 + 推理强度精确映射为 `agy` 实际可接受的模型 ID 与安全档位（自动夹紧不支持的档位）
pub fn resolve_agy_model_for_run(
    bin: &Path,
    preferred_model: &str,
    preferred_effort: &str,
) -> (String, String) {
    let raw_m = preferred_model.trim();
    let norm_e = normalize_effort_token(preferred_effort).unwrap_or("");
    if raw_m.is_empty() && norm_e.is_empty() {
        return (String::new(), String::new());
    }
    let cat = get_agy_catalog(bin, false);
    if cat.models.is_empty() {
        return (raw_m.to_string(), norm_e.to_string());
    }
    let effective_m = if raw_m.is_empty() {
        let cfg_m = antigravity_configured_model();
        if !cfg_m.is_empty() {
            cfg_m
        } else {
            cat.models.first().map(|m| m.id.clone()).unwrap_or_default()
        }
    } else {
        raw_m.to_string()
    };
    let low_m = effective_m.to_ascii_lowercase();
    let fam_key = if let Some(fam) = cat.variant_to_family.get(&low_m) {
        fam.to_ascii_lowercase()
    } else if cat.models.iter().any(|m| m.id.eq_ignore_ascii_case(&low_m)) {
        low_m.clone()
    } else {
        return (raw_m.to_string(), norm_e.to_string());
    };

    let fam_info = cat.models.iter().find(|m| m.id.eq_ignore_ascii_case(&fam_key));
    let Some(fam) = fam_info else {
        return (raw_m.to_string(), norm_e.to_string());
    };
    if fam.reasoning_levels.is_empty() {
        return (
            if raw_m.is_empty() { String::new() } else { fam.id.clone() },
            String::new(),
        );
    }
    if norm_e.is_empty() {
        if cat.variant_to_family.contains_key(&low_m) {
            return (raw_m.to_string(), String::new());
        }
        let def = cat
            .default_variants
            .get(&fam_key)
            .cloned()
            .unwrap_or_else(|| fam.id.clone());
        return (def, String::new());
    }
    if let Some(exact) = cat.variants.get(&(fam_key.clone(), norm_e.to_string())) {
        return (exact.clone(), norm_e.to_string());
    }
    // 所选强度超出该模型支持档位时，自动夹紧到最接近的合法档位
    let target_rank = effort_rank(norm_e);
    let best_eff = fam
        .reasoning_levels
        .iter()
        .min_by_key(|lv| effort_rank(lv).abs_diff(target_rank))
        .cloned()
        .unwrap_or_default();
    let best_id = cat
        .variants
        .get(&(fam_key, best_eff.clone()))
        .cloned()
        .unwrap_or_else(|| fam.id.clone());
    (best_id, best_eff)
}

/// 识别仅属于 Antigravity CLI 内部命名体系的模型 ID，防止 `auto` 切换通道后串模型报错
fn is_agy_exclusive_model_id(low: &str) -> bool {
    let bare = bare_model_slug(low);
    bare.starts_with("gemini-4-neon")
        || bare.starts_with("gemini-4-carbon")
        || bare.starts_with("gemini-helium")
        || bare.starts_with("gemini-4-hydrogen")
        || bare.starts_with("gemini-pro-orchestrator")
        || (bare.starts_with("claude-")
            && (bare.ends_with("-low")
                || bare.ends_with("-medium")
                || bare.ends_with("-high")
                || bare.ends_with("-xhigh")))
}

/// 识别明显的国内云端模型 ID（在 `auto` 切到本机 CLI 时自动忽略，避免直接报 model not found）
fn is_cloud_only_model_id(low: &str) -> bool {
    let bare = bare_model_slug(low);
    bare.starts_with("doubao-")
        || bare.starts_with("ep-")
        || bare.starts_with("deepseek-")
        || bare.starts_with("glm-")
        || bare.starts_with("qwen-")
        || bare.starts_with("qwen2")
        || bare.starts_with("qwen3")
        || bare.starts_with("moonshot-")
        || bare.starts_with("minimax-")
}

/// 在 `auto` 自动接管模式下校验旧存 `st.model` 是否属于当前通道，避免跨通道切源时串模型报错
pub fn is_model_compatible_in_auto(provider_id: &str, raw_model: &str) -> bool {
    let trimmed = raw_model.trim();
    if trimmed.is_empty() {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    match provider_id {
        "antigravity" => !is_cloud_only_model_id(&low) && !low.starts_with("gpt-") && !low.starts_with("openai/") && !low.ends_with("[1m]"),
        "codex" => !is_agy_exclusive_model_id(&low) && !is_cloud_only_model_id(&low) && !low.ends_with("[1m]"),
        "claude" => !is_agy_exclusive_model_id(&low) && !is_cloud_only_model_id(&low),
        "opencode" => !is_agy_exclusive_model_id(&low) && !low.ends_with("[1m]"),
        "magpie" | "ccswitch" => !low.ends_with("[1m]"),
        _ => !is_agy_exclusive_model_id(&low) && !low.ends_with("[1m]"),
    }
}

fn parse_claude_settings_catalog(v: &serde_json::Value) -> (String, String, Vec<ModelInfo>) {
    let default_model = v
        .get("model")
        .and_then(|s| s.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let global_effort = v
        .get("effortLevel")
        .and_then(|s| s.as_str())
        .and_then(normalize_effort_token)
        .unwrap_or("")
        .to_string();

    let model_settings = v.get("modelSettings").and_then(|o| o.as_object());
    let lookup_setting = |model_id: &str| -> (String, u64) {
        let Some(ms) = model_settings else {
            return (String::new(), 0);
        };
        let low = model_id.to_ascii_lowercase();
        let bare = low
            .split('[')
            .next()
            .unwrap_or(&low)
            .rsplit('/')
            .next()
            .unwrap_or(&low);
        let entry = ms.get(model_id).or_else(|| {
            ms.iter()
                .find(|(k, _)| {
                    let kl = k.to_ascii_lowercase();
                    kl == low || kl == bare || low.ends_with(&kl)
                })
                .map(|(_, val)| val)
        });
        let Some(obj) = entry.and_then(|x| x.as_object()) else {
            return (String::new(), 0);
        };
        let eff = obj
            .get("effortLevel")
            .and_then(|s| s.as_str())
            .and_then(normalize_effort_token)
            .unwrap_or("")
            .to_string();
        let ctx = obj
            .get("autoCompactWindow")
            .or_else(|| obj.get("contextWindow"))
            .and_then(|n| n.as_u64())
            .unwrap_or(0);
        (eff, ctx)
    };

    let build_item = |id: &str, label: &str| -> ModelInfo {
        let (eff_cfg, ctx_cfg) = lookup_setting(id);
        let ctx = if ctx_cfg > 0 {
            ctx_cfg
        } else if id.to_ascii_lowercase().contains("[1m]") {
            1_000_000
        } else {
            0
        };
        let eff = if !eff_cfg.is_empty() {
            eff_cfg
        } else {
            global_effort.clone()
        };
        let low = id.to_ascii_lowercase();
        let supports_reasoning = !eff.is_empty()
            || low.contains("opus")
            || low.contains("sonnet")
            || low.contains("gpt-5")
            || low.contains("gpt-6")
            || low.contains("o3");
        let mut levels: Vec<String> = if supports_reasoning {
            if low.contains("opus") || low.contains("gpt-5") || low.contains("gpt-6") || low.contains("o3") {
                vec!["low".into(), "medium".into(), "high".into(), "max".into()]
            } else {
                vec!["low".into(), "medium".into(), "high".into()]
            }
        } else {
            vec![]
        };
        if !eff.is_empty() && !levels.contains(&eff) {
            levels.push(eff.clone());
        }
        sort_and_dedup_efforts(&mut levels);
        ModelInfo {
            id: id.to_string(),
            label: if label.trim().is_empty() {
                id.to_string()
            } else {
                label.trim().to_string()
            },
            tools: true,
            context: ctx,
            reasoning: !levels.is_empty(),
            reasoning_levels: levels,
            default_reasoning_level: eff,
        }
    };

    let mut out: Vec<ModelInfo> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    if let Some(opts) = v
        .get("modelPicker")
        .and_then(|p| p.get("options"))
        .and_then(|a| a.as_array())
    {
        for opt in opts.iter().take(60) {
            let Some(id) = opt
                .get("model")
                .or_else(|| opt.get("id"))
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let key = id.to_ascii_lowercase();
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            let lbl = opt.get("label").and_then(|s| s.as_str()).unwrap_or(id);
            out.push(build_item(id, lbl));
        }
    }
    if !default_model.is_empty() {
        let def_key = default_model.to_ascii_lowercase();
        if let Some(pos) = out.iter().position(|m| m.id.eq_ignore_ascii_case(&def_key)) {
            let item = out.remove(pos);
            out.insert(0, item);
        } else {
            out.insert(0, build_item(&default_model, &default_model));
        }
    }
    let eff = out
        .first()
        .map(|m| m.default_reasoning_level.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or(global_effort);
    (default_model, eff, out)
}

fn claude_local_catalog() -> (String, String, Vec<ModelInfo>) {
    let cfg = dirs::home_dir()
        .unwrap_or_default()
        .join(".claude")
        .join("settings.json");
    let Some(v) = read_json_file_capped(&cfg, 512 * 1024) else {
        return (String::new(), String::new(), vec![]);
    };
    parse_claude_settings_catalog(&v)
}

fn opencode_local_catalog() -> (String, Vec<ModelInfo>) {
    let home = dirs::home_dir().unwrap_or_default();
    let cands = [
        home.join(".config").join("opencode").join("opencode.json"),
        home.join(".opencode").join("opencode.json"),
    ];
    let mut default_model = String::new();
    let mut out: Vec<ModelInfo> = Vec::new();
    for p in cands {
        let Some(v) = read_json_file_capped(&p, 256 * 1024) else {
            continue;
        };
        if default_model.is_empty() {
            if let Some(m) = v.get("model").and_then(|s| s.as_str()).map(str::trim) {
                if !m.is_empty() {
                    default_model = m.to_string();
                }
            }
        }
        if let Some(providers) = v.get("provider").and_then(|o| o.as_object()) {
            for (prov_id, prov_val) in providers {
                if let Some(models) = prov_val.get("models").and_then(|o| o.as_object()) {
                    for (mid, mval) in models {
                        let full_id = if mid.contains('/') {
                            mid.clone()
                        } else {
                            format!("{prov_id}/{mid}")
                        };
                        if out.iter().any(|x| x.id.eq_ignore_ascii_case(&full_id)) {
                            continue;
                        }
                        let lbl = mval
                            .get("name")
                            .and_then(|s| s.as_str())
                            .unwrap_or(&full_id)
                            .to_string();
                        out.push(ModelInfo {
                            id: full_id,
                            label: lbl,
                            tools: true,
                            context: 0,
                            reasoning: false,
                            reasoning_levels: vec![],
                            default_reasoning_level: String::new(),
                        });
                    }
                }
            }
        }
    }
    if !default_model.is_empty() && !out.iter().any(|x| x.id.eq_ignore_ascii_case(&default_model)) {
        out.insert(
            0,
            ModelInfo {
                id: default_model.clone(),
                label: default_model.clone(),
                tools: true,
                context: 0,
                reasoning: false,
                reasoning_levels: vec![],
                default_reasoning_level: String::new(),
            },
        );
    }
    (default_model, out)
}

pub fn find_workbuddy_cli() -> Option<PathBuf> {
    find_cli_binary("codebuddy")
        .or_else(|| find_cli_binary("cbc"))
        .or_else(|| find_cli_binary("workbuddy"))
}

pub fn find_antigravity_cli() -> Option<PathBuf> {
    if let Some(p) = find_cli_binary("agy") {
        return Some(p);
    }
    if let Some(local) = dirs::data_local_dir() {
        for cand in [
            local.join("agy").join("bin").join("agy.exe"),
            local.join("Programs").join("agy").join("bin").join("agy.exe"),
        ] {
            if is_safe_cli_path(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

pub fn find_opencode_cli() -> Option<PathBuf> {
    if let Some(p) = find_cli_binary("opencode") {
        return Some(p);
    }
    if let Some(home) = dirs::home_dir() {
        for cand in [
            home.join("bin").join("opencode.exe"),
            home.join(".opencode").join("bin").join("opencode.exe"),
        ] {
            if is_safe_cli_path(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

fn read_small_json_file(path: &Path) -> Option<serde_json::Value> {
    if crate::util::has_reparse_ancestor_or_self(path) {
        return None;
    }
    let md = std::fs::symlink_metadata(path).ok()?;
    if !md.file_type().is_file() || md.len() > 256 * 1024 {
        return None;
    }
    let s = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&s).ok()
}

fn antigravity_configured_model() -> String {
    let cfg = dirs::home_dir()
        .unwrap_or_default()
        .join(".gemini")
        .join("antigravity-cli")
        .join("settings.json");
    read_small_json_file(&cfg)
        .and_then(|v| {
            v.get("model")
                .and_then(|m| m.as_str())
                .map(|s| s.trim().to_string())
        })
        .unwrap_or_default()
}

fn parse_json_port(v: &serde_json::Value) -> Option<u16> {
    v.get("port")
        .or_else(|| v.get("gateway").and_then(|g| g.get("port")))
        .or_else(|| v.get("proxy").and_then(|g| g.get("port")))
        .and_then(|p| p.as_u64())
        .and_then(|p| u16::try_from(p).ok())
        .filter(|&p| p > 0)
}

/// 读取本机 Magpie 配置的监听端口（只读非敏感 port 字段），默认 3425
pub fn magpie_default_url() -> String {
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        cands.push(home.join(".config").join("magpie").join("settings.json"));
    }
    if let Some(roaming) = dirs::config_dir() {
        cands.push(roaming.join("magpie").join("settings.json"));
    }
    for cfg in cands {
        if let Some(port) = read_small_json_file(&cfg).and_then(|v| parse_json_port(&v)) {
            return format!("http://127.0.0.1:{port}/v1");
        }
    }
    MAGPIE_DEFAULT_URL.to_string()
}

/// 读取本机 CC Switch 本地代理默认端口（默认 15721）
pub fn ccswitch_default_url() -> String {
    if let Some(home) = dirs::home_dir() {
        let cfg = home.join(".cc-switch").join("settings.json");
        if let Some(port) = read_small_json_file(&cfg).and_then(|v| parse_json_port(&v)) {
            return format!("http://127.0.0.1:{port}/v1");
        }
    }
    CCSWITCH_DEFAULT_URL.to_string()
}

async fn loopback_health_alive(base_url: &str) -> bool {
    let trimmed = base_url.trim().trim_end_matches('/');
    let origin = trimmed.strip_suffix("/v1").unwrap_or(trimmed);
    if !origin.starts_with("http://127.0.0.1:") && !origin.starts_with("http://localhost:") {
        return false;
    }
    let Ok(client) = probe_client() else {
        return false;
    };
    let health_url = format!("{origin}/health");
    match client.get(&health_url).send().await {
        Ok(resp) => resp.status().as_u16() < 500,
        Err(_) => false,
    }
}

/// 探测本机网关（Magpie / CC Switch）：返回 (ProbeResult, 是否监听存活, 是否需要令牌)
async fn probe_local_gateway(
    base_url: &str,
    default_key: &str,
    check_health: bool,
) -> (ProbeResult, bool, bool) {
    let r = probe(base_url, default_key).await;
    if r.ok {
        return (r, true, false);
    }
    if r.status == 401 || r.status == 403 {
        return (r, true, true);
    }
    if check_health && loopback_health_alive(base_url).await {
        return (r, true, false);
    }
    (r, false, false)
}

/// 按当前设置解析实际调用的 AI 后端；
/// auto 顺位：Antigravity CLI → Codex CLI → Claude Code → OpenCode → WorkBuddy → Magpie → CC Switch → Ollama → LM Studio → 已配云模型
pub async fn resolve_provider(st: &Settings) -> Result<ResolvedProvider, String> {
    match st.mode.as_str() {
        "offline" => Ok(ResolvedProvider::Offline {
            reason: "当前已关闭 AI 助手。扫描、深度清理、软件卸载与内存加速仍可正常使用，随时可在「设置 → AI 助手」重新开启。".into(),
        }),
        "antigravity" => {
            let res = tokio::task::spawn_blocking(|| {
                find_antigravity_cli().map(|bin| (bin, antigravity_configured_model()))
            })
            .await
            .map_err(|e| e.to_string())?;
            match res {
                Some((bin, default_model)) => Ok(ResolvedProvider::AntigravityCli { bin, default_model }),
                None => Err("未检测到可执行的 Antigravity CLI（agy），请先安装并登录 agy，或通过 Magpie 网关 / 下方云模型接入。".into()),
            }
        }
        "opencode" => {
            let res = tokio::task::spawn_blocking(find_opencode_cli)
                .await
                .map_err(|e| e.to_string())?;
            match res {
                Some(bin) => Ok(ResolvedProvider::OpenCodeCli { bin }),
                None => Err("未检测到可执行的 OpenCode CLI（opencode），请先安装并配置模型后重试，或切换其他 AI 来源。".into()),
            }
        }
        "magpie" => {
            let url = if st.base_url.trim().is_empty() {
                tokio::task::spawn_blocking(magpie_default_url)
                    .await
                    .unwrap_or_else(|_| MAGPIE_DEFAULT_URL.to_string())
            } else {
                st.base_url.trim().to_string()
            };
            crate::util::validate_endpoint_url(&url)?;
            let api_key = if st.api_key.trim().is_empty() {
                "magpie".to_string()
            } else {
                st.api_key.clone()
            };
            Ok(ResolvedProvider::Http {
                id: "magpie",
                base_url: url,
                api_key,
            })
        }
        "ccswitch" => {
            let url = if st.base_url.trim().is_empty() {
                tokio::task::spawn_blocking(ccswitch_default_url)
                    .await
                    .unwrap_or_else(|_| CCSWITCH_DEFAULT_URL.to_string())
            } else {
                st.base_url.trim().to_string()
            };
            crate::util::validate_endpoint_url(&url)?;
            let api_key = if st.api_key.trim().is_empty() {
                "PROXY_MANAGED".to_string()
            } else {
                st.api_key.clone()
            };
            Ok(ResolvedProvider::Http {
                id: "ccswitch",
                base_url: url,
                api_key,
            })
        }
        "ollama" => {
            let url = if st.base_url.trim().is_empty() {
                OLLAMA_URL.to_string()
            } else {
                st.base_url.trim().to_string()
            };
            crate::util::validate_endpoint_url(&url)?;
            Ok(ResolvedProvider::Http {
                id: "ollama",
                base_url: url,
                api_key: String::new(),
            })
        }
        "lmstudio" => {
            let url = if st.base_url.trim().is_empty() {
                LMSTUDIO_URL.to_string()
            } else {
                st.base_url.trim().to_string()
            };
            crate::util::validate_endpoint_url(&url)?;
            Ok(ResolvedProvider::Http {
                id: "lmstudio",
                base_url: url,
                api_key: String::new(),
            })
        }
        "custom" => {
            let url = st.base_url.trim().to_string();
            if url.is_empty() {
                return Err("请先在「设置 → AI 助手」点选豆包/DeepSeek/硅基流动/通义/智谱预设，或填写自定义接口地址".into());
            }
            crate::util::validate_endpoint_url(&url)?;
            Ok(ResolvedProvider::Http {
                id: "custom",
                base_url: url,
                api_key: st.api_key.clone(),
            })
        }
        "codex" => {
            let res = tokio::task::spawn_blocking(|| {
                find_cli_binary("codex").map(|bin| (bin, codex_configured_model()))
            })
            .await
            .map_err(|e| e.to_string())?;
            match res {
                Some((bin, default_model)) => Ok(ResolvedProvider::CodexCli { bin, default_model }),
                None => Err("未检测到可执行的 Codex CLI，请先安装并登录后重试，或在设置里切换国内云模型预设。".into()),
            }
        }
        "claude" => {
            let res = tokio::task::spawn_blocking(|| find_cli_binary("claude"))
                .await
                .map_err(|e| e.to_string())?;
            match res {
                Some(bin) => Ok(ResolvedProvider::ClaudeCli { bin }),
                None => Err("未检测到可执行的 Claude Code，请先安装并登录后重试，或在设置里切换国内云模型预设。".into()),
            }
        }
        "workbuddy" => {
            let res = tokio::task::spawn_blocking(find_workbuddy_cli)
                .await
                .map_err(|e| e.to_string())?;
            match res {
                Some(bin) => Ok(ResolvedProvider::WorkBuddyCli { bin }),
                None => Err("未检测到可执行的 WorkBuddy / CodeBuddy CLI（codebuddy / cbc）；如果你使用 WorkBuddy 桌面端或云端 API，可在「设置 → AI 助手」直接一键选用豆包 / 硅基流动 / DeepSeek / 智谱等云模型。".into()),
            }
        }
        "auto" => {
            let cli = tokio::task::spawn_blocking(|| {
                if let Some(bin) = find_antigravity_cli() {
                    return Some(("antigravity", bin, antigravity_configured_model()));
                }
                if let Some(bin) = find_cli_binary("codex") {
                    return Some(("codex", bin, codex_configured_model()));
                }
                if let Some(bin) = find_cli_binary("claude") {
                    return Some(("claude", bin, String::new()));
                }
                if let Some(bin) = find_opencode_cli() {
                    return Some(("opencode", bin, String::new()));
                }
                if let Some(bin) = find_workbuddy_cli() {
                    return Some(("workbuddy", bin, String::new()));
                }
                None
            })
            .await
            .map_err(|e| e.to_string())?;
            if let Some((kind, bin, default_model)) = cli {
                return match kind {
                    "antigravity" => Ok(ResolvedProvider::AntigravityCli { bin, default_model }),
                    "codex" => Ok(ResolvedProvider::CodexCli { bin, default_model }),
                    "claude" => Ok(ResolvedProvider::ClaudeCli { bin }),
                    "opencode" => Ok(ResolvedProvider::OpenCodeCli { bin }),
                    _ => Ok(ResolvedProvider::WorkBuddyCli { bin }),
                };
            }
            let (mag_url, ccs_url) = tokio::task::spawn_blocking(|| (magpie_default_url(), ccswitch_default_url()))
                .await
                .unwrap_or_else(|_| (MAGPIE_DEFAULT_URL.to_string(), CCSWITCH_DEFAULT_URL.to_string()));
            if probe(&mag_url, "magpie").await.ok {
                return Ok(ResolvedProvider::Http {
                    id: "magpie",
                    base_url: mag_url,
                    api_key: "magpie".to_string(),
                });
            }
            if probe(&ccs_url, "PROXY_MANAGED").await.ok {
                return Ok(ResolvedProvider::Http {
                    id: "ccswitch",
                    base_url: ccs_url,
                    api_key: "PROXY_MANAGED".to_string(),
                });
            }
            if probe(OLLAMA_URL, "").await.ok {
                return Ok(ResolvedProvider::Http {
                    id: "ollama",
                    base_url: OLLAMA_URL.to_string(),
                    api_key: String::new(),
                });
            }
            if probe(LMSTUDIO_URL, "").await.ok {
                return Ok(ResolvedProvider::Http {
                    id: "lmstudio",
                    base_url: LMSTUDIO_URL.to_string(),
                    api_key: String::new(),
                });
            }
            if !st.base_url.trim().is_empty() && crate::util::validate_endpoint_url(st.base_url.trim()).is_ok() {
                return Ok(ResolvedProvider::Http {
                    id: "custom",
                    base_url: st.base_url.trim().to_string(),
                    api_key: st.api_key.clone(),
                });
            }
            Ok(ResolvedProvider::Offline {
                reason: "暂未检测到本机 Antigravity / Codex / Claude / OpenCode / WorkBuddy / Magpie / CC Switch / Ollama / LM Studio。请点右上角「设置 → AI 助手」，一键选择豆包（火山方舟）、硅基流动、DeepSeek、通义千问或智谱 GLM（含免费模型），填好 API Key 即可开启 AI 全盘深度雷达！".into(),
            })
        }
        other => Err(format!("不支持的 AI 来源模式「{other}」，请在设置中重新选择")),
    }
}

/// 探测本机真正可用的 AI 来源（CLI 必须找到绝对路径可执行文件才标记为 found，并主动读取各 CLI 配置与模型档位）
pub async fn detect_agents() -> Vec<AgentInfo> {
    let (
        agy_bin,
        agy_cfg_exists,
        agy_model,
        agy_catalog,
        codex_bin,
        codex_cfg_exists,
        codex_model,
        codex_effort,
        codex_catalog,
        claude_bin,
        claude_dir_exists,
        claude_model,
        claude_effort,
        claude_catalog,
        oc_bin,
        oc_cfg_exists,
        oc_model,
        oc_catalog,
        wb_bin,
        wb_cfg_exists,
        mag_url,
        mag_cfg_exists,
        ccs_url,
        ccs_cfg_exists,
    ) = tokio::task::spawn_blocking(|| {
        let home = dirs::home_dir().unwrap_or_default();
        let ab = find_antigravity_cli();
        let ac = home.join(".gemini").join("antigravity-cli").exists()
            || home.join(".gemini").join("antigravity").exists();
        let am = antigravity_configured_model();
        let agy_cat = ab
            .as_deref()
            .map(|p| get_agy_catalog(p, false).models)
            .unwrap_or_default();
        let cb = find_cli_binary("codex");
        let cc = home.join(".codex").join("config.toml").exists();
        let (cm, ce) = codex_configured_prefs();
        let c_cat = codex_local_catalog(&cm);
        let clb = find_cli_binary("claude");
        let cld = home.join(".claude.json").exists() || home.join(".claude").exists();
        let (clm, cle, cl_cat) = claude_local_catalog();
        let ocb = find_opencode_cli();
        let occ = home.join(".opencode").exists()
            || home.join(".config").join("opencode").exists();
        let (ocm, oc_cat) = opencode_local_catalog();
        let wb = find_workbuddy_cli();
        let wbc = home.join(".workbuddy-ai").exists()
            || dirs::config_dir()
                .map(|d| d.join("WorkBuddy").exists())
                .unwrap_or(false);
        let mu = magpie_default_url();
        let mc = home.join(".config").join("magpie").exists()
            || dirs::config_dir()
                .map(|d| d.join("magpie").exists())
                .unwrap_or(false);
        let cu = ccswitch_default_url();
        let csc = home.join(".cc-switch").exists();
        (
            ab, ac, am, agy_cat, cb, cc, cm, ce, c_cat, clb, cld, clm, cle, cl_cat, ocb, occ, ocm,
            oc_cat, wb, wbc, mu, mc, cu, csc,
        )
    })
    .await
    .unwrap_or_else(|_| {
        (
            None,
            false,
            String::new(),
            vec![],
            None,
            false,
            String::new(),
            String::new(),
            vec![],
            None,
            false,
            String::new(),
            String::new(),
            vec![],
            None,
            false,
            String::new(),
            vec![],
            None,
            false,
            MAGPIE_DEFAULT_URL.to_string(),
            false,
            CCSWITCH_DEFAULT_URL.to_string(),
            false,
        )
    });

    let ((mag_res, mag_alive, mag_needs_key), (ccs_res, ccs_alive, ccs_needs_key), ol, lms) = tokio::join!(
        probe_local_gateway(&mag_url, "magpie", true),
        probe_local_gateway(&ccs_url, "PROXY_MANAGED", true),
        probe(OLLAMA_URL, ""),
        probe(LMSTUDIO_URL, "")
    );

    let agy_default_model = if !agy_model.is_empty() {
        agy_model.clone()
    } else {
        agy_catalog.first().map(|m| m.id.clone()).unwrap_or_default()
    };
    let agy_default_effort = agy_catalog
        .iter()
        .find(|m| m.id.eq_ignore_ascii_case(&agy_default_model))
        .map(|m| m.default_reasoning_level.clone())
        .unwrap_or_default();

    vec![
        AgentInfo {
            id: "antigravity".into(),
            name: "Antigravity CLI (agy)".into(),
            kind: "cli".into(),
            found: agy_bin.is_some(),
            detail: if agy_bin.is_some() {
                if !agy_catalog.is_empty() {
                    format!("已就绪 · 已读取 {} 个本机模型与档位（只读沙箱）", agy_catalog.len())
                } else if agy_model.is_empty() {
                    "已就绪 · 直接复用本机 Antigravity 登录（只读沙箱模式）".into()
                } else {
                    format!("已就绪 · 默认模型 {}（只读沙箱模式）", agy_model)
                }
            } else if agy_cfg_exists {
                "已检测到 Antigravity 目录，未找到 agy 命令；可通过 Magpie 网关接入或安装 Antigravity CLI".into()
            } else {
                "未安装 · 安装 agy CLI 并登录后即可直接复用（支持 Neon/Carbon/Claude）".into()
            },
            endpoint: String::new(),
            models: if !agy_catalog.is_empty() {
                agy_catalog.iter().map(|m| m.id.clone()).collect()
            } else if agy_model.is_empty() {
                vec![]
            } else {
                vec![agy_model]
            },
            catalog: agy_catalog,
            default_model: agy_default_model,
            default_effort: agy_default_effort,
        },
        AgentInfo {
            id: "codex".into(),
            name: "Codex CLI".into(),
            kind: "cli".into(),
            found: codex_bin.is_some(),
            detail: if codex_bin.is_some() {
                if !codex_model.is_empty() && !codex_catalog.is_empty() {
                    format!(
                        "已就绪 · 默认 {} · 已同步 {} 个模型档位（只读）",
                        codex_model,
                        codex_catalog.len()
                    )
                } else if !codex_model.is_empty() {
                    format!("已就绪 · 默认模型 {}（只读模式）", codex_model)
                } else {
                    "已就绪 · 直接复用本机登录（只读模式）".into()
                }
            } else if codex_cfg_exists {
                "找到配置目录，但未检测到可执行的 codex 命令".into()
            } else {
                "未安装 · 安装并登录后可直接使用".into()
            },
            endpoint: String::new(),
            models: if !codex_catalog.is_empty() {
                codex_catalog.iter().map(|m| m.id.clone()).collect()
            } else if codex_model.is_empty() {
                vec![]
            } else {
                vec![codex_model.clone()]
            },
            catalog: codex_catalog,
            default_model: codex_model,
            default_effort: codex_effort,
        },
        AgentInfo {
            id: "claude".into(),
            name: "Claude Code".into(),
            kind: "cli".into(),
            found: claude_bin.is_some(),
            detail: if claude_bin.is_some() {
                if !claude_model.is_empty() {
                    format!("已就绪 · 默认模型 {}（只读模式）", claude_model)
                } else {
                    "已就绪 · 直接复用本机登录（只读模式）".into()
                }
            } else if claude_dir_exists {
                "找到配置目录，但未检测到可执行的 claude 命令".into()
            } else {
                "未安装 · 安装并登录后可直接使用".into()
            },
            endpoint: String::new(),
            models: claude_catalog.iter().map(|m| m.id.clone()).collect(),
            catalog: claude_catalog,
            default_model: claude_model,
            default_effort: claude_effort,
        },
        AgentInfo {
            id: "opencode".into(),
            name: "OpenCode CLI".into(),
            kind: "cli".into(),
            found: oc_bin.is_some(),
            detail: if oc_bin.is_some() {
                if !oc_model.is_empty() {
                    format!("已就绪 · 默认模型 {}（只读 plan 模式）", oc_model)
                } else {
                    "已就绪 · 复用本机 OpenCode 配置（只读 plan 模式）".into()
                }
            } else if oc_cfg_exists {
                "找到 OpenCode 配置目录，未在 PATH 或 %USERPROFILE%\\bin 检测到 opencode 命令".into()
            } else {
                "未安装 · 安装 opencode CLI 后可直接复用其模型配置".into()
            },
            endpoint: String::new(),
            models: oc_catalog.iter().map(|m| m.id.clone()).collect(),
            catalog: oc_catalog,
            default_model: oc_model,
            default_effort: String::new(),
        },
        AgentInfo {
            id: "workbuddy".into(),
            name: "WorkBuddy / CodeBuddy".into(),
            kind: "cli".into(),
            found: wb_bin.is_some(),
            detail: if wb_bin.is_some() {
                "已就绪 · 复用本机 WorkBuddy/CodeBuddy（只读模式）".into()
            } else if wb_cfg_exists {
                "已检测到桌面端目录；如需直连 CLI 请安装 codebuddy 命令，或直接用下方云模型预设".into()
            } else {
                "未检测到 codebuddy / cbc 命令".into()
            },
            endpoint: String::new(),
            models: vec![],
            catalog: vec![],
            default_model: String::new(),
            default_effort: String::new(),
        },
        AgentInfo {
            id: "magpie".into(),
            name: "Magpie 本地网关".into(),
            kind: "gateway".into(),
            found: mag_alive,
            detail: if mag_res.ok {
                format!("运行中 · {} 个聚合模型（支持 Antigravity/Claude/Codex/GLM 等）", mag_res.models.len())
            } else if mag_needs_key {
                "运行中 · 点选后在下方填入你的 Magpie 令牌即可连上".into()
            } else if mag_alive {
                "监听中 · 点选后可测试连接并选择聚合模型".into()
            } else if mag_cfg_exists {
                format!("已安装但未运行 · 启动 Magpie（{}）后可自动接入", mag_url)
            } else {
                "未运行 · 启动 Magpie 本地网关（默认 3425 端口）可统一复用多账号与 Antigravity".into()
            },
            endpoint: mag_url,
            models: mag_res.models.iter().map(|m| m.id.clone()).collect(),
            default_model: mag_res.models.first().map(|m| m.id.clone()).unwrap_or_default(),
            default_effort: String::new(),
            catalog: mag_res.models,
        },
        AgentInfo {
            id: "ccswitch".into(),
            name: "CC Switch 本地代理".into(),
            kind: "gateway".into(),
            found: ccs_alive,
            detail: if ccs_res.ok {
                format!("运行中 · 已发现 {} 个代理模型，自动跟随当前切换路线", ccs_res.models.len())
            } else if ccs_needs_key {
                "运行中 · 点选后可在下方核对令牌并选择模型".into()
            } else if ccs_alive {
                "代理运行中 · 点选后可直接指定当前路由模型使用".into()
            } else if ccs_cfg_exists {
                format!("已检测到 CC Switch · 在软件内开启本地路由代理（{}）即可直连", ccs_url)
            } else {
                "未运行 · 在 CC Switch 开启本地代理（默认 15721 端口）即可自动接管".into()
            },
            endpoint: ccs_url,
            models: ccs_res.models.iter().map(|m| m.id.clone()).collect(),
            default_model: ccs_res.models.first().map(|m| m.id.clone()).unwrap_or_default(),
            default_effort: String::new(),
            catalog: ccs_res.models,
        },
        AgentInfo {
            id: "ollama".into(),
            name: "Ollama 本地模型".into(),
            kind: "local".into(),
            found: ol.ok,
            detail: if ol.ok {
                format!("运行中 · {} 个本地模型", ol.models.len())
            } else {
                "未运行 · 启动本地 Ollama 后可自动连上".into()
            },
            endpoint: OLLAMA_URL.into(),
            models: ol.models.iter().map(|m| m.id.clone()).collect(),
            default_model: ol.models.first().map(|m| m.id.clone()).unwrap_or_default(),
            default_effort: String::new(),
            catalog: ol.models,
        },
        AgentInfo {
            id: "lmstudio".into(),
            name: "LM Studio 本地服务".into(),
            kind: "local".into(),
            found: lms.ok,
            detail: if lms.ok {
                format!("运行中 · {} 个本地模型", lms.models.len())
            } else {
                "未运行 · 开启 Local Server (1234 端口) 可自动连上".into()
            },
            endpoint: LMSTUDIO_URL.into(),
            models: lms.models.iter().map(|m| m.id.clone()).collect(),
            default_model: lms.models.first().map(|m| m.id.clone()).unwrap_or_default(),
            default_effort: String::new(),
            catalog: lms.models,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toml_reader_matches_exact_top_level_model_only() {
        let sample = r#"
model_provider = "openai"
model_reasoning_effort = "ultra"
model = "gpt-6.3-astra" # comment

[profiles.dev]
model = "other-model"
"#;
        assert_eq!(read_top_level_toml_kv(sample, "model").as_deref(), Some("gpt-6.3-astra"));
        assert_eq!(
            read_top_level_toml_kv(sample, "model_reasoning_effort").as_deref(),
            Some("ultra")
        );
    }

    #[test]
    fn rejects_relative_cli_paths() {
        assert!(!is_safe_cli_path(Path::new("codex.cmd")));
        assert!(!is_safe_cli_path(Path::new(r".\codex.exe")));
    }

    #[test]
    fn parses_gateway_port_safely() {
        assert_eq!(parse_json_port(&serde_json::json!({"port": 3425})), Some(3425));
        assert_eq!(parse_json_port(&serde_json::json!({"proxy": {"port": 15721}})), Some(15721));
        assert_eq!(parse_json_port(&serde_json::json!({"port": 0})), None);
        assert_eq!(parse_json_port(&serde_json::json!({"port": 99999})), None);
    }

    #[test]
    fn parses_agy_models_with_exact_effort_tiers() {
        let sample = "\
gemini-4-neon-high\tGemini Neon (High)
gemini-4-neon-xhigh\tGemini Neon (XHigh)
gemini-4-neon-medium\tGemini Neon (Medium)
gemini-4-neon-low\tGemini Neon (Low)
gemini-4-carbon-medium\tGemini Carbon (Medium)
gemini-4-carbon-high\tGemini Carbon (High)
gemini-4-carbon-low\tGemini Carbon (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
";
        let cat = parse_agy_models_output(sample);
        assert_eq!(cat.models.len(), 4);

        let neon = cat.models.iter().find(|m| m.id == "gemini-4-neon").unwrap();
        assert_eq!(neon.label, "Gemini Neon");
        assert_eq!(neon.reasoning_levels, vec!["low", "medium", "high", "xhigh"]);
        assert_eq!(neon.default_reasoning_level, "high");
        assert_eq!(
            cat.variants.get(&("gemini-4-neon".into(), "xhigh".into())).map(String::as_str),
            Some("gemini-4-neon-xhigh")
        );

        let carbon = cat.models.iter().find(|m| m.id == "gemini-4-carbon").unwrap();
        assert_eq!(carbon.reasoning_levels, vec!["low", "medium", "high"]);
        assert_eq!(carbon.default_reasoning_level, "medium");

        let orch = cat.models.iter().find(|m| m.id == "gemini-pro-orchestrator-neon").unwrap();
        assert!(!orch.reasoning);
        assert!(orch.reasoning_levels.is_empty());

        let opus = cat.models.iter().find(|m| m.id == "claude-opus-5-5").unwrap();
        assert_eq!(opus.reasoning_levels, vec!["low", "medium", "high"]);
        assert_eq!(opus.default_reasoning_level, "high");
    }

    #[test]
    fn parses_codex_models_cache_with_per_model_levels() {
        let sample = serde_json::json!({
            "models": [
                {
                    "slug": "gpt-6.3-astra",
                    "display_name": "GPT-6.3-Astra",
                    "visibility": "list",
                    "default_reasoning_level": "medium",
                    "context_window": 272000,
                    "supported_reasoning_levels": [
                        {"effort": "low"},
                        {"effort": "medium"},
                        {"effort": "high"},
                        {"effort": "xhigh"},
                        {"effort": "max"},
                        {"effort": "ultra"},
                        {"effort": "persistent"}
                    ]
                },
                {
                    "slug": "hidden-model",
                    "display_name": "Hidden",
                    "visibility": "hide",
                    "supported_reasoning_levels": ["low"]
                }
            ]
        });
        let ms = parse_codex_models_cache(&sample, "gpt-6.3-astra");
        assert_eq!(ms.len(), 1);
        assert_eq!(ms[0].id, "gpt-6.3-astra");
        assert_eq!(ms[0].context, 272000);
        assert_eq!(
            ms[0].reasoning_levels,
            vec!["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
        );

        let prefixed = parse_codex_models_cache(&sample, "openai/gpt-6.3-astra");
        assert_eq!(prefixed.len(), 1);
        assert_eq!(prefixed[0].id, "openai/gpt-6.3-astra");
        assert_eq!(prefixed[0].label, "GPT-6.3-Astra");
        assert_eq!(
            prefixed[0].reasoning_levels,
            vec!["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
        );
    }

    #[test]
    fn parses_claude_settings_model_picker_and_effort() {
        let sample = serde_json::json!({
            "model": "truesota/claude-opus-5-5[1m]",
            "modelPicker": {
                "options": [
                    {"model": "truesota/claude-opus-5-5[1m]", "label": "Claude Opus 5.5 · TrueSOTA"},
                    {"model": "openai/gpt-6.3-astra", "label": "GPT-6.3 Astra · OpenAI"}
                ]
            },
            "modelSettings": {
                "claude-opus-5-5": {"effortLevel": "xhigh"},
                "openai/gpt-6.3-astra": {"autoCompactWindow": 272000}
            }
        });
        let (def_m, def_e, cat) = parse_claude_settings_catalog(&sample);
        assert_eq!(def_m, "truesota/claude-opus-5-5[1m]");
        assert_eq!(def_e, "xhigh");
        assert_eq!(cat.len(), 2);
        assert_eq!(cat[0].label, "Claude Opus 5.5 · TrueSOTA");
        assert_eq!(cat[0].context, 1_000_000);
        assert!(cat[0].reasoning_levels.contains(&"xhigh".to_string()));
    }

    #[test]
    fn auto_mode_blocks_cross_provider_stale_models() {
        assert!(!is_model_compatible_in_auto("codex", "gemini-4-neon"));
        assert!(!is_model_compatible_in_auto("claude", "gemini-4-carbon"));
        assert!(!is_model_compatible_in_auto("custom", "gemini-helium"));
        assert!(!is_model_compatible_in_auto("antigravity", "deepseek-chat"));
        assert!(!is_model_compatible_in_auto("codex", "doubao-seed-1-6-250615"));
        assert!(!is_model_compatible_in_auto("codex", "truesota/claude-opus-5-5[1m]"));
        assert!(!is_model_compatible_in_auto("claude", "claude-opus-5-5-high"));
        assert!(!is_model_compatible_in_auto("codex", "claude-sonnet-5-5-medium"));
        assert!(is_model_compatible_in_auto("antigravity", "claude-opus-5-5-high"));
        assert!(is_model_compatible_in_auto("antigravity", "gemini-4-neon"));
        assert!(is_model_compatible_in_auto("codex", "openai/gpt-6.3-astra"));
        assert!(is_model_compatible_in_auto("claude", "truesota/claude-opus-5-5[1m]"));
        assert!(is_model_compatible_in_auto("custom", "deepseek-reasoner"));
    }
}
