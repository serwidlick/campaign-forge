//! A screen gets one flattened PNG. The source graph, digests, layout and
//! handout warning are host data, including for a one-item presentation.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use base64::prelude::*;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tiny_skia::{Pixmap, PixmapPaint, Transform};

use crate::storage::{
    AppState, Element, ElementMeta, Extra,
    fog::{Mask, Point, dimensions},
    looks_like_uuid,
    scenes::{self, MapAnnotations, Scene, SceneItem},
};

use super::{
    ScreenHandout, Viewer, can_see, drawing, fog, handout,
    map::{self, Kind},
    project_handout,
};

// Test-only counters for the opt-in loopback workload. Never collect
// campaign identifiers, names, paths or frame contents.
#[cfg(test)]
pub(crate) mod timings {
    use std::sync::atomic::{AtomicU64, Ordering};
    pub(crate) static SCANS: AtomicU64 = AtomicU64::new(0);
    pub(crate) static IMAGE_CHECKS: AtomicU64 = AtomicU64::new(0);
    pub(crate) static RENDER: AtomicU64 = AtomicU64::new(0);
    pub(crate) static ENCODE: AtomicU64 = AtomicU64::new(0);
    pub(crate) fn take() -> [u64; 3] {
        [&SCANS, &RENDER, &ENCODE].map(|c| c.swap(0, Ordering::Relaxed))
    }
}
mod battle;
mod board;
mod checks;
mod counters;
pub(crate) use checks::{ItemIssue, RenderError, check_scene};
mod geometry;
mod initiative;
pub(crate) use initiative::TurnOrder;
mod show;
pub(crate) use show::{ShowState, Step};
mod change;
pub(crate) use change::{Shown, exact_change};
mod stage;
pub(crate) use stage::{Fresh, Op, Stage, json as pieces_json};
mod tokens;
pub(crate) use tokens::looks_differ;
mod paths;
mod pins;
pub(super) mod raster;
#[cfg(test)]
mod tests;
mod text;
pub(crate) mod visual;

pub(crate) use geometry::{Geometry, movement};

// Captured with the rendered picture for the GM only. An approved battle
// or a running turn board may currently have no public combatants.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunningRoster {
    running: bool,
    can_start: bool,
    can_next: bool,
    can_previous: bool,
    names: Vec<String>,
    current: Option<usize>,
    /// Rows of the encounter. Host only.
    #[serde(skip)]
    rows: Vec<usize>,
}

impl RunningRoster {
    pub(crate) fn current(&self) -> Option<usize> {
        self.current
    }
}

pub(crate) type TurnRosters = HashMap<String, RunningRoster>;

pub(crate) struct Rendered {
    pub show: ShowState,
    pub can_advance_day: bool,
    /// Public roster position from the exact projection used to draw the board.
    pub active_turn: Option<usize>,
    pub date_labels: HashMap<String, String>,
    pub turn_rosters: TurnRosters,
    pub review_required: bool,
    pub(crate) geometry: Geometry,
    /// A picture with a battle map or a turn order is kept in pieces. Its
    /// flattened picture, thumbnail and poster are made when one is needed.
    pub stage: Option<Stage>,
    pub thumbnail: Vec<u8>,
    /// The approved video backdrop before interactive layers are painted.
    pub video_poster: Option<Vec<u8>>,
    pub png: Vec<u8>,
    pub fingerprint: String,
    pub whole_body: bool,
    pub approved: Arc<Approved>,
}

/// The picture on the screen now. Its tokens keep their numbers, and with
/// its geometry its still parts can be used again.
#[derive(Clone, Copy)]
pub(crate) struct Previous<'a> {
    pub stage: &'a Stage,
    pub geometry: Option<&'a Geometry>,
}

/// Every page and picture that one checked render was made from. The same
/// layers can be drawn again from it without reading a file, for as long as
/// the caller knows that check still holds.
#[cfg_attr(test, derive(Default))]
pub(crate) struct Approved {
    sources: Sources,
    reads: FrameReads,
}

impl Approved {
    /// The version of the campaign that these were read from.
    pub(crate) fn version(&self) -> u64 {
        self.sources.epoch
    }

    /// The campaign has not changed since these were read.
    pub(crate) fn is_current(&self, state: &AppState) -> bool {
        self.sources.epoch == state.version()
    }
}

const DUPLICATE: &str = "Reconcile duplicate copies of this page or its references first.";
const PRIVATE: &str =
    "Choose an existing page. For a covered map, publish a valid mask for everyone.";
const CONFLICT: &str =
    "This picture also belongs to a private or protected source. Choose another picture.";

/// Protected pages never qualify for the ordinary raw-source path.
pub(crate) fn protected(extra: &Extra) -> bool {
    extra.contains_key("fog") || extra.contains_key(crate::storage::secrets::SECRET)
}

/// Pages no screen may show by themselves: covered maps have their own path,
/// and a secret's words go on a screen only as text the GM writes there.
pub(crate) fn withheld(meta: &ElementMeta) -> bool {
    protected(&meta.extra) || super::gm_only(&meta.kind, &meta.extra)
}

/// A link can point to a published fog map, never to its raw image.
pub(crate) fn map_link_visible(state: &AppState, meta: &ElementMeta) -> bool {
    if !protected(&meta.extra) {
        return super::page_visible_to(&meta.kind, &meta.extra, None);
    }
    let read_digest = || {
        let path = meta.extra.get("image")?.as_str()?;
        scenes::asset_digest(state, path, &[])
            .ok()
            .flatten()
            .map(|digest| scenes::hex_digest(&digest))
    };
    fog::published(state, meta, read_digest, None).is_some()
}

struct SceneLink {
    // Only a public page can supply a caption to an indirect map link.
    name: Option<String>,
    is_map: bool,
    is_character: bool,
    // For the token of a combatant the GM ticked Show on screen, on a page
    // that can stay private.
    likeness: Option<tokens::Likeness>,
}

#[derive(Eq, Hash, PartialEq)]
struct AssetReference {
    id: String,
    field: &'static str,
    path: String,
    selectable: bool,
}

/// None denotes a duplicate ID. Keep only the metadata needed for permission
/// checks and the selected sources. Never index a conflict by picking a winner.
#[cfg_attr(test, derive(Default))]
struct Sources {
    epoch: u64,
    pages: HashMap<String, Option<(String, bool)>>,
    links: HashMap<String, SceneLink>,
    selected: HashMap<String, Element>,
    protected: HashSet<AssetReference>,
    originals: Vec<(String, [u8; 32])>,
    campaign: (String, String),
    calendar: Option<Value>,
}

impl Sources {
    fn literal(state: &AppState) -> Result<Self, String> {
        let epoch = state.version();
        let campaign = state.live_campaign_meta().map_err(|e| e.to_string())?;
        Ok(Self {
            epoch,
            pages: HashMap::new(),
            links: HashMap::new(),
            selected: HashMap::new(),
            protected: HashSet::new(),
            originals: vec![],
            campaign: (campaign.id, campaign.path),
            calendar: campaign.extra.get("calendar").cloned(),
        })
    }

    fn read(
        state: &AppState,
        viewer: Option<&Viewer<'_>>,
        selected: &HashSet<&str>,
    ) -> Result<Self, String> {
        Self::read_for_source_edit(state, viewer, selected, None)
    }

    fn read_for_source_edit(
        state: &AppState,
        viewer: Option<&Viewer<'_>>,
        selected: &HashSet<&str>,
        previous: Option<(&Element, &str)>,
    ) -> Result<Self, String> {
        #[cfg(test)]
        timings::SCANS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let epoch = state.version();
        let mut pages = HashMap::new();
        let mut links = HashMap::new();
        let mut sources = HashMap::new();
        let mut assets = Vec::new();
        let mut originals = Vec::new();
        let campaign = state
            .visit_live_elements(|element| {
                // Recheck the previously approved source set across a single
                // verified source save, without accepting unrelated file changes.
                let element = match previous {
                    Some((old, new_version))
                        if element.meta.id == old.meta.id && element.version == new_version =>
                    {
                        old.clone()
                    }
                    _ => element,
                };
                let meta = &element.meta;
                let id = meta.id.to_ascii_lowercase();
                // Protection follows a file across a change of element kind.
                let raw = can_see(&meta.kind, &meta.extra, viewer);
                let mut public = raw;
                if let Some(mask) = meta.extra.get("fog") {
                    if let Some(digest) = mask
                        .get("imageDigest")
                        .and_then(Value::as_str)
                        .and_then(fog::digest)
                    {
                        originals.push((id.clone(), digest));
                    }
                    if !selected.is_empty() && meta.kind == "map" {
                        public = map_link_visible(state, meta);
                    }
                }
                // A combatant needs the linked page's kind and portrait, even
                // when the GM keeps the sheet private. Never copy a private
                // name into `name`: that one supplies captions.
                if !selected.is_empty() && (public || !protected(&meta.extra)) {
                    let name = (public && meta.name.len() <= text::MAX_CAPTION_BYTES)
                        .then(|| meta.name.clone());
                    let is_map = meta.kind == "map";
                    let is_character = meta.kind == "character";
                    links.insert(
                        id.clone(),
                        SceneLink {
                            name,
                            is_map,
                            is_character,
                            likeness: tokens::Likeness::of(meta),
                        },
                    );
                }
                pages
                    .entry(id.clone())
                    .and_modify(|entry| *entry = None)
                    .or_insert_with(|| Some((element.version.clone(), public)));
                for (key, role) in [
                    ("image", meta.kind == "map"),
                    ("portrait", true),
                    ("file", meta.kind == "document"),
                ] {
                    if let Some(path) = meta
                        .extra
                        .get(key)
                        .and_then(Value::as_str)
                        // Other frontmatter can use these keys for URLs or
                        // plain text. Keep alternate asset spellings for the
                        // strict storage check, including Windows separators.
                        .filter(|path| {
                            path.split_once(['/', '\\'])
                                .is_some_and(|(root, _)| root.eq_ignore_ascii_case("assets"))
                        })
                    {
                        assets.push((
                            AssetReference {
                                id: id.clone(),
                                field: key,
                                path: path.to_owned(),
                                selectable: role && key != "file" && !protected(&meta.extra),
                            },
                            role && raw,
                        ));
                    }
                }
                if selected.contains(meta.id.as_str()) {
                    sources.insert(meta.id.clone(), element);
                }
            })
            .map_err(|_| "Could not verify the campaign files.")?;
        let protected = assets
            .into_iter()
            .filter_map(|(mut asset, public)| {
                if matches!(pages.get(&asset.id), Some(None)) {
                    asset.selectable = false;
                } else if public {
                    return None;
                }
                Some(asset)
            })
            .collect();
        Ok(Self {
            epoch,
            pages,
            links,
            selected: sources,
            protected,
            originals,
            campaign: (campaign.id, campaign.path),
            calendar: campaign.extra.get("calendar").cloned(),
        })
    }

    fn public_version(&self, id: &str) -> Result<Option<&str>, String> {
        if id.trim().is_empty() || id.contains(char::is_control) {
            return Ok(None);
        }
        match self.pages.get(&id.to_ascii_lowercase()) {
            Some(None) => Err(DUPLICATE.into()),
            Some(Some((version, true))) => Ok(Some(version)),
            _ => Ok(None),
        }
    }

    // The GM selects the layer. Player sharing still controls indirect
    // references, and only a verified published mask can unlock a fog map.
    fn scene_page(&self, id: &str) -> Result<&Element, String> {
        if id.trim().is_empty() || id.contains(char::is_control) {
            return Err(PRIVATE.into());
        }
        let public = self.public_version(id)?.is_some();
        let source = self.selected.get(id).ok_or(PRIVATE)?;
        if super::theories::kept_from_screens(&source.meta.kind, &source.meta.extra) {
            return Err(PRIVATE.into());
        }
        if super::gm_only(&source.meta.kind, &source.meta.extra) {
            return Err("Choose another page. A secret cannot be shown on a screen.".into());
        }
        if !public && protected(&source.meta.extra) {
            return Err(PRIVATE.into());
        }
        Ok(source)
    }

    fn combatant_link(&self, id: &str) -> Result<Option<bool>, String> {
        if id.trim().is_empty() || id.contains(char::is_control) {
            return Ok(None);
        }
        let key = id.to_ascii_lowercase();
        if matches!(self.pages.get(&key), Some(None)) {
            return Err(DUPLICATE.into());
        }
        Ok(self.links.get(&key).map(|link| link.is_character))
    }

    fn handout(&self, id: &str) -> Result<ScreenHandout, String> {
        let source = self.scene_page(id)?;
        if protected(&source.meta.extra) {
            return Err(PRIVATE.into());
        }
        project_handout(&self.campaign, source, &self.pages)
    }

    /// Equal bytes include hard links and alternate spellings as well as
    /// independent copies. Stat first to avoid hashing unrelated large files.
    fn check_aliases(
        &self,
        state: &AppState,
        sizes: &[usize],
        selected: Option<(&str, &str)>,
        mut matches: impl FnMut([u8; 32]) -> bool,
    ) -> Result<(), String> {
        if sizes.is_empty() {
            return Ok(());
        }
        // A published reveal may only use its own covered original.
        let exempt = |id: &str, key: &str| {
            selected.is_some_and(|(page, field)| field == key && page.eq_ignore_ascii_case(id))
        };
        if self
            .originals
            .iter()
            .any(|(id, digest)| !exempt(id, "image") && matches(*digest))
        {
            return Err(CONFLICT.into());
        }
        // Pages can reuse the very same portrait or map. A different file,
        // another role, ambiguous identity or a fog mask still blocks a match.
        // Player downloads and imported pictures never have a selection here.
        let artwork = selected.and_then(|(id, field)| {
            let page = &self.selected.get(id)?.meta.extra;
            if protected(page) {
                return None;
            }
            Some((field, page.get(field)?.as_str()?))
        });
        for asset in &self.protected {
            if exempt(&asset.id, asset.field)
                || (asset.selectable && artwork == Some((asset.field, asset.path.as_str())))
            {
                continue;
            }
            if let Some(digest) = scenes::asset_digest(state, &asset.path, sizes)?
                && matches(digest)
            {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    }
}

/// Check the very bytes about to be returned by the player asset handler,
/// in addition to its normal path and audience check.
pub(crate) fn check_player_asset(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
    bytes: &[u8],
) -> Result<(), String> {
    if scenes::matches_screen_media(state, bytes, None)? {
        return Err(CONFLICT.into());
    }
    let sources = Sources::read(state, viewer, &HashSet::new())?;
    // A player document can be hundreds of MiB. Avoid hashing it unless
    // at least one protected file has the right length.
    let mut target = None;
    sources.check_aliases(state, &[bytes.len()], None, |digest| {
        digest == *target.get_or_insert_with(|| <[u8; 32]>::from(Sha256::digest(bytes)))
    })
}

#[derive(Serialize)]
struct Annotation<'a> {
    source: &'a Value,
    // Geometry is already bound through the source. Keep the checked
    // coordinates for the two renderers, without hashing them twice.
    #[serde(skip)]
    points: Vec<Point>,
    color: u32,
    label: Option<&'a str>,
    links_map: bool,
    // Navigation is for the GM editor only, never part of a screen proof.
    #[serde(skip)]
    element_id: Option<&'a str>,
}

#[derive(Default, Serialize)]
struct Annotations<'a> {
    pins: Vec<Annotation<'a>>,
    routes: Vec<Annotation<'a>>,
    territories: Vec<Annotation<'a>>,
    #[serde(skip)]
    hidden: map::Hidden,
    #[serde(skip)]
    links: HashSet<String>,
}

impl Annotations<'_> {
    fn is_empty(&self) -> bool {
        self.pins.is_empty() && self.routes.is_empty() && self.territories.is_empty()
    }
}

impl Sources {
    fn annotations<'a>(
        &'a self,
        map: &'a Extra,
        mask: Option<&Mask>,
        settings: MapAnnotations,
        hash: &mut Sha256,
    ) -> Result<Annotations<'a>, String> {
        // Link visibility is checked on every scan. The projected marks below
        // already bind each link, caption and icon, independent of unrelated
        // changes to the linked page (e.g. an encounter turn).
        let mut links = HashSet::new();
        let selection = map::select(map, mask, settings, |id| -> Result<_, String> {
            // Track both visible and withheld targets for future redraws.
            links.insert(id.to_ascii_lowercase());
            Ok(self.public_version(id)?.is_some())
        })?;
        if selection.limited {
            return Err("Simplify this map or turn off its screen annotations.".into());
        }
        let mut result = Annotations {
            hidden: selection.hidden,
            links,
            ..Annotations::default()
        };
        for mark in selection.marks {
            let (group, label_key) = match mark.kind {
                Kind::Pin => (&mut result.pins, Some("label")),
                Kind::Route => (&mut result.routes, None),
                Kind::Territory => (&mut result.territories, Some("name")),
            };
            let linked = mark
                .link
                .and_then(|id| self.links.get(&id.to_ascii_lowercase()));
            // An explicit caption takes precedence, even when unsafe. Never
            // substitute a different name for it.
            let label = label_key.and_then(|key| {
                mark.source
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|label| !label.trim().is_empty())
                    .or(linked.and_then(|page| page.name.as_deref()))
                    .filter(|label| text::valid_caption(label))
            });
            group.push(Annotation {
                source: mark.source,
                color: mark.color,
                points: mark.points,
                label,
                links_map: mark.kind == Kind::Pin && linked.is_some_and(|page| page.is_map),
                element_id: mark
                    .link
                    .filter(|id| mark.kind != Kind::Route && looks_like_uuid(id)),
            });
        }
        // Include the projected list: a newly visible link adds a marker even
        // if the map's own version has not changed.
        bind(hash, &result)?;
        Ok(result)
    }
}

/// The sources of a still layer prove the picture and decide its pixels.
fn bind_layer(own: Sha256, hash: &mut Sha256, stage: Option<&mut stage::Builder>) {
    let own = own.finalize();
    hash.update(own);
    if let Some(stage) = stage {
        stage.key.update(own);
    }
}

fn bind(hash: &mut Sha256, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "Could not verify this scene.")?;
    hash.update(Sha256::digest(bytes));
    Ok(())
}

/// Player access changes the file version, even when the GM's chosen
/// content hasn't changed. Keep storage's full version for writes and
/// protected maps. Top-level sharing, the edit timestamp, relations and a
/// status that isn't part of play are irrelevant to the ordinary scene
/// source. Row and pin flags still count.
pub(crate) fn scene_revision(page: &Element) -> Result<String, String> {
    let meta = &page.meta;
    if protected(&meta.extra) {
        return Ok(page.version.clone());
    }
    let fields: std::collections::BTreeMap<_, _> = meta
        .extra
        .iter()
        .filter(|(key, _)| match key.as_str() {
            "shared" | "audience" | "relations" => false,
            "status" => super::has_public_status(&meta.kind),
            _ => true,
        })
        .collect();
    let mut hash = Sha256::new();
    bind(
        &mut hash,
        &(
            &meta.id,
            &meta.kind,
            &meta.name,
            &meta.tags,
            &meta.created_at,
            fields,
            crate::storage::body_content(&page.body),
        ),
    )?;
    Ok(format!("{:x}", hash.finalize()))
}

fn check_visible(scene: &Scene) -> Result<(), String> {
    if scene.items.iter().all(|item| item.hidden) && !scene.has_media() {
        return Err("Add a visible item before presenting this scene.".into());
    }
    Ok(())
}

pub(crate) fn render(state: &AppState, scene: &Scene) -> Result<Rendered, String> {
    check_visible(scene)?;
    render_live(state, scene)
}

/// Use exactly the public geometry and redaction pass, skipping the
/// full-resolution PNG encode. Nothing is persisted in the campaign.
/// `large` is the half-size picture Now playing shows beside its controls.
pub(crate) fn thumbnail(
    state: &AppState,
    mut scene: Scene,
    large: bool,
) -> Result<Vec<u8>, String> {
    check_visible(&scene)?;
    scenes::validate(&scene)?;
    // The library has no media players. Use the same approved frames as
    // first-frame-only presentations, including the post-render check.
    scene.still = true;
    let mut canvas = raster::canvas(scene.canvas)?;
    let (fingerprint, _, _) = resolve(state, &scene, &mut canvas)?;
    // Library rows have no running display overlay.
    for item in scene
        .items
        .iter()
        .filter(|i| !i.hidden && i.kind == "countdown")
    {
        let mut tile = raster::tile(&canvas, item)?;
        let seconds = item.duration_seconds.unwrap_or(60);
        let text = format!("{:02}:{:02}", seconds / 60, seconds % 60);
        text::draw(&mut tile.image, &text, item.style.as_ref(), false)?;
        if let Some(style) = &item.style {
            tile.border(&style.border);
        }
        tile.composite(&mut canvas);
    }
    let pixels = raster::thumbnail(&canvas, if large { 2 } else { 8 }, None)?;
    check_render(state, &scene, &fingerprint, None)?;
    Ok(pixels)
}

/// Removing the final item while live must replace the previous picture with
/// the empty matte. A new presentation still requires at least one item.
pub(crate) fn render_live(state: &AppState, scene: &Scene) -> Result<Rendered, String> {
    render_at(state, scene, false, TurnOrder::RequireNames).map_err(Into::into)
}

/// Motion frames are still flattened, independently authorised public renders.
/// The final frame always uses the standard full-resolution path.
pub(crate) fn render_at(
    state: &AppState,
    scene: &Scene,
    moving: bool,
    order: TurnOrder,
) -> Result<Rendered, RenderError> {
    render_show(
        state,
        scene,
        moving,
        order,
        ShowState::default(),
        None,
        None,
    )
}

pub(crate) fn render_show(
    state: &AppState,
    scene: &Scene,
    moving: bool,
    order: TurnOrder,
    mut show: ShowState,
    step: Option<&Step>,
    previous: Option<Previous<'_>>,
) -> Result<Rendered, RenderError> {
    scenes::validate(scene)?;
    #[cfg(test)]
    let begin = std::time::Instant::now();
    let overlay = !scene.still && scene.visible_videos().next().is_some();
    let sources = scene_sources(state, scene, None)?;
    let mut reads = FrameReads::default();
    show.prepare(&sources, scene, step)?;
    let can_advance_day = can_advance_day(scene, &sources, &show);
    let finish = |show, resolved, sources, reads| {
        let approved = Arc::new(Approved { sources, reads });
        rendered(scene, show, can_advance_day, resolved, approved)
    };
    // A turn or a move leaves the map and the other layers as they were.
    // Check every one of them again, but draw only the pieces.
    if let Some(Previous {
        stage: old,
        geometry: Some(geometry),
    }) = previous
        && !moving
    {
        let mut stage = stage::Builder::new(Some(old), &show);
        let paint = Paint::Pieces {
            stage: &mut stage,
            size: raster::canvas_size(scene.canvas, 1.),
            previous: geometry,
        };
        let resolved = resolve_with(state, scene, paint, &sources, order, &show, &mut reads)?;
        if old.matches(stage.finished_key()) {
            let mut output = finish(show, resolved, sources, reads)?;
            output.stage = Some(stage.on(old.base.clone()));
            return Ok(output);
        }
    }
    let mut canvas = raster::canvas_at(scene.canvas, if moving { 0.5 } else { 1.0 })?;
    if overlay {
        canvas.data_mut().fill(0);
    }
    let mut stage = stage::Builder::new(previous.map(|p| p.stage), &show);
    let paint = Paint::Full {
        stage: &mut stage,
        canvas: &mut canvas,
    };
    let resolved = resolve_with(state, scene, paint, &sources, order, &show, &mut reads)?;
    let mut output = finish(show, resolved, sources, reads)?;
    #[cfg(test)]
    let encoding = {
        timings::RENDER.store(
            begin.elapsed().as_micros() as u64,
            std::sync::atomic::Ordering::Relaxed,
        );
        std::time::Instant::now()
    };
    let mut under = None;
    let mut poster = None;
    if overlay {
        let mut small = raster::small(&canvas, 8)?;
        posters(state, scene, Some(&mut small), None)?;
        // Capture exactly the checked frames. Reuse the comparison image
        // for video-only scenes and never reopen a cut on a preview read.
        if scene.items.iter().any(|item| !item.hidden) {
            poster = Some(raster::encode(small.clone())?);
        }
        under = Some(small);
    }
    if scene.still {
        output.thumbnail = raster::thumbnail(&canvas, 8, under)?;
        output.video_poster = poster;
        output.png = if overlay {
            raster::encode_overlay(canvas)?
        } else {
            raster::encode(canvas)?
        };
    } else {
        let key = stage.finished_key();
        let base = stage::Base::new(key, canvas, overlay, under, poster);
        output.stage = Some(stage.on(base));
    }
    #[cfg(test)]
    timings::ENCODE.store(
        encoding.elapsed().as_micros() as u64,
        std::sync::atomic::Ordering::Relaxed,
    );
    Ok(output)
}

fn can_advance_day(scene: &Scene, sources: &Sources, show: &ShowState) -> bool {
    scene
        .items
        .iter()
        .any(|item| !item.hidden && !item.locked && item.kind == "date")
        && sources.next_day(show.day()).is_some()
}

fn rendered(
    scene: &Scene,
    show: ShowState,
    can_advance_day: bool,
    resolved: Resolved,
    approved: Arc<Approved>,
) -> Result<Rendered, RenderError> {
    Ok(Rendered {
        show,
        can_advance_day,
        date_labels: resolved.date_labels,
        turn_rosters: resolved.turn_rosters,
        review_required: resolved.review_required,
        active_turn: resolved.active_turn,
        geometry: resolved.geometry,
        fingerprint: scene_proof(resolved.hash, scene)?,
        whole_body: resolved.whole_body,
        approved,
        stage: None,
        thumbnail: Vec::new(),
        video_poster: None,
        png: Vec::new(),
    })
}

/// Draw the next picture of a Show from what the last render had checked. It
/// reads no file, so the caller has to know that nothing has changed since.
/// None when it needs a source that the last picture did not show.
pub(crate) fn render_again(
    state: &AppState,
    [drawn, scene]: [&Scene; 2],
    mut show: ShowState,
    step: Option<&Step>,
    approved: &Arc<Approved>,
    previous: &Stage,
) -> Result<Option<Rendered>, RenderError> {
    scenes::validate(scene)?;
    if scene.still || !dependencies(drawn).eq(dependencies(scene)) {
        return Ok(None);
    }
    show.prepare(&approved.sources, scene, step)?;
    let mut canvas = raster::canvas(scene.canvas)?;
    if previous.is_overlay() {
        canvas.data_mut().fill(0);
    }
    let mut stage = stage::Builder::new(Some(previous), &show);
    let paint = Paint::Full {
        stage: &mut stage,
        canvas: &mut canvas,
    };
    let resolved = resolve_with(
        state,
        scene,
        paint,
        &approved.sources,
        TurnOrder::OnScreen,
        &show,
        &mut approved.reads.again(),
    )?;
    let can_advance_day = can_advance_day(scene, &approved.sources, &show);
    let mut output = rendered(scene, show, can_advance_day, resolved, approved.clone())?;
    let base = previous.base.moved(stage.finished_key(), canvas);
    output.stage = Some(stage.on(base));
    Ok(Some(output))
}

impl Rendered {
    /// The whole picture, however it is kept.
    pub(crate) fn into_png(self) -> Vec<u8> {
        match self.stage {
            Some(stage) => stage.flat_png(&stage.ops(&self.show)),
            None => self.png,
        }
    }

    #[cfg(test)]
    fn png(&self) -> Vec<u8> {
        self.stage.as_ref().map_or_else(
            || self.png.clone(),
            |stage| stage.flat_png(&stage.ops(&self.show)),
        )
    }
}

/// Recheck current permissions and exact source bytes without a second
/// decode, pixel pass or PNG encode on every TV poll.
pub(crate) fn fingerprint(state: &AppState, scene: &Scene) -> Result<String, String> {
    scenes::validate(scene)?;
    let resolved = resolve_sources(state, scene, None)?;
    scene_proof(resolved.hash, scene)
}

/// Draw a scene as it is saved, in one piece.
fn resolve(
    state: &AppState,
    scene: &Scene,
    canvas: &mut tiny_skia::Pixmap,
) -> Result<(String, bool, Geometry), String> {
    let show = ShowState::default();
    let mut stage = stage::Builder::new(None, &show);
    let paint = Paint::Full {
        stage: &mut stage,
        canvas: &mut *canvas,
    };
    let sources = scene_sources(state, scene, None)?;
    let output = resolve_with(
        state,
        scene,
        paint,
        &sources,
        TurnOrder::RequireNames,
        &show,
        &mut FrameReads::default(),
    )?;
    if stage.has_pieces() {
        let base = stage::Base::new(None, canvas.clone(), false, None, None);
        let stage = stage.on(base);
        *canvas = stage.flatten(&stage.ops(&show));
    }
    Ok((
        scene_proof(output.hash, scene)?,
        output.whole_body,
        output.geometry,
    ))
}

fn scene_proof(mut sources: Sha256, scene: &Scene) -> Result<String, String> {
    bind(&mut sources, scene)?;
    Ok(format!("{:x}", sources.finalize()))
}

/// Verify the rendered bytes and the last confirmed picture before a live edit
/// can replace it. A camera move, caption edit or resize needs just one scan:
/// the same source digests must still prove the previous layout. A deliberate
/// swap can change the source set, so check the previous one independently.
pub(crate) fn check_render(
    state: &AppState,
    scene: &Scene,
    rendered: &str,
    previous: Option<(&Scene, &str)>,
) -> Result<(), String> {
    let sources = resolve_sources(state, scene, None)?.hash;
    if scene_proof(sources.clone(), scene)? != rendered {
        return Err("A scene source changed during rendering. Preview again.".into());
    }
    if let Some((old, confirmed)) = previous {
        let current = if dependencies(old).eq(dependencies(scene)) {
            scene_proof(sources, old)?
        } else {
            fingerprint(state, old)?
        };
        if current != confirmed {
            return Err(
                "A source on the live screen changed. Preview the scene again before showing it."
                    .into(),
            );
        }
    }
    Ok(())
}

fn dependencies(scene: &Scene) -> impl Iterator<Item = (&str, Option<&str>, MapAnnotations)> {
    scene
        .items
        .iter()
        .filter(|item| {
            !item.hidden
                && !matches!(
                    item.kind.as_str(),
                    "text" | "countdown" | "progress" | "dice"
                )
        })
        .map(|item| {
            (
                item.kind.as_str(),
                item.source_id.as_deref(),
                item.annotations,
            )
        })
}

/// Prove that only the authorised source version changed under this live copy.
pub(crate) fn prior_to_source_edit(
    state: &AppState,
    scene: &Scene,
    old: &Element,
    saved: &str,
    proof: &str,
) -> bool {
    resolve_sources(state, scene, Some((old, saved)))
        .is_ok_and(|resolved| scene_proof(resolved.hash, scene).is_ok_and(|now| now == proof))
}

struct Resolved {
    turn_rosters: TurnRosters,
    date_labels: HashMap<String, String>,
    review_required: bool,
    hash: Sha256,
    whole_body: bool,
    geometry: Geometry,
    active_turn: Option<usize>,
}

fn scene_sources(
    state: &AppState,
    scene: &Scene,
    previous: Option<(&Element, &str)>,
) -> Result<Sources, String> {
    let visible = || scene.items.iter().filter(|item| !item.hidden);
    if visible().all(|item| {
        matches!(
            item.kind.as_str(),
            "text" | "countdown" | "progress" | "dice"
        )
    }) {
        Sources::literal(state)
    } else {
        // A battle layer also needs the map its encounter is played on.
        let maps: Vec<String> = visible()
            .filter(|item| item.kind == "battle")
            .filter_map(|item| item.source_id.as_deref())
            .flat_map(|id| {
                let before = previous
                    .filter(|(old, _)| old.meta.id == id)
                    .and_then(|(old, _)| super::battle::map_of(&old.meta.kind, &old.meta.extra));
                battle::map_hint(state, id).into_iter().chain(before)
            })
            .collect();
        let selected = visible()
            .filter_map(|item| item.source_id.as_deref())
            .chain(maps.iter().map(String::as_str))
            .collect();
        Sources::read_for_source_edit(state, None, &selected, previous)
    }
}

/// What a resolution leaves behind besides its proof.
enum Paint<'a> {
    /// Permissions and exact source bytes only, as in a TV's regular check.
    Check,
    /// The pieces, for a picture that may use its still parts again.
    Pieces {
        stage: &'a mut stage::Builder,
        size: [u32; 2],
        previous: &'a Geometry,
    },
    /// The still parts on the canvas and the pieces separately.
    Full {
        stage: &'a mut stage::Builder,
        canvas: &'a mut tiny_skia::Pixmap,
    },
}

/// The pieces of one layer, laid out once its still part is in place.
enum Moving<'a> {
    Tokens(battle::Board, [f64; 3]),
    Turns(initiative::Roster<'a>),
}

fn resolve_sources(
    state: &AppState,
    scene: &Scene,
    previous: Option<(&Element, &str)>,
) -> Result<Resolved, RenderError> {
    resolve_with(
        state,
        scene,
        Paint::Check,
        &scene_sources(state, scene, previous)?,
        TurnOrder::OnScreen,
        &ShowState::default(),
        &mut FrameReads::default(),
    )
}

// Renew only the calendar output the GM changed. Reconstruct the old
// proof with the old calendar and all other sources as they are now.
pub(crate) fn prior_to_calendar_edit(
    state: &AppState,
    scene: &Scene,
    previous: &Value,
    saved: &Value,
    proof: &str,
) -> bool {
    let Ok(mut sources) = scene_sources(state, scene, None) else {
        return false;
    };
    if sources.calendar.as_ref() != Some(saved) {
        return false;
    }
    sources.calendar = Some(previous.clone());
    resolve_with(
        state,
        scene,
        Paint::Check,
        &sources,
        TurnOrder::OnScreen,
        &ShowState::default(),
        &mut FrameReads::default(),
    )
    .is_ok_and(|resolved| scene_proof(resolved.hash, scene).is_ok_and(|current| current == proof))
}

fn resolve_with(
    state: &AppState,
    scene: &Scene,
    paint: Paint<'_>,
    sources: &Sources,
    order: TurnOrder,
    show: &ShowState,
    reads: &mut FrameReads,
) -> Result<Resolved, RenderError> {
    let mut hash = Sha256::new();
    let mut reviewed = Sha256::new();
    let mut geometry = Geometry::default();
    let (mut canvas, mut stage, size) = match paint {
        Paint::Check => (None, None, [0; 2]),
        Paint::Pieces {
            stage,
            size,
            previous,
        } => {
            geometry = Geometry::of_same_base(previous);
            (None, Some(stage), size)
        }
        Paint::Full { stage, canvas } => {
            let size = [canvas.width(), canvas.height()];
            (Some(canvas), Some(stage), size)
        }
    };
    if let Some(stage) = stage.as_deref_mut() {
        // Together with what each layer adds below, this is everything the
        // still parts are drawn from.
        bind(&mut stage.key, &(&sources.campaign, scene, size))?;
        stage.reusable = !scene.still;
    }
    let mut active_turn = None;
    let mut date_labels = HashMap::new();
    let mut turn_rosters = TurnRosters::new();
    // A future date can depend on another month's length or era name.
    // Approve the calendar used by this Show, including for later steps.
    if scene.items.iter().any(|i| !i.hidden && i.kind == "date") {
        bind(&mut hash, &sources.calendar)?;
    }
    if scene.still {
        posters(state, scene, canvas.as_deref_mut(), Some(&mut hash))?;
    }
    let mut inputs = HashMap::new();
    let mut whole_body = false;
    // Countdown digits are a live overlay. Flatten their mattes above the
    // other foreground art in the same order as the editor's clock frames.
    let mut layers: Vec<_> = scene
        .items
        .iter()
        .enumerate()
        .filter(|(_, item)| !item.hidden)
        .collect();
    layers.sort_by_key(|(_, item)| item.kind == "countdown");
    for (index, item) in layers {
        let mut frame = [[0; 4]; 2];
        // A layer over the pieces cannot be part of the picture under them.
        let mut above = false;
        if let Some(stage) = stage.as_deref_mut() {
            frame = raster::frame(size, item);
            above = stage.covers_pieces(frame[0]);
        }
        let over = above && item.transparent;
        let written = matches!(
            item.kind.as_str(),
            "text" | "date" | "progress" | "dice" | "initiative" | "countdown"
        );
        let mut tile = if over && (canvas.is_some() || written) {
            Some(raster::clear_tile(size, item))
        } else {
            canvas.as_ref().map(|c| raster::tile(c, item))
        }
        .transpose()
        .map_err(|message| RenderError::reject(item, "layout", message))?;
        if let Some(stage) = stage.as_deref_mut() {
            // Words are quick to draw again. A picture over the tokens is not.
            stage.reusable &= written || !over;
        }
        let mut moving = None;
        let mut projection = None;
        let mut text_layout = None;
        let mut draw_text = |t: &mut raster::Tile, message: &str| {
            text_layout = Some(
                text::draw(
                    &mut t.image,
                    message,
                    item.style.as_ref(),
                    item.kind == "handout",
                )
                .map_err(|message| {
                    let code = if item.kind == "text" {
                        "text"
                    } else {
                        "layout"
                    };
                    RenderError::reject(item, code, format!("Item {}. {message}", index + 1))
                })?,
            );
            Ok::<_, RenderError>(())
        };
        let id = item.source_id.as_deref().unwrap_or_default();
        // Keep this read-only projection separate from the permission to
        // publish a new initiative layer, which still requires visible names.
        if stage.is_some()
            && matches!(item.kind.as_str(), "initiative" | "battle")
            && !turn_rosters.contains_key(id)
            && let Ok(mut roster) = sources.initiative(id, &mut Sha256::new(), TurnOrder::OnScreen)
        {
            roster.show_turn(show.turn(id));
            turn_rosters.insert(id.to_owned(), show.roster(sources.scene_page(id)?, roster));
        }
        let layer = match item.kind.as_str() {
            "countdown" => {
                checks::countdown(scene.canvas, item).map_err(RenderError::Rejected)?;
                Ok(())
            }
            "text" => {
                let message = checks::caption(item).map_err(RenderError::Rejected)?;
                if let Some(t) = tile.as_mut() {
                    draw_text(t, message)?;
                }
                Ok(())
            }
            "date" | "progress" | "dice" => {
                let mut message = sources
                    .counter(item)
                    .map_err(|err| RenderError::reject(item, "source", err))?;
                // Only a calendar is external. Progress and dice are bound
                // by the scene itself, so edits can reuse the source proof.
                if item.kind == "date" {
                    bind(&mut hash, &message)?;
                    if let Some(day) = show.day() {
                        message = sources
                            .counter_at(item, Some(day))
                            .map_err(|err| RenderError::reject(item, "source", err))?;
                    }
                    if let Some(stage) = stage.as_deref_mut() {
                        date_labels.insert(item.id.clone(), message.clone());
                        bind(&mut stage.key, &message)?;
                    }
                }
                if let Some(t) = tile.as_mut() {
                    draw_text(t, &message)?;
                }
                Ok(())
            }
            "initiative" => {
                let saved = sources.initiative(id, &mut hash, order)?;
                let mut roster = saved.clone();
                roster.show_turn(show.turn(id));
                active_turn = roster.current;
                if let Some(stage) = stage.as_deref_mut() {
                    stage.encounter(sources.scene_page(id)?);
                    if item.compact {
                        // A compact board is a different one on each turn.
                        roster.compact();
                        let mut whole = raster::clear_tile(size, item)?;
                        let style = item.style.as_ref();
                        text_layout = Some(board::draw(&mut whole.image, &roster, style)?);
                    } else {
                        bind(&mut stage.key, &saved.names)?;
                        if let Some(t) = tile.as_mut() {
                            let style = item.style.as_ref();
                            text_layout = Some(board::draw(&mut t.image, &saved.at_rest(), style)?);
                        }
                    }
                    moving = Some(Moving::Turns(saved));
                }
                Ok(())
            }
            "battle" => {
                let (map, board) = sources
                    .battle(state, item, &mut hash, stage.is_some(), reads)
                    .map_err(String::from)?;
                geometry.token_pages.extend(board.pages());
                if let Some(stage) = stage.as_deref_mut() {
                    let settings = super::battle::board_of(&sources.scene_page(map)?.meta.extra);
                    bind(&mut reviewed, &(map, settings))?;
                    stage.encounter(sources.scene_page(id)?);
                    bind(&mut stage.key, &(map, board.still()))?;
                }
                battle::check_size(board.cell_px(scene.canvas, item))
                    .map_err(|message| RenderError::reject(item, "grid", message))?;
                let mut own = Sha256::new();
                sources
                    .artwork(
                        state,
                        "map",
                        map,
                        MapAnnotations::default(),
                        &mut own,
                        reads,
                    )
                    .and_then(|picture| {
                        bind_layer(own, &mut hash, stage.as_deref_mut());
                        let transform = if let Some(t) = tile.as_mut() {
                            let source = picture.decode(sources, state)?;
                            board.check_image(&source)?;
                            let transform = t.picture(item, &source, Annotations::default())?;
                            battle::ground(&mut t.image, &board, transform);
                            transform
                        } else {
                            picture.check_or_collect(sources, state, &mut inputs)?;
                            if stage.is_none() {
                                return Ok(());
                            }
                            raster::placement(size, item, board.natural_size())
                        };
                        if let Some(stage) = stage.as_deref_mut() {
                            stage.camera(&item.id, frame[1], transform);
                        }
                        moving = Some(Moving::Tokens(board, transform));
                        Ok(())
                    })
            }
            "handout" => {
                let page = sources.handout(id)?;
                whole_body |= page.whole_body;
                // A scene binds the exact handout plus its public text.
                // Links are rechecked above. A turn or route change on a
                // linked page cannot alter a handout's own link label.
                let mut own = Sha256::new();
                bind(
                    &mut own,
                    &(
                        id,
                        scene_revision(sources.scene_page(id)?)?,
                        &page.title,
                        &page.text,
                        page.whole_body,
                    ),
                )?;
                bind_layer(own, &mut hash, stage.as_deref_mut());
                if stage.is_some() {
                    bind(&mut reviewed, &(&page.title, &page.text, page.whole_body))?;
                }
                if let Some(t) = tile.as_mut() {
                    draw_text(t, &format!("{}\n\n{}", page.title, page.text))?;
                }
                Ok(())
            }
            "image" | "portrait" | "map" => {
                if let Some(stage) = stage.as_deref_mut() {
                    // The links of a map can change without its pixels.
                    stage.reusable &= item.kind != "map";
                }
                let mut own = Sha256::new();
                sources
                    .picture(state, item, &mut own, reads)
                    .and_then(|picture| {
                        bind_layer(own, &mut hash, stage.as_deref_mut());
                        if let Some(t) = tile.as_mut() {
                            let source = picture.decode(sources, state)?;
                            if item.kind == "map" && item.annotations.any() {
                                geometry
                                    .record_highlights(scene, index, sources, &picture, &source)?;
                            }
                            let mut annotations = picture.annotations?;
                            geometry.map_links.extend(annotations.links.drain());
                            let plain_map = item.kind == "map"
                                && picture.mask.is_none()
                                && annotations.is_empty();
                            let transform = t.picture(item, &source, annotations)?;
                            projection = plain_map.then_some(transform);
                            if item.kind == "map"
                                && let Some(stage) = stage.as_deref_mut()
                            {
                                stage.camera(&item.id, frame[1], transform);
                            }
                        } else {
                            picture.check_or_collect(sources, state, &mut inputs)?;
                            picture.annotations?;
                        }
                        Ok(())
                    })
            }
            _ => return Err("This item type cannot be presented.".into()),
        };
        layer.map_err(|err| format!("Item {}. {err}", index + 1))?;
        let Some(stage) = stage.as_deref_mut() else {
            continue;
        };
        if let Some(mut t) = tile {
            if let Some(style) = &item.style
                && style.border != "none"
            {
                t.border(&style.border);
                projection = None;
            }
            if canvas.is_some() {
                geometry.record(item, t.bounds(), projection, text_layout);
            }
            if over {
                let words = stage.trimmed(&t.image, frame[0], frame[0]);
                stage.fixed(words);
                stage.add_frame(frame[0]);
            } else if let Some(c) = canvas.as_deref_mut() {
                t.composite(c);
            }
        }
        let [whole, inside] = frame;
        if above && !over {
            stage.restore(whole);
        }
        let encounter = || sources.scene_page(id);
        match moving {
            Some(Moving::Tokens(board, transform)) => {
                battle::pieces(stage, encounter()?, &board, transform, whole, inside)?;
                stage.add_frame(whole);
            }
            Some(Moving::Turns(roster)) => {
                roster.pieces(stage, encounter()?, item, whole, inside)?;
                stage.add_frame(whole);
            }
            None => {}
        }
    }
    let sizes: Vec<_> = inputs.values().copied().collect();
    sources.check_aliases(state, &sizes, None, |digest| inputs.contains_key(&digest))?;
    // Motion compares the same source proofs with only the movable geometry
    // removed. Permission checks still bind the complete scene below.
    bind(&mut hash, &sources.campaign)?;
    if stage.is_some() {
        geometry.reviewed = reviewed.finalize().into();
        geometry.seal(hash.clone(), scene, size)?;
    }
    // A cue has no unambiguous target on a scene with multiple boards.
    if scene
        .items
        .iter()
        .filter(|i| !i.hidden && i.kind == "initiative")
        .nth(1)
        .is_some()
    {
        active_turn = None;
    }
    // A queue shortcut must not silently publish a previously unavailable
    // layer. The underlying page stays private, including on older scenes
    // whose combatants used to depend on character sharing.
    let private = |id: &str| sources.public_version(id).ok().flatten().is_none();
    let review_required = sources.selected.values().any(|page| {
        private(&page.meta.id)
            || (page.meta.kind == "encounter"
                && page
                    .meta
                    .extra
                    .get("combatants")
                    .and_then(Value::as_array)
                    .is_some_and(|rows| {
                        rows.iter().any(|row| {
                            row.get("element")
                                .and_then(Value::as_str)
                                .is_some_and(private)
                        })
                    }))
    }) || scene.visual_cues.iter().any(|cue| cue.kind == "portrait");
    Ok(Resolved {
        date_labels,
        turn_rosters,
        review_required,
        hash,
        whole_body,
        geometry,
        active_turn,
    })
}

fn posters(
    state: &AppState,
    scene: &Scene,
    mut canvas: Option<&mut tiny_skia::Pixmap>,
    mut proof: Option<&mut Sha256>,
) -> Result<(), String> {
    let epoch = state.version();
    for (track, video) in scene.visible_videos() {
        let (poster, revision) = scenes::clips::poster(state, &track.clip_id, &track.cut_id)?;
        let digest = Sha256::digest(&poster);
        if let Some(hash) = proof.as_deref_mut() {
            // Revocation followed by reapproval can leave the JPEG unchanged.
            bind(hash, &revision)?;
            hash.update(digest);
        }
        let Some(canvas) = canvas.as_deref_mut() else {
            continue;
        };
        if proof.is_none()
            && (video.rect[2] * f64::from(canvas.width()) < 1.
                || video.rect[3] * f64::from(canvas.height()) < 1.)
        {
            continue;
        }
        // Never reuse authorisation. The bounded pixel cache only saves a
        // repeated JPEG decode after the cut and its bytes have been checked.
        let owner = Sha256::digest(format!("poster:{}", track.cut_id));
        let source = state
            .scene_pixels
            .get(epoch, owner.into(), digest.into(), || {
                raster::premultiply(scenes::decode(&poster)?)
            })?;
        let mut item = SceneItem {
            id: track.id.clone(),
            kind: "image".into(),
            source_id: None,
            text: None,
            rect: video.rect,
            fit: video.fit.clone(),
            view: None,
            transparent: false,
            hidden: false,
            locked: false,
            frame_locked: false,
            compact: false,
            progress: None,
            dice: None,
            duration_seconds: None,
            countdown_number: None,
            style: None,
            annotations: Default::default(),
        };
        let mut tile = raster::tile(canvas, &item)?;
        if let Some(crop) = video.crop {
            // Match CSS object-position followed by zoom about the same anchor.
            // The remaining overflow on each axis is shared in this proportion.
            let [_, _, w, h] = tile.bounds();
            let size = [f64::from(source.width()), f64::from(source.height())];
            let scale = raster::fit_scale(&item, size, [w, h]) * crop.zoom;
            let center = |anchor: f64, span: u32, length: f64| {
                anchor + (0.5 - anchor) * f64::from(span) / (length * scale)
            };
            item.view = Some(scenes::View {
                center: [center(crop.x, w, size[0]), center(crop.y, h, size[1])],
                zoom: crop.zoom,
            });
        }
        tile.picture(&item, &source, Annotations::default())?;
        if let Some(border) = &video.border {
            // Video underlays can be rendered straight into an eighth-size
            // thumbnail instead of downsampling a full scene.
            let (w, h) = (canvas.width(), canvas.height());
            let scale = (w.max(h) as f32 / 1920.).max(w.min(h) as f32 / 1080.);
            tile.scaled_border(border, scale);
        }
        tile.composite(canvas);
    }
    Ok(())
}

#[derive(Clone)]
struct CheckedImage {
    bytes: Arc<Vec<u8>>,
    digest: [u8; 32],
}

/// Each owner has a single source and import policy in this resolution.
/// Layer-specific permissions, annotations and framing remain independent.
/// A delivery, renewal or post-render check always starts with a new set.
#[derive(Clone, Default)]
struct FrameReads {
    bytes: usize,
    images: HashMap<[u8; 32], CheckedImage>,
    /// Portraits on tokens that passed the same checks, by their path.
    faces: HashMap<String, tokens::Face>,
    /// These are from an approved render. Do not compare them again with
    /// the protected files of the campaign.
    approved: bool,
}

impl FrameReads {
    fn again(&self) -> Self {
        Self {
            approved: true,
            ..self.clone()
        }
    }

    fn read(
        &mut self,
        state: &AppState,
        owner: [u8; 32],
        imported: Option<&str>,
        read: impl FnOnce() -> Result<Vec<u8>, String>,
    ) -> Result<CheckedImage, String> {
        if let Some(image) = self.images.get(&owner) {
            return Ok(image.clone());
        }
        let bytes = Arc::new(read()?);
        #[cfg(test)]
        timings::IMAGE_CHECKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if scenes::matches_screen_media(state, &bytes, imported)? {
            return Err(CONFLICT.into());
        }
        let image = CheckedImage {
            digest: Sha256::digest(bytes.as_slice()).into(),
            bytes,
        };
        if self.bytes + image.bytes.len() <= 16 * 1024 * 1024 {
            self.bytes += image.bytes.len();
            self.images.insert(owner, image.clone());
        }
        Ok(image)
    }
}

struct Picture<'a> {
    mask: Option<(&'a str, Mask, [u32; 2])>,
    selected: Option<(&'a str, &'static str)>,
    owner: [u8; 32],
    bytes: Arc<Vec<u8>>,
    digest: [u8; 32],
    annotations: Result<Annotations<'a>, String>,
    approved: bool,
    /// What the GM drew on a map, as part of its picture. A battle layer has
    /// none here: its board draws them over the grid.
    drawings: Vec<drawing::Shape>,
}

impl Picture<'_> {
    fn check_or_collect(
        &self,
        sources: &Sources,
        state: &AppState,
        inputs: &mut HashMap<[u8; 32], usize>,
    ) -> Result<(), String> {
        if self.selected.is_some() {
            sources.check_aliases(state, &[self.bytes.len()], self.selected, |digest| {
                digest == self.digest
            })
        } else {
            inputs.insert(self.digest, self.bytes.len());
            Ok(())
        }
    }

    fn decode(
        &self,
        sources: &Sources,
        state: &AppState,
    ) -> Result<std::sync::Arc<tiny_skia::Pixmap>, String> {
        if !self.approved {
            sources.check_aliases(state, &[self.bytes.len()], self.selected, |digest| {
                digest == self.digest
            })?;
        }
        if let Some((_, mask, size)) = &self.mask {
            let mut proof = Sha256::new();
            bind(&mut proof, &(mask, size, &self.drawings))?;
            return state.scene_pixels.get(
                sources.epoch,
                self.owner,
                proof.finalize().into(),
                || fog::pixels(mask, *size, &self.bytes, &self.drawings),
            );
        }
        let mut proof = Sha256::new();
        bind(&mut proof, &(self.digest, &self.drawings))?;
        state
            .scene_pixels
            .get(sources.epoch, self.owner, proof.finalize().into(), || {
                let mut picture = raster::premultiply(scenes::decode(&self.bytes)?)?;
                drawing::paint(&mut picture, &self.drawings, Transform::identity(), None);
                Ok(picture)
            })
    }
}

impl Sources {
    fn picture<'a>(
        &'a self,
        state: &AppState,
        item: &SceneItem,
        hash: &mut Sha256,
        reads: &mut FrameReads,
    ) -> Result<Picture<'a>, String> {
        let id = item.source_id.as_deref().ok_or(PRIVATE)?;
        let mut picture = self.artwork(state, &item.kind, id, item.annotations, hash, reads)?;
        if item.kind == "map" {
            picture.drawings = drawing::public(&self.scene_page(id)?.meta.extra);
        }
        Ok(picture)
    }

    // Visual cards and scene layers use the same approval and alias policy.
    fn artwork<'a>(
        &'a self,
        state: &AppState,
        kind: &str,
        id: &str,
        settings: MapAnnotations,
        hash: &mut Sha256,
        reads: &mut FrameReads,
    ) -> Result<Picture<'a>, String> {
        let mut key = Sha256::new();
        bind(&mut key, &(&self.campaign, kind, id))?;
        let owner = key.finalize().into();
        let mut read = || -> Result<_, String> {
            let mut mask = None;
            let mut selected = None;
            let mut annotations = Ok(Annotations::default());
            let CheckedImage { bytes, digest } = if kind == "image" {
                reads.read(state, owner, Some(id), || scenes::read_media(state, id))?
            } else {
                let element = self.scene_page(id)?;
                let page = &element.meta.extra;
                if protected(page) {
                    if kind != "map" {
                        return Err(PRIVATE.into());
                    }
                    mask = Some((
                        element.meta.id.as_str(),
                        Mask::read(page)?,
                        dimensions(page)?,
                    ));
                }
                bind(hash, &(id, scene_revision(element)?))?;
                let field = if kind == "map" {
                    if element.meta.kind != "map" {
                        return Err("Choose a map for this frame.".into());
                    }
                    if settings.any() {
                        annotations =
                            self.annotations(page, mask.as_ref().map(|m| &m.1), settings, hash);
                    }
                    "image"
                } else {
                    "portrait"
                };
                let path = page
                    .get(field)
                    .and_then(Value::as_str)
                    .ok_or("This page has no picture for this item.")?;
                if mask.is_some()
                    || self
                        .protected
                        .iter()
                        .any(|a| a.field == field && a.path == path)
                {
                    selected = Some((element.meta.id.as_str(), field));
                }
                reads.read(state, owner, None, || scenes::read_source(state, path))?
            };
            if mask
                .as_ref()
                .is_some_and(|(_, m, _)| m.image_digest != scenes::hex_digest(&digest))
            {
                return Err(PRIVATE.into());
            }
            hash.update(digest);
            Ok(Picture {
                mask,
                selected,
                owner,
                bytes,
                digest,
                annotations,
                approved: reads.approved,
                drawings: Vec::new(),
            })
        };
        read().inspect_err(|_| state.scene_pixels.evict(owner))
    }
}

/// A bookmark is only meaningful on the exact map it was saved for.
/// Keep the digest on the GM channel. No original bytes leave the host.
pub(crate) fn camera_revision(state: &AppState, item: &SceneItem) -> Result<Value, String> {
    let id = item.source_id.as_deref().ok_or(PRIVATE)?;
    if item.kind != "map" || item.hidden || id.trim().is_empty() {
        return Err(PRIVATE.into());
    }
    let sources = Sources::read(state, None, &HashSet::from([id]))?;
    let picture = sources.picture(state, item, &mut Sha256::new(), &mut FrameReads::default())?;
    picture.decode(&sources, state)?;
    picture.annotations?;
    if state.version() != sources.epoch {
        return Err("The map changed. Try again.".into());
    }
    Ok(json!({"imageDigest":scenes::hex_digest(&picture.digest)}))
}

/// The authenticated GM may reuse a checked source across local edits.
/// Neither the source bytes nor the layer geometry belong in a TV response.
#[cfg(test)]
pub(crate) fn layer(state: &AppState, item: &SceneItem) -> Result<Value, String> {
    inspect_layer(state, item, false)
}

// A visible swap needs the same checks as a projection, without sending
// or encoding the entire picture just to find out if it can be shown.
pub(crate) fn inspect_layer(
    state: &AppState,
    item: &SceneItem,
    check_only: bool,
) -> Result<Value, String> {
    let id = item.source_id.as_deref().ok_or(PRIVATE)?;
    if item.hidden || id.is_empty() || id.len() > 256 || id.contains(['/', '\\', '\0']) {
        return Err("Choose a visible layer with a campaign source.".into());
    }
    let map = (item.kind == "battle")
        .then(|| battle::map_hint(state, id))
        .flatten();
    let selected = std::iter::once(id).chain(map.as_deref()).collect();
    let sources = Sources::read(state, None, &selected)?;
    let output = match item.kind.as_str() {
        "battle" => {
            let mut reads = FrameReads::default();
            let (map, board) =
                sources.battle(state, item, &mut Sha256::new(), !check_only, &mut reads)?;
            let picture = sources.artwork(
                state,
                "map",
                map,
                MapAnnotations::default(),
                &mut Sha256::new(),
                &mut reads,
            )?;
            let source = picture.decode(&sources, state)?;
            board.check_image(&source)?;
            if check_only {
                json!({"wholeBody":false})
            } else {
                // The editor shows exactly what a screen would: the board is
                // drawn here, over the whole map, by the same code.
                let mut image = source.as_ref().clone();
                battle::draw(&mut image, sources.scene_page(id)?, &board)?;
                json!({
                    "width":image.width(), "height":image.height(), "mime":"image/png", "cellSize":board.size,
                    "data":BASE64_STANDARD.encode(raster::encode(image)?),
                })
            }
        }
        "initiative" => {
            let mut roster = sources.initiative(id, &mut Sha256::new(), TurnOrder::RequireNames)?;
            if item.compact {
                roster.compact();
            }
            if check_only {
                json!({"wholeBody":false})
            } else {
                json!({"board":{
                    "names":roster.names,
                    "current":roster.current,
                    "cellWidth":board::cell_width(&roster)
                }})
            }
        }
        "handout" => {
            let page = sources.handout(id)?;
            if check_only {
                json!({"wholeBody":page.whole_body})
            } else {
                json!({
                    "text":format!("{}\n\n{}", page.title, page.text),
                    "wholeBody":page.whole_body,
                })
            }
        }
        "image" | "map" | "portrait" => {
            let picture =
                sources.picture(state, item, &mut Sha256::new(), &mut FrameReads::default())?;
            let source = picture.decode(&sources, state)?;
            if check_only {
                picture.annotations?;
                json!({"wholeBody":false})
            } else {
                let painted = picture.mask.is_some() || !picture.drawings.is_empty();
                let mime = if painted || picture.bytes.starts_with(b"\x89PNG") {
                    "image/png"
                } else {
                    "image/jpeg"
                };
                let data = if painted {
                    BASE64_STANDARD.encode(raster::encode(source.as_ref().clone())?)
                } else {
                    BASE64_STANDARD.encode(picture.bytes.as_slice())
                };
                let mut result = json!({
                    "width":source.width(), "height":source.height(),
                    "mime":mime, "data":data
                });
                match picture.annotations {
                    Ok(annotations) => {
                        let (overlay, navigation, hidden) =
                            raster::editor_overlay(&source, annotations);
                        if !hidden.is_empty() {
                            result["hiddenMarks"] = json!(hidden);
                        }
                        result["annotations"] = overlay;
                        if !navigation.is_empty() {
                            result["navigation"] = Value::Object(navigation);
                        }
                    }
                    Err(error) => result["annotationError"] = Value::String(error),
                }
                result
            }
        }
        _ => return Err("Choose a source for this layer.".into()),
    };
    if state.version() != sources.epoch {
        return Err("The campaign changed while loading this layer. Try again.".into());
    }
    Ok(output)
}
