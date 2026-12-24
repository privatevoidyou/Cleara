//! 清理任务：不可变一次性冻结计划（PlanId + FileIdentity）、零提权用户空间执行，
//! 彻底移除文件删除 UAC 提权通道（严禁删 C:\Windows / Program Files / ProgramData），并由主进程统一落盘事务日志。

use crate::exec;
use crate::journal;
use crate::locks;
use crate::model::{
    CleanProgress, CustomRule, DeepScanResult, FrozenFile, FrozenJob, JobItem, JobResult,
    JournalEntry, Plan, PlanProgress, SkipEntry,
};
use crate::scan;
use crate::util::{now_secs, random_token_hex, SyncRootMatcher, WhitelistMatcher};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use windows::core::PCWSTR;
use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};

const PLAN_TTL_SECS: u64 = 600;
const MAX_SKIPPED_DETAILS: usize = 400;
const RECYCLE_MIXED_REASON: &str =
    "当前为「移入回收站」模式，不能与其他清理项同批清空回收站，请单独勾选回收站再清空";

fn is_supported(it: &JobItem) -> bool {
    matches!(
        it.cat.as_str(),
        "sys" | "app" | "lnk" | "big" | "agent" | "deep" | "deep_media"
    )
}

/// 严格校验删除模式（拒绝任何未知字符串，绝不静默回落到彻底删除）
pub fn validate_delete_mode(mode: &str) -> Result<String, String> {
    match mode {
        "permanent" | "recycle" => Ok(mode.to_string()),
        other => Err(format!("无效的删除模式「{}」（仅支持 permanent 或 recycle），已中止", other)),
    }
}

/// 生成不可变冻结清理计划：记录每个普通文件的唯一卷号/索引/大小/修改时间
#[cfg(test)]
pub fn build_frozen_plan(
    items: &[JobItem],
    delete_mode: &str,
    whitelist: &[String],
    custom_rules: &[CustomRule],
) -> Result<(Plan, FrozenJob), String> {
    build_frozen_plan_with_deep(items, delete_mode, whitelist, custom_rules, None)
}

#[cfg(test)]
pub fn build_frozen_plan_with_deep(
    items: &[JobItem],
    delete_mode: &str,
    whitelist: &[String],
    custom_rules: &[CustomRule],
    deep_snapshot: Option<&DeepScanResult>,
) -> Result<(Plan, FrozenJob), String> {
    build_frozen_plan_with_progress(
        items,
        delete_mode,
        whitelist,
        custom_rules,
        deep_snapshot,
        None,
        &|_| {},
    )
}

fn path_looks_like_chat_app(path: &str) -> bool {
    let low = path.to_ascii_lowercase();
    low.contains("wechat")
        || low.contains("xwechat")
        || low.contains("tencent files")
        || low.contains("wxwork")
        || low.contains("larkshell")
        || low.contains("feishu")
        || low.contains("dingtalk")
        || low.contains("\\qq\\")
        || low.contains("\\qqnt\\")
}

fn is_virtual_disk_path_str(path: &str) -> bool {
    let low = path.trim().to_ascii_lowercase();
    low.ends_with(".vhdx")
        || low.ends_with(".vhd")
        || low.ends_with(".vmdk")
        || low.ends_with(".vdi")
        || low.ends_with(".qcow2")
}

fn is_ai_data_path_str(path: &str) -> bool {
    let low = path.replace('/', "\\").to_ascii_lowercase();
    low.contains("\\.claude\\")
        || low.contains("\\.codex\\")
        || low.contains("\\.gemini\\antigravity\\brain")
        || low.contains("\\.workbuddy\\")
        || low.contains("\\.workbuddy-ai\\")
}

fn is_model_cache_path_str(path: &str) -> bool {
    let low = path.replace('/', "\\").to_ascii_lowercase();
    low.contains("\\.cache\\")
        || low.ends_with("\\.cache")
        || low.contains("\\.ollama\\models")
        || low.contains("\\.lmstudio\\models")
}

fn is_mobile_backup_path_str(path: &str) -> bool {
    let low = path.replace('/', "\\").to_ascii_lowercase();
    low.contains("\\mobilesync\\backup")
        || low.contains("\\hisuite\\backup")
        || low.contains("\\miphoneassistant\\backup")
}

/// 生成不可变冻结清理计划（多线程并发核验 + 实时进度回报 + 支持中途取消，零重复内核风暴）
pub fn build_frozen_plan_with_progress(
    items: &[JobItem],
    delete_mode: &str,
    whitelist: &[String],
    custom_rules: &[CustomRule],
    deep_snapshot: Option<&DeepScanResult>,
    cancel: Option<&AtomicBool>,
    emit: &(dyn Fn(PlanProgress) + Sync),
) -> Result<(Plan, FrozenJob), String> {
    let mode = validate_delete_mode(delete_mode)?;
    let plan_id = format!("pl_{}", random_token_hex());
    let batch_id = format!("{}_{}", now_secs(), &random_token_hex()[..8]);

    let is_cancelled = || cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false);
    let total_items = items.len().max(1);
    emit(PlanProgress {
        done_items: 0,
        total_items,
        item_name: items
            .first()
            .map(|i| i.name.clone())
            .unwrap_or_else(|| "准备核对".into()),
        files: 0,
        bytes: 0,
    });

    // 一次预编译全局上下文：彻底消除每项重扫已装软件、每文件重编白名单/同步根的灾难开销
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    let rules = if items.iter().any(|it| matches!(it.cat.as_str(), "sys" | "app")) {
        scan::rules_with_custom(custom_rules)
    } else {
        Vec::new()
    };
    let app_roots = if items.iter().any(|it| it.cat == "agent") {
        crate::chat::installed_app_roots_pub()
    } else {
        HashSet::new()
    };

    let has_non_recycle_items = items
        .iter()
        .any(|it| !(it.cat == "sys" && it.id == "sys_recycle"));

    #[derive(Default)]
    struct ItemPlanOut {
        idx: usize,
        item_id: String,
        files: Vec<FrozenFile>,
        prune_bounds: Vec<(String, bool)>,
        blocked: Vec<(String, String)>,
        unsupported: Vec<String>,
        big_count: usize,
        media_count: usize,
        chat_db_count: usize,
        ai_data_count: usize,
        model_cache_count: usize,
        mobile_backup_count: usize,
        locked_unlock_count: usize,
        is_high_risk: bool,
        touches_chat_app: bool,
        had_recycle_item: bool,
        empty_recycle_bin: bool,
        recycle_bytes: u64,
        recycle_items: u64,
    }

    let cursor = AtomicUsize::new(0);
    let done_items = AtomicUsize::new(0);
    let live_files = AtomicU64::new(0);
    let live_bytes = AtomicU64::new(0);
    let last_emit = Mutex::new(Instant::now());
    let outs: Mutex<Vec<ItemPlanOut>> = Mutex::new(Vec::with_capacity(items.len()));
    let workers = items
        .len()
        .clamp(1, std::thread::available_parallelism().map(|n| n.get().clamp(2, 6)).unwrap_or(4));

    std::thread::scope(|s| {
        for _ in 0..workers {
            let (items, matcher, sync, rules, app_roots, mode, outs) =
                (items, &matcher, &sync, &rules, &app_roots, &mode, &outs);
            let (cursor, done_items, live_files, live_bytes, last_emit) =
                (&cursor, &done_items, &live_files, &live_bytes, &last_emit);
            s.spawn(move || {
                let mut ctx = exec::DeleteVerifyContext::from_matchers(matcher.clone(), sync.clone());
                loop {
                    if is_cancelled() {
                        break;
                    }
                    let idx = cursor.fetch_add(1, Ordering::Relaxed);
                    if idx >= items.len() {
                        break;
                    }
                    let it = &items[idx];
                    let mut out = ItemPlanOut {
                        idx,
                        item_id: it.id.clone(),
                        ..Default::default()
                    };
                    if path_looks_like_chat_app(&it.path) {
                        out.touches_chat_app = true;
                    }
                    if !is_supported(it) {
                        out.unsupported.push(it.name.clone());
                    } else if it.cat == "sys" && it.id == "sys_recycle" {
                        let (rb_bytes, rb_items) = crate::win::query_recycle_bin();
                        if rb_bytes > 0 || rb_items > 0 {
                            out.had_recycle_item = true;
                            out.recycle_bytes = rb_bytes;
                            out.recycle_items = rb_items;
                            if mode == "recycle" && has_non_recycle_items {
                                out.blocked
                                    .push(("系统回收站".into(), RECYCLE_MIXED_REASON.into()));
                            } else {
                                out.empty_recycle_bin = true;
                                live_files.fetch_add(rb_items.max(1), Ordering::Relaxed);
                                live_bytes.fetch_add(rb_bytes, Ordering::Relaxed);
                            }
                        }
                    } else if it.cat == "agent"
                        && (!crate::chat::agent_path_allowed(&it.path)
                            || crate::chat::is_installed_app_root(&it.path, app_roots))
                    {
                        out.blocked.push((
                            it.path.clone(),
                            "AI 建议路径未通过安全守卫（或与已安装软件重叠），已拒绝".into(),
                        ));
                    } else {
                        let candidates = if it.cat == "deep" || it.cat == "deep_media" {
                            if let Some(deep_item) =
                                deep_snapshot.and_then(|ds| ds.items.iter().find(|x| x.id == it.id))
                            {
                                let is_locked_kind = deep_item.read_only
                                    || deep_item.kind == "protected_db"
                                    || deep_item.kind == "game_body";
                                if is_locked_kind && !it.allow_locked {
                                    out.blocked.push((
                                        deep_item.name.clone(),
                                        "该高风险项默认锁定防误删；如确认要清理，请先点击「解锁」后再勾选".into(),
                                    ));
                                    Vec::new()
                                } else {
                                    if is_locked_kind {
                                        out.locked_unlock_count += 1;
                                        out.is_high_risk = true;
                                    }
                                    if deep_item.kind == "chat_db" || deep_item.kind == "protected_db" {
                                        out.chat_db_count += 1;
                                        out.touches_chat_app = true;
                                        out.is_high_risk = true;
                                    } else if deep_item.kind == "ai_data" {
                                        out.ai_data_count += 1;
                                        out.is_high_risk = true;
                                    } else if deep_item.kind == "model_cache" {
                                        out.model_cache_count += 1;
                                        out.is_high_risk = true;
                                    } else if deep_item.kind == "mobile_backup" {
                                        out.mobile_backup_count += 1;
                                        out.is_high_risk = true;
                                    } else if deep_item.kind == "chat_media" {
                                        out.media_count += 1;
                                        out.touches_chat_app = true;
                                    } else if deep_item.kind == "big_file" || deep_item.kind == "installer" {
                                        out.big_count += 1;
                                    }
                                    if !matches!(
                                        deep_item.kind.as_str(),
                                        "big_file" | "installer" | "game_body"
                                    ) {
                                        for r in &deep_item.roots {
                                            out.prune_bounds.push((r.clone(), false));
                                        }
                                    }
                                    crate::deep::files_for_deep_item_with_ctx(
                                        deep_item,
                                        it.min_age_days,
                                        matcher,
                                        sync,
                                        it.allow_locked,
                                        None,
                                    )
                                }
                            } else {
                                out.blocked.push((
                                    it.path.clone(),
                                    "该深度清理项不在当前扫描快照中，请重新扫描".into(),
                                ));
                                Vec::new()
                            }
                        } else {
                            if it.cat == "big" {
                                out.big_count += 1;
                                if exec::is_chat_db_path_str(&it.path) {
                                    out.chat_db_count += 1;
                                    out.touches_chat_app = true;
                                    out.is_high_risk = true;
                                }
                                if is_virtual_disk_path_str(&it.path) {
                                    out.locked_unlock_count += 1;
                                    out.is_high_risk = true;
                                }
                            }
                            if it.cat == "agent" {
                                if exec::is_chat_db_path_str(&it.path) {
                                    out.chat_db_count += 1;
                                    out.touches_chat_app = true;
                                    out.is_high_risk = true;
                                }
                                if is_virtual_disk_path_str(&it.path) {
                                    out.locked_unlock_count += 1;
                                    out.is_high_risk = true;
                                }
                                if is_ai_data_path_str(&it.path) {
                                    out.ai_data_count += 1;
                                    out.is_high_risk = true;
                                }
                                if is_model_cache_path_str(&it.path) {
                                    out.model_cache_count += 1;
                                    out.is_high_risk = true;
                                }
                                if is_mobile_backup_path_str(&it.path) {
                                    out.mobile_backup_count += 1;
                                    out.is_high_risk = true;
                                }
                                if Path::new(&it.path).is_dir() {
                                    out.prune_bounds.push((it.path.clone(), true));
                                }
                            } else if matches!(it.cat.as_str(), "sys" | "app") {
                                if let Some(rule) = rules.iter().find(|r| r.id == it.id) {
                                    for r in scan::expand_rule_paths(rule) {
                                        if let Some(s) = crate::util::strict_path_string(&r) {
                                            out.prune_bounds.push((s, false));
                                        }
                                    }
                                }
                            }
                            scan::files_for_item_with_ctx(
                                &it.id, &it.cat, &it.path, matcher, sync, rules, app_roots, None,
                            )
                        };

                        let mut checked_in_item = 0u64;
                        for (path, _) in candidates {
                            checked_in_item += 1;
                            if (checked_in_item & 255) == 0 && is_cancelled() {
                                break;
                            }
                            let Some(raw) = crate::util::strict_path_string(&path) else {
                                out.blocked.push((
                                    path.to_string_lossy().to_string(),
                                    "文件名包含非法 UTF-16 字符，已跳过".into(),
                                ));
                                continue;
                            };
                            let (clean, id) = match ctx.verify_and_identify_for_plan(&raw) {
                                Ok(pair) => pair,
                                Err(why) => {
                                    out.blocked.push((raw, why));
                                    continue;
                                }
                            };
                            live_files.fetch_add(1, Ordering::Relaxed);
                            live_bytes.fetch_add(id.size, Ordering::Relaxed);
                            out.files.push(FrozenFile {
                                path: clean,
                                size: id.size,
                                identity: id,
                                item_id: it.id.clone(),
                                item_name: it.name.clone(),
                                cat: it.cat.clone(),
                            });
                            if (checked_in_item & 255) == 0 {
                                if let Ok(mut guard) = last_emit.try_lock() {
                                    if guard.elapsed().as_millis() >= 65 {
                                        *guard = Instant::now();
                                        drop(guard);
                                        emit(PlanProgress {
                                            done_items: done_items.load(Ordering::Relaxed),
                                            total_items,
                                            item_name: it.name.clone(),
                                            files: live_files.load(Ordering::Relaxed),
                                            bytes: live_bytes.load(Ordering::Relaxed),
                                        });
                                    }
                                }
                            }
                        }

                        // 按冻结出的真实文件反推高影响警示，彻底防止父目录套壳漏报虚拟盘 / 聊天库 / AI 记忆 / 大模型缓存 / 手机整机备份
                        let mut hit_chat_db = false;
                        let mut hit_vdisk = false;
                        let mut hit_ai = false;
                        let mut hit_model = false;
                        let mut hit_mobile = false;
                        for f in &out.files {
                            if !hit_chat_db && exec::is_chat_db_path_str(&f.path) {
                                hit_chat_db = true;
                            }
                            if !hit_vdisk && is_virtual_disk_path_str(&f.path) {
                                hit_vdisk = true;
                            }
                            if !hit_ai && is_ai_data_path_str(&f.path) {
                                hit_ai = true;
                            }
                            if !hit_model && is_model_cache_path_str(&f.path) {
                                hit_model = true;
                            }
                            if !hit_mobile && is_mobile_backup_path_str(&f.path) {
                                hit_mobile = true;
                            }
                            if hit_chat_db && hit_vdisk && hit_ai && hit_model && hit_mobile {
                                break;
                            }
                        }
                        if hit_chat_db && out.chat_db_count == 0 {
                            out.chat_db_count = 1;
                            out.touches_chat_app = true;
                            out.is_high_risk = true;
                        }
                        if hit_vdisk && out.locked_unlock_count == 0 {
                            out.locked_unlock_count = 1;
                            out.is_high_risk = true;
                        }
                        if hit_ai && out.ai_data_count == 0 {
                            out.ai_data_count = 1;
                            out.is_high_risk = true;
                        }
                        if hit_model && out.model_cache_count == 0 {
                            out.model_cache_count = 1;
                            out.is_high_risk = true;
                        }
                        if hit_mobile && out.mobile_backup_count == 0 {
                            out.mobile_backup_count = 1;
                            out.is_high_risk = true;
                        }
                    }

                    let finished = done_items.fetch_add(1, Ordering::Relaxed) + 1;
                    outs.lock().unwrap_or_else(|e| e.into_inner()).push(out);
                    if let Ok(mut guard) = last_emit.try_lock() {
                        if guard.elapsed().as_millis() >= 45 || finished >= total_items {
                            *guard = Instant::now();
                            drop(guard);
                            emit(PlanProgress {
                                done_items: finished,
                                total_items,
                                item_name: it.name.clone(),
                                files: live_files.load(Ordering::Relaxed),
                                bytes: live_bytes.load(Ordering::Relaxed),
                            });
                        }
                    }
                }
            });
        }
    });

    if is_cancelled() {
        return Err("已取消核对".into());
    }

    let mut ordered = outs.into_inner().unwrap_or_else(|e| e.into_inner());
    ordered.sort_by_key(|o| o.idx);

    let mut plan = Plan {
        plan_id: plan_id.clone(),
        delete_mode: mode.clone(),
        ..Default::default()
    };
    let mut frozen_files: Vec<FrozenFile> = Vec::new();
    let mut prune_bounds: HashMap<String, Vec<(String, bool)>> = HashMap::new();
    let mut seen_obj: HashSet<(u32, u64)> = HashSet::new();
    let mut empty_recycle_bin = false;
    let mut had_recycle_item = false;
    let mut recycle_bytes = 0u64;
    let mut recycle_items = 0u64;
    let mut touches_chat_app = false;

    for o in ordered {
        plan.big_count += o.big_count;
        plan.media_count += o.media_count;
        plan.chat_db_count += o.chat_db_count;
        plan.ai_data_count += o.ai_data_count;
        plan.model_cache_count += o.model_cache_count;
        plan.mobile_backup_count += o.mobile_backup_count;
        plan.locked_unlock_count += o.locked_unlock_count;
        if o.is_high_risk && !o.item_id.is_empty() && !plan.high_risk_item_ids.contains(&o.item_id) {
            plan.high_risk_item_ids.push(o.item_id.clone());
        }
        if !o.prune_bounds.is_empty() && !o.item_id.is_empty() {
            prune_bounds.entry(o.item_id.clone()).or_default().extend(o.prune_bounds);
        }
        touches_chat_app |= o.touches_chat_app;
        let item_was_empty = o.files.is_empty()
            && !o.empty_recycle_bin
            && o.blocked.is_empty()
            && o.unsupported.is_empty();
        if item_was_empty && !o.item_id.is_empty() && !plan.empty_item_ids.contains(&o.item_id) {
            plan.empty_item_ids.push(o.item_id.clone());
        }
        plan.unsupported.extend(o.unsupported);
        plan.blocked.extend(o.blocked);
        if o.had_recycle_item {
            had_recycle_item = true;
            recycle_bytes = o.recycle_bytes;
            recycle_items = o.recycle_items;
        }
        if o.empty_recycle_bin {
            empty_recycle_bin = true;
            plan.bytes = plan.bytes.saturating_add(o.recycle_bytes);
            plan.files = plan.files.saturating_add(o.recycle_items.max(1));
        }
        for f in o.files {
            if !seen_obj.insert((f.identity.volume_serial, f.identity.file_index)) {
                continue;
            }
            plan.files += 1;
            plan.bytes = plan.bytes.saturating_add(f.size);
            frozen_files.push(f);
        }
    }

    let mut plan_paths: Vec<String> = items.iter().map(|it| it.path.clone()).collect();
    if let Some(ds) = deep_snapshot {
        for it in items {
            if it.cat == "deep" || it.cat == "deep_media" {
                if let Some(di) = ds.items.iter().find(|x| x.id == it.id) {
                    plan_paths.extend(di.roots.iter().cloned());
                }
            }
        }
    }
    let include_all_chat = touches_chat_app || plan.chat_db_count > 0 || plan.media_count > 0;
    plan.blocking_apps = crate::win::detect_running_blocking_apps(&plan_paths, include_all_chat);
    if include_all_chat {
        plan.running_chat_apps = crate::win::running_chat_app_names();
    }

    plan.needs_admin = false;
    plan.requires_ack = plan.big_count > 0
        || plan.media_count > 0
        || plan.chat_db_count > 0
        || plan.ai_data_count > 0
        || plan.model_cache_count > 0
        || plan.mobile_backup_count > 0
        || plan.locked_unlock_count > 0;
    let frozen = FrozenJob {
        plan_id,
        batch_id,
        created_at: now_secs(),
        delete_mode: mode,
        needs_admin: false,
        requires_ack: plan.requires_ack,
        whitelist: whitelist.to_vec(),
        empty_recycle_bin,
        had_recycle_item,
        recycle_bytes,
        recycle_items,
        files: frozen_files,
        prune_bounds,
    };
    Ok((plan, frozen))
}

/// 零重扫就地切换已冻结计划的删除模式（permanent <-> recycle），确认窗内点切换瞬间生效
pub fn switch_frozen_plan_mode(
    plan: &mut Plan,
    frozen: &mut FrozenJob,
    new_mode: &str,
) -> Result<(), String> {
    let mode = validate_delete_mode(new_mode)?;
    if frozen.delete_mode == mode {
        return Ok(());
    }
    let has_non_recycle = !frozen.files.is_empty();
    if mode == "recycle" && frozen.empty_recycle_bin && has_non_recycle {
        frozen.empty_recycle_bin = false;
        plan.bytes = plan.bytes.saturating_sub(frozen.recycle_bytes);
        plan.files = plan.files.saturating_sub(frozen.recycle_items.max(1));
        if !plan.blocked.iter().any(|(_, r)| r == RECYCLE_MIXED_REASON) {
            plan.blocked
                .push(("系统回收站".into(), RECYCLE_MIXED_REASON.into()));
        }
    } else if mode == "permanent" && frozen.had_recycle_item && !frozen.empty_recycle_bin {
        frozen.empty_recycle_bin = true;
        plan.bytes = plan.bytes.saturating_add(frozen.recycle_bytes);
        plan.files = plan.files.saturating_add(frozen.recycle_items.max(1));
        plan.blocked.retain(|(_, r)| r != RECYCLE_MIXED_REASON);
    }
    frozen.delete_mode = mode.clone();
    plan.delete_mode = mode;
    frozen.created_at = now_secs();
    Ok(())
}

fn file_basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string()
}

fn push_skip(res: &mut JobResult, entry: SkipEntry) {
    match entry.kind.as_str() {
        "in_use" => res.skipped_in_use = res.skipped_in_use.saturating_add(1),
        "no_permission" => res.skipped_no_permission = res.skipped_no_permission.saturating_add(1),
        "recycle_limit" => res.skipped_recycle_limit = res.skipped_recycle_limit.saturating_add(1),
        _ => res.skipped_changed = res.skipped_changed.saturating_add(1),
    }
    if res.skipped_items.len() < MAX_SKIPPED_DETAILS {
        res.skipped_items.push(entry);
    }
}

/// 严格按冻结快照执行删除（`write_journal` 仅在发起操作的主进程置为 true）
#[cfg(test)]
pub fn execute_frozen_job(job: &FrozenJob, elevated: bool, write_journal: bool) -> JobResult {
    execute_frozen_job_with_progress(job, elevated, write_journal, None, &mut |_| {})
}

pub fn execute_frozen_job_with_progress(
    job: &FrozenJob,
    elevated: bool,
    write_journal: bool,
    cancel: Option<&AtomicBool>,
    emit: &mut dyn FnMut(CleanProgress),
) -> JobResult {
    let is_cancelled = || cancel.map(|c| c.load(Ordering::Relaxed)).unwrap_or(false);
    let mut res = JobResult {
        batch_id: job.batch_id.clone(),
        elevated,
        ..Default::default()
    };
    let mode = match validate_delete_mode(&job.delete_mode) {
        Ok(m) => m,
        Err(e) => {
            res.error = e;
            return res;
        }
    };
    if now_secs().saturating_sub(job.created_at) > PLAN_TTL_SECS {
        res.error = "清理确认计划已过期（超过 10 分钟），请重新点击清理按钮核对".into();
        return res;
    }

    let total_files = job
        .files
        .len()
        .saturating_add(if job.empty_recycle_bin {
            job.recycle_items.max(1) as usize
        } else {
            0
        }) as u64;
    let mut done_files = 0u64;
    let mut freed_bytes = 0u64;
    let mut skipped_files = 0u64;
    let mut completed_ids: Vec<String> = Vec::new();

    // 按原始条目分组执行，保持清晰的批次日志
    let mut order: Vec<(String, String, String)> = Vec::new();
    let mut grouped: HashMap<String, Vec<&FrozenFile>> = HashMap::new();
    for f in &job.files {
        if !grouped.contains_key(&f.item_id) {
            order.push((f.item_id.clone(), f.item_name.clone(), f.cat.clone()));
        }
        grouped.entry(f.item_id.clone()).or_default().push(f);
    }

    let time = now_secs();
    if job.empty_recycle_bin {
        if is_cancelled() {
            res.cancelled = true;
        } else {
            let rb_total = job.recycle_items.max(1);
            emit(CleanProgress {
                phase: "recycle".into(),
                item_id: "sys_recycle".into(),
                item_name: "回收站垃圾".into(),
                item_done_files: 0,
                item_total_files: rb_total,
                item_freed_bytes: 0,
                completed_ids: completed_ids.clone(),
                done_files,
                total_files,
                freed_bytes,
                skipped_files,
                current_file: "正在清空系统回收站…".into(),
            });
            let mut rb_cleared_bytes = 0u64;
            match crate::win::empty_recycle_bin() {
                Ok((bytes, items)) => {
                    let cleared_bytes = if bytes > 0 { bytes } else { job.recycle_bytes };
                    let cleared_items = if items > 0 { items } else { job.recycle_items };
                    rb_cleared_bytes = cleared_bytes;
                    res.deleted_files = res.deleted_files.saturating_add(cleared_items);
                    res.deleted_bytes = res.deleted_bytes.saturating_add(cleared_bytes);
                    done_files = done_files.saturating_add(rb_total);
                    freed_bytes = freed_bytes.saturating_add(cleared_bytes);
                    res.entries.push(JournalEntry {
                        batch_id: job.batch_id.clone(),
                        time,
                        item_id: "sys_recycle".into(),
                        item_name: "回收站垃圾".into(),
                        cat: "sys".into(),
                        files: cleared_items,
                        bytes: cleared_bytes,
                        skipped: 0,
                        failed: 0,
                        elevated,
                        delete_mode: "permanent".into(),
                        sample: vec!["已通过系统回收站接口清空".into()],
                        failed_sample: vec![],
                    });
                }
                Err(e) => {
                    done_files = done_files.saturating_add(rb_total);
                    res.failed.push(("系统回收站".into(), e.clone()));
                    // 明确写入失败条目，确保前端不会把失败的 sys_recycle 误判为成功移除
                    res.entries.push(JournalEntry {
                        batch_id: job.batch_id.clone(),
                        time,
                        item_id: "sys_recycle".into(),
                        item_name: "回收站垃圾".into(),
                        cat: "sys".into(),
                        files: 0,
                        bytes: 0,
                        skipped: 0,
                        failed: 1,
                        elevated,
                        delete_mode: "permanent".into(),
                        sample: vec![],
                        failed_sample: vec![format!("系统回收站：{}", e)],
                    });
                }
            }
            completed_ids.push("sys_recycle".into());
            emit(CleanProgress {
                phase: "cleaning".into(),
                item_id: "sys_recycle".into(),
                item_name: "回收站垃圾".into(),
                item_done_files: rb_total,
                item_total_files: rb_total,
                item_freed_bytes: rb_cleared_bytes,
                completed_ids: completed_ids.clone(),
                done_files,
                total_files,
                freed_bytes,
                skipped_files,
                current_file: String::new(),
            });
        }
    }

    for (item_id, item_name, cat) in order {
        if res.cancelled || is_cancelled() {
            res.cancelled = true;
            break;
        }
        let Some(list) = grouped.get(&item_id) else {
            continue;
        };
        let sizes: HashMap<String, u64> = list.iter().map(|f| (f.path.clone(), f.size)).collect();
        let targets: Vec<(String, Option<crate::util::FileIdentity>)> =
            list.iter().map(|f| (f.path.clone(), Some(f.identity))).collect();
        let item_total_files = list.len() as u64;
        let mut item_done_files = 0u64;
        let mut item_freed_bytes = 0u64;

        emit(CleanProgress {
            phase: "cleaning".into(),
            item_id: item_id.clone(),
            item_name: item_name.clone(),
            item_done_files: 0,
            item_total_files,
            item_freed_bytes: 0,
            completed_ids: completed_ids.clone(),
            done_files,
            total_files,
            freed_bytes,
            skipped_files,
            current_file: list.first().map(|f| file_basename(&f.path)).unwrap_or_default(),
        });
        let mut last_tick = Instant::now();

        let mut on_step = |path: &str, deleted: bool, skipped: bool| {
            done_files = done_files.saturating_add(1);
            item_done_files = item_done_files.saturating_add(1);
            if deleted {
                let sz = sizes.get(path).copied().unwrap_or(0);
                freed_bytes = freed_bytes.saturating_add(sz);
                item_freed_bytes = item_freed_bytes.saturating_add(sz);
            } else if skipped {
                skipped_files = skipped_files.saturating_add(1);
            }
            if last_tick.elapsed().as_millis() >= 55 || item_done_files >= item_total_files {
                emit(CleanProgress {
                    phase: "cleaning".into(),
                    item_id: item_id.clone(),
                    item_name: item_name.clone(),
                    item_done_files,
                    item_total_files,
                    item_freed_bytes,
                    completed_ids: completed_ids.clone(),
                    done_files,
                    total_files,
                    freed_bytes,
                    skipped_files,
                    current_file: file_basename(path),
                });
                last_tick = Instant::now();
            }
        };

        let outcome = if mode == "recycle" {
            exec::delete_to_recycle_bin_checked_with_progress(
                &targets,
                &job.whitelist,
                cancel,
                &mut on_step,
            )
        } else {
            exec::delete_permanently_checked_with_progress(
                &targets,
                &job.whitelist,
                cancel,
                &mut on_step,
            )
        };

        if !outcome.deleted.is_empty() {
            if let Some(bounds) = job.prune_bounds.get(&item_id) {
                let _ = exec::prune_empty_dirs_after_delete(&outcome.deleted, bounds, &job.whitelist);
            }
        }

        let deleted_bytes: u64 = outcome
            .deleted
            .iter()
            .map(|p| sizes.get(p).copied().unwrap_or(0))
            .sum();
        let skipped_cnt = outcome.skipped.len() as u64;
        let was_cancelled = outcome.cancelled || is_cancelled();
        res.deleted_files += outcome.deleted.len() as u64;
        res.deleted_bytes = res.deleted_bytes.saturating_add(deleted_bytes);
        for sk in outcome.skipped {
            push_skip(&mut res, sk);
        }
        res.failed.extend(outcome.failed.iter().cloned());
        if !was_cancelled {
            completed_ids.push(item_id.clone());
        } else {
            res.cancelled = true;
        }

        emit(CleanProgress {
            phase: "cleaning".into(),
            item_id: item_id.clone(),
            item_name: item_name.clone(),
            item_done_files: if was_cancelled { item_done_files } else { item_total_files },
            item_total_files,
            item_freed_bytes: deleted_bytes,
            completed_ids: completed_ids.clone(),
            done_files,
            total_files,
            freed_bytes: res.deleted_bytes,
            skipped_files,
            current_file: String::new(),
        });

        if !was_cancelled || !outcome.deleted.is_empty() || skipped_cnt > 0 || !outcome.failed.is_empty() {
            res.entries.push(JournalEntry {
                batch_id: job.batch_id.clone(),
                time,
                item_id,
                item_name,
                cat,
                files: outcome.deleted.len() as u64,
                bytes: deleted_bytes,
                skipped: skipped_cnt,
                failed: outcome.failed.len() as u64,
                elevated,
                delete_mode: mode.clone(),
                sample: outcome.deleted.iter().take(20).cloned().collect(),
                failed_sample: outcome
                    .failed
                    .iter()
                    .take(10)
                    .map(|(p, r)| format!("{}：{}", p, r))
                    .collect(),
            });
        }
        if was_cancelled {
            break;
        }
    }

    // 存在真实失败或文件被占用跳过时调用 Restart Manager 查占用，帮助用户明确关闭哪个软件
    let mut probe_paths: Vec<String> = res
        .failed
        .iter()
        .map(|(p, _)| p.clone())
        .chain(
            res.skipped_items
                .iter()
                .filter(|sk| sk.kind == "in_use")
                .map(|sk| sk.path.clone()),
        )
        .filter(|p| p != "-")
        .take(200)
        .collect();
    if !probe_paths.is_empty() {
        probe_paths.dedup();
        res.locked_by = locks::processes_using(&probe_paths);
    }

    if write_journal {
        if let Err(e) = journal::append(&res.entries) {
            res.error = format!("清理已执行，但写入清理记录失败：{e}");
        }
    }
    emit(CleanProgress {
        phase: "done".into(),
        item_id: String::new(),
        item_name: if res.cancelled {
            "已停止清理".into()
        } else {
            "清理完成".into()
        },
        item_done_files: 0,
        item_total_files: 0,
        item_freed_bytes: 0,
        completed_ids,
        done_files: if res.cancelled { done_files } else { total_files },
        total_files,
        freed_bytes: res.deleted_bytes,
        skipped_files,
        current_file: String::new(),
    });
    res
}

/// 在当前进程内按冻结快照执行清理（绝不触发 UAC 提权删文件；支持实时取消中止；即使进程曾按需提权，exec 层仍硬拦截 C:\Windows 等目录）
pub fn run_frozen_cleanup_with_progress(
    job: FrozenJob,
    cancel: Option<&AtomicBool>,
    emit: &mut dyn FnMut(CleanProgress),
) -> Result<JobResult, String> {
    if job.files.is_empty() && !job.empty_recycle_bin {
        return Err("计划中没有可执行的文件".into());
    }
    let already_elevated = crate::win::is_elevated();
    Ok(execute_frozen_job_with_progress(&job, already_elevated, true, cancel, emit))
}

pub fn open_recycle_bin() -> Result<(), String> {
    let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let file: Vec<u16> = "shell:RecycleBinFolder".encode_utf16().chain(Some(0)).collect();
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.lpVerb = PCWSTR(verb.as_ptr());
    info.lpFile = PCWSTR(file.as_ptr());
    info.nShow = 1;
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_delete_mode() {
        assert!(validate_delete_mode("permanent").is_ok());
        assert!(validate_delete_mode("recycle").is_ok());
        assert!(validate_delete_mode("trash").is_err());
        assert!(validate_delete_mode("").is_err());
    }

    #[test]
    fn frozen_plan_skips_modified_file_and_keeps_journal_untouched() {
        let dir = std::env::temp_dir().join(format!("cleaner-job-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let f1 = dir.join("ok.bin");
        let f2 = dir.join("changed.bin");
        std::fs::write(&f1, vec![1u8; 2048]).unwrap();
        std::fs::write(&f2, vec![2u8; 2048]).unwrap();

        let items = vec![
            JobItem {
                id: "big_1".into(),
                name: "ok".into(),
                cat: "big".into(),
                path: f1.to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            },
            JobItem {
                id: "big_2".into(),
                name: "changed".into(),
                cat: "big".into(),
                path: f2.to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            },
        ];
        let (plan, frozen) = build_frozen_plan(&items, "permanent", &[], &[]).unwrap();
        assert_eq!(plan.files, 2);
        assert!(!plan.needs_admin);
        assert!(plan.requires_ack);

        // 预览后改动 f2
        std::fs::write(&f2, vec![9u8; 4096]).unwrap();

        let res = execute_frozen_job(&frozen, false, false);
        assert_eq!(res.deleted_files, 1);
        assert!(!f1.exists());
        assert!(f2.exists(), "预览后被改动的文件必须保守跳过");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deep_plan_blocks_protected_db_and_requires_ack_for_chat_media() {
        let dir = std::env::temp_dir().join(format!("cleaner-deepjob-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        let media_file = dir.join("clip.mp4");
        let db_file = dir.join("MicroMsg.db");
        std::fs::write(&media_file, vec![3u8; 4096]).unwrap();
        std::fs::write(&db_file, vec![4u8; 4096]).unwrap();
        let ds = crate::model::DeepScanResult {
            items: vec![
                crate::model::DeepCleanItem {
                    id: "deep_wx_vid_c".into(),
                    group: "social".into(),
                    app_name: "微信".into(),
                    kind: "chat_media".into(),
                    drive: "C:".into(),
                    name: "微信视频".into(),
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
                },
                crate::model::DeepCleanItem {
                    id: "deep_wx_db_c".into(),
                    group: "social".into(),
                    app_name: "微信".into(),
                    kind: "chat_db".into(),
                    drive: "C:".into(),
                    name: "微信文字聊天记录".into(),
                    tot: "4.0 KB".into(),
                    mb: 0.01,
                    files: 1,
                    risk: "caution".into(),
                    path: dir.to_string_lossy().to_string(),
                    roots: vec![dir.to_string_lossy().to_string()],
                    root_stats: vec![],
                    parent_group: String::new(),
                    extensions: vec!["db".into()],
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
                },
                crate::model::DeepCleanItem {
                    id: "deep_game_c".into(),
                    group: "game".into(),
                    app_name: "DemoGame".into(),
                    kind: "game_body".into(),
                    drive: "C:".into(),
                    name: "游戏核心包".into(),
                    tot: "4.0 KB".into(),
                    mb: 0.01,
                    files: 1,
                    risk: "ban".into(),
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
                    read_only: true,
                    prefer_recycle: true,
                    guide: String::new(),
                    age_buckets: None,
                    samples: vec![],
                },
            ],
            drives: vec![],
            groups: vec![],
            total_cleanable_mb: 0.02,
            safe_cache_mb: 0.0,
            chat_media_mb: 0.02,
            big_files_mb: 0.0,
            protected_db_mb: 0.01,
            elapsed_ms: 1,
            truncated: false,
        };
        let reqs = vec![
            JobItem {
                id: "deep_wx_vid_c".into(),
                name: "微信视频".into(),
                cat: "deep_media".into(),
                path: dir.to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            },
            JobItem {
                id: "deep_wx_db_c".into(),
                name: "微信文字聊天记录".into(),
                cat: "deep".into(),
                path: dir.to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            },
            JobItem {
                id: "deep_game_c".into(),
                name: "游戏核心包".into(),
                cat: "deep".into(),
                path: dir.to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            },
        ];
        let (mut plan, mut frozen) =
            build_frozen_plan_with_deep(&reqs, "permanent", &[], &[], Some(&ds)).unwrap();
        assert_eq!(plan.files, 2, "媒体与用户勾选的文字聊天记录均应纳入计划");
        assert_eq!(plan.media_count, 1);
        assert_eq!(plan.chat_db_count, 1);
        assert!(plan.requires_ack);
        assert!(!plan.needs_admin);
        assert_eq!(plan.blocked.len(), 1, "未解锁的游戏核心包应默认被拦截");
        assert_eq!(frozen.delete_mode, "permanent");
        // 就地切换删除模式无需重新扫盘
        switch_frozen_plan_mode(&mut plan, &mut frozen, "recycle").unwrap();
        assert_eq!(plan.delete_mode, "recycle");
        assert_eq!(frozen.delete_mode, "recycle");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parallel_plan_handles_thousands_of_files_quickly() {
        let dir = std::env::temp_dir().join(format!("cleaner-perf-{}", random_token_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        for sub in 0..8 {
            let sd = dir.join(format!("s{sub}"));
            std::fs::create_dir_all(&sd).unwrap();
            for i in 0..150 {
                std::fs::write(sd.join(format!("f{i}.tmp")), b"0123456789abcdef").unwrap();
            }
        }
        let items: Vec<JobItem> = (0..8)
            .map(|sub| JobItem {
                id: format!("agent_{sub}"),
                name: format!("缓存 {sub}"),
                cat: "agent".into(),
                path: dir.join(format!("s{sub}")).to_string_lossy().to_string(),
                min_age_days: 0,
                allow_locked: false,
            })
            .collect();
        let t0 = Instant::now();
        let (plan, frozen) = build_frozen_plan(&items, "permanent", &[], &[]).unwrap();
        let elapsed = t0.elapsed();
        assert_eq!(plan.files, 1200);
        assert_eq!(frozen.files.len(), 1200);
        assert!(
            elapsed.as_secs() < 5,
            "1200 个文件并发核验不应缓慢，实际耗时 {:?}",
            elapsed
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn frozen_plan_detects_nested_vhdx_and_supports_mid_clean_cancel() {
        let dir = std::env::temp_dir().join(format!("cleaner-vhdx-cancel-{}", random_token_hex()));
        let sub = dir.join("disk");
        std::fs::create_dir_all(&sub).unwrap();
        let vhdx = sub.join("ext4.vhdx");
        let extra = sub.join("other.tmp");
        std::fs::write(&vhdx, b"vdisk").unwrap();
        std::fs::write(&extra, b"temp").unwrap();

        let item = JobItem {
            id: "agent_vdisk".into(),
            name: "测试虚拟盘父目录".into(),
            cat: "agent".into(),
            path: dir.to_string_lossy().to_string(),
            min_age_days: 0,
            allow_locked: false,
        };
        let (plan, frozen) = build_frozen_plan(&[item], "permanent", &[], &[]).unwrap();
        assert_eq!(plan.locked_unlock_count, 1, "父目录套壳内含 .vhdx 必须反推为高影响");
        assert!(plan.requires_ack);
        assert!(plan.high_risk_item_ids.contains(&"agent_vdisk".to_string()));

        // 执行中途取消：应立刻停止并保留尚未删除的文件
        let cancel = AtomicBool::new(true);
        let res = execute_frozen_job_with_progress(&frozen, false, false, Some(&cancel), &mut |_| {});
        assert!(res.cancelled);
        assert_eq!(res.deleted_files, 0);
        assert!(vhdx.is_file());
        assert!(extra.is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
