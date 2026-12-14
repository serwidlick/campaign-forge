//! Map markers at the scene's full-HD reference size. Only these bundled
//! Lucide masks can select a glyph. No campaign markup or files are rendered.
//! Regenerate with tests/generate-pin-icons.html. See LUCIDE.txt.
use std::{collections::HashMap, sync::LazyLock};

use base64::prelude::*;
use serde_json::Value;
use tiny_skia::{ColorU8, FillRule, Paint, PathBuilder, Pixmap, PixmapPaint, Transform};

use super::raster::{rgba, rounded_rect};

const SIZE: u32 = 28;
static ICONS: LazyLock<HashMap<&str, Pixmap>> = LazyLock::new(|| {
    let masks: HashMap<&str, &str> =
        serde_json::from_str(include_str!("pin-icons.json")).expect("bundled map icons");
    masks
        .into_iter()
        .map(|(id, data)| {
            let alpha = BASE64_STANDARD.decode(data).expect("map icon alpha mask");
            let mut icon = Pixmap::new(SIZE, SIZE).unwrap();
            assert_eq!(alpha.len(), icon.pixels().len());
            for (pixel, a) in icon.pixels_mut().iter_mut().zip(alpha) {
                *pixel = ColorU8::from_rgba(14, 15, 19, a).premultiply();
            }
            (id, icon)
        })
        .collect()
});

pub(super) fn icon(pin: &Value) -> Option<(&'static str, &'static Pixmap)> {
    let id = pin.get("icon")?.as_str()?;
    ICONS.get_key_value(id).map(|(&name, glyph)| (name, glyph))
}

pub(super) fn draw(
    tile: &mut Pixmap,
    pin: &Value,
    color: u32,
    x: f32,
    y: f32,
    links_map: bool,
) -> f32 {
    let glyph = icon(pin);
    let radius = if glyph.is_some() { 24.0 } else { 14.0 };
    let mut border = Paint::default();
    border.set_color_rgba8(14, 15, 19, 255);
    // Outer glow, dark rim and coloured centre, as in .cf-pin.
    for (offset, fill) in [
        (4., rgba(color, 115)),
        (0., border),
        (-4., rgba(color, 255)),
    ] {
        let r = radius + offset;
        let shape = if links_map {
            rounded_rect(x - r, y - r, r * 2., r * 2., 10. + offset)
        } else {
            PathBuilder::from_circle(x, y, r)
        };
        if let Some(path) = shape {
            tile.fill_path(&path, &fill, FillRule::Winding, Transform::identity(), None);
        }
    }
    if let Some((_, glyph)) = glyph {
        let half = SIZE as i32 / 2;
        tile.draw_pixmap(
            x.round() as i32 - half,
            y.round() as i32 - half,
            glyph.as_ref(),
            &PixmapPaint::default(),
            Transform::identity(),
            None,
        );
    }
    radius
}
