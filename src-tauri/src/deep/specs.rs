//! 全盘深度清理声明式规则清单（主流软件缓存、聊天媒体与记录、AI 工具、网盘与大众规则汇总）。

use crate::win;
use std::path::PathBuf;
#[derive(Clone)]
pub(crate) struct DeepSpec {
    pub(crate) id: String,
    pub(crate) group: &'static str,
    pub(crate) app_name: &'static str,
    pub(crate) kind: &'static str, // cache | chat_media | chat_db | ai_data | model_cache | mobile_backup | web_data | installer | protected_db
    pub(crate) name: String,
    pub(crate) risk: &'static str,
    pub(crate) why: String,
    pub(crate) guide: String,
    pub(crate) patterns: Vec<String>,
    pub(crate) extensions: Vec<String>,
    pub(crate) base_min_age_days: u64,
    pub(crate) min_age_hours: u64,
    pub(crate) depth: usize,
    pub(crate) read_only: bool,
    pub(crate) prefer_recycle: bool,
    pub(crate) collect_age_buckets: bool,
}

pub(super) fn build_deep_specs() -> Vec<DeepSpec> {
    let mut specs: Vec<DeepSpec> = Vec::new();
    let chat_roots = win::all_chat_app_roots();
    let wx_v3 = chat_roots.wechat_v3;
    let wx_v4 = chat_roots.wechat_v4;
    let qq_roots = chat_roots.qq;
    let wxwork_roots = chat_roots.wxwork;
    let feishu_roots = chat_roots.feishu;
    let ding_roots = chat_roots.dingtalk;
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
        "旧版微信残留的小程序插件",
        "suggest",
        "旧版微信 3.x 留下的小程序运行内核（RadiumWMPF，常占 800 MB+）；已升级微信 4.x 后可放心清理，若仍用旧版需要时会自动重下",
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
        name: "浏览器网页离线大缓存（视频站与在线工具数据）".into(),
        risk: "caution",
        why: "网页视频站、在线剪辑/3D 工具缓存在本地的离线大文件（常占 3～10 GB）。清理绝不删密码、书签和登录状态，但个别网页工具未同步的本地草稿可能重置（清理前请先关闭浏览器）".into(),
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
        app_name: "独立浏览器内核",
        kind: "web_data",
        name: "工具软件下载的独立浏览器内核".into(),
        risk: "caution",
        why: "部分自动化或 AI 工具单独下载的 Chromium 浏览器内核副本（ms-playwright / chromium-snapshots，常占 1 GB+）；平时不用相关工具可清理，需要时会自动重下".into(),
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
            "软件自动更新后留下的旧安装包",
            "safe",
            "各类桌面软件更新完成后遗留在 C 盘的旧版安装包（*-updater），删除完全不影响软件正常使用",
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

    specs.extend(crate::mass_rules::extra_deep_specs());

    specs
}
