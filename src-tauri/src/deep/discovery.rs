//! 通用 Electron / WebView2 缓存自动嗅探与全盘大文件 / 受保护资产识别。

use super::specs::DeepSpec;
use super::{
    drive_of, drive_tag, format_sample_with_size, is_chat_db_path, push_top_file,
    sanitize_id_slug, short_root_label, walk_deep_roots, AUTO_CACHE_MIN_BYTES, DEEP_BIG_MIN_BYTES,
    FILE_ATTRIBUTE_REPARSE_POINT, SECS_DAY,
};
use crate::exec;
use crate::model::{DeepCleanItem, DeepRootStat};
use crate::util::{
    canonical_key, entry_is_reparse, fmt_size, has_reparse_ancestor_or_self, is_cloud_attr,
    rel_time, strict_path_string, to_mb, SyncRootMatcher, WhitelistMatcher,
};
use crate::win;
use std::collections::{BTreeMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use walkdir::WalkDir;
/// 通用 Electron / Chromium 软件缓存自动嗅探：发现规则列表未覆盖的其他桌面应用纯缓存目录
pub(super) fn discover_generic_electron_caches(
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
    let candidates =
        crate::mass_rules::discover_two_level_app_candidates(&roots_to_probe, SKIP_VENDORS, matcher);
    let mut seen_app: HashSet<String> = HashSet::new();
    for (raw_name, app_dir) in candidates {
        if start.elapsed() > budget || out.len() >= 48 {
            break;
        }
        let cache_dirs = crate::mass_rules::collect_app_cache_subdirs(&app_dir, already_covered, true);
        if cache_dirs.is_empty() {
            continue;
        }
        let drv = drive_of(&app_dir);
        let scope_tag = canonical_key(&app_dir);
        let dedup_key = format!("{}:{}", drv, scope_tag);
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
        let safe_slug = sanitize_id_slug(&scope_tag);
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
            name: format!("{} 界面与运行缓存", raw_name),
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
            why: "自动识别的软件界面渲染、网页内核（含 WebView2）与临时运行缓存，不影响账号登录与个人数据".into(),
            read_only: false,
            prefer_recycle: false,
            guide: String::new(),
            age_buckets: None,
            samples: st.samples,
        });
    }
    out
}

pub(super) fn is_internal_game_subdir(seg_low: &str) -> bool {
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
pub(super) fn classify_protected_big_asset(path: &Path) -> Option<(&'static str, String, PathBuf)> {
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

pub(super) fn is_download_installer(path: &Path) -> bool {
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
pub(super) fn scan_all_drives_big_files(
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
                // 避免与 deep_old_installers 或 deep_dup_installers 重复统计下载目录中的旧安装包与重复副本
                if is_download_installer(ep) {
                    if ep
                        .file_name()
                        .and_then(|s| s.to_str())
                        .map(is_duplicate_installer_filename)
                        .unwrap_or(false)
                    {
                        continue;
                    }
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

/// 精准识别浏览器反复下载产生的重复安装包副本（如 WeChatSetup (1).exe、QQ（2）.msi、WPS - 副本.exe），绝不误命中 (x64)/(64-bit) 等正常架构名
pub(super) fn is_duplicate_installer_filename(file_name: &str) -> bool {
    let p = Path::new(file_name.trim());
    let Some(ext) = p.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    let ext_low = ext.to_ascii_lowercase();
    if !matches!(ext_low.as_str(), "exe" | "msi" | "msix" | "msixbundle" | "cab") {
        return false;
    }
    let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    let s = stem.trim();
    if s.len() < 4 {
        return false;
    }
    let low = s.to_ascii_lowercase();
    // 1) " - 副本" / "-副本" / " - copy" / "_copy"（含可选尾部 "(2)"）
    for marker in [" - 副本", "-副本", " 副本", " - copy", "_copy"] {
        if low.ends_with(marker) {
            return true;
        }
        if let Some(pos) = low.rfind(marker) {
            let tail = s[pos + marker.len()..].trim();
            if tail.starts_with('(') && tail.ends_with(')') {
                let inner = &tail[1..tail.len() - 1];
                if !inner.is_empty() && inner.len() <= 2 && inner.chars().all(|c| c.is_ascii_digit()) {
                    return true;
                }
            }
        }
    }
    // 2) 末尾 "(1)" .. "(99)" 或全角 "（1）" .. "（99）"
    if let Some(open) = s.rfind('(') {
        if s.ends_with(')') && open > 0 {
            let inner = &s[open + 1..s.len() - 1];
            if !inner.is_empty() && inner.len() <= 2 && inner.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    if let Some(open) = s.rfind('（') {
        if s.ends_with('）') && open > 0 {
            let inner = &s[open + '（'.len_utf8()..s.len() - '）'.len_utf8()];
            if !inner.is_empty() && inner.len() <= 2 && inner.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

/// 扫描下载文件夹与桌面中反复下载留下的同名安装包副本（不受 30 天或 200 MB 门槛限制，优先移入回收站）
pub(super) fn discover_duplicate_download_installers(
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
) -> Vec<DeepCleanItem> {
    const MIN_DUP_BYTES: u64 = 512 * 1024;
    let mut scan_roots: Vec<PathBuf> = Vec::new();
    let mut seen_roots: HashSet<String> = HashSet::new();
    let mut push_root = |p: PathBuf| {
        if !p.is_dir() || has_reparse_ancestor_or_self(&p) || sync.matches_strict(&p) || matcher.matches_strict(&p) {
            return;
        }
        let k = canonical_key(&p);
        if seen_roots.insert(k) {
            scan_roots.push(p);
        }
    };

    if let Some(dl) = dirs::download_dir() {
        push_root(dl);
    }
    if let Some(desk) = dirs::desktop_dir() {
        push_root(desk);
    }
    for d in win::disks() {
        let drv = d.drive.to_ascii_uppercase();
        if drv != "C:" {
            for sub in ["Downloads", "Download", "下载"] {
                let cand = PathBuf::from(format!(r"{}\{}", drv, sub));
                if cand.is_dir() {
                    push_root(cand);
                }
            }
        }
    }

    #[derive(Default)]
    struct DupDriveBucket {
        files: Vec<(String, u64, String)>,
        total_bytes: u64,
        last: Option<SystemTime>,
    }

    let mut by_drive: BTreeMap<String, DupDriveBucket> = BTreeMap::new();
    let mut seen_files: HashSet<String> = HashSet::new();

    for root in scan_roots {
        let walker = WalkDir::new(&root)
            .max_depth(2)
            .follow_links(false)
            .follow_root_links(false)
            .into_iter()
            .filter_entry(|e| !entry_is_reparse(e) && !sync.matches_fast(e.path()) && !matcher.matches_fast(e.path()));

        for entry in walker.filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() || entry.path_is_symlink() {
                continue;
            }
            let ep = entry.path();
            let Some(fname) = ep.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_duplicate_installer_filename(fname) {
                continue;
            }
            let Some(p_str) = strict_path_string(ep) else {
                continue;
            };
            if exec::forbidden_reason_clean_fast(&p_str).is_some() {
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
            if sz < MIN_DUP_BYTES {
                continue;
            }
            if !seen_files.insert(p_str.to_ascii_lowercase()) {
                continue;
            }
            let drv = drive_of(ep);
            let mtime = md.modified().ok();
            let b = by_drive.entry(drv).or_default();
            b.total_bytes = b.total_bytes.saturating_add(sz);
            b.last = match (b.last, mtime) {
                (Some(a), Some(c)) => Some(a.max(c)),
                (Some(a), None) => Some(a),
                (None, c) => c,
            };
            b.files.push((p_str, sz, fname.to_string()));
        }
    }

    let multi_drive = by_drive.len() > 1;
    let mut out = Vec::new();
    for (drv, mut b) in by_drive {
        if b.files.is_empty() {
            continue;
        }
        b.files.sort_by(|x, y| y.1.cmp(&x.1));
        let samples: Vec<String> = b
            .files
            .iter()
            .take(8)
            .map(|(_, sz, nm)| format!("{} ({})", nm, fmt_size(*sz)))
            .collect();
        let roots: Vec<String> = b.files.iter().map(|(p, _, _)| p.clone()).collect();
        let primary_path = b
            .files
            .first()
            .and_then(|(p, _, _)| Path::new(p).parent().map(|d| d.to_string_lossy().to_string()))
            .unwrap_or_else(|| roots[0].clone());
        let title = if multi_drive {
            format!("重复下载的安装包副本（{} 盘）", drv)
        } else {
            "重复下载的安装包副本（如 xxx (1).exe）".into()
        };
        out.push(DeepCleanItem {
            id: format!("deep_dup_installers_{}", drive_tag(&drv)),
            group: "netdisk".into(),
            app_name: "重复下载安装包".into(),
            kind: "installer".into(),
            drive: drv.clone(),
            name: title,
            tot: fmt_size(b.total_bytes),
            mb: to_mb(b.total_bytes),
            files: b.files.len() as u64,
            risk: "suggest".into(),
            path: primary_path,
            roots,
            root_stats: vec![],
            parent_group: String::new(),
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 0,
            max_depth: 1,
            acc: rel_time(b.last),
            why: "下载文件夹或桌面里反复下载留下的同名安装包副本（含 (1)/(2)/副本），装好软件后通常不再需要，优先移入回收站随时可还原".into(),
            read_only: false,
            prefer_recycle: true,
            guide: "只选中带编号或「副本」的重复安装包，不会碰原始安装包；如不确定可点「打开所在文件夹」核对。".into(),
            age_buckets: None,
            samples,
        });
    }
    out
}

