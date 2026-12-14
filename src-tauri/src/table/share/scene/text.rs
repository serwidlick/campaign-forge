//! One embedded font makes the host preview and delivered pixels independent
//! of OS fonts. Ubuntu Light © 2011 Canonical Ltd., see UFL.txt.
use std::sync::LazyLock;

use ab_glyph::{Font, FontRef, ScaleFont, point};
use tiny_skia::{FillRule, Paint, PathBuilder, Pixmap, Stroke, Transform};

static FONT: LazyLock<FontRef<'static>> = LazyLock::new(|| {
    FontRef::try_from_slice(epaint_default_fonts::UBUNTU_LIGHT).expect("bundled Ubuntu Light")
});

const OVERFLOW: &str =
    "This text does not fit. Enlarge the frame, shorten the text or use a paged handout.";

fn measure(text: &str, size: f32) -> f32 {
    let font = FONT.as_scaled(size);
    text.chars().map(|c| font.h_advance(font.glyph_id(c))).sum()
}

enum Style {
    Body,
    Pin,
    Territory,
}

fn line(tile: &mut Pixmap, text: &str, size: f32, mut x: f32, y: f32, style: Style) {
    let font = FONT.as_scaled(size);
    let (w, h) = (tile.width() as i32, tile.height() as i32);
    let bytes = tile.data_mut();
    let color = match style {
        Style::Body => [249; 3],
        Style::Pin | Style::Territory => [236, 238, 242],
    };
    let mut blend = |x: i32, y: i32, alpha: f32, rgb: [u8; 3]| {
        if (0..w).contains(&x) && (0..h).contains(&y) {
            let index = ((y * w + x) as usize) * 4;
            for (channel, value) in bytes[index..index + 3].iter_mut().zip(rgb) {
                *channel = (*channel as f32 * (1.0 - alpha) + value as f32 * alpha).round() as u8;
            }
        }
    };
    // Only territory names need a halo. Keep their covered pixels for the
    // second pass so the halo never overpaints a neighbouring letter.
    let mut foreground = Vec::new();
    for c in text.chars() {
        let id = font.glyph_id(c);
        let glyph = id.with_scale_and_position(size, point(x, y + font.ascent()));
        x += font.h_advance(id);
        if matches!(style, Style::Territory) {
            x += TERRITORY_SPACING;
        }
        let Some(glyph) = font.outline_glyph(glyph) else {
            continue;
        };
        let bounds = glyph.px_bounds().min;
        glyph.draw(|dx, dy, alpha| {
            let x = bounds.x as i32 + dx as i32;
            let y = bounds.y as i32 + dy as i32;
            if alpha <= 0.0 {
                return;
            }
            if matches!(style, Style::Territory) {
                for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    blend(x + dx, y + dy, alpha, [14, 15, 19]);
                }
                foreground.push((x, y, alpha));
            } else {
                blend(x, y, alpha, color);
            }
        });
    }
    for (x, y, alpha) in foreground {
        blend(x, y, alpha, color);
        // Give the light embedded typeface the map's heavier territory weight.
        blend(x + 1, y, alpha * 0.7, color);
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

pub(super) fn draw(
    tile: &mut Pixmap,
    text: &str,
    style: Option<&crate::storage::scenes::FrameStyle>,
) -> Result<Layout, String> {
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
        let gap = h - step * lines.len() as f32;
        let top = match style.map(|s| s.placement.as_str()) {
            Some("top") => 9.,
            Some("bottom") => gap - 9.,
            _ => gap / 2.,
        } + 0.1 * size;
        let align = style.map_or(if lines.len() <= 3 { "center" } else { "left" }, |s| {
            s.align.as_str()
        });
        for (n, row) in lines.iter().enumerate() {
            let x = match align {
                "center" => (w - measure(row, size)) / 2.,
                "right" => w - 18. - measure(row, size),
                _ => 18.,
            };
            line(tile, row, size, x, top + n as f32 * step, Style::Body);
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

const CAPTION_SIZE: f32 = 24.0;
const TERRITORY_SPACING: f32 = 1.25;
const PIN_LABEL_HEIGHT: f32 = 40.0;

// Keep the editor overlay and rendered frame on the same spelling, even
// when uppercase expands a character or requires a missing glyph.
pub(super) fn territory_label(label: &str) -> String {
    let upper = label.to_uppercase();
    if valid_caption(&upper) {
        upper
    } else {
        label.to_owned()
    }
}

pub(super) fn territory_caption(tile: &mut Pixmap, label: &str, x: f32, y: f32) {
    let label = territory_label(label);
    let width = measure(&label, CAPTION_SIZE) + label.chars().count() as f32 * TERRITORY_SPACING;
    if width > tile.width() as f32 || y < 16.0 || y + 16.0 > tile.height() as f32 {
        return;
    }
    let left = (x - width / 2.0).clamp(0.0, tile.width() as f32 - width);
    line(tile, &label, CAPTION_SIZE, left, y - 12.0, Style::Territory);
}

pub(super) fn pin_caption(tile: &mut Pixmap, label: &str, x: f32, y: f32, radius: f32) {
    let gap = radius + 16.0;
    let above = y - gap - PIN_LABEL_HEIGHT;
    let top = if above >= 0.0 { above } else { y + gap };
    let width = measure(label, CAPTION_SIZE) + 28.0;
    if width > tile.width() as f32 || top + PIN_LABEL_HEIGHT > tile.height() as f32 {
        return;
    }
    let left = (x - width / 2.0).clamp(0.0, tile.width() as f32 - width);
    if let Some(rect) = super::raster::rounded_rect(
        left + 1.0,
        top + 1.0,
        width - 2.0,
        PIN_LABEL_HEIGHT - 2.0,
        8.0,
    ) {
        let mut paint = Paint::default();
        paint.set_color_rgba8(14, 15, 19, 217);
        tile.fill_path(
            &rect,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            None,
        );
        paint.set_color_rgba8(46, 51, 62, 255);
        let border = Stroke {
            width: 2.0,
            ..Stroke::default()
        };
        tile.stroke_path(&rect, &paint, &border, Transform::identity(), None);
        // Keep the pointer on the straight part of a clamped label.
        let center = left + (x - left).clamp(14.0, width - 14.0);
        let (edge, tip) = if above >= 0.0 {
            (top + PIN_LABEL_HEIGHT, y - radius - 4.0)
        } else {
            (top, y + radius + 4.0)
        };
        let mut pointer = PathBuilder::new();
        pointer.move_to(center - 10.0, edge);
        pointer.line_to(x, tip);
        pointer.line_to(center + 10.0, edge);
        pointer.close();
        if let Some(path) = pointer.finish() {
            tile.fill_path(
                &path,
                &paint,
                FillRule::Winding,
                Transform::identity(),
                None,
            );
        }
    }
    line(
        tile,
        label,
        CAPTION_SIZE,
        left + 14.0,
        top + 8.0,
        Style::Pin,
    );
}
