//! Compare two host-rendered pictures. Only the rectangles and transform of
//! an unobscured layer may leave the host, never its identity or source.
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Scene, SceneItem, bind, text};

type Rect = [u32; 4];

#[derive(Clone, Debug, Default)]
pub(crate) struct Geometry {
    content: [u8; 32],
    layers: Vec<Layer>,
}

#[derive(Clone, Debug, PartialEq)]
struct Layer {
    bounds: Rect,
    decorated_map: bool,
    text_layout: Option<text::Layout>,
    // Map centre and zoom, then the actual raster transform in tile pixels.
    view: Option<[f64; 3]>,
    projection: Option<[f64; 3]>,
}

// Pins, strokes and captions use fixed pixel sizes. Scaling those together
// with the map would temporarily put markers or labels in the wrong place.
fn plain_map(item: &SceneItem) -> bool {
    item.kind == "map" && !item.annotations
}

impl Geometry {
    pub(super) fn record(
        &mut self,
        item: &SceneItem,
        bounds: Rect,
        projection: Option<[f64; 3]>,
        text_layout: Option<text::Layout>,
    ) {
        let map = plain_map(item);
        self.layers.push(Layer {
            bounds,
            decorated_map: item.kind == "map" && item.annotations,
            text_layout,
            view: map.then(|| {
                item.view
                    .as_ref()
                    .map_or([0.5, 0.5, 1.0], |v| [v.center[0], v.center[1], v.zoom])
            }),
            projection: projection.filter(|_| map),
        });
    }

    pub(super) fn seal(
        &mut self,
        mut hash: Sha256,
        scene: &Scene,
        size: [u32; 2],
    ) -> Result<(), String> {
        let mut items = scene.items.clone();
        for item in items.iter_mut().filter(|item| !item.hidden) {
            if matches!(item.kind.as_str(), "text" | "handout") {
                // Keep logical text sizes fixed. Rounding both edges to
                // pixels can change the measured tile size during a drag.
                item.rect[..2].fill(0.);
            } else {
                item.rect = [0.; 4];
            }
            if plain_map(item) {
                item.view = None;
            }
        }
        // Includes stacking order, visibility, labels, fit, all hidden items
        // and the already-checked source/annotation digests from this render.
        bind(&mut hash, &(&scene.id, scene.canvas, size, items))?;
        self.content = hash.finalize().into();
        Ok(())
    }
}

fn crosses(from: Rect, to: Rect, [x, y, w, h]: Rect) -> bool {
    x < (from[0] + from[2]).max(to[0] + to[2])
        && y < (from[1] + from[3]).max(to[1] + to[3])
        && x + w > from[0].min(to[0])
        && y + h > from[1].min(to[1])
}

/// For one confirmed pair only. The TV can interpolate what it already sees
/// while the next flattened picture becomes visible.
pub(crate) fn movement(old: &Geometry, new: &Geometry) -> Option<Value> {
    if old.content != new.content || old.layers.len() != new.layers.len() {
        return None;
    }
    let mut changes = old
        .layers
        .iter()
        .zip(&new.layers)
        .enumerate()
        .filter(|(_, (a, b))| a != b);
    let (index, (a, b)) = changes.next()?;
    let (from, to) = (a.bounds, b.bounds);
    // A foreground layer might cover the start, the end or the path between.
    if changes.next().is_some()
        || old.layers[index + 1..]
            .iter()
            .any(|front| crosses(from, to, front.bounds))
    {
        return None;
    }
    if from != to {
        // Reflowing a paragraph or simultaneously changing the crop needs
        // an atomic replacement, not a stretch of the old rendered pixels.
        if a.view != b.view
            || a.text_layout != b.text_layout
            || (a.decorated_map && from[2..] != to[2..])
        {
            return None;
        }
        return Some(json!({"from":from, "to":to}));
    }
    let [x, y, old_scale] = a.projection?;
    let [next_x, next_y, new_scale] = b.projection?;
    let scale = new_scale / old_scale;
    let dx = next_x - x * scale;
    let dy = next_y - y * scale;
    let (w, h) = (f64::from(from[2]), f64::from(from[3]));
    // No common pixels between the two crops.
    if dx >= w || dy >= h || dx + w * scale <= 0. || dy + h * scale <= 0. {
        return None;
    }
    Some(json!({"from":from, "to":to, "pan":[dx,dy,scale]}))
}
