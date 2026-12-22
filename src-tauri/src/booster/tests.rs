use super::*;
use crate::model::BoosterConfig;
use std::collections::HashSet;
use windows::Win32::System::Threading::GetCurrentProcess;

fn fake_proc(pid: u32, ppid: u32, exe: &str, path: Option<&str>, created: u64) -> ProcInfo {
    ProcInfo {
        pid,
        ppid,
        exe_name: exe.into(),
        path: path.map(str::to_string),
        session: Some(1),
        created_100ns: Some(created),
        private_bytes: 100 * 1024 * 1024,
        working_set: 80 * 1024 * 1024,
        critical: false,
    }
}

#[test]
fn protected_core_blocks_system_windows_self_and_other_session() {
    let mut self_fam = HashSet::new();
    self_fam.insert(999);
    let wp = r"c:\windows\";
    assert!(is_protected_core(&fake_proc(4, 0, "System", Some(r"C:\app.exe"), 1), &self_fam, 1, wp));
    assert!(is_protected_core(&fake_proc(999, 100, "app.exe", Some(r"C:\app.exe"), 1), &self_fam, 1, wp));
    assert!(is_protected_core(&fake_proc(200, 100, "explorer.exe", Some(r"C:\Other\explorer.exe"), 1), &self_fam, 1, wp));
    assert!(is_protected_core(&fake_proc(201, 100, "tool.exe", Some(r"C:\Windows\System32\tool.exe"), 1), &self_fam, 1, wp));
    assert!(is_protected_core(&fake_proc(202, 100, "denied.exe", None, 1), &self_fam, 1, wp));
    let mut other_sess = fake_proc(203, 100, "user.exe", Some(r"D:\Apps\user.exe"), 1);
    other_sess.session = Some(2);
    assert!(is_protected_core(&other_sess, &self_fam, 1, wp));
    assert!(!is_protected_core(&fake_proc(204, 100, "demo.exe", Some(r"D:\Apps\demo.exe"), 1), &self_fam, 1, wp));

    // 音频驱动、输入法、触控板与 Windows 内置能力必须全程受保护（即使在 Session 1 且位于 C:\Windows 外）
    assert!(is_protected_core(
        &fake_proc(205, 100, "RtkAudUService64.exe", Some(r"C:\Program Files\Realtek\Audio\HDA\RtkAudUService64.exe"), 1),
        &self_fam,
        1,
        wp
    ));
    assert!(is_protected_core(
        &fake_proc(206, 100, "SogouIME.exe", Some(r"D:\IME\SogouIME.exe"), 1),
        &self_fam,
        1,
        wp
    ));
    assert!(is_protected_core(
        &fake_proc(207, 100, "ScreenSketch.exe", Some(r"C:\Program Files\WindowsApps\Microsoft.ScreenSketch_11.0\ScreenSketch.exe"), 1),
        &self_fam,
        1,
        wp
    ));
    assert!(is_protected_core(
        &fake_proc(208, 100, "DtsApo4Service.exe", Some(r"C:\Program Files\DTS\DtsApo4Service.exe"), 1),
        &self_fam,
        1,
        wp
    ));
}

#[test]
fn trim_exempt_protects_foreground_children_and_active_audio() {
    let procs = vec![
        fake_proc(10, 1, "chrome.exe", Some(r"C:\Program Files\Google\Chrome\chrome.exe"), 100),
        fake_proc(11, 10, "chrome.exe", Some(r"C:\Program Files\Google\Chrome\chrome.exe"), 110),
        fake_proc(12, 10, "audio_helper.exe", Some(r"D:\Tools\audio_helper.exe"), 120),
        fake_proc(20, 1, "player.exe", Some(r"D:\Apps\player.exe"), 100),
        fake_proc(30, 1, "idle_bg.exe", Some(r"D:\Apps\idle_bg.exe"), 100),
    ];
    let eligible: HashSet<u32> = [10, 11, 12, 20, 30].into_iter().collect();
    let mut inv = WinInventory::default();
    inv.visible.insert(10, vec![(1, "Chrome".into(), 1000)]);
    inv.z_order_active_pids.push(10);
    let active_audio: HashSet<u32> = [20].into_iter().collect();

    let exempt = collect_trim_exempt_pids(&procs, &inv, &eligible, &active_audio, Some(10), None);
    assert!(exempt.contains(&10), "当前焦点前台主进程免整理");
    assert!(exempt.contains(&11), "当前焦点前台同 exe 音频/GPU 子进程免整理");
    assert!(exempt.contains(&12), "当前焦点前台子进程树免整理");
    assert!(exempt.contains(&20), "正在放音的音频会话进程免整理");
    assert!(!exempt.contains(&30), "非焦点闲置进程允许温和整理");
}

#[test]
fn descendants_enforce_creation_time_and_stop_at_ineligible() {
    let procs = vec![
        fake_proc(10, 1, "app.exe", Some(r"D:\app.exe"), 100),
        fake_proc(11, 10, "child_ok.exe", Some(r"D:\child.exe"), 120),
        fake_proc(12, 10, "reused_pid.exe", Some(r"D:\old.exe"), 50),
        fake_proc(13, 10, "whitelisted.exe", Some(r"D:\wl.exe"), 130),
        fake_proc(14, 13, "grandchild_behind_wl.exe", Some(r"D:\gc.exe"), 140),
    ];
    let eligible: HashSet<u32> = [10, 11, 12, 14].into_iter().collect();
    let got = collect_verified_descendants(&[10], &procs, &eligible);
    assert_eq!(got, vec![11]);
}

#[test]
fn booster_config_roundtrip_normalizes_case() {
    let dir = std::env::temp_dir().join(format!("cleaner-boost-cfg-{}", crate::util::random_token_hex()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("booster.json");
    let mut cfg = BoosterConfig::default();
    cfg.checked.insert(r"C:\Apps\Demo.EXE".into());
    cfg.whitelist.insert("WeChat.EXE".into());
    save_config_at(&p, cfg).unwrap();
    let loaded = load_config_at(&p);
    assert!(loaded.checked.contains(r"c:\apps\demo.exe"));
    assert!(loaded.whitelist.contains("wechat.exe"));

    // 损坏的 booster.json 在严格模式下必须报错，绝不能悄悄回退为空白名单
    std::fs::write(&p, b"{ broken json").unwrap();
    assert!(load_config_strict_at(&p).is_err());

    // 64 位 FILETIME 十进制字符串往返不能丢精度（超出 JS Number.MAX_SAFE_INTEGER）
    let ft: u64 = 134_125_768_912_345_671;
    let as_str = ft.to_string();
    assert_eq!(as_str.parse::<u64>().unwrap(), ft);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tcp_port_decode_scope_and_png_encoder_work() {
    // 8080 = 0x1F90 -> network byte order low 16 bits = 0x901F
    assert_eq!(port_from_network_u32(0x0000_901F), 8080);
    assert_eq!(classify_bind_scope("127.0.0.1"), "仅本机");
    assert_eq!(classify_bind_scope("::1"), "仅本机");
    assert_eq!(classify_bind_scope("0.0.0.0"), "全网卡");
    assert_eq!(classify_group_kind(true, true), "foreground");
    assert_eq!(classify_group_kind(false, true), "tray");
    assert_eq!(classify_group_kind(false, false), "background");

    let rgba = vec![255u8; 4 * 4 * 4];
    let png = encode_rgba_png(4, 4, &rgba);
    assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    assert_eq!(u32::from_be_bytes([png[16], png[17], png[18], png[19]]), 4);
    assert_eq!(u32::from_be_bytes([png[20], png[21], png[22], png[23]]), 4);
}

#[test]
fn partition_merges_wechatappex_without_double_count_and_keeps_launched_browser_separate() {
    // 模拟真机场景：
    // - Weixin.exe (PID 100, 460 MB) 拉起 2 个 WeChatAppEx.exe (PID 101/102, 各 2.13 GB，其中 102 打开了小程序窗口)
    // - 用户在微信内点击网页链接拉起了外部 Chrome (PID 200, 800 MB) 及 Chrome 渲染子进程 (PID 201, 500 MB)
    let mut wx = fake_proc(100, 1, "Weixin.exe", Some(r"C:\Program Files\Tencent\Weixin\Weixin.exe"), 1000);
    wx.private_bytes = 460 * 1024 * 1024;
    let mut appex1 = fake_proc(
        101,
        100,
        "WeChatAppEx.exe",
        Some(r"C:\Users\demo\AppData\Roaming\Tencent\xwechat\XPlugin\WeChatAppEx.exe"),
        1100,
    );
    appex1.private_bytes = 2130 * 1024 * 1024;
    let mut appex2 = fake_proc(
        102,
        100,
        "WeChatAppEx.exe",
        Some(r"C:\Users\demo\AppData\Roaming\Tencent\xwechat\XPlugin\WeChatAppEx.exe"),
        1200,
    );
    appex2.private_bytes = 2130 * 1024 * 1024;

    let mut chrome = fake_proc(
        200,
        100,
        "chrome.exe",
        Some(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        1500,
    );
    chrome.private_bytes = 800 * 1024 * 1024;
    let mut chrome_tab = fake_proc(
        201,
        200,
        "chrome.exe",
        Some(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        1600,
    );
    chrome_tab.private_bytes = 500 * 1024 * 1024;

    let procs = vec![wx, appex1, appex2, chrome, chrome_tab];
    let eligible: HashSet<u32> = [100, 101, 102, 200, 201].into_iter().collect();
    let mut inv = WinInventory::default();
    inv.visible.insert(100, vec![(1, "微信".into(), 500_000)]);
    inv.visible.insert(102, vec![(2, "小程序".into(), 300_000)]);
    inv.visible.insert(200, vec![(3, "Google Chrome".into(), 900_000)]);

    let part = partition_processes_by_owner_key(&procs, &eligible, &inv, true);
    // 必须只生成 Weixin 与 Chrome 两组，绝不能多出一组独立的 WeChatAppEx 重复计费
    assert_eq!(part.len(), 2, "keys={:?}", part.keys().collect::<Vec<_>>());
    let wx_grp = part.get(r"c:\program files\tencent\weixin\weixin.exe").unwrap();
    assert_eq!(wx_grp.len(), 3, "微信应合并自身与两个 WeChatAppEx 子进程");
    let wx_mb: u64 = wx_grp.iter().map(|p| p.private_bytes / (1024 * 1024)).sum();
    assert_eq!(wx_mb, 460 + 2130 + 2130);

    let ch_grp = part
        .get(r"c:\program files\google\chrome\application\chrome.exe")
        .unwrap();
    assert_eq!(ch_grp.len(), 2, "微信拉起的外部独立浏览器应保持独立分组");
}

#[test]
fn shared_tool_folder_and_tencent_apps_do_not_merge_and_idle_gui_is_trimmable() {
    assert_ne!(
        app_install_vendor_root(r"D:\Tools\AppA\a.exe"),
        app_install_vendor_root(r"D:\Tools\AppB\b.exe"),
        "D:\\Tools 下不同独立软件不能共享归组根"
    );
    assert_ne!(
        app_install_vendor_root(r"D:\Games\GameOne\bin\g.exe"),
        app_install_vendor_root(r"D:\Games\GameTwo\bin\g.exe"),
        "D:\\Games 下不同游戏不能共享归组根"
    );

    let wx = fake_proc(100, 1, "Weixin.exe", Some(r"C:\Program Files\Tencent\Weixin\Weixin.exe"), 1000);
    let qq = fake_proc(200, 100, "QQ.exe", Some(r"C:\Program Files\Tencent\QQNT\QQ.exe"), 1200);
    let idle_gui = fake_proc(300, 1, "Code.exe", Some(r"D:\Tools\Editor\Code.exe"), 1300);
    let procs = vec![wx, qq, idle_gui];
    let eligible: HashSet<u32> = [100, 200, 300].into_iter().collect();
    let mut inv = WinInventory::default();
    inv.visible.insert(100, vec![(1, "微信".into(), 500_000)]);
    inv.visible.insert(200, vec![(2, "QQ".into(), 500_000)]);
    inv.visible.insert(300, vec![(3, "VS Code".into(), 500_000)]);
    let part = partition_processes_by_owner_key(&procs, &eligible, &inv, true);
    assert_eq!(part.len(), 3, "微信、QQ 与独立编辑器必须保持独立分组，不能同属 Tencent 就合并误杀");

    let exempt = collect_trim_exempt_pids(&procs, &inv, &eligible, &HashSet::new(), Some(100), Some(&part));
    assert!(exempt.contains(&100), "当前活跃前台微信免整理");
    assert!(!exempt.contains(&300), "非焦点闲置窗口软件应允许安全瘦身");

    // AppData\Local\Programs\*、Packages\* 与 C:\Users\* 下独立软件不能误合并
    assert_ne!(
        app_install_vendor_root(r"C:\Users\alice\AppData\Local\Programs\Microsoft VS Code\Code.exe"),
        app_install_vendor_root(r"C:\Users\alice\AppData\Local\Programs\Notion\Notion.exe"),
        "AppData\\Local\\Programs 下不同独立软件不能共享归组根"
    );
    assert_eq!(
        app_install_vendor_root(r"C:\Users\alice\Desktop\ToolA.exe"),
        None,
        "C:\\Users 非 AppData 路径不能兜底合并为 c:\\users"
    );
    assert_ne!(
        app_install_vendor_root(r"C:\ProgramData\VendorA\app.exe"),
        app_install_vendor_root(r"C:\ProgramData\VendorB\app.exe"),
        "ProgramData 下不同厂商不能共享归组根"
    );
}

#[test]
fn private_ws_noisy_titles_qq_guild_merge_and_topmost_z_order_work() {
    // 1. 实机验证专用工作集读取（PROCESS_MEMORY_COUNTERS_EX2 与 NtQuerySystemInformation 均可正常返回正值）
    let (priv_u, priv_ws) = query_proc_memory(unsafe { GetCurrentProcess() });
    assert!(priv_ws > 0, "当前进程专用工作集应大于 0");
    assert!(priv_u > 0, "当前进程虚拟提交应大于 0");
    let nt_map = query_private_ws_map_nt();
    let my_pid = std::process::id();
    assert!(
        nt_map.get(&my_pid).copied().unwrap_or(0) > 0,
        "NtQuerySystemInformation 必须返回当前进程的有效专用工作集"
    );

    // 2. 过滤 AsyncDNSWindow / aa_guild 等底层技术隐藏窗口标题，保留正常软件名
    assert!(is_noisy_hidden_window_title("AsyncDNSWindow"));
    assert!(is_noisy_hidden_window_title("aa_guild"));
    assert!(is_noisy_hidden_window_title("GDI+ Window (KuGou.exe)"));
    assert!(!is_noisy_hidden_window_title("酷狗音乐"));
    assert!(!is_noisy_hidden_window_title("Google Chrome"));

    // 3. 置顶小窗不能抢占普通前台主窗口的「正在使用」判定
    let mut inv = WinInventory::default();
    inv.z_order_topmost_pids.push(100);
    inv.z_order_active_pids.push(200);
    let eligible: HashSet<u32> = [100, 200].into_iter().collect();
    assert_eq!(resolve_active_fg_pid(&inv, &eligible), Some(200));

    // 4. QQNT 与跨目录 QQ 频道子进程应合并为同一分组，同时保持与微信独立
    let qq = fake_proc(200, 1, "QQ.exe", Some(r"C:\Program Files\Tencent\QQNT\QQ.exe"), 1000);
    let guild = fake_proc(
        201,
        200,
        "QQGuild.exe",
        Some(r"C:\Users\demo\AppData\Roaming\Tencent\QQ\QQGuild.exe"),
        1100,
    );
    let wx = fake_proc(300, 1, "Weixin.exe", Some(r"C:\Program Files\Tencent\Weixin\Weixin.exe"), 1000);
    let procs = vec![qq, guild, wx];
    let elig2: HashSet<u32> = [200, 201, 300].into_iter().collect();
    let mut inv2 = WinInventory::default();
    inv2.visible.insert(200, vec![(1, "腾讯QQ".into(), 600_000)]);
    inv2.tray_hidden.insert(201, vec![(2, "频道".into())]);
    inv2.visible.insert(300, vec![(3, "微信".into(), 600_000)]);
    let part = partition_processes_by_owner_key(&procs, &elig2, &inv2, true);
    assert_eq!(part.len(), 2, "QQ 与 QQGuild 应合并为一组，微信保持独立；keys={:?}", part.keys().collect::<Vec<_>>());
}
