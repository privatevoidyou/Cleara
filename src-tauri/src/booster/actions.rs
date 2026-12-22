//! 内存瘦身（工作集修剪 + 系统备用列表深清）、温和关闭应用进程与端口占用释放。

use super::config::{
    config_path, is_whitelisted, load_config_strict, load_config_strict_at, mem_status,
    norm_proc_key, save_config_at, CONFIG_LOCK,
};
use super::ffi::{
    exe_stem, resolve_nt_set_system_information, wide_z, GetLastError, OwnedHandle, ProcInfo,
    GRACEFUL_POLL, GRACEFUL_WAIT, MEDIA_TRIM_EXEMPT_STEMS,
};
use super::pe_icon::friendly_app_name;
use super::process::{
    collect_self_family, collect_verified_descendants, collect_window_inventory,
    enum_tcp_listeners, is_protected_core, partition_processes_by_owner_key, protected_reason,
    query_creation_time, query_proc_memory, resolve_active_fg_pid, session_of, snapshot_processes,
    windows_dir_prefix, WinInventory,
};
use crate::model::BoostReport;
use crate::util::fmt_size;
use crate::win;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ffi::c_void;
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, LUID, WPARAM};
use windows::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
    TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetExitCodeProcess, OpenProcess, OpenProcessToken, TerminateProcess,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};
use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
// ======================= 内存瘦身、进程温和关闭与端口释放 =======================

/// 实时探测全部活跃音频端点（含放音、语音通话、麦克风录音与 USB DAC/蓝牙非默认设备）的活跃会话 PID
pub(super) fn query_active_audio_pids() -> HashSet<u32> {
    use windows::core::Interface;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::Media::Audio::{
        eAll, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    let mut out = HashSet::new();
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr.is_err() && hr != RPC_E_CHANGED_MODE {
        return out;
    }
    let _com = ComGuard(hr.is_ok());

    let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
        (unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) })
    else {
        return out;
    };

    let Ok(coll) = (unsafe { enumerator.EnumAudioEndpoints(eAll, DEVICE_STATE_ACTIVE) }) else {
        return out;
    };
    let Ok(dev_count) = (unsafe { coll.GetCount() }) else {
        return out;
    };
    for d_idx in 0..dev_count {
        let Ok(dev) = (unsafe { coll.Item(d_idx) }) else {
            continue;
        };
        let Ok(mgr) = (unsafe { dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) }) else {
            continue;
        };
        let Ok(sess_enum) = (unsafe { mgr.GetSessionEnumerator() }) else {
            continue;
        };
        let Ok(count) = (unsafe { sess_enum.GetCount() }) else {
            continue;
        };
        for i in 0..count {
            let Ok(ctrl) = (unsafe { sess_enum.GetSession(i) }) else {
                continue;
            };
            let Ok(state) = (unsafe { ctrl.GetState() }) else {
                continue;
            };
            if state != AudioSessionStateActive {
                continue;
            }
            if let Ok(c2) = ctrl.cast::<IAudioSessionControl2>() {
                if let Ok(pid) = unsafe { c2.GetProcessId() } {
                    if pid > 4 {
                        out.insert(pid);
                    }
                }
            }
        }
    }
    out
}

/// 计算「整理闲置内存」时必须免打扰的 PID 集合：
/// 1) 当前用户正在操作的前台焦点应用（Z 轴最顶层的非最小化非 Cleara 应用及其同 exe 兄弟与子进程树）
/// 2) 正在放音的 WASAPI 音频会话进程及其父进程、同 exe 组与子进程
/// 3) 常见音乐播放器/录屏软件，避免播放卡顿
/// 其余最小化、缩在托盘或后台闲置的软件均可无损整理工作集，真正发挥「不关软件也能瘦身」的效果。
pub(super) fn collect_trim_exempt_pids(
    procs: &[ProcInfo],
    inv: &WinInventory,
    eligible_pids: &HashSet<u32>,
    active_audio: &HashSet<u32>,
    active_fg_pid: Option<u32>,
    partitioned: Option<&BTreeMap<String, Vec<&ProcInfo>>>,
) -> HashSet<u32> {
    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut by_key: HashMap<String, Vec<u32>> = HashMap::new();
    for p in procs {
        if !eligible_pids.contains(&p.pid) {
            continue;
        }
        if let Some(ref path) = p.path {
            let k = path.replace('/', "\\").to_ascii_lowercase();
            by_key.entry(k).or_default().push(p.pid);
        }
    }

    let mut roots: Vec<u32> = Vec::new();
    let mut exempt = HashSet::new();
    let mut exempt_keys: HashSet<String> = HashSet::new();

    // 豁免当前正在操作的单一前台应用组（优先使用显式传入的 active_fg_pid，否则按普通主窗口 > 置顶窗回退）
    let fg_pid = active_fg_pid.or_else(|| resolve_active_fg_pid(inv, eligible_pids));
    if let Some(fpid) = fg_pid {
        exempt.insert(fpid);
        roots.push(fpid);
        if let Some(p) = by_pid.get(&fpid) {
            if let Some(ref path) = p.path {
                exempt_keys.insert(path.replace('/', "\\").to_ascii_lowercase());
            }
        }
    }

    for (k, pids) in &by_key {
        let is_media = pids
            .first()
            .and_then(|pid| by_pid.get(pid))
            .map(|p| MEDIA_TRIM_EXEMPT_STEMS.contains(&exe_stem(&p.exe_name).as_str()))
            .unwrap_or(false);
        if is_media {
            exempt_keys.insert(k.clone());
        }
    }

    for &apid in active_audio {
        exempt.insert(apid);
        roots.push(apid);
        if let Some(p) = by_pid.get(&apid) {
            if let Some(ref path) = p.path {
                exempt_keys.insert(path.replace('/', "\\").to_ascii_lowercase());
            }
            if p.ppid > 4 {
                if let Some(par) = by_pid.get(&p.ppid) {
                    let valid_parent = match (par.created_100ns, p.created_100ns) {
                        (Some(p_ct), Some(c_ct)) => c_ct >= p_ct,
                        _ => false,
                    };
                    if valid_parent {
                        exempt.insert(p.ppid);
                        roots.push(p.ppid);
                        if let Some(ref path) = par.path {
                            exempt_keys.insert(path.replace('/', "\\").to_ascii_lowercase());
                        }
                    }
                }
            }
        }
    }

    for k in &exempt_keys {
        if let Some(pids) = by_key.get(k) {
            for &pid in pids {
                if exempt.insert(pid) {
                    roots.push(pid);
                }
            }
        }
    }

    // 与 UI 归组口径完全对齐：若归组内任一子进程命中前台/放音/音视频豁免，则整组主从进程一并豁免
    if let Some(groups) = partitioned {
        for list in groups.values() {
            if list.iter().any(|p| exempt.contains(&p.pid)) {
                for p in list {
                    if exempt.insert(p.pid) {
                        roots.push(p.pid);
                    }
                }
            }
        }
    }

    for desc in collect_verified_descendants(&roots, procs, eligible_pids) {
        exempt.insert(desc);
    }
    exempt
}

pub(super) struct ProfilePrivilegeGuard {
    tok: HANDLE,
    luid: LUID,
}

impl Drop for ProfilePrivilegeGuard {
    fn drop(&mut self) {
        let tp = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: self.luid,
                Attributes: Default::default(),
            }],
        };
        unsafe {
            let _ = AdjustTokenPrivileges(self.tok, false, Some(&tp), 0, None, None);
            let _ = CloseHandle(self.tok);
        }
    }
}

pub(super) fn acquire_profile_privilege() -> Option<ProfilePrivilegeGuard> {
    const ERROR_SUCCESS: u32 = 0;
    let mut tok = HANDLE::default();
    let opened = unsafe {
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut tok,
        )
        .is_ok()
    };
    if !opened || tok.is_invalid() {
        return None;
    }
    let name_w = wide_z("SeProfileSingleProcessPrivilege");
    let mut luid = LUID::default();
    if unsafe { LookupPrivilegeValueW(PCWSTR::null(), PCWSTR(name_w.as_ptr()), &mut luid).is_err() } {
        unsafe {
            let _ = CloseHandle(tok);
        }
        return None;
    }
    let tp = TOKEN_PRIVILEGES {
        PrivilegeCount: 1,
        Privileges: [LUID_AND_ATTRIBUTES {
            Luid: luid,
            Attributes: SE_PRIVILEGE_ENABLED,
        }],
    };
    let ok = unsafe { AdjustTokenPrivileges(tok, false, Some(&tp), 0, None, None).is_ok() };
    let last_err = unsafe { GetLastError() };
    if !ok || last_err != ERROR_SUCCESS {
        unsafe {
            let _ = CloseHandle(tok);
        }
        return None;
    }
    Some(ProfilePrivilegeGuard { tok, luid })
}

/// 安全温和的深度内存回收：动态解析 NtSetSystemInformation，临时启用并在返回时立即撤销特权，
/// 仅释放低优先级备用缓存页（MemoryPurgeLowPriorityStandbyList = 5）
pub(super) fn run_deep_system_trim() -> bool {
    if !win::is_elevated() {
        return false;
    }
    let Some(nt_set_sys_info) = resolve_nt_set_system_information() else {
        return false;
    };
    let Some(_priv_guard) = acquire_profile_privilege() else {
        return false;
    };
    const SYSTEM_MEMORY_LIST_INFORMATION: i32 = 80;
    const MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST: i32 = 5;
    let status = unsafe {
        nt_set_sys_info(
            SYSTEM_MEMORY_LIST_INFORMATION,
            &MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST as *const i32 as *const c_void,
            4,
        )
    };
    if status < 0 {
        crate::logger::warn(&format!("NtSetSystemInformation(StandbyList) 返回 0x{:08X}", status as u32));
    }
    status >= 0
}

pub(super) fn terminate_verified_pid(pid: u32, expected_created: u64) -> Result<bool, ()> {
    let h = unsafe {
        OpenProcess(
            PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            pid,
        )
    }
    .map_err(|_| ())?;
    let guard = OwnedHandle(h);
    let Some(actual) = query_creation_time(guard.0) else {
        return Ok(false);
    };
    if actual != expected_created {
        return Ok(false);
    }
    unsafe { TerminateProcess(guard.0, 0).map_err(|_| ())? };
    Ok(true)
}

pub(super) fn is_pid_alive_same(pid: u32, expected_created: u64) -> bool {
    const STILL_ACTIVE: u32 = 259;
    let Ok(h) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return false;
    };
    let guard = OwnedHandle(h);
    if query_creation_time(guard.0) != Some(expected_created) {
        return false;
    }
    let mut code = 0u32;
    if unsafe { GetExitCodeProcess(guard.0, &mut code).is_ok() } {
        code == STILL_ACTIVE
    } else {
        true
    }
}

/// 温和整理单个闲置进程的工作集（绝不降级其内存优先级，避免后续恢复使用时卡顿）
pub(super) fn trim_single_process(pid: u32, expected_created: u64, before_ws: u64) -> Option<u64> {
    let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA;
    let h = unsafe { OpenProcess(access, false, pid) }.ok()?;
    let guard = OwnedHandle(h);
    if query_creation_time(guard.0) != Some(expected_created) {
        return None;
    }
    unsafe {
        if EmptyWorkingSet(guard.0).is_err() {
            return None;
        }
    }
    let (_, after_ws) = query_proc_memory(guard.0);
    Some(before_ws.saturating_sub(after_ws))
}

/// 仅对单个应用组整理工作集内存（连同附属小程序/WebView2 子进程树一并温和瘦身，不关闭程序，自动跳过活跃放音进程）
pub fn trim_group_memory(key: &str) -> Result<String, String> {
    let target_key = norm_proc_key(key);
    if target_key.is_empty() {
        return Err("无效的程序标识".into());
    }
    let cfg = load_config_strict()?;
    let self_pid = std::process::id();
    let my_session = session_of(self_pid).unwrap_or(1);
    let win_prefix = windows_dir_prefix();
    let procs = snapshot_processes();
    let self_family = collect_self_family(&procs, self_pid);
    let inv = collect_window_inventory();
    let active_audio = query_active_audio_pids();

    let mut eligible_pids = HashSet::new();
    for p in &procs {
        if is_protected_core(p, &self_family, my_session, &win_prefix) {
            continue;
        }
        let Some(ref path) = p.path else { continue };
        let k = path.replace('/', "\\").to_ascii_lowercase();
        if is_whitelisted(&cfg, &k, &p.exe_name) {
            continue;
        }
        eligible_pids.insert(p.pid);
    }

    let partitioned = partition_processes_by_owner_key(&procs, &eligible_pids, &inv, cfg.kill_tree);
    let Some(group_procs) = partitioned.get(&target_key) else {
        return Err("未找到可整理的目标应用（可能已退出或在白名单中）".into());
    };

    let mut label = String::new();
    for p in group_procs {
        if let Some(ref path) = p.path {
            if path.replace('/', "\\").to_ascii_lowercase() == target_key {
                label = friendly_app_name(Some(path), &p.exe_name);
                break;
            }
        }
    }
    if label.is_empty() {
        let first = group_procs[0];
        label = friendly_app_name(first.path.as_deref(), &first.exe_name);
    }
    if group_procs.iter().any(|p| active_audio.contains(&p.pid)) {
        return Err(format!("「{}」当前正在播放音视频，已完整免打扰跳过整理", label));
    }

    let mut trimmed = 0usize;
    let mut saved = 0u64;
    for p in group_procs {
        if let Some(ct) = p.created_100ns {
            if let Some(delta) = trim_single_process(p.pid, ct, p.working_set) {
                trimmed += 1;
                saved = saved.saturating_add(delta);
            }
        }
    }
    if trimmed == 0 {
        return Err(format!("「{}」状态已变化，已安全跳过整理", label));
    }
    if saved < 1024 * 1024 {
        return Ok(format!("「{}」当前占用已较轻量，无需重复瘦身", label));
    }
    Ok(format!(
        "已为「{}」瘦身内存（整理 {} 个关联进程，专用工作集减少约 {}，软件保持正常运行）",
        label,
        trimmed,
        fmt_size(saved)
    ))
}

/// 精确安全释放单个监听端口所属进程（严格校验 PID + 64位十进制 created_100ns + 实时端口监听归属）
pub fn kill_port_process(
    pid: u32,
    expected_created_str: &str,
    expected_port: u16,
    kill_children: bool,
) -> Result<String, String> {
    let expected_created = expected_created_str
        .trim()
        .parse::<u64>()
        .unwrap_or(0);
    if pid <= 4 || expected_created == 0 {
        return Err("该进程受系统保护，禁止结束".into());
    }
    let cfg = load_config_strict()?;
    let self_pid = std::process::id();
    let my_session = session_of(self_pid).unwrap_or(1);
    let win_prefix = windows_dir_prefix();
    let procs = snapshot_processes();
    let self_family = collect_self_family(&procs, self_pid);
    let inv = collect_window_inventory();

    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let Some(target) = by_pid.get(&pid) else {
        return Err("该进程已退出，端口已自动释放".into());
    };
    if target.created_100ns != Some(expected_created) {
        return Err("该进程已更换，为防止误杀已中止操作，请刷新列表".into());
    }
    if expected_port == 0 {
        return Err("无效的端口号（0），拒绝结束非监听进程".into());
    }
    let listeners = enum_tcp_listeners();
    if !listeners.iter().any(|l| l.pid == pid && l.port == expected_port) {
        return Err(format!("进程 PID {} 已不再监听端口 :{}，无需结束", pid, expected_port));
    }
    if let Some(reason) = protected_reason(target, &self_family, my_session, &win_prefix) {
        return Err(format!("拒绝结束：{}", reason));
    }
    let key = target
        .path
        .as_deref()
        .map(|s| s.replace('/', "\\").to_ascii_lowercase())
        .unwrap_or_default();
    if !key.is_empty() && is_whitelisted(&cfg, &key, &target.exe_name) {
        return Err("该进程已在白名单中，拒绝结束".into());
    }

    let mut eligible = HashSet::new();
    for p in &procs {
        if is_protected_core(p, &self_family, my_session, &win_prefix) {
            continue;
        }
        let pk = p
            .path
            .as_deref()
            .map(|s| s.replace('/', "\\").to_ascii_lowercase())
            .unwrap_or_default();
        if !pk.is_empty() && is_whitelisted(&cfg, &pk, &p.exe_name) {
            continue;
        }
        eligible.insert(p.pid);
    }

    let mut pids = vec![pid];
    if kill_children {
        pids.extend(collect_verified_descendants(&[pid], &procs, &eligible));
    }
    pids.sort_unstable();
    pids.dedup();

    // 先温和发 WM_CLOSE 并等待进程真实退出；强杀前统一复查当前桌面与其他虚拟桌面的可见保存框
    let mut sent_close_vis = false;
    let mut sent_close_hidden = false;
    for &p_id in &pids {
        let mut had_vis = false;
        for ws in [inv.visible.get(&p_id), inv.cloaked_shell.get(&p_id)].into_iter().flatten() {
            had_vis = true;
            for &(hwnd_raw, _, _) in ws {
                let ok = unsafe {
                    PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok()
                };
                sent_close_vis |= ok;
            }
        }
        if !had_vis {
            if let Some(ts) = inv.tray_hidden.get(&p_id) {
                for &(hwnd_raw, _) in ts {
                    let ok = unsafe {
                        PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok()
                    };
                    sent_close_hidden |= ok;
                }
            }
        }
    }
    let pid_cts: Vec<(u32, u64)> = pids
        .iter()
        .filter_map(|&p_id| by_pid.get(&p_id).and_then(|pi| pi.created_100ns).map(|ct| (p_id, ct)))
        .collect();
    if sent_close_vis || sent_close_hidden {
        let start = Instant::now();
        let wait = if sent_close_vis {
            Duration::from_secs(4)
        } else {
            Duration::from_millis(2000)
        };
        while start.elapsed() < wait {
            if !pid_cts.iter().any(|&(p_id, ct)| is_pid_alive_same(p_id, ct)) {
                break;
            }
            std::thread::sleep(GRACEFUL_POLL);
        }
    }
    let final_inv = collect_window_inventory();
    if pids
        .iter()
        .any(|p_id| final_inv.visible.contains_key(p_id) || final_inv.cloaked_shell.contains_key(p_id))
    {
        return Err("该程序仍有可见窗口停留（含其他虚拟桌面，可能有未保存内容），已为你完整保留".into());
    }

    let mut closed = 0usize;
    let mut freed = 0u64;
    let mut denied = 0usize;
    for p_id in pids {
        let Some(pi) = by_pid.get(&p_id) else { continue };
        let Some(ct) = pi.created_100ns else { continue };
        let mem_b = if pi.working_set > 0 { pi.working_set } else { pi.private_bytes };
        if !is_pid_alive_same(p_id, ct) {
            closed += 1;
            freed = freed.saturating_add(mem_b);
            continue;
        }
        match terminate_verified_pid(p_id, ct) {
            Ok(true) => {
                closed += 1;
                freed = freed.saturating_add(mem_b);
            }
            Ok(false) => {}
            Err(()) => denied += 1,
        }
    }

    let label = friendly_app_name(target.path.as_deref(), &target.exe_name);
    if closed == 0 {
        if denied > 0 {
            return Err(format!("无法结束「{}」（权限不足，请确认以管理员身份运行）", label));
        }
        return Err(format!("「{}」状态已变化，未执行强制结束，请刷新端口列表", label));
    }
    Ok(format!(
        "已释放端口并结束「{}」（{} 个进程，释放约 {}）",
        label,
        closed,
        fmt_size(freed)
    ))
}

/// 在清理确认窗内按用户主动点击，温和关闭正在占用缓存或聊天数据库的已知桌面软件（仅放行白名单应用，绝不触碰系统核心与 Cleara 自身）
pub fn close_blocking_apps(exe_names: &[String]) -> Result<crate::model::CloseAppsResult, String> {
    let want: HashSet<String> = exe_names
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| crate::win::is_known_blocking_exe(s))
        .collect();
    if want.is_empty() {
        return Err("没有可安全关闭的已知占用程序".into());
    }

    let self_pid = std::process::id();
    let my_session = session_of(self_pid).unwrap_or(1);
    let win_prefix = windows_dir_prefix();
    let procs = snapshot_processes();
    let self_family = collect_self_family(&procs, self_pid);
    let inv = collect_window_inventory();

    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut eligible = HashSet::new();
    let mut root_pids = Vec::new();
    for p in &procs {
        if is_protected_core(p, &self_family, my_session, &win_prefix) {
            continue;
        }
        eligible.insert(p.pid);
        if want.contains(&p.exe_name.to_ascii_lowercase()) {
            root_pids.push(p.pid);
        }
    }
    if root_pids.is_empty() {
        return Ok(crate::model::CloseAppsResult {
            closed_procs: 0,
            denied_count: 0,
            freed_bytes: 0,
            remaining_exes: Vec::new(),
            message: "对应软件已退出，无需重复关闭".into(),
        });
    }

    let mut all_pids = root_pids.clone();
    all_pids.extend(collect_verified_descendants(&root_pids, &procs, &eligible));
    all_pids.sort_unstable();
    all_pids.dedup();

    // 先对可见窗口（含其他虚拟桌面）与托盘窗口发送 WM_CLOSE，让微信/QQ/WPS/剪映等优雅落盘或弹出保存提示，绝不硬杀未保存文档
    let mut sent_close_vis = false;
    let mut sent_close_hidden = false;
    for &pid in &all_pids {
        let mut had_vis = false;
        for ws in [inv.visible.get(&pid), inv.cloaked_shell.get(&pid)].into_iter().flatten() {
            had_vis = true;
            for &(hwnd_raw, _, _) in ws {
                let ok = unsafe {
                    PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok()
                };
                sent_close_vis |= ok;
            }
        }
        if !had_vis {
            if let Some(ts) = inv.tray_hidden.get(&pid) {
                for &(hwnd_raw, _) in ts {
                    let ok = unsafe {
                        PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok()
                    };
                    sent_close_hidden |= ok;
                }
            }
        }
    }
    let pid_cts: Vec<(u32, u64)> = all_pids
        .iter()
        .filter_map(|&pid| by_pid.get(&pid).and_then(|pi| pi.created_100ns).map(|ct| (pid, ct)))
        .collect();
    if sent_close_vis || sent_close_hidden {
        let start = Instant::now();
        let wait = if sent_close_vis {
            GRACEFUL_WAIT
        } else {
            Duration::from_millis(2000)
        };
        while start.elapsed() < wait {
            if !pid_cts.iter().any(|&(pid, ct)| is_pid_alive_same(pid, ct)) {
                break;
            }
            std::thread::sleep(GRACEFUL_POLL);
        }
    }

    // 复查所有仍保有可见/虚拟桌面窗口的应用（如 WPS/剪映弹出「是否保存」对话框），按应用 exe 整体保留绝不强杀
    let after_wait_inv = collect_window_inventory();
    let mut retained_exe_keys: HashSet<String> = HashSet::new();
    for &pid in &all_pids {
        if after_wait_inv.visible.contains_key(&pid) || after_wait_inv.cloaked_shell.contains_key(&pid) {
            if let Some(pi) = by_pid.get(&pid) {
                retained_exe_keys.insert(pi.exe_name.to_ascii_lowercase());
            }
        }
    }

    let mut closed_procs = 0usize;
    let mut denied_count = 0usize;
    let mut freed_bytes = 0u64;
    let mut retained_count = 0usize;
    for pid in &all_pids {
        let Some(pi) = by_pid.get(pid) else { continue };
        let Some(ct) = pi.created_100ns else { continue };
        let mem_b = if pi.working_set > 0 { pi.working_set } else { pi.private_bytes };
        if !is_pid_alive_same(*pid, ct) {
            closed_procs += 1;
            freed_bytes = freed_bytes.saturating_add(mem_b);
            continue;
        }
        if retained_exe_keys.contains(&pi.exe_name.to_ascii_lowercase()) {
            retained_count += 1;
            continue;
        }
        match terminate_verified_pid(*pid, ct) {
            Ok(true) => {
                closed_procs += 1;
                freed_bytes = freed_bytes.saturating_add(mem_b);
            }
            Ok(false) => {}
            Err(()) => denied_count += 1,
        }
    }

    // 短暂等待内核释放文件句柄，再复查是否仍有目标进程存活
    std::thread::sleep(Duration::from_millis(350));
    let after = snapshot_processes();
    let mut remaining: Vec<String> = after
        .iter()
        .map(|p| p.exe_name.to_ascii_lowercase())
        .filter(|e| want.contains(e))
        .collect();
    remaining.sort();
    remaining.dedup();

    let message = if remaining.is_empty() {
        format!(
            "已温和关闭占用程序（{} 个进程，释放内存约 {}），现在可以顺畅清理",
            closed_procs,
            fmt_size(freed_bytes)
        )
    } else if retained_count > 0 {
        format!(
            "部分程序仍有窗口停留（可能有未保存内容），已为你完整保留；请先保存并手动退出后再继续清理"
        )
    } else if denied_count > 0 {
        format!(
            "已关闭 {} 个进程，仍有部分高权限进程未关闭，请右键托盘退出或先按需提权",
            closed_procs
        )
    } else {
        format!(
            "已尝试关闭 {} 个进程，仍有程序在后台拉起，建议在右下角托盘右键彻底退出",
            closed_procs
        )
    };

    Ok(crate::model::CloseAppsResult {
        closed_procs,
        denied_count,
        freed_bytes,
        remaining_exes: remaining,
        message,
    })
}

pub fn run_boost(
    selected_keys: Option<Vec<String>>,
    trim_bg: bool,
    kill_tree: bool,
    deep_trim: bool,
) -> BoostReport {
    let before_mem = mem_status();
    let cfg = match load_config_strict() {
        Ok(c) => c,
        Err(err) => {
            return BoostReport {
                closed_groups: 0,
                closed_procs: 0,
                closed_bytes: 0,
                retained_groups: 0,
                trimmed_procs: 0,
                trimmed_bytes: 0,
                deep_trimmed: false,
                denied_count: 0,
                real_avail_gain: 0,
                before_percent: before_mem.percent,
                after_percent: before_mem.percent,
                summary: err,
            };
        }
    };
    let target_keys: BTreeSet<String> = match selected_keys {
        Some(list) => list
            .into_iter()
            .map(|s| norm_proc_key(&s))
            .filter(|s| !s.is_empty())
            .collect(),
        None => cfg.checked.clone(),
    };

    let self_pid = std::process::id();
    let my_session = session_of(self_pid).unwrap_or(1);
    let win_prefix = windows_dir_prefix();
    let procs = snapshot_processes();
    let self_family = collect_self_family(&procs, self_pid);
    let inv = collect_window_inventory();

    let by_pid: HashMap<u32, &ProcInfo> = procs.iter().map(|p| (p.pid, p)).collect();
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

    let partitioned = partition_processes_by_owner_key(&procs, &eligible_pids, &inv, kill_tree);

    struct PendingGroup {
        key: String,
        all_pids: Vec<(u32, u64, u64)>,
        sent_close_vis: bool,
        sent_close_hidden: bool,
    }
    let mut pending: Vec<PendingGroup> = Vec::new();
    let mut selected_pid_set = HashSet::new();

    for key in &target_keys {
        if is_whitelisted(&cfg, key, "") {
            continue;
        }
        let Some(group_procs) = partitioned.get(key) else { continue };
        let mut group_pids: Vec<u32> = group_procs.iter().map(|p| p.pid).collect();
        group_pids.sort_unstable();
        group_pids.dedup();

        let mut sent_close_vis = false;
        let mut sent_close_hidden = false;
        let mut tuples = Vec::new();
        for pid in group_pids {
            let Some(p) = by_pid.get(&pid) else { continue };
            let Some(ct) = p.created_100ns else { continue };
            let mem_b = if p.working_set > 0 { p.working_set } else { p.private_bytes };
            selected_pid_set.insert(pid);
            tuples.push((pid, ct, mem_b));
            let mut had_vis = false;
            for ws in [inv.visible.get(&pid), inv.cloaked_shell.get(&pid)].into_iter().flatten() {
                had_vis = true;
                for &(hwnd_raw, _, _) in ws {
                    let ok = unsafe {
                        PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0))
                            .is_ok()
                    };
                    sent_close_vis |= ok;
                }
            }
            if !had_vis {
                if let Some(ts) = inv.tray_hidden.get(&pid) {
                    for &(hwnd_raw, _) in ts {
                        let ok = unsafe {
                            PostMessageW(Some(HWND(hwnd_raw as *mut c_void)), WM_CLOSE, WPARAM(0), LPARAM(0))
                                .is_ok()
                        };
                        sent_close_hidden |= ok;
                    }
                }
            }
        }
        if !tuples.is_empty() {
            pending.push(PendingGroup {
                key: key.clone(),
                all_pids: tuples,
                sent_close_vis,
                sent_close_hidden,
            });
        }
    }

    let any_vis_close = pending.iter().any(|g| g.sent_close_vis);
    let any_hid_close = pending.iter().any(|g| g.sent_close_hidden);
    if any_vis_close || any_hid_close {
        let start = Instant::now();
        let wait_limit = if any_vis_close {
            GRACEFUL_WAIT
        } else {
            Duration::from_millis(1500)
        };
        while start.elapsed() < wait_limit {
            let any_still_alive = pending
                .iter()
                .filter(|g| g.sent_close_vis || g.sent_close_hidden)
                .any(|g| g.all_pids.iter().any(|&(pid, ct, _)| is_pid_alive_same(pid, ct)));
            if !any_still_alive {
                break;
            }
            std::thread::sleep(GRACEFUL_POLL);
        }
    }

    let after_wait_inv = if !pending.is_empty() {
        collect_window_inventory()
    } else {
        WinInventory::default()
    };
    let mut retained_pids = HashSet::new();
    let mut retained_groups = 0usize;
    let mut closed_groups = 0usize;
    let mut closed_procs = 0usize;
    let mut closed_bytes = 0u64;
    let mut denied_count = 0usize;
    let mut closed_keys: Vec<String> = Vec::new();

    for g in pending {
        // 统一复查任何残留或新弹出的可见窗口（含其他虚拟桌面的保存提示框），绝不强杀仍有窗口的程序
        let still_has_window = g.all_pids.iter().any(|(pid, _, _)| {
            after_wait_inv.visible.contains_key(pid) || after_wait_inv.cloaked_shell.contains_key(pid)
        });
        if still_has_window {
            retained_groups += 1;
            for (pid, _, _) in g.all_pids {
                retained_pids.insert(pid);
            }
            continue;
        }
        let mut group_freed_any = false;
        for (pid, ct, priv_b) in g.all_pids {
            if !is_pid_alive_same(pid, ct) {
                closed_procs += 1;
                closed_bytes = closed_bytes.saturating_add(priv_b);
                group_freed_any = true;
                continue;
            }
            match terminate_verified_pid(pid, ct) {
                Ok(true) => {
                    closed_procs += 1;
                    closed_bytes = closed_bytes.saturating_add(priv_b);
                    group_freed_any = true;
                }
                Ok(false) => {}
                Err(()) => denied_count += 1,
            }
        }
        if group_freed_any {
            closed_groups += 1;
            closed_keys.push(g.key);
        }
    }

    // 已成功关闭的应用自动清除勾选记录，防止用户稍后重开该软件时被残留勾选再次误关
    if !closed_keys.is_empty() {
        let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let p = config_path();
        if let Ok(mut latest_cfg) = load_config_strict_at(&p) {
            let mut changed = false;
            for k in &closed_keys {
                if latest_cfg.checked.remove(k) {
                    changed = true;
                }
            }
            if changed {
                let _ = save_config_at(&p, latest_cfg);
            }
        }
    }

    let mut trimmed_procs = 0usize;
    let mut trimmed_bytes = 0u64;
    if trim_bg {
        let trim_inv = if !closed_keys.is_empty() || retained_groups > 0 {
            &after_wait_inv
        } else {
            &inv
        };
        let active_audio = query_active_audio_pids();
        let active_fg_pid = resolve_active_fg_pid(trim_inv, &eligible_pids);
        let trim_exempt = collect_trim_exempt_pids(
            &procs,
            trim_inv,
            &eligible_pids,
            &active_audio,
            active_fg_pid,
            Some(&partitioned),
        );
        for p in &procs {
            if !eligible_pids.contains(&p.pid)
                || selected_pid_set.contains(&p.pid)
                || retained_pids.contains(&p.pid)
                || trim_exempt.contains(&p.pid)
            {
                continue;
            }
            let Some(ct) = p.created_100ns else { continue };
            if p.working_set < 4 * 1024 * 1024 {
                continue;
            }
            if let Some(saved) = trim_single_process(p.pid, ct, p.working_set) {
                trimmed_procs += 1;
                trimmed_bytes = trimmed_bytes.saturating_add(saved);
            }
        }
    }

    let deep_trimmed = if deep_trim { run_deep_system_trim() } else { false };
    if closed_procs > 0 || trimmed_procs > 0 || deep_trimmed {
        // 给 Windows 内存管理器短暂回落时间（含 TerminateProcess 异步释放地址空间），使可用物理内存读数稳定准确
        std::thread::sleep(Duration::from_millis(if closed_procs > 0 { 120 } else { 80 }));
    }
    let after_mem = mem_status();
    let real_avail_gain = after_mem.avail_bytes.saturating_sub(before_mem.avail_bytes);

    let mut parts = Vec::new();
    if closed_groups > 0 {
        parts.push(format!("已温和关闭 {} 款软件（{} 个进程）", closed_groups, closed_procs));
    }
    if retained_groups > 0 {
        parts.push(format!("{} 项仍有窗口停留（可能待保存），已完整保留", retained_groups));
    }
    if trimmed_procs > 0 {
        if real_avail_gain >= 4 * 1024 * 1024 {
            parts.push(format!(
                "已无损整理 {} 个闲置进程（当前窗口与音视频已自动豁免）",
                trimmed_procs
            ));
        } else if trimmed_bytes >= 8 * 1024 * 1024 {
            parts.push(format!(
                "已整理 {} 个闲置进程，归还约 {} 专用工作集至系统备用缓存",
                trimmed_procs,
                fmt_size(trimmed_bytes)
            ));
        } else {
            parts.push(format!("已检查 {} 个闲置进程，当前内存已较清爽", trimmed_procs));
        }
    }
    if deep_trimmed {
        parts.push("已完成深度内存回收".into());
    }
    if denied_count > 0 {
        parts.push(format!("{} 个受权限保护已跳过", denied_count));
    }
    let summary = if parts.is_empty() {
        if real_avail_gain > 0 {
            format!("整理完成，系统可用内存增加 {}", fmt_size(real_avail_gain))
        } else {
            "当前内存状态较清爽，可勾选不需要的应用/后台进程或在「端口」页释放占用服务".into()
        }
    } else {
        parts.join("；")
    };

    BoostReport {
        closed_groups,
        closed_procs,
        closed_bytes,
        retained_groups,
        trimmed_procs,
        trimmed_bytes,
        deep_trimmed,
        denied_count,
        real_avail_gain,
        before_percent: before_mem.percent,
        after_percent: after_mem.percent,
        summary,
    }
}

