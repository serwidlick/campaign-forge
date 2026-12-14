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
use serde_json::{Map, Value, json};
use tiny_skia::{
    Color, FillRule, FilterQuality, IntRect, IntSize, LineCap, LineJoin, Paint, PathBuilder,
    Pixmap, PixmapPaint, Stroke, Transform,
};

use super::{Annotation, Annotations, SceneItem, pins, scenes, text};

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
    let (right, bottom) = (x(left + width), y(top + height));
    let (x, y) = (x(left), y(top));
    let (w, h) = (right - x, bottom - y);
    let image = if item.transparent {
        // Blend glyphs and image alpha directly over the public pixels
        // already drawn beneath this layer. The tile stays opaque.
        let rect = IntRect::from_xywh(x as i32, y as i32, w, h).ok_or(INVALID_SIZE)?;
        canvas.clone_rect(rect).ok_or(INVALID_SIZE)?
    } else {
        matte(w, h)?
    };
    Ok(Tile { image, x, y })
}

impl Tile {
    pub fn bounds(&self) -> [u32; 4] {
        [self.x, self.y, self.image.width(), self.image.height()]
    }

    pub fn composite(self, canvas: &mut Pixmap) {
        // Each tile is already flattened. A full-screen tile can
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

    fn path(&self, item: &Value, minimum: usize) -> Option<Vec<(f32, f32)>> {
        let points = item.get("points")?.as_array()?;
        if points.len() < minimum {
            return None;
        }
        points.iter().map(|p| self.point(p)).collect()
    }

    fn annotate(&self, tile: &mut Pixmap, annotations: Annotations<'_>) {
        let identity = Transform::identity();
        let mut captions = Vec::new();
        for (items, closed) in [(annotations.territories, true), (annotations.routes, false)] {
            for Annotation {
                source: item,
                label,
                ..
            } in items
            {
                let Some(points) = self.path(item, if closed { 3 } else { 2 }) else {
                    continue;
                };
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
                    tile.fill_path(&path, &paint(item, 51), FillRule::EvenOdd, identity, None);
                    if let Some(label) = label
                        && let Some((x, y)) = centroid(&points)
                        && (0.0..tile.width() as f32).contains(&x)
                    {
                        captions.push((label, x, y));
                    }
                }
                let stroke = Stroke {
                    // The scene frame uses two reference pixels per map CSS pixel.
                    width: if closed { 3.0 } else { 6.0 },
                    line_cap: LineCap::Round,
                    line_join: LineJoin::Round,
                    ..Default::default()
                };
                tile.stroke_path(&path, &paint(item, 204), &stroke, identity, None);
            }
        }
        for (label, x, y) in captions {
            text::territory_caption(tile, label, x, y);
        }
        for Annotation {
            source: pin,
            label,
            links_map,
            ..
        } in annotations.pins
        {
            let Some((x, y)) = self.point(pin) else {
                continue;
            };
            if !(0.0..tile.width() as f32).contains(&x) || !(0.0..tile.height() as f32).contains(&y)
            {
                continue;
            }
            let radius = pins::draw(tile, pin, x, y, links_map);
            if let Some(label) = label {
                text::pin_caption(tile, label, x, y, radius);
            }
        }
    }
}

pub(super) fn rounded_rect(
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    radius: f32,
) -> Option<tiny_skia::Path> {
    let (right, bottom) = (x + width, y + height);
    let r = radius.min(width * 0.5).min(height * 0.5);
    let mut path = PathBuilder::new();
    path.move_to(x + r, y);
    path.line_to(right - r, y);
    path.quad_to(right, y, right, y + r);
    path.line_to(right, bottom - r);
    path.quad_to(right, bottom, right - r, bottom);
    path.line_to(x + r, bottom);
    path.quad_to(x, bottom, x, bottom - r);
    path.line_to(x, y + r);
    path.quad_to(x, y, x + r, y);
    path.close();
    path.finish()
}

// Match the map's polygon centre. Weighting by signed area keeps the
// caption in place when a GM adds extra vertices along an existing edge.
fn centroid(points: &[(f32, f32)]) -> Option<(f32, f32)> {
    let (mut x, mut y, mut area) = (0.0, 0.0, 0.0);
    let &(last_x, last_y) = points.last()?;
    let (mut ax, mut ay) = (f64::from(last_x), f64::from(last_y));
    for &(px, py) in points {
        let (bx, by) = (f64::from(px), f64::from(py));
        let cross = ax * by - bx * ay;
        x += (ax + bx) * cross;
        y += (ay + by) * cross;
        area += cross;
        (ax, ay) = (bx, by);
    }
    if area.abs() < f64::EPSILON {
        return None;
    }
    Some(((x / (3.0 * area)) as f32, (y / (3.0 * area)) as f32))
}

fn color(item: &Value) -> u32 {
    item.get("color")
        .and_then(Value::as_str)
        .and_then(|s| s.strip_prefix('#'))
        .filter(|hex| hex.len() == 6)
        .and_then(|hex| u32::from_str_radix(hex, 16).ok())
        .unwrap_or(0xe69a57)
}

pub(super) fn paint(item: &Value, alpha: u8) -> Paint<'static> {
    let color = color(item);
    let mut paint = Paint::default();
    paint.set_color_rgba8((color >> 16) as u8, (color >> 8) as u8, color as u8, alpha);
    paint
}

/// Keep links separate from the public geometry. Use the final shape indexes,
/// since both permissions and invalid coordinates can remove earlier marks.
pub(super) fn editor_overlay(
    source: &Pixmap,
    annotations: Annotations<'_>,
) -> (Value, Map<String, Value>) {
    let view = Viewport {
        x: 0.,
        y: 0.,
        scale: 1.,
        width: source.width().into(),
        height: source.height().into(),
    };
    let mut navigation = Map::new();
    let mut pins = Vec::new();
    for pin in annotations.pins {
        let Some((x, y)) = view.point(pin.source) else {
            continue;
        };
        let mut point = json!({"x":x, "y":y, "color":format!("#{:06x}",color(pin.source))});
        if let Some((icon, _)) = pins::icon(pin.source) {
            point["icon"] = json!(icon);
        }
        if pin.links_map {
            point["linksMap"] = json!(true);
        }
        if let Some(label) = pin.label {
            point["label"] = json!(label);
        }
        if let Some(id) = pin.element_id {
            navigation.insert(format!("pin:{}", pins.len()), json!({"elementId":id}));
        }
        pins.push(point);
    }
    let mut paths = |items: Vec<Annotation<'_>>, territory: bool| {
        let mut shapes = Vec::new();
        for path in items {
            let Some(points) = view.path(path.source, if territory { 3 } else { 2 }) else {
                continue;
            };
            let vertices: Vec<_> = points.iter().map(|(x, y)| json!({"x":x, "y":y})).collect();
            let mut shape =
                json!({"points":vertices,"color":format!("#{:06x}",color(path.source))});
            if territory {
                if let Some((x, y)) = centroid(&points) {
                    if let Some(label) = path.label {
                        shape["label"] = json!(label);
                        // Keep original spelling for the GM's location list.
                        shape["caption"] = json!(text::territory_label(label));
                        shape["x"] = json!(x);
                        shape["y"] = json!(y);
                    }
                    if let Some(id) = path.element_id {
                        navigation.insert(
                            format!("territory:{}", shapes.len()),
                            json!({"elementId":id}),
                        );
                    }
                }
            } else if let Some(name) = path.source.get("name").and_then(Value::as_str)
                && text::valid_caption(name)
                && points.iter().any(|p| *p != points[0])
            {
                navigation.insert(format!("route:{}", shapes.len()), json!({"label":name}));
            }
            shapes.push(shape);
        }
        shapes
    };
    let routes = paths(annotations.routes, false);
    let territories = paths(annotations.territories, true);
    (
        json!({"pins":pins,"routes":routes,"territories":territories}),
        navigation,
    )
}
