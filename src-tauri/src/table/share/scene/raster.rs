//! Rasterise into a bounded, opaque tile per layer. The display receives
//! only the final flattened public picture.
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use image::{
    DynamicImage, ImageEncoder,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde_json::{Value, json};
use tiny_skia::{
    Color, FillRule, FilterQuality, IntRect, IntSize, Paint, PathBuilder, Pixmap, PixmapPaint,
    Stroke, Transform,
};

use super::{Annotations, SceneItem, scenes, text};

const INVALID_SIZE: &str = "Enlarge the frame before presenting it.";

/// Keep only immutable, premultiplied pixels. The caller reads the file,
/// hashes it and verifies all current permissions before every lookup.
type Decoded = ([u8; 32], Arc<Pixmap>);
static PIXELS: Mutex<VecDeque<Decoded>> = Mutex::new(VecDeque::new());
const PIXEL_BUDGET: usize = 96 * 1024 * 1024;

pub(super) fn decoded(digest: [u8; 32], bytes: &[u8]) -> Result<Arc<Pixmap>, String> {
    if let Ok(mut cache) = PIXELS.lock()
        && let Some(index) = cache.iter().position(|(key, _)| *key == digest)
        && let Some((_, image)) = cache.remove(index)
    {
        cache.push_front((digest, image.clone()));
        return Ok(image);
    }

    // Never serialize two host renders behind a slow image decode.
    let image = Arc::new(premultiply(scenes::decode(bytes)?)?);
    if let Ok(mut cache) = PIXELS.lock() {
        if let Some((_, existing)) = cache.iter().find(|(key, _)| *key == digest) {
            return Ok(existing.clone());
        }
        cache.push_front((digest, image.clone()));
        let mut used = 0;
        cache.truncate(32);
        cache.retain(|(_, image)| {
            used += image.data().len();
            used <= PIXEL_BUDGET
        });
    }
    Ok(image)
}

pub(super) fn premultiply(source: DynamicImage) -> Result<Pixmap, String> {
    let size = IntSize::from_wh(source.width(), source.height()).ok_or(INVALID_SIZE)?;
    let alpha = source.color().has_alpha();
    let mut pixels = source.into_rgba8();
    // Erase hidden RGB values under zero alpha before interpolation.
    if alpha {
        for pixel in pixels.pixels_mut() {
            let alpha = u16::from(pixel[3]);
            if alpha != 255 {
                for channel in &mut pixel.0[..3] {
                    *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
                }
            }
        }
    }
    Pixmap::from_vec(pixels.into_raw(), size).ok_or_else(|| INVALID_SIZE.into())
}

fn matte(width: u32, height: u32) -> Result<Pixmap, String> {
    let mut bitmap = Pixmap::new(width, height).ok_or(INVALID_SIZE)?;
    bitmap.fill(Color::from_rgba8(16, 18, 24, 255));
    Ok(bitmap)
}

pub(super) fn canvas([w, h]: [u32; 2]) -> Result<Pixmap, String> {
    // Fit a landscape or portrait canvas inside full HD, preserving aspect.
    let scale = (1920.0 / w.max(h) as f64).min(1080.0 / w.min(h) as f64);
    matte(
        (w as f64 * scale).round() as u32,
        (h as f64 * scale).round() as u32,
    )
}

/// A small comparison for GM previews. Sample only the completed public frame.
pub(super) fn thumbnail(canvas: &Pixmap) -> Result<Vec<u8>, String> {
    let mut small = matte(canvas.width().div_ceil(8), canvas.height().div_ceil(8))?;
    let paint = PixmapPaint {
        quality: FilterQuality::Bilinear,
        ..Default::default()
    };
    small.draw_pixmap(
        0,
        0,
        canvas.as_ref(),
        &paint,
        Transform::from_scale(0.125, 0.125),
        None,
    );
    encode(small)
}

pub(super) fn encode(canvas: Pixmap) -> Result<Vec<u8>, String> {
    // Explicit RGB output discards the alpha channel entirely. No input PNG
    // chunks, embedded profiles, EXIF thumbnails or other metadata survive.
    // Do the full-frame conversion inside the optimized image crate, even
    // when the host runs with debug checks enabled.
    let (width, height) = (canvas.width(), canvas.height());
    let rgba = image::RgbaImage::from_raw(width, height, canvas.take()).ok_or(INVALID_SIZE)?;
    let rgb = DynamicImage::ImageRgba8(rgba).into_rgb8();
    let mut png = Vec::new();
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
        .write_image(&rgb, width, height, image::ExtendedColorType::Rgb8)
        .map_err(|_| "Could not encode this frame.")?;
    Ok(png)
}

pub(super) struct Tile {
    pub image: Pixmap,
    x: u32,
    y: u32,
}

pub(super) fn tile(canvas: &Pixmap, item: &SceneItem) -> Result<Tile, String> {
    let [left, top, width, height] = item.rect;
    // Round each edge once so adjacent tiles meet at exactly the same pixel.
    let x = |n: f64| (n * canvas.width() as f64).round() as u32;
    let y = |n: f64| (n * canvas.height() as f64).round() as u32;
    let image = matte(x(left + width) - x(left), y(top + height) - y(top))?;
    Ok(Tile {
        image,
        x: x(left),
        y: y(top),
    })
}

impl Tile {
    pub fn bounds(&self) -> [u32; 4] {
        [self.x, self.y, self.image.width(), self.image.height()]
    }

    pub fn composite(self, canvas: &mut Pixmap) {
        // Tiles include an opaque matte. A full-screen background can
        // become the canvas without copying every row into another buffer.
        if self.image.width() == canvas.width() && self.image.height() == canvas.height() {
            *canvas = self.image;
            return;
        }
        let stride = canvas.width() as usize;
        let width = self.image.width() as usize;
        for (row, pixels) in self.image.pixels().chunks_exact(width).enumerate() {
            let start = (self.y as usize + row) * stride + self.x as usize;
            canvas.pixels_mut()[start..start + width].copy_from_slice(pixels);
        }
    }

    pub fn picture(
        &mut self,
        item: &SceneItem,
        source: &Pixmap,
        annotations: Annotations<'_>,
    ) -> Result<[f64; 3], String> {
        let frame = Viewport::new(item, source, &self.image);
        frame.paint(&mut self.image, source)?;
        frame.annotate(&mut self.image, annotations);
        Ok([frame.x, frame.y, frame.scale])
    }
}

/// One transform for both the source and every public overlay.
struct Viewport {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

impl Viewport {
    fn new(item: &SceneItem, source: &Pixmap, tile: &Pixmap) -> Self {
        let (width, height) = (source.width() as f64, source.height() as f64);
        let (w, h) = (tile.width() as f64, tile.height() as f64);
        let ([cx, cy], zoom) = item
            .view
            .as_ref()
            .map_or(([0.5, 0.5], 1.0), |v| (v.center, v.zoom));
        let scale = zoom
            * if item.fit == "cover" {
                (w / width).max(h / height)
            } else {
                (w / width).min(h / height)
            };
        Self {
            x: w * 0.5 - width * cx * scale,
            y: h * 0.5 - height * cy * scale,
            width,
            height,
            scale,
        }
    }

    fn paint(&self, tile: &mut Pixmap, source: &Pixmap) -> Result<(), String> {
        // Crop before filtering. A bilinear sample along an edge must not
        // pick up colour from a neighbouring, completely cropped-out pixel.
        let left = (-self.x / self.scale).floor().max(0.0) as u32;
        let top = (-self.y / self.scale).floor().max(0.0) as u32;
        let right = ((tile.width() as f64 - self.x) / self.scale)
            .ceil()
            .min(self.width) as u32;
        let bottom = ((tile.height() as f64 - self.y) / self.scale)
            .ceil()
            .min(self.height) as u32;
        let (width, height) = (right - left, bottom - top);
        let crop;
        let frame = if width == source.width() {
            // A vertical crop is already a contiguous range of rows.
            let stride = source.width() as usize * 4;
            let rows = &source.data()[top as usize * stride..bottom as usize * stride];
            tiny_skia::PixmapRef::from_bytes(rows, width, height).ok_or(INVALID_SIZE)?
        } else {
            let rect =
                IntRect::from_xywh(left as i32, top as i32, width, height).ok_or(INVALID_SIZE)?;
            crop = source.clone_rect(rect).ok_or(INVALID_SIZE)?;
            crop.as_ref()
        };
        let paint = PixmapPaint {
            quality: FilterQuality::Bilinear,
            ..Default::default()
        };
        let transform = Transform::from_row(
            self.scale as f32,
            0.0,
            0.0,
            self.scale as f32,
            (self.x + left as f64 * self.scale) as f32,
            (self.y + top as f64 * self.scale) as f32,
        );
        tile.draw_pixmap(0, 0, frame, &paint, transform, None);
        Ok(())
    }

    fn point(&self, point: &Value) -> Option<(f32, f32)> {
        let x = point.get("x")?.as_f64()?;
        let y = point.get("y")?.as_f64()?;
        if !(0.0..=self.width).contains(&x) || !(0.0..=self.height).contains(&y) {
            return None;
        }
        Some((
            (self.x + x * self.scale) as f32,
            (self.y + y * self.scale) as f32,
        ))
    }

    fn annotate(&self, tile: &mut Pixmap, annotations: Annotations<'_>) {
        let identity = Transform::identity();
        for (items, closed) in [(annotations.territories, true), (annotations.routes, false)] {
            for item in items {
                let Some(points) = item.get("points").and_then(Value::as_array) else {
                    continue;
                };
                let Some(points) = points
                    .iter()
                    .map(|p| self.point(p))
                    .collect::<Option<Vec<_>>>()
                else {
                    continue;
                };
                if points.len() < if closed { 3 } else { 2 } {
                    continue;
                }
                let mut outline = PathBuilder::new();
                outline.move_to(points[0].0, points[0].1);
                for &(x, y) in &points[1..] {
                    outline.line_to(x, y);
                }
                if closed {
                    outline.close();
                }
                let Some(path) = outline.finish() else {
                    continue;
                };
                if closed {
                    tile.fill_path(&path, &paint(item, 55), FillRule::EvenOdd, identity, None);
                }
                let stroke = Stroke {
                    width: 4.0,
                    ..Default::default()
                };
                tile.stroke_path(&path, &paint(item, 255), &stroke, identity, None);
            }
        }
        for pin in annotations.pins {
            let Some((x, y)) = self.point(pin) else {
                continue;
            };
            if !(0.0..tile.width() as f32).contains(&x) || !(0.0..tile.height() as f32).contains(&y)
            {
                continue;
            }
            if let Some(path) = PathBuilder::from_circle(x, y, 9.0) {
                tile.fill_path(&path, &paint(pin, 255), FillRule::Winding, identity, None);
                let stroke = Stroke {
                    width: 2.5,
                    ..Default::default()
                };
                tile.stroke_path(&path, &Paint::default(), &stroke, identity, None);
            }
            if let Some(label) = pin.get("label").and_then(Value::as_str) {
                text::caption(tile, label, x, y);
            }
        }
    }
}

fn color(item: &Value) -> u32 {
    item.get("color")
        .and_then(Value::as_str)
        .and_then(|s| s.strip_prefix('#'))
        .filter(|hex| hex.len() == 6)
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .unwrap_or(0xe69a57)
}

fn paint(item: &Value, alpha: u8) -> Paint<'static> {
    let color = color(item);
    let mut paint = Paint::default();
    paint.set_color_rgba8((color >> 16) as u8, (color >> 8) as u8, color as u8, alpha);
    paint
}

/// Just the geometry and captions the host painter understands. Never send
/// linked element IDs, GM notes or arbitrary map frontmatter in this DTO.
pub(super) fn overlay(source: &Pixmap, annotations: Annotations<'_>) -> Value {
    let view = Viewport {
        x: 0.,
        y: 0.,
        scale: 1.,
        width: source.width().into(),
        height: source.height().into(),
    };
    let pins: Vec<_> = annotations
        .pins
        .into_iter()
        .filter_map(|pin| {
            let (x, y) = view.point(pin)?;
            let mut point = json!({"x":x, "y":y, "color":format!("#{:06x}",color(pin))});
            if let Some(label) = pin
                .get("label")
                .and_then(Value::as_str)
                .filter(|label| text::valid_caption(label))
            {
                point["label"] = json!(label);
            }
            Some(point)
        })
        .collect();
    let paths = |items: Vec<&Value>, minimum| {
        items
            .into_iter()
            .filter_map(|path| {
                let points = path.get("points")?.as_array()?;
                if points.len() < minimum {
                    return None;
                }
                let points = points
                    .iter()
                    .map(|point| {
                        let (x, y) = view.point(point)?;
                        Some(json!({"x":x, "y":y}))
                    })
                    .collect::<Option<Vec<_>>>()?;
                Some(json!({"points":points,"color":format!("#{:06x}",color(path))}))
            })
            .collect::<Vec<_>>()
    };
    json!({"pins":pins,"routes":paths(annotations.routes,2),"territories":paths(annotations.territories,3)})
}
