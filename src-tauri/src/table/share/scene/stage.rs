//! The parts of a picture that change during a fight: the tokens with their
//! name tags, and the active row of a turn order.
//!
//! A picture with a map or a turn order is drawn once without them,
//! and they become small sprites. A turn or a move then only changes where
//! sprites go. The flattened picture is put together here from exactly those
//! sprites, and a TV that keeps them does the same in web/screen-pieces.js,
//! so a turn is a few bytes instead of a new picture.
//!
//! The rule for flattened pictures still holds: a TV never gets the pixels
//! of something that is not on the screen. Sprites are cut at the edge of
//! their frame and wherever a solid layer covers them, and a compact turn
//! order only sends the names it shows.
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use tiny_skia::IntRect;
use uuid::Uuid;

use super::*;
use crate::storage::side_by_side::side_by_side;

/// x, y, width and height in picture pixels.
pub(super) type Rect = [i32; 4];

/// A turn order longer than this redraws the picture for each turn.
const MAX_TURNS: usize = 64;
/// Larger sheets are not worth sending. The TV gets flattened pictures.
const MAX_SHEET: u64 = 8 * 1024 * 1024;
const SHEET_WIDTH: u32 = 2048;
/// A private, ancillary PNG chunk. Every other PNG reader skips it.
const CHUNK: &[u8; 4] = b"cfPc";

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Op {
    /// A sprite at a whole pixel. The number says which token it belongs to,
    /// so a TV can slide it. It has no other meaning and 0 is no token.
    Draw { sprite: u64, rect: Rect, token: u32 },
    /// The still picture again, where a solid layer covers the pieces.
    Restore(Rect),
}

impl Op {
    fn json(&self) -> Value {
        match self {
            Self::Draw {
                sprite,
                rect: [x, y, ..],
                token: 0,
            } => json!([sprite, x, y]),
            Self::Draw {
                sprite,
                rect: [x, y, ..],
                token,
            } => json!([sprite, x, y, token]),
            Self::Restore([x, y, w, h]) => json!([0, x, y, w, h]),
        }
    }
}

pub(crate) fn json(ops: &[Op]) -> Value {
    Value::Array(ops.iter().map(Op::json).collect())
}

/// What one layer adds, for every turn it can be.
struct Part {
    encounter: Option<String>,
    /// Nobody's turn first, then one entry per row of the encounter.
    states: Vec<Vec<Op>>,
    /// The turn saved in the encounter.
    saved: usize,
    /// Its sprites hold names that are not on the screen on other turns.
    shown_only: bool,
}

impl Part {
    fn at(&self, show: &ShowState) -> usize {
        self.encounter
            .as_deref()
            .and_then(|id| show.turn(id))
            .map_or(self.saved, |turn| turn + 1)
    }

    fn ops(&self, show: &ShowState) -> &[Op] {
        self.states
            .get(self.at(show))
            .or_else(|| self.states.first())
            .map_or(&[], Vec::as_slice)
    }
}

/// The picture without its pieces.
pub(crate) struct Base {
    /// Everything it was drawn from, when a later render may reuse it.
    key: Option<[u8; 32]>,
    digest: [u8; 32],
    pixels: Pixmap,
    /// Transparent, over a film.
    overlay: bool,
    /// The film's still under a small copy of the picture.
    pub(super) under: Option<Pixmap>,
    pub(super) poster: Option<Vec<u8>>,
    png: OnceLock<Vec<u8>>,
}

pub(crate) struct Stage {
    pub(super) base: Arc<Base>,
    parts: Vec<Part>,
    sprites: HashMap<u64, Arc<Pixmap>>,
    encounters: HashMap<String, Arc<Extra>>,
    tokens: BTreeMap<String, u32>,
    cameras: Vec<Camera>,
}

/// Where a map is in the picture: its layer, the part of its frame inside
/// the border, and x, y and scale from the frame's corner.
#[derive(Clone, PartialEq)]
pub(super) struct Camera {
    layer: String,
    pub(super) frame: Rect,
    pub(super) place: [f64; 3],
}

impl Camera {
    pub(super) fn same_frame(&self, other: &Self) -> bool {
        self.layer == other.layer && self.frame == other.frame
    }
}

pub(super) struct Builder {
    parts: Vec<Part>,
    sprites: HashMap<u64, Arc<Pixmap>>,
    encounters: HashMap<String, Arc<Extra>>,
    tokens: BTreeMap<String, u32>,
    /// Frames with pieces so far. A layer over one cannot be part of the
    /// still picture alone.
    frames: Vec<Rect>,
    cameras: Vec<Camera>,
    show: ShowState,
    pub(super) key: Sha256,
    pub(super) reusable: bool,
}

/// One row per possible turn, plus nobody's.
pub(super) struct Turns {
    pub count: usize,
    pub saved: usize,
}

impl Turns {
    pub(super) fn of(data: &Extra) -> Self {
        let rows = data
            .get("combatants")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let running = data.get("status").and_then(Value::as_str) == Some("running");
        let turn = data.get("turn").and_then(Value::as_u64).unwrap_or(0) as usize;
        Self {
            count: rows,
            saved: if running && turn < rows { turn + 1 } else { 0 },
        }
    }
}

pub(super) fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let (x, y) = (a[0].max(b[0]), a[1].max(b[1]));
    let (right, bottom) = (
        (a[0] + a[2]).min(b[0] + b[2]),
        (a[1] + a[3]).min(b[1] + b[3]),
    );
    (right > x && bottom > y).then(|| [x, y, right - x, bottom - y])
}

fn crop(image: &Pixmap, [x, y, w, h]: Rect) -> Option<Pixmap> {
    image.clone_rect(IntRect::from_xywh(x, y, w as u32, h as u32)?)
}

/// Where a mostly empty image has anything drawn on it.
fn inked(image: &Pixmap) -> Option<Rect> {
    let width = image.width() as usize;
    let (mut left, mut right) = (width, 0);
    let (mut top, mut bottom) = (None, 0);
    for (y, row) in image.pixels().chunks_exact(width).enumerate() {
        let Some(first) = row.iter().position(|p| p.alpha() > 0) else {
            continue;
        };
        let last = row.iter().rposition(|p| p.alpha() > 0).unwrap_or(first);
        left = left.min(first);
        right = right.max(last + 1);
        top.get_or_insert(y);
        bottom = y + 1;
    }
    let top = top?;
    Some([
        left as i32,
        top as i32,
        (right - left) as i32,
        (bottom - top) as i32,
    ])
}

impl Builder {
    pub(super) fn new(previous: Option<&Stage>, show: &ShowState) -> Self {
        Self {
            parts: Vec::new(),
            sprites: HashMap::new(),
            encounters: HashMap::new(),
            // A token keeps its number through every save of the same Show.
            tokens: previous.map(|s| s.tokens.clone()).unwrap_or_default(),
            frames: Vec::new(),
            cameras: Vec::new(),
            show: show.clone(),
            key: Sha256::new(),
            reusable: true,
        }
    }

    /// Whether this frame has pieces under it.
    pub(super) fn covers_pieces(&self, rect: Rect) -> bool {
        self.frames
            .iter()
            .any(|frame| intersect(*frame, rect).is_some())
    }

    pub(super) fn add_frame(&mut self, rect: Rect) {
        self.frames.push(rect);
    }

    pub(super) fn camera(&mut self, layer: &str, frame: Rect, place: [f64; 3]) {
        self.cameras.push(Camera {
            layer: layer.to_owned(),
            frame,
            place,
        });
    }

    pub(super) fn encounter(&mut self, page: &Element) {
        self.encounters
            .entry(page.meta.id.clone())
            .or_insert_with(|| Arc::new(page.meta.extra.clone()));
    }

    /// A number for one token, the same through every save of this Show. It
    /// is random, so the ones a TV sees never say how many it does not.
    pub(super) fn token(&mut self, encounter: &str, row: &Value) -> u32 {
        let Some(id) = row
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
        else {
            return 0;
        };
        let key = format!("{encounter}\n{id}");
        if let Some(number) = self.tokens.get(&key) {
            return *number;
        }
        let number = loop {
            // 20 bits are plenty for one board and stay short in a reply.
            let number = Uuid::new_v4().as_fields().0 >> 12;
            if number > 0 && !self.tokens.values().any(|known| *known == number) {
                break number;
            }
        };
        self.tokens.insert(key, number);
        number
    }

    /// Cut an image at the edge of its frame and keep it once.
    pub(super) fn sprite(
        &mut self,
        image: Pixmap,
        [x, y]: [i32; 2],
        frame: Rect,
        token: u32,
    ) -> Option<Op> {
        let whole = [x, y, image.width() as i32, image.height() as i32];
        let rect = intersect(whole, frame)?;
        let image = if rect == whole {
            image
        } else {
            crop(&image, [rect[0] - x, rect[1] - y, rect[2], rect[3]])?
        };
        let mut hash = Sha256::new();
        hash.update(image.width().to_le_bytes());
        hash.update(image.data());
        let digest = hash.finalize();
        // 52 bits survive a JavaScript number. Zero is the still picture.
        let mut sprite = [0; 8];
        sprite[..7].copy_from_slice(&digest[..7]);
        let sprite = (u64::from_le_bytes(sprite) >> 4) | 1;
        self.sprites
            .entry(sprite)
            .or_insert_with(|| Arc::new(image));
        Some(Op::Draw {
            sprite,
            rect,
            token,
        })
    }

    /// Only what is drawn on a clear image the size of a whole frame.
    pub(super) fn trimmed(&mut self, image: &Pixmap, whole: Rect, inside: Rect) -> Option<Op> {
        let ink = inked(image)?;
        let at = [whole[0] + ink[0], whole[1] + ink[1]];
        self.sprite(crop(image, ink)?, at, inside, 0)
    }

    pub(super) fn fixed(&mut self, op: Option<Op>) {
        self.parts.push(Part {
            encounter: None,
            states: vec![op.into_iter().collect()],
            saved: 0,
            shown_only: false,
        });
    }

    pub(super) fn restore(&mut self, rect: Rect) {
        self.fixed(Some(Op::Restore(rect)));
    }

    /// Lay a layer out for nobody's turn and for each row of its encounter.
    pub(super) fn turning(
        &mut self,
        encounter: &str,
        turns: &Turns,
        shown_only: bool,
        mut layout: impl FnMut(&mut Self, Option<usize>) -> Result<Vec<Op>, String>,
    ) -> Result<(), String> {
        let part = if turns.count <= MAX_TURNS {
            let states = (0..=turns.count).map(|state| layout(self, state.checked_sub(1)));
            Part {
                states: states.collect::<Result<_, _>>()?,
                encounter: Some(encounter.to_owned()),
                saved: turns.saved,
                shown_only,
            }
        } else {
            // Too long to prepare every turn. Lay out the one that shows.
            let turn = self.show.turn(encounter).or(turns.saved.checked_sub(1));
            Part {
                states: vec![layout(self, turn)?],
                encounter: None,
                saved: 0,
                shown_only,
            }
        };
        self.parts.push(part);
        Ok(())
    }

    /// Draw the pieces of the saved turn straight onto a picture.
    pub(super) fn paint(&self, canvas: &mut Pixmap) {
        let show = ShowState::default();
        for part in &self.parts {
            paint(canvas, part.ops(&show), &self.sprites, None);
        }
    }

    pub(super) fn finished_key(&self) -> Option<[u8; 32]> {
        self.reusable.then(|| self.key.clone().finalize().into())
    }

    /// Nothing moves on a picture without a map or a turn order.
    pub(super) fn is_empty(&self) -> bool {
        self.encounters.is_empty() && self.cameras.is_empty()
    }

    /// Take the pixels out of a sprite that a solid layer covers.
    fn cut(&mut self, op: &Op, solid: &[Rect]) -> Option<Op> {
        let Op::Draw {
            sprite,
            rect,
            token,
        } = *op
        else {
            return Some(op.clone());
        };
        let covers: Vec<Rect> = solid
            .iter()
            .filter_map(|solid| intersect(rect, *solid))
            .collect();
        if covers.is_empty() {
            return Some(op.clone());
        }
        let mut image = Pixmap::clone(self.sprites.get(&sprite)?);
        let width = image.width() as usize;
        for [x, y, w, h] in covers {
            let (x, y) = ((x - rect[0]) as usize, (y - rect[1]) as usize);
            for row in image
                .data_mut()
                .chunks_exact_mut(width * 4)
                .skip(y)
                .take(h as usize)
            {
                row[x * 4..(x + w as usize) * 4].fill(0);
            }
        }
        let ink = inked(&image)?;
        let at = [rect[0] + ink[0], rect[1] + ink[1]];
        self.sprite(crop(&image, ink)?, at, rect, token)
    }

    pub(super) fn on(mut self, base: Arc<Base>) -> Stage {
        let mut solid = Vec::new();
        for at in (0..self.parts.len()).rev() {
            let mut states = std::mem::take(&mut self.parts[at].states);
            // The same token is in the list of every turn.
            let mut done: Vec<(Op, Option<Op>)> = Vec::new();
            for ops in &mut states {
                *ops = std::mem::take(ops)
                    .into_iter()
                    .filter_map(|op| {
                        if let Some((_, cut)) = done.iter().find(|(whole, _)| *whole == op) {
                            return cut.clone();
                        }
                        let cut = self.cut(&op, &solid);
                        done.push((op, cut.clone()));
                        cut
                    })
                    .collect();
            }
            for op in states.iter().flatten() {
                if let Op::Restore(rect) = op {
                    solid.push(*rect);
                }
            }
            self.parts[at].states = states;
        }
        // Forget the whole sprites that were cut.
        let used: BTreeSet<u64> = self
            .parts
            .iter()
            .flat_map(|part| sprites(part.states.iter().flatten()))
            .collect();
        self.sprites.retain(|id, _| used.contains(id));
        Stage {
            base,
            parts: self.parts,
            sprites: self.sprites,
            encounters: self.encounters,
            tokens: self.tokens,
            cameras: self.cameras,
        }
    }
}

/// Draw pieces in order. web/screen-pieces.js does the same on a TV.
fn paint(
    canvas: &mut Pixmap,
    ops: &[Op],
    sprites: &HashMap<u64, Arc<Pixmap>>,
    still: Option<&Pixmap>,
) {
    let stride = canvas.width() as usize;
    let whole = [0, 0, canvas.width() as i32, canvas.height() as i32];
    for op in ops {
        match op {
            Op::Draw {
                sprite,
                rect: [x, y, ..],
                ..
            } => {
                if let Some(image) = sprites.get(sprite) {
                    canvas.draw_pixmap(
                        *x,
                        *y,
                        image.as_ref().as_ref(),
                        &PixmapPaint::default(),
                        Transform::identity(),
                        None,
                    );
                }
            }
            Op::Restore(rect) => {
                let (Some(still), Some([x, y, w, h])) = (still, intersect(*rect, whole)) else {
                    continue;
                };
                for row in y as usize..(y + h) as usize {
                    let span = row * stride + x as usize..row * stride + (x + w) as usize;
                    canvas.pixels_mut()[span.clone()].copy_from_slice(&still.pixels()[span]);
                }
            }
        }
    }
}

impl Base {
    pub(super) fn new(
        key: Option<[u8; 32]>,
        pixels: Pixmap,
        overlay: bool,
        under: Option<Pixmap>,
        poster: Option<Vec<u8>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            key,
            digest: digest(&pixels),
            pixels,
            overlay,
            under,
            poster,
            png: OnceLock::new(),
        })
    }

    /// The same films, with other pixels over them.
    pub(super) fn moved(&self, key: Option<[u8; 32]>, pixels: Pixmap) -> Arc<Self> {
        let (under, poster) = (self.under.clone(), self.poster.clone());
        Self::new(key, pixels, self.overlay, under, poster)
    }

    fn png(&self) -> &[u8] {
        // The size is that of a picture this module already holds, so this
        // cannot fail. An empty reply is refused by the TV like a lost one.
        self.png
            .get_or_init(|| encode(self.pixels.clone(), self.overlay).unwrap_or_default())
    }
}

/// The same for the same pixels. Several parts are hashed at once, because
/// a full-HD picture takes longer to hash than to draw on some computers.
fn digest(pixels: &Pixmap) -> [u8; 32] {
    let part = pixels.data().len().div_ceil(8).max(1);
    let parts: Vec<_> = pixels.data().chunks(part).collect();
    let mut hash = Sha256::new();
    hash.update(pixels.width().to_le_bytes());
    for part in side_by_side(&parts, 1, |part| Sha256::digest(part)) {
        hash.update(part);
    }
    hash.finalize().into()
}

fn encode(pixels: Pixmap, overlay: bool) -> Result<Vec<u8>, String> {
    if overlay {
        raster::encode_overlay(pixels)
    } else {
        raster::encode(pixels)
    }
}

impl Stage {
    pub(super) fn matches(&self, key: Option<[u8; 32]>) -> bool {
        key.is_some() && self.base.key == key
    }

    /// Whether a TV holding the other picture only needs new pieces.
    pub(crate) fn same_base(&self, other: &Self) -> bool {
        self.base.digest == other.base.digest
            && self.base.pixels.width() == other.base.pixels.width()
            && self.base.overlay == other.base.overlay
    }

    /// Transparent, over a film.
    pub(super) fn is_overlay(&self) -> bool {
        self.base.overlay
    }

    pub(super) fn pixels(&self) -> &Pixmap {
        &self.base.pixels
    }

    /// Whether a TV can turn one still picture into the other.
    pub(crate) fn same_kind(&self, other: &Self) -> bool {
        let size = |stage: &Self| [stage.base.pixels.width(), stage.base.pixels.height()];
        size(self) == size(other) && self.base.overlay == other.base.overlay
    }

    /// The frames whose map is somewhere else in the next picture, and how far
    /// it moved. None when it also grew, shrank or left the frame.
    pub(super) fn moves_to(&self, next: &Self) -> Vec<(Rect, Option<[i32; 2]>)> {
        let same = self.cameras.len() == next.cameras.len()
            && self
                .cameras
                .iter()
                .zip(&next.cameras)
                .all(|(a, b)| a.same_frame(b));
        if !same {
            return Vec::new();
        }
        self.cameras
            .iter()
            .zip(&next.cameras)
            .filter(|(a, b)| a.place != b.place)
            .map(|(a, b)| {
                let [_, _, w, h] = a.frame;
                let (dx, dy) = (b.place[0] - a.place[0], b.place[1] - a.place[1]);
                let slides = a.place[2] == b.place[2]
                    && dx.fract() == 0.
                    && dy.fract() == 0.
                    && dx.abs() < f64::from(w)
                    && dy.abs() < f64::from(h);
                (a.frame, slides.then_some([dx as i32, dy as i32]))
            })
            .collect()
    }

    pub(super) fn part(&self, part: Rect, detail: change::Detail) -> Option<Vec<u8>> {
        change::encode(crop(&self.base.pixels, part)?, self.base.overlay, detail)
    }

    /// Names the still picture, for a screen that has to know which it has.
    pub(crate) fn base_name(&self) -> String {
        scenes::hex_digest(&self.base.digest)[..16].to_owned()
    }

    pub(crate) fn encounter(&self, id: &str) -> Option<&Extra> {
        self.encounters.get(id).map(Arc::as_ref)
    }

    /// Whether every layer is laid out for this turn.
    pub(crate) fn has_turn(&self, show: &ShowState) -> bool {
        self.encounters.keys().all(|id| {
            show.turn(id).is_none_or(|turn| {
                let parts = || {
                    self.parts
                        .iter()
                        .filter(|p| p.encounter.as_ref() == Some(id))
                };
                parts().next().is_some() && parts().all(|p| turn + 1 < p.states.len())
            })
        })
    }

    pub(crate) fn ops(&self, show: &ShowState) -> Vec<Op> {
        self.parts
            .iter()
            .flat_map(|part| part.ops(show))
            .cloned()
            .collect()
    }

    /// The same for two renders of the same pixels, whichever way each was
    /// made. Token numbers are not something a player can see.
    pub(crate) fn identity(&self, ops: &[Op]) -> Vec<u8> {
        let mut identity = self.base.digest.to_vec();
        for op in ops {
            let (sprite, rect) = match op {
                Op::Draw { sprite, rect, .. } => (*sprite, rect),
                Op::Restore(rect) => (0, rect),
            };
            identity.extend(sprite.to_le_bytes());
            identity.extend(rect.iter().flat_map(|n| n.to_le_bytes()));
        }
        identity
    }

    pub(crate) fn poster(&self) -> Option<&[u8]> {
        self.base.poster.as_deref()
    }

    pub(super) fn flatten(&self, ops: &[Op]) -> Pixmap {
        let mut canvas = self.base.pixels.clone();
        paint(&mut canvas, ops, &self.sprites, Some(&self.base.pixels));
        canvas
    }

    /// The flattened picture, for a screen that cannot keep sprites.
    pub(crate) fn flat_png(&self, ops: &[Op]) -> Vec<u8> {
        encode(self.flatten(ops), self.base.overlay).unwrap_or_default()
    }

    pub(crate) fn thumbnail(&self, ops: &[Op]) -> Vec<u8> {
        raster::thumbnail(&self.flatten(ops), 8, self.base.under.clone()).unwrap_or_default()
    }

    /// Everything a TV with this picture may hold: what is on the screen and
    /// the marks of the other turns. A compact board keeps its other names.
    pub(crate) fn held(&self, ops: &[Op]) -> BTreeSet<u64> {
        let turns = self
            .parts
            .iter()
            .filter(|part| !part.shown_only)
            .flat_map(|part| part.states.iter().flatten());
        sprites(ops).chain(sprites(turns)).collect()
    }

    /// The picture for a TV that keeps sprites: the still picture as a PNG,
    /// with the sprites and their places in a private chunk of it.
    pub(crate) fn bundle(&self, ops: &[Op], tag: &str) -> Option<Vec<u8>> {
        let (sheet, sprites) = self.sheet(&self.held(ops))?;
        let layout = json!({
            "tag": tag, "base": self.base_name(), "sprites": sprites, "items": json(ops)
        })
        .to_string();
        let mut data = Vec::with_capacity(4 + layout.len() + sheet.len());
        data.extend((layout.len() as u32).to_be_bytes());
        data.extend(layout.as_bytes());
        data.extend(&sheet);
        let still = self.base.png();
        // The last chunk of every PNG is an empty IEND, 12 bytes long.
        let end = still.len().checked_sub(12)?;
        let mut png = Vec::with_capacity(still.len() + data.len() + 12);
        png.extend(&still[..end]);
        png.extend((data.len() as u32).to_be_bytes());
        let checked = png.len();
        png.extend(CHUNK);
        png.extend(&data);
        let crc = crc32(&png[checked..]);
        png.extend(crc.to_be_bytes());
        png.extend(&still[end..]);
        Some(png)
    }

    /// The sprites on this screen that a TV does not have yet.
    pub(crate) fn needs(&self, ops: &[Op], held: &BTreeSet<u64>) -> BTreeSet<u64> {
        sprites(ops).filter(|id| !held.contains(id)).collect()
    }

    pub(crate) fn pack(&self, ids: BTreeSet<u64>) -> Option<Fresh> {
        if ids.is_empty() {
            return Some(Fresh::default());
        }
        let (sheet, sprites) = self.sheet(&ids)?;
        Some(Fresh {
            sheet: Some(json!({"sprites": sprites, "sheet": BASE64_STANDARD.encode(sheet)})),
            ids,
        })
    }

    /// Pack sprites in rows, tallest first.
    fn sheet(&self, ids: &BTreeSet<u64>) -> Option<(Vec<u8>, Vec<[u64; 5]>)> {
        let mut images: Vec<(u64, &Pixmap)> = ids
            .iter()
            .map(|id| Some((*id, self.sprites.get(id)?.as_ref())))
            .collect::<Option<_>>()?;
        images.sort_by_key(|(id, image)| (std::cmp::Reverse(image.height()), *id));
        let (mut x, mut y, mut row, mut width) = (0, 0, 0, 1);
        let mut places = Vec::with_capacity(images.len());
        for (id, image) in &images {
            let (w, h) = (image.width(), image.height());
            if w > SHEET_WIDTH {
                return None;
            }
            if x + w > SHEET_WIDTH {
                (x, y, row) = (0, y + row, 0);
            }
            places.push([*id, x.into(), y.into(), w.into(), h.into()]);
            x += w;
            row = row.max(h);
            width = width.max(x);
            if u64::from(SHEET_WIDTH) * u64::from(y + row) > MAX_SHEET {
                return None;
            }
        }
        let mut sheet = Pixmap::new(width, (y + row).max(1))?;
        let stride = width as usize;
        for ((_, image), [_, x, y, w, _]) in images.iter().zip(&places) {
            let (x, y, w) = (*x as usize, *y as usize, *w as usize);
            for (n, pixels) in image.pixels().chunks_exact(w).enumerate() {
                let at = (y + n) * stride + x;
                sheet.pixels_mut()[at..at + w].copy_from_slice(pixels);
            }
        }
        Some((raster::encode_overlay(sheet).ok()?, places))
    }
}

/// Sprites a TV needs on top of the ones that came with its picture.
#[derive(Clone, Default)]
pub(crate) struct Fresh {
    pub ids: BTreeSet<u64>,
    pub sheet: Option<Value>,
}

impl Fresh {
    /// Roughly how much of a reply this takes.
    pub(crate) fn size(&self) -> usize {
        self.sheet
            .as_ref()
            .and_then(|sheet| sheet["sheet"].as_str())
            .map_or(0, str::len)
    }
}

fn sprites<'a>(ops: impl IntoIterator<Item = &'a Op>) -> impl Iterator<Item = u64> {
    ops.into_iter().filter_map(|op| match op {
        Op::Draw { sprite, .. } => Some(*sprite),
        Op::Restore(_) => None,
    })
}

/// The checksum of a PNG chunk.
fn crc32(bytes: &[u8]) -> u32 {
    static TABLE: OnceLock<[u32; 256]> = OnceLock::new();
    let table = TABLE.get_or_init(|| {
        std::array::from_fn(|n| {
            (0..8).fold(n as u32, |c, _| {
                if c & 1 == 1 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                }
            })
        })
    });
    !bytes.iter().fold(!0, |c: u32, byte| {
        table[((c ^ u32::from(*byte)) & 0xff) as usize] ^ (c >> 8)
    })
}
