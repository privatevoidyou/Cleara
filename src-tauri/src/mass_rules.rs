//! 面向普通大众 Windows 用户的国民级软件规则库与两级厂商 / WebView2 通用缓存嗅探（独立模块）
//!
//! 设计原则：
//! 1. 与 `deep.rs` / `scan.rs` 解耦，集中维护覆盖上班族、学生党、影音剪辑、大众游戏玩家与手机备份用户的国民软件规则
//! 2. 严守底线：绝不碰文档、草稿工程、已下载曲库/剧集、输入法词库、登录凭据与系统核心组件
//! 3. 手机整机备份（iPhone iTunes / 华为 HiSuite / 小米助手）归为高影响 `mobile_backup`（红叹号警示、绝不自动勾、强制二次确认）
//! 4. 升级通用嗅探至「两级厂商目录（AppData\厂商\软件）+ EBWebView（WebView2）」自动发现，覆盖未被规则表点名的新软件

use crate::deep::DeepSpec;
use crate::exec;
use crate::scan::Rule;
use crate::util::{
    canonical_key, has_reparse_ancestor_or_self, is_reparse_point, strict_path_string, Filter,
    WhitelistMatcher,
};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

fn mk_deep_cache(
    id: &str,
    group: &'static str,
    app_name: &'static str,
    name: &str,
    risk: &'static str,
    why: &str,
    patterns: Vec<String>,
) -> DeepSpec {
    DeepSpec {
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
    }
}

fn mk_quick_rule(
    id: &str,
    name: &str,
    risk: &str,
    why: &str,
    patterns: Vec<String>,
    filter: Filter,
    depth: usize,
    default_on: bool,
) -> Rule {
    Rule {
        id: id.into(),
        cat: "app".into(),
        name: name.into(),
        risk: risk.into(),
        why: why.into(),
        patterns,
        filter,
        depth,
        default_on,
    }
}

/// 精准发现 NVIDIA / AMD 显卡驱动安装后留在 C 盘根目录的旧解压安装包目录（严防误伤用户自建文件夹）
pub fn discover_gpu_driver_unpack_dirs() -> Vec<String> {
    let mut out = Vec::new();
    let nv = PathBuf::from(r"C:\NVIDIA\DisplayDriver");
    if nv.is_dir() && !has_reparse_ancestor_or_self(&nv) {
        if let Some(s) = strict_path_string(&nv) {
            if exec::forbidden_reason(&s).is_none() {
                out.push(s);
            }
        }
    }
    let amd_root = PathBuf::from(r"C:\AMD");
    if amd_root.is_dir() && !has_reparse_ancestor_or_self(&amd_root) {
        if let Ok(rd) = std::fs::read_dir(&amd_root) {
            for ent in rd.flatten().take(24) {
                let p = ent.path();
                if !p.is_dir() || is_reparse_point(&p) {
                    continue;
                }
                let nm = ent.file_name().to_string_lossy().to_ascii_lowercase();
                let looks_driver_pkg = p.join("Packages").is_dir()
                    || p.join("Setup.exe").is_file()
                    || p.join("Bin64").join("InstallManagerApp.exe").is_file()
                    || nm.contains("radeon")
                    || nm.contains("amd-software")
                    || nm.contains("chipset");
                if !looks_driver_pkg {
                    continue;
                }
                if let Some(s) = strict_path_string(&p) {
                    if exec::forbidden_reason(&s).is_none() {
                        out.push(s);
                    }
                }
            }
        }
    }
    out
}

/// 发现非核心系统的微软商店 / UWP 应用纯临时缓存目录（仅 TempState 与 AC\INetCache，严禁碰 LocalState 用户数据与系统凭据包）
pub fn discover_uwp_temp_cache_dirs() -> Vec<String> {
    let mut out = Vec::new();
    let Ok(la) = std::env::var("LOCALAPPDATA") else {
        return out;
    };
    let pkg_root = PathBuf::from(la).join("Packages");
    if !pkg_root.is_dir() || has_reparse_ancestor_or_self(&pkg_root) {
        return out;
    }
    const SKIP_PREFIXES: &[&str] = &[
        "microsoft.aad.",
        "microsoft.accounts",
        "microsoft.cred",
        "microsoft.lockapp",
        "microsoft.windows.shell",
        "microsoft.windows.startmenu",
        "microsoft.windows.search",
        "microsoft.windows.sechealth",
        "microsoft.windows.cloudexperience",
        "windows.cbs",
        "microsoftwindows.client.",
    ];
    let Ok(rd) = std::fs::read_dir(&pkg_root) else {
        return out;
    };
    for ent in rd.flatten() {
        let p = ent.path();
        if !p.is_dir() || is_reparse_point(&p) {
            continue;
        }
        let low = ent.file_name().to_string_lossy().to_ascii_lowercase();
        if SKIP_PREFIXES.iter().any(|pref| low.starts_with(pref)) {
            continue;
        }
        for rel in ["TempState", r"AC\INetCache"] {
            let cand = p.join(rel);
            if cand.is_dir() && !is_reparse_point(&cand) {
                if let Some(s) = strict_path_string(&cand) {
                    if exec::forbidden_reason(&s).is_none() {
                        out.push(s);
                    }
                }
            }
        }
    }
    out
}

/// 供 `deep.rs` 追加的大众国民软件专项规则集
pub(crate) fn extra_deep_specs() -> Vec<DeepSpec> {
    let mut specs: Vec<DeepSpec> = Vec::new();

    // 1. 📱 手机整机备份（普通人 C 盘 20~150 GB 头号隐形大户；高影响红叹号、绝不自动勾！）
    specs.push(DeepSpec {
        id: "deep_mobile_backups".into(),
        group: "social",
        app_name: "手机整机备份",
        kind: "mobile_backup",
        name: "iPhone / 华为 / 小米电脑端手机整机备份".into(),
        risk: "caution",
        why: "通过 iTunes / Apple 设备 / 华为手机助手 / 小米助手备份到 C 盘的手机整机资料（含照片、通讯录与应用数据，常占 20～150 GB）。若手机数据健在或已改用云备份，可按需手动清理".into(),
        guide: "默认绝不勾选！删除后将无法从这台电脑恢复该手机备份，强烈建议先点「打开所在文件夹」核对备份日期，或在确认窗切换移入回收站。".into(),
        patterns: vec![
            r"%APPDATA%\Apple Computer\MobileSync\Backup".into(),
            r"%USERPROFILE%\Apple\MobileSync\Backup".into(),
            r"%USERPROFILE%\Documents\Hisuite\backup".into(),
            r"%USERPROFILE%\Documents\MiPhoneAssistant\Backup".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });

    // 2. 📄 大众办公、TIM、Teams 与国民 AI 桌面客户端
    specs.push(mk_deep_cache(
        "deep_cn_ai_office_apps",
        "social",
        "国民 AI 与办公软件",
        "豆包 / 腾讯元宝 / Kimi / TIM / Teams / 腾讯文档缓存",
        "safe",
        "清理豆包、腾讯元宝、Kimi、TIM（办公版 QQ）、Microsoft Teams、腾讯文档、有道与 XMind 的网页界面缓存和日志，绝不影响账号登录与云端内容",
        vec![
            r"%LOCALAPPDATA%\Doubao\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Doubao\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\Doubao\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\Doubao\User Data\*\DawnWebGPUCache".into(),
            r"%APPDATA%\Doubao\Cache".into(),
            r"%APPDATA%\Doubao\Code Cache".into(),
            r"%APPDATA%\Doubao\GPUCache".into(),
            r"%APPDATA%\Doubao\logs".into(),
            r"%APPDATA%\Tencent\Yuanbao\Cache".into(),
            r"%APPDATA%\Tencent\Yuanbao\Code Cache".into(),
            r"%APPDATA%\Tencent\Yuanbao\GPUCache".into(),
            r"%APPDATA%\Tencent\Yuanbao\logs".into(),
            r"%LOCALAPPDATA%\Tencent\Yuanbao\EBWebView\Default\Cache".into(),
            r"%LOCALAPPDATA%\Tencent\Yuanbao\EBWebView\Default\Code Cache".into(),
            r"%APPDATA%\Kimi\Cache".into(),
            r"%APPDATA%\Kimi\Code Cache".into(),
            r"%APPDATA%\Kimi\GPUCache".into(),
            r"%APPDATA%\Kimi\logs".into(),
            r"%APPDATA%\TencentDocs\Cache".into(),
            r"%APPDATA%\TencentDocs\Code Cache".into(),
            r"%APPDATA%\TencentDocs\GPUCache".into(),
            r"%APPDATA%\TencentDocs\logs".into(),
            r"%APPDATA%\Tencent\TIM\Temp".into(),
            r"%APPDATA%\Tencent\TIM\Logs".into(),
            r"%LOCALAPPDATA%\Tencent\TIM\Temp".into(),
            r"%APPDATA%\Microsoft\Teams\Cache".into(),
            r"%APPDATA%\Microsoft\Teams\Code Cache".into(),
            r"%APPDATA%\Microsoft\Teams\GPUCache".into(),
            r"%APPDATA%\Microsoft\Teams\logs".into(),
            r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\EBWebView\Default\Cache".into(),
            r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\EBWebView\Default\Code Cache".into(),
            r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\EBWebView\Default\GPUCache".into(),
            r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\Logs".into(),
            r"%APPDATA%\kingsoft\office6\update".into(),
            r"%APPDATA%\kingsoft\wps\cache".into(),
            r"%LOCALAPPDATA%\kingsoft\WPS Office\update".into(),
            r"%LOCALAPPDATA%\kingsoft\WPS Cloud Files\cache".into(),
            r"%APPDATA%\Youdao\Dict\Cache".into(),
            r"%LOCALAPPDATA%\Youdao\Dict\Cache".into(),
            r"%APPDATA%\Youdao\YNote\Cache".into(),
            r"%APPDATA%\XMind\Cache".into(),
            r"%APPDATA%\XMind\Code Cache".into(),
            r"%APPDATA%\XMind\GPUCache".into(),
            r"%APPDATA%\XMind\logs".into(),
        ],
    ));

    // Office 本地云文档同步缓存（默认不自动勾）
    specs.push(DeepSpec {
        id: "deep_office_file_cache".into(),
        group: "social",
        app_name: "Microsoft Office",
        kind: "web_data",
        name: "Office 云端文档本地缓存副本".into(),
        risk: "caution",
        why: "Word / Excel / PPT 打开云端共享文档时缓存在本地的临时副本；请确认所有正在编辑的文档已保存并关闭 Office 后再清理".into(),
        guide: "默认不勾选；不影响你保存在桌面、文档或网盘里的正式文件。".into(),
        patterns: vec![r"%LOCALAPPDATA%\Microsoft\Office\16.0\OfficeFileCache".into()],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 2,
        depth: 6,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });

    // 3. 🎬 剪映深度缓存 + CapCut / 必剪 / 达芬奇 / 美图 / 醒图 / 万兴喵影 / CAD
    specs.push(mk_deep_cache(
        "deep_jianying_extra",
        "media",
        "剪映 / CapCut / 必剪",
        "剪映扩展缓存、CapCut 与必剪渲染素材缓存",
        "suggest",
        "清理剪映专业版智能抠像/音频/视频预览缓存、CapCut、必剪、美图秀秀、醒图与万兴喵影的临时缓存（严禁碰工程草稿与导出成片）",
        vec![
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\smart_crop".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\audio_cache".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\video_cache".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\pre_render".into(),
            r"%LOCALAPPDATA%\JianyingPro\User Data\CrashDump".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\effect".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\material_cache".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\combination".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\smart_crop".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\audio_cache".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Cache\video_cache".into(),
            r"%LOCALAPPDATA%\CapCut\User Data\Log".into(),
            r"%LOCALAPPDATA%\Bcut\Cache".into(),
            r"%APPDATA%\Bcut\Cache".into(),
            r"%APPDATA%\Bcut\Code Cache".into(),
            r"%APPDATA%\Bcut\GPUCache".into(),
            r"%APPDATA%\Bcut\logs".into(),
            r"%APPDATA%\Meitu\Cache".into(),
            r"%LOCALAPPDATA%\Meitu\Cache".into(),
            r"%APPDATA%\Xingtu\Cache".into(),
            r"%LOCALAPPDATA%\Wondershare\Wondershare Filmora\Temp".into(),
            r"%LOCALAPPDATA%\Wondershare\Wondershare Filmora\Log".into(),
            r"%APPDATA%\Blackmagic Design\DaVinci Resolve\Support\logs".into(),
            r"%LOCALAPPDATA%\Autodesk\Web Services\Log".into(),
            r"%LOCALAPPDATA%\Autodesk\AutoCAD*\*\*\GraphicsCache".into(),
        ],
    ));

    specs.push(DeepSpec {
        id: "deep_davinci_cacheclip".into(),
        group: "media",
        app_name: "达芬奇剪辑",
        kind: "web_data",
        name: "达芬奇渲染缓存（CacheClip）".into(),
        risk: "caution",
        why: "DaVinci Resolve 剪辑预览生成的渲染缓存（常占数十 GB）；删后不会丢失工程文件，但再次打开旧工程需重新渲染预览".into(),
        guide: "默认不勾选；确认当前未在剪辑导出后可放心释放。".into(),
        patterns: vec![r"%LOCALAPPDATA%\Blackmagic Design\DaVinci Resolve\CacheClip".into()],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 2,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });

    // 4. 🎵 网易云新版 / 酷我 / 芒果 TV / 直播伴侣（纯播放缓冲与网页界面缓存，绝不碰 Spotify 离线歌单与已下载曲库）
    specs.push(mk_deep_cache(
        "deep_cn_media_streaming",
        "media",
        "音乐与视频直播",
        "网易云新版 / 酷我 / Spotify 界面 / 芒果 TV / 直播客户端缓存",
        "suggest",
        "清理网易云 3.x 网页缓存、酷我音乐、Spotify 内置网页缓存、芒果 TV、腾讯视频/爱奇艺/优酷播放缓冲及抖音直播伴侣/虎牙/斗鱼/YY 界面缓存，绝不删已下载曲库、Spotify 离线歌单与离线剧集",
        vec![
            r"%LOCALAPPDATA%\Spotify\Browser\Cache".into(),
            r"%LOCALAPPDATA%\NetEase\CloudMusic\webdata\file".into(),
            r"%APPDATA%\KuwoMusic\Cache".into(),
            r"%LOCALAPPDATA%\KuwoMusic\Cache".into(),
            r"%APPDATA%\kuwodata\kwmusic2013\cache".into(),
            r"%APPDATA%\MangoTV\Cache".into(),
            r"%LOCALAPPDATA%\MangoTV\Cache".into(),
            r"%APPDATA%\Tencent\QQLive\VideoCache".into(),
            r"%APPDATA%\IQIYI Video\GeePlayer\Cache".into(),
            r"%APPDATA%\IQIYI Video\LStyle\Log".into(),
            r"%APPDATA%\Youku\YoukuClient\Cache".into(),
            r"%APPDATA%\webcast_mate\Cache".into(),
            r"%APPDATA%\webcast_mate\Code Cache".into(),
            r"%APPDATA%\webcast_mate\GPUCache".into(),
            r"%APPDATA%\webcast_mate\logs".into(),
            r"%APPDATA%\DouyuLive\Cache".into(),
            r"%APPDATA%\HuyaClient\Cache".into(),
            r"%APPDATA%\duowan\yy\log".into(),
            r"%APPDATA%\duowan\yy\cache".into(),
            r"%APPDATA%\KwaiLive\Cache".into(),
        ],
    ));

    specs.push(DeepSpec {
        id: "deep_spotify_storage".into(),
        group: "media",
        app_name: "Spotify",
        kind: "web_data",
        name: "Spotify 音频试听与离线歌单缓存".into(),
        risk: "caution",
        why: "Spotify 在本地缓存的在线试听音频与已下载离线歌单（Storage / Data，常占 3～10 GB）。清理不影响账号与收藏列表，但离线下载的歌曲需要重新下载".into(),
        guide: "默认不勾选；如需保留离线歌曲请勿勾选，仅需释放空间时可在退出 Spotify 后清理。".into(),
        patterns: vec![
            r"%LOCALAPPDATA%\Spotify\Storage".into(),
            r"%LOCALAPPDATA%\Spotify\Data".into(),
        ],
        extensions: vec![],
        base_min_age_days: 0,
        min_age_hours: 0,
        depth: 8,
        read_only: false,
        prefer_recycle: true,
        collect_age_buckets: false,
    });

    // 5. 🎮 显卡旧驱动解压包 + 中国大众游戏生态（米哈游 / 库洛 / 暴雪 / 加速器 / 模拟器日志）
    let gpu_unpack = discover_gpu_driver_unpack_dirs();
    if !gpu_unpack.is_empty() {
        specs.push(mk_deep_cache(
            "deep_gpu_driver_unpack",
            "game",
            "显卡旧驱动安装包",
            "NVIDIA / AMD 更新显卡驱动遗留的解压安装包",
            "suggest",
            "显卡驱动安装完成后残留在 C 盘根目录的旧安装解压包（常占 1～5 GB），删除完全不影响当前已装好的显卡驱动",
            gpu_unpack,
        ));
    }

    specs.push(mk_deep_cache(
        "deep_cn_gaming_ecosystem",
        "game",
        "热门游戏与加速器",
        "暴雪战网 / 米哈游 / 鸣潮 / 加速器 / 模拟器网页缓存与日志",
        "safe",
        "仅清理战网缓存、原神/星铁/绝区零/鸣潮游戏内活动网页缓存、UU/雷神/迅游/奇游加速器日志与模拟器运行日志，绝不触碰游戏本体、存档与虚拟磁盘",
        vec![
            r"C:\ProgramData\Blizzard Entertainment\Battle.net\Cache".into(),
            r"%USERPROFILE%\AppData\LocalLow\miHoYo\*\webCaches".into(),
            r"%USERPROFILE%\AppData\LocalLow\Kuro Games\*\webCaches".into(),
            r"%LOCALAPPDATA%\Riot Games\Riot Client\Data\Cache".into(),
            r"%LOCALAPPDATA%\Riot Games\League of Legends\Logs".into(),
            r"%APPDATA%\NetEase\FeverGames\Cache".into(),
            r"%APPDATA%\NetEase\FeverGames\logs".into(),
            r"%APPDATA%\Netease\UU\log".into(),
            r"%APPDATA%\Netease\UU\update".into(),
            r"%APPDATA%\Leigod*\logs".into(),
            r"%APPDATA%\Leigod*\cache".into(),
            r"%APPDATA%\XunYou\log".into(),
            r"%APPDATA%\Qiyou\logs".into(),
            r"%APPDATA%\Biubiu\Cache".into(),
            r"%APPDATA%\Biubiu\logs".into(),
            r"%LOCALAPPDATA%\Netease\MuMuPlayer*\logs".into(),
            r"%APPDATA%\ChangZhi2\cache".into(),
            r"C:\ProgramData\BlueStacks_nxt\Logs".into(),
        ],
    ));

    // 6. 🌐 国产浏览器 / 网盘补充 / 输入法日志 / 远程工具 / 微软商店 UWP 临时缓存
    specs.push(mk_deep_cache(
        "deep_cn_browsers_extra",
        "browser",
        "国产浏览器补充",
        "360 / 搜狗 / 联想 / 华为 / 2345 / 115 浏览器渲染缓存",
        "safe",
        "补充覆盖 360 浏览器代码/显卡缓存、搜狗、联想、华为、2345 与 115 浏览器纯网页缓存，绝不影响账号密码与收藏夹",
        vec![
            r"%LOCALAPPDATA%\360Chrome\Chrome\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\360Chrome\Chrome\User Data\*\GPUCache".into(),
            r"%LOCALAPPDATA%\360ChromeX\Chrome\User Data\*\Code Cache".into(),
            r"%LOCALAPPDATA%\360ChromeX\Chrome\User Data\*\GPUCache".into(),
            r"%APPDATA%\360se6\User Data\*\Code Cache".into(),
            r"%APPDATA%\360se6\User Data\*\GPUCache".into(),
            r"%APPDATA%\SogouExplorer\Webkit\Cache".into(),
            r"%LOCALAPPDATA%\SogouExplorer\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Lenovo\SLBrowser\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\Huawei\Browser\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\2345Explorer\User Data\*\Cache".into(),
            r"%LOCALAPPDATA%\115Chrome\User Data\*\Cache".into(),
        ],
    ));

    specs.push(mk_deep_cache(
        "deep_cn_netdisk_extra",
        "netdisk",
        "主流网盘补充",
        "百度网盘升级包 / 123云盘 / 天翼 / 移动云盘缓存",
        "safe",
        "清理百度网盘旧自动升级包及 123云盘、天翼云盘、移动云盘、Motrix 界面缓存与日志，不影响任何云端与本地下载文件",
        vec![
            r"%APPDATA%\baidu\BaiduNetdisk\AutoUpdate".into(),
            r"%APPDATA%\baidu\BaiduNetdisk\users\*\Cache".into(),
            r"%APPDATA%\123pan\Cache".into(),
            r"%APPDATA%\123pan\Code Cache".into(),
            r"%APPDATA%\123pan\GPUCache".into(),
            r"%APPDATA%\eCloud\Cache".into(),
            r"%APPDATA%\eCloud\logs".into(),
            r"%APPDATA%\mCloud\Cache".into(),
            r"%APPDATA%\mCloud\logs".into(),
            r"%APPDATA%\Motrix\Cache".into(),
            r"%APPDATA%\Motrix\logs".into(),
        ],
    ));

    specs.push(mk_deep_cache(
        "deep_ime_and_remote",
        "other_app",
        "输入法与远程工具",
        "搜狗 / 微信 / 讯飞输入法及 ToDesk / 向日葵运行日志",
        "safe",
        "仅清理输入法与远程控制软件的运行日志和崩溃转储（绝不触碰个人词库、皮肤与远程设备列表）",
        vec![
            r"%LOCALAPPDATA%\SogouPY\log".into(),
            r"%USERPROFILE%\AppData\LocalLow\SogouPY\log".into(),
            r"%USERPROFILE%\AppData\LocalLow\SogouPY\CrashReport".into(),
            r"%LOCALAPPDATA%\WeType\log".into(),
            r"%APPDATA%\Tencent\WeType\log".into(),
            r"%APPDATA%\iFlytek\iFlyIME\log".into(),
            r"%APPDATA%\Baidu\BaiduIME\log".into(),
            r"%APPDATA%\ToDesk\Logs".into(),
            r"%APPDATA%\Oray\SunloginClient\log".into(),
            r"%LOCALAPPDATA%\Oray\SunloginClient\log".into(),
        ],
    ));

    let uwp_dirs = discover_uwp_temp_cache_dirs();
    if !uwp_dirs.is_empty() {
        specs.push(DeepSpec {
            id: "deep_uwp_store_cache".into(),
            group: "other_app",
            app_name: "微软商店应用",
            kind: "cache",
            name: "微软商店应用临时缓存（2 小时前）".into(),
            risk: "safe",
            why: "Windows 应用商店安装的软件（如系统照片、白板等）在 TempState / INetCache 留下的纯临时缓存，绝不触碰应用设置与账号数据".into(),
            guide: String::new(),
            patterns: uwp_dirs,
            extensions: vec![],
            base_min_age_days: 0,
            min_age_hours: 2,
            depth: 6,
            read_only: false,
            prefer_recycle: false,
            collect_age_buckets: false,
        });
    }

    specs
}

/// 供 `scan.rs` 一键清理直接收录的高频安全国民软件缓存（未安装时自动隐藏，零干扰）
pub(crate) fn extra_quick_rules() -> Vec<Rule> {
    let mut rules = vec![
        mk_quick_rule(
            "app_cn_ai_office",
            "国民 AI 与办公软件缓存（豆包 / 元宝 / Kimi / Teams / TIM）",
            "safe",
            "清理豆包、腾讯元宝、Kimi、TIM、Microsoft Teams、WPS 升级包与有道词典的纯网页/界面缓存，不影响账号与文档",
            vec![
                r"%LOCALAPPDATA%\Doubao\User Data\*\Cache".into(),
                r"%LOCALAPPDATA%\Doubao\User Data\*\Code Cache".into(),
                r"%LOCALAPPDATA%\Doubao\User Data\*\GPUCache".into(),
                r"%APPDATA%\Doubao\Cache".into(),
                r"%APPDATA%\Tencent\Yuanbao\Cache".into(),
                r"%LOCALAPPDATA%\Tencent\Yuanbao\EBWebView\Default\Cache".into(),
                r"%APPDATA%\Kimi\Cache".into(),
                r"%APPDATA%\TencentDocs\Cache".into(),
                r"%APPDATA%\Tencent\TIM\Temp".into(),
                r"%APPDATA%\Tencent\TIM\Logs".into(),
                r"%APPDATA%\Microsoft\Teams\Cache".into(),
                r"%APPDATA%\Microsoft\Teams\Code Cache".into(),
                r"%APPDATA%\Microsoft\Teams\GPUCache".into(),
                r"%LOCALAPPDATA%\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams\EBWebView\Default\Cache".into(),
                r"%APPDATA%\kingsoft\office6\update".into(),
                r"%APPDATA%\kingsoft\wps\cache".into(),
                r"%LOCALAPPDATA%\kingsoft\WPS Office\update".into(),
            ],
            Filter::All,
            8,
            true,
        ),
        mk_quick_rule(
            "app_cn_media_extra",
            "影音剪辑与直播缓存（剪映扩展 / CapCut / 必剪 / 芒果 TV）",
            "suggest",
            "清理剪映/CapCut 扩展预览缓存、必剪、酷我、芒果 TV、Spotify 网页缓存与直播伴侣界面缓冲，不碰草稿与已下载曲库/离线歌单",
            vec![
                r"%LOCALAPPDATA%\Spotify\Browser\Cache".into(),
                r"%LOCALAPPDATA%\NetEase\CloudMusic\webdata\file".into(),
                r"%APPDATA%\KuwoMusic\Cache".into(),
                r"%APPDATA%\MangoTV\Cache".into(),
                r"%APPDATA%\Tencent\QQLive\VideoCache".into(),
                r"%APPDATA%\IQIYI Video\GeePlayer\Cache".into(),
                r"%APPDATA%\webcast_mate\Cache".into(),
                r"%APPDATA%\webcast_mate\GPUCache".into(),
                r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\smart_crop".into(),
                r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\audio_cache".into(),
                r"%LOCALAPPDATA%\JianyingPro\User Data\Cache\video_cache".into(),
                r"%LOCALAPPDATA%\CapCut\User Data\Cache\effect".into(),
                r"%LOCALAPPDATA%\CapCut\User Data\Cache\material_cache".into(),
                r"%LOCALAPPDATA%\Bcut\Cache".into(),
                r"%APPDATA%\Bcut\Cache".into(),
            ],
            Filter::All,
            8,
            true,
        ),
        mk_quick_rule(
            "app_cn_game_boosters",
            "游戏网页缓存与加速器日志（战网 / 米哈游 / UU / 雷神）",
            "safe",
            "仅清理游戏启动器活动页缓存、加速器日志与旧更新包，绝不碰游戏本体与存档",
            vec![
                r"%LOCALAPPDATA%\Battle.net\Cache".into(),
                r"%USERPROFILE%\AppData\LocalLow\miHoYo\*\webCaches".into(),
                r"%USERPROFILE%\AppData\LocalLow\Kuro Games\*\webCaches".into(),
                r"%APPDATA%\Netease\UU\log".into(),
                r"%APPDATA%\Netease\UU\update".into(),
                r"%APPDATA%\Leigod*\logs".into(),
                r"%APPDATA%\XunYou\log".into(),
                r"%APPDATA%\Qiyou\logs".into(),
                r"%APPDATA%\Biubiu\Cache".into(),
            ],
            Filter::All,
            8,
            true,
        ),
        mk_quick_rule(
            "app_ime_remote_logs",
            "输入法与远程软件运行日志（搜狗 / 微信输入法 / ToDesk / 向日葵）",
            "safe",
            "仅清理运行日志与崩溃报告，绝不触碰个人词库与远程设备配置",
            vec![
                r"%LOCALAPPDATA%\SogouPY\log".into(),
                r"%USERPROFILE%\AppData\LocalLow\SogouPY\log".into(),
                r"%USERPROFILE%\AppData\LocalLow\SogouPY\CrashReport".into(),
                r"%LOCALAPPDATA%\WeType\log".into(),
                r"%APPDATA%\Tencent\WeType\log".into(),
                r"%APPDATA%\ToDesk\Logs".into(),
                r"%APPDATA%\Oray\SunloginClient\log".into(),
                r"%LOCALAPPDATA%\Oray\SunloginClient\log".into(),
            ],
            Filter::All,
            6,
            true,
        ),
    ];

    let uwp = discover_uwp_temp_cache_dirs();
    if !uwp.is_empty() {
        rules.push(mk_quick_rule(
            "app_uwp_temp",
            "微软商店应用临时缓存",
            "safe",
            "Windows 应用商店软件的临时缓存（仅清 2 小时前），不影响应用登录与个人数据",
            uwp,
            Filter::OlderThanHours(2),
            6,
            true,
        ));
    }

    rules
}

/// 收集某个应用目录下的 Chromium / Electron / WebView2 (`EBWebView`) 纯渲染缓存子目录
pub(crate) fn collect_app_cache_subdirs(
    app_dir: &Path,
    already_covered: &HashSet<String>,
    include_generic_cache: bool,
) -> Vec<PathBuf> {
    const STRICT_SUBS: &[&str] = &[
        "Code Cache",
        "GPUCache",
        "DawnWebGPUCache",
        "DawnGraphiteCache",
    ];
    const EXTRA_SUBS: &[&str] = &["Cache", "Caches", "Crashpad", "logs", "Log"];
    const WEBVIEW2_SUBS: &[&str] = &[
        r"EBWebView\Default\Cache",
        r"EBWebView\Default\Code Cache",
        r"EBWebView\Default\GPUCache",
        r"EBWebView\Default\DawnWebGPUCache",
        r"EBWebView\Default\DawnGraphiteCache",
        r"EBWebView\GrShaderCache",
    ];

    let mut out = Vec::new();
    let mut local_seen = HashSet::new();
    let mut try_push = |cand: PathBuf| {
        if !cand.is_dir() || is_reparse_point(&cand) {
            return;
        }
        let key = canonical_key(&cand);
        if key.is_empty() || already_covered.contains(&key) || !local_seen.insert(key) {
            return;
        }
        if let Some(cs) = strict_path_string(&cand) {
            if exec::forbidden_reason(&cs).is_none() {
                out.push(cand);
            }
        }
    };

    for sub in STRICT_SUBS {
        try_push(app_dir.join(sub));
    }
    if include_generic_cache {
        for sub in EXTRA_SUBS {
            try_push(app_dir.join(sub));
        }
    }
    // WebView2 (EBWebView) 缓存识别：覆盖新版微信/WPS/QQ/豆包/元宝/银行/Tauri 等现代客户端
    for rel in WEBVIEW2_SUBS {
        try_push(app_dir.join(rel));
    }
    // Electron Partitions & Chromium User Data 多配置目录
    for container in ["Partitions", "User Data"] {
        let cdir = app_dir.join(container);
        if !cdir.is_dir() || is_reparse_point(&cdir) {
            continue;
        }
        let Ok(crd) = std::fs::read_dir(&cdir) else {
            continue;
        };
        for ce in crd.flatten().take(8) {
            let cp = ce.path();
            if !cp.is_dir() || is_reparse_point(&cp) {
                continue;
            }
            for sub in [
                "Cache",
                "Code Cache",
                "GPUCache",
                "DawnWebGPUCache",
                "DawnGraphiteCache",
            ] {
                try_push(cp.join(sub));
            }
        }
    }
    out
}

/// 枚举 AppData（Roaming / Local / LocalLow）下最多两级应用目录（`App` 与 `Vendor\App`），供深度嗅探与一键补盲复用
pub(crate) fn discover_two_level_app_candidates(
    roots: &[PathBuf],
    skip_top_vendors: &[&str],
    matcher: &WhitelistMatcher,
) -> Vec<(String, PathBuf)> {
    const SYSTEM_SECOND_LEVEL_SKIP: &[&str] = &[
        "windows",
        "protect",
        "crypto",
        "credentials",
        "vault",
        "systemcertificates",
        "edge",
        "onedrive",
        "teams",
        "office",
        "cleaner",
        "cleara",
    ];
    let mut out = Vec::new();
    for base in roots {
        let Ok(rd) = std::fs::read_dir(base) else {
            continue;
        };
        for entry in rd.flatten() {
            let level1 = entry.path();
            if !level1.is_dir() || is_reparse_point(&level1) || matcher.matches_fast(&level1) {
                continue;
            }
            let name1 = entry.file_name().to_string_lossy().to_string();
            let low1 = name1.to_ascii_lowercase();
            if low1.starts_with('.') || low1.ends_with("-updater") {
                continue;
            }
            if !skip_top_vendors.contains(&low1.as_str()) {
                out.push((name1.clone(), level1.clone()));
            }
            // 两级厂商子目录探测（跳过 Windows / Packages / Temp / 凭据 / Steam / 已知核心目录）
            if matches!(
                low1.as_str(),
                "microsoft"
                    | "windows"
                    | "packages"
                    | "temp"
                    | "cleaner"
                    | "cleara"
                    | "io.github.privatevoidyou.cleara"
                    | "programs"
                    | "squirreltemp"
                    | "crashdumps"
                    | "d3dscache"
                    | "elevateddiagnostics"
                    | "pip"
                    | "uv"
                    | "npm-cache"
                    | "pnpm"
                    | "pnpm-cache"
                    | "yarn"
                    | "nuget"
                    | "go-build"
                    | "telegram desktop"
                    | "steam"
                    | "google"
                    | "mozilla"
            ) {
                continue;
            }
            let Ok(rd2) = std::fs::read_dir(&level1) else {
                continue;
            };
            for sub in rd2.flatten().take(16) {
                let level2 = sub.path();
                if !level2.is_dir() || is_reparse_point(&level2) || matcher.matches_fast(&level2) {
                    continue;
                }
                let name2 = sub.file_name().to_string_lossy().to_string();
                let low2 = name2.to_ascii_lowercase();
                if low2.starts_with('.')
                    || SYSTEM_SECOND_LEVEL_SKIP.contains(&low2.as_str())
                    || matches!(
                        low2.as_str(),
                        "cache"
                            | "caches"
                            | "code cache"
                            | "gpucache"
                            | "logs"
                            | "log"
                            | "user data"
                            | "partitions"
                            | "ebwebview"
                            | "profiles"
                    )
                {
                    continue;
                }
                out.push((format!("{} / {}", name1, name2), level2));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_webview2_and_two_level_vendor_caches_safely() {
        let root = std::env::temp_dir().join(format!(
            "cleara_mass_rules_{}",
            crate::util::random_token_hex()
        ));
        let app_dir = root.join("ByteDance").join("SomeConsumerApp");
        let wv_cache = app_dir.join("EBWebView").join("Default").join("Cache");
        std::fs::create_dir_all(&wv_cache).unwrap();

        let matcher = WhitelistMatcher::compile(&[]);
        let cands = discover_two_level_app_candidates(&[root.clone()], &[], &matcher);
        assert!(cands
            .iter()
            .any(|(label, p)| label == "ByteDance / SomeConsumerApp" && p == &app_dir));

        let covered = HashSet::new();
        let caches = collect_app_cache_subdirs(&app_dir, &covered, false);
        assert_eq!(caches.len(), 1);
        assert_eq!(caches[0], wv_cache);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn extra_specs_mark_mobile_backups_as_caution_and_never_touch_os() {
        let specs = extra_deep_specs();
        let mobile = specs.iter().find(|s| s.id == "deep_mobile_backups").unwrap();
        assert_eq!(mobile.kind, "mobile_backup");
        assert_eq!(mobile.risk, "caution");
        for s in &specs {
            for p in &s.patterns {
                let low = p.to_ascii_lowercase();
                assert!(!low.starts_with(r"c:\windows"), "forbidden path in {}", s.id);
                assert!(!low.contains(r"\addons\pool"), "never touch active wps plugins");
            }
        }
    }
}
