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

#[test]
fn duplicate_installer_filename_detector_is_precise() {
    assert!(is_duplicate_installer_filename("WeChatSetup (1).exe"));
    assert!(is_duplicate_installer_filename("QQ_9.9(2).exe"));
    assert!(is_duplicate_installer_filename("WPS（3）.msi"));
    assert!(is_duplicate_installer_filename("ChromeSetup - 副本.exe"));
    assert!(is_duplicate_installer_filename("AppInstaller - Copy (2).exe"));
    // 正常单份安装包、架构括号名、普通文档绝不误报
    assert!(!is_duplicate_installer_filename("WeChatSetup.exe"));
    assert!(!is_duplicate_installer_filename("VisualStudio (x64).exe"));
    assert!(!is_duplicate_installer_filename("Tool (64-bit).msi"));
    assert!(!is_duplicate_installer_filename("年度财务报告 (1).docx"));
    assert!(!is_duplicate_installer_filename("照片 (2).jpg"));
}
