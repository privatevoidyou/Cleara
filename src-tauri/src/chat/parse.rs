//! HTTP/SSE 流解析、图片校验、推理档位规范化与 CLI 输出解析。

use super::cli::wait_until_cancelled;
use super::{MAX_HTTP_RESPONSE_BYTES, MAX_SSE_LINE_BYTES, MAX_TOOL_CALLS};
use crate::agents;
use crate::model::Settings;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
pub(super) struct AccToolCall {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) arguments: String,
}

pub(super) fn merge_sse_tool_call(tool_acc: &mut Vec<AccToolCall>, tc: &Value) {
    let idx = match tc.get("index").and_then(|n| n.as_u64()) {
        Some(i) => i as usize,
        None => {
            // 部分网关省略 index：若有新的非空 id 且与当前末尾不同则开辟新槽位，否则追加到末尾槽位
            let new_id = tc.get("id").and_then(|s| s.as_str()).unwrap_or("");
            if !new_id.is_empty() && tool_acc.last().map(|t| !t.id.is_empty() && t.id != new_id).unwrap_or(false) {
                tool_acc.len()
            } else if tool_acc.is_empty() {
                0
            } else {
                tool_acc.len() - 1
            }
        }
    };
    if idx >= MAX_TOOL_CALLS {
        return;
    }
    while tool_acc.len() <= idx {
        tool_acc.push(AccToolCall::default());
    }
    let slot = &mut tool_acc[idx];
    if let Some(id) = tc.get("id").and_then(|s| s.as_str()) {
        if !id.is_empty() && slot.id != id {
            if slot.id.is_empty() {
                slot.id = id.chars().take(256).collect();
            } else if !slot.id.contains(id) && slot.id.len() + id.len() <= 256 {
                slot.id.push_str(id);
            }
        }
    }
    if let Some(func) = tc.get("function") {
        if let Some(name) = func.get("name").and_then(|s| s.as_str()) {
            if !name.is_empty() && slot.name != name {
                // 兼容部分网关在每个 chunk 重复发送完整工具名，避免拼成 inspect_directoryinspect_directory
                if slot.name.is_empty() {
                    slot.name = name.chars().take(128).collect();
                } else if !name.starts_with(&slot.name) && slot.name.len() + name.len() <= 128 {
                    slot.name.push_str(name);
                } else if name.starts_with(&slot.name) && name.len() <= 128 {
                    slot.name = name.to_string();
                }
            }
        }
        if let Some(args) = func.get("arguments").and_then(|s| s.as_str()) {
            if slot.arguments.len() + args.len() <= 512 * 1024 {
                slot.arguments.push_str(args);
            }
        }
    }
}

pub(super) const MAX_REASONING_BYTES: usize = 512 * 1024;

pub(super) fn process_sse_line<F>(
    line: &str,
    content: &mut String,
    reasoning: &mut String,
    tool_acc: &mut Vec<AccToolCall>,
    stream_done: &mut bool,
    saw_finish: &mut bool,
    sent_thinking: &mut bool,
    on_event: &mut F,
) -> Result<(), String>
where
    F: FnMut(&str, &str),
{
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with("data:") {
        return Ok(());
    }
    let payload = trimmed.trim_start_matches("data:").trim();
    if payload == "[DONE]" {
        *stream_done = true;
        *saw_finish = true;
        return Ok(());
    }
    let Ok(v) = serde_json::from_str::<Value>(payload) else {
        return Ok(());
    };
    if let Some(err) = v.get("error") {
        let detail = err
            .get("message")
            .and_then(|m| m.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| err.to_string());
        return Err(format!("模型流式接口返回错误：{}", detail));
    }
    let choice0 = v.get("choices").and_then(|c| c.get(0));
    if let Some(fr) = choice0
        .and_then(|c| c.get("finish_reason"))
        .and_then(|f| f.as_str())
    {
        if !fr.is_empty() {
            *saw_finish = true;
        }
    }
    let Some(delta) = choice0.and_then(|c| c.get("delta")) else {
        return Ok(());
    };
    if let Some(r_piece) = delta
        .get("reasoning_content")
        .or_else(|| delta.get("reasoning"))
        .and_then(|c| c.as_str())
    {
        if !r_piece.is_empty() {
            if reasoning.len().saturating_add(r_piece.len()) <= MAX_REASONING_BYTES {
                reasoning.push_str(r_piece);
            }
            if content.is_empty() && !*sent_thinking {
                *sent_thinking = true;
                on_event("status", "AI 正在深度思考，核对哪些放心删…");
            }
        }
    }
    if let Some(piece) = delta.get("content").and_then(|c| c.as_str()) {
        if !piece.is_empty() {
            content.push_str(piece);
            on_event("delta", piece);
        }
    }
    if let Some(tcs) = delta.get("tool_calls").and_then(|t| t.as_array()) {
        for tc in tcs {
            merge_sse_tool_call(tool_acc, tc);
        }
    }
    Ok(())
}

pub(super) async fn read_turn_response<F>(
    resp: reqwest::Response,
    cancel: &AtomicBool,
    on_event: &mut F,
) -> Result<(String, String, Vec<Value>), String>
where
    F: FnMut(&str, &str),
{
    let is_sse = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .map(|s| s.to_lowercase().contains("text/event-stream"))
        .unwrap_or(false);

    if !is_sse {
        let mut raw = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            if cancel.load(Ordering::Relaxed) {
                return Err("已停止生成".into());
            }
            let bytes = chunk.map_err(|e| format!("响应读取中断：{}", e))?;
            if raw.len().saturating_add(bytes.len()) > MAX_HTTP_RESPONSE_BYTES {
                return Err("模型响应体积超过 8 MB 上限，已中止读取".into());
            }
            raw.extend_from_slice(&bytes);
        }
        let v: Value = serde_json::from_slice(&raw).map_err(|e| format!("响应解析失败：{}", e))?;
        if let Some(err) = v.get("error") {
            let detail = err
                .get("message")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| err.to_string());
            return Err(format!("模型接口返回错误：{}", detail));
        }
        let Some(choice0) = v.get("choices").and_then(|c| c.get(0)) else {
            return Err("模型响应缺少有效的 choices 内容".into());
        };
        let msg = choice0.get("message").cloned().unwrap_or(json!({}));
        let reasoning = msg
            .get("reasoning_content")
            .or_else(|| msg.get("reasoning"))
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .chars()
            .take(MAX_REASONING_BYTES)
            .collect::<String>();
        let content = msg
            .get("content")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string();
        if !content.is_empty() {
            on_event("delta", &content);
        }
        let calls = msg
            .get("tool_calls")
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .take(MAX_TOOL_CALLS)
            .collect();
        return Ok((content, reasoning, calls));
    }

    let mut content = String::new();
    let mut reasoning = String::new();
    let mut tool_acc: Vec<AccToolCall> = Vec::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    let mut stream_done = false;
    let mut saw_finish = false;
    let mut sent_thinking = false;
    let mut total_bytes: usize = 0;

    while !stream_done {
        if cancel.load(Ordering::Relaxed) {
            return Err("已停止生成".into());
        }
        let next_chunk = tokio::select! {
            chunk = stream.next() => chunk,
            _ = wait_until_cancelled(cancel) => return Err("已停止生成".into()),
        };
        let Some(chunk) = next_chunk else {
            break;
        };
        let bytes = chunk.map_err(|e| format!("流式读取中断：{}", e))?;
        total_bytes = total_bytes.saturating_add(bytes.len());
        if total_bytes > MAX_HTTP_RESPONSE_BYTES {
            return Err("模型流式响应超过 8 MB 上限，已中止读取".into());
        }
        if buf.len().saturating_add(bytes.len()) > MAX_SSE_LINE_BYTES {
            return Err("SSE 单行响应超过 4 MB 上限，已中止读取".into());
        }
        buf.extend_from_slice(&bytes);

        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            process_sse_line(
                &line,
                &mut content,
                &mut reasoning,
                &mut tool_acc,
                &mut stream_done,
                &mut saw_finish,
                &mut sent_thinking,
                on_event,
            )?;
            if stream_done {
                break;
            }
        }
    }

    // 刷出 EOF 时没有末尾换行符的最后一行 data:
    if !stream_done && !buf.is_empty() {
        let tail = String::from_utf8_lossy(&buf);
        process_sse_line(
            &tail,
            &mut content,
            &mut reasoning,
            &mut tool_acc,
            &mut stream_done,
            &mut saw_finish,
            &mut sent_thinking,
            on_event,
        )?;
    }

    if cancel.load(Ordering::Relaxed) {
        return Err("已停止生成".into());
    }
    if !saw_finish {
        return Err("模型流式响应在完成前意外中断，为安全起见未采纳本次不完整回答，请重试".into());
    }

    let calls: Vec<Value> = tool_acc
        .into_iter()
        .filter(|t| !t.name.trim().is_empty())
        .enumerate()
        .map(|(i, t)| {
            json!({
                "id": if t.id.is_empty() { format!("call_{}", i) } else { t.id },
                "type": "function",
                "function": {
                    "name": t.name.trim(),
                    "arguments": if t.arguments.trim().is_empty() { "{}".to_string() } else { t.arguments }
                }
            })
        })
        .collect();

    Ok((content, reasoning, calls))
}

pub(super) const MAX_IMAGES_PER_MSG: usize = 4;
pub(super) const MAX_IMAGE_DATA_URL_LEN: usize = 6 * 1024 * 1024;
pub(super) const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024 + 512 * 1024;
pub(super) const MAX_HISTORY_IMAGE_TURNS: usize = 2;

pub(super) fn decode_base64_strict(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() / 4).saturating_mul(3).min(max_bytes));
    let mut quad = [0u8; 4];
    let mut qlen = 0usize;
    let mut pad = 0usize;
    for b in input.bytes() {
        if matches!(b, b' ' | b'\r' | b'\n' | b'\t') {
            continue;
        }
        if pad > 0 && b != b'=' {
            return Err("图片数据编码无效".into());
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => {
                pad += 1;
                if pad > 2 || qlen < 2 {
                    return Err("图片数据填充无效".into());
                }
                0
            }
            _ => return Err("图片数据包含非法字符".into()),
        };
        quad[qlen] = val;
        qlen += 1;
        if qlen == 4 {
            let n = (quad[0] as u32) << 18
                | (quad[1] as u32) << 12
                | (quad[2] as u32) << 6
                | (quad[3] as u32);
            let emit_n = 3 - pad;
            if out.len() + emit_n > max_bytes {
                return Err("单张图片体积超过上限（约 4 MB），请压缩后再发".into());
            }
            out.push(((n >> 16) & 0xff) as u8);
            if pad < 2 {
                out.push(((n >> 8) & 0xff) as u8);
            }
            if pad == 0 {
                out.push((n & 0xff) as u8);
            }
            qlen = 0;
        }
    }
    if qlen != 0 || out.is_empty() {
        return Err("图片数据不完整".into());
    }
    Ok(out)
}

pub(super) fn image_magic_matches(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "png" => bytes.len() >= 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" => bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF,
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "gif" => bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a"),
        _ => false,
    }
}

/// 严格校验前端传入的图片 Data URL（仅放行 PNG/JPEG/WEBP/GIF 且校验文件魔数，拒绝任意路径或超大载荷）
pub(super) fn parse_image_data_url(raw: &str) -> Result<(&'static str, &'static str, Vec<u8>), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_IMAGE_DATA_URL_LEN {
        return Err("单张图片体积超过上限或内容为空".into());
    }
    let Some((header, b64)) = trimmed.split_once(',') else {
        return Err("图片格式无效（仅支持截图或本地图片上传）".into());
    };
    let h_low = header.to_ascii_lowercase();
    let (mime, ext) = match h_low.as_str() {
        "data:image/png;base64" => ("image/png", "png"),
        "data:image/jpeg;base64" | "data:image/jpg;base64" => ("image/jpeg", "jpg"),
        "data:image/webp;base64" => ("image/webp", "webp"),
        "data:image/gif;base64" => ("image/gif", "gif"),
        _ => return Err("仅支持 PNG、JPG、WEBP 或 GIF 图片".into()),
    };
    let bytes = decode_base64_strict(b64, MAX_IMAGE_BYTES)?;
    if !image_magic_matches(ext, &bytes) {
        return Err("文件内容与图片格式不匹配，已拒绝发送".into());
    }
    Ok((mime, ext, bytes))
}

#[derive(Clone)]
pub(super) struct CliImage {
    pub(super) mime: &'static str,
    pub(super) ext: &'static str,
    pub(super) base64: String,
    pub(super) bytes: Vec<u8>,
}

pub(super) fn validate_msg_images(raw_list: &[String]) -> Result<Vec<(String, &'static str, Vec<u8>)>, String> {
    if raw_list.len() > MAX_IMAGES_PER_MSG {
        return Err(format!("单条消息最多附加 {} 张图片", MAX_IMAGES_PER_MSG));
    }
    let mut out = Vec::with_capacity(raw_list.len());
    for raw in raw_list {
        let (mime, ext, bytes) = parse_image_data_url(raw)?;
        let payload: String = raw
            .trim()
            .split_once(',')
            .map(|(_, b)| b.chars().filter(|c| !c.is_ascii_whitespace()).collect())
            .unwrap_or_default();
        let normalized_url = format!("data:{};base64,{}", mime, payload);
        out.push((normalized_url, ext, bytes));
    }
    Ok(out)
}

pub(super) fn extract_latest_cli_images(msgs: &[crate::model::ChatMsg]) -> Result<Vec<CliImage>, String> {
    let Some(last_user) = msgs
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .filter(|m| !m.images.is_empty())
    else {
        return Ok(Vec::new());
    };
    if last_user.images.len() > MAX_IMAGES_PER_MSG {
        return Err(format!("单条消息最多附加 {} 张图片", MAX_IMAGES_PER_MSG));
    }
    let mut out = Vec::with_capacity(last_user.images.len());
    for raw in &last_user.images {
        let (mime, ext, bytes) = parse_image_data_url(raw)?;
        let base64: String = raw
            .trim()
            .split_once(',')
            .map(|(_, b)| b.chars().filter(|c| !c.is_ascii_whitespace()).collect())
            .unwrap_or_default();
        out.push(CliImage {
            mime,
            ext,
            base64,
            bytes,
        });
    }
    Ok(out)
}

/// 构造 Claude Code / CodeBuddy `--input-format stream-json` 多模态用户输入行（NDJSON）
pub(super) fn build_claude_stream_json_user_input(prompt: &str, images: &[CliImage]) -> String {
    let mut content: Vec<Value> = Vec::with_capacity(images.len() + 1);
    for img in images.iter().take(MAX_IMAGES_PER_MSG) {
        content.push(json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": img.mime,
                "data": img.base64
            }
        }));
    }
    content.push(json!({
        "type": "text",
        "text": prompt
    }));
    format!(
        "{}\n",
        json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": content
            }
        })
    )
}

/// 解析 Claude Code / CodeBuddy `--output-format stream-json` 响应，提取最终文本或明确错误
pub(super) fn parse_claude_stream_json(stdout: &str) -> Result<String, String> {
    let mut saw_json = false;
    let mut final_result = String::new();
    let mut assistant_parts: Vec<String> = Vec::new();
    let mut err_msg = String::new();

    for line in stdout.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        saw_json = true;
        match v.get("type").and_then(|s| s.as_str()).unwrap_or("") {
            "result" => {
                let is_err = v.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false)
                    || v.get("subtype")
                        .and_then(|s| s.as_str())
                        .map(|s| s.starts_with("error"))
                        .unwrap_or(false);
                if is_err {
                    let msg = v
                        .get("error")
                        .and_then(|s| s.as_str())
                        .or_else(|| {
                            v.get("errors")
                                .and_then(|a| a.as_array())
                                .and_then(|a| a.first())
                                .and_then(|s| s.as_str())
                        })
                        .or_else(|| v.get("result").and_then(|s| s.as_str()))
                        .unwrap_or("")
                        .trim();
                    if !msg.is_empty() {
                        err_msg = msg.to_string();
                    }
                } else if let Some(res) = v.get("result").and_then(|s| s.as_str()) {
                    if !res.trim().is_empty() {
                        final_result = res.trim().to_string();
                    }
                }
            }
            "assistant" => {
                if let Some(arr) = v
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_array())
                {
                    for blk in arr {
                        if blk.get("type").and_then(|s| s.as_str()) == Some("text") {
                            if let Some(txt) = blk.get("text").and_then(|s| s.as_str()) {
                                if !txt.trim().is_empty() {
                                    assistant_parts.push(txt.to_string());
                                }
                            }
                        }
                    }
                }
            }
            "error" => {
                let msg = v
                    .get("error")
                    .and_then(|e| e.get("message").and_then(|s| s.as_str()).or_else(|| e.as_str()))
                    .or_else(|| v.get("message").and_then(|s| s.as_str()))
                    .unwrap_or("")
                    .trim();
                if !msg.is_empty() {
                    err_msg = msg.to_string();
                }
            }
            _ => {}
        }
    }

    if !err_msg.is_empty() {
        return Err(err_msg);
    }
    if !final_result.is_empty() {
        return Ok(strip_ansi(&final_result).trim().to_string());
    }
    if !assistant_parts.is_empty() {
        return Ok(strip_ansi(&assistant_parts.join("\n")).trim().to_string());
    }
    if !saw_json {
        return Ok(strip_ansi(stdout).trim().to_string());
    }
    Ok(String::new())
}

pub(super) fn cli_vision_unsupported_hint(has_images: bool, raw_err: &str) -> &'static str {
    if !has_images {
        return "";
    }
    let low = raw_err.to_ascii_lowercase();
    if low.contains("image")
        || low.contains("vision")
        || low.contains("multimodal")
        || low.contains("unsupported")
        || low.contains("media_type")
    {
        "（当前所选模型可能不支持识图，请在对话框顶部切换支持图片的视觉模型后再试）"
    } else {
        ""
    }
}

pub(super) fn build_http_user_content(text: &str, data_urls: &[String]) -> Value {
    if data_urls.is_empty() {
        return json!(text);
    }
    let label = if text.trim().is_empty() {
        "请分析附图内容，如涉及可安全清理的真实本地路径请先核实再提交。"
    } else {
        text
    };
    let mut parts = vec![json!({ "type": "text", "text": label })];
    for url in data_urls {
        parts.push(json!({
            "type": "image_url",
            "image_url": { "url": url }
        }));
    }
    Value::Array(parts)
}

pub(super) fn is_heavy_effort(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "xhigh" | "max" | "ultra" | "persistent"
    )
}

pub(super) fn format_cli_timeout_err(err: String, heavy_effort: bool) -> String {
    if let Some(secs) = err.strip_prefix("CLI_TIMEOUT:") {
        if heavy_effort {
            format!(
                "本地命令行 AI 深度推理耗时过长（已超 {secs} 秒）。建议在上方将推理强度调至「中」或「高」（通常 15～35 秒即可响应）后再重试。"
            )
        } else {
            format!("本地命令行 AI 响应超时（超过 {secs} 秒），请稍后重试或调低推理强度。")
        }
    } else {
        err
    }
}

pub(super) fn is_safe_effort(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent"
    )
}

/// 清洗 CLI 输出中的 ANSI 颜色/光标转义码，避免污染 Markdown 正文或破坏 JSON 代码块解析
pub(super) fn strip_ansi(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == 0x1B {
            if i + 1 < bytes.len() && bytes[i + 1] == b'[' {
                i += 2;
                while i < bytes.len() {
                    let b = bytes[i];
                    i += 1;
                    if (0x40..=0x7E).contains(&b) {
                        break;
                    }
                }
                continue;
            }
            if i + 1 < bytes.len() && bytes[i + 1] == b']' {
                i += 2;
                while i < bytes.len() {
                    if bytes[i] == 0x07 {
                        i += 1;
                        break;
                    }
                    if bytes[i] == 0x1B && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            i += 1;
            continue;
        }
        if bytes[i] != b'\r' {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 从 CLI stderr 中优先提取尾部真正的 ERROR/失败行（避免被开头 500 字启动警告淹没）
pub(super) fn extract_cli_error_hint(stderr: &str) -> String {
    let cleaned = strip_ansi(stderr);
    let lines: Vec<&str> = cleaned
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    let mut key_lines: Vec<&str> = Vec::new();
    for line in lines.iter().rev() {
        let low = line.to_ascii_lowercase();
        let is_err = low.starts_with("error")
            || low.contains("error:")
            || low.starts_with("fatal")
            || low.contains("quota exceeded")
            || low.contains("unauthorized")
            || low.contains("forbidden")
            || low.contains("invalid")
            || low.contains("unknown option")
            || low.contains("unexpected argument")
            || low.contains("unrecognized")
            || low.contains("not logged in")
            || low.contains("connection refused")
            || low.contains("econnrefused")
            || low.contains("model not found")
            || low.contains("does not exist")
            || low.contains("rate limit")
            || low.contains("401")
            || low.contains("403")
            || low.contains("429");
        if is_err && !key_lines.contains(line) {
            key_lines.push(*line);
            if key_lines.len() >= 2 {
                break;
            }
        }
    }
    if !key_lines.is_empty() {
        key_lines.reverse();
        return key_lines.join(" | ").chars().take(260).collect();
    }
    // 无显式 ERROR 关键词时取最后几行非空输出（通常才是真正退出原因）
    let mut tail: Vec<&str> = Vec::new();
    let mut total_chars = 0usize;
    for line in lines.iter().rev() {
        if tail.contains(line) {
            continue;
        }
        let len = line.chars().count();
        if !tail.is_empty() && total_chars + len + 3 > 260 {
            break;
        }
        tail.push(*line);
        total_chars += len + 3;
    }
    tail.reverse();
    tail.join(" | ").chars().take(260).collect()
}

pub(super) fn preferred_model_for_provider(st: &Settings, provider_id: &str) -> String {
    let m = st.model.trim();
    if m.is_empty() {
        return String::new();
    }
    if st.mode == provider_id {
        return m.to_string();
    }
    if st.mode == "auto" && agents::is_model_compatible_in_auto(provider_id, m) {
        return m.to_string();
    }
    String::new()
}

pub(super) fn http_endpoint_rejects_effort(base_url: &str) -> bool {
    let low = base_url.to_ascii_lowercase();
    low.contains("volces.com")
        || low.contains("ark.")
        || low.contains("bigmodel.cn")
        || low.contains("minimaxi.com")
        || low.contains("moonshot.cn")
        || low.contains("api.deepseek.com")
}

pub(super) fn normalize_http_effort(provider_id: &str, base_url: &str, raw_effort: &str) -> Option<String> {
    let eff = raw_effort.trim().to_ascii_lowercase();
    if eff.is_empty() || eff == "off" || eff == "none" {
        return None;
    }
    if http_endpoint_rejects_effort(base_url) {
        return None;
    }
    let low_url = base_url.to_ascii_lowercase();
    let allow_extended = matches!(provider_id, "magpie" | "ccswitch") || low_url.contains("openrouter.ai");
    let mapped = match eff.as_str() {
        "minimal" => "low",
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" | "max" | "ultra" | "persistent" => {
            if allow_extended {
                eff.as_str()
            } else {
                "high"
            }
        }
        _ => return None,
    };
    Some(mapped.to_string())
}

pub(super) fn is_tools_unsupported_http_error(status: u16, body: &str) -> bool {
    if !matches!(status, 400 | 404 | 422 | 501) {
        return false;
    }
    let low = body.to_ascii_lowercase();
    (low.contains("tool") || low.contains("function"))
        && (low.contains("not support")
            || low.contains("unsupported")
            || low.contains("does not support")
            || low.contains("not allowed")
            || low.contains("not available")
            || low.contains("invalid")
            || low.contains("unrecognized"))
}

pub(super) fn parse_codex_json_output(stdout: &str) -> (String, String) {
    let mut last_msg = String::new();
    let mut last_err = String::new();
    for line in stdout.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        match v.get("type").and_then(|s| s.as_str()).unwrap_or("") {
            "item.completed" => {
                if let Some(item) = v.get("item") {
                    if item.get("type").and_then(|s| s.as_str()) == Some("agent_message") {
                        if let Some(txt) = item.get("text").and_then(|s| s.as_str()) {
                            if !txt.trim().is_empty() {
                                last_msg = txt.trim().to_string();
                            }
                        }
                    }
                }
            }
            "turn.failed" => {
                if let Some(msg) = v
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|s| s.as_str())
                {
                    if !msg.trim().is_empty() {
                        last_err = msg.trim().to_string();
                    }
                }
            }
            "error" => {
                if let Some(msg) = v.get("message").and_then(|s| s.as_str()) {
                    if !msg.trim().is_empty() {
                        last_err = msg.trim().to_string();
                    }
                }
            }
            _ => {}
        }
    }
    (last_msg, last_err)
}

#[derive(Default)]
pub(super) struct CodexLiveEmitter {
    heavy: bool,
    sent_turn: bool,
    sent_thinking: bool,
    sent_done_msg: bool,
}

impl CodexLiveEmitter {
    pub(super) fn new(heavy: bool) -> Self {
        Self {
            heavy,
            ..Self::default()
        }
    }

    pub(super) fn feed_line(&mut self, line: &str) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        let t = line.trim();
        if !t.starts_with('{') {
            return out;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            return out;
        };
        match v.get("type").and_then(|s| s.as_str()).unwrap_or("") {
            "turn.started" => {
                if !self.sent_turn {
                    self.sent_turn = true;
                    out.push((
                        "status",
                        if self.heavy {
                            "当前为高深度推理档位，Codex 正在分析（可调至「中/高」加速）…".into()
                        } else {
                            "Codex 正在分析哪些能放心删、哪些别碰…".into()
                        },
                    ));
                }
            }
            "item.started" | "item.completed" => {
                let kind = v
                    .get("item")
                    .and_then(|it| it.get("type"))
                    .and_then(|s| s.as_str())
                    .unwrap_or("");
                if kind == "reasoning" && !self.sent_thinking {
                    self.sent_thinking = true;
                    out.push(("status", "AI 正在深度思考，核对哪些放心删…".into()));
                } else if kind == "agent_message" && !self.sent_done_msg {
                    self.sent_done_msg = true;
                    out.push(("status", "正在整理左侧推荐清单…".into()));
                }
            }
            _ => {}
        }
        out
    }
}

pub(super) fn is_safe_cli_model_id(raw: &str) -> bool {
    let s = raw.trim();
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('-')
        && s.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '[' | ']')
        })
}

pub(super) fn parse_agy_stream_json(stdout: &str) -> Result<String, String> {
    let mut final_resp = String::new();
    let mut deltas = String::new();
    let mut err_msg = String::new();
    let mut had_denied = false;
    for line in stdout.lines() {
        let t = line.trim();
        if !t.starts_with('{') {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            continue;
        };
        match v.get("event").and_then(|e| e.as_str()).unwrap_or("") {
            "step_update" => {
                if let Some(d) = v
                    .get("step_update")
                    .and_then(|s| s.get("text_delta"))
                    .and_then(|x| x.as_str())
                {
                    deltas.push_str(d);
                }
            }
            "result" => {
                if let Some(res) = v.get("result") {
                    let status = res.get("status").and_then(|s| s.as_str()).unwrap_or("");
                    if status.eq_ignore_ascii_case("ERROR") {
                        if let Some(e) = res.get("error").and_then(|s| s.as_str()) {
                            err_msg = e.trim().to_string();
                        }
                    }
                    if res
                        .get("denied_actions")
                        .and_then(|a| a.as_array())
                        .map(|a| !a.is_empty())
                        .unwrap_or(false)
                    {
                        had_denied = true;
                    }
                    if let Some(r) = res.get("response").and_then(|s| s.as_str()) {
                        if !r.trim().is_empty() {
                            final_resp = r.trim().to_string();
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if !err_msg.is_empty() {
        return Err(err_msg);
    }
    if !final_resp.is_empty() {
        return Ok(final_resp);
    }
    if !deltas.trim().is_empty() {
        return Ok(deltas.trim().to_string());
    }
    if had_denied {
        return Err("Antigravity CLI 尝试调用受限工具已被只读安全策略拦截，请重试或换用其他模型".into());
    }
    Ok(String::new())
}

#[derive(Default)]
pub(super) struct AgyLiveEmitter {
    full_deltas: String,
    emitted_len: usize,
    hit_fence: bool,
    sent_thinking: bool,
    sent_reading_image: bool,
}

impl AgyLiveEmitter {
    pub(super) fn feed_line(&mut self, line: &str) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        let t = line.trim();
        if !t.starts_with('{') {
            return out;
        }
        let Ok(v) = serde_json::from_str::<Value>(t) else {
            return out;
        };
        if v.get("event").and_then(|e| e.as_str()) != Some("step_update") {
            return out;
        }
        let Some(step) = v.get("step_update") else {
            return out;
        };
        if let Some(d) = step.get("text_delta").and_then(|x| x.as_str()) {
            if !d.is_empty() {
                self.full_deltas.push_str(d);
                while !self.hit_fence && self.emitted_len < self.full_deltas.len() {
                    let rem = &self.full_deltas[self.emitted_len..];
                    if let Some(rel_fence) = rem.find("```") {
                        let fence_pos = self.emitted_len + rel_fence;
                        if fence_pos > self.emitted_len {
                            let piece = &self.full_deltas[self.emitted_len..fence_pos];
                            if !piece.is_empty() {
                                out.push(("delta", piece.to_string()));
                            }
                            self.emitted_len = fence_pos;
                        }
                        let after_ticks = &self.full_deltas[fence_pos + 3..];
                        // 等待拿到完整代码块语言标签行，再判断是隐藏提案 JSON 还是普通 Markdown 代码块
                        let header_end = after_ticks.find('\n');
                        if header_end.is_none() && after_ticks.len() < 24 {
                            break;
                        }
                        let header_slice = match header_end {
                            Some(nl) => &after_ticks[..nl],
                            None => after_ticks,
                        };
                        let tag = header_slice.trim().to_ascii_lowercase();
                        if tag.starts_with("cleaner-proposals") || tag.starts_with("cleaner-uninstall") {
                            self.hit_fence = true;
                            out.push(("status", "正在整理左侧推荐清单…".into()));
                            break;
                        }
                        // 普通代码块：正常透传 ``` 与语言行继续流式输出
                        let advance = 3 + header_end.map(|nl| nl + 1).unwrap_or(0);
                        let end_pos = fence_pos + advance;
                        out.push(("delta", self.full_deltas[self.emitted_len..end_pos].to_string()));
                        self.emitted_len = end_pos;
                    } else {
                        let trailing_ticks = rem
                            .bytes()
                            .rev()
                            .take(2)
                            .take_while(|&b| b == b'`')
                            .count();
                        let safe_end = self.full_deltas.len().saturating_sub(trailing_ticks);
                        if safe_end > self.emitted_len {
                            let piece = &self.full_deltas[self.emitted_len..safe_end];
                            if !piece.is_empty() {
                                out.push(("delta", piece.to_string()));
                            }
                            self.emitted_len = safe_end;
                        }
                        break;
                    }
                }
            }
        } else if !self.sent_reading_image
            && self.emitted_len == 0
            && step.get("step_type").and_then(|s| s.as_str()) == Some("tool")
            && matches!(
                step.get("tool_name").and_then(|s| s.as_str()).unwrap_or(""),
                "read_file" | "view_file"
            )
        {
            self.sent_reading_image = true;
            out.push(("status", "正在查看你发来的截图…".into()));
        } else if !self.sent_thinking && self.emitted_len == 0 {
            let has_thought = step.get("thinking_delta").is_some()
                || step.get("thought_delta").is_some()
                || step.get("thinking").is_some()
                || step.get("tool_call").is_some();
            if has_thought {
                self.sent_thinking = true;
                out.push(("status", "AI 正在深度思考，核对哪些放心删…".into()));
            }
        }
        out
    }
}

pub(super) fn parse_proposal_json_array(raw: &str) -> Vec<Value> {
    let try_parse = |s: &str| -> Option<Vec<Value>> {
        let v = serde_json::from_str::<Value>(s.trim()).ok()?;
        if let Some(arr) = v.as_array() {
            return Some(arr.clone());
        }
        v.get("items").and_then(|a| a.as_array()).cloned()
    };
    if let Some(arr) = try_parse(raw) {
        return arr;
    }
    // 尝试提取任意 fenced 代码块中的 JSON
    let mut rest = raw;
    while let Some(open) = rest.find("```") {
        let after = &rest[open + 3..];
        let Some(nl) = after.find('\n') else { break };
        let body = &after[nl + 1..];
        let Some(close) = body.find("```") else { break };
        if let Some(arr) = try_parse(&body[..close]) {
            return arr;
        }
        rest = &body[close + 3..];
    }
    // 最后回退匹配最外层 JSON 数组
    if let (Some(l), Some(r)) = (raw.find('['), raw.rfind(']')) {
        if r > l {
            if let Some(arr) = try_parse(&raw[l..=r]) {
                return arr;
            }
        }
    }
    vec![]
}

pub(super) fn strip_fenced_block(raw: &str, marker: &str) -> (String, Vec<Value>) {
    let want_tag = marker.trim_start_matches('`').trim().to_ascii_lowercase();
    let mut cur = raw.to_string();
    let mut all_items: Vec<Value> = Vec::new();
    for _ in 0..8 {
        let low = cur.to_ascii_lowercase();
        let mut found: Option<(usize, usize)> = None;
        let mut search_from = 0usize;
        while let Some(rel) = low[search_from..].find("```") {
            let start = search_from + rel;
            let after_ticks = &low[start + 3..];
            let Some(nl) = after_ticks.find('\n') else {
                break;
            };
            let tag = after_ticks[..nl].trim();
            if tag == want_tag || tag.starts_with(&format!("{want_tag} ")) {
                found = Some((start, start + 3 + nl + 1));
                break;
            }
            search_from = start + 3;
        }
        let Some((start, body_start)) = found else {
            break;
        };
        let body = &cur[body_start..];
        let (close_rel, has_close) = match body.find("```") {
            Some(c) => (c, true),
            None => (body.len(), false),
        };
        all_items.extend(parse_proposal_json_array(&body[..close_rel]));
        let mut next = String::new();
        next.push_str(cur[..start].trim_end());
        if has_close {
            let tail = body[close_rel + 3..].trim();
            if !tail.is_empty() {
                if !next.is_empty() {
                    next.push_str("\n\n");
                }
                next.push_str(tail);
            }
        }
        cur = next;
    }
    (cur, all_items)
}

pub(super) fn strip_fenced_proposals(raw: &str) -> (String, Vec<Value>) {
    strip_fenced_block(raw, "```cleaner-proposals")
}

pub(super) fn strip_fenced_uninstalls(raw: &str) -> (String, Vec<Value>) {
    strip_fenced_block(raw, "```cleaner-uninstall")
}

