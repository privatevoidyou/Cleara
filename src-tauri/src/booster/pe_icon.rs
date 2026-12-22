//! PE 版本信息缓存、可执行文件原生图标提取与轻量纯 Rust PNG 编码器。

use super::ffi::{
    short_app_label, wide_z, BitmapInfo, BitmapInfoHeader, CreateCompatibleDC, CreateDIBSection,
    DeleteDC, DeleteObject, DestroyIcon, DrawIconEx, ExtractIconExW, GdiFlush,
    GetFileVersionInfoSizeW, GetFileVersionInfoW, SHGetFileInfoW, SelectObject, ShFileInfoW,
    VerQueryValueW, MAX_CACHE_ENTRIES,
};
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
// ======================= 缓存：PE 文件描述与原生 .exe 图标 =======================

pub(super) fn desc_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn icon_cache() -> &'static Mutex<HashMap<String, String>> {
    static CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn query_ver_string(data: &[u32], sub: &str) -> Option<String> {
    let sub_w = wide_z(sub);
    let mut ptr: *const c_void = std::ptr::null();
    let mut len: u32 = 0;
    let ok = unsafe { VerQueryValueW(data.as_ptr() as *const c_void, sub_w.as_ptr(), &mut ptr, &mut len) };
    if ok == 0 || ptr.is_null() || len <= 1 {
        return None;
    }
    let base = data.as_ptr() as usize;
    let end = base.saturating_add(data.len().saturating_mul(4));
    let p = ptr as usize;
    let byte_len = (len as usize).saturating_mul(2);
    if p < base || p.saturating_add(byte_len) > end {
        return None;
    }
    // 严格按字节视图安全解码 UTF-16LE（避免畸形 PE 版本块未对齐造成 UB）
    let raw = unsafe { std::slice::from_raw_parts(ptr as *const u8, byte_len) };
    let mut words = Vec::with_capacity(len as usize);
    for ch in raw.chunks_exact(2) {
        let w = u16::from_le_bytes([ch[0], ch[1]]);
        if w == 0 {
            break;
        }
        words.push(w);
    }
    let text = String::from_utf16_lossy(&words).trim().to_string();
    if text.is_empty() { None } else { Some(text) }
}

pub(super) fn read_pe_display_name(path: &str) -> Option<String> {
    let w = wide_z(path);
    let mut handle = 0u32;
    let sz = unsafe { GetFileVersionInfoSizeW(w.as_ptr(), &mut handle) };
    if sz == 0 || sz > 2 * 1024 * 1024 {
        return None;
    }
    // 使用 4 字节对齐 Vec<u32> 承载版本资源块
    let word_count = ((sz as usize) + 3) / 4;
    let mut data = vec![0u32; word_count];
    if unsafe { GetFileVersionInfoW(w.as_ptr(), handle, sz, data.as_mut_ptr() as *mut c_void) } == 0 {
        return None;
    }
    let mut langs: Vec<(u16, u16)> = Vec::new();
    let trans_w = wide_z(r"\VarFileInfo\Translation");
    let mut t_ptr: *const c_void = std::ptr::null();
    let mut t_len: u32 = 0;
    if unsafe { VerQueryValueW(data.as_ptr() as *const c_void, trans_w.as_ptr(), &mut t_ptr, &mut t_len) } != 0
        && !t_ptr.is_null()
        && t_len >= 4
    {
        let base = data.as_ptr() as usize;
        let end = base.saturating_add(data.len().saturating_mul(4));
        let p = t_ptr as usize;
        let byte_len = t_len as usize;
        if p >= base && p.saturating_add(byte_len) <= end {
            let raw = unsafe { std::slice::from_raw_parts(t_ptr as *const u8, byte_len) };
            for pair in raw.chunks_exact(4).take(4) {
                let lang = u16::from_le_bytes([pair[0], pair[1]]);
                let cp = u16::from_le_bytes([pair[2], pair[3]]);
                langs.push((lang, cp));
            }
        }
    }
    langs.push((0x0804, 0x04B0));
    langs.push((0x0409, 0x04B0));

    for (lang, cp) in langs {
        for field in ["FileDescription", "ProductName"] {
            let q = format!(r"\StringFileInfo\{:04x}{:04x}\{}", lang, cp, field);
            if let Some(val) = query_ver_string(&data, &q) {
                let low = val.to_ascii_lowercase();
                if !matches!(low.as_str(), "application" | "electron" | "host process") {
                    return Some(val);
                }
            }
        }
    }
    None
}

pub(crate) fn pe_display_name_cached(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    let key = trimmed.replace('/', "\\").to_ascii_lowercase();
    if let Ok(map) = desc_cache().lock() {
        if let Some(cached) = map.get(&key) {
            return cached.clone();
        }
    }
    let fetched = read_pe_display_name(trimmed);
    if let Ok(mut map) = desc_cache().lock() {
        if map.len() >= MAX_CACHE_ENTRIES {
            map.clear();
        }
        map.insert(key, fetched.clone());
    }
    fetched
}

pub(super) fn friendly_app_name(path: Option<&str>, exe_name: &str) -> String {
    if let Some(p) = path {
        if let Some(name) = pe_display_name_cached(p) {
            return name;
        }
    }
    short_app_label(exe_name)
}

pub(super) fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

pub(super) fn adler32(data: &[u8]) -> u32 {
    let mut a = 1u32;
    let mut b = 0u32;
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

pub(super) fn push_png_chunk(out: &mut Vec<u8>, tag: &[u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(tag);
    out.extend_from_slice(payload);
    let crc = crc32_ieee(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// 零外部依赖的 32 位 RGBA 无损 PNG 编码（用于 32x32 图标缓存）
pub(super) fn encode_rgba_png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let stride = (w as usize) * 4;
    let mut raw = Vec::with_capacity((stride + 1) * (h as usize));
    for y in 0..h as usize {
        raw.push(0u8); // filter type None
        let row_start = y * stride;
        raw.extend_from_slice(&rgba[row_start..row_start + stride]);
    }
    let mut zlib = Vec::with_capacity(raw.len() + 16);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut pos = 0usize;
    while pos < raw.len() {
        let chunk_len = (raw.len() - pos).min(65535);
        let is_last = pos + chunk_len >= raw.len();
        zlib.push(if is_last { 0x01 } else { 0x00 });
        let len16 = chunk_len as u16;
        zlib.extend_from_slice(&len16.to_le_bytes());
        zlib.extend_from_slice(&(!len16).to_le_bytes());
        zlib.extend_from_slice(&raw[pos..pos + chunk_len]);
        pos += chunk_len;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut png = Vec::with_capacity(zlib.len() + 64);
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&w.to_be_bytes());
    ihdr[4..8].copy_from_slice(&h.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    push_png_chunk(&mut png, b"IHDR", &ihdr);
    push_png_chunk(&mut png, b"IDAT", &zlib);
    push_png_chunk(&mut png, b"IEND", &[]);
    png
}

pub(super) fn encode_base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub(super) fn render_icon_dib(hicon: *mut c_void, size: i32, fill_byte: u8) -> Option<Vec<u8>> {
    const BI_RGB: u32 = 0;
    const DIB_RGB_COLORS: u32 = 0;
    const DI_NORMAL: u32 = 0x0003;

    struct DcGuard(*mut c_void);
    impl Drop for DcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteDC(self.0);
                }
            }
        }
    }
    struct ObjGuard(*mut c_void);
    impl Drop for ObjGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DeleteObject(self.0);
                }
            }
        }
    }
    struct SelectGuard {
        hdc: *mut c_void,
        old: *mut c_void,
    }
    impl Drop for SelectGuard {
        fn drop(&mut self) {
            if !self.hdc.is_null() && !self.old.is_null() {
                unsafe {
                    SelectObject(self.hdc, self.old);
                }
            }
        }
    }

    if size <= 0 {
        return None;
    }
    let hdc = unsafe { CreateCompatibleDC(std::ptr::null_mut()) };
    if hdc.is_null() {
        return None;
    }
    let _dc_guard = DcGuard(hdc);
    let bmi = BitmapInfo {
        bmi_header: BitmapInfoHeader {
            bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
            bi_width: size,
            bi_height: -size, // top-down
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            bi_size_image: 0,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        },
        bmi_colors: [0],
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let hbm = unsafe {
        CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0)
    };
    if hbm.is_null() || bits.is_null() {
        if !hbm.is_null() {
            unsafe {
                DeleteObject(hbm);
            }
        }
        return None;
    }
    let _bm_guard = ObjGuard(hbm);
    let old = unsafe { SelectObject(hdc, hbm) };
    let hgdi_error = (-1isize) as *mut c_void;
    if old.is_null() || old == hgdi_error {
        return None;
    }
    let _sel_guard = SelectGuard { hdc, old };
    let byte_len = (size as usize).checked_mul(size as usize)?.checked_mul(4)?;
    // 严格隔离可变借用生命周期，避免 DrawIconEx 写 DIB 期间与活跃 &mut [u8] 发生别名 UB
    unsafe {
        std::slice::from_raw_parts_mut(bits as *mut u8, byte_len).fill(fill_byte);
    }
    let ok = unsafe { DrawIconEx(hdc, 0, 0, hicon, size, size, 0, std::ptr::null_mut(), DI_NORMAL) };
    if ok == 0 {
        return None;
    }
    unsafe {
        GdiFlush();
    }
    let out = unsafe { std::slice::from_raw_parts(bits as *const u8, byte_len).to_vec() };
    Some(out)
}

pub(super) fn hicon_to_png_data_url(hicon: *mut c_void, size: i32) -> String {
    if hicon.is_null() {
        return String::new();
    }
    if let Some(black) = render_icon_dib(hicon, size, 0x00) {
        let has_alpha = black.chunks_exact(4).any(|p| p[3] != 0);
        let mut rgba = vec![0u8; black.len()];
        if has_alpha {
            for (src, dst) in black.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
                dst[0] = src[2];
                dst[1] = src[1];
                dst[2] = src[0];
                dst[3] = src[3];
            }
        } else if let Some(white) = render_icon_dib(hicon, size, 0xFF) {
            for ((b, wpx), dst) in black
                .chunks_exact(4)
                .zip(white.chunks_exact(4))
                .zip(rgba.chunks_exact_mut(4))
            {
                let a = 255u8.saturating_sub(wpx[0].saturating_sub(b[0]));
                dst[0] = b[2];
                dst[1] = b[1];
                dst[2] = b[0];
                dst[3] = a;
            }
        }
        if rgba.chunks_exact(4).any(|p| p[3] > 0) {
            let png = encode_rgba_png(size as u32, size as u32, &rgba);
            return format!("data:image/png;base64,{}", encode_base64(&png));
        }
    }
    String::new()
}

/// 公共图标提取入口：支持 `.exe` / `.ico` / `.dll` 及注册表 `DisplayIcon` 的 `path,index` 格式，带内存缓存
pub(crate) fn extract_icon_spec_data_url(raw_spec: &str) -> String {
    const SIZE: i32 = 32;
    let expanded = crate::util::expand_env(raw_spec.trim());
    let trimmed = expanded.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let (file_part, icon_idx): (String, Option<i32>) = if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end_q) = rest.find('"') {
            let p = rest[..end_q].trim().to_string();
            let tail = rest[end_q + 1..].trim();
            let idx = tail
                .strip_prefix(',')
                .and_then(|n| n.trim().parse::<i32>().ok());
            (p, idx)
        } else {
            (rest.trim().to_string(), None)
        }
    } else if let Some((head, tail)) = trimmed.rsplit_once(',') {
        if let Ok(idx) = tail.trim().parse::<i32>() {
            (head.trim().trim_matches('"').to_string(), Some(idx))
        } else {
            (trimmed.trim_matches('"').to_string(), None)
        }
    } else {
        (trimmed.trim_matches('"').to_string(), None)
    };
    if file_part.is_empty() || !Path::new(&file_part).is_file() {
        return String::new();
    }
    if let Some(idx) = icon_idx {
        if idx != 0 {
            let key = format!("{}#{}", file_part.replace('/', "\\").to_ascii_lowercase(), idx);
            if let Ok(map) = icon_cache().lock() {
                if let Some(cached) = map.get(&key) {
                    return cached.clone();
                }
            }
            let w = wide_z(&file_part);
            let mut h_large: *mut c_void = std::ptr::null_mut();
            let n = unsafe { ExtractIconExW(w.as_ptr(), idx, &mut h_large, std::ptr::null_mut(), 1) };
            if n > 0 && !h_large.is_null() {
                let url = hicon_to_png_data_url(h_large, SIZE);
                unsafe {
                    DestroyIcon(h_large);
                }
                if !url.is_empty() {
                    if let Ok(mut map) = icon_cache().lock() {
                        if map.len() >= MAX_CACHE_ENTRIES {
                            map.clear();
                        }
                        map.insert(key, url.clone());
                    }
                    return url;
                }
            }
        }
    }
    extract_exe_icon_data_url(&file_part)
}

pub(super) fn extract_exe_icon_data_url(path: &str) -> String {
    const SHGFI_ICON: u32 = 0x0000_0100;
    const SHGFI_LARGEICON: u32 = 0x0000_0000;
    const SIZE: i32 = 32;

    struct IconGuard(*mut c_void);
    impl Drop for IconGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    DestroyIcon(self.0);
                }
            }
        }
    }

    let key = path.replace('/', "\\").to_ascii_lowercase();
    if let Ok(map) = icon_cache().lock() {
        if let Some(cached) = map.get(&key) {
            return cached.clone();
        }
    }

    let mut result = String::new();
    let w = wide_z(path);
    let mut shfi: ShFileInfoW = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        SHGetFileInfoW(
            w.as_ptr(),
            0,
            &mut shfi,
            std::mem::size_of::<ShFileInfoW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok != 0 && !shfi.h_icon.is_null() {
        let _icon_guard = IconGuard(shfi.h_icon);
        result = hicon_to_png_data_url(shfi.h_icon, SIZE);
    }

    if !result.is_empty() {
        if let Ok(mut map) = icon_cache().lock() {
            if map.len() >= MAX_CACHE_ENTRIES {
                map.clear();
            }
            map.insert(key, result.clone());
        }
    }
    result
}

