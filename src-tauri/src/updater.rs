use crate::model::{UpdateApplyResult, UpdateCheckResult, UpdateProgress};
use futures_util::StreamExt;
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const GITHUB_REPO: &str = "privatevoidyou/Cleara";
pub const GITHUB_RELEASES_PAGE: &str = "https://github.com/privatevoidyou/Cleara/releases";
pub const CNB_REPO: &str = "mitumao/Cleara";
/// 默认内置 Cloudflare Pages 官方同域镜像源（国内无代理环境下自动无缝回退拉取 /releases/latest/latest.json）
pub const DEFAULT_CLOUDFLARE_MIRROR: &str = "https://cleara-app.pages.dev";

const MAX_UPDATE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_META_BYTES: usize = 2 * 1024 * 1024;

/// 每次检查/下载按需新建客户端，使运行期间开关 Windows 系统代理即时生效（无需重启 Cleara）
fn build_meta_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("Cleara/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("初始化更新检查客户端失败：{e}"))
}

fn build_download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("Cleara/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("初始化更新下载客户端失败：{e}"))
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub(crate) fn detect_install_kind_for_path(exe: &Path) -> &'static str {
    if let Some(dir) = exe.parent() {
        if dir.join("uninstall.exe").is_file() || dir.join("uninst.exe").is_file() {
            return "setup";
        }
    }
    "portable"
}

pub(crate) fn old_backup_path(exe: &Path) -> PathBuf {
    let mut os = exe.as_os_str().to_os_string();
    os.push(".old");
    PathBuf::from(os)
}

pub(crate) fn cleanup_old_executable_for_path(exe: &Path) {
    let old = old_backup_path(exe);
    if let Ok(meta) = std::fs::symlink_metadata(&old) {
        if meta.file_type().is_file() {
            let _ = std::fs::remove_file(&old);
        }
    }
    if let Some(dir) = exe.parent() {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_ascii_lowercase();
                if (name.starts_with(".cleara-upd-") && name.ends_with(".downloading"))
                    || (name.starts_with(".cleara-probe-") && name.ends_with(".tmp"))
                {
                    let p = ent.path();
                    if let Ok(md) = std::fs::symlink_metadata(&p) {
                        if md.file_type().is_file() {
                            let _ = std::fs::remove_file(&p);
                        }
                    }
                }
            }
        }
    }
}

/// 启动时静默清理上一次便携版原地升级留下的 `<Cleara.exe>.old` 备份文件（若杀软/系统短暂占用则延后重试）
pub fn cleanup_old_executable() {
    if let Ok(exe) = std::env::current_exe() {
        cleanup_old_executable_for_path(&exe);
        let old = old_backup_path(&exe);
        if old.exists() {
            std::thread::spawn(move || {
                for wait_ms in [1500u64, 4000u64] {
                    std::thread::sleep(Duration::from_millis(wait_ms));
                    cleanup_old_executable_for_path(&exe);
                    if !old.exists() {
                        break;
                    }
                }
            });
        }
    }
}

pub(crate) fn swap_executable_in_place(cur_exe: &Path, verified_new: &Path) -> Result<(), String> {
    let old_bak = old_backup_path(cur_exe);
    if let Ok(meta) = std::fs::symlink_metadata(&old_bak) {
        if meta.file_type().is_dir() {
            return Err("旧备份路径被目录占用".into());
        }
        std::fs::remove_file(&old_bak).map_err(|e| format!("清理历史旧版本备份失败：{e}"))?;
    }
    std::fs::rename(cur_exe, &old_bak).map_err(|e| format!("重命名当前运行程序失败：{e}"))?;
    if let Err(e) = std::fs::rename(verified_new, cur_exe) {
        let _ = std::fs::rename(&old_bak, cur_exe);
        return Err(format!("写入新版可执行文件失败：{e}"));
    }
    Ok(())
}

fn eligible_in_place_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let meta = std::fs::symlink_metadata(&exe).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let low = exe.to_string_lossy().to_ascii_lowercase();
    if low.contains(r"\target\debug\") || low.contains(r"\target\release\") {
        return None;
    }
    let dir = exe.parent()?;
    let probe = dir.join(format!(".cleara-probe-{}.tmp", crate::util::random_token_hex()));
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(f) => {
            drop(f);
            let _ = std::fs::remove_file(&probe);
            Some(exe)
        }
        Err(_) => None,
    }
}

/// 识别当前是以安装版（NSIS）还是免安装便携版运行（兼容自定义安装目录）
pub fn detect_install_kind() -> &'static str {
    let Ok(exe) = std::env::current_exe() else {
        return "portable";
    };
    detect_install_kind_for_path(&exe)
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let core = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()?
        .trim();
    let mut parts = core.split('.');
    let maj = parts.next()?.parse::<u64>().ok()?;
    let min = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let pat = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((maj, min, pat))
}

fn parse_semver_with_pre(raw: &str) -> Option<((u64, u64, u64), Option<String>)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next().unwrap_or(trimmed);
    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) if !p.trim().is_empty() => (c, Some(p.trim().to_ascii_lowercase())),
        _ => (without_build, None),
    };
    let ver = parse_semver(core)?;
    Some((ver, pre))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver_with_pre(current), parse_semver_with_pre(latest)) {
        (Some((c, c_pre)), Some((l, l_pre))) => {
            if l != c {
                return l > c;
            }
            match (c_pre, l_pre) {
                // 预发布版升级到正式版（0.8.0-rc.1 -> 0.8.0）视为更新
                (Some(_), None) => true,
                (None, Some(_)) => false,
                (Some(cp), Some(lp)) => lp > cp,
                (None, None) => false,
            }
        }
        _ => false,
    }
}

/// 严格校验 HTTPS 镜像基址（禁止 HTTP / 凭据 / 查询串）
pub fn normalize_https_mirror(raw: &str) -> Result<String, String> {
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Ok(String::new());
    }
    let u = reqwest::Url::parse(s).map_err(|_| "镜像地址格式无效，请输入完整的 https:// 域名".to_string())?;
    if u.scheme() != "https" {
        return Err("为确保安装包安全，镜像地址仅支持 https://".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("镜像地址不能包含认证凭据".into());
    }
    if u.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("镜像地址缺少有效域名".into());
    }
    Ok(s.to_string())
}

fn origin_of(url: &str) -> Option<String> {
    let u = reqwest::Url::parse(url).ok()?;
    if u.scheme() != "https" {
        return None;
    }
    let host = u.host_str()?.to_ascii_lowercase();
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!("https://{host}{port}"))
}

fn is_allowed_download_url(url: &str, mirror_base: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
        return false;
    }
    let Some(host) = u.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let path_low = u.path().to_ascii_lowercase();
    if (host == "github.com" && path_low.starts_with("/privatevoidyou/cleara/"))
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com"
        || host == "github-releases.githubusercontent.com"
        || host == "asset.cnb.cool"
        || (host == "cnb.cool" && path_low.starts_with("/mitumao/cleara/"))
    {
        return true;
    }
    if let (Some(u_orig), Some(m_orig)) = (origin_of(url), origin_of(mirror_base)) {
        if u_orig == m_orig {
            return true;
        }
    }
    false
}

fn is_allowed_meta_url(url: &str, mirror_base: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
        return false;
    }
    let Some(host) = u.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let path_low = u.path().to_ascii_lowercase();
    if host == "api.github.com" && path_low.starts_with("/repos/privatevoidyou/cleara/") {
        return true;
    }
    if host == "github.com" && path_low.starts_with("/privatevoidyou/cleara/") {
        return true;
    }
    if host == "asset.cnb.cool" || (host == "cnb.cool" && path_low.starts_with("/mitumao/cleara/")) {
        return true;
    }
    if let (Some(u_orig), Some(m_orig)) = (origin_of(url), origin_of(mirror_base)) {
        if u_orig == m_orig {
            return true;
        }
    }
    false
}

async fn send_meta_get_checked(
    client: &reqwest::Client,
    initial_url: &str,
    mirror_base: &str,
    extra_header: Option<(&str, &str)>,
) -> Result<reqwest::Response, String> {
    const MAX_HOPS: usize = 3;
    if !is_allowed_meta_url(initial_url, mirror_base) {
        return Err("更新清单地址不在官方白名单内，已拦截".into());
    }
    let mut cur = reqwest::Url::parse(initial_url.trim())
        .map_err(|_| "更新清单地址格式无效".to_string())?;
    for hop in 0..=MAX_HOPS {
        let mut req = client.get(cur.clone());
        if let Some((hk, hv)) = extra_header {
            req = req.header(hk, hv);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("连接更新服务器失败：{e}"))?;
        if resp.status().is_redirection() {
            if hop == MAX_HOPS {
                return Err("更新清单重定向次数过多，已中止".into());
            }
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "更新服务器返回重定向但缺少目标地址".to_string())?;
            let next = cur
                .join(loc.trim())
                .map_err(|_| "更新服务器返回了无效的重定向地址，已拦截".to_string())?;
            if !is_allowed_meta_url(next.as_str(), mirror_base) {
                return Err("更新清单发生不安全跳转（非 HTTPS 或跳离可信源），已自动拦截".into());
            }
            cur = next;
            continue;
        }
        return Ok(resp);
    }
    Err("更新清单重定向次数过多，已中止".into())
}

/// 零依赖纯 Rust RFC 6234 SHA-256（供离线编译与下载包完整性强制校验）
struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            let take = need.min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let blk = self.buf;
                self.compress(&blk);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut blk = [0u8; 64];
            blk.copy_from_slice(&data[..64]);
            self.compress(&blk);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_bits;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let blk = self.buf;
            self.compress(&blk);
            self.buf = [0u8; 64];
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let blk = self.buf;
        self.compress(&blk);
        let mut out = String::with_capacity(64);
        for word in self.state {
            out.push_str(&format!("{word:08x}"));
        }
        out
    }
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize_hex()
}

fn parse_sha256sums(txt: &str, target_file: &str) -> String {
    let want = target_file.trim().to_ascii_lowercase();
    for line in txt.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let mut parts = t.split_whitespace();
        let Some(hash) = parts.next() else { continue };
        let Some(fname) = parts.next() else { continue };
        let clean_name = fname.trim_start_matches('*').to_ascii_lowercase();
        if clean_name == want && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return hash.to_ascii_lowercase();
        }
    }
    String::new()
}

async fn read_bytes_capped(resp: reqwest::Response, cap: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let b = chunk.map_err(|e| format!("读取更新信息中断：{e}"))?;
        if out.len().saturating_add(b.len()) > cap {
            return Err("更新元数据体积超出上限".into());
        }
        out.extend_from_slice(&b);
    }
    Ok(out)
}

fn parse_github_release_json(v: &Value, install_kind: &str) -> Result<(UpdateCheckResult, Option<String>), String> {
    let tag = v
        .get("tag_name")
        .and_then(|s| s.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub Release 缺少版本号标签".to_string())?
        .to_string();
    let latest_ver = tag.trim_start_matches(['v', 'V']).to_string();
    let cur = current_version().to_string();
    let notes = v
        .get("body")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(1200)
        .collect::<String>();
    let published_at = v
        .get("published_at")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let release_page = v
        .get("html_url")
        .and_then(|s| s.as_str())
        .filter(|s| s.starts_with("https://"))
        .unwrap_or(GITHUB_RELEASES_PAGE)
        .to_string();

    let empty = vec![];
    let assets = v.get("assets").and_then(|a| a.as_array()).unwrap_or(&empty);
    let pick_asset = |suffix: &str| {
        assets.iter().find(|a| {
            a.get("name")
                .and_then(|s| s.as_str())
                .map(|n| n.to_ascii_lowercase().ends_with(suffix))
                .unwrap_or(false)
        })
    };
    let setup_asset = pick_asset("-setup.exe").or_else(|| pick_asset("setup.exe"));
    let portable_asset = pick_asset("-portable.exe").or_else(|| pick_asset("portable.exe"));
    let preferred = if install_kind == "setup" {
        setup_asset.or(portable_asset)
    } else {
        portable_asset.or(setup_asset)
    };
    let picked_kind = if preferred.is_some() && std::ptr::eq(preferred.unwrap(), setup_asset.unwrap_or(&Value::Null)) {
        "setup"
    } else if setup_asset.is_some() && install_kind == "setup" {
        "setup"
    } else {
        "portable"
    };

    let file_name = preferred
        .and_then(|a| a.get("name"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let download_url = preferred
        .and_then(|a| a.get("browser_download_url"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let size_bytes = preferred
        .and_then(|a| a.get("size"))
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let sha_url = pick_asset("sha256sums.txt")
        .and_then(|a| a.get("browser_download_url"))
        .and_then(|s| s.as_str())
        .map(str::to_string);

    let res = UpdateCheckResult {
        current_version: cur.clone(),
        latest_version: latest_ver.clone(),
        tag,
        has_update: is_newer_version(&cur, &latest_ver),
        source: "github".into(),
        source_label: "GitHub Releases 直连".into(),
        install_kind: picked_kind.into(),
        file_name,
        download_url,
        size_bytes,
        sha256: String::new(),
        notes,
        published_at,
        release_page,
        fallback_used: false,
    };
    Ok((res, sha_url))
}

fn parse_cloudflare_latest_json(
    v: &Value,
    mirror_base: &str,
    install_kind: &str,
    fallback_used: bool,
) -> Result<UpdateCheckResult, String> {
    let base = mirror_base.trim_end_matches('/');
    let raw_tag = v.get("tag").and_then(|s| s.as_str()).unwrap_or("").trim();
    let raw_ver = v.get("version").and_then(|s| s.as_str()).unwrap_or("").trim();
    let tag = if !raw_tag.is_empty() {
        raw_tag.to_string()
    } else if !raw_ver.is_empty() {
        format!("v{}", raw_ver.trim_start_matches(['v', 'V']))
    } else {
        return Err("镜像 latest.json 缺少版本字段".into());
    };
    let latest_ver = if !raw_ver.is_empty() {
        raw_ver.trim_start_matches(['v', 'V']).to_string()
    } else {
        tag.trim_start_matches(['v', 'V']).to_string()
    };
    let cur = current_version().to_string();
    let notes = v
        .get("notes")
        .or_else(|| v.get("body"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(1200)
        .collect::<String>();
    let published_at = v
        .get("publishedAt")
        .or_else(|| v.get("published_at"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let setup_obj = v.get("setup");
    let portable_obj = v.get("portable");
    let (picked_kind, obj) = if install_kind == "setup" && setup_obj.is_some() {
        ("setup", setup_obj)
    } else if portable_obj.is_some() {
        ("portable", portable_obj)
    } else {
        ("setup", setup_obj)
    };

    let default_fname = if picked_kind == "setup" {
        format!("Cleara-{tag}-windows-x64-setup.exe")
    } else {
        format!("Cleara-{tag}-windows-x64-portable.exe")
    };
    let fixed_latest_name = if picked_kind == "setup" {
        "Cleara-windows-x64-setup.exe"
    } else {
        "Cleara-windows-x64-portable.exe"
    };

    let file_name = obj
        .and_then(|o| o.get("file"))
        .and_then(|s| s.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_fname)
        .to_string();
    let cnb_url = obj
        .and_then(|o| o.get("cnbUrl"))
        .and_then(|s| s.as_str())
        .map(str::trim)
        .filter(|s| is_allowed_download_url(s, base))
        .map(str::to_string);
    let download_url = cnb_url
        .or_else(|| {
            obj.and_then(|o| o.get("url"))
                .and_then(|s| s.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("https://"))
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("{base}/releases/latest/{fixed_latest_name}"));
    let size_bytes = obj
        .and_then(|o| o.get("bytes").or_else(|| o.get("size")))
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let sha256 = obj
        .and_then(|o| o.get("sha256"))
        .and_then(|s| s.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_default();

    Ok(UpdateCheckResult {
        current_version: cur.clone(),
        latest_version: latest_ver.clone(),
        tag,
        has_update: is_newer_version(&cur, &latest_ver),
        source: "cloudflare".into(),
        source_label: if fallback_used {
            "Cloudflare 国内极速镜像（自动切换）".into()
        } else {
            "Cloudflare 国内极速镜像".into()
        },
        install_kind: picked_kind.into(),
        file_name,
        download_url,
        size_bytes,
        sha256,
        notes,
        published_at,
        release_page: base.to_string(),
        fallback_used,
    })
}

fn resolve_checked_redirect_target(
    current: &reqwest::Url,
    location: &str,
    mirror_base: &str,
) -> Result<reqwest::Url, String> {
    let next = current
        .join(location.trim())
        .map_err(|_| "更新服务器返回了无效的重定向地址，已拦截".to_string())?;
    if !is_allowed_download_url(next.as_str(), mirror_base) {
        return Err("更新下载发生不安全跳转（非 HTTPS 或不在信任域名白名单内），已自动拦截".into());
    }
    Ok(next)
}

async fn send_get_checked_redirects(
    client: &reqwest::Client,
    initial_url: &str,
    mirror_base: &str,
) -> Result<reqwest::Response, String> {
    const MAX_HOPS: usize = 5;
    if !is_allowed_download_url(initial_url, mirror_base) {
        return Err("下载地址不在官方 GitHub 或已配置的 HTTPS 镜像白名单内，已拦截".into());
    }
    let mut cur = reqwest::Url::parse(initial_url.trim())
        .map_err(|_| "更新下载地址格式无效".to_string())?;
    for hop in 0..=MAX_HOPS {
        let resp = client
            .get(cur.clone())
            .send()
            .await
            .map_err(|e| format!("连接下载服务器失败：{e}"))?;
        if resp.status().is_redirection() {
            if hop == MAX_HOPS {
                return Err("更新下载跳转次数过多，已中止".into());
            }
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "更新服务器返回重定向但缺少目标地址".to_string())?;
            cur = resolve_checked_redirect_target(&cur, loc, mirror_base)?;
            continue;
        }
        return Ok(resp);
    }
    Err("更新下载跳转次数过多，已中止".into())
}

async fn check_github(install_kind: &str) -> Result<UpdateCheckResult, String> {
    let client = build_meta_client()?;
    let url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let resp = send_meta_get_checked(
        &client,
        &url,
        "",
        Some(("Accept", "application/vnd.github+json")),
    )
    .await
    .map_err(|e| format!("无法连接 GitHub：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub API 返回 HTTP {}", resp.status().as_u16()));
    }
    let bytes = read_bytes_capped(resp, MAX_META_BYTES).await?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| format!("解析 GitHub Release 失败：{e}"))?;
    let (mut res, sha_url) = parse_github_release_json(&v, install_kind)?;
    if res.has_update {
        if let Some(su) = sha_url {
            let dl = build_download_client()?;
            let sr = tokio::time::timeout(
                Duration::from_secs(10),
                send_get_checked_redirects(&dl, &su, ""),
            )
            .await
            .map_err(|_| "获取官方校验文件 SHA256SUMS.txt 超时".to_string())??;
            if !sr.status().is_success() {
                return Err(format!("获取官方校验文件 SHA256SUMS.txt 失败（HTTP {}）", sr.status().as_u16()));
            }
            let sb = read_bytes_capped(sr, 64 * 1024).await?;
            let txt = String::from_utf8_lossy(&sb);
            res.sha256 = parse_sha256sums(&txt, &res.file_name);
        }
    }
    if res.has_update && res.sha256.len() != 64 {
        return Err("检测到新版本，但未找到对应的官方 SHA-256 校验码，为确保安全已暂缓更新".into());
    }
    Ok(res)
}

async fn check_cloudflare(
    mirror_base: &str,
    install_kind: &str,
    fallback_used: bool,
) -> Result<UpdateCheckResult, String> {
    let clean = normalize_https_mirror(mirror_base)?;
    if clean.is_empty() {
        return Err("尚未配置加速镜像地址".into());
    }
    let client = build_meta_client()?;
    let url = format!("{clean}/releases/latest/latest.json");
    let resp = send_meta_get_checked(
        &client,
        &url,
        &clean,
        Some(("Cache-Control", "no-cache")),
    )
    .await
    .map_err(|e| format!("无法连接加速镜像：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("加速镜像返回 HTTP {}", resp.status().as_u16()));
    }
    let bytes = read_bytes_capped(resp, MAX_META_BYTES).await?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| format!("解析镜像版本清单失败：{e}"))?;
    let mut res = parse_cloudflare_latest_json(&v, &clean, install_kind, fallback_used)?;
    if res.has_update && res.sha256.len() != 64 {
        let sha_url = format!("{clean}/releases/latest/SHA256SUMS.txt");
        if let Ok(dl) = build_download_client() {
            if let Ok(Ok(sr)) = tokio::time::timeout(
                Duration::from_secs(10),
                send_get_checked_redirects(&dl, &sha_url, &clean),
            )
            .await
            {
                if sr.status().is_success() {
                    if let Ok(sb) = read_bytes_capped(sr, 64 * 1024).await {
                        let txt = String::from_utf8_lossy(&sb);
                        res.sha256 = parse_sha256sums(&txt, &res.file_name);
                    }
                }
            }
        }
    }
    if res.has_update && res.sha256.len() != 64 {
        return Err("镜像源缺少有效的 SHA-256 校验码，为保障安全已拒绝使用该更新包".into());
    }
    Ok(res)
}

fn extract_cnb_tag_from_location(loc: &str) -> Option<String> {
    let trimmed = loc.trim();
    let path_only = trimmed
        .split(['?', '#'])
        .next()
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    let low = path_only.to_ascii_lowercase();
    let marker = "/-/releases/tag/";
    let idx = low.rfind(marker)?;
    let raw_tag = &path_only[idx + marker.len()..];
    if raw_tag.is_empty()
        || raw_tag.len() > 48
        || !raw_tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
    {
        return None;
    }
    parse_semver(raw_tag)?;
    Some(raw_tag.to_string())
}

fn parse_cnb_latest_json(
    v: &Value,
    tag_hint: &str,
    install_kind: &str,
) -> Result<UpdateCheckResult, String> {
    let mut res = parse_cloudflare_latest_json(v, DEFAULT_CLOUDFLARE_MIRROR, install_kind, false)?;
    let tag = if !res.tag.is_empty() {
        res.tag.clone()
    } else {
        tag_hint.to_string()
    };
    let cnb_direct = format!(
        "https://cnb.cool/{CNB_REPO}/-/releases/download/{tag}/{}",
        res.file_name
    );
    if !res.download_url.to_ascii_lowercase().starts_with("https://cnb.cool/")
        && is_allowed_download_url(&cnb_direct, "")
    {
        res.download_url = cnb_direct;
    }
    res.source = "cnb".into();
    res.source_label = "腾讯 CNB 国内直连".into();
    res.release_page = format!("https://cnb.cool/{CNB_REPO}/-/releases/tag/{tag}");
    res.fallback_used = false;
    Ok(res)
}

async fn check_cnb(install_kind: &str) -> Result<UpdateCheckResult, String> {
    let client = build_meta_client()?;
    let latest_redirect_url = format!("https://cnb.cool/{CNB_REPO}/-/releases/latest");
    let resp = client
        .get(&latest_redirect_url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| format!("无法连接 CNB 国内源：{e}"))?;
    if !resp.status().is_redirection() {
        return Err(format!("CNB 最新版本探测返回 HTTP {}", resp.status().as_u16()));
    }
    let loc = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "CNB 重定向缺少目标版本地址".to_string())?;
    let tag = extract_cnb_tag_from_location(loc)
        .ok_or_else(|| format!("CNB 重定向未能解析有效版本号：{loc}"))?;

    let manifest_url = format!("https://cnb.cool/{CNB_REPO}/-/releases/download/{tag}/latest.json");
    let m_resp = send_meta_get_checked(
        &client,
        &manifest_url,
        "",
        Some(("Cache-Control", "no-cache")),
    )
    .await
    .map_err(|e| format!("拉取 CNB 版本清单失败：{e}"))?;
    if !m_resp.status().is_success() {
        return Err(format!("CNB 版本清单返回 HTTP {}", m_resp.status().as_u16()));
    }
    let bytes = read_bytes_capped(m_resp, MAX_META_BYTES).await?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| format!("解析 CNB 版本清单失败：{e}"))?;
    let mut res = parse_cnb_latest_json(&v, &tag, install_kind)?;
    if res.has_update && res.sha256.len() != 64 {
        let sha_url = format!("https://cnb.cool/{CNB_REPO}/-/releases/download/{tag}/SHA256SUMS.txt");
        if let Ok(dl) = build_download_client() {
            if let Ok(Ok(sr)) = tokio::time::timeout(
                Duration::from_secs(10),
                send_get_checked_redirects(&dl, &sha_url, ""),
            )
            .await
            {
                if sr.status().is_success() {
                    if let Ok(sb) = read_bytes_capped(sr, 64 * 1024).await {
                        let txt = String::from_utf8_lossy(&sb);
                        res.sha256 = parse_sha256sums(&txt, &res.file_name);
                    }
                }
            }
        }
    }
    if res.has_update && res.sha256.len() != 64 {
        return Err("CNB 国内源缺少有效的 SHA-256 校验码，为保障安全已拒绝使用该更新包".into());
    }
    Ok(res)
}

fn source_priority(source: &str) -> u8 {
    match source {
        "cnb" => 3,
        "cloudflare" => 2,
        "github" => 1,
        _ => 0,
    }
}

fn pick_better_update(a: UpdateCheckResult, b: UpdateCheckResult) -> UpdateCheckResult {
    // 严格选版本号更高的源；同版本按国内直连优先级 CNB > Cloudflare > GitHub，并尽量保留更新说明
    let (mut winner, other) = if is_newer_version(&a.latest_version, &b.latest_version) {
        (b, a)
    } else if is_newer_version(&b.latest_version, &a.latest_version) {
        (a, b)
    } else if source_priority(&b.source) > source_priority(&a.source) {
        (b, a)
    } else {
        (a, b)
    };
    if winner.notes.trim().is_empty()
        && !other.notes.trim().is_empty()
        && !is_newer_version(&other.latest_version, &winner.latest_version)
    {
        winner.notes = other.notes;
    }
    winner
}

fn pick_best_update(results: Vec<UpdateCheckResult>) -> Option<UpdateCheckResult> {
    results.into_iter().reduce(pick_better_update)
}

/// 三源并发智能检查更新（GitHub Releases + Cloudflare 镜像 + 腾讯 CNB 国内直连）：
/// - 若用户填写了自定义镜像地址，优先检查自定义镜像，失败再回退 GitHub；
/// - 默认三源并发探测：
///   - 只要还没有任何源发现新版本，就耐心等待其余源完成（各自受 12s 超时保护），绝不因旧源先返回而误报「已是最新」；
///   - 一旦有源发现新版本，再给其余源 1.8s 宽限以便优选国内高速下载源或更高版本；
///   - 单个源失败会自动记录到运行日志方便排查。
pub async fn check_for_updates(mirror_override: &str) -> Result<UpdateCheckResult, String> {
    let install_kind = detect_install_kind();
    let custom_mirror = mirror_override.trim();
    if !custom_mirror.is_empty() {
        let clean = normalize_https_mirror(custom_mirror)?;
        return match check_cloudflare(&clean, install_kind, false).await {
            Ok(cf_res) => Ok(cf_res),
            Err(cf_err) => {
                crate::logger::warn(&format!("updater custom mirror failed: {cf_err}"));
                match check_github(install_kind).await {
                    Ok(gh_res) => Ok(gh_res),
                    Err(gh_err) => Err(format!(
                        "检查更新失败（自定义镜像：{cf_err}；GitHub 备用：{gh_err}）"
                    )),
                }
            }
        };
    }

    let kind_owned = install_kind.to_string();
    let mut set: tokio::task::JoinSet<(&'static str, Result<UpdateCheckResult, String>)> =
        tokio::task::JoinSet::new();
    {
        let k = kind_owned.clone();
        set.spawn(async move { ("github", check_github(&k).await) });
    }
    {
        let k = kind_owned.clone();
        set.spawn(async move {
            (
                "cloudflare",
                check_cloudflare(DEFAULT_CLOUDFLARE_MIRROR, &k, false).await,
            )
        });
    }
    {
        let k = kind_owned;
        set.spawn(async move { ("cnb", check_cnb(&k).await) });
    }

    let mut ok_list: Vec<UpdateCheckResult> = Vec::new();
    let mut errs: Vec<(&'static str, String)> = Vec::new();
    let mut gh_failed = false;
    let mut grace_deadline: Option<tokio::time::Instant> = None;

    while !set.is_empty() {
        let next_res = if let Some(dl) = grace_deadline {
            match tokio::time::timeout_at(dl, set.join_next()).await {
                Ok(joined) => joined,
                Err(_) => break,
            }
        } else {
            set.join_next().await
        };
        let Some(joined) = next_res else {
            break;
        };
        match joined {
            Ok((src, Ok(res))) => {
                if res.has_update && grace_deadline.is_none() {
                    grace_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(1800));
                }
                let _ = src;
                ok_list.push(res);
            }
            Ok((src, Err(e))) => {
                if src == "github" {
                    gh_failed = true;
                }
                crate::logger::warn(&format!("updater source '{src}' failed: {e}"));
                errs.push((src, e));
            }
            Err(join_err) => {
                crate::logger::warn(&format!("updater task aborted: {join_err}"));
            }
        }
    }
    set.abort_all();

    if let Some(mut best) = pick_best_update(ok_list) {
        if gh_failed && best.source == "cloudflare" {
            best.fallback_used = true;
            best.source_label = "Cloudflare 国内极速镜像（自动切换）".into();
        }
        return Ok(best);
    }

    let summary = errs
        .into_iter()
        .map(|(s, e)| format!("{s}：{e}"))
        .collect::<Vec<_>>()
        .join("；");
    Err(format!("检查更新失败，暂时无法连接更新服务器（{summary}）"))
}

fn sanitize_exe_filename(raw: &str, fallback: &str) -> String {
    let base = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback);
    let clean: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .take(96)
        .collect();
    if clean.len() >= 5 && clean.to_ascii_lowercase().ends_with(".exe") {
        clean
    } else {
        fallback.to_string()
    }
}

/// 延迟约 1 秒拉起 NSIS 安装包，使用完整 System32\cmd.exe 与 `start` 兼容 UAC 提权，避免主程序未释放文件锁
fn spawn_setup_deferred(final_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let cmd_exe = PathBuf::from(&sys_root).join(r"System32\cmd.exe");
    let path_str = final_path.to_string_lossy();
    if cmd_exe.is_file() && !path_str.contains('%') && !path_str.contains('"') {
        let launched = std::process::Command::new(&cmd_exe)
            .env("CLEARA_SETUP_EXE", final_path.as_os_str())
            .args(["/d", "/c", "timeout /t 1 /nobreak >nul & start \"\" \"%CLEARA_SETUP_EXE%\""])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
        if launched.is_ok() {
            return Ok(());
        }
    }
    std::process::Command::new(final_path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动安装向导失败：{e}"))
}

/// 下载安装包/便携版，强制 SHA-256 完整性校验并拉起安装向导或在资源管理器中定位
pub async fn download_and_apply_update<F>(
    download_url: &str,
    expected_sha256: &str,
    file_name: &str,
    install_kind: &str,
    mirror_override: &str,
    mut on_progress: F,
) -> Result<UpdateApplyResult, String>
where
    F: FnMut(UpdateProgress),
{
    let want_sha = expected_sha256.trim().to_ascii_lowercase();
    if want_sha.len() != 64 || !want_sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("缺少有效的 64 位官方 SHA-256 校验码，为保障安全已拒绝下载安装".into());
    }

    let effective_mirror = if !mirror_override.trim().is_empty() {
        normalize_https_mirror(mirror_override)?
    } else {
        DEFAULT_CLOUDFLARE_MIRROR.to_string()
    };
    if !is_allowed_download_url(download_url, &effective_mirror) {
        return Err("下载地址不在官方 GitHub 或已配置的 HTTPS 镜像白名单内，已拦截".into());
    }

    let safe_name = sanitize_exe_filename(
        file_name,
        if install_kind == "setup" {
            "Cleara-update-setup.exe"
        } else {
            "Cleara-update-portable.exe"
        },
    );

    let in_place_target = if install_kind == "setup" {
        None
    } else {
        eligible_in_place_exe()
    };

    let dest_dir = if install_kind == "setup" {
        let dir = crate::util::private_run_dir()
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("updates");
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建更新缓存目录失败：{e}"))?;
        dir
    } else if let Some(ref exe) = in_place_target {
        exe.parent()
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
    } else {
        dirs::download_dir()
            .or_else(|| std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)))
            .unwrap_or_else(std::env::temp_dir)
    };

    if crate::util::has_reparse_ancestor_or_self(&dest_dir) {
        return Err("更新目标目录包含快捷链接或目录映射，已中止下载".into());
    }
    let tmp_path = dest_dir.join(format!(".cleara-upd-{}.downloading", crate::util::random_token_hex()));
    let final_path = dest_dir.join(&safe_name);

    on_progress(UpdateProgress {
        phase: "downloading".into(),
        downloaded_bytes: 0,
        total_bytes: 0,
        percent: 0,
    });

    let client = build_download_client()?;
    let mut used_url = download_url.trim().to_string();
    let mut resp = match send_get_checked_redirects(&client, &used_url, &effective_mirror).await {
        Ok(r) if r.status().is_success() => r,
        first_attempt => {
            // 若 CNB 加速直链或 GitHub Releases 资产下载不可用/超时，自动无缝回退到官方 Cloudflare 镜像（校验同一 64 位 SHA-256）
            let fixed_name = if install_kind == "setup" {
                "Cleara-windows-x64-setup.exe"
            } else {
                "Cleara-windows-x64-portable.exe"
            };
            let lower_u = used_url.to_ascii_lowercase();
            let can_fallback_mirror = !effective_mirror.is_empty()
                && (lower_u.starts_with("https://cnb.cool/")
                    || lower_u.starts_with("https://github.com/")
                    || lower_u.starts_with("https://objects.githubusercontent.com/"));
            if can_fallback_mirror {
                let cf_fallback = format!("{effective_mirror}/releases/latest/{fixed_name}");
                if is_allowed_download_url(&cf_fallback, &effective_mirror) {
                    used_url = cf_fallback.clone();
                    send_get_checked_redirects(&client, &cf_fallback, &effective_mirror).await?
                } else {
                    first_attempt?
                }
            } else {
                first_attempt?
            }
        }
    };
    // 兼容 Cloudflare Pages 直接放置带版本号文件名（如 Cleara-v0.7.0-windows-x64-setup.exe）的静态托管场景
    if resp.status() == reqwest::StatusCode::NOT_FOUND
        && !effective_mirror.is_empty()
        && used_url.contains("/releases/latest/Cleara-windows-x64-")
        && !safe_name.starts_with("Cleara-update-")
    {
        let alt_url = format!("{effective_mirror}/releases/latest/{safe_name}");
        if is_allowed_download_url(&alt_url, &effective_mirror) {
            if let Ok(alt_resp) = send_get_checked_redirects(&client, &alt_url, &effective_mirror).await {
                resp = alt_resp;
            }
        }
    }
    if !resp.status().is_success() {
        return Err(format!("下载服务器返回 HTTP {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    if total > MAX_UPDATE_BYTES {
        return Err("更新包体积异常（超过 64 MB 安全上限），已中止下载".into());
    }

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| format!("创建更新临时文件失败：{e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_pct: u32 = 0;
    let mut last_emit_bytes: u64 = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!("下载中断：{e}"));
            }
        };
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if downloaded > MAX_UPDATE_BYTES {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err("更新包体积超出 64 MB 安全上限，已中止下载".into());
        }
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("写入更新文件失败：{e}"));
        }
        hasher.update(&chunk);
        let pct = if total > 0 {
            ((downloaded.saturating_mul(100)) / total).min(100) as u32
        } else {
            0
        };
        let should_emit = if total > 0 {
            pct >= last_pct + 2 || downloaded == total
        } else {
            downloaded.saturating_sub(last_emit_bytes) >= 256 * 1024
        };
        if should_emit {
            last_pct = pct;
            last_emit_bytes = downloaded;
            on_progress(UpdateProgress {
                phase: "downloading".into(),
                downloaded_bytes: downloaded,
                total_bytes: total,
                percent: pct,
            });
        }
    }
    let _ = file.flush();
    drop(file);

    on_progress(UpdateProgress {
        phase: "verifying".into(),
        downloaded_bytes: downloaded,
        total_bytes: total.max(downloaded),
        percent: 100,
    });

    let actual_sha = hasher.finalize_hex();
    if actual_sha != want_sha {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("更新包 SHA-256 完整性校验未通过，文件可能损坏，已自动删除，请重试".into());
    }

    if let Some(ref cur_exe) = in_place_target {
        if swap_executable_in_place(cur_exe, &tmp_path).is_ok() {
            let saved_str = cur_exe.to_string_lossy().to_string();
            match std::process::Command::new(cur_exe).arg("--updated").spawn() {
                Ok(_) => {
                    on_progress(UpdateProgress {
                        phase: "ready".into(),
                        downloaded_bytes: downloaded,
                        total_bytes: total.max(downloaded),
                        percent: 100,
                    });
                    return Ok(UpdateApplyResult {
                        launched: true,
                        should_exit: true,
                        saved_path: saved_str,
                        message: "新版已通过 SHA-256 校验并完成原地升级，Cleara 正在自动重启…".into(),
                    });
                }
                Err(spawn_err) => {
                    // 新版无法拉起（例如被杀软拦截），立即把旧版备份回滚归位，绝不留下坏掉的 Cleara.exe
                    let old_bak = old_backup_path(cur_exe);
                    let failed_new = cur_exe.with_extension(format!("failed-{}.tmp", crate::util::random_token_hex()));
                    let _ = std::fs::rename(cur_exe, &failed_new);
                    if std::fs::rename(&old_bak, cur_exe).is_ok() {
                        let _ = std::fs::remove_file(&failed_new);
                        return Err(format!("新版程序未能启动（可能被杀软短暂拦截），已自动安全回滚到原版本：{spawn_err}"));
                    }
                    return Err(format!("新版程序未能启动且回滚受阻（备份位于 {}）：{spawn_err}", old_bak.display()));
                }
            }
        }
        // 若原地重命名受阻（如杀软占用），平滑回退到用户下载目录保存（同样校验防重解析点）
        let fallback_dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir);
        if crate::util::has_reparse_ancestor_or_self(&fallback_dir) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err("下载回退目录包含快捷链接或目录映射，已中止保存".into());
        }
        let fallback_final = fallback_dir.join(&safe_name);
        let _ = std::fs::remove_file(&fallback_final);
        if std::fs::rename(&tmp_path, &fallback_final).is_err() {
            std::fs::copy(&tmp_path, &fallback_final).map_err(|e| {
                let _ = std::fs::remove_file(&tmp_path);
                format!("保存更新文件失败：{e}")
            })?;
            let _ = std::fs::remove_file(&tmp_path);
        }
        on_progress(UpdateProgress {
            phase: "ready".into(),
            downloaded_bytes: downloaded,
            total_bytes: total.max(downloaded),
            percent: 100,
        });
        let saved_str = fallback_final.to_string_lossy().to_string();
        let _ = crate::win::open_in_explorer(&saved_str);
        return Ok(UpdateApplyResult {
            launched: false,
            should_exit: false,
            saved_path: saved_str,
            message: "新版便携版已通过校验并保存到下载目录，关闭当前程序后双击新版即可运行。".into(),
        });
    }

    if final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }
    std::fs::rename(&tmp_path, &final_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("保存更新文件失败：{e}")
    })?;

    on_progress(UpdateProgress {
        phase: "ready".into(),
        downloaded_bytes: downloaded,
        total_bytes: total.max(downloaded),
        percent: 100,
    });

    let saved_str = final_path.to_string_lossy().to_string();
    if install_kind == "setup" {
        spawn_setup_deferred(&final_path)?;
        Ok(UpdateApplyResult {
            launched: true,
            should_exit: true,
            saved_path: saved_str,
            message: "安装程序已通过校验并即将启动，Cleara 将自动退出以完成升级。".into(),
        })
    } else {
        let _ = crate::win::open_in_explorer(&saved_str);
        Ok(UpdateApplyResult {
            launched: false,
            should_exit: false,
            saved_path: saved_str,
            message: "新版便携版已通过校验并保存到下载目录，直接双击新版即可运行。".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_works() {
        assert_eq!(parse_semver("v0.6.3"), Some((0, 6, 3)));
        assert_eq!(parse_semver("0.10.0-beta.1"), Some((0, 10, 0)));
        assert!(is_newer_version("0.6.3", "0.7.0"));
        assert!(is_newer_version("0.6.3", "v0.10.0"));
        assert!(is_newer_version("0.8.0-rc.1", "0.8.0"));
        assert!(!is_newer_version("0.8.0", "0.8.0-rc.1"));
        assert!(!is_newer_version("0.6.3", "v0.6.3"));
        assert!(!is_newer_version("0.7.0", "v0.6.3"));
    }

    #[test]
    fn sha256_matches_nist_vectors() {
        let h_empty = Sha256::new().finalize_hex();
        assert_eq!(
            h_empty,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        let mut h = Sha256::new();
        h.update(b"abc");
        assert_eq!(
            h.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn parses_github_and_cloudflare_manifests() {
        assert_eq!(
            normalize_https_mirror(DEFAULT_CLOUDFLARE_MIRROR).unwrap(),
            "https://cleara-app.pages.dev"
        );
        let gh = serde_json::json!({
            "tag_name": "v99.0.0",
            "body": "全新深度清理与自动更新",
            "published_at": "2026-12-22T00:00:00Z",
            "html_url": "https://github.com/privatevoidyou/Cleara/releases/tag/v99.0.0",
            "assets": [
                {
                    "name": "Cleara-v99.0.0-windows-x64-portable.exe",
                    "size": 12180000,
                    "browser_download_url": "https://github.com/privatevoidyou/Cleara/releases/download/v99.0.0/Cleara-v99.0.0-windows-x64-portable.exe"
                },
                {
                    "name": "SHA256SUMS.txt",
                    "size": 110,
                    "browser_download_url": "https://github.com/privatevoidyou/Cleara/releases/download/v99.0.0/SHA256SUMS.txt"
                }
            ]
        });
        let (res, sha_url) = parse_github_release_json(&gh, "portable").unwrap();
        assert!(res.has_update);
        assert_eq!(res.latest_version, "99.0.0");
        assert_eq!(res.install_kind, "portable");
        assert!(sha_url.unwrap().ends_with("SHA256SUMS.txt"));

        let cf = serde_json::json!({
            "tag": "v99.0.0",
            "version": "99.0.0",
            "publishedAt": "2026-12-22T00:00:00Z",
            "portable": {
                "file": "Cleara-v99.0.0-windows-x64-portable.exe",
                "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "bytes": 12180000
            }
        });
        let cf_res = parse_cloudflare_latest_json(&cf, DEFAULT_CLOUDFLARE_MIRROR, "portable", true).unwrap();
        assert!(cf_res.has_update);
        assert!(cf_res.fallback_used);
        assert_eq!(
            cf_res.download_url,
            "https://cleara-app.pages.dev/releases/latest/Cleara-windows-x64-portable.exe"
        );
        assert_eq!(cf_res.sha256.len(), 64);

        assert!(is_allowed_download_url(&cf_res.download_url, DEFAULT_CLOUDFLARE_MIRROR));
        assert!(is_allowed_download_url(
            "https://cnb.cool/mitumao/Cleara/-/releases/download/v0.7.1/Cleara-v0.7.1-windows-x64-portable.exe",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(is_allowed_download_url(
            "https://asset.cnb.cool/releases/abc/Cleara.exe",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(!is_allowed_download_url(
            "https://cnb.cool/other-org/evil/-/releases/download/v1.0.0/a.exe",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(!is_allowed_download_url("https://evil.example/a.exe", DEFAULT_CLOUDFLARE_MIRROR));
        assert!(!is_allowed_download_url("http://cleara-app.pages.dev/a.exe", DEFAULT_CLOUDFLARE_MIRROR));

        let mut gh_old = res.clone();
        gh_old.latest_version = "0.7.0".into();
        let mut cf_new = cf_res.clone();
        cf_new.latest_version = "0.7.1".into();
        assert_eq!(pick_better_update(gh_old, cf_new).latest_version, "0.7.1");

        // 同版本优先走国内/Cloudflare 镜像并补齐 GitHub 更新日志
        let mut gh_same = res.clone();
        gh_same.latest_version = "99.0.0".into();
        gh_same.notes = "GitHub release notes".into();
        let mut cf_same = cf_res.clone();
        cf_same.latest_version = "99.0.0".into();
        cf_same.notes.clear();
        let picked = pick_better_update(gh_same.clone(), cf_same.clone());
        assert!(picked.fallback_used);
        assert_eq!(picked.notes, "GitHub release notes");

        // 三源选择：同版本优先 CNB > Cloudflare > GitHub；高版本绝对优先
        let cnb_parsed = parse_cnb_latest_json(&cf, "v99.0.0", "portable").unwrap();
        assert_eq!(cnb_parsed.source, "cnb");
        assert!(cnb_parsed
            .download_url
            .starts_with("https://cnb.cool/mitumao/Cleara/-/releases/download/v99.0.0/"));
        let best_tie = pick_best_update(vec![gh_same, cf_same, cnb_parsed.clone()]).unwrap();
        assert_eq!(best_tie.source, "cnb");
        assert_eq!(best_tie.notes, "GitHub release notes");

        assert_eq!(
            extract_cnb_tag_from_location("/mitumao/Cleara/-/releases/tag/v0.7.11"),
            Some("v0.7.11".into())
        );
        assert_eq!(
            extract_cnb_tag_from_location("https://cnb.cool/mitumao/Cleara/-/releases/tag/v0.8.0-rc.1?x=1"),
            Some("v0.8.0-rc.1".into())
        );
        assert_eq!(extract_cnb_tag_from_location("/mitumao/Cleara/-/releases/tag/not-a-ver"), None);
        assert!(is_allowed_meta_url(
            "https://cnb.cool/mitumao/Cleara/-/releases/download/v0.7.11/latest.json",
            ""
        ));
        assert!(is_allowed_meta_url("https://asset.cnb.cool/assets/t/abc", ""));
    }

    #[test]
    fn parses_sha256sums_lines() {
        let hash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let txt = format!("{hash}  Cleara-v0.8.0-windows-x64-portable.exe\n");
        assert_eq!(parse_sha256sums(&txt, "Cleara-v0.8.0-windows-x64-portable.exe"), hash);
    }

    #[test]
    fn redirect_install_kind_and_in_place_swap_guards_work() {
        let gh_cur = reqwest::Url::parse(
            "https://github.com/privatevoidyou/Cleara/releases/download/v0.8.0/Cleara-v0.8.0-windows-x64-portable.exe",
        )
        .unwrap();
        assert!(resolve_checked_redirect_target(
            &gh_cur,
            "https://objects.githubusercontent.com/github-production-release-asset/123",
            ""
        )
        .is_ok());
        assert!(resolve_checked_redirect_target(
            &gh_cur,
            "http://objects.githubusercontent.com/downgrade.exe",
            ""
        )
        .is_err());
        assert!(resolve_checked_redirect_target(
            &gh_cur,
            "https://untrusted-cdn.example/evil.exe",
            DEFAULT_CLOUDFLARE_MIRROR
        )
        .is_err());
        assert!(!is_allowed_download_url(
            "https://github.com/other-user/evil-repo/releases/download/v1.0.0/bad.exe",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(is_allowed_meta_url(
            "https://api.github.com/repos/privatevoidyou/Cleara/releases/latest",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(!is_allowed_meta_url(
            "http://cleara-app.pages.dev/releases/latest/latest.json",
            DEFAULT_CLOUDFLARE_MIRROR
        ));
        assert!(!is_allowed_meta_url(
            "https://evil.example/latest.json",
            DEFAULT_CLOUDFLARE_MIRROR
        ));

        let tmp = std::env::temp_dir().join(format!(
            "cleara-kind-test-{}",
            crate::util::random_token_hex()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_exe = tmp.join("Cleara.exe");
        std::fs::write(&fake_exe, b"OLD").unwrap();
        assert_eq!(detect_install_kind_for_path(&fake_exe), "portable");
        assert_eq!(
            detect_install_kind_for_path(Path::new(r"C:\Users\Demo\AppData\Local\Cleara\Cleara.exe")),
            "portable"
        );

        let staged_new = tmp.join(".cleara-upd.downloading");
        std::fs::write(&staged_new, b"NEW").unwrap();
        swap_executable_in_place(&fake_exe, &staged_new).unwrap();
        assert_eq!(std::fs::read(&fake_exe).unwrap(), b"NEW");
        assert!(old_backup_path(&fake_exe).is_file());
        cleanup_old_executable_for_path(&fake_exe);
        assert!(!old_backup_path(&fake_exe).exists());

        std::fs::write(tmp.join("uninstall.exe"), b"MZ").unwrap();
        assert_eq!(detect_install_kind_for_path(&fake_exe), "setup");
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
