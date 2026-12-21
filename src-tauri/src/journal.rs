//! 事务日志：每次清理写一条 JSONL，记录删了什么、跳过什么、失败样本与是否提权；
//! 超出条目或体积上限时自动原子裁剪保留最新记录，防止长期日用无限膨胀。

use crate::model::JournalEntry;
use crate::util::{atomic_write_bytes, has_reparse_ancestor_or_self, is_reparse_point};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_JOURNAL_BYTES: u64 = 2 * 1024 * 1024;
const KEEP_RECENT_ENTRIES: usize = 600;

static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
        .join("journal.jsonl")
}

fn compact_if_needed(p: &Path) {
    let Ok(md) = std::fs::symlink_metadata(p) else {
        return;
    };
    if md.len() <= MAX_JOURNAL_BYTES {
        return;
    }
    let Ok(s) = std::fs::read_to_string(p) else {
        return;
    };
    let lines: Vec<&str> = s.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.len() <= KEEP_RECENT_ENTRIES {
        return;
    }
    let start = lines.len().saturating_sub(KEEP_RECENT_ENTRIES);
    let mut compacted = String::new();
    for line in &lines[start..] {
        compacted.push_str(line);
        compacted.push('\n');
    }
    let _ = atomic_write_bytes(p, compacted.as_bytes());
}

pub fn append(entries: &[JournalEntry]) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = path();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        if has_reparse_ancestor_or_self(dir) {
            return Err("日志父目录包含重解析点，已拒绝写入".into());
        }
    }
    if std::fs::symlink_metadata(&p).is_ok() && is_reparse_point(&p) {
        return Err("事务日志文件为重解析点，已拒绝写入".into());
    }
    let mut buf = String::new();
    for e in entries {
        let line = serde_json::to_string(e).map_err(|e| e.to_string())?;
        buf.push_str(&line);
        buf.push('\n');
    }
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
        .map_err(|e| e.to_string())?;
    f.write_all(buf.as_bytes()).map_err(|e| e.to_string())?;
    drop(f);
    compact_if_needed(&p);
    Ok(())
}

pub fn list() -> Vec<JournalEntry> {
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = path();
    if !p.exists() || has_reparse_ancestor_or_self(&p) {
        return vec![];
    }
    let Ok(s) = std::fs::read_to_string(p) else {
        return vec![];
    };
    let all: Vec<JournalEntry> = s
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<JournalEntry>(l).ok())
        .collect();
    if all.len() > KEEP_RECENT_ENTRIES {
        all[all.len() - KEEP_RECENT_ENTRIES..].to_vec()
    } else {
        all
    }
}

pub fn clear() -> Result<(), String> {
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = path();
    if let Some(dir) = p.parent() {
        if dir.exists() && has_reparse_ancestor_or_self(dir) {
            return Err("日志父目录包含重解析点，已拒绝清空".into());
        }
    }
    if std::fs::symlink_metadata(&p).is_ok() {
        if is_reparse_point(&p) {
            return Err("事务日志文件为重解析点，已拒绝删除".into());
        }
        std::fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn file_path() -> String {
    path().to_string_lossy().to_string()
}
