use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
const FILE_ATTRIBUTE_UNPINNED: u32 = 0x0010_0000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
const DRIVE_FIXED: u32 = 3;

static NONCE_SEQ: AtomicU64 = AtomicU64::new(1);

#[repr(C)]
#[derive(Default)]
struct FileTime {
    low: u32,
    high: u32,
}

#[repr(C)]
#[derive(Default)]
struct ByHandleFileInformation {
    file_attributes: u32,
    creation_time: FileTime,
    last_access_time: FileTime,
    last_write_time: FileTime,
    volume_serial_number: u32,
    file_size_high: u32,
    file_size_low: u32,
    number_of_links: u32,
    file_index_high: u32,
    file_index_low: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetFileInformationByHandle(
        handle: *mut std::ffi::c_void,
        info: *mut ByHandleFileInformation,
    ) -> i32;
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    fn RemoveDirectoryW(path: *const u16) -> i32;
    fn GetDriveTypeW(root: *const u16) -> u32;
    fn GetUserDefaultUILanguage() -> u16;
    fn QueryDosDeviceW(
        device_name: *const u16,
        target_path: *mut u16,
        ucch_max: u32,
    ) -> u32;
    fn GetFullPathNameW(
        filename: *const u16,
        buffer_len: u32,
        buffer: *mut u16,
        file_part: *mut *mut u16,
    ) -> u32;
    fn GetLongPathNameW(
        short_path: *const u16,
        long_path: *mut u16,
        buffer_len: u32,
    ) -> u32;
    fn MultiByteToWideChar(
        code_page: u32,
        dw_flags: u32,
        lp_multi_byte_str: *const u8,
        cb_multi_byte: i32,
        lp_wide_char_str: *mut u16,
        cch_wide_char: i32,
    ) -> i32;
    fn LocalFree(hmem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

#[repr(C)]
struct DataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        p_data_in: *const DataBlob,
        sz_data_descr: *const u16,
        p_optional_entropy: *const DataBlob,
        pv_reserved: *mut std::ffi::c_void,
        p_prompt_struct: *const std::ffi::c_void,
        dw_flags: u32,
        p_data_out: *mut DataBlob,
    ) -> i32;
    fn CryptUnprotectData(
        p_data_in: *const DataBlob,
        ppsz_data_descr: *mut *mut u16,
        p_optional_entropy: *const DataBlob,
        pv_reserved: *mut std::ffi::c_void,
        p_prompt_struct: *const std::ffi::c_void,
        dw_flags: u32,
        p_data_out: *mut DataBlob,
    ) -> i32;
}

const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(
        alg: *mut std::ffi::c_void,
        buf: *mut u8,
        len: u32,
        flags: u32,
    ) -> i32;
}

const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileIdentity {
    pub volume_serial: u32,
    pub file_index: u64,
    pub n_links: u32,
    pub size: u64,
    pub mtime_low: u32,
    pub mtime_high: u32,
    pub attributes: u32,
}

pub fn wide_z(s: &str) -> Vec<u16> {
    std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

pub fn wide_path_z(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(Some(0)).collect()
}

/// 生成 128-bit 高熵十六进制令牌（使用 Windows BCryptGenRandom）
pub fn random_token_hex() -> String {
    let mut bytes = [0u8; 16];
    let rc = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if rc != 0 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = NONCE_SEQ.fetch_add(1, Ordering::Relaxed) as u128;
        let pid = std::process::id() as u128;
        bytes = (nanos ^ (seq << 64) ^ (pid << 32)).to_le_bytes();
    }
    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{:02x}", b);
    }
    out
}

pub fn fmt_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    let b = bytes as f64;
    if b >= KB * KB * KB {
        format!("{:.2} GB", b / (KB * KB * KB))
    } else if b >= KB * KB {
        format!("{:.1} MB", b / (KB * KB))
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{} B", bytes)
    }
}

pub fn to_mb(bytes: u64) -> f64 {
    bytes as f64 / 1024.0 / 1024.0
}

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 严格校验 Windows 本地盘符绝对路径（拒绝 \\?\、\\.\、UNC、..、.、控制字符、尾随空格/点、替换字符）
pub fn validate_local_abs_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("路径为空".into());
    }
    if raw.contains('\0') || raw.contains('\u{FFFD}') || raw.chars().any(|c| c.is_control()) {
        return Err("路径包含非法或损毁字符".into());
    }
    if raw != raw.trim() {
        return Err("路径首尾包含空白字符".into());
    }
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return Err("不支持 UNC 或设备命名空间路径（\\\\?\\ / \\\\.\\）".into());
    }
    let s = raw.replace('/', "\\");
    let b = s.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return Err("仅支持带盘符的完整本地绝对路径（如 C:\\...）".into());
    }
    let drive = (b[0] as char).to_ascii_uppercase();
    let rest = &s[3..];
    if rest.contains(':') {
        return Err("路径包含非法冒号或备用数据流语法".into());
    }
    let mut clean_parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        if part.is_empty() {
            continue;
        }
        if part == "." || part == ".." {
            return Err("路径不允许包含 . 或 .. 跳转段".into());
        }
        if part.ends_with(' ') || part.ends_with('.') {
            return Err(format!("路径段「{}」含尾随空格或点，已保守拒绝", part));
        }
        clean_parts.push(part);
    }
    if clean_parts.is_empty() {
        Ok(format!("{}:\\", drive))
    } else {
        Ok(format!("{}:\\{}", drive, clean_parts.join("\\")))
    }
}

fn decode_with_codepage(codepage: u32, flags: u32, bytes: &[u8]) -> Option<String> {
    let src_len = bytes.len().min(i32::MAX as usize) as i32;
    let needed = unsafe {
        MultiByteToWideChar(codepage, flags, bytes.as_ptr(), src_len, std::ptr::null_mut(), 0)
    };
    if needed <= 0 {
        return None;
    }
    let mut wide = vec![0u16; needed as usize];
    let written = unsafe {
        MultiByteToWideChar(
            codepage,
            flags,
            bytes.as_ptr(),
            src_len,
            wide.as_mut_ptr(),
            needed,
        )
    };
    if written <= 0 {
        return None;
    }
    String::from_utf16(&wide[..written as usize]).ok()
}

/// 解码 Windows 命令行子进程输出：优先严格 UTF-8，其次按系统 ANSI/OEM 代码页与 GBK (CP936) 严格解码，避免 cmd/Python 中文报错乱码
pub(crate) fn decode_windows_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    const CP_ACP: u32 = 0;
    const CP_OEMCP: u32 = 1;
    const CP_GBK: u32 = 936;
    const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;
    for cp in [CP_ACP, CP_OEMCP, CP_GBK] {
        if let Some(s) = decode_with_codepage(cp, MB_ERR_INVALID_CHARS, bytes) {
            return s;
        }
    }
    if let Some(s) = decode_with_codepage(CP_ACP, 0, bytes) {
        return s;
    }
    String::from_utf8_lossy(bytes).to_string()
}

/// 确保路径能无损转成 Rust UTF-8（拒绝含孤立代理对的文件名）
pub fn strict_path_string(p: &Path) -> Option<String> {
    let s = p.to_str()?;
    if s.contains('\u{FFFD}') {
        None
    } else {
        Some(s.to_string())
    }
}

/// 判断盘符是否由 Windows `subst` 虚拟映射（目标以 `\??\` 开头），防止绕过系统盘/白名单/云同步保护
pub fn is_subst_drive_letter(drive: char) -> bool {
    let dev = wide_z(&format!("{}:", drive.to_ascii_uppercase()));
    let mut buf = [0u16; 512];
    let len = unsafe { QueryDosDeviceW(dev.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
    if len == 0 {
        return false;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    let target = String::from_utf16_lossy(&slice[..end]);
    target.starts_with(r"\??\")
}

pub fn is_fixed_drive_letter(drive: char) -> bool {
    if is_subst_drive_letter(drive) {
        return false;
    }
    let root = wide_z(&format!("{}:\\", drive.to_ascii_uppercase()));
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
}

pub fn full_path_norm(p: &Path) -> Option<String> {
    let w = wide_path_z(p);
    let needed = unsafe { GetFullPathNameW(w.as_ptr(), 0, std::ptr::null_mut(), std::ptr::null_mut()) };
    if needed == 0 || needed > 32768 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize + 1];
    let len = unsafe { GetFullPathNameW(w.as_ptr(), buf.len() as u32, buf.as_mut_ptr(), std::ptr::null_mut()) };
    if len == 0 {
        return None;
    }
    let s = String::from_utf16(&buf[..len as usize]).ok()?;
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    Some(stripped.trim_end_matches('\\').to_lowercase())
}

/// 统一生成用于路径去重的规范键
pub fn canonical_key(p: &Path) -> String {
    let raw = std::fs::canonicalize(p)
        .unwrap_or_else(|_| p.to_path_buf())
        .to_string_lossy()
        .to_string();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    stripped.trim_end_matches('\\').to_lowercase()
}

/// 将 Windows 8.3 短路径解析为完整长路径（小写、去尾斜杠），用于防止 `PROGRA~1`/`DOCUME~1` 绕过守卫
pub fn long_path_lower(p: &Path) -> Option<String> {
    let w = wide_path_z(p);
    let needed = unsafe { GetLongPathNameW(w.as_ptr(), std::ptr::null_mut(), 0) };
    if needed == 0 || needed > 32768 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize + 1];
    let len = unsafe { GetLongPathNameW(w.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
    if len == 0 || (len as usize) > buf.len() {
        return None;
    }
    let s = String::from_utf16(&buf[..len as usize]).ok()?;
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    Some(stripped.replace('/', "\\").trim_end_matches('\\').to_lowercase())
}

fn b64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3F) as usize] as char } else { '=' });
    }
    out
}

fn b64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() / 4) * 3);
    let mut quad = [0u8; 4];
    let mut qlen = 0usize;
    let mut pad = 0usize;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if pad > 0 && b != b'=' {
            return Err("密文 Base64 编码损坏".into());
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
                    return Err("密文 Base64 填充无效".into());
                }
                0
            }
            _ => return Err("密文包含非法字符".into()),
        };
        quad[qlen] = val;
        qlen += 1;
        if qlen == 4 {
            let n = ((quad[0] as u32) << 18)
                | ((quad[1] as u32) << 12)
                | ((quad[2] as u32) << 6)
                | (quad[3] as u32);
            out.push(((n >> 16) & 0xFF) as u8);
            if pad < 2 {
                out.push(((n >> 8) & 0xFF) as u8);
            }
            if pad == 0 {
                out.push((n & 0xFF) as u8);
            }
            qlen = 0;
        }
    }
    if qlen != 0 {
        return Err("密文 Base64 长度不完整".into());
    }
    Ok(out)
}

/// 使用 Windows 当前用户级 DPAPI (`CryptProtectData`) 加密字符串，返回 Base64
pub fn dpapi_encrypt_string(plain: &str) -> Result<String, String> {
    if plain.is_empty() {
        return Ok(String::new());
    }
    let mut bytes = plain.as_bytes().to_vec();
    let in_blob = DataBlob {
        cb_data: bytes.len() as u32,
        pb_data: bytes.as_mut_ptr(),
    };
    let mut out_blob = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pb_data.is_null() {
        return Err(format!("系统账户加密失败：{}", std::io::Error::last_os_error()));
    }
    let enc = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec() };
    unsafe {
        LocalFree(out_blob.pb_data as *mut std::ffi::c_void);
    }
    Ok(b64_encode(&enc))
}

/// 使用 Windows 当前用户级 DPAPI (`CryptUnprotectData`) 解密 Base64 密文
pub fn dpapi_decrypt_string(enc_b64: &str) -> Result<String, String> {
    if enc_b64.is_empty() {
        return Ok(String::new());
    }
    let mut bytes = b64_decode(enc_b64)?;
    let in_blob = DataBlob {
        cb_data: bytes.len() as u32,
        pb_data: bytes.as_mut_ptr(),
    };
    let mut out_blob = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pb_data.is_null() {
        return Err(format!("系统账户解密失败：{}", std::io::Error::last_os_error()));
    }
    let plain_bytes =
        unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec() };
    unsafe {
        LocalFree(out_blob.pb_data as *mut std::ffi::c_void);
    }
    String::from_utf8(plain_bytes).map_err(|_| "解密后的密钥不是合法 UTF-8".into())
}

pub fn is_cloud_attr(attrs: u32) -> bool {
    (attrs
        & (FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_UNPINNED
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS))
        != 0
}

pub fn is_reparse_point(p: &Path) -> bool {
    std::fs::symlink_metadata(p)
        .map(|md| (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
        .unwrap_or(true) // fail-closed：元数据不可读视为不可信
}

/// 优先读取 WalkDir 在 Windows FindNextFile 阶段缓存的文件属性，零额外系统调用判断重解析点（失败时 fail-closed 回退）
pub fn entry_is_reparse(e: &walkdir::DirEntry) -> bool {
    if e.path_is_symlink() {
        return true;
    }
    if let Ok(md) = e.metadata() {
        (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    } else {
        is_reparse_point(e.path())
    }
}

/// 判断路径自身或其任意已存在祖先目录是否为重解析点（fail-closed）
pub fn has_reparse_ancestor_or_self(path: &Path) -> bool {
    let Some(s) = strict_path_string(path) else {
        return true;
    };
    let Ok(clean) = validate_local_abs_path(&s) else {
        return true;
    };
    let mut cur = PathBuf::from(&clean[..3]);
    let rest = &clean[3..];
    if rest.is_empty() {
        return false;
    }
    for part in rest.split('\\').filter(|x| !x.is_empty()) {
        cur.push(part);
        match std::fs::symlink_metadata(&cur) {
            Ok(md) => {
                if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                    return true;
                }
            }
            Err(_) => return true,
        }
    }
    false
}

/// 对尚未创建终点的路径，检查其所有已存在祖先是否包含重解析点（fail-closed）
#[allow(dead_code)]
pub fn has_reparse_existing_ancestor(path: &Path) -> bool {
    let Some(s) = strict_path_string(path) else {
        return true;
    };
    let Ok(clean) = validate_local_abs_path(&s) else {
        return true;
    };
    let mut cur = PathBuf::from(&clean[..3]);
    for part in clean[3..].split('\\').filter(|x| !x.is_empty()) {
        cur.push(part);
        match std::fs::symlink_metadata(&cur) {
            Ok(md) => {
                if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                    return true;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) => return true,
        }
    }
    false
}

/// 直接从已打开的 Windows 文件/目录句柄读取唯一卷序列号与文件索引（零 TOCTOU 重开）
pub fn object_identity_from_handle(handle: *mut std::ffi::c_void) -> Option<FileIdentity> {
    let mut info = ByHandleFileInformation::default();
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) };
    if ok == 0 {
        return None;
    }
    Some(FileIdentity {
        volume_serial: info.volume_serial_number,
        file_index: ((info.file_index_high as u64) << 32) | (info.file_index_low as u64),
        n_links: info.number_of_links,
        size: ((info.file_size_high as u64) << 32) | (info.file_size_low as u64),
        mtime_low: info.last_write_time.low,
        mtime_high: info.last_write_time.high,
        attributes: info.file_attributes,
    })
}

/// 打开对象自身（不跟随重解析点）并读取 Windows 唯一卷序列号与文件索引
pub fn object_identity(path: &Path) -> Option<FileIdentity> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .access_mode(0) // 仅查询属性/身份，不抢占读写共享
        .share_mode(0x1 | 0x2 | 0x4)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    object_identity_from_handle(file.as_raw_handle())
}

/// 预编译 OneDrive / 云同步根目录匹配器：单次读取环境变量与规范路径，避免遍历每个文件重复触发 GetFullPathNameW
#[derive(Clone, Debug, Default)]
pub struct SyncRootMatcher {
    prefixes: Vec<String>,
}

impl SyncRootMatcher {
    pub fn current() -> Self {
        let mut prefixes = Vec::new();
        for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
            if let Ok(v) = std::env::var(var) {
                let low = v.trim().trim_end_matches('\\').replace('/', "\\").to_lowercase();
                if !low.is_empty() && !prefixes.contains(&low) {
                    prefixes.push(low.clone());
                }
                if !low.is_empty() {
                    let vp = Path::new(v.trim());
                    if let Some(lp) = long_path_lower(vp) {
                        if !lp.is_empty() && !prefixes.contains(&lp) {
                            prefixes.push(lp);
                        }
                    }
                }
            }
        }
        Self { prefixes }
    }

    #[allow(dead_code)]
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.prefixes.is_empty()
    }

    /// 快速路径前缀匹配（适用于已规范化且无重解析祖先的遍历子树，零系统调用）
    pub fn matches_fast(&self, path: &Path) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        let norm = path
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        self.prefixes.iter().any(|root| path_has_component_prefix(&norm, root))
    }

    pub fn matches_clean_fast(&self, clean: &str) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        let norm = clean.trim_end_matches('\\').to_lowercase();
        if self.prefixes.iter().any(|root| path_has_component_prefix(&norm, root)) {
            return true;
        }
        if norm.contains('~') {
            if let Some(lp) = long_path_lower(Path::new(clean)) {
                return self.prefixes.iter().any(|root| path_has_component_prefix(&lp, root));
            }
        }
        false
    }

    pub fn matches_strict(&self, path: &Path) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        if self.matches_fast(path) {
            return true;
        }
        let Some(p) = full_path_norm(path) else {
            return true;
        };
        if self.prefixes.iter().any(|root| path_has_component_prefix(&p, root)) {
            return true;
        }
        if path.exists() {
            let canon = canonical_key(path);
            if !canon.is_empty() && self.prefixes.iter().any(|root| path_has_component_prefix(&canon, root)) {
                return true;
            }
        }
        false
    }
}

/// 判断是否位于 OneDrive / 常见云同步根目录下
pub fn is_in_sync_root(path: &Path) -> bool {
    SyncRootMatcher::current().matches_strict(path)
}

/// 规范化语言设置值（仅允许 auto / zh-CN / en-US）
pub fn normalize_language(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "en" | "en-us" | "en_us" | "english" => "en-US".into(),
        "zh" | "zh-cn" | "zh_cn" | "zh-hans" | "chinese" => "zh-CN".into(),
        _ => "auto".into(),
    }
}

/// 根据设置与当前 Windows 系统 UI 语言判断界面是否应显示英文（主语言非中文即走英文）
pub fn is_english_ui(lang: &str) -> bool {
    match normalize_language(lang).as_str() {
        "en-US" => true,
        "zh-CN" => false,
        _ => {
            let lang_id = unsafe { GetUserDefaultUILanguage() };
            (lang_id & 0x03FF) != 0x04
        }
    }
}

/// 按路径组件边界判断 `path` 是否等于或位于 `prefix` 之下（双方须为已小写反斜杠无尾斜杠路径）
pub fn path_has_component_prefix(path: &str, prefix: &str) -> bool {
    if prefix.is_empty() {
        return false;
    }
    if path == prefix {
        return true;
    }
    path.starts_with(prefix) && path.as_bytes().get(prefix.len()) == Some(&b'\\')
}

/// 同卷原子无覆盖改名（不传 MOVEFILE_REPLACE_EXISTING，目标已存在时由内核拒绝）
pub fn rename_no_replace(from: &Path, to: &Path) -> Result<(), String> {
    let wf = wide_path_z(from);
    let wt = wide_path_z(to);
    let ok = unsafe { MoveFileExW(wf.as_ptr(), wt.as_ptr(), 0) };
    if ok == 0 {
        Err(format!("原子改名失败：{}", std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}

/// 原子持久化写入配置文件/台账（独占临时文件 + flush/sync + write-through 替换，防止截断丢失白名单）
pub fn atomic_write_bytes(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "目标缺少父目录".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    if has_reparse_ancestor_or_self(parent) {
        return Err("配置父目录包含快捷链接或目录映射，拒绝写入".into());
    }
    let tmp_name = format!(
        ".{}.tmp-{}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("data"),
        random_token_hex()
    );
    let tmp = parent.join(tmp_name);
    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("创建临时文件失败：{e}"))?;
        if let Err(e) = f.write_all(data).and_then(|_| f.sync_all()) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("写入临时文件失败：{e}"));
        }
    }
    let wf = wide_path_z(&tmp);
    let wt = wide_path_z(path);
    let ok = unsafe {
        MoveFileExW(
            wf.as_ptr(),
            wt.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        let err = std::io::Error::last_os_error();
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("原子替换文件失败：{err}"));
    }
    Ok(())
}

/// 获取私有进程交互目录 `%LOCALAPPDATA%\cleaner\run`（比公共 `%TEMP%` 隔离度更高）
pub fn private_run_dir() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir().ok_or_else(|| "无法定位 LOCALAPPDATA 目录".to_string())?;
    let dir = base.join("cleaner").join("run");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建私有运行目录失败：{e}"))?;
    if has_reparse_ancestor_or_self(&dir) {
        return Err("私有运行目录包含快捷链接或目录映射，已中止提权".into());
    }
    Ok(dir)
}

/// 安全的非跟随递归删除目录：
/// 先核验根节点非重解析点（若为联接仅移除联接壳本身），再委托 Rust 1.77+ Windows 标准库
/// `std::fs::remove_dir_all`（内部基于句柄相对打开 + FILE_OPEN_REPARSE_POINT，不按字符串路径重开子目录，防重解析点替换竞态）
pub fn safe_remove_dir_no_follow(dir: &Path) -> Result<(), String> {
    let md = match std::fs::symlink_metadata(dir) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("读取目录元数据失败：{e}")),
    };
    if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return remove_reparse_dir_only(dir);
    }
    if !md.file_type().is_dir() {
        return Err("目标不是目录".into());
    }
    std::fs::remove_dir_all(dir).map_err(|e| format!("安全移除目录失败（如含只读或受占文件请在资源管理器中手动核对移除）：{e}"))
}

/// 单步原子移除 NTFS 目录联接壳本身（使用 Win32 RemoveDirectoryW，绝不触碰目标目录内容，无剥标签中间态）
pub fn remove_reparse_dir_only(link: &Path) -> Result<(), String> {
    let w = wide_path_z(link);
    let ok = unsafe { RemoveDirectoryW(w.as_ptr()) };
    if ok != 0 {
        return Ok(());
    }
    let err = std::io::Error::last_os_error();
    if err.kind() == std::io::ErrorKind::NotFound {
        Ok(())
    } else {
        Err(format!("移除目录联接失败：{err}"))
    }
}

pub fn rel_time(t: Option<SystemTime>) -> String {
    let Some(t) = t else { return "—".into() };
    let Ok(d) = SystemTime::now().duration_since(t) else {
        return "—".into();
    };
    let days = d.as_secs() / 86400;
    if days == 0 {
        "今天".into()
    } else if days < 30 {
        format!("{} 天前", days)
    } else if days < 365 {
        format!("{} 个月前", days / 30)
    } else {
        format!("{} 年前", days / 365)
    }
}

/// 展开 %VAR% 环境变量，若存在未展开环境变量则返回 None
pub fn expand_env_strict(s: &str) -> Option<String> {
    let out = expand_env(s);
    if out.contains('%') {
        None
    } else {
        Some(out)
    }
}

/// 展开 %VAR% 环境变量，并支持路径段里的 `*` 通配（只匹配非重解析目录，且拒绝 `..` 与未展开变量）
pub fn expand(pattern: &str) -> Vec<PathBuf> {
    let Some(raw) = expand_env_strict(pattern) else {
        return vec![];
    };
    if raw.starts_with(r"\\") || raw.starts_with("//") || raw.contains('\0') {
        return vec![];
    }
    let s = raw.replace('/', "\\");
    let parts: Vec<&str> = s.split('\\').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || !parts[0].ends_with(':') || parts[0].len() != 2 {
        return vec![];
    }
    if parts.iter().any(|&p| p == "." || p == ".." || p.ends_with(' ') || p.ends_with('.')) {
        return vec![];
    }
    let mut cur: Vec<PathBuf> = vec![PathBuf::from(format!("{}\\", parts[0].to_uppercase()))];
    for part in &parts[1..] {
        let mut next = Vec::new();
        for base in &cur {
            if *part == "*" || part.contains('*') {
                if next.len() >= 128 {
                    break;
                }
                let pat_low = part.to_ascii_lowercase();
                let (pref, suff) = match pat_low.split_once('*') {
                    Some((p, s)) if !s.contains('*') => (p, s),
                    _ => ("", ""),
                };
                let match_all = *part == "*";
                if let Ok(rd) = std::fs::read_dir(base) {
                    for e in rd.flatten() {
                        let ep = e.path();
                        if !is_reparse_point(&ep) && ep.is_dir() {
                            if !match_all {
                                let nm = e.file_name().to_string_lossy().to_ascii_lowercase();
                                if nm.len() < pref.len() + suff.len()
                                    || !nm.starts_with(pref)
                                    || !nm.ends_with(suff)
                                {
                                    continue;
                                }
                            }
                            next.push(ep);
                            if next.len() >= 128 {
                                break;
                            }
                        }
                    }
                }
            } else {
                let p = base.join(part);
                if p.exists() && !is_reparse_point(&p) {
                    next.push(p);
                }
            }
        }
        cur = next;
        if cur.is_empty() {
            break;
        }
    }
    cur.into_iter()
        .filter(|p| !has_reparse_ancestor_or_self(p))
        .collect()
}

pub fn expand_env(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end) = chars[i + 1..].iter().position(|c| *c == '%') {
                let name: String = chars[i + 1..i + 1 + end].iter().collect();
                if !name.is_empty() {
                    if let Ok(v) = std::env::var(&name) {
                        out.push_str(&v);
                        i = i + end + 2;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

#[derive(Clone, Debug)]
pub enum Filter {
    All,
    OlderThan(u64),
    OlderThanHours(u64),
    NameContains(String),
    OlderAndContains(u64, String),
}

impl Filter {
    fn matches(&self, entry: &walkdir::DirEntry, md: &std::fs::Metadata, now: SystemTime) -> bool {
        let check_age_secs = |min_secs: u64| {
            let Ok(mtime) = md.modified() else {
                return false; // fail-closed：读不到修改时间则不匹配旧文件清理
            };
            let age = now.duration_since(mtime).map(|d| d.as_secs()).unwrap_or(0);
            age >= min_secs
        };
        let check_name = |needle: &str| {
            entry
                .file_name()
                .to_string_lossy()
                .to_lowercase()
                .contains(needle)
        };
        match self {
            Filter::All => true,
            Filter::OlderThan(days) => check_age_secs(days.saturating_mul(86400)),
            Filter::OlderThanHours(hours) => check_age_secs(hours.saturating_mul(3600)),
            Filter::NameContains(s) => check_name(s),
            Filter::OlderAndContains(days, s) => {
                check_age_secs(days.saturating_mul(86400)) && check_name(s)
            }
        }
    }
}

#[derive(Default, Clone, Copy)]
pub struct DirStat {
    pub bytes: u64,
    pub files: u64,
    pub last: Option<SystemTime>,
}

impl DirStat {
    pub fn merge(&mut self, o: DirStat) {
        self.bytes = self.bytes.saturating_add(o.bytes);
        self.files = self.files.saturating_add(o.files);
        self.last = match (self.last, o.last) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, b) => b,
        };
    }
}

/// 预编译白名单匹配器：一次规范化所有白名单前缀，避免扫盘时对每个文件重复触发 `canonicalize` 内核风暴
#[derive(Clone, Debug, Default)]
pub struct WhitelistMatcher {
    prefixes: Vec<String>,
}

impl WhitelistMatcher {
    pub fn compile(whitelist: &[String]) -> Self {
        let mut prefixes: Vec<String> = Vec::new();
        for w in whitelist {
            let wt_raw = w.trim();
            if wt_raw.is_empty() {
                continue;
            }
            let expanded = expand_env(wt_raw);
            let wt = expanded.trim();
            if wt.is_empty() {
                continue;
            }
            let wp = Path::new(wt);
            let w_norm = full_path_norm(wp)
                .unwrap_or_else(|| wt.to_lowercase().replace('/', "\\").trim_end_matches('\\').to_string());
            if !w_norm.is_empty() && !prefixes.contains(&w_norm) {
                prefixes.push(w_norm);
            }
            if let Some(lp) = long_path_lower(wp) {
                if !lp.is_empty() && !prefixes.contains(&lp) {
                    prefixes.push(lp);
                }
            }
            if wp.exists() {
                let w_canon = canonical_key(wp);
                if !w_canon.is_empty() && !prefixes.contains(&w_canon) {
                    prefixes.push(w_canon);
                }
            }
        }
        Self { prefixes }
    }

    /// 快速路径前缀匹配（适用于已校验无重解析祖先的遍历子树，零额外内核句柄开销）
    pub fn matches_fast(&self, path: &Path) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        let norm = path
            .to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase();
        self.prefixes.iter().any(|w| path_has_component_prefix(&norm, w))
    }

    pub fn matches_clean_fast(&self, clean: &str) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        let norm = clean.trim_end_matches('\\').to_lowercase();
        if self.prefixes.iter().any(|w| path_has_component_prefix(&norm, w)) {
            return true;
        }
        if norm.contains('~') {
            if let Some(lp) = long_path_lower(Path::new(clean)) {
                return self.prefixes.iter().any(|w| path_has_component_prefix(&lp, w));
            }
        }
        false
    }

    /// 完整匹配（含 `full_path_norm` 与 `canonical_key`，用于单路径校验与删除前确认）
    pub fn matches_strict(&self, path: &Path) -> bool {
        if self.prefixes.is_empty() {
            return false;
        }
        if self.matches_fast(path) {
            return true;
        }
        let p_norm = full_path_norm(path).unwrap_or_default();
        if !p_norm.is_empty() && self.prefixes.iter().any(|w| path_has_component_prefix(&p_norm, w)) {
            return true;
        }
        let p_canon = canonical_key(path);
        self.prefixes.iter().any(|w| path_has_component_prefix(&p_canon, w))
    }
}

/// 白名单：命中则永不扫描或修改（同时核对规范路径与 canonicalize 真实路径，按路径边界匹配）
pub fn is_whitelisted(path: &Path, whitelist: &[String]) -> bool {
    if whitelist.is_empty() {
        return false;
    }
    WhitelistMatcher::compile(whitelist).matches_strict(path)
}

pub fn dir_stats_with_matcher(
    path: &Path,
    filter: &Filter,
    max_depth: usize,
    matcher: &WhitelistMatcher,
) -> DirStat {
    let mut st = DirStat::default();
    let sync = SyncRootMatcher::current();
    if has_reparse_ancestor_or_self(path) || sync.matches_strict(path) || matcher.matches_strict(path) {
        return st;
    }
    let now = SystemTime::now();
    let walker = WalkDir::new(path)
        .max_depth(max_depth)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            let ep = e.path();
            !entry_is_reparse(e) && !matcher.matches_fast(ep) && !sync.matches_fast(ep)
        });
    for entry in walker.filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() || entry.path_is_symlink() {
            continue;
        }
        let ep = entry.path();
        if strict_path_string(ep).is_none() {
            continue;
        }
        let Ok(md) = entry.metadata() else {
            continue;
        };
        if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(md.file_attributes()) {
            continue;
        }
        if !filter.matches(&entry, &md, now) {
            continue;
        }
        st.bytes = st.bytes.saturating_add(md.len());
        st.files = st.files.saturating_add(1);
        if let Ok(m) = md.modified() {
            st.last = Some(match st.last {
                Some(p) if p > m => p,
                _ => m,
            });
        }
    }
    st
}

/// 精确统计目录总字节数与文件数（拒绝重解析根及子重解析点）
pub fn exact_dir_size(path: &Path) -> (u64, u64) {
    if has_reparse_ancestor_or_self(path) {
        return (0, 0);
    }
    let mut bytes = 0u64;
    let mut files = 0u64;
    let walker = WalkDir::new(path)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| !is_reparse_point(e.path()));
    for entry in walker.filter_map(|e| e.ok()) {
        if entry.file_type().is_file() && !entry.path_is_symlink() {
            if let Ok(md) = std::fs::symlink_metadata(entry.path()) {
                if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
                    bytes = bytes.saturating_add(md.len());
                    files = files.saturating_add(1);
                }
            }
        }
    }
    (bytes, files)
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() {
        return haystack.to_string();
    }
    let low_h = haystack.to_lowercase();
    let low_n = needle.to_lowercase();
    if low_h.len() != haystack.len() || low_n.len() != needle.len() {
        return haystack.replace(needle, replacement);
    }
    let mut out = String::with_capacity(haystack.len());
    let mut start = 0;
    while let Some(pos) = low_h[start..].find(&low_n) {
        out.push_str(&haystack[start..start + pos]);
        out.push_str(replacement);
        start += pos + low_n.len();
    }
    out.push_str(&haystack[start..]);
    out
}

fn replace_path_segment_ci(haystack: &str, seg: &str, replacement: &str) -> String {
    if seg.is_empty() {
        return haystack.to_string();
    }
    let low_h = haystack.to_lowercase();
    let low_s = seg.to_lowercase();
    if low_h.len() != haystack.len() || low_s.len() != seg.len() {
        return haystack.to_string();
    }
    let bytes = haystack.as_bytes();
    let mut out = String::with_capacity(haystack.len());
    let mut start = 0usize;
    while let Some(rel) = low_h[start..].find(&low_s) {
        let pos = start + rel;
        let end = pos + low_s.len();
        if !haystack.is_char_boundary(pos) || !haystack.is_char_boundary(end) {
            let step = haystack[start..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&haystack[start..start + step]);
            start += step;
            continue;
        }
        let left_sep = pos > 0 && matches!(bytes[pos - 1], b'\\' | b'/');
        let right_ok = end == bytes.len()
            || matches!(
                bytes[end],
                b'\\' | b'/' | b'"' | b'\'' | b' ' | b'\t' | b'\r' | b'\n' | b',' | b')' | b']'
            );
        if left_sep && right_ok {
            out.push_str(&haystack[start..pos]);
            out.push_str(replacement);
            start = end;
        } else {
            let step = haystack[pos..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&haystack[start..pos + step]);
            start = pos + step;
        }
    }
    out.push_str(&haystack[start..]);
    out
}

/// 大小写不敏感路径脱敏（替换 USERPROFILE 根目录，并仅按路径组件边界替换用户名，绝不破坏短用户名对应的 JSON 语法或英文单词）
pub fn redact(s: &str) -> String {
    let mut out = s.to_string();
    if let Ok(up) = std::env::var("USERPROFILE") {
        if up.len() > 3 {
            out = replace_case_insensitive(&out, &up, r"<用户目录>");
        }
    }
    for key in ["USERNAME", "USER"] {
        if let Ok(v) = std::env::var(key) {
            if v.len() > 1 {
                out = replace_path_segment_ci(&out, &v, "<用户>");
            }
        }
    }
    out
}

/// 仅对 JSON 对象/数组中的字符串值做路径脱敏，绝不触碰 JSON 键名与布尔/数字字面量
pub fn redact_json_value(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::String(s) => {
            *s = redact(s);
        }
        serde_json::Value::Array(arr) => {
            for item in arr {
                redact_json_value(item);
            }
        }
        serde_json::Value::Object(map) => {
            for (_, val) in map.iter_mut() {
                redact_json_value(val);
            }
        }
        _ => {}
    }
}

/// 收集符合过滤条件的普通非重解析、非云端占位文件（复用预编译 WhitelistMatcher + SyncRootMatcher，零冗余内核调用）
pub fn walk_files_with_matcher(
    path: &Path,
    filter: &Filter,
    max_depth: usize,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
    limit: Option<usize>,
    extra_skip: Option<&dyn Fn(&Path) -> bool>,
    out: &mut Vec<(PathBuf, u64)>,
) {
    if has_reparse_ancestor_or_self(path) || sync.matches_strict(path) || matcher.matches_strict(path) {
        return;
    }
    if let Some(skip) = extra_skip {
        if skip(path) {
            return;
        }
    }
    let now = SystemTime::now();
    let walker = WalkDir::new(path)
        .max_depth(max_depth)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            let ep = e.path();
            if entry_is_reparse(e) || matcher.matches_fast(ep) || sync.matches_fast(ep) {
                return false;
            }
            if let Some(skip) = extra_skip {
                if skip(ep) {
                    return false;
                }
            }
            true
        });
    for entry in walker.filter_map(|e| e.ok()) {
        if let Some(max_n) = limit {
            if out.len() >= max_n {
                break;
            }
        }
        if !entry.file_type().is_file() || entry.path_is_symlink() {
            continue;
        }
        let ep = entry.path();
        if strict_path_string(ep).is_none() {
            continue;
        }
        let Ok(md) = entry.metadata() else {
            continue;
        };
        if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(md.file_attributes()) {
            continue;
        }
        if !filter.matches(&entry, &md, now) {
            continue;
        }
        out.push((ep.to_path_buf(), md.len()));
    }
}

/// 仅统计目录内符合过滤条件的文件数与总字节数（带时间预算与条数上限，零 PathBuf 堆分配，专用于 AI 提案快速测算）
pub fn count_files_with_matcher_budget(
    path: &Path,
    max_depth: usize,
    matcher: &WhitelistMatcher,
    sync: &SyncRootMatcher,
    max_files: u64,
    budget: std::time::Duration,
    extra_skip: Option<&dyn Fn(&Path) -> bool>,
) -> (u64, u64) {
    if has_reparse_ancestor_or_self(path) || sync.matches_strict(path) || matcher.matches_strict(path) {
        return (0, 0);
    }
    if let Some(skip) = extra_skip {
        if skip(path) {
            return (0, 0);
        }
    }
    let start = std::time::Instant::now();
    let mut files = 0u64;
    let mut bytes = 0u64;
    let mut seen = 0u64;
    let walker = WalkDir::new(path)
        .max_depth(max_depth)
        .follow_links(false)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| {
            let ep = e.path();
            if entry_is_reparse(e) || matcher.matches_fast(ep) || sync.matches_fast(ep) {
                return false;
            }
            if let Some(skip) = extra_skip {
                if skip(ep) {
                    return false;
                }
            }
            true
        });
    for entry in walker.filter_map(|e| e.ok()) {
        seen += 1;
        if files >= max_files || ((seen & 255) == 0 && start.elapsed() > budget) {
            break;
        }
        if !entry.file_type().is_file() || entry.path_is_symlink() {
            continue;
        }
        if strict_path_string(entry.path()).is_none() {
            continue;
        }
        let Ok(md) = entry.metadata() else {
            continue;
        };
        if (md.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || is_cloud_attr(md.file_attributes()) {
            continue;
        }
        files = files.saturating_add(1);
        bytes = bytes.saturating_add(md.len());
    }
    (files, bytes)
}

/// 收集符合过滤条件的普通非重解析、非云端占位文件（支持上限与额外跳过回调）
#[allow(dead_code)]
pub fn walk_files_capped(
    path: &Path,
    filter: &Filter,
    max_depth: usize,
    whitelist: &[String],
    limit: Option<usize>,
    extra_skip: Option<&dyn Fn(&Path) -> bool>,
    out: &mut Vec<(PathBuf, u64)>,
) {
    let matcher = WhitelistMatcher::compile(whitelist);
    let sync = SyncRootMatcher::current();
    walk_files_with_matcher(path, filter, max_depth, &matcher, &sync, limit, extra_skip, out);
}

/// 仅允许本地回环地址使用明文 HTTP；远程端点强制 HTTPS（严格解析 authority，校验端口与路径安全，阻断云元数据链路本地地址）
pub fn validate_endpoint_url(url: &str) -> Result<(), String> {
    let raw = url.trim();
    if raw.is_empty()
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || raw.contains('?')
        || raw.contains('#')
    {
        return Err("端点地址为空、包含非法字符，或带有不允许的查询/锚点参数".into());
    }
    let lower = raw.to_ascii_lowercase();
    let (is_http, rest) = if let Some(r) = lower.strip_prefix("https://") {
        (false, r)
    } else if let Some(r) = lower.strip_prefix("http://") {
        (true, r)
    } else {
        return Err("端点地址必须以 https:// 或本机 http:// 开头".into());
    };
    let authority_end = rest.find(&['/', '?', '#'][..]).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let path_part = &rest[authority_end..];
    if path_part.split('/').any(|seg| seg == "..") {
        return Err("端点路径包含不允许的 .. 跳转段".into());
    }
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return Err("安全限制：端点地址缺少主机名或包含不允许的凭据/转义字符".into());
    }
    let check_port = |p: &str| -> Result<(), String> {
        let port: u16 = p.parse().map_err(|_| "端点端口不合法（需为 1–65535）".to_string())?;
        if port == 0 {
            return Err("端点端口不能为 0".into());
        }
        Ok(())
    };
    let host = if let Some(after_lb) = authority.strip_prefix('[') {
        let Some(rb) = after_lb.find(']') else {
            return Err("IPv6 端点主机格式不合法".into());
        };
        let port_part = &after_lb[rb + 1..];
        if !port_part.is_empty() {
            let Some(p) = port_part.strip_prefix(':') else {
                return Err("IPv6 端点端口格式不合法".into());
            };
            check_port(p)?;
        }
        format!("[{}]", &after_lb[..rb])
    } else if let Some((h, p)) = authority.split_once(':') {
        if h.is_empty() {
            return Err("端点主机名不能为空".into());
        }
        check_port(p)?;
        h.to_string()
    } else {
        authority.to_string()
    };
    // 阻断链路本地 / 云元数据地址（169.254.0.0/16 与 fe80::/10）
    if host.starts_with("169.254.") || host.starts_with("[fe80:") {
        return Err("安全限制：禁止访问链路本地或云元数据地址".into());
    }
    if !is_http {
        return Ok(());
    }
    if matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
        return Ok(());
    }
    Err("安全限制：非本机地址必须使用 https:// 加密连接，避免凭据与路径摘要明文传输".into())
}

fn check_protected_norm(p: &str, deny_descendants_of_user_libs: bool) -> bool {
    let parts: Vec<&str> = p.split('\\').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return true;
    }
    let sys_drv = std::env::var("SystemDrive")
        .ok()
        .filter(|s| s.len() == 2 && s.as_bytes()[1] == b':')
        .unwrap_or_else(|| "C:".into())
        .to_lowercase();
    let is_sys_drive = parts[0] == "c:" || parts[0] == sys_drv;
    // 系统盘拦截顶级根目录与用户家目录本身；非系统盘允许 2 级及以上具体文件或目录（如 D:\old.iso、D:\TempCache）
    if is_sys_drive {
        if parts.len() == 2
            && matches!(
                parts[1],
                "windows" | "users" | "program files" | "program files (x86)" | "programdata"
            )
        {
            return true;
        }
        if parts.len() == 3 && parts[1] == "users" {
            return true;
        }
    }
    const DENY_EXACT: &[&str] = &[
        "\\desktop",
        "\\documents",
        "\\downloads",
        "\\pictures",
        "\\videos",
        "\\music",
        "\\onedrive",
        "\\appdata",
        "\\appdata\\local",
        "\\appdata\\roaming",
        "\\appdata\\locallow",
        "\\program files",
        "\\program files (x86)",
        "\\programdata",
        "\\windows",
        "\\users",
        "\\contacts",
        "\\favorites",
        "\\saved games",
        "\\.codex",
        "\\.claude",
        "\\.workbuddy",
        "\\.workbuddy-ai",
        "\\.gemini",
        "\\.opencode",
        "\\.cc-switch",
        "\\.config\\magpie",
        "\\.config\\opencode",
    ];
    if DENY_EXACT.iter().any(|t| p.ends_with(t)) {
        return true;
    }
    // 始终保护 Windows DPAPI 密钥库、系统证书、凭据保险箱、SSH/云密钥与 Cleara 自身配置目录
    const PROTECTED_USER_SUBS: &[&str] = &[
        "appdata\\roaming\\microsoft\\protect",
        "appdata\\roaming\\microsoft\\crypto",
        "appdata\\roaming\\microsoft\\credentials",
        "appdata\\roaming\\microsoft\\systemcertificates",
        "appdata\\local\\microsoft\\credentials",
        "appdata\\local\\microsoft\\vault",
        "appdata\\roaming\\cleaner",
        "appdata\\local\\cleaner",
        "appdata\\roaming\\cleara",
        "appdata\\local\\cleara",
        "appdata\\roaming\\io.github.privatevoidyou.cleara",
        "appdata\\local\\io.github.privatevoidyou.cleara",
        ".ssh",
        ".gnupg",
        ".aws",
        ".kube",
        ".azure",
        ".gcloud",
    ];
    let check_user_rel = |user_rel: &str| -> bool {
        PROTECTED_USER_SUBS
            .iter()
            .any(|sub| path_has_component_prefix(user_rel, sub))
    };
    if parts.len() >= 4 && parts[1] == "users" {
        let user_rel = parts[3..].join("\\");
        if check_user_rel(&user_rel) {
            return true;
        }
    }
    if let Ok(up) = std::env::var("USERPROFILE") {
        let up_norm = up.trim().trim_end_matches('\\').replace('/', "\\").to_lowercase();
        if !up_norm.is_empty() && path_has_component_prefix(&p, &up_norm) {
            let suffix = p[up_norm.len()..].trim_start_matches('\\');
            if !suffix.is_empty() && check_user_rel(suffix) {
                return true;
            }
        }
    }
    if deny_descendants_of_user_libs {
        const PERSONAL_SUBS: &[&str] = &[
            "desktop",
            "documents",
            "downloads",
            "pictures",
            "videos",
            "music",
            "onedrive",
        ];
        let user_base = std::env::var("USERPROFILE")
            .unwrap_or_else(|_| r"C:\Users".into())
            .trim_end_matches('\\')
            .to_lowercase();
        if path_has_component_prefix(p, &user_base) {
            for sub in PERSONAL_SUBS {
                let full = format!("{}\\{}", user_base, sub);
                if path_has_component_prefix(p, &full) {
                    return true;
                }
            }
        }
        if parts.len() >= 4 && parts[1] == "users" && PERSONAL_SUBS.contains(&parts[3]) {
            return true;
        }
    }
    false
}

/// 校验路径是否在受保护的个人库、凭据库或系统根目录下（同时核对原始路径与 8.3 展开后的长路径）
pub fn is_protected_root_or_library(raw_clean: &str, deny_descendants_of_user_libs: bool) -> bool {
    let p = raw_clean.trim_end_matches('\\').replace('/', "\\").to_lowercase();
    if check_protected_norm(&p, deny_descendants_of_user_libs) {
        return true;
    }
    let path_obj = Path::new(raw_clean);
    if let Some(lp) = long_path_lower(path_obj) {
        if lp != p && check_protected_norm(&lp, deny_descendants_of_user_libs) {
            return true;
        }
    }
    false
}

/// 高速受保护路径校验：仅当路径包含 8.3 短名特征 `~` 时才调用 `GetLongPathNameW`，用于已核验根节点下的子文件遍历
pub fn is_protected_root_or_library_fast(raw_clean: &str, deny_descendants_of_user_libs: bool) -> bool {
    let p = raw_clean.trim_end_matches('\\').replace('/', "\\").to_lowercase();
    if check_protected_norm(&p, deny_descendants_of_user_libs) {
        return true;
    }
    if p.contains('~') {
        if let Some(lp) = long_path_lower(Path::new(raw_clean)) {
            if lp != p && check_protected_norm(&lp, deny_descendants_of_user_libs) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_url_rejects_userinfo_and_non_loopback_http() {
        assert!(validate_endpoint_url("http://127.0.0.1:8080/v1").is_ok());
        assert!(validate_endpoint_url("http://localhost:11434/v1").is_ok());
        assert!(validate_endpoint_url("http://[::1]:8080/v1").is_ok());
        assert!(validate_endpoint_url("https://api.openai.com/v1").is_ok());
        assert!(validate_endpoint_url("http://localhost@evil.com/v1").is_err());
        assert!(validate_endpoint_url("http://127.0.0.1:8080@evil.com/v1").is_err());
        assert!(validate_endpoint_url("http://localhost.evil.com/v1").is_err());
        assert!(validate_endpoint_url("http://192.168.1.2/v1").is_err());
        assert!(validate_endpoint_url("https://169.254.169.254/latest").is_err());
        assert!(validate_endpoint_url("https://api.example.com:99999/v1").is_err());
        assert!(validate_endpoint_url("https://api.example.com/v1/../admin").is_err());
        assert!(validate_endpoint_url("https://user:pass@api.example.com/v1").is_err());
        assert!(validate_endpoint_url("https://api.example.com/v1?foo=bar").is_err());
        assert!(validate_endpoint_url("https://api.example.com/v1#frag").is_err());
    }

    #[test]
    fn dpapi_encrypt_decrypt_roundtrip() {
        let secret = "sk-test-cleara-dpapi-123456";
        let enc = dpapi_encrypt_string(secret).unwrap();
        assert!(!enc.is_empty());
        assert_ne!(enc, secret);
        let dec = dpapi_decrypt_string(&enc).unwrap();
        assert_eq!(dec, secret);
    }

    #[test]
    fn protects_dpapi_credentials_and_cleara_config() {
        assert!(is_protected_root_or_library(r"C:\Users\Alice\AppData\Roaming\Microsoft\Protect\S-1-5-21", true));
        assert!(is_protected_root_or_library(r"C:\Users\Alice\AppData\Roaming\Microsoft\Crypto\RSA", true));
        assert!(is_protected_root_or_library(r"C:\Users\Alice\AppData\Roaming\cleaner\settings.json", true));
        assert!(is_protected_root_or_library(r"C:\Users\Alice\.kube\config", true));
    }

    #[test]
    fn redact_segment_does_not_corrupt_json_keywords() {
        let out = replace_path_segment_ci(r#"{"id":"tr","ok":true,"path":"C:\Users\tr\AppData"}"#, "tr", "<用户>");
        assert!(out.contains(r#""ok":true"#));
        assert!(out.contains(r#""id":"tr""#));
        assert!(out.contains(r"C:\Users\<用户>\AppData"));
    }

    #[test]
    fn expand_supports_prefix_and_suffix_segment_globs() {
        let base = std::env::temp_dir().join(format!("cleara_glob_{}", random_token_hex()));
        std::fs::create_dir_all(base.join("qbcore109").join("cache")).unwrap();
        std::fs::create_dir_all(base.join("qbcore110").join("cache")).unwrap();
        std::fs::create_dir_all(base.join("other").join("cache")).unwrap();
        std::fs::create_dir_all(base.join("orca-updater")).unwrap();
        std::fs::create_dir_all(base.join("notion-updater")).unwrap();

        let p1 = format!(r"{}\qbcore*\cache", base.display());
        let got1 = expand(&p1);
        assert_eq!(got1.len(), 2);

        let p2 = format!(r"{}\*-updater", base.display());
        let got2 = expand(&p2);
        assert_eq!(got2.len(), 2);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn whitelist_matcher_expands_env_variables() {
        let up = std::env::var("USERPROFILE").unwrap_or_else(|_| r"C:\Users\Demo".into());
        let matcher = WhitelistMatcher::compile(&[r"%USERPROFILE%\ClearaSecretVault".into()]);
        let target = PathBuf::from(format!(r"{}\ClearaSecretVault\data.bin", up));
        assert!(matcher.matches_fast(&target), "包含环境变量的白名单条目应正确展开并命中");
    }

    #[test]
    fn redact_segment_handles_chinese_username_without_utf8_panic() {
        // 中文用户名在非路径分隔符上下文中不能因 pos + 1 切片触发 UTF-8 越界 panic
        let out1 = replace_path_segment_ci("帮我看下张三的目录和张三.txt", "张三", "<用户>");
        assert_eq!(out1, "帮我看下张三的目录和张三.txt");
        let out2 = replace_path_segment_ci(r"D:\备份\张三\数据 与 D:\张三_old", "张三", "<用户>");
        assert!(out2.contains(r"D:\备份\<用户>\数据"));
        assert!(out2.contains(r"D:\张三_old"));
        assert!(is_protected_root_or_library(r"C:\Users\张三\.workbuddy", false));
    }

    #[test]
    fn decode_windows_bytes_handles_utf8_and_non_utf8_bytes() {
        assert_eq!(decode_windows_bytes("正常 UTF-8 输出".as_bytes()), "正常 UTF-8 输出");
        // 非 UTF-8 字节序列（GBK "错误" = B4 ED CE F3）不应 panic，在简体中文 Windows (CP936) 下应还原为“错误”
        let decoded = decode_windows_bytes(&[0xB4, 0xED, 0xCE, 0xF3]);
        assert!(!decoded.is_empty());
        assert!(!decoded.contains('\u{FFFD}'));
    }

    #[test]
    fn language_normalization_and_ui_detection() {
        assert_eq!(normalize_language("en"), "en-US");
        assert_eq!(normalize_language("EN_US"), "en-US");
        assert_eq!(normalize_language("zh-Hans"), "zh-CN");
        assert_eq!(normalize_language("ZH"), "zh-CN");
        assert_eq!(normalize_language(""), "auto");
        assert_eq!(normalize_language("ja-JP"), "auto");
        assert!(is_english_ui("en-US"));
        assert!(!is_english_ui("zh-CN"));
    }
}
