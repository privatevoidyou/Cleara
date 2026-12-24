//! 内存加速与常驻进程管理核心引擎：
//! - 按 FFI / PE 图标 / 配置持久化 / 进程与端口枚举 / 瘦身与关闭动作拆分为独立子模块
//! - 严格遵循系统与杀软硬保护红线、前台与音频播放免打扰保护以及温和关闭优先原则

mod actions;
mod auto_trim;
mod config;
mod ffi;
mod pe_icon;
mod process;
mod tray_icon;

#[cfg(test)]
mod tests;

pub use actions::{close_blocking_apps, kill_port_process, run_boost, trim_group_memory};
pub use auto_trim::{
    normalize_auto_trim_cd_mins, AutoTrimMonitor, AUTO_TRIM_POLL_SECS, AUTO_TRIM_THRESHOLD_PCT,
};
pub use config::{
    clear_checked_on_startup, load_config_strict, mem_status, patch_options, save_config,
    set_group_checked, update_whitelist, work_area_for_point,
};
pub(crate) use pe_icon::{extract_icon_spec_data_url, pe_display_name_cached};
pub use process::scan_booster;
pub use tray_icon::{render_tray_ram_icon_rgba, render_tray_ram_icon_rgba_styled};

#[cfg(test)]
use actions::collect_trim_exempt_pids;
#[cfg(test)]
use config::{load_config_at, load_config_strict_at, save_config_at};
#[cfg(test)]
use ffi::{query_private_ws_map_nt, ProcInfo};
#[cfg(test)]
use pe_icon::encode_rgba_png;
#[cfg(test)]
use process::{
    app_install_vendor_root, classify_bind_scope, classify_group_kind,
    collect_verified_descendants, is_noisy_hidden_window_title, is_protected_core,
    partition_processes_by_owner_key, port_from_network_u32, query_proc_memory,
    resolve_active_fg_pid, WinInventory,
};
