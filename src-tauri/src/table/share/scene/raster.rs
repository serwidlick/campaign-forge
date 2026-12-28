//! Rasterise into a bounded, opaque tile per layer. The display receives
//! only the final flattened public picture.
use image::{
    DynamicImage, ImageEncoder,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde_json::{Map, Value, json};
use tiny_skia::{
    Color, FillRule, FilterQuality, IntRect, IntSize, LineCap, LineJoin, Paint, PathBuilder,
    Pixmap, PixmapPaint, Stroke, Transform,
};

use super::{
    Annotation, Annotations, Kind, Point, SceneItem,
    map::{Hidden, Reason, STYLES},
    paths::Shape,
    pins, text,
};

use crate::storage::side_by_side::share_out;

const INVALID_SIZE: &str = "Enlarge the frame before presenting it.";

pub(in crate::table::share) fn premultiply(source: DynamicImage) -> Result<Pixmap, String> {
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

pub(super) fn canvas(size: [u32; 2]) -> Result<Pixmap, String> {
    canvas_at(size, 1.)
}

pub(super) fn canvas_at(size: [u32; 2], fraction: f64) -> Result<Pixmap, String> {
    let [w, h] = canvas_size(size, fraction);
    matte(w, h)
}

pub(super) fn canvas_size([w, h]: [u32; 2], fraction: f64) -> [u32; 2] {
    // Fit a landscape or portrait canvas inside full HD, preserving aspect.
    let scale = fraction * (1920.0 / w.max(h) as f64).min(1080.0 / w.min(h) as f64);
    [
        (w as f64 * scale).round() as u32,
        (h as f64 * scale).round() as u32,
    ]
}

/// An empty picture the size of a thumbnail, for a film's still.
pub(super) fn small(canvas: &Pixmap, divisor: u32) -> Result<Pixmap, String> {
    matte(
        canvas.width().div_ceil(divisor),
        canvas.height().div_ceil(divisor),
    )
}

/// A small comparison for GM previews. Sample only the completed public frame.
/// `divisor` is 8 for a library row and 2 for a picture shown large.
pub(super) fn thumbnail(
    canvas: &Pixmap,
    divisor: u32,
    under: Option<Pixmap>,
) -> Result<Vec<u8>, String> {
    let mut small = match under {
        Some(under) => under,
        None => small(canvas, divisor)?,
    };
    let paint = PixmapPaint {
        quality: FilterQuality::Bilinear,
        ..Default::default()
    };
    small.draw_pixmap(
        0,
        0,
        canvas.as_ref(),
        &paint,
        Transform::from_scale(1. / divisor as f32, 1. / divisor as f32),
        None,
    );
    encode(small)
}

/// Card pixels never include the original file, metadata or transparent RGB.
/// Bound both axes, including for a 1-pixel-wide portrait.
pub(super) fn card(source: &Pixmap) -> Result<Vec<u8>, String> {
    rendition(source, false)
}

pub(super) fn artwork(source: &Pixmap) -> Result<Vec<u8>, String> {
    if !source.pixels().iter().any(|p| p.alpha() < 255)
        || !source.pixels().iter().any(|p| p.alpha() > 0)
    {
        return Err("Choose a transparent PNG with visible artwork.".into());
    }
    rendition(source, true)
}

fn rendition(source: &Pixmap, transparent: bool) -> Result<Vec<u8>, String> {
    let scale = (512. / source.width().max(source.height()) as f32).min(1.);
    let size = |n| ((n as f32 * scale).round() as u32).max(1);
    let (w, h) = (size(source.width()), size(source.height()));
    let mut image = if transparent {
        Pixmap::new(w, h).ok_or(INVALID_SIZE)?
    } else {
        matte(w, h)?
    };
    image.draw_pixmap(
        0,
        0,
        source.as_ref(),
        &PixmapPaint {
            quality: FilterQuality::Bilinear,
            ..Default::default()
        },
        Transform::from_scale(
            w as f32 / source.width() as f32,
            h as f32 / source.height() as f32,
        ),
        None,
    );
    if transparent {
        encode_overlay(image)
    } else {
        encode(image)
    }
}

/// A video background is approved for standalone viewing. Only the same
/// public, fully redacted layers are composited above it on the display.
pub(super) fn encode_overlay(mut canvas: Pixmap) -> Result<Vec<u8>, String> {
    for pixel in canvas.data_mut().as_chunks_mut::<4>().0 {
        let a = u32::from(pixel[3]);
        if a == 0 {
            pixel[..3].fill(0);
        } else if a != 255 {
            for c in &mut pixel[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    let mut png = vec![];
    PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub)
        .write_image(
            canvas.data(),
            canvas.width(),
            canvas.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|_| "Could not encode the scene overlay.")?;
    Ok(png)
}

pub(in crate::table::share) fn encode(canvas: Pixmap) -> Result<Vec<u8>, String> {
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

fn bounds([w, h]: [u32; 2], item: &SceneItem) -> [u32; 4] {
    let [left, top, width, height] = item.rect;
    // Round each edge once so adjacent tiles meet at exactly the same pixel.
    let x = |n: f64| (n * w as f64).round() as u32;
    let y = |n: f64| (n * h as f64).round() as u32;
    let (right, bottom) = (x(left + width), y(top + height));
    let (x, y) = (x(left), y(top));
    [x, y, right - x, bottom - y]
}

/// The approved composition uses these edges, independently of preview,
/// thumbnail or motion sampling resolution.
pub(super) fn frame_size(canvas: [u32; 2], item: &SceneItem) -> [u32; 2] {
    let [_, _, width, height] = bounds(canvas_size(canvas, 1.), item);
    [width, height]
}

pub(super) fn fit_scale(item: &SceneItem, [width, height]: [f64; 2], [w, h]: [u32; 2]) -> f64 {
    let x = f64::from(w) / width;
    let y = f64::from(h) / height;
    let zoom = item.view.as_ref().map_or(1.0, |v| v.zoom);
    zoom * if item.fit == "cover" {
        x.max(y)
    } else {
        x.min(y)
    }
}

/// The frame of an item, and the part of it inside a border, in the pixels of
/// a picture this size.
pub(super) fn frame(size: [u32; 2], item: &SceneItem) -> [[i32; 4]; 2] {
    let whole @ [x, y, w, h] = bounds(size, item).map(|n| n as i32);
    let edge = match &item.style {
        Some(style) if border_color(&style.border).is_some() => BORDER as i32,
        _ => 0,
    };
    let inside = [x + edge, y + edge, w - 2 * edge, h - 2 * edge];
    [whole, inside]
}

/// Where a picture of this size goes in the frame of an item.
pub(super) fn placement(size: [u32; 2], item: &SceneItem, picture: [f64; 2]) -> [f64; 3] {
    let [_, _, w, h] = bounds(size, item);
    let view = Viewport::new(item, picture, [w, h]);
    [view.x, view.y, view.scale]
}

/// An empty tile, for a layer that is not drawn on the picture below it.
pub(super) fn clear_tile(size: [u32; 2], item: &SceneItem) -> Result<Tile, String> {
    let [x, y, w, h] = bounds(size, item);
    let image = Pixmap::new(w, h).ok_or(INVALID_SIZE)?;
    Ok(Tile { image, x, y })
}

pub(super) fn tile(canvas: &Pixmap, item: &SceneItem) -> Result<Tile, String> {
    let [x, y, w, h] = bounds([canvas.width(), canvas.height()], item);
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

const BORDER: f32 = 5.;

fn border_color(border: &str) -> Option<[u8; 3]> {
    match border {
        "gold" => Some([232, 183, 93]),
        "white" => Some([249, 249, 249]),
        _ => None,
    }
}

impl Tile {
    pub fn bounds(&self) -> [u32; 4] {
        [self.x, self.y, self.image.width(), self.image.height()]
    }

    pub(super) fn border(&mut self, border: &str) {
        self.scaled_border(border, 1.);
    }

    pub(super) fn scaled_border(&mut self, border: &str, scale: f32) {
        let Some(color) = border_color(border) else {
            return;
        };
        let mut paint = Paint::default();
        paint.set_color_rgba8(color[0], color[1], color[2], 255);
        let (w, h) = (self.image.width() as f32, self.image.height() as f32);
        let edge = (BORDER * scale).max(1.);
        for [x, y, width, height] in [
            [0., 0., w, edge],
            [0., h - edge, w, edge],
            [0., 0., edge, h],
            [w - edge, 0., edge, h],
        ] {
            if let Some(rect) = tiny_skia::Rect::from_xywh(x, y, width, height) {
                self.image
                    .fill_rect(rect, &paint, Transform::identity(), None);
            }
        }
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
        let frame = Viewport::new(
            item,
            size(source),
            [self.image.width(), self.image.height()],
        );
        frame.paint(&mut self.image, source);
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

fn size(source: &Pixmap) -> [f64; 2] {
    [source.width().into(), source.height().into()]
}

/// Two neighbouring pixels of a source, and how much of the second to use in
/// parts of 256.
struct Sample {
    at: usize,
    near: usize,
    far: usize,
    part: u32,
}

fn blend_row(pixels: &mut [u8], columns: &[Sample], [upper, lower]: [&[u8]; 2], down: u32) {
    let texel = |line: &[u8], at: usize| -> [u8; 4] {
        let at = at * 4;
        [line[at], line[at + 1], line[at + 2], line[at + 3]]
    };
    for (pixel, column) in pixels.as_chunks_mut::<4>().0.iter_mut().zip(columns) {
        let across = column.part;
        let mix = |line| {
            let (near, far) = (texel(line, column.near), texel(line, column.far));
            std::array::from_fn::<u32, 4, _>(|n| {
                u32::from(near[n]) * (256 - across) + u32::from(far[n]) * across
            })
        };
        let (upper, lower) = (mix(upper), mix(lower));
        let color: [u32; 4] =
            std::array::from_fn(|n| (upper[n] * (256 - down) + lower[n] * down + 0x8000) >> 16);
        // Colours are stored with their alpha already in them.
        let under = 255 - color[3];
        for (value, color) in pixel.iter_mut().zip(color) {
            *value = (color + (u32::from(*value) * under + 127) / 255).min(255) as u8;
        }
    }
}

/// Half as large in both directions. Each pixel is the average of four.
pub(super) fn halved(picture: &Pixmap) -> Option<Pixmap> {
    let (width, height) = (picture.width() as usize, picture.height() as usize);
    let mut small = Pixmap::new(picture.width().div_ceil(2), picture.height().div_ceil(2))?;
    let row = small.width() as usize * 4;
    let line = |y: usize| &picture.data()[y * width * 4..(y + 1) * width * 4];
    for (y, pixels) in small.data_mut().chunks_exact_mut(row).enumerate() {
        let (upper, lower) = (line(y * 2), line((y * 2 + 1).min(height - 1)));
        for (x, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let (a, b) = (x * 8, (x * 2 + 1).min(width - 1) * 4);
            for (n, value) in pixel.iter_mut().enumerate() {
                let sum = [upper[a + n], upper[b + n], lower[a + n], lower[b + n]]
                    .into_iter()
                    .map(u16::from)
                    .sum::<u16>();
                *value = ((sum + 2) / 4) as u8;
            }
        }
    }
    Some(small)
}

impl Viewport {
    fn new(item: &SceneItem, [width, height]: [f64; 2], [w, h]: [u32; 2]) -> Self {
        let scale = fit_scale(item, [width, height], [w, h]);
        let (w, h) = (w as f64, h as f64);
        // A map that moves by whole pixels looks the same wherever it is, so
        // a TV can slide it instead of getting every pixel of it again.
        let map = matches!(item.kind.as_str(), "map" | "battle");
        let place = |at: f64| if map { at.round() } else { at };
        let [cx, cy] = item.view.as_ref().map_or([0.5, 0.5], |v| v.center);
        // Match the scene editor when a crop is resized or the canvas
        // rotates. Maps intentionally allow free panning past their edges.
        let focus = |point: f64, fraction: f64| {
            let edge = fraction.min(1.) / 2.;
            if matches!(item.kind.as_str(), "image" | "portrait") {
                point.clamp(edge, 1. - edge)
            } else {
                point
            }
        };
        Self {
            x: place(w * 0.5 - width * focus(cx, w / (width * scale)) * scale),
            y: place(h * 0.5 - height * focus(cy, h / (height * scale)) * scale),
            width,
            height,
            scale,
        }
    }

    /// Draw the source over a tile. It is only ever moved and scaled, so this
    /// is several times faster than a general transform, and several threads
    /// each draw some of the rows.
    fn paint(&self, tile: &mut Pixmap, source: &Pixmap) {
        let columns = self.samples(self.x, tile.width(), source.width());
        let rows = self.samples(self.y, tile.height(), source.height());
        let (Some(first), Some(top)) = (columns.first(), rows.first()) else {
            return;
        };
        let (left, stride) = (first.at * 4, tile.width() as usize * 4);
        let lines: Vec<_> = tile
            .data_mut()
            .chunks_exact_mut(stride)
            .skip(top.at)
            .zip(&rows)
            .map(|(line, row)| (&mut line[left..left + columns.len() * 4], row))
            .collect();
        let wide = source.width() as usize * 4;
        let line = |row: usize| &source.data()[row * wide..(row + 1) * wide];
        let mut lines = lines.into_iter();
        let count = lines.len().div_ceil(16).max(32);
        let bands: Vec<Vec<_>> =
            std::iter::from_fn(|| Some(lines.by_ref().take(count).collect::<Vec<_>>()))
                .take_while(|band| !band.is_empty())
                .collect();
        share_out(bands, |band| {
            for (pixels, row) in band {
                blend_row(pixels, &columns, [line(row.near), line(row.far)], row.part);
            }
        });
    }

    /// Where each pixel along one side of a tile is in the source.
    fn samples(&self, start: f64, tile: u32, source: u32) -> Vec<Sample> {
        // Crop before filtering. A bilinear sample along an edge must not
        // pick up colour from a neighbouring, completely cropped-out pixel.
        let first = (-start / self.scale).floor().max(0.);
        let last = ((f64::from(tile) - start) / self.scale).ceil();
        let last = last.min(source.into()) - 1.;
        (0..tile)
            .filter_map(|at| {
                let middle = (f64::from(at) + 0.5 - start) / self.scale;
                if middle < first || middle >= last + 1. {
                    return None;
                }
                let near = (middle - 0.5).floor();
                Some(Sample {
                    at: at as usize,
                    near: near.clamp(first, last) as usize,
                    far: (near + 1.).clamp(first, last) as usize,
                    part: ((middle - 0.5 - near) * 256.).round() as u32,
                })
            })
            .collect()
    }

    fn project(&self, [x, y]: Point) -> (f32, f32) {
        (
            (self.x + x * self.scale) as f32,
            (self.y + y * self.scale) as f32,
        )
    }

    fn pin(&self, [x, y]: Point) -> Option<(f32, f32)> {
        ((0.0..=self.width).contains(&x) && (0.0..=self.height).contains(&y))
            .then(|| self.project([x, y]))
    }

    fn append(&self, path: &mut PathBuilder, vertices: &[Point]) {
        let (x, y) = self.project(vertices[0]);
        path.move_to(x, y);
        for &p in &vertices[1..] {
            let (x, y) = self.project(p);
            path.line_to(x, y);
        }
    }

    fn annotate(&self, tile: &mut Pixmap, annotations: Annotations<'_>) {
        let identity = Transform::identity();
        let mut captions = Vec::new();
        for (items, closed, style) in [
            (annotations.territories, true, &STYLES.territory),
            (annotations.routes, false, &STYLES.route),
        ] {
            for item in items {
                let color = item.color;
                let Ok(shape) = Shape::prepare(item.points, [self.width, self.height], closed)
                else {
                    continue;
                };
                let mut outline = PathBuilder::new();
                if closed || shape.strokes.is_none() {
                    self.append(&mut outline, &shape.points);
                }
                if closed {
                    outline.close();
                }
                let path = outline.finish();
                if closed && let Some(path) = &path {
                    tile.fill_path(
                        path,
                        &path_paint(color, style.fill_opacity),
                        FillRule::EvenOdd,
                        identity,
                        None,
                    );
                    if let Some(label) = item.label
                        && let Some((x, y)) = centroid(&shape.points).map(|p| self.project(p))
                        && (0.0..tile.width() as f32).contains(&x)
                    {
                        captions.push((label, x, y));
                    }
                }
                let outline = if let Some(strokes) = &shape.strokes {
                    let mut strokes_path = PathBuilder::new();
                    for part in strokes {
                        self.append(&mut strokes_path, part);
                    }
                    strokes_path.finish()
                } else {
                    path
                };
                if let Some(path) = outline {
                    let stroke = Stroke {
                        // Two reference pixels per map CSS pixel.
                        width: style.weight * 2.,
                        line_cap: LineCap::Round,
                        line_join: LineJoin::Round,
                        ..Default::default()
                    };
                    tile.stroke_path(
                        &path,
                        &path_paint(color, style.opacity),
                        &stroke,
                        identity,
                        None,
                    );
                }
            }
        }
        for (label, x, y) in captions {
            text::territory_caption(tile, label, x, y);
        }
        for Annotation {
            source: pin,
            color,
            points,
            label,
            links_map,
            ..
        } in annotations.pins
        {
            let Some((x, y)) = self.pin(points[0]) else {
                continue;
            };
            if !(0.0..tile.width() as f32).contains(&x) || !(0.0..tile.height() as f32).contains(&y)
            {
                continue;
            }
            let radius = pins::draw(tile, pin, color, x, y, links_map);
            if let Some(label) = label {
                text::pin_caption(tile, label, x, y, radius);
            }
        }
    }
}

/// Project an already shared mark using the exact tile edges and camera used
/// for the screen. Return both the ring position and the source point so a
/// concave territory's centre can be checked against the fog mask as well.
pub(super) fn feature_anchor(
    canvas: [u32; 2],
    item: &SceneItem,
    source: &Pixmap,
    kind: Kind,
    points: Vec<Point>,
) -> Option<(Point, Point)> {
    let size = canvas_size(canvas, 1.);
    let [left, top, width, height] = bounds(size, item);
    if width == 0 || height == 0 {
        return None;
    }
    let tile = [f64::from(width), f64::from(height)];
    let view = Viewport::new(item, self::size(source), [width, height]);
    let project = |point| {
        let (x, y) = view.project(point);
        [f64::from(x), f64::from(y)]
    };
    let [x, y] = match kind {
        Kind::Pin => {
            let (x, y) = view.pin(points[0])?;
            [f64::from(x), f64::from(y)]
        }
        Kind::Territory => {
            let shape = Shape::prepare(points, [view.width, view.height], true).ok()?;
            let projected = shape.points.into_iter().map(project).collect();
            centroid(&Shape::prepare(projected, tile, true).ok()?.points)?
        }
        Kind::Route => {
            // Pick a point on a visible stroke. The centre of the bounding
            // box could instead land in fog or between disjoint segments.
            let route = Shape::prepare(points, [view.width, view.height], false).ok()?;
            let strokes = route.strokes.unwrap_or_else(|| vec![route.points]);
            let ([ax, ay], [bx, by]) = strokes
                .iter()
                .flat_map(|path| path.windows(2))
                .filter_map(|edge| super::paths::segment(project(edge[0]), project(edge[1]), tile))
                .max_by_key(|([x, y], [u, v])| ((u - x).hypot(v - y) * 1000.) as u64)?;
            [(ax + bx) / 2., (ay + by) / 2.]
        }
    };
    if !(0.0..tile[0]).contains(&x) || !(0.0..tile[1]).contains(&y) {
        return None;
    }
    Some((
        [
            (f64::from(left) + x) / f64::from(size[0]),
            (f64::from(top) + y) / f64::from(size[1]),
        ],
        [(x - view.x) / view.scale, (y - view.y) / view.scale],
    ))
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
fn centroid(points: &[Point]) -> Option<Point> {
    let (mut x, mut y, mut area) = (0.0, 0.0, 0.0);
    let &[mut ax, mut ay] = points.last()?;
    for &[bx, by] in points {
        let cross = ax * by - bx * ay;
        x += (ax + bx) * cross;
        y += (ay + by) * cross;
        area += cross;
        (ax, ay) = (bx, by);
    }
    if area.abs() < f64::EPSILON {
        return None;
    }
    Some([x / (3.0 * area), y / (3.0 * area)])
}

fn path_paint(color: u32, opacity: f32) -> Paint<'static> {
    rgba(color, (opacity * 255.).round() as u8)
}

pub(super) fn rgba(color: u32, alpha: u8) -> Paint<'static> {
    let mut paint = Paint::default();
    paint.set_color_rgba8((color >> 16) as u8, (color >> 8) as u8, color as u8, alpha);
    paint
}

/// Keep links separate from the public geometry. Use the final shape indexes,
/// since both permissions and invalid coordinates can remove earlier marks.
pub(super) fn editor_overlay(
    source: &Pixmap,
    annotations: Annotations<'_>,
) -> (Value, Map<String, Value>, Hidden) {
    let mut hidden = annotations.hidden;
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
        let Some((x, y)) = view.pin(pin.points[0]) else {
            hidden.add(Reason::Outside, Kind::Pin);
            continue;
        };
        let mut point = json!({"x":x, "y":y, "color":format!("#{:06x}",pin.color)});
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
    fn vertices(points: &[Point]) -> Vec<Value> {
        points.iter().map(|[x, y]| json!({"x":x, "y":y})).collect()
    }
    let mut paths = |items: Vec<Annotation<'_>>, kind: Kind| {
        let territory = kind == Kind::Territory;
        let mut shapes = Vec::new();
        for path in items {
            let color = path.color;
            let geometry = match Shape::prepare(path.points, [view.width, view.height], territory) {
                Ok(shape) => shape,
                Err(reason) => {
                    hidden.add(reason, kind);
                    continue;
                }
            };
            let mut shape =
                json!({"points":vertices(&geometry.points),"color":format!("#{color:06x}")});
            if let Some(parts) = geometry.strokes {
                shape["strokes"] =
                    Value::Array(parts.iter().map(|p| Value::Array(vertices(p))).collect());
            }
            if territory {
                if let Some([x, y]) = centroid(&geometry.points) {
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
            {
                navigation.insert(format!("route:{}", shapes.len()), json!({"label":name}));
            }
            shapes.push(shape);
        }
        shapes
    };
    let routes = paths(annotations.routes, Kind::Route);
    let territories = paths(annotations.territories, Kind::Territory);
    (
        json!({"pins":pins,"routes":routes,"territories":territories}),
        navigation,
        hidden,
    )
}
