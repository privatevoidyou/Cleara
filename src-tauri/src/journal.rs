//! 事务日志与累计清理统计：
//! - 每次清理写一条 JSONL，记录删了什么、跳过什么、失败样本与是否提权；
//! - 超出条目或体积上限时自动原子裁剪保留最新 600 条，防止长期日用无限膨胀；
//! - 单独维护轻量化 `clean_stats.json` 累计统计，避免日志裁剪或清空后丢失历史总释放空间。

use crate::model::{CleanStats, JournalEntry};
use crate::util::{atomic_write_bytes, has_reparse_ancestor_or_self, is_reparse_point};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_JOURNAL_BYTES: u64 = 2 * 1024 * 1024;
const KEEP_RECENT_ENTRIES: usize = 600;

static JOURNAL_LOCK: Mutex<()> = Mutex::new(());

fn base_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
}

fn path() -> PathBuf {
    base_dir().join("journal.jsonl")
}

fn stats_path() -> PathBuf {
    base_dir().join("clean_stats.json")
}

fn read_all_entries_unlocked(p: &Path) -> Vec<JournalEntry> {
    if !p.exists() || has_reparse_ancestor_or_self(p) {
        return vec![];
    }
    let Ok(s) = std::fs::read_to_string(p) else {
        return vec![];
    };
    s.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<JournalEntry>(l).ok())
        .collect()
}

fn aggregate_entries(entries: &[JournalEntry]) -> CleanStats {
    let mut stats = CleanStats::default();
    let mut batches: HashSet<&str> = HashSet::new();
    for e in entries {
        if !e.batch_id.is_empty() {
            batches.insert(e.batch_id.as_str());
        }
        stats.total_bytes = stats.total_bytes.saturating_add(e.bytes);
        stats.total_files = stats.total_files.saturating_add(e.files);
        if e.delete_mode.eq_ignore_ascii_case("recycle") {
            stats.recycle_bytes = stats.recycle_bytes.saturating_add(e.bytes);
        } else {
            stats.permanent_bytes = stats.permanent_bytes.saturating_add(e.bytes);
        }
        if e.time > 0 {
            if stats.first_clean_at == 0 || e.time < stats.first_clean_at {
                stats.first_clean_at = e.time;
            }
            if e.time > stats.last_clean_at {
                stats.last_clean_at = e.time;
            }
        }
    }
    stats.total_batches = batches.len() as u64;
    stats
}

fn save_stats_unlocked(sp: &Path, stats: &CleanStats) {
    if let Some(dir) = sp.parent() {
        if std::fs::create_dir_all(dir).is_err() || has_reparse_ancestor_or_self(dir) {
            return;
        }
    }
    if std::fs::symlink_metadata(sp).is_ok() && is_reparse_point(sp) {
        return;
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(stats) {
        let _ = atomic_write_bytes(sp, &bytes);
    }
}

fn load_or_bootstrap_stats_unlocked(jp: &Path, sp: &Path) -> CleanStats {
    if sp.exists() && !has_reparse_ancestor_or_self(sp) {
        if let Ok(txt) = std::fs::read_to_string(sp) {
            if let Ok(st) = serde_json::from_str::<CleanStats>(txt.trim_start_matches('\u{feff}')) {
                return st;
            }
        }
    }
    let existing = read_all_entries_unlocked(jp);
    let stats = aggregate_entries(&existing);
    if !existing.is_empty() {
        save_stats_unlocked(sp, &stats);
    }
    stats
}

fn apply_entries_to_stats(stats: &mut CleanStats, entries: &[JournalEntry]) {
    let mut new_batches: HashSet<&str> = HashSet::new();
    for e in entries {
        if !e.batch_id.is_empty() {
            new_batches.insert(e.batch_id.as_str());
        }
        stats.total_bytes = stats.total_bytes.saturating_add(e.bytes);
        stats.total_files = stats.total_files.saturating_add(e.files);
        if e.delete_mode.eq_ignore_ascii_case("recycle") {
            stats.recycle_bytes = stats.recycle_bytes.saturating_add(e.bytes);
        } else {
            stats.permanent_bytes = stats.permanent_bytes.saturating_add(e.bytes);
        }
        if e.time > 0 {
            if stats.first_clean_at == 0 || e.time < stats.first_clean_at {
                stats.first_clean_at = e.time;
            }
            if e.time > stats.last_clean_at {
                stats.last_clean_at = e.time;
            }
        }
    }
    let batch_inc = if new_batches.is_empty() && !entries.is_empty() {
        1
    } else {
        new_batches.len() as u64
    };
    stats.total_batches = stats.total_batches.saturating_add(batch_inc);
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

fn append_at(jp: &Path, sp: &Path, entries: &[JournalEntry]) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    if let Some(dir) = jp.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        if has_reparse_ancestor_or_self(dir) {
            return Err("日志父目录包含快捷链接/目录映射，已拒绝写入".into());
        }
    }
    if std::fs::symlink_metadata(jp).is_ok() && is_reparse_point(jp) {
        return Err("事务日志文件为快捷链接/目录映射，已拒绝写入".into());
    }
    // 写入新条目之前先加载或从历史日志引导统计，避免重复累计
    let mut stats = load_or_bootstrap_stats_unlocked(jp, sp);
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
        .open(jp)
        .map_err(|e| e.to_string())?;
    f.write_all(buf.as_bytes()).map_err(|e| e.to_string())?;
    drop(f);
    apply_entries_to_stats(&mut stats, entries);
    save_stats_unlocked(sp, &stats);
    compact_if_needed(jp);
    Ok(())
}

pub fn append(entries: &[JournalEntry]) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    append_at(&path(), &stats_path(), entries)
}

pub fn list() -> Vec<JournalEntry> {
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let all = read_all_entries_unlocked(&path());
    if all.len() > KEEP_RECENT_ENTRIES {
        all[all.len() - KEEP_RECENT_ENTRIES..].to_vec()
    } else {
        all
    }
}

pub fn get_stats() -> CleanStats {
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_or_bootstrap_stats_unlocked(&path(), &stats_path())
}

pub fn clear() -> Result<(), String> {
    let _g = JOURNAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let jp = path();
    let sp = stats_path();
    // 清空详细日志前若尚未落盘累计统计，先固化一份，避免清空日志后丢失累计释放总量
    let _ = load_or_bootstrap_stats_unlocked(&jp, &sp);
    if let Some(dir) = jp.parent() {
        if dir.exists() && has_reparse_ancestor_or_self(dir) {
            return Err("日志父目录包含快捷链接/目录映射，已拒绝清空".into());
        }
    }
    if std::fs::symlink_metadata(&jp).is_ok() {
        if is_reparse_point(&jp) {
            return Err("事务日志文件为快捷链接/目录映射，已拒绝删除".into());
        }
        std::fs::remove_file(&jp).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn file_path() -> String {
    path().to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_entry(batch: &str, time: u64, bytes: u64, files: u64, mode: &str) -> JournalEntry {
        JournalEntry {
            batch_id: batch.into(),
            time,
            item_id: format!("it_{batch}_{bytes}"),
            item_name: "测试缓存".into(),
            cat: "sys".into(),
            files,
            bytes,
            skipped: 0,
            failed: 0,
            elevated: false,
            delete_mode: mode.into(),
            sample: vec![],
            failed_sample: vec![],
        }
    }

    #[test]
    fn stats_bootstrap_from_legacy_journal_and_increment_without_double_counting() {
        let dir = std::env::temp_dir().join(format!(
            "cleara_journal_stats_{}",
            crate::util::random_token_hex()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let jp = dir.join("journal.jsonl");
        let sp = dir.join("clean_stats.json");

        // 模拟旧版只存在 journal.jsonl、尚无 clean_stats.json
        let legacy1 = mk_entry("b1", 1000, 500_000, 5, "permanent");
        let legacy2 = mk_entry("b1", 1000, 300_000, 3, "permanent");
        let legacy_txt = format!(
            "{}\n{}\n",
            serde_json::to_string(&legacy1).unwrap(),
            serde_json::to_string(&legacy2).unwrap()
        );
        std::fs::write(&jp, legacy_txt).unwrap();

        // 新增一个回收站批次：应先从旧日志引导 800_000 / 8 / 1 批，再叠加新批次不重复计算
        let new_e = mk_entry("b2", 2000, 200_000, 2, "recycle");
        append_at(&jp, &sp, &[new_e]).unwrap();

        let st = load_or_bootstrap_stats_unlocked(&jp, &sp);
        assert_eq!(st.total_bytes, 1_000_000);
        assert_eq!(st.total_files, 10);
        assert_eq!(st.total_batches, 2);
        assert_eq!(st.permanent_bytes, 800_000);
        assert_eq!(st.recycle_bytes, 200_000);
        assert_eq!(st.first_clean_at, 1000);
        assert_eq!(st.last_clean_at, 2000);

        // 即使清空 journal.jsonl，累计统计依然完整保留
        let _ = std::fs::remove_file(&jp);
        let st_after = load_or_bootstrap_stats_unlocked(&jp, &sp);
        assert_eq!(st_after.total_bytes, 1_000_000);
        assert_eq!(st_after.total_batches, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
