//! 清理任务：不可变一次性冻结计划（PlanId + FileIdentity）、零提权用户空间执行，
//! 彻底移除文件删除 UAC 提权通道（严禁删 C:\Windows / Program Files / ProgramData），并由主进程统一落盘事务日志。

use crate::exec;
use crate::journal;
use crate::locks;
use crate::model::{
    CleanProgress, CustomRule, DeepScanResult, FrozenFile, FrozenJob, JobItem, JobResult,
    JournalEntry, Plan, SkipEntry,
};
use crate::scan;
use crate::util::{now_secs, object_identity, random_token_hex};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Instant;
use windows::core::PCWSTR;
use windows::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};

const PLAN_TTL_SECS: u64 = 300;
const MAX_SKIPPED_DETAILS: usize = 400;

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

pub fn build_frozen_plan_with_deep(
    items: &[JobItem],
    delete_mode: &str,
    whitelist: &[String],
    custom_rules: &[CustomRule],
    deep_snapshot: Option<&DeepScanResult>,
) -> Result<(Plan, FrozenJob), String> {
    let mode = validate_delete_mode(delete_mode)?;
    let plan_id = format!("pl_{}", random_token_hex());
    let batch_id = format!("{}_{}", now_secs(), &random_token_hex()[..8]);

    let mut plan = Plan {
        plan_id: plan_id.clone(),
        delete_mode: mode.clone(),
        ..Default::default()
    };
    let mut frozen_files: Vec<FrozenFile> = Vec::new();
    let mut seen_obj: HashSet<(u32, u64)> = HashSet::new();
    let mut empty_recycle_bin = false;
    let mut recycle_bytes = 0u64;
    let mut recycle_items = 0u64;

    let app_roots = crate::chat::installed_app_roots_pub();
    let has_non_recycle_items = items.iter().any(|it| !(it.cat == "sys" && it.id == "sys_recycle"));

    for it in items {
        if !is_supported(it) {
            plan.unsupported.push(it.name.clone());
            continue;
        }
        if it.cat == "sys" && it.id == "sys_recycle" {
            if delete_mode == "recycle" && has_non_recycle_items {
                plan.blocked.push((
                    "系统回收站".into(),
                    "当前为「移入回收站」模式，不能与其他清理项同批清空回收站，请单独勾选回收站再清空".into(),
                ));
                continue;
            }
            let (rb_bytes, rb_items) = crate::win::query_recycle_bin();
            if rb_bytes > 0 || rb_items > 0 {
                empty_recycle_bin = true;
                recycle_bytes = rb_bytes;
                recycle_items = rb_items;
                plan.bytes = plan.bytes.saturating_add(rb_bytes);
                plan.files = plan.files.saturating_add(rb_items.max(1));
            }
            continue;
        }
        if it.cat == "agent"
            && (!crate::chat::agent_path_allowed(&it.path)
                || crate::chat::is_installed_app_root(&it.path, &app_roots))
        {
            plan.blocked
                .push((it.path.clone(), "AI 建议路径未通过安全守卫（或与已安装软件重叠），已拒绝".into()));
            continue;
        }

        let candidates = if it.cat == "deep" || it.cat == "deep_media" {
            let Some(deep_item) = deep_snapshot.and_then(|ds| ds.items.iter().find(|x| x.id == it.id))
            else {
                plan.blocked
                    .push((it.path.clone(), "该深度清理项不在当前扫描快照中，请重新扫描".into()));
                continue;
            };
            if deep_item.read_only
                || deep_item.kind == "protected_db"
                || deep_item.kind == "game_body"
            {
                plan.blocked.push((
                    deep_item.name.clone(),
                    "核心聊天数据库或游戏/软件核心资源已锁定保护，严禁外部直接删除".into(),
                ));
                continue;
            }
            if deep_item.kind == "chat_media" {
                plan.media_count += 1;
            } else if deep_item.kind == "big_file" || deep_item.kind == "installer" {
                plan.big_count += 1;
            }
            crate::deep::files_for_deep_item(deep_item, it.min_age_days, whitelist, None)
        } else {
            if it.cat == "big" {
                plan.big_count += 1;
            }
            scan::files_for_item_with_rules(
                &it.id,
                &it.cat,
                &it.path,
                whitelist,
                custom_rules,
            )
        };

        for (path, _) in candidates {
            let Some(raw) = crate::util::strict_path_string(&path) else {
                plan.blocked
                    .push((path.to_string_lossy().to_string(), "文件名包含非法 UTF-16 字符，已跳过".into()));
                continue;
            };
            if it.cat == "agent" && !crate::chat::agent_descendant_allowed(&path) {
                plan.blocked
                    .push((raw, "AI 建议包含受保护的浏览器/聊天/凭据子路径，已拦截".into()));
                continue;
            }
            let clean = match exec::verify_regular_file_for_delete(&raw, whitelist, None) {
                Ok(c) => c,
                Err(why) => {
                    plan.blocked.push((raw, why));
                    continue;
                }
            };
            let Some(id) = object_identity(Path::new(&clean)) else {
                plan.blocked.push((clean, "无法读取文件唯一索引，已跳过".into()));
                continue;
            };
            if !seen_obj.insert((id.volume_serial, id.file_index)) {
                continue;
            }
            plan.files += 1;
            plan.bytes = plan.bytes.saturating_add(id.size);
            frozen_files.push(FrozenFile {
                path: clean,
                size: id.size,
                identity: id,
                item_id: it.id.clone(),
                item_name: it.name.clone(),
                cat: it.cat.clone(),
            });
        }
    }

    plan.needs_admin = false;
    plan.requires_ack = plan.big_count > 0 || plan.media_count > 0;
    let frozen = FrozenJob {
        plan_id,
        batch_id,
        created_at: now_secs(),
        delete_mode: mode,
        needs_admin: false,
        requires_ack: plan.requires_ack,
        whitelist: whitelist.to_vec(),
        empty_recycle_bin,
        recycle_bytes,
        recycle_items,
        files: frozen_files,
    };
    Ok((plan, frozen))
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
        _ => res.skipped_changed = res.skipped_changed.saturating_add(1),
    }
    if res.skipped_items.len() < MAX_SKIPPED_DETAILS {
        res.skipped_items.push(entry);
    }
}

/// 严格按冻结快照执行删除（`write_journal` 仅在发起操作的主进程置为 true）
#[cfg(test)]
pub fn execute_frozen_job(job: &FrozenJob, elevated: bool, write_journal: bool) -> JobResult {
    execute_frozen_job_with_progress(job, elevated, write_journal, &mut |_| {})
}

pub fn execute_frozen_job_with_progress(
    job: &FrozenJob,
    elevated: bool,
    write_journal: bool,
    emit: &mut dyn FnMut(CleanProgress),
) -> JobResult {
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
        res.error = "清理确认计划已过期（超过 5 分钟），请重新点击一键清理核对".into();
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

    for (item_id, item_name, cat) in order {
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
            exec::delete_to_recycle_bin_checked_with_progress(&targets, &job.whitelist, &mut on_step)
        } else {
            exec::delete_permanently_checked_with_progress(&targets, &job.whitelist, &mut on_step)
        };

        let deleted_bytes: u64 = outcome
            .deleted
            .iter()
            .map(|p| sizes.get(p).copied().unwrap_or(0))
            .sum();
        let skipped_cnt = outcome.skipped.len() as u64;
        res.deleted_files += outcome.deleted.len() as u64;
        res.deleted_bytes = res.deleted_bytes.saturating_add(deleted_bytes);
        for sk in outcome.skipped {
            push_skip(&mut res, sk);
        }
        res.failed.extend(outcome.failed.iter().cloned());
        completed_ids.push(item_id.clone());

        emit(CleanProgress {
            phase: "cleaning".into(),
            item_id: item_id.clone(),
            item_name: item_name.clone(),
            item_done_files: item_total_files,
            item_total_files,
            item_freed_bytes: deleted_bytes,
            completed_ids: completed_ids.clone(),
            done_files,
            total_files,
            freed_bytes: res.deleted_bytes,
            skipped_files,
            current_file: String::new(),
        });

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

    // 仅存在真实异常时再调用 Restart Manager 查占用，避免常规静默跳过在末尾空等
    let mut probe_paths: Vec<String> = res
        .failed
        .iter()
        .map(|(p, _)| p.clone())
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
        item_name: "清理完成".into(),
        item_done_files: 0,
        item_total_files: 0,
        item_freed_bytes: 0,
        completed_ids,
        done_files: total_files,
        total_files,
        freed_bytes: res.deleted_bytes,
        skipped_files,
        current_file: String::new(),
    });
    res
}

/// 在当前进程内按冻结快照执行清理（绝不触发 UAC 提权删文件；即使进程曾按需提权，exec 层仍硬拦截 C:\Windows 等目录）
pub fn run_frozen_cleanup_with_progress(
    job: FrozenJob,
    emit: &mut dyn FnMut(CleanProgress),
) -> Result<JobResult, String> {
    if job.files.is_empty() && !job.empty_recycle_bin {
        return Err("计划中没有可执行的文件".into());
    }
    let already_elevated = crate::win::is_elevated();
    Ok(execute_frozen_job_with_progress(&job, already_elevated, true, emit))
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
            },
            JobItem {
                id: "big_2".into(),
                name: "changed".into(),
                cat: "big".into(),
                path: f2.to_string_lossy().to_string(),
                min_age_days: 0,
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
                    kind: "protected_db".into(),
                    drive: "C:".into(),
                    name: "微信数据库".into(),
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
            total_cleanable_mb: 0.01,
            safe_cache_mb: 0.0,
            chat_media_mb: 0.01,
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
            },
            JobItem {
                id: "deep_wx_db_c".into(),
                name: "微信数据库".into(),
                cat: "deep".into(),
                path: dir.to_string_lossy().to_string(),
                min_age_days: 0,
            },
        ];
        let (plan, frozen) = build_frozen_plan_with_deep(&reqs, "recycle", &[], &[], Some(&ds)).unwrap();
        assert_eq!(plan.files, 1);
        assert_eq!(plan.media_count, 1);
        assert!(plan.requires_ack);
        assert!(!plan.needs_admin);
        assert_eq!(plan.blocked.len(), 1);
        assert_eq!(frozen.delete_mode, "recycle");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
