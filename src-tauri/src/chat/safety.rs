//! AI 顾问路径安全边界、敏感目录守卫与风险分级。

use crate::exec;
use crate::util::{
    has_reparse_ancestor_or_self, is_in_sync_root, is_protected_root_or_library,
    is_protected_root_or_library_fast, long_path_lower, path_has_component_prefix, redact,
    validate_local_abs_path,
};
use crate::win;
use std::path::Path;
/// 后端强守卫：彻底保护浏览器个人资料及上级目录、凭据/书签/扩展，以及聊天软件目录与数据库（防父目录穿透）
pub fn is_sensitive_browser_or_chat_path(low: &str) -> bool {
    let trimmed = low.trim_end_matches('\\').replace('/', "\\");
    let parts: Vec<&str> = trimmed.split('\\').filter(|s| !s.is_empty()).collect();

    // 0) 拦截浏览器与聊天软件的父目录（防止 AI 提议 Chrome / Edge / Firefox / Telegram Desktop 父级穿透子守卫）
    const SENSITIVE_PARENTS: &[&str] = &[
        "\\appdata\\local\\google",
        "\\appdata\\local\\google\\chrome",
        "\\appdata\\local\\microsoft",
        "\\appdata\\local\\microsoft\\edge",
        "\\appdata\\local\\bravesoftware",
        "\\appdata\\local\\bravesoftware\\brave-browser",
        "\\appdata\\local\\chromium",
        "\\appdata\\roaming\\mozilla",
        "\\appdata\\roaming\\mozilla\\firefox",
        "\\appdata\\roaming\\mozilla\\firefox\\profiles",
        "\\appdata\\roaming\\telegram desktop",
        "\\appdata\\roaming\\tencent",
        "\\appdata\\roaming\\tencent\\wechat",
        "\\appdata\\roaming\\tencent\\xwechat",
        "\\appdata\\roaming\\tencent\\qq",
        "\\appdata\\roaming\\wxwork",
        "\\appdata\\local\\tencent",
    ];
    if SENSITIVE_PARENTS.iter().any(|s| trimmed.ends_with(s)) {
        return true;
    }

    // 1) 聊天软件保护：硬拦截全局路由配置（All Users\config / all_users\config）、Telegram 会话密钥（tdata）以及聊天总根目录本身；
    // 放行具体账号下的聊天缓存、图片、视频、语音、接收文件以及文字聊天记录数据库目录（均强制标为 caution，把选择权交给用户并走二次确认）
    const CHAT_DATA_MARKERS: &[&str] = &[
        "\\wechat files",
        "\\xwechat_files",
        "\\tencent files",
        "\\wxwork",
        "\\larkshell",
        "\\feishu",
        "\\dingtalk",
        "\\telegram desktop\\tdata",
    ];
    if CHAT_DATA_MARKERS
        .iter()
        .any(|m| trimmed.contains(m) || trimmed.ends_with(m))
    {
        let slash = format!("{trimmed}\\");
        if slash.contains("\\all_users\\config\\")
            || slash.contains("\\all users\\config\\")
            || slash.contains("\\tdata\\")
        {
            return true;
        }
        // 拦住总根目录本身（如 D:\WeChat Files、C:\Users\me\Documents\Tencent Files），防止一把清空所有账号和全局配置
        if CHAT_DATA_MARKERS.iter().any(|m| trimmed.ends_with(m)) {
            return true;
        }
        let allow_chat_sub = slash.contains("\\filestorage\\")
            || slash.contains("\\msg\\")
            || slash.contains("\\db_storage\\")
            || slash.contains("\\nt_db\\")
            || slash.contains("\\nt_data\\")
            || slash.contains("\\filerecv\\")
            || slash.contains("\\sdk_storage\\")
            || (trimmed.contains("\\tencent files\\")
                && (slash.contains("\\image\\")
                    || slash.contains("\\video\\")
                    || slash.contains("\\audio\\")
                    || slash.contains("\\all users\\qq\\misc\\")
                    || trimmed.ends_with(".db")
                    || trimmed.ends_with(".db-wal")
                    || trimmed.ends_with(".db-shm")))
            || (trimmed.contains("\\wxwork\\") && (slash.contains("\\cache\\") || slash.contains("\\data\\")))
            || (trimmed.contains("\\dingtalk\\")
                && (slash.contains("\\image\\") || slash.contains("\\video\\") || slash.contains("\\file\\")));
        // 仅检查命中聊天根目录「之后」的子路径段，彻底防止上层祖先目录名（如 D:\Downloads\WeChat Files\...）绕过聊天保护
        let marker_end_pos = CHAT_DATA_MARKERS
            .iter()
            .filter_map(|m| trimmed.find(m).map(|idx| idx + m.len()))
            .max()
            .unwrap_or(trimmed.len());
        let after_marker = &trimmed[marker_end_pos..];
        let allow_cache_seg = after_marker
            .split('\\')
            .filter(|s| !s.is_empty())
            .any(|seg| {
                matches!(
                    seg,
                    "cache"
                        | "code cache"
                        | "gpucache"
                        | "dawnwebgpucache"
                        | "dawngraphitecache"
                        | "temp"
                        | "update"
                        | "updates"
                        | "crashpad"
                        | "logs"
                        | "log"
                        | "downloads"
                        | "msg"
                        | "db_storage"
                        | "nt_db"
                )
            });
        if !allow_chat_sub && !allow_cache_seg {
            return true;
        }
    }

    // 2) Chromium 浏览器用户资料保护：默认拒绝，放行已知纯缓存、Crashpad、Service Worker 缓存，以及 WebStorage / IndexedDB（均会强制标 caution 交由用户决定，绝不碰密码/Cookie/书签/历史）
    if let Some(ud_idx) = parts.iter().position(|&p| p == "user data") {
        let after = &parts[ud_idx + 1..];
        if after.is_empty() {
            return true;
        }
        // User Data 顶层纯缓存目录及其下任意子文件（如 User Data\Crashpad\reports\*.dmp）均放行
        let is_top_level_cache = matches!(
            after[0],
            "crashpad"
                | "grshadercache"
                | "shadercache"
                | "graphitedawncache"
                | "dawngraphitecache"
                | "dawnwebgpucache"
                | "component_crx_cache"
        );
        if is_top_level_cache {
            // 放行
        } else if after.len() == 1 {
            return true;
        } else {
            let sub = after[1];
            let safe_cache = matches!(
                sub,
                "cache"
                    | "code cache"
                    | "gpucache"
                    | "dawnwebgpucache"
                    | "dawngraphitecache"
                    | "grshadercache"
                    | "shadercache"
                    | "crashpad"
                    | "component_crx_cache"
                    | "webstorage"
                    | "indexeddb"
            );
            let safe_sw_cache = sub == "service worker"
                && after
                    .get(2)
                    .copied()
                    .map(|s| s == "cachestorage" || s == "scriptcache")
                    .unwrap_or(false);
            if !(safe_cache || safe_sw_cache) {
                return true;
            }
        }
    }

    // 3) Firefox 资料保护（按任意路径段匹配缓存目录，确保目录下子文件也能正常通过核验）
    if trimmed.contains(r"\mozilla\firefox\profiles") {
        let has_ff_cache = parts
            .iter()
            .any(|&seg| matches!(seg, "cache2" | "startupcache" | "thumbnails" | "jumplistcache"));
        if !has_ff_cache {
            return true;
        }
    }
    false
}

pub(super) fn check_agent_path_norm(low: &str) -> bool {
    if is_sensitive_browser_or_chat_path(low) {
        return false;
    }
    true
}

/// 判断路径是否属于用户资料、聊天媒体、AI 历史、大模型缓存、虚拟磁盘、Git 仓库或 ProgramData/Program Files 等高提示区（注入时强制标为 caution）
pub(super) fn is_user_choice_caution_path(clean: &str) -> bool {
    let trimmed = clean.trim_end_matches('\\').replace('/', "\\").to_ascii_lowercase();
    if trimmed.ends_with(".vhdx")
        || trimmed.ends_with(".vhd")
        || trimmed.ends_with(".vmdk")
        || trimmed.ends_with(".vdi")
        || trimmed.ends_with(".qcow2")
    {
        return true;
    }
    let low = format!("{trimmed}\\");
    const CAUTION_MARKERS: &[&str] = &[
        "\\desktop\\",
        "\\documents\\",
        "\\downloads\\",
        "\\pictures\\",
        "\\videos\\",
        "\\music\\",
        "\\.cache\\",
        "\\.ollama\\",
        "\\.lmstudio\\",
        "\\docker\\",
        "\\wsl\\",
        "\\.codex\\",
        "\\.claude\\",
        "\\.workbuddy-ai\\",
        "\\programdata\\",
        "\\program files\\",
        "\\program files (x86)\\",
        "\\wechat files\\",
        "\\xwechat_files\\",
        "\\tencent files\\",
        "\\wxwork\\",
        "\\larkshell\\",
        "\\feishu\\",
        "\\dingtalk\\",
        "\\filestorage\\",
        "\\filerecv\\",
        "\\nt_data\\",
        "\\nt_db\\",
        "\\db_storage\\",
        "\\webstorage\\",
        "\\indexeddb\\",
        "\\.gemini\\",
        "\\.workbuddy\\",
        "\\ms-playwright\\",
        "\\.chromium-browser-snapshots\\",
        "\\mobilesync\\backup\\",
        "\\hisuite\\backup\\",
        "\\miphoneassistant\\backup\\",
    ];
    if CAUTION_MARKERS.iter().any(|m| low.contains(m)) {
        return true;
    }
    // 含 .git 的项目仓库目录绝不允许标为 safe/suggest（仍保留用户手动勾选权）
    let p = Path::new(clean);
    if p.is_dir() && p.join(".git").exists() {
        return true;
    }
    false
}

/// 判断 AI 提议路径是否命中明确的缓存/临时/日志/构建产物特征；
/// 未命中明确缓存特征的未知个人目录（如 D:\MyProject / E:\Photos）强制降级为 caution，绝不被「一键勾选放心/建议项」顺手带走。
pub(super) fn is_known_cache_or_temp_path(clean: &str) -> bool {
    let trimmed = clean.trim_end_matches('\\').replace('/', "\\").to_ascii_lowercase();
    if trimmed.ends_with(".tmp")
        || trimmed.ends_with(".log")
        || trimmed.ends_with(".dmp")
        || trimmed.ends_with(".bak")
        || trimmed.ends_with(".old")
        || trimmed.ends_with(".crdownload")
        || trimmed.ends_with(".part")
    {
        return true;
    }
    let low = format!("{trimmed}\\");
    const CACHE_MARKERS: &[&str] = &[
        "\\temp\\",
        "\\tmp\\",
        "\\cache\\",
        "\\caches\\",
        "\\code cache\\",
        "\\gpucache\\",
        "\\gpu_cache\\",
        "\\dawngraphitecache\\",
        "\\dawnwebgpucache\\",
        "\\graphitedawncache\\",
        "\\grshadercache\\",
        "\\shadercache\\",
        "\\shadercache2\\",
        "\\shader_cache\\",
        "\\d3dscache\\",
        "\\nv_cache\\",
        "\\dxcache\\",
        "\\glcache\\",
        "\\computecache\\",
        "\\crashpad\\",
        "\\crashes\\",
        "\\crashdumps\\",
        "\\logs\\",
        "\\log\\",
        "\\npm-cache\\",
        "\\yarn\\cache\\",
        "\\pnpm-cache\\",
        "\\pip\\cache\\",
        "\\go-build\\",
        "\\nuget\\v3-cache\\",
        "\\cargo\\registry\\cache\\",
        "\\cachedextensionvsixs\\",
        "\\cacheddata\\",
        "\\cachestorage\\",
        "\\scriptcache\\",
        "\\component_crx_cache\\",
        "\\webcache\\",
        "\\webcache_4430\\",
        "\\webcaches\\",
        "\\cache2\\",
        "\\startupcache\\",
        "\\thumbnails\\",
        "\\jumplistcache\\",
        "-updater\\",
        "\\squirreltemp\\",
        "\\updater\\",
        "\\updates\\",
        "\\node_modules\\",
        "\\src-tauri\\target\\",
        "\\target\\debug\\",
        "\\target\\release\\",
        "\\target\\incremental\\",
        "\\target\\deps\\",
        "\\target\\build\\",
        "\\.next\\cache\\",
        "\\.turbo\\",
        "\\.ruff_cache\\",
        "\\.gradle\\caches\\",
        "\\__pycache__\\",
        "\\.pytest_cache\\",
        "\\.mypy_cache\\",
        "\\.vite\\",
        "\\.parcel-cache\\",
        "\\nvidia corporation\\downloader\\",
    ];
    if CACHE_MARKERS.iter().any(|m| low.contains(m)) {
        return true;
    }
    let p = Path::new(clean);
    if p.file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("target"))
        .unwrap_or(false)
    {
        if let Some(parent) = p.parent() {
            if parent.join("Cargo.toml").is_file() {
                return true;
            }
        }
    }
    false
}

/// 拦截代码项目的源码目录（如 <project>\src、src-tauri\src），防止 AI 误把源码目录当缓存提议删除。
/// 仅当路径本身或祖先名为 `src` 且其父目录包含明确项目工程标记（Cargo.toml / package.json / pyproject.toml / go.mod / pom.xml / .git）时拦截。
pub(super) fn is_project_source_dir(clean: &str) -> bool {
    let p = Path::new(clean);
    for anc in p.ancestors() {
        let Some(name) = anc.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.eq_ignore_ascii_case("src") {
            if let Some(parent) = anc.parent() {
                if parent.join("Cargo.toml").is_file()
                    || parent.join("package.json").is_file()
                    || parent.join("pyproject.toml").is_file()
                    || parent.join("go.mod").is_file()
                    || parent.join("pom.xml").is_file()
                    || parent.join(".git").exists()
                {
                    return true;
                }
            }
        }
    }
    false
}

/// 规范化 AI 提议条目的风险等级：对聊天库、AI 记忆、大模型缓存、虚拟磁盘、含 .git 仓库与未知非缓存目录强制降级为 caution
pub(crate) fn sanitize_proposal_risk(path: &str, raw_risk: &str) -> String {
    if is_user_choice_caution_path(path)
        || exec::is_chat_db_path_str(path)
        || !is_known_cache_or_temp_path(path)
    {
        return "caution".to_string();
    }
    match raw_risk {
        "safe" => "safe".to_string(),
        "suggest" => "suggest".to_string(),
        _ => "caution".to_string(),
    }
}

/// Agent 提议路径强守卫（严守 Windows 系统组件、DPAPI/.ssh 凭据、聊天数据库、个人库根目录；
/// 放开具体子文件/旧安装包/全盘非系统目录/.codex 历史记忆/聊天媒体/ProgramData 第三方缓存，把选择权留给用户）：
pub fn agent_path_allowed(path: &str) -> bool {
    let Ok(clean) = validate_local_abs_path(path.trim()) else {
        return false;
    };
    if exec::forbidden_reason(&clean).is_some() {
        return false;
    }
    if is_protected_root_or_library(&clean, false) {
        return false;
    }
    if is_project_source_dir(&clean) {
        return false;
    }
    let low = clean.trim_end_matches('\\').to_ascii_lowercase();
    if !check_agent_path_norm(&low) {
        return false;
    }
    let p = Path::new(&clean);
    if is_in_sync_root(p) {
        return false;
    }
    if p.exists() {
        if has_reparse_ancestor_or_self(p) {
            return false;
        }
        if let Some(lp) = long_path_lower(p) {
            if !check_agent_path_norm(&lp) {
                return false;
            }
        }
    }
    true
}

/// 对 AI 提议目录向下枚举的每个子路径/文件逐一复检，彻底杜绝父目录穿透删除系统组件、凭据或全局配置
#[allow(dead_code)]
pub fn agent_descendant_allowed(p: &Path) -> bool {
    let Some(raw) = crate::util::strict_path_string(p) else {
        return false;
    };
    let Ok(clean) = validate_local_abs_path(&raw) else {
        return false;
    };
    if exec::forbidden_reason(&clean).is_some() || is_protected_root_or_library(&clean, false) {
        return false;
    }
    let low = clean.trim_end_matches('\\').to_ascii_lowercase();
    if !check_agent_path_norm(&low) {
        return false;
    }
    if let Some(lp) = long_path_lower(p) {
        if lp != low && !check_agent_path_norm(&lp) {
            return false;
        }
    }
    true
}

/// 高速子项复检：用于已通过 `agent_path_allowed` 与无重解析祖先校验的目录子树，避免每文件触发 `canonicalize` / `GetLongPathNameW` 内核风暴
pub fn agent_descendant_allowed_fast(p: &Path) -> bool {
    let Some(raw) = crate::util::strict_path_string(p) else {
        return false;
    };
    let Ok(clean) = validate_local_abs_path(&raw) else {
        return false;
    };
    if exec::forbidden_reason_clean_fast(&clean).is_some()
        || is_protected_root_or_library_fast(&clean, false)
    {
        return false;
    }
    let low = clean.trim_end_matches('\\').to_ascii_lowercase();
    if !check_agent_path_norm(&low) {
        return false;
    }
    if low.contains('~') {
        if let Some(lp) = long_path_lower(p) {
            if lp != low && !check_agent_path_norm(&lp) {
                return false;
            }
        }
    }
    true
}

pub(super) fn summarize_startup_exe(cmd: &str, redact_on: bool) -> String {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let exe = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split('"').next().unwrap_or("")
    } else {
        trimmed.split_whitespace().next().unwrap_or("")
    };
    if redact_on {
        // 脱敏模式下剥离所有命令行参数，仅保留脱敏后的可执行路径
        redact(exe)
    } else {
        trimmed.to_string()
    }
}

pub(super) fn replace_ci(input: &str, needle: &str, replacement: &str) -> String {
    let low = input.to_ascii_lowercase();
    let nlow = needle.to_ascii_lowercase();
    if nlow.is_empty() || !low.contains(&nlow) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.to_ascii_lowercase().find(&nlow) {
        out.push_str(&rest[..pos]);
        out.push_str(replacement);
        rest = &rest[pos + needle.len()..];
    }
    out.push_str(rest);
    out
}

pub(super) fn restore_redacted_placeholders(raw: &str) -> String {
    let mut s = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '`' | '"' | '\'' | '「' | '」' | '。' | '，' | ';' | '；'))
        .to_string();
    if let Ok(up) = std::env::var("USERPROFILE") {
        if up.len() > 3 && s.contains("<用户目录>") {
            s = s.replace("<用户目录>", up.trim_end_matches('\\'));
        }
    }
    if let Ok(user) = std::env::var("USERNAME").or_else(|_| std::env::var("USER")) {
        if user.len() > 1 && s.contains("<用户>") {
            s = s.replace("<用户>", &user);
        }
    }
    for var in [
        "LOCALAPPDATA",
        "APPDATA",
        "USERPROFILE",
        "TEMP",
        "TMP",
        "PROGRAMDATA",
        "WINDIR",
    ] {
        let token = format!("%{var}%");
        if s.to_ascii_lowercase().contains(&token.to_ascii_lowercase()) {
            if let Ok(val) = std::env::var(var) {
                let clean_val = val.trim_end_matches('\\');
                if !clean_val.is_empty() {
                    s = replace_ci(&s, &token, clean_val);
                }
            }
        }
    }
    if s.len() == 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':' {
        s.push('\\');
    }
    s
}

pub(super) fn installed_app_roots() -> std::collections::HashSet<String> {
    win::installed_apps()
        .into_iter()
        .filter_map(|a| validate_local_abs_path(a.location.trim()).ok())
        .map(|p| p.trim_end_matches('\\').to_ascii_lowercase())
        .filter(|p| p.len() > 3)
        .collect()
}

pub fn installed_app_roots_pub() -> std::collections::HashSet<String> {
    installed_app_roots()
}

/// 双向重叠检测：既拦截位于已安装软件内部的子目录，也拦截包含已安装软件的上级父目录（并展开 8.3 短路径防绕过）
pub fn is_installed_app_root(clean_path: &str, app_roots: &std::collections::HashSet<String>) -> bool {
    let low = clean_path.trim_end_matches('\\').to_ascii_lowercase();
    if app_roots
        .iter()
        .any(|r| path_has_component_prefix(&low, r) || path_has_component_prefix(r, &low))
    {
        return true;
    }
    if let Some(lp) = long_path_lower(Path::new(clean_path)) {
        if lp != low
            && app_roots
                .iter()
                .any(|r| path_has_component_prefix(&lp, r) || path_has_component_prefix(r, &lp))
        {
            return true;
        }
    }
    false
}

pub(super) fn short_path_label(p: &str) -> String {
    let trimmed = p.trim_end_matches('\\');
    let parts: Vec<&str> = trimmed.split('\\').filter(|s| !s.is_empty()).collect();
    if parts.len() >= 2 {
        format!("{}\\{}", parts[parts.len() - 2], parts[parts.len() - 1])
    } else {
        trimmed.to_string()
    }
}

