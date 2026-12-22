//! 软件卸载残留注册表扫描与安全清理（独立模块）
//!
//! 仅认定同时满足以下 4 项严格条件的 Uninstall 子键为「可安全移除的失效卸载残留」：
//! 1. 具备 DisplayName，且非系统组件（SystemComponent != 1、无 ParentKeyName、非 WindowsInstaller / 系统补丁 / 运行库 / 驱动）
//! 2. InstallLocation 为本地固定磁盘绝对路径、所在盘符当前在线且目录明确不存在
//! 3. 不存在仍可用的卸载程序（UninstallString / QuietUninstallString 指向的本地程序不存在，且非 msiexec / rundll32 等系统卸载命令）
//! 4. 清理前实时二次核验上述全部条件，仅删除对应单个 Uninstall 叶子子键，绝不波及任何正常软件

use crate::exec;
use crate::model::{
    AppResidualDir, CleanAppResidualsResult, CleanLeftoversResult, JournalEntry, UninstallLeftover,
};
use crate::util::{
    entry_is_reparse, expand_env, fmt_size, has_reparse_ancestor_or_self, is_cloud_attr,
    is_fixed_drive_letter, is_protected_root_or_library, random_token_hex, strict_path_string,
    validate_local_abs_path, SyncRootMatcher, WhitelistMatcher,
};
use std::collections::HashSet;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;
use winreg::enums::*;
use winreg::RegKey;

const UNINSTALL_ROOTS: &[(&str, winreg::HKEY, &str, &str, &str, bool)] = &[
    (
        "hkcu",
        HKEY_CURRENT_USER,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        "user",
        "当前用户安装记录",
        false,
    ),
    (
        "hklm",
        HKEY_LOCAL_MACHINE,
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        "machine",
        "系统安装记录 (64 位)",
        true,
    ),
    (
        "hklm32",
        HKEY_LOCAL_MACHINE,
        r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        "machine",
        "系统安装记录 (32 位)",
        true,
    ),
];

fn read_str(k: &RegKey, name: &str) -> String {
    k.get_value::<String, _>(name).unwrap_or_default()
}

fn read_u32(k: &RegKey, name: &str) -> u32 {
    k.get_value::<u32, _>(name).unwrap_or(0)
}

fn normalize_loc(raw: &str) -> String {
    let mut s = expand_env(raw.trim())
        .trim()
        .trim_matches('"')
        .replace('/', "\\");
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn extract_cmd_exe(raw: &str) -> String {
    let expanded = expand_env(raw.trim());
    let s = expanded.trim();
    if s.is_empty() {
        return String::new();
    }
    if let Some(rest) = s.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").trim().to_string();
    }
    let low = s.to_ascii_lowercase();
    if Path::new(s).is_file() {
        return s.to_string();
    }
    for (idx, b) in s.as_bytes().iter().enumerate() {
        if b.is_ascii_whitespace() {
            let cand = s[..idx].trim();
            let cl = cand.to_ascii_lowercase();
            if cl.ends_with(".exe") || cl.ends_with(".cmd") || cl.ends_with(".bat") || cl.ends_with(".msi") {
                return cand.to_string();
            }
        }
    }
    if low.ends_with(".exe") || low.ends_with(".cmd") || low.ends_with(".bat") || low.ends_with(".msi") {
        return s.to_string();
    }
    s.split_whitespace().next().unwrap_or("").to_string()
}

fn is_system_or_runtime_entry(name: &str, publisher: &str, key_name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let p = publisher.to_ascii_lowercase();
    let k = key_name.to_ascii_lowercase();
    if k.starts_with("kb") || n.contains("security update") || n.contains("update for microsoft") {
        return true;
    }
    if p.contains("microsoft corporation")
        && (n.contains("visual c++")
            || n.contains(".net")
            || n.contains("windows")
            || n.contains("edge webview")
            || n.contains("directx")
            || n.contains("onedrive")
            || n.contains("office"))
    {
        return true;
    }
    [
        "windows driver package",
        "realtek",
        "intel(r) ",
        "amd chipset",
        "nvidia graphics driver",
        "vulkan run time",
        "microsoft visual c++",
        "microsoft .net",
        "microsoft windows",
    ]
    .iter()
    .any(|kw| n.contains(kw))
}

fn uninstaller_still_alive(uninstall_cmd: &str) -> bool {
    let trimmed = uninstall_cmd.trim();
    if trimmed.is_empty() {
        return false;
    }
    let exe = extract_cmd_exe(trimmed);
    let low = exe.to_ascii_lowercase();
    let base = Path::new(&low)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&low);
    // MSI / 系统内置卸载器可能在 InstallLocation 外部依然有效，保守不当作死残留
    if matches!(
        base,
        "msiexec.exe" | "msiexec" | "rundll32.exe" | "rundll32" | "cmd.exe" | "powershell.exe"
    ) {
        return true;
    }
    if exe.contains('\\') || exe.contains(':') {
        Path::new(&exe).exists()
    } else {
        true
    }
}

fn is_definitive_orphan_entry(
    key_name: &str,
    name: &str,
    publisher: &str,
    system_component: u32,
    windows_installer: u32,
    parent_key_name: &str,
    install_loc_raw: &str,
    uninstall_cmd: &str,
) -> Option<String> {
    if name.trim().is_empty() || system_component != 0 || windows_installer != 0 || !parent_key_name.trim().is_empty() {
        return None;
    }
    if is_system_or_runtime_entry(name, publisher, key_name) {
        return None;
    }
    let loc = normalize_loc(install_loc_raw);
    if loc.len() < 4 || loc.as_bytes().get(1) != Some(&b':') || loc.as_bytes().get(2) != Some(&b'\\') {
        return None;
    }
    let drv_ch = loc.chars().next()?;
    if !is_fixed_drive_letter(drv_ch) {
        return None;
    }
    let root = format!("{}\\", &loc[..2]);
    if !Path::new(&root).exists() {
        return None;
    }
    if Path::new(&loc).exists() {
        return None;
    }
    if uninstaller_still_alive(uninstall_cmd) {
        return None;
    }
    Some(loc)
}

fn is_safe_subkey_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('\\')
        && !name.contains('/')
        && !name.contains('\0')
}

/// 扫描全部可安全清理的失效软件卸载注册表残留
pub fn list_uninstall_leftovers() -> Vec<UninstallLeftover> {
    let elevated = crate::win::is_elevated();
    let mut out = Vec::new();
    for &(tag, hive, sub_path, scope, loc_label, req_admin) in UNINSTALL_ROOTS {
        let root = RegKey::predef(hive);
        let Ok(base) = root.open_subkey(sub_path) else {
            continue;
        };
        for key_name in base.enum_keys().flatten() {
            if !is_safe_subkey_name(&key_name) {
                continue;
            }
            let Ok(sub) = base.open_subkey(&key_name) else {
                continue;
            };
            let name = read_str(&sub, "DisplayName").trim().to_string();
            let publisher = read_str(&sub, "Publisher");
            let sys_comp = read_u32(&sub, "SystemComponent");
            let win_inst = read_u32(&sub, "WindowsInstaller");
            let parent = read_str(&sub, "ParentKeyName");
            let loc_raw = read_str(&sub, "InstallLocation");
            let uninst_cmd = {
                let q = read_str(&sub, "QuietUninstallString");
                if !q.trim().is_empty() {
                    q
                } else {
                    read_str(&sub, "UninstallString")
                }
            };
            let Some(loc) = is_definitive_orphan_entry(
                &key_name,
                &name,
                &publisher,
                sys_comp,
                win_inst,
                &parent,
                &loc_raw,
                &uninst_cmd,
            ) else {
                continue;
            };
            out.push(UninstallLeftover {
                id: format!("uninst:{}:{}", tag, key_name),
                name,
                location: loc,
                uninstall_cmd: uninst_cmd.trim().to_string(),
                scope: scope.into(),
                location_label: loc_label.into(),
                needs_admin: req_admin && !elevated,
            });
        }
    }
    out.sort_by(|a, b| {
        a.needs_admin
            .cmp(&b.needs_admin)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

/// 严格二次核验后删除指定的失效卸载注册表残留项（ids 为空时清理全部当前有权限的失效残留）
pub fn clean_uninstall_leftovers(ids: &[String]) -> CleanLeftoversResult {
    let want_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let clean_all = want_set.is_empty();
    let elevated = crate::win::is_elevated();
    let mut deleted_count = 0usize;
    let mut skipped_admin_count = 0usize;
    let mut failed: Vec<(String, String)> = Vec::new();

    for &(tag, hive, sub_path, _, _, req_admin) in UNINSTALL_ROOTS {
        let root = RegKey::predef(hive);
        let Ok(read_base) = root.open_subkey(sub_path) else {
            continue;
        };
        let mut to_delete: Vec<(String, String)> = Vec::new();
        for key_name in read_base.enum_keys().flatten() {
            if !is_safe_subkey_name(&key_name) {
                continue;
            }
            let id = format!("uninst:{}:{}", tag, key_name);
            if !clean_all && !want_set.contains(id.as_str()) {
                continue;
            }
            let Ok(sub) = read_base.open_subkey(&key_name) else {
                continue;
            };
            let name = read_str(&sub, "DisplayName").trim().to_string();
            let publisher = read_str(&sub, "Publisher");
            let sys_comp = read_u32(&sub, "SystemComponent");
            let win_inst = read_u32(&sub, "WindowsInstaller");
            let parent = read_str(&sub, "ParentKeyName");
            let loc_raw = read_str(&sub, "InstallLocation");
            let uninst_cmd = {
                let q = read_str(&sub, "QuietUninstallString");
                if !q.trim().is_empty() {
                    q
                } else {
                    read_str(&sub, "UninstallString")
                }
            };
            if is_definitive_orphan_entry(
                &key_name,
                &name,
                &publisher,
                sys_comp,
                win_inst,
                &parent,
                &loc_raw,
                &uninst_cmd,
            )
            .is_none()
            {
                continue;
            }
            if req_admin && !elevated {
                skipped_admin_count += 1;
                continue;
            }
            to_delete.push((key_name, name));
        }
        drop(read_base);

        if to_delete.is_empty() {
            continue;
        }
        let write_base = match root.open_subkey_with_flags(sub_path, KEY_WRITE | DELETE | KEY_READ) {
            Ok(k) => k,
            Err(e) => {
                for (_, nm) in to_delete {
                    failed.push((nm, format!("打开注册表项失败：{e}")));
                }
                continue;
            }
        };
        for (key_name, disp_name) in to_delete {
            match write_base.delete_subkey_all(&key_name) {
                Ok(_) => deleted_count += 1,
                Err(e) => failed.push((disp_name, format!("移除失败：{e}"))),
            }
        }
    }

    let remaining = list_uninstall_leftovers();
    let message = if deleted_count > 0 && skipped_admin_count > 0 {
        format!(
            "已清除 {} 项失效卸载残留；另有 {} 项系统级残留需点击「按需提权」后清理",
            deleted_count, skipped_admin_count
        )
    } else if deleted_count > 0 {
        format!("已彻底清除 {} 项已卸载软件的失效残留记录", deleted_count)
    } else if skipped_admin_count > 0 {
        format!(
            "这 {} 项属于系统级安装记录，请先点击「按需提权」后再清理",
            skipped_admin_count
        )
    } else if !failed.is_empty() {
        format!("清理卸载残留失败：{}", failed[0].1)
    } else {
        "当前没有可清理的失效卸载残留".into()
    };

    CleanLeftoversResult {
        deleted_count,
        skipped_admin_count,
        failed,
        remaining,
        message,
    }
}

// ======================= 卸载后磁盘残留目录精准追扫与安全清理 =======================

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

/// 严禁当作独立软件残留名匹配的宽泛目录名或大厂公共父目录名（防卸载微信/QQ 误扫整个 Tencent 或 Microsoft）
const RESIDUAL_GENERIC_STOPWORDS: &[&str] = &[
    "app", "apps", "application", "applications", "bin", "client", "common", "company", "core",
    "data", "default", "desktop", "documents", "downloads", "driver", "drivers", "files", "game",
    "games", "helper", "install", "installer", "launcher", "lib", "local", "locallow", "logs",
    "media", "microsoft", "music", "nvidia", "amd", "intel", "google", "apple", "adobe", "tencent",
    "alibaba", "bytedance", "huawei", "xiaomi", "lenovo", "asus", "dell", "hp", "acer", "netease",
    "mihoyo", "blizzard", "valve", "steam", "epic", "program", "programs", "programdata",
    "roaming", "runtime", "sdk", "service", "services", "setup", "shared", "software", "store",
    "system", "system32", "temp", "tmp", "tool", "tools", "update", "updater", "user", "users",
    "utility", "utils", "video", "videos", "windows", "cache", "config", "settings", "profiles",
    "code", "vscode", "cursor", "python", "node", "nodejs", "git", "docker", "rust", "cargo",
    "java", "jdk", "jre", "chrome", "edge", "firefox", "wechat", "weixin", "discord", "slack",
    "office", "teams", "zoom", "telegram", "obsidian", "notion", "spotify",
];

/// 判断路径是否为公共容器目录（绝不能当作单个软件的独立残留目录）
fn is_shared_container_dir(clean_path: &str) -> bool {
    let low = clean_path.trim_end_matches('\\').to_ascii_lowercase();
    let parts: Vec<&str> = low.split('\\').filter(|s| !s.is_empty()).collect();
    // 盘符根或一级目录（如 C:\ / D:\Games / C:\Program Files）绝对禁止
    if parts.len() <= 2 {
        return true;
    }
    if parts.len() == 3 {
        let p1 = parts[1];
        let p2 = parts[2];
        // 如 C:\Program Files\Tencent、C:\ProgramData\Microsoft、C:\Users\Alice 等公共根
        if matches!(
            p1,
            "users" | "windows" | "program files" | "program files (x86)" | "programdata"
        ) {
            if p1 == "users" || p1 == "windows" {
                return true;
            }
            if RESIDUAL_GENERIC_STOPWORDS.contains(&p2) {
                return true;
            }
        }
        // D:\Tools\Apps、D:\Software\Common 等公共工具集合父目录
        if matches!(p1, "tools" | "software" | "games" | "apps" | "downloads")
            && RESIDUAL_GENERIC_STOPWORDS.contains(&p2)
        {
            return true;
        }
    }
    // AppData\Local / Roaming / LocalLow / Programs 本体绝不允许
    if low.ends_with("\\appdata")
        || low.ends_with("\\appdata\\local")
        || low.ends_with("\\appdata\\roaming")
        || low.ends_with("\\appdata\\locallow")
        || low.ends_with("\\appdata\\local\\programs")
        || low.ends_with("\\appdata\\local\\temp")
        || low.ends_with("\\appdata\\local\\packages")
    {
        return true;
    }
    false
}

/// 从展示名称中提取规范化的软件基础目录名（去除末尾版本号与架构后缀）
fn normalize_app_candidate_token(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return None;
    }
    for suffix in [
        "(64-bit)", "(32-bit)", "(x64)", "(x86)", "64-bit", "32-bit", "x64", "x86", "for windows",
    ] {
        let low = s.to_ascii_lowercase();
        if let Some(pos) = low.rfind(suffix) {
            if pos + suffix.len() == low.len() {
                s = s[..pos].trim().to_string();
            }
        }
    }
    // 去掉尾部纯版本号（如 "v1.2.3" / "2.0.1" / "2024"）
    let tokens: Vec<&str> = s.split_whitespace().collect();
    let mut end = tokens.len();
    while end > 1 {
        let last = tokens[end - 1].trim_start_matches(['v', 'V']);
        let is_ver = !last.is_empty()
            && last
                .chars()
                .all(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '_'));
        if is_ver {
            end -= 1;
        } else {
            break;
        }
    }
    let clean = tokens[..end]
        .join(" ")
        .trim_matches(|c: char| matches!(c, ' ' | '-' | '_' | '.' | '（' | '）' | '(' | ')'))
        .to_string();
    if clean.chars().count() < 3 {
        return None;
    }
    if clean.contains('\\') || clean.contains('/') || clean.contains(':') || clean.contains("..") {
        return None;
    }
    let low = clean.to_ascii_lowercase();
    if RESIDUAL_GENERIC_STOPWORDS.contains(&low.as_str()) {
        return None;
    }
    Some(clean)
}

fn candidate_vendor_folder(publisher: &str) -> Option<String> {
    let trimmed = publisher
        .trim()
        .trim_end_matches([',', '.'])
        .to_string();
    if trimmed.chars().count() < 3 {
        return None;
    }
    let mut stripped = trimmed.clone();
    for corp in [
        " corporation", " corp.", " corp", " inc.", " inc", " ltd.", " ltd", " co., ltd.",
        " co., ltd", " llc", " technology", " technologies", " software", " 有限公司",
        " 科技有限公司", " 股份有限公司",
    ] {
        let low = stripped.to_ascii_lowercase();
        if low.ends_with(corp) && stripped.len() > corp.len() + 2 {
            stripped = stripped[..stripped.len() - corp.len()].trim().to_string();
        }
    }
    if stripped.chars().count() < 3
        || stripped.contains('\\')
        || stripped.contains('/')
        || stripped.contains(':')
        || stripped.contains("..")
    {
        return None;
    }
    let low = stripped.to_ascii_lowercase();
    if matches!(low.as_str(), "microsoft" | "windows" | "unknown" | "default") {
        return None;
    }
    Some(stripped)
}

fn measure_residual_dir(
    dir: &Path,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
    deadline: Instant,
) -> (u64, u64) {
    let mut files = 0u64;
    let mut bytes = 0u64;
    let walker = WalkDir::new(dir)
        .max_depth(8)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            let ep = e.path();
            if entry_is_reparse(e) || sync.matches_fast(ep) || matcher.matches_fast(ep) {
                return false;
            }
            if e.depth() > 0 && e.file_type().is_dir() {
                if let Some(s) = strict_path_string(ep) {
                    if exec::forbidden_reason_clean_fast(&s).is_some() {
                        return false;
                    }
                }
            }
            true
        });

    for entry in walker.filter_map(|e| e.ok()) {
        if Instant::now() >= deadline || files >= 12_000 {
            break;
        }
        if !entry.file_type().is_file() || entry.path_is_symlink() {
            continue;
        }
        let ep = entry.path();
        if let Some(s) = strict_path_string(ep) {
            if exec::forbidden_reason_clean_fast(&s).is_some() {
                continue;
            }
        }
        if let Ok(md) = entry.metadata() {
            let attrs = md.file_attributes();
            if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                continue;
            }
            files += 1;
            bytes = bytes.saturating_add(md.len());
        }
    }
    (files, bytes)
}

fn is_safe_residual_dir_with_roots(
    raw_path: &str,
    live_app_roots: &HashSet<String>,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
) -> Option<String> {
    let clean = validate_local_abs_path(raw_path).ok()?;
    let drv_ch = clean.chars().next()?;
    if !is_fixed_drive_letter(drv_ch) {
        return None;
    }
    let root_drive = format!("{}\\", &clean[..2]);
    if !Path::new(&root_drive).exists() {
        return None;
    }
    if is_shared_container_dir(&clean)
        || is_protected_root_or_library(&clean, true)
        || exec::forbidden_reason(&clean).is_some()
    {
        return None;
    }
    let p = Path::new(&clean);
    if !p.is_dir()
        || has_reparse_ancestor_or_self(p)
        || sync.matches_strict(p)
        || matcher.matches_strict(p)
    {
        return None;
    }
    // 若该目录仍属于任何当前「仍然安装着」的软件，严禁当作残留清理
    if crate::chat::is_installed_app_root(&clean, live_app_roots) {
        return None;
    }
    Some(clean)
}

fn installed_app_name_tokens() -> HashSet<String> {
    let mut out = HashSet::new();
    for app in crate::win::installed_apps() {
        if let Some(tok) = normalize_app_candidate_token(&app.name) {
            out.insert(tok.to_ascii_lowercase());
            let compact: String = tok.chars().filter(|c| !c.is_whitespace()).collect();
            if compact.chars().count() >= 3 {
                out.insert(compact.to_ascii_lowercase());
            }
        }
    }
    out
}

/// 卸载软件后精准追扫磁盘残留目录（仅匹配原安装目录及同名 AppData / ProgramData 子目录，严防误伤其他仍在使用的软件）
pub fn scan_app_residuals(
    app_name: &str,
    publisher: &str,
    install_location: &str,
    whitelist: &[String],
) -> Vec<AppResidualDir> {
    let live_roots = crate::chat::installed_app_roots_pub();
    let live_tokens = installed_app_name_tokens();
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    scan_app_residuals_with_ctx_and_tokens(
        app_name,
        publisher,
        install_location,
        &live_roots,
        &live_tokens,
        &matcher,
        &sync,
    )
}

#[cfg(test)]
fn scan_app_residuals_with_ctx(
    app_name: &str,
    publisher: &str,
    install_location: &str,
    live_roots: &HashSet<String>,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
) -> Vec<AppResidualDir> {
    scan_app_residuals_with_ctx_and_tokens(
        app_name,
        publisher,
        install_location,
        live_roots,
        &HashSet::new(),
        matcher,
        sync,
    )
}

fn scan_app_residuals_with_ctx_and_tokens(
    app_name: &str,
    publisher: &str,
    install_location: &str,
    live_roots: &HashSet<String>,
    live_tokens: &HashSet<String>,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
) -> Vec<AppResidualDir> {
    let total_deadline = Instant::now() + Duration::from_millis(3200);
    let mut seen: HashSet<String> = HashSet::new();
    let mut candidates: Vec<(String, &'static str, &'static str, String)> = Vec::new();

    // 1. 优先检查原安装目录本身（须已不在当前已安装软件列表中，且非公共容器）
    let loc_norm = normalize_loc(install_location);
    if !loc_norm.is_empty() {
        if let Some(clean) = is_safe_residual_dir_with_roots(&loc_norm, live_roots, matcher, sync) {
            let key = clean.to_ascii_lowercase();
            if seen.insert(key) {
                candidates.push((
                    clean,
                    "install_dir",
                    "原安装目录残留",
                    format!("「{}」卸载后遗留的原安装目录（已确认当前无其他在用软件位于此目录）", app_name.trim()),
                ));
            }
        }
    }

    // 2. 构造精确的软件名候选（绝不使用宽泛词、单独厂商名，或仍被其他在用版本占用的同名 token）
    let mut names: Vec<String> = Vec::new();
    let mut push_name = |raw: &str| {
        if let Some(tok) = normalize_app_candidate_token(raw) {
            let low = tok.to_ascii_lowercase();
            if !live_tokens.contains(&low) && !names.iter().any(|x| x.to_ascii_lowercase() == low) {
                names.push(tok.clone());
            }
            let compact: String = tok.chars().filter(|c| !c.is_whitespace()).collect();
            let clow = compact.to_ascii_lowercase();
            if compact.chars().count() >= 3
                && clow != low
                && !live_tokens.contains(&clow)
                && !RESIDUAL_GENERIC_STOPWORDS.contains(&clow.as_str())
                && !names.iter().any(|x| x.eq_ignore_ascii_case(&compact))
            {
                names.push(compact);
            }
        }
    };
    push_name(app_name);
    if !loc_norm.is_empty() {
        if let Some(leaf) = Path::new(&loc_norm).file_name().and_then(|s| s.to_str()) {
            push_name(leaf);
        }
    }

    let vendor = candidate_vendor_folder(publisher);
    let mut probe_bases: Vec<(PathBuf, &'static str, &'static str)> = Vec::new();
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(&la);
        probe_bases.push((p.clone(), "appdata_cache", "软件缓存与配置残留"));
        probe_bases.push((p.join("Programs"), "install_dir", "用户安装目录残留"));
    }
    if let Ok(ad) = std::env::var("APPDATA") {
        probe_bases.push((PathBuf::from(ad), "appdata_cache", "软件配置与数据残留"));
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        probe_bases.push((PathBuf::from(pd), "program_data", "公共数据残留"));
    }

    for (base, kind, kind_label) in &probe_bases {
        if !base.is_dir() {
            continue;
        }
        for nm in &names {
            let direct = base.join(nm);
            if direct.is_dir() {
                if let Some(clean) = is_safe_residual_dir_with_roots(
                    &direct.to_string_lossy(),
                    live_roots,
                    matcher,
                    sync,
                ) {
                    let key = clean.to_ascii_lowercase();
                    if seen.insert(key) {
                        candidates.push((
                            clean,
                            *kind,
                            *kind_label,
                            format!("与已卸载软件「{}」同名的残留数据/缓存目录", app_name.trim()),
                        ));
                    }
                }
            }
            if let Some(ref v) = vendor {
                if !v.eq_ignore_ascii_case(nm) {
                    let nested = base.join(v).join(nm);
                    if nested.is_dir() {
                        if let Some(clean) = is_safe_residual_dir_with_roots(
                            &nested.to_string_lossy(),
                            live_roots,
                            matcher,
                            sync,
                        ) {
                            let key = clean.to_ascii_lowercase();
                            if seen.insert(key) {
                                candidates.push((
                                    clean,
                                    *kind,
                                    *kind_label,
                                    format!("厂商「{}」下已卸载软件「{}」的残留目录", v, app_name.trim()),
                                ));
                            }
                        }
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    for (idx, (path, kind, kind_label, reason)) in candidates.into_iter().enumerate() {
        let now = Instant::now();
        if now >= total_deadline {
            break;
        }
        // 单候选限时 900ms，防止首个超大目录耗尽预算导致后续候选被饿死成 0 字节
        let per_cand_deadline = (now + Duration::from_millis(900)).min(total_deadline);
        let (files, bytes) = measure_residual_dir(Path::new(&path), matcher, sync, per_cand_deadline);
        // 缓存类目录若为 0 字节空壳且非原安装目录则不打扰用户；原安装目录即使是空壳也展示出来帮用户删净
        if files == 0 && kind != "install_dir" {
            continue;
        }
        out.push(AppResidualDir {
            id: format!("res_{}", idx),
            path,
            kind: kind.into(),
            kind_label: kind_label.into(),
            size_bytes: bytes,
            size_text: if bytes > 0 { fmt_size(bytes) } else { "空目录".into() },
            files,
            reason,
        });
    }

    out.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.path.cmp(&b.path)));
    out
}

fn remove_strictly_empty_dir_tree(root: &Path, matcher: &WhitelistMatcher, sync: &SyncRootMatcher) -> usize {
    if !root.is_dir() || has_reparse_ancestor_or_self(root) || sync.matches_strict(root) || matcher.matches_strict(root) {
        return 0;
    }
    let mut dirs: Vec<PathBuf> = Vec::new();
    for entry in WalkDir::new(root)
        .max_depth(8)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_dir() && !entry_is_reparse(&entry) {
            dirs.push(entry.into_path());
        }
    }
    // 从最深子目录向上尝试移除空壳（std::fs::remove_dir 仅在目录严格为空时成功，绝不会删非空目录）
    dirs.sort_by(|a, b| b.as_os_str().len().cmp(&a.as_os_str().len()));
    let mut removed = 0usize;
    for d in dirs {
        if std::fs::remove_dir(&d).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// 安全清理用户核对勾选的卸载后磁盘残留目录（默认移入回收站，全量复检系统红线、在用软件与白名单）
pub fn clean_app_residuals(
    paths: &[String],
    delete_mode: &str,
    app_name: &str,
    whitelist: &[String],
) -> Result<CleanAppResidualsResult, String> {
    let mode_owned = crate::job::validate_delete_mode(delete_mode)?;
    let mode = mode_owned.as_str();
    if paths.is_empty() {
        return Err("请至少勾选一个残留目录".into());
    }

    let live_roots = crate::chat::installed_app_roots_pub();
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();

    let mut valid_dirs: Vec<String> = Vec::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();
    for raw in paths {
        let Some(clean) = is_safe_residual_dir_with_roots(raw, &live_roots, &matcher, &sync) else {
            continue;
        };
        if seen_dirs.insert(clean.to_ascii_lowercase()) {
            valid_dirs.push(clean);
        }
    }
    if valid_dirs.is_empty() {
        return Err("所选残留目录已不存在、位于白名单或受系统安全保护，已跳过".into());
    }

    let mut file_targets: Vec<(String, Option<crate::util::FileIdentity>)> = Vec::new();
    let mut size_map: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
    let mut seen_files: HashSet<String> = HashSet::new();

    for d in &valid_dirs {
        let walker = WalkDir::new(d)
            .max_depth(10)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|e| {
                let ep = e.path();
                if entry_is_reparse(e) || sync.matches_fast(ep) || matcher.matches_fast(ep) {
                    return false;
                }
                if e.depth() > 0 && e.file_type().is_dir() {
                    if let Some(s) = strict_path_string(ep) {
                        if exec::forbidden_reason_clean_fast(&s).is_some() {
                            return false;
                        }
                    }
                }
                true
            });

        for entry in walker.filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() || entry.path_is_symlink() {
                continue;
            }
            let ep = entry.path();
            let Some(ep_str) = strict_path_string(ep) else {
                continue;
            };
            if exec::forbidden_reason_clean_fast(&ep_str).is_some() {
                continue;
            }
            if let Ok(md) = entry.metadata() {
                let attrs = md.file_attributes();
                if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                    continue;
                }
                let key = ep_str.to_ascii_lowercase();
                if seen_files.insert(key.clone()) {
                    size_map.insert(key, md.len());
                    let ident = crate::util::object_identity(ep);
                    file_targets.push((ep_str, ident));
                }
            }
        }
    }

    let outcome = if file_targets.is_empty() {
        exec::DeleteOutcome::default()
    } else if mode == "permanent" {
        exec::delete_permanently_checked_with_progress(
            &file_targets,
            whitelist,
            None,
            &mut |_, _, _| {},
        )
    } else {
        exec::delete_to_recycle_bin_checked_with_progress(
            &file_targets,
            whitelist,
            None,
            &mut |_, _, _| {},
        )
    };

    let mut freed_bytes = 0u64;
    for df in &outcome.deleted {
        let k = df.to_ascii_lowercase();
        freed_bytes = freed_bytes.saturating_add(size_map.get(&k).copied().unwrap_or(0));
    }

    let bounds: Vec<(String, bool)> = valid_dirs.iter().map(|d| (d.clone(), true)).collect();
    let mut removed_dirs = exec::prune_empty_dirs_after_delete(&outcome.deleted, &bounds, whitelist);
    // 同步清理已为空壳的残留目录本身
    for d in &valid_dirs {
        removed_dirs += remove_strictly_empty_dir_tree(Path::new(d), &matcher, &sync);
    }

    let deleted_files = outcome.deleted.len() as u64;
    let skipped_count = outcome.skipped.len() as u64;
    let failed_count = outcome.failed.len() as u64;

    if deleted_files > 0 {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let label = if app_name.trim().is_empty() {
            "卸载后残留目录".to_string()
        } else {
            format!("{} 卸载残留目录", app_name.trim())
        };
        let entry = JournalEntry {
            batch_id: random_token_hex()[..8].to_string(),
            time: now,
            item_id: "app_residual".into(),
            item_name: label,
            cat: "app".into(),
            files: deleted_files,
            bytes: freed_bytes,
            skipped: skipped_count,
            failed: failed_count,
            elevated: crate::win::is_elevated(),
            delete_mode: mode.into(),
            sample: valid_dirs.iter().take(4).cloned().collect(),
            failed_sample: outcome
                .failed
                .iter()
                .take(3)
                .map(|(p, r)| format!("{p}（{r}）"))
                .collect(),
        };
        let _ = crate::journal::append(&[entry]);
    }

    let message = if deleted_files > 0 {
        if mode == "recycle" {
            format!(
                "已将 {} 个残留文件（{}）安全移入回收站",
                deleted_files,
                fmt_size(freed_bytes)
            )
        } else {
            format!(
                "已彻底清理 {} 个残留文件，释放 {}",
                deleted_files,
                fmt_size(freed_bytes)
            )
        }
    } else if removed_dirs > 0 {
        format!("已清理 {} 个遗留空文件夹", removed_dirs)
    } else if skipped_count > 0 {
        format!("有 {} 个残留文件正被程序占用，已安全跳过（重启电脑后再试即可）", skipped_count)
    } else if failed_count > 0 {
        format!("部分残留清理失败（{} 个文件），请检查权限后重试", failed_count)
    } else {
        "未发现可清理的残留文件".into()
    };

    Ok(CleanAppResidualsResult {
        deleted_files,
        freed_bytes,
        removed_dirs,
        skipped_count,
        failed_count,
        delete_mode: mode.into(),
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orphan_filter_blocks_system_components_msiexec_and_existing_paths() {
        let existing_dir = std::env::temp_dir();
        let existing_str = existing_dir.to_string_lossy().to_string();
        // 存在的目录绝不判定为残留
        assert!(is_definitive_orphan_entry(
            "AppA",
            "AppA",
            "Vendor",
            0,
            0,
            "",
            &existing_str,
            r"C:\NonExistent\uninst.exe"
        )
        .is_none());

        let missing = existing_dir
            .join(format!("cleara_missing_app_{}", crate::util::random_token_hex()))
            .to_string_lossy()
            .to_string();
        // msiexec 卸载器保守跳过
        assert!(is_definitive_orphan_entry(
            "AppB",
            "AppB",
            "Vendor",
            0,
            0,
            "",
            &missing,
            "MsiExec.exe /X{11111111-1111-1111-1111-111111111111}"
        )
        .is_none());
        // Microsoft 运行库 / 系统组件保守跳过
        assert!(is_definitive_orphan_entry(
            "VCRedist",
            "Microsoft Visual C++ 2022 Redistributable",
            "Microsoft Corporation",
            0,
            0,
            "",
            &missing,
            ""
        )
        .is_none());
        // 明确缺失目录且卸载器不存在的普通第三方软件允许识别为残留
        assert_eq!(
            is_definitive_orphan_entry(
                "OldGame",
                "OldGame",
                "Indie",
                0,
                0,
                "",
                &missing,
                &format!(r"{}\uninstall.exe", missing)
            ),
            Some(missing)
        );
    }

    #[test]
    fn residual_scanner_blocks_shared_containers_and_live_apps_while_finding_isolated_dir() {
        // 公共容器与大厂根目录绝不能被选中
        assert!(is_shared_container_dir(r"C:\Program Files"));
        assert!(is_shared_container_dir(r"C:\Program Files\Tencent"));
        assert!(is_shared_container_dir(r"C:\Users\Alice\AppData\Roaming"));
        assert!(is_shared_container_dir(r"C:\Users\Alice\AppData\Local\Programs"));
        assert!(!is_shared_container_dir(r"C:\Program Files\DemoRemovedApp"));

        // 宽泛词不能作为候选目录名
        assert!(normalize_app_candidate_token("Tencent").is_none());
        assert!(normalize_app_candidate_token("Tools").is_none());
        assert_eq!(
            normalize_app_candidate_token("SuperNotes 2.4.1 (64-bit)").as_deref(),
            Some("SuperNotes")
        );

        let base = std::env::temp_dir().join(format!("cleara_res_test_{}", random_token_hex()));
        let residual_dir = base.join("DemoRemovedApp");
        std::fs::create_dir_all(&residual_dir).unwrap();
        std::fs::write(residual_dir.join("cache.dat"), vec![1u8; 4096]).unwrap();

        let res_str = residual_dir.to_string_lossy().to_string();
        let matcher = WhitelistMatcher::compile(&[]);
        let sync = SyncRootMatcher::current();

        // 若该目录仍在已安装软件列表中，绝不判定为残留
        let mut live = HashSet::new();
        live.insert(res_str.to_ascii_lowercase());
        let blocked = scan_app_residuals_with_ctx(
            "DemoRemovedApp",
            "IndieVendor",
            &res_str,
            &live,
            &matcher,
            &sync,
        );
        assert!(blocked.is_empty(), "仍在安装的软件目录绝不能判定为卸载残留");

        // 从已安装列表移除后，精准命中该隔离目录
        let found = scan_app_residuals_with_ctx(
            "DemoRemovedApp",
            "IndieVendor",
            &res_str,
            &HashSet::new(),
            &matcher,
            &sync,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].files, 1);
        assert_eq!(found[0].size_bytes, 4096);

        // 非法 delete_mode 必须被严格拒绝，绝不静默降级
        assert!(clean_app_residuals(&[res_str.clone()], "bogus", "DemoRemovedApp", &[]).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }
}
