//! 全盘深度清理引擎：
//! - 按规则表 (`specs`)、通用缓存嗅探与大文件扫描 (`discovery`)、遍历与计划引擎 (`mod`) 拆分
//! - 跨全部本地固定盘符扫描主流应用缓存、聊天媒体、聊天记录数据库、旧安装包与大文件
//! - 严守底线：绝不扫描或删除 C:\Windows / Program Files / ProgramData 微软组件 / 云占位 / 软链接

mod discovery;
mod specs;

#[cfg(test)]
mod tests;

pub(crate) use specs::DeepSpec;

use discovery::{
    discover_duplicate_download_installers, discover_generic_electron_caches,
    is_duplicate_installer_filename, scan_all_drives_big_files,
};
use specs::build_deep_specs;
#[cfg(test)]
use discovery::classify_protected_big_asset;

use crate::exec;
use crate::model::{
    DeepAgeBuckets, DeepCleanItem, DeepDriveSummary, DeepGroupSummary, DeepRootStat, DeepScanResult,
};
use crate::util::{
    canonical_key, entry_is_reparse, expand, fmt_size, has_reparse_ancestor_or_self, is_cloud_attr,
    is_fixed_drive_letter, is_in_sync_root, rel_time, strict_path_string, to_mb,
    validate_local_abs_path, SyncRootMatcher, WhitelistMatcher,
};
use crate::win;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use walkdir::WalkDir;
pub(super) const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
pub(super) const SECS_DAY: u64 = 86_400;
pub(super) const DEEP_BIG_MIN_BYTES: u64 = 200 * 1024 * 1024; // 200 MB 以上纳入全盘大文件清单
pub(super) const AUTO_CACHE_MIN_BYTES: u64 = 5 * 1024 * 1024; // 通用自动发现应用缓存 ≥ 5 MB 才展示

pub(super) fn drive_of(path: &Path) -> String {
    let s = path.to_string_lossy();
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        format!("{}:", (b[0] as char).to_ascii_uppercase())
    } else {
        "C:".into()
    }
}

pub(super) fn drive_tag(drive: &str) -> String {
    drive
        .chars()
        .next()
        .map(|c| c.to_ascii_lowercase().to_string())
        .unwrap_or_else(|| "c".into())
}

pub(super) fn is_chat_db_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if name.ends_with(".db")
        || name.ends_with(".db-wal")
        || name.ends_with(".db-shm")
        || name.ends_with(".db-journal")
        || name.ends_with(".sqlite")
        || name.ends_with(".sqlite3")
    {
        return true;
    }
    if let Some(s) = strict_path_string(path) {
        exec::is_chat_db_path_str(&s)
    } else {
        exec::is_chat_db_path_str(&path.to_string_lossy())
    }
}

pub(super) fn ext_matches(path: &Path, exts: &[String]) -> bool {
    if exts.is_empty() {
        return true;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let low = ext.to_ascii_lowercase();
    exts.iter().any(|e| e == &low)
}

#[derive(Default)]
pub(super) struct WalkSummary {
    pub(super) bytes: u64,
    pub(super) files: u64,
    pub(super) last: Option<SystemTime>,
    pub(super) buckets: DeepAgeBuckets,
    pub(super) samples: Vec<String>,
    pub(super) root_stats: Vec<DeepRootStat>,
    pub(super) truncated: bool,
}

pub(super) fn short_root_label(path_str: &str) -> String {
    let parts: Vec<&str> = path_str
        .split(['\\', '/'])
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() >= 3 {
        parts[parts.len() - 3..].join("\\")
    } else {
        path_str.to_string()
    }
}

pub(super) fn format_sample_with_size(root: &Path, ep: &Path, sz: u64, multi_root: bool) -> String {
    let rel = ep
        .strip_prefix(root)
        .ok()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            ep.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| ep.to_string_lossy().to_string())
        });
    let prefix = if multi_root {
        root.file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .map(|leaf| format!("{leaf}\\{rel}"))
            .unwrap_or(rel)
    } else {
        rel
    };
    format!("{} ({})", prefix, fmt_size(sz))
}

pub(super) fn push_top_file(top: &mut Vec<(u64, String)>, sz: u64, make_label: impl FnOnce() -> String) {
    const MAX_SAMPLES: usize = 5;
    if top.len() >= MAX_SAMPLES && sz <= top.last().map(|x| x.0).unwrap_or(0) {
        return;
    }
    let label = make_label();
    let pos = top.partition_point(|(b, _)| *b > sz);
    top.insert(pos, (sz, label));
    if top.len() > MAX_SAMPLES {
        top.truncate(MAX_SAMPLES);
    }
}

pub(super) fn extract_social_account(path: &Path) -> Option<String> {
    let comps: Vec<String> = path
        .to_string_lossy()
        .replace('/', "\\")
        .split('\\')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    for i in 0..comps.len().saturating_sub(1) {
        let low = comps[i].to_ascii_lowercase();
        let next = &comps[i + 1];
        let next_low = next.to_ascii_lowercase();
        if matches!(low.as_str(), "wechat files" | "xwechat_files" | "tencent files") {
            if !matches!(
                next_low.as_str(),
                "all users" | "all_users" | "applet" | "wmpf" | "locales" | "backup"
            ) {
                return Some(next.clone());
            }
        } else if low == "wxwork" {
            if next.chars().all(|c| c.is_ascii_digit()) && next.len() >= 5 {
                return Some(next.clone());
            }
        } else if low == "sdk_storage" && i + 2 < comps.len() {
            if !matches!(next_low.as_str(), "log" | "logs" | "temp" | "cache") {
                return Some(next.clone());
            }
        }
    }
    None
}

pub(super) fn sanitize_id_slug(raw: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .take(20)
        .collect();
    let hash = blake3::hash(raw.to_ascii_lowercase().as_bytes()).to_hex();
    let short_hash = &hash.as_str()[..8];
    let stem = s.trim_matches('_');
    if stem.is_empty() {
        format!("id_{}", short_hash)
    } else {
        format!("{}_{}", stem, short_hash)
    }
}

pub(super) fn walk_deep_roots(
    roots: &[PathBuf],
    spec: &DeepSpec,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
    budget: Duration,
) -> WalkSummary {
    let start = Instant::now();
    let now = SystemTime::now();
    let min_age_secs = spec
        .base_min_age_days
        .saturating_mul(SECS_DAY)
        .max(spec.min_age_hours.saturating_mul(3600));
    let mut sum = WalkSummary::default();
    let mut top_files: Vec<(u64, String)> = Vec::new();
    let multi_root = roots.len() > 1;
    let mut seen_count = 0u64;

    for root in roots {
        if has_reparse_ancestor_or_self(root) || sync.matches_strict(root) || matcher.matches_strict(root)
        {
            continue;
        }
        let mut r_bytes = 0u64;
        let mut r_files = 0u64;
        let walker = WalkDir::new(root)
            .max_depth(spec.depth)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|e| {
                let ep = e.path();
                if entry_is_reparse(e) || sync.matches_fast(ep) || matcher.matches_fast(ep) {
                    return false;
                }
                if !spec.read_only && e.depth() > 0 && e.file_type().is_dir() {
                    if let Some(s) = strict_path_string(ep) {
                        if exec::forbidden_reason_clean_fast(&s).is_some() {
                            return false;
                        }
                    }
                }
                true
            });

        for entry in walker.filter_map(|e| e.ok()) {
            seen_count += 1;
            if (seen_count & 255) == 0 && start.elapsed() > budget {
                sum.truncated = true;
                break;
            }
            if !entry.file_type().is_file() || entry.path_is_symlink() {
                continue;
            }
            let ep = entry.path();
            let Some(ep_str) = strict_path_string(ep) else {
                continue;
            };
            if !spec.read_only {
                if exec::forbidden_reason_clean_fast(&ep_str).is_some() {
                    continue;
                }
                if spec.kind == "chat_media" && is_chat_db_path(ep) {
                    continue;
                }
            }
            if !ext_matches(ep, &spec.extensions) {
                continue;
            }
            if spec.id == "deep_old_installers"
                && ep
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(is_duplicate_installer_filename)
                    .unwrap_or(false)
            {
                continue;
            }
            let Ok(md) = entry.metadata() else {
                continue;
            };
            let attrs = md.file_attributes();
            if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                continue;
            }
            let mtime = md.modified().ok();
            let age_secs = mtime
                .and_then(|t| now.duration_since(t).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if min_age_secs > 0 && (mtime.is_none() || age_secs < min_age_secs) {
                continue;
            }
            let sz = md.len();
            sum.bytes = sum.bytes.saturating_add(sz);
            sum.files = sum.files.saturating_add(1);
            r_bytes = r_bytes.saturating_add(sz);
            r_files = r_files.saturating_add(1);
            sum.last = match (sum.last, mtime) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) => Some(a),
                (None, b) => b,
            };
            if spec.collect_age_buckets {
                sum.buckets.all_bytes = sum.buckets.all_bytes.saturating_add(sz);
                sum.buckets.all_files = sum.buckets.all_files.saturating_add(1);
                if mtime.is_some() {
                    if age_secs >= 90 * SECS_DAY {
                        sum.buckets.d90_bytes = sum.buckets.d90_bytes.saturating_add(sz);
                        sum.buckets.d90_files = sum.buckets.d90_files.saturating_add(1);
                    }
                    if age_secs >= 180 * SECS_DAY {
                        sum.buckets.d180_bytes = sum.buckets.d180_bytes.saturating_add(sz);
                        sum.buckets.d180_files = sum.buckets.d180_files.saturating_add(1);
                    }
                    if age_secs >= 365 * SECS_DAY {
                        sum.buckets.d365_bytes = sum.buckets.d365_bytes.saturating_add(sz);
                        sum.buckets.d365_files = sum.buckets.d365_files.saturating_add(1);
                    }
                }
            }
            push_top_file(&mut top_files, sz, || {
                format_sample_with_size(root, ep, sz, multi_root)
            });
        }
        if r_files > 0 && (r_bytes > 0 || spec.read_only) {
            if let Some(rs) = strict_path_string(root) {
                sum.root_stats.push(DeepRootStat {
                    label: short_root_label(&rs),
                    path: rs,
                    bytes: r_bytes,
                    files: r_files,
                    size_text: fmt_size(r_bytes),
                });
            }
        }
        if sum.truncated {
            break;
        }
    }
    sum.root_stats.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    sum.samples = top_files.into_iter().map(|(_, s)| s).collect();
    sum
}

pub(super) fn expand_spec_roots_by_drive(spec: &DeepSpec) -> BTreeMap<String, Vec<PathBuf>> {
    let mut by_drive: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
    let mut seen: HashSet<String> = HashSet::new();
    let qq_classic_only = spec.id == "deep_qq_classic_db";
    for pat in &spec.patterns {
        for p in expand(pat) {
            if qq_classic_only {
                let leaf = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if matches!(leaf.as_str(), "all users" | "all_users" | "mobilefile") {
                    continue;
                }
            }
            if has_reparse_ancestor_or_self(&p) || is_in_sync_root(&p) {
                continue;
            }
            let Some(s) = strict_path_string(&p) else {
                continue;
            };
            if !spec.read_only && exec::forbidden_reason(&s).is_some() {
                continue;
            }
            let key = canonical_key(&p);
            if seen.insert(key) {
                let drv = drive_of(&p);
                by_drive.entry(drv).or_default().push(p);
            }
        }
    }
    by_drive
}

/// 执行全盘深度扫描（多线程有界并发，支持实时进度回调）
pub fn run_deep_scan(
    emit: &(dyn Fn(&str, usize, usize) + Sync),
    whitelist: &[String],
) -> DeepScanResult {
    let t0 = Instant::now();
    let specs = build_deep_specs();
    let total = specs.len() + 3;
    let done = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    let items: Mutex<Vec<DeepCleanItem>> = Mutex::new(Vec::new());
    let covered_roots: Mutex<HashSet<String>> = Mutex::new(HashSet::new());
    let idx_cursor = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 6))
        .unwrap_or(4);

    let report = |name: &str| {
        let d = done.fetch_add(1, Ordering::Relaxed) + 1;
        emit(name, d, total);
    };

    std::thread::scope(|s| {
        for _ in 0..workers {
            let (specs, items, covered_roots, idx_cursor, matcher, sync, truncated) = (
                &specs,
                &items,
                &covered_roots,
                &idx_cursor,
                &matcher,
                &sync,
                &truncated,
            );
            s.spawn(move || loop {
                let i = idx_cursor.fetch_add(1, Ordering::Relaxed);
                if i >= specs.len() {
                    break;
                }
                let spec = &specs[i];
                let by_drive = expand_spec_roots_by_drive(spec);
                let multi_drive = by_drive.len() > 1;
                for (drv, roots) in by_drive {
                    {
                        let mut cov = covered_roots.lock().unwrap_or_else(|e| e.into_inner());
                        for r in &roots {
                            cov.insert(canonical_key(r));
                        }
                    }
                    let budget = if spec.kind == "chat_media" || spec.kind == "chat_db" || spec.read_only {
                        Duration::from_secs(6)
                    } else {
                        Duration::from_secs(4)
                    };

                    // 对微信/QQ/企微/飞书聊天媒体与文字聊天记录按账号分组：多账号并存时独立拆分展示，彻底解决顶层体积与打开目录对不上的问题
                    let split_by_acct = spec.kind == "chat_media" || spec.kind == "chat_db" || spec.kind == "protected_db";
                    let mut acct_groups: Vec<(String, Vec<PathBuf>)> = Vec::new();
                    if split_by_acct && roots.len() > 1 {
                        let mut map: BTreeMap<String, Vec<PathBuf>> = BTreeMap::new();
                        for r in &roots {
                            let acc = extract_social_account(r).unwrap_or_default();
                            map.entry(acc).or_default().push(r.clone());
                        }
                        if map.len() > 1 {
                            acct_groups = map.into_iter().collect();
                        }
                    }
                    if acct_groups.is_empty() {
                        let single_acc = roots
                            .iter()
                            .find_map(|r| extract_social_account(r))
                            .unwrap_or_default();
                        acct_groups.push((single_acc, roots));
                    }

                    let mut walked: Vec<(String, Vec<PathBuf>, WalkSummary)> = Vec::new();
                    for (acc, grp_roots) in acct_groups {
                        let sum = walk_deep_roots(&grp_roots, spec, matcher, sync, budget);
                        if sum.truncated {
                            truncated.store(true, Ordering::Relaxed);
                        }
                        if sum.files == 0 || (sum.bytes == 0 && !spec.read_only) {
                            continue;
                        }
                        walked.push((acc, grp_roots, sum));
                    }
                    let multi_acct_non_empty = walked.len() > 1;
                    for (acc, grp_roots, sum) in walked {
                        let root_strs: Vec<String> = grp_roots
                            .iter()
                            .filter_map(|p| strict_path_string(p))
                            .collect();
                        if root_strs.is_empty() {
                            continue;
                        }
                        let primary_path = sum
                            .root_stats
                            .first()
                            .map(|r| r.path.clone())
                            .unwrap_or_else(|| root_strs[0].clone());
                        let base_title = if multi_drive {
                            format!("{}（{} 盘）", spec.name, drv)
                        } else {
                            spec.name.clone()
                        };
                        let display_name = if multi_acct_non_empty && !acc.is_empty() {
                            format!("{} · 账号 {}", base_title, acc)
                        } else {
                            base_title
                        };
                        let item_id = if multi_acct_non_empty && !acc.is_empty() {
                            format!("{}_{}_{}", spec.id, drive_tag(&drv), sanitize_id_slug(&acc))
                        } else {
                            format!("{}_{}", spec.id, drive_tag(&drv))
                        };
                        items.lock().unwrap_or_else(|e| e.into_inner()).push(DeepCleanItem {
                            id: item_id,
                            group: spec.group.into(),
                            app_name: spec.app_name.into(),
                            kind: spec.kind.into(),
                            drive: drv.clone(),
                            name: display_name,
                            tot: fmt_size(sum.bytes),
                            mb: to_mb(sum.bytes),
                            files: sum.files,
                            risk: spec.risk.into(),
                            path: primary_path,
                            roots: root_strs,
                            root_stats: sum.root_stats,
                            parent_group: acc,
                            extensions: spec.extensions.clone(),
                            base_min_age_days: spec.base_min_age_days,
                            min_age_hours: spec.min_age_hours,
                            max_depth: spec.depth,
                            acc: rel_time(sum.last),
                            why: spec.why.clone(),
                            read_only: spec.read_only,
                            prefer_recycle: spec.prefer_recycle,
                            guide: spec.guide.clone(),
                            age_buckets: if spec.collect_age_buckets {
                                Some(sum.buckets)
                            } else {
                                None
                            },
                            samples: sum.samples,
                        });
                    }
                }
                report(&spec.name);
            });
        }
    });

    // 通用 Electron / Chromium 软件自动嗅探
    let cov_snap = covered_roots.into_inner().unwrap_or_else(|e| e.into_inner());
    let auto_items = discover_generic_electron_caches(&cov_snap, &matcher, Duration::from_secs(5));
    report("自动识别其他软件缓存");

    // 下载文件夹与桌面中反复下载留下的同名安装包副本
    let dup_inst_items = discover_duplicate_download_installers(&matcher, &sync);
    report("重复下载安装包");

    // 跨全部本地盘符扫描大文件
    let (big_items, big_tr) = scan_all_drives_big_files(&matcher, Duration::from_secs(5));
    if big_tr {
        truncated.store(true, Ordering::Relaxed);
    }
    report("全盘大文件");

    let mut all = items.into_inner().unwrap_or_else(|e| e.into_inner());
    all.extend(auto_items);
    all.extend(dup_inst_items);
    all.extend(big_items);
    all.sort_by(|a, b| {
        a.read_only
            .cmp(&b.read_only)
            .then_with(|| b.mb.partial_cmp(&a.mb).unwrap_or(std::cmp::Ordering::Equal))
    });

    let mut res = DeepScanResult {
        items: all,
        drives: Vec::new(),
        groups: Vec::new(),
        total_cleanable_mb: 0.0,
        safe_cache_mb: 0.0,
        chat_media_mb: 0.0,
        big_files_mb: 0.0,
        protected_db_mb: 0.0,
        elapsed_ms: t0.elapsed().as_millis().min(u64::MAX as u128) as u64,
        truncated: truncated.load(Ordering::Relaxed),
    };
    recompute_deep_summaries(&mut res);
    res
}

/// 根据当前 items 重新汇总深度清理的全部统计（含各盘符与分类卡片），确保局部清理后快照摘要与明细完全一致
pub fn recompute_deep_summaries(ds: &mut DeepScanResult) {
    let mut drive_map: HashMap<String, DeepDriveSummary> = HashMap::new();
    let disk_order: Vec<String> = if !ds.drives.is_empty() {
        ds.drives
            .iter()
            .map(|d| {
                let key = d.drive.to_ascii_uppercase();
                drive_map.insert(
                    key.clone(),
                    DeepDriveSummary {
                        drive: key.clone(),
                        fs: d.fs.clone(),
                        total_gb: d.total_gb,
                        free_gb: d.free_gb,
                        used_gb: d.used_gb,
                        cleanable_mb: 0.0,
                        safe_mb: 0.0,
                        media_mb: 0.0,
                        big_mb: 0.0,
                        protected_db_mb: 0.0,
                        item_count: 0,
                    },
                );
                key
            })
            .collect()
    } else {
        win::disks()
            .into_iter()
            .map(|d| {
                let key = d.drive.to_ascii_uppercase();
                drive_map.insert(
                    key.clone(),
                    DeepDriveSummary {
                        drive: key.clone(),
                        fs: d.fs,
                        total_gb: d.total_gb,
                        free_gb: d.free_gb,
                        used_gb: d.used_gb,
                        cleanable_mb: 0.0,
                        safe_mb: 0.0,
                        media_mb: 0.0,
                        big_mb: 0.0,
                        protected_db_mb: 0.0,
                        item_count: 0,
                    },
                );
                key
            })
            .collect()
    };

    let group_defs = [
        ("social", "社交与办公"),
        ("browser", "浏览器缓存"),
        ("media", "影音与创作"),
        ("game", "游戏与显卡"),
        ("netdisk", "网盘与下载"),
        ("dev", "开发与 AI"),
        ("other_app", "其他软件"),
        ("big", "全盘大文件"),
    ];
    let mut group_map: HashMap<&str, DeepGroupSummary> = group_defs
        .iter()
        .map(|(id, name)| {
            (
                *id,
                DeepGroupSummary {
                    id: (*id).into(),
                    name: (*name).into(),
                    cleanable_mb: 0.0,
                    protected_db_mb: 0.0,
                    item_count: 0,
                },
            )
        })
        .collect();

    let mut total_cleanable_mb = 0.0;
    let mut safe_cache_mb = 0.0;
    let mut chat_media_mb = 0.0;
    let mut big_files_mb = 0.0;
    let mut protected_db_mb = 0.0;

    for it in &ds.items {
        if it.read_only {
            protected_db_mb += it.mb;
        } else {
            total_cleanable_mb += it.mb;
            match it.kind.as_str() {
                "cache" => safe_cache_mb += it.mb,
                "chat_media" | "chat_db" | "ai_data" | "model_cache" | "mobile_backup" | "web_data" => {
                    chat_media_mb += it.mb
                }
                "big_file" | "installer" => big_files_mb += it.mb,
                _ => safe_cache_mb += it.mb,
            }
        }
        if let Some(dsum) = drive_map.get_mut(&it.drive.to_ascii_uppercase()) {
            dsum.item_count += 1;
            if it.read_only {
                dsum.protected_db_mb += it.mb;
            } else {
                dsum.cleanable_mb += it.mb;
                match it.kind.as_str() {
                    "cache" => dsum.safe_mb += it.mb,
                    "chat_media" | "chat_db" | "ai_data" | "model_cache" | "mobile_backup" | "web_data" => {
                        dsum.media_mb += it.mb
                    }
                    "big_file" | "installer" => dsum.big_mb += it.mb,
                    _ => dsum.safe_mb += it.mb,
                }
            }
        }
        if let Some(gs) = group_map.get_mut(it.group.as_str()) {
            gs.item_count += 1;
            if it.read_only {
                gs.protected_db_mb += it.mb;
            } else {
                gs.cleanable_mb += it.mb;
            }
        }
    }

    ds.drives = disk_order
        .into_iter()
        .filter_map(|k| drive_map.remove(&k))
        .collect();
    ds.groups = group_defs
        .iter()
        .filter_map(|(id, _)| group_map.remove(id))
        .collect();
    ds.total_cleanable_mb = total_cleanable_mb;
    ds.safe_cache_mb = safe_cache_mb;
    ds.chat_media_mb = chat_media_mb;
    ds.big_files_mb = big_files_mb;
    ds.protected_db_mb = protected_db_mb;
}

/// 为经过后端快照核验的 DeepCleanItem 枚举待清理普通文件（支持预编译上下文、时间门槛、后缀过滤与用户手动解锁）
pub fn files_for_deep_item_with_ctx(
    item: &DeepCleanItem,
    req_min_age_days: u64,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
    allow_locked: bool,
    limit: Option<usize>,
) -> Vec<(PathBuf, u64)> {
    if (item.read_only || item.kind == "protected_db" || item.kind == "game_body") && !allow_locked {
        return vec![];
    }
    let effective_days = if item.kind == "chat_media" || item.kind == "ai_data" {
        item.base_min_age_days.max(req_min_age_days)
    } else {
        item.base_min_age_days
    };
    let min_age_secs = effective_days
        .saturating_mul(SECS_DAY)
        .max(item.min_age_hours.saturating_mul(3600));
    let now = SystemTime::now();
    let max_depth = if item.max_depth > 0 {
        item.max_depth
    } else if item.id.starts_with("deep_qq_classic_db") {
        1
    } else {
        10
    };
    let mut out: Vec<(PathBuf, u64)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for raw_root in &item.roots {
        if let Some(max_n) = limit {
            if out.len() >= max_n {
                break;
            }
        }
        let Ok(clean_root) = validate_local_abs_path(raw_root) else {
            continue;
        };
        let drv_ch = clean_root.chars().next().unwrap_or(' ');
        if !is_fixed_drive_letter(drv_ch) || exec::forbidden_reason(&clean_root).is_some() {
            continue;
        }
        let rp = PathBuf::from(&clean_root);
        if has_reparse_ancestor_or_self(&rp) || sync.matches_strict(&rp) || matcher.matches_strict(&rp)
        {
            continue;
        }
        let Ok(rmd) = std::fs::symlink_metadata(&rp) else {
            continue;
        };
        if rmd.file_type().is_file() {
            let attrs = rmd.file_attributes();
            if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                continue;
            }
            if item.kind == "chat_media" && is_chat_db_path(&rp) {
                continue;
            }
            let key = clean_root.to_ascii_lowercase();
            if seen.insert(key) {
                out.push((rp, rmd.len()));
            }
            continue;
        }
        if !rmd.file_type().is_dir() {
            continue;
        }
        let walker = WalkDir::new(&rp)
            .max_depth(max_depth)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|e| {
                let ep = e.path();
                if entry_is_reparse(e) || sync.matches_fast(ep) || matcher.matches_fast(ep) {
                    return false;
                }
                if e.depth() > 0 && e.file_type().is_dir() {
                    if let Some(s) = strict_path_string(ep) {
                        if exec::forbidden_reason_clean_fast(&s).is_some() {
                            return false;
                        }
                    }
                }
                true
            });

        for entry in walker.filter_map(|e| e.ok()) {
            if let Some(max_n) = limit {
                if out.len() >= max_n {
                    break;
                }
            }
            if !entry.file_type().is_file() || entry.path_is_symlink() {
                continue;
            }
            let ep = entry.path();
            let Some(ep_str) = strict_path_string(ep) else {
                continue;
            };
            if exec::forbidden_reason_clean_fast(&ep_str).is_some() {
                continue;
            }
            if item.kind == "chat_media" && is_chat_db_path(ep) {
                continue;
            }
            if !ext_matches(ep, &item.extensions) {
                continue;
            }
            if item.id.starts_with("deep_old_installers")
                && ep
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(is_duplicate_installer_filename)
                    .unwrap_or(false)
            {
                continue;
            }
            let Ok(md) = entry.metadata() else {
                continue;
            };
            let attrs = md.file_attributes();
            if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                continue;
            }
            if min_age_secs > 0 {
                let Ok(mtime) = md.modified() else {
                    continue;
                };
                let age = now.duration_since(mtime).map(|d| d.as_secs()).unwrap_or(0);
                if age < min_age_secs {
                    continue;
                }
            }
            // 根节点已校验无重解析祖先且遍历跳过重解析点，按小写规范路径去重免去逐文件 canonicalize 开句柄
            let key = ep_str.to_ascii_lowercase();
            if seen.insert(key) {
                out.push((ep.to_path_buf(), md.len()));
            }
        }
    }
    out
}

/// 为经过后端快照核验的 DeepCleanItem 枚举待清理普通文件（支持时间门槛与后缀过滤，严守全部防误删红线）
#[allow(dead_code)]
pub fn files_for_deep_item(
    item: &DeepCleanItem,
    req_min_age_days: u64,
    whitelist: &[String],
    limit: Option<usize>,
) -> Vec<(PathBuf, u64)> {
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    files_for_deep_item_with_ctx(item, req_min_age_days, &matcher, &sync, false, limit)
}

/// 占用进程检测专用：允许对解锁后的高风险条目进行只读采样，避免误报「无占用」
pub fn files_for_deep_item_for_locks(
    item: &DeepCleanItem,
    whitelist: &[String],
    limit: Option<usize>,
) -> Vec<(PathBuf, u64)> {
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    files_for_deep_item_with_ctx(item, 0, &matcher, &sync, true, limit)
}
