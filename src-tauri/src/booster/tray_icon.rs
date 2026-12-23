//! 托盘动态实时内存% 图标生成器（纯 Rust 32×32 RGBA，零字体/图像外部依赖，高 DPI 与深浅任务栏均清晰锐利）。

/// 5×7 点阵数字（0–9），渲染时放大为 2×（10×14 px），在 16×16 物理托盘尺寸下依然清晰可读
const DIGITS_5X7: [[u8; 7]; 10] = [
    // 0
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
    // 1
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
    // 2
    [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
    // 3
    [0b01110, 0b10001, 0b00001, 0b00110, 0b00001, 0b10001, 0b01110],
    // 4
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
    // 5
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
    // 6
    [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
    // 7
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
    // 8
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
    // 9
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
];

const SIZE: usize = 32;

#[inline]
fn set_px(buf: &mut [u8], x: usize, y: usize, rgba: [u8; 4]) {
    if x < SIZE && y < SIZE {
        let i = (y * SIZE + x) * 4;
        buf[i] = rgba[0];
        buf[i + 1] = rgba[1];
        buf[i + 2] = rgba[2];
        buf[i + 3] = rgba[3];
    }
}

/// 根据负载区间返回高对比度状态条颜色（绿 < 65%，琥珀 65–82%，珊瑚红 >= 83%）
pub(crate) fn ram_load_accent_rgba(percent: u32) -> [u8; 4] {
    if percent >= 83 {
        [0xEF, 0x44, 0x44, 0xFF]
    } else if percent >= 65 {
        [0xF5, 0x9E, 0x0B, 0xFF]
    } else {
        [0x22, 0xC5, 0x5E, 0xFF]
    }
}

fn draw_digit_scaled(
    buf: &mut [u8],
    digit: usize,
    ox: usize,
    oy: usize,
    scale_x: usize,
    scale_y: usize,
    color: [u8; 4],
) {
    let glyph = DIGITS_5X7[digit.min(9)];
    for (row, &bits) in glyph.iter().enumerate() {
        for col in 0..5 {
            if (bits & (1 << (4 - col))) != 0 {
                for dy in 0..scale_y {
                    for dx in 0..scale_x {
                        set_px(buf, ox + col * scale_x + dx, oy + row * scale_y + dy, color);
                    }
                }
            }
        }
    }
}

/// 生成 32×32 RGBA 托盘内存占比图标：深石板圆角底 + 细亮描边 + 居中大号数字 + 底部彩色进度条
pub fn render_tray_ram_icon_rgba(percent: u32) -> Vec<u8> {
    render_tray_ram_icon_rgba_styled(percent, false)
}

/// 带整理完成高亮态（`flash_ok = true` 时边框与状态条短暂亮起翠绿色反馈）
pub fn render_tray_ram_icon_rgba_styled(percent: u32, flash_ok: bool) -> Vec<u8> {
    let pct = percent.min(100);
    let mut buf = vec![0u8; SIZE * SIZE * 4];

    let bg: [u8; 4] = [0x17, 0x1B, 0x24, 0xFF];
    let border: [u8; 4] = if flash_ok {
        [0x22, 0xC5, 0x5E, 0xFF]
    } else {
        [0x46, 0x52, 0x66, 0xFF]
    };
    let track: [u8; 4] = [0x2C, 0x34, 0x45, 0xFF];
    let accent = if flash_ok {
        [0x22, 0xC5, 0x5E, 0xFF]
    } else {
        ram_load_accent_rgba(pct)
    };
    let fg: [u8; 4] = [0xF8, 0xFA, 0xFC, 0xFF];

    // 1. 圆角矩形背景（30×30 内嵌于 32×32，四角半径 r=6，深浅任务栏都有清晰轮廓）
    let r = 6.0_f32;
    let min_c = 1.0_f32;
    let max_c = 30.0_f32;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let fx = x as f32 + 0.5;
            let fy = y as f32 + 0.5;
            if fx < min_c || fx > max_c + 1.0 || fy < min_c || fy > max_c + 1.0 {
                continue;
            }
            let cx = fx.clamp(min_c + r, max_c + 1.0 - r);
            let cy = fy.clamp(min_c + r, max_c + 1.0 - r);
            let dist = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
            if dist <= r {
                let is_edge = dist >= r - 1.35
                    || x == 1
                    || x == 30
                    || y == 1
                    || y == 30;
                set_px(&mut buf, x, y, if is_edge { border } else { bg });
            }
        }
    }

    // 2. 底部 4px 实时负载进度条（x: 5..27, y: 24..28）
    let bar_x0 = 5usize;
    let bar_w = 22usize;
    let fill_w = (((bar_w as u32) * pct + 50) / 100).clamp(2, bar_w as u32) as usize;
    for y in 24..28 {
        for dx in 0..bar_w {
            let col = if dx < fill_w { accent } else { track };
            set_px(&mut buf, bar_x0 + dx, y, col);
        }
    }

    // 3. 居中高对比度大号数字（y: 6..20）
    if pct >= 100 {
        // 3 位数 "100" 对称居中排版（总宽 18px，左右各留 7px）
        for row in 0..7 {
            for dy in 0..2 {
                set_px(&mut buf, 8, 6 + row * 2 + dy, fg);
                set_px(&mut buf, 9, 6 + row * 2 + dy, fg);
            }
        }
        set_px(&mut buf, 7, 8, fg);
        set_px(&mut buf, 7, 9, fg);
        draw_digit_scaled(&mut buf, 0, 12, 6, 1, 2, fg);
        draw_digit_scaled(&mut buf, 0, 19, 6, 1, 2, fg);
    } else if pct >= 10 {
        let tens = (pct / 10) as usize;
        let ones = (pct % 10) as usize;
        // 两位大号 2×2（每字 10×14，间距 2px，总宽 22px，从 x=5 居中）
        draw_digit_scaled(&mut buf, tens, 5, 6, 2, 2, fg);
        draw_digit_scaled(&mut buf, ones, 17, 6, 2, 2, fg);
    } else {
        // 个位数居中 2×2（宽 10px，从 x=11 居中）
        draw_digit_scaled(&mut buf, pct as usize, 11, 6, 2, 2, fg);
    }

    buf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_ram_icon_renders_valid_rgba_and_distinct_load_colors() {
        for pct in [0u32, 7, 42, 72, 91, 100, 140] {
            let rgba = render_tray_ram_icon_rgba(pct);
            assert_eq!(rgba.len(), 32 * 32 * 4);
            // 四个最外角保持透明
            assert_eq!(rgba[3], 0);
            // 中央区域存在亮色数字像素
            let bright = rgba
                .chunks_exact(4)
                .filter(|px| px[0] > 230 && px[1] > 230 && px[2] > 230 && px[3] == 255)
                .count();
            assert!(bright >= 15, "pct={pct} should render legible digits");
        }
        assert_ne!(ram_load_accent_rgba(40), ram_load_accent_rgba(75));
        assert_ne!(ram_load_accent_rgba(75), ram_load_accent_rgba(92));
    }
}
