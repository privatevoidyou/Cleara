//! 进程快照、受保护系统红线判定、桌面可见窗口与 TCP 监听端口枚举、进程树归属合并。

use super::actions::{collect_trim_exempt_pids, query_active_audio_pids};
use super::config::{is_whitelisted, load_config, mem_status};
use super::ffi::{
    exe_stem, filetime_u64, query_private_ws_map_nt, DwmGetWindowAttribute, GetExtendedTcpTable,
    MibTcp6RowOwnerPid, MibTcpRowOwnerPid, OwnedHandle, ProcessIdToSessionId, ProcInfo,
    MEDIA_TRIM_EXEMPT_STEMS, PROTECTED_PATH_HINTS, PROTECTED_STEMS, PROTECTED_STEM_PREFIXES,
};
use super::pe_icon::{extract_exe_icon_data_url, friendly_app_name};
use crate::model::{BoosterGroup, BoosterSnapshot, ListeningPort};
use crate::util::fmt_size;
use crate::win;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{FILETIME, HANDLE, HWND, LPARAM, RECT};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    PROCESS_MEMORY_COUNTERS_EX2,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetProcessTimes, IsProcessCritical, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    GWL_EXSTYLE, GW_OWNER, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};
// ======================= 进程、窗口与 TCP 监听端口枚举 =======================

pub(super) fn session_of(pid: u32) -> Option<u32> {
    let mut sid = 0u32;
    let ok = unsafe { ProcessIdToSessionId(pid, &mut sid) != 0 };
    if ok { Some(sid) } else { None }
}

pub(super) fn query_creation_time(handle: HANDLE) -> Option<u64> {
    let (mut create, mut exit, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    let ok = unsafe { GetProcessTimes(handle, &mut create, &mut exit, &mut kernel, &mut user).is_ok() };
    if ok {
        let t = filetime_u64(create);
        if t > 0 { Some(t) } else { None }
    } else {
        None
    }
}

pub(super) fn query_image_path(handle: HANDLE) -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok()
    };
    if ok && len > 0 {
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    } else {
        None
    }
}

/// 读取进程 (虚拟提交 PrivateUsage, 专用物理工作集 PrivateWorkingSetSize)
/// 优先使用 Windows 10/11 原生 PROCESS_MEMORY_COUNTERS_EX2.PrivateWorkingSetSize（与任务管理器完全一致，绝不把多进程共享 DLL 重复计费）
pub(super) fn query_proc_memory(handle: HANDLE) -> (u64, u64) {
    if supports_pmc_ex2() {
        let mut pmc2 = PROCESS_MEMORY_COUNTERS_EX2 {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32,
            ..Default::default()
        };
        let ok2 = unsafe {
            GetProcessMemoryInfo(
                handle,
                &mut pmc2 as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
                pmc2.cb,
            )
            .is_ok()
        };
        if ok2 {
            return (pmc2.PrivateUsage as u64, pmc2.PrivateWorkingSetSize as u64);
        }
    }
    let mut pmc = PROCESS_MEMORY_COUNTERS_EX {
        cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    let ok = unsafe {
        GetProcessMemoryInfo(
            handle,
            &mut pmc as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            pmc.cb,
        )
        .is_ok()
    };
    if ok {
        let priv_u = pmc.PrivateUsage as u64;
        let ws = pmc.WorkingSetSize as u64;
        // 若系统不支持 EX2，优先回退到 WorkingSet 与 PrivateUsage 的较小值作为保守专用工作集估计
        let fallback_ws = if priv_u > 0 { ws.min(priv_u) } else { ws };
        (priv_u, fallback_ws)
    } else {
        (0, 0)
    }
}

/// 探测当前 Windows 版本是否原生支持 PROCESS_MEMORY_COUNTERS_EX2
pub(super) fn supports_pmc_ex2() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        let mut pmc2 = PROCESS_MEMORY_COUNTERS_EX2 {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32,
            ..Default::default()
        };
        unsafe {
            GetProcessMemoryInfo(
                GetCurrentProcess(),
                &mut pmc2 as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
                pmc2.cb,
            )
            .is_ok()
                && pmc2.PrivateWorkingSetSize > 0
        }
    })
}

pub(super) fn query_is_critical(handle: HANDLE) -> bool {
    let mut crit = BOOL(0);
    unsafe { IsProcessCritical(handle, &mut crit).is_err() || crit.as_bool() }
}

pub(super) fn snapshot_processes() -> Vec<ProcInfo> {
    let snap = match unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) } {
        Ok(h) => OwnedHandle(h),
        Err(_) => return Vec::new(),
    };
    let mut pe = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let nt_priv_ws = if supports_pmc_ex2() {
        HashMap::new()
    } else {
        query_private_ws_map_nt()
    };
    let mut out = Vec::new();
    let mut has_row = unsafe { Process32FirstW(snap.0, &mut pe).is_ok() };
    while has_row {
        let pid = pe.th32ProcessID;
        let ppid = pe.th32ParentProcessID;
        let nul = pe.szExeFile.iter().position(|&c| c == 0).unwrap_or(pe.szExeFile.len());
        let exe_name = String::from_utf16_lossy(&pe.szExeFile[..nul]);
        let session = session_of(pid);
        let (path, created_100ns, private_bytes, working_set, critical) = if pid <= 4 {
            (None, None, 0, 0, true)
        } else if let Ok(h) = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) } {
            let guard = OwnedHandle(h);
            let p = query_image_path(guard.0);
            let ct = query_creation_time(guard.0);
            let (priv_b, mut ws_b) = query_proc_memory(guard.0);
            if let Some(&nt_ws) = nt_priv_ws.get(&pid) {
                ws_b = nt_ws;
            }
            let crit = query_is_critical(guard.0);
            (p, ct, priv_b, ws_b, crit)
        } else {
            (None, None, 0, 0, true)
        };
        out.push(ProcInfo {
            pid,
            ppid,
            exe_name,
            path,
            session,
            created_100ns,
            private_bytes,
            working_set,
            critical,
        });
        has_row = unsafe { Process32NextW(snap.0, &mut pe).is_ok() };
    }
    out
}

pub(super) fn windows_dir_prefix() -> String {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!("{}\\", root.trim().trim_end_matches('\\').to_ascii_lowercase())
}

pub(super) fn protected_reason(
    p: &ProcInfo,
    self_family: &HashSet<u32>,
    my_session: u32,
    win_prefix: &str,
) -> Option<&'static str> {
    if self_family.contains(&p.pid) {
        return Some("Cleara 自身");
    }
    if p.pid <= 4 || p.critical {
        return Some("系统关键进程");
    }
    let stem = exe_stem(&p.exe_name);
    if PROTECTED_STEMS.contains(&stem.as_str())
        || PROTECTED_STEM_PREFIXES.iter().any(|pref| stem.starts_with(pref))
    {
        return Some("系统/驱动/输入法核心组件");
    }
    if p.session != Some(my_session) {
        return Some("系统服务/其他会话");
    }
    let Some(ref path) = p.path else {
        return Some("系统受保护进程");
    };
    let low = path.replace('/', "\\").to_ascii_lowercase();
    if low.is_empty() || low.starts_with(win_prefix) {
        return Some("Windows 系统组件");
    }
    if PROTECTED_PATH_HINTS.iter().any(|hint| low.contains(hint)) {
        return Some("系统默认能力/硬件驱动组件");
    }
    None
}

pub(super) fn is_protected_core(
    p: &ProcInfo,
    self_family: &HashSet<u32>,
    my_session: u32,
    win_prefix: &str,
) -> bool {
    protected_reason(p, self_family, my_session, win_prefix).is_some()
}

pub(super) fn collect_self_family(procs: &[ProcInfo], self_pid: u32) -> HashSet<u32> {
    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in procs {
        children_map.entry(p.ppid).or_default().push(p.pid);
    }
    let mut set = HashSet::new();
    let mut q = VecDeque::new();
    set.insert(self_pid);
    q.push_back(self_pid);
    while let Some(cur) = q.pop_front() {
        let cur_ct = by_pid.get(&cur).and_then(|p| p.created_100ns);
        if let Some(kids) = children_map.get(&cur) {
            for &kid in kids {
                if set.contains(&kid) {
                    continue;
                }
                let kid_ct = by_pid.get(&kid).and_then(|p| p.created_100ns);
                if match (cur_ct, kid_ct) {
                    (Some(a), Some(b)) => b >= a,
                    _ => true,
                } {
                    set.insert(kid);
                    q.push_back(kid);
                }
            }
        }
    }
    set
}

pub(super) fn collect_verified_descendants(
    roots: &[u32],
    procs: &[ProcInfo],
    eligible: &HashSet<u32>,
) -> Vec<u32> {
    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in procs {
        children_map.entry(p.ppid).or_default().push(p.pid);
    }
    let mut visited: HashSet<u32> = roots.iter().copied().collect();
    let mut descendants = Vec::new();
    let mut q: VecDeque<u32> = roots.iter().copied().collect();
    while let Some(cur) = q.pop_front() {
        let Some(parent_ct) = by_pid.get(&cur).and_then(|p| p.created_100ns) else {
            continue;
        };
        if let Some(kids) = children_map.get(&cur) {
            for &kid in kids {
                if visited.contains(&kid) || !eligible.contains(&kid) {
                    continue;
                }
                let Some(kid_ct) = by_pid.get(&kid).and_then(|p| p.created_100ns) else {
                    continue;
                };
                if kid_ct >= parent_ct {
                    visited.insert(kid);
                    descendants.push(kid);
                    q.push_back(kid);
                }
            }
        }
    }
    descendants
}

#[derive(Default)]
pub(super) struct WinInventory {
    pub(super) visible: HashMap<u32, Vec<(isize, String, i64)>>,
    /// 位于其他虚拟桌面的可见用户窗口（DWM_CLOAKED_SHELL），防止关软件时漏检保存提示框导致强杀丢数据
    pub(super) cloaked_shell: HashMap<u32, Vec<(isize, String, i64)>>,
    pub(super) tray_hidden: HashMap<u32, Vec<(isize, String)>>,
    /// Windows 当前实时前台焦点窗口所属 PID
    pub(super) foreground_pid: Option<u32>,
    /// 按 Z 轴从前到后记录非置顶、未最小化且具备正常主窗口尺寸（>= 240x160）的活跃窗口 PID
    pub(super) z_order_active_pids: Vec<u32>,
    /// 置顶窗口（WS_EX_TOPMOST）兜底列表：仅当桌面没有普通活跃主窗口时作为回退，避免悬浮小窗抢占“正在使用”
    pub(super) z_order_topmost_pids: Vec<u32>,
}

/// 过滤底层框架/系统/插件的隐藏技术窗口标题（如 AsyncDNSWindow、aa_guild、GDI+ Window 等），避免误拆分独立应用或污染副标题
pub(super) fn is_noisy_hidden_window_title(title: &str) -> bool {
    let t = title.trim();
    if t.is_empty() {
        return true;
    }
    let low = t.to_ascii_lowercase();
    if low == "default ime"
        || low == "msctfime ui"
        || low.starts_with("gdi+")
        || low.contains("broadcasteventwindow")
        || low == "d3dproxywindow"
        || low == "asyncdnswindow"
        || low == "aa_guild"
        || low.starts_with("olemainthreadwnd")
        || low.starts_with("cicmarshalwnd")
        || low.contains("qt5qwindow")
        || low.contains("qt6qwindow")
        || low.contains("hiddenwindow")
        || low.contains("messagewindow")
        || low.contains("ipcwindow")
        || low.contains("dummywindow")
        || low.contains("proxywindow")
        || low.contains("helperwindow")
        || low.contains("notifywindow")
    {
        return true;
    }
    // 纯 ASCII 无空格的技术标识符：snake_case（如 aa_guild / qq_ipc_wnd）或以 Window/Wnd/Host/Proxy/Sink/Helper 结尾的内部类名
    if t.is_ascii() && !t.contains(' ') {
        if t.contains('_') && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return true;
        }
        if low.ends_with("window")
            || low.ends_with("wnd")
            || low.ends_with("proxy")
            || low.ends_with("sink")
            || low.ends_with("dispatcher")
            || low.ends_with("receiver")
        {
            return true;
        }
    }
    false
}

pub(super) fn resolve_active_fg_pid(inv: &WinInventory, eligible_pids: &HashSet<u32>) -> Option<u32> {
    if let Some(pid) = inv.foreground_pid {
        if eligible_pids.contains(&pid) {
            return Some(pid);
        }
    }
    if let Some(pid) = inv
        .z_order_active_pids
        .iter()
        .copied()
        .find(|pid| eligible_pids.contains(pid))
    {
        return Some(pid);
    }
    inv.z_order_topmost_pids
        .iter()
        .copied()
        .find(|pid| eligible_pids.contains(pid))
}

pub(super) const DWM_CLOAKED_SHELL: u32 = 0x2;

pub(super) fn dwm_cloaked_flags(hwnd: HWND) -> u32 {
    const DWMWA_CLOAKED: u32 = 14;
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd.0 as *mut c_void,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    if hr == 0 { cloaked } else { 0 }
}

unsafe extern "system" fn enum_win_inventory_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if lparam.0 == 0 {
        return BOOL(0);
    }
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let is_tool = (ex & WS_EX_TOOLWINDOW.0) != 0;
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 {
            return;
        }
        let len = GetWindowTextLengthW(hwnd);
        // 截断超长标题到 511 字符而不是丢弃，防止长标题前台窗口被误归为后台导致绕过未保存文档保护
        let title = if len > 0 {
            let cap = (len as usize).min(511) + 1;
            let mut buf = vec![0u16; cap];
            let got = GetWindowTextW(hwnd, &mut buf);
            if got > 0 {
                let n = (got as usize).min(buf.len());
                String::from_utf16_lossy(&buf[..n]).trim().to_string()
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let ctx = &mut *(lparam.0 as *mut WinInventory);
        if IsWindowVisible(hwnd).as_bool() && !is_tool && !title.is_empty() {
            let cloaked = dwm_cloaked_flags(hwnd);
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_ok() && rect.right > rect.left && rect.bottom > rect.top {
                let w = (rect.right as i64).saturating_sub(rect.left as i64);
                let h = (rect.bottom as i64).saturating_sub(rect.top as i64);
                let area = w.saturating_mul(h);
                if cloaked == 0 {
                    ctx.visible.entry(pid).or_default().push((hwnd.0 as isize, title, area));
                    let is_topmost = (ex & WS_EX_TOPMOST.0) != 0;
                    if !IsIconic(hwnd).as_bool() && w >= 240 && h >= 160 {
                        if is_topmost {
                            if !ctx.z_order_topmost_pids.contains(&pid) {
                                ctx.z_order_topmost_pids.push(pid);
                            }
                        } else if !ctx.z_order_active_pids.contains(&pid) {
                            ctx.z_order_active_pids.push(pid);
                        }
                    }
                    return;
                }
                if (cloaked & DWM_CLOAKED_SHELL) != 0 {
                    ctx.cloaked_shell.entry(pid).or_default().push((hwnd.0 as isize, title, area));
                    return;
                }
            }
        }

        if !is_tool && !title.is_empty() {
            let owner = GetWindow(hwnd, GW_OWNER).ok();
            let has_owner = owner.map(|o| !o.0.is_null()).unwrap_or(false);
            if !has_owner && !is_noisy_hidden_window_title(&title) {
                ctx.tray_hidden.entry(pid).or_default().push((hwnd.0 as isize, title));
            }
        }
    }));
    BOOL(1)
}

pub(super) fn collect_window_inventory() -> WinInventory {
    let mut inv = WinInventory::default();
    unsafe {
        let fg = GetForegroundWindow();
        if !fg.0.is_null() {
            let mut fpid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut fpid));
            if fpid > 4 {
                inv.foreground_pid = Some(fpid);
            }
        }
        let _ = EnumWindows(Some(enum_win_inventory_cb), LPARAM(&mut inv as *mut _ as isize));
    }
    inv
}

pub(super) fn port_from_network_u32(raw: u32) -> u16 {
    u16::from_be((raw & 0xFFFF) as u16)
}

pub(super) fn classify_bind_scope(addr: &str) -> &'static str {
    match addr {
        "127.0.0.1" | "::1" => "仅本机",
        "0.0.0.0" | "::" => "全网卡",
        _ => "指定地址",
    }
}

#[derive(Clone, Debug)]
pub(super) struct RawListener {
    pub(super) pid: u32,
    pub(super) port: u16,
    pub(super) protocol: &'static str,
    pub(super) local_addr: String,
}

pub(super) fn fetch_tcp_table(af: u32) -> Option<(Vec<u8>, usize)> {
    const TCP_TABLE_OWNER_PID_LISTENER: u32 = 3;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

    let mut size = 0u32;
    let first = unsafe {
        GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut size,
            0,
            af,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if (first != ERROR_INSUFFICIENT_BUFFER && first != 0) || size < 4 || size > 16 * 1024 * 1024 {
        return None;
    }
    let mut cap_req = (size as usize).saturating_add(1024);
    for _ in 0..4 {
        if cap_req > 16 * 1024 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; cap_req];
        let mut cap = buf.len() as u32;
        let rc = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr() as *mut c_void,
                &mut cap,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if rc == 0 {
            let valid = (cap as usize).min(buf.len());
            return if valid >= 4 { Some((buf, valid)) } else { None };
        }
        if rc == ERROR_INSUFFICIENT_BUFFER {
            cap_req = (cap as usize).max(cap_req.saturating_mul(2)).saturating_add(1024);
            continue;
        }
        return None;
    }
    None
}

pub(super) fn enum_tcp_listeners() -> Vec<RawListener> {
    const AF_INET: u32 = 2;
    const AF_INET6: u32 = 23;

    let mut out = Vec::new();

    if let Some((buf, valid_len)) = fetch_tcp_table(AF_INET) {
        let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
        let row_sz = std::mem::size_of::<MibTcpRowOwnerPid>();
        let max_rows = valid_len.saturating_sub(4) / row_sz;
        for i in 0..count.min(max_rows) {
            let offset = 4 + i * row_sz;
            let row: MibTcpRowOwnerPid = unsafe {
                std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MibTcpRowOwnerPid)
            };
            let port = port_from_network_u32(row.dw_local_port);
            if port == 0 {
                continue;
            }
            let ip = Ipv4Addr::from(row.dw_local_addr.to_ne_bytes()).to_string();
            out.push(RawListener {
                pid: row.dw_owning_pid,
                port,
                protocol: "TCP",
                local_addr: ip,
            });
        }
    }

    if let Some((buf, valid_len)) = fetch_tcp_table(AF_INET6) {
        let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
        let row_sz = std::mem::size_of::<MibTcp6RowOwnerPid>();
        let max_rows = valid_len.saturating_sub(4) / row_sz;
        for i in 0..count.min(max_rows) {
            let offset = 4 + i * row_sz;
            let row: MibTcp6RowOwnerPid = unsafe {
                std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MibTcp6RowOwnerPid)
            };
            let port = port_from_network_u32(row.dw_local_port);
            if port == 0 {
                continue;
            }
            let ip = Ipv6Addr::from(row.uc_local_addr).to_string();
            out.push(RawListener {
                pid: row.dw_owning_pid,
                port,
                protocol: "TCP6",
                local_addr: ip,
            });
        }
    }

    // 同一 PID 同时监听 IPv4 与 IPv6 相同端口时去重；若任一栈绑定全网卡(0.0.0.0/::)，优先展示全网卡暴露面
    let mut by_pair: HashMap<(u32, u16), usize> = HashMap::new();
    let mut deduped: Vec<RawListener> = Vec::with_capacity(out.len());
    for l in out {
        let is_wildcard = l.local_addr == "0.0.0.0" || l.local_addr == "::";
        if let Some(&idx) = by_pair.get(&(l.pid, l.port)) {
            let cur_wild = deduped[idx].local_addr == "0.0.0.0" || deduped[idx].local_addr == "::";
            if is_wildcard && !cur_wild {
                deduped[idx] = l;
            }
        } else {
            by_pair.insert((l.pid, l.port), deduped.len());
            deduped.push(l);
        }
    }
    deduped
}

pub(super) fn classify_group_kind(has_visible: bool, has_tray_hidden: bool) -> &'static str {
    if has_visible {
        "foreground"
    } else if has_tray_hidden {
        "tray"
    } else {
        "background"
    }
}

/// 已知内嵌渲染器/小程序宿主/崩溃守护子进程：由主软件拉起时应归入主软件统一统计与管理，绝不单独拆成第二行重复计费
pub(super) fn is_known_helper_exe(exe_low: &str) -> bool {
    matches!(
        exe_low,
        "wechatappex.exe"
            | "wechatplayer.exe"
            | "wechatbrowser.exe"
            | "wechatocr.exe"
            | "wechatutility.exe"
            | "wxworkweb.exe"
            | "msedgewebview2.exe"
            | "steamwebhelper.exe"
            | "epicwebhelper.exe"
            | "cefsharp.browsersubprocess.exe"
            | "qwebengineprocess.exe"
            | "miniblink.exe"
            | "crashpad_handler.exe"
            | "unitycrashhandler64.exe"
            | "unitycrashhandler32.exe"
            | "elevation_service.exe"
            | "leagueclientuxrender.exe"
            | "riotclientuxrender.exe"
            | "adobe cef helper.exe"
            | "wpscloudsvr.exe"
    ) || exe_low.contains("webview")
        || exe_low.contains("webhelper")
        || exe_low.contains("crashpad")
        || exe_low.contains("browsersubprocess")
}

pub(super) fn app_install_vendor_root(norm_path: &str) -> Option<String> {
    let low = norm_path.to_lowercase();
    let parts: Vec<&str> = low.split('\\').filter(|s| !s.is_empty()).collect();
    if parts.len() < 3 {
        return None;
    }
    let p1 = parts[1];
    // 同一大厂或公共容器目录下往往并存多款独立软件（如 Tencent\Weixin 与 QQNT、AppData\Local\Programs\VS Code 与 Notion），必须按产品子目录区分
    const MULTI_PRODUCT_VENDORS: &[&str] = &[
        "tencent", "microsoft", "google", "adobe", "jetbrains", "bytedance", "common files",
        "kingsoft", "netease", "baidu", "alibaba", "mihoyo", "epic games", "riot games",
        "electronic arts", "ubisoft", "windowsapps", "oracle", "autodesk", "nvidia corporation",
        "amd", "intel", "valve", "mozilla", "360", "programs", "packages", "temp", "squirreltemp",
    ];
    if p1 == "program files" || p1 == "program files (x86)" {
        if parts.len() >= 5 && MULTI_PRODUCT_VENDORS.contains(&parts[2]) {
            return Some(format!("{}\\{}\\{}\\{}", parts[0], p1, parts[2], parts[3]));
        }
        return Some(format!("{}\\{}\\{}", parts[0], p1, parts[2]));
    }
    if p1 == "programdata" {
        if parts.len() >= 5 && MULTI_PRODUCT_VENDORS.contains(&parts[2]) {
            return Some(format!("{}\\{}\\{}\\{}", parts[0], p1, parts[2], parts[3]));
        }
        if parts.len() >= 4 {
            return Some(format!("{}\\{}\\{}", parts[0], p1, parts[2]));
        }
        return None;
    }
    if p1 == "users" {
        if parts.len() >= 6 && parts[3] == "appdata" {
            if MULTI_PRODUCT_VENDORS.contains(&parts[5]) {
                if parts.len() >= 8 {
                    return Some(format!("appdata_vendor:{}\\{}", parts[5], parts[6]));
                }
                return None;
            }
            return Some(format!("appdata_vendor:{}", parts[5]));
        }
        // C:\Users\<user>\Desktop / Downloads / Scoop 等用户目录绝不能合并为同一个 "c:\users" 根
        if parts.len() >= 6 && parts[3] == "scoop" && parts[4] == "apps" {
            return Some(format!("scoop:{}", parts[5]));
        }
        return None;
    }
    // 常见多软件合集根目录（如 D:\Tools\AppA 与 D:\Tools\AppB）必须按子目录区分，严禁误合并无关软件
    const SHARED_CONTAINER_DIRS: &[&str] = &[
        "tools", "software", "soft", "apps", "app", "games", "game", "portable", "programs",
        "program", "downloads", "download", "dev", "work", "utils", "green", "软件", "工具",
        "游戏", "应用", "绿色软件", "下载",
    ];
    if SHARED_CONTAINER_DIRS.contains(&p1) {
        if parts.len() >= 4 {
            return Some(format!("{}\\{}\\{}", parts[0], p1, parts[2]));
        }
        return None;
    }
    Some(format!("{}\\{}", parts[0], p1))
}

pub(super) fn shares_app_install_tree(parent_key: &str, child_key: &str) -> bool {
    if parent_key == child_key {
        return true;
    }
    // 仅针对微信主程序与其跨目录小程序宿主（WeChatAppEx / XPlugin），不跨产品合并微信与 QQ/腾讯会议
    let is_wechat_host = |k: &str| {
        k.contains("\\weixin\\")
            || k.contains("\\wechat\\")
            || k.contains("\\xwechat\\")
            || k.ends_with("\\weixin.exe")
            || k.ends_with("\\wechat.exe")
            || k.ends_with("\\wechatappex.exe")
    };
    if is_wechat_host(parent_key) && is_wechat_host(child_key) {
        return true;
    }
    // 仅针对 QQ / QQNT 与其频道/插件子进程（不跨产品合并微信或腾讯会议）
    let is_qq_host = |k: &str| {
        k.contains("\\qqnt\\")
            || k.contains("\\tencent\\qq\\")
            || k.contains("\\tencent\\qqguild")
            || k.ends_with("\\qq.exe")
            || k.ends_with("\\qqguild.exe")
            || k.ends_with("\\qqexternal.exe")
            || k.ends_with("\\qqprotect.exe")
            || k.ends_with("\\txplatform.exe")
    };
    if is_qq_host(parent_key) && is_qq_host(child_key) {
        return true;
    }
    match (app_install_vendor_root(parent_key), app_install_vendor_root(child_key)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// 判断子进程是否属于父应用的附属组件（而非用户在聊天窗点击链接独立打开的外部浏览器等独立软件）
pub(super) fn is_affiliated_child_proc(parent_key: &str, child: &ProcInfo, child_key: &str, inv: &WinInventory) -> bool {
    if parent_key == child_key {
        return true;
    }
    let exe_low = child.exe_name.to_ascii_lowercase();
    if is_known_helper_exe(&exe_low) || shares_app_install_tree(parent_key, child_key) {
        return true;
    }
    // 无独立可见窗口（含其他虚拟桌面）且无托盘窗口的纯后台工作子进程归入宿主应用
    !inv.visible.contains_key(&child.pid)
        && !inv.cloaked_shell.contains_key(&child.pid)
        && !inv.tray_hidden.contains_key(&child.pid)
}

/// 将全部合格进程按严格的 1:1 互斥归属划分到主程序 key：
/// - 解决 Weixin (4.72 GB) + WeChatAppEx (4.26 GB) 同时出现导致双倍统计与误杀小程序的问题
/// - 同时保留通过微信链接打开的独立外部浏览器（如 Chrome）作为独立应用，不会在关微信时误关浏览器
pub(super) fn partition_processes_by_owner_key<'a>(
    procs: &'a [ProcInfo],
    eligible_pids: &HashSet<u32>,
    inv: &WinInventory,
    merge_tree: bool,
) -> BTreeMap<String, Vec<&'a ProcInfo>> {
    let by_pid: HashMap<u32, &'a ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut key_of_pid: HashMap<u32, String> = HashMap::new();
    let mut gui_keys: HashSet<String> = HashSet::new();

    for p in procs {
        if !eligible_pids.contains(&p.pid) {
            continue;
        }
        let Some(ref path) = p.path else { continue };
        let k = path.replace('/', "\\").to_ascii_lowercase();
        if inv.visible.contains_key(&p.pid)
            || inv.cloaked_shell.contains_key(&p.pid)
            || inv.tray_hidden.contains_key(&p.pid)
        {
            gui_keys.insert(k.clone());
        }
        key_of_pid.insert(p.pid, k);
    }

    let mut grouped: BTreeMap<String, Vec<&'a ProcInfo>> = BTreeMap::new();
    for p in procs {
        if !eligible_pids.contains(&p.pid) {
            continue;
        }
        let Some(own_key) = key_of_pid.get(&p.pid) else { continue };
        let mut owner_key = own_key.clone();

        if merge_tree {
            let mut cur = p;
            for _ in 0..16 {
                if cur.ppid == 0 || cur.ppid == cur.pid || !eligible_pids.contains(&cur.ppid) {
                    break;
                }
                let Some(parent) = by_pid.get(&cur.ppid).copied() else {
                    break;
                };
                // 严格校验父进程创建时间不晚于当前子进程，防御 PID 复用错认父进程
                let valid_order = match (parent.created_100ns, cur.created_100ns) {
                    (Some(p_ct), Some(c_ct)) => c_ct >= p_ct,
                    _ => false,
                };
                if !valid_order {
                    break;
                }
                let Some(parent_key) = key_of_pid.get(&parent.pid) else {
                    break;
                };
                if !is_affiliated_child_proc(parent_key, cur, key_of_pid.get(&cur.pid).map(String::as_str).unwrap_or(""), inv) {
                    break;
                }
                if gui_keys.contains(parent_key) && is_affiliated_child_proc(parent_key, p, own_key, inv) {
                    owner_key = parent_key.clone();
                }
                cur = parent;
            }
        }

        grouped.entry(owner_key).or_default().push(p);
    }
    grouped
}

pub fn scan_booster() -> BoosterSnapshot {
    let _com = crate::exec::ComStaGuard::enter();
    let cfg = load_config();
    let mem = mem_status();
    let self_pid = std::process::id();
    let my_session = session_of(self_pid).unwrap_or(1);
    let win_prefix = windows_dir_prefix();
    let procs = snapshot_processes();
    let self_family = collect_self_family(&procs, self_pid);
    let inv = collect_window_inventory();
    let raw_listeners = enum_tcp_listeners();

    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut pid_ports: HashMap<u32, Vec<u16>> = HashMap::new();
    for l in &raw_listeners {
        pid_ports.entry(l.pid).or_default().push(l.port);
    }

    let mut eligible_pids = HashSet::new();
    for p in &procs {
        if is_protected_core(p, &self_family, my_session, &win_prefix) {
            continue;
        }
        let Some(ref path) = p.path else { continue };
        let key = path.replace('/', "\\").to_ascii_lowercase();
        if is_whitelisted(&cfg, &key, &p.exe_name) {
            continue;
        }
        eligible_pids.insert(p.pid);
    }

    let partitioned = partition_processes_by_owner_key(&procs, &eligible_pids, &inv, cfg.kill_tree);
    let active_audio = query_active_audio_pids();
    let active_fg_pid = resolve_active_fg_pid(&inv, &eligible_pids);
    let active_fg_key: Option<String> = active_fg_pid
        .and_then(|pid| by_pid.get(&pid))
        .and_then(|p| p.path.as_deref())
        .map(|s| s.replace('/', "\\").to_ascii_lowercase());
    let trim_exempt = collect_trim_exempt_pids(
        &procs,
        &inv,
        &eligible_pids,
        &active_audio,
        active_fg_pid,
        Some(&partitioned),
    );
    let mut groups = Vec::new();

    for (key, list) in &partitioned {
        let mut best_vis_title: Option<(i64, String)> = None;
        let mut best_tray_title: Option<String> = None;
        let mut primary_proc: Option<&ProcInfo> = None;

        for p in list {
            let p_key = p
                .path
                .as_deref()
                .map(|s| s.replace('/', "\\").to_ascii_lowercase())
                .unwrap_or_default();
            if p_key == *key && primary_proc.is_none() {
                primary_proc = Some(*p);
            }
            // 优先取主程序自身的窗口标题，其次再取内嵌小程序/子窗口标题
            let is_owner_exe = p_key == *key;
            if let Some(ws) = inv.visible.get(&p.pid).or_else(|| inv.cloaked_shell.get(&p.pid)) {
                for (_, t, area) in ws {
                    let weighted = if is_owner_exe { area.saturating_add(1_000_000_000) } else { *area };
                    if best_vis_title
                        .as_ref()
                        .map(|(cur_a, _)| weighted > *cur_a)
                        .unwrap_or(true)
                    {
                        best_vis_title = Some((weighted, t.clone()));
                    }
                }
            }
            if let Some(ts) = inv.tray_hidden.get(&p.pid) {
                if let Some((_, t)) = ts.first() {
                    if best_tray_title
                        .as_ref()
                        .map(|cur| t.chars().count() > cur.chars().count())
                        .unwrap_or(true)
                    {
                        best_tray_title = Some(t.clone());
                    }
                }
            }
        }

        let lead = primary_proc.unwrap_or(list[0]);
        let kind = classify_group_kind(best_vis_title.is_some(), best_tray_title.is_some());
        let own_exe = lead.exe_name.clone();
        let display_path = lead.path.clone().unwrap_or_else(|| key.clone());
        let app_name = friendly_app_name(Some(&display_path), &own_exe);
        let window_title = best_vis_title.map(|(_, t)| t).or(best_tray_title).unwrap_or_default();

        let mut child_names: Vec<String> = Vec::new();
        let mut seen_child_low = HashSet::new();
        let mut total_priv: u64 = 0;
        let mut total_ws: u64 = 0;
        let mut port_set: BTreeSet<u16> = BTreeSet::new();

        for p in list {
            total_priv = total_priv.saturating_add(p.private_bytes);
            total_ws = total_ws.saturating_add(p.working_set);
            if let Some(ps) = pid_ports.get(&p.pid) {
                port_set.extend(ps.iter().copied());
            }
            let low = p.exe_name.to_ascii_lowercase();
            if low != own_exe.to_ascii_lowercase() && seen_child_low.insert(low) {
                child_names.push(exe_stem(&p.exe_name));
            }
        }
        child_names.sort();
        let total_count = list.len();
        let icon_data = if kind != "background" || total_priv >= 16 * 1024 * 1024 || !port_set.is_empty() {
            extract_exe_icon_data_url(&display_path)
        } else {
            String::new()
        };

        let display_mem = if supports_pmc_ex2() || total_ws > 0 { total_ws } else { total_priv };
        let has_audio = list.iter().any(|p| active_audio.contains(&p.pid));
        let is_active_fg = active_fg_pid.map(|fp| list.iter().any(|p| p.pid == fp)).unwrap_or(false)
            || active_fg_key.as_deref() == Some(key.as_str());
        let is_media_stem = MEDIA_TRIM_EXEMPT_STEMS.contains(&exe_stem(&own_exe).as_str());
        let all_exempt = !list.is_empty() && list.iter().all(|p| trim_exempt.contains(&p.pid));
        let trim_exempt_reason = if has_audio {
            "放音中 · 免打扰".to_string()
        } else if is_active_fg {
            "正在使用 · 免打扰".to_string()
        } else if is_media_stem {
            "音视频 · 免打扰".to_string()
        } else if all_exempt {
            "前台关联 · 免打扰".to_string()
        } else {
            String::new()
        };
        groups.push(BoosterGroup {
            key: key.clone(),
            name: app_name,
            window_title,
            exe_name: own_exe,
            path: display_path,
            kind: kind.into(),
            icon_data,
            process_count: total_count,
            private_bytes: total_priv,
            working_set_bytes: total_ws,
            size_text: fmt_size(display_mem),
            children_names: child_names.into_iter().take(5).collect(),
            ports: port_set.into_iter().take(6).collect(),
            checked: cfg.checked.contains(key),
            trim_exempt_reason,
        });
    }

    groups.sort_by(|a, b| {
        let ma = if a.working_set_bytes > 0 { a.working_set_bytes } else { a.private_bytes };
        let mb = if b.working_set_bytes > 0 { b.working_set_bytes } else { b.private_bytes };
        mb.cmp(&ma)
            .then_with(|| b.private_bytes.cmp(&a.private_bytes))
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    // 汇总全部本机 TCP 监听端口
    let mut ports = Vec::with_capacity(raw_listeners.len());
    for l in raw_listeners {
        let Some(p) = by_pid.get(&l.pid) else { continue };
        let core_reason = protected_reason(p, &self_family, my_session, &win_prefix);
        let p_key = p
            .path
            .as_deref()
            .map(|s| s.replace('/', "\\").to_ascii_lowercase())
            .unwrap_or_default();
        let wl = !p_key.is_empty() && is_whitelisted(&cfg, &p_key, &p.exe_name);
        // 白名单端口留在用户端口列表展示「白名单」标签，不再误隐入「系统与受保护端口」
        let (is_prot, prot_reason) = if let Some(r) = core_reason {
            (true, r.to_string())
        } else if p.created_100ns.is_none() {
            (true, "受权限保护".to_string())
        } else {
            (false, String::new())
        };
        let parent_name = by_pid
            .get(&p.ppid)
            .filter(|par| match (par.created_100ns, p.created_100ns) {
                (Some(a), Some(b)) => b >= a,
                _ => false,
            })
            .map(|par| friendly_app_name(par.path.as_deref(), &par.exe_name))
            .unwrap_or_default();
        let display_path = p.path.clone().unwrap_or_default();
        let icon_data = if !display_path.is_empty() {
            extract_exe_icon_data_url(&display_path)
        } else {
            String::new()
        };
        let port_mem = if supports_pmc_ex2() || p.working_set > 0 {
            p.working_set
        } else {
            p.private_bytes
        };
        ports.push(ListeningPort {
            pid: l.pid,
            created_100ns: p.created_100ns.map(|v| v.to_string()).unwrap_or_default(),
            port: l.port,
            protocol: l.protocol.into(),
            scope: classify_bind_scope(&l.local_addr).into(),
            local_addr: l.local_addr,
            name: friendly_app_name(p.path.as_deref(), &p.exe_name),
            exe_name: p.exe_name.clone(),
            path: display_path,
            parent_name,
            icon_data,
            private_bytes: port_mem,
            size_text: fmt_size(port_mem),
            protected: is_prot,
            protected_reason: prot_reason,
            whitelisted: wl,
        });
    }
    ports.sort_by(|a, b| {
        a.protected
            .cmp(&b.protected)
            .then_with(|| a.port.cmp(&b.port))
            .then_with(|| a.pid.cmp(&b.pid))
    });

    let app_count = groups.iter().filter(|g| g.kind != "background").count();
    let bg_group_count = groups.iter().filter(|g| g.kind == "background").count();
    let bg_count = procs
        .iter()
        .filter(|p| {
            eligible_pids.contains(&p.pid)
                && !trim_exempt.contains(&p.pid)
                && p.working_set >= 4 * 1024 * 1024
        })
        .count();
    let port_count = ports.len();
    let whitelist: Vec<String> = cfg.whitelist.iter().cloned().collect();

    BoosterSnapshot {
        memory: mem,
        elevated: win::is_elevated(),
        app_count,
        bg_count,
        bg_group_count,
        port_count,
        groups,
        ports,
        whitelist,
        config: cfg,
        auto_trim_ram_cd_mins: super::normalize_auto_trim_cd_mins(
            crate::settings::load().auto_trim_ram_cd_mins,
        ),
    }
}

