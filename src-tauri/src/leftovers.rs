//! 软件卸载残留注册表扫描与安全清理（独立模块）
//!
//! 仅认定同时满足以下 4 项严格条件的 Uninstall 子键为「可安全移除的失效卸载残留」：
//! 1. 具备 DisplayName，且非系统组件（SystemComponent != 1、无 ParentKeyName、非 WindowsInstaller / 系统补丁 / 运行库 / 驱动）
//! 2. InstallLocation 为本地固定磁盘绝对路径、所在盘符当前在线且目录明确不存在
//! 3. 不存在仍可用的卸载程序（UninstallString / QuietUninstallString 指向的本地程序不存在，且非 msiexec / rundll32 等系统卸载命令）
//! 4. 清理前实时二次核验上述全部条件，仅删除对应单个 Uninstall 叶子子键，绝不波及任何正常软件

use crate::model::{CleanLeftoversResult, UninstallLeftover};
use crate::util::{expand_env, is_fixed_drive_letter};
use std::collections::HashSet;
use std::path::Path;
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
}
