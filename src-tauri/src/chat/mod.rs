//! AI 只读清理顾问核心编排入口，按安全守卫 / 工具查询 / 协议解析 / CLI 调度拆分。

mod cli;
mod parse;
mod safety;
mod tools;

#[cfg(test)]
mod tests;

pub(crate) use cli::KillOnCloseJob;
pub use cli::cleanup_stale_ai_temp_dirs;
pub(crate) use safety::sanitize_proposal_risk;
pub use safety::{
    agent_descendant_allowed_fast, agent_path_allowed, installed_app_roots_pub,
    is_installed_app_root,
};

use cli::{
    run_agy_readonly, run_claude_readonly, run_codex_readonly, run_opencode_readonly,
    run_workbuddy_readonly, wait_until_cancelled,
};
use parse::{
    build_http_user_content, extract_latest_cli_images, http_endpoint_rejects_effort,
    is_heavy_effort, is_tools_unsupported_http_error, normalize_http_effort,
    parse_proposal_json_array, preferred_model_for_provider, read_turn_response,
    strip_fenced_proposals, strip_fenced_uninstalls, validate_msg_images, MAX_HISTORY_IMAGE_TURNS,
    MAX_IMAGES_PER_MSG,
};
use safety::short_path_label;
use tools::{
    build_cli_prompt, build_cli_prompt_with_image_read, build_drive_scope_directive,
    detect_requested_drives, format_drive_labels, propose_items, propose_items_scoped,
    propose_uninstall_apps, run_tool, tools_schema,
};
#[cfg(test)]
use parse::{
    build_claude_stream_json_user_input, extract_cli_error_hint, is_safe_cli_model_id,
    merge_sse_tool_call, parse_agy_stream_json, parse_claude_stream_json, parse_codex_json_output,
    parse_image_data_url, process_sse_line, strip_ansi, strip_fenced_block, AgyLiveEmitter,
    CliImage, CodexLiveEmitter,
};
#[cfg(test)]
use safety::{
    is_known_cache_or_temp_path, is_sensitive_browser_or_chat_path, is_user_choice_caution_path,
    restore_redacted_placeholders,
};
#[cfg(test)]
use tools::{
    extract_first_win_path, inspect_directory_json, propose_items_with_roots,
    propose_uninstall_with_list,
};

use crate::agents::{self, ResolvedProvider};
use crate::model::{
    ChatMsg, ChatReply, DeepScanResult, ExtractProposalsResult, Proposal, ScanResult, Settings,
    UninstallProposal,
};
use crate::util::{redact, validate_endpoint_url};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
pub(super) const MAX_SSE_LINE_BYTES: usize = 4 * 1024 * 1024;
pub(super) const MAX_HTTP_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_TOOL_CALLS: usize = 32;

pub(super) static CHAT_HTTP_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

pub(super) fn chat_http_client() -> Result<&'static reqwest::Client, String> {
    CHAT_HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(240))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("初始化对话 HTTP 客户端失败：{e}"))
        })
        .as_ref()
        .map_err(|e| e.clone())
}

pub(super) async fn read_error_body_capped(resp: reqwest::Response) -> String {
    let mut raw = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(Ok(chunk)) = stream.next().await {
        let take = (8192usize).saturating_sub(raw.len()).min(chunk.len());
        if take == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..take]);
    }
    String::from_utf8_lossy(&raw).to_string()
}

pub(super) const SYSTEM: &str = "你是 Cleara 的只读电脑清理助手，面对的是**完全不懂电脑的普通用户（小白）**。你只能查看磁盘，绝不自动删改任何文件，也绝不替用户勾选。\n\
核心目标：帮助用户**实打实腾出大量磁盘空间**。当用户明确指定具体盘符（例如“看看 F 盘”“清理 D 盘”）时，**只排查并提议该盘符下的真实目录，绝不夹带 C 盘或其他未指定盘符**；未指定盘符时优先排查 C 盘与全盘大头。很多软件与开发项目会把缓存、编译中间产物（如 Rust 的 `target` / `src-tauri\\target`）、旧更新包（*-updater）、网页离线存储（WebStorage/IndexedDB）、内置浏览器内核缓存、聊天图片视频与记录、AI 历史产物、LocalLow 缓存不断堆积；只要不是系统核心、软件本体、代码源码目录（如 `src`）或账号登录凭据，大部分用户都愿意按需清理——**请大胆、全面地把目标范围内真实存在的可清理子目录（按 safe / suggest / caution 分级）放进左侧「AI 推荐」，让用户自己勾选决定，不要过度保守漏推大头！**\n\
输出铁律（极简结论体，绝不写长篇科普）：\n\
1. **极度精简**：总字数尽量控制在 150～300 字以内（最多 6～10 条短句），只说结论，不要寒暄、不要堆砌大段目录路径、不要用技术黑话（禁止出现 sqlite、node_modules、重解析点、沙盒、索引库、PowerShell/npm 命令等，也不要让用户自己去敲终端命令）。\n\
2. **固定按三档直白分组**（某档没有条目就直接省略该档）：\n\
   - **🟢 放心删**：软件缓存、旧更新安装包（*-updater）、临时文件、显卡/界面缓存与日志，删了完全不影响正常使用。\n\
   - **🟡 建议删（看你需要）**：浏览器大站离线缓存（WebStorage/IndexedDB，不丢密码和书签）、旧版微信插件、微信/QQ 聊天图片视频与文字聊天记录（明确写清“删后会清空对应本地记录，清理前先退出微信/QQ”）、AI 工具历史产物与通用 .cache 下载缓存等，每条用 10～16 字大白话说清删后会少什么。\n\
   - **🔴 别乱删**：软件本体、系统文件或登录配置，一句话带过即可；不需要的大软件直接走官方卸载卡片。\n\
3. **条目格式**：每条只写「中文名称（体积）— 一句大白话说明」，例如：`Edge 大站离线缓存（4.69 GB）— 删后不丢密码书签，仅清网页离线资源`。**不要在正文里反复贴完整路径**，把所有真实路径（最多 40 项，优先按体积从大到小覆盖 C 盘大头！）全部放进工具调用 `propose_cleanup_items` 让用户去左侧一键勾选清理；大体积已装软件用 `list_installed_apps` + `propose_uninstall_apps` 生成一键官方卸载卡片。\n\
安全红线（绝不能提议直接删除）：\n\
- 绝不能提议 C:\\Windows 下任何文件、Windows 内置系统组件（Program Files\\Windows* / ProgramData\\Microsoft* / ProgramData\\Package Cache）、系统与 SSH/云密钥（.ssh/.aws/DPAPI）、AI 登录凭据（auth.json/config.toml）、聊天软件全局路由配置与 Telegram 登录密钥（All Users\\config / tdata）、浏览器密码/Cookie/书签/历史（但可提议具体 Cache / Crashpad / Service Worker\\CacheStorage / WebStorage / IndexedDB 目录）、已安装软件本体目录（走官方卸载卡片）、代码项目的源码目录（`src` / `.git` 或整个项目根目录，仅可提议 `target` / `node_modules` / `__pycache__` 等编译依赖缓存），或整个个人库/聊天总根目录本身（Desktop/Documents/Downloads/WeChat Files/Tencent Files 整目录）。\n\
主动核实：\n\
- 排查全盘或 C 盘时，先重点看 `cDriveDeepDrills` / `get_deep_scan_summary` / `inspect_directory` 核实 C 盘 AppData(Local/Roaming/LocalLow)、用户隐藏目录(.cache/.codex/.workbuddy/.gemini)与各软件缓存子目录的真实体积，再一次性把全部可删子目录通过 `propose_cleanup_items` 注入左侧「AI 推荐」；收到截图时，用 inspect_directory 核实真实路径后直接给极简结论与推荐卡片。";

pub(super) fn system_prompt_for_lang(lang: &str) -> String {
    if crate::util::is_english_ui(lang) {
        format!(
            "{}\n\n[UI LANGUAGE OVERRIDE — ENGLISH]\nThe user's Cleara UI is set to English. Write your entire reply AND every proposal `name` and `reason` in concise, everyday plain English (avoid technical jargon). Use the three groups: `🟢 Safe to remove`, `🟡 Suggested (your choice)`, and `🔴 Keep / Don't delete`. Keep all JSON schemas, risk values (`safe`/`suggest`/`caution`), and fenced block names (`cleaner-proposals`, `cleaner-uninstall`) unchanged.",
            SYSTEM
        )
    } else {
        SYSTEM.to_string()
    }
}

pub(super) const CLI_PROPOSAL_GUIDE: &str = "\n如果本轮回答里明确推荐了可以直接安全删除的缓存、临时文件、日志或卸载残留目录（绝不包含已安装软件本体目录、个人文件夹或仅作警示反例的路径），\
请在回答最后额外附带一个 fenced 代码块，格式严格如下（若无可安全直接删除的路径则不要附带）：\n\
```cleaner-proposals\n\
[{\"name\":\"中文名称\",\"path\":\"完整 Windows 绝对路径\",\"risk\":\"suggest\",\"reason\":\"为什么可删及影响\"}]\n\
```\n\
如果本轮回答里明确认为某些已安装软件可以安全卸载，还可额外附带一个 fenced 代码块（使用快照 installedApps 中真实的 id 或精确名称）：\n\
```cleaner-uninstall\n\
[{\"appId\":\"reg:...\",\"name\":\"精确软件名\",\"reason\":\"简短卸载说明及影响\"}]\n\
```";

pub(super) const EXTRACT_SYSTEM: &str = "你是路径提取器。根据下面这段 AI 磁盘清理分析文本，提取文中提到【可清理或供用户权衡清理】的缓存、临时文件、日志、旧安装包、聊天媒体、微信/QQ 单账号聊天记录目录、AI 历史会话或大文件路径。\n\
严格规则：\n\
1. 绝对不要提取 Windows 系统目录（C:\\Windows）、Microsoft 系统组件、已安装软件本体目录、.ssh/凭据目录或聊天全局配置/Telegram tdata。\n\
2. 绝对不要提取文中明确警告「绝对不能删/删了会蓝屏/请走官方卸载」的反例路径，也不要提取整个 Desktop/Documents/Downloads 或 WeChat Files/Tencent Files 总根目录本身。\n\
3. 纯缓存/日志标为 suggest，个人旧安装包/聊天媒体/聊天记录数据库/AI 历史会话/大文件标为 caution，reason 必须用大白话写清用途与删后影响。\n\
4. 仅输出纯 JSON 数组，不要任何解释文字：格式为 [{\"name\":\"中文短名\",\"path\":\"完整 Windows 路径\",\"risk\":\"suggest\",\"reason\":\"用途及删后影响\"}]；如果没有符合条件的路径，直接输出 []。";

async fn pick_model(base: &str, key: &str) -> Result<String, String> {
    let p = crate::agents::probe(base, key).await;
    if !p.ok {
        return Err(p.error);
    }
    p.models
        .iter()
        .find(|m| m.tools)
        .or_else(|| p.models.first())
        .map(|m| m.id.clone())
        .ok_or_else(|| "该端点没有可用模型".to_string())
}

async fn http_single_completion(
    base_url: &str,
    api_key: &str,
    preferred_model: &str,
    system: &str,
    user: &str,
    low_effort: bool,
) -> Result<String, String> {
    let base = base_url.trim_end_matches('/');
    validate_endpoint_url(base)?;
    let model = if preferred_model.trim().is_empty() {
        pick_model(base, api_key).await?
    } else {
        preferred_model.trim().to_string()
    };
    let client = chat_http_client()?;
    let send_once = |with_effort: bool| {
        let mut body = json!({
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user}
            ],
            "stream": false
        });
        if with_effort {
            body["reasoning_effort"] = json!("low");
        }
        let mut req = client.post(format!("{}/chat/completions", base));
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key.trim());
        }
        req.json(&body).send()
    };
    let try_effort = low_effort && !http_endpoint_rejects_effort(base);
    let mut resp = send_once(try_effort).await.map_err(|e| format!("请求失败：{e}"))?;
    if try_effort && matches!(resp.status().as_u16(), 400 | 422) {
        resp = send_once(false).await.map_err(|e| format!("请求失败：{e}"))?;
    }
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let txt = read_error_body_capped(resp).await;
        return Err(format!("HTTP {code} · {}", txt.chars().take(180).collect::<String>()));
    }
    let mut raw = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("读取模型响应失败：{e}"))?;
        if raw.len().saturating_add(bytes.len()) > MAX_HTTP_RESPONSE_BYTES {
            return Err("模型响应超出 8 MB 上限".into());
        }
        raw.extend_from_slice(&bytes);
    }
    let v: Value = serde_json::from_slice(&raw).map_err(|e| format!("解析模型响应失败：{e}"))?;
    Ok(v.get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string())
}

/// 从已有 AI 分析气泡中提取可安全直接删除的路径，并走全套后端守卫与体积实测
pub(super) fn extract_system_for_lang(lang: &str) -> String {
    if crate::util::is_english_ui(lang) {
        format!(
            "{}\n\n[UI LANGUAGE OVERRIDE — ENGLISH]\nOutput `name` and `reason` in concise, plain English. Keep JSON array schema and risk values (`safe`/`suggest`/`caution`) unchanged.",
            EXTRACT_SYSTEM
        )
    } else {
        EXTRACT_SYSTEM.to_string()
    }
}

pub async fn extract_proposals_from_text(
    reply_text: &str,
    st: &Settings,
) -> Result<ExtractProposalsResult, String> {
    let trimmed = reply_text.trim();
    if trimmed.is_empty() {
        return Ok(ExtractProposalsResult {
            proposals: vec![],
            rejected_count: 0,
            rejected_reasons: vec![],
            has_app_root: false,
            message: "这条消息没有可供提取的内容".into(),
        });
    }
    let (_, mut raw_items) = strip_fenced_proposals(trimmed);
    if raw_items.is_empty() {
        let payload = if st.redact_paths { redact(trimmed) } else { trimmed.to_string() };
        let user_prompt = format!("待提取的分析文本：\n\n{payload}");
        let extract_sys = extract_system_for_lang(&st.language);
        let raw_out = match agents::resolve_provider(st).await? {
            ResolvedProvider::Offline { reason } => return Err(reason),
            ResolvedProvider::Http { id, base_url, api_key } => {
                let model = if matches!(id, "custom" | "ollama" | "lmstudio" | "magpie" | "ccswitch") {
                    preferred_model_for_provider(st, id)
                } else {
                    String::new()
                };
                http_single_completion(&base_url, &api_key, &model, &extract_sys, &user_prompt, true)
                    .await?
            }
            ResolvedProvider::AntigravityCli { bin, .. } => {
                let full = format!("{extract_sys}\n\n{user_prompt}");
                let model = preferred_model_for_provider(st, "antigravity");
                run_agy_readonly(
                    bin,
                    full,
                    model,
                    "low".into(),
                    Vec::new(),
                    Arc::new(AtomicBool::new(false)),
                    None,
                )
                .await?
            }
            ResolvedProvider::CodexCli { bin, .. } => {
                let full = format!("{extract_sys}\n\n{user_prompt}");
                let model = preferred_model_for_provider(st, "codex");
                run_codex_readonly(
                    bin,
                    full,
                    model,
                    "low".into(),
                    Vec::new(),
                    Arc::new(AtomicBool::new(false)),
                    None,
                )
                .await?
            }
            ResolvedProvider::ClaudeCli { bin } => {
                let full = format!("{extract_sys}\n\n{user_prompt}");
                let model = preferred_model_for_provider(st, "claude");
                run_claude_readonly(
                    bin,
                    full,
                    model,
                    "low".into(),
                    Vec::new(),
                    Arc::new(AtomicBool::new(false)),
                )
                .await?
            }
            ResolvedProvider::OpenCodeCli { bin } => {
                let full = format!("{extract_sys}\n\n{user_prompt}");
                let model = preferred_model_for_provider(st, "opencode");
                run_opencode_readonly(
                    bin,
                    full,
                    model,
                    "low".into(),
                    Vec::new(),
                    Arc::new(AtomicBool::new(false)),
                )
                .await?
            }
            ResolvedProvider::WorkBuddyCli { bin } => {
                let full = format!("{extract_sys}\n\n{user_prompt}");
                run_workbuddy_readonly(bin, full, Vec::new(), Arc::new(AtomicBool::new(false))).await?
            }
        };
        raw_items = parse_proposal_json_array(&raw_out);
    }

    let whitelist = st.whitelist.clone();
    let redact_on = st.redact_paths;
    let mentions_program_files = trimmed.to_ascii_lowercase().contains("program files");
    let (proposals, rejected_count, rejected_reasons, mut has_app_root) =
        tokio::task::spawn_blocking(move || {
            let mut accepted = Vec::new();
            let summary =
                propose_items(&json!({ "items": raw_items }), &whitelist, redact_on, &mut accepted);
            let rej = summary
                .get("rejected")
                .and_then(|r| r.as_array())
                .cloned()
                .unwrap_or_default();
            let app_root = rej.iter().any(|x| {
                x.get("why")
                    .and_then(|w| w.as_str())
                    .map(|w| w.contains("软件卸载"))
                    .unwrap_or(false)
            });
            let reasons: Vec<String> = rej
                .iter()
                .take(3)
                .map(|x| {
                    let p = x.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let w = x.get("why").and_then(|v| v.as_str()).unwrap_or("未通过安全校验");
                    if p.is_empty() {
                        w.to_string()
                    } else {
                        format!("{}：{}", short_path_label(p), w)
                    }
                })
                .collect();
            (accepted, rej.len(), reasons, app_root)
        })
        .await
        .map_err(|e| e.to_string())?;
    if proposals.is_empty() && mentions_program_files {
        has_app_root = true;
    }

    let message = if !proposals.is_empty() {
        format!("已加入左侧「AI 推荐」（{} 项，默认未勾选）", proposals.len())
    } else if rejected_count > 0 {
        format!("有 {} 条路径未通过安全核验，未加入直接清理列表：", rejected_count)
    } else if has_app_root {
        "这条回复里的路径主要是已安装软件本体，不能直接删文件夹；可前往左侧「软件卸载」安全卸载。".into()
    } else {
        "这条回复里没有可直接安全删除的缓存路径；可以点下方「深挖 C 盘能删的」让 AI 深入扫描目录。".into()
    };
    Ok(ExtractProposalsResult {
        proposals,
        rejected_count,
        rejected_reasons,
        has_app_root,
        message,
    })
}

pub async fn chat_stream_cancellable<F>(
    msgs: Vec<ChatMsg>,
    st: &Settings,
    scan: Option<ScanResult>,
    deep_scan: Option<DeepScanResult>,
    cancel: Arc<AtomicBool>,
    mut emit: F,
) -> Result<ChatReply, String>
where
    F: FnMut(&str, &str, &str),
{
    if cancel.load(Ordering::Relaxed) {
        return Err("已停止生成".into());
    }
    let latest_user_text = msgs
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.as_str())
        .unwrap_or("");
    let requested_drives = detect_requested_drives(latest_user_text);
    let focus_drives = format_drive_labels(&requested_drives);
    let mut scan_slot = scan;
    let mut scan_changed = false;
    let mut deep_slot = deep_scan;
    let mut deep_changed = false;
    let (provider_id, base, api_key) = match agents::resolve_provider(st).await? {
        ResolvedProvider::Offline { reason } => {
            emit("delta", &reason, "");
            emit("done", "", "");
            return Ok(ChatReply {
                content: reason,
                tools: vec![],
                offline: true,
                model: String::new(),
                provider: "offline".into(),
                proposals: vec![],
                uninstall_proposals: vec![],
                focus_drives: vec![],
                updated_scan: None,
                updated_deep_scan: None,
            });
        }
        ResolvedProvider::AntigravityCli { bin, default_model } => {
            let cli_images = extract_latest_cli_images(&msgs)?;
            let allow_img_read = !cli_images.is_empty();
            let preferred = preferred_model_for_provider(st, "antigravity");
            let preferred_effort = if st.mode == "antigravity" || st.mode == "auto" {
                st.reasoning_effort.trim().to_string()
            } else {
                String::new()
            };
            let label = if !preferred.is_empty() {
                preferred.clone()
            } else if !default_model.is_empty() {
                default_model
            } else {
                "Antigravity CLI".to_string()
            };
            emit("tool", "cli_snapshot", &label);
            emit("status", "正在读取目录与磁盘占用…", &label);
            let st_clone = st.clone();
            let msgs_lite: Vec<ChatMsg> = msgs
                .iter()
                .map(|m| ChatMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    images: vec![String::new(); m.images.len().min(MAX_IMAGES_PER_MSG)],
                })
                .collect();
            let (prompt, next_scan, changed, next_deep, d_changed) = tokio::task::spawn_blocking(move || {
                let mut sc = scan_slot;
                let mut ch = false;
                let mut ds = deep_slot;
                let mut dch = false;
                let p = build_cli_prompt_with_image_read(
                    &msgs_lite,
                    &mut sc,
                    &mut ch,
                    &mut ds,
                    &mut dch,
                    &st_clone,
                    allow_img_read,
                );
                (p, sc, ch, ds, dch)
            })
            .await
            .map_err(|e| e.to_string())?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            let agy_model_low = label.to_ascii_lowercase();
            let agy_heavy_hint = is_heavy_effort(&preferred_effort)
                && !agy_model_low.contains("carbon")
                && !agy_model_low.contains("claude")
                && !agy_model_low.contains("orchestrator");
            emit("tool", "antigravity_cli", &label);
            emit(
                "status",
                if allow_img_read {
                    "正在读取截图并分析哪些能放心删…"
                } else if agy_heavy_hint {
                    "当前为极高推理档位，AI 正在深度核对（约 30～90 秒，调至「中/高」更快）…"
                } else {
                    "AI 正在分析哪些能放心删、哪些别碰…"
                },
                &label,
            );
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(&'static str, String)>();
            let agy_handle = tokio::spawn(run_agy_readonly(
                bin,
                prompt,
                preferred,
                preferred_effort,
                cli_images,
                cancel.clone(),
                Some(tx),
            ));
            let mut streamed_live = false;
            while let Some((kind, payload)) = rx.recv().await {
                if kind == "delta" && !payload.is_empty() {
                    streamed_live = true;
                }
                emit(kind, &payload, &label);
            }
            let raw = agy_handle.await.map_err(|e| e.to_string())??;
            let (content0, raw_items) = strip_fenced_proposals(&raw);
            let (content, raw_uninst) = strip_fenced_uninstalls(&content0);
            let mut proposals = Vec::new();
            let mut uninstall_proposals = Vec::new();
            if !raw_items.is_empty() || !raw_uninst.is_empty() {
                emit("status", "正在核验路径安全与实测体积…", &label);
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let pair = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::new();
                    let mut u_out = Vec::new();
                    if !raw_items.is_empty() {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut out,
                        );
                    }
                    if !raw_uninst.is_empty() {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut u_out);
                    }
                    (out, u_out)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if content.trim().is_empty() {
                "（Antigravity CLI 没有返回内容）".into()
            } else {
                content
            };
            if !streamed_live {
                emit("delta", &final_text, &label);
            }
            emit("done", "", &label);
            return Ok(ChatReply {
                content: final_text,
                tools: vec!["cli_snapshot".into()],
                offline: false,
                model: label,
                provider: "antigravity".into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if changed { next_scan } else { None },
                updated_deep_scan: if d_changed { next_deep } else { None },
            });
        }
        ResolvedProvider::OpenCodeCli { bin } => {
            let cli_images = extract_latest_cli_images(&msgs)?;
            let preferred = preferred_model_for_provider(st, "opencode");
            let preferred_effort = if st.mode == "opencode" || st.mode == "auto" {
                st.reasoning_effort.trim().to_string()
            } else {
                String::new()
            };
            let label = if !preferred.is_empty() {
                preferred.clone()
            } else {
                "OpenCode CLI".to_string()
            };
            emit("tool", "cli_snapshot", &label);
            emit("status", "正在读取目录与磁盘占用…", &label);
            let st_clone = st.clone();
            let msgs_lite: Vec<ChatMsg> = msgs
                .iter()
                .map(|m| ChatMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    images: vec![String::new(); m.images.len().min(MAX_IMAGES_PER_MSG)],
                })
                .collect();
            let (prompt, next_scan, changed, next_deep, d_changed) = tokio::task::spawn_blocking(move || {
                let mut sc = scan_slot;
                let mut ch = false;
                let mut ds = deep_slot;
                let mut dch = false;
                let p = build_cli_prompt(&msgs_lite, &mut sc, &mut ch, &mut ds, &mut dch, &st_clone);
                (p, sc, ch, ds, dch)
            })
            .await
            .map_err(|e| e.to_string())?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            emit("tool", "opencode_cli", &label);
            emit("status", "AI 正在分析哪些能放心删、哪些别碰…", &label);
            let raw = run_opencode_readonly(
                bin,
                prompt,
                preferred,
                preferred_effort,
                cli_images,
                cancel.clone(),
            )
            .await?;
            let (content0, raw_items) = strip_fenced_proposals(&raw);
            let (content, raw_uninst) = strip_fenced_uninstalls(&content0);
            let mut proposals = Vec::new();
            let mut uninstall_proposals = Vec::new();
            if !raw_items.is_empty() || !raw_uninst.is_empty() {
                emit("status", "正在核验路径安全与实测体积…", &label);
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let pair = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::new();
                    let mut u_out = Vec::new();
                    if !raw_items.is_empty() {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut out,
                        );
                    }
                    if !raw_uninst.is_empty() {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut u_out);
                    }
                    (out, u_out)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if content.trim().is_empty() {
                "（OpenCode 没有返回内容）".into()
            } else {
                content
            };
            emit("delta", &final_text, &label);
            emit("done", "", &label);
            return Ok(ChatReply {
                content: final_text,
                tools: vec!["cli_snapshot".into()],
                offline: false,
                model: label,
                provider: "opencode".into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if changed { next_scan } else { None },
                updated_deep_scan: if d_changed { next_deep } else { None },
            });
        }
        ResolvedProvider::CodexCli { bin, default_model } => {
            let cli_images = extract_latest_cli_images(&msgs)?;
            let preferred = preferred_model_for_provider(st, "codex");
            let preferred_effort = if st.mode == "codex" || st.mode == "auto" {
                st.reasoning_effort.trim().to_string()
            } else {
                String::new()
            };
            let label = if !preferred.is_empty() {
                preferred.clone()
            } else if default_model.is_empty() {
                "Codex CLI".to_string()
            } else {
                default_model
            };
            emit("tool", "cli_snapshot", &label);
            emit("status", "正在读取目录与磁盘占用…", &label);
            let st_clone = st.clone();
            let msgs_lite: Vec<ChatMsg> = msgs
                .iter()
                .map(|m| ChatMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    images: vec![String::new(); m.images.len().min(MAX_IMAGES_PER_MSG)],
                })
                .collect();
            let (prompt, next_scan, changed, next_deep, d_changed, codex_cfg_effort) =
                tokio::task::spawn_blocking(move || {
                    let mut sc = scan_slot;
                    let mut ch = false;
                    let mut ds = deep_slot;
                    let mut dch = false;
                    let p = build_cli_prompt(&msgs_lite, &mut sc, &mut ch, &mut ds, &mut dch, &st_clone);
                    let cfg_eff = agents::codex_configured_prefs().1;
                    (p, sc, ch, ds, dch, cfg_eff)
                })
                .await
                .map_err(|e| e.to_string())?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            let eff_for_hint = if !preferred_effort.is_empty() {
                preferred_effort.as_str()
            } else {
                codex_cfg_effort.as_str()
            };
            emit("tool", "codex_cli", &label);
            emit(
                "status",
                if is_heavy_effort(eff_for_hint) {
                    "当前为高深度推理档位，Codex 正在分析（约 30～120 秒，调至「中/高」更快）…"
                } else {
                    "Codex 正在分析哪些能放心删、哪些别碰…"
                },
                &label,
            );
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(&'static str, String)>();
            let codex_handle = tokio::spawn(run_codex_readonly(
                bin,
                prompt,
                preferred,
                preferred_effort,
                cli_images,
                cancel.clone(),
                Some(tx),
            ));
            while let Some((kind, payload)) = rx.recv().await {
                emit(kind, &payload, &label);
            }
            let raw = codex_handle.await.map_err(|e| e.to_string())??;
            let (content0, raw_items) = strip_fenced_proposals(&raw);
            let (content, raw_uninst) = strip_fenced_uninstalls(&content0);
            let mut proposals = Vec::new();
            let mut uninstall_proposals = Vec::new();
            if !raw_items.is_empty() || !raw_uninst.is_empty() {
                emit("status", "正在核验路径安全与实测体积…", &label);
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let pair = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::new();
                    let mut u_out = Vec::new();
                    if !raw_items.is_empty() {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut out,
                        );
                    }
                    if !raw_uninst.is_empty() {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut u_out);
                    }
                    (out, u_out)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if content.trim().is_empty() {
                "（Codex 没有返回内容）".into()
            } else {
                content
            };
            emit("delta", &final_text, &label);
            emit("done", "", &label);
            return Ok(ChatReply {
                content: final_text,
                tools: vec!["cli_snapshot".into()],
                offline: false,
                model: label,
                provider: "codex".into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if changed { next_scan } else { None },
                updated_deep_scan: if d_changed { next_deep } else { None },
            });
        }
        ResolvedProvider::ClaudeCli { bin } => {
            let cli_images = extract_latest_cli_images(&msgs)?;
            let preferred = preferred_model_for_provider(st, "claude");
            let label = if !preferred.is_empty() {
                preferred.clone()
            } else {
                "Claude Code".to_string()
            };
            emit("tool", "cli_snapshot", &label);
            emit("status", "正在读取目录与磁盘占用…", &label);
            let st_clone = st.clone();
            let msgs_lite: Vec<ChatMsg> = msgs
                .iter()
                .map(|m| ChatMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    images: vec![String::new(); m.images.len().min(MAX_IMAGES_PER_MSG)],
                })
                .collect();
            let (prompt, next_scan, changed, next_deep, d_changed) = tokio::task::spawn_blocking(move || {
                let mut sc = scan_slot;
                let mut ch = false;
                let mut ds = deep_slot;
                let mut dch = false;
                let p = build_cli_prompt(&msgs_lite, &mut sc, &mut ch, &mut ds, &mut dch, &st_clone);
                (p, sc, ch, ds, dch)
            })
            .await
            .map_err(|e| e.to_string())?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            let preferred_effort = if st.mode == "claude" || st.mode == "auto" {
                st.reasoning_effort.trim().to_string()
            } else {
                String::new()
            };
            emit("tool", "claude_cli", &label);
            emit(
                "status",
                if is_heavy_effort(&preferred_effort) {
                    "当前为高深度推理档位，Claude 正在分析（调至「中/高」更快）…"
                } else {
                    "AI 正在分析哪些能放心删、哪些别碰…"
                },
                &label,
            );
            let raw = run_claude_readonly(
                bin,
                prompt,
                preferred,
                preferred_effort,
                cli_images,
                cancel.clone(),
            )
            .await?;
            let (content0, raw_items) = strip_fenced_proposals(&raw);
            let (content, raw_uninst) = strip_fenced_uninstalls(&content0);
            let mut proposals = Vec::new();
            let mut uninstall_proposals = Vec::new();
            if !raw_items.is_empty() || !raw_uninst.is_empty() {
                emit("status", "正在核验路径安全与实测体积…", &label);
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let pair = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::new();
                    let mut u_out = Vec::new();
                    if !raw_items.is_empty() {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut out,
                        );
                    }
                    if !raw_uninst.is_empty() {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut u_out);
                    }
                    (out, u_out)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if content.trim().is_empty() {
                "（Claude 没有返回内容）".into()
            } else {
                content
            };
            emit("delta", &final_text, &label);
            emit("done", "", &label);
            return Ok(ChatReply {
                content: final_text,
                tools: vec!["cli_snapshot".into()],
                offline: false,
                model: label,
                provider: "claude".into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if changed { next_scan } else { None },
                updated_deep_scan: if d_changed { next_deep } else { None },
            });
        }
        ResolvedProvider::WorkBuddyCli { bin } => {
            let cli_images = extract_latest_cli_images(&msgs)?;
            let label = "WorkBuddy / CodeBuddy".to_string();
            emit("tool", "cli_snapshot", &label);
            emit("status", "正在读取目录与磁盘占用…", &label);
            let st_clone = st.clone();
            let msgs_lite: Vec<ChatMsg> = msgs
                .iter()
                .map(|m| ChatMsg {
                    role: m.role.clone(),
                    content: m.content.clone(),
                    images: vec![String::new(); m.images.len().min(MAX_IMAGES_PER_MSG)],
                })
                .collect();
            let (prompt, next_scan, changed, next_deep, d_changed) = tokio::task::spawn_blocking(move || {
                let mut sc = scan_slot;
                let mut ch = false;
                let mut ds = deep_slot;
                let mut dch = false;
                let p = build_cli_prompt(&msgs_lite, &mut sc, &mut ch, &mut ds, &mut dch, &st_clone);
                (p, sc, ch, ds, dch)
            })
            .await
            .map_err(|e| e.to_string())?;
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            emit("tool", "workbuddy_cli", &label);
            emit("status", "AI 正在分析哪些能放心删、哪些别碰…", &label);
            let raw = run_workbuddy_readonly(bin, prompt, cli_images, cancel.clone()).await?;
            let (content0, raw_items) = strip_fenced_proposals(&raw);
            let (content, raw_uninst) = strip_fenced_uninstalls(&content0);
            let mut proposals = Vec::new();
            let mut uninstall_proposals = Vec::new();
            if !raw_items.is_empty() || !raw_uninst.is_empty() {
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let pair = tokio::task::spawn_blocking(move || {
                    let mut out = Vec::new();
                    let mut u_out = Vec::new();
                    if !raw_items.is_empty() {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut out,
                        );
                    }
                    if !raw_uninst.is_empty() {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut u_out);
                    }
                    (out, u_out)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if content.trim().is_empty() {
                "（WorkBuddy 没有返回内容）".into()
            } else {
                content
            };
            emit("delta", &final_text, &label);
            emit("done", "", &label);
            return Ok(ChatReply {
                content: final_text,
                tools: vec!["cli_snapshot".into()],
                offline: false,
                model: label,
                provider: "workbuddy".into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if changed { next_scan } else { None },
                updated_deep_scan: if d_changed { next_deep } else { None },
            });
        }
        ResolvedProvider::Http { id, base_url, api_key } => {
            (id, base_url.trim_end_matches('/').to_string(), api_key)
        }
    };
    if base.is_empty() {
        return Err("未配置接口地址".into());
    }
    validate_endpoint_url(&base)?;

    let wanted_model = preferred_model_for_provider(st, provider_id);
    let model = if wanted_model.is_empty() {
        pick_model(&base, &api_key).await?
    } else {
        wanted_model
    };

    let client = chat_http_client()?;

    // 限制历史轮次上限（最近 24 条消息），防止超长对话无界发送
    let slice_start = msgs.len().saturating_sub(24);
    let recent_msgs = &msgs[slice_start..];
    let mut keep_img_indices = std::collections::HashSet::new();
    for (idx, m) in recent_msgs.iter().enumerate().rev() {
        if m.role == "user" && !m.images.is_empty() {
            keep_img_indices.insert(idx);
            if keep_img_indices.len() >= MAX_HISTORY_IMAGE_TURNS {
                break;
            }
        }
    }
    let request_has_images = !keep_img_indices.is_empty();
    let mut latest_img_urls: Vec<String> = Vec::new();

    let mut sys_prompt = system_prompt_for_lang(&st.language);
    let http_scope = build_drive_scope_directive(&requested_drives, crate::util::is_english_ui(&st.language));
    if !http_scope.is_empty() {
        sys_prompt.push_str(&http_scope);
    }
    let mut messages: Vec<Value> = vec![json!({"role":"system","content": sys_prompt})];
    for (idx, m) in recent_msgs.iter().enumerate() {
        let role = match m.role.as_str() {
            "user" | "assistant" => m.role.as_str(),
            _ => "user",
        };
        let text = if st.redact_paths {
            redact(&m.content)
        } else {
            m.content.clone()
        };
        if role == "user" && keep_img_indices.contains(&idx) {
            let urls: Vec<String> = validate_msg_images(&m.images)?
                .into_iter()
                .map(|(url, _, _)| url)
                .collect();
            latest_img_urls = urls.clone();
            messages.push(json!({"role": "user", "content": build_http_user_content(&text, &urls)}));
        } else {
            messages.push(json!({"role": role, "content": text}));
        }
    }

    let mut used: Vec<String> = Vec::new();
    let mut proposals: Vec<Proposal> = Vec::new();
    let mut uninstall_proposals: Vec<UninstallProposal> = Vec::new();
    let mut full_content = String::new();
    let mut allow_effort = true;
    let mut allow_tools = true;

    for _ in 0..8 {
        if cancel.load(Ordering::Relaxed) {
            return Err("已停止生成".into());
        }
        let mut body = json!({
            "model": model,
            "messages": messages,
            "stream": true
        });
        if allow_tools {
            body["tools"] = tools_schema();
            body["tool_choice"] = json!("auto");
        }
        let effort_opt = if allow_effort {
            normalize_http_effort(provider_id, &base, &st.reasoning_effort)
        } else {
            None
        };
        let sent_effort = effort_opt.is_some();
        if let Some(ref eff) = effort_opt {
            body["reasoning_effort"] = json!(eff);
        }
        let mut req = client.post(format!("{}/chat/completions", base));
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key.trim());
        }
        let mut resp = tokio::select! {
            r = req.json(&body).send() => r.map_err(|e| format!("请求失败：{}", e))?,
            _ = wait_until_cancelled(&cancel) => return Err("已停止生成".into()),
        };
        if matches!(resp.status().as_u16(), 400 | 422) && sent_effort {
            allow_effort = false;
            body.as_object_mut().map(|o| o.remove("reasoning_effort"));
            let mut retry = client.post(format!("{}/chat/completions", base));
            if !api_key.trim().is_empty() {
                retry = retry.bearer_auth(api_key.trim());
            }
            resp = tokio::select! {
                r = retry.json(&body).send() => r.map_err(|e| format!("请求失败：{}", e))?,
                _ = wait_until_cancelled(&cancel) => return Err("已停止生成".into()),
            };
        }
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            let txt = read_error_body_capped(resp).await;
            // 不支持 Function Calling 的云模型/本地小模型（如 glm-4v-flash / qwen-vl-plus / 部分 Ollama 模型）：
            // 自动降级为「只读快照 + cleaner-proposals 代码块」模式，避免直接报 HTTP 400 崩溃
            if allow_tools && used.is_empty() && is_tools_unsupported_http_error(code, &txt) {
                allow_tools = false;
                emit("tool", "cli_snapshot", &model);
                emit("status", "当前模型不支持工具调用，自动切换只读快照分析…", &model);
                let st_clone = st.clone();
                let msgs_lite: Vec<ChatMsg> = msgs
                    .iter()
                    .map(|m| ChatMsg {
                        role: m.role.clone(),
                        content: m.content.clone(),
                        images: vec![],
                    })
                    .collect();
                let moved_scan = scan_slot.take();
                let moved_deep = deep_slot.take();
                let (snap_prompt, next_scan, sc_ch, next_deep, ds_ch) =
                    tokio::task::spawn_blocking(move || {
                        let mut sc = moved_scan;
                        let mut ch = false;
                        let mut ds = moved_deep;
                        let mut dch = false;
                        let p = build_cli_prompt(&msgs_lite, &mut sc, &mut ch, &mut ds, &mut dch, &st_clone);
                        (p, sc, ch, ds, dch)
                    })
                    .await
                    .map_err(|e| e.to_string())?;
                scan_slot = next_scan;
                scan_changed = scan_changed || sc_ch;
                deep_slot = next_deep;
                deep_changed = deep_changed || ds_ch;
                used.push("cli_snapshot".into());
                messages = vec![
                    json!({
                        "role": "user",
                        "content": build_http_user_content(&snap_prompt, &latest_img_urls)
                    }),
                ];
                emit("status", "AI 正在分析哪些能放心删、哪些别碰…", &model);
                continue;
            }
            let low = txt.to_ascii_lowercase();
            let vision_hint = if request_has_images
                && (code == 400 || code == 415 || code == 422)
                && (low.contains("image")
                    || low.contains("vision")
                    || low.contains("multimodal")
                    || low.contains("content")
                    || low.contains("unsupported"))
            {
                "（当前所选模型可能不支持识图，请在对话框顶部切换支持图片的视觉模型后再试）"
            } else {
                ""
            };
            return Err(format!(
                "HTTP {} · {}{}",
                code,
                txt.chars().take(240).collect::<String>(),
                vision_hint
            ));
        }

        let mut on_event = |kind: &str, payload: &str| {
            if kind == "delta" {
                full_content.push_str(payload);
            }
            emit(kind, payload, &model);
        };
        let (turn_text, turn_reasoning, calls) =
            read_turn_response(resp, &cancel, &mut on_event).await?;

        if calls.is_empty() {
            // HTTP 模式以结构化工具调用为准；若模型未走工具调用但输出了 fenced 提案代码块，同样走全套安全核验导入，避免静默丢弃
            let (cleaned0, raw_items) = strip_fenced_proposals(&full_content);
            let (cleaned, raw_uninst) = strip_fenced_uninstalls(&cleaned0);
            let should_import_items = proposals.is_empty() && !raw_items.is_empty();
            let should_import_uninst = uninstall_proposals.is_empty() && !raw_uninst.is_empty();
            if should_import_items || should_import_uninst {
                emit("status", "正在核验路径安全与实测体积…", &model);
                let wl = st.whitelist.clone();
                let redact_on = st.redact_paths;
                let allowed_drives = requested_drives.clone();
                let mut moved_props = std::mem::take(&mut proposals);
                let mut moved_uninst = std::mem::take(&mut uninstall_proposals);
                let pair = tokio::task::spawn_blocking(move || {
                    if should_import_items {
                        propose_items_scoped(
                            &json!({ "items": raw_items }),
                            &wl,
                            redact_on,
                            &allowed_drives,
                            &mut moved_props,
                        );
                    }
                    if should_import_uninst {
                        propose_uninstall_apps(&json!({ "items": raw_uninst }), &mut moved_uninst);
                    }
                    (moved_props, moved_uninst)
                })
                .await
                .map_err(|e| e.to_string())?;
                proposals = pair.0;
                uninstall_proposals = pair.1;
            }
            let final_text = if cleaned.trim().is_empty() {
                "（模型没有返回内容）".to_string()
            } else {
                cleaned
            };
            emit("done", "", &model);
            return Ok(ChatReply {
                content: final_text,
                tools: used,
                offline: false,
                model,
                provider: provider_id.into(),
                proposals,
                uninstall_proposals,
                focus_drives,
                updated_scan: if scan_changed { scan_slot } else { None },
                updated_deep_scan: if deep_changed { deep_slot } else { None },
            });
        }

        if !full_content.is_empty() && !full_content.ends_with('\n') {
            full_content.push('\n');
            emit("delta", "\n", &model);
        }

        // 严格回传 DeepSeek Reasoner / 思考模型的 reasoning_content，防止多轮工具调用第 2 轮报 HTTP 400
        let mut asst_msg = json!({
            "role": "assistant",
            "content": if turn_text.is_empty() { Value::Null } else { json!(turn_text) },
            "tool_calls": calls
        });
        if !turn_reasoning.is_empty() {
            asst_msg["reasoning_content"] = json!(turn_reasoning);
        }
        messages.push(asst_msg);

        for call in &calls {
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            let call_id = call.get("id").and_then(|s| s.as_str()).unwrap_or("");
            let name = call
                .get("function")
                .and_then(|f| f.get("name"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .trim();
            let raw = call
                .get("function")
                .and_then(|f| f.get("arguments"))
                .and_then(|s| s.as_str())
                .unwrap_or("");
            if name.is_empty() {
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": json!({"error": "工具名称为空，已拒绝执行"}).to_string()
                }));
                continue;
            }
            let args: Value = match serde_json::from_str::<Value>(if raw.trim().is_empty() { "{}" } else { raw }) {
                Ok(v) if v.is_object() => v,
                _ => {
                    messages.push(json!({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": json!({"error": "工具参数不是合法 JSON 对象，已拒绝执行"}).to_string()
                    }));
                    continue;
                }
            };
            used.push(name.to_string());
            emit("tool", name, &model);
            let status_hint = match name {
                "get_deep_scan_summary" => "正在全盘扫描大文件与软件缓存…",
                "get_scan_summary" => "正在读取垃圾扫描结果…",
                "inspect_directory" => "正在查看目录大小与文件分布…",
                "list_installed_apps" => "正在查看已安装软件列表…",
                "disk_usage" => "正在读取各磁盘剩余空间…",
                "propose_cleanup_items" => "正在核验路径并加入左侧推荐…",
                "propose_uninstall_apps" => "正在生成官方卸载卡片…",
                _ => "正在核对磁盘信息…",
            };
            emit("status", status_hint, &model);
            let tool_name = name.to_string();
            let tool_args = args;
            let st_clone = st.clone();
            let allowed_drives = requested_drives.clone();
            let mut moved_scan = scan_slot.take();
            let mut moved_changed = scan_changed;
            let mut moved_deep = deep_slot.take();
            let mut moved_deep_changed = deep_changed;
            let mut moved_props = std::mem::take(&mut proposals);
            let mut moved_uninst = std::mem::take(&mut uninstall_proposals);
            let (out, next_scan, next_changed, next_deep, next_deep_changed, next_props, next_uninst) =
                tokio::task::spawn_blocking(move || {
                    let res = run_tool(
                        &tool_name,
                        &tool_args,
                        &mut moved_scan,
                        &mut moved_changed,
                        &mut moved_deep,
                        &mut moved_deep_changed,
                        &st_clone,
                        &allowed_drives,
                        &mut moved_props,
                        &mut moved_uninst,
                    );
                    (
                        res,
                        moved_scan,
                        moved_changed,
                        moved_deep,
                        moved_deep_changed,
                        moved_props,
                        moved_uninst,
                    )
                })
                .await
                .map_err(|e| e.to_string())?;
            scan_slot = next_scan;
            scan_changed = next_changed;
            deep_slot = next_deep;
            deep_changed = next_deep_changed;
            proposals = next_props;
            uninstall_proposals = next_uninst;
            messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": out
            }));
        }
    }

    let final_text = if full_content.is_empty() {
        let msg = "工具调用轮次过多，已中止。".to_string();
        emit("delta", &msg, &model);
        msg
    } else {
        full_content
    };
    emit("done", "", &model);
    Ok(ChatReply {
        content: final_text,
        tools: used,
        offline: false,
        model,
        provider: provider_id.into(),
        proposals,
        uninstall_proposals,
        focus_drives,
        updated_scan: if scan_changed { scan_slot } else { None },
        updated_deep_scan: if deep_changed { deep_slot } else { None },
    })
}

