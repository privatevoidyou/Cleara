use crate::model::Settings;
use crate::util::{atomic_write_bytes, dpapi_decrypt_string, dpapi_encrypt_string};
use std::path::PathBuf;
use std::sync::Mutex;

const DPAPI_PREFIX: &str = "dpapi:";
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
        .join("settings.json")
}

pub fn mask_key_hint(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 4 {
        "已保存".into()
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        if trimmed.starts_with("sk-") {
            format!("sk-...{tail}")
        } else {
            format!("...{tail}")
        }
    }
}

pub fn sanitize_for_ui(mut s: Settings) -> Settings {
    let has = !s.api_key.trim().is_empty();
    s.has_api_key = has;
    s.api_key_hint = if has { mask_key_hint(&s.api_key) } else { String::new() };
    s.api_key.clear();
    s.clear_api_key = false;
    s.auto_trim_ram_cd_mins = crate::booster::normalize_auto_trim_cd_mins(s.auto_trim_ram_cd_mins);
    s
}

/// 界面读取用：返回脱敏后的设置（绝不把明文 API Key 下发给前端渲染进程）
pub fn load_for_ui() -> Settings {
    sanitize_for_ui(load())
}

/// 内部轻量读取用（如托盘读取主题/最小化开关）
pub fn load() -> Settings {
    load_strict().unwrap_or_default()
}

fn load_strict_with_preserved_unlocked() -> Result<(Settings, Option<String>), String> {
    let p = path();
    if std::fs::symlink_metadata(&p).is_ok() && crate::util::has_reparse_ancestor_or_self(&p) {
        return Err("配置文件路径包含快捷链接或目录映射，为防止配置被劫持已中止操作".into());
    }
    match std::fs::read_to_string(&p) {
        Ok(s) => {
            let mut st = serde_json::from_str::<Settings>(s.trim_start_matches('\u{feff}'))
                .map_err(|e| format!("配置文件损坏（为防止丢失白名单保护已中止操作）：{e}"))?;
            let raw_key = st.api_key.trim().to_string();
            let mut migrated_plaintext = false;
            let mut preserved_dpapi: Option<String> = None;
            if let Some(enc) = raw_key.strip_prefix(DPAPI_PREFIX) {
                match dpapi_decrypt_string(enc) {
                    Ok(plain) => st.api_key = plain,
                    Err(e) => {
                        crate::logger::warn(&format!("API Key DPAPI 解密失败（可能更换了 Windows 账户，已原样保留密文不覆盖）：{e}"));
                        preserved_dpapi = Some(raw_key);
                        st.api_key.clear();
                    }
                }
            } else if !raw_key.is_empty() {
                // 自动将历史明文 API Key 升级为 Windows DPAPI 加密存储
                st.api_key = raw_key;
                migrated_plaintext = true;
            }
            st.has_api_key = !st.api_key.is_empty();
            st.api_key_hint = mask_key_hint(&st.api_key);
            st.clear_api_key = false;
            if migrated_plaintext {
                let _ = save_unlocked_with_preserved(&st, None);
            }
            Ok((st, preserved_dpapi))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((Settings::default(), None)),
        Err(e) => Err(format!("无法读取配置文件（已保守中止操作）：{e}")),
    }
}

fn load_strict_unlocked() -> Result<Settings, String> {
    load_strict_with_preserved_unlocked().map(|(st, _)| st)
}

/// 变更操作用（fail-closed）：若配置文件存在但无法读取、是重解析点或 JSON 损坏，绝不静默丢弃白名单
pub fn load_strict() -> Result<Settings, String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_strict_unlocked()
}

fn save_unlocked_with_preserved(s: &Settings, preserved_dpapi: Option<&str>) -> Result<(), String> {
    let p = path();
    let mut disk = s.clone();
    let trimmed_key = disk.api_key.trim().to_string();
    disk.api_key = if trimmed_key.is_empty() {
        if !disk.clear_api_key {
            preserved_dpapi.unwrap_or("").to_string()
        } else {
            String::new()
        }
    } else if trimmed_key.starts_with(DPAPI_PREFIX) {
        trimmed_key
    } else {
        let enc = dpapi_encrypt_string(&trimmed_key)?;
        format!("{DPAPI_PREFIX}{enc}")
    };
    disk.has_api_key = false;
    disk.api_key_hint.clear();
    disk.clear_api_key = false;
    let txt = serde_json::to_string_pretty(&disk).map_err(|e| e.to_string())?;
    atomic_write_bytes(&p, txt.as_bytes())
}

#[allow(dead_code)]
pub fn save(s: &Settings) -> Result<(), String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_unlocked_with_preserved(s, None)
}

/// 规范化某个模式下的有效接口地址（支持 Magpie / CC Switch / Ollama / LM Studio 留空走本机默认端口）
pub fn effective_endpoint_url(mode: &str, base_url: &str) -> String {
    let trimmed = base_url.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    match mode {
        "magpie" => crate::agents::magpie_default_url(),
        "ccswitch" => crate::agents::ccswitch_default_url(),
        "ollama" => "http://127.0.0.1:11434/v1".into(),
        "lmstudio" => "http://127.0.0.1:1234/v1".into(),
        _ => String::new(),
    }
}

/// 判断两个接口地址的协议+主机+端口是否发生变化（仅双方均为空或源完全一致时视为未变，防止空地址跳过校验误发 API Key）
pub fn endpoint_origin_changed(old_url: &str, new_url: &str) -> bool {
    let norm = |u: &str| -> String {
        let low = u.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("https://").or_else(|| low.strip_prefix("http://")) {
            let scheme = if low.starts_with("https://") { "https://" } else { "http://" };
            let auth_end = rest.find(&['/', '?', '#'][..]).unwrap_or(rest.len());
            format!("{}{}", scheme, &rest[..auth_end])
        } else {
            low
        }
    };
    let a = norm(old_url);
    let b = norm(new_url);
    if a.is_empty() && b.is_empty() {
        return false;
    }
    a != b
}

/// 前端提交保存设置时，合并磁盘已加密的 API Key（fail-closed：配置文件损坏时不静默覆盖；域名/源变更自动清空旧钥匙）
pub fn merge_and_save_from_ui(mut incoming: Settings) -> Result<Settings, String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (prev, preserved_dpapi) = load_strict_with_preserved_unlocked()?;
    let prev_eff = effective_endpoint_url(&prev.mode, &prev.base_url);
    let next_eff = effective_endpoint_url(&incoming.mode, &incoming.base_url);
    let mut keep_preserved: Option<&str> = None;
    if incoming.clear_api_key {
        incoming.api_key.clear();
    } else if incoming.api_key.trim().is_empty() {
        if endpoint_origin_changed(&prev_eff, &next_eff) {
            incoming.api_key.clear();
        } else {
            incoming.api_key = prev.api_key;
            if incoming.api_key.is_empty() {
                keep_preserved = preserved_dpapi.as_deref();
            }
        }
    } else {
        incoming.api_key = incoming.api_key.trim().to_string();
    }
    incoming.clear_api_key = false;
    // 保留后端记录的最新检查更新时间戳，避免界面保存其他设置时将其回退覆盖
    if incoming.last_update_check_at < prev.last_update_check_at {
        incoming.last_update_check_at = prev.last_update_check_at;
    }
    save_unlocked_with_preserved(&incoming, keep_preserved)?;
    Ok(sanitize_for_ui(incoming))
}

/// 单锁原子更新界面/模型偏好，防止并发覆盖白名单或抹掉不可解密的 DPAPI 密文
pub fn patch_ui_prefs(
    theme: Option<String>,
    language: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
) -> Result<Settings, String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (mut st, preserved_dpapi) = load_strict_with_preserved_unlocked()?;
    if let Some(t) = theme {
        st.theme = t;
    }
    if let Some(l) = language {
        st.language = crate::util::normalize_language(&l);
    }
    if let Some(m) = model {
        st.model = m;
    }
    if let Some(e) = reasoning_effort {
        st.reasoning_effort = e;
    }
    save_unlocked_with_preserved(&st, preserved_dpapi.as_deref())?;
    Ok(sanitize_for_ui(st))
}

/// 单锁原子更新「内存 ≥ 90% 自动整理」冷却 CD（分钟：0=关闭 | 5 | 10），绝不破坏白名单或 DPAPI 密文
pub fn set_auto_trim_ram_cd_mins(mins: u32) -> Result<Settings, String> {
    let norm = crate::booster::normalize_auto_trim_cd_mins(mins);
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (mut st, preserved_dpapi) = load_strict_with_preserved_unlocked()?;
    st.auto_trim_ram_cd_mins = norm;
    save_unlocked_with_preserved(&st, preserved_dpapi.as_deref())?;
    Ok(sanitize_for_ui(st))
}

/// 在成功完成一次版本检查后持久化当前 Unix 秒时间戳（用于 24 小时自动检查节流，且保留原 DPAPI 密文）
pub fn record_update_checked_now() -> u64 {
    let now = crate::util::now_secs();
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok((mut cur, preserved_dpapi)) = load_strict_with_preserved_unlocked() {
        cur.last_update_check_at = now;
        let _ = save_unlocked_with_preserved(&cur, preserved_dpapi.as_deref());
    }
    now
}

/// 规范化单条白名单路径（去空白、统一反斜杠、去末尾多余斜杠、过滤无效占位文案）
pub fn normalize_whitelist_entry(raw: &str) -> Option<String> {
    let mut s = raw.trim().replace('/', "\\");
    if s.is_empty() || s == "—" || s == "-" || s.contains('\0') {
        return None;
    }
    if let Some((left, _)) = s.split_once('→') {
        s = left.trim().to_string();
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    if s.is_empty() {
        return None;
    }
    let looks_env = s.starts_with('%') && s[1..].contains('%');
    let bytes = s.as_bytes();
    let looks_drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'\\';
    if !looks_env && !looks_drive {
        return None;
    }
    Some(s)
}

fn wl_key(s: &str) -> String {
    let mut norm = s.trim().replace('/', "\\").to_ascii_lowercase();
    while norm.len() > 3 && norm.ends_with('\\') {
        norm.pop();
    }
    norm
}

/// 单锁原子追加白名单路径（保留现有 API Key / DPAPI 密文），返回更新后的脱敏设置与实际新增项
pub fn add_whitelist_paths(raw_paths: &[String]) -> Result<(Settings, Vec<String>), String> {
    let mut candidates: Vec<String> = Vec::new();
    for raw in raw_paths {
        if let Some(norm) = normalize_whitelist_entry(raw) {
            let k = wl_key(&norm);
            if !candidates.iter().any(|x| wl_key(x) == k) {
                candidates.push(norm);
            }
        }
    }
    if candidates.is_empty() {
        return Err("没有可加入白名单的有效目录或文件路径".into());
    }
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (mut st, preserved_dpapi) = load_strict_with_preserved_unlocked()?;
    let mut added = Vec::new();
    for c in candidates {
        let k = wl_key(&c);
        if !st.whitelist.iter().any(|x| wl_key(x) == k) {
            st.whitelist.push(c.clone());
            added.push(c);
        }
    }
    if !added.is_empty() {
        save_unlocked_with_preserved(&st, preserved_dpapi.as_deref())?;
    }
    Ok((sanitize_for_ui(st), added))
}

/// 单锁原子移出白名单路径（用于「不再提示」后点击 Toast 一键撤销）
pub fn remove_whitelist_paths(raw_paths: &[String]) -> Result<Settings, String> {
    let remove_keys: Vec<String> = raw_paths
        .iter()
        .filter_map(|r| normalize_whitelist_entry(r))
        .map(|n| wl_key(&n))
        .collect();
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (mut st, preserved_dpapi) = load_strict_with_preserved_unlocked()?;
    if !remove_keys.is_empty() {
        let before = st.whitelist.len();
        st.whitelist.retain(|x| !remove_keys.contains(&wl_key(x)));
        if st.whitelist.len() != before {
            save_unlocked_with_preserved(&st, preserved_dpapi.as_deref())?;
        }
    }
    Ok(sanitize_for_ui(st))
}

pub fn config_path() -> String {
    path().to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_origin_changed_rejects_empty_to_arbitrary_url() {
        assert!(!endpoint_origin_changed("", ""));
        assert!(endpoint_origin_changed("", "https://evil.example/v1"));
        assert!(endpoint_origin_changed("https://api.openai.com/v1", ""));
        assert!(!endpoint_origin_changed("https://api.openai.com/v1/models", "https://api.openai.com/v1/chat"));
        assert!(endpoint_origin_changed("https://api.openai.com/v1", "https://api.deepseek.com/v1"));
    }

    #[test]
    fn normalize_whitelist_entry_filters_placeholders_and_cleans_slashes() {
        assert_eq!(
            normalize_whitelist_entry("  D:/Tools/Cache///  ").as_deref(),
            Some(r"D:\Tools\Cache")
        );
        assert_eq!(
            normalize_whitelist_entry(r"%APPDATA%\MyApp\").as_deref(),
            Some(r"%APPDATA%\MyApp")
        );
        assert_eq!(
            normalize_whitelist_entry(r"C:\Users\a\Desktop\foo.lnk → C:\Missing\a.exe").as_deref(),
            Some(r"C:\Users\a\Desktop\foo.lnk")
        );
        assert_eq!(normalize_whitelist_entry("—"), None);
        assert_eq!(normalize_whitelist_entry("系统回收站（全部磁盘）"), None);
        assert_eq!(normalize_whitelist_entry("   "), None);
    }
}
