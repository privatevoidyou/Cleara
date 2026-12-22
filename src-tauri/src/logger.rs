//! 轻量滚动运行日志与全局 Panic 捕获：
//! - 正式版与开发版统一落盘到 `%LOCALAPPDATA%\cleaner\logs\cleara.log`
//! - 单文件上限 2 MB，超限自动滚动为 `cleara.log.1`（总磁盘占用永不超过 4 MB）
//! - 写入前拒绝重解析点，并自动屏蔽潜在 Bearer / sk- 密钥片段

use crate::util::{has_reparse_ancestor_or_self, is_reparse_point, now_secs};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LINE_CHARS: usize = 600;

static LOG_LOCK: Mutex<()> = Mutex::new(());

pub fn log_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("cleaner")
        .join("logs")
}

pub fn log_dir_string() -> String {
    log_dir().to_string_lossy().to_string()
}

fn is_secret_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
}

fn scrub_secrets(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .take(MAX_LINE_CHARS)
        .collect();
    // 屏蔽 Bearer Token / sk- 密钥 / api_key / apikey / x-api-key（兼容 JSON 引号、URL 查询串与请求头）
    let low = s.to_ascii_lowercase();
    if !low.contains("bearer")
        && !low.contains("sk-")
        && !low.contains("api_key")
        && !low.contains("apikey")
        && !low.contains("x-api-key")
        && !low.contains("access_token")
    {
        return s;
    }
    let bytes = s.as_bytes();
    let low_bytes = low.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0usize;
    const KV_KEYS: &[&[u8]] = &[b"api_key", b"apikey", b"x-api-key", b"access_token"];

    while i < len {
        // 1) Bearer <token>（允许前面带引号或冒号）
        if i + 7 <= len && &low_bytes[i..i + 6] == b"bearer" && (bytes[i + 6] == b' ' || bytes[i + 6] == b'\t') {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok {
                out.push_str(&s[i..i + 6]);
                i += 6;
                while i < len && (bytes[i] == b' ' || bytes[i] == b'\t') {
                    out.push(bytes[i] as char);
                    i += 1;
                }
                let start_tok = i;
                while i < len && is_secret_token_char(bytes[i]) {
                    i += 1;
                }
                if i > start_tok {
                    out.push_str("[REDACTED]");
                }
                continue;
            }
        }
        // 2) sk-<8+ chars>（兼容 JSON 引号、URL 参数等任意边界）
        if i + 10 <= len && &low_bytes[i..i + 3] == b"sk-" {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok {
                let mut end = i + 3;
                while end < len && (bytes[end].is_ascii_alphanumeric() || matches!(bytes[end], b'-' | b'_')) {
                    end += 1;
                }
                if end - i >= 10 {
                    out.push_str("sk-[REDACTED]");
                    i = end;
                    continue;
                }
            }
        }
        // 3) api_key / apikey / x-api-key / access_token 后接 = 或 :（含可选引号与空白）
        let mut matched_kv = false;
        for key in KV_KEYS {
            let kl = key.len();
            if i + kl < len && &low_bytes[i..i + kl] == *key {
                let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
                if !prev_ok {
                    continue;
                }
                let mut j = i + kl;
                // 跳过 JSON 闭合引号及分隔符前的空白
                while j < len && matches!(bytes[j], b'"' | b'\'' | b' ' | b'\t') {
                    j += 1;
                }
                if j < len && (bytes[j] == b'=' || bytes[j] == b':') {
                    j += 1;
                    while j < len && matches!(bytes[j], b' ' | b'\t') {
                        j += 1;
                    }
                    let quote = if j < len && (bytes[j] == b'"' || bytes[j] == b'\'') {
                        let q = bytes[j];
                        j += 1;
                        Some(q)
                    } else {
                        None
                    };
                    let val_start = j;
                    if let Some(q) = quote {
                        while j < len && bytes[j] != q {
                            j += 1;
                        }
                    } else {
                        while j < len && is_secret_token_char(bytes[j]) {
                            j += 1;
                        }
                    }
                    if j > val_start {
                        out.push_str(&s[i..val_start]);
                        out.push_str("[REDACTED]");
                        if let Some(q) = quote {
                            if j < len && bytes[j] == q {
                                out.push(q as char);
                                j += 1;
                            }
                        }
                        i = j;
                        matched_kv = true;
                        break;
                    }
                }
            }
        }
        if matched_kv {
            continue;
        }
        let step = s[i..].chars().next().map_or(1, char::len_utf8);
        out.push_str(&s[i..i + step]);
        i += step;
    }
    out
}

fn rotate_if_needed(p: &Path) {
    let Ok(md) = std::fs::symlink_metadata(p) else {
        return;
    };
    if md.len() < MAX_LOG_BYTES {
        return;
    }
    let backup = p.with_file_name("cleara.log.1");
    if std::fs::symlink_metadata(&backup).is_ok() && !is_reparse_point(&backup) {
        let _ = std::fs::remove_file(&backup);
    }
    let _ = std::fs::rename(p, &backup);
}

pub fn write_log(level: &str, msg: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = log_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    if has_reparse_ancestor_or_self(&dir) {
        return;
    }
    let p = dir.join("cleara.log");
    if std::fs::symlink_metadata(&p).is_ok() && is_reparse_point(&p) {
        return;
    }
    rotate_if_needed(&p);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let clean = scrub_secrets(msg);
        let _ = writeln!(f, "[{}][{}] {}", now_secs(), level, clean);
    }
}

pub fn info(msg: &str) {
    write_log("INFO", msg);
}

pub fn warn(msg: &str) {
    write_log("WARN", msg);
}

pub fn error(msg: &str) {
    write_log("ERROR", msg);
}

pub fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".into()
        };
        write_log("PANIC", &format!("at {} -> {}", loc, payload));
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_bearer_and_sk_tokens() {
        let a = scrub_secrets("Authorization: Bearer supersecret123 failed");
        assert!(!a.contains("supersecret123"));
        assert!(a.contains("[REDACTED]"));
        let b = scrub_secrets("error with sk-1234567890abcdef key");
        assert!(!b.contains("1234567890abcdef"));
        let c = scrub_secrets(r#"{"Authorization":"Bearer tok_abc_999","api_key":"secret_val_42","key":"sk-abcdef12345678"}"#);
        assert!(!c.contains("tok_abc_999"), "JSON 引号里的 Bearer 必须脱敏: {c}");
        assert!(!c.contains("secret_val_42"), "JSON 里的 api_key 必须脱敏: {c}");
        assert!(!c.contains("abcdef12345678"), "JSON 引号里的 sk- 密钥必须脱敏: {c}");
        let d = scrub_secrets("https://example.com/v1?apikey=my_secret_token_99&ok=1");
        assert!(!d.contains("my_secret_token_99"), "URL 查询串里的 apikey 必须脱敏: {d}");
    }
}
