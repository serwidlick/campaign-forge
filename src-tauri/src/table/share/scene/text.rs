//! One embedded font makes the host preview and delivered pixels independent
//! of OS fonts. Ubuntu Light © 2011 Canonical Ltd., see UFL.txt.
use std::sync::LazyLock;

use ab_glyph::{Font, FontRef, ScaleFont, point};
use tiny_skia::{Paint, Pixmap, Rect, Transform};

static FONT: LazyLock<FontRef<'static>> = LazyLock::new(|| {
    FontRef::try_from_slice(epaint_default_fonts::UBUNTU_LIGHT).expect("bundled Ubuntu Light")
});

const OVERFLOW: &str =
    "This text does not fit. Enlarge the frame, shorten the text or use a paged handout.";

fn measure(text: &str, size: f32) -> f32 {
    let font = FONT.as_scaled(size);
    text.chars().map(|c| font.h_advance(font.glyph_id(c))).sum()
}

fn line(tile: &mut Pixmap, text: &str, size: f32, mut x: f32, y: f32) {
    let font = FONT.as_scaled(size);
    let (w, h) = (tile.width() as i32, tile.height() as i32);
    let bytes = tile.data_mut();
    for c in text.chars() {
        let id = font.glyph_id(c);
        let glyph = id.with_scale_and_position(size, point(x, y + font.ascent()));
        x += font.h_advance(id);
        let Some(glyph) = font.outline_glyph(glyph) else {
            continue;
        };
        let bounds = glyph.px_bounds().min;
        glyph.draw(|dx, dy, alpha| {
            let x = bounds.x as i32 + dx as i32;
            let y = bounds.y as i32 + dy as i32;
            if (0..w).contains(&x) && (0..h).contains(&y) {
                let index = ((y * w + x) as usize) * 4;
                for channel in &mut bytes[index..index + 3] {
                    *channel = (*channel as f32 * (1.0 - alpha) + 249.0 * alpha).round() as u8;
                }
            }
        });
    }
}

fn wrap(text: &str, size: f32, width: f32, rows: usize) -> Option<Vec<&str>> {
    let mut result = Vec::new();
    for paragraph in text.lines() {
        let mut start = 0;
        let mut used = 0.0;
        let mut offset = 0;
        for word in paragraph.split_inclusive(' ') {
            let advance = measure(word, size);
            if used + advance > width {
                if offset > start {
                    result.push(paragraph[start..offset].trim_end());
                    start = offset;
                    used = 0.0;
                }
                if measure(word.trim_end(), size) > width || result.len() >= rows {
                    return None;
                }
            }
            used += advance;
            offset += word.len();
        }
        result.push(paragraph[start..].trim_end());
        if result.len() > rows {
            return None;
        }
    }
    Some(result)
}

/// The text itself is already bound to the source proof. Compare the layout
/// separately so a one-pixel edge rounding change cannot hide a reflow.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Layout {
    size: f32,
    lines: Vec<usize>,
}

pub(super) fn draw(tile: &mut Pixmap, text: &str) -> Result<Layout, String> {
    let (w, h) = (tile.width() as f32, tile.height() as f32);
    let text = text.replace("\r\n", "\n").replace('\t', "    ");
    if text.chars().any(|c| c != '\n' && FONT.glyph_id(c).0 == 0) {
        return Err("This text contains characters the screen font cannot show. Edit the text or use a paged handout.".into());
    }
    for size in [80., 64., 52., 44., 38., 32., 28., 24.] {
        let step = size * 1.2;
        let max_lines = ((h - 18.0) / step) as usize;
        let Some(lines) = wrap(&text, size, w - 36.0, max_lines) else {
            continue;
        };
        let top = (h - step * lines.len() as f32) / 2.0 + 0.1 * size;
        let centered = lines.len() <= 3;
        for (n, row) in lines.iter().enumerate() {
            let x = if centered {
                (w - measure(row, size)) / 2.0
            } else {
                18.0
            };
            line(tile, row, size, x, top + n as f32 * step);
        }
        return Ok(Layout {
            size,
            lines: lines.iter().map(|line| line.len()).collect(),
        });
    }
    Err(OVERFLOW.into())
}

pub(super) const MAX_CAPTION_BYTES: usize = 128;

pub(super) fn valid_caption(label: &str) -> bool {
    label.len() <= MAX_CAPTION_BYTES
        && !label.trim().is_empty()
        && super::handout::plain(label)
        && !label
            .chars()
            .any(|c| c.is_control() || FONT.glyph_id(c).0 == 0)
}

pub(super) fn caption(tile: &mut Pixmap, label: &str, x: f32, top: f32) {
    let size = 24.0;
    let width = measure(label, size) + 14.0;
    let height = size + 8.0;
    if width > tile.width() as f32 || top < 0.0 || top + height > tile.height() as f32 {
        return;
    }
    let left = (x - width / 2.0).clamp(0.0, tile.width() as f32 - width);
    if let Some(rect) = Rect::from_xywh(left, top, width, height) {
        let mut bg = Paint::default();
        bg.set_color_rgba8(16, 18, 24, 224);
        tile.fill_rect(rect, &bg, Transform::identity(), None);
        line(tile, label, size, left + 7.0, top + 4.0);
    }
}
