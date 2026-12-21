//! 开机启动项管理（与 Windows 任务管理器同步的 StartupApproved 无损开关）

use crate::model::StartupItem;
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
    // 尝试按空格边界寻找真实存在的 .exe / .bat / .cmd / .lnk / .vbs 路径
    let bytes = s.as_bytes();
    let mut best: Option<&str> = None;
    for (idx, b) in bytes.iter().enumerate() {
        if *b == b' ' {
            let cand = s[..idx].trim();
            let low = cand.to_ascii_lowercase();
            if (low.ends_with(".exe")
                || low.ends_with(".cmd")
                || low.ends_with(".bat")
                || low.ends_with(".lnk")
                || low.ends_with(".vbs"))
                && Path::new(cand).exists()
            {
                best = Some(cand);
            }
        }
    }
    if let Some(found) = best {
        return found.to_string();
    }
    s.split_whitespace().next().unwrap_or("").to_string()
}

fn command_target_exists(cmd: &str) -> bool {
    let exe = extract_startup_exe(cmd);
    if exe.is_empty() {
        return false;
    }
    if exe.contains('\\') || exe.contains(':') {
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

pub fn list_startup_items() -> Vec<StartupItem> {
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
            out.push(StartupItem {
                id: format!("reg:{}:{}", tag, name),
                name,
                target_exists: command_target_exists(&cmd),
                command: cmd,
                location: loc.into(),
                scope: scope.into(),
                kind: "registry".into(),
                enabled,
                needs_admin: needs_admin && !crate::win::is_elevated(),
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
            out.push(StartupItem {
                id: format!("dir:{}:{}", tag, fname),
                name: clean_name,
                command: p.to_string_lossy().to_string(),
                location: loc.into(),
                scope: scope.into(),
                kind: "folder".into(),
                enabled: ext_enabled && approved_on,
                needs_admin: needs_admin && !crate::win::is_elevated(),
                target_exists: true,
            });
        }
    }

    out.sort_by(|a, b| {
        b.enabled
            .cmp(&a.enabled)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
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
        if let Some(reason) = protected_startup_reason(&matched.name, &matched.command) {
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
                return Err("启动文件夹包含重解析点，已拒绝修改".into());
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
                        return Err("目标启动项是重解析点，已拒绝".into());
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

#[cfg(test)]
mod tests {
    use super::*;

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
    }

    #[test]
    fn protects_critical_audio_and_security_startup_items() {
        assert!(protected_startup_reason("SecurityHealth", r"C:\Windows\System32\SecurityHealthSystray.exe").is_some());
        assert!(protected_startup_reason("RtkAudUService", r"C:\Windows\System32\RtkAudUService64.exe").is_some());
        assert!(protected_startup_reason("Spotify", r"C:\Users\me\AppData\Roaming\Spotify\Spotify.exe").is_none());
    }
}
