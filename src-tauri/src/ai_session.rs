//! AI 推荐清单与对话历史本地持久化（独立模块，原子落盘 + 路径重检 + 容量上限裁剪）
//!
//! - 落盘位置：`%APPDATA%\cleaner\ai_session.json`（与 `settings.json` / `journal.jsonl` 同目录）
//! - 读取时强制复检每条 `Proposal`：必须仍通过 `chat::agent_path_allowed`、磁盘路径真实存在、
//!   不在最新用户白名单中，并重新校验风险等级，彻底防止历史旧建议绕过当前安全边界。
//! - 对话记录上限保留最近 40 条、单条上限 16,000 字符，且仅存轻量 `imageCount` 不存大图 Base64。

use crate::model::{AiSessionSnapshot, PersistedChatMsg, Proposal};
use crate::util::{
    atomic_write_bytes, has_reparse_ancestor_or_self, is_reparse_point, now_secs, WhitelistMatcher,
};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const SESSION_SCHEMA_VERSION: u32 = 1;
const MAX_PERSISTED_MESSAGES: usize = 40;
const MAX_PERSISTED_PROPOSALS: usize = 80;
const MAX_MSG_CHARS: usize = 16_000;
const MAX_SESSION_FILE_BYTES: u64 = 4 * 1024 * 1024;

static AI_SESSION_LOCK: Mutex<()> = Mutex::new(());

fn default_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
        .join("ai_session.json")
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push_str("…");
    out
}

fn sanitize_messages(raw: Vec<PersistedChatMsg>) -> Vec<PersistedChatMsg> {
    let mut cleaned: Vec<PersistedChatMsg> = Vec::new();
    for mut m in raw {
        if m.id == "welcome" {
            continue;
        }
        let role = match m.role.as_str() {
            "me" | "user" => "me",
            "ai" | "assistant" => "ai",
            _ => continue,
        };
        m.role = role.to_string();
        m.content = truncate_chars(m.content.trim(), MAX_MSG_CHARS);
        if m.content.is_empty() && m.image_count == 0 && m.proposals.is_empty() && m.uninstall_proposals.is_empty() {
            continue;
        }
        if m.id.trim().is_empty() {
            m.id = format!("hist_{}", cleaned.len());
        }
        if m.tools.len() > 24 {
            m.tools.truncate(24);
        }
        if m.proposals.len() > MAX_PERSISTED_PROPOSALS {
            m.proposals.truncate(MAX_PERSISTED_PROPOSALS);
        }
        cleaned.push(m);
    }
    if cleaned.len() > MAX_PERSISTED_MESSAGES {
        let start = cleaned.len() - MAX_PERSISTED_MESSAGES;
        cleaned = cleaned.split_off(start);
    }
    cleaned
}

/// 快速判断目录下是否存在至少 1 个普通非符号链接文件（命中首个文件立即返回，上限遍历 256 项防卡顿）
pub fn dir_has_any_regular_file(root: &Path, max_depth: usize) -> bool {
    let mut visited = 0usize;
    for entry in walkdir::WalkDir::new(root)
        .max_depth(max_depth)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| !crate::util::entry_is_reparse(e))
        .filter_map(|e| e.ok())
    {
        visited += 1;
        if visited > 256 {
            // 目录层级很深且尚未见底，保守视作非空避免启动扫描耗时
            return true;
        }
        if entry.file_type().is_file() && !entry.path_is_symlink() {
            return true;
        }
    }
    false
}

fn sanitize_proposals_for_load(raw: Vec<Proposal>, whitelist: &[String]) -> Vec<Proposal> {
    let matcher = WhitelistMatcher::compile(whitelist);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Proposal> = Vec::new();
    for mut p in raw {
        let path_trim = p.path.trim().to_string();
        if path_trim.is_empty() || p.id.trim().is_empty() {
            continue;
        }
        if !crate::chat::agent_path_allowed(&path_trim) {
            continue;
        }
        let path_obj = Path::new(&path_trim);
        if !path_obj.exists() || has_reparse_ancestor_or_self(path_obj) {
            continue;
        }
        if path_obj.is_dir() && !dir_has_any_regular_file(path_obj, 6) {
            continue;
        }
        if matcher.matches_strict(path_obj) {
            continue;
        }
        let key = path_trim.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        p.path = path_trim;
        p.risk = crate::chat::sanitize_proposal_risk(&p.path, &p.risk);
        out.push(p);
        if out.len() >= MAX_PERSISTED_PROPOSALS {
            break;
        }
    }
    out
}

fn cap_proposals_for_save(raw: &[Proposal]) -> Vec<Proposal> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Proposal> = Vec::new();
    for p in raw {
        let path_trim = p.path.trim();
        if path_trim.is_empty() || p.id.trim().is_empty() {
            continue;
        }
        let key = path_trim.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        out.push(p.clone());
        if out.len() >= MAX_PERSISTED_PROPOSALS {
            break;
        }
    }
    out
}

fn read_raw_unlocked(p: &Path) -> AiSessionSnapshot {
    if !p.exists() || has_reparse_ancestor_or_self(p) {
        return AiSessionSnapshot {
            version: SESSION_SCHEMA_VERSION,
            ..Default::default()
        };
    }
    if let Ok(md) = std::fs::symlink_metadata(p) {
        if !md.file_type().is_file() || md.len() > MAX_SESSION_FILE_BYTES {
            return AiSessionSnapshot {
                version: SESSION_SCHEMA_VERSION,
                ..Default::default()
            };
        }
    }
    let Ok(txt) = std::fs::read_to_string(p) else {
        return AiSessionSnapshot {
            version: SESSION_SCHEMA_VERSION,
            ..Default::default()
        };
    };
    serde_json::from_str::<AiSessionSnapshot>(txt.trim_start_matches('\u{feff}')).unwrap_or(
        AiSessionSnapshot {
            version: SESSION_SCHEMA_VERSION,
            ..Default::default()
        },
    )
}

fn write_raw_unlocked(p: &Path, snap: &AiSessionSnapshot) -> Result<(), String> {
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        if has_reparse_ancestor_or_self(dir) {
            return Err("会话数据父目录包含快捷链接/目录映射，已拒绝写入".into());
        }
    }
    if std::fs::symlink_metadata(p).is_ok() && is_reparse_point(p) {
        return Err("会话数据文件为快捷链接/目录映射，已拒绝写入".into());
    }
    let bytes = serde_json::to_vec_pretty(snap).map_err(|e| e.to_string())?;
    atomic_write_bytes(p, &bytes)
}

fn load_sanitized_at(p: &Path, whitelist: &[String]) -> AiSessionSnapshot {
    let raw = read_raw_unlocked(p);
    let orig_prop_len = raw.proposals.len();
    let messages = sanitize_messages(raw.messages);
    let proposals = sanitize_proposals_for_load(raw.proposals, whitelist);
    let snap = AiSessionSnapshot {
        version: SESSION_SCHEMA_VERSION,
        updated_at: raw.updated_at,
        messages,
        proposals,
    };
    // 若启动校验剔除了已删除或已加白名单的过期建议，顺手静默回写瘦身
    if snap.proposals.len() != orig_prop_len && p.exists() {
        let _ = write_raw_unlocked(p, &snap);
    }
    snap
}

fn save_messages_at(p: &Path, messages: Vec<PersistedChatMsg>) -> Result<(), String> {
    let mut cur = read_raw_unlocked(p);
    cur.version = SESSION_SCHEMA_VERSION;
    cur.updated_at = now_secs();
    cur.messages = sanitize_messages(messages);
    write_raw_unlocked(p, &cur)
}

fn save_proposals_at(p: &Path, proposals: &[Proposal]) -> Result<(), String> {
    let mut cur = read_raw_unlocked(p);
    cur.version = SESSION_SCHEMA_VERSION;
    cur.updated_at = now_secs();
    cur.proposals = cap_proposals_for_save(proposals);
    write_raw_unlocked(p, &cur)
}

/// 读取并严格复检持久化的 AI 对话与推荐清单
pub fn load_sanitized(whitelist: &[String]) -> AiSessionSnapshot {
    let _g = AI_SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_sanitized_at(&default_path(), whitelist)
}

/// 原子保存 AI 对话历史（保留已保存的推荐清单不动）
pub fn save_messages(messages: Vec<PersistedChatMsg>) -> Result<(), String> {
    let _g = AI_SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_messages_at(&default_path(), messages)
}

/// 清空 AI 对话历史（保留左侧推荐清单不动）
pub fn clear_messages() -> Result<(), String> {
    save_messages(Vec::new())
}

/// 原子保存当前有效的 AI 推荐清单（保留对话历史不动）
pub fn save_proposals(proposals: &[Proposal]) -> Result<(), String> {
    let _g = AI_SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_proposals_at(&default_path(), proposals)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_temp_dir(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "cleara_ai_session_{}_{}",
            tag,
            crate::util::random_token_hex()
        ));
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    fn sample_proposal(id: &str, path: &str, risk: &str) -> Proposal {
        Proposal {
            id: id.into(),
            name: "测试建议".into(),
            path: path.into(),
            tot: "10.0 MB".into(),
            mb: 10.0,
            files: 3,
            risk: risk.into(),
            why: "AI 推荐 · 测试".into(),
        }
    }

    #[test]
    fn messages_cap_at_40_and_preserve_image_count() {
        let dir = mk_temp_dir("cap40");
        let file = dir.join("ai_session.json");
        let mut msgs = vec![PersistedChatMsg {
            id: "welcome".into(),
            role: "ai".into(),
            content: "欢迎".into(),
            ..Default::default()
        }];
        for i in 0..55 {
            msgs.push(PersistedChatMsg {
                id: format!("m_{i}"),
                role: if i % 2 == 0 { "me" } else { "ai" }.into(),
                content: format!("第 {i} 条消息"),
                image_count: if i == 54 { 2 } else { 0 },
                ..Default::default()
            });
        }
        save_messages_at(&file, msgs).unwrap();
        let loaded = load_sanitized_at(&file, &[]);
        assert_eq!(loaded.messages.len(), MAX_PERSISTED_MESSAGES);
        assert_eq!(loaded.messages.first().unwrap().id, "m_15");
        assert_eq!(loaded.messages.last().unwrap().id, "m_54");
        assert_eq!(loaded.messages.last().unwrap().image_count, 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_revalidates_proposals_against_existence_whitelist_and_forbidden_paths() {
        let dir = mk_temp_dir("reval");
        let file = dir.join("ai_session.json");
        let valid_cache = dir.join("AppData").join("Cache").join("sub");
        let empty_cache = dir.join("AppData").join("Cache").join("empty_after_clean");
        let whitelisted_cache = dir.join("AppData").join("Cache").join("keep_me");
        let git_project = dir.join("MyUnknownProject");
        std::fs::create_dir_all(&valid_cache).unwrap();
        std::fs::write(valid_cache.join("a.tmp"), b"hello").unwrap();
        std::fs::create_dir_all(&empty_cache).unwrap();
        std::fs::create_dir_all(&whitelisted_cache).unwrap();
        std::fs::write(whitelisted_cache.join("k.tmp"), b"keep").unwrap();
        std::fs::create_dir_all(git_project.join(".git")).unwrap();
        std::fs::write(git_project.join("README.md"), b"doc").unwrap();
        let missing = dir.join("AppData").join("Cache").join("deleted_already");

        let props = vec![
            sample_proposal("p_ok", &valid_cache.to_string_lossy(), "safe"),
            sample_proposal("p_empty", &empty_cache.to_string_lossy(), "safe"),
            sample_proposal("p_wl", &whitelisted_cache.to_string_lossy(), "safe"),
            sample_proposal("p_missing", &missing.to_string_lossy(), "safe"),
            sample_proposal("p_win", r"C:\Windows\System32", "safe"),
            sample_proposal("p_git", &git_project.to_string_lossy(), "safe"),
        ];
        save_proposals_at(&file, &props).unwrap();

        let wl = vec![whitelisted_cache.to_string_lossy().to_string()];
        let loaded = load_sanitized_at(&file, &wl);
        assert_eq!(loaded.proposals.len(), 2);
        assert!(loaded.proposals.iter().all(|p| p.id != "p_empty"));
        let p_ok = loaded.proposals.iter().find(|p| p.id == "p_ok").unwrap();
        assert_eq!(p_ok.risk, "safe");
        // 含 .git 的项目目录即使历史落盘标了 safe，加载时也强制降级为 caution
        let p_git = loaded.proposals.iter().find(|p| p.id == "p_git").unwrap();
        assert_eq!(p_git.risk, "caution");
        assert_eq!(
            crate::chat::sanitize_proposal_risk(r"D:\MyWork\ClientProject", "safe"),
            "caution"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
