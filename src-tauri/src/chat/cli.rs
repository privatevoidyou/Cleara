//! 本机只读 AI CLI 调度（Codex / Claude / Antigravity / OpenCode / WorkBuddy）与 Windows Job Object 进程树管控。

use super::parse::{
    build_claude_stream_json_user_input, cli_vision_unsupported_hint, extract_cli_error_hint,
    format_cli_timeout_err, is_heavy_effort, is_safe_cli_model_id, is_safe_effort,
    parse_agy_stream_json, parse_claude_stream_json, parse_codex_json_output, strip_ansi,
    AgyLiveEmitter, CliImage, CodexLiveEmitter, MAX_IMAGES_PER_MSG,
};
use crate::agents;
use crate::util::random_token_hex;
use serde_json::json;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
/// 启动时清理上次异常退出遗留在私有运行目录中的 AI 临时截图目录
pub fn cleanup_stale_ai_temp_dirs() {
    let Ok(dir) = crate::util::private_run_dir() else {
        return;
    };
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("cleaner-ai-ro-") {
            let _ = crate::util::safe_remove_dir_no_follow(&entry.path());
        }
    }
}

pub(super) struct TempDirGuard(std::path::PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = crate::util::safe_remove_dir_no_follow(&self.0);
    }
}

pub(super) fn read_capped<R: std::io::Read>(mut r: R, limit: usize) -> Vec<u8> {
    use std::io::Read;
    let mut buf = Vec::new();
    let _ = r.by_ref().take(limit as u64).read_to_end(&mut buf);
    buf
}

#[repr(C)]
pub(super) struct JobObjectBasicLimitInfo {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
pub(super) struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[repr(C)]
pub(super) struct JobObjectExtendedLimitInfo {
    basic_limit_information: JobObjectBasicLimitInfo,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(
        lp_job_attributes: *const std::ffi::c_void,
        lp_name: *const u16,
    ) -> *mut std::ffi::c_void;
    fn SetInformationJobObject(
        h_job: *mut std::ffi::c_void,
        job_object_information_class: u32,
        lp_job_object_information: *const std::ffi::c_void,
        cb_job_object_information_length: u32,
    ) -> i32;
    fn AssignProcessToJobObject(
        h_job: *mut std::ffi::c_void,
        h_process: *mut std::ffi::c_void,
    ) -> i32;
    fn TerminateJobObject(h_job: *mut std::ffi::c_void, u_exit_code: u32) -> i32;
    fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
}

pub(crate) struct KillOnCloseJob(*mut std::ffi::c_void);
impl KillOnCloseJob {
    pub(crate) fn create_and_assign(proc_handle: *mut std::ffi::c_void) -> Option<Self> {
        const JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS: u32 = 9;
        const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return None;
        }
        let mut info: JobObjectExtendedLimitInfo = unsafe { std::mem::zeroed() };
        info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok_set = unsafe {
            SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JobObjectExtendedLimitInfo>() as u32,
            )
        };
        if ok_set == 0 || unsafe { AssignProcessToJobObject(job, proc_handle) } == 0 {
            unsafe {
                CloseHandle(job);
            }
            return None;
        }
        Some(Self(job))
    }

    pub(crate) fn terminate_all(&self) {
        if !self.0.is_null() {
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }
}

pub(super) async fn wait_until_cancelled(cancel: &AtomicBool) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}
impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

pub(super) fn system_cmd_exe() -> String {
    let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{}\System32\cmd.exe", sys_root)
}

pub(super) fn spawn_cli_stdin(
    bin: &Path,
    static_args: &[String],
    work_dir: &Path,
    prompt: &str,
    remove_claudecode: bool,
    timeout_secs: u64,
    cancel: &AtomicBool,
) -> Result<(i32, String, String), String> {
    spawn_cli_stdin_with_lines(
        bin,
        static_args,
        work_dir,
        prompt,
        remove_claudecode,
        timeout_secs,
        cancel,
        None,
    )
}

pub(super) fn read_capped_lines<R: std::io::Read>(
    r: R,
    limit: usize,
    mut on_line: Option<Box<dyn FnMut(&str) + Send>>,
) -> Vec<u8> {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(r);
    let mut all = Vec::new();
    let mut line_buf = Vec::new();
    loop {
        line_buf.clear();
        let Ok(n) = reader.read_until(b'\n', &mut line_buf) else {
            break;
        };
        if n == 0 {
            break;
        }
        let remain = limit.saturating_sub(all.len());
        if remain > 0 {
            let take = remain.min(line_buf.len());
            all.extend_from_slice(&line_buf[..take]);
        }
        if let Some(ref mut cb) = on_line {
            let text = crate::util::decode_windows_bytes(&line_buf);
            cb(&text);
        }
        if all.len() >= limit {
            break;
        }
    }
    all
}

pub(super) fn spawn_cli_stdin_with_lines(
    bin: &Path,
    static_args: &[String],
    work_dir: &Path,
    prompt: &str,
    remove_claudecode: bool,
    timeout_secs: u64,
    cancel: &AtomicBool,
    on_stdout_line: Option<Box<dyn FnMut(&str) + Send>>,
) -> Result<(i32, String, String), String> {
    use std::io::Write;
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const MAX_CLI_OUT: usize = 4 * 1024 * 1024;

    let bin_str = bin.to_string_lossy().to_string();
    if bin_str.chars().any(|ch| "&|<>^%!\"\r\n\0".contains(ch)) {
        return Err("CLI 可执行文件路径包含不安全字符，已中止".into());
    }
    let is_cmd = bin_str.to_ascii_lowercase().ends_with(".cmd");
    let mut cmd = if is_cmd {
        let mut c = Command::new(system_cmd_exe());
        let mut line = format!("\"{}\"", bin_str);
        for a in static_args {
            if a.chars().any(|ch| "&|<>^%!\"\r\n\0".contains(ch)) {
                return Err("命令行参数包含不受支持的特殊字符，已安全中止调用".into());
            }
            if a.is_empty() {
                line.push_str(" \"\"");
            } else if a.contains(' ') || a.contains('(') || a.contains(')') || a.contains(';') || a.contains(',') || a.contains('=') {
                line.push_str(&format!(" \"{}\"", a));
            } else {
                line.push(' ');
                line.push_str(a);
            }
        }
        c.arg("/D").arg("/S").arg("/C").raw_arg(format!("\"{}\"", line));
        c
    } else {
        let mut c = Command::new(bin);
        c.args(static_args);
        c
    };
    cmd.current_dir(work_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    if remove_claudecode {
        cmd.env_remove("CLAUDECODE");
    }

    let mut child = cmd.spawn().map_err(|e| format!("无法启动本地命令行 AI：{e}"))?;
    let job = KillOnCloseJob::create_and_assign(child.as_raw_handle() as *mut std::ffi::c_void);

    let out_handle = child.stdout.take().map(|r| {
        std::thread::spawn(move || {
            if on_stdout_line.is_some() {
                read_capped_lines(r, MAX_CLI_OUT, on_stdout_line)
            } else {
                read_capped(r, MAX_CLI_OUT)
            }
        })
    });
    let err_handle = child.stderr.take().map(|r| std::thread::spawn(move || read_capped(r, 256 * 1024)));
    let prompt_bytes = prompt.as_bytes().to_vec();
    let in_handle = child.stdin.take().map(|mut stdin| {
        std::thread::spawn(move || {
            let _ = stdin.write_all(&prompt_bytes);
        })
    });

    let eff_timeout = timeout_secs.clamp(30, 360);
    let deadline = std::time::Instant::now() + Duration::from_secs(eff_timeout);
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            if let Some(ref j) = job {
                j.terminate_all();
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err("已停止生成".into());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    if let Some(ref j) = job {
                        j.terminate_all();
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("CLI_TIMEOUT:{eff_timeout}"));
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => {
                if let Some(ref j) = job {
                    j.terminate_all();
                }
                return Err(format!("等待本地命令行 AI 退出失败：{e}"));
            }
        }
    };
    // 主进程退出后回收同 Job 内可能仍占着 stdout/stderr 管道的孤儿孙进程，避免 join 永久卡死
    if let Some(ref j) = job {
        j.terminate_all();
    }
    if let Some(h) = in_handle {
        let _ = h.join();
    }
    let stdout = out_handle
        .and_then(|h| h.join().ok())
        .map(|b| crate::util::decode_windows_bytes(&b))
        .unwrap_or_default();
    let stderr = err_handle
        .and_then(|h| h.join().ok())
        .map(|b| crate::util::decode_windows_bytes(&b))
        .unwrap_or_default();
    Ok((status.code().unwrap_or(-1), stdout, stderr))
}

pub(super) async fn run_codex_readonly(
    bin: std::path::PathBuf,
    prompt: String,
    preferred_model: String,
    preferred_effort: String,
    images: Vec<CliImage>,
    cancel: Arc<AtomicBool>,
    live_tx: Option<tokio::sync::mpsc::UnboundedSender<(&'static str, String)>>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let has_images = !images.is_empty();
        let base_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
        let work_dir = base_dir.join(format!("cleaner-ai-ro-{}", random_token_hex()));
        std::fs::create_dir(&work_dir).map_err(|e| format!("创建只读工作目录失败：{e}"))?;
        let _guard = TempDirGuard(work_dir.clone());
        let out_file = work_dir.join("last-msg.txt");
        let mut img_names: Vec<String> = Vec::new();
        for (idx, img) in images.into_iter().take(MAX_IMAGES_PER_MSG).enumerate() {
            let fname = format!("shot_{idx}.{}", img.ext);
            let img_path = work_dir.join(&fname);
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&img_path)
                .map_err(|e| format!("写入临时截图失败：{e}"))?;
            f.write_all(&img.bytes).map_err(|e| format!("写入临时截图失败：{e}"))?;
            img_names.push(fname);
        }

        // 若未显式指定推理强度，也检查 ~/.codex/config.toml 里的默认强度（如 ultra/xhigh），防止被 180s 误杀
        let effective_effort = if !preferred_effort.trim().is_empty() {
            preferred_effort.trim().to_ascii_lowercase()
        } else {
            agents::codex_configured_prefs().1
        };
        let heavy = is_heavy_effort(&effective_effort);
        let timeout_secs = if heavy { 300 } else { 180 };

        let build_args = |disable_hooks: bool, disable_mcp: bool, use_json: bool, use_effort: bool| -> Vec<String> {
            // 使用相对工作目录路径，彻底免疫 Windows 用户名含 & % ! ^ 时 .cmd 参数拒绝的问题
            let mut args = vec![
                "exec".into(),
                "--sandbox".into(),
                "read-only".into(),
                "--skip-git-repo-check".into(),
                "--ephemeral".into(),
                "--color".into(),
                "never".into(),
                "-C".into(),
                ".".into(),
                "-o".into(),
                "last-msg.txt".into(),
            ];
            if disable_hooks {
                args.push("--disable".into());
                args.push("hooks".into());
            }
            if disable_mcp {
                args.push("-c".into());
                args.push("mcp_servers={}".into());
            }
            if use_json {
                args.push("--json".into());
            }
            if is_safe_cli_model_id(&preferred_model) {
                args.push("-m".into());
                args.push(preferred_model.trim().to_string());
            }
            if use_effort && is_safe_effort(&preferred_effort) {
                let eff_low = preferred_effort.trim().to_ascii_lowercase();
                let eff = match eff_low.as_str() {
                    "none" | "minimal" => "low",
                    other => other,
                };
                args.push("-c".into());
                args.push(format!("model_reasoning_effort={eff}"));
            }
            for fname in &img_names {
                args.push("-i".into());
                args.push(fname.clone());
            }
            args.push("-".into());
            args
        };

        let run_once = |disable_hooks: bool, disable_mcp: bool, use_json: bool, use_effort: bool| -> Result<(i32, String, String), String> {
            let args = build_args(disable_hooks, disable_mcp, use_json, use_effort);
            let on_line: Option<Box<dyn FnMut(&str) + Send>> = if use_json {
                live_tx.clone().map(|tx| {
                    let mut emitter = CodexLiveEmitter::new(heavy);
                    let cb: Box<dyn FnMut(&str) + Send> = Box::new(move |line: &str| {
                        for ev in emitter.feed_line(line) {
                            let _ = tx.send(ev);
                        }
                    });
                    cb
                })
            } else {
                None
            };
            spawn_cli_stdin_with_lines(&bin, &args, &work_dir, &prompt, false, timeout_secs, &cancel, on_line)
                .map_err(|e| format_cli_timeout_err(e, heavy))
        };

        let mut use_disable_hooks = true;
        let use_disable_mcp = true;
        let mut used_json = true;
        let mut use_effort = is_safe_effort(&preferred_effort);
        let (mut code, mut stdout, mut stderr) =
            run_once(use_disable_hooks, use_disable_mcp, used_json, use_effort)?;
        if code != 0 {
            // 安全底线：严禁在重试时放开 mcp_servers={} 隔离（防止只读会话意外调用用户可写 MCP 工具）
            let err_low_h = stderr.to_ascii_lowercase();
            if (err_low_h.contains("unexpected argument")
                || err_low_h.contains("unknown option")
                || err_low_h.contains("unrecognized")
                || err_low_h.contains("unknown feature"))
                && (err_low_h.contains("disable") || err_low_h.contains("hooks"))
            {
                use_disable_hooks = false;
                let _ = std::fs::remove_file(&out_file);
                let retry = run_once(use_disable_hooks, use_disable_mcp, used_json, use_effort)?;
                code = retry.0;
                stdout = retry.1;
                stderr = retry.2;
            }
            if code != 0 && use_effort {
                let combined_low = format!("{stderr}\n{stdout}").to_ascii_lowercase();
                if combined_low.contains("reasoning_effort")
                    || combined_low.contains("reasoning.effort")
                    || (combined_low.contains("effort")
                        && (combined_low.contains("unsupported")
                            || combined_low.contains("invalid")
                            || combined_low.contains("not supported")))
                {
                    use_effort = false;
                    let _ = std::fs::remove_file(&out_file);
                    let retry = run_once(use_disable_hooks, use_disable_mcp, used_json, use_effort)?;
                    code = retry.0;
                    stdout = retry.1;
                    stderr = retry.2;
                }
            }
            if code != 0 {
                let err_low2 = stderr.to_ascii_lowercase();
                if (err_low2.contains("unexpected argument") || err_low2.contains("unknown option"))
                    && err_low2.contains("json")
                {
                    let _ = std::fs::remove_file(&out_file);
                    used_json = false;
                    let retry = run_once(use_disable_hooks, use_disable_mcp, used_json, use_effort)?;
                    code = retry.0;
                    stdout = retry.1;
                    stderr = retry.2;
                }
            }
        }

        let (json_msg, json_err) = if used_json {
            parse_codex_json_output(&stdout)
        } else {
            (String::new(), String::new())
        };
        let saved = std::fs::read_to_string(&out_file).unwrap_or_default();
        let text = if !saved.trim().is_empty() {
            strip_ansi(&saved).trim().to_string()
        } else if !json_msg.is_empty() {
            strip_ansi(&json_msg).trim().to_string()
        } else if !used_json {
            strip_ansi(&stdout).trim().to_string()
        } else {
            String::new()
        };
        if code != 0 || (text.is_empty() && !json_err.is_empty()) {
            let hint = if !json_err.is_empty() {
                json_err.chars().take(260).collect::<String>()
            } else {
                extract_cli_error_hint(&stderr)
            };
            let vhint = cli_vision_unsupported_hint(has_images, &hint);
            return Err(if hint.is_empty() {
                format!("Codex CLI 执行异常（退出码 {code}），请确认本机已完成登录并重试")
            } else {
                format!("Codex CLI 返回错误（退出码 {code}）：{hint}{vhint}")
            });
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(super) async fn run_claude_readonly(
    bin: std::path::PathBuf,
    prompt: String,
    preferred_model: String,
    preferred_effort: String,
    images: Vec<CliImage>,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let has_images = !images.is_empty();
        let base_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
        let work_dir = base_dir.join(format!("cleaner-ai-ro-{}", random_token_hex()));
        std::fs::create_dir(&work_dir).map_err(|e| format!("创建只读工作目录失败：{e}"))?;
        let _guard = TempDirGuard(work_dir.clone());
        let model_low = preferred_model.trim().to_ascii_lowercase();
        let is_haiku = model_low.contains("haiku");
        let is_opus = model_low.contains("opus");
        let mapped_effort = if !is_haiku && is_safe_effort(&preferred_effort) {
            let eff_low = preferred_effort.trim().to_ascii_lowercase();
            let eff = match eff_low.as_str() {
                "none" | "minimal" => "low",
                "low" => "low",
                "medium" => "medium",
                "high" => "high",
                "xhigh" | "max" | "ultra" | "persistent" => {
                    if is_opus {
                        "max"
                    } else {
                        "high"
                    }
                }
                _ => "medium",
            };
            Some(eff.to_string())
        } else {
            None
        };
        let empty_mcp = work_dir.join("empty-mcp.json");
        let _ = std::fs::write(&empty_mcp, br#"{"mcpServers":{}}"#);
        // 带截图时改走 stream-json 多模态协议，同时 100% 保持 --tools "" 与 --strict-mcp-config 零工具只读隔离
        let stdin_payload = if has_images {
            build_claude_stream_json_user_input(&prompt, &images)
        } else {
            prompt
        };
        let build_args = |with_effort: bool, with_disable_slash: bool| -> Vec<String> {
            let mut args = vec!["-p".into()];
            if has_images {
                args.push("--input-format".into());
                args.push("stream-json".into());
                args.push("--output-format".into());
                args.push("stream-json".into());
                args.push("--verbose".into());
            } else {
                args.push("--output-format".into());
                args.push("text".into());
            }
            args.extend([
                "--tools".into(),
                String::new(),
                "--permission-mode".into(),
                "plan".into(),
                "--no-session-persistence".into(),
                // 始终强制空 MCP 配置，绝不在重试时重新打开本机 MCP 服务器
                "--strict-mcp-config".into(),
                "--mcp-config".into(),
                "empty-mcp.json".into(),
            ]);
            if with_disable_slash {
                args.push("--disable-slash-commands".into());
            }
            if is_safe_cli_model_id(&preferred_model) {
                args.push("--model".into());
                args.push(preferred_model.trim().to_string());
            }
            if with_effort {
                if let Some(ref eff) = mapped_effort {
                    args.push("--effort".into());
                    args.push(eff.clone());
                }
            }
            args
        };
        let heavy = is_heavy_effort(&preferred_effort);
        let timeout_secs = if heavy { 300 } else { 180 };
        let mut use_effort = mapped_effort.is_some();
        let mut use_disable_slash = true;
        let (mut code, mut stdout, mut stderr) =
            spawn_cli_stdin(&bin, &build_args(use_effort, use_disable_slash), &work_dir, &stdin_payload, true, timeout_secs, &cancel)
                .map_err(|e| format_cli_timeout_err(e, heavy))?;
        // 仅允许兼容旧版 Claude Code 去掉 --disable-slash-commands 或 --effort，绝不取消 --tools "" 与 --strict-mcp-config
        if code != 0 {
            let err_low = stderr.to_ascii_lowercase();
            let flag_err = err_low.contains("unknown option")
                || err_low.contains("unexpected argument")
                || err_low.contains("unrecognized");
            if flag_err && err_low.contains("slash") {
                use_disable_slash = false;
                let retry = spawn_cli_stdin(
                    &bin,
                    &build_args(use_effort, use_disable_slash),
                    &work_dir,
                    &stdin_payload,
                    true,
                    timeout_secs,
                    &cancel,
                )
                .map_err(|e| format_cli_timeout_err(e, heavy))?;
                code = retry.0;
                stdout = retry.1;
                stderr = retry.2;
            }
        }
        if code != 0 && use_effort {
            let err_low = stderr.to_ascii_lowercase();
            if err_low.contains("effort")
                || err_low.contains("unknown option")
                || err_low.contains("unexpected argument")
                || err_low.contains("unrecognized")
            {
                use_effort = false;
                let retry = spawn_cli_stdin(
                    &bin,
                    &build_args(use_effort, use_disable_slash),
                    &work_dir,
                    &stdin_payload,
                    true,
                    timeout_secs,
                    &cancel,
                )
                .map_err(|e| format_cli_timeout_err(e, heavy))?;
                code = retry.0;
                stdout = retry.1;
                stderr = retry.2;
            }
        }
        if has_images {
            match parse_claude_stream_json(&stdout) {
                Ok(text) if code == 0 => return Ok(text),
                Err(e) => {
                    let vhint = cli_vision_unsupported_hint(true, &e);
                    return Err(format!(
                        "Claude Code 返回错误：{}{vhint}",
                        e.chars().take(260).collect::<String>()
                    ));
                }
                Ok(_) => {}
            }
        }
        let text = strip_ansi(&stdout).trim().to_string();
        if code != 0 {
            let hint = extract_cli_error_hint(&stderr);
            let vhint = cli_vision_unsupported_hint(has_images, &hint);
            return Err(if hint.is_empty() {
                format!("Claude Code 执行异常（退出码 {code}），请确认本机已完成登录并重试")
            } else {
                format!("Claude Code 返回错误（退出码 {code}）：{hint}{vhint}")
            });
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(super) const AGY_RO_SETTINGS_JSON: &str =
    r#"{"permissions":{"deny":["*","command(*)","write_file(*)","edit_file(*)","mcp(*)"]}}"#;

/// 生成 Antigravity CLI 带截图时的受限只读配置：
/// 仅放行对当前临时隔离目录的 `read_file`（用于读取本轮写入的 shot_0.* 截图），
/// 并强制 `agentMode: ""` + `toolPermission: "request-review"`（确保工作区外读取在无头模式下自动拒绝），
/// 同时严格 `deny` 命令执行、文件写入/编辑、联网访问与 MCP 工具。
pub(super) fn build_agy_image_ro_settings(work_dir: &Path) -> String {
    let raw = work_dir.to_string_lossy().replace('\\', "/");
    let win_slash = raw.trim_end_matches('/').to_string();
    let no_drive = if win_slash.len() >= 2
        && win_slash.as_bytes()[0].is_ascii_alphabetic()
        && win_slash.as_bytes()[1] == b':'
    {
        win_slash[2..].to_string()
    } else {
        win_slash.clone()
    };
    let mut allow = vec![format!("read_file({no_drive})")];
    if win_slash != no_drive {
        allow.push(format!("read_file({win_slash})"));
    }
    json!({
        "agentMode": "",
        "toolPermission": "request-review",
        "permissions": {
            "allow": allow,
            "deny": [
                "command(*)",
                "write_file(*)",
                "edit_file(*)",
                "read_url(*)",
                "execute_url(*)",
                "mcp(*)"
            ]
        }
    })
    .to_string()
}

pub(super) async fn run_agy_readonly(
    bin: std::path::PathBuf,
    prompt: String,
    preferred_model: String,
    preferred_effort: String,
    images: Vec<CliImage>,
    cancel: Arc<AtomicBool>,
    live_tx: Option<tokio::sync::mpsc::UnboundedSender<(&'static str, String)>>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let has_images = !images.is_empty();
        let base_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
        let work_dir = base_dir.join(format!("cleaner-ai-ro-{}", random_token_hex()));
        std::fs::create_dir(&work_dir).map_err(|e| format!("创建只读工作目录失败：{e}"))?;
        let _guard = TempDirGuard(work_dir.clone());
        let mut img_names: Vec<String> = Vec::new();
        for (idx, img) in images.into_iter().take(MAX_IMAGES_PER_MSG).enumerate() {
            let fname = format!("shot_{idx}.{}", img.ext);
            let img_path = work_dir.join(&fname);
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&img_path)
                .map_err(|e| format!("写入临时截图失败：{e}"))?;
            f.write_all(&img.bytes).map_err(|e| format!("写入临时截图失败：{e}"))?;
            img_names.push(fname);
        }
        let ro_settings = work_dir.join("agy-ro.json");
        let settings_payload = if has_images {
            build_agy_image_ro_settings(&work_dir)
        } else {
            AGY_RO_SETTINGS_JSON.to_string()
        };
        {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&ro_settings)
                .map_err(|e| format!("写入 Antigravity 只读配置失败：{e}"))?;
            // Antigravity CLI --settings 严格校验 settings.json 字段，不接受 mcpServers；
            // 纯文本时用 permissions.deny "*" 全面禁用所有工具与 MCP；带截图时仅放行临时隔离目录 read_file。
            f.write_all(settings_payload.as_bytes())
                .map_err(|e| format!("写入 Antigravity 只读配置失败：{e}"))?;
        }
        let effective_prompt = if img_names.is_empty() {
            prompt
        } else {
            format!(
                "{prompt}\n\n[Attached screenshot files in current working directory — inspect with read_file before answering, do NOT mention these temp filenames in your final reply: {}]",
                img_names.join(", ")
            )
        };
        let (resolved_model, resolved_effort) =
            agents::resolve_agy_model_for_run(&bin, &preferred_model, &preferred_effort);
        let heavy = is_heavy_effort(&resolved_effort) || is_heavy_effort(&preferred_effort);
        let timeout_secs: u64 = if heavy { 300 } else { 180 };
        let build_agy_args = |with_effort: bool| -> Vec<String> {
            let mut args = vec![
                "--input-format".into(),
                "stream-json".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--disable-slash-commands".into(),
                "--sandbox".into(),
                "--print-timeout".into(),
                format!("{timeout_secs}s"),
                "--settings".into(),
                "agy-ro.json".into(),
            ];
            if is_safe_cli_model_id(&resolved_model) {
                args.push("--model".into());
                args.push(resolved_model.clone());
            }
            let model_rejects_effort = resolved_model.to_ascii_lowercase().contains("orchestrator");
            if with_effort && !model_rejects_effort && is_safe_effort(&resolved_effort) {
                let eff_low = resolved_effort.trim().to_ascii_lowercase();
                let eff = match eff_low.as_str() {
                    "minimal" => "low",
                    "ultra" | "persistent" => "max",
                    other => other,
                };
                args.push("--effort".into());
                args.push(eff.to_string());
            }
            args
        };
        let ndjson = format!(
            "{}\n",
            json!({ "event": "user", "message": { "content": effective_prompt } })
        );
        let run_agy_once = |with_effort: bool| -> Result<(i32, String, String), String> {
            let args = build_agy_args(with_effort);
            let on_line: Option<Box<dyn FnMut(&str) + Send>> = live_tx.clone().map(|tx| {
                let mut emitter = AgyLiveEmitter::default();
                let cb: Box<dyn FnMut(&str) + Send> = Box::new(move |line: &str| {
                    for ev in emitter.feed_line(line) {
                        let _ = tx.send(ev);
                    }
                });
                cb
            });
            spawn_cli_stdin_with_lines(
                &bin,
                &args,
                &work_dir,
                &ndjson,
                false,
                timeout_secs + 12,
                &cancel,
                on_line,
            )
            .map_err(|e| format_cli_timeout_err(e, heavy))
        };
        let initial_with_effort =
            is_safe_effort(&resolved_effort) && !resolved_model.to_ascii_lowercase().contains("orchestrator");
        let (mut code, mut stdout, mut stderr) = run_agy_once(initial_with_effort)?;
        // 若所选模型不支持 --effort（如 Orchestrator 或未知新模型），保留全部只读沙箱配置并去掉 --effort 重试一次
        if code != 0 && initial_with_effort {
            let combined_low = format!("{stderr}\n{stdout}").to_ascii_lowercase();
            if combined_low.contains("--effort")
                && (combined_low.contains("not supported")
                    || combined_low.contains("invalid model selection")
                    || combined_low.contains("unknown flag")
                    || combined_low.contains("unknown option"))
            {
                let retry = run_agy_once(false)?;
                code = retry.0;
                stdout = retry.1;
                stderr = retry.2;
            }
        }
        let parsed = parse_agy_stream_json(&stdout);
        match parsed {
            Ok(_) if stdout.contains("\"print_timeout\"") || stderr.contains("print timeout") => {
                Err(format_cli_timeout_err(format!("CLI_TIMEOUT:{timeout_secs}"), heavy))
            }
            Err(e) => {
                let vhint = cli_vision_unsupported_hint(has_images, &e);
                Err(format!(
                    "Antigravity CLI 返回错误：{}{vhint}",
                    e.chars().take(240).collect::<String>()
                ))
            }
            Ok(text) if code == 0 => Ok(text),
            Ok(_) => {
                let hint = extract_cli_error_hint(&stderr);
                let vhint = cli_vision_unsupported_hint(has_images, &hint);
                Err(if hint.is_empty() {
                    format!("Antigravity CLI 执行异常（退出码 {code}），请先在终端执行 agy login 确认已登录")
                } else {
                    format!("Antigravity CLI 返回错误（退出码 {code}）：{hint}{vhint}")
                })
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(super) async fn run_opencode_readonly(
    bin: std::path::PathBuf,
    prompt: String,
    preferred_model: String,
    preferred_effort: String,
    images: Vec<CliImage>,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let has_images = !images.is_empty();
        let base_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
        let work_dir = base_dir.join(format!("cleaner-ai-ro-{}", random_token_hex()));
        std::fs::create_dir(&work_dir).map_err(|e| format!("创建只读工作目录失败：{e}"))?;
        let _guard = TempDirGuard(work_dir.clone());
        let mut img_names: Vec<String> = Vec::new();
        for (idx, img) in images.into_iter().take(MAX_IMAGES_PER_MSG).enumerate() {
            let fname = format!("shot_{idx}.{}", img.ext);
            let img_path = work_dir.join(&fname);
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&img_path)
                .map_err(|e| format!("写入临时截图失败：{e}"))?;
            f.write_all(&img.bytes).map_err(|e| format!("写入临时截图失败：{e}"))?;
            img_names.push(fname);
        }
        // 在隔离临时工作目录放置严格只读权限配置，禁止 OpenCode 执行命令或修改文件（优先 V2 schema，若 V1 报错自动切换）
        let cfg_path = work_dir.join("opencode.jsonc");
        let write_cfg = |bytes: &[u8]| -> Result<(), String> {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&cfg_path)
                .map_err(|e| format!("写入 OpenCode 只读配置失败：{e}"))?;
            f.write_all(bytes)
                .map_err(|e| format!("写入 OpenCode 只读配置失败：{e}"))
        };
        // 优先使用 OpenCode 标准单数 `"permission": {"*": "deny"}` 彻底禁用所有工具/MCP，仅当旧/新 schema 报错时切换数组格式
        write_cfg(
            br#"{"permission":{"*":"deny","edit":"deny","write":"deny","bash":"deny","webfetch":"deny"},"mcp":{}}"#,
        )?;
        let mut args = vec!["run".into(), "--agent".into(), "plan".into()];
        if is_safe_cli_model_id(&preferred_model) {
            args.push("--model".into());
            args.push(preferred_model.trim().to_string());
        }
        for fname in &img_names {
            args.push("-f".into());
            args.push(fname.clone());
        }
        let heavy = is_heavy_effort(&preferred_effort);
        let timeout_secs = if heavy { 300 } else { 180 };
        let (mut code, mut stdout, mut stderr) =
            spawn_cli_stdin(&bin, &args, &work_dir, &prompt, false, timeout_secs, &cancel)
                .map_err(|e| format_cli_timeout_err(e, heavy))?;
        if code != 0 {
            let err_low = stderr.to_ascii_lowercase();
            if err_low.contains("permission")
                || err_low.contains("schema")
                || err_low.contains("opencode.json")
                || err_low.contains("config")
                || err_low.contains("unrecognized key")
            {
                let _ = write_cfg(
                    br#"{"permissions":[{"action":"*","resource":"*","effect":"deny"},{"action":"edit","resource":"*","effect":"deny"},{"action":"write","resource":"*","effect":"deny"},{"action":"shell","resource":"*","effect":"deny"},{"action":"bash","resource":"*","effect":"deny"},{"action":"webfetch","resource":"*","effect":"deny"}],"mcp":{}}"#,
                );
                let retry = spawn_cli_stdin(&bin, &args, &work_dir, &prompt, false, timeout_secs, &cancel)
                    .map_err(|e| format_cli_timeout_err(e, heavy))?;
                code = retry.0;
                stdout = retry.1;
                stderr = retry.2;
            }
        }
        let text = strip_ansi(&stdout).trim().to_string();
        if code != 0 {
            let hint = extract_cli_error_hint(&stderr);
            let vhint = cli_vision_unsupported_hint(has_images, &hint);
            return Err(if hint.is_empty() {
                format!("OpenCode CLI 执行异常（退出码 {code}），请确认已在 OpenCode 内配置模型并重试")
            } else {
                format!("OpenCode CLI 返回错误（退出码 {code}）：{hint}{vhint}")
            });
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(super) async fn run_workbuddy_readonly(
    bin: std::path::PathBuf,
    prompt: String,
    images: Vec<CliImage>,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let has_images = !images.is_empty();
        let base_dir = crate::util::private_run_dir().unwrap_or_else(|_| std::env::temp_dir());
        let work_dir = base_dir.join(format!("cleaner-ai-ro-{}", random_token_hex()));
        std::fs::create_dir(&work_dir).map_err(|e| format!("创建只读工作目录失败：{e}"))?;
        let _guard = TempDirGuard(work_dir.clone());
        let stdin_payload = if has_images {
            build_claude_stream_json_user_input(&prompt, &images)
        } else {
            prompt
        };
        // 严守 AI 只读底线：始终保留 --tools ""（仅在 --permission-mode 或 --no-session-persistence 不支持时精简对应参数）
        let arg_variants: [Vec<String>; 2] = if has_images {
            [
                vec![
                    "-p".into(),
                    "--input-format".into(),
                    "stream-json".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--verbose".into(),
                    "--permission-mode".into(),
                    "plan".into(),
                    "--tools".into(),
                    String::new(),
                    "--no-session-persistence".into(),
                ],
                vec![
                    "-p".into(),
                    "--input-format".into(),
                    "stream-json".into(),
                    "--output-format".into(),
                    "stream-json".into(),
                    "--tools".into(),
                    String::new(),
                ],
            ]
        } else {
            [
                vec![
                    "-p".into(),
                    "--permission-mode".into(),
                    "plan".into(),
                    "--tools".into(),
                    String::new(),
                    "--no-session-persistence".into(),
                ],
                vec!["-p".into(), "--tools".into(), String::new()],
            ]
        };
        let mut last_res = (1, String::new(), String::new());
        for (idx, args) in arg_variants.iter().enumerate() {
            let res = spawn_cli_stdin(&bin, args, &work_dir, &stdin_payload, false, 180, &cancel)
                .map_err(|e| format_cli_timeout_err(e, false))?;
            if res.0 == 0 {
                last_res = res;
                break;
            }
            let err_low = res.2.to_ascii_lowercase();
            let flag_err = err_low.contains("unknown option")
                || err_low.contains("unexpected argument")
                || err_low.contains("unrecognized")
                || err_low.contains("--permission-mode")
                || err_low.contains("--no-session-persistence")
                || err_low.contains("--verbose");
            last_res = res;
            if !flag_err || idx + 1 >= arg_variants.len() {
                break;
            }
        }
        let (code, stdout, stderr) = last_res;
        if has_images {
            match parse_claude_stream_json(&stdout) {
                Ok(text) if code == 0 => return Ok(text),
                Err(e) => {
                    let vhint = cli_vision_unsupported_hint(true, &e);
                    return Err(format!(
                        "WorkBuddy / CodeBuddy 返回错误：{}{vhint}",
                        e.chars().take(260).collect::<String>()
                    ));
                }
                Ok(_) => {}
            }
        }
        let text = strip_ansi(&stdout).trim().to_string();
        if code != 0 {
            let hint = extract_cli_error_hint(&stderr);
            let vhint = cli_vision_unsupported_hint(has_images, &hint);
            return Err(if hint.is_empty() {
                format!("WorkBuddy / CodeBuddy CLI 执行异常（退出码 {code}），请确认本机已完成登录并重试")
            } else {
                format!("WorkBuddy / CodeBuddy 返回错误（退出码 {code}）：{hint}{vhint}")
            });
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

