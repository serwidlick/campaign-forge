//! The portrait and name tag of a combatant's token.
//!
//! Both need Show on screen. The portrait comes from the linked page, so it
//! also needs the name on the screen to be that page's own: a display name
//! such as "Hooded figure" must not arrive with the face it is hiding.
use std::sync::Arc;

use image::{
    RgbaImage,
    imageops::{self, FilterType},
};
use tiny_skia::{
    FillRule, FilterQuality, IntRect, IntSize, Paint, PathBuilder, Pattern, Pixmap, SpreadMode,
    Transform,
};

use super::raster::{self, rgba};
use super::text::{self, Style};
use super::*;
use crate::storage::side_by_side::side_by_side;

/// Sharp enough for a token that fills a third of a full-HD screen.
const FACE: u32 = 320;
const INK: u32 = 0x0e_0f_13;
/// The widest tag, in squares of the grid.
const WIDEST: f32 = 3.0;

/// The picture of a page a combatant is linked to. The name can be private.
/// It only tells a shortened name from a disguise and is never drawn.
pub(super) struct Likeness {
    pub path: String,
    pub name: String,
}

impl Likeness {
    pub(super) fn of(meta: &ElementMeta) -> Option<Self> {
        if withheld(meta) || super::super::theories::kept_from_screens(&meta.kind, &meta.extra) {
            return None;
        }
        let path = meta.extra.get("portrait").and_then(Value::as_str)?;
        (!path.is_empty()).then(|| Self {
            path: path.to_owned(),
            name: meta.name.clone(),
        })
    }
}

/// Whether a save of this page can change how its token looks.
pub(crate) fn looks_differ(a: &ElementMeta, b: &ElementMeta) -> bool {
    let look = |meta| Likeness::of(meta).map(|l| (l.path, l.name));
    look(a) != look(b)
}

/// "Kit" and "Kit Vale" are both Kit Vale, and "Glass Crab 2" is a Glass
/// Crab. A name with any other word in it may be hiding who this is.
/// `screenNameMatches` in encounter-model.ts explains the same rule to the GM.
pub(super) fn own_name(shown: &str, page: &str) -> bool {
    let words = |text: &str| -> Vec<String> {
        text.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_owned)
            .collect()
    };
    let known = words(page);
    let mut named = false;
    for word in words(shown) {
        if known.contains(&word) {
            named = true;
        } else if !word.chars().all(char::is_numeric) {
            return false;
        }
    }
    named
}

#[derive(Clone)]
pub(super) struct Face {
    pub digest: [u8; 32],
    /// Only when the board is about to be drawn.
    pub pixels: Option<Arc<Pixmap>>,
}

impl Sources {
    /// Check the portraits of one board and, to draw it, load them. They
    /// follow the rules of a portrait the GM puts on a screen by itself. One
    /// that cannot be shown is left out, and its token keeps the initial.
    ///
    /// A TV checks its sources every few seconds, so every protected file is
    /// compared once for the whole board and not once for each token.
    pub(super) fn faces(
        &self,
        state: &AppState,
        paths: &HashSet<String>,
        draw: bool,
    ) -> Result<HashMap<String, Face>, String> {
        let paths: Vec<_> = paths.iter().collect();
        let read = side_by_side(&paths, 1, |path| {
            let bytes = scenes::read_source(state, path).ok()?;
            let digest: [u8; 32] = Sha256::digest(&bytes).into();
            // Decoding needs no permission. Nothing is drawn before the
            // comparison below, and a cached face still goes through it.
            let pixels = draw
                .then(|| state.scene_faces.get(digest, || face(&bytes)).ok())
                .flatten();
            Some((bytes.len(), Face { digest, pixels }))
        });
        let mut sizes = Vec::new();
        let mut faces = HashMap::new();
        for (path, face) in paths.into_iter().zip(read) {
            if let Some((size, face)) = face {
                sizes.push(size);
                faces.insert(path.clone(), face);
            }
        }
        if faces.is_empty() {
            return Ok(faces);
        }
        // Look through the imports once for the whole board. A large folder
        // walked again for every portrait would hold up each turn.
        let Ok(imported) = scenes::screen_media_digests(state, &sizes) else {
            return Ok(HashMap::new());
        };
        faces.retain(|_, face| {
            !imported.contains(&face.digest)
                && !self.originals.iter().any(|(_, d)| *d == face.digest)
        });
        for asset in &self.protected {
            let Some(digest) = scenes::asset_digest(state, &asset.path, &sizes)? else {
                continue;
            };
            // Pages can share one portrait. The same bytes in another file or
            // another role belong to something the GM has not chosen to show.
            faces.retain(|path, face| {
                face.digest != digest
                    || (asset.selectable && asset.field == "portrait" && asset.path == *path)
            });
        }
        Ok(faces)
    }
}

/// The middle square of a portrait, as on the GM's own battle map.
fn face(bytes: &[u8]) -> Result<Pixmap, String> {
    const UNREADABLE: &str = "This portrait cannot be drawn.";
    let source = raster::premultiply(scenes::decode(bytes)?)?;
    let side = source.width().min(source.height());
    let square = IntRect::from_xywh(
        ((source.width() - side) / 2) as i32,
        ((source.height() - side) / 2) as i32,
        side,
        side,
    )
    .and_then(|rect| source.clone_rect(rect))
    .ok_or(UNREADABLE)?;
    resize(&square, side.min(FACE)).ok_or_else(|| UNREADABLE.into())
}

/// Average the pixels when shrinking. Sampling a few of them, as the drawing
/// code does, turns a face the size of a token into noise.
fn resize(square: &Pixmap, side: u32) -> Option<Pixmap> {
    let image = RgbaImage::from_raw(square.width(), square.height(), square.data().to_vec())?;
    let small = imageops::resize(&image, side, side, FilterType::Triangle);
    Pixmap::from_vec(small.into_raw(), IntSize::from_wh(side, side)?)
}

/// Fill a disc with a face.
pub(super) fn portrait(tile: &mut Pixmap, face: &Pixmap, [x, y]: [f32; 2], radius: f32, alpha: u8) {
    let side = ((radius * 2.0).ceil() as u32).clamp(1, face.width());
    let Some(small) = resize(face, side) else {
        return;
    };
    let scale = radius * 2.0 / side as f32;
    let paint = Paint {
        shader: Pattern::new(
            small.as_ref(),
            SpreadMode::Pad,
            FilterQuality::Bilinear,
            f32::from(alpha) / 255.0,
            Transform::from_row(scale, 0.0, 0.0, scale, x - radius, y - radius),
        ),
        ..Paint::default()
    };
    if let Some(disc) = PathBuilder::from_circle(x, y, radius) {
        tile.fill_path(
            &disc,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
}

/// The largest text that fits, cut at a word when none does.
fn fit(name: &str, cell: f32, room: f32) -> Option<(String, f32)> {
    let fits = |text: &str, size: f32| text::measure(text, size) <= room;
    for part in [0.3, 0.26, 0.22] {
        if fits(name, cell * part) {
            return Some((name.to_owned(), cell * part));
        }
    }
    let size = cell * 0.26;
    let cut = |end: usize| format!("{}…", name[..end].trim_end());
    let ends = |word: bool| {
        name.char_indices()
            .filter(move |(_, c)| !word || c.is_whitespace())
            .map(|(at, _)| at)
            .filter(|at| *at > 0)
    };
    [true, false]
        .into_iter()
        .find_map(|word| ends(word).map(cut).rfind(|text| fits(text, size)))
        .map(|text| (text, size))
}

/// The name under a token, and where in its frame it goes. `gap` is how many
/// squares away the next named token in the same row is: two long names side
/// by side must not overlap.
pub(super) fn tag(
    [width, height]: [f32; 2],
    name: &str,
    [x, y]: [f32; 2],
    cell: f32,
    gap: Option<i64>,
    faded: bool,
) -> Option<(Pixmap, [i32; 2])> {
    // A token cut off by the frame has no tag stuck to the edge.
    if !(0.0..width).contains(&x) || !(0.0..height).contains(&y) {
        return None;
    }
    let pad = cell * 0.1;
    let widest = gap.map_or(WIDEST, |squares| WIDEST.min(squares as f32)) * cell - cell * 0.05;
    let (name, size) = fit(name, cell, widest.min(width) - pad * 2.0)?;
    // Smaller than this is a smudge, not a name.
    if size < 6.0 {
        return None;
    }
    let (w, h) = (text::measure(&name, size) + pad * 2.0, size * 1.25);
    // On whole pixels, so the same tag is the same picture on every square.
    let left = (x - w / 2.0).clamp(0.0, (width - w).max(0.0)).round();
    // Low enough to leave the face clear. It just touches the square below.
    let top = (y + cell * 0.66 - h)
        .clamp(0.0, (height - h).max(0.0))
        .round();
    let mut tile = Pixmap::new(w.ceil() as u32 + 1, h.ceil() as u32 + 1)?;
    if let Some(plate) = raster::rounded_rect(0.0, 0.0, w, h, h * 0.3) {
        tile.fill_path(
            &plate,
            &rgba(INK, if faded { 150 } else { 225 }),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
    let ink = if faded {
        [150, 150, 150]
    } else {
        [249, 249, 249]
    };
    text::line(
        &mut tile,
        &name,
        size,
        pad,
        (h - size) / 2.0 - size * 0.06,
        Style::Label(ink),
    );
    Some((tile, [left as i32, top as i32]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The editor explains the same rule, so both sides read one list.
    #[test]
    fn a_shortened_name_keeps_the_portrait_and_a_disguise_does_not() {
        let cases: Vec<(String, String, bool)> =
            serde_json::from_str(include_str!("../../../../../tests/screen-names.json")).unwrap();
        assert!(cases.len() > 10);
        for (shown, page, expected) in cases {
            assert_eq!(own_name(&shown, &page), expected, "{shown:?} for {page:?}");
        }
    }

    #[test]
    fn a_name_shrinks_then_is_cut_at_a_word_then_at_a_letter() {
        let room = |name: &str, squares: f32| fit(name, 100.0, squares * 100.0).unwrap();
        let (name, largest) = room("Kit Vale", 3.0);
        assert_eq!(name, "Kit Vale");
        let (name, size) = room("Mooring Golem", 1.6);
        assert_eq!(name, "Mooring Golem");
        assert!(size < largest);
        assert_eq!(room("Mooring Golem", 1.2).0, "Mooring…");
        let (cut, size) = room("Mooring Golem", 0.7);
        assert!(cut.starts_with("Mo") && cut.ends_with('…'), "{cut}");
        assert!(text::measure(&cut, size) <= 70.0);
        assert!(fit("Mooring Golem", 100.0, 5.0).is_none());
    }

    #[test]
    fn a_face_is_the_middle_square_and_hides_colour_under_clear_pixels() {
        let mut png = std::io::Cursor::new(Vec::new());
        RgbaImage::from_fn(60, 20, |x, _| {
            image::Rgba(match x {
                0..20 => [255, 0, 0, 255],
                20..40 => [0, 200, 0, 255],
                _ => [0, 0, 255, 0],
            })
        })
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
        let face = face(png.get_ref()).unwrap();
        assert_eq!((face.width(), face.height()), (20, 20));
        assert!(
            face.pixels()
                .iter()
                .all(|p| p.green() == 200 && p.red() == 0)
        );
    }
}
