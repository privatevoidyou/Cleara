use super::*;
use crate::model::AppInfo;
use crate::util::random_token_hex;

fn win(parts: &[&str]) -> String {
    parts.join(&std::path::MAIN_SEPARATOR.to_string())
}

#[test]
fn agent_path_guard() {
    // 严守个人库根目录本身、系统根目录、Windows、凭据密钥与聊天数据库
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", "Documents"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", "Desktop"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", "Downloads"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", "AppData", "Local"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users"])));
    assert!(!agent_path_allowed(&win(&["C:", "Program Files"])));
    assert!(!agent_path_allowed(&win(&["C:", "Windows", "System32"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", ".ssh", "id_rsa"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", ".codex", "auth.json"])));
    assert!(!agent_path_allowed(&win(&["C:", "Users", "me", ".codex"])));
    // 放开具体子文件/旧安装包/AI 历史记忆/非系统盘浅层目录/第三方 ProgramData 缓存，由用户勾选决定
    assert!(agent_path_allowed(&win(&["C:", "Users", "me", "Downloads", "old_setup.iso"])));
    assert!(agent_path_allowed(&win(&["C:", "Users", "me", ".codex", "sessions"])));
    assert!(agent_path_allowed(&win(&["C:", "ProgramData", "NVIDIA Corporation", "Downloader"])));
    assert!(agent_path_allowed(&win(&["C:", "Users", "me", "AppData", "Local", "Temp"])));
    assert!(agent_path_allowed(&win(&["D:", "TempCache"])));
    assert!(agent_path_allowed(&win(&["D:", "old_installer.iso"])));
    assert!(agent_path_allowed(&win(&["D:", "Games", "Steam", "steamapps", "downloading"])));
}

#[test]
fn propose_rejects_bad_paths() {
    let mut out = vec![];
    let _ = propose_items(
        &json!({"items":[
            {"name":"不存在","path":win(&["C:","nope","nope"]),"risk":"safe","reason":"x"},
            {"name":"系统","path":win(&["C:","Windows","System32","x"]),"risk":"safe","reason":"x"},
            {"name":"文档根目录","path":win(&["C:","Users","me","Documents"]),"risk":"safe","reason":"x"},
            {"name":"SSH密钥","path":win(&["C:","Users","me",".ssh","id_rsa"]),"risk":"safe","reason":"x"}
        ]}),
        &[],
        true,
        &mut out,
    );
    assert!(out.is_empty());
}

#[test]
fn propose_accepts_real_dir_and_caps_risk() {
    let dir = std::env::temp_dir().join(format!("cleaner-propose-test-{}", random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), b"hello").unwrap();

    let mut out = vec![];
    let _ = propose_items(
        &json!({"items":[{"name":"测试目录","path":dir.to_string_lossy(),"risk":"safe","reason":"测试"}]}),
        &[],
        true,
        &mut out,
    );
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].risk, "safe");
    assert_eq!(out[0].files, 1);
    assert!(out[0].id.starts_with("agent_"));

    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}

#[test]
fn propose_respects_whitelist() {
    let dir = std::env::temp_dir().join(format!("cleaner-propose-wl-{}", random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), b"hello").unwrap();

    let mut out = vec![];
    let wl = vec![dir.to_string_lossy().to_string()];
    propose_items(
        &json!({"items":[{"name":"白名单目录","path":dir.to_string_lossy(),"risk":"caution","reason":"x"}]}),
        &wl,
        true,
        &mut out,
    );
    assert!(out.is_empty());

    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}

#[test]
fn strip_and_parse_fenced_proposals_works() {
    let sample = "可以清理以下缓存。\n\n```cleaner-proposals\n[{\"name\":\"示例缓存\",\"path\":\"C:\\\\Temp\\\\a\\\\b\",\"risk\":\"suggest\",\"reason\":\"可重建\"}]\n```";
    let (clean, items) = strip_fenced_proposals(sample);
    assert_eq!(clean, "可以清理以下缓存。");
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["name"], "示例缓存");

    let wrapped = "```json\n{\"items\":[{\"name\":\"x\",\"path\":\"C:\\\\Temp\\\\a\\\\b\"}]}\n```";
    assert_eq!(parse_proposal_json_array(wrapped).len(), 1);
}

#[test]
fn propose_blocks_installed_app_root() {
    let dir = std::env::temp_dir().join(format!("cleaner-approot-{}", random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("app.exe"), b"bin").unwrap();
    let mut roots = std::collections::HashSet::new();
    roots.insert(dir.to_string_lossy().to_ascii_lowercase());
    let mut out = vec![];
    propose_items_with_roots(
        &json!({"items":[{"name":"软件本体","path":dir.to_string_lossy(),"risk":"suggest","reason":"x"}]}),
        &[],
        true,
        &roots,
        &mut out,
    );
    assert!(out.is_empty(), "已安装软件根目录不允许直接注入清理建议");
    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}

#[test]
fn restore_expands_env_and_strips_quotes() {
    let up = std::env::var("USERPROFILE").unwrap_or_default();
    if up.len() > 3 {
        let expanded = restore_redacted_placeholders("`<用户目录>\\AppData\\Local\\Temp`。");
        assert!(expanded.starts_with(up.trim_end_matches('\\')));
        assert!(expanded.ends_with(r"\AppData\Local\Temp"));
    }
    assert_eq!(restore_redacted_placeholders("C:"), "C:\\");
}

#[test]
fn parse_image_data_url_validates_magic_and_rejects_bad_input() {
    let png_1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let (mime, ext, bytes) = parse_image_data_url(png_1x1).unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(ext, "png");
    assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G']));

    assert!(parse_image_data_url("data:image/png;base64,aGVsbG8gd29ybGQ=").is_err());
    assert!(parse_image_data_url("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_err());
    assert!(parse_image_data_url("C:\\Users\\test\\a.png").is_err());
    assert!(parse_image_data_url("data:image/png;base64,***not-base64***").is_err());

    assert_eq!(build_http_user_content("你好", &[]), json!("你好"));
    let multi = build_http_user_content("看图", &[png_1x1.to_string()]);
    assert!(multi.is_array());
    assert_eq!(multi.as_array().unwrap().len(), 2);
    assert_eq!(multi[1]["type"], "image_url");
}

#[test]
fn inspect_directory_supports_query_filter_and_last_modified() {
    let dir = std::env::temp_dir().join(format!("cleaner-inspect-q-{}", random_token_hex()));
    let sub_a = dir.join("https_example-old.com_0.indexeddb.leveldb");
    let sub_b = dir.join("https_keep-me.org_0.indexeddb.leveldb");
    std::fs::create_dir_all(&sub_a).unwrap();
    std::fs::create_dir_all(&sub_b).unwrap();
    std::fs::write(sub_a.join("0001.ldb"), vec![7u8; 2048]).unwrap();
    std::fs::write(sub_b.join("0001.ldb"), vec![9u8; 2048]).unwrap();

    let res = inspect_directory_json(&dir.to_string_lossy(), 20, Some("EXAMPLE-OLD"), &[], false);
    let items = res["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["name"], "https_example-old.com_0.indexeddb.leveldb");
    assert!(items[0]["lastModified"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}

#[test]
fn propose_uninstall_matches_only_real_installed_apps() {
    let installed = vec![AppInfo {
        id: "reg:hklm:HP_Doc".into(),
        name: "HP Documentation".into(),
        publisher: "HP Inc.".into(),
        version: "1.0".into(),
        location: String::new(),
        size_mb: 0.0,
        size_text: "未知".into(),
        drive: String::new(),
        can_uninstall: true,
        uninstall_hint: "官方卸载".into(),
        reason: "支持官方卸载".into(),
        source: "registry".into(),
        estimated: true,
        icon_data: String::new(),
        category: "tool".into(),
    }];
    let mut out = Vec::new();
    let res = propose_uninstall_with_list(
        &json!({"items":[
            {"appId":"reg:hklm:HP_Doc","name":"HP Documentation","reason":"电子说明书，不用可卸"},
            {"appId":"reg:hklm:Fake","name":"Nonexistent","reason":"假条目"}
        ]}),
        &installed,
        &mut out,
    );
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].app_id, "reg:hklm:HP_Doc");
    assert_eq!(res["rejected"].as_array().unwrap().len(), 1);
}

#[test]
fn agent_blocks_os_components_secrets_and_chat_dbs_while_allowing_user_choice_media() {
    // Windows 内置组件与 Microsoft 系统目录硬拦截
    assert!(!agent_path_allowed(r"C:\Program Files\WindowsApps\pkg\app.dll"));
    assert!(!agent_path_allowed(r"C:\Program Files\Windows Defender\a.dll"));
    assert!(!agent_path_allowed(r"C:\ProgramData\Microsoft\Windows Defender\a.dat"));
    assert!(!agent_path_allowed(r"C:\ProgramData\Package Cache\{abc}\setup.msi"));
    // 浏览器个人资料、其父目录（防穿透）、Telegram 登录密钥与聊天软件总根目录/全局配置硬拦截
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Local\Google\Chrome"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Roaming\Mozilla\Firefox"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Roaming\Telegram Desktop"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Local\Google\Chrome\User Data\Default"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\Bookmarks"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\Network\Cookies"));
    assert!(!agent_path_allowed(r"C:\Users\Demo\AppData\Roaming\Microsoft\Protect\S-1-5-21"));
    assert!(!agent_path_allowed(r"D:\WeChat Files"));
    assert!(!agent_path_allowed(r"D:\Tencent Files"));
    assert!(!agent_path_allowed(r"D:\WeChat Files\All Users\config"));
    // 放开浏览器纯缓存、单域名 IndexedDB、聊天媒体/接收文件以及单账号聊天记录目录（交由用户勾选与二次确认）
    assert!(agent_path_allowed(r"D:\WeChat Files\wxid_abc\Msg"));
    assert!(agent_path_allowed(r"D:\xwechat_files\wxid_abc\db_storage"));
    assert!(agent_path_allowed(r"D:\Tencent Files\12345\nt_qq\nt_db"));
    assert!(agent_path_allowed(r"D:\WeChat Files\wxid_abc\FileStorage\Video"));
    assert!(agent_path_allowed(r"D:\WeChat Files\wxid_abc\FileStorage\File\2026\a.zip"));
    assert!(agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\Cache\Cache_Data"));
    assert!(agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\WebStorage"));
    assert!(agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\IndexedDB"));
    assert!(agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Default\IndexedDB\https_old.example.com_0.indexeddb.leveldb"));
    assert!(agent_path_allowed(r"C:\Users\Demo\AppData\Local\Microsoft\Edge\User Data\Crashpad"));

    let mut roots = std::collections::HashSet::new();
    roots.insert(r"d:\library\tools\vendor\demoapp".to_string());
    // 双向覆盖拦截：已安装软件根目录依然走官方卸载卡片
    assert!(is_installed_app_root(r"D:\Library\Tools\Vendor\DemoApp", &roots));
    assert!(is_installed_app_root(r"D:\Library\Tools\Vendor\DemoApp\Binaries\Win64", &roots));
    assert!(is_installed_app_root(r"D:\Library\Tools\Vendor", &roots));
    assert!(!is_installed_app_root(r"D:\Library\Tools\DemoAppBackup\Temp", &roots));
}

#[test]
fn propose_uninstall_rejects_mismatched_id_and_name() {
    let installed = vec![
        AppInfo {
            id: "reg:hklm:AppA".into(),
            name: "Alpha Tool".into(),
            publisher: "Vendor".into(),
            version: "1.0".into(),
            location: String::new(),
            size_mb: 0.0,
            size_text: "未知".into(),
            drive: String::new(),
            can_uninstall: true,
            uninstall_hint: "官方卸载".into(),
            reason: String::new(),
            source: "registry".into(),
            estimated: true,
            icon_data: String::new(),
            category: "tool".into(),
        },
        AppInfo {
            id: "reg:hklm:AppB".into(),
            name: "Beta Tool".into(),
            publisher: "Vendor".into(),
            version: "1.0".into(),
            location: String::new(),
            size_mb: 0.0,
            size_text: "未知".into(),
            drive: String::new(),
            can_uninstall: true,
            uninstall_hint: "官方卸载".into(),
            reason: String::new(),
            source: "registry".into(),
            estimated: true,
            icon_data: String::new(),
            category: "tool".into(),
        },
    ];
    let mut out = Vec::new();
    let res = propose_uninstall_with_list(
        &json!({"items":[{"appId":"reg:hklm:AppA","name":"Beta Tool","reason":"冲突测试"}]}),
        &installed,
        &mut out,
    );
    assert!(out.is_empty(), "ID 与软件名不一致时必须拒绝");
    assert_eq!(res["rejected"].as_array().unwrap().len(), 1);
}

#[test]
fn sse_tool_call_deduplicates_repeated_name_and_id() {
    let mut acc = Vec::new();
    merge_sse_tool_call(
        &mut acc,
        &json!({"index": 0, "id": "call_1", "function": {"name": "inspect_directory", "arguments": "{\"path\":"}}),
    );
    merge_sse_tool_call(
        &mut acc,
        &json!({"index": 0, "id": "call_1", "function": {"name": "inspect_directory", "arguments": "\"C:\\\\\"}"}}),
    );
    assert_eq!(acc.len(), 1);
    assert_eq!(acc[0].id, "call_1");
    assert_eq!(acc[0].name, "inspect_directory");
    assert_eq!(acc[0].arguments, "{\"path\":\"C:\\\\\"}");
}

#[test]
fn agy_stream_json_parser_extracts_result_deltas_and_errors() {
    let ok_out = concat!(
        r#"{"event":"init","conversation_id":"1"}"#, "\n",
        r#"{"event":"step_update","step_update":{"text_delta":"Hel"}}"#, "\n",
        r#"{"event":"step_update","step_update":{"text_delta":"lo"}}"#, "\n",
        r#"{"event":"result","result":{"status":"SUCCESS","response":"Hello world\n"}}"#, "\n",
    );
    assert_eq!(parse_agy_stream_json(ok_out).unwrap(), "Hello world");

    let delta_only = concat!(
        r#"{"event":"step_update","step_update":{"text_delta":"42"}}"#, "\n",
    );
    assert_eq!(parse_agy_stream_json(delta_only).unwrap(), "42");

    let err_out = r#"{"event":"result","result":{"status":"ERROR","response":"","error":"not logged in"}}"#;
    assert!(parse_agy_stream_json(err_out).unwrap_err().contains("not logged in"));

    assert!(is_safe_cli_model_id("gemini-4-neon-high"));
    assert!(is_safe_cli_model_id("anthropic/claude-sonnet-5-5"));
    assert!(!is_safe_cli_model_id("--dangerously-skip-permissions"));
    assert!(!is_safe_cli_model_id("foo & calc"));
}

#[test]
fn agy_live_emitter_streams_clean_text_and_hides_proposal_fence() {
    let mut em = AgyLiveEmitter::default();
    let e1 = em.feed_line(r#"{"event":"step_update","step_update":{"thinking_delta":"hmm"}}"#);
    assert_eq!(e1.len(), 1);
    assert_eq!(e1[0].0, "status");

    let e2 = em.feed_line(r#"{"event":"step_update","step_update":{"text_delta":"🟢 放心删：缓存"}}"#);
    assert_eq!(e2, vec![("delta", "🟢 放心删：缓存".to_string())]);

    // Split fence across two chunks: trailing backticks must be buffered so raw ``` never leaks
    let e3 = em.feed_line(r#"{"event":"step_update","step_update":{"text_delta":"\n\n``"}}"#);
    assert_eq!(e3, vec![("delta", "\n\n".to_string())]);

    let e4 = em.feed_line(r#"{"event":"step_update","step_update":{"text_delta":"`cleaner-proposals\n[]\n```"}}"#);
    assert_eq!(e4, vec![("status", "正在整理左侧推荐清单…".to_string())]);

    let e5 = em.feed_line(r#"{"event":"step_update","step_update":{"text_delta":"extra"}}"#);
    assert!(e5.is_empty());
}

#[test]
fn cli_error_hint_strips_ansi_and_picks_tail_error_over_banner() {
    let noisy = "\x1b[33mWARNING: This thread is configured to ask a human...\x1b[0m\n\
        lots of startup banner lines...\n\
        2026-12-22 WARN codex_mcp_startup: MCP server unavailable\n\
        hook: SessionStart\n\
        \x1b[31mERROR: Quota exceeded. Check your plan and billing details.\x1b[0m\n";
    let hint = extract_cli_error_hint(noisy);
    assert!(hint.contains("Quota exceeded"), "got: {hint}");
    assert!(!hint.contains("\x1b["), "must strip ANSI: {hint}");
    assert_eq!(strip_ansi("\x1b[32mhello\x1b[0m\r\nworld"), "hello\nworld");
}

#[test]
fn sse_captures_reasoning_content_and_triggers_thinking_once() {
    let mut content = String::new();
    let mut reasoning = String::new();
    let mut tool_acc = Vec::new();
    let mut done = false;
    let mut saw_finish = false;
    let mut sent_thinking = false;
    let mut think_count = 0usize;
    let mut on_event = |kind: &str, _payload: &str| {
        if kind == "status" {
            think_count += 1;
        }
    };
    process_sse_line(
        r#"data: {"choices":[{"delta":{"reasoning_content":"先看 C 盘"}}]}"#,
        &mut content,
        &mut reasoning,
        &mut tool_acc,
        &mut done,
        &mut saw_finish,
        &mut sent_thinking,
        &mut on_event,
    )
    .unwrap();
    process_sse_line(
        r#"data: {"choices":[{"delta":{"reasoning_content":"再查缓存"}}]}"#,
        &mut content,
        &mut reasoning,
        &mut tool_acc,
        &mut done,
        &mut saw_finish,
        &mut sent_thinking,
        &mut on_event,
    )
    .unwrap();
    process_sse_line(
        r#"data: {"choices":[{"delta":{"content":"可以清理"},"finish_reason":"stop"}]}"#,
        &mut content,
        &mut reasoning,
        &mut tool_acc,
        &mut done,
        &mut saw_finish,
        &mut sent_thinking,
        &mut on_event,
    )
    .unwrap();
    assert_eq!(think_count, 1);
    assert_eq!(reasoning, "先看 C 盘再查缓存");
    assert_eq!(content, "可以清理");
    assert!(saw_finish);
}

#[test]
fn codex_json_parser_and_live_emitter_work() {
    let sample = concat!(
        r#"{"type":"thread.started","thread_id":"t1"}"#, "\n",
        r#"{"type":"turn.started"}"#, "\n",
        r#"{"type":"item.completed","item":{"id":"i1","type":"reasoning","text":"thinking"}}"#, "\n",
        r#"{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"放心删 Temp"}}"#, "\n",
    );
    let (msg, err) = parse_codex_json_output(sample);
    assert_eq!(msg, "放心删 Temp");
    assert!(err.is_empty());

    let err_sample = concat!(
        r#"{"type":"turn.started"}"#, "\n",
        r#"{"type":"error","message":"Quota exceeded"}"#, "\n",
        r#"{"type":"turn.failed","error":{"message":"Quota exceeded. Check plan."}}"#, "\n",
    );
    let (_, err2) = parse_codex_json_output(err_sample);
    assert_eq!(err2, "Quota exceeded. Check plan.");

    let mut em = CodexLiveEmitter::new(true);
    assert_eq!(em.feed_line(r#"{"type":"turn.started"}"#).len(), 1);
    assert_eq!(
        em.feed_line(r#"{"type":"item.started","item":{"type":"reasoning"}}"#)[0].0,
        "status"
    );
}

#[test]
fn propose_fills_fallback_name_when_model_omits_name() {
    let dir = std::env::temp_dir().join(format!("cleaner-noname-test-{}", random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("x.tmp"), b"12345").unwrap();
    let mut out = vec![];
    propose_items(
        &json!({"items":[{"path":dir.to_string_lossy(),"risk":"suggest","reason":"测试缺省名称"}]}),
        &[],
        false,
        &mut out,
    );
    assert_eq!(out.len(), 1);
    assert!(!out[0].name.is_empty());
    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}

#[test]
fn http_effort_and_tools_unsupported_helpers_work() {
    assert!(normalize_http_effort("custom", "https://ark.cn-beijing.volces.com/api/v3", "high").is_none());
    assert!(normalize_http_effort("custom", "https://api.deepseek.com/v1", "xhigh").is_none());
    assert_eq!(
        normalize_http_effort("custom", "https://api.openai.com/v1", "ultra").as_deref(),
        Some("high")
    );
    assert_eq!(
        normalize_http_effort("magpie", "http://127.0.0.1:3425/v1", "xhigh").as_deref(),
        Some("xhigh")
    );
    assert!(is_tools_unsupported_http_error(400, "model does not support tools"));
    assert!(!is_tools_unsupported_http_error(401, "invalid api key"));
    assert_eq!(
        extract_first_win_path("帮我看看 D:\\MyCache\\Temp 能不能删").as_deref(),
        Some(r"D:\MyCache\Temp")
    );
    assert_eq!(
        extract_first_win_path("请问“C:\\Users\\Demo\\.cache”能清吗？").as_deref(),
        Some(r"C:\Users\Demo\.cache")
    );
}

#[test]
fn sensitive_browser_and_chat_guard_allows_cache_descendants_only() {
    // 浏览器缓存子目录/后代文件应放行
    assert!(!is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\local\google\chrome\user data\crashpad\reports\abc.dmp"
    ));
    assert!(!is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\local\google\chrome\user data\default\cache\cache_data\f_0001"
    ));
    assert!(!is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\local\mozilla\firefox\profiles\abc.default\cache2\entries\xyz"
    ));
    assert!(!is_sensitive_browser_or_chat_path(
        r"c:\users\demo\documents\wechat files\wxid_123\cache\temp.bin"
    ));
    // 浏览器登录态/书签/聊天凭据仍必须拦截
    assert!(is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\local\google\chrome\user data\default\login data"
    ));
    assert!(is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\local\google\chrome\user data\local state"
    ));
    assert!(is_sensitive_browser_or_chat_path(
        r"c:\users\demo\appdata\roaming\telegram desktop\tdata\key_datas"
    ));
}

#[test]
fn agy_live_emitter_streams_normal_code_blocks_and_hides_proposal_blocks() {
    let mut em = AgyLiveEmitter::default();
    let line1 = json!({
        "event": "step_update",
        "step_update": { "text_delta": "可运行命令：\n```powershell\nGet-ChildItem\n```\n接着整理建议：\n```cleaner-proposals\n{\"items\":[]}\n```" }
    })
    .to_string();
    let events = em.feed_line(&line1);
    let joined_deltas: String = events
        .iter()
        .filter(|(k, _)| *k == "delta")
        .map(|(_, v)| v.as_str())
        .collect();
    assert!(joined_deltas.contains("```powershell\nGet-ChildItem\n```"), "got: {joined_deltas}");
    assert!(!joined_deltas.contains("cleaner-proposals"), "got: {joined_deltas}");
    assert!(events.iter().any(|(k, _)| *k == "status"));

    let err_ndjson = concat!(
        r#"{"event":"step_update","step_update":{"text_delta":"部分回复"}}"#, "\n",
        r#"{"event":"result","result":{"status":"ERROR","error":"Model quota exhausted"}}"#, "\n",
    );
    let parsed = parse_agy_stream_json(err_ndjson);
    assert!(parsed.is_err());
    assert!(parsed.unwrap_err().contains("quota"));
}

#[test]
fn strip_fenced_block_handles_multiple_and_mixed_case_blocks() {
    let sample = "前文\n```CLEANER-PROPOSALS\n{\"items\":[{\"path\":\"C:\\\\Temp\\\\a\"}]}\n```\n中段\n```cleaner-proposals\n{\"items\":[{\"path\":\"C:\\\\Temp\\\\b\"}]}\n```\n尾注";
    let (clean, items) = strip_fenced_block(sample, "```cleaner-proposals");
    assert_eq!(items.len(), 2);
    assert!(clean.contains("前文") && clean.contains("中段") && clean.contains("尾注"));
    assert!(!clean.to_ascii_lowercase().contains("cleaner-proposals"));
}

#[test]
fn extract_first_win_path_handles_unquoted_space_paths() {
    let dir = std::env::temp_dir().join(format!("cleara space dir {}", random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    let prompt = format!("帮我看看 {} 里面是什么", dir.display());
    let found = extract_first_win_path(&prompt);
    assert_eq!(found.as_deref(), Some(dir.to_string_lossy().as_ref()));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ai_risk_downgrades_git_repo_cache_vdisk_and_unknown_dirs_to_caution() {
    assert!(is_user_choice_caution_path(r"C:\Users\demo\.cache\huggingface"));
    assert!(is_user_choice_caution_path(r"D:\VMs\ubuntu\ext4.vhdx"));
    assert!(!is_known_cache_or_temp_path(r"D:\MyWork\ClientProject"));
    assert!(is_known_cache_or_temp_path(r"C:\Users\demo\AppData\Local\Temp\foo"));
    assert!(is_known_cache_or_temp_path(r"D:\App\Cache\data"));

    // 含 .git 的项目目录即使位于 temp 下且模型标 safe，也必须强制降级为 caution
    let repo_dir = std::env::temp_dir().join(format!("cleara-git-repo-{}", random_token_hex()));
    std::fs::create_dir_all(repo_dir.join(".git")).unwrap();
    std::fs::write(repo_dir.join("main.rs"), b"fn main() {}").unwrap();
    let mut out = vec![];
    propose_items(
        &json!({"items":[{"name":"项目仓库","path":repo_dir.to_string_lossy(),"risk":"safe","reason":"test"}]}),
        &[],
        false,
        &mut out,
    );
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].risk, "caution");
    let _ = crate::util::safe_remove_dir_no_follow(&repo_dir);
}

#[test]
fn system_prompt_respects_language_setting() {
    let zh = super::system_prompt_for_lang("zh-CN");
    let en = super::system_prompt_for_lang("en-US");
    assert!(!zh.contains("UI LANGUAGE OVERRIDE"));
    assert!(en.contains("UI LANGUAGE OVERRIDE"));
    assert!(en.contains("plain English"));

    let ex_en = super::extract_system_for_lang("en-US");
    assert!(ex_en.contains("UI LANGUAGE OVERRIDE"));
}

#[test]
fn chat_safety_blocks_ancestor_bypass_and_broad_nt_qq_while_english_intent_works() {
    // 上层目录叫 Downloads 绝不能放行 WeChat Files 下非白名单配置目录
    assert!(!agent_path_allowed(r"D:\Downloads\WeChat Files\wxid_123\config\AccInfo.dat"));
    // nt_qq 顶层配置/密钥目录必须拦截，仅放行 nt_data / nt_db
    assert!(!agent_path_allowed(r"D:\Tencent Files\123456\nt_qq\global\key.dat"));
    assert!(agent_path_allowed(r"D:\Tencent Files\123456\nt_qq\nt_data\Pic"));

    // 英文意图识别覆盖全盘热点与窄查询
    let (full_en, hot_en, _) = super::tools::classify_cli_query_intent("My C: drive is almost full, scan all drives for large files");
    assert!(full_en && hot_en);
    let (full_narrow, hot_narrow, _) = super::tools::classify_cli_query_intent("Is this startup item safe to disable?");
    assert!(!full_narrow && !hot_narrow);
}

#[test]
fn agy_ro_settings_json_uses_valid_schema_and_denies_all_tools() {
    let v: serde_json::Value = serde_json::from_str(super::cli::AGY_RO_SETTINGS_JSON).unwrap();
    let obj = v.as_object().unwrap();
    // agy --settings 会拒绝未知顶层字段 mcpServers
    assert!(!obj.contains_key("mcpServers"));
    let deny = obj["permissions"]["deny"].as_array().unwrap();
    assert!(deny.iter().any(|x| x.as_str() == Some("*")));
    assert!(deny.iter().any(|x| x.as_str() == Some("mcp(*)")));
}

#[test]
fn agy_image_ro_settings_scopes_read_file_and_denies_mutations() {
    let work_dir = std::path::Path::new(r"C:\Users\demo\AppData\Local\cleaner\run\cleaner-ai-ro-abc");
    let raw = super::cli::build_agy_image_ro_settings(work_dir);
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(v["agentMode"], "");
    assert_eq!(v["toolPermission"], "request-review");
    let allow = v["permissions"]["allow"].as_array().unwrap();
    assert!(allow.iter().any(|x| x.as_str() == Some("read_file(/Users/demo/AppData/Local/cleaner/run/cleaner-ai-ro-abc)")));
    assert!(allow.iter().any(|x| x.as_str() == Some("read_file(C:/Users/demo/AppData/Local/cleaner/run/cleaner-ai-ro-abc)")));
    let deny = v["permissions"]["deny"].as_array().unwrap();
    for must_deny in ["command(*)", "write_file(*)", "edit_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] {
        assert!(deny.iter().any(|x| x.as_str() == Some(must_deny)), "missing deny rule: {must_deny}");
    }
    assert!(!deny.iter().any(|x| x.as_str() == Some("*")));
    assert!(!deny.iter().any(|x| x.as_str() == Some("unsandboxed(*)")));

    let mut em = AgyLiveEmitter::default();
    let ev = em.feed_line(r#"{"event":"step_update","step_update":{"step_type":"tool","tool_name":"read_file","state":"ACTIVE"}}"#);
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0].0, "status");
    assert!(ev[0].1.contains("截图"));

    let denied_only = r#"{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"read_file"}]}}"#;
    assert!(parse_agy_stream_json(denied_only).is_err());
}

#[test]
fn claude_stream_json_multimodal_encode_and_parse_work() {
    let img = CliImage {
        mime: "image/png",
        ext: "png",
        base64: "iVBORw0KGgo=".into(),
        bytes: vec![0x89, b'P', b'N', b'G'],
    };
    let line = build_claude_stream_json_user_input("分析截图", &[img]);
    let v: serde_json::Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(v["type"], "user");
    assert_eq!(v["message"]["role"], "user");
    let content = v["message"]["content"].as_array().unwrap();
    assert_eq!(content.len(), 2);
    assert_eq!(content[0]["type"], "image");
    assert_eq!(content[0]["source"]["type"], "base64");
    assert_eq!(content[0]["source"]["media_type"], "image/png");
    assert_eq!(content[0]["source"]["data"], "iVBORw0KGgo=");
    assert_eq!(content[1]["type"], "text");
    assert_eq!(content[1]["text"], "分析截图");

    let ok_stream = concat!(
        r#"{"type":"system","subtype":"init"}"#, "\n",
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"草稿"}]}}"#, "\n",
        r#"{"type":"result","subtype":"success","is_error":false,"result":"🟢 放心删：浏览器缓存"}"#, "\n",
    );
    assert_eq!(parse_claude_stream_json(ok_stream).unwrap(), "🟢 放心删：浏览器缓存");

    let fallback_stream = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"来自 assistant 文本"}]}}"#;
    assert_eq!(parse_claude_stream_json(fallback_stream).unwrap(), "来自 assistant 文本");

    let err_stream = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Image input unsupported"}"#;
    assert!(parse_claude_stream_json(err_stream).unwrap_err().contains("Image input unsupported"));
}

#[test]
fn detect_requested_drives_handles_zh_en_and_avoids_false_positives() {
    use super::tools::detect_requested_drives;

    assert_eq!(
        detect_requested_drives("帮我看一下F盘哪些能清理，应该有很多我项目的东西"),
        vec!['F']
    );
    assert_eq!(detect_requested_drives("帮我看看 f 盘和 D: 盘"), vec!['F', 'D']);
    assert_eq!(detect_requested_drives("Check drive E for large caches"), vec!['E']);
    assert_eq!(detect_requested_drives("My F: drive is running out of space"), vec!['F']);
    assert_eq!(detect_requested_drives("全盘看看 F 盘和 C 盘能删啥"), Vec::<char>::new());
    assert_eq!(
        detect_requested_drives("My C: drive is almost full, scan all drives for large files"),
        Vec::<char>::new()
    );
    // 绝不误把英文词或 URL 协议当盘符
    assert_eq!(
        detect_requested_drives("帮我清理 app 目录、src 目录和 https://example.com 缓存"),
        Vec::<char>::new()
    );
    assert_eq!(detect_requested_drives("16:9 比例或 A:B 测试"), Vec::<char>::new());

    // 非 C 盘提问必须同样触发目录热点采集
    let (full_f, hot_f, _) =
        super::tools::classify_cli_query_intent("帮我看一下F盘哪些能清理");
    assert!(full_f && hot_f);
}

#[test]
fn propose_items_scoped_filters_unrequested_drives_and_recognizes_rust_build_caches() {
    let dir = std::env::temp_dir().join(format!("cleara-scope-{}", random_token_hex()));
    let target_dir = dir.join("src-tauri").join("target").join("debug").join("deps");
    let src_dir = dir.join("src-tauri").join("src");
    std::fs::create_dir_all(&target_dir).unwrap();
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::write(dir.join("src-tauri").join("Cargo.toml"), b"[package]\nname=\"demo\"\n").unwrap();
    std::fs::write(target_dir.join("demo.rlib"), b"compiled-cache").unwrap();
    std::fs::write(src_dir.join("main.rs"), b"fn main() {}").unwrap();

    let temp_drive = dir
        .to_string_lossy()
        .chars()
        .next()
        .unwrap_or('C')
        .to_ascii_uppercase();
    let other_drive = if temp_drive == 'Z' { 'Y' } else { 'Z' };

    // 1) 当限定为其他盘符时，当前盘上的目录必须全部拦截
    let mut blocked_out = vec![];
    let rej_summary = super::tools::propose_items_scoped(
        &json!({"items":[{"name":"编译缓存","path":target_dir.to_string_lossy(),"risk":"safe","reason":"可重建"}]}),
        &[],
        false,
        &[other_drive],
        &mut blocked_out,
    );
    assert!(blocked_out.is_empty());
    assert_eq!(rej_summary["rejected"].as_array().unwrap().len(), 1);

    // 2) 当限定为同盘符时，Rust/Tauri target 编译缓存通过校验且保留 safe 级别（不被误降级为 caution），而 src 源码目录被硬拦截
    let mut ok_out = vec![];
    let _ = super::tools::propose_items_scoped(
        &json!({"items":[
            {"name":"编译缓存","path":target_dir.to_string_lossy(),"risk":"safe","reason":"可重建"},
            {"name":"项目源码","path":src_dir.to_string_lossy(),"risk":"caution","reason":"不应删"}
        ]}),
        &[],
        false,
        &[temp_drive],
        &mut ok_out,
    );
    assert_eq!(ok_out.len(), 1);
    assert_eq!(ok_out[0].risk, "safe");
    assert!(!agent_path_allowed(&src_dir.to_string_lossy()));
    assert!(is_known_cache_or_temp_path(&dir.join("src-tauri").join("target").to_string_lossy()));
    assert!(is_known_cache_or_temp_path(r"F:\computer_cleaner\src-tauri\target\debug\deps"));
    assert!(is_known_cache_or_temp_path(r"F:\computer_cleaner\src-tauri\target"));
    assert!(!is_known_cache_or_temp_path(r"F:\computer_cleaner\src"));

    let _ = crate::util::safe_remove_dir_no_follow(&dir);
}
