//! 开机启动项管理（与 Windows 任务管理器同步的 StartupApproved 无损开关）

use crate::model::{StartupCleanupResult, StartupItem};
use crate::util::{expand_env, has_reparse_ancestor_or_self, is_reparse_point, rename_no_replace};
use std::path::{Path, PathBuf};
use winreg::enums::*;
use winreg::{RegKey, RegValue};

const STARTUP_APPROVED_RUN: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const STARTUP_APPROVED_RUN32: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32";
const STARTUP_APPROVED_FOLDER: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder";

fn current_filetime_le() -> [u8; 8] {
    // Unix epoch (1970-01-01) -> Win32 FILETIME epoch (1601-01-01) 差值 11644473600 秒
    const EPOCH_DIFF_SECS: u64 = 11_644_473_600;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ft_100ns = secs.saturating_add(EPOCH_DIFF_SECS).saturating_mul(10_000_000);
    ft_100ns.to_le_bytes()
}

fn is_approved_enabled(root: &RegKey, approved_sub: &str, name: &str) -> bool {
    let Ok(k) = root.open_subkey(approved_sub) else {
        return true;
    };
    let Ok(val) = k.get_raw_value(name) else {
        return true;
    };
    if val.vtype != REG_BINARY || val.bytes.len() < 12 {
        return true;
    }
    match val.bytes[0] {
        0x02 | 0x06 => true,
        0x03 | 0x07 => false,
        other => other % 2 == 0,
    }
}

fn write_approved_flag(root: &RegKey, approved_sub: &str, name: &str, enabled: bool) -> Result<(), String> {
    let (key, _) = root
        .create_subkey_with_flags(approved_sub, KEY_SET_VALUE | KEY_QUERY_VALUE)
        .map_err(|e| format!("打开 StartupApproved 失败（如为系统级启动项请以管理员身份运行）：{e}"))?;
    let mut bytes = vec![0u8; 12];
    if enabled {
        bytes[0] = 0x02;
    } else {
        bytes[0] = 0x03;
        bytes[4..12].copy_from_slice(&current_filetime_le());
    }
    let val = RegValue {
        bytes: bytes.into(),
        vtype: REG_BINARY,
    };
    key.set_raw_value(name, &val)
        .map_err(|e| format!("写入启动项状态失败：{e}"))
}

/// 兼容带空格的无引号启动命令（例如 `C:\Program Files\Vendor App\agent.exe --minimized`）
fn extract_startup_exe(cmd: &str) -> String {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let expanded = expand_env(trimmed);
    let s = expanded.trim();
    if let Some(rest) = s.strip_prefix('"') {
        return rest.split('"').next().unwrap_or("").trim().to_string();
    }
    if Path::new(s).is_file() {
        return s.to_string();
    }
    // 尝试按空白边界寻找 .exe / .bat / .cmd / .lnk / .vbs 路径：
    // 优先命中真实存在的文件；若目标已卸载，则退回首个合法可执行扩展名边界（避免带空格路径截断成 C:\Program）
    let bytes = s.as_bytes();
    let mut best_existing: Option<&str> = None;
    let mut best_syntax: Option<&str> = None;
    let is_exec_ext = |low: &str| {
        low.ends_with(".exe")
            || low.ends_with(".cmd")
            || low.ends_with(".bat")
            || low.ends_with(".lnk")
            || low.ends_with(".vbs")
    };
    for (idx, b) in bytes.iter().enumerate() {
        if b.is_ascii_whitespace() {
            let cand = s[..idx].trim();
            let low = cand.to_ascii_lowercase();
            if is_exec_ext(&low) {
                if best_syntax.is_none() {
                    best_syntax = Some(cand);
                }
                if Path::new(cand).is_file() {
                    best_existing = Some(cand);
                }
            }
        }
    }
    if let Some(found) = best_existing {
        return found.to_string();
    }
    if let Some(found) = best_syntax {
        return found.to_string();
    }
    if is_exec_ext(&s.to_ascii_lowercase()) {
        return s.to_string();
    }
    s.split_whitespace().next().unwrap_or("").to_string()
}

fn drive_root_online(exe: &str) -> bool {
    let b = exe.as_bytes();
    if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
        let root = format!("{}:\\", (b[0] as char).to_ascii_uppercase());
        return Path::new(&root).exists();
    }
    true
}

fn command_target_exists(cmd: &str) -> bool {
    let exe = extract_startup_exe(cmd);
    if exe.is_empty() {
        return false;
    }
    if exe.contains('\\') || exe.contains(':') {
        // 若目标位于尚未接入的移动盘/外接盘，不误判为“已卸载残留”
        if !drive_root_online(&exe) {
            return true;
        }
        Path::new(&exe).exists()
    } else {
        true
    }
}

fn common_startup_dir() -> PathBuf {
    let pd = std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into());
    PathBuf::from(pd).join(r"Microsoft\Windows\Start Menu\Programs\Startup")
}

fn strip_suffix_ci<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    if s.len() >= suffix.len() {
        let split = s.len() - suffix.len();
        if s.is_char_boundary(split) && s[split..].eq_ignore_ascii_case(suffix) {
            return Some(&s[..split]);
        }
    }
    None
}

fn friendly_startup_display_name(raw_name: &str, exe_path: &str) -> String {
    let exe_low = Path::new(exe_path)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let mapped = match exe_low.as_str() {
        "hipstray.exe" | "usysdiag.exe" => Some("火绒安全软件"),
        "securityhealthsystray.exe" => Some("Windows 安全中心"),
        "rtkauduservice64.exe" | "rtkauduservice.exe" => Some("Realtek 高清音频服务"),
        "hpseuhostlauncher.exe" => Some("HP 系统热键事件服务"),
        "msedge.exe" => Some("Microsoft Edge"),
        "chrome.exe" => Some("Google Chrome"),
        "360se.exe" => Some("360 安全浏览器"),
        "360chrome.exe" | "360chromex.exe" => Some("360 极速浏览器"),
        "qqbrowser.exe" => Some("QQ 浏览器"),
        "sogouexplorer.exe" => Some("搜狗高速浏览器"),
        "gameviewer.exe" => Some("UU 远程"),
        "roxybrowser.exe" => Some("RoxyBrowser 浏览器"),
        "quark.exe" => Some("夸克浏览器"),
        "quarkclouddrive.exe" => Some("夸克网盘"),
        "baidunetdisk.exe" | "baidunetdiskhost.exe" => Some("百度网盘"),
        "alidrive.exe" | "adrive.exe" => Some("阿里云盘"),
        "thunder.exe" | "thunderstart.exe" => Some("迅雷下载"),
        "wps.exe" | "wpscenter.exe" | "wpscloudsvr.exe" | "ksolaunch.exe" => Some("WPS Office"),
        "onedrive.exe" => Some("OneDrive 云盘"),
        "ms-teams.exe" | "teams.exe" => Some("Microsoft Teams"),
        "cloudmusic.exe" => Some("网易云音乐"),
        "qqmusic.exe" => Some("QQ 音乐"),
        "kugou.exe" => Some("酷狗音乐"),
        "kwmusic.exe" => Some("酷我音乐"),
        "spotify.exe" => Some("Spotify 音乐"),
        "qqlive.exe" => Some("腾讯视频"),
        "qyclient.exe" | "iqiyi.exe" => Some("爱奇艺"),
        "youkumedia.exe" | "youku.exe" => Some("优酷视频"),
        "bilibili.exe" => Some("哔哩哔哩"),
        "douyin.exe" => Some("抖音桌面版"),
        "jianyingpro.exe" => Some("剪映专业版"),
        "capcut.exe" => Some("CapCut 剪辑"),
        "todesk.exe" => Some("ToDesk 远程控制"),
        "sunloginclient.exe" => Some("向日葵远程控制"),
        "uu.exe" | "uubooster.exe" => Some("网易 UU 加速器"),
        "leigod.exe" | "leishen.exe" => Some("雷神加速器"),
        "xunyou.exe" => Some("迅游加速器"),
        "wegame.exe" | "tgp_daemon.exe" => Some("WeGame 游戏平台"),
        "epicgameslauncher.exe" => Some("Epic 游戏启动器"),
        "battle.net.exe" => Some("暴雪战网"),
        "mumunxmain.exe" => Some("MuMu 模拟器"),
        "mumunxservice.exe" => Some("MuMu 模拟器后台服务"),
        "dnplayer.exe" => Some("雷电模拟器"),
        "wechat.exe" | "weixin.exe" => Some("微信"),
        "qq.exe" => Some("QQ"),
        "tim.exe" => Some("TIM 办公版 QQ"),
        "feishu.exe" | "lark.exe" => Some("飞书"),
        "dingtalk.exe" => Some("钉钉"),
        "wxwork.exe" => Some("企业微信"),
        "wemeetapp.exe" => Some("腾讯会议"),
        "doubao.exe" => Some("豆包桌面版"),
        "yuanbao.exe" => Some("腾讯元宝"),
        "sogoucloud.exe" | "sgtool.exe" => Some("搜狗输入法工具"),
        "wetype_server.exe" | "wetype_renderer.exe" => Some("微信输入法"),
        "360tray.exe" | "360sd.exe" => Some("360 安全卫士/杀毒"),
        "qqpctray.exe" => Some("腾讯电脑管家"),
        "steam.exe" => Some("Steam 游戏平台"),
        "discord.exe" => Some("Discord"),
        "cleara.exe" => Some("Cleara 电脑清理"),
        _ => None,
    };
    if let Some(m) = mapped {
        return m.to_string();
    }
    if !exe_path.is_empty() && Path::new(exe_path).is_file() {
        if let Some(pe) = crate::booster::pe_display_name_cached(exe_path) {
            let trimmed = pe.trim();
            if !trimmed.is_empty() && trimmed.chars().count() <= 48 {
                return trimmed.to_string();
            }
        }
    }
    let rn_low = raw_name.to_ascii_lowercase();
    if rn_low.starts_with("microsoftedgeautolaunch_") {
        return "Microsoft Edge".into();
    }
    if rn_low.starts_with("quarkupdater") {
        return "夸克自动更新".into();
    }
    if let Some(rest) = raw_name.strip_prefix("electron.app.") {
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    raw_name.to_string()
}

fn classify_startup_category(
    name: &str,
    display_name: &str,
    exe_path: &str,
    cmd: &str,
    target_exists: bool,
    protected: bool,
) -> &'static str {
    if !target_exists {
        return "orphan";
    }
    if protected {
        return "security";
    }
    let text = format!(
        "{} {} {} {}",
        name.to_ascii_lowercase(),
        display_name.to_ascii_lowercase(),
        exe_path.to_ascii_lowercase(),
        cmd.to_ascii_lowercase()
    );
    if [
        "huorong", "火绒", "sysdiag", "hipstray", "360tray", "360sd", "defender", "security",
        "antivirus", "avp", "realtek", "dolby", "nahimic", "nvidia", "intel", "amd", "hpseu",
        "driver", "audio", "触控板", "声卡", "安全",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "security";
    }
    if [
        "updater", "update.exe", "autoupdate", "更新", "service", "daemon", "helper", "launcher",
        "agent", "monitor", "tray",
    ]
    .iter()
    .any(|k| text.contains(k))
        && !["cleara", "steam", "wechat", "weixin", "qq", "feishu", "clash", "edge", "chrome", "quark"]
            .iter()
            .any(|k| text.contains(k))
    {
        return "updater";
    }
    "app"
}

/// 用大白话向普通用户解释「把这个开机启动项关掉会怎样」，消除不敢关的心理顾虑
fn startup_impact_hint(
    name: &str,
    display_name: &str,
    exe_path: &str,
    cmd: &str,
    category: &str,
    duplicate: bool,
    protected: bool,
    protected_reason: &str,
) -> String {
    if category == "orphan" {
        return "软件已被卸载，只剩无效开机记录，可放心彻底清除".into();
    }
    if protected {
        if !protected_reason.trim().is_empty() {
            return protected_reason.to_string();
        }
        return "系统核心或安全/硬件驱动组件，建议保持开启".into();
    }
    if duplicate {
        return "同一软件重复登记了开机自启，只保留一个开启即可".into();
    }
    if category == "security" {
        return "安全防护或硬件驱动托盘，一般建议保持开启".into();
    }
    let text = format!(
        "{} {} {} {}",
        name.to_ascii_lowercase(),
        display_name.to_ascii_lowercase(),
        exe_path.to_ascii_lowercase(),
        cmd.to_ascii_lowercase()
    );
    if text.contains("cleara") {
        return "Cleara 托盘内存加速常驻，后台轻占用，关闭后可随时手动打开".into();
    }
    if category == "updater" {
        return "软件后台自动检查更新程序，关掉不影响软件正常使用，开机更轻快".into();
    }
    if [
        "onedrive", "baidunetdisk", "quark", "alidrive", "aliyundrive", "123pan", "icloud",
        "jianguoyun", "dropbox", "google drive", "网盘", "云盘", "同步",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "关闭后开机不再自动后台同步文件，手动打开网盘后仍可正常同步".into();
    }
    if [
        "wechat", "weixin", "qq", "tim", "feishu", "lark", "dingtalk", "wxwork", "telegram",
        "discord", "微信", "飞书", "钉钉",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "关闭后开机不自动弹出登录，需要聊天时手动打开即可，开机更流畅".into();
    }
    if [
        "steam", "epic", "wegame", "battle.net", "riot", "mihoyo", "uu", "leigod", "xunyou",
        "qiyou", "biubiu", "加速器", "游戏",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "游戏平台或加速器开机常驻较吃内存，建议关闭，玩游戏前再手动打开".into();
    }
    if [
        "cloudmusic", "qqmusic", "kugou", "kuwo", "spotify", "bilibili", "iqiyi", "youku",
        "qqlive", "edge", "chrome", "音乐", "视频", "浏览器",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "关闭后不影响听歌、看视频或上网，需要时手动打开即可，建议关闭提速".into();
    }
    if [
        "sogou", "wetype", "iflytek", "baiduime", "logi", "lghub", "razer", "corsair",
        "输入法", "罗技", "雷蛇", "外设",
    ]
    .iter()
    .any(|k| text.contains(k))
    {
        return "外设控制或输入法托盘，需要快捷键/灯光联动时保持开启，否则可按需关闭".into();
    }
    "关闭后不影响软件本身功能，仅取消开机自动启动，需要时手动打开即可".into()
}

pub fn list_startup_items() -> Vec<StartupItem> {
    let _com = crate::exec::ComStaGuard::enter().ok();
    let mut out = Vec::new();
    let reg_specs = [
        ("hkcu", HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", STARTUP_APPROVED_RUN, "HKCU\\...\\Run", "user", false),
        ("hklm", HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", STARTUP_APPROVED_RUN, "HKLM\\...\\Run", "machine", true),
        ("hklm32", HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run", STARTUP_APPROVED_RUN32, "HKLM\\WOW6432\\Run", "machine", true),
    ];

    for (tag, hive, run_sub, app_sub, loc, scope, needs_admin) in reg_specs {
        let root = RegKey::predef(hive);
        let Ok(key) = root.open_subkey(run_sub) else {
            continue;
        };
        for (name, val) in key.enum_values().flatten() {
            let cmd = match val.vtype {
                REG_SZ | REG_EXPAND_SZ => key.get_value::<String, _>(&name).unwrap_or_default(),
                _ => continue,
            };
            let enabled = is_approved_enabled(&root, app_sub, &name);
            let exe_path = extract_startup_exe(&cmd);
            let target_exists = command_target_exists(&cmd);
            let prot = protected_startup_reason(&name, &cmd);
            let display_name = friendly_startup_display_name(&name, &exe_path);
            let category = classify_startup_category(
                &name,
                &display_name,
                &exe_path,
                &cmd,
                target_exists,
                prot.is_some(),
            )
            .to_string();
            let icon_data = if !exe_path.is_empty() && Path::new(&exe_path).is_file() {
                crate::booster::extract_icon_spec_data_url(&exe_path)
            } else {
                String::new()
            };
            let prot_reason = prot.unwrap_or("").to_string();
            let impact_hint = startup_impact_hint(
                &name,
                &display_name,
                &exe_path,
                &cmd,
                &category,
                false,
                prot.is_some(),
                &prot_reason,
            );
            out.push(StartupItem {
                id: format!("reg:{}:{}", tag, name),
                name,
                display_name,
                exe_path,
                icon_data,
                category,
                protected: prot.is_some(),
                protected_reason: prot_reason,
                duplicate: false,
                target_exists,
                command: cmd,
                location: loc.into(),
                scope: scope.into(),
                kind: "registry".into(),
                enabled,
                needs_admin: needs_admin && !crate::win::is_elevated(),
                impact_hint,
            });
        }
    }

    let mut folder_specs: Vec<(&str, winreg::HKEY, PathBuf, &str, &str, bool)> = Vec::new();
    if let Ok(ad) = std::env::var("APPDATA") {
        folder_specs.push((
            "user",
            HKEY_CURRENT_USER,
            PathBuf::from(ad).join(r"Microsoft\Windows\Start Menu\Programs\Startup"),
            "当前用户启动文件夹",
            "user",
            false,
        ));
    }
    folder_specs.push((
        "common",
        HKEY_LOCAL_MACHINE,
        common_startup_dir(),
        "所有用户启动文件夹",
        "machine",
        true,
    ));

    for (tag, hive, dir, loc, scope, needs_admin) in folder_specs {
        if has_reparse_ancestor_or_self(&dir) {
            continue;
        }
        let root = RegKey::predef(hive);
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if is_reparse_point(&p) {
                continue;
            }
            let Ok(md) = std::fs::symlink_metadata(&p) else {
                continue;
            };
            if !md.file_type().is_file() {
                continue;
            }
            let Some(fname) = entry.file_name().to_str().map(|s| s.to_string()) else {
                continue;
            };
            if fname.eq_ignore_ascii_case("desktop.ini") {
                continue;
            }
            let (display, ext_enabled) = if let Some(base) = strip_suffix_ci(&fname, ".disabled") {
                (base.to_string(), false)
            } else {
                (fname.clone(), true)
            };
            let approved_on = is_approved_enabled(&root, STARTUP_APPROVED_FOLDER, &display);
            let clean_name = strip_suffix_ci(&display, ".lnk").unwrap_or(&display).to_string();
            let p_str = p.to_string_lossy().to_string();
            let resolved_exe = if display.to_ascii_lowercase().ends_with(".lnk") {
                crate::win::resolve_lnk_target(&p).unwrap_or_else(|| p_str.clone())
            } else {
                p_str.clone()
            };
            // 离线移动盘/未挂载盘上的快捷方式目标不误标为失效残留
            let target_exists = !drive_root_online(&resolved_exe) || Path::new(&resolved_exe).exists();
            let prot = protected_startup_reason(&clean_name, &resolved_exe)
                .or_else(|| protected_startup_reason(&clean_name, &p_str));
            let display_name = friendly_startup_display_name(&clean_name, &resolved_exe);
            let category = classify_startup_category(
                &clean_name,
                &display_name,
                &resolved_exe,
                &resolved_exe,
                target_exists,
                prot.is_some(),
            )
            .to_string();
            let icon_data = if Path::new(&resolved_exe).is_file() {
                crate::booster::extract_icon_spec_data_url(&resolved_exe)
            } else {
                crate::booster::extract_icon_spec_data_url(&p_str)
            };
            let prot_reason = prot.unwrap_or("").to_string();
            let impact_hint = startup_impact_hint(
                &clean_name,
                &display_name,
                &resolved_exe,
                &p_str,
                &category,
                false,
                prot.is_some(),
                &prot_reason,
            );
            out.push(StartupItem {
                id: format!("dir:{}:{}", tag, fname),
                name: clean_name,
                display_name,
                exe_path: resolved_exe,
                icon_data,
                category,
                protected: prot.is_some(),
                protected_reason: prot_reason,
                duplicate: false,
                command: p_str,
                location: loc.into(),
                scope: scope.into(),
                kind: "folder".into(),
                enabled: ext_enabled && approved_on,
                needs_admin: needs_admin && !crate::win::is_elevated(),
                target_exists,
                impact_hint,
            });
        }
    }

    // 检测指向同一个可执行程序的重复开机自启项（如 com.roxybrowser.app 与 electron.app.RoxyBrowser）
    let mut exe_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for item in &out {
        let k = item.exe_path.trim().replace('/', "\\").to_ascii_lowercase();
        if !k.is_empty() && k.ends_with(".exe") {
            *exe_counts.entry(k).or_insert(0) += 1;
        }
    }
    for item in &mut out {
        let k = item.exe_path.trim().replace('/', "\\").to_ascii_lowercase();
        if exe_counts.get(&k).copied().unwrap_or(0) >= 2 {
            item.duplicate = true;
            if !item.protected && item.target_exists {
                item.impact_hint = startup_impact_hint(
                    &item.name,
                    &item.display_name,
                    &item.exe_path,
                    &item.command,
                    &item.category,
                    true,
                    false,
                    "",
                );
            }
        }
    }

    out.sort_by(|a, b| {
        b.enabled
            .cmp(&a.enabled)
            .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
    });
    out
}

fn is_safe_single_filename(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('\\')
        && !name.contains('/')
        && !name.contains(':')
        && !name.contains('\0')
        && !name.chars().any(|c| c.is_control())
        && !name.ends_with(' ')
        && !name.ends_with('.')
}

/// 系统默认安全/音频/输入法/触控板关键启动项（禁止通过启动项管理误关）
fn protected_startup_reason(name: &str, command: &str) -> Option<&'static str> {
    let n = name.to_ascii_lowercase();
    let c = command.replace('/', "\\").to_ascii_lowercase();
    const HINTS: &[(&str, &str)] = &[
        ("securityhealth", "Windows 安全中心托盘组件，禁止关闭"),
        ("windows defender", "Windows 安全防护组件，禁止关闭"),
        ("rtkauduservice", "Realtek 声卡音频核心服务，关闭会导致音频异常"),
        ("ravcpl", "Realtek 音频控制组件，关闭可能导致声卡异常"),
        ("realtek", "Realtek 声卡/驱动组件，保守禁止关闭"),
        ("intelaudioservice", "Intel 智音音频服务，关闭会导致无声"),
        ("dtsapo", "DTS 音频驱动组件，保守禁止关闭"),
        ("dolbydax", "Dolby 音频驱动组件，保守禁止关闭"),
        ("wavessvc", "Waves 音频驱动组件，保守禁止关闭"),
        ("nahimic", "Nahimic 音频驱动组件，保守禁止关闭"),
        ("syntpenh", "Synaptics 触控板核心驱动，关闭会导致触控板失效"),
        ("etdctrl", "ELAN 触控板核心驱动，关闭会导致触控板失效"),
        ("ctfmon", "Windows 输入法与文本服务，关闭会导致无法切换输入法"),
        ("hpsystemeventutility", "系统硬件热键与基础事件服务，保守禁止关闭"),
    ];
    for (needle, reason) in HINTS {
        if n.contains(needle) || c.contains(needle) {
            return Some(reason);
        }
    }
    None
}

pub fn set_startup_enabled(id: &str, enabled: bool) -> Result<StartupItem, String> {
    let matched = list_startup_items()
        .into_iter()
        .find(|x| x.id == id)
        .ok_or_else(|| "找不到对应的开机启动项（可能已被移除）".to_string())?;

    if !enabled {
        if let Some(reason) = protected_startup_reason(&matched.name, &matched.exe_path)
            .or_else(|| protected_startup_reason(&matched.name, &matched.command))
        {
            return Err(format!("安全保护：{}", reason));
        }
    }

    let parts: Vec<&str> = matched.id.splitn(3, ':').collect();
    if parts.len() != 3 {
        return Err("无效的启动项 ID".into());
    }
    let mut target_id = matched.id.clone();
    match parts[0] {
        "reg" => {
            let (hive, app_sub) = match parts[1] {
                "hkcu" => (HKEY_CURRENT_USER, STARTUP_APPROVED_RUN),
                "hklm" => (HKEY_LOCAL_MACHINE, STARTUP_APPROVED_RUN),
                "hklm32" => (HKEY_LOCAL_MACHINE, STARTUP_APPROVED_RUN32),
                _ => return Err("未知注册表作用域".into()),
            };
            let root = RegKey::predef(hive);
            write_approved_flag(&root, app_sub, &matched.name, enabled)?;
        }
        "dir" => {
            let (hive, dir) = match parts[1] {
                "user" => {
                    let ad = std::env::var("APPDATA").map_err(|_| "无法定位 APPDATA".to_string())?;
                    (
                        HKEY_CURRENT_USER,
                        PathBuf::from(ad).join(r"Microsoft\Windows\Start Menu\Programs\Startup"),
                    )
                }
                "common" => (HKEY_LOCAL_MACHINE, common_startup_dir()),
                _ => return Err("未知启动文件夹".into()),
            };
            if has_reparse_ancestor_or_self(&dir) {
                return Err("启动文件夹包含快捷链接或目录映射，已拒绝修改".into());
            }
            let current_path = Path::new(&matched.command);
            let Some(cur_fname) = current_path.file_name().and_then(|s| s.to_str()) else {
                return Err("无法解析启动项文件名".into());
            };
            let legacy_disabled = strip_suffix_ci(cur_fname, ".disabled");
            let base_name = legacy_disabled.unwrap_or(cur_fname);
            if !is_safe_single_filename(cur_fname) || !is_safe_single_filename(base_name) {
                return Err("启动项文件名不安全，已拒绝".into());
            }
            let root = RegKey::predef(hive);
            if enabled {
                if legacy_disabled.is_some() {
                    let disabled = dir.join(cur_fname);
                    let active = dir.join(base_name);
                    if is_reparse_point(&disabled) {
                        return Err("目标启动项是快捷链接或目录映射，已拒绝".into());
                    }
                    if std::fs::symlink_metadata(&active).is_ok() {
                        return Err(format!("启用失败：同名文件 {} 已存在", base_name));
                    }
                    let flipped = !is_approved_enabled(&root, STARTUP_APPROVED_FOLDER, base_name);
                    if flipped {
                        write_approved_flag(&root, STARTUP_APPROVED_FOLDER, base_name, true)?;
                    }
                    if let Err(e) = rename_no_replace(&disabled, &active) {
                        if flipped {
                            let _ = write_approved_flag(&root, STARTUP_APPROVED_FOLDER, base_name, false);
                        }
                        return Err(e);
                    }
                    target_id = format!("dir:{}:{}", parts[1], base_name);
                } else {
                    write_approved_flag(&root, STARTUP_APPROVED_FOLDER, base_name, true)?;
                }
            } else {
                // 使用与 Windows 任务管理器完全同步的 StartupApproved\StartupFolder 标记禁用，避免重命名 .disabled 冲突
                write_approved_flag(&root, STARTUP_APPROVED_FOLDER, base_name, false)?;
            }
        }
        _ => return Err("未知启动项类型".into()),
    }

    list_startup_items()
        .into_iter()
        .find(|x| x.id == target_id)
        .ok_or_else(|| "已更新但未重新读取到该启动项".into())
}

fn delete_approved_value_best_effort(root: &RegKey, approved_sub: &str, name: &str) {
    if let Ok(k) = root.open_subkey_with_flags(approved_sub, KEY_SET_VALUE) {
        let _ = k.delete_value(name);
    }
}

fn remove_single_orphan_item(matched: &StartupItem) -> Result<String, String> {
    if matched.protected
        || protected_startup_reason(&matched.name, &matched.exe_path).is_some()
        || protected_startup_reason(&matched.name, &matched.command).is_some()
    {
        return Err("该条目属于系统安全或核心硬件保护项，禁止删除".into());
    }
    if matched.target_exists {
        return Err("对应程序仍然存在，为防误删仅允许移除“已卸载残留”条目（正常程序请用开关禁用）".into());
    }
    if !matched.exe_path.is_empty() && !drive_root_online(&matched.exe_path) {
        return Err("程序原所在磁盘当前未接入，为防误删移动盘软件已保守跳过".into());
    }
    let parts: Vec<&str> = matched.id.splitn(3, ':').collect();
    if parts.len() != 3 {
        return Err("无效的启动项 ID".into());
    }
    match parts[0] {
        "reg" => {
            let (hive, run_sub, app_sub) = match parts[1] {
                "hkcu" => (
                    HKEY_CURRENT_USER,
                    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run",
                    STARTUP_APPROVED_RUN,
                ),
                "hklm" => (
                    HKEY_LOCAL_MACHINE,
                    r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run",
                    STARTUP_APPROVED_RUN,
                ),
                "hklm32" => (
                    HKEY_LOCAL_MACHINE,
                    r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run",
                    STARTUP_APPROVED_RUN32,
                ),
                _ => return Err("未知注册表作用域".into()),
            };
            let root = RegKey::predef(hive);
            let run_key = root
                .open_subkey_with_flags(run_sub, KEY_SET_VALUE | KEY_QUERY_VALUE)
                .map_err(|e| format!("打开启动项注册表失败（系统级条目请先点「按需提权」）：{e}"))?;
            run_key
                .delete_value(&matched.name)
                .map_err(|e| format!("删除失效启动项失败：{e}"))?;
            delete_approved_value_best_effort(&root, app_sub, &matched.name);
        }
        "dir" => {
            let (hive, dir) = match parts[1] {
                "user" => {
                    let ad = std::env::var("APPDATA").map_err(|_| "无法定位 APPDATA".to_string())?;
                    (
                        HKEY_CURRENT_USER,
                        PathBuf::from(ad).join(r"Microsoft\Windows\Start Menu\Programs\Startup"),
                    )
                }
                "common" => (HKEY_LOCAL_MACHINE, common_startup_dir()),
                _ => return Err("未知启动文件夹".into()),
            };
            if has_reparse_ancestor_or_self(&dir) {
                return Err("启动文件夹包含快捷链接或目录映射，已拒绝删除".into());
            }
            let current_path = Path::new(&matched.command);
            let Some(cur_fname) = current_path.file_name().and_then(|s| s.to_str()) else {
                return Err("无法解析启动项文件名".into());
            };
            let base_name = strip_suffix_ci(cur_fname, ".disabled").unwrap_or(cur_fname);
            if !is_safe_single_filename(cur_fname) || !is_safe_single_filename(base_name) {
                return Err("启动项文件名不安全，已拒绝".into());
            }
            let target = dir.join(cur_fname);
            let md = std::fs::symlink_metadata(&target)
                .map_err(|_| "该启动快捷方式已不存在".to_string())?;
            if is_reparse_point(&target) || !md.file_type().is_file() {
                return Err("目标不是普通启动快捷方式文件，已拒绝删除".into());
            }
            std::fs::remove_file(&target)
                .map_err(|e| format!("删除失效启动快捷方式失败（系统级条目请先点「按需提权」）：{e}"))?;
            let root = RegKey::predef(hive);
            delete_approved_value_best_effort(&root, STARTUP_APPROVED_FOLDER, base_name);
        }
        _ => return Err("未知启动项类型".into()),
    }
    Ok(format!("已彻底清除失效残留「{}」", matched.display_name))
}

/// 彻底移除单条“已卸载残留”开机启动项（并同步清除 StartupApproved 孤儿记录）
pub fn delete_startup_orphan(id: &str) -> Result<String, String> {
    let matched = list_startup_items()
        .into_iter()
        .find(|x| x.id == id)
        .ok_or_else(|| "找不到对应的开机启动项（可能已被清理）".to_string())?;
    remove_single_orphan_item(&matched)
}

/// 一键清除当前全部“已卸载残留”开机启动项
pub fn delete_all_startup_orphans() -> StartupCleanupResult {
    let orphans: Vec<StartupItem> = list_startup_items()
        .into_iter()
        .filter(|x| (!x.target_exists || x.category == "orphan") && !x.protected)
        .collect();
    let mut deleted_count = 0usize;
    let mut skipped_admin_count = 0usize;
    let mut failed: Vec<(String, String)> = Vec::new();
    for item in orphans {
        if item.needs_admin {
            skipped_admin_count += 1;
            continue;
        }
        match remove_single_orphan_item(&item) {
            Ok(_) => deleted_count += 1,
            Err(e) => failed.push((item.display_name, e)),
        }
    }
    let message = if deleted_count > 0 && skipped_admin_count > 0 {
        format!(
            "已清除 {} 项失效启动残留；另有 {} 项系统级残留需点击「按需提权」后清除",
            deleted_count, skipped_admin_count
        )
    } else if deleted_count > 0 {
        format!("已彻底清除全部 {} 项失效开机启动残留", deleted_count)
    } else if skipped_admin_count > 0 {
        format!(
            "这 {} 项失效残留属于所有用户系统级启动项，请先点击「按需提权」后再清除",
            skipped_admin_count
        )
    } else if !failed.is_empty() {
        format!("清除失效残留失败：{}", failed[0].1)
    } else {
        "当前没有可清除的失效启动残留".into()
    };
    StartupCleanupResult {
        deleted_count,
        skipped_admin_count,
        failed,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_deleting_live_or_protected_startup_items() {
        let live = StartupItem {
            id: "reg:hkcu:DemoLive".into(),
            name: "DemoLive".into(),
            display_name: "DemoLive".into(),
            exe_path: r"C:\Demo\app.exe".into(),
            icon_data: String::new(),
            category: "app".into(),
            protected: false,
            protected_reason: String::new(),
            duplicate: false,
            command: r"C:\Demo\app.exe".into(),
            location: "HKCU\\...\\Run".into(),
            scope: "user".into(),
            kind: "registry".into(),
            enabled: false,
            needs_admin: false,
            target_exists: true,
            impact_hint: String::new(),
        };
        assert!(remove_single_orphan_item(&live).is_err());

        let prot = StartupItem {
            target_exists: false,
            protected: true,
            name: "SecurityHealth".into(),
            display_name: "Windows 安全中心".into(),
            ..live
        };
        assert!(remove_single_orphan_item(&prot).is_err());
    }

    #[test]
    fn handles_unquoted_space_paths_and_case_insensitive_suffix() {
        let dir = std::env::temp_dir().join(format!("cleara start {}", crate::util::random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("Agent App.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let cmd = format!("{} --silent -tray", exe.display());
        assert!(command_target_exists(&cmd));
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(strip_suffix_ci("MyApp.LNK", ".lnk"), Some("MyApp"));
        assert_eq!(strip_suffix_ci("MyApp.lnk.DISABLED", ".disabled"), Some("MyApp.lnk"));

        // 已卸载目标（磁盘不存在）且无引号含空格命令，也不应截断为 C:\Program
        let ghost_cmd = r"C:\Program Files\Deleted Vendor App\agent.exe --silent --helper other.exe";
        assert_eq!(
            extract_startup_exe(ghost_cmd),
            r"C:\Program Files\Deleted Vendor App\agent.exe"
        );
        let ghost_no_args = r"C:\Program Files\Deleted Vendor App\agent.exe";
        assert_eq!(extract_startup_exe(ghost_no_args), ghost_no_args);
    }

    #[test]
    fn protects_critical_audio_and_security_startup_items() {
        assert!(protected_startup_reason("SecurityHealth", r"C:\Windows\System32\SecurityHealthSystray.exe").is_some());
        assert!(protected_startup_reason("RtkAudUService", r"C:\Windows\System32\RtkAudUService64.exe").is_some());
        assert!(protected_startup_reason("Spotify", r"C:\Users\me\AppData\Roaming\Spotify\Spotify.exe").is_none());
    }

    #[test]
    fn classifies_startup_categories_and_friendly_names() {
        assert_eq!(
            classify_startup_category("Osmium", "Osmium Updater", r"C:\Users\me\Osmium\Osmium.Updater.exe", "", true, false),
            "updater"
        );
        assert_eq!(
            classify_startup_category("sysdiag", "火绒安全软件", r"C:\Program Files\Huorong\Sysdiag\bin\hipstray.exe", "", true, false),
            "security"
        );
        assert_eq!(
            classify_startup_category("OldApp", "OldApp", r"C:\Missing\old.exe", "", false, false),
            "orphan"
        );
        assert_eq!(
            friendly_startup_display_name("MicrosoftEdgeAutoLaunch_3077891796A18346", r"C:\Missing\msedge.exe"),
            "Microsoft Edge"
        );
        assert!(
            startup_impact_hint("WeChat", "微信", r"C:\Tencent\WeChat.exe", "", "app", false, false, "")
                .contains("手动打开")
        );
        assert!(
            startup_impact_hint("OneDrive", "OneDrive 云盘", r"C:\OneDrive.exe", "", "app", false, false, "")
                .contains("同步")
        );
        assert!(
            startup_impact_hint("OldApp", "OldApp", r"C:\Missing\old.exe", "", "orphan", false, false, "")
                .contains("彻底清除")
        );
    }
}
