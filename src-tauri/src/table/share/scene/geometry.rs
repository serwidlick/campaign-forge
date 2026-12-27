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
    // Host-only index. Receivers get only the active ring's public geometry.
    pub(crate) highlights: super::HashMap<String, super::Arc<Value>>,
    // Link visibility can change during a redraw. The GM's reviewed
    // handouts and battle grids must remain identical. Date labels are
    // checked separately so a versioned calendar edit can refresh them.
    pub(crate) map_links: super::HashSet<String>,
    // Pages whose portrait and name decide how a token looks.
    pub(crate) token_pages: super::HashSet<String>,
    pub(crate) reviewed: [u8; 32],
}

#[derive(Clone, Debug, PartialEq)]
struct Layer {
    bounds: Rect,
    transparent: bool,
    decorated_map: bool,
    text_layout: Option<text::Layout>,
    // Map centre and zoom, then the actual raster transform in tile pixels.
    view: Option<[f64; 3]>,
    projection: Option<[f64; 3]>,
}

impl Geometry {
    pub(crate) fn shows_token(&self, page: &str) -> bool {
        self.token_pages.contains(&page.to_ascii_lowercase())
    }

    /// Start from a picture whose still parts are used again.
    pub(super) fn of_same_base(previous: &Self) -> Self {
        Self {
            token_pages: Default::default(),
            reviewed: [0; 32],
            ..previous.clone()
        }
    }

    pub(crate) fn can_sample_pan(&self) -> bool {
        self.layers.len() == 1 && self.layers[0].projection.is_some()
    }

    pub(super) fn record(
        &mut self,
        item: &SceneItem,
        bounds: Rect,
        projection: Option<[f64; 3]>,
        text_layout: Option<text::Layout>,
    ) {
        // A projection is available when the map has no approved overlays.
        // Never scale fixed-size pins, strokes or labels with the map.
        self.layers.push(Layer {
            bounds,
            transparent: item.transparent,
            decorated_map: item.kind == "map" && projection.is_none(),
            text_layout,
            view: projection.map(|_| {
                item.view
                    .as_ref()
                    .map_or([0.5, 0.5, 1.0], |v| [v.center[0], v.center[1], v.zoom])
            }),
            projection,
        });
    }

    pub(super) fn seal(
        &mut self,
        mut hash: Sha256,
        scene: &Scene,
        size: [u32; 2],
    ) -> Result<(), String> {
        let mut items = scene.items.clone();
        items.sort_by_key(|item| item.kind == "countdown");
        for (item, layer) in items
            .iter_mut()
            .filter(|item| !item.hidden)
            .zip(&self.layers)
        {
            if matches!(
                item.kind.as_str(),
                "text" | "handout" | "initiative" | "date" | "progress" | "dice" | "countdown"
            ) || item.style.as_ref().is_some_and(|s| s.border != "none")
            {
                // Keep logical text sizes fixed. Rounding both edges to
                // pixels can change the measured tile size during a drag.
                item.rect[..2].fill(0.);
            } else {
                item.rect = [0.; 4];
            }
            if layer.projection.is_some() {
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
    // A foreground layer might cover the path. A transparent moving tile
    // would also drag any lower pixels baked into the flattened picture.
    let overlaps = |other: &Layer| crosses(from, to, other.bounds);
    if changes.next().is_some()
        || old.layers[index + 1..].iter().any(overlaps)
        || (a.transparent && old.layers[..index].iter().any(overlaps))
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
