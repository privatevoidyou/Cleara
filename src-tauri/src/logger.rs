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

fn scrub_secrets(raw: &str) -> String {
    let mut s: String = raw
        .chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .take(MAX_LINE_CHARS)
        .collect();
    // 屏蔽常见 Bearer Token / sk- 密钥，绝不写入本地日志
    let low = s.to_ascii_lowercase();
    if low.contains("bearer ") || low.contains("sk-") || low.contains("api_key") || low.contains("apikey") {
        let mut words: Vec<String> = Vec::new();
        let mut hide_next = false;
        for w in s.split_whitespace() {
            let wl = w.to_ascii_lowercase();
            if hide_next {
                words.push("[REDACTED]".into());
                hide_next = false;
                continue;
            }
            if wl == "bearer" {
                words.push(w.to_string());
                hide_next = true;
            } else if wl.starts_with("sk-") && w.len() >= 10 {
                words.push("sk-[REDACTED]".into());
            } else {
                words.push(w.to_string());
            }
        }
        s = words.join(" ");
    }
    s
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
    }
}
