//! Only the current public effect may reach a TV. Bind a card to the
//! specific reviewed source. A changed or revoked card leaves the base frame
//! usable. Map anchors use the same authorised marks as the rendered picture.
use super::*;
use scenes::{VisualCue, VisualFamily};
use std::collections::BTreeMap;

const CHANGED: &str = "This card changed or is unavailable. Preview the scene again.";
const MISSING: &str = "Choose a visible, shared map detail in this view.";

pub(crate) fn simple_visual(cue: &VisualCue) -> Option<Value> {
    if cue.shows_artwork() {
        return None;
    }
    drawing(cue)
}

fn drawing(cue: &VisualCue) -> Option<Value> {
    let mut effect = json!({"kind":cue.kind,"durationMs":cue.duration_ms,"color":cue.color});
    match cue.family()? {
        VisualFamily::Title => {
            effect["text"] = json!(cue.text);
            effect["placement"] = json!(cue.placement);
        }
        VisualFamily::Focus => {
            effect["center"] = json!(cue.center);
            effect["radius"] = json!(cue.radius);
        }
        VisualFamily::Edge => effect["icon"] = json!(cue.icon),
        VisualFamily::Weather => {
            if cue.kind == "atmosphere" {
                effect["recipe"] = cue.recipe.as_ref()?.project()?;
            }
            if let Some(strength) = cue.strength {
                effect["strength"] = json!(strength);
            }
            if let Some(flash) = cue.flash {
                effect["flash"] = json!(flash);
            }
        }
        VisualFamily::Card | VisualFamily::Highlight => return None,
    }
    Some(effect)
}

fn card<'a>(
    state: &AppState,
    sources: &'a Sources,
    cue: &VisualCue,
    reads: &mut FrameReads,
) -> Result<(Picture<'a>, String), String> {
    if !cue.card() && !cue.shows_artwork() {
        return Err(CHANGED.into());
    }
    let mut hash = Sha256::new();
    bind(&mut hash, &(&sources.campaign, &cue.kind, &cue.source_id))?;
    let picture = sources.artwork(
        state,
        if cue.shows_artwork() {
            "image"
        } else {
            &cue.kind
        },
        cue.source_id.as_deref().ok_or(CHANGED)?,
        MapAnnotations::all(false),
        &mut hash,
        reads,
    )?;
    Ok((picture, format!("{:x}", hash.finalize())))
}

// Resolve cards and artwork in one scan. TV polls recheck the active
// sources together without decoding, resizing or encoding them again.
pub(crate) fn approvals<'a>(
    state: &AppState,
    cues: impl Iterator<Item = &'a VisualCue>,
) -> BTreeMap<String, String> {
    let cards: Vec<_> = cues
        .filter(|cue| cue.card() || cue.shows_artwork())
        .collect();
    if cards.is_empty() {
        return BTreeMap::new();
    }
    let selected = cards
        .iter()
        .filter_map(|c| c.source_id.as_deref())
        .collect();
    let Ok(sources) = Sources::read(state, None, &selected) else {
        return BTreeMap::new();
    };
    let mut reads = FrameReads::default();
    let mut approved = BTreeMap::new();
    for cue in cards {
        let Ok((picture, proof)) = card(state, &sources, cue, &mut reads) else {
            continue;
        };
        if sources
            .check_aliases(state, &[picture.bytes.len()], picture.selected, |d| {
                d == picture.digest
            })
            .is_ok()
        {
            approved.insert(cue.id.clone(), proof);
        }
    }
    if state.version() != sources.epoch {
        approved.clear();
    }
    approved
}

pub(crate) fn visual_approvals(state: &AppState, scene: &Scene) -> BTreeMap<String, String> {
    // A silent scene reaches this stage before the picture renderer has
    // enforced the cue count and source-ID limits.
    if scene.visual_cues.is_empty() || scenes::validate(scene).is_err() {
        return BTreeMap::new();
    }
    approvals(state, scene.visual_cues.iter())
}

pub(crate) fn visual_approval(
    state: &AppState,
    scene: &Scene,
    cue: &VisualCue,
) -> Result<String, String> {
    approvals(state, scene.visual_cues.iter().filter(|c| *c == cue))
        .remove(&cue.id)
        .ok_or_else(|| CHANGED.into())
}

fn project_card(
    state: &AppState,
    cue: &VisualCue,
    expected: Option<&str>,
) -> Result<Value, String> {
    let id = cue.source_id.as_deref().ok_or(CHANGED)?;
    let sources = Sources::read(state, None, &HashSet::from([id]))?;
    let (picture, proof) = card(state, &sources, cue, &mut FrameReads::default())?;
    if expected.is_some_and(|approved| approved != proof) {
        return Err(CHANGED.into());
    }
    let pixels = picture.decode(&sources, state)?;
    let png = if cue.shows_artwork() {
        let format = "Choose a still transparent PNG for the artwork layer.";
        let decoder =
            image::codecs::png::PngDecoder::new(std::io::Cursor::new(picture.bytes.as_slice()))
                .map_err(|_| format)?;
        if decoder.is_apng().map_err(|_| format)? {
            return Err(format.into());
        }
        raster::artwork(&pixels)?
    } else {
        raster::card(&pixels)?
    };
    if png.len() > 1_100_000 || state.version() != sources.epoch {
        return Err(CHANGED.into());
    }
    let mut effect = if cue.shows_artwork() {
        drawing(cue).ok_or(CHANGED)?
    } else {
        json!({"kind":cue.kind, "color":cue.color, "durationMs":cue.duration_ms,"placement":cue.placement})
    };
    effect["data"] = json!(BASE64_STANDARD.encode(png));
    Ok(effect)
}

#[derive(Serialize)]
struct Feature {
    id: String,
    kind: Kind,
    label: String,
    #[serde(skip)]
    center: Point,
}

// A duplicate ID is ambiguous even when its other copy is private, currently
// covered by fog, or in a category disabled on this layer.
fn duplicate_ids(extra: &Extra) -> HashSet<&str> {
    let mut seen = HashSet::new();
    let mut duplicates = HashSet::new();
    for kind in Kind::ALL {
        if let Some(items) = extra.get(kind.key()).and_then(Value::as_array) {
            for item in items {
                if let Some(id) = item.get("id").and_then(Value::as_str)
                    && !seen.insert(id)
                {
                    duplicates.insert(id);
                }
            }
        }
    }
    duplicates
}

fn features(
    state: &AppState,
    scene: &Scene,
    layer_id: &str,
    expected: Option<&str>,
) -> Result<Vec<Feature>, String> {
    let index = scene
        .items
        .iter()
        .position(|item| item.id == layer_id)
        .ok_or(MISSING)?;
    let item = &scene.items[index];
    let id = item.source_id.as_deref().ok_or(MISSING)?;
    if item.hidden
        || item.kind != "map"
        || !item.annotations.any()
        || expected.is_some_and(|source| source != id)
    {
        return Err(MISSING.into());
    }
    let sources = Sources::read(state, None, &HashSet::from([id]))?;
    let picture = sources.picture(state, item, &mut Sha256::new(), &mut FrameReads::default())?;
    let pixels = picture.decode(&sources, state)?;
    let result = visible_features(scene, index, &sources, &picture, &pixels, |_| true)?;
    if state.version() != sources.epoch {
        return Err(MISSING.into());
    }
    Ok(result)
}

// Use the same visibility and clipping rules for the editor, a trigger and
// the new position of a running highlight on a camera frame.
fn visible_features(
    scene: &Scene,
    index: usize,
    sources: &Sources,
    picture: &Picture,
    pixels: &tiny_skia::Pixmap,
    include: impl Fn(&str) -> bool,
) -> Result<Vec<Feature>, String> {
    let item = &scene.items[index];
    let id = item.source_id.as_deref().ok_or(MISSING)?;
    let duplicate = duplicate_ids(&sources.selected.get(id).ok_or(MISSING)?.meta.extra);
    let annotations = picture.annotations.as_ref().map_err(Clone::clone)?;
    let mut result = Vec::new();
    for (kind, marks, name) in [
        (Kind::Pin, &annotations.pins, "Pin"),
        (Kind::Route, &annotations.routes, "Route"),
        (Kind::Territory, &annotations.territories, "Territory"),
    ] {
        let mut count = 0;
        for mark in marks {
            let Some(key) = mark.source.get("id").and_then(Value::as_str).filter(|id| {
                include(id) && scenes::valid_visual_reference(id) && !duplicate.contains(*id)
            }) else {
                continue;
            };
            let Some((center, point)) =
                raster::feature_anchor(scene.canvas, item, pixels, kind, mark.points.clone())
            else {
                continue;
            };
            // Treat any covering layer conservatively, including transparent
            // artwork which may still be opaque at the anchor.
            if picture
                .mask
                .as_ref()
                .is_some_and(|(_, mask, _)| !mask.covers(&[point], false))
                || scene.items.iter().enumerate().any(|(i, other)| {
                    let [x, y, w, h] = other.rect;
                    (i > index || other.kind == "countdown")
                        && !other.hidden
                        && (x..x + w).contains(&center[0])
                        && (y..y + h).contains(&center[1])
                })
            {
                continue;
            }
            count += 1;
            let label = mark.label.or_else(|| {
                if kind != Kind::Route {
                    return None;
                }
                mark.source
                    .get("name")?
                    .as_str()
                    .filter(|s| text::valid_caption(s))
            });
            result.push(Feature {
                id: key.to_string(),
                kind,
                center,
                label: label.map_or_else(|| format!("{name} {count}"), str::to_owned),
            });
        }
    }
    Ok(result)
}

fn highlight(cue: &VisualCue, center: Point) -> Value {
    json!({"kind":"focus","center":center,"radius":cue.radius,
        "durationMs":cue.duration_ms,"color":cue.color})
}

impl Geometry {
    // Resolve configured anchors during the existing render. This avoids a
    // second source scan and also covers a cue triggered mid-render.
    pub(super) fn record_highlights(
        &mut self,
        scene: &Scene,
        index: usize,
        sources: &Sources,
        picture: &Picture,
        pixels: &tiny_skia::Pixmap,
    ) -> Result<(), String> {
        let layer = &scene.items[index];
        let cues = scene.visual_cues.iter().filter(|cue| {
            cue.family() == Some(VisualFamily::Highlight)
                && cue.layer_id.as_ref() == Some(&layer.id)
                && cue.source_id == layer.source_id
        });
        if cues.clone().next().is_none() {
            return Ok(());
        }
        let features = visible_features(scene, index, sources, picture, pixels, |id| {
            cues.clone()
                .any(|cue| cue.feature_id.as_deref() == Some(id))
        })?;
        for cue in cues {
            if let Some(feature) = features
                .iter()
                .find(|f| cue.feature_id.as_ref() == Some(&f.id))
            {
                self.highlights
                    .insert(cue.id.clone(), Arc::new(highlight(cue, feature.center)));
            }
        }
        Ok(())
    }
}

/// Only the GM gets labels and IDs. A trial or trigger resolves them afresh.
pub(crate) fn visual_features(
    state: &AppState,
    scene: &Scene,
    layer_id: &str,
) -> Result<Value, String> {
    scenes::validate_layout(scene)?;
    Ok(json!(features(state, scene, layer_id, None)?))
}

fn project(
    state: &AppState,
    scene: &Scene,
    cue: &VisualCue,
    expected: Option<&str>,
) -> Result<Value, String> {
    if cue.card() || cue.shows_artwork() {
        return project_card(state, cue, expected);
    }
    if cue.family() == Some(VisualFamily::Highlight) {
        let layer = cue.layer_id.as_deref().ok_or(MISSING)?;
        let key = cue.feature_id.as_deref().ok_or(MISSING)?;
        let feature = features(state, scene, layer, cue.source_id.as_deref())?
            .into_iter()
            .find(|feature| feature.id == key)
            .ok_or(MISSING)?;
        return Ok(highlight(cue, feature.center));
    }
    simple_visual(cue).ok_or_else(|| "Unknown visual preset.".into())
}

/// A private trial may run while another cue is still incomplete.
pub(crate) fn project_visual(
    state: &AppState,
    scene: &Scene,
    cue: &VisualCue,
) -> Result<Value, String> {
    let mut trial = scene.clone();
    trial.visual_cues = vec![cue.clone()];
    // A gallery draft has no group yet. Only its own settings are on trial.
    trial.visual_cue_groups.clear();
    trial.visual_cues[0].group_id = None;
    scenes::validate(&trial)?;
    project(state, &trial, cue, None)
}

/// Only a prepared cue on this exact presentation may be triggered. A card
/// without a matching preview proof must wait for the next approved Show.
pub(crate) fn project_visual_verified(
    state: &AppState,
    scene: &Scene,
    cue: &VisualCue,
    expected: Option<&str>,
) -> Result<Value, String> {
    if !scene.visual_cues.contains(cue)
        || ((cue.card() || cue.shows_artwork()) && expected.is_none())
    {
        return Err(CHANGED.into());
    }
    project(state, scene, cue, expected)
}
