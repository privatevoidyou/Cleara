//! 全盘深度清理引擎：
//! - 跨全部本地固定盘符（C: / D: / E: / F: ...）扫描市面主流应用缓存、聊天媒体、文字聊天记录数据库、旧安装包与大文件
//! - 严守底线：绝不扫描或删除 C:\Windows / Program Files / ProgramData 微软组件 / 云占位 / 软链接
//! - 微信 / QQ / 企业微信 / 飞书 / 钉钉三层清晰拆分：纯缓存（安全） / 媒体与接收文件（默认不勾选、按时间筛选、优先回收站） / 文字聊天记录数据库（默认不勾选、明确告知删后影响并把选择权交给用户）
//! - 通用 Electron / Chromium 软件缓存自动嗅探，覆盖规则列表之外的新装与小众桌面软件

use crate::exec;
use crate::model::{
    DeepAgeBuckets, DeepCleanItem, DeepDriveSummary, DeepGroupSummary, DeepRootStat, DeepScanResult,
};
use crate::util::{
    canonical_key, entry_is_reparse, expand, fmt_size, has_reparse_ancestor_or_self, is_cloud_attr,
    is_fixed_drive_letter, is_in_sync_root, is_reparse_point, rel_time, strict_path_string, to_mb,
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

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
const SECS_DAY: u64 = 86_400;
const DEEP_BIG_MIN_BYTES: u64 = 200 * 1024 * 1024; // 200 MB 以上纳入全盘大文件清单
const AUTO_CACHE_MIN_BYTES: u64 = 5 * 1024 * 1024; // 通用自动发现应用缓存 ≥ 5 MB 才展示

#[derive(Clone)]
struct DeepSpec {
    id: String,
    group: &'static str,
    app_name: &'static str,
    kind: &'static str, // cache | chat_media | chat_db | ai_data | model_cache | web_data | installer | protected_db
    name: String,
    risk: &'static str,
    why: String,
    guide: String,
    patterns: Vec<String>,
    extensions: Vec<String>,
    base_min_age_days: u64,
    min_age_hours: u64,
    depth: usize,
    read_only: bool,
    prefer_recycle: bool,
    collect_age_buckets: bool,
}

fn drive_of(path: &Path) -> String {
    let s = path.to_string_lossy();
    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        format!("{}:", (b[0] as char).to_ascii_uppercase())
    } else {
        "C:".into()
    }
}

fn drive_tag(drive: &str) -> String {
    drive
        .chars()
        .next()
        .map(|c| c.to_ascii_lowercase().to_string())
        .unwrap_or_else(|| "c".into())
}

fn is_chat_db_path(path: &Path) -> bool {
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

fn ext_matches(path: &Path, exts: &[String]) -> bool {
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
struct WalkSummary {
    bytes: u64,
    files: u64,
    last: Option<SystemTime>,
    buckets: DeepAgeBuckets,
    samples: Vec<String>,
    root_stats: Vec<DeepRootStat>,
    truncated: bool,
}

fn short_root_label(path_str: &str) -> String {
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

fn format_sample_with_size(root: &Path, ep: &Path, sz: u64, multi_root: bool) -> String {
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

fn push_top_file(top: &mut Vec<(u64, String)>, sz: u64, make_label: impl FnOnce() -> String) {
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

fn extract_social_account(path: &Path) -> Option<String> {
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

fn sanitize_id_slug(raw: &str) -> String {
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

fn walk_deep_roots(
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

fn expand_spec_roots_by_drive(spec: &DeepSpec) -> BTreeMap<String, Vec<PathBuf>> {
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

fn build_deep_specs() -> Vec<DeepSpec> {
    let mut specs: Vec<DeepSpec> = Vec::new();
    let (wx_v3, wx_v4) = win::wechat_roots();
    let qq_roots = win::qq_roots();
    let wxwork_roots = win::wxwork_roots();
    let feishu_roots = win::feishu_roots();
    let ding_roots = win::dingtalk_roots();
    let steam_libs = win::steam_libraries();

    let push_cache = |specs: &mut Vec<DeepSpec>,
                      id: &str,
                      group: &'static str,
                      app_name: &'static str,
                      name: &str,
                      risk: &'static str,
                      why: &str,
                      patterns: Vec<String>| {
        if patterns.is_empty() {
            return;
        }
        specs.push(DeepSpec {
            id: id.into(),
            group,
            app_name,
            kind: "cache",
            name: name.into(),
            risk,
            why: why.into(),
            guide: String::new(),
            patterns,
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            depth: 10,
            read_only: false,
            prefer_recycle: false,
            collect_age_buckets: false,
        });
    };

    let push_media = |specs: &mut Vec<DeepSpec>,
                      id: &str,
                      app_name: &'static str,
                      name: &str,
                      why: &str,
                      guide: &str,
                      patterns: Vec<String>| {
        if patterns.is_empty() {
            return;
        }
        specs.push(DeepSpec {
            id: id.into(),
            group: "social",
            app_name,
            kind: "chat_media",
            name: name.into(),
            risk: "caution",
            why: why.into(),
            guide: guide.into(),
            patterns,
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            depth: 10,
            read_only: false,
            prefer_recycle: true,
            collect_age_buckets: true,
        });
    };

    let push_db = |specs: &mut Vec<DeepSpec>,
                   id: &str,
                   app_name: &'static str,
                   name: &str,
                   why: &str,
                   guide: &str,
                   patterns: Vec<String>,
                   extensions: Vec<String>,
                   depth: usize| {
        if patterns.is_empty() {
            return;
        }
        specs.push(DeepSpec {
            id: id.into(),
            group: "social",
            app_name,
            kind: "chat_db",
            name: name.into(),
            risk: "caution",
            why: why.into(),
            guide: guide.into(),
            patterns,
            extensions,
            base_min_age_days: 0,
            min_age_hours: 0,
            depth,
            read_only: false,
            prefer_recycle: true,
            collect_age_buckets: false,
        });
    };

    // ==================== 1. 社交与办公 ====================
    // 微信（v3 & v4，跨全部盘符）
    let mut wx_cache = vec![
        r"%APPDATA%\Tencent\WeChat\log".into(),
        r"%APPDATA%\Tencent\xwechat\log".into(),
        r"%APPDATA%\Tencent\xwechat\update\download".into(),
        r"%APPDATA%\Tencent\xwechat\update\patch".into(),
        r"%APPDATA%\Tencent\WeChat\XPlugin\Plugins\WMPFRuntime\*\Cache".into(),
        r"%APPDATA%\Tencent\xwechat\radium\web\profiles_to_delete".into(),
        r"%APPDATA%\Tencent\xwechat\radium\web\profiles\*\Cache".into(),
        r"%APPDATA%\Tencent\xwechat\radium\web\profiles\*\Code Cache".into(),
        r"%APPDATA%\Tencent\xwechat\radium\web\profiles\*\GPUCache".into(),
    ];
    let mut wx_img = Vec::new();
    let mut wx_vid = Vec::new();
    let mut wx_file = Vec::new();
    let mut wx_sns = Vec::new();
    let mut wx_db = Vec::new();
    for r in &wx_v3 {
        let b = r.to_string_lossy();
        wx_cache.push(format!(r"{}\*\FileStorage\Cache", b));
        wx_img.push(format!(r"{}\*\FileStorage\MsgAttach", b));
        wx_img.push(format!(r"{}\*\FileStorage\Image", b));
        wx_img.push(format!(r"{}\*\FileStorage\CustomEmotion", b));
        wx_img.push(format!(r"{}\*\FileStorage\Voice", b));
        wx_vid.push(format!(r"{}\*\FileStorage\Video", b));
        wx_file.push(format!(r"{}\*\FileStorage\File", b));
        wx_sns.push(format!(r"{}\*\FileStorage\Sns", b));
        wx_db.push(format!(r"{}\*\Msg", b));
    }
    for r in &wx_v4 {
        let b = r.to_string_lossy();
        wx_cache.push(format!(r"{}\*\cache", b));
        wx_img.push(format!(r"{}\*\msg\attach", b));
        wx_img.push(format!(r"{}\*\msg\image", b));
        wx_img.push(format!(r"{}\*\msg\voice", b));
        wx_vid.push(format!(r"{}\*\msg\video", b));
        wx_file.push(format!(r"{}\*\msg\file", b));
        wx_db.push(format!(r"{}\*\db_storage", b));
    }
    push_cache(
        &mut specs,
        "deep_wechat_cache",
        "social",
        "微信",
        "微信运行缓存、更新包与日志",
        "safe",
        "纯运行临时缓存、升级包和日志，清理后不影响聊天记录、图片、视频与登录状态",
        wx_cache,
    );
    push_cache(
        &mut specs,
        "deep_wechat_v3_xplugin",
        "social",
        "微信旧版插件",
        "微信 3.x 历史小程序运行插件（RadiumWMPF）",
        "suggest",
        "旧版微信 3.x 留下的小程序运行内核（常占 800 MB+）；已升级微信 4.x 后可放心清理，若仍用旧版需要时会自动重下",
        vec![r"%APPDATA%\Tencent\WeChat\XPlugin\Plugins\RadiumWMPF".into()],
    );
    push_media(
        &mut specs,
        "deep_wechat_img",
        "微信",
        "微信聊天图片与缩略图（MsgAttach / Image）",
        "微信群聊与好友发送的历史图片与表情缩略图（支持按 90/180/365 天筛选；确认窗内可一键切换移入回收站）",
        "清理前建议先退出微信；如需按具体好友/群聊选择性清理，可打开微信 → 设置 → 通用设置 → 存储空间管理。",
        wx_img,
    );
    push_media(
        &mut specs,
        "deep_wechat_video",
        "微信",
        "微信聊天视频（Video）",
        "聊天中查看和缓存的短视频文件，通常占用数 GB 空间（支持按时间筛选；确认窗内可一键切换移入回收站）",
        "重要视频请先点击「打开文件夹」备份后再清理，或使用时间筛选仅清半年前/一年前视频。",
        wx_vid,
    );
    push_media(
        &mut specs,
        "deep_wechat_file",
        "微信",
        "微信接收的文件与压缩包（File）",
        "通过微信接收的文档、表格、PDF、压缩包和安装包（强烈建议先核对或按 180/365 天前筛选）",
        "重要工作文档请勿直接清理，建议先点「打开文件夹」核对，或仅清理一年前的旧文件。",
        wx_file,
    );
    push_media(
        &mut specs,
        "deep_wechat_sns",
        "微信",
        "微信朋友圈浏览缓存（Sns）",
        "浏览朋友圈时缓存的图片和视频片段，清理后再次浏览会重新加载",
        "清理朋友圈缓存不影响已发布的动态与聊天记录。",
        wx_sns,
    );
    push_db(
        &mut specs,
        "deep_wechat_db",
        "微信",
        "微信文字聊天记录（可按需清空）",
        "存放该账号本地文字聊天记录的数据库（默认不勾选）。如果你不想保留旧记录或想彻底释放 C 盘空间，可手动勾选清理（不影响好友列表与账号本身，清理前请先退出微信）",
        "若只想清部分好友/群聊，可打开微信 → 设置 → 通用设置 → 存储空间管理；在 Cleara 勾选会清空该账号全部本地文字记录，确认窗内可一键改移入回收站以便反悔。",
        wx_db,
        vec![],
        6,
    );

    // QQ / QQNT（跨全部盘符）
    let mut qq_cache = vec![
        r"%APPDATA%\Tencent\QQ\Temp".into(),
        r"%APPDATA%\Tencent\Logs".into(),
        r"%LOCALAPPDATA%\Tencent\QQ\Temp".into(),
        r"%APPDATA%\Tencent\QQNT\Cache".into(),
        r"%APPDATA%\Tencent\QQNT\Code Cache".into(),
        r"%APPDATA%\Tencent\QQNT\GPUCache".into(),
    ];
    let mut qq_img = Vec::new();
    let mut qq_vid = Vec::new();
    let mut qq_file = Vec::new();
    let mut qq_db = Vec::new();
    let mut qq_classic_db = Vec::new();
    for r in &qq_roots {
        let b = r.to_string_lossy();
        qq_cache.push(format!(r"{}\All Users\QQ\Misc", b));
        qq_cache.push(format!(r"{}\*\nt_qq\nt_data\Emoji", b));
        qq_cache.push(format!(r"{}\*\nt_qq\nt_data\Thumb", b));
        qq_cache.push(format!(r"{}\*\nt_qq\nt_data\MarketFace", b));
        qq_img.push(format!(r"{}\*\Image", b));
        qq_img.push(format!(r"{}\*\Audio", b));
        qq_img.push(format!(r"{}\*\nt_qq\nt_data\Pic", b));
        qq_img.push(format!(r"{}\*\nt_qq\nt_data\Ptt", b));
        qq_vid.push(format!(r"{}\*\Video", b));
        qq_vid.push(format!(r"{}\*\nt_qq\nt_data\Video", b));
        qq_file.push(format!(r"{}\*\FileRecv", b));
        qq_file.push(format!(r"{}\*\nt_qq\nt_data\File", b));
        qq_db.push(format!(r"{}\*\nt_qq\nt_db", b));
        qq_classic_db.push(format!(r"{}\*", b));
    }
    push_cache(
        &mut specs,
        "deep_qq_cache",
        "social",
        "QQ / QQNT",
        "QQ / QQNT 运行缓存、缩略图与日志",
        "safe",
        "仅清理运行临时目录、界面缓存与表情缩略图，不影响聊天记录与登录态",
        qq_cache,
    );
    push_media(
        &mut specs,
        "deep_qq_img",
        "QQ / QQNT",
        "QQ 聊天图片缓存（Image / Pic）",
        "QQ 群聊与私聊中缓存的历史图片（支持按 90/180/365 天筛选；确认窗内可一键切换移入回收站）",
        "建议先退出 QQ 再清理，避免文件占用跳过。",
        qq_img,
    );
    push_media(
        &mut specs,
        "deep_qq_video",
        "QQ / QQNT",
        "QQ 聊天短视频（Video）",
        "QQ 聊天中接收和播放过的视频缓存（支持按时间筛选；确认窗内可一键切换移入回收站）",
        "重要视频请先打开文件夹确认保留。",
        qq_vid,
    );
    push_media(
        &mut specs,
        "deep_qq_file",
        "QQ / QQNT",
        "QQ 接收文件（FileRecv）",
        "QQ 接收的压缩包、文档和软件安装包，长期堆积往往占用数 GB（建议先核对再勾选）",
        "包含工作或学习资料时请优先使用时间筛选或点「打开文件夹」手工挑删。",
        qq_file,
    );
    push_db(
        &mut specs,
        "deep_qq_db",
        "QQ / QQNT",
        "QQ / QQNT 文字聊天记录（可按需清空）",
        "存放 QQNT 本地文字聊天记录的数据库（默认不勾选）。如果你确实想清理该 QQ 号在本地堆积的聊天记录释放空间，可手动勾选清理（不影响好友列表与云端漫游，清理前请先退出 QQ）",
        "若只想清部分好友/群聊，也可打开 QQ → 设置 → 存储管理 → 聊天数据清理；在 Cleara 勾选会清空该账号本地全部文字记录。",
        qq_db,
        vec![],
        6,
    );
    push_db(
        &mut specs,
        "deep_qq_classic_db",
        "QQ / QQNT",
        "旧版 QQ 本地聊天记录数据库（Msg3.0.db）",
        "旧版 QQ 账号目录下的本地聊天记录数据库文件（默认不勾选）。如不再保留旧聊天记录或为历史残留账号，可手动勾选清理（清理前请先退出 QQ）",
        "仅匹配账号目录顶层的 .db 聊天数据库文件，不影响其他子目录；确认窗内可一键切换移入回收站以便反悔。",
        qq_classic_db,
        vec!["db".into(), "db-wal".into(), "db-shm".into(), "db-journal".into()],
        1,
    );

    // 飞书（Feishu / LarkShell）
    let mut fs_cache = vec![
        r"%APPDATA%\LarkShell\Cache".into(),
        r"%APPDATA%\LarkShell\Code Cache".into(),
        r"%APPDATA%\LarkShell\GPUCache".into(),
        r"%APPDATA%\LarkShell\DawnWebGPUCache".into(),
        r"%APPDATA%\LarkShell\DawnGraphiteCache".into(),
        r"%APPDATA%\LarkShell\logs".into(),
        r"%APPDATA%\LarkShell\Crashpad".into(),
        r"%LOCALAPPDATA%\Feishu\Cache".into(),
        r"%LOCALAPPDATA%\Feishu\logs".into(),
    ];
    let mut fs_media = Vec::new();
    for r in &feishu_roots {
        let b = r.to_string_lossy();
        fs_cache.push(format!(r"{}\Cache", b));
        fs_cache.push(format!(r"{}\Code Cache", b));
        fs_cache.push(format!(r"{}\GPUCache", b));
        fs_cache.push(format!(r"{}\logs", b));
        fs_cache.push(format!(r"{}\sdk_storage\*\log", b));
        fs_media.push(format!(r"{}\sdk_storage\*\resources\images", b));
        fs_media.push(format!(r"{}\sdk_storage\*\resources\videos", b));
        fs_media.push(format!(r"{}\sdk_storage\*\resources\files", b));
        fs_media.push(format!(r"{}\downloads", b));
    }
    push_cache(
        &mut specs,
        "deep_feishu_cache",
        "social",
        "飞书",
        "飞书界面缓存、着色器与运行日志",
        "safe",
        "飞书桌面端的网页/GPU 缓存与运行日志，不影响云端消息、文档与账号登录",
        fs_cache,
    );
    push_media(
        &mut specs,
        "deep_feishu_media",
        "飞书",
        "飞书本地缓存的图片、视频与下载文件",
        "飞书会话中自动拉取到本地的媒体与附件缓存（飞书消息均存云端，仍支持按时间筛选与回收站还原）",
        "也可以在飞书客户端内点击头像 → 设置 → 通用 → 清理缓存一键释放。",
        fs_media,
    );

    // 企业微信 & 钉钉 & 办公通讯
    let mut wxw_cache = vec![
        r"%APPDATA%\Tencent\WXWork\Log".into(),
        r"%APPDATA%\Tencent\WXWork\Temp".into(),
    ];
    let mut wxw_media = Vec::new();
    let mut wxw_db = Vec::new();
    for r in &wxwork_roots {
        let b = r.to_string_lossy();
        wxw_cache.push(format!(r"{}\*\Cache\WebCache", b));
        wxw_media.push(format!(r"{}\*\Cache\Image", b));
        wxw_media.push(format!(r"{}\*\Cache\Video", b));
        wxw_media.push(format!(r"{}\*\Cache\File", b));
        wxw_db.push(format!(r"{}\*\Data", b));
    }
    push_cache(
        &mut specs,
        "deep_wxwork_cache",
        "social",
        "企业微信",
        "企业微信日志与网页临时缓存",
        "safe",
        "仅清理运行日志和临时网页缓存，不影响工作消息与考勤配置",
        wxw_cache,
    );
    push_media(
        &mut specs,
        "deep_wxwork_media",
        "企业微信",
        "企业微信缓存图片、视频与文件",
        "企业微信接收的工作图片、视频与附件缓存（默认不勾选，强烈建议按 180/365 天筛选）",
        "清理前请确认重要办公文件已另存归档。",
        wxw_media,
    );
    push_db(
        &mut specs,
        "deep_wxwork_db",
        "企业微信",
        "企业微信本地聊天记录（可按需清空）",
        "存放企业微信本地聊天与工作台缓存数据库（默认不勾选）。确认无需保留旧记录且已退出企业微信时可手动勾选清理",
        "也可在企业微信 → 设置 → 文档/文件管理 → 清理缓存中按需处理。",
        wxw_db,
        vec![],
        6,
    );

    let mut ding_cache = vec![
        r"%APPDATA%\DingTalk\log".into(),
        r"%LOCALAPPDATA%\DingTalk\Cache".into(),
        r"%LOCALAPPDATA%\DingTalk\Code Cache".into(),
        r"%LOCALAPPDATA%\DingTalk\GPUCache".into(),
    ];
    let mut ding_media = Vec::new();
    for r in &ding_roots {
        let b = r.to_string_lossy();
        ding_cache.push(format!(r"{}\log", b));
        ding_cache.push(format!(r"{}\Cache", b));
        ding_media.push(format!(r"{}\*\Image", b));
        ding_media.push(format!(r"{}\*\Video", b));
        ding_media.push(format!(r"{}\*\File", b));
    }
    push_cache(
        &mut specs,
        "deep_dingtalk_cache",
        "social",
        "钉钉",
        "钉钉运行缓存与日志",
        "safe",
        "界面渲染缓存与日志，清理后不影响登录与云端记录",
        ding_cache,
    );
    push_media(
        &mut specs,
        "deep_dingtalk_media",
        "钉钉",
        "钉钉本地媒体与接收文件",
        "钉钉聊天本地缓存的图片、视频与附件（支持按时间筛选；确认窗内可一键切换移入回收站）",
        "也可在钉钉设置 → 通用 → 清理存储空间中管理。",
        ding_media,
    );

    push_cache(
        &mut specs,
        "deep_global_chat",
        "social",
        "办公与会议",
        "Discord / Slack / 腾讯会议运行缓存",
        "safe",
        "覆盖 Discord、Slack、腾讯会议、QQ 频道网页与 GPU 缓存及日志，不影响账号登录与会议记录（Telegram tdata 已受底层保护绝不触碰）",
        vec![
            r"%APPDATA%\discord\Cache".into(),
            r"%APPDATA%\discord\Code Cache".into(),
            r"%APPDATA%\discord\GPUCache".into(),
            r"%APPDATA%\Slack\Cache".into(),
            r"%APPDATA%\Slack\Code Cache".into(),
            r"%APPDATA%\Slack\GPUCache".into(),
            r"%APPDATA%\Slack\logs".into(),
            r"%APPDATA%\Tencent\WeMeet\Logs".into(),
            r"%APPDATA%\Tencent\WeMeet\Cache".into(),
            r"%APPDATA%\Tencent\WeMeet\Temp".into(),
            r"%APPDATA%\Tencent\WeMeet\Global\Logs".into(),
            r"%APPDATA%\Tencent\WeMeet\Global\Upgrade".into(),
            r"%LOCALAPPDATA%\Tencent\QQGuild\Cache".into(),
            r"%LOCALAPPDATA%\Tencent\QQGuild\Code Cache".into(),
            r"%LOCALAPPDATA%\Tencent\QQGuild\GPUCache".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_office_wps",
        "social",
        "WPS / Microsoft Office",
        "WPS / Office 运行缓存与日志",
        "safe",
        "仅清理软件界面与字体临时缓存（严禁触碰文档本体、模板与自动恢复备份）",
        vec![
            r"%APPDATA%\kingsoft\office6\cachedata".into(),
            r"%APPDATA%\kingsoft\wps\log".into(),
            r"%LOCALAPPDATA%\kingsoft\log".into(),
            r"%LOCALAPPDATA%\Microsoft\Office\16.0\Wef".into(),
            r"%LOCALAPPDATA%\Microsoft\Office\OTele".into(),
        ],
    );

    // ==================== 2. 主流浏览器 ====================
    push_cache(
        &mut specs,
        "deep_edge",
        "browser",
        "Microsoft Edge",
        "Edge 浏览器网页与脚本缓存",
        "safe",
        "仅清理网页图片、脚本与 GPU 缓存，绝不影响登录态、Cookie、密码与收藏夹",
        vec![
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\DawnWebGPUCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\DawnGraphiteCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Service Worker\CacheStorage".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\Service Worker\ScriptCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\component_crx_cache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\GrShaderCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\ShaderCache".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Crashpad".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_chrome",
        "browser",
        "Google Chrome",
        "Chrome 浏览器网页与脚本缓存",
        "safe",
        "仅清理网页与着色器缓存，绝不退出账号，不影响书签、扩展与历史记录",
        vec![
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\DawnWebGPUCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\DawnGraphiteCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Service Worker\CacheStorage".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\Service Worker\ScriptCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\component_crx_cache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\GrShaderCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\ShaderCache".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\Crashpad".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_firefox",
        "browser",
        "Firefox",
        "Firefox 浏览器离线缓存",
        "safe",
        "仅清理 cache2 与缩略图缓存，不影响登录状态、密码与书签",
        vec![
            r"%LOCALAPPDATA%\Mozilla\Firefox\Profiles\*\cache2".into(),
            r"%LOCALAPPDATA%\Mozilla\Firefox\Profiles\*\thumbnails".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_cn_browsers",
        "browser",
        "其他浏览器",
        "国产与其他主流浏览器缓存",
        "safe",
        "覆盖夸克、360、QQ 浏览器、RoxyBrowser、Brave、Opera、Vivaldi 等纯缓存目录，不影响账号密码",
        vec![
            r"%LOCALAPPDATA%\Quark\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\DawnWebGPUCache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\DawnGraphiteCache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\Service Worker\CacheStorage".into(),
            r"%LOCALAPPDATA%\Quark\User Data\component_crx_cache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\GrShaderCache".into(),
            r"%LOCALAPPDATA%\Quark\User Data\ShaderCache".into(),
            r"%APPDATA%\RoxyBrowser\Cache".into(),
            r"%APPDATA%\RoxyBrowser\Code Cache".into(),
            r"%APPDATA%\RoxyBrowser\GPUCache".into(),
            r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\360Chrome\Chrome\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\360ChromeX\Chrome\User Data\*\Cache".into(),
            r"%APPDATA%\360se6\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Tencent\QQBrowser\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Tencent\QQBrowser\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\Opera Software\Opera Stable\Cache".into(),
            r"%LOCALAPPDATA%\Vivaldi\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Vivaldi\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\SogouExplorer\Webkit\Cache".into(),
        ],
    );
    // 浏览器大站网页离线存储（WebStorage / IndexedDB）：常占数 GB，绝不碰密码/书签/Cookie，但网页应用本地草稿可能重置，默认不勾
    specs.push(DeepSpec {
        id: "deep_browser_webdata".into(),
        group: "browser",
        app_name: "Edge / Chrome / 夸克",
        kind: "web_data",
        name: "浏览器网站离线存储与大站数据库（WebStorage / IndexedDB）".into(),
        risk: "caution",
        why: "网页 3D 工具、视频站与在线应用缓存在本地的大体积离线数据（常占 3～10 GB）。清理绝不删密码、书签和登录 Cookie，但个别网页工具未同步的本地草稿可能重置（清理前请先关闭浏览器）".into(),
        guide: "默认不勾选；确认窗内可一键切换移入回收站，清理前先完全退出 Edge / Chrome 防止文件占用跳过。".into(),
        patterns: vec![
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\WebStorage".into(),
            r"%LOCALAPPDATA%\Microsoft\Edge\User Data\*\IndexedDB".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\WebStorage".into(),
            r"%LOCALAPPDATA%\Google\Chrome\User Data\*\IndexedDB".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\WebStorage".into(),
            r"%LOCALAPPDATA%\Quark\User Data\*\IndexedDB".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 10,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });

    // ==================== 3. 影音与创作 ====================
    push_cache(
        &mut specs,
        "deep_jianying",
        "media",
        "剪映专业版",
        "剪映特效与素材临时缓存",
        "suggest",
        "仅清理特效预览缓存、素材缓存与运行日志（严禁触碰剪映草稿工程与导出成品）",
        vec![
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\effect".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\material_cache".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\combination".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Log".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_adobe_cache",
        "media",
        "Adobe 创意套件",
        "Adobe Premiere / AE / PS 媒体与波形缓存",
        "suggest",
        "Adobe 剪辑与修图软件残留的 Media Cache / Peak Files（创作者电脑常占数十 GB，重新打开工程可自动重建）",
        vec![
            r"%APPDATA%\Adobe\Common\Media Cache Files".into(),
            r"%APPDATA%\Adobe\Common\Media Cache".into(),
            r"%APPDATA%\Adobe\Common\Peak Files".into(),
            r"%APPDATA%\Adobe\Common\Team Projects Cache".into(),
            r"%LOCALAPPDATA%\Adobe\Color\Cache".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_video_apps",
        "media",
        "视频客户端",
        "视频客户端页面与播放缓冲缓存",
        "safe",
        "覆盖 B 站、抖音、爱奇艺、腾讯视频、优酷界面与在线缓冲缓存，绝不删除你主动离线下载缓存的剧集或收藏",
        vec![
            r"%APPDATA%\bilibili\Cache".into(),
            r"%APPDATA%\bilibili\Code Cache".into(),
            r"%APPDATA%\bilibili\GPUCache".into(),
            r"%APPDATA%\bilibili\logs".into(),
            r"%APPDATA%\douyin\Cache".into(),
            r"%APPDATA%\douyin\Code Cache".into(),
            r"%APPDATA%\douyin\GPUCache".into(),
            r"%APPDATA%\douyin\logs".into(),
            r"%APPDATA%\Tencent\QQLive\Cache".into(),
            r"%APPDATA%\Tencent\QQLive\Log".into(),
            r"%APPDATA%\IQIYI Video\LStyle\Cache".into(),
            r"%APPDATA%\Youku\Cache".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_music_apps",
        "media",
        "音乐软件",
        "音乐软件在线试听缓存与日志",
        "suggest",
        "覆盖网易云、QQ 音乐、酷狗、汽水音乐在线听歌自动缓存的音频碎片与日志，联网播放可自动重新缓冲（不触碰已下载无损音乐库）",
        vec![
            r"%LOCALAPPDATA%\NetEase\CloudMusic\Cache".into(),
            r"%LOCALAPPDATA%\NetEase\CloudMusic\Log".into(),
            r"%APPDATA%\Tencent\QQMusic\Cache".into(),
            r"%APPDATA%\Tencent\QQMusic\Log".into(),
            r"%APPDATA%\KuGou8\Cache".into(),
            r"%APPDATA%\KuGou8\CefCache*".into(),
            r"%APPDATA%\KuGou8\OfflinePackage".into(),
            r"%LOCALAPPDATA%\SodaMusic\Cache".into(),
            r"%APPDATA%\SodaMusic\Cache".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_unity_cache",
        "media",
        "Unity / 游戏引擎",
        "Unity 本地渲染与资产包缓存（LocalLow / Local）",
        "suggest",
        "Unity 游戏与编辑器在 C 盘 LocalLow\\Unity\\Caches 沉淀的临时缓存，清理后需要时自动重新生成",
        vec![
            r"%USERPROFILE%\AppData\LocalLow\Unity\Caches".into(),
            r"%LOCALAPPDATA%\Unity\cache".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_creative_tools",
        "media",
        "Figma / OBS",
        "Figma 与 OBS 缓存及旧日志",
        "safe",
        "Figma 界面缓存与 OBS 历史推流/录屏诊断日志，不影响工程与录屏视频",
        vec![
            r"%APPDATA%\Figma\Cache".into(),
            r"%APPDATA%\Figma\Code Cache".into(),
            r"%APPDATA%\Figma\GPUCache".into(),
            r"%APPDATA%\obs-studio\logs".into(),
            r"%APPDATA%\obs-studio\crashes".into(),
        ],
    );

    // ==================== 4. 游戏与显卡 ====================
    let mut steam_cache = vec![r"%LOCALAPPDATA%\Steam\htmlcache".into()];
    let mut steam_dl = Vec::new();
    for lib in &steam_libs {
        let b = lib.to_string_lossy();
        steam_cache.push(format!(r"{}\logs", b));
        steam_cache.push(format!(r"{}\appcache\httpcache", b));
        steam_dl.push(format!(r"{}\steamapps\downloading", b));
    }
    push_cache(
        &mut specs,
        "deep_steam_cache",
        "game",
        "Steam",
        "Steam 商店网页缓存与运行日志",
        "safe",
        "Steam 内置浏览器缓存与跨盘库日志，绝不影响已装游戏与云存档",
        steam_cache,
    );
    if !steam_dl.is_empty() {
        specs.push(DeepSpec {
            id: "deep_steam_dl".into(),
            group: "game",
            app_name: "Steam",
            kind: "cache",
            name: "Steam 未完成下载残留（downloading）".into(),
            risk: "caution",
            why: "中断或残留的游戏更新临时文件；请确认当前没有游戏正在下载更新后再勾选".into(),
            guide: String::new(),
            patterns: steam_dl,
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            depth: 8,
            read_only: false,
            prefer_recycle: false,
            collect_age_buckets: false,
        });
    }
    push_cache(
        &mut specs,
        "deep_game_launchers",
        "game",
        "游戏启动器",
        "主流游戏启动器缓存与日志",
        "safe",
        "覆盖 Epic、WeGame、战网、Riot、EA、Ubisoft、米哈游启动器商店网页缓存、旧崩溃报告与日志，绝不触碰游戏本体与存档",
        vec![
            r"%LOCALAPPDATA%\EpicGamesLauncher\Saved\webcache".into(),
            r"%LOCALAPPDATA%\EpicGamesLauncher\Saved\webcache_4430".into(),
            r"%LOCALAPPDATA%\EpicGamesLauncher\Saved\Logs".into(),
            r"%LOCALAPPDATA%\EpicGamesLauncher\Saved\Crashes".into(),
            r"%APPDATA%\Tencent\WeGame\log".into(),
            r"%APPDATA%\Tencent\WeGame\cache".into(),
            r"%APPDATA%\Tencent\WeGame\temp".into(),
            r"%APPDATA%\Tencent\WeGame\qbcore*\cache".into(),
            r"%APPDATA%\Tencent\WeGame\qblink_update*".into(),
            r"%LOCALAPPDATA%\Battle.net\Cache".into(),
            r"%LOCALAPPDATA%\Riot Games\Riot Client\Logs".into(),
            r"%LOCALAPPDATA%\EADesktop\cache".into(),
            r"%LOCALAPPDATA%\Ubisoft Game Launcher\cache".into(),
            r"%APPDATA%\miHoYo\HYP\*\logs".into(),
            r"%LOCALAPPDATA%\miHoYo\HYP\*\webCaches".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_gpu_shader",
        "game",
        "显卡着色器",
        "显卡着色器、渲染缓存与旧驱动安装包",
        "safe",
        "覆盖 NVIDIA、AMD、Intel、DirectX 驱动编译生成的临时着色器缓存及 NVIDIA 旧版本下载安装包，清理后不影响当前驱动与游戏",
        vec![
            r"%LOCALAPPDATA%\D3DSCache".into(),
            r"%LOCALAPPDATA%\NVIDIA\DXCache".into(),
            r"%LOCALAPPDATA%\NVIDIA\GLCache".into(),
            r"%APPDATA%\NVIDIA\ComputeCache".into(),
            r"%LOCALAPPDATA%\NVIDIA Corporation\NV_Cache".into(),
            r"C:\ProgramData\NVIDIA Corporation\Downloader".into(),
            r"%LOCALAPPDATA%\AMD\DxCache".into(),
            r"%LOCALAPPDATA%\AMD\GLCache".into(),
            r"%LOCALAPPDATA%\Intel\ShaderCache".into(),
            r"%LOCALAPPDATA%\Intel\ShaderCache2".into(),
        ],
    );

    // ==================== 5. 网盘与下载 ====================
    push_cache(
        &mut specs,
        "deep_netdisk",
        "netdisk",
        "网盘与下载器",
        "网盘与下载器界面缓存及日志",
        "safe",
        "覆盖百度网盘、夸克网盘、阿里云盘、迅雷客户端网页缓存与日志，绝不影响云端数据与本地已下载文件",
        vec![
            r"%APPDATA%\baidu\BaiduNetdisk\logs".into(),
            r"%APPDATA%\baidu\BaiduNetdisk\Cache".into(),
            r"%LOCALAPPDATA%\QuarkCloudDrive\Cache".into(),
            r"%LOCALAPPDATA%\QuarkCloudDrive\Code Cache".into(),
            r"%LOCALAPPDATA%\QuarkCloudDrive\GPUCache".into(),
            r"%APPDATA%\aDrive\Cache".into(),
            r"%APPDATA%\aDrive\Code Cache".into(),
            r"%APPDATA%\aDrive\GPUCache".into(),
            r"%APPDATA%\aDrive\logs".into(),
            r"%LOCALAPPDATA%\Thunder\Cache".into(),
            r"%LOCALAPPDATA%\Thunder\Logs".into(),
            r"%LOCALAPPDATA%\Thunder Network\Thunder\Cache".into(),
            r"%LOCALAPPDATA%\Thunder Network\Thunder\Temp".into(),
            r"%APPDATA%\thunder\Cache".into(),
            r"%APPDATA%\thunder\Code Cache".into(),
            r"%APPDATA%\thunder\GPUCache".into(),
        ],
    );

    // 各盘符下载目录中 30 天以上的旧安装包（.exe / .msi / .msix / .iso / .apk）
    let mut dl_dirs: Vec<String> = Vec::new();
    if let Some(dl) = dirs::download_dir() {
        dl_dirs.push(dl.to_string_lossy().to_string());
    }
    for d in win::disks() {
        let drv = d.drive.to_ascii_uppercase();
        if drv != "C:" {
            for sub in ["Downloads", "Download", "下载"] {
                let cand = PathBuf::from(format!(r"{}\{}", drv, sub));
                if cand.is_dir() {
                    dl_dirs.push(cand.to_string_lossy().to_string());
                }
            }
        }
    }
    if !dl_dirs.is_empty() {
        specs.push(DeepSpec {
            id: "deep_old_installers".into(),
            group: "netdisk",
            app_name: "下载目录旧安装包",
            kind: "installer",
            name: "30 天前的软件安装包与镜像（.exe / .msi / .iso）".into(),
            risk: "caution",
            why: "下载目录中超过 30 天未动过的旧安装程序与系统镜像；装完软件后通常不再需要（确认窗内可一键切换移入回收站）".into(),
            guide: "若其中有绿色免安装软件或珍藏安装包，请先点击「打开文件夹」确认后再清理。".into(),
            patterns: dl_dirs,
            extensions: vec!["exe".into(), "msi".into(), "msix".into(), "iso".into(), "apk".into()],
            base_min_age_days: 30,
            min_age_hours: 0,
            depth: 3,
            read_only: false,
            prefer_recycle: true,
            collect_age_buckets: false,
        });
    }

    // ==================== 6. 开发与 AI 工具 ====================
    push_cache(
        &mut specs,
        "deep_ai_editors",
        "dev",
        "编辑器与笔记",
        "编辑器、AI 客户端与笔记软件内置缓存",
        "safe",
        "覆盖 VS Code、Cursor、Windsurf、Trae、WorkBuddy、ZCode、Obsidian、Notion 过期插件安装包、网页与 GPU 缓存及日志，不影响设置、插件、账号与笔记内容",
        vec![
            r"%APPDATA%\Code\Cache".into(),
            r"%APPDATA%\Code\CachedData".into(),
            r"%APPDATA%\Code\CachedExtensionVSIXs".into(),
            r"%APPDATA%\Code\Code Cache".into(),
            r"%APPDATA%\Code\GPUCache".into(),
            r"%APPDATA%\Code\logs".into(),
            r"%APPDATA%\Cursor\Cache".into(),
            r"%APPDATA%\Cursor\CachedData".into(),
            r"%APPDATA%\Cursor\CachedExtensionVSIXs".into(),
            r"%APPDATA%\Cursor\Code Cache".into(),
            r"%APPDATA%\Cursor\GPUCache".into(),
            r"%APPDATA%\Cursor\logs".into(),
            r"%APPDATA%\Windsurf\Cache".into(),
            r"%APPDATA%\Windsurf\CachedData".into(),
            r"%APPDATA%\Windsurf\Code Cache".into(),
            r"%APPDATA%\Windsurf\GPUCache".into(),
            r"%APPDATA%\Trae\Cache".into(),
            r"%APPDATA%\Trae\Code Cache".into(),
            r"%APPDATA%\Trae\GPUCache".into(),
            r"%APPDATA%\WorkBuddy\Cache".into(),
            r"%APPDATA%\WorkBuddy\Code Cache".into(),
            r"%APPDATA%\WorkBuddy\GPUCache".into(),
            r"%APPDATA%\WorkBuddy\logs".into(),
            r"%APPDATA%\ZCode\Cache".into(),
            r"%APPDATA%\ZCode\Code Cache".into(),
            r"%APPDATA%\ZCode\GPUCache".into(),
            r"%APPDATA%\ZCode\logs".into(),
            r"%APPDATA%\obsidian\Cache".into(),
            r"%APPDATA%\obsidian\Code Cache".into(),
            r"%APPDATA%\obsidian\GPUCache".into(),
            r"%APPDATA%\Notion\Cache".into(),
            r"%APPDATA%\Notion\Code Cache".into(),
            r"%APPDATA%\Notion\GPUCache".into(),
            r"%APPDATA%\Notion\Partitions\*\Cache".into(),
            r"%APPDATA%\Notion\Partitions\*\Code Cache".into(),
            r"%APPDATA%\Notion\Partitions\*\GPUCache".into(),
            r"%APPDATA%\Notion\Partitions\*\DawnWebGPUCache".into(),
            r"%APPDATA%\Notion\Partitions\*\DawnGraphiteCache".into(),
            r"%APPDATA%\Notion\Partitions\*\Service Worker\CacheStorage".into(),
            r"%APPDATA%\Antigravity\Cache".into(),
            r"%APPDATA%\Antigravity\CachedData".into(),
            r"%APPDATA%\Antigravity\Code Cache".into(),
            r"%APPDATA%\Antigravity\GPUCache".into(),
            r"%APPDATA%\Antigravity\logs".into(),
            r"%APPDATA%\orca\Cache".into(),
            r"%APPDATA%\orca\Code Cache".into(),
            r"%APPDATA%\orca\GPUCache".into(),
        ],
    );
    // AI CLI / Agent 长期积累的历史会话记忆、生成产物与调试日志（严禁碰 auth.json / config.toml / settings.json，单独归入 ai_data 绝不被批量聊天媒体连带勾选）
    specs.push(DeepSpec {
        id: "deep_ai_agent_history".into(),
        group: "dev",
        app_name: "Codex / Claude / WorkBuddy",
        kind: "ai_data",
        name: "AI 工具项目记忆、历史会话与产物（.codex / .claude / .workbuddy）".into(),
        risk: "caution",
        why: "Codex CLI、Claude Code、WorkBuddy 长期积累的旧对话上下文、项目记忆（.claude\\projects）、生成产物与日志；清理会丢失对应历史会话与项目记忆（登录凭据和配置受底层保护不会被删）".into(),
        guide: "默认绝不自动勾选、也不会被「全选聊天媒体」带走；可用顶部时间筛选仅清 90/180 天前旧记录，确认窗可一键改移入回收站。".into(),
        patterns: vec![
            r"%USERPROFILE%\.codex\sessions".into(),
            r"%USERPROFILE%\.codex\log".into(),
            r"%USERPROFILE%\.codex\tmp".into(),
            r"%USERPROFILE%\.codex\.tmp".into(),
            r"%USERPROFILE%\.codex\cache".into(),
            r"%USERPROFILE%\.codex\visualizations".into(),
            r"%USERPROFILE%\.codex\generated_images".into(),
            r"%USERPROFILE%\.claude\debug".into(),
            r"%USERPROFILE%\.claude\file-history".into(),
            r"%USERPROFILE%\.claude\todos".into(),
            r"%USERPROFILE%\.claude\projects".into(),
            r"%USERPROFILE%\.workbuddy\logs".into(),
            r"%USERPROFILE%\.workbuddy\cache".into(),
            r"%USERPROFILE%\.workbuddy\blobs".into(),
            r"%USERPROFILE%\.workbuddy-ai\logs".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: true,
    });
    specs.push(DeepSpec {
        id: "deep_antigravity_brain".into(),
        group: "dev",
        app_name: "Antigravity",
        kind: "ai_data",
        name: "Antigravity 历史任务记忆、截图与产物（.gemini\\antigravity\\brain）".into(),
        risk: "caution",
        why: "Antigravity 历次对话产生的历史文档、截图、录制与过程产物；清理将清空对应历史任务记忆（账号配置受底层保护不会被删）".into(),
        guide: "默认绝不自动勾选；建议用顶部时间筛选仅清 90/180 天前的早期任务产物，确认窗内可一键改移入回收站。".into(),
        patterns: vec![r"%USERPROFILE%\.gemini\antigravity\brain".into()],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: true,
    });
    specs.push(DeepSpec {
        id: "deep_dot_cache".into(),
        group: "dev",
        app_name: "本地模型与工具缓存（.cache）",
        kind: "model_cache",
        name: "本地大模型权重与通用下载缓存（%USERPROFILE%\\.cache）".into(),
        risk: "caution",
        why: "可能包含体积巨大的 HuggingFace / PyTorch / Whisper 本地模型权重与工具运行时缓存；删后需要重新下载（动辄数 GB～数十 GB），请按需手动勾选".into(),
        guide: "默认绝不勾选，也不会被「一键勾选建议清理」顺手选中；如需只删个别模型，可点「打开所在文件夹」手动挑删。".into(),
        patterns: vec![r"%USERPROFILE%\.cache".into()],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 10,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });
    specs.push(DeepSpec {
        id: "deep_playwright_browsers".into(),
        group: "dev",
        app_name: "Playwright / Chromium 快照",
        kind: "web_data",
        name: "自动化工具下载的独立浏览器内核（ms-playwright / chromium-snapshots）".into(),
        risk: "caution",
        why: "开发测试或 AI 浏览器工具单独下载的 Chromium 内核副本（常占 1 GB+）；平时不用相关工具可清理，需要时会自动重下".into(),
        guide: "不会影响你日常使用的 Edge / Chrome 浏览器；如近期要跑自动化脚本请先跳过。".into(),
        patterns: vec![
            r"%LOCALAPPDATA%\ms-playwright".into(),
            r"%USERPROFILE%\.chromium-browser-snapshots".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });
    push_cache(
        &mut specs,
        "deep_jetbrains",
        "dev",
        "JetBrains IDE",
        "JetBrains 系列索引与运行日志缓存",
        "suggest",
        "IDEA / PyCharm / WebStorm / RustRover 的本地缓存与旧日志，清理后下次打开项目会自动重建索引",
        vec![
            r"%LOCALAPPDATA%\JetBrains\*\caches".into(),
            r"%LOCALAPPDATA%\JetBrains\*\log".into(),
            r"%LOCALAPPDATA%\JetBrains\*\tmp".into(),
        ],
    );
    push_cache(
        &mut specs,
        "deep_pkg_caches",
        "dev",
        "开发包管理器",
        "开发包管理器下载缓存（已排除 pnpm / uv 硬链接仓）",
        "suggest",
        "覆盖 npm、Yarn、Bun、pip、Go、NuGet、Cargo 已下载的压缩包缓存（已排除 pnpm / uv 硬链接主仓，避免删后未释放真实磁盘空间），不影响当前项目依赖",
        vec![
            r"%LOCALAPPDATA%\npm-cache".into(),
            r"%LOCALAPPDATA%\Yarn\Cache".into(),
            r"%LOCALAPPDATA%\pnpm-cache".into(),
            r"%USERPROFILE%\.bun\install\cache".into(),
            r"%LOCALAPPDATA%\pip\cache".into(),
            r"%LOCALAPPDATA%\go-build".into(),
            r"%LOCALAPPDATA%\NuGet\v3-cache".into(),
            r"%USERPROFILE%\.cargo\registry\cache".into(),
        ],
    );
    let updater_dirs = crate::scan::discover_electron_updater_dirs();
    if !updater_dirs.is_empty() {
        push_cache(
            &mut specs,
            "deep_electron_updaters",
            "other_app",
            "桌面软件旧更新包",
            "C 盘软件自动更新残留安装包（*-updater）",
            "safe",
            "各类桌面应用更新完成后遗留在 AppData\\Local 的旧安装包（如 *-updater\\installer.exe / pending），删除完全不影响软件正常使用",
            updater_dirs,
        );
    }
    specs.push(DeepSpec {
        id: "deep_user_temp".into(),
        group: "other_app",
        app_name: "系统用户临时区",
        kind: "cache",
        name: "用户临时文件与崩溃转储（2 小时前）".into(),
        risk: "safe",
        why: "当前账户 Temp / CrashDumps / INetCache（仅清理 2 小时前的临时文件以防误删正在安装或编译中的文件；绝不碰 C:\\Windows）".into(),
        guide: String::new(),
        patterns: vec![
            r"%LOCALAPPDATA%\Temp".into(),
            r"%LOCALAPPDATA%\CrashDumps".into(),
            r"%LOCALAPPDATA%\Microsoft\Windows\INetCache".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 2,
        depth: 10,
        read_only: false,
        prefer_recycle: false,
        collect_age_buckets: false,
    });

    specs
}

/// 通用 Electron / Chromium 软件缓存自动嗅探：发现规则列表未覆盖的其他桌面应用纯缓存目录
fn discover_generic_electron_caches(
    already_covered: &HashSet<String>,
    matcher: &WhitelistMatcher,
    budget: Duration,
) -> Vec<DeepCleanItem> {
    let start = Instant::now();
    let mut out = Vec::new();
    let mut roots_to_probe: Vec<PathBuf> = Vec::new();
    for env_key in ["APPDATA", "LOCALAPPDATA"] {
        if let Ok(v) = std::env::var(env_key) {
            let p = PathBuf::from(v);
            if p.is_dir() && !has_reparse_ancestor_or_self(&p) {
                roots_to_probe.push(p);
            }
        }
    }
    if let Ok(up) = std::env::var("USERPROFILE") {
        let ll = PathBuf::from(up).join(r"AppData\LocalLow");
        if ll.is_dir() && !has_reparse_ancestor_or_self(&ll) {
            roots_to_probe.push(ll);
        }
    }
    const SKIP_VENDORS: &[&str] = &[
        "microsoft",
        "windows",
        "packages",
        "temp",
        "cleaner",
        "cleara",
        "io.github.privatevoidyou.cleara",
        "google",
        "mozilla",
        "bravesoftware",
        "tencent",
        "kingsoft",
        "larkshell",
        "feishu",
        "dingtalk",
        "code",
        "cursor",
        "windsurf",
        "trae",
        "obsidian",
        "notion",
        "discord",
        "slack",
        "figma",
        "bilibili",
        "douyin",
        "jianyingpro",
        "netease",
        "baidu",
        "quarkclouddrive",
        "quark",
        "adrive",
        "adobe",
        "jetbrains",
        "steam",
        "epicgameslauncher",
        "nvidia",
        "nvidia corporation",
        "amd",
        "intel",
        "d3dscache",
        "crashdumps",
        "pip",
        "uv",
        "npm-cache",
        "pnpm-cache",
        "pnpm",
        "yarn",
        "nuget",
        "go-build",
        "telegram desktop",
        "programs",
        "squirreltemp",
        "elevateddiagnostics",
        "unity",
        "kugou8",
        "thunder",
        "thunder network",
        "antigravity",
        "roxybrowser",
        "orca",
    ];
    const CACHE_SUBDIRS: &[&str] = &[
        "Cache",
        "Caches",
        "Code Cache",
        "GPUCache",
        "DawnWebGPUCache",
        "DawnGraphiteCache",
        "Crashpad",
        "logs",
        "Log",
    ];

    let mut seen_app: HashSet<String> = HashSet::new();
    for base in roots_to_probe {
        let Ok(rd) = std::fs::read_dir(&base) else { continue };
        for entry in rd.flatten() {
            if start.elapsed() > budget || out.len() >= 48 {
                break;
            }
            let app_dir = entry.path();
            if is_reparse_point(&app_dir) || !app_dir.is_dir() {
                continue;
            }
            let raw_name = entry.file_name().to_string_lossy().to_string();
            let low_name = raw_name.to_ascii_lowercase();
            if low_name.starts_with('.') || low_name.ends_with("-updater") || SKIP_VENDORS.contains(&low_name.as_str()) {
                continue;
            }
            if matcher.matches_fast(&app_dir) {
                continue;
            }
            let mut cache_dirs = Vec::new();
            for sub in CACHE_SUBDIRS {
                let c = app_dir.join(sub);
                if c.is_dir() && !is_reparse_point(&c) {
                    let key = canonical_key(&c);
                    if !already_covered.contains(&key) {
                        if let Some(cs) = strict_path_string(&c) {
                            if exec::forbidden_reason(&cs).is_none() {
                                cache_dirs.push(c);
                            }
                        }
                    }
                }
            }
            for container in ["Partitions", "User Data"] {
                let cdir = app_dir.join(container);
                if cdir.is_dir() && !is_reparse_point(&cdir) {
                    if let Ok(crd) = std::fs::read_dir(&cdir) {
                        for ce in crd.flatten().take(8) {
                            let cp = ce.path();
                            if !cp.is_dir() || is_reparse_point(&cp) {
                                continue;
                            }
                            for sub in ["Cache", "Code Cache", "GPUCache", "DawnWebGPUCache", "DawnGraphiteCache"] {
                                let c = cp.join(sub);
                                if c.is_dir() && !is_reparse_point(&c) {
                                    let key = canonical_key(&c);
                                    if !already_covered.contains(&key) {
                                        if let Some(cs) = strict_path_string(&c) {
                                            if exec::forbidden_reason(&cs).is_none() {
                                                cache_dirs.push(c);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if cache_dirs.is_empty() {
                continue;
            }
            let drv = drive_of(&app_dir);
            let scope_tag = canonical_key(&base);
            let dedup_key = format!("{}:{}:{}", drv, scope_tag, low_name);
            if seen_app.contains(&dedup_key) {
                continue;
            }
            let dummy = DeepSpec {
                id: String::new(),
                group: "other_app",
                app_name: "其他应用",
                kind: "cache",
                name: String::new(),
                risk: "suggest",
                why: String::new(),
                guide: String::new(),
                patterns: vec![],
                extensions: vec![],
                base_min_age_days: 0,
                min_age_hours: 0,
                depth: 6,
                read_only: false,
                prefer_recycle: false,
                collect_age_buckets: false,
            };
            let sync = SyncRootMatcher::current();
            let st = walk_deep_roots(&cache_dirs, &dummy, matcher, &sync, Duration::from_millis(600));
            if st.bytes < AUTO_CACHE_MIN_BYTES || st.files == 0 {
                continue;
            }
            seen_app.insert(dedup_key);
            let root_strs: Vec<String> = cache_dirs
                .iter()
                .filter_map(|p| strict_path_string(p))
                .collect();
            if root_strs.is_empty() {
                continue;
            }
            let safe_slug = sanitize_id_slug(&format!("{}|{}", scope_tag, low_name));
            let primary_path = st
                .root_stats
                .first()
                .map(|r| r.path.clone())
                .unwrap_or_else(|| root_strs[0].clone());
            out.push(DeepCleanItem {
                id: format!("deep_auto_{}_{}", safe_slug, drive_tag(&drv)),
                group: "other_app".into(),
                app_name: raw_name.clone(),
                kind: "cache".into(),
                drive: drv,
                name: format!("{} 自动识别缓存（Cache / GPUCache）", raw_name),
                tot: fmt_size(st.bytes),
                mb: to_mb(st.bytes),
                files: st.files,
                risk: "suggest".into(),
                path: primary_path,
                roots: root_strs,
                root_stats: st.root_stats,
                parent_group: String::new(),
                extensions: vec![],
                base_min_age_days: 0,
                min_age_hours: 0,
                max_depth: 6,
                acc: rel_time(st.last),
                why: "自动嗅探到的桌面软件 Chromium/Electron 纯渲染与脚本缓存，不影响账号与用户数据".into(),
                read_only: false,
                prefer_recycle: false,
                guide: String::new(),
                age_buckets: None,
                samples: st.samples,
            });
        }
    }
    out
}

fn is_internal_game_subdir(seg_low: &str) -> bool {
    matches!(
        seg_low,
        "rez"
            | "game"
            | "data"
            | "final"
            | "champions"
            | "maps"
            | "levels"
            | "content"
            | "paks"
            | "pak"
            | "streamingassets"
            | "assetbundles"
            | "bundles"
            | "cookedpc"
            | "binaries"
            | "win64"
            | "win32"
            | "packs"
            | "archives"
            | "resources"
            | "res"
            | "client"
            | "sound"
            | "audio"
    ) || seg_low.ends_with("_data")
}

/// 识别游戏核心资源包（如 CF .rez、英雄联盟 .wad.client、UE .pak/.ucas、Unity .assets 等）及虚拟机磁盘镜像（.vhdx/.vmdk），
/// 返回 (保护类别说明, 归属软件/游戏名, 聚合根目录)，将其归组为只读保护卡片，严防小白误勾删崩游戏或子系统。
fn classify_protected_big_asset(path: &Path) -> Option<(&'static str, String, PathBuf)> {
    let fname_low = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let ext_low = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    // 1. 虚拟机 / WSL2 / Docker 虚拟磁盘镜像（一旦误删整个子系统或虚拟机数据全灭）
    if matches!(
        ext_low.as_str(),
        "vhdx" | "vhd" | "vmdk" | "vdi" | "qcow2" | "nvram"
    ) {
        let dir = path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| path.to_path_buf());
        let app_nm = dir
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("虚拟磁盘镜像")
            .to_string();
        return Some(("虚拟机 / 子系统磁盘镜像", app_nm, dir));
    }

    // 2. 游戏引擎与软件核心数据包后缀或已知游戏目录结构
    let is_core_game_ext = fname_low.ends_with(".wad.client")
        || matches!(
            ext_low.as_str(),
            "rez"
                | "pak"
                | "ucas"
                | "utoc"
                | "vpk"
                | "gcf"
                | "ncf"
                | "mpq"
                | "bsa"
                | "ba2"
                | "rpf"
                | "forge"
                | "pck"
                | "cas"
                | "sb"
                | "asar"
                | "assets"
                | "ress"
                | "sharedassets"
        );

    let full_low = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    let has_game_dir_marker = [
        "\\wegameapps\\",
        "\\rail_apps\\",
        "\\epic games\\",
        "\\riot games\\",
        "\\league of legends\\",
        "\\英雄联盟\\",
        "\\穿越火线\\",
        "\\crossfire\\",
        "\\genshin impact\\",
        "\\原神\\",
        "\\star rail\\",
        "\\崩坏",
        "\\绝区零",
        "\\wuthering waves\\",
        "\\鸣潮\\",
        "\\battle.net\\",
        "\\ubisoft game launcher\\",
        "\\ea games\\",
        "\\origin games\\",
        "\\gog galaxy\\",
        "\\xboxgames\\",
        "\\streamingassets\\",
        "\\paks\\",
    ]
    .iter()
    .any(|m| full_low.contains(m))
        || path
            .ancestors()
            .skip(1)
            .any(|a| {
                a.file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase().ends_with("_data"))
                    .unwrap_or(false)
            });

    let is_bundle_in_game =
        has_game_dir_marker && matches!(ext_low.as_str(), "bundle" | "resource" | "bin" | "dat" | "wad");

    if !is_core_game_ext && !is_bundle_in_game {
        return None;
    }

    // 向上折叠内部引擎子目录（如 E:\英雄联盟\LOL(26)\Game\DATA\FINAL\Champions -> E:\英雄联盟\LOL(26)）
    let mut group_dir = path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| path.to_path_buf());
    while let Some(parent) = group_dir.parent() {
        // 至少保留盘符下的一级具体游戏目录（如 E:\CF 或 E:\CF\穿越火线），绝不退化到 E:\
        if parent.parent().is_none() {
            break;
        }
        let seg_low = group_dir
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if is_internal_game_subdir(&seg_low) {
            group_dir = parent.to_path_buf();
        } else {
            break;
        }
    }

    let app_nm = group_dir
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("游戏或软件数据")
        .to_string();
    Some(("游戏 / 软件核心资源包", app_nm, group_dir))
}

fn is_download_installer(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    if !matches!(ext.to_ascii_lowercase().as_str(), "exe" | "msi" | "msix" | "msixbundle") {
        return false;
    }
    let low = path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    low.contains("\\downloads\\")
        || low.contains("\\download\\")
        || low.contains("\\下载\\")
        || low.contains("\\浏览器下载\\")
}

/// 跨全部本地固定盘符扫描大文件（≥ 200 MB），严禁进入系统盘管理员目录；
/// 自动识别游戏核心资源包（.rez/.wad.client/.pak 等）与虚拟磁盘（.vhdx/.vmdk）归组为只读保护卡片，防止小白误删。
fn scan_all_drives_big_files(
    matcher: &WhitelistMatcher,
    per_drive_budget: Duration,
) -> (Vec<DeepCleanItem>, bool) {
    #[derive(Default)]
    struct ProtectedAssetGroup {
        kind_label: &'static str,
        app_name: String,
        drive: String,
        dir_str: String,
        bytes: u64,
        files: u64,
        last: Option<SystemTime>,
        matched_files: Vec<String>,
        top_files: Vec<(u64, String)>,
    }

    let mut out = Vec::new();
    let mut protected_groups: BTreeMap<String, ProtectedAssetGroup> = BTreeMap::new();
    let mut any_truncated = false;
    let sys_drv = std::env::var("SystemDrive")
        .ok()
        .filter(|s| s.len() == 2 && s.as_bytes()[1] == b':')
        .unwrap_or_else(|| "C:".into())
        .to_ascii_uppercase();

    let steam_common: Vec<String> = win::steam_libraries()
        .into_iter()
        .map(|lib| canonical_key(&lib.join("steamapps").join("common")))
        .collect();
    let app_roots = crate::chat::installed_app_roots_pub();
    let sync = SyncRootMatcher::current();

    let disks = win::disks();
    for d in disks {
        let drv = d.drive.to_ascii_uppercase();
        let start = Instant::now();
        let mut scan_roots: Vec<PathBuf> = Vec::new();
        if drv == sys_drv {
            if let Ok(home) = std::env::var("USERPROFILE") {
                let hp = PathBuf::from(home);
                if hp.is_dir() && !has_reparse_ancestor_or_self(&hp) {
                    scan_roots.push(hp);
                }
            }
        } else {
            let root = PathBuf::from(format!("{}\\", drv));
            if root.is_dir() && !has_reparse_ancestor_or_self(&root) {
                scan_roots.push(root);
            }
        }

        let mut hits: Vec<(PathBuf, u64, Option<SystemTime>)> = Vec::new();
        let mut seen = 0u64;
        for root in scan_roots {
            let walker = WalkDir::new(&root)
                .max_depth(7)
                .follow_links(false)
                .follow_root_links(false)
                .into_iter()
                .filter_entry(|e| {
                    let ep = e.path();
                    if entry_is_reparse(e) || sync.matches_fast(ep) || matcher.matches_fast(ep) {
                        return false;
                    }
                    if e.depth() > 0 && e.file_type().is_dir() {
                        let nm = e.file_name().to_string_lossy().to_ascii_lowercase();
                        if matches!(
                            nm.as_str(),
                            "$recycle.bin"
                                | "system volume information"
                                | "windows"
                                | "program files"
                                | "program files (x86)"
                                | "programdata"
                                | "recovery"
                                | "efi"
                                | "boot"
                                | "node_modules"
                                | ".git"
                                | ".cargo"
                                | ".rustup"
                                | "appdata"
                                | "db_storage"
                                | "nt_db"
                                | "steamapps"
                                | "windowsapps"
                                | "wechat files"
                                | "xwechat_files"
                                | "tencent files"
                                | ".cache"
                                | ".gemini"
                                | ".codex"
                                | ".claude"
                        ) {
                            return false;
                        }
                        if let Some(s) = strict_path_string(ep) {
                            if exec::forbidden_reason_clean_fast(&s).is_some()
                                || crate::chat::is_installed_app_root(&s, &app_roots)
                            {
                                return false;
                            }
                            let low_dir = s.trim_end_matches('\\').to_ascii_lowercase();
                            if steam_common.iter().any(|sc| low_dir.starts_with(sc)) {
                                return false;
                            }
                        }
                    }
                    true
                });

            for entry in walker.filter_map(|e| e.ok()) {
                seen += 1;
                if (seen & 255) == 0 && start.elapsed() > per_drive_budget {
                    any_truncated = true;
                    break;
                }
                if !entry.file_type().is_file() || entry.path_is_symlink() {
                    continue;
                }
                let ep = entry.path();
                let Some(s) = strict_path_string(ep) else {
                    continue;
                };
                if exec::forbidden_reason_clean_fast(&s).is_some() || is_chat_db_path(ep) {
                    continue;
                }
                let Ok(md) = entry.metadata() else {
                    continue;
                };
                let attrs = md.file_attributes();
                if (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(attrs) {
                    continue;
                }
                let sz = md.len();
                if sz < DEEP_BIG_MIN_BYTES {
                    continue;
                }
                let mtime = md.modified().ok();
                if let Some((kind_label, app_nm, grp_dir)) = classify_protected_big_asset(ep) {
                    let grp_str = strict_path_string(&grp_dir)
                        .unwrap_or_else(|| grp_dir.to_string_lossy().to_string());
                    let key = format!("{}:{}", drv, grp_str.to_ascii_lowercase());
                    let g = protected_groups.entry(key).or_insert_with(|| ProtectedAssetGroup {
                        kind_label,
                        app_name: app_nm,
                        drive: drv.clone(),
                        dir_str: grp_str,
                        ..Default::default()
                    });
                    g.bytes = g.bytes.saturating_add(sz);
                    g.files = g.files.saturating_add(1);
                    g.matched_files.push(s.clone());
                    g.last = match (g.last, mtime) {
                        (Some(a), Some(b)) => Some(a.max(b)),
                        (Some(a), None) => Some(a),
                        (None, b) => b,
                    };
                    push_top_file(&mut g.top_files, sz, || {
                        format_sample_with_size(&grp_dir, ep, sz, false)
                    });
                    continue;
                }
                // 避免与 deep_old_installers 重复统计下载目录中超过 30 天的旧安装包
                if is_download_installer(ep) {
                    let age_secs = mtime
                        .and_then(|t| SystemTime::now().duration_since(t).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    if age_secs >= 30 * SECS_DAY {
                        continue;
                    }
                }
                hits.push((ep.to_path_buf(), sz, mtime));
            }
        }

        hits.sort_by(|a, b| b.1.cmp(&a.1));
        hits.truncate(32);
        for (idx, (p, bytes, mtime)) in hits.into_iter().enumerate() {
            let Some(p_str) = strict_path_string(&p) else {
                continue;
            };
            let parent_dir = p
                .parent()
                .and_then(strict_path_string)
                .unwrap_or_else(|| format!("{}\\", drv));
            let parent_leaf = Path::new(&parent_dir)
                .file_name()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{} 盘根目录", drv));
            let fname = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| p_str.clone());
            let is_inst = is_download_installer(&p);
            out.push(DeepCleanItem {
                id: format!("deep_big_{}_{}", drive_tag(&drv), idx),
                group: if is_inst { "netdisk".into() } else { "big".into() },
                app_name: parent_leaf,
                kind: if is_inst { "installer".into() } else { "big_file".into() },
                drive: drv.clone(),
                name: fname.clone(),
                tot: fmt_size(bytes),
                mb: to_mb(bytes),
                files: 1,
                risk: "caution".into(),
                path: p_str.clone(),
                roots: vec![p_str],
                root_stats: vec![],
                parent_group: parent_dir,
                extensions: vec![],
                base_min_age_days: 0,
                min_age_hours: 0,
                max_depth: 1,
                acc: rel_time(mtime),
                why: if is_inst {
                    format!("下载目录中的大型安装包（{}），若软件已安装完毕可安全清理释放空间", fmt_size(bytes))
                } else {
                    format!(
                        "{} 盘超过 200 MB 的本地大文件（已自动排除系统目录与游戏本体），请确认不再需要后再勾选",
                        drv
                    )
                },
                read_only: false,
                prefer_recycle: true,
                guide: "建议先点击「打开所在文件夹」核实文件用途；确认窗内可一键切换「移入回收站」以便随时反悔。".into(),
                age_buckets: None,
                samples: vec![format!("{} ({})", fname, fmt_size(bytes))],
            });
        }
    }

    for (idx, (_, mut pg)) in protected_groups.into_iter().enumerate() {
        pg.top_files.sort_by(|a, b| b.0.cmp(&a.0));
        let samples: Vec<String> = pg.top_files.into_iter().map(|(_, s)| s).collect();
        let rs = DeepRootStat {
            label: short_root_label(&pg.dir_str),
            path: pg.dir_str.clone(),
            bytes: pg.bytes,
            files: pg.files,
            size_text: fmt_size(pg.bytes),
        };
        out.push(DeepCleanItem {
            id: format!("deep_gamebody_{}_{}", drive_tag(&pg.drive), idx),
            group: "game".into(),
            app_name: pg.app_name.clone(),
            kind: "game_body".into(),
            drive: pg.drive,
            name: format!("{} · {}（已保护）", pg.app_name, pg.kind_label),
            tot: fmt_size(pg.bytes),
            mb: to_mb(pg.bytes),
            files: pg.files,
            risk: "ban".into(),
            path: pg.dir_str.clone(),
            roots: pg.matched_files,
            root_stats: vec![rs],
            parent_group: String::new(),
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            max_depth: 1,
            acc: rel_time(pg.last),
            why: format!(
                "已自动识别为{}（共 {} 个大资源包/镜像文件），删除会导致对应游戏或虚拟机无法启动；如确认解锁清理，仅会删除列出的这 {} 个识别文件，绝不牵连同目录其他文件",
                pg.kind_label, pg.files, pg.files
            ),
            read_only: true,
            prefer_recycle: true,
            guide: "建议优先前往左侧「软件卸载」或启动器完整卸载；如确需手动删这几个大包，解锁后仅会移除对应识别文件。".into(),
            age_buckets: None,
            samples,
        });
    }

    (out, any_truncated)
}

/// 执行全盘深度扫描（多线程有界并发，支持实时进度回调）
pub fn run_deep_scan(
    emit: &(dyn Fn(&str, usize, usize) + Sync),
    whitelist: &[String],
) -> DeepScanResult {
    let t0 = Instant::now();
    let specs = build_deep_specs();
    let total = specs.len() + 2;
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

    // 跨全部本地盘符扫描大文件
    let (big_items, big_tr) = scan_all_drives_big_files(&matcher, Duration::from_secs(5));
    if big_tr {
        truncated.store(true, Ordering::Relaxed);
    }
    report("全盘大文件");

    let mut all = items.into_inner().unwrap_or_else(|e| e.into_inner());
    all.extend(auto_items);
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
                "chat_media" | "chat_db" | "ai_data" | "model_cache" | "web_data" => chat_media_mb += it.mb,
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
                    "chat_media" | "chat_db" | "ai_data" | "model_cache" | "web_data" => dsum.media_mb += it.mb,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random_token_hex;

    #[test]
    fn deep_specs_never_touch_system_admin_paths() {
        let specs = build_deep_specs();
        assert!(specs.len() >= 15);
        for sp in specs {
            if sp.read_only {
                continue;
            }
            for pat in &sp.patterns {
                let low = pat.to_ascii_lowercase();
                assert!(
                    !low.starts_with(r"c:\windows")
                        && !low.starts_with(r"c:\programdata\microsoft")
                        && !low.starts_with(r"c:\programdata\package cache")
                        && !low.starts_with(r"c:\program files\windows"),
                    "深度规则 {} 严禁指向 Windows 系统组件目录 {}",
                    sp.id,
                    pat
                );
            }
        }
    }

    #[test]
    fn deep_chat_media_never_enumerates_db_and_respects_read_only() {
        let dir = std::env::temp_dir().join(format!("cleaner-deep-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let img = dir.join("photo.jpg");
        let db = dir.join("MicroMsg.db");
        std::fs::write(&img, vec![1u8; 4096]).unwrap();
        std::fs::write(&db, vec![2u8; 4096]).unwrap();

        let media_item = DeepCleanItem {
            id: "test_media".into(),
            group: "social".into(),
            app_name: "微信".into(),
            kind: "chat_media".into(),
            drive: drive_of(&dir),
            name: "测试媒体".into(),
            tot: "4.0 KB".into(),
            mb: 0.01,
            files: 1,
            risk: "caution".into(),
            path: dir.to_string_lossy().to_string(),
            roots: vec![dir.to_string_lossy().to_string()],
            root_stats: vec![],
            parent_group: String::new(),
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            max_depth: 10,
            acc: "今天".into(),
            why: "test".into(),
            read_only: false,
            prefer_recycle: true,
            guide: String::new(),
            age_buckets: None,
            samples: vec![],
        };
        let files = files_for_deep_item(&media_item, 0, &[], None);
        assert_eq!(files.len(), 1);
        assert!(files[0].0.ends_with("photo.jpg"));

        // 90 天过滤应跳过刚刚新建的文件
        let old_only = files_for_deep_item(&media_item, 90, &[], None);
        assert!(old_only.is_empty());

        // 只读数据库条目永远返回空列表
        let mut ro_item = media_item.clone();
        ro_item.read_only = true;
        ro_item.kind = "protected_db".into();
        assert!(files_for_deep_item(&ro_item, 0, &[], None).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn top_samples_sort_descending_and_game_assets_are_locked() {
        // 1. 验证 CF .rez、英雄联盟 .wad.client、UE .pak、WSL .vhdx 均被识别为受保护本体并折叠到游戏根目录
        let cf = classify_protected_big_asset(Path::new(r"E:\CF\穿越火线\rez\RF401.REZ")).unwrap();
        assert_eq!(cf.1, "穿越火线");
        assert_eq!(cf.2, PathBuf::from(r"E:\CF\穿越火线"));

        let lol = classify_protected_big_asset(Path::new(
            r"E:\英雄联盟\LOL(26)\Game\DATA\FINAL\Champions\Aatrox.wad.client",
        ))
        .unwrap();
        assert_eq!(lol.1, "LOL(26)");
        assert_eq!(lol.2, PathBuf::from(r"E:\英雄联盟\LOL(26)"));

        let wsl = classify_protected_big_asset(Path::new(r"D:\WSL\Ubuntu\ext4.vhdx")).unwrap();
        assert!(wsl.0.contains("镜像"));

        assert!(classify_protected_big_asset(Path::new(r"D:\Downloads\movie_4k.mp4")).is_none());

        // 2. 验证 walk_deep_roots 按文件真实大小降序取 Top 5，且最大根目录排第一（彻底修复 1.32GB 只显示 190KB 的问题）
        let base = std::env::temp_dir().join(format!("cleaner-top5-{}", random_token_hex()));
        let r_small = base.join("wxid_empty").join("msg").join("file");
        let r_big = base.join("wxid_main").join("msg").join("file");
        std::fs::create_dir_all(&r_small).unwrap();
        std::fs::create_dir_all(&r_big).unwrap();
        std::fs::write(r_small.join("tiny.txt"), vec![1u8; 512]).unwrap();
        std::fs::write(r_big.join("small_1.bin"), vec![2u8; 1024]).unwrap();
        std::fs::write(r_big.join("huge_video.mp4"), vec![3u8; 64 * 1024]).unwrap();
        std::fs::write(r_big.join("mid_archive.zip"), vec![4u8; 16 * 1024]).unwrap();

        assert_eq!(
            extract_social_account(Path::new(r"D:\xwechat_files\wxid_main\msg\file")).as_deref(),
            Some("wxid_main")
        );

        let spec = DeepSpec {
            id: "test_wx".into(),
            group: "social",
            app_name: "微信",
            kind: "chat_media",
            name: "测试微信文件".into(),
            risk: "caution",
            why: String::new(),
            guide: String::new(),
            patterns: vec![],
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            depth: 6,
            read_only: false,
            prefer_recycle: true,
            collect_age_buckets: true,
        };
        let matcher = WhitelistMatcher::compile(&[]);
        let sync = SyncRootMatcher::current();
        let sum = walk_deep_roots(&[r_small.clone(), r_big.clone()], &spec, &matcher, &sync, Duration::from_secs(3));
        assert_eq!(sum.root_stats.len(), 2);
        assert!(sum.root_stats[0].path.ends_with(r"wxid_main\msg\file"));
        assert!(sum.samples[0].contains("huge_video.mp4"));
        assert!(sum.samples[1].contains("mid_archive.zip"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sanitize_slug_distinguishes_cjk_and_high_impact_specs_are_split() {
        let s1 = sanitize_id_slug("腾讯文档");
        let s2 = sanitize_id_slug("网易邮箱");
        assert_ne!(s1, s2, "等长中文目录名不能碰撞为相同 ID");

        let specs = build_deep_specs();
        let ai_hist = specs.iter().find(|s| s.id == "deep_ai_agent_history").unwrap();
        assert_eq!(ai_hist.kind, "ai_data");
        let dot_cache = specs.iter().find(|s| s.id == "deep_dot_cache").unwrap();
        assert_eq!(dot_cache.kind, "model_cache");
        assert_eq!(dot_cache.risk, "caution");
        let user_temp = specs.iter().find(|s| s.id == "deep_user_temp").unwrap();
        assert!(user_temp.min_age_hours >= 2);

        // 解锁 game_body 时仅删除 roots 中精确命中的大资源文件，绝不波及同目录其他文件
        let dir = std::env::temp_dir().join(format!("cleaner-game-roots-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let pak = dir.join("game_chunk.pak");
        let save = dir.join("user_save.dat");
        std::fs::write(&pak, vec![1u8; 4096]).unwrap();
        std::fs::write(&save, vec![2u8; 4096]).unwrap();
        let gb_item = DeepCleanItem {
            id: "deep_game_body_test".into(),
            group: "big".into(),
            app_name: "测试游戏".into(),
            kind: "game_body".into(),
            drive: drive_of(&dir),
            name: "测试游戏大包".into(),
            tot: "4.0 KB".into(),
            mb: 0.01,
            files: 1,
            risk: "caution".into(),
            path: dir.to_string_lossy().to_string(),
            roots: vec![pak.to_string_lossy().to_string()],
            root_stats: vec![],
            parent_group: String::new(),
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            max_depth: 10,
            acc: "今天".into(),
            why: "test".into(),
            read_only: true,
            prefer_recycle: true,
            guide: String::new(),
            age_buckets: None,
            samples: vec![],
        };
        let matcher = WhitelistMatcher::compile(&[]);
        let sync = SyncRootMatcher::current();
        assert!(files_for_deep_item_with_ctx(&gb_item, 0, &matcher, &sync, false, None).is_empty());
        let unlocked = files_for_deep_item_with_ctx(&gb_item, 0, &matcher, &sync, true, None);
        assert_eq!(unlocked.len(), 1);
        assert!(unlocked[0].0.ends_with("game_chunk.pak"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
