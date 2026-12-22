//! 内存加速配置持久化、白名单管理与全局内存/显示器工作区查询。

use super::ffi::{exe_stem, GetMonitorInfoW, MonitorFromPoint, MonitorInfo, WinPoint};
use crate::model::{BoosterConfig, MemStatus};
use crate::util::atomic_write_bytes;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use windows::Win32::Foundation::RECT;
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::UI::WindowsAndMessaging::{
    SystemParametersInfoW, SPI_GETWORKAREA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
};
// ======================= 配置读写与内存/工作区查询 =======================

pub(super) static CONFIG_LOCK: Mutex<()> = Mutex::new(());

pub(super) fn norm_proc_key(s: &str) -> String {
    s.trim().replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase()
}

pub(super) fn config_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
        .join("booster.json")
}

pub(super) fn normalize_cfg(mut cfg: BoosterConfig) -> BoosterConfig {
    cfg.checked = cfg
        .checked
        .into_iter()
        .map(|s| norm_proc_key(&s))
        .filter(|s| !s.is_empty())
        .collect();
    cfg.whitelist = cfg
        .whitelist
        .into_iter()
        .map(|s| norm_proc_key(&s))
        .filter(|s| !s.is_empty())
        .collect();
    cfg
}

pub fn load_config() -> BoosterConfig {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_config_at(&config_path())
}

/// 严格读取（fail-closed）：终止进程、释放端口及所有配置变更均须使用，防止损坏/重解析点丢失白名单
pub fn load_config_strict() -> Result<BoosterConfig, String> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_config_strict_at(&config_path())
}

pub(super) fn load_config_strict_at(path: &Path) -> Result<BoosterConfig, String> {
    if std::fs::symlink_metadata(path).is_ok() && crate::util::has_reparse_ancestor_or_self(path) {
        return Err("内存加速配置文件路径包含快捷链接或目录映射，为防止白名单保护失效已中止操作".into());
    }
    match std::fs::read_to_string(path) {
        Ok(txt) => serde_json::from_str::<BoosterConfig>(txt.trim_start_matches('\u{feff}'))
            .map(normalize_cfg)
            .map_err(|e| format!("内存加速配置文件损坏，为保护白名单进程已中止操作：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BoosterConfig::default()),
        Err(e) => Err(format!("无法读取内存加速配置文件（已保守中止）：{e}")),
    }
}

pub(super) fn load_config_at(path: &Path) -> BoosterConfig {
    load_config_strict_at(path).unwrap_or_default()
}

pub fn save_config(cfg: BoosterConfig) -> Result<BoosterConfig, String> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    save_config_at(&config_path(), cfg)
}

/// 仅更新底部三个开关选项（持锁 + 严格读取，绝不在读取失败时拿空配置覆写抹除白名单）
pub fn patch_options(trim_memory: bool, kill_tree: bool, deep_trim: bool) -> Result<BoosterConfig, String> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = config_path();
    let mut cfg = load_config_strict_at(&p)?;
    cfg.trim_memory = trim_memory;
    cfg.kill_tree = kill_tree;
    cfg.deep_trim = deep_trim;
    save_config_at(&p, cfg)
}

pub(super) fn save_config_at(path: &Path, cfg: BoosterConfig) -> Result<BoosterConfig, String> {
    let clean = normalize_cfg(cfg);
    let bytes = serde_json::to_vec_pretty(&clean).map_err(|e| e.to_string())?;
    atomic_write_bytes(path, &bytes)?;
    Ok(clean)
}

pub(super) fn is_whitelisted(cfg: &BoosterConfig, key: &str, exe_name: &str) -> bool {
    let k_low = norm_proc_key(key);
    let e_low = exe_name.to_ascii_lowercase();
    let stem = exe_stem(exe_name);
    cfg.whitelist.contains(&k_low) || cfg.whitelist.contains(&e_low) || cfg.whitelist.contains(&stem)
}

pub fn update_whitelist(key: &str, add: bool) -> Result<BoosterConfig, String> {
    let norm = norm_proc_key(key);
    if norm.is_empty() {
        return Err("无效的进程标识".into());
    }
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = config_path();
    let mut cfg = load_config_strict_at(&p)?;
    if add {
        cfg.whitelist.insert(norm.clone());
        cfg.checked.remove(&norm);
    } else {
        cfg.whitelist.remove(&norm);
    }
    save_config_at(&p, cfg)
}

/// 启动时自动清空跨天遗留的进程勾选记录（保留白名单与开关偏好），防止次日点加速误关昨天勾过的软件
pub fn clear_checked_on_startup() {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = config_path();
    if let Ok(mut cfg) = load_config_strict_at(&p) {
        if !cfg.checked.is_empty() {
            cfg.checked.clear();
            let _ = save_config_at(&p, cfg);
        }
    }
}

pub fn set_group_checked(key: &str, checked: bool) -> Result<BoosterConfig, String> {
    let norm = norm_proc_key(key);
    if norm.is_empty() {
        return Err("无效的进程标识".into());
    }
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = config_path();
    let mut cfg = load_config_strict_at(&p)?;
    if checked {
        if !cfg.whitelist.contains(&norm) {
            cfg.checked.insert(norm);
        }
    } else {
        cfg.checked.remove(&norm);
    }
    save_config_at(&p, cfg)
}

pub fn mem_status() -> MemStatus {
    let mut ms = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    let ok = unsafe { GlobalMemoryStatusEx(&mut ms).is_ok() };
    if !ok || ms.ullTotalPhys == 0 {
        return MemStatus::default();
    }
    let used = ms.ullTotalPhys.saturating_sub(ms.ullAvailPhys);
    MemStatus {
        percent: ms.dwMemoryLoad.min(100),
        total_bytes: ms.ullTotalPhys,
        used_bytes: used,
        avail_bytes: ms.ullAvailPhys,
    }
}

pub fn work_area() -> Option<(i32, i32, i32, i32)> {
    let mut r = RECT::default();
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut r as *mut _ as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .is_ok()
    };
    if ok && r.right > r.left && r.bottom > r.top {
        Some((r.left, r.top, r.right, r.bottom))
    } else {
        None
    }
}

/// 多显示器感知：根据托盘点击坐标定位所在显示器的工作区（回退至主显示器）
pub fn work_area_for_point(anchor: Option<(i32, i32)>) -> Option<(i32, i32, i32, i32)> {
    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    if let Some((x, y)) = anchor {
        let hmon = unsafe { MonitorFromPoint(WinPoint { x, y }, MONITOR_DEFAULTTONEAREST) };
        if !hmon.is_null() {
            let mut mi = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: RECT::default(),
                rc_work: RECT::default(),
                dw_flags: 0,
            };
            if unsafe { GetMonitorInfoW(hmon, &mut mi) } != 0
                && mi.rc_work.right > mi.rc_work.left
                && mi.rc_work.bottom > mi.rc_work.top
            {
                return Some((mi.rc_work.left, mi.rc_work.top, mi.rc_work.right, mi.rc_work.bottom));
            }
        }
    }
    work_area()
}

