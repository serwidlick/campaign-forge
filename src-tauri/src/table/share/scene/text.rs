//! One embedded font makes the host preview and delivered pixels independent
//! of OS fonts. Ubuntu Light © 2011 Canonical Ltd., see UFL.txt.
use std::sync::LazyLock;

use super::map::STYLES;

use ab_glyph::{Font, FontRef, ScaleFont, point};
use tiny_skia::{FillRule, Paint, PathBuilder, Pixmap, Stroke, Transform};

static FONT: LazyLock<FontRef<'static>> = LazyLock::new(|| {
    FontRef::try_from_slice(epaint_default_fonts::UBUNTU_LIGHT).expect("bundled Ubuntu Light")
});

const OVERFLOW: &str =
    "This text does not fit. Enlarge the frame, shorten the text or use a paged handout.";

pub(super) fn measure(text: &str, size: f32) -> f32 {
    let font = FONT.as_scaled(size);
    text.chars().map(|c| font.h_advance(font.glyph_id(c))).sum()
}

pub(super) enum Style {
    Body,
    Label([u8; 3]),
    Pin,
    Territory(f32),
}

pub(super) fn line(tile: &mut Pixmap, text: &str, size: f32, mut x: f32, y: f32, style: Style) {
    let font = FONT.as_scaled(size);
    let (w, h) = (tile.width() as i32, tile.height() as i32);
    let bytes = tile.data_mut();
    let color = match style {
        Style::Body => [249; 3],
        Style::Label(rgb) => rgb,
        Style::Pin | Style::Territory(_) => STYLES.caption.color,
    };
    let mut blend = |x: i32, y: i32, alpha: f32, rgb: [u8; 3]| {
        if (0..w).contains(&x) && (0..h).contains(&y) {
            let index = ((y * w + x) as usize) * 4;
            // Video foregrounds start transparent. Source-over must update
            // alpha as well as the premultiplied colour channels.
            let [r, g, b] = rgb;
            for (channel, value) in bytes[index..index + 4].iter_mut().zip([r, g, b, 255]) {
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
        if let Style::Territory(tracking) = style {
            x += tracking;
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
            if matches!(style, Style::Territory(_)) {
                for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    blend(x + dx, y + dy, alpha, [14, 15, 19]);
                }
                foreground.push((x, y, alpha));
            } else {
                blend(x, y, alpha, color);
                // A thin Ubuntu Light stroke otherwise fades to grey when
                // the screen scales the full-HD frame down to a window.
                if matches!(style, Style::Pin | Style::Label(_)) {
                    blend(x + 1, y, alpha * 0.8, color);
                }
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
    pub size: f32,
    pub lines: Vec<usize>,
}

fn normalized(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\t', "    ")
}

fn fit(text: &str, [width, height]: [u32; 2]) -> Result<(f32, Vec<&str>), String> {
    let (w, h) = (width as f32, height as f32);
    if text.chars().any(|c| c != '\n' && FONT.glyph_id(c).0 == 0) {
        return Err("This text contains characters the screen font cannot show. Edit the text or use a paged handout.".into());
    }
    for size in [80., 64., 52., 44., 38., 32., 28., 24.] {
        let step = size * 1.2;
        let max_lines = ((h - 18.0) / step) as usize;
        if let Some(lines) = wrap(text, size, w - 36.0, max_lines) {
            return Ok((size, lines));
        }
    }
    Err(OVERFLOW.into())
}

fn alignment(style: Option<&crate::storage::scenes::FrameStyle>, count: usize) -> &str {
    style
        .filter(|s| s.align != "auto")
        .map_or(if count <= 3 { "center" } else { "left" }, |s| {
            s.align.as_str()
        })
}

pub(super) fn check_fit<'a>(
    frame: [u32; 2],
    text: &str,
    style: Option<&'a crate::storage::scenes::FrameStyle>,
) -> Result<&'a str, String> {
    let text = normalized(text);
    let (_, lines) = fit(&text, frame)?;
    Ok(alignment(style, lines.len()))
}

pub(super) fn draw(
    tile: &mut Pixmap,
    text: &str,
    style: Option<&crate::storage::scenes::FrameStyle>,
    handout: bool,
) -> Result<Layout, String> {
    let (w, h) = (tile.width() as f32, tile.height() as f32);
    let text = normalized(text);
    let (size, lines) = fit(&text, [tile.width(), tile.height()])?;
    let step = size * 1.2;
    let gap = h - step * lines.len() as f32;
    let top = match style.map(|s| s.placement.as_str()) {
        Some("top") => 9.,
        Some("bottom") => gap - 9.,
        _ => gap / 2.,
    } + 0.1 * size;
    let align = alignment(style, lines.len());
    // The checked handout title is one paragraph, followed by a blank
    // line. Preserve the exact same wrapping and capacity as plain text.
    let heading = if handout {
        lines.iter().position(|line| line.is_empty()).unwrap_or(0)
    } else {
        0
    };
    for (n, row) in lines.iter().enumerate() {
        let x = match align {
            "center" => (w - measure(row, size)) / 2.,
            "right" => w - 18. - measure(row, size),
            _ => 18.,
        };
        let style = if n < heading {
            Style::Label(super::board::accent())
        } else {
            Style::Body
        };
        line(tile, row, size, x, top + n as f32 * step, style);
    }
    Ok(Layout {
        size,
        lines: lines.iter().map(|line| line.len()).collect(),
    })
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
    let count = label.chars().count() as f32;
    for size in &STYLES.caption.sizes {
        let half_height = size.font_size / 2.0 + 4.0;
        if y < half_height || y + half_height > tile.height() as f32 {
            continue;
        }
        let width = measure(&label, size.font_size) + count * size.tracking;
        if width <= tile.width() as f32 {
            let left = (x - width / 2.0).clamp(0.0, tile.width() as f32 - width);
            line(
                tile,
                &label,
                size.font_size,
                left,
                y - size.font_size / 2.0,
                Style::Territory(size.tracking),
            );
            break;
        }
    }
}

pub(super) fn pin_caption(tile: &mut Pixmap, label: &str, x: f32, y: f32, radius: f32) {
    let gap = radius + 16.0;
    let Some((size, width, top, above)) = STYLES.caption.sizes.iter().find_map(|size| {
        let above = y >= gap + size.pin_height;
        let top = if above {
            y - gap - size.pin_height
        } else {
            y + gap
        };
        if top + size.pin_height > tile.height() as f32 {
            return None;
        }
        let width = measure(label, size.font_size) + 28.0;
        (width <= tile.width() as f32).then_some((size, width, top, above))
    }) else {
        return;
    };
    let left = (x - width / 2.0).clamp(0.0, tile.width() as f32 - width);
    if let Some(rect) = super::raster::rounded_rect(
        left + 1.0,
        top + 1.0,
        width - 2.0,
        size.pin_height - 2.0,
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
        let (edge, tip) = if above {
            (top + size.pin_height, y - radius - 4.0)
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
        size.font_size,
        left + 14.0,
        top + (size.pin_height - size.font_size) / 2.0,
        Style::Pin,
    );
}
