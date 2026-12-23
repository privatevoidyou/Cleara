use crate::model::{
    DiagnoseAction, DiagnoseEntry, DiagnoseGroup, DiskDiagnoseResult, DiskInfo, ScanProgress,
    SnapshotDiffSummary, VirtualMemoryInfo,
};
use crate::util::{
    atomic_write_bytes, fmt_size, has_reparse_ancestor_or_self, is_reparse_point, now_secs,
    path_has_component_prefix,
};
use crate::win;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};
use walkdir::WalkDir;
use winreg::enums::*;
use winreg::RegKey;

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
const FILE_ATTRIBUTE_UNPINNED: u32 = 0x0010_0000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const CLOUD_PLACEHOLDER_MASK: u32 = FILE_ATTRIBUTE_OFFLINE
    | FILE_ATTRIBUTE_UNPINNED
    | FILE_ATTRIBUTE_RECALL_ON_OPEN
    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const SECS_7D: u64 = 7 * 86_400;
const SECS_30D: u64 = 30 * 86_400;
const MIN_ENTRY_BYTES: u64 = 25 * 1024 * 1024; // 25 MB 以上展示在明细列表中
const MIN_RECENT_GROWER_BYTES: u64 = 80 * 1024 * 1024; // 近 30 天新增 ≥ 80 MB 进入增长榜
const MIN_DELTA_GROWER_BYTES: i64 = 20 * 1024 * 1024; // 快照净增 ≥ 20 MB 进入对比增长榜
const MAX_SNAPSHOTS: usize = 30;
const DEDUP_WINDOW_SECS: u64 = 600;
const DEDUP_DELTA_BYTES: u64 = 10 * 1024 * 1024;
const WORKER_THREADS: usize = 8;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct SnapshotDirRecord {
    path: String,
    name: String,
    group_id: String,
    bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct DiskSnapshot {
    scanned_at: u64,
    used_bytes: u64,
    free_bytes: u64,
    groups: HashMap<String, u64>,
    dirs: Vec<SnapshotDirRecord>,
}

#[derive(Clone, Debug, Default)]
struct DirStats {
    bytes: u64,
    recent_7d: u64,
    recent_30d: u64,
    truncated: bool,
}

#[derive(Clone)]
struct ScanTask {
    group_id: &'static str,
    name: String,
    path: PathBuf,
    tag: String,
    note: String,
    excluded: Vec<String>,
    per_task_budget_ms: u64,
    hardlink_note: bool,
    detail_children: Vec<(&'static str, &'static str)>,
    exclude_from_recent: bool,
}

struct TaskOutcome {
    entry: DiagnoseEntry,
    exclude_from_recent: bool,
    counts_toward_bar: bool,
    truncated: bool,
}

fn norm_key(p: &Path) -> String {
    p.to_string_lossy()
        .trim()
        .trim_end_matches('\\')
        .replace('/', "\\")
        .to_ascii_lowercase()
}

fn snapshots_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("cleaner")
        .join("disk_snapshots.json")
}

static SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());
static WEEKLY_SNAP_RUNNING: AtomicBool = AtomicBool::new(false);

fn needs_weekly_snapshot(history: &[DiskSnapshot], now: u64) -> bool {
    match history.last() {
        None => true,
        Some(last) => now.saturating_sub(last.scanned_at) >= SECS_7D,
    }
}

fn load_snapshots(path: &Path) -> Result<Vec<DiskSnapshot>, String> {
    if std::fs::symlink_metadata(path).is_ok() && crate::util::has_reparse_ancestor_or_self(path) {
        return Err("历史快照路径包含快捷链接或目录映射".into());
    }
    match std::fs::read_to_string(path) {
        Ok(s) => serde_json::from_str::<Vec<DiskSnapshot>>(s.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("历史快照 JSON 损坏：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("读取历史快照失败：{e}")),
    }
}

fn save_snapshots(path: &Path, list: &[DiskSnapshot]) {
    if let Ok(txt) = serde_json::to_string(list) {
        if let Err(e) = atomic_write_bytes(path, txt.as_bytes()) {
            crate::logger::warn(&format!("写入 C 盘历史快照失败：{e}"));
        }
    }
}

fn record_snapshot(path: &Path, snap: DiskSnapshot) -> (Vec<DiskSnapshot>, usize) {
    let _g = SNAPSHOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut history = match load_snapshots(path) {
        Ok(list) => list,
        Err(e) => {
            // 损坏时先重命名备份，绝不静默覆盖抹除历史基线
            crate::logger::warn(&format!("C 盘历史快照读取异常，已备份旧文件：{e}"));
            if std::fs::symlink_metadata(path).is_ok() && !is_reparse_point(path) {
                let backup = path.with_file_name(format!("disk_snapshots.corrupt-{}.json", now_secs()));
                let _ = std::fs::rename(path, backup);
            }
            Vec::new()
        }
    };
    let prior = history.clone();
    if let Some(last) = history.last_mut() {
        let dt = snap.scanned_at.saturating_sub(last.scanned_at);
        let diff = snap.used_bytes.abs_diff(last.used_bytes);
        if dt < DEDUP_WINDOW_SECS && diff < DEDUP_DELTA_BYTES {
            *last = snap;
        } else {
            history.push(snap);
        }
    } else {
        history.push(snap);
    }
    if history.len() > MAX_SNAPSHOTS {
        let drop_n = history.len() - MAX_SNAPSHOTS;
        history.drain(..drop_n);
    }
    let count = history.len();
    save_snapshots(path, &history);
    (prior, count)
}

fn fmt_elapsed_label(now: u64, then: u64) -> String {
    let dt = now.saturating_sub(then);
    if dt < 120 {
        "刚刚".into()
    } else if dt < 3600 {
        format!("{} 分钟前", dt / 60)
    } else if dt < 86_400 {
        format!("{} 小时前", dt / 3600)
    } else {
        format!("{} 天前", dt / 86_400)
    }
}

fn build_diff_summary(
    baseline: &DiskSnapshot,
    now: u64,
    cur_used: u64,
    cur_entries: &[DiagnoseEntry],
) -> SnapshotDiffSummary {
    let base_map: HashMap<String, u64> = baseline
        .dirs
        .iter()
        .map(|d| (d.path.to_ascii_lowercase(), d.bytes))
        .collect();
    // 若基线快照当年受条数上限截断（当前上限 400，兼容旧版 80），仅对比基线中已记录的路径或显著新增目录
    let base_min_tracked = baseline
        .dirs
        .iter()
        .map(|d| d.bytes)
        .min()
        .unwrap_or(0);
    let base_possibly_capped = baseline.dirs.len() >= 400 || baseline.dirs.len() == 80;
    let mut growers = Vec::new();
    for e in cur_entries {
        if e.hardlink_note || e.locked || e.path.is_empty() {
            continue;
        }
        let key = e.path.to_ascii_lowercase();
        let prev_b = match base_map.get(&key) {
            Some(&b) => b,
            None => {
                if base_possibly_capped
                    && e.bytes <= base_min_tracked.saturating_add(MIN_DELTA_GROWER_BYTES as u64)
                {
                    continue;
                }
                0
            }
        };
        let delta = e.bytes as i128 - prev_b as i128;
        if delta >= MIN_DELTA_GROWER_BYTES as i128 {
            let mut item = e.clone();
            item.delta_bytes = Some(delta.clamp(i64::MIN as i128, i64::MAX as i128) as i64);
            growers.push(item);
        }
    }
    growers.sort_by(|a, b| b.delta_bytes.unwrap_or(0).cmp(&a.delta_bytes.unwrap_or(0)));
    growers.truncate(12);
    let used_delta = (cur_used as i128 - baseline.used_bytes as i128)
        .clamp(i64::MIN as i128, i64::MAX as i128) as i64;
    SnapshotDiffSummary {
        baseline_time: baseline.scanned_at,
        baseline_label: fmt_elapsed_label(now, baseline.scanned_at),
        baseline_used_bytes: baseline.used_bytes,
        used_delta_bytes: used_delta,
        growers,
    }
}

fn is_excluded(p: &Path, excluded: &[String]) -> bool {
    if excluded.is_empty() {
        return false;
    }
    let key = norm_key(p);
    excluded.iter().any(|ex| path_has_component_prefix(&key, ex))
}

fn walk_dir_stats(
    root: &Path,
    excluded: &[String],
    now: u64,
    global_start: Instant,
    global_budget: Duration,
    task_budget: Duration,
) -> DirStats {
    if has_reparse_ancestor_or_self(root) {
        return DirStats::default();
    }
    let task_start = Instant::now();
    let mut out = DirStats::default();
    let mut seen: u64 = 0;

    let walker = WalkDir::new(root)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            if e.path_is_symlink() {
                return false;
            }
            if let Ok(md) = e.metadata() {
                if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                    return false;
                }
            } else if is_reparse_point(e.path()) {
                return false;
            }
            !is_excluded(e.path(), excluded)
        });

    for entry in walker.filter_map(|e| e.ok()) {
        seen += 1;
        if (seen & 511) == 0 && (task_start.elapsed() > task_budget || global_start.elapsed() > global_budget) {
            out.truncated = true;
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        // Windows 上 WalkDir::DirEntry::metadata() 直接读取 FindNextFile 缓存，免二次开句柄
        let Ok(md) = entry.metadata().or_else(|_| std::fs::symlink_metadata(entry.path())) else {
            continue;
        };
        let attrs = md.file_attributes();
        if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || (attrs & CLOUD_PLACEHOLDER_MASK) != 0 {
            continue;
        }
        let len = md.len();
        out.bytes = out.bytes.saturating_add(len);
        if let Ok(mtime) = md.modified() {
            if let Ok(d) = mtime.duration_since(UNIX_EPOCH) {
                let age = now.saturating_sub(d.as_secs());
                if age <= SECS_30D {
                    out.recent_30d = out.recent_30d.saturating_add(len);
                    if age <= SECS_7D {
                        out.recent_7d = out.recent_7d.saturating_add(len);
                    }
                }
            }
        }
    }
    out
}

const MEM_MGMT_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management";
const POWER_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Power";

fn clean_nt_pagefile_path(raw: &str) -> String {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix(r"\??\") {
        rest.to_string()
    } else {
        s.to_string()
    }
}

fn parse_paging_entry_drive_and_max(entry: &str) -> Option<(String, Option<u64>)> {
    let parts: Vec<&str> = entry.split_whitespace().collect();
    let p = parts.first()?;
    if p.len() >= 2 && p.as_bytes()[1] == b':' {
        let drv = p[..2].to_ascii_uppercase();
        let max_mb = parts.get(2).and_then(|s| s.parse::<u64>().ok());
        Some((drv, max_mb))
    } else {
        None
    }
}

fn query_memory_commit_mb() -> (u64, u64, u64) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut ms = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    if unsafe { GlobalMemoryStatusEx(&mut ms) }.is_ok() {
        let ram_mb = ms.ullTotalPhys / (1024 * 1024);
        let limit_mb = ms.ullTotalPageFile / (1024 * 1024);
        let used_mb = ms.ullTotalPageFile.saturating_sub(ms.ullAvailPageFile) / (1024 * 1024);
        (ram_mb, used_mb, limit_mb)
    } else {
        (0, 0, 0)
    }
}

/// 读取 Windows 真实虚拟内存注册表状态、提交用量、PagefileOnOsVolume、快速启动及非系统盘历史废弃分页文件
pub fn get_virtual_memory_info() -> VirtualMemoryInfo {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut configured_entries: Vec<String> = Vec::new();
    let mut paging_files_explicitly_set = false;
    let mut active_entries: Vec<String> = Vec::new();
    let mut pagefile_on_os_volume = false;
    if let Ok(mm) = hklm.open_subkey(MEM_MGMT_KEY) {
        if let Ok(list) = mm.get_value::<Vec<String>, _>("PagingFiles") {
            paging_files_explicitly_set = true;
            configured_entries = list
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if let Ok(list) = mm.get_value::<Vec<String>, _>("ExistingPageFiles") {
            active_entries = list
                .into_iter()
                .map(|s| clean_nt_pagefile_path(&s))
                .filter(|s| !s.is_empty())
                .collect();
        }
        pagefile_on_os_volume = mm.get_value::<u32, _>("PagefileOnOsVolume").unwrap_or(0) != 0;
    }
    let hiberboot_enabled = hklm
        .open_subkey(POWER_KEY)
        .ok()
        .and_then(|k| k.get_value::<u32, _>("HiberbootEnabled").ok())
        .map(|v| v != 0)
        .unwrap_or(false);

    // 区分“未配置（系统默认自动）”与“已显式写入空列表（手动禁用分页文件）”，避免把禁用的虚拟内存误报成系统自动管理
    let auto_managed = (!paging_files_explicitly_set && configured_entries.is_empty())
        || configured_entries
            .iter()
            .any(|s| s.to_ascii_lowercase().starts_with("?:\\"));

    let root_c = read_root_special_files(Path::new(r"C:\"));
    let c_pagefile_bytes = root_c.get("pagefile.sys").copied().unwrap_or(0);

    let active_lower: HashSet<String> = active_entries
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let configured_drives: HashSet<String> = configured_entries
        .iter()
        .filter_map(|e| parse_paging_entry_drive_and_max(e).map(|(d, _)| d))
        .collect();

    let disks = win::disks();
    let mut alt_drives: Vec<(String, f64)> = disks
        .iter()
        .filter(|d| !d.drive.eq_ignore_ascii_case("C:") && d.fs.eq_ignore_ascii_case("NTFS") && d.free_gb >= 25.0)
        .map(|d| (d.drive.clone(), d.free_gb))
        .collect();
    alt_drives.sort_by(|a, b| b.1.total_cmp(&a.1));

    let mut orphan_pagefiles: Vec<(String, u64)> = Vec::new();
    for d in &disks {
        if d.drive.eq_ignore_ascii_case("C:") {
            continue;
        }
        let root_p = PathBuf::from(format!("{}\\", d.drive));
        let specials = read_root_special_files(&root_p);
        if let Some(&sz) = specials.get("pagefile.sys") {
            if sz > 0 {
                let full = format!(r"{}\pagefile.sys", d.drive);
                let is_active = active_lower.contains(&full.to_ascii_lowercase());
                let is_configured = configured_drives.contains(&d.drive.to_ascii_uppercase());
                // 仅当既未激活也未被新配置指定接管时，才提示为历史废弃分页文件
                if !is_active && !is_configured {
                    orphan_pagefiles.push((full, sz));
                }
            }
        }
    }

    let has_non_c_active = active_entries
        .iter()
        .any(|s| !s.to_ascii_lowercase().starts_with("c:\\"));
    let pending_reboot = if auto_managed {
        (c_pagefile_bytes == 0 && !active_entries.is_empty()) || has_non_c_active
    } else {
        let mut cfg_drives: HashSet<String> = HashSet::new();
        let mut c_cfg_max_mb: Option<u64> = None;
        for e in &configured_entries {
            if let Some((drv, max_mb)) = parse_paging_entry_drive_and_max(e) {
                if drv == "C:" {
                    c_cfg_max_mb = max_mb;
                }
                cfg_drives.insert(drv);
            }
        }
        let act_drives: HashSet<String> = active_entries
            .iter()
            .filter_map(|p| {
                if p.len() >= 2 && p.as_bytes()[1] == b':' {
                    Some(p[..2].to_ascii_uppercase())
                } else {
                    None
                }
            })
            .collect();
        let c_mb_now = c_pagefile_bytes / (1024 * 1024);
        let c_shrinking = match c_cfg_max_mb {
            Some(max_m) if max_m > 0 => c_mb_now > max_m.saturating_add(512),
            _ => false,
        };
        cfg_drives != act_drives || c_shrinking || (!cfg_drives.contains("C:") && c_pagefile_bytes > 0)
    };

    let (ram_total_mb, commit_used_mb, commit_limit_mb) = query_memory_commit_mb();
    VirtualMemoryInfo {
        auto_managed,
        configured_entries,
        active_entries,
        c_pagefile_bytes,
        pagefile_on_os_volume,
        hiberboot_enabled,
        ram_total_mb,
        commit_used_mb,
        commit_limit_mb,
        pending_reboot,
        orphan_pagefiles,
        alt_drives,
    }
}

/// 严格按白名单方案修改 Windows 虚拟内存注册表配置（需管理员权限，重启后生效）
pub fn configure_virtual_memory(mode: &str, target_drive: Option<&str>) -> Result<VirtualMemoryInfo, String> {
    if !win::is_elevated() {
        return Err("修改虚拟内存需要管理员权限；请先点击「管理员重启」后再执行一键配置。".into());
    }
    let resolve_alt = |raw: Option<&str>| -> Result<String, String> {
        let disks = win::disks();
        let chosen = match raw.map(|s| s.trim().trim_end_matches('\\').trim_end_matches(':')) {
            Some(s) if s.len() == 1 => {
                let ch = s.chars().next().unwrap().to_ascii_uppercase();
                let want = format!("{}:", ch);
                disks
                    .into_iter()
                    .find(|d| d.drive.eq_ignore_ascii_case(&want))
                    .ok_or_else(|| format!("找不到目标磁盘 {}", want))?
            }
            _ => disks
                .into_iter()
                .filter(|d| !d.drive.eq_ignore_ascii_case("C:") && d.fs.eq_ignore_ascii_case("NTFS"))
                .max_by(|a, b| a.free_gb.total_cmp(&b.free_gb))
                .ok_or_else(|| "未检测到可用的其他 NTFS 固定分区".to_string())?,
        };
        if chosen.drive.eq_ignore_ascii_case("C:") {
            return Err("分担盘不能选择系统盘 C:".into());
        }
        if !chosen.fs.eq_ignore_ascii_case("NTFS") {
            return Err(format!("{} 盘文件系统为 {}，虚拟内存仅支持 NTFS 分区", chosen.drive, chosen.fs));
        }
        if chosen.free_gb < 25.0 {
            return Err(format!("{} 盘剩余空间不足 25 GB（当前 {:.1} GB），建议换空间更大的分区", chosen.drive, chosen.free_gb));
        }
        Ok(chosen.drive.to_ascii_uppercase())
    };

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = hklm
        .open_subkey_with_flags(MEM_MGMT_KEY, KEY_SET_VALUE | KEY_QUERY_VALUE)
        .map_err(|e| format!("无法打开虚拟内存注册表项（请确认已用管理员权限运行）：{e}"))?;

    match mode {
        "c_small_alt_auto" => {
            let drv = resolve_alt(target_drive)?;
            let entries = vec![
                r"C:\pagefile.sys 1024 2048".to_string(),
                format!(r"{}\pagefile.sys 0 0", drv),
            ];
            key.set_value("PagingFiles", &entries)
                .map_err(|e| format!("写入 PagingFiles 失败：{e}"))?;
            crate::logger::info(&format!("virtual_memory configured: c_small_alt_auto -> {:?}", entries));
        }
        "move_off_c" => {
            let drv = resolve_alt(target_drive)?;
            let entries = vec![format!(r"{}\pagefile.sys 0 0", drv)];
            key.set_value("PagingFiles", &entries)
                .map_err(|e| format!("写入 PagingFiles 失败：{e}"))?;
            key.set_value("PagefileOnOsVolume", &0u32)
                .map_err(|e| format!("更新 PagefileOnOsVolume 失败：{e}"))?;
            crate::logger::info(&format!("virtual_memory configured: move_off_c -> {:?}, PagefileOnOsVolume=0", entries));
        }
        "auto" => {
            let entries = vec![r"?:\pagefile.sys".to_string()];
            key.set_value("PagingFiles", &entries)
                .map_err(|e| format!("恢复自动管理失败：{e}"))?;
            // 仅移除强制策略键（若不存在则忽略），避免在未开 BitLocker 的电脑上强制锁定 PagefileOnOsVolume=1
            let _ = key.delete_value("PagefileOnOsVolume");
            crate::logger::info("virtual_memory restored to automatic management");
        }
        _ => return Err("不支持的虚拟内存配置模式".into()),
    }

    Ok(get_virtual_memory_info())
}

/// 扫描 C:\Windows\System32\DriverStore\FileRepository 中重复堆积的历史旧驱动包（纯只读统计，严禁手动删除文件）
fn scan_duplicate_driver_store(sys_root: &Path) -> (u64, usize) {
    let repo = sys_root.join(r"System32\DriverStore\FileRepository");
    if !repo.is_dir() || has_reparse_ancestor_or_self(&repo) {
        return (0, 0);
    }
    let Ok(rd) = std::fs::read_dir(&repo) else {
        return (0, 0);
    };
    let mut by_prefix: HashMap<String, Vec<PathBuf>> = HashMap::new();
    for e in rd.flatten() {
        let p = e.path();
        if !p.is_dir() || is_reparse_point(&p) {
            continue;
        }
        let nm = e.file_name().to_string_lossy().to_ascii_lowercase();
        let prefix = nm
            .split_once("_amd64_")
            .or_else(|| nm.split_once("_x86_"))
            .or_else(|| nm.split_once("_arm64_"))
            .map(|(head, _)| head.to_string());
        if let Some(pref) = prefix {
            by_prefix.entry(pref).or_default().push(p);
        }
    }
    let mut dup_groups = 0usize;
    let mut reclaim_bytes = 0u64;
    let t0 = Instant::now();
    let budget = Duration::from_secs(2);
    for (_, dirs) in by_prefix {
        if dirs.len() < 2 {
            continue;
        }
        if t0.elapsed() > budget {
            break;
        }
        let mut sizes: Vec<(u64, u64)> = Vec::with_capacity(dirs.len());
        for d in &dirs {
            let mtime = std::fs::symlink_metadata(d)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|dur| dur.as_secs())
                .unwrap_or(0);
            let st = walk_dir_stats(d, &[], 0, t0, budget, Duration::from_millis(250));
            sizes.push((mtime, st.bytes));
        }
        // 保留最新的一版驱动，其余旧版本计入预计可由官方工具回收的体积
        sizes.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let old_sum: u64 = sizes.iter().skip(1).map(|(_, sz)| *sz).sum();
        if old_sum >= 30 * 1024 * 1024 {
            dup_groups += 1;
            reclaim_bytes = reclaim_bytes.saturating_add(old_sum);
        }
    }
    (reclaim_bytes, dup_groups)
}

/// 使用目录枚举缓存读取 C:\ 根目录被内核独占的系统文件（pagefile.sys / hiberfil.sys / swapfile.sys）
fn read_root_special_files(root: &Path) -> HashMap<String, u64> {
    let mut map = HashMap::new();
    let Ok(rd) = std::fs::read_dir(root) else {
        return map;
    };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
        if !matches!(name.as_str(), "pagefile.sys" | "hiberfil.sys" | "swapfile.sys") {
            continue;
        }
        let md = std::fs::symlink_metadata(e.path()).or_else(|_| e.metadata());
        if let Ok(m) = md {
            if (m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) == 0 && m.file_type().is_file() {
                map.insert(name, m.len());
            }
        }
    }
    map
}

#[link(name = "kernel32")]
extern "system" {
    fn MultiByteToWideChar(
        code_page: u32,
        flags: u32,
        multi_byte: *const u8,
        cb_multi_byte: i32,
        wide_char: *mut u16,
        cch_wide_char: i32,
    ) -> i32;
}

/// 优先按 UTF-8 解码子进程输出，失败时回退 Windows OEM 代码页（兼容简体中文 CP936）
fn decode_console_bytes(raw: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(raw) {
        return s.to_string();
    }
    if raw.is_empty() || raw.len() > i32::MAX as usize {
        return String::from_utf8_lossy(raw).into_owned();
    }
    const CP_OEMCP: u32 = 1;
    let needed = unsafe {
        MultiByteToWideChar(
            CP_OEMCP,
            0,
            raw.as_ptr(),
            raw.len() as i32,
            std::ptr::null_mut(),
            0,
        )
    };
    if needed <= 0 {
        return String::from_utf8_lossy(raw).into_owned();
    }
    let mut wide = vec![0u16; needed as usize];
    let written = unsafe {
        MultiByteToWideChar(
            CP_OEMCP,
            0,
            raw.as_ptr(),
            raw.len() as i32,
            wide.as_mut_ptr(),
            needed,
        )
    };
    if written <= 0 {
        return String::from_utf8_lossy(raw).into_owned();
    }
    String::from_utf16_lossy(&wide[..written as usize])
}

fn parse_size_token(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.' || bytes[i] == b',') {
                i += 1;
            }
            let raw_num = &text[start..i];
            let num_str = if raw_num.contains(',') && raw_num.contains('.') {
                // 同时含点与逗号：看最后一个分隔符决定哪一个是小数点（兼容 1,234.56 与欧陆 1.234,56）
                let last_dot = raw_num.rfind('.').unwrap_or(0);
                let last_comma = raw_num.rfind(',').unwrap_or(0);
                if last_comma > last_dot {
                    raw_num.replace('.', "").replace(',', ".")
                } else {
                    raw_num.replace(',', "")
                }
            } else if raw_num.contains(',') {
                let last_comma = raw_num.rfind(',').unwrap_or(0);
                let before = &raw_num[..last_comma];
                let after = &raw_num[last_comma + 1..];
                // 仅当前缀非 "0" 且每组 3 位时视为千分位，防止欧陆 "0,500 GB" 被误算成 500 GB
                if after.len() == 3 && !before.is_empty() && before != "0" && raw_num.matches(',').count() >= 1 && !before.starts_with('0') {
                    raw_num.replace(',', "")
                } else {
                    raw_num.replace(',', ".")
                }
            } else {
                raw_num.to_string()
            };
            let rest = text[i..].trim_start();
            let mult: f64 = if rest.starts_with("字节") {
                1.0
            } else {
                let unit: String = rest
                    .chars()
                    .take_while(|c| c.is_ascii_alphabetic())
                    .collect::<String>()
                    .to_ascii_uppercase();
                match unit.as_str() {
                    "B" | "BYTES" => 1.0,
                    "KB" | "K" => 1024.0,
                    "MB" | "M" => 1024.0 * 1024.0,
                    "GB" | "G" => 1024.0 * 1024.0 * 1024.0,
                    "TB" | "T" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
                    _ => continue,
                }
            };
            if let Ok(val) = num_str.parse::<f64>() {
                if val.is_finite() && val >= 0.0 {
                    return Some((val * mult).round() as u64);
                }
            }
        } else {
            i += 1;
        }
    }
    None
}

/// 解析 `vssadmin list shadowstorage /for=C:` 输出（兼容中英文 Windows 区域设置）
fn parse_vss_used_bytes(output: &str) -> Option<u64> {
    let low = output.to_ascii_lowercase();
    if low.contains("no items found") || output.contains("找不到符合查询的项目") {
        return Some(0);
    }
    let mut total: u64 = 0;
    let mut matched = false;
    for line in output.lines() {
        let trimmed = line.trim();
        let l = trimmed.to_ascii_lowercase();
        let is_used_line = l.starts_with("used shadow copy storage space")
            || trimmed.starts_with("已用卷影复制存储空间");
        if is_used_line {
            let rhs = trimmed
                .split_once(':')
                .or_else(|| trimmed.split_once('：'))
                .map(|(_, r)| r)
                .unwrap_or(trimmed);
            if let Some(b) = parse_size_token(rhs) {
                total = total.saturating_add(b);
                matched = true;
            }
        }
    }
    if matched { Some(total) } else { None }
}

fn query_shadow_storage_c() -> Option<u64> {
    use std::io::Read;
    if !win::is_elevated() {
        return None;
    }
    let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let exe = format!(r"{}\System32\vssadmin.exe", sys_root);
    let mut child = std::process::Command::new(&exe)
        .args(["list", "shadowstorage", "/on=C:"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .ok()?;
    // 独立线程并发排空 stdout/stderr，彻底消除 Windows 4 KB 匿名管道缓冲写满死锁
    let out_reader = child.stdout.take().map(|mut r| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = r.by_ref().take(512 * 1024).read_to_end(&mut buf);
            buf
        })
    });
    let err_reader = child.stderr.take().map(|mut r| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = r.by_ref().take(64 * 1024).read_to_end(&mut buf);
            buf
        })
    });
    let deadline = Instant::now() + Duration::from_secs(6);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    if let Some(h) = err_reader {
        let _ = h.join();
    }
    let stdout = out_reader.and_then(|h| h.join().ok()).unwrap_or_default();
    let txt = decode_console_bytes(&stdout);
    parse_vss_used_bytes(&txt)
}

fn add_unique_dir(
    tasks: &mut Vec<ScanTask>,
    claimed: &mut HashSet<String>,
    claimed_list: &mut Vec<String>,
    task: ScanTask,
) {
    if !task.path.is_dir() || has_reparse_ancestor_or_self(&task.path) {
        return;
    }
    let key = norm_key(&task.path);
    if !claimed.insert(key.clone()) {
        return;
    }
    claimed_list.push(key);
    tasks.push(task);
}

fn is_on_c(p: &Path) -> bool {
    let s = p.to_string_lossy();
    s.len() >= 2 && s.as_bytes()[0].eq_ignore_ascii_case(&b'C') && s.as_bytes()[1] == b':'
}

fn build_scan_tasks() -> Vec<ScanTask> {
    let mut tasks = Vec::new();
    let mut claimed = HashSet::new();
    let mut claimed_list = Vec::new();

    let sys_root = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()));
    let user_prof = std::env::var("USERPROFILE").ok().map(PathBuf::from);
    let local_app = std::env::var("LOCALAPPDATA").ok().map(PathBuf::from);
    let roaming_app = std::env::var("APPDATA").ok().map(PathBuf::from);
    let prog_data = PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into()));

    // 1. 系统更新与驱动备份（sys_grow）
    let sys_specs: Vec<(&str, PathBuf, &str, &str, u64, bool, bool)> = vec![
        (
            "旧版 Windows 备份",
            PathBuf::from(r"C:\Windows.old"),
            "升级残留",
            "系统大版本升级留下的旧系统备份，确认当前系统稳定后可用「Windows 磁盘清理」安全删除",
            2800,
            false,
            false,
        ),
        (
            "Windows 升级临时目录",
            PathBuf::from(r"C:\$Windows.~BT"),
            "升级残留",
            "系统升级下载的临时文件，建议通过「Windows 磁盘清理 → 清理系统文件」移除",
            2200,
            false,
            false,
        ),
        (
            "Windows 安装临时目录",
            PathBuf::from(r"C:\$Windows.~WS"),
            "升级残留",
            "Windows 升级助手缓存目录，升级完成后可用系统磁盘清理释放",
            2200,
            false,
            false,
        ),
        (
            "Windows 更新下载缓存",
            sys_root.join(r"SoftwareDistribution\Download"),
            "更新缓存",
            "已下载的系统更新安装包，可用一键清理或 Windows 磁盘清理安全释放",
            2000,
            false,
            false,
        ),
        (
            "历史硬件驱动包库",
            sys_root.join(r"System32\DriverStore"),
            "系统组件",
            "显卡与主板更新后会保留旧版驱动副本，切勿手动删文件夹，请用系统磁盘清理「设备驱动程序包」清理",
            2600,
            false,
            true,
        ),
        (
            "Windows 更新组件库",
            sys_root.join("WinSxS"),
            "含硬链接共享",
            "系统补丁与组件仓库，内含大量硬链接共享文件（统计值偏高，切勿手动删除，可用官方 DISM 命令瘦身）",
            2400,
            true,
            true,
        ),
        (
            "软件安装补丁库",
            sys_root.join("Installer"),
            "系统受保护",
            "已安装程序修复与卸载必需的补丁包，严禁手动删除目录",
            2000,
            false,
            true,
        ),
        (
            "安装程序本地缓存",
            prog_data.join("Package Cache"),
            "安装依赖",
            "常用软件与运行库保留的卸载/修复缓存，卸载对应软件时会自动减少，勿直接整目录删除",
            2000,
            false,
            true,
        ),
    ];
    for (name, path, tag, note, budget, hardlink, no_recent) in sys_specs {
        if !is_on_c(&path) {
            continue;
        }
        add_unique_dir(
            &mut tasks,
            &mut claimed,
            &mut claimed_list,
            ScanTask {
                group_id: "sys_grow",
                name: name.into(),
                path,
                tag: tag.into(),
                note: note.into(),
                excluded: Vec::new(),
                per_task_budget_ms: budget,
                hardlink_note: hardlink,
                detail_children: Vec::new(),
                exclude_from_recent: no_recent,
            },
        );
    }

    // 2. 社交软件与浏览器离线数据（chat_browser）
    let (wx3_roots, wx4_roots) = win::wechat_roots();
    for r in wx4_roots.into_iter().filter(|p| is_on_c(p)) {
        add_unique_dir(
            &mut tasks,
            &mut claimed,
            &mut claimed_list,
            ScanTask {
                group_id: "chat_browser",
                name: "微信 4.x 聊天与文件".into(),
                path: r,
                tag: "聊天数据".into(),
                note: "聊天记录与收发图片视频，建议在微信「设置 → 账号与存储」将存储位置迁到其他盘".into(),
                excluded: Vec::new(),
                per_task_budget_ms: 2800,
                hardlink_note: false,
                detail_children: Vec::new(),
                exclude_from_recent: false,
            },
        );
    }
    for r in wx3_roots.into_iter().filter(|p| is_on_c(p)) {
        add_unique_dir(
            &mut tasks,
            &mut claimed,
            &mut claimed_list,
            ScanTask {
                group_id: "chat_browser",
                name: "微信聊天与文件".into(),
                path: r,
                tag: "聊天数据".into(),
                note: "聊天记录与收发图片视频，建议在微信「设置 → 文件管理」把目录迁到其他盘".into(),
                excluded: Vec::new(),
                per_task_budget_ms: 2800,
                hardlink_note: false,
                detail_children: Vec::new(),
                exclude_from_recent: false,
            },
        );
    }

    let mut chat_specs: Vec<(&str, PathBuf, &str, &str, Vec<(&'static str, &'static str)>)> = Vec::new();
    if let Some(ref ap) = roaming_app {
        chat_specs.push((
            "微信 4.x 组件与更新数据",
            ap.join(r"Tencent\xwechat"),
            "社交应用",
            "即便聊天记录已在其他盘，微信仍会在此存放运行组件、小程序插件与更新包（更新包可用一键清理清掉）",
            vec![("运行组件", "radium"), ("更新包", "update"), ("插件", "XPlugin")],
        ));
        chat_specs.push((
            "微信旧版组件与插件",
            ap.join(r"Tencent\WeChat"),
            "社交应用",
            "旧版微信插件与配置数据，若已长期改用微信 4.x 可在确认后清理旧插件缓存",
            vec![("插件", "XPlugin")],
        ));
        chat_specs.push((
            "QQ 运行与缓存数据",
            ap.join(r"Tencent\QQ"),
            "社交应用",
            "QQ 组件、表情与临时缓存；聊天记录请在 QQ 设置里调整存储位置",
            vec![],
        ));
        chat_specs.push((
            "QQ NT 应用数据",
            ap.join(r"Tencent\QQNT"),
            "社交应用",
            "新版 QQ 的配置与插件目录；大体积聊天媒体建议在 QQ 内「存储管理」清理",
            vec![],
        ));
        chat_specs.push((
            "企业微信应用数据",
            ap.join(r"Tencent\WXWork"),
            "办公社交",
            "企业微信运行数据与缓存，可在软件内「设置 → 文档/文件管理」迁移存储位置",
            vec![],
        ));
        chat_specs.push((
            "钉钉应用数据",
            ap.join("DingTalk"),
            "办公社交",
            "钉钉离线缓存与收发文件，可在钉钉设置中清理缓存或更改文件保存位置",
            vec![],
        ));
        chat_specs.push((
            "飞书应用数据",
            ap.join("LarkShell"),
            "办公社交",
            "飞书运行组件与本地离线数据，建议在飞书设置中清理缓存",
            vec![],
        ));
        chat_specs.push((
            "Telegram 本地数据",
            ap.join("Telegram Desktop"),
            "社交应用",
            "Telegram 默认长期缓存媒体文件，可在软件「设置 → 高级 → 管理本地存储」设自动清理上限",
            vec![],
        ));
        chat_specs.push((
            "Discord 缓存与数据",
            ap.join("discord"),
            "社交应用",
            "Discord 语音插件与图片视频缓存，临时缓存可由一键清理释放",
            vec![],
        ));
        chat_specs.push((
            "WeGame 平台数据",
            ap.join(r"Tencent\WeGame"),
            "游戏平台",
            "WeGame 客户端缓存、社区资源与更新记录",
            vec![],
        ));
        chat_specs.push((
            "WPS 办公缓存与配置",
            ap.join("kingsoft"),
            "办公软件",
            "含 WPS 插件、模板与自动备份，请勿直接删整个目录（避免丢失未保存文档备份）",
            vec![],
        ));
        chat_specs.push((
            "腾讯会议数据",
            ap.join(r"Tencent\WeMeet"),
            "办公社交",
            "会议插件、虚拟背景与本地缓存",
            vec![],
        ));
        chat_specs.push((
            "百度网盘应用数据",
            ap.join("baidu"),
            "网盘工具",
            "网盘索引、缩略图与运行缓存",
            vec![],
        ));
    }
    if let Some(ref la) = local_app {
        chat_specs.push((
            "Microsoft Edge 浏览器数据",
            la.join(r"Microsoft\Edge\User Data"),
            "浏览器数据",
            "含常规缓存、网页离线大缓存与登录态；常规缓存已进一键清理，网页大站离线数据可在 Edge「设置 → Cookie 和网站权限」按站点清理",
            vec![
                ("网页离线存储", r"Default\WebStorage"),
                ("离线服务缓存", r"Default\Service Worker"),
                ("网页数据库", r"Default\IndexedDB"),
                ("常规缓存", r"Default\Cache"),
            ],
        ));
        chat_specs.push((
            "Google Chrome 浏览器数据",
            la.join(r"Google\Chrome\User Data"),
            "浏览器数据",
            "含常规缓存、扩展与网页离线数据；常规缓存已进一键清理，勿直接删整个目录以免丢书签与密码",
            vec![
                ("网页离线存储", r"Default\WebStorage"),
                ("离线服务缓存", r"Default\Service Worker"),
                ("网页数据库", r"Default\IndexedDB"),
                ("常规缓存", r"Default\Cache"),
            ],
        ));
        chat_specs.push((
            "Brave 浏览器数据",
            la.join(r"BraveSoftware\Brave-Browser\User Data"),
            "浏览器数据",
            "浏览器缓存、扩展与网页离线数据，常规缓存可安全清理",
            vec![],
        ));
        chat_specs.push((
            "Firefox 浏览器缓存",
            la.join(r"Mozilla\Firefox"),
            "浏览器数据",
            "Firefox 网页与脚本缓存目录",
            vec![],
        ));
        chat_specs.push((
            "剪映专业版数据与草稿",
            la.join("JianyingPro"),
            "影音剪辑",
            "含剪辑草稿、素材代理与特效缓存，建议在剪映设置里把「草稿位置」与「缓存位置」改到其他盘",
            vec![("缓存", r"User Data\Cache"), ("草稿", r"User Data\Projects")],
        ));
        chat_specs.push((
            "网易云音乐缓存",
            la.join(r"NetEase\CloudMusic"),
            "影音娱乐",
            "离线听歌缓存日积月累很大，可在软件「设置 → 下载设置」清理并改到其他盘",
            vec![],
        ));
    }
    let doc_dir = dirs::document_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Documents")));
    if let Some(ref dd) = doc_dir {
        if is_on_c(dd) {
            for (name, sub, note) in [
                (
                    "QQ 聊天文件（Tencent Files）",
                    "Tencent Files",
                    "QQ 聊天记录与收发文件，建议在 QQ「设置 → 文件管理」迁到其他盘",
                ),
                (
                    "企业微信文件（WXWork）",
                    "WXWork",
                    "企业微信收发的工作文件与缓存，可在软件设置中迁移到其他盘",
                ),
            ] {
                chat_specs.push((name, dd.join(sub), "聊天数据", note, vec![]));
            }
        }
    }
    for (name, path, tag, note, detail_children) in chat_specs {
        if !is_on_c(&path) {
            continue;
        }
        add_unique_dir(
            &mut tasks,
            &mut claimed,
            &mut claimed_list,
            ScanTask {
                group_id: "chat_browser",
                name: name.into(),
                path,
                tag: tag.into(),
                note: note.into(),
                excluded: Vec::new(),
                per_task_budget_ms: 2600,
                hardlink_note: false,
                detail_children,
                exclude_from_recent: false,
            },
        );
    }

    // 记录已被 chat_browser / sys_grow 认领的前缀，供父级遍历去重
    let pre_claimed = claimed_list.clone();

    // 3. 个人文件库（personal）
    let personal_specs: Vec<(&str, Option<PathBuf>, &str)> = vec![
        ("下载（Downloads）", dirs::download_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Downloads"))), "安装包、压缩包与浏览器下载最容易堆积，定期清理即可腾出大量空间"),
        ("桌面（Desktop）", dirs::desktop_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Desktop"))), "桌面文件实际都保存在 C 盘，大视频与归档文件夹建议移到其他盘"),
        ("文档（Documents）", doc_dir.clone(), "软件配置、游戏存档与办公文档（已自动扣除上方统计的微信/QQ 目录）"),
        ("视频（Videos）", dirs::video_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Videos"))), "录屏与剪辑导出文件体积通常很大，建议转存到其他盘"),
        ("图片（Pictures）", dirs::picture_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Pictures"))), "截图、相册与素材目录"),
        ("音乐（Music）", dirs::audio_dir().or_else(|| user_prof.as_ref().map(|u| u.join("Music"))), "本地音频与无损曲库"),
    ];
    for (name, maybe_p, note) in personal_specs {
        let Some(p) = maybe_p else { continue };
        if !is_on_c(&p) {
            continue;
        }
        let p_key = norm_key(&p);
        let excluded: Vec<String> = pre_claimed
            .iter()
            .filter(|ex| path_has_component_prefix(ex, &p_key) && ex.as_str() != p_key)
            .cloned()
            .collect();
        add_unique_dir(
            &mut tasks,
            &mut claimed,
            &mut claimed_list,
            ScanTask {
                group_id: "personal",
                name: name.into(),
                path: p,
                tag: "个人文件".into(),
                note: note.into(),
                excluded,
                per_task_budget_ms: 2600,
                hardlink_note: false,
                detail_children: Vec::new(),
                exclude_from_recent: false,
            },
        );
    }

    let skip_user_dirs: HashSet<&'static str> = [
        "appdata",
        "desktop",
        "documents",
        "downloads",
        "pictures",
        "videos",
        "music",
        "application data",
        "cookies",
        "local settings",
        "my documents",
        "nethood",
        "printhood",
        "recent",
        "sendto",
        "start menu",
        "templates",
    ]
    .into_iter()
    .collect();

    // 4. 用户目录隐藏文件夹 & AppData / ProgramData 其他大目录（user_app）
    if let Some(ref up) = user_prof {
        if is_on_c(up) {
            if let Ok(rd) = std::fs::read_dir(up) {
                for e in rd.flatten() {
                    let ep = e.path();
                    if !ep.is_dir() || is_reparse_point(&ep) {
                        continue;
                    }
                    let fname = e.file_name().to_string_lossy().to_string();
                    if skip_user_dirs.contains(fname.to_ascii_lowercase().as_str()) {
                        continue;
                    }
                    let is_dot = fname.starts_with('.');
                    let ep_key = norm_key(&ep);
                    let excluded: Vec<String> = claimed_list
                        .iter()
                        .filter(|ex| path_has_component_prefix(ex, &ep_key) && ex.as_str() != ep_key)
                        .cloned()
                        .collect();
                    add_unique_dir(
                        &mut tasks,
                        &mut claimed,
                        &mut claimed_list,
                        ScanTask {
                            group_id: "user_app",
                            name: fname,
                            path: ep,
                            tag: if is_dot { "隐藏工具目录" } else { "用户目录" }.into(),
                            note: if is_dot {
                                "软件或工具在用户根目录沉淀的隐藏缓存、历史记录与本地环境，常见为 C 盘越用越小的来源；可点「问 AI」核对哪些子目录能安全清理"
                            } else {
                                "用户根目录下的独立文件夹，可打开确认是否可迁移到其他盘"
                            }
                            .into(),
                            excluded,
                            per_task_budget_ms: 2200,
                            hardlink_note: false,
                            detail_children: Vec::new(),
                            exclude_from_recent: false,
                        },
                    );
                }
            }
        }
    }

    for (base_opt, scope_tag) in [
        (local_app.as_ref(), "本地应用数据"),
        (roaming_app.as_ref(), "漫游应用数据"),
        (Some(&prog_data), "公共应用数据"),
    ] {
        let Some(base) = base_opt else { continue };
        if !is_on_c(base) || has_reparse_ancestor_or_self(base) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(base) else { continue };
        for e in rd.flatten() {
            let ep = e.path();
            if !ep.is_dir() || is_reparse_point(&ep) {
                continue;
            }
            let fname = e.file_name().to_string_lossy().to_string();
            let low = fname.to_ascii_lowercase();
            if matches!(low.as_str(), "temp" | "application data" | "desktop" | "documents" | "start menu" | "templates") {
                continue;
            }
            let ep_key = norm_key(&ep);
            if claimed.contains(&ep_key) {
                continue;
            }
            let excluded: Vec<String> = claimed_list
                .iter()
                .filter(|ex| path_has_component_prefix(ex, &ep_key) && ex.as_str() != ep_key)
                .cloned()
                .collect();
            let note = if excluded.is_empty() {
                "软件存放在 C 盘的运行组件、缓存或离线数据，可展开「打开」或让右侧 AI 检查子目录"
            } else {
                "该厂商其余软件的数据占用（已自动扣除上方单独列出的微信 / 浏览器等目录，不重复计算）"
            };
            add_unique_dir(
                &mut tasks,
                &mut claimed,
                &mut claimed_list,
                ScanTask {
                    group_id: "user_app",
                    name: format!("{}（{}）", fname, scope_tag.trim_end_matches("应用数据")),
                    path: ep,
                    tag: scope_tag.into(),
                    note: note.into(),
                    excluded,
                    per_task_budget_ms: 1800,
                    hardlink_note: false,
                    detail_children: Vec::new(),
                    exclude_from_recent: false,
                },
            );
        }
    }

    // 5. 已安装软件目录（apps）
    for (base_str, tag) in [
        (r"C:\Program Files", "64 位软件"),
        (r"C:\Program Files (x86)", "32 位软件"),
        (r"C:\XboxGames", "游戏目录"),
        (r"C:\Games", "游戏目录"),
    ] {
        let base = PathBuf::from(base_str);
        if !base.is_dir() || has_reparse_ancestor_or_self(&base) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&base) else { continue };
        for e in rd.flatten() {
            let ep = e.path();
            if !ep.is_dir() || is_reparse_point(&ep) {
                continue;
            }
            let fname = e.file_name().to_string_lossy().to_string();
            let ep_key = norm_key(&ep);
            let excluded: Vec<String> = claimed_list
                .iter()
                .filter(|ex| path_has_component_prefix(ex, &ep_key) && ex.as_str() != ep_key)
                .cloned()
                .collect();
            add_unique_dir(
                &mut tasks,
                &mut claimed,
                &mut claimed_list,
                ScanTask {
                    group_id: "apps",
                    name: fname,
                    path: ep,
                    tag: tag.into(),
                    note: "软件安装本体目录，请前往左侧「软件卸载」移除不需要的程序，勿手动直接删文件夹".into(),
                    excluded,
                    per_task_budget_ms: 1600,
                    hardlink_note: false,
                    detail_children: Vec::new(),
                    exclude_from_recent: true,
                },
            );
        }
    }

    tasks
}

fn summarize_detail_children(
    base: &Path,
    specs: &[(&'static str, &'static str)],
    now: u64,
    global_start: Instant,
    global_budget: Duration,
) -> String {
    if specs.is_empty() || global_start.elapsed() > global_budget {
        return String::new();
    }
    let mut parts = Vec::new();
    for (label, rel) in specs {
        let p = base.join(rel);
        if !p.is_dir() || is_reparse_point(&p) {
            continue;
        }
        let st = walk_dir_stats(
            &p,
            &[],
            now,
            global_start,
            global_budget,
            Duration::from_millis(650),
        );
        if st.bytes >= 100 * 1024 * 1024 {
            parts.push(format!("{} {}", label, fmt_size(st.bytes)));
        }
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("明细：{}。", parts.join(" · "))
    }
}

fn pick_best_alt_drive(disks: &[DiskInfo]) -> (String, f64) {
    disks
        .iter()
        .filter(|d| !d.drive.eq_ignore_ascii_case("C:") && d.fs.eq_ignore_ascii_case("NTFS"))
        .max_by(|a, b| a.free_gb.total_cmp(&b.free_gb))
        .filter(|d| d.free_gb >= 15.0)
        .map(|d| (d.drive.clone(), d.free_gb))
        .unwrap_or_default()
}

struct ActionInputs<'a> {
    pagefile_bytes: u64,
    hiberfil_bytes: u64,
    shadow_bytes: Option<u64>,
    win_old_bytes: u64,
    win_update_dl_bytes: u64,
    winsxs_bytes: u64,
    dup_driver_bytes: u64,
    dup_driver_groups: usize,
    vm_info: Option<&'a VirtualMemoryInfo>,
    best_alt_drive: &'a str,
    best_alt_free_gb: f64,
    chat_top: Option<&'a DiagnoseEntry>,
    chat_total: u64,
    user_grow_top: &'a [&'a DiagnoseEntry],
    user_total: u64,
    apps_total: u64,
    downloads_entry: Option<&'a DiagnoseEntry>,
}

fn build_actions(inp: &ActionInputs<'_>) -> Vec<DiagnoseAction> {
    let mut actions = Vec::new();
    const GB: u64 = 1024 * 1024 * 1024;

    let vm_needs_panel = inp.vm_info.map(|v| {
        !v.auto_managed || v.pending_reboot || !v.orphan_pagefiles.is_empty()
    }).unwrap_or(false);
    if inp.pagefile_bytes >= 4 * GB || vm_needs_panel {
        let vm_auto = inp.vm_info.map(|v| v.auto_managed).unwrap_or(true);
        let vm_pending = inp.vm_info.map(|v| v.pending_reboot).unwrap_or(false);
        let vm_os_lock = inp.vm_info.map(|v| v.pagefile_on_os_volume).unwrap_or(false);
        let active_non_c_drives: Vec<String> = inp
            .vm_info
            .map(|v| {
                let mut ds: Vec<String> = v
                    .active_entries
                    .iter()
                    .filter_map(|p| {
                        if p.len() >= 2 && p.as_bytes()[1] == b':' {
                            let d = p[..2].to_ascii_uppercase();
                            if d != "C:" { Some(d) } else { None }
                        } else {
                            None
                        }
                    })
                    .collect();
                ds.sort();
                ds.dedup();
                ds
            })
            .unwrap_or_default();
        let (title, steps) = if inp.pagefile_bytes < 4 * GB && !vm_auto {
            (
                if vm_pending {
                    "虚拟内存新配置已保存，重启电脑后生效".into()
                } else {
                    "当前虚拟内存已手动调整（可随时切换方案或恢复默认）".into()
                },
                vec![
                    "如需切换分担盘或切回 Windows 自动管理，直接点选上方对应方案并重启即可".into(),
                    "也可点击下方按钮打开系统「性能选项 → 高级 → 虚拟内存」复核当前分区设置".into(),
                ],
            )
        } else if !inp.best_alt_drive.is_empty() && inp.best_alt_free_gb >= 25.0 {
            (
                if vm_pending {
                    "虚拟内存新配置已保存，重启电脑后即可释放 C 盘".into()
                } else {
                    format!("将虚拟内存改由 {} 盘分担（C 盘立省空间）", inp.best_alt_drive)
                },
                vec![
                    "直接使用上方 Cleara「一键配置」最省心（自动写入注册表，避开 Windows 传统弹窗陷阱）".into(),
                    "若手动去系统窗口改：取消「自动管理」后，选完每个盘符都必须逐个点击右侧「设置(S)」按钮再点确定，否则 Windows 会静默丢弃修改！".into(),
                    "保存后务必点开始菜单「重启」（开启快速启动时点「关机」不会重置分页文件）".into(),
                ],
            )
        } else {
            (
                "了解虚拟内存分页文件占用（建议保持系统管理）".into(),
                vec![
                    "点击下方按钮可查看「性能选项 → 高级 → 虚拟内存 → 更改」".into(),
                    "虚拟内存会在多开软件/大项目吃紧内存时自动膨胀，重启后通常会回落；为避免应用闪退与提交峰值不足，不建议直接关闭分页文件".into(),
                ],
            )
        };
        let why = if vm_pending {
            if inp.pagefile_bytes == 0 && !active_non_c_drives.is_empty() {
                format!(
                    "当前生效：{} 盘（C 盘 0 B）；新方案已写入注册表，请点开始菜单「重启」（勿选关机）立即生效。",
                    active_non_c_drives.join(" / ")
                )
            } else {
                format!(
                    "当前 C:\\pagefile.sys 占 {}，新方案已写入注册表，请点击开始菜单「重启」（勿选关机）立即生效。",
                    fmt_size(inp.pagefile_bytes)
                )
            }
        } else if inp.pagefile_bytes == 0 && !vm_auto && !active_non_c_drives.is_empty() {
            format!(
                "虚拟内存已迁离 C 盘，当前由 {} 盘承载（C:\\pagefile.sys 占 0 B）；可随时在下方切换分担盘或恢复系统自动管理。",
                active_non_c_drives.join(" / ")
            )
        } else if inp.pagefile_bytes < 4 * GB && !vm_auto {
            format!(
                "当前 C:\\pagefile.sys 仅占 {}，处于自定义方案；可随时在下方切换模式或恢复系统自动管理。",
                fmt_size(inp.pagefile_bytes)
            )
        } else {
            let extra = if vm_auto && vm_os_lock {
                "检测到当前仍处于「系统自动管理」且开启了系统盘强制保底策略，这是手动在系统窗口修改容易回弹的常见原因。"
            } else if vm_auto {
                "检测到当前仍处于「系统自动管理」，高负载撑大后通常不会自动缩回。"
            } else {
                "调整前请确认分担盘剩余空间充足。"
            };
            format!(
                "当前 C:\\pagefile.sys 占用了 {}。{}",
                fmt_size(inp.pagefile_bytes),
                extra
            )
        };
        let estimate_text = if inp.pagefile_bytes == 0 && !active_non_c_drives.is_empty() {
            format!("C 盘 0 B · 当前由 {} 盘承载", active_non_c_drives.join(" / "))
        } else {
            format!("当前占 {}（视负载与内存而定）", fmt_size(inp.pagefile_bytes))
        };
        actions.push(DiagnoseAction {
            id: "act_pagefile".into(),
            title,
            priority_label: if inp.pagefile_bytes >= 12 * GB {
                "立省大头"
            } else if inp.pagefile_bytes < 4 * GB {
                "状态管理"
            } else {
                "按需评估"
            }
            .into(),
            priority: if inp.pagefile_bytes >= 12 * GB {
                "high"
            } else if inp.pagefile_bytes < 4 * GB {
                "low"
            } else {
                "medium"
            }
            .into(),
            estimate_text,
            estimate_bytes: inp.pagefile_bytes.saturating_sub(2 * GB),
            why,
            steps,
            action_kind: "virtual_memory".into(),
            action_label: "打开系统虚拟内存窗口".into(),
            action_target: "virtual_memory".into(),
            command: String::new(),
            command_hint: String::new(),
        });
    }

    if inp.hiberfil_bytes >= GB {
        actions.push(DiagnoseAction {
            id: "act_hiberfil".into(),
            title: "如平时不用「休眠」，可关闭休眠文件".into(),
            priority_label: "立省空间".into(),
            priority: if inp.hiberfil_bytes >= 6 * GB { "high" } else { "medium" }.into(),
            estimate_text: format!("可立即释放 {}", fmt_size(inp.hiberfil_bytes)),
            estimate_bytes: inp.hiberfil_bytes,
            why: format!(
                "C:\\hiberfil.sys 占用 {}，仅用于「休眠」和快速启动（不影响普通的「睡眠」待机）。",
                fmt_size(inp.hiberfil_bytes)
            ),
            steps: vec![
                "台式机或习惯直接关机/睡眠的电脑可放心关闭；笔记本经常合盖长时间离电请保留".into(),
                "右键开始菜单打开「终端（管理员）」，粘贴下方命令回车即可生效".into(),
            ],
            action_kind: "none".into(),
            action_label: String::new(),
            action_target: String::new(),
            command: "powercfg /h off".into(),
            command_hint: "如需随时恢复，执行 powercfg /h on 即可".into(),
        });
    }

    let upgrade_bytes = inp
        .win_old_bytes
        .saturating_add(inp.win_update_dl_bytes)
        .saturating_add(inp.dup_driver_bytes);
    if upgrade_bytes >= 500 * 1024 * 1024 || inp.winsxs_bytes >= 8 * GB {
        let est = if upgrade_bytes >= 500 * 1024 * 1024 {
            upgrade_bytes
        } else {
            2 * GB
        };
        let why = if inp.dup_driver_bytes >= 500 * 1024 * 1024 {
            format!(
                "检测到 {} 组历史重复硬件驱动包（如旧版显卡/主板驱动），仅旧驱动预计就可回收 {}；切勿手动删 DriverStore，用系统官方「磁盘清理」可一键安全回收。",
                inp.dup_driver_groups,
                fmt_size(inp.dup_driver_bytes)
            )
        } else if inp.win_old_bytes >= 500 * 1024 * 1024 {
            format!(
                "检测到旧版 Windows 备份 / 更新缓存共约 {}，确认当前系统正常后可用系统自带工具安全移除。",
                fmt_size(upgrade_bytes)
            )
        } else {
            "Windows 长期累积的系统更新旧副本与历史驱动包不会随普通缓存清理消失，建议定期用官方工具回收。".into()
        };
        actions.push(DiagnoseAction {
            id: "act_win_update".into(),
            title: "用系统自带工具清理旧更新与旧驱动".into(),
            priority_label: if upgrade_bytes >= 3 * GB { "最划算" } else { "推荐" }.into(),
            priority: if upgrade_bytes >= 3 * GB { "high" } else { "medium" }.into(),
            estimate_text: if upgrade_bytes >= 500 * 1024 * 1024 {
                format!("预计可省 {}", fmt_size(upgrade_bytes))
            } else {
                "通常可省 1～5 GB".into()
            },
            estimate_bytes: est,
            why,
            steps: vec![
                "点击下方按钮启动 Windows 磁盘清理，点击弹窗左下角「清理系统文件」".into(),
                "勾选「以前的 Windows 安装」「Windows 更新清理」「设备驱动程序包」后确定".into(),
            ],
            action_kind: "cleanmgr".into(),
            action_label: "打开系统磁盘清理".into(),
            action_target: "cleanmgr".into(),
            command: if inp.winsxs_bytes >= 8 * GB {
                "Dism /Online /Cleanup-Image /StartComponentCleanup".into()
            } else {
                String::new()
            },
            command_hint: if inp.winsxs_bytes >= 8 * GB {
                "进阶可选：在「终端（管理员）」执行该官方命令回收旧补丁副本（约需几分钟）".into()
            } else {
                String::new()
            },
        });
    }

    if let Some(sb) = inp.shadow_bytes {
        if sb >= 4 * GB {
            actions.push(DiagnoseAction {
                id: "act_shadow".into(),
                title: "检查并按需收紧系统还原点占用上限".into(),
                priority_label: "推荐".into(),
                priority: "medium".into(),
                estimate_text: format!("当前已占 {}（视设定上限而定）", fmt_size(sb)),
                estimate_bytes: 0,
                why: format!(
                    "C 盘卷影存储当前占用 {}，系统更新或驱动安装会自动创建还原点。注意：删除历史还原点不可逆。",
                    fmt_size(sb)
                ),
                steps: vec![
                    "点击下方按钮打开「系统保护」，选中 C 盘后点击「配置」".into(),
                    "可按需下调「最大使用量」并应用（确认系统运行稳定后再考虑删除较早的还原点，此操作不可撤销）".into(),
                ],
                action_kind: "system_protection".into(),
                action_label: "打开系统保护设置".into(),
                action_target: "system_protection".into(),
                command: String::new(),
                command_hint: String::new(),
            });
        }
    }

    if let Some(top_chat) = inp.chat_top {
        if inp.chat_total >= 3 * GB {
            let target_hint = if !inp.best_alt_drive.is_empty() {
                format!("改到 {} 盘", inp.best_alt_drive)
            } else {
                "定期清理过期缓存".into()
            };
            actions.push(DiagnoseAction {
                id: "act_chat_browser".into(),
                title: format!("瘦身聊天软件与浏览器离线数据（首推「{}」）", top_chat.name),
                priority_label: "防继续变满".into(),
                priority: "medium".into(),
                estimate_text: format!("该类共占 {}", fmt_size(inp.chat_total)),
                estimate_bytes: inp.chat_total / 3,
                why: format!(
                    "其中「{}」已占 {}。常规清理为了保护你的聊天记录和登录状态，不会贸然删除这些离线文件。",
                    top_chat.name, top_chat.size_text
                ),
                steps: vec![
                    format!("微信 / QQ / 剪映等请在软件自身「设置」中把文件与缓存目录{}", target_hint),
                    "浏览器常规缓存与微信更新包可直接用左侧「一键清理」安全删掉".into(),
                ],
                action_kind: "open_path".into(),
                action_label: "打开最大目录".into(),
                action_target: top_chat.path.clone(),
                command: String::new(),
                command_hint: String::new(),
            });
        }
    }

    if inp.user_total >= 3 * GB && !inp.user_grow_top.is_empty() {
        let names: Vec<String> = inp
            .user_grow_top
            .iter()
            .take(3)
            .map(|e| format!("{}（{}）", e.name, e.size_text))
            .collect();
        let paths: Vec<String> = inp
            .user_grow_top
            .iter()
            .take(4)
            .map(|e| format!("{} [{}]", e.path, e.size_text))
            .collect();
        actions.push(DiagnoseAction {
            id: "act_user_hidden".into(),
            title: "排查持续涨大的应用与隐藏数据目录".into(),
            priority_label: "慢涨元凶".into(),
            priority: "medium".into(),
            estimate_text: format!("该类共占 {}", fmt_size(inp.user_total)),
            estimate_bytes: inp.user_total / 4,
            why: format!(
                "占比靠前：{}。这类目录会随日常使用不断沉淀旧日志、离线缓存和历史版本，是 C 盘越用越小的常见原因。",
                names.join("、")
            ),
            steps: vec![
                "切到「谁在悄悄涨」或「空间去哪了 → 隐藏目录与应用数据」查看具体目录".into(),
                "点下方按钮让右侧只读 AI 逐层查看子目录，再把确认安全的缓存加入左侧「AI 推荐」".into(),
            ],
            action_kind: "ask_ai".into(),
            action_label: "让 AI 深度排查".into(),
            action_target: format!(
                "请帮我快速检查这几个 C 盘大目录，用大白话精简告诉我哪些放心删、哪些建议删、哪些别碰，能删的直接放到左侧「AI 推荐」：{}",
                paths.join("；")
            ),
            command: String::new(),
            command_hint: String::new(),
        });
    }

    if inp.apps_total >= 8 * GB {
        actions.push(DiagnoseAction {
            id: "act_uninstall_apps".into(),
            title: "卸载不常用的大型软件释放 C 盘".into(),
            priority_label: "按需".into(),
            priority: "low".into(),
            estimate_text: format!("软件目录共 {}", fmt_size(inp.apps_total)),
            estimate_bytes: inp.apps_total / 5,
            why: "大型软件与游戏长期留在 C 盘会持续占用剩余空间，通过官方卸载入口可干净释放。".into(),
            steps: vec![
                "前往左侧「软件卸载」，按体积排序卸载不再使用的软件或游戏".into(),
            ],
            action_kind: "nav".into(),
            action_label: "去软件卸载".into(),
            action_target: "apps".into(),
            command: String::new(),
            command_hint: String::new(),
        });
    }

    if let Some(dl) = inp.downloads_entry {
        if dl.bytes >= 1500 * 1024 * 1024 {
            actions.push(DiagnoseAction {
                id: "act_downloads".into(),
                title: "清理「下载」目录里堆积的大文件".into(),
                priority_label: "按需".into(),
                priority: "low".into(),
                estimate_text: format!("当前占 {}", dl.size_text),
                estimate_bytes: dl.bytes / 2,
                why: "装完软件留下的安装包、压缩包与视频常年躺在下载文件夹，通常可以直接删掉或归档到其他盘。".into(),
                steps: vec![
                    "打开「下载」文件夹按大小排序，删掉已用完的安装包与重复压缩包".into(),
                ],
                action_kind: "open_path".into(),
                action_label: "打开下载文件夹".into(),
                action_target: dl.path.clone(),
                command: String::new(),
                command_hint: String::new(),
            });
        }
    }

    // 兜底：始终附带一条「开启一键清理 / 存储感知」预防建议
    actions.push(DiagnoseAction {
        id: "act_quick_clean".into(),
        title: "先跑一次「一键清理」并按需开启存储感知".into(),
        priority_label: "日常维护".into(),
        priority: "low".into(),
        estimate_text: "清临时缓存".into(),
        estimate_bytes: 0,
        why: "常规临时文件、浏览器缓存、微信更新包和显卡着色器缓存都可以放心一键清除，保持每周清一次能明显减缓 C 盘变满。".into(),
        steps: vec![
            "点击「去一键清理」执行常规扫描与安全清理".into(),
        ],
        action_kind: "nav".into(),
        action_label: "去一键清理".into(),
        action_target: "sys".into(),
        command: String::new(),
        command_hint: String::new(),
    });

    actions
}

pub fn run_c_diagnose(emit: &(dyn Fn(ScanProgress) + Sync)) -> Result<DiskDiagnoseResult, String> {
    let t0 = Instant::now();
    let now = now_secs();
    let elevated = win::is_elevated();
    let (_, total_bytes, free_bytes) =
        win::disk_space_bytes("C").ok_or_else(|| "无法读取 C 盘容量信息".to_string())?;
    let used_bytes = total_bytes.saturating_sub(free_bytes);
    let disks = win::disks();
    let (best_alt_drive, best_alt_free_gb) = pick_best_alt_drive(&disks);

    emit(ScanProgress {
        done: 0,
        total: 100,
        name: "正在读取系统保留文件与目录列表…".into(),
    });

    let root_special = read_root_special_files(Path::new(r"C:\"));
    let pagefile_bytes = root_special.get("pagefile.sys").copied().unwrap_or(0);
    let hiberfil_bytes = root_special.get("hiberfil.sys").copied().unwrap_or(0);
    let swapfile_bytes = root_special.get("swapfile.sys").copied().unwrap_or(0);
    let vm_info = get_virtual_memory_info();
    let sys_root_p = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()));
    let (dup_driver_bytes, dup_driver_groups) = scan_duplicate_driver_store(&sys_root_p);

    let shadow_bytes = query_shadow_storage_c();
    let shadow_readable = shadow_bytes.is_some();

    let tasks = build_scan_tasks();
    let total_tasks = tasks.len().max(1);
    let cursor = AtomicUsize::new(0);
    let finished = AtomicUsize::new(0);
    let any_truncated = AtomicBool::new(false);
    let outcomes: Mutex<Vec<TaskOutcome>> = Mutex::new(Vec::with_capacity(tasks.len()));
    let global_budget = Duration::from_secs(14);

    let workers = WORKER_THREADS.min(total_tasks);
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                if t0.elapsed() > global_budget {
                    any_truncated.store(true, Ordering::Relaxed);
                    break;
                }
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= tasks.len() {
                    break;
                }
                let task = &tasks[idx];
                let st = walk_dir_stats(
                    &task.path,
                    &task.excluded,
                    now,
                    t0,
                    global_budget,
                    Duration::from_millis(task.per_task_budget_ms),
                );
                if st.truncated {
                    any_truncated.store(true, Ordering::Relaxed);
                }
                let extra = if st.bytes >= 300 * 1024 * 1024 && !task.detail_children.is_empty() {
                    summarize_detail_children(&task.path, &task.detail_children, now, t0, global_budget)
                } else {
                    String::new()
                };
                let note = if extra.is_empty() {
                    task.note.clone()
                } else {
                    format!("{}{}", extra, task.note)
                };
                if st.bytes > 0 {
                    outcomes.lock().unwrap_or_else(|e| e.into_inner()).push(TaskOutcome {
                        entry: DiagnoseEntry {
                            name: task.name.clone(),
                            path: task.path.to_string_lossy().to_string(),
                            bytes: st.bytes,
                            size_text: fmt_size(st.bytes),
                            recent_7d_bytes: st.recent_7d,
                            recent_30d_bytes: st.recent_30d,
                            delta_bytes: None,
                            tag: task.tag.clone(),
                            note,
                            can_open: true,
                            locked: false,
                            hardlink_note: task.hardlink_note,
                            group_id: task.group_id.into(),
                        },
                        exclude_from_recent: task.exclude_from_recent,
                        counts_toward_bar: !task.hardlink_note,
                        truncated: st.truncated,
                    });
                }
                let done_n = finished.fetch_add(1, Ordering::Relaxed) + 1;
                if done_n == tasks.len() || done_n % 4 == 0 {
                    emit(ScanProgress {
                        done: done_n,
                        total: total_tasks,
                        name: task.name.clone(),
                    });
                }
            });
        }
    });

    let mut all_outcomes = outcomes.into_inner().unwrap_or_else(|e| e.into_inner());

    // 追加虚拟内存 / 休眠文件（根目录被内核占用，由枚举缓存精确读出）
    for (fname, label, bytes, note) in [
        (
            "pagefile.sys",
            "虚拟内存文件（pagefile.sys）",
            pagefile_bytes,
            "物理内存不足时 Windows 会把暂存数据写入这里，随负载自动膨胀，重启或迁移到其他盘后即可回收",
        ),
        (
            "hiberfil.sys",
            "休眠与快速启动文件（hiberfil.sys）",
            hiberfil_bytes,
            "用于保存内存快照以支持「休眠」与快速启动；平时不用休眠时可通过官方 powercfg 命令关闭",
        ),
        (
            "swapfile.sys",
            "现代应用交换文件（swapfile.sys）",
            swapfile_bytes,
            "系统管理的小体积内存交换文件，通常只有几百 MB，随虚拟内存设置调整",
        ),
    ] {
        if bytes > 0 {
            all_outcomes.push(TaskOutcome {
                entry: DiagnoseEntry {
                    name: label.into(),
                    path: format!(r"C:\{}", fname),
                    bytes,
                    size_text: fmt_size(bytes),
                    recent_7d_bytes: 0,
                    recent_30d_bytes: 0,
                    delta_bytes: None,
                    tag: "动态伸缩".into(),
                    note: note.into(),
                    can_open: false,
                    locked: true,
                    hardlink_note: false,
                    group_id: "mem".into(),
                },
                exclude_from_recent: true,
                counts_toward_bar: true,
                truncated: false,
            });
        }
    }

    // 追加系统还原点 / 卷影副本
    if let Some(sb) = shadow_bytes {
        if sb > 0 {
            all_outcomes.push(TaskOutcome {
                entry: DiagnoseEntry {
                    name: "系统还原点与卷影副本".into(),
                    path: r"C:\System Volume Information".into(),
                    bytes: sb,
                    size_text: fmt_size(sb),
                    recent_7d_bytes: 0,
                    recent_30d_bytes: 0,
                    delta_bytes: None,
                    tag: "系统保护".into(),
                    note: "装驱动或系统更新前自动创建的还原快照，请在 Windows「系统保护」里调整上限或清理".into(),
                    can_open: false,
                    locked: true,
                    hardlink_note: false,
                    group_id: "sys_grow".into(),
                },
                exclude_from_recent: true,
                counts_toward_bar: true,
                truncated: false,
            });
        }
    } else {
        all_outcomes.push(TaskOutcome {
            entry: DiagnoseEntry {
                name: "系统还原点与卷影副本".into(),
                path: r"C:\System Volume Information".into(),
                bytes: 0,
                size_text: "需管理员查看".into(),
                recent_7d_bytes: 0,
                recent_30d_bytes: 0,
                delta_bytes: None,
                tag: "受权限保护".into(),
                note: if elevated {
                    "当前未能读取该卷的卷影存储统计，你仍可点击「系统保护」设置查看还原点占用"
                } else {
                    "以管理员身份运行 Cleara 后可自动读取还原点真实占用"
                }
                .into(),
                can_open: false,
                locked: true,
                hardlink_note: false,
                group_id: "sys_grow".into(),
            },
            exclude_from_recent: true,
            counts_toward_bar: false,
            truncated: false,
        });
    }

    let group_defs: &[(&str, &str, &str)] = &[
        ("mem", "虚拟内存与休眠", "系统按内存需求动态预留的大文件，迁移或关闭休眠通常立省最多空间"),
        ("chat_browser", "社交软件与浏览器", "微信、QQ、剪映及浏览器的离线缓存与媒体文件，默认不随垃圾清理误删"),
        ("user_app", "隐藏目录与应用数据", "用户根目录隐藏文件夹与各类软件沉淀的缓存、历史记录，最容易越用越大"),
        ("sys_grow", "系统更新、驱动与还原点", "Windows 历史更新、驱动备份与系统保护快照，请通过系统自带工具安全瘦身"),
        ("apps", "已安装软件目录", "Program Files 等目录中的软件本体，建议前往「软件卸载」统一处理"),
        ("personal", "个人文件库", "下载、桌面、文档、视频与图片（已剔除上方单独列出的聊天目录）"),
    ];

    let mut group_totals: HashMap<String, u64> = HashMap::new();
    let mut group_recent_30d: HashMap<String, u64> = HashMap::new();
    let mut group_items: HashMap<String, Vec<DiagnoseEntry>> = HashMap::new();
    let mut all_entries_for_snap: Vec<DiagnoseEntry> = Vec::new();
    let mut recent_growers: Vec<DiagnoseEntry> = Vec::new();

    let mut win_old_bytes = 0u64;
    let mut win_update_dl_bytes = 0u64;
    let mut winsxs_bytes = 0u64;
    let mut downloads_entry: Option<DiagnoseEntry> = None;

    for o in all_outcomes {
        let low_p = o.entry.path.to_ascii_lowercase();
        if low_p == r"c:\windows.old" || low_p == r"c:\$windows.~bt" || low_p == r"c:\$windows.~ws" {
            win_old_bytes = win_old_bytes.saturating_add(o.entry.bytes);
        } else if low_p.ends_with(r"\softwaredistribution\download") {
            win_update_dl_bytes = win_update_dl_bytes.saturating_add(o.entry.bytes);
        } else if low_p.ends_with(r"\windows\winsxs") {
            winsxs_bytes = o.entry.bytes;
        }
        if o.entry.name.starts_with("下载（") {
            downloads_entry = Some(o.entry.clone());
        }

        if o.counts_toward_bar {
            *group_totals.entry(o.entry.group_id.clone()).or_insert(0) += o.entry.bytes;
        }
        if !o.exclude_from_recent {
            *group_recent_30d.entry(o.entry.group_id.clone()).or_insert(0) += o.entry.recent_30d_bytes;
            if o.entry.recent_30d_bytes >= MIN_RECENT_GROWER_BYTES {
                recent_growers.push(o.entry.clone());
            }
        }
        if !o.truncated && !o.entry.hardlink_note && !o.entry.locked && o.entry.bytes >= MIN_ENTRY_BYTES {
            all_entries_for_snap.push(o.entry.clone());
        }
        if o.entry.bytes >= MIN_ENTRY_BYTES || o.entry.locked {
            group_items.entry(o.entry.group_id.clone()).or_default().push(o.entry);
        }
        if o.truncated {
            any_truncated.store(true, Ordering::Relaxed);
        }
    }

    // 写入并读取历史轻量快照，计算与上次 / 最早的真实净变化
    all_entries_for_snap.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let snap_dirs: Vec<SnapshotDirRecord> = all_entries_for_snap
        .iter()
        .take(400)
        .map(|e| SnapshotDirRecord {
            path: e.path.clone(),
            name: e.name.clone(),
            group_id: e.group_id.clone(),
            bytes: e.bytes,
        })
        .collect();
    let cur_snap = DiskSnapshot {
        scanned_at: now,
        used_bytes,
        free_bytes,
        groups: group_totals.clone(),
        dirs: snap_dirs,
    };
    let (prior_snaps, snapshot_count) = record_snapshot(&snapshots_path(), cur_snap);

    let prev_snap = prior_snaps
        .iter()
        .rev()
        .find(|s| {
            now.saturating_sub(s.scanned_at) >= DEDUP_WINDOW_SECS
                || used_bytes.abs_diff(s.used_bytes) >= DEDUP_DELTA_BYTES
        })
        .or_else(|| prior_snaps.last());
    let first_snap = prior_snaps.first().filter(|f| {
        prev_snap
            .map(|p| p.scanned_at != f.scanned_at)
            .unwrap_or(false)
    });

    let vs_prev = prev_snap.map(|b| build_diff_summary(b, now, used_bytes, &all_entries_for_snap));
    let vs_first = first_snap.map(|b| build_diff_summary(b, now, used_bytes, &all_entries_for_snap));
    let prev_dir_map: HashMap<String, u64> = prev_snap
        .map(|s| {
            s.dirs
                .iter()
                .map(|d| (d.path.to_ascii_lowercase(), d.bytes))
                .collect()
        })
        .unwrap_or_default();

    let mut groups: Vec<DiagnoseGroup> = Vec::new();
    let mut accounted_bytes = 0u64;
    for (id, name, summary) in group_defs {
        let bytes = group_totals.get(*id).copied().unwrap_or(0);
        let mut items = group_items.remove(*id).unwrap_or_default();
        if prev_snap.is_some() {
            for it in &mut items {
                if !it.hardlink_note && !it.locked {
                    if let Some(&old_b) = prev_dir_map.get(&it.path.to_ascii_lowercase()) {
                        let d = it.bytes as i128 - old_b as i128;
                        if d.abs() >= 10 * 1024 * 1024 {
                            it.delta_bytes = Some(d.clamp(i64::MIN as i128, i64::MAX as i128) as i64);
                        }
                    }
                }
            }
        }
        items.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        items.truncate(18);
        if bytes == 0 && items.is_empty() {
            continue;
        }
        accounted_bytes = accounted_bytes.saturating_add(bytes);
        let g_delta = prev_snap.and_then(|ps| {
            let old_b = ps.groups.get(*id).copied()?;
            let d = bytes as i128 - old_b as i128;
            if d.abs() >= 10 * 1024 * 1024 {
                Some(d.clamp(i64::MIN as i128, i64::MAX as i128) as i64)
            } else {
                None
            }
        });
        groups.push(DiagnoseGroup {
            id: (*id).into(),
            name: (*name).into(),
            summary: (*summary).into(),
            bytes,
            size_text: fmt_size(bytes),
            share: if total_bytes > 0 {
                bytes as f64 / total_bytes as f64
            } else {
                0.0
            },
            recent_30d_bytes: group_recent_30d.get(*id).copied().unwrap_or(0),
            delta_bytes: g_delta,
            items,
        });
    }
    groups.sort_by(|a, b| b.bytes.cmp(&a.bytes));

    recent_growers.sort_by(|a, b| b.recent_30d_bytes.cmp(&a.recent_30d_bytes));
    recent_growers.truncate(12);

    let other_bytes = used_bytes.saturating_sub(accounted_bytes);
    let truncated = any_truncated.load(Ordering::Relaxed);

    let mut caveats = Vec::new();
    if winsxs_bytes > 0 {
        caveats.push(format!(
            "Windows 系统组件库（约 {}）含大量系统共享文件，为避免重复夸大，未直接叠加进顶部占比条。",
            fmt_size(winsxs_bytes)
        ));
    }
    if !shadow_readable {
        caveats.push(
            if elevated {
                "未能读取卷影存储数据，系统还原点占用已归入「其他系统文件」。"
            } else {
                "当前为普通权限，系统还原点等受保护目录未计入明细，已包含在「其他系统文件」中。"
            }
            .into(),
        );
    }
    if truncated {
        caveats.push("为保证扫描迅速，极少数文件数特别庞大的目录已快速抽样截止；其余部分已归入「其他系统文件」。".into());
    }
    caveats.push("OneDrive 等仅在云端的占位文件已自动排除，不虚增 C 盘占用。".into());

    let chat_group = groups.iter().find(|g| g.id == "chat_browser");
    let user_group = groups.iter().find(|g| g.id == "user_app");
    let apps_group = groups.iter().find(|g| g.id == "apps");
    let user_grow_top: Vec<&DiagnoseEntry> = user_group
        .map(|g| g.items.iter().take(4).collect())
        .unwrap_or_default();

    let actions = build_actions(&ActionInputs {
        pagefile_bytes,
        hiberfil_bytes,
        shadow_bytes,
        win_old_bytes,
        win_update_dl_bytes,
        winsxs_bytes,
        dup_driver_bytes,
        dup_driver_groups,
        vm_info: Some(&vm_info),
        best_alt_drive: &best_alt_drive,
        best_alt_free_gb,
        chat_top: chat_group.and_then(|g| g.items.first()),
        chat_total: chat_group.map(|g| g.bytes).unwrap_or(0),
        user_grow_top: &user_grow_top,
        user_total: user_group.map(|g| g.bytes).unwrap_or(0),
        apps_total: apps_group.map(|g| g.bytes).unwrap_or(0),
        downloads_entry: downloads_entry.as_ref(),
    });

    Ok(DiskDiagnoseResult {
        drive: "C:".into(),
        scanned_at: now,
        elapsed_ms: t0.elapsed().as_millis().min(u64::MAX as u128) as u64,
        elevated,
        truncated,
        total_bytes,
        used_bytes,
        free_bytes,
        accounted_bytes,
        other_bytes,
        pagefile_bytes,
        hiberfil_bytes,
        best_alt_drive,
        best_alt_free_gb,
        snapshot_count,
        shadow_readable,
        virtual_memory: Some(vm_info),
        duplicate_driver_bytes: dup_driver_bytes,
        duplicate_driver_groups: dup_driver_groups,
        caveats,
        groups,
        recent_growers,
        vs_prev,
        vs_first,
        actions,
    })
}

/// 轻量静默周快照：仅当用户主动打开主界面且距离上一份 C 盘基准快照已满 7 天（或尚无快照）时，
/// 在后台以极短预算（<= 6 秒、跳过耗时系统组件统计）补录一份基准快照，供「谁在悄悄涨」直接做周/月净对比。
pub fn maybe_capture_weekly_snapshot() -> Result<bool, String> {
    let now = now_secs();
    let snap_path = snapshots_path();
    {
        let _g = SNAPSHOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(history) = load_snapshots(&snap_path) {
            if !needs_weekly_snapshot(&history, now) {
                return Ok(false);
            }
        }
    }
    if WEEKLY_SNAP_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok(false);
    }
    struct WeeklyGuard;
    impl Drop for WeeklyGuard {
        fn drop(&mut self) {
            WEEKLY_SNAP_RUNNING.store(false, Ordering::Release);
        }
    }
    let _guard = WeeklyGuard;

    let (_, total_bytes, free_bytes) =
        win::disk_space_bytes("C").ok_or_else(|| "无法读取 C 盘容量信息".to_string())?;
    let used_bytes = total_bytes.saturating_sub(free_bytes);

    let t0 = Instant::now();
    let global_budget = Duration::from_secs(6);
    let tasks: Vec<ScanTask> = build_scan_tasks()
        .into_iter()
        .filter(|t| !t.hardlink_note)
        .collect();
    let cursor = AtomicUsize::new(0);
    let entries: Mutex<Vec<DiagnoseEntry>> = Mutex::new(Vec::with_capacity(tasks.len()));
    let workers = 4usize.min(tasks.len().max(1));

    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                if t0.elapsed() > global_budget {
                    break;
                }
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= tasks.len() {
                    break;
                }
                let task = &tasks[idx];
                let st = walk_dir_stats(
                    &task.path,
                    &task.excluded,
                    now,
                    t0,
                    global_budget,
                    Duration::from_millis(task.per_task_budget_ms.min(600)),
                );
                if !st.truncated && st.bytes >= MIN_ENTRY_BYTES {
                    entries.lock().unwrap_or_else(|e| e.into_inner()).push(DiagnoseEntry {
                        name: task.name.clone(),
                        path: task.path.to_string_lossy().to_string(),
                        bytes: st.bytes,
                        size_text: fmt_size(st.bytes),
                        recent_7d_bytes: st.recent_7d,
                        recent_30d_bytes: st.recent_30d,
                        delta_bytes: None,
                        tag: task.tag.clone(),
                        note: String::new(),
                        can_open: true,
                        locked: false,
                        hardlink_note: false,
                        group_id: task.group_id.into(),
                    });
                }
            });
        }
    });

    let mut collected = entries.into_inner().unwrap_or_else(|e| e.into_inner());
    let mut group_totals: HashMap<String, u64> = HashMap::new();
    for e in &collected {
        *group_totals.entry(e.group_id.clone()).or_insert(0) += e.bytes;
    }
    collected.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let snap_dirs: Vec<SnapshotDirRecord> = collected
        .into_iter()
        .take(400)
        .map(|e| SnapshotDirRecord {
            path: e.path,
            name: e.name,
            group_id: e.group_id,
            bytes: e.bytes,
        })
        .collect();
    let cur_snap = DiskSnapshot {
        scanned_at: now,
        used_bytes,
        free_bytes,
        groups: group_totals,
        dirs: snap_dirs,
    };
    let (_, count) = record_snapshot(&snap_path, cur_snap);
    crate::logger::info(&format!(
        "weekly C: snapshot captured silently in {}ms (total snapshots={count})",
        t0.elapsed().as_millis()
    ));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weekly_snapshot_gate_respects_7_day_interval() {
        assert!(needs_weekly_snapshot(&[], 1_000_000));
        let recent = DiskSnapshot {
            scanned_at: 1_000_000 - 3 * 86_400,
            used_bytes: 100,
            free_bytes: 100,
            groups: HashMap::new(),
            dirs: vec![],
        };
        assert!(!needs_weekly_snapshot(&[recent], 1_000_000));
        let old = DiskSnapshot {
            scanned_at: 1_000_000 - 8 * 86_400,
            used_bytes: 100,
            free_bytes: 100,
            groups: HashMap::new(),
            dirs: vec![],
        };
        assert!(needs_weekly_snapshot(&[old], 1_000_000));
    }

    #[test]
    fn vssadmin_parser_reads_english_and_chinese_units() {
        let en = "\
Shadow Copy Storage association
   For volume: (C:)\\\\?\\Volume{abc}\\
   Used Shadow Copy Storage space: 4.50 GB (1%)
   Allocated Shadow Copy Storage space: 5.00 GB (2%)
";
        assert_eq!(parse_vss_used_bytes(en), Some(4_831_838_208));

        let zh = "\
卷影复制存储关联
   对于卷: (C:)\\\\?\\Volume{abc}\\
   已用卷影复制存储空间: 512 MB (0%)
";
        assert_eq!(parse_vss_used_bytes(zh), Some(512 * 1024 * 1024));
        assert_eq!(parse_vss_used_bytes("找不到符合查询的项目。"), Some(0));
    }

    #[test]
    fn excluded_prefix_prevents_double_counting() {
        let base = std::env::temp_dir().join(format!("cleaner_diag_test_{}", crate::util::random_token_hex()));
        let kept = base.join("kept");
        let skip = base.join("skip_child");
        std::fs::create_dir_all(&kept).unwrap();
        std::fs::create_dir_all(&skip).unwrap();
        std::fs::write(kept.join("a.bin"), vec![1u8; 4096]).unwrap();
        std::fs::write(skip.join("b.bin"), vec![2u8; 8192]).unwrap();

        let excluded = vec![norm_key(&skip)];
        let st = walk_dir_stats(
            &base,
            &excluded,
            now_secs(),
            Instant::now(),
            Duration::from_secs(5),
            Duration::from_secs(5),
        );
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(st.bytes, 4096);
        assert_eq!(st.recent_7d, 4096);
    }

    #[test]
    fn snapshot_diff_merges_recent_duplicate_and_computes_deltas() {
        let base = std::env::temp_dir().join(format!("cleaner_snap_test_{}", crate::util::random_token_hex()));
        std::fs::create_dir_all(&base).unwrap();
        let file = base.join("snaps.json");
        let gb = 1024 * 1024 * 1024u64;

        let s1 = DiskSnapshot {
            scanned_at: 1_000,
            used_bytes: 150 * gb,
            free_bytes: 100 * gb,
            groups: HashMap::from([("user_app".into(), 10 * gb)]),
            dirs: vec![SnapshotDirRecord {
                path: r"C:\Users\Demo\.cache".into(),
                name: ".cache".into(),
                group_id: "user_app".into(),
                bytes: 2 * gb,
            }],
        };
        let (prior1, cnt1) = record_snapshot(&file, s1.clone());
        assert!(prior1.is_empty());
        assert_eq!(cnt1, 1);

        // 2 分钟后几乎无变化 → 原位合并，不膨胀历史条数
        let mut s2 = s1.clone();
        s2.scanned_at = 1_120;
        let (_, cnt2) = record_snapshot(&file, s2);
        assert_eq!(cnt2, 1);

        // 2 小时后涨了 3 GB → 追加新快照并算出目录净增
        let cur_entries = vec![DiagnoseEntry {
            name: ".cache".into(),
            path: r"C:\Users\Demo\.cache".into(),
            bytes: 5 * gb,
            size_text: "5.00 GB".into(),
            recent_7d_bytes: 3 * gb,
            recent_30d_bytes: 3 * gb,
            delta_bytes: None,
            tag: "隐藏工具目录".into(),
            note: String::new(),
            can_open: true,
            locked: false,
            hardlink_note: false,
            group_id: "user_app".into(),
        }];
        let s3 = DiskSnapshot {
            scanned_at: 8_200,
            used_bytes: 153 * gb,
            free_bytes: 97 * gb,
            groups: HashMap::from([("user_app".into(), 13 * gb)]),
            dirs: vec![SnapshotDirRecord {
                path: r"C:\Users\Demo\.cache".into(),
                name: ".cache".into(),
                group_id: "user_app".into(),
                bytes: 5 * gb,
            }],
        };
        let (prior3, cnt3) = record_snapshot(&file, s3);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(cnt3, 2);
        let diff = build_diff_summary(prior3.last().unwrap(), 8_200, 153 * gb, &cur_entries);
        assert_eq!(diff.used_delta_bytes, (3 * gb) as i64);
        assert_eq!(diff.growers.len(), 1);
        assert_eq!(diff.growers[0].delta_bytes, Some((3 * gb) as i64));
    }

    #[test]
    fn recommendations_prioritize_large_pagefile_with_alt_drive() {
        let gb = 1024 * 1024 * 1024u64;
        let acts = build_actions(&ActionInputs {
            pagefile_bytes: 24 * gb,
            hiberfil_bytes: 8 * gb,
            shadow_bytes: Some(6 * gb),
            win_old_bytes: 0,
            win_update_dl_bytes: 0,
            winsxs_bytes: 10 * gb,
            dup_driver_bytes: 0,
            dup_driver_groups: 0,
            vm_info: None,
            best_alt_drive: "F:",
            best_alt_free_gb: 110.0,
            chat_top: None,
            chat_total: 0,
            user_grow_top: &[],
            user_total: 0,
            apps_total: 20 * gb,
            downloads_entry: None,
        });
        assert_eq!(acts[0].id, "act_pagefile");
        assert_eq!(acts[0].priority, "high");
        assert!(acts[0].title.contains("F:"));
        assert!(acts.iter().any(|a| a.id == "act_hiberfil" && a.command == "powercfg /h off"));
        assert!(acts.iter().any(|a| a.id == "act_shadow"));
        assert!(acts.iter().any(|a| a.id == "act_win_update"));
    }

    #[test]
    fn comma_decimal_size_token_and_capped_baseline_diff_behave_safely() {
        let b = parse_size_token("4,50 GB").unwrap();
        assert_eq!(b, (4.5 * 1024.0 * 1024.0 * 1024.0) as u64);

        // 构造满 80 条上限的历史快照，第 81 条未变动的 100 MB 目录绝不应被误报暴涨
        let mb = 1024 * 1024u64;
        let base_dirs: Vec<SnapshotDirRecord> = (0..80)
            .map(|i| SnapshotDirRecord {
                path: format!(r"C:\AppData\Dir{}", i),
                name: format!("Dir{}", i),
                group_id: "user_app".into(),
                bytes: (200 + i) * mb,
            })
            .collect();
        let baseline = DiskSnapshot {
            scanned_at: 100,
            used_bytes: 100 * 1024 * mb,
            free_bytes: 100 * 1024 * mb,
            groups: HashMap::new(),
            dirs: base_dirs,
        };
        let cur = vec![DiagnoseEntry {
            name: "Unchanged81".into(),
            path: r"C:\AppData\Dir81".into(),
            bytes: 100 * mb,
            size_text: "100 MB".into(),
            recent_7d_bytes: 0,
            recent_30d_bytes: 0,
            delta_bytes: None,
            tag: String::new(),
            note: String::new(),
            can_open: true,
            locked: false,
            hardlink_note: false,
            group_id: "user_app".into(),
        }];
        let diff = build_diff_summary(&baseline, 5000, 100 * 1024 * mb, &cur);
        assert!(diff.growers.is_empty());
    }

    #[test]
    fn parses_paging_file_registry_entries_and_nt_prefix() {
        assert_eq!(clean_nt_pagefile_path(r"\??\C:\pagefile.sys"), r"C:\pagefile.sys");
        assert_eq!(clean_nt_pagefile_path(r"E:\pagefile.sys"), r"E:\pagefile.sys");
        assert_eq!(
            parse_paging_entry_drive_and_max(r"C:\pagefile.sys 1024 2048"),
            Some(("C:".to_string(), Some(2048)))
        );
        assert_eq!(
            parse_paging_entry_drive_and_max(r"E:\pagefile.sys 0 0"),
            Some(("E:".to_string(), Some(0)))
        );
        assert_eq!(parse_paging_entry_drive_and_max(r"?:\pagefile.sys"), Some(("?:".to_string(), None)));
    }
}
