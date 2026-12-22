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

fn load_strict_unlocked() -> Result<Settings, String> {
    let p = path();
    if std::fs::symlink_metadata(&p).is_ok() && crate::util::has_reparse_ancestor_or_self(&p) {
        return Err("配置文件路径包含重解析点，为防止配置被劫持已中止操作".into());
    }
    match std::fs::read_to_string(&p) {
        Ok(s) => {
            let mut st = serde_json::from_str::<Settings>(s.trim_start_matches('\u{feff}'))
                .map_err(|e| format!("配置文件损坏（为防止丢失白名单保护已中止操作）：{e}"))?;
            let raw_key = st.api_key.trim().to_string();
            let mut migrated_plaintext = false;
            if let Some(enc) = raw_key.strip_prefix(DPAPI_PREFIX) {
                match dpapi_decrypt_string(enc) {
                    Ok(plain) => st.api_key = plain,
                    Err(e) => {
                        crate::logger::warn(&format!("API Key DPAPI 解密失败（可能更换了 Windows 账户）：{e}"));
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
                let _ = save_unlocked(&st);
            }
            Ok(st)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(format!("无法读取配置文件（已保守中止操作）：{e}")),
    }
}

/// 变更操作用（fail-closed）：若配置文件存在但无法读取、是重解析点或 JSON 损坏，绝不静默丢弃白名单
pub fn load_strict() -> Result<Settings, String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_strict_unlocked()
}

fn save_unlocked(s: &Settings) -> Result<(), String> {
    let p = path();
    let mut disk = s.clone();
    let trimmed_key = disk.api_key.trim().to_string();
    disk.api_key = if trimmed_key.is_empty() {
        String::new()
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

pub fn save(s: &Settings) -> Result<(), String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_unlocked(s)
}

/// 判断两个接口地址的协议+主机+端口是否发生变化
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
    !a.is_empty() && !b.is_empty() && a != b
}

/// 前端提交保存设置时，合并磁盘已加密的 API Key（避免前端无明文覆盖丢钥匙，同时域名变更自动清空旧钥匙）
pub fn merge_and_save_from_ui(mut incoming: Settings) -> Result<Settings, String> {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let prev = load_strict_unlocked().unwrap_or_default();
    if incoming.clear_api_key {
        incoming.api_key.clear();
    } else if incoming.api_key.trim().is_empty() {
        if endpoint_origin_changed(&prev.base_url, &incoming.base_url) {
            incoming.api_key.clear();
        } else {
            incoming.api_key = prev.api_key;
        }
    } else {
        incoming.api_key = incoming.api_key.trim().to_string();
    }
    incoming.clear_api_key = false;
    // 保留后端记录的最新检查更新时间戳，避免界面保存其他设置时将其回退覆盖
    if incoming.last_update_check_at < prev.last_update_check_at {
        incoming.last_update_check_at = prev.last_update_check_at;
    }
    save_unlocked(&incoming)?;
    Ok(sanitize_for_ui(incoming))
}

/// 在成功完成一次版本检查后持久化当前 Unix 秒时间戳（用于 24 小时自动检查节流）
pub fn record_update_checked_now() -> u64 {
    let now = crate::util::now_secs();
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(mut cur) = load_strict_unlocked() {
        cur.last_update_check_at = now;
        let _ = save_unlocked(&cur);
    }
    now
}

pub fn config_path() -> String {
    path().to_string_lossy().to_string()
}
