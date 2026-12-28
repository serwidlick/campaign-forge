//! What a TV needs to turn the still picture it shows into the next one.
//!
//! A drag moves nearly every pixel, but by the same distance. The TV slides
//! the map it has and only gets the strip that came into its frame, so it
//! follows a drag without a new picture for every step. Large parts arrive
//! smaller and softer first. The exact pixels follow when the map rests.
//!
//! A TV still never holds a part of a map that is not on the screen. Whatever
//! a shift does not explain is found by comparing the two pictures, so a
//! label, a border or a layer above the map needs no rule of its own here.
use image::codecs::jpeg::JpegEncoder;

use super::stage::{Rect, intersect};
use super::*;
use crate::storage::side_by_side::side_by_side;

/// Up to this many pixels are sent exactly at once.
const SMALL: i64 = 24_000;
/// More than this many are sent at half their size first while a map moves.
/// Anything else holds still, so its words have to be readable at once.
const LARGE: i64 = 100_000;
/// More than this many exact pixels take as long as the whole picture.
const MAX_EXACT: i64 = 500_000;
/// How many soft pixels to replace in one reply. A new drag waits for it.
const STEP: i64 = 140_000;
const STRIPS: i64 = 12;
const QUALITY: u8 = 80;
/// For half the size, which only shows while a map moves.
const HALF_QUALITY: u8 = 60;
const BLOCK: usize = 64;
/// Rounding moves a colour by a step or two when a map is drawn elsewhere.
const ROUNDING: u8 = 3;
const MAX_PARTS: usize = 32;

/// The still picture as one TV shows it.
#[derive(Clone)]
pub(crate) struct Shown {
    stage: Arc<Stage>,
    /// Parts that are not exact yet.
    soft: Vec<Rect>,
}

fn area([_, _, w, h]: Rect) -> i64 {
    i64::from(w) * i64::from(h)
}

fn covers(outer: Rect, inner: Rect) -> bool {
    intersect(outer, inner) == Some(inner)
}

impl Shown {
    pub(crate) fn exactly(stage: &Arc<Stage>) -> Self {
        Self {
            stage: stage.clone(),
            soft: Vec::new(),
        }
    }

    pub(crate) fn is_exact(&self) -> bool {
        self.soft.is_empty()
    }

    pub(crate) fn same_base(&self, stage: &Stage) -> bool {
        self.stage.same_base(stage)
    }

    /// The change to another picture, and what the TV shows after it. While
    /// the map rests, `sharpen` replaces some of the soft parts.
    pub(crate) fn change_to(&self, next: &Arc<Stage>, sharpen: bool) -> Option<(Value, Self)> {
        let Compared {
            shifts,
            mut parts,
            mut soft,
        } = self.compare(next)?;
        let changed: i64 = parts.iter().copied().map(area).sum();
        let moving = !self.stage.moves_to(next).is_empty();
        let mut detail = Detail::of(changed, moving);
        if parts.is_empty() && sharpen {
            parts = take(&mut soft, STEP);
            detail = Detail::Exact;
        }
        if detail == Detail::Exact {
            soft.retain(|part| !parts.iter().any(|exact| covers(*exact, *part)));
        } else {
            soft.retain(|part| !parts.iter().any(|new| covers(*new, *part)));
            soft.extend(&parts);
            parts = strips(&parts);
        }
        if soft.len() > MAX_PARTS * 2 {
            soft = around(&soft).into_iter().collect();
        }
        let change = json(next, &shifts, &parts, detail)?;
        let shown = Self {
            stage: next.clone(),
            soft,
        };
        Some((change, shown))
    }

    fn compare(&self, next: &Arc<Stage>) -> Option<Compared> {
        let mut soft = self.soft.clone();
        let mut shifts = Vec::new();
        let mut parts = Vec::new();
        if !self.stage.same_base(next) {
            if !self.stage.same_kind(next) {
                return None;
            }
            let picture = next.pixels();
            let mut expected = self.stage.pixels().clone();
            for (frame, shift) in self.stage.moves_to(next) {
                let Some([dx, dy]) = shift else {
                    parts.push(frame);
                    continue;
                };
                slide(&mut expected, frame, [dx, dy]);
                let [x, y, w, h] = frame;
                shifts.push([x, y, w, h, dx, dy]);
                parts.extend(uncovered(frame, [dx, dy]));
                soft = soft
                    .into_iter()
                    .flat_map(|part| slid(part, frame, [dx, dy]))
                    .collect();
            }
            for part in &parts {
                copy(picture, &mut expected, *part);
            }
            parts.extend(differences(&expected, picture));
        }
        Some(Compared {
            shifts,
            parts,
            soft,
        })
    }
}

/// What a TV has to do to its picture to get the next one.
struct Compared {
    /// A frame, and how far the map in it slid.
    shifts: Vec<[i32; 6]>,
    /// What to draw again after that.
    parts: Vec<Rect>,
    /// What was not exact before and still is not.
    soft: Vec<Rect>,
}

fn json(next: &Stage, shifts: &[[i32; 6]], parts: &[Rect], detail: Detail) -> Option<Value> {
    let images = side_by_side(parts, 1, |part| next.part(*part, detail));
    let patches: Option<Vec<Value>> = parts
        .iter()
        .zip(images)
        .map(|([x, y, w, h], image)| Some(json!([x, y, w, h, BASE64_STANDARD.encode(image?)])))
        .collect();
    Some(json!({"shift": shifts, "patches": patches?}))
}

/// The whole change in one go, for a GM's monitor. None when the picture
/// itself is no larger.
pub(crate) fn exact_change(shown: &Arc<Stage>, next: &Arc<Stage>) -> Option<Value> {
    let Compared { shifts, parts, .. } = Shown::exactly(shown).compare(next)?;
    let changed: i64 = parts.iter().copied().map(area).sum();
    if changed > MAX_EXACT {
        return None;
    }
    json(next, &shifts, &strips(&parts), Detail::Exact)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Detail {
    Exact,
    Soft,
    Half,
}

impl Detail {
    fn of(pixels: i64, moving: bool) -> Self {
        if pixels <= SMALL {
            Self::Exact
        } else if pixels <= LARGE || !moving {
            Self::Soft
        } else {
            Self::Half
        }
    }
}

/// One part of a picture as an image of its own.
pub(super) fn encode(part: Pixmap, overlay: bool, detail: Detail) -> Option<Vec<u8>> {
    let part = if detail == Detail::Half {
        raster::halved(&part)?
    } else {
        part
    };
    if overlay {
        return raster::encode_overlay(part).ok();
    }
    if detail == Detail::Exact {
        return raster::encode(part).ok();
    }
    let rgb = pixels::rgb(part.data());
    let quality = if detail == Detail::Half {
        HALF_QUALITY
    } else {
        QUALITY
    };
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, quality)
        .encode(
            &rgb,
            part.width(),
            part.height(),
            image::ExtendedColorType::Rgb8,
        )
        .ok()?;
    Some(jpeg)
}

/// Cut the parts into strips that can be compressed at the same time.
fn strips(parts: &[Rect]) -> Vec<Rect> {
    let whole: i64 = parts.iter().copied().map(area).sum();
    let size = (whole / STRIPS).max(SMALL);
    let mut strips = Vec::new();
    for [x, y, w, h] in parts.iter().copied() {
        // An even height, so that a strip of half the size is not blurred.
        let tall = ((size / i64::from(w)) as i32 / 16).max(1) * 16;
        for top in (0..h).step_by(tall as usize) {
            strips.push([x, y + top, w, tall.min(h - top)]);
        }
    }
    strips
}

/// The rows of a part, as ranges of the pixel data.
fn rows([x, y, w, h]: Rect, width: u32) -> impl DoubleEndedIterator<Item = (usize, usize)> {
    let stride = width as usize * 4;
    (y as usize..(y + h) as usize).map(move |row| {
        let from = row * stride + x as usize * 4;
        (from, from + w as usize * 4)
    })
}

fn copy(from: &Pixmap, to: &mut Pixmap, part: Rect) {
    let width = to.width();
    for (a, b) in rows(part, width) {
        to.data_mut()[a..b].copy_from_slice(&from.data()[a..b]);
    }
}

/// Move the pixels inside a frame, as the TV does with its own.
fn slide(picture: &mut Pixmap, frame: Rect, [dx, dy]: [i32; 2]) {
    let [x, y, w, h] = frame;
    let Some(to) = intersect([x + dx, y + dy, w, h], frame) else {
        return;
    };
    let width = picture.width();
    let shift = (dy as isize * width as isize + dx as isize) * 4;
    let data = picture.data_mut();
    let mut line = |(a, b): (usize, usize)| {
        let from = (a as isize - shift) as usize;
        data.copy_within(from..from + (b - a), a);
    };
    // Never overwrite a row that is still to be copied.
    if dy > 0 {
        rows(to, width).rev().for_each(&mut line);
    } else {
        rows(to, width).for_each(&mut line);
    }
}

/// The parts of a frame that a shift brings new pixels to.
fn uncovered([x, y, w, h]: Rect, [dx, dy]: [i32; 2]) -> Vec<Rect> {
    let (across, down) = (dx.abs().min(w), dy.abs().min(h));
    let side = [if dx > 0 { x } else { x + w - across }, y, across, h];
    let left = if dx > 0 { x + across } else { x };
    let edge = [
        left,
        if dy > 0 { y } else { y + h - down },
        w - across,
        down,
    ];
    [side, edge]
        .into_iter()
        .filter(|part| area(*part) > 0)
        .collect()
}

/// Where a soft part is after a shift. What is outside the frame stays.
fn slid(part: Rect, frame: Rect, [dx, dy]: [i32; 2]) -> Vec<Rect> {
    let moved =
        intersect(part, frame).and_then(|[x, y, w, h]| intersect([x + dx, y + dy, w, h], frame));
    let rest = (!covers(frame, part)).then_some(part);
    moved.into_iter().chain(rest).collect()
}

fn around(parts: &[Rect]) -> Option<Rect> {
    parts.iter().copied().reduce(|a, b| {
        let (x, y) = (a[0].min(b[0]), a[1].min(b[1]));
        let right = (a[0] + a[2]).max(b[0] + b[2]);
        let bottom = (a[1] + a[3]).max(b[1] + b[3]);
        [x, y, right - x, bottom - y]
    })
}

/// Take about this many pixels out of a list of parts.
fn take(parts: &mut Vec<Rect>, mut pixels: i64) -> Vec<Rect> {
    let mut taken = Vec::new();
    while let Some([x, y, w, h]) = parts.pop() {
        let lines = (pixels / i64::from(w)).clamp(1, h.into()) as i32;
        taken.push([x, y, w, lines]);
        if lines < h {
            parts.push([x, y + lines, w, h - lines]);
        }
        pixels -= i64::from(w) * i64::from(lines);
        if pixels <= 0 || taken.len() >= MAX_PARTS {
            break;
        }
    }
    taken
}

/// Where two pictures of the same size differ, in blocks.
fn differences(a: &Pixmap, b: &Pixmap) -> Vec<Rect> {
    let (width, height) = (a.width() as usize, a.height() as usize);
    let stride = width * 4;
    let lines: Vec<usize> = (0..height.div_ceil(BLOCK)).collect();
    let changed = side_by_side(&lines, 2, |line| {
        let mut changed = vec![false; width.div_ceil(BLOCK)];
        for y in line * BLOCK..((line + 1) * BLOCK).min(height) {
            let row = y * stride..(y + 1) * stride;
            let rows = [&a.data()[row.clone()], &b.data()[row]];
            pixels::mark_changes(&mut changed, rows, BLOCK, ROUNDING);
        }
        changed
    });
    let mut parts: Vec<Rect> = Vec::new();
    for (line, changed) in changed.iter().enumerate() {
        let top = line * BLOCK;
        let tall = BLOCK.min(height - top) as i32;
        let mut at = 0;
        while at < changed.len() {
            if !changed[at] {
                at += 1;
                continue;
            }
            let from = at;
            while at < changed.len() && changed[at] {
                at += 1;
            }
            let left = (from * BLOCK) as i32;
            let wide = (at * BLOCK).min(width) as i32 - left;
            let above = |p: &&mut Rect| [p[0], p[1] + p[3], p[2]] == [left, top as i32, wide];
            match parts.iter_mut().find(above) {
                Some(part) => part[3] += tall,
                None => parts.push([left, top as i32, wide, tall]),
            }
        }
    }
    if parts.len() > MAX_PARTS {
        parts = around(&parts).into_iter().collect();
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(width: u32, height: u32, seed: u32) -> Pixmap {
        let mut picture = Pixmap::new(width, height).unwrap();
        let mut n = seed;
        for pixel in picture.data_mut().chunks_exact_mut(4) {
            n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            pixel.copy_from_slice(&[(n >> 24) as u8, (n >> 16) as u8, (n >> 8) as u8, 255]);
        }
        picture
    }

    #[test]
    fn a_shift_and_its_strips_make_the_whole_next_frame() {
        let old = noise(150, 130, 7);
        let frame = [10, 20, 100, 90];
        for shift in [
            [7, 0],
            [-7, 0],
            [0, 9],
            [0, -9],
            [12, 5],
            [-12, 5],
            [99, -89],
            [-3, -1],
        ] {
            let mut moved = old.clone();
            slide(&mut moved, frame, shift);
            let new = uncovered(frame, shift);
            for y in 0..130_i32 {
                for x in 0..150_i32 {
                    let at = |p: &Pixmap, x: i32, y: i32| p.pixel(x as u32, y as u32).unwrap();
                    let point = [x, y, 1, 1];
                    let strips = new.iter().filter(|part| covers(**part, point)).count();
                    let from = [x - shift[0], y - shift[1], 1, 1];
                    if !covers(frame, point) {
                        assert_eq!((strips, at(&moved, x, y)), (0, at(&old, x, y)));
                    } else if covers(frame, from) {
                        let kept = at(&old, from[0], from[1]);
                        assert_eq!((strips, at(&moved, x, y)), (0, kept), "{shift:?} {x},{y}");
                    } else {
                        assert_eq!(strips, 1, "{shift:?} {x},{y}");
                    }
                }
            }
        }
    }

    #[test]
    fn differences_cover_every_changed_pixel_and_forgive_rounding() {
        let old = noise(200, 150, 3);
        let mut new = old.clone();
        for value in new.data_mut().iter_mut().step_by(4) {
            *value = value.saturating_add(ROUNDING);
        }
        assert!(differences(&old, &new).is_empty());
        for (x, y) in [(0, 0), (199, 149), (70, 70), (70, 130)] {
            let at = (y * 200 + x) * 4 + 1;
            new.data_mut()[at] = new.data()[at].wrapping_add(100);
        }
        let parts = differences(&old, &new);
        for point in [
            [0, 0, 1, 1],
            [199, 149, 1, 1],
            [70, 70, 1, 1],
            [70, 130, 1, 1],
        ] {
            assert!(parts.iter().any(|part| covers(*part, point)), "{point:?}");
        }
        assert!(parts.iter().copied().map(area).sum::<i64>() < 200 * 150);
    }

    /// What a TV does with a change, as in web/screen-pieces.js.
    fn apply(picture: &mut Pixmap, change: &Value) {
        let number = |value: &Value| value.as_i64().unwrap() as i32;
        for shift in change["shift"].as_array().unwrap() {
            let [x, y, w, h, dx, dy] = std::array::from_fn(|n| number(&shift[n]));
            slide(picture, [x, y, w, h], [dx, dy]);
            for part in uncovered([x, y, w, h], [dx, dy]) {
                copy(
                    &Pixmap::new(picture.width(), picture.height()).unwrap(),
                    picture,
                    part,
                );
            }
        }
        for patch in change["patches"].as_array().unwrap() {
            let part: Rect = std::array::from_fn(|n| number(&patch[n]));
            let bytes = BASE64_STANDARD.decode(patch[4].as_str().unwrap()).unwrap();
            let image = image::load_from_memory(&bytes).unwrap().into_rgba8();
            let [x, y, w, h] = part.map(|n| n as u32);
            for (a, b) in (0..h).flat_map(|b| (0..w).map(move |a| (a, b))) {
                let pixel = image.get_pixel(a * image.width() / w, b * image.height() / h);
                let [red, green, blue, alpha] = pixel.0;
                let color = tiny_skia::ColorU8::from_rgba(red, green, blue, alpha).premultiply();
                let at = ((y + b) * picture.width() + x + a) as usize;
                picture.pixels_mut()[at] = color;
            }
        }
    }

    /// Two maps, one partly over the other, under a label that stays.
    fn stage(places: [[f64; 3]; 2], overlay: bool) -> Arc<Stage> {
        let frames: [Rect; 2] = [[20, 10, 500, 400], [300, 200, 400, 240]];
        let mut picture = Pixmap::new(720, 450).unwrap();
        if !overlay {
            picture.fill(tiny_skia::Color::BLACK);
        }
        let mut stage = stage::Builder::new(None, &ShowState::default());
        for (n, (frame, place)) in frames.into_iter().zip(places).enumerate() {
            let source = noise(97, 89, n as u32 + 5);
            let [x, y, w, h] = frame;
            for (a, b) in (0..h).flat_map(|b| (0..w).map(move |a| (a, b))) {
                let at = |n: i32, start: f64, size: u32| {
                    let scaled = ((f64::from(n) - start) / place[2] / 40.).floor();
                    (scaled as i64).rem_euclid(size.into()) as u32
                };
                let mut color = source
                    .pixel(at(a, place[0], 97), at(b, place[1], 89))
                    .unwrap()
                    .demultiply();
                if overlay {
                    let alpha = [0, 120, 255][usize::from(color.red()) % 3];
                    color = tiny_skia::ColorU8::from_rgba(
                        color.red(),
                        color.green(),
                        color.blue(),
                        alpha,
                    );
                }
                picture.pixels_mut()[((y + b) * 720 + x + a) as usize] = color.premultiply();
            }
            stage.camera(&n.to_string(), frame, place);
        }
        for pixel in &mut picture.pixels_mut()[300 * 720 + 100..300 * 720 + 400] {
            *pixel = tiny_skia::ColorU8::from_rgba(255, 255, 255, 255).premultiply();
        }
        let base = stage::Base::new(None, picture, overlay, None, None);
        Arc::new(stage.on(base))
    }

    fn furthest(a: &Pixmap, b: &Pixmap) -> u8 {
        let values = a.data().iter().zip(b.data());
        values.map(|(a, b)| a.abs_diff(*b)).max().unwrap()
    }

    #[test]
    fn a_tv_ends_on_the_exact_picture_after_any_drag() {
        for overlay in [false, true] {
            let mut places = [[0., 0., 1.], [5., 7., 1.5]];
            let start = stage(places, overlay);
            let mut tv = start.pixels().clone();
            let mut shown = Shown::exactly(&start);
            let steps = [
                (0, [9., -4., 1.]),
                (1, [-60., 30., 1.5]),
                (0, [200., -4., 1.]),
                // A zoom, and a jump that leaves nothing to slide.
                (0, [210., 3., 2.]),
                (0, [-900., 3., 2.]),
                (1, [-61., 31., 1.5]),
            ];
            for (n, (map, place)) in steps.into_iter().enumerate() {
                places[map] = place;
                let next = stage(places, overlay);
                let (change, after) = shown.change_to(&next, false).unwrap();
                let slides = !change["shift"].as_array().unwrap().is_empty();
                assert_eq!(slides, !matches!(n, 3 | 4), "step {n}");
                apply(&mut tv, &change);
                shown = after;
                assert!(shown.same_base(&next));
                // Parts that are not listed as soft are exact already.
                let mut known = tv.clone();
                for part in &shown.soft {
                    copy(next.pixels(), &mut known, *part);
                }
                assert!(furthest(&known, next.pixels()) <= ROUNDING, "step {n}");
                if n % 2 == 1 {
                    while !shown.is_exact() {
                        let (change, after) = shown.change_to(&next, true).unwrap();
                        assert_eq!(change["shift"], json!([]));
                        apply(&mut tv, &change);
                        shown = after;
                    }
                    assert!(furthest(&tv, next.pixels()) <= ROUNDING, "step {n}");
                }
            }
            // Another size or a film under it is another picture.
            assert!(shown.change_to(&stage(places, !overlay), false).is_none());
        }
    }

    #[test]
    fn soft_parts_are_replaced_a_little_at_a_time_until_none_are_left() {
        let whole = [3, 5, 700, 900];
        let mut soft = vec![whole, [710, 0, 4, 900]];
        let mut done = 0;
        let mut replies = 0;
        while !soft.is_empty() {
            let taken = take(&mut soft, STEP);
            assert!(!taken.is_empty());
            done += taken.iter().copied().map(area).sum::<i64>();
            replies += 1;
        }
        assert_eq!(done, area(whole) + 3600);
        assert_eq!(replies, 5);
    }
}
