//! 执行引擎：强制逐文件删除（永不递归删目录），执行严格 Windows 路径规范化、
//! 全盘组件边界禁止区校验、祖先重解析点拦截、云端占位符跳过、文件身份二次核验与 Scoped COM 管理。

use crate::util::{
    canonical_key, has_reparse_ancestor_or_self, is_cloud_attr, is_fixed_drive_letter,
    is_in_sync_root, is_whitelisted, object_identity, object_identity_from_handle,
    path_has_component_prefix, validate_local_abs_path, FileIdentity, SyncRootMatcher,
    WhitelistMatcher,
};
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const FILE_BASIC_INFO_CLASS: u32 = 0;
const FILE_DISPOSITION_INFO_CLASS: u32 = 4;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0000_0010;
const FILE_ATTRIBUTE_READONLY: u32 = 0x0000_0001;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const DELETE_ACCESS: u32 = 0x0001_0000;
const FILE_READ_ATTRIBUTES: u32 = 0x0000_0080;
const FILE_WRITE_ATTRIBUTES: u32 = 0x0000_0100;

#[repr(C)]
struct FileDispositionInfo {
    delete_file: u8,
}

#[repr(C)]
struct FileBasicInfo {
    creation_time: i64,
    last_access_time: i64,
    last_write_time: i64,
    change_time: i64,
    file_attributes: u32,
    _pad: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn SetFileInformationByHandle(
        handle: *mut std::ffi::c_void,
        file_information_class: u32,
        file_information: *const std::ffi::c_void,
        buffer_size: u32,
    ) -> i32;
}
use windows::core::HSTRING;
use windows::Win32::Foundation::{RPC_E_CHANGED_MODE, S_FALSE, S_OK};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    FileOperation, IFileOperation, IFileOperationProgressSink, IShellItem,
    SHCreateItemFromParsingName, FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION,
    FOF_NOERRORUI, FOF_SILENT,
};

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

#[derive(Default, Debug)]
pub struct DeleteOutcome {
    pub deleted: Vec<String>,
    pub skipped: Vec<crate::model::SkipEntry>,
    pub failed: Vec<(String, String)>,
    pub cancelled: bool,
}

enum DeleteIssue {
    Gone,
    InUse(String),
    NoPermission(String),
    Changed(String),
    RecycleLimit(String),
    Error(String),
}

fn classify_io_error(e: &std::io::Error, fallback: &str) -> DeleteIssue {
    match e.raw_os_error() {
        Some(2) | Some(3) => DeleteIssue::Gone,
        Some(32) | Some(33) => DeleteIssue::InUse("正在被其他程序使用".into()),
        Some(5) | Some(1314) => DeleteIssue::NoPermission("受系统保护或暂无权限".into()),
        _ if e.kind() == std::io::ErrorKind::NotFound => DeleteIssue::Gone,
        _ if e.kind() == std::io::ErrorKind::PermissionDenied => {
            DeleteIssue::NoPermission("受系统保护或暂无权限".into())
        }
        _ => DeleteIssue::Error(format!("{fallback}：{e}")),
    }
}

fn classify_verify_reason(raw: &str, why: String) -> DeleteIssue {
    if let Err(e) = std::fs::symlink_metadata(raw) {
        if matches!(e.raw_os_error(), Some(2) | Some(3)) || e.kind() == std::io::ErrorKind::NotFound {
            return DeleteIssue::Gone;
        }
    }
    if why == "文件已不存在或无法读取" {
        return match std::fs::symlink_metadata(raw) {
            Err(e) => classify_io_error(&e, "无法读取文件"),
            Ok(_) => DeleteIssue::Changed("文件状态刚发生变化，已跳过".into()),
        };
    }
    if why.contains("唯一身份") {
        return match std::fs::symlink_metadata(raw) {
            Err(e) => classify_io_error(&e, "无法核验文件状态"),
            Ok(_) => DeleteIssue::InUse("正在被其他程序使用".into()),
        };
    }
    if why.contains("修改或替换") {
        return DeleteIssue::Changed("清理期间有变动，已自动跳过".into());
    }
    if why.contains("白名单")
        || why.contains("云同步")
        || why.contains("云端占位")
        || why.contains("重解析点")
        || why.contains("快捷链接")
        || why.contains("目录映射")
        || why.contains("符号链接")
    {
        return DeleteIssue::Changed(why);
    }
    DeleteIssue::Error(why)
}

fn record_issue(out: &mut DeleteOutcome, path: String, issue: DeleteIssue) -> bool {
    let (kind, reason) = match issue {
        DeleteIssue::Gone => return false,
        DeleteIssue::InUse(r) => ("in_use", r),
        DeleteIssue::NoPermission(r) => ("no_permission", r),
        DeleteIssue::Changed(r) => ("changed", r),
        DeleteIssue::RecycleLimit(r) => ("recycle_limit", r),
        DeleteIssue::Error(r) => {
            out.failed.push((path, r));
            return false;
        }
    };
    out.skipped.push(crate::model::SkipEntry {
        path,
        reason,
        kind: kind.into(),
    });
    true
}

/// 系统盘禁止目录（相对盘符根，组件边界匹配）
/// 严守零蓝屏底线：覆盖全部 Windows 系统目录、Windows 内置程序与 Microsoft 系统组件/修复缓存
const SYS_VOLUME_FORBIDDEN: &[&str] = &[
    "windows",
    "programdata\\package cache",
    "programdata\\microsoft",
    "program files\\windowsapps",
    "program files\\windows defender",
    "program files\\windows nt",
    "program files\\windows mail",
    "program files\\windows media player",
    "program files\\windows multimedia platform",
    "program files\\windows photo viewer",
    "program files\\windows portable devices",
    "program files\\windows security",
    "program files\\windowspowershell",
    "program files\\internet explorer",
    "program files\\common files\\system",
    "program files\\common files\\microsoft shared",
    "program files\\microsoft update health tools",
    "program files\\modifiablewindowsapps",
    "program files (x86)\\windows defender",
    "program files (x86)\\windows nt",
    "program files (x86)\\windows mail",
    "program files (x86)\\windows media player",
    "program files (x86)\\windows multimedia platform",
    "program files (x86)\\windows photo viewer",
    "program files (x86)\\windows portable devices",
    "program files (x86)\\windowspowershell",
    "program files (x86)\\internet explorer",
    "program files (x86)\\common files\\system",
    "program files (x86)\\common files\\microsoft shared",
];

/// 所有盘符通用的禁止系统目录（组件边界匹配）
const ANY_VOLUME_FORBIDDEN: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    "recovery",
    "efi",
    "boot",
    "msocache",
    "config.msi",
    "perflogs",
];

const FORBIDDEN_FILE: &[&str] = &[
    "pagefile.sys",
    "hiberfil.sys",
    "swapfile.sys",
    "dumpstack.log",
    "dumpstack.log.tmp",
    "bootmgr",
    "bootnxt",
    "ntuser.dat",
    "usrclass.dat",
];

fn system_drive_lower() -> String {
    std::env::var("SystemDrive")
        .ok()
        .filter(|s| s.len() == 2 && s.as_bytes()[1] == b':')
        .unwrap_or_else(|| "C:".into())
        .to_lowercase()
}

fn check_clean_forbidden(clean: &str) -> Option<&'static str> {
    let low = clean.trim_end_matches('\\').to_lowercase();
    if low.len() <= 2 {
        return Some("盘符根目录，禁止操作");
    }
    let drive = &low[..2];
    let rel = low.get(3..).unwrap_or("");
    if rel.is_empty() {
        return Some("盘符根目录，禁止操作");
    }

    for seg in ANY_VOLUME_FORBIDDEN {
        if path_has_component_prefix(rel, seg) {
            return Some("磁盘系统关键目录，禁止操作");
        }
    }

    // 跨全盘拦截 Windows 核心子树（保护双系统 / 离线 Windows 分区）
    for seg in SYS_VOLUME_FORBIDDEN {
        if path_has_component_prefix(rel, seg) {
            return Some("Windows 核心目录，禁止操作");
        }
    }

    let sys_drv = system_drive_lower();
    if drive == "c:" || drive == sys_drv {
        // 铁律底线：彻底封死 C:\Windows 全子树与顶级根目录，绝不删系统组件防蓝屏；
        // 非微软第三方 ProgramData / 残留目录由上层安全提示与用户确认把关（Windows/Microsoft 组件与 Package Cache 已由 SYS_VOLUME_FORBIDDEN 永久拦截）
        if rel == "users"
            || rel == "program files"
            || rel == "program files (x86)"
            || rel == "programdata"
        {
            return Some("系统顶级目录，禁止操作");
        }
        if path_has_component_prefix(rel, "windows") {
            return Some("Windows 系统核心目录，严禁删除以防系统崩溃或蓝屏");
        }
    }

    let name = rel.rsplit('\\').next().unwrap_or("");
    if FORBIDDEN_FILE.contains(&name) {
        return Some("系统核心文件，禁止操作");
    }
    if name.ends_with(".kdbx") {
        return Some("KeePass 密码库文件（.kdbx），已自动硬保护");
    }

    // 底层引擎级保护浏览器核心登录凭据、Cookie 与书签文件（即使自定义规则也绝不误删）
    if low.contains("\\user data\\") {
        let in_pure_cache = low.contains("\\cache\\")
            || low.contains("\\code cache\\")
            || low.contains("\\gpucache\\")
            || low.contains("\\cachestorage\\")
            || low.contains("\\crashpad\\");
        if !in_pure_cache
            && matches!(
                name,
                "local state"
                    | "login data"
                    | "login data for account"
                    | "login data-journal"
                    | "cookies"
                    | "cookies-journal"
                    | "web data"
                    | "web data-journal"
                    | "bookmarks"
                    | "bookmarks.bak"
                    | "history"
                    | "preferences"
                    | "secure preferences"
                    | "extension cookies"
            )
        {
            return Some("浏览器登录凭据、Cookie 或书签核心文件，已自动硬保护");
        }
    }
    if low.contains("\\mozilla\\firefox\\profiles\\")
        && matches!(
            name,
            "logins.json"
                | "key4.db"
                | "key3.db"
                | "cert9.db"
                | "cookies.sqlite"
                | "places.sqlite"
                | "prefs.js"
        )
    {
        return Some("Firefox 浏览器登录凭据、证书或书签核心文件，已自动硬保护");
    }

    // 保护聊天软件全局登录/路由配置与 Telegram 会话密钥（防破坏软件安装与全局路由），
    // 但不硬封杀具体账号的微信/QQ/企微/飞书/钉钉文字聊天记录数据库——把是否清理聊天记录的选择权交给用户（默认不勾选 + 二次确认）。
    const CHAT_CONFIG_FORBIDDEN_SEGS: &[&str] = &[
        "\\all_users\\config",
        "\\all users\\config",
        "\\telegram desktop\\tdata",
    ];
    if CHAT_CONFIG_FORBIDDEN_SEGS.iter().any(|seg| {
        low.ends_with(seg) || low.contains(&format!("{seg}\\"))
    }) {
        return Some("聊天软件全局配置或登录会话密钥目录，已自动保护");
    }
    const CHAT_APP_MARKERS: &[&str] = &[
        "\\wechat files\\",
        "\\xwechat_files\\",
        "\\tencent files\\",
        "\\wxwork\\",
        "\\larkshell\\",
        "\\feishu\\",
        "\\dingtalk\\",
    ];
    if CHAT_APP_MARKERS.iter().any(|m| low.contains(m)) {
        if name == "userdatainfo.ini" || name == "3ebffe94.ini" {
            return Some("聊天软件目录定位配置文件，已自动保护");
        }
    }

    // 保护 Windows DPAPI 密钥库、用户凭据保险箱、SSH/云密钥与 Cleara 自身配置，以及 AI CLI 登录凭据文件
    let rel_parts: Vec<&str> = rel.split('\\').filter(|s| !s.is_empty()).collect();
    let user_rel_opt: Option<String> = if rel_parts.len() >= 3 && rel_parts[0] == "users" {
        Some(rel_parts[2..].join("\\"))
    } else if let Ok(up) = std::env::var("USERPROFILE") {
        let up_norm = up.trim().trim_end_matches('\\').replace('/', "\\").to_lowercase();
        if !up_norm.is_empty() && path_has_component_prefix(&low, &up_norm) {
            let suffix = low[up_norm.len()..].trim_start_matches('\\');
            if !suffix.is_empty() {
                Some(suffix.to_string())
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    if let Some(user_rel) = user_rel_opt {
        const USER_CRITICAL: &[&str] = &[
            "appdata\\roaming\\microsoft\\protect",
            "appdata\\roaming\\microsoft\\crypto",
            "appdata\\roaming\\microsoft\\credentials",
            "appdata\\roaming\\microsoft\\systemcertificates",
            "appdata\\local\\microsoft\\credentials",
            "appdata\\local\\microsoft\\vault",
            "appdata\\roaming\\cleaner",
            "appdata\\local\\cleaner",
            "appdata\\roaming\\cleara",
            "appdata\\local\\cleara",
            "appdata\\roaming\\io.github.privatevoidyou.cleara",
            "appdata\\local\\io.github.privatevoidyou.cleara",
            "appdata\\roaming\\bitwarden",
            "appdata\\local\\1password",
            "appdata\\roaming\\1password",
            "appdata\\roaming\\keepass",
            "appdata\\roaming\\electrum\\wallets",
            "appdata\\roaming\\exodus\\exodus.wallet",
            "appdata\\roaming\\gh",
            ".ssh",
            ".gnupg",
            ".aws",
            ".kube",
            ".azure",
            ".gcloud",
            ".git-credentials",
            ".netrc",
            ".npmrc",
            ".pypirc",
        ];
        if USER_CRITICAL
            .iter()
            .any(|seg| path_has_component_prefix(&user_rel, seg))
        {
            return Some("系统凭据/加密密钥/SSH 密钥或软件核心配置目录，严禁删除");
        }
        // 允许用户按需清理 .codex / .claude / .workbuddy / .workbuddy-ai / .gemini / .opencode / .cc-switch / .config\magpie 里的日志与历史，但硬保护登录鉴权、数据库与主配置文件
        if path_has_component_prefix(&user_rel, ".codex")
            || path_has_component_prefix(&user_rel, ".claude")
            || path_has_component_prefix(&user_rel, ".workbuddy")
            || path_has_component_prefix(&user_rel, ".workbuddy-ai")
            || path_has_component_prefix(&user_rel, ".gemini")
            || path_has_component_prefix(&user_rel, ".opencode")
            || path_has_component_prefix(&user_rel, ".cc-switch")
            || path_has_component_prefix(&user_rel, ".config\\magpie")
            || path_has_component_prefix(&user_rel, ".config\\opencode")
            || path_has_component_prefix(&user_rel, "appdata\\roaming\\magpie")
        {
            if matches!(
                name,
                "auth.json"
                    | "config.toml"
                    | "credentials.json"
                    | ".credentials.json"
                    | "oauth_creds.json"
                    | "settings.json"
                    | "models.json"
                    | "providers.json"
                    | "opencode.json"
                    | "opencode.jsonc"
                    | "cc-switch.db"
                    | "cc-switch.db-wal"
                    | "cc-switch.db-shm"
                    | ".claude.json"
            ) {
                return Some("AI 工具/网关登录凭据、数据库或主配置文件，已自动保护（历史会话/日志可按需清理）");
            }
        }
    }
    None
}

/// 判断路径是否指向微信 / QQ / 企微 / 飞书 / 钉钉的本地文字聊天记录数据库（允许用户按需清理，但永不默认勾选且强制二次确认）
pub fn is_chat_db_path_str(raw: &str) -> bool {
    let low = raw.trim().replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
    let slash = format!("{low}\\");
    if slash.contains("\\db_storage\\") || slash.contains("\\nt_db\\") {
        return true;
    }
    const CHAT_APP_MARKERS: &[&str] = &[
        "\\wechat files\\",
        "\\xwechat_files\\",
        "\\tencent files\\",
        "\\wxwork\\",
        "\\larkshell\\",
        "\\feishu\\",
        "\\dingtalk\\",
    ];
    if !CHAT_APP_MARKERS.iter().any(|m| slash.contains(m)) {
        return false;
    }
    if slash.contains("\\msg\\")
        && !slash.contains("\\msg\\attach\\")
        && !slash.contains("\\msg\\video\\")
        && !slash.contains("\\msg\\file\\")
        && !slash.contains("\\msg\\image\\")
        && !slash.contains("\\msg\\voice\\")
    {
        return true;
    }
    if slash.contains("\\wxwork\\") && slash.contains("\\data\\") {
        return true;
    }
    let name = low.rsplit('\\').next().unwrap_or("");
    name.ends_with(".db")
        || name.ends_with(".db-wal")
        || name.ends_with(".db-shm")
        || name.ends_with(".db-journal")
        || name.ends_with(".sqlite")
        || name.ends_with(".sqlite3")
}

/// 高速禁止区校验：用于已验证无重解析祖先的遍历子树（纯内存字符串校验，仅含 8.3 短名 `~` 时才展开真实路径）
pub fn forbidden_reason_clean_fast(clean: &str) -> Option<&'static str> {
    if let Some(r) = check_clean_forbidden(clean) {
        return Some(r);
    }
    if clean.contains('~') {
        let p = Path::new(clean);
        if p.exists() {
            let canon = canonical_key(p);
            if canon.len() >= 3 && canon.as_bytes()[1] == b':' && canon.as_bytes()[2] == b'\\' {
                if let Some(r) = check_clean_forbidden(&canon) {
                    return Some(r);
                }
            }
        }
    }
    None
}

pub fn forbidden_reason(path: &str) -> Option<&'static str> {
    let Ok(clean) = validate_local_abs_path(path) else {
        return Some("路径格式不合法或包含不支持的命名空间/跳转段");
    };
    if let Some(r) = check_clean_forbidden(&clean) {
        return Some(r);
    }
    // 若路径当前存在，同时对其 canonical 真实路径复检（防止 8.3 短名/联接绕过）
    let p = Path::new(&clean);
    if p.exists() {
        let canon = canonical_key(p);
        if canon.len() >= 3 && canon.as_bytes()[1] == b':' && canon.as_bytes()[2] == b'\\' {
            if let Some(r) = check_clean_forbidden(&canon) {
                return Some(r);
            }
        }
    }
    None
}

/// 批量核验上下文：一次预编译白名单、云同步根、固定盘符表与已验证无重解析点的父目录缓存，
/// 将每文件数十次 Win32 内核调用压缩到 1 次句柄查询，彻底消除大批量缓存清理时的卡顿。
pub struct DeleteVerifyContext {
    whitelist: WhitelistMatcher,
    sync: SyncRootMatcher,
    fixed_drives: HashMap<char, bool>,
    clean_dirs: HashSet<String>,
}

impl DeleteVerifyContext {
    pub fn new(whitelist: &[String]) -> Self {
        Self::from_matchers(WhitelistMatcher::compile(whitelist), SyncRootMatcher::current())
    }

    pub fn from_matchers(whitelist: WhitelistMatcher, sync: SyncRootMatcher) -> Self {
        Self {
            whitelist,
            sync,
            fixed_drives: HashMap::new(),
            clean_dirs: HashSet::new(),
        }
    }

    fn is_fixed_drive(&mut self, drv: char) -> bool {
        let key = drv.to_ascii_uppercase();
        *self
            .fixed_drives
            .entry(key)
            .or_insert_with(|| is_fixed_drive_letter(key))
    }

    fn verify_parent_no_reparse(&mut self, clean: &str) -> Result<(), String> {
        let Some(parent) = Path::new(clean).parent() else {
            return Err("路径缺少父目录".into());
        };
        let parent_key = parent.to_string_lossy().to_ascii_lowercase();
        if self.clean_dirs.contains(&parent_key) {
            return Ok(());
        }
        if has_reparse_ancestor_or_self(parent) {
            return Err("路径或其上级目录包含符号链接/目录联接，已保守跳过".into());
        }
        // 同步缓存整条已确认干净的祖先链，避免同树下不同子目录重复从盘符根起逐级 stat
        let mut cur = parent;
        while cur.parent().is_some() {
            let k = cur.to_string_lossy().to_ascii_lowercase();
            if !self.clean_dirs.insert(k) {
                break;
            }
            match cur.parent() {
                Some(p) => cur = p,
                None => break,
            }
        }
        Ok(())
    }

    /// 句柄打开前的高速前置校验（纯内存 + 父目录缓存，零逐文件 canonicalize / 祖先重解析风暴）
    pub fn verify_pre_handle(&mut self, raw: &str) -> Result<String, String> {
        let clean = validate_local_abs_path(raw)?;
        let drv_ch = clean.chars().next().unwrap_or(' ');
        if !self.is_fixed_drive(drv_ch) {
            return Err("目标不在本地固定磁盘上（已拒绝网络映射盘或可移动设备）".into());
        }
        if let Some(reason) = forbidden_reason_clean_fast(&clean) {
            return Err(reason.into());
        }
        if self.whitelist.matches_clean_fast(&clean) {
            return Err("命中用户白名单，已跳过".into());
        }
        if self.sync.matches_clean_fast(&clean) {
            return Err("位于云同步目录（OneDrive）内，已保守跳过".into());
        }
        self.verify_parent_no_reparse(&clean)?;
        Ok(clean)
    }

    /// 预览规划阶段单次句柄完成「非目录/非重解析/非云占位 + FileIdentity 冻结」核验
    pub fn verify_and_identify_for_plan(&mut self, raw: &str) -> Result<(String, FileIdentity), String> {
        let clean = self.verify_pre_handle(raw)?;
        let p = Path::new(&clean);
        let id = object_identity(p).ok_or_else(|| "文件已不存在或无法读取".to_string())?;
        if (id.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            return Err("目标不是普通文件（拒绝递归删除目录）".into());
        }
        if (id.attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err("目标为快捷链接/目录映射，已跳过".into());
        }
        if is_cloud_attr(id.attributes) {
            return Err("目标为云端占位文件，已保守跳过".into());
        }
        Ok((clean, id))
    }

    /// 回收站删除前的快速单句柄核验（支持比对预览期冻结的 FileIdentity）
    pub fn verify_for_recycle(
        &mut self,
        raw: &str,
        expected: Option<FileIdentity>,
    ) -> Result<String, String> {
        let (clean, cur) = self.verify_and_identify_for_plan(raw)?;
        if let Some(exp) = expected {
            if !identity_matches(cur, exp) {
                return Err("文件在预览确认后发生过修改或替换，已保守跳过".into());
            }
        }
        Ok(clean)
    }
}

/// 删除前对单个普通文件执行全套保守验证（可选比对预览时冻结的 FileIdentity）
pub fn verify_regular_file_for_delete(
    raw: &str,
    whitelist: &[String],
    expected: Option<FileIdentity>,
) -> Result<String, String> {
    let clean = validate_local_abs_path(raw)?;
    let drv_ch = clean.chars().next().unwrap_or(' ');
    if !is_fixed_drive_letter(drv_ch) {
        return Err("目标不在本地固定磁盘上（已拒绝网络映射盘或可移动设备）".into());
    }
    if let Some(reason) = forbidden_reason(&clean) {
        return Err(reason.into());
    }
    let p = Path::new(&clean);
    if is_whitelisted(p, whitelist) {
        return Err("命中用户白名单，已跳过".into());
    }
    if is_in_sync_root(p) {
        return Err("位于云同步目录（OneDrive）内，已保守跳过".into());
    }
    if has_reparse_ancestor_or_self(p) {
        return Err("路径或其上级目录包含符号链接/目录联接，已保守跳过".into());
    }
    let md = std::fs::symlink_metadata(p).map_err(|_| "文件已不存在或无法读取".to_string())?;
    if !md.file_type().is_file() {
        return Err("目标不是普通文件（拒绝递归删除目录）".into());
    }
    if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err("目标为快捷链接/目录映射，已跳过".into());
    }
    if is_cloud_attr(md.file_attributes()) {
        return Err("目标为云端占位文件，已保守跳过".into());
    }
    if let Some(exp) = expected {
        let cur = object_identity(p).ok_or_else(|| "无法核验文件唯一身份，已保守跳过".to_string())?;
        if cur.volume_serial != exp.volume_serial
            || cur.file_index != exp.file_index
            || cur.size != exp.size
            || cur.mtime_low != exp.mtime_low
            || cur.mtime_high != exp.mtime_high
        {
            return Err("文件在预览确认后发生过修改或替换，已保守跳过".into());
        }
    }
    Ok(clean)
}

pub struct ComStaGuard {
    should_uninit: bool,
}

impl ComStaGuard {
    pub fn enter() -> Result<Self, String> {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Ok(Self { should_uninit: true })
        } else if hr == RPC_E_CHANGED_MODE {
            Ok(Self { should_uninit: false })
        } else {
            Err(format!("初始化 Windows COM 失败：{hr:?}"))
        }
    }
}

impl Drop for ComStaGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

/// 批量移入回收站（强制逐个核验为普通文件且启用 FOFX_RECYCLEONDELETE，拒绝静默永久删与目录递归）
#[cfg(test)]
pub fn delete_to_recycle_bin_checked(
    targets: &[(String, Option<FileIdentity>)],
    whitelist: &[String],
) -> DeleteOutcome {
    delete_to_recycle_bin_checked_with_progress(targets, whitelist, None, &mut |_, _, _| {})
}

const RECYCLE_CHUNK_SIZE: usize = 64;

fn classify_recycle_leftover(p: &Path, op_hard_err: bool) -> DeleteIssue {
    match std::fs::OpenOptions::new()
        .access_mode(DELETE_ACCESS)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(p)
    {
        Ok(_) => DeleteIssue::RecycleLimit(
            "体积超过该盘回收站容量上限（或该盘已关闭回收站），已安全保留未永久删；可改用「彻底删除」清理".into(),
        ),
        Err(e) => match e.raw_os_error() {
            Some(32) | Some(33) => DeleteIssue::InUse("正在被其他程序使用".into()),
            Some(5) | Some(1314) => DeleteIssue::NoPermission("受系统权限保护，无法移入回收站".into()),
            _ if op_hard_err => DeleteIssue::RecycleLimit(
                "无法移入回收站（可能超出回收站上限或该盘未启用回收站），已安全保留".into(),
            ),
            _ => DeleteIssue::InUse("正在被使用或暂无法移入回收站".into()),
        },
    }
}

pub fn delete_to_recycle_bin_checked_with_progress(
    targets: &[(String, Option<FileIdentity>)],
    whitelist: &[String],
    cancel: Option<&AtomicBool>,
    on_step: &mut dyn FnMut(&str, bool, bool),
) -> DeleteOutcome {
    let mut out = DeleteOutcome::default();
    if targets.is_empty() {
        return out;
    }
    let _com = match ComStaGuard::enter() {
        Ok(g) => g,
        Err(e) => {
            out.failed.push(("-".into(), e));
            return out;
        }
    };

    let mut ctx = DeleteVerifyContext::new(whitelist);
    let flags = FOF_ALLOWUNDO
        | FOFX_RECYCLEONDELETE
        | FOF_NOCONFIRMATION
        | FOF_NOERRORUI
        | FOF_SILENT;

    // 分块送入 IFileOperation：保证大量文件移入回收站时进度条平滑推进、支持即时中止，且单块受占不影响其他批次
    for chunk in targets.chunks(RECYCLE_CHUNK_SIZE) {
        if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
            out.cancelled = true;
            break;
        }
        let mut verified: Vec<String> = Vec::with_capacity(chunk.len());
        for (raw, exp) in chunk {
            if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
                out.cancelled = true;
                break;
            }
            match ctx.verify_for_recycle(raw, *exp) {
                Ok(clean) => verified.push(clean),
                Err(why) => {
                    let skipped = record_issue(&mut out, raw.clone(), classify_verify_reason(raw, why));
                    on_step(raw, false, skipped);
                }
            }
        }
        if out.cancelled || verified.is_empty() {
            if out.cancelled {
                break;
            }
            continue;
        }

        // 显式内层作用域，确保 IFileOperation 与 IShellItem 在 ComStaGuard drop 前释放
        let mut queued_paths: Vec<String> = Vec::with_capacity(verified.len());
        {
            let op: IFileOperation = match unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL) } {
                Ok(op) => op,
                Err(e) => {
                    out.failed.push(("-".into(), format!("创建文件操作对象失败：{e}")));
                    return out;
                }
            };
            if let Err(e) = unsafe { op.SetOperationFlags(flags) } {
                out.failed.push(("-".into(), format!("设置强制回收站标志失败（已中止）：{e}")));
                return out;
            }

            for p in &verified {
                let h = HSTRING::from(p.as_str());
                let parsed: Result<IShellItem, windows::core::Error> =
                    unsafe { SHCreateItemFromParsingName(&h, None) };
                match parsed {
                    Ok(item) => {
                        let sink: Option<&IFileOperationProgressSink> = None;
                        match unsafe { op.DeleteItem(&item, sink) } {
                            Ok(_) => queued_paths.push(p.clone()),
                            Err(e) => {
                                out.failed.push((p.clone(), format!("加入回收站队列失败：{e}")));
                                on_step(p, false, false);
                            }
                        }
                    }
                    Err(e) => {
                        out.failed.push((p.clone(), format!("路径无效：{e}")));
                        on_step(p, false, false);
                    }
                }
            }

            let mut op_hard_err = false;
            if !queued_paths.is_empty() {
                if let Err(e) = unsafe { op.PerformOperations() } {
                    op_hard_err = true;
                    // 忽略常见占用或回收站上限错误码（逐文件核实状态后精确归类为 in_use / recycle_limit）
                    let msg = format!("{e}");
                    if !msg.contains("0x80270000")
                        && !msg.contains("0x80070020")
                        && !msg.contains("0x80270022")
                        && !msg.contains("0x80270003")
                    {
                        out.failed.push((
                            "-".into(),
                            format!("回收站部分操作未完成（可能回收站空间不足或文件被占用）：{msg}"),
                        ));
                    }
                }
            }
            drop(op);

            // SetOperationFlags 已强制启用 FOFX_RECYCLEONDELETE（拒绝静默永久删），
            // 执行后已从原位置消失的文件即为成功移入回收站；若批次中途因单个异常文件中断且剩余多个文件，
            // 对剩余文件逐个补试，避免一个坏文件牵连整批被误判为「超回收站上限」。
            let mut leftovers: Vec<String> = Vec::new();
            for p in queued_paths {
                match std::fs::symlink_metadata(&p) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        on_step(&p, true, false);
                        out.deleted.push(p);
                    }
                    Ok(_) => leftovers.push(p),
                    Err(e) => {
                        on_step(&p, false, false);
                        out.failed.push((p, format!("无法确认回收站移除结果（已保守记为失败）：{e}")));
                    }
                }
            }
            if op_hard_err && leftovers.len() > 1 {
                for p in leftovers {
                    if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
                        out.cancelled = true;
                        break;
                    }
                    let mut single_err = false;
                    if let Ok(single_op) = unsafe { CoCreateInstance::<_, IFileOperation>(&FileOperation, None, CLSCTX_ALL) } {
                        if unsafe { single_op.SetOperationFlags(flags) }.is_ok() {
                            let h = HSTRING::from(p.as_str());
                            if let Ok(item) = unsafe { SHCreateItemFromParsingName::<_, _, IShellItem>(&h, None) } {
                                let sink: Option<&IFileOperationProgressSink> = None;
                                if unsafe { single_op.DeleteItem(&item, sink) }.is_ok() {
                                    if unsafe { single_op.PerformOperations() }.is_err() {
                                        single_err = true;
                                    }
                                }
                            }
                        }
                    }
                    match std::fs::symlink_metadata(&p) {
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                            on_step(&p, true, false);
                            out.deleted.push(p);
                        }
                        Ok(_) => {
                            let issue = classify_recycle_leftover(Path::new(&p), single_err);
                            let skipped = record_issue(&mut out, p.clone(), issue);
                            on_step(&p, false, skipped);
                        }
                        Err(e) => {
                            on_step(&p, false, false);
                            out.failed.push((p, format!("无法确认回收站移除结果（已保守记为失败）：{e}")));
                        }
                    }
                }
            } else {
                for p in leftovers {
                    let issue = classify_recycle_leftover(Path::new(&p), op_hard_err);
                    let skipped = record_issue(&mut out, p.clone(), issue);
                    on_step(&p, false, skipped);
                }
            }
        }
    }
    out
}

fn identity_matches(cur: FileIdentity, exp: FileIdentity) -> bool {
    cur.volume_serial == exp.volume_serial
        && cur.file_index == exp.file_index
        && cur.size == exp.size
        && cur.mtime_low == exp.mtime_low
        && cur.mtime_high == exp.mtime_high
}

/// 零重开句柄级永久删除：以 FILE_FLAG_OPEN_REPARSE_POINT | DELETE 打开句柄，
/// 在该句柄自身上核验 FileIdentity / 非目录 / 非重解析点 / 非云占位，再通过 SetFileInformationByHandle 解除链接。
fn unlink_verified_by_handle(path: &Path, expected: Option<FileIdentity>) -> Result<(), DeleteIssue> {
    let open_handle = |access: u32| {
        std::fs::OpenOptions::new()
            .access_mode(access)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    };
    let (file, can_write_attr) = match open_handle(DELETE_ACCESS | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES) {
        Ok(f) => (f, true),
        Err(_) => (
            open_handle(DELETE_ACCESS | FILE_READ_ATTRIBUTES)
                .map_err(|e| classify_io_error(&e, "无法打开待删文件"))?,
            false,
        ),
    };
    let handle = file.as_raw_handle();
    let cur = object_identity_from_handle(handle)
        .ok_or_else(|| DeleteIssue::Changed("无法核验文件状态，已自动跳过".to_string()))?;
    if (cur.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
        return Err(DeleteIssue::Error("目标为目录，已拒绝删除".into()));
    }
    if (cur.attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(DeleteIssue::Changed("目标为快捷链接/目录映射，已自动跳过".into()));
    }
    if is_cloud_attr(cur.attributes) {
        return Err(DeleteIssue::Changed("目标为云端占位文件，已自动跳过".into()));
    }
    if let Some(exp) = expected {
        if !identity_matches(cur, exp) {
            return Err(DeleteIssue::Changed("清理期间有变动，已自动跳过".into()));
        }
    }
    if (cur.attributes & FILE_ATTRIBUTE_READONLY) != 0 {
        if !can_write_attr {
            return Err(DeleteIssue::NoPermission("文件受只读或权限保护".into()));
        }
        let next_attrs = {
            let a = cur.attributes & !FILE_ATTRIBUTE_READONLY;
            if a == 0 { FILE_ATTRIBUTE_NORMAL } else { a }
        };
        let basic = FileBasicInfo {
            creation_time: 0,
            last_access_time: 0,
            last_write_time: 0,
            change_time: 0,
            file_attributes: next_attrs,
            _pad: 0,
        };
        let ok_attr = unsafe {
            SetFileInformationByHandle(
                handle,
                FILE_BASIC_INFO_CLASS,
                &basic as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<FileBasicInfo>() as u32,
            )
        };
        if ok_attr == 0 {
            return Err(classify_io_error(&std::io::Error::last_os_error(), "清除只读属性失败"));
        }
    }
    let disp = FileDispositionInfo { delete_file: 1 };
    let ok = unsafe {
        SetFileInformationByHandle(
            handle,
            FILE_DISPOSITION_INFO_CLASS,
            &disp as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<FileDispositionInfo>() as u32,
        )
    };
    if ok == 0 {
        return Err(classify_io_error(&std::io::Error::last_os_error(), "删除文件失败"));
    }
    Ok(())
}

/// 批量彻底删除（仅通过已核验句柄删除单个普通文件，绝不递归目录，消除校验到删除间路径替换窗口）
#[cfg(test)]
pub fn delete_permanently_checked(
    targets: &[(String, Option<FileIdentity>)],
    whitelist: &[String],
) -> DeleteOutcome {
    delete_permanently_checked_with_progress(targets, whitelist, None, &mut |_, _, _| {})
}

pub fn delete_permanently_checked_with_progress(
    targets: &[(String, Option<FileIdentity>)],
    whitelist: &[String],
    cancel: Option<&AtomicBool>,
    on_step: &mut dyn FnMut(&str, bool, bool),
) -> DeleteOutcome {
    let mut out = DeleteOutcome::default();
    if targets.is_empty() {
        return out;
    }
    let mut ctx = DeleteVerifyContext::new(whitelist);
    for (raw, exp) in targets {
        if cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false) {
            out.cancelled = true;
            break;
        }
        // 先经上下文高速校验路径红线/白名单/云目录/祖先重解析点，再由 unlink_verified_by_handle
        // 单次打开句柄并直接在句柄上核验 FileIdentity / 非目录 / 非重解析点 / 非云占位，零重复开句柄。
        let clean = match ctx.verify_pre_handle(raw) {
            Ok(c) => c,
            Err(why) => {
                let skipped = record_issue(&mut out, raw.clone(), classify_verify_reason(raw, why));
                on_step(raw, false, skipped);
                continue;
            }
        };
        match unlink_verified_by_handle(Path::new(&clean), *exp) {
            Ok(()) => {
                on_step(&clean, true, false);
                out.deleted.push(clean);
            }
            Err(issue) => {
                let skipped = record_issue(&mut out, clean.clone(), issue);
                on_step(&clean, false, skipped);
            }
        }
    }
    out
}

/// 逐文件清理完成后，安全回收目标范围内严格为空且非重解析点的叶子目录壳。
/// 底层调用 Win32 RemoveDirectoryW，内核保证目录只要非空就会直接拒绝，绝不会递归删除任何文件。
pub fn prune_empty_dirs_after_delete(
    deleted_files: &[String],
    bounds: &[(String, bool)],
    whitelist: &[String],
) -> usize {
    if deleted_files.is_empty() || bounds.is_empty() {
        return 0;
    }
    let norm_bounds: Vec<(String, bool)> = bounds
        .iter()
        .filter_map(|(r, allow_self)| {
            let clean = validate_local_abs_path(r).ok()?;
            let low = clean.trim_end_matches('\\').to_ascii_lowercase();
            if low.len() < 4 {
                return None;
            }
            Some((low, *allow_self))
        })
        .collect();
    if norm_bounds.is_empty() {
        return 0;
    }

    let is_within_bounds = |cand_low: &str| -> bool {
        // 至少达到盘符下二级目录（例如 D:\App\Cache，绝不删 D:\TopDir）
        if cand_low.split('\\').filter(|s| !s.is_empty()).count() < 3 {
            return false;
        }
        norm_bounds.iter().any(|(root, allow_self)| {
            if cand_low == root {
                *allow_self
            } else {
                cand_low.len() > root.len()
                    && cand_low.starts_with(root.as_str())
                    && cand_low.as_bytes()[root.len()] == b'\\'
            }
        })
    };

    let mut cand_map: HashMap<String, PathBuf> = HashMap::new();
    for f in deleted_files {
        let mut cur = Path::new(f).parent();
        while let Some(dir) = cur {
            let Some(raw) = crate::util::strict_path_string(dir) else {
                break;
            };
            let low = raw.trim_end_matches('\\').replace('/', "\\").to_ascii_lowercase();
            if !is_within_bounds(&low) {
                break;
            }
            cand_map.entry(low).or_insert_with(|| dir.to_path_buf());
            cur = dir.parent();
        }
    }
    if cand_map.is_empty() {
        return 0;
    }

    let mut dirs: Vec<PathBuf> = cand_map.into_values().collect();
    // 从最深层子目录自底向上尝试移除
    dirs.sort_by(|a, b| b.as_os_str().len().cmp(&a.as_os_str().len()));

    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    let mut removed = 0usize;
    for d in dirs {
        let Some(raw) = crate::util::strict_path_string(&d) else {
            continue;
        };
        let Ok(clean) = validate_local_abs_path(&raw) else {
            continue;
        };
        if forbidden_reason_clean_fast(&clean).is_some()
            || crate::util::is_protected_root_or_library(&clean, false)
            || matcher.matches_strict(&d)
            || sync.matches_strict(&d)
            || has_reparse_ancestor_or_self(&d)
        {
            continue;
        }
        let Ok(md) = std::fs::symlink_metadata(&d) else {
            continue;
        };
        if !md.file_type().is_dir() || (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            continue;
        }
        if crate::util::remove_reparse_dir_only(&d).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random_token_hex;

    #[test]
    fn forbidden_paths_strict_boundaries() {
        assert!(forbidden_reason(r"C:\Windows\System32\ntdll.dll").is_some());
        assert!(forbidden_reason(r"C:\Windows\WinSxS\abc").is_some());
        assert!(forbidden_reason(r"C:\Windows\Panther\unattend.xml").is_some());
        assert!(forbidden_reason(r"C:\Windows\INF\hdxrt.inf").is_some());
        assert!(forbidden_reason(r"C:\Windows\Fonts\segoeui.ttf").is_some());
        assert!(forbidden_reason(r"C:\Windows\IME\imjp\dict.dat").is_some());
        assert!(forbidden_reason(r"C:\Windows\Media\chimes.wav").is_some());
        assert!(forbidden_reason(r"C:\Windows\SystemApps\ShellExperienceHost\app.dll").is_some());
        assert!(forbidden_reason(r"D:\$Recycle.Bin\item").is_some());
        assert!(forbidden_reason(r"E:\System Volume Information\x").is_some());
        assert!(forbidden_reason(r"C:\pagefile.sys").is_some());
        assert!(forbidden_reason(r"\\?\C:\Windows\Temp\a.tmp").is_some());
        assert!(forbidden_reason(r"C:\Temp\..\Windows\System32\a.dll").is_some());
        assert!(forbidden_reason(r"C:\Temp\foo.\a.tmp").is_some());
        assert!(forbidden_reason(r"C:\Windows\System32Backup\note.txt").is_some());
        assert!(forbidden_reason(r"C:\Windows\Temp\a.tmp").is_some());
        assert!(forbidden_reason(r"C:\Program Files\WindowsApps\pkg\a.dll").is_some());
        assert!(forbidden_reason(r"C:\ProgramData\Microsoft\WER\a.tmp").is_some());
        assert!(forbidden_reason(r"C:\ProgramData\Package Cache\abc\a.msi").is_some());
        assert!(forbidden_reason(r"C:\ProgramData\NVIDIA Corporation\Downloader\old.exe").is_none());
        assert!(forbidden_reason(r"C:\Users\Demo\.ssh\id_ed25519").is_some());
        assert!(forbidden_reason(r"C:\Users\Demo\.codex\auth.json").is_some());
        assert!(forbidden_reason(r"C:\Users\Demo\.codex\sessions\2025\rollout.jsonl").is_none());
        // 聊天软件全局路由配置与 Telegram 登录密钥硬保护；账号级聊天记录数据库交由用户知情选择（默认不勾 + 二次确认）
        assert!(forbidden_reason(r"C:\Users\Demo\AppData\Roaming\Tencent\WeChat\All Users\config\3ebffe94.ini").is_some());
        assert!(forbidden_reason(r"C:\Users\Demo\AppData\Roaming\Telegram Desktop\tdata\key_datas").is_some());
        assert!(forbidden_reason(r"D:\Tencent Files\All Users\QQ\Misc\temp.dat").is_none());
        assert!(forbidden_reason(r"D:\WeChat Files\wxid_1\Msg\MicroMsg.db").is_none());
        assert!(forbidden_reason(r"D:\xwechat_files\wxid_1\db_storage\message.db").is_none());
        assert!(forbidden_reason(r"D:\Tencent Files\123456\nt_qq\nt_db\nt_msg.db").is_none());
        assert!(is_chat_db_path_str(r"D:\WeChat Files\wxid_1\Msg\MicroMsg.db"));
        assert!(is_chat_db_path_str(r"D:\xwechat_files\wxid_1\db_storage\message.db"));
        assert!(is_chat_db_path_str(r"D:\Tencent Files\123456\nt_qq\nt_db\nt_msg.db"));
        assert!(is_chat_db_path_str(r"C:\Users\Demo\Documents\Tencent Files\123456\Msg3.0.db"));
        assert!(!is_chat_db_path_str(r"D:\WeChat Files\wxid_1\FileStorage\Video\2025-01\clip.mp4"));
        assert!(!is_chat_db_path_str(r"D:\xwechat_files\wxid_1\msg\video\2025-01\clip.mp4"));
        assert!(forbidden_reason(r"D:\WeChat Files\wxid_1\FileStorage\Video\2025-01\clip.mp4").is_none());
        assert!(forbidden_reason(r"D:\xwechat_files\wxid_1\msg\video\2025-01\clip.mp4").is_none());
        assert!(forbidden_reason(r"C:\Users\Demo\AppData\Local\Temp\a.tmp").is_none());
    }

    #[test]
    fn refuses_directory_deletion() {
        let dir = std::env::temp_dir().join(format!("cleaner-nodir-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let ds = dir.to_string_lossy().to_string();
        let out1 = delete_permanently_checked(&[(ds.clone(), None)], &[]);
        assert!(out1.deleted.is_empty());
        let out2 = delete_to_recycle_bin_checked(&[(ds, None)], &[]);
        assert!(out2.deleted.is_empty());
        assert!(dir.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn permanent_delete_checks_identity() {
        let dir = std::env::temp_dir().join(format!("cleaner-perm-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.txt");
        std::fs::write(&p, b"hello").unwrap();
        let id = object_identity(&p).unwrap();
        // 修改文件内容后应被保守跳过
        std::fs::write(&p, b"hello-modified").unwrap();
        let skip = delete_permanently_checked(&[(p.to_string_lossy().to_string(), Some(id))], &[]);
        assert!(skip.deleted.is_empty());
        assert!(p.is_file());
        // 使用最新身份可正常删除
        let id2 = object_identity(&p).unwrap();
        let out = delete_permanently_checked(&[(p.to_string_lossy().to_string(), Some(id2))], &[]);
        assert_eq!(out.deleted.len(), 1);
        assert!(!p.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recycle_bin_roundtrip() {
        let dir = std::env::temp_dir().join(format!("cleaner-rcy-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut files = Vec::new();
        for i in 0..2 {
            let p = dir.join(format!("f{i}.txt"));
            std::fs::write(&p, b"hello").unwrap();
            let id = object_identity(&p).unwrap();
            files.push((p.to_string_lossy().to_string(), Some(id)));
        }
        let out = delete_to_recycle_bin_checked(&files, &[]);
        assert_eq!(out.deleted.len(), 2, "failed={:?}", out.failed);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn locked_file_is_classified_as_in_use_skip_not_error() {
        let dir = std::env::temp_dir().join(format!("cleaner-lockskip-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let locked = dir.join("busy.tmp");
        let missing = dir.join("gone.tmp");
        std::fs::write(&locked, b"busy").unwrap();
        let _guard = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&locked)
            .unwrap();
        let out = delete_permanently_checked(
            &[
                (locked.to_string_lossy().to_string(), None),
                (missing.to_string_lossy().to_string(), None),
            ],
            &[],
        );
        assert!(out.deleted.is_empty());
        assert!(out.failed.is_empty(), "占用与已消失文件不应归为失败：{:?}", out.failed);
        assert_eq!(out.skipped.len(), 1);
        assert_eq!(out.skipped[0].kind, "in_use");
        drop(_guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn protects_cleara_install_and_webview_dirs() {
        assert!(
            check_clean_forbidden(r"C:\Users\demo\AppData\Local\Cleara\cleara.exe").is_some()
        );
        assert!(
            check_clean_forbidden(
                r"C:\Users\demo\AppData\Local\io.github.privatevoidyou.cleara\EBWebView\Default\Cache\data_0"
            )
            .is_some()
        );
    }

    #[test]
    fn protects_browser_credentials_and_password_vaults_in_exec_layer() {
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Local\Google\Chrome\User Data\Default\Login Data").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Local\Microsoft\Edge\User Data\Default\Network\Cookies").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Local\Google\Chrome\User Data\Local State").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Roaming\Mozilla\Firefox\Profiles\abc.default\logins.json").is_some());
        assert!(check_clean_forbidden(r"D:\Backup\my_passwords.kdbx").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Roaming\Bitwarden\data.json").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\.git-credentials").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\.npmrc").is_some());
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Roaming\gh\hosts.yml").is_some());
        // 纯缓存仍放行
        assert!(check_clean_forbidden(r"C:\Users\demo\AppData\Local\Google\Chrome\User Data\Default\Cache\Cache_Data\f_001").is_none());
    }

    #[test]
    fn prune_empty_dirs_and_cancel_flag_work_safely() {
        let root = std::env::temp_dir().join(format!("cleaner-prune-{}", random_token_hex()));
        let nested = root.join("sub1").join("sub2");
        let keep_dir = root.join("keep");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::create_dir_all(&keep_dir).unwrap();
        let f1 = nested.join("a.tmp");
        let f_keep = keep_dir.join("stay.tmp");
        std::fs::write(&f1, b"1").unwrap();
        std::fs::write(&f_keep, b"2").unwrap();

        // 1) 取消标记置 true 时立刻停止，0 文件被删
        let cancel = AtomicBool::new(true);
        let cancelled_out = delete_permanently_checked_with_progress(
            &[(f1.to_string_lossy().to_string(), None)],
            &[],
            Some(&cancel),
            &mut |_, _, _| {},
        );
        assert!(cancelled_out.cancelled);
        assert!(cancelled_out.deleted.is_empty());
        assert!(f1.is_file());

        // 2) 正常删除后，allow_self=false 仅回收内部空子目录，保留根与非空目录
        let out = delete_permanently_checked(&[(f1.to_string_lossy().to_string(), None)], &[]);
        assert_eq!(out.deleted.len(), 1);
        let pruned = prune_empty_dirs_after_delete(
            &out.deleted,
            &[(root.to_string_lossy().to_string(), false)],
            &[],
        );
        assert_eq!(pruned, 2);
        assert!(!nested.exists());
        assert!(!root.join("sub1").exists());
        assert!(root.is_dir(), "allow_self=false 必须保留根容器");
        assert!(f_keep.is_file());
        let _ = std::fs::remove_dir_all(&root);
    }
}
