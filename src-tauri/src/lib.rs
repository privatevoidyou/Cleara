mod agents;
mod ai_session;
mod booster;
mod chat;
mod deep;
mod diagnose;
mod exec;
mod job;
mod journal;
mod leftovers;
mod locks;
mod logger;
mod mass_rules;
mod model;
mod scan;
mod settings;
mod startup;
mod updater;
mod util;
mod win;

use model::{
    AgentInfo, AiSessionSnapshot, AppInfo, AppMeta, AppResidualDir, BoostReport, BoosterConfig,
    BoosterSnapshot, ChatMsg, ChatReply, ChatStreamEvent, CleanAppResidualsResult,
    CleanLeftoversResult, CleanStats, CloseAppsResult, DeepScanResult, DirMeasure,
    DiskDiagnoseResult, DiskInfo, ExtractProposalsResult, FrozenJob, JobItem, JobResult,
    JournalEntry, MemStatus, PersistedChatMsg, Plan, ProbeResult, Proposal, ScanProgress,
    ScanResult, Settings, StartupCleanupResult, StartupItem, UninstallLeftover, UpdateApplyResult,
    UpdateCheckResult, VirtualMemoryInfo, WhitelistUpdateResult,
};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;

static TRAY_READY: AtomicBool = AtomicBool::new(false);
static JUST_UPDATED: AtomicBool = AtomicBool::new(false);
static LAST_BOOSTER_SHOW_MS: AtomicU64 = AtomicU64::new(0);
static LAST_BOOSTER_HIDE_MS: AtomicU64 = AtomicU64::new(0);
static TRAY_CLICK_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_TRAY_DBLCLICK_MS: AtomicU64 = AtomicU64::new(0);
static LAST_TRAY_ICON_STATE: AtomicU32 = AtomicU32::new(u32::MAX);
static AUTO_TRIM_CD_MINS: AtomicU32 = AtomicU32::new(5);
static LAST_MANUAL_TRIM_SECS: AtomicU64 = AtomicU64::new(u64::MAX);
static APP_START: OnceLock<std::time::Instant> = OnceLock::new();

fn app_uptime_secs() -> u64 {
    APP_START
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_secs()
}

fn record_manual_trim() {
    LAST_MANUAL_TRIM_SECS.store(app_uptime_secs(), Ordering::Relaxed);
}

fn normalize_tray_double_click(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "open_main" => "open_main".into(),
        "disabled" | "none" | "off" => "disabled".into(),
        _ => "quick_trim".into(),
    }
}

fn lock_or_recover<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateMutexW(
        lp_mutex_attributes: *const std::ffi::c_void,
        b_initial_owner: i32,
        lp_name: *const u16,
    ) -> *mut std::ffi::c_void;
    fn CreateEventW(
        lp_event_attributes: *const std::ffi::c_void,
        b_manual_reset: i32,
        b_initial_state: i32,
        lp_name: *const u16,
    ) -> *mut std::ffi::c_void;
    fn OpenEventW(
        dw_desired_access: u32,
        b_inherit_handle: i32,
        lp_name: *const u16,
    ) -> *mut std::ffi::c_void;
    fn SetEvent(h_event: *mut std::ffi::c_void) -> i32;
    fn WaitForMultipleObjects(
        n_count: u32,
        lp_handles: *const *mut std::ffi::c_void,
        b_wait_all: i32,
        dw_milliseconds: u32,
    ) -> u32;
    fn GetLastError() -> u32;
    fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
    fn LocalFree(hmem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

#[repr(C)]
struct WinSecurityAttributes {
    n_length: u32,
    lp_security_descriptor: *mut std::ffi::c_void,
    b_inherit_handle: i32,
}

#[link(name = "advapi32")]
extern "system" {
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string_security_descriptor: *const u16,
        string_sd_revision: u32,
        security_descriptor: *mut *mut std::ffi::c_void,
        security_descriptor_size: *mut u32,
    ) -> i32;
}

/// 为跨提权单实例唤醒事件构造安全描述符：允许当前交互会话的普通权限进程（Medium Integrity）触发唤醒事件
fn create_cross_elevation_wake_event(name: &[u16]) -> *mut std::ffi::c_void {
    const SDDL_REVISION_1: u32 = 1;
    let sddl = wide_z("D:(A;;0x001F0003;;;BA)(A;;0x001F0003;;;IU)S:(ML;;NW;;;ME)");
    let mut sd: *mut std::ffi::c_void = std::ptr::null_mut();
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            std::ptr::null_mut(),
        )
    };
    if ok != 0 && !sd.is_null() {
        let sa = WinSecurityAttributes {
            n_length: std::mem::size_of::<WinSecurityAttributes>() as u32,
            lp_security_descriptor: sd,
            b_inherit_handle: 0,
        };
        let ev = unsafe {
            CreateEventW(&sa as *const _ as *const std::ffi::c_void, 0, 0, name.as_ptr())
        };
        unsafe {
            LocalFree(sd);
        }
        if !ev.is_null() {
            return ev;
        }
    }
    unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) }
}

struct SingleInstanceGuard {
    mutex_handle: *mut std::ffi::c_void,
    wake_event: *mut std::ffi::c_void,
    stop_event: *mut std::ffi::c_void,
    wake_thread: Arc<Mutex<Option<std::thread::JoinHandle<()>>>>,
}
unsafe impl Send for SingleInstanceGuard {}
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe {
            if !self.stop_event.is_null() {
                SetEvent(self.stop_event);
            }
        }
        if let Some(handle) = lock_or_recover(&self.wake_thread).take() {
            let _ = handle.join();
        }
        unsafe {
            if !self.wake_event.is_null() {
                CloseHandle(self.wake_event);
            }
            if !self.stop_event.is_null() {
                CloseHandle(self.stop_event);
            }
            if !self.mutex_handle.is_null() {
                CloseHandle(self.mutex_handle);
            }
        }
    }
}

fn wide_z(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

/// 单实例守卫：若 Cleara 已常驻托盘，唤醒已有主窗口并退出重复启动的进程；
/// 若处于原地热更新重启（`--updated`），则短暂等待旧进程平稳退出并接管互斥锁。
fn acquire_single_instance(wait_previous_exit: bool) -> Option<SingleInstanceGuard> {
    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const EVENT_MODIFY_STATE: u32 = 0x0002;
    let mutex_name = wide_z("Local\\Cleaner_SingleInstance_v1");
    let wake_name = wide_z("Local\\Cleaner_WakeMain_v1");
    let max_tries = if wait_previous_exit { 60 } else { 1 };
    for attempt in 0..max_tries {
        let h_mutex = unsafe { CreateMutexW(std::ptr::null(), 0, mutex_name.as_ptr()) };
        if h_mutex.is_null() {
            let last_err = unsafe { GetLastError() };
            // 权限拒绝（ERROR_ACCESS_DENIED）说明已有管理员高权限实例正持有同名互斥锁，绝不重复多开第二个实例
            if last_err == ERROR_ACCESS_DENIED {
                if wait_previous_exit && attempt + 1 < max_tries {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    continue;
                }
                let ev = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, wake_name.as_ptr()) };
                if !ev.is_null() {
                    unsafe {
                        SetEvent(ev);
                        CloseHandle(ev);
                    }
                }
                return None;
            }
            return Some(SingleInstanceGuard {
                mutex_handle: std::ptr::null_mut(),
                wake_event: std::ptr::null_mut(),
                stop_event: std::ptr::null_mut(),
                wake_thread: Arc::new(Mutex::new(None)),
            });
        }
        let last_err = unsafe { GetLastError() };
        if last_err == ERROR_ALREADY_EXISTS {
            unsafe {
                CloseHandle(h_mutex);
            }
            if wait_previous_exit && attempt + 1 < max_tries {
                std::thread::sleep(std::time::Duration::from_millis(150));
                continue;
            }
            let ev = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, wake_name.as_ptr()) };
            if !ev.is_null() {
                unsafe {
                    SetEvent(ev);
                    CloseHandle(ev);
                }
            }
            return None;
        }
        let h_wake = create_cross_elevation_wake_event(&wake_name);
        let h_stop = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
        return Some(SingleInstanceGuard {
            mutex_handle: h_mutex,
            wake_event: h_wake,
            stop_event: h_stop,
            wake_thread: Arc::new(Mutex::new(None)),
        });
    }
    None
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn show_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit("main-shown", ());
    }
}

fn toggle_booster_at(app: &tauri::AppHandle, anchor: Option<(i32, i32)>) {
    use tauri::{Manager, PhysicalPosition};
    let Some(w) = app.get_webview_window("booster") else {
        show_main(app);
        return;
    };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        LAST_BOOSTER_HIDE_MS.store(now_millis(), Ordering::Relaxed);
        return;
    }
    // 点击托盘图标或悬浮按钮时，mousedown 会先触发 Focused(false) 隐藏弹窗，紧接着 mouseup 再到此处；
    // 360ms 内刚因失焦隐藏的，视作用户主动关闭弹窗，不再立刻弹出闪烁
    if now_millis().saturating_sub(LAST_BOOSTER_HIDE_MS.load(Ordering::Relaxed)) < 360 {
        return;
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let (pw, ph) = w
        .outer_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or(((372.0 * scale) as i32, (548.0 * scale) as i32));
    if let Some((left, top, right, bottom)) = booster::work_area_for_point(anchor) {
        let margin = (10.0 * scale).round() as i32;
        let max_x = (right - pw - margin).max(left + margin);
        let max_y = (bottom - ph - margin).max(top + margin);
        let (x, y) = match anchor {
            Some((ax, ay)) => {
                let cx = (ax - pw / 2).clamp(left + margin, max_x);
                let cy = if ay <= top + (bottom - top) / 3 {
                    top + margin
                } else {
                    max_y
                };
                (cx, cy)
            }
            None => (max_x, max_y),
        };
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
    LAST_BOOSTER_SHOW_MS.store(now_millis(), Ordering::Relaxed);
    let _ = w.emit("booster-opened", ());
    let _ = w.show();
    let _ = w.set_focus();
}

pub struct CachedPlan {
    pub plan: Plan,
    pub job: FrozenJob,
    pub item_min_age_days: HashMap<String, u64>,
}

pub struct AppState {
    pub scan: Mutex<Option<ScanResult>>,
    pub deep_scan: Mutex<Option<DeepScanResult>>,
    pub proposals: Mutex<Vec<Proposal>>,
    pub app_residuals: Mutex<HashSet<String>>,
    pub frozen_plans: Mutex<HashMap<String, CachedPlan>>,
    pub plan_cancel: Mutex<Option<Arc<AtomicBool>>>,
    pub clean_cancel: Mutex<Option<Arc<AtomicBool>>>,
    pub mutation_lock: Arc<tokio::sync::Mutex<()>>,
    pub booster_lock: Arc<tokio::sync::Mutex<()>>,
    pub chat_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub last_update_check: Mutex<Option<UpdateCheckResult>>,
}

const MAX_CACHED_PLANS: usize = 8;

const BUSY_ERR: &str = "当前已有另一项磁盘变更操作正在执行，请等待完成后再试";
const BOOSTER_BUSY_ERR: &str = "正在整理后台内存或结束进程，请稍候再试";

pub fn log_line(msg: &str) {
    logger::info(msg);
}

#[tauri::command]
fn frontend_log(msg: String) {
    logger::info(&format!("JS {}", msg));
}

#[tauri::command]
fn log_dir() -> String {
    logger::log_dir_string()
}

#[tauri::command]
fn open_log_dir() -> Result<(), String> {
    let dir = logger::log_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return Err("无法创建或访问日志目录".into());
    }
    if util::has_reparse_ancestor_or_self(&dir) {
        return Err("日志目录路径包含快捷链接或目录映射，已拒绝打开".into());
    }
    win::open_in_explorer(&dir.to_string_lossy())
}

#[tauri::command]
fn is_elevated() -> bool {
    win::is_elevated()
}

#[tauri::command]
async fn relaunch_as_admin(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    if win::is_elevated() {
        return Ok(());
    }
    let _guard = state
        .mutation_lock
        .try_lock()
        .map_err(|_| "当前正在执行清理、卸载或更新任务，请等待完成后再切换管理员模式".to_string())?;
    if tauri::is_dev() {
        return Err("开发模式下请以管理员身份启动开发终端；正式打包版点此可按需提权（仅用于修改系统级启动项、虚拟内存或深度回收内存，绝不用于删除系统盘文件）。".into());
    }
    tauri::async_runtime::spawn_blocking(win::relaunch_as_admin)
        .await
        .map_err(|e| e.to_string())??;
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn get_autostart() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(win::get_autostart_enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<bool, String> {
    let res = tauri::async_runtime::spawn_blocking(move || win::set_autostart_enabled(enabled))
        .await
        .map_err(|e| e.to_string())??;
    logger::info(&format!("autostart set to {}", res));
    Ok(res)
}

#[tauri::command]
async fn scan_all(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<ScanResult, String> {
    let st = settings::load_strict()?;
    let with_big = st.scan_big_files;
    let whitelist = st.whitelist;
    let custom_rules = st.custom_rules;
    let res = tauri::async_runtime::spawn_blocking(move || {
        scan::run_scan_with_rules(
            &|name, done, total| {
                let _ = app.emit(
                    "scan-progress",
                    ScanProgress {
                        done,
                        total,
                        name: name.to_string(),
                    },
                );
            },
            with_big,
            whitelist,
            custom_rules,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    *lock_or_recover(&state.scan) = Some(res.clone());
    Ok(res)
}

#[tauri::command]
fn get_last_scan(state: tauri::State<'_, AppState>) -> Option<ScanResult> {
    lock_or_recover(&state.scan).clone()
}

#[tauri::command]
async fn scan_deep(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<DeepScanResult, String> {
    let st = settings::load_strict()?;
    let whitelist = st.whitelist;
    let res = tauri::async_runtime::spawn_blocking(move || {
        deep::run_deep_scan(
            &|name, done, total| {
                let _ = app.emit(
                    "deep-scan-progress",
                    ScanProgress {
                        done,
                        total,
                        name: name.to_string(),
                    },
                );
            },
            &whitelist,
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    *lock_or_recover(&state.deep_scan) = Some(res.clone());
    Ok(res)
}

#[tauri::command]
fn get_last_deep_scan(state: tauri::State<'_, AppState>) -> Option<DeepScanResult> {
    lock_or_recover(&state.deep_scan).clone()
}

#[tauri::command]
fn list_disks() -> Vec<DiskInfo> {
    win::disks()
}

#[tauri::command]
async fn list_installed_apps() -> Result<Vec<AppInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| win::installed_apps_with_icons(true))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_virtual_memory_info() -> Result<VirtualMemoryInfo, String> {
    tauri::async_runtime::spawn_blocking(diagnose::get_virtual_memory_info)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn configure_virtual_memory(
    state: tauri::State<'_, AppState>,
    mode: String,
    target_drive: Option<String>,
) -> Result<VirtualMemoryInfo, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        diagnose::configure_virtual_memory(&mode, target_drive.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn uninstall_app(
    state: tauri::State<'_, AppState>,
    app_id: String,
) -> Result<String, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    tauri::async_runtime::spawn_blocking(move || win::launch_uninstaller(&app_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn measure_dir(path: String) -> Result<DirMeasure, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let clean = util::validate_local_abs_path(path.trim())?;
        let p = Path::new(&clean);
        if !p.is_dir() || util::has_reparse_ancestor_or_self(p) {
            return Err(format!("目录不存在或为快捷链接/目录映射：{}", clean));
        }
        let (bytes, files) = util::exact_dir_size(p);
        Ok(DirMeasure {
            path: clean,
            bytes,
            files,
            size_mb: util::to_mb(bytes),
            size_text: util::fmt_size(bytes),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_in_explorer(path: String) -> Result<(), String> {
    win::open_in_explorer(&path)
}

#[tauri::command]
async fn detect_agents() -> Vec<AgentInfo> {
    agents::detect_agents().await
}

#[tauri::command]
async fn probe_endpoint(base_url: String, api_key: String) -> ProbeResult {
    let effective_key = if api_key.trim().is_empty() {
        match settings::load_strict() {
            Ok(st) if !st.api_key.trim().is_empty() => {
                let saved_eff = settings::effective_endpoint_url(&st.mode, &st.base_url);
                if !saved_eff.is_empty() && !settings::endpoint_origin_changed(&saved_eff, &base_url) {
                    st.api_key
                } else {
                    String::new()
                }
            }
            _ => String::new(),
        }
    } else {
        api_key
    };
    agents::probe(&base_url, &effective_key).await
}

#[tauri::command]
fn get_settings() -> Settings {
    settings::load_for_ui()
}

#[tauri::command]
fn settings_path() -> String {
    settings::config_path()
}

#[tauri::command]
fn save_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    mut s: Settings,
) -> Result<Settings, String> {
    job::validate_delete_mode(&s.delete_mode)?;
    s.update_mirror_url = updater::normalize_https_mirror(&s.update_mirror_url)?;
    if !matches!(
        s.mode.as_str(),
        "auto"
            | "antigravity"
            | "codex"
            | "claude"
            | "opencode"
            | "workbuddy"
            | "magpie"
            | "ccswitch"
            | "ollama"
            | "lmstudio"
            | "custom"
            | "offline"
    ) {
        s.mode = if s.base_url.trim().is_empty() {
            "auto".into()
        } else {
            "custom".into()
        };
    }
    if s.mode == "custom" {
        util::validate_endpoint_url(&s.base_url)?;
    } else if matches!(s.mode.as_str(), "ollama" | "lmstudio" | "magpie" | "ccswitch")
        && !s.base_url.trim().is_empty()
    {
        util::validate_endpoint_url(&s.base_url)?;
    }
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut cleaned_rules = Vec::new();
    for mut r in s.custom_rules.drain(..) {
        let norm_id = r.id.trim().to_lowercase();
        if norm_id.is_empty() || !seen_ids.insert(norm_id) {
            continue;
        }
        if r.enabled {
            let mut valid_patterns = Vec::new();
            for pat in &r.patterns {
                let checked = scan::validate_custom_pattern(pat)?;
                valid_patterns.push(checked);
            }
            if valid_patterns.is_empty() {
                return Err(format!("自定义规则「{}」至少需要 1 条有效路径", r.name));
            }
            r.patterns = valid_patterns;
        }
        if !matches!(r.risk.as_str(), "safe" | "suggest" | "caution") {
            r.risk = "caution".into();
        }
        cleaned_rules.push(r);
    }
    s.custom_rules = cleaned_rules;
    s.language = util::normalize_language(&s.language);
    s.tray_double_click = normalize_tray_double_click(&s.tray_double_click);
    s.auto_trim_ram_cd_mins = booster::normalize_auto_trim_cd_mins(s.auto_trim_ram_cd_mins);
    let saved = settings::merge_and_save_from_ui(s)?;
    AUTO_TRIM_CD_MINS.store(saved.auto_trim_ram_cd_mins, Ordering::Relaxed);
    let _ = app.emit("theme-changed", &saved.theme);
    let _ = app.emit("language-changed", &saved.language);
    let _ = app.emit("auto-trim-changed", saved.auto_trim_ram_cd_mins);
    refresh_tray_locale(&app, &saved.language);
    // 保护配置变更后立即作废尚未执行的预览快照
    lock_or_recover(&state.frozen_plans).clear();
    Ok(saved)
}

#[tauri::command]
fn set_auto_trim_ram_cd(app: tauri::AppHandle, mins: u32) -> Result<u32, String> {
    let saved = settings::set_auto_trim_ram_cd_mins(mins)?;
    AUTO_TRIM_CD_MINS.store(saved.auto_trim_ram_cd_mins, Ordering::Relaxed);
    let _ = app.emit("auto-trim-changed", saved.auto_trim_ram_cd_mins);
    Ok(saved.auto_trim_ram_cd_mins)
}

/// 仅局部更新界面/模型偏好（单锁原子改写，绝不覆盖白名单或抹掉不可解密的 DPAPI 密文）
#[tauri::command]
fn patch_ui_prefs(
    app: tauri::AppHandle,
    theme: Option<String>,
    language: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
) -> Result<Settings, String> {
    let theme_updated = theme.is_some();
    let lang_updated = language.is_some();
    let saved = settings::patch_ui_prefs(theme, language, model, reasoning_effort)?;
    if theme_updated {
        let _ = app.emit("theme-changed", &saved.theme);
    }
    if lang_updated {
        let _ = app.emit("language-changed", &saved.language);
        refresh_tray_locale(&app, &saved.language);
    }
    Ok(saved)
}

#[tauri::command]
fn clear_agent_proposals(state: tauri::State<'_, AppState>, drive: Option<String>) {
    let norm_drive = drive
        .as_deref()
        .map(|s| s.trim().trim_end_matches(['\\', '/']).to_ascii_uppercase())
        .filter(|s| s.len() == 2 && s.ends_with(':') && s.as_bytes()[0].is_ascii_alphabetic());
    let snap = {
        let mut store = lock_or_recover(&state.proposals);
        if let Some(ref drv) = norm_drive {
            let prefix = format!("{drv}\\");
            store.retain(|p| {
                !p.path
                    .trim()
                    .replace('/', "\\")
                    .to_ascii_uppercase()
                    .starts_with(&prefix)
            });
        } else {
            store.clear();
        }
        store.clone()
    };
    lock_or_recover(&state.frozen_plans).clear();
    let _ = ai_session::save_proposals(&snap);
}

#[tauri::command]
fn get_ai_session(state: tauri::State<'_, AppState>) -> AiSessionSnapshot {
    let wl = settings::load().whitelist;
    let mut snap = ai_session::load_sanitized(&wl);
    let mut live = lock_or_recover(&state.proposals);
    if live.is_empty() && !snap.proposals.is_empty() {
        *live = snap.proposals.clone();
    } else if !live.is_empty() {
        snap.proposals = live.clone();
    }
    snap
}

#[tauri::command]
fn save_ai_chat_history(messages: Vec<PersistedChatMsg>) -> Result<(), String> {
    ai_session::save_messages(messages)
}

#[tauri::command]
fn clear_ai_chat_history() -> Result<(), String> {
    ai_session::clear_messages()
}

#[tauri::command]
fn add_whitelist_paths(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<WhitelistUpdateResult, String> {
    let (saved, added) = settings::add_whitelist_paths(&paths)?;
    lock_or_recover(&state.frozen_plans).clear();
    let matcher = util::WhitelistMatcher::compile(&saved.whitelist);
    // 同步剔除后端缓存的 AI 推荐、一键扫描与深度扫描中已命中的条目
    {
        let mut props = lock_or_recover(&state.proposals);
        let before = props.len();
        props.retain(|p| !matcher.matches_strict(Path::new(&p.path)));
        if props.len() != before {
            let _ = ai_session::save_proposals(&props);
        }
    }
    if let Some(sc) = lock_or_recover(&state.scan).as_mut() {
        for c in &mut sc.categories {
            if c.id == "reg" {
                continue;
            }
            c.items.retain(|it| !matcher.matches_strict(Path::new(&it.path)));
        }
    }
    if let Some(ds) = lock_or_recover(&state.deep_scan).as_mut() {
        ds.items.retain(|it| {
            let roots: Vec<&str> = if it.roots.is_empty() {
                vec![it.path.as_str()]
            } else {
                it.roots.iter().map(String::as_str).collect()
            };
            !roots.iter().all(|r| matcher.matches_strict(Path::new(r)))
        });
    }
    Ok(WhitelistUpdateResult {
        settings: saved,
        added,
    })
}

#[tauri::command]
fn remove_whitelist_paths(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Settings, String> {
    let saved = settings::remove_whitelist_paths(&paths)?;
    lock_or_recover(&state.frozen_plans).clear();
    Ok(saved)
}

#[tauri::command]
fn cancel_plan(state: tauri::State<'_, AppState>) {
    if let Some(flag) = lock_or_recover(&state.plan_cancel).as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn set_plan_delete_mode(
    state: tauri::State<'_, AppState>,
    plan_id: String,
    delete_mode: String,
) -> Result<Plan, String> {
    let mut cache = lock_or_recover(&state.frozen_plans);
    let cached = cache
        .get_mut(&plan_id)
        .ok_or_else(|| "清理计划已失效，请重新核对".to_string())?;
    job::switch_frozen_plan_mode(&mut cached.plan, &mut cached.job, &delete_mode)?;
    Ok(cached.plan.clone())
}

#[tauri::command]
async fn plan_cleanup(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    items: Vec<JobItem>,
    delete_mode_override: Option<String>,
) -> Result<Plan, String> {
    let st = settings::load_strict()?;
    let last_scan = lock_or_recover(&state.scan).clone();
    let last_deep = lock_or_recover(&state.deep_scan).clone();
    let proposals = lock_or_recover(&state.proposals).clone();

    let effective_mode = match delete_mode_override.as_deref().map(str::trim) {
        Some(m) if !m.is_empty() => job::validate_delete_mode(m)?,
        _ => st.delete_mode.clone(),
    };

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = lock_or_recover(&state.plan_cancel);
        if let Some(prev) = slot.replace(Arc::clone(&cancel)) {
            prev.store(true, Ordering::Relaxed);
        }
    }

    // 严格核对每条前端入参必须源自后端已颁发的扫描条目、深度扫描快照或只读顾问建议，绝不接受任意未审阅路径
    let mut verified_items: Vec<JobItem> = Vec::new();
    let mut rejected: Vec<(String, String)> = Vec::new();
    let mut stale_empty_ids: Vec<String> = Vec::new();
    for it in items {
        let matched = match it.cat.as_str() {
            "sys" | "app" | "lnk" | "big" => last_scan
                .as_ref()
                .and_then(|sc| {
                    sc.categories
                        .iter()
                        .find(|c| c.id == it.cat)
                        .and_then(|c| c.items.iter().find(|x| x.id == it.id && x.path == it.path && !x.pending))
                })
                .map(|x| JobItem {
                    id: x.id.clone(),
                    name: x.name.clone(),
                    cat: x.cat.clone(),
                    path: x.path.clone(),
                    min_age_days: 0,
                    allow_locked: false,
                }),
            "deep" | "deep_media" => last_deep
                .as_ref()
                .and_then(|ds| {
                    ds.items
                        .iter()
                        .find(|x| x.id == it.id && (!x.read_only || it.allow_locked))
                })
                .map(|x| JobItem {
                    id: x.id.clone(),
                    name: x.name.clone(),
                    cat: if x.kind == "chat_media" || x.kind == "ai_data" {
                        "deep_media".into()
                    } else {
                        "deep".into()
                    },
                    path: x.path.clone(),
                    min_age_days: it.min_age_days,
                    allow_locked: it.allow_locked,
                }),
            "agent" => proposals
                .iter()
                .find(|p| p.id == it.id && p.path == it.path)
                .map(|p| JobItem {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    cat: "agent".into(),
                    path: p.path.clone(),
                    min_age_days: 0,
                    allow_locked: false,
                }),
            _ => None,
        };
        match matched {
            Some(v) => verified_items.push(v),
            None => {
                // 若 AI 推荐项先前已随空间清理同步移除且磁盘确实已清空，归类为已清理空项而非误报安全拦截
                let p_obj = Path::new(it.path.trim());
                if it.cat == "agent"
                    && !it.id.is_empty()
                    && (!p_obj.exists()
                        || (p_obj.is_dir() && !ai_session::dir_has_any_regular_file(p_obj, 6)))
                {
                    stale_empty_ids.push(it.id);
                } else {
                    rejected.push((
                        it.path,
                        "该条目不在当前后端已审阅的扫描/建议快照中，或受保护只读，已拒绝".into(),
                    ));
                }
            }
        }
    }

    let item_min_age_days: HashMap<String, u64> = verified_items
        .iter()
        .filter(|it| it.min_age_days > 0)
        .map(|it| (it.id.clone(), it.min_age_days))
        .collect();
    let cancel_bg = Arc::clone(&cancel);
    let emit_app = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        job::build_frozen_plan_with_progress(
            &verified_items,
            &effective_mode,
            &st.whitelist,
            &st.custom_rules,
            last_deep.as_ref(),
            Some(cancel_bg.as_ref()),
            &|prog| {
                let _ = emit_app.emit("plan-progress", prog);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    {
        let mut slot = lock_or_recover(&state.plan_cancel);
        if slot.as_ref().map(|cur| Arc::ptr_eq(cur, &cancel)).unwrap_or(false) {
            *slot = None;
        }
    }
    let (mut plan, frozen) = res?;
    plan.blocked.extend(rejected);
    for id in stale_empty_ids {
        if !plan.empty_item_ids.contains(&id) {
            plan.empty_item_ids.push(id);
        }
    }
    // 同步剔除核对阶段已确认磁盘为空的 AI 推荐项，杜绝反复提示“已无需清理”
    if !plan.empty_item_ids.is_empty() {
        let empty_set: HashSet<&str> = plan.empty_item_ids.iter().map(String::as_str).collect();
        let updated_props = {
            let mut live = lock_or_recover(&state.proposals);
            let before = live.len();
            live.retain(|p| !empty_set.contains(p.id.as_str()));
            if live.len() != before {
                Some(live.clone())
            } else {
                None
            }
        };
        if let Some(props) = updated_props {
            let _ = ai_session::save_proposals(&props);
        }
    }
    {
        let mut cache = lock_or_recover(&state.frozen_plans);
        let now = util::now_secs();
        cache.retain(|_, v| now.saturating_sub(v.job.created_at) <= 600);
        if cache.len() >= MAX_CACHED_PLANS {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, v)| v.job.created_at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            frozen.plan_id.clone(),
            CachedPlan {
                plan: plan.clone(),
                job: frozen,
                item_min_age_days,
            },
        );
    }
    Ok(plan)
}

#[tauri::command]
fn cancel_clean(state: tauri::State<'_, AppState>) {
    if let Some(flag) = lock_or_recover(&state.clean_cancel).as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
async fn run_cleanup(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    plan_id: String,
    acknowledged: bool,
) -> Result<JobResult, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    let mut cached = lock_or_recover(&state.frozen_plans)
        .remove(&plan_id)
        .ok_or_else(|| "清理计划不存在、已使用或因配置更新而失效，请重新打开确认窗口".to_string())?;
    if cached.job.requires_ack && !acknowledged {
        lock_or_recover(&state.frozen_plans).insert(plan_id, cached);
        return Err("本次清理包含需二次确认的高风险操作，请先勾选确认框".into());
    }
    // 执行前合并最新白名单（fail-closed）
    let latest_wl = settings::load_strict()?.whitelist;
    for w in latest_wl {
        if !cached.job.whitelist.contains(&w) {
            cached.job.whitelist.push(w);
        }
    }
    let item_min_age_days = cached.item_min_age_days;
    let frozen = cached.job;
    let cleaned_agent_ids: HashSet<String> = frozen
        .files
        .iter()
        .filter(|f| f.cat == "agent")
        .map(|f| f.item_id.clone())
        .collect();
    // 收集本次实际触达的目录边界（含 prune_bounds 与全部待删文件父目录），用于清理后精准复检与之重合的 AI 推荐项
    let touched_roots: Vec<String> = {
        let mut set: HashSet<String> = HashSet::new();
        for bounds in frozen.prune_bounds.values() {
            for (r, _) in bounds {
                let nr = norm_sync_path(r);
                if nr.len() >= 4 {
                    set.insert(nr);
                }
            }
        }
        for f in &frozen.files {
            if let Some(parent) = Path::new(&f.path).parent().and_then(|p| p.to_str()) {
                let np = norm_sync_path(parent);
                if np.len() >= 4 {
                    set.insert(np);
                }
            }
        }
        set.into_iter().collect()
    };
    let latest_wl_for_sync = frozen.whitelist.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = lock_or_recover(&state.clean_cancel);
        *slot = Some(Arc::clone(&cancel));
    }
    let cancel_bg = Arc::clone(&cancel);
    let res = tauri::async_runtime::spawn_blocking(move || {
        job::run_frozen_cleanup_with_progress(frozen, Some(&cancel_bg), &mut |p| {
            let _ = app.emit("clean-progress", p);
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    {
        let mut slot = lock_or_recover(&state.clean_cancel);
        if slot.as_ref().map(|cur| Arc::ptr_eq(cur, &cancel)).unwrap_or(false) {
            *slot = None;
        }
    }
    let mut res = res?;
    if res.error.is_empty() {
        let cur_proposals = lock_or_recover(&state.proposals).clone();
        // 记录在 AI 推荐中彻底清空的路径，同步给空间清理快照反向去重
        let mut cleaned_agent_roots: Vec<String> = Vec::new();
        if !cleaned_agent_ids.is_empty() {
            let entry_map: HashMap<&str, &JournalEntry> =
                res.entries.iter().map(|e| (e.item_id.as_str(), e)).collect();
            for p in &cur_proposals {
                if !cleaned_agent_ids.contains(&p.id) {
                    continue;
                }
                if let Some(e) = entry_map.get(p.id.as_str()) {
                    let freed_mb = (e.bytes as f64) / 1_048_576.0;
                    let rem_mb = (p.mb - freed_mb).max(0.0);
                    let rem_files = p.files.saturating_sub(e.files);
                    if e.failed == 0
                        && (!res.cancelled || rem_files == 0)
                        && (e.skipped == 0 || rem_mb < 1.0 || rem_files == 0)
                    {
                        let np = norm_sync_path(&p.path);
                        if np.len() >= 4 {
                            cleaned_agent_roots.push(np);
                        }
                    }
                }
            }
        }
        // 无论从「空间清理」还是「AI 推荐」执行清理，都对现存 AI 推荐项做实盘复检：
        // 已清空的重合项自动移除、部分缩减的重合项实时更新真实体积与文件数，彻底避免再去 AI 推荐点击时弹空清理提示
        if !cur_proposals.is_empty() {
            let ids_bg = cleaned_agent_ids;
            let wl_bg = latest_wl_for_sync;
            let touched_bg = touched_roots;
            let props_bg = cur_proposals;
            if let Ok((updated_props, changed)) = tauri::async_runtime::spawn_blocking(move || {
                reconcile_proposals_after_cleanup(&props_bg, &ids_bg, &touched_bg, &wl_bg)
            })
            .await
            {
                if changed {
                    *lock_or_recover(&state.proposals) = updated_props.clone();
                    let _ = ai_session::save_proposals(&updated_props);
                }
                res.synced_proposals = Some(updated_props);
            }
        }
        sync_cached_scans_after_cleanup(&state, &res, &item_min_age_days, &cleaned_agent_roots);
    }
    logger::info(&format!(
        "cleanup done: freed={} files={} failed={} cancelled={}",
        util::fmt_size(res.deleted_bytes),
        res.deleted_files,
        res.failed.len(),
        res.cancelled
    ));
    Ok(res)
}

#[tauri::command]
fn list_journal() -> Vec<JournalEntry> {
    journal::list()
}

#[tauri::command]
fn get_clean_stats() -> CleanStats {
    journal::get_stats()
}

#[tauri::command]
fn clear_journal() -> Result<(), String> {
    journal::clear()
}

#[tauri::command]
fn open_recycle_bin() -> Result<(), String> {
    job::open_recycle_bin()
}

#[tauri::command]
fn journal_path() -> String {
    journal::file_path()
}

#[tauri::command]
async fn locks_for_item(
    state: tauri::State<'_, AppState>,
    id: String,
    cat: String,
    path: String,
) -> Result<Vec<String>, String> {
    let st = settings::load_strict()?;
    let deep_item = if cat == "deep" || cat == "deep_media" {
        lock_or_recover(&state.deep_scan)
            .as_ref()
            .and_then(|ds| ds.items.iter().find(|x| x.id == id).cloned())
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let files = if let Some(ref di) = deep_item {
            deep::files_for_deep_item_for_locks(di, &st.whitelist, Some(200))
        } else {
            scan::files_for_item_limited(&id, &cat, &path, &st.whitelist, &st.custom_rules, Some(200))
        };
        let paths: Vec<String> = files
            .iter()
            .filter_map(|(p, _)| util::strict_path_string(p))
            .collect();
        locks::processes_using(&paths)
    })
    .await
    .map_err(|e| e.to_string())
}

struct CancelCleanup<'a> {
    map: &'a Mutex<HashMap<String, Arc<AtomicBool>>>,
    req_id: String,
}
impl Drop for CancelCleanup<'_> {
    fn drop(&mut self) {
        lock_or_recover(self.map).remove(&self.req_id);
    }
}

#[tauri::command]
fn chat_cancel(state: tauri::State<'_, AppState>, request_id: String) {
    if let Some(flag) = lock_or_recover(&state.chat_cancels).get(&request_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
async fn chat_send_stream(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    request_id: String,
    messages: Vec<ChatMsg>,
) -> Result<ChatReply, String> {
    let st = settings::load_strict()?;
    let scan = lock_or_recover(&state.scan).clone();
    let deep_scan = lock_or_recover(&state.deep_scan).clone();
    let cancel = Arc::new(AtomicBool::new(false));
    lock_or_recover(&state.chat_cancels).insert(request_id.clone(), Arc::clone(&cancel));
    let _cleanup = CancelCleanup {
        map: &state.chat_cancels,
        req_id: request_id.clone(),
    };
    let rid = request_id.clone();
    let reply = chat::chat_stream_cancellable(messages, &st, scan, deep_scan, cancel, move |kind, payload, model| {
        let _ = app.emit(
            "chat-stream",
            ChatStreamEvent {
                request_id: rid.clone(),
                kind: kind.to_string(),
                text: if kind == "delta" || kind == "status" { payload.to_string() } else { String::new() },
                tool: if kind == "tool" { payload.to_string() } else { String::new() },
                model: model.to_string(),
            },
        );
    })
    .await?;
    if let Some(ref sc) = reply.updated_scan {
        *lock_or_recover(&state.scan) = Some(sc.clone());
    }
    if let Some(ref ds) = reply.updated_deep_scan {
        *lock_or_recover(&state.deep_scan) = Some(ds.clone());
    }
    if !reply.proposals.is_empty() {
        let latest_wl = settings::load_strict().map(|s| s.whitelist).unwrap_or(st.whitelist);
        let matcher = util::WhitelistMatcher::compile(&latest_wl);
        let snap_props = {
            let mut store = lock_or_recover(&state.proposals);
            for p in &reply.proposals {
                if matcher.matches_strict(Path::new(&p.path)) {
                    continue;
                }
                if let Some(existing) = store.iter_mut().find(|x| x.path.eq_ignore_ascii_case(&p.path)) {
                    *existing = p.clone();
                } else {
                    store.push(p.clone());
                }
            }
            store.clone()
        };
        let _ = ai_session::save_proposals(&snap_props);
    }
    Ok(reply)
}

#[tauri::command]
async fn extract_chat_proposals(
    state: tauri::State<'_, AppState>,
    reply_text: String,
) -> Result<ExtractProposalsResult, String> {
    let st = settings::load_strict()?;
    let res = chat::extract_proposals_from_text(&reply_text, &st).await?;
    if !res.proposals.is_empty() {
        let snap_props = {
            let mut store = lock_or_recover(&state.proposals);
            for p in &res.proposals {
                if let Some(existing) = store.iter_mut().find(|x| x.path.eq_ignore_ascii_case(&p.path)) {
                    *existing = p.clone();
                } else {
                    store.push(p.clone());
                }
            }
            store.clone()
        };
        let _ = ai_session::save_proposals(&snap_props);
    }
    Ok(res)
}

#[tauri::command]
async fn list_startup_items() -> Result<Vec<StartupItem>, String> {
    tauri::async_runtime::spawn_blocking(startup::list_startup_items)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_startup_enabled(
    state: tauri::State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<StartupItem, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    tauri::async_runtime::spawn_blocking(move || startup::set_startup_enabled(&id, enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_startup_orphan(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    tauri::async_runtime::spawn_blocking(move || startup::delete_startup_orphan(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_all_startup_orphans(
    state: tauri::State<'_, AppState>,
) -> Result<StartupCleanupResult, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    tauri::async_runtime::spawn_blocking(startup::delete_all_startup_orphans)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_uninstall_leftovers() -> Result<Vec<UninstallLeftover>, String> {
    tauri::async_runtime::spawn_blocking(leftovers::list_uninstall_leftovers)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clean_uninstall_leftovers(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> Result<CleanLeftoversResult, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    let res = tauri::async_runtime::spawn_blocking(move || leftovers::clean_uninstall_leftovers(&ids))
        .await
        .map_err(|e| e.to_string())?;
    if res.deleted_count > 0 {
        // 同步更新已缓存的一键扫描中的 reg_leftover 条目
        if let Some(sc) = lock_or_recover(&state.scan).as_mut() {
            if let Some(reg_cat) = sc.categories.iter_mut().find(|c| c.id == "reg") {
                if res.remaining.is_empty() {
                    reg_cat.items.clear();
                } else if let Some(it) = reg_cat.items.iter_mut().find(|x| x.id == "reg_leftover") {
                    it.files = res.remaining.len() as u64;
                    it.tot = format!("{} 项", res.remaining.len());
                    it.samples = res
                        .remaining
                        .iter()
                        .take(12)
                        .map(|x| format!("{} → {}", x.name, x.location))
                        .collect();
                }
            }
        }
    }
    Ok(res)
}

#[tauri::command]
async fn scan_app_residuals(
    state: tauri::State<'_, AppState>,
    app_name: String,
    publisher: String,
    install_location: String,
) -> Result<Vec<AppResidualDir>, String> {
    let wl = settings::load_strict()?.whitelist;
    let found = tauri::async_runtime::spawn_blocking(move || {
        leftovers::scan_app_residuals(&app_name, &publisher, &install_location, &wl)
    })
    .await
    .map_err(|e| e.to_string())?;
    {
        let mut slot = lock_or_recover(&state.app_residuals);
        for d in &found {
            slot.insert(d.path.trim_end_matches('\\').to_ascii_lowercase());
        }
    }
    Ok(found)
}

#[tauri::command]
async fn clean_app_residuals(
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
    delete_mode: String,
    app_name: String,
) -> Result<CleanAppResidualsResult, String> {
    let _guard = state.mutation_lock.try_lock().map_err(|_| BUSY_ERR.to_string())?;
    let verified_mode = job::validate_delete_mode(&delete_mode)?;
    let wl = settings::load_strict()?.whitelist;
    let allowed = lock_or_recover(&state.app_residuals).clone();
    let verified_paths: Vec<String> = paths
        .into_iter()
        .filter(|p| allowed.contains(&p.trim_end_matches('\\').to_ascii_lowercase()))
        .collect();
    if verified_paths.is_empty() {
        return Err("所选残留目录不在后端扫描确认快照中，请先点击「重新检查」后再清理".into());
    }
    let res = tauri::async_runtime::spawn_blocking(move || {
        leftovers::clean_app_residuals(&verified_paths, &verified_mode, &app_name, &wl)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(res)
}

#[tauri::command]
async fn diagnose_c_drive(app: tauri::AppHandle) -> Result<DiskDiagnoseResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        diagnose::run_c_diagnose(&|p| {
            let _ = app.emit("diagnose-progress", p);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn maybe_capture_weekly_disk_snapshot() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(diagnose::maybe_capture_weekly_snapshot)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_system_tool(tool_id: String) -> Result<String, String> {
    win::open_system_tool(&tool_id)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    win::open_http_url(&url)
}

#[tauri::command]
async fn booster_scan() -> Result<BoosterSnapshot, String> {
    tauri::async_runtime::spawn_blocking(booster::scan_booster)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn booster_mem() -> MemStatus {
    booster::mem_status()
}

#[tauri::command]
fn booster_set_checked(app: tauri::AppHandle, key: String, checked: bool) -> Result<BoosterConfig, String> {
    let cfg = booster::set_group_checked(&key, checked)?;
    let _ = app.emit("booster-config-changed", &cfg);
    Ok(cfg)
}

#[tauri::command]
fn booster_update_whitelist(app: tauri::AppHandle, key: String, add: bool) -> Result<BoosterConfig, String> {
    let cfg = booster::update_whitelist(&key, add)?;
    let _ = app.emit("booster-config-changed", &cfg);
    Ok(cfg)
}

#[tauri::command]
fn booster_save_config(app: tauri::AppHandle, cfg: BoosterConfig) -> Result<BoosterConfig, String> {
    let saved = booster::save_config(cfg)?;
    let _ = app.emit("booster-config-changed", &saved);
    Ok(saved)
}

#[tauri::command]
fn booster_patch_options(
    app: tauri::AppHandle,
    trim_memory: bool,
    kill_tree: bool,
    deep_trim: bool,
) -> Result<BoosterConfig, String> {
    let saved = booster::patch_options(trim_memory, kill_tree, deep_trim)?;
    let _ = app.emit("booster-config-changed", &saved);
    Ok(saved)
}

#[tauri::command]
async fn booster_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    selected_keys: Option<Vec<String>>,
    trim_bg: bool,
    kill_tree: bool,
    deep_trim: bool,
) -> Result<BoostReport, String> {
    let _guard = state
        .booster_lock
        .try_lock()
        .map_err(|_| BOOSTER_BUSY_ERR.to_string())?;
    let rep = tauri::async_runtime::spawn_blocking(move || {
        booster::run_boost(selected_keys, trim_bg, kill_tree, deep_trim)
    })
    .await
    .map_err(|e| e.to_string())?;
    if trim_bg || deep_trim {
        record_manual_trim();
    }
    apply_tray_visual(&app, rep.after_percent, None);
    let _ = app.emit("booster-changed", ());
    Ok(rep)
}

#[tauri::command]
async fn booster_trim_group(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    key: String,
) -> Result<String, String> {
    let _guard = state
        .booster_lock
        .try_lock()
        .map_err(|_| BOOSTER_BUSY_ERR.to_string())?;
    let msg = tauri::async_runtime::spawn_blocking(move || booster::trim_group_memory(&key))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("booster-changed", ());
    Ok(msg)
}

#[tauri::command]
fn get_theme() -> String {
    settings::load().theme
}

#[tauri::command]
fn get_language() -> String {
    settings::load().language
}

fn tray_tooltip_text(mem_pct: u32, is_en: bool, dbl_action: &str) -> String {
    if is_en {
        match dbl_action {
            "open_main" => format!("Cleara · RAM {}% (Click: Booster · Double-click: Open App)", mem_pct),
            "disabled" => format!("Cleara · RAM {}% (Click: Booster · Right-click: Menu)", mem_pct),
            _ => format!("Cleara · RAM {}% (Click: Booster · Double-click: Trim RAM)", mem_pct),
        }
    } else {
        match dbl_action {
            "open_main" => format!("Cleara · 内存 {}%（单击加速小窗 · 双击打开主窗）", mem_pct),
            "disabled" => format!("Cleara · 内存 {}%（左键加速小窗 · 右键菜单）", mem_pct),
            _ => format!("Cleara · 内存 {}%（单击加速小窗 · 双击整理内存）", mem_pct),
        }
    }
}

/// 同步托盘悬停提示与动态内存% 图标（仅当状态变化时重绘图标，几乎零 CPU 开销）
fn apply_tray_visual(app: &tauri::AppHandle, mem_pct: u32, custom_tooltip: Option<String>) {
    apply_tray_visual_with_flash(app, mem_pct, custom_tooltip, false);
}

fn apply_tray_visual_with_flash(
    app: &tauri::AppHandle,
    mem_pct: u32,
    custom_tooltip: Option<String>,
    flash_ok: bool,
) {
    if !TRAY_READY.load(Ordering::Relaxed) {
        return;
    }
    let Some(tray) = app.tray_by_id("cleaner-tray") else {
        return;
    };
    let st = settings::load();
    let is_en = util::is_english_ui(&st.language);
    let dbl = normalize_tray_double_click(&st.tray_double_click);
    let tip = custom_tooltip.unwrap_or_else(|| tray_tooltip_text(mem_pct, is_en, &dbl));
    let _ = tray.set_tooltip(Some(tip));

    let desired_state = if st.tray_ram_icon {
        mem_pct.min(100) + if flash_ok { 200 } else { 0 }
    } else {
        1000
    };
    let prev = LAST_TRAY_ICON_STATE.swap(desired_state, Ordering::Relaxed);
    if prev != desired_state {
        if st.tray_ram_icon {
            let rgba = booster::render_tray_ram_icon_rgba_styled(mem_pct, flash_ok);
            let _ = tray.set_icon(Some(tauri::image::Image::new_owned(rgba, 32, 32)));
        } else if let Some(icon) = app.default_window_icon().cloned() {
            let _ = tray.set_icon(Some(icon));
        }
    }
}

/// 托盘双击 / 右键菜单共用的无损后台内存整理（绝不关闭软件、不弹窗口，托盘图标翠绿闪光反馈）
fn trigger_tray_quick_trim(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Some(lock) = app.try_state::<AppState>().map(|s| Arc::clone(&s.booster_lock)) else {
        return;
    };
    let Ok(guard) = lock.try_lock_owned() else {
        return;
    };
    let h = app.clone();
    let before_pct = booster::mem_status().percent;
    record_manual_trim();
    apply_tray_visual_with_flash(&h, before_pct, None, true);
    tauri::async_runtime::spawn(async move {
        let _g = guard;
        if let Ok(rep) = tauri::async_runtime::spawn_blocking(|| {
            let kill_tree = booster::load_config_strict().map(|c| c.kill_tree).unwrap_or(true);
            booster::run_boost(Some(vec![]), true, kill_tree, false)
        })
        .await
        {
            let is_en_now = util::is_english_ui(&settings::load().language);
            let custom_tip = if is_en_now {
                if rep.before_percent != rep.after_percent {
                    format!(
                        "Cleara · RAM {}% → {}% (Trimmed)",
                        rep.before_percent, rep.after_percent
                    )
                } else {
                    format!("Cleara · RAM {}% (Trimmed)", rep.after_percent)
                }
            } else if rep.before_percent != rep.after_percent {
                format!(
                    "Cleara · 内存 {}% → {}%（{}）",
                    rep.before_percent, rep.after_percent, rep.summary
                )
            } else {
                format!("Cleara · 内存 {}%（{}）", rep.after_percent, rep.summary)
            };
            apply_tray_visual_with_flash(&h, rep.after_percent, Some(custom_tip), true);
            let _ = h.emit("booster-changed", ());
            let settle_app = h.clone();
            let after_pct = rep.after_percent;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
                apply_tray_visual(&settle_app, after_pct, None);
            });
        } else {
            apply_tray_visual(&h, booster::mem_status().percent, None);
        }
    });
}

/// 内存持续 ≥ 90% 时触发的静默后台自动整理（绝不关闭软件、不弹窗打扰，遵循冷却 CD 与白名单/前台/音视频保护）
fn trigger_auto_trim_ram(app: &tauri::AppHandle, before_pct: u32, cd_mins: u32) {
    use tauri::Manager;
    let Some(lock) = app.try_state::<AppState>().map(|s| Arc::clone(&s.booster_lock)) else {
        return;
    };
    let Ok(guard) = lock.try_lock_owned() else {
        return;
    };
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        let _g = guard;
        let outcome = tauri::async_runtime::spawn_blocking(|| {
            let cfg = booster::load_config_strict()?;
            let use_deep = win::is_elevated() && cfg.deep_trim;
            Ok::<BoostReport, String>(booster::run_boost(Some(vec![]), true, cfg.kill_tree, use_deep))
        })
        .await;
        match outcome {
            Ok(Ok(rep)) => {
                logger::info(&format!(
                    "auto-trim triggered (RAM {}% >= {}%, CD {}m): {}% -> {}%, trimmed {} procs, avail +{}, summary={}",
                    before_pct,
                    booster::AUTO_TRIM_THRESHOLD_PCT,
                    cd_mins,
                    rep.before_percent,
                    rep.after_percent,
                    rep.trimmed_procs,
                    util::fmt_size(rep.real_avail_gain),
                    rep.summary
                ));
                let is_en_now = util::is_english_ui(&settings::load().language);
                let custom_tip = if is_en_now {
                    if rep.before_percent != rep.after_percent {
                        format!(
                            "Cleara · RAM {}% → {}% (Auto-trimmed at ≥{}%)",
                            rep.before_percent, rep.after_percent, booster::AUTO_TRIM_THRESHOLD_PCT
                        )
                    } else {
                        format!(
                            "Cleara · RAM {}% (Auto-trimmed, next CD {}m)",
                            rep.after_percent, cd_mins
                        )
                    }
                } else if rep.before_percent != rep.after_percent {
                    format!(
                        "Cleara · 内存 {}% → {}%（超 {}% 已自动整理）",
                        rep.before_percent, rep.after_percent, booster::AUTO_TRIM_THRESHOLD_PCT
                    )
                } else {
                    format!(
                        "Cleara · 内存 {}%（已自动整理，{} 分钟内不再重复）",
                        rep.after_percent, cd_mins
                    )
                };
                apply_tray_visual_with_flash(&h, rep.after_percent, Some(custom_tip), true);
                let _ = h.emit("booster-changed", ());
                let settle_app = h.clone();
                let after_pct = rep.after_percent;
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
                    apply_tray_visual(&settle_app, after_pct, None);
                });
            }
            Ok(Err(err)) => {
                logger::warn(&format!("auto-trim skipped (config fail-closed): {}", err));
            }
            Err(e) => {
                logger::warn(&format!("auto-trim join error: {}", e));
            }
        }
    });
}

fn build_tray_menu(
    app: &tauri::AppHandle,
    is_en: bool,
) -> Option<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let (lbl_boost, lbl_trim, lbl_main, lbl_quit) = if is_en {
        (
            "Open Memory & Port Booster",
            "Quick Trim Background RAM",
            "Open Cleara",
            "Quit Cleara",
        )
    } else {
        (
            "打开内存与端口加速",
            "一键整理后台内存",
            "打开 Cleara 主窗口",
            "退出 Cleara",
        )
    };
    let m_boost = MenuItem::with_id(app, "tray_booster", lbl_boost, true, None::<&str>).ok()?;
    let m_trim = MenuItem::with_id(app, "tray_quick_trim", lbl_trim, true, None::<&str>).ok()?;
    let m_main = MenuItem::with_id(app, "tray_main", lbl_main, true, None::<&str>).ok()?;
    let m_sep = PredefinedMenuItem::separator(app).ok()?;
    let m_quit = MenuItem::with_id(app, "tray_quit", lbl_quit, true, None::<&str>).ok()?;
    Menu::with_items(app, &[&m_boost, &m_trim, &m_main, &m_sep, &m_quit]).ok()
}

fn refresh_tray_locale(app: &tauri::AppHandle, lang: &str) {
    use tauri::Manager;
    let is_en = util::is_english_ui(lang);
    if let Some(bw) = app.get_webview_window("booster") {
        let _ = bw.set_title(if is_en {
            "Cleara · Memory Booster"
        } else {
            "Cleara · 内存加速"
        });
    }
    if !TRAY_READY.load(Ordering::Relaxed) {
        return;
    }
    if let Some(tray) = app.tray_by_id("cleaner-tray") {
        if let Some(menu) = build_tray_menu(app, is_en) {
            let _ = tray.set_menu(Some(menu));
        }
        let pct = booster::mem_status().percent;
        apply_tray_visual(app, pct, None);
    }
}

#[tauri::command]
fn get_app_meta() -> AppMeta {
    AppMeta {
        version: updater::current_version().to_string(),
        just_updated: JUST_UPDATED.load(Ordering::Relaxed),
        install_kind: updater::detect_install_kind().to_string(),
    }
}

#[tauri::command]
async fn check_update(
    state: tauri::State<'_, AppState>,
    mirror_override: Option<String>,
) -> Result<UpdateCheckResult, String> {
    let saved = settings::load();
    let mirror = mirror_override
        .unwrap_or_default()
        .trim()
        .to_string();
    let eff = if !mirror.is_empty() {
        mirror
    } else {
        saved.update_mirror_url
    };
    let res = updater::check_for_updates(&eff).await?;
    *lock_or_recover(&state.last_update_check) = Some(res.clone());
    let _ = settings::record_update_checked_now();
    Ok(res)
}

fn norm_sync_path(raw: &str) -> String {
    let mut s = raw.trim().replace('/', "\\").to_ascii_lowercase();
    if let Some((prefix, _)) = s.split_once('*') {
        s = prefix.to_string();
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn path_covered_by_any(p: &str, cleaned_roots: &[String]) -> bool {
    if p.len() < 4 || p.contains(';') || p.contains(',') {
        return false;
    }
    cleaned_roots.iter().any(|root| {
        p == root
            || (p.len() > root.len()
                && p.starts_with(root)
                && p.as_bytes().get(root.len()) == Some(&b'\\'))
    })
}

fn path_overlaps_any(p: &str, roots: &[String]) -> bool {
    if p.len() < 4 || p.contains(';') || p.contains(',') {
        return false;
    }
    roots.iter().any(|r| {
        p == r
            || (p.len() > r.len() && p.starts_with(r) && p.as_bytes().get(r.len()) == Some(&b'\\'))
            || (r.len() > p.len() && r.starts_with(p) && r.as_bytes().get(p.len()) == Some(&b'\\'))
    })
}

/// 清理完成后对现存 AI 推荐清单做实盘复检：
/// - 与本次清理目录存在任意重合（相等/父子/兄弟交集）的推荐项实时重算剩余文件与体积；
/// - 磁盘已消失或已无任何可清理文件的推荐项自动剔除；
/// - 仍有剩余但体积缩小的推荐项更新为最新真实体积，避免用户稍后进入「AI 推荐」再点清理时弹空提示。
fn reconcile_proposals_after_cleanup(
    proposals: &[Proposal],
    cleaned_agent_ids: &HashSet<String>,
    touched_roots: &[String],
    whitelist: &[String],
) -> (Vec<Proposal>, bool) {
    let matcher = util::WhitelistMatcher::compile(whitelist);
    let sync = util::SyncRootMatcher::current();
    let mut out = Vec::with_capacity(proposals.len());
    let mut changed = false;

    for orig in proposals {
        let path_obj = Path::new(orig.path.trim());
        if !path_obj.exists() || util::has_reparse_ancestor_or_self(path_obj) {
            changed = true;
            continue;
        }
        let p_norm = norm_sync_path(&orig.path);
        let touched = cleaned_agent_ids.contains(&orig.id)
            || (!touched_roots.is_empty() && path_overlaps_any(&p_norm, touched_roots));

        if !touched {
            if path_obj.is_dir() && !ai_session::dir_has_any_regular_file(path_obj, 6) {
                changed = true;
                continue;
            }
            out.push(orig.clone());
            continue;
        }

        let Ok(md) = std::fs::symlink_metadata(path_obj) else {
            changed = true;
            continue;
        };
        if md.file_type().is_file() {
            if matcher.matches_strict(path_obj)
                || sync.matches_strict(path_obj)
                || !chat::agent_descendant_allowed_fast(path_obj)
            {
                changed = true;
                continue;
            }
            let bytes = md.len();
            let mut next = orig.clone();
            let next_mb = util::to_mb(bytes);
            if next.files != 1 || (next.mb - next_mb).abs() > 0.05 {
                next.files = 1;
                next.mb = next_mb;
                next.tot = util::fmt_size(bytes);
                changed = true;
            }
            out.push(next);
            continue;
        }
        if md.file_type().is_dir() {
            let budget = std::time::Duration::from_millis(600);
            let t0 = std::time::Instant::now();
            let guard = |ep: &Path| !chat::agent_descendant_allowed_fast(ep);
            let (files, bytes) = util::count_files_with_matcher_budget(
                path_obj,
                8,
                &matcher,
                &sync,
                80_000,
                budget,
                Some(&guard),
            );
            let hit_budget = files >= 80_000 || t0.elapsed() >= std::time::Duration::from_millis(560);
            if files == 0 && !hit_budget {
                changed = true;
                continue;
            }
            let mut next = orig.clone();
            if !hit_budget {
                let next_mb = util::to_mb(bytes);
                if next.files != files || (next.mb - next_mb).abs() > 0.05 {
                    next.files = files;
                    next.mb = next_mb;
                    next.tot = util::fmt_size(bytes);
                    changed = true;
                }
            }
            out.push(next);
            continue;
        }
        changed = true;
    }

    (out, changed)
}

fn sync_cached_scans_after_cleanup(
    state: &AppState,
    res: &JobResult,
    item_min_age_days: &HashMap<String, u64>,
    extra_cleaned_roots: &[String],
) {
    let entry_map: HashMap<&str, &JournalEntry> =
        res.entries.iter().map(|e| (e.item_id.as_str(), e)).collect();
    if entry_map.is_empty() && extra_cleaned_roots.is_empty() {
        return;
    }
    let mut fully_cleaned_roots: Vec<String> = extra_cleaned_roots.to_vec();

    if let Some(ref mut sc) = *lock_or_recover(&state.scan) {
        for cat in &mut sc.categories {
            let mut next_items = Vec::with_capacity(cat.items.len());
            for mut it in cat.items.drain(..) {
                if let Some(e) = entry_map.get(it.id.as_str()) {
                    let freed_mb = (e.bytes as f64) / 1_048_576.0;
                    let rem_mb = (it.mb - freed_mb).max(0.0);
                    let rem_files = it.files.saturating_sub(e.files);
                    if e.failed == 0
                        && (!res.cancelled || rem_files == 0)
                        && (e.skipped == 0 || rem_mb < 1.0 || rem_files == 0)
                    {
                        if !matches!(it.id.as_str(), "sys_thumb" | "sys_temp" | "sys_recycle") && it.cat != "lnk" {
                            let np = norm_sync_path(&it.path);
                            if np.len() >= 4 && !np.contains(';') && !np.contains(',') {
                                fully_cleaned_roots.push(np);
                            }
                        }
                        continue;
                    }
                    it.mb = rem_mb;
                    it.files = rem_files.max(1);
                    it.tot = util::fmt_size((rem_mb * 1_048_576.0) as u64);
                }
                next_items.push(it);
            }
            cat.items = next_items;
        }
        let junk: Vec<&model::ScanItem> = sc
            .categories
            .iter()
            .filter(|c| c.group == 1)
            .flat_map(|c| c.items.iter())
            .filter(|it| !it.pending)
            .collect();
        sc.total_mb = junk.iter().map(|i| i.mb).sum();
        sc.default_mb = junk.iter().filter(|i| i.default_on).map(|i| i.mb).sum();
    }

    if let Some(ref mut ds) = *lock_or_recover(&state.deep_scan) {
        let mut next_deep = Vec::with_capacity(ds.items.len());
        for mut it in ds.items.drain(..) {
            if let Some(e) = entry_map.get(it.id.as_str()) {
                let freed_mb = (e.bytes as f64) / 1_048_576.0;
                let rem_mb = (it.mb - freed_mb).max(0.0);
                let rem_files = it.files.saturating_sub(e.files);
                let supports_age = it.kind == "chat_media" || it.kind == "ai_data";
                let is_filtered_rule = supports_age
                    || !it.extensions.is_empty()
                    || it.base_min_age_days > 0
                    || it.min_age_hours > 0
                    || it.id.starts_with("deep_qq_classic_db")
                    || it.id.starts_with("deep_user_temp");
                let remove_item = if supports_age {
                    e.failed == 0 && rem_files == 0
                } else {
                    e.failed == 0
                        && (!res.cancelled || rem_files == 0)
                        && (e.skipped == 0 || rem_mb < 1.0 || rem_files == 0)
                };
                if remove_item {
                    if !is_filtered_rule {
                        for r in &it.roots {
                            let np = norm_sync_path(r);
                            if np.len() >= 4 {
                                fully_cleaned_roots.push(np);
                            }
                        }
                    }
                    continue;
                }
                it.mb = rem_mb;
                it.files = rem_files.max(1);
                it.tot = util::fmt_size((rem_mb * 1_048_576.0) as u64);
                if let Some(ref mut b) = it.age_buckets {
                    let age_days = item_min_age_days.get(it.id.as_str()).copied().unwrap_or(0);
                    let full_age_done = e.failed == 0 && e.skipped == 0 && !res.cancelled;
                    // 嵌套时间桶不变量：d365 ⊆ d180 ⊆ d90 ⊆ all
                    b.all_bytes = b.all_bytes.saturating_sub(e.bytes);
                    b.all_files = b.all_files.saturating_sub(e.files);
                    if age_days == 90 {
                        if full_age_done {
                            b.d90_bytes = 0;
                            b.d90_files = 0;
                            b.d180_bytes = 0;
                            b.d180_files = 0;
                            b.d365_bytes = 0;
                            b.d365_files = 0;
                        } else {
                            b.d90_bytes = b.d90_bytes.saturating_sub(e.bytes);
                            b.d90_files = b.d90_files.saturating_sub(e.files);
                        }
                    } else if age_days == 180 {
                        b.d90_bytes = b.d90_bytes.saturating_sub(e.bytes);
                        b.d90_files = b.d90_files.saturating_sub(e.files);
                        if full_age_done {
                            b.d180_bytes = 0;
                            b.d180_files = 0;
                            b.d365_bytes = 0;
                            b.d365_files = 0;
                        } else {
                            b.d180_bytes = b.d180_bytes.saturating_sub(e.bytes);
                            b.d180_files = b.d180_files.saturating_sub(e.files);
                        }
                    } else if age_days == 365 {
                        b.d90_bytes = b.d90_bytes.saturating_sub(e.bytes);
                        b.d90_files = b.d90_files.saturating_sub(e.files);
                        b.d180_bytes = b.d180_bytes.saturating_sub(e.bytes);
                        b.d180_files = b.d180_files.saturating_sub(e.files);
                        if full_age_done {
                            b.d365_bytes = 0;
                            b.d365_files = 0;
                        } else {
                            b.d365_bytes = b.d365_bytes.saturating_sub(e.bytes);
                            b.d365_files = b.d365_files.saturating_sub(e.files);
                        }
                    }
                    b.d90_bytes = b.d90_bytes.min(b.all_bytes);
                    b.d90_files = b.d90_files.min(b.all_files);
                    b.d180_bytes = b.d180_bytes.min(b.d90_bytes);
                    b.d180_files = b.d180_files.min(b.d90_files);
                    b.d365_bytes = b.d365_bytes.min(b.d180_bytes);
                    b.d365_files = b.d365_files.min(b.d180_files);
                }
            } else if !it.read_only && !fully_cleaned_roots.is_empty() {
                let check_roots: Vec<String> = if !it.roots.is_empty() {
                    it.roots.iter().map(|r| norm_sync_path(r)).collect()
                } else {
                    vec![norm_sync_path(&it.path)]
                };
                if !check_roots.is_empty()
                    && check_roots
                        .iter()
                        .all(|r| path_covered_by_any(r, &fully_cleaned_roots))
                {
                    continue;
                }
            }
            next_deep.push(it);
        }
        ds.items = next_deep;
        deep::recompute_deep_summaries(ds);
    }

    if !fully_cleaned_roots.is_empty() {
        if let Some(ref mut sc) = *lock_or_recover(&state.scan) {
            for cat in &mut sc.categories {
                cat.items.retain(|it| {
                    let np = norm_sync_path(&it.path);
                    !path_covered_by_any(&np, &fully_cleaned_roots)
                });
            }
            let junk: Vec<&model::ScanItem> = sc
                .categories
                .iter()
                .filter(|c| c.group == 1)
                .flat_map(|c| c.items.iter())
                .filter(|it| !it.pending)
                .collect();
            sc.total_mb = junk.iter().map(|i| i.mb).sum();
            sc.default_mb = junk.iter().filter(|i| i.default_on).map(|i| i.mb).sum();
        }
    }
}

#[tauri::command]
async fn download_and_apply_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    download_url: String,
    expected_sha256: String,
    file_name: String,
    install_kind: String,
    mirror_override: Option<String>,
) -> Result<UpdateApplyResult, String> {
    let mut_guard = state
        .mutation_lock
        .try_lock()
        .map_err(|_| "当前正在执行清理或卸载任务，请等待完成后再更新升级".to_string())?;
    // 严格核对下载参数与最近一次后端已核验的更新检查快照一致，拒绝被篡改的任意 URL/SHA/install_kind/file_name
    let (verified_url, verified_sha, verified_name, verified_kind) = {
        let cached = lock_or_recover(&state.last_update_check).clone();
        let Some(chk) = cached else {
            return Err("请先执行一次版本检查后再下载更新".into());
        };
        if !chk.has_update
            || chk.download_url.trim() != download_url.trim()
            || !chk.sha256.eq_ignore_ascii_case(expected_sha256.trim())
            || (!install_kind.trim().is_empty() && !chk.install_kind.eq_ignore_ascii_case(install_kind.trim()))
            || (!file_name.trim().is_empty() && chk.file_name != file_name.trim())
        {
            return Err("更新包校验参数与最新检查结果不一致，请重新点击「检查更新」后再试".into());
        }
        (chk.download_url, chk.sha256, chk.file_name, chk.install_kind)
    };
    let saved = settings::load();
    let mirror = mirror_override.unwrap_or_default().trim().to_string();
    let eff = if !mirror.is_empty() {
        mirror
    } else {
        saved.update_mirror_url
    };
    let emit_app = app.clone();
    let res = updater::download_and_apply_update(
        &verified_url,
        &verified_sha,
        &verified_name,
        &verified_kind,
        &eff,
        move |prog| {
            let _ = emit_app.emit("update-progress", prog);
        },
    )
    .await?;
    drop(mut_guard);
    if res.should_exit {
        let exit_app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            let _ = try_exit_safely(&exit_app);
        });
    }
    Ok(res)
}

#[tauri::command]
async fn close_blocking_apps(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    exe_names: Vec<String>,
) -> Result<CloseAppsResult, String> {
    let _guard = state
        .booster_lock
        .try_lock()
        .map_err(|_| BOOSTER_BUSY_ERR.to_string())?;
    let res = tauri::async_runtime::spawn_blocking(move || booster::close_blocking_apps(&exe_names))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("booster-changed", ());
    Ok(res)
}

#[tauri::command]
async fn booster_kill_port(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    pid: u32,
    created_100ns: String,
    port: u16,
    kill_children: bool,
) -> Result<String, String> {
    let _guard = state
        .booster_lock
        .try_lock()
        .map_err(|_| BOOSTER_BUSY_ERR.to_string())?;
    let msg = tauri::async_runtime::spawn_blocking(move || {
        booster::kill_port_process(pid, &created_100ns, port, kill_children)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("booster-changed", ());
    Ok(msg)
}

#[tauri::command]
fn toggle_booster_popup(app: tauri::AppHandle) {
    toggle_booster_at(&app, None);
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(b) = app.get_webview_window("booster") {
        let _ = b.hide();
    }
    show_main(&app);
}

fn try_exit_safely(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    if let Some(st) = app.try_state::<AppState>() {
        if st.mutation_lock.try_lock().is_err() {
            show_main(app);
            let _ = app.emit("app-busy", BUSY_ERR);
            return false;
        }
        // 退出前主动通知所有进行中的 AI 流/CLI 子进程停止，确保临时截图目录与子进程树及时回收
        let cancels: Vec<Arc<AtomicBool>> = lock_or_recover(&st.chat_cancels)
            .values()
            .cloned()
            .collect();
        for c in cancels {
            c.store(true, Ordering::Relaxed);
        }
    }
    app.exit(0);
    true
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) -> Result<(), String> {
    if try_exit_safely(&app) {
        Ok(())
    } else {
        Err(BUSY_ERR.into())
    }
}

pub fn run() {
    logger::install_panic_hook();
    chat::cleanup_stale_ai_temp_dirs();
    booster::clear_checked_on_startup();
    let start_in_tray = std::env::args().any(|a| a.eq_ignore_ascii_case("--tray"));
    let is_updated_launch = std::env::args().any(|a| a.eq_ignore_ascii_case("--updated"));
    if is_updated_launch {
        JUST_UPDATED.store(true, Ordering::Relaxed);
    }
    let wait_prev_exit =
        is_updated_launch || std::env::args().any(|a| a.eq_ignore_ascii_case("--relaunch"));
    let Some(instance_guard) = acquire_single_instance(wait_prev_exit) else {
        return;
    };
    updater::cleanup_old_executable();
    let wake_event_raw = instance_guard.wake_event as usize;
    let stop_event_raw = instance_guard.stop_event as usize;
    let wake_thread_slot = Arc::clone(&instance_guard.wake_thread);
    log_line(&format!("app start (start_in_tray={})", start_in_tray));
    let initial_proposals = ai_session::load_sanitized(&settings::load().whitelist).proposals;
    let builder = tauri::Builder::default()
        .manage(AppState {
            scan: Mutex::new(None),
            deep_scan: Mutex::new(None),
            proposals: Mutex::new(initial_proposals),
            app_residuals: Mutex::new(HashSet::new()),
            frozen_plans: Mutex::new(HashMap::new()),
            plan_cancel: Mutex::new(None),
            clean_cancel: Mutex::new(None),
            mutation_lock: Arc::new(tokio::sync::Mutex::new(())),
            booster_lock: Arc::new(tokio::sync::Mutex::new(())),
            chat_cancels: Mutex::new(HashMap::new()),
            last_update_check: Mutex::new(None),
        })
        .setup(move |app| {
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
            use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
            if wake_event_raw != 0 && stop_event_raw != 0 {
                let wake_handle = app.handle().clone();
                let jh = std::thread::spawn(move || {
                    const INFINITE: u32 = 0xFFFF_FFFF;
                    const WAIT_OBJECT_0: u32 = 0;
                    let handles = [
                        wake_event_raw as *mut std::ffi::c_void,
                        stop_event_raw as *mut std::ffi::c_void,
                    ];
                    loop {
                        let w = unsafe {
                            WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE)
                        };
                        if w == WAIT_OBJECT_0 {
                            show_main(&wake_handle);
                        } else {
                            // stop_event 触发或句柄异常，立即退出线程，避免悬空句柄
                            break;
                        }
                    }
                });
                *lock_or_recover(&wake_thread_slot) = Some(jh);
            }
            log_line(&format!("setup: is_dev={}", tauri::is_dev()));
            if let Some(w) = app.get_webview_window("main") {
                let url = w
                    .url()
                    .map(|u| u.to_string())
                    .unwrap_or_else(|e| format!("ERR {e}"));
                log_line(&format!("setup: window url={}", url));
                let handle = app.handle().clone();
                w.on_window_event(move |ev| {
                    if let WindowEvent::CloseRequested { api, .. } = ev {
                        api.prevent_close();
                        if TRAY_READY.load(Ordering::Relaxed) && settings::load().minimize_to_tray {
                            if let Some(mw) = handle.get_webview_window("main") {
                                let _ = mw.hide();
                            }
                        } else {
                            let _ = try_exit_safely(&handle);
                        }
                    }
                });
            }

            let init_settings = settings::load();
            let _ = APP_START.set(std::time::Instant::now());
            AUTO_TRIM_CD_MINS.store(
                booster::normalize_auto_trim_cd_mins(init_settings.auto_trim_ram_cd_mins),
                Ordering::Relaxed,
            );
            let init_is_en = util::is_english_ui(&init_settings.language);
            let init_dbl = normalize_tray_double_click(&init_settings.tray_double_click);
            // 预创建常驻托盘的「内存加速」磨砂悬浮小窗（初始隐藏，点托盘秒弹）
            if let Ok(bw) = WebviewWindowBuilder::new(
                app,
                "booster",
                WebviewUrl::App("index.html?mode=booster".into()),
            )
            .title(if init_is_en {
                "Cleara · Memory Booster"
            } else {
                "Cleara · 内存加速"
            })
            .inner_size(372.0, 548.0)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible(false)
            .build()
            {
                let b_handle = app.handle().clone();
                bw.on_window_event(move |ev| match ev {
                    WindowEvent::Focused(false) => {
                        let elapsed = now_millis().saturating_sub(LAST_BOOSTER_SHOW_MS.load(Ordering::Relaxed));
                        if elapsed > 280 {
                            if let Some(w) = b_handle.get_webview_window("booster") {
                                if w.is_visible().unwrap_or(false) {
                                    LAST_BOOSTER_HIDE_MS.store(now_millis(), Ordering::Relaxed);
                                    let _ = w.hide();
                                }
                            }
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        if let Some(w) = b_handle.get_webview_window("booster") {
                            let _ = w.hide();
                        }
                    }
                    _ => {}
                });
            }

            // 安装系统托盘图标：左键呼出内存加速悬浮小窗，右键菜单支持快速整理、打开主界面与退出
            if let Some(menu) = build_tray_menu(app.handle(), init_is_en) {
                let mem = booster::mem_status();
                let mut tb = TrayIconBuilder::with_id("cleaner-tray")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .tooltip(tray_tooltip_text(mem.percent, init_is_en, &init_dbl))
                    .on_menu_event(|app, ev| match ev.id().as_ref() {
                        "tray_booster" => toggle_booster_at(app, None),
                        "tray_quick_trim" => trigger_tray_quick_trim(app),
                        "tray_main" => show_main(app),
                        "tray_quit" => {
                            let _ = try_exit_safely(app);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, ev| {
                        let app = tray.app_handle();
                        match ev {
                            TrayIconEvent::DoubleClick {
                                button: MouseButton::Left,
                                ..
                            } => {
                                let action = normalize_tray_double_click(&settings::load().tray_double_click);
                                if action == "disabled" {
                                    return;
                                }
                                TRAY_CLICK_SEQ.fetch_add(1, Ordering::Relaxed);
                                LAST_TRAY_DBLCLICK_MS.store(now_millis(), Ordering::Relaxed);
                                if let Some(bw) = app.get_webview_window("booster") {
                                    if bw.is_visible().unwrap_or(false) {
                                        let _ = bw.hide();
                                        LAST_BOOSTER_HIDE_MS.store(now_millis(), Ordering::Relaxed);
                                    }
                                }
                                if action == "open_main" {
                                    show_main(app);
                                } else {
                                    trigger_tray_quick_trim(app);
                                }
                            }
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                position,
                                ..
                            } => {
                                if now_millis().saturating_sub(LAST_TRAY_DBLCLICK_MS.load(Ordering::Relaxed)) < 420 {
                                    return;
                                }
                                let pos = (position.x.round() as i32, position.y.round() as i32);
                                let action = normalize_tray_double_click(&settings::load().tray_double_click);
                                let popup_visible = app
                                    .get_webview_window("booster")
                                    .and_then(|w| w.is_visible().ok())
                                    .unwrap_or(false);
                                if popup_visible || action == "disabled" {
                                    TRAY_CLICK_SEQ.fetch_add(1, Ordering::Relaxed);
                                    toggle_booster_at(app, Some(pos));
                                } else {
                                    // 开启双击动作时，为单击留出 220ms 判别窗，双击绝不闪出小窗
                                    let seq = TRAY_CLICK_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
                                    let h = app.clone();
                                    tauri::async_runtime::spawn(async move {
                                        tokio::time::sleep(std::time::Duration::from_millis(220)).await;
                                        if TRAY_CLICK_SEQ.load(Ordering::Relaxed) == seq {
                                            toggle_booster_at(&h, Some(pos));
                                        }
                                    });
                                }
                            }
                            _ => {}
                        }
                    });
                if init_settings.tray_ram_icon {
                    let rgba = booster::render_tray_ram_icon_rgba(mem.percent);
                    tb = tb.icon(tauri::image::Image::new_owned(rgba, 32, 32));
                    LAST_TRAY_ICON_STATE.store(mem.percent.min(100), Ordering::Relaxed);
                } else if let Some(icon) = app.default_window_icon().cloned() {
                    tb = tb.icon(icon);
                    LAST_TRAY_ICON_STATE.store(1000, Ordering::Relaxed);
                }
                if tb.build(app).is_ok() {
                    TRAY_READY.store(true, Ordering::Relaxed);
                    log_line("tray icon installed");
                }
            }

            // 轻量后台定时任务（每 15 秒仅做单次 GlobalMemoryStatusEx 采样）：
            // 1) 刷新托盘实时内存% 图标与悬停提示（仅百分比变化时重绘）
            // 2) 当内存持续 ≥ 90% 且已过冷却 CD（默认 5 分钟）时自动无损释放闲置内存（绝不关闭软件）
            {
                let mon_app = app.handle().clone();
                let initial_pct = booster::mem_status().percent;
                tauri::async_runtime::spawn(async move {
                    let mut last_pct = initial_pct;
                    let mut last_seen_manual = LAST_MANUAL_TRIM_SECS.load(Ordering::Relaxed);
                    let mut auto_trim = booster::AutoTrimMonitor::new();
                    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(
                        booster::AUTO_TRIM_POLL_SECS,
                    ));
                    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                    ticker.tick().await;
                    loop {
                        ticker.tick().await;
                        let cur = booster::mem_status().percent;
                        if TRAY_READY.load(Ordering::Relaxed) && cur != last_pct {
                            last_pct = cur;
                            apply_tray_visual(&mon_app, cur, None);
                        }
                        let manual_ts = LAST_MANUAL_TRIM_SECS.load(Ordering::Relaxed);
                        if manual_ts != u64::MAX && manual_ts != last_seen_manual {
                            last_seen_manual = manual_ts;
                            auto_trim.record_trim(manual_ts);
                        }
                        let cd_mins = AUTO_TRIM_CD_MINS.load(Ordering::Relaxed);
                        if auto_trim.poll(app_uptime_secs(), cur, cd_mins) {
                            trigger_auto_trim_ram(&mon_app, cur, cd_mins);
                        }
                    }
                });
            }

            // 非 --tray 模式（或托盘初始化失败兜底）时正常显示主窗口；--tray 模式保持零闪窗后台驻留
            if !start_in_tray || !TRAY_READY.load(Ordering::Relaxed) {
                show_main(app.handle());
            }
            Ok(())
        })
        .on_page_load(|_webview, payload| {
            log_line(&format!("page_load {:?} {}", payload.event(), payload.url()));
        })
        .invoke_handler(tauri::generate_handler![
            scan_all,
            get_last_scan,
            scan_deep,
            get_last_deep_scan,
            list_disks,
            list_installed_apps,
            uninstall_app,
            measure_dir,
            open_in_explorer,
            detect_agents,
            probe_endpoint,
            get_settings,
            get_theme,
            get_language,
            settings_path,
            save_settings,
            set_auto_trim_ram_cd,
            patch_ui_prefs,
            add_whitelist_paths,
            remove_whitelist_paths,
            clear_agent_proposals,
            get_ai_session,
            save_ai_chat_history,
            clear_ai_chat_history,
            chat_send_stream,
            chat_cancel,
            extract_chat_proposals,
            plan_cleanup,
            cancel_plan,
            set_plan_delete_mode,
            run_cleanup,
            cancel_clean,
            list_journal,
            get_clean_stats,
            clear_journal,
            journal_path,
            open_recycle_bin,
            locks_for_item,
            list_startup_items,
            set_startup_enabled,
            delete_startup_orphan,
            delete_all_startup_orphans,
            list_uninstall_leftovers,
            clean_uninstall_leftovers,
            scan_app_residuals,
            clean_app_residuals,
            diagnose_c_drive,
            maybe_capture_weekly_disk_snapshot,
            get_virtual_memory_info,
            configure_virtual_memory,
            open_system_tool,
            open_external_url,
            booster_scan,
            booster_mem,
            booster_set_checked,
            booster_update_whitelist,
            booster_save_config,
            booster_patch_options,
            booster_run,
            booster_trim_group,
            booster_kill_port,
            close_blocking_apps,
            toggle_booster_popup,
            show_main_window,
            quit_app,
            is_elevated,
            relaunch_as_admin,
            get_autostart,
            set_autostart,
            get_app_meta,
            check_update,
            download_and_apply_update,
            log_dir,
            open_log_dir,
            frontend_log
        ]);

    let app = match builder.build(tauri::generate_context!()) {
        Ok(a) => a,
        Err(e) => {
            logger::error(&format!("build() failed: {e}"));
            return;
        }
    };

    app.run(|_handle, _event| {});
    drop(instance_guard);
    log_line("run() returned");
}

#[cfg(test)]
mod sync_tests {
    use super::*;
    use std::path::PathBuf;

    fn mk_temp_dir(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "cleara_sync_test_{}_{}",
            tag,
            util::random_token_hex()
        ));
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    fn mk_prop(id: &str, path: &Path, mb: f64, files: u64) -> Proposal {
        Proposal {
            id: id.into(),
            name: id.into(),
            path: path.to_string_lossy().to_string(),
            tot: util::fmt_size((mb * 1_048_576.0) as u64),
            mb,
            files,
            risk: "safe".into(),
            why: "AI 推荐 · 测试".into(),
        }
    }

    #[test]
    fn reconcile_proposals_prunes_emptied_overlaps_and_updates_partial_overlaps() {
        let root = mk_temp_dir("reconcile");
        let emptied_dir = root.join("Tencent").join("Logs");
        let partial_dir = root.join("Code").join("CachedExtensionVSIXs");
        let untouched_dir = root.join("Edge").join("WebStorage");
        std::fs::create_dir_all(&emptied_dir).unwrap();
        std::fs::create_dir_all(&partial_dir).unwrap();
        std::fs::create_dir_all(&untouched_dir).unwrap();

        // emptied_dir 已被空间清理清空，只剩空目录壳
        // partial_dir 还剩 1 个 2 MB 文件（原本 10 MB / 5 文件）
        std::fs::write(partial_dir.join("remain.vsix"), vec![0u8; 2 * 1024 * 1024]).unwrap();
        // untouched_dir 未参与本次清理，保持原样
        std::fs::write(untouched_dir.join("site.dat"), vec![0u8; 1024]).unwrap();
        let vanished_dir = root.join("antigravity-updater");

        let props = vec![
            mk_prop("p_emptied", &emptied_dir, 345.3, 7),
            mk_prop("p_partial", &partial_dir, 10.0, 5),
            mk_prop("p_vanished", &vanished_dir, 373.8, 3),
            mk_prop("p_untouched", &untouched_dir, 200.0, 120),
        ];
        let touched = vec![
            norm_sync_path(&emptied_dir.to_string_lossy()),
            norm_sync_path(&partial_dir.to_string_lossy()),
            norm_sync_path(&vanished_dir.to_string_lossy()),
        ];

        let (updated, changed) =
            reconcile_proposals_after_cleanup(&props, &HashSet::new(), &touched, &[]);
        assert!(changed);
        assert_eq!(updated.len(), 2, "已清空的空目录壳与已消失目录应自动移除");

        let p_partial = updated.iter().find(|p| p.id == "p_partial").unwrap();
        assert_eq!(p_partial.files, 1);
        assert!((p_partial.mb - 2.0).abs() < 0.05, "部分重叠项应更新为真实剩余大小");

        let p_untouched = updated.iter().find(|p| p.id == "p_untouched").unwrap();
        assert_eq!(p_untouched.files, 120, "未重合项保留原有统计不被误动");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn path_overlaps_any_handles_equal_parent_and_child_boundaries() {
        let roots = vec![r"c:\users\demo\appdata\roaming\tencent\logs".to_string()];
        assert!(path_overlaps_any(r"c:\users\demo\appdata\roaming\tencent\logs", &roots));
        assert!(path_overlaps_any(r"c:\users\demo\appdata\roaming\tencent\logs\sub", &roots));
        assert!(path_overlaps_any(r"c:\users\demo\appdata\roaming\tencent", &roots));
        assert!(!path_overlaps_any(r"c:\users\demo\appdata\roaming\tencent\logs2", &roots));
    }
}
