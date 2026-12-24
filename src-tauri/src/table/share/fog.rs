//! The public map is a new document and a freshly encoded image. A
//! projection never contains the original path, reveal geometry or metadata.
use std::collections::HashSet;

use super::{Viewer, audience_matches, drawing, map};
use crate::storage::{
    AppState, ElementMeta, Extra, TableEntry,
    fog::{INVALID, Mask, Point, dimensions},
    scenes,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tiny_skia::{FillRule, PathBuilder, Transform};

pub(crate) const PREFIX: &str = "assets/revealed/";

pub(super) fn digest(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut result = [0; 32];
    for (index, byte) in result.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(result)
}

pub(super) fn published<D: AsRef<str>>(
    state: &AppState,
    meta: &ElementMeta,
    read_digest: impl FnOnce() -> Option<D>,
    viewer: Option<&Viewer<'_>>,
) -> Option<Mask> {
    if meta.kind != "map"
        || super::gm_only(&meta.kind, &meta.extra)
        || !audience_matches(&meta.extra, viewer)
    {
        return None;
    }
    let mask = Mask::read(&meta.extra).ok()?;
    if !mask.published {
        return None;
    }
    // A scene scan considers every possible map link. Only read and hash
    // the underlying image if this viewer could see its published mask.
    let digest = read_digest()?;
    let digest = digest.as_ref();
    (mask.image_digest == digest
        && state.fog_image_size(&meta.extra, digest)? == dimensions(&meta.extra).ok()?)
    .then_some(mask)
}

/// Where players fetch the protected picture. The address changes with
/// everything painted into the picture and with nothing else, so it does
/// not reveal an edit to the parts of the map that stay with the GM.
pub(super) fn reference(meta: &ElementMeta, mask: &Mask) -> String {
    let mut key = Sha256::new();
    key.update(b"revealed-map-v2");
    key.update(
        json!([
            meta.id,
            mask.image_digest,
            mask.revealed,
            meta.extra.get("width"),
            meta.extra.get("height"),
            drawing::revealed(&meta.extra, mask),
        ])
        .to_string(),
    );
    format!("{PREFIX}{:x}.png", key.finalize())
}

pub(crate) fn overlay(extra: &Extra, mask: &Mask, visible: &HashSet<String>) -> Extra {
    let Ok(selection) = map::select(extra, Some(mask), scenes::MapAnnotations::all(true), |id| {
        Ok::<_, std::convert::Infallible>(visible.contains(id))
    });
    let mut output = Extra::new();
    for kind in map::Kind::ALL {
        if !extra.get(kind.key()).is_some_and(Value::is_array) {
            continue;
        }
        let safe = selection
            .marks
            .iter()
            .filter(|mark| mark.kind == kind)
            .map(|mark| map::player_mark(kind, mark.source, mark.color, mark.link))
            .collect();
        output.insert(kind.key().into(), Value::Array(safe));
    }
    output
}

/// The fields of a protected map that players receive, without its picture.
pub(super) fn public_fields(extra: &Extra, mask: &Mask, visible: &HashSet<String>) -> Extra {
    let mut clean = overlay(extra, mask, visible);
    for key in ["width", "height", "fit"] {
        if let Some(value) = extra.get(key).filter(|v| {
            if key == "fit" {
                v.is_string()
            } else {
                v.is_number()
            }
        }) {
            clean.insert(key.into(), value.clone());
        }
    }
    if let Some(scale) = extra.get("scale") {
        clean.insert(
            "scale".into(),
            Value::Object(map::display_fields(
                scale,
                &["unit"],
                &["pixels", "distance"],
            )),
        );
    }
    clean.insert("shared".into(), json!(true));
    clean
}

pub(super) fn project(entry: &mut TableEntry, mask: &Mask, visible: &HashSet<String>) {
    let meta = &mut entry.summary.meta;
    let path = reference(meta, mask);
    let mut clean = public_fields(&meta.extra, mask, visible);
    clean.insert("image".into(), json!(path));
    meta.extra = clean;
    meta.path.clear();
}

// A subpixel hole can fall between all of the rasteriser's samples.
// Exclude every cell whose interior a segment crosses, in the original
// f64 coordinates. Edges exactly on grid lines leave adjacent cells intact.
// The masks have already been checked against the bounds of this buffer.
fn cover_edges(coverage: &mut tiny_skia::Mask, ring: &[Point]) {
    let width = coverage.width() as usize;
    let bytes = coverage.data_mut();
    for (a, b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
        let ([x0, y0], [x1, y1]) = if a[1] <= b[1] { (*a, *b) } else { (*b, *a) };
        let at = |y: f64| {
            if y <= y0 {
                x0
            } else if y >= y1 {
                x1
            } else {
                x0 + (x1 - x0) * ((y - y0) / (y1 - y0))
            }
        };
        for y in y0.floor() as usize..y1.ceil() as usize {
            let left = at(y as f64);
            let right = at((y + 1) as f64);
            let start = left.min(right).floor() as usize;
            let end = left.max(right).ceil() as usize;
            bytes[y * width + start..y * width + end].fill(0);
        }
    }
}

pub(crate) fn pixels(
    mask: &Mask,
    size: [u32; 2],
    bytes: &[u8],
) -> Result<tiny_skia::Pixmap, String> {
    render(mask, size, bytes, &[])
}

/// The picture with `shapes` drawn on it and everything unrevealed covered.
/// The shapes go on first, so the matte covers them like the artwork: a
/// wall shows as far as the reveal reaches and never over hidden ground.
fn render(
    mask: &Mask,
    size: [u32; 2],
    bytes: &[u8],
    shapes: &[drawing::Shape],
) -> Result<tiny_skia::Pixmap, String> {
    if format!("{:x}", Sha256::digest(bytes)) != mask.image_digest {
        return Err(INVALID.into());
    }
    mask.validate(size)?;
    let image = scenes::decode(bytes)?;
    let (w, h) = (image.width(), image.height());
    if size != [w, h] {
        return Err(INVALID.into());
    }
    let mut coverage = tiny_skia::Mask::new(w, h).ok_or(INVALID)?;
    for region in &mask.revealed {
        let mut builder = PathBuilder::new();
        for ring in std::iter::once(&region.outer).chain(&region.holes) {
            builder.move_to(ring[0][0] as f32, ring[0][1] as f32);
            for [x, y] in &ring[1..] {
                builder.line_to(*x as f32, *y as f32);
            }
            builder.close();
        }
        coverage.fill_path(
            &builder.finish().ok_or(INVALID)?,
            FillRule::EvenOdd,
            true,
            Transform::identity(),
        );
    }
    for region in &mask.revealed {
        cover_edges(&mut coverage, &region.outer);
        for hole in &region.holes {
            cover_edges(&mut coverage, hole);
        }
    }
    let mut output = super::scene::raster::premultiply(image)?;
    drawing::paint(&mut output, shapes, Transform::identity(), None);
    // Never crop, scale, interpolate or encode before replacing covered RGB.
    // A partially covered edge receives exactly the same opaque matte.
    for (rgba, a) in output
        .data_mut()
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(coverage.data())
    {
        if *a != 255 {
            rgba.copy_from_slice(&[16, 18, 24, 255]);
        }
    }
    Ok(output)
}

/// The picture players are given for a fogged map, with the map's public
/// drawings painted under the fog. No drawing is sent to them as a shape.
pub(crate) fn png(
    mask: &Mask,
    size: [u32; 2],
    bytes: &[u8],
    map: &Extra,
) -> Result<Vec<u8>, String> {
    super::scene::raster::encode(render(mask, size, bytes, &drawing::public(map))?)
}

pub(crate) fn asset(
    state: &AppState,
    path: &str,
    viewer: Option<&Viewer<'_>>,
) -> Result<Vec<u8>, String> {
    let _permit = state
        .scene_renders
        .try_acquire()
        .map_err(|_| "The host is rendering two pictures. Try again.")?;
    let lookup = || {
        state.refresh_table().map_err(|_| INVALID)?;
        state
            .table_entries()
            .map_err(|_| INVALID)?
            .into_iter()
            .find_map(|entry| {
                if entry.duplicate {
                    return None;
                }
                let mask = published(
                    state,
                    &entry.summary.meta,
                    || entry.image_digest.as_deref(),
                    viewer,
                )?;
                (reference(&entry.summary.meta, &mask) == path).then_some((entry, mask))
            })
            .ok_or(INVALID)
    };
    let (entry, mask) = lookup()?;
    let fields = &entry.summary.meta.extra;
    let bytes = scenes::read_source(
        state,
        fields.get("image").and_then(Value::as_str).ok_or(INVALID)?,
    )?;
    if scenes::matches_screen_media(state, &bytes, None)? {
        return Err(INVALID.into());
    }
    let output = png(&mask, dimensions(fields)?, &bytes, fields)?;
    let (current, _) = lookup()?;
    if current.version != entry.version {
        return Err(INVALID.into());
    }
    Ok(output)
}

/// Reclassification, removal of the source, and a second public reference
/// must not turn a protected file back into a player download.
#[derive(Default)]
pub(super) struct Originals {
    paths: HashSet<String>,
    digests: HashSet<String>,
}

impl Originals {
    pub fn add(&mut self, extra: &Extra, verified: Option<&str>) {
        if let Some(mask) = extra.get("fog") {
            if let Some(image) = extra.get("image").and_then(Value::as_str) {
                self.paths.insert(image.to_lowercase());
            }
            if let Some(hash) = mask.get("imageDigest").and_then(Value::as_str) {
                self.digests.insert(hash.to_lowercase());
            }
            if let Some(hash) = verified {
                self.digests.insert(hash.to_owned());
            }
        }
    }
    fn blocked(&self, path: &str, read: impl FnOnce() -> Result<Option<String>, String>) -> bool {
        path.starts_with(PREFIX)
            || self.paths.contains(&path.to_lowercase())
            || (!self.paths.is_empty() || !self.digests.is_empty())
                && match read() {
                    Ok(Some(digest)) => self.digests.contains(&digest),
                    Ok(None) => false,
                    Err(_) => true,
                }
    }
    pub fn strip(&self, state: &AppState, fields: &mut Extra) {
        for key in ["image", "file", "portrait"] {
            if let Some(path) = fields.get(key).and_then(Value::as_str)
                && self.blocked(path, || {
                    scenes::asset_digest(state, path, &[])
                        .map(|hash| hash.map(|h| scenes::hex_digest(&h)))
                })
            {
                fields.remove(key);
            }
        }
    }
}

/// A new share, a changed file field or restoring an older handout could
/// otherwise republish the original for a GM opening an older host.
pub(crate) fn guard_assets<'a>(
    fields: &Extra,
    entries: impl Iterator<Item = &'a TableEntry>,
    read: impl Fn(&str) -> Result<Option<String>, String>,
) -> Result<(), crate::storage::StorageError> {
    if !super::is_shared(fields)
        || !["image", "portrait", "file"]
            .iter()
            .any(|k| fields.contains_key(*k))
    {
        return Ok(());
    }
    let mut originals = Originals::default();
    for entry in entries.filter(|e| e.summary.meta.extra.contains_key("fog")) {
        let extra = &entry.summary.meta.extra;
        originals.add(extra, entry.image_digest.as_deref());
        if let Some(image) = extra.get("image").and_then(Value::as_str)
            && let Ok(Some(hash)) = read(image)
        {
            originals.digests.insert(hash);
        }
    }
    for key in ["image", "portrait", "file"] {
        if let Some(path) = fields.get(key).and_then(Value::as_str)
            && path
                .split_once(['/', '\\'])
                .is_some_and(|(root, _)| root.eq_ignore_ascii_case("assets"))
            && originals.blocked(path, || read(path))
        {
            return Err(crate::storage::StorageError::InvalidInput("This image belongs to a protected map. Choose a different file before sharing or restoring the page.".into()));
        }
    }
    Ok(())
}

/// A future downgrade understands only `shared`. Refuse activation while
/// another legacy-public page can return these exact bytes, including hard
/// links and copies. Recheck the full file set, before any audience filter.
pub(crate) fn can_protect(state: &AppState, id: &str, bytes: &[u8]) -> Result<(), String> {
    let mut seen = 0;
    let mut aliases = Vec::new();
    state
        .visit_live_elements(|element| {
            if element.meta.id.eq_ignore_ascii_case(id) {
                seen += 1;
            }
            if element.meta.id == id || !super::is_shared(&element.meta.extra) {
                return;
            }
            for key in ["image", "portrait", "file"] {
                if let Some(path) = element.meta.extra.get(key).and_then(Value::as_str)
                    && path
                        .split_once(['/', '\\'])
                        .is_some_and(|(prefix, _)| prefix.eq_ignore_ascii_case("assets"))
                {
                    aliases.push(path.to_owned());
                }
            }
        })
        .map_err(|_| INVALID)?;
    if seen != 1 {
        return Err("Reconcile duplicate map files before enabling fog.".into());
    }
    let hash: [u8; 32] = Sha256::digest(bytes).into();
    for path in aliases {
        if scenes::asset_digest(state, &path, &[bytes.len()])? == Some(hash) {
            return Err(
                "Another shared page uses this source image. Make that page private first.".into(),
            );
        }
    }
    if scenes::matches_screen_media(state, bytes, None)? {
        return Err("Choose an image that is not in the screen picture library.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::fog::Region;
    use std::io::Cursor;

    fn square(start: f64, end: f64) -> Vec<Point> {
        vec![[start, start], [start, end], [end, end], [end, start]]
    }

    fn sample(holes: Vec<Vec<Point>>) -> (Mask, Vec<u8>) {
        let image = image::RgbImage::from_pixel(12, 12, image::Rgb([255, 0, 0]));
        let mut png = Cursor::new(Vec::new());
        image.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let bytes = png.into_inner();
        (
            Mask {
                version: 1,
                published: true,
                image_digest: format!("{:x}", Sha256::digest(&bytes)),
                revealed: vec![Region {
                    outer: square(0., 12.),
                    holes,
                }],
            },
            bytes,
        )
    }

    #[test]
    fn private_and_unpublished_masks_skip_the_image_read() {
        let state = AppState::default();
        let (mask, _) = sample(vec![]);
        let mut meta: ElementMeta = serde_json::from_value(json!({
            "id":"map", "name":"Map", "type":"map", "createdAt":"", "updatedAt":"",
            "width":12, "height":12, "shared":false, "fog":mask, "audience":["gm"]
        }))
        .unwrap();
        let unexpected = || -> Option<String> { panic!("read a private map") };
        assert!(published(&state, &meta, unexpected, None).is_none());
        meta.extra.remove("audience");
        meta.extra.get_mut("fog").unwrap()["published"] = json!(false);
        assert!(!Mask::read(&meta.extra).unwrap().published);
        assert!(published(&state, &meta, unexpected, None).is_none());
        meta.extra.get_mut("fog").unwrap()["published"] = json!(true);
        let mut reads = 0;
        assert!(
            published(
                &state,
                &meta,
                || {
                    reads += 1;
                    Some("changed")
                },
                None
            )
            .is_none()
        );
        assert_eq!(reads, 1);
    }

    #[test]
    fn reject_invalid_fog_rings_before_rendering() {
        for holes in [
            vec![square(1., 7.), square(6., 9.)],
            vec![square(1., 9.), square(2., 4.)],
            vec![square(0., 2.)],
            vec![square(1., 1.)],
            vec![square(1., 13.)],
            vec![vec![[0., 1.], [6., 6.], [1., 6.], [6., 1.]]],
        ] {
            let (mask, bytes) = sample(holes);
            assert!(pixels(&mask, [12, 12], &bytes).is_err());
        }
    }

    #[test]
    fn fog_hides_touched_pixels_even_when_a_hole_falls_between_raster_samples() {
        let (mask, bytes) = sample(vec![square(5.01, 5.025)]);
        let output = pixels(&mask, [12, 12], &bytes).unwrap();
        let pixel = |x: usize, y: usize| &output.data()[(12 * y + x) * 4..(12 * y + x + 1) * 4];
        assert_eq!(pixel(5, 5), [16, 18, 24, 255]);
        assert_eq!(pixel(4, 5), [255, 0, 0, 255]);
        assert_eq!(pixel(0, 0), [255, 0, 0, 255]);
        assert_eq!(pixel(11, 11), [255, 0, 0, 255]);
    }
    #[test]
    fn fog_hides_segments_touching_edges_and_regions_surrounding_holes() {
        let (mask, _) = sample(vec![square(4., 8.)]);
        assert!(!mask.covers(&[[2., 2.], [10., 10.]], false));
        assert!(!mask.covers(&[[3., 4.], [10., 4.]], false));
        assert!(!mask.covers(&[[3., 3.], [0., 3.]], false));
        assert!(!mask.covers(&square(2., 10.), true));
        assert!(!mask.covers(&[[4., 5.]], false));
        assert!(mask.covers(&square(1., 3.), true));
        assert!(mask.covers(&[[2., 2.], [9., 2.], [10., 10.]], false));
    }

    const WALL: [u8; 3] = [0, 0, 255];
    const FOG: [u8; 3] = [16, 18, 24];
    const PAPER: [u8; 3] = [255, 255, 255];

    fn room(x0: f64, y0: f64, x1: f64, y1: f64) -> Region {
        Region {
            outer: vec![[x0, y0], [x0, y1], [x1, y1], [x1, y0]],
            holes: vec![],
        }
    }

    /// A white 40 by 20 map with `revealed` uncovered and `drawings` on it,
    /// as the picture a player is given.
    fn fogged(revealed: Vec<Region>, drawings: Value) -> impl Fn(u32, u32) -> [u8; 3] {
        let image = image::RgbImage::from_pixel(40, 20, image::Rgb(PAPER));
        let mut file = Cursor::new(Vec::new());
        image.write_to(&mut file, image::ImageFormat::Png).unwrap();
        let bytes = file.into_inner();
        let mask = Mask {
            version: 1,
            published: true,
            image_digest: format!("{:x}", Sha256::digest(&bytes)),
            revealed,
        };
        let map: Extra = serde_json::from_value(json!({ "drawings": drawings })).unwrap();
        let shown = png(&mask, [40, 20], &bytes, &map).unwrap();
        let picture = image::load_from_memory(&shown).unwrap().to_rgb8();
        move |x, y| picture.get_pixel(x, y).0
    }

    fn wall(points: &str, width: u32) -> Value {
        json!({ "kind": "wall", "points": points, "color": "#0000ff", "width": width })
    }

    #[test]
    fn a_wall_on_the_edge_of_a_revealed_room_shows_up_to_the_edge_and_no_further() {
        let at = fogged(vec![room(0., 0., 20., 20.)], json!([wall("20,2 20,18", 4)]));
        assert_eq!(at(17, 10), PAPER);
        assert_eq!(at(18, 10), WALL);
        assert_eq!(at(19, 10), WALL, "the half of the wall inside the room");
        assert_eq!(at(20, 10), FOG, "the half over hidden ground is covered");
        assert_eq!(at(21, 10), FOG);

        // A thick wall just inside the edge never paints over the fog.
        let at = fogged(
            vec![room(0., 0., 20., 20.)],
            json!([wall("17,2 17,18", 10)]),
        );
        assert_eq!(at(19, 10), WALL);
        for x in 20..40 {
            assert_eq!(at(x, 10), FOG, "{x}");
        }
    }

    #[test]
    fn a_wall_across_two_revealed_rooms_shows_in_both_and_not_between_them() {
        let across = json!([wall("2,10 18,10", 2)]);
        let at = fogged(
            vec![room(0., 0., 10., 20.), room(10., 0., 20., 20.)],
            across.clone(),
        );
        for x in [3, 9, 10, 16] {
            assert_eq!(at(x, 10), WALL, "{x}");
        }

        let at = fogged(vec![room(0., 0., 8., 20.), room(12., 0., 20., 20.)], across);
        assert_eq!(at(7, 10), WALL);
        for x in 8..12 {
            assert_eq!(at(x, 10), FOG, "the unrevealed gap at {x}");
        }
        assert_eq!(at(12, 10), WALL);
    }

    #[test]
    fn a_perimeter_drawn_as_one_line_shows_on_the_inside_of_its_room() {
        let at = fogged(
            vec![room(10., 5., 30., 15.)],
            json!([wall("10,5 30,5 30,15 10,15 10,5", 4)]),
        );
        assert_eq!(at(20, 4), FOG);
        assert_eq!(at(20, 5), WALL);
        assert_eq!(at(20, 6), WALL);
        assert_eq!(at(20, 7), PAPER);
        assert_eq!(at(9, 10), FOG);
        assert_eq!(at(10, 10), WALL);
        assert_eq!(at(29, 10), WALL);
        assert_eq!(at(30, 10), FOG);
        assert_eq!(at(20, 14), WALL);
        assert_eq!(at(20, 15), FOG);
        assert_eq!(at(20, 10), PAPER);
    }

    #[test]
    fn drawings_in_the_fog_and_gm_only_drawings_are_never_painted_or_sent() {
        let mut secret = wall("5,5 15,5", 4);
        secret["hidden"] = json!(true);
        let drawings = json!([wall("24,2 38,18", 6), secret, {
            "kind": "rect", "points": "22,2 38,18", "color": "#0000ff", "width": 2, "fill": true
        }]);
        let at = fogged(vec![room(0., 0., 20., 20.)], drawings.clone());
        for y in 0..20 {
            for x in 0..40 {
                let expected = if x < 20 { PAPER } else { FOG };
                assert_eq!(at(x, y), expected, "{x},{y}");
            }
        }

        // A fogged map's projection carries no shapes, whatever is revealed.
        let map: Extra = serde_json::from_value(json!({
            "width": 40, "height": 20, "drawings": drawings, "pins": [],
        }))
        .unwrap();
        let mask = Mask {
            version: 1,
            published: true,
            image_digest: "0".repeat(64),
            revealed: vec![room(0., 0., 40., 20.)],
        };
        let sent = overlay(&map, &mask, &HashSet::new());
        assert!(sent.contains_key("pins") && !sent.contains_key(drawing::KEY));
    }
}
