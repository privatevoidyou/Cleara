//! 内存加速静态保护白名单、Win32/NT FFI 声明与基础进程结构。

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::OnceLock;
use std::time::Duration;
use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, RECT};
pub(super) const GRACEFUL_WAIT: Duration = Duration::from_secs(5);
pub(super) const GRACEFUL_POLL: Duration = Duration::from_millis(120);
pub(super) const MAX_CACHE_ENTRIES: usize = 600;

/// 始终受保护的系统 / 安全 / 音频 / 驱动 / 输入法 / 桌面壳核心进程名（小写，不含 .exe）
pub(super) const PROTECTED_STEMS: &[&str] = &[
    // Windows 内核与会话基础
    "system",
    "idle",
    "registry",
    "memory compression",
    "secure system",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "lsaiso",
    "smss",
    "svchost",
    "dwm",
    "explorer",
    "fontdrvhost",
    "sihost",
    "conhost",
    "dllhost",
    "runtimebroker",
    "taskhostw",
    "startmenuexperiencehost",
    "shellexperiencehost",
    "searchhost",
    "searchapp",
    "searchindexer",
    "logonui",
    "userinit",
    "spoolsv",
    "wmiprvse",
    "wudfhost",
    "wudfcompanionhost",
    "lockapp",
    "applicationframehost",
    "systemsettingsbroker",
    "smartscreen",
    "dashost",
    "sppsvc",
    "winstore.app",
    "widgets",
    "widgetservice",
    "phoneexperiencehost",
    "crossdeviceservice",
    "useroobebroker",
    "backgroundtaskhost",
    "shellhost",
    "chxsmartscreen",
    "werfault",
    "werfaultsecure",
    "taskmgr",
    "regedit",
    "mmc",
    "msiexec",
    "tiworker",
    "trustedinstaller",
    "snippingtool",
    "screensketch",
    "pickerhost",
    "credentialuibroker",
    "consent",
    "wlanext",
    "gamebar",
    "gamebarftserver",
    // 系统安全防护与常见安全软件
    "msmpeng",
    "nissrv",
    "securityhealthservice",
    "securityhealthsystray",
    "mpdefendercoreservice",
    "sysdiag",
    "usysdiag",
    "hipsdaemon",
    "hipstray",
    "wsctrl",
    "hrfw",
    "avp",
    "ekrn",
    "egui",
    "bdagent",
    "zhudongfangyu",
    "360tray",
    "360sd",
    // 音频 / 声卡 / 蓝牙音频 / DSP 驱动服务与托盘助手（绝不可杀或降级）
    "audiodg",
    "rtkauduservice64",
    "rtkauduservice",
    "ravcpl64",
    "ravbg64",
    "rtkngui64",
    "realtekaudio",
    "intelaudioservice",
    "dtsapo4service",
    "dtsaudio",
    "dolbydax2trayicon",
    "dolbydax3trayicon",
    "dolbyaccess",
    "dax3api",
    "nahimicsvc32",
    "nahimicsvc64",
    "nahimic3",
    "wavessvc64",
    "wavesmaxxaudio",
    "maxxaudio",
    "fmapp",
    "hpaudioanalytics",
    "hpaudioswitch",
    "bthudtask",
    "bttray",
    "btstackserver",
    // 显卡 / 触控板 / 硬件热键驱动组件
    "nvcontainer",
    "nvdisplay.container",
    "igcctray",
    "igcc",
    "igfxem",
    "igfxhk",
    "igfxtray",
    "radeonsoftware",
    "amdrsserv",
    "cncmd",
    "syntpenh",
    "syntphelper",
    "etdctrl",
    "etdservice",
    "hidmonitor",
    "hpsystemeventutility",
    "hpsystemeventutilityhost",
    "hpcommrecovery",
    "fnhotkeyutility",
    // 系统与常用输入法（误杀会导致全系统无法打字）
    "ctfmon",
    "chsime",
    "textinputhost",
    "inputapp",
    "tabtip",
    "sogoucloud",
    "sgtool",
    "sgsmartassistant",
    "weaselserver",
    // 自身
    "cleaner",
    "cleara",
];

/// 受保护的输入法 / 音频 / 硬件驱动进程名前缀（小写，不含 .exe）
pub(super) const PROTECTED_STEM_PREFIXES: &[&str] = &[
    "msime",
    "sogouime",
    "baiduime",
    "qqpy",
    "wetype",
    "wechataime",
    "iflyime",
    "rtkaudu",
    "dtsapo",
    "dolbydax",
    "nahimic",
    "wavessvc",
];

/// 受保护的 Windows 内置能力与硬件驱动安装路径片段（小写，反斜杠归一化）
pub(super) const PROTECTED_PATH_HINTS: &[&str] = &[
    r"\program files\windowsapps\microsoft.",
    r"\program files\windowsapps\realtek",
    r"\program files\windowsapps\dolby",
    r"\program files\windowsapps\dts",
    r"\program files\windowsapps\waves",
    r"\program files\windowsapps\nahimic",
    r"\program files\windowsapps\appup.intel",
    r"\program files\windowsapps\nvidiacorp",
    r"\program files\windowsapps\advancedmicrodevices",
    r"\program files\windowsapps\synaptics",
    r"\program files\windowsapps\elan",
    r"\program files\windowsapps\ad2f1837.hpsystemeventutility",
    r"\program files\windowsapps\ad2f1837.hpaudiocontrol",
    r"\program files\realtek\",
    r"\program files (x86)\realtek\",
    r"\program files\intel\",
    r"\program files\nvidia corporation\",
    r"\program files\amd\",
    r"\program files\synaptics\",
    r"\program files\elantech\",
    r"\program files\dolby\",
    r"\program files\dts\",
    r"\program files\waves\",
    r"\program files\nahimic\",
];

/// 常见音视频播放与录屏程序名（整理后台内存时免打扰，防止播放卡顿或断音；用户仍可在应用列表主动勾选关闭）
pub(super) const MEDIA_TRIM_EXEMPT_STEMS: &[&str] = &[
    "kugou",
    "cloudmusic",
    "qqmusic",
    "spotify",
    "kwmusic",
    "foobar2000",
    "potplayermini64",
    "potplayermini",
    "vlc",
    "mpv",
    "aimp",
    "musicbee",
    "applemusic",
    "itunes",
    "obs64",
    "obs32",
];

#[link(name = "kernel32")]
extern "system" {
    pub(super) fn ProcessIdToSessionId(dw_process_id: u32, p_session_id: *mut u32) -> i32;
    pub(super) fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    pub(super) fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
    pub(super) fn GetLastError() -> u32;
}

pub(super) type NtSetSystemInformationFn = unsafe extern "system" fn(i32, *const c_void, u32) -> i32;
pub(super) type NtQuerySystemInformationFn = unsafe extern "system" fn(i32, *mut c_void, u32, *mut u32) -> i32;

pub(super) fn resolve_nt_query_system_information() -> Option<NtQuerySystemInformationFn> {
    static CACHE: OnceLock<Option<NtQuerySystemInformationFn>> = OnceLock::new();
    *CACHE.get_or_init(|| unsafe {
        let mod_name = wide_z("ntdll.dll");
        let hmod = GetModuleHandleW(mod_name.as_ptr());
        if hmod.is_null() {
            return None;
        }
        let proc = GetProcAddress(hmod, b"NtQuerySystemInformation\0".as_ptr());
        if proc.is_null() {
            None
        } else {
            Some(std::mem::transmute::<*const c_void, NtQuerySystemInformationFn>(proc))
        }
    })
}

/// 兼容老版本 Windows 10（不支持 PROCESS_MEMORY_COUNTERS_EX2 时）的专用工作集读取：
/// 通过 SystemProcessInformation(5) 一次性取回各 PID 的 WorkingSetPrivateSize（x64 offset 0x08）
#[cfg(target_pointer_width = "64")]
pub(super) fn query_private_ws_map_nt() -> HashMap<u32, u64> {
    let mut map = HashMap::new();
    let Some(nt_query) = resolve_nt_query_system_information() else {
        return map;
    };
    const SYSTEM_PROCESS_INFORMATION_CLASS: i32 = 5;
    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004u32 as i32;
    let mut buf_len: u32 = 512 * 1024;
    let mut words: Vec<u64> = vec![0u64; (buf_len as usize + 7) / 8];
    for _ in 0..6 {
        let byte_cap = (words.len() * 8).min(u32::MAX as usize) as u32;
        let mut ret_len: u32 = 0;
        let status = unsafe {
            nt_query(
                SYSTEM_PROCESS_INFORMATION_CLASS,
                words.as_mut_ptr() as *mut c_void,
                byte_cap,
                &mut ret_len,
            )
        };
        if status == STATUS_INFO_LENGTH_MISMATCH {
            buf_len = ret_len.max(byte_cap.saturating_mul(2)).min(64 * 1024 * 1024);
            words.resize((buf_len as usize + 7) / 8, 0);
            continue;
        }
        if status < 0 {
            return map;
        }
        let valid_len = if ret_len > 0 {
            (ret_len as usize).min(words.len() * 8)
        } else {
            words.len() * 8
        };
        let buf = unsafe { std::slice::from_raw_parts(words.as_ptr() as *const u8, valid_len) };
        let mut off = 0usize;
        while off + 0x98 <= buf.len() {
            let next_off = u32::from_ne_bytes(buf[off..off + 4].try_into().unwrap_or([0; 4])) as usize;
            let ws_priv_raw = i64::from_ne_bytes(buf[off + 0x08..off + 0x10].try_into().unwrap_or([0; 8]));
            let pid_raw = usize::from_ne_bytes(buf[off + 0x50..off + 0x58].try_into().unwrap_or([0; 8]));
            let ws_total = usize::from_ne_bytes(buf[off + 0x90..off + 0x98].try_into().unwrap_or([0; 8])) as u64;
            if pid_raw > 0 && pid_raw <= u32::MAX as usize && ws_priv_raw >= 0 {
                let ws_priv = ws_priv_raw as u64;
                if ws_total == 0 || ws_priv <= ws_total.saturating_add(4 * 1024 * 1024) {
                    map.insert(pid_raw as u32, ws_priv);
                }
            }
            if next_off == 0 || off.saturating_add(next_off) <= off {
                break;
            }
            off = off.saturating_add(next_off);
        }
        break;
    }
    map
}

#[cfg(not(target_pointer_width = "64"))]
pub(super) fn query_private_ws_map_nt() -> HashMap<u32, u64> {
    HashMap::new()
}

pub(super) fn resolve_nt_set_system_information() -> Option<NtSetSystemInformationFn> {
    static CACHE: OnceLock<Option<NtSetSystemInformationFn>> = OnceLock::new();
    *CACHE.get_or_init(|| unsafe {
        let mod_name = wide_z("ntdll.dll");
        let hmod = GetModuleHandleW(mod_name.as_ptr());
        if hmod.is_null() {
            return None;
        }
        let proc = GetProcAddress(hmod, b"NtSetSystemInformation\0".as_ptr());
        if proc.is_null() {
            None
        } else {
            Some(std::mem::transmute::<*const c_void, NtSetSystemInformationFn>(proc))
        }
    })
}

#[link(name = "iphlpapi")]
extern "system" {
    pub(super) fn GetExtendedTcpTable(
        p_tcp_table: *mut c_void,
        pdw_size: *mut u32,
        b_order: i32,
        ul_af: u32,
        table_class: u32,
        reserved: u32,
    ) -> u32;
}

#[link(name = "version")]
extern "system" {
    pub(super) fn GetFileVersionInfoSizeW(lptstr_filename: *const u16, lpdw_handle: *mut u32) -> u32;
    pub(super) fn GetFileVersionInfoW(
        lptstr_filename: *const u16,
        dw_handle: u32,
        dw_len: u32,
        lp_data: *mut c_void,
    ) -> i32;
    pub(super) fn VerQueryValueW(
        p_block: *const c_void,
        lp_sub_block: *const u16,
        lplp_buffer: *mut *const c_void,
        pu_len: *mut u32,
    ) -> i32;
}

#[repr(C)]
pub(super) struct ShFileInfoW {
    pub(super) h_icon: *mut c_void,
    pub(super) i_icon: i32,
    pub(super) dw_attributes: u32,
    pub(super) sz_display_name: [u16; 260],
    pub(super) sz_type_name: [u16; 80],
}

#[repr(C)]
pub(super) struct BitmapInfoHeader {
    pub(super) bi_size: u32,
    pub(super) bi_width: i32,
    pub(super) bi_height: i32,
    pub(super) bi_planes: u16,
    pub(super) bi_bit_count: u16,
    pub(super) bi_compression: u32,
    pub(super) bi_size_image: u32,
    pub(super) bi_x_pels_per_meter: i32,
    pub(super) bi_y_pels_per_meter: i32,
    pub(super) bi_clr_used: u32,
    pub(super) bi_clr_important: u32,
}

#[repr(C)]
pub(super) struct BitmapInfo {
    pub(super) bmi_header: BitmapInfoHeader,
    pub(super) bmi_colors: [u32; 1],
}

#[link(name = "shell32")]
extern "system" {
    pub(super) fn SHGetFileInfoW(
        psz_path: *const u16,
        dw_file_attributes: u32,
        psfi: *mut ShFileInfoW,
        cb_file_info: u32,
        u_flags: u32,
    ) -> usize;
    pub(super) fn ExtractIconExW(
        lpsz_file: *const u16,
        n_icon_index: i32,
        phicon_large: *mut *mut c_void,
        phicon_small: *mut *mut c_void,
        n_icons: u32,
    ) -> u32;
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct WinPoint {
    pub(super) x: i32,
    pub(super) y: i32,
}

#[repr(C)]
pub(super) struct MonitorInfo {
    pub(super) cb_size: u32,
    pub(super) rc_monitor: RECT,
    pub(super) rc_work: RECT,
    pub(super) dw_flags: u32,
}

#[link(name = "user32")]
extern "system" {
    pub(super) fn DrawIconEx(
        hdc: *mut c_void,
        x_left: i32,
        y_top: i32,
        h_icon: *mut c_void,
        cx_width: i32,
        cy_width: i32,
        istep_if_ani_cur: u32,
        hbr_flicker_free_draw: *mut c_void,
        di_flags: u32,
    ) -> i32;
    pub(super) fn DestroyIcon(h_icon: *mut c_void) -> i32;
    pub(super) fn MonitorFromPoint(pt: WinPoint, dw_flags: u32) -> *mut c_void;
    pub(super) fn GetMonitorInfoW(h_monitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    pub(super) fn DwmGetWindowAttribute(
        hwnd: *mut c_void,
        dw_attribute: u32,
        pv_attribute: *mut c_void,
        cb_attribute: u32,
    ) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    pub(super) fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
    pub(super) fn DeleteDC(hdc: *mut c_void) -> i32;
    pub(super) fn CreateDIBSection(
        hdc: *mut c_void,
        pbmi: *const BitmapInfo,
        usage: u32,
        ppv_bits: *mut *mut c_void,
        h_section: *mut c_void,
        offset: u32,
    ) -> *mut c_void;
    pub(super) fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
    pub(super) fn DeleteObject(ho: *mut c_void) -> i32;
    pub(super) fn GdiFlush() -> i32;
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct MibTcpRowOwnerPid {
    pub(super) dw_state: u32,
    pub(super) dw_local_addr: u32,
    pub(super) dw_local_port: u32,
    pub(super) dw_remote_addr: u32,
    pub(super) dw_remote_port: u32,
    pub(super) dw_owning_pid: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct MibTcp6RowOwnerPid {
    pub(super) uc_local_addr: [u8; 16],
    pub(super) dw_local_scope_id: u32,
    pub(super) dw_local_port: u32,
    pub(super) uc_remote_addr: [u8; 16],
    pub(super) dw_remote_scope_id: u32,
    pub(super) dw_remote_port: u32,
    pub(super) dw_state: u32,
    pub(super) dw_owning_pid: u32,
}

pub(super) struct OwnedHandle(pub(super) HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct ProcInfo {
    pub(super) pid: u32,
    pub(super) ppid: u32,
    pub(super) exe_name: String,
    pub(super) path: Option<String>,
    pub(super) session: Option<u32>,
    pub(super) created_100ns: Option<u64>,
    pub(super) private_bytes: u64,
    pub(super) working_set: u64,
    pub(super) critical: bool,
}

pub(super) fn wide_z(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub(super) fn exe_stem(name: &str) -> String {
    let low = name.trim().to_ascii_lowercase();
    low.strip_suffix(".exe").unwrap_or(&low).to_string()
}

pub(super) fn short_app_label(exe_name: &str) -> String {
    let s = exe_stem(exe_name);
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
        None => exe_name.to_string(),
    }
}

pub(super) fn filetime_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

