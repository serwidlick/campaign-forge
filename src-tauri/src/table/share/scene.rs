//! A screen gets one flattened PNG. The source graph, digests, layout and
//! handout warning are host data, including for a one-item presentation.
use std::collections::{HashMap, HashSet};

use base64::prelude::*;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::storage::{
    AppState, Element, Extra,
    scenes::{self, Scene, SceneItem},
};

use super::{
    ScreenHandout, Viewer, can_see, handout, looks_like_uuid, project_handout, visible_to,
};

mod geometry;
mod pins;
mod raster;
#[cfg(test)]
mod tests;
mod text;

pub(crate) use geometry::{Geometry, movement};

pub(crate) struct Rendered {
    pub(crate) geometry: Geometry,
    pub thumbnail: Vec<u8>,
    pub png: Vec<u8>,
    pub fingerprint: String,
    pub whole_body: bool,
}

const DUPLICATE: &str = "Reconcile duplicate copies of this page or its references first.";
const PRIVATE: &str = "Choose a page shared with everyone, without fog of war.";
const CONFLICT: &str =
    "This picture also belongs to a private or protected source. Choose another picture.";

/// No saved version of a fog mask is supported by this renderer yet.
pub(crate) fn protected(extra: &Extra) -> bool {
    extra.contains_key("fog")
}

struct PublicLink {
    name: Option<String>,
    is_map: bool,
}

/// None denotes a duplicate ID. Keep only the metadata needed for permission
/// checks and the selected sources. Never index a conflict by picking a winner.
struct Sources {
    pages: HashMap<String, Option<(String, bool)>>,
    public_links: HashMap<String, PublicLink>,
    selected: HashMap<String, Element>,
    protected: HashSet<String>,
    campaign: (String, String),
}

impl Sources {
    fn literal(state: &AppState) -> Result<Self, String> {
        let campaign = state.live_campaign_meta().map_err(|e| e.to_string())?;
        Ok(Self {
            pages: HashMap::new(),
            public_links: HashMap::new(),
            selected: HashMap::new(),
            protected: HashSet::new(),
            campaign: (campaign.id, campaign.path),
        })
    }

    fn read(
        state: &AppState,
        viewer: Option<&Viewer<'_>>,
        selected: &HashSet<&str>,
    ) -> Result<Self, String> {
        let mut pages = HashMap::new();
        let mut public_links = HashMap::new();
        let mut sources = HashMap::new();
        let mut assets = Vec::new();
        let campaign = state
            .visit_live_elements(|element| {
                let meta = &element.meta;
                let id = meta.id.to_ascii_lowercase();
                // Protection follows a file across a change of element kind.
                let public = can_see(&meta.kind, &meta.extra, viewer) && !protected(&meta.extra);
                // A pin can link to a map outside the selected layers, even
                // when its name is too long to use as a caption.
                if !selected.is_empty() && public {
                    let name =
                        (meta.name.len() <= text::MAX_CAPTION_BYTES).then(|| meta.name.clone());
                    let is_map = meta.kind == "map";
                    public_links.insert(id.clone(), PublicLink { name, is_map });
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
                        assets.push((id.clone(), path.to_owned(), role && public));
                    }
                }
                if selected.contains(meta.id.as_str()) {
                    sources.insert(meta.id.clone(), element);
                }
            })
            .map_err(|_| "Could not verify the campaign files.")?;
        let protected = assets
            .into_iter()
            .filter_map(|(id, path, public)| {
                (!public || matches!(pages.get(&id), Some(None))).then_some(path)
            })
            .collect();
        Ok(Self {
            pages,
            public_links,
            selected: sources,
            protected,
            campaign: (campaign.id, campaign.path),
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

    fn handout(&self, id: &str) -> Result<ScreenHandout, String> {
        self.public_version(id)?.ok_or(PRIVATE)?;
        let source = self.selected.get(id).ok_or(PRIVATE)?;
        project_handout(&self.campaign, source, &self.pages)
    }

    /// Equal bytes include hard links and alternate spellings as well as
    /// independent copies. Stat first to avoid hashing unrelated large files.
    fn check_aliases(
        &self,
        state: &AppState,
        sizes: &[usize],
        mut matches: impl FnMut([u8; 32]) -> bool,
    ) -> Result<(), String> {
        if sizes.is_empty() {
            return Ok(());
        }
        for path in &self.protected {
            if let Some(digest) = scenes::asset_digest(state, path, sizes)?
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
    sources.check_aliases(state, &[bytes.len()], |digest| {
        digest == *target.get_or_insert_with(|| <[u8; 32]>::from(Sha256::digest(bytes)))
    })
}

#[derive(Serialize)]
struct Annotation<'a> {
    source: &'a Value,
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
        hash: &mut Sha256,
    ) -> Result<Annotations<'a>, String> {
        let mut result = Annotations::default();
        let mut count = 0;
        for (key, label_key, group) in [
            ("pins", Some("label"), &mut result.pins),
            ("routes", None, &mut result.routes),
            ("territories", Some("name"), &mut result.territories),
        ] {
            let Some(items) = map.get(key).and_then(Value::as_array) else {
                continue;
            };
            for item in items {
                let Some(fields) = item.as_object() else {
                    continue;
                };
                if !visible_to(fields, None) {
                    continue;
                }
                // A marker label can be a hidden page's name. Omit the
                // whole annotation if its link isn't independently public.
                let mut linked = None;
                let mut element_id = None;
                if let Some(link) = fields.get("element").filter(|v| !v.is_null()) {
                    let Some(id) = link.as_str() else { continue };
                    let Some(version) = self.public_version(id)? else {
                        continue;
                    };
                    bind(hash, &(id, version))?;
                    if key != "routes" && looks_like_uuid(id) {
                        element_id = Some(id);
                    }
                    linked = self.public_links.get(&id.to_ascii_lowercase());
                }
                count += 1 + fields
                    .get("points")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                if count > 4096 || group.len() >= 256 {
                    return Err("Simplify this map or turn off its screen annotations.".into());
                }
                // An explicit caption takes precedence, even when it is
                // unsafe to render. Never substitute a different name for it.
                let label = label_key.and_then(|key| {
                    fields
                        .get(key)
                        .and_then(Value::as_str)
                        .filter(|label| !label.trim().is_empty())
                        .or(linked.and_then(|page| page.name.as_deref()))
                        .filter(|label| text::valid_caption(label))
                });
                group.push(Annotation {
                    source: item,
                    label,
                    links_map: key == "pins" && linked.is_some_and(|page| page.is_map),
                    element_id,
                });
            }
        }
        // Include the projected list: a newly visible link adds a marker even
        // if the map's own version has not changed.
        bind(hash, &result)?;
        Ok(result)
    }
}

fn bind(hash: &mut Sha256, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "Could not verify this scene.")?;
    hash.update(Sha256::digest(bytes));
    Ok(())
}

pub(crate) fn render(state: &AppState, scene: &Scene) -> Result<Rendered, String> {
    if scene.items.iter().all(|item| item.hidden) {
        return Err("Add a visible item before presenting this scene.".into());
    }
    if scene.items.iter().any(|item| {
        !item.hidden
            && item.kind == "text"
            && item.text.as_deref().unwrap_or_default().trim().is_empty()
    }) {
        return Err("Use plain text without file paths or links in the scene.".into());
    }
    render_live(state, scene)
}

/// Removing the final item while live must replace the previous picture with
/// the empty matte. A new presentation still requires at least one item.
pub(crate) fn render_live(state: &AppState, scene: &Scene) -> Result<Rendered, String> {
    scenes::validate(scene)?;
    let mut canvas = raster::canvas(scene.canvas)?;
    let (fingerprint, whole_body, geometry) = resolve(state, scene, Some(&mut canvas))?;
    Ok(Rendered {
        geometry,
        thumbnail: raster::thumbnail(&canvas)?,
        png: raster::encode(canvas)?,
        fingerprint,
        whole_body,
    })
}

/// Recheck current permissions and exact source bytes without a second
/// decode, pixel pass or PNG encode on every TV poll.
pub(crate) fn fingerprint(state: &AppState, scene: &Scene) -> Result<String, String> {
    scenes::validate(scene)?;
    resolve(state, scene, None).map(|(proof, _, _)| proof)
}

fn resolve(
    state: &AppState,
    scene: &Scene,
    canvas: Option<&mut tiny_skia::Pixmap>,
) -> Result<(String, bool, Geometry), String> {
    let (sources, whole_body, geometry) = resolve_sources(state, scene, canvas)?;
    Ok((scene_proof(sources, scene)?, whole_body, geometry))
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
    let (sources, _, _) = resolve_sources(state, scene, None)?;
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

fn dependencies(scene: &Scene) -> impl Iterator<Item = (&str, Option<&str>, bool)> {
    scene
        .items
        .iter()
        .filter(|item| !item.hidden && item.kind != "text")
        .map(|item| {
            (
                item.kind.as_str(),
                item.source_id.as_deref(),
                item.annotations,
            )
        })
}

fn resolve_sources(
    state: &AppState,
    scene: &Scene,
    mut canvas: Option<&mut tiny_skia::Pixmap>,
) -> Result<(Sha256, bool, Geometry), String> {
    let visible = || scene.items.iter().filter(|item| !item.hidden);
    let sources = if visible().all(|item| item.kind == "text") {
        Sources::literal(state)?
    } else {
        let selected = visible()
            .filter_map(|item| item.source_id.as_deref())
            .collect();
        Sources::read(state, None, &selected)?
    };
    let mut hash = Sha256::new();
    let mut geometry = Geometry::default();
    let mut inputs = HashMap::new();
    let mut whole_body = false;
    for (index, item) in scene
        .items
        .iter()
        .enumerate()
        .filter(|(_, item)| !item.hidden)
    {
        let mut tile = canvas.as_ref().map(|c| raster::tile(c, item)).transpose()?;
        let mut projection = None;
        let mut text_layout = None;
        let mut draw_text = |t: &mut raster::Tile, message: &str| {
            text_layout = Some(text::draw(&mut t.image, message)?);
            Ok(())
        };
        let id = item.source_id.as_deref().unwrap_or_default();
        let layer = match item.kind.as_str() {
            "text" => {
                let message = item.text.as_deref().unwrap_or_default();
                if message.trim().is_empty() {
                    Ok(())
                } else if !handout::plain(message) {
                    return Err("Use plain text without file paths or links in the scene.".into());
                } else {
                    tile.as_mut().map_or(Ok(()), |t| draw_text(t, message))
                }
            }
            "handout" => {
                let page = sources.handout(id)?;
                whole_body |= page.whole_body;
                bind(&mut hash, &page.fingerprint)?;
                tile.as_mut().map_or(Ok(()), |t| {
                    draw_text(t, &format!("{}\n\n{}", page.title, page.text))
                })
            }
            "image" | "portrait" | "map" => {
                sources.picture(state, item, &mut hash).and_then(|picture| {
                    if let Some(t) = tile.as_mut() {
                        let source = picture.decode(&sources, state)?;
                        let annotations = picture.annotations?;
                        let plain_map = item.kind == "map" && annotations.is_empty();
                        let transform = t.picture(item, &source, annotations)?;
                        projection = plain_map.then_some(transform);
                    } else {
                        picture.annotations?;
                        inputs.insert(picture.digest, picture.bytes.len());
                    }
                    Ok(())
                })
            }
            _ => return Err("This item type cannot be presented.".into()),
        };
        layer.map_err(|err| format!("Item {}. {err}", index + 1))?;
        if let (Some(c), Some(t)) = (canvas.as_deref_mut(), tile) {
            geometry.record(item, t.bounds(), projection, text_layout);
            t.composite(c);
        }
    }
    let sizes: Vec<_> = inputs.values().copied().collect();
    sources.check_aliases(state, &sizes, |digest| inputs.contains_key(&digest))?;
    // Motion compares the same source proofs with only the movable geometry
    // removed. Permission checks still bind the complete scene below.
    bind(&mut hash, &sources.campaign)?;
    if let Some(canvas) = canvas {
        geometry.seal(hash.clone(), scene, [canvas.width(), canvas.height()])?;
    }
    Ok((hash, whole_body, geometry))
}

struct Picture<'a> {
    bytes: Vec<u8>,
    digest: [u8; 32],
    annotations: Result<Annotations<'a>, String>,
}

impl Picture<'_> {
    fn decode(
        &self,
        sources: &Sources,
        state: &AppState,
    ) -> Result<std::sync::Arc<tiny_skia::Pixmap>, String> {
        sources.check_aliases(state, &[self.bytes.len()], |digest| digest == self.digest)?;
        raster::decoded(self.digest, &self.bytes)
    }
}

impl Sources {
    fn picture<'a>(
        &'a self,
        state: &AppState,
        item: &SceneItem,
        hash: &mut Sha256,
    ) -> Result<Picture<'a>, String> {
        let id = item.source_id.as_deref().ok_or(PRIVATE)?;
        let mut annotations = Ok(Annotations::default());
        let imported = item.kind == "image";
        let bytes = if imported {
            scenes::read_media(state, id)?
        } else {
            let version = self.public_version(id)?.ok_or(PRIVATE)?;
            let element = self.selected.get(id).ok_or(PRIVATE)?;
            let page = &element.meta.extra;
            bind(hash, &(id, version))?;
            let field = if item.kind == "map" {
                if element.meta.kind != "map" {
                    return Err("Choose a map for this frame.".into());
                }
                if item.annotations {
                    annotations = self.annotations(page, hash);
                }
                "image"
            } else {
                "portrait"
            };
            let path = page
                .get(field)
                .and_then(Value::as_str)
                .ok_or("This page has no picture for this item.")?;
            scenes::read_source(state, path)?
        };
        if scenes::matches_screen_media(state, &bytes, imported.then_some(id))? {
            return Err(CONFLICT.into());
        }
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        hash.update(digest);
        Ok(Picture {
            bytes,
            digest,
            annotations,
        })
    }
}

/// The authenticated GM may reuse a checked source across local edits.
/// Neither the source bytes nor the layer geometry belong in a TV response.
pub(crate) fn layer(state: &AppState, item: &SceneItem) -> Result<Value, String> {
    let id = item.source_id.as_deref().ok_or(PRIVATE)?;
    if item.hidden || id.is_empty() || id.len() > 256 || id.contains(['/', '\\', '\0']) {
        return Err("Choose a visible layer with a campaign source.".into());
    }
    let sources = Sources::read(state, None, &HashSet::from([id]))?;
    match item.kind.as_str() {
        "handout" => {
            let page = sources.handout(id)?;
            Ok(json!({
                "text":format!("{}\n\n{}", page.title, page.text),
                "wholeBody":page.whole_body,
            }))
        }
        "image" | "map" | "portrait" => {
            let picture = sources.picture(state, item, &mut Sha256::new())?;
            let source = picture.decode(&sources, state)?;
            let mime = if picture.bytes.starts_with(b"\x89PNG") {
                "image/png"
            } else {
                "image/jpeg"
            };
            let mut result = json!({
                "width":source.width(), "height":source.height(),
                "mime":mime, "data":BASE64_STANDARD.encode(&picture.bytes)
            });
            match picture.annotations {
                Ok(annotations) => {
                    let (overlay, navigation) = raster::editor_overlay(&source, annotations);
                    result["annotations"] = overlay;
                    if !navigation.is_empty() {
                        result["navigation"] = Value::Object(navigation);
                    }
                }
                Err(error) => result["annotationError"] = Value::String(error),
            }
            Ok(result)
        }
        _ => Err("Choose an image, map, portrait or handout.".into()),
    }
}
