//! GM-only layouts. Never index these files as elements. The disk revision
//! covers the complete document, including hand-edited Markdown and unknown
//! frontmatter. Screen assignments and live frames stay in the table host.

pub(crate) mod clips;
mod effects;
#[cfg(desktop)]
pub(crate) use effects::file_dialog as effect_pack_dialog;
mod media;
mod mix;
pub(crate) use mix::{AudioGroup, CueEvent, GroupMode, Track};
#[cfg(desktop)]
pub(super) mod pack;
mod pixels;
#[cfg(desktop)]
mod probe;
pub(crate) use pixels::{DecodedCache, FaceCache};
mod records;
pub(crate) use records::save_beat_ids;
mod references;
#[cfg(desktop)]
use references::check_clip_references;
#[cfg(test)]
mod tests;
mod trash;
#[cfg(any(desktop, test))]
pub(crate) mod upgrade;
mod visual;
pub(crate) use visual::VisualFamily;
pub(crate) use visual::reference_id as valid_visual_reference;
pub use visual::{VisualCue, VisualCueGroup, VisualCueGroupMode};

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use serde_yaml_ng as yaml;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{AppState, DiskChanges, OpenCampaign, frontmatter, slug::slugify};

pub(super) use media::source_digest;
pub use media::{
    asset_digest, decode, matches_screen_media, read_media, read_player_asset, read_source,
    screen_media_digests,
};

const SCENES: &str = "scenes";
const WRITE_TEMP: &str = ".scene-write-";
const RECORDS: &str = "screen-media";
const ORIGINALS: &str = "assets/screen";
pub(super) const MAX_DOCUMENT: usize = 1024 * 1024;
pub(crate) const LATEST_SCENE_VERSION: u32 = 14;
pub(crate) const TEMPLATE_VERSION: u32 = 3;
const CONFLICT: &str = "conflict: the file changed. Reload it or save a separate copy.";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    /// A presentation-only fallback selected in Preview. A draft cannot
    /// opt into this by editing Markdown or sending a scene command.
    #[serde(skip)]
    pub(crate) still: bool,
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub version: u32,
    pub order: f64,
    pub canvas: [u32; 2],
    pub items: Vec<SceneItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub visual_cues: Vec<VisualCue>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub visual_cue_groups: Vec<VisualCueGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tracks: Vec<Track>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio_groups: Vec<AudioGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crossfade_ms: Option<u64>,
    #[serde(default)]
    pub notes: String,
    pub revision: Option<String>,
}

/// Scene commands and presentation commands require the same playback revision.
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct EditorSupport {
    pub(crate) playback_revision: Option<u32>,
}

impl EditorSupport {
    fn require_current(self) -> Result<(), String> {
        crate::table::require_playback(self.playback_revision)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneItem {
    pub id: String,
    pub kind: String,
    pub source_id: Option<String>,
    pub text: Option<String>,
    pub rect: [f64; 4],
    pub fit: String,
    pub view: Option<View>,
    #[serde(default)]
    pub transparent: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub frame_locked: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub compact: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<u32>,
    // GM-facing number, independent of paint order and visibility.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub countdown_number: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dice: Option<DiceResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<FrameStyle>,
    pub annotations: MapAnnotations,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    pub value: u16,
    pub total: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiceResult {
    pub sides: u16,
    pub values: Vec<u16>,
}

/// Visibility is always explicit. A partial selection could reveal a private mark.
#[derive(Debug, Default, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "BTreeMap<String, bool>")]
pub struct MapAnnotations {
    pub pins: bool,
    pub routes: bool,
    pub territories: bool,
}

impl TryFrom<BTreeMap<String, bool>> for MapAnnotations {
    type Error = &'static str;
    fn try_from(settings: BTreeMap<String, bool>) -> Result<Self, Self::Error> {
        match (
            settings.get("pins"),
            settings.get("routes"),
            settings.get("territories"),
        ) {
            (Some(&pins), Some(&routes), Some(&territories)) if settings.len() == 3 => Ok(Self {
                pins,
                routes,
                territories,
            }),
            _ => Err("Specify pins, routes and territories for each layer."),
        }
    }
}

impl MapAnnotations {
    pub(crate) fn all(value: bool) -> Self {
        Self {
            pins: value,
            routes: value,
            territories: value,
        }
    }

    pub fn any(self) -> bool {
        self.pins || self.routes || self.territories
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameStyle {
    pub border: String,
    pub align: String,
    pub placement: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct View {
    pub center: [f64; 2],
    pub zoom: f64,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Action {
    Effects {
        request: effects::Request,
    },
    List {
        #[serde(default, rename = "layoutsOnly")]
        layouts_only: bool,
    },
    /// Which campaign pages saved scenes use, for the GM's own reports.
    PageReferences,
    Save {
        scene: Scene,
    },
    SaveRecord {
        record: records::Record,
    },
    Restore {
        id: String,
        revision: String,
    },
    Delete {
        id: String,
        revision: String,
    },
    Import {
        name: String,
        data: String,
    },
    Inspect {
        id: String,
    },
    Approve {
        id: String,
        revision: String,
        approved: bool,
    },
    Remove {
        id: String,
        revision: String,
        references: Vec<(String, String)>,
        #[serde(rename = "trashReferences")]
        trash_references: Vec<(String, String)>,
    },
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn hex_digest(digest: &[u8; 32]) -> String {
    format!("{:x}", sha2::digest::Output::<Sha256>::from(*digest))
}

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn check_id(id: &str) -> Result<(), String> {
    if Uuid::try_parse(id).is_ok_and(|uuid| uuid.to_string() == id) {
        Ok(())
    } else {
        Err("Invalid ID. Use a lowercase UUID.".into())
    }
}

fn check_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name.chars().count() > 160 || name.contains(char::is_control) {
        return Err("Use a name between 1 and 160 characters.".into());
    }
    Ok(())
}

/// Validate the layout independently of source availability. A GM can
/// always save a draft with missing or private items for later repair.
/// Everything a scene can show. A test changes each of them on a running TV,
/// so a new one has to work there without a whole new picture as well.
pub(crate) const LAYER_KINDS: [&str; 11] = [
    "map",
    "portrait",
    "image",
    "text",
    "handout",
    "initiative",
    "battle",
    "progress",
    "countdown",
    "dice",
    "date",
];

pub fn validate(scene: &Scene) -> Result<(), String> {
    validate_layout(scene)?;
    visual::validate_cues(scene)
}

/// The feature picker must also work on a draft before a cue has a target.
pub(crate) fn validate_layout(scene: &Scene) -> Result<(), String> {
    if scene.version != LATEST_SCENE_VERSION {
        return Err(
            "Unsupported scene version. Upgrade older files with the offline converter.".into(),
        );
    }
    if !scene.id.is_empty() {
        check_id(&scene.id)?;
    }
    check_name(&scene.name)?;
    mix::validate_tracks(scene)?;
    let [width, height] = scene.canvas;
    if !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || width > height * 8
        || height > width * 8
        || !scene.order.is_finite()
    {
        return Err("Invalid canvas dimensions or scene order.".into());
    }
    if scene.items.len() > 16 || scene.notes.len() > 256 * 1024 {
        return Err("Use at most 16 layers and 256 KiB of scene notes.".into());
    }
    let mut ids = HashSet::new();
    let mut countdown_numbers = HashSet::new();
    for item in &scene.items {
        check_id(&item.id)?;
        if !ids.insert(&item.id) {
            return Err("Two layers have the same ID.".into());
        }
        if !LAYER_KINDS.contains(&item.kind.as_str())
            || !matches!(item.fit.as_str(), "contain" | "cover")
        {
            return Err("Unknown layer type or fit mode.".into());
        }
        if let Some(number) = item.countdown_number
            && (item.kind != "countdown"
                || !(1..=16).contains(&number)
                || !countdown_numbers.insert(number))
        {
            return Err("Give each countdown a different number from 1 to 16.".into());
        }
        if item.compact && item.kind != "initiative"
            || item
                .duration_seconds
                .is_some_and(|s| item.kind != "countdown" || !(1..=3600).contains(&s))
            || item.progress.as_ref().is_some_and(|p| {
                item.kind != "progress" || !(1..=9999).contains(&p.total) || p.value > p.total
            })
            || item.dice.as_ref().is_some_and(|d| {
                item.kind != "dice"
                    || !matches!(d.sides, 4 | 6 | 8 | 10 | 12 | 20 | 100)
                    || !(1..=10).contains(&d.values.len())
                    || d.values.iter().any(|v| !(1..=d.sides).contains(v))
            })
            || matches!(item.kind.as_str(), "countdown" | "dice" | "progress")
                && item.source_id.is_some()
            || matches!(item.kind.as_str(), "countdown" | "dice" | "date") && item.text.is_some()
        {
            return Err("Check the layer type, timer duration, progress or dice values.".into());
        }
        if let Some(style) = &item.style
            && (!matches!(style.border.as_str(), "none" | "gold" | "white")
                || !matches!(style.align.as_str(), "auto" | "left" | "center" | "right")
                || !matches!(style.placement.as_str(), "top" | "middle" | "bottom"))
        {
            return Err("Unsupported scene frame style.".into());
        }
        let [x, y, w, h] = item.rect;
        if !item.rect.iter().all(|n| (0.0..=1.0).contains(n))
            || w == 0.0
            || h == 0.0
            || x + w > 1.0 + 1e-9
            || y + h > 1.0 + 1e-9
        {
            return Err("Keep every layer inside the canvas.".into());
        }
        if let Some(view) = &item.view
            && (!(1.0..=8.0).contains(&view.zoom)
                || !view.center.iter().all(|n| (0.0..=1.0).contains(n)))
        {
            return Err("Invalid view. Centre the map and zoom between 1× and 8×.".into());
        }
        if item.text.as_ref().is_some_and(|s| s.chars().count() > 4096) {
            return Err("Use at most 4,096 characters per text layer.".into());
        }
        if let Some(id) = &item.source_id {
            if id.len() > 256 || id.contains(['/', '\\', '\0']) {
                return Err("Choose a campaign source by ID.".into());
            }
            if item.kind == "image" && !id.is_empty() {
                check_id(id)?;
            }
        }
    }
    Ok(())
}

pub(super) fn is_import_temp(root: &Path, path: &Path) -> bool {
    if effects::staging(root, path) {
        return true;
    }
    path.parent().is_some_and(|p| p == root.join(ORIGINALS))
        && path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.starts_with(".scene-import-") && s.ends_with(".tmp"))
}

pub(super) fn recover_effects(root: &Path) -> Vec<(PathBuf, PathBuf)> {
    effects::recover(root)
}

pub(super) fn file_changes(open: &mut OpenCampaign, path: &Path) -> Option<DiskChanges> {
    let root = &open.root;
    if is_import_temp(root, path) {
        return Some(DiskChanges::default());
    }
    // A successful save already notified local and remote GMs. Verify just
    // that layout under the same lock, including hand-edited frontmatter.
    let layouts = root.join(SCENES);
    // The native watcher can batch an atomic write's temporary name with
    // the final layout. Only the committed Markdown file affects the list.
    if path.starts_with(&layouts)
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(WRITE_TEMP) && name.ends_with(".tmp"))
    {
        return Some(DiskChanges::default());
    }
    let effect_path = path.starts_with(layouts.join("effects"));
    if (path.parent() == Some(layouts.as_path()) || effect_path)
        && let Some(revision) = open.seen.get(path)
    {
        if matches!(real_path(&layouts, true), Ok(true))
            && bytes(path, MAX_DOCUMENT).is_ok_and(|data| digest(&data) == *revision)
        {
            return Some(DiskChanges::default());
        }
        // A deletion, unreadable file or external edit ends the match. A
        // later restore of the original bytes is itself a change.
        open.seen.remove(path);
    }
    if effect_path {
        return Some(DiskChanges::effects());
    }
    if path.starts_with(layouts) {
        return Some(DiskChanges::scene_layouts());
    }
    // Clip records are part of the library but cannot affect a rendered
    // picture. Unknown or removed picture records stay conservative.
    let only_clip = (path.starts_with(root.join(ORIGINALS))
        && matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("mp3" | "wav" | "mp4")
        ))
        || (path.starts_with(root.join(RECORDS))
            && path.file_stem().and_then(|s| s.to_str()).is_some_and(|id| {
                media::original(root, id).is_ok_and(|file| file.record.version == 2)
            }));
    if only_clip
        || path.starts_with(root.join(RECORDS).join("cuts"))
        || path.starts_with(root.join(ORIGINALS).join("prepared"))
    {
        Some(DiskChanges::scene_files())
    } else if path.starts_with(root.join(RECORDS)) || path.starts_with(root.join(ORIGINALS)) {
        Some(DiskChanges::scene_assets())
    } else {
        None
    }
}

#[cfg(any(windows, test))]
fn cloud_tag(tag: u32) -> bool {
    // MS-FSCC 2.1.2.1: IO_REPARSE_TAG_CLOUD and CLOUD_1 through CLOUD_F.
    // Only the variant nibble may differ. Never accept a name surrogate.
    tag & !0x0000_f000 == 0x9000_001a
}

#[cfg(windows)]
fn cloud_placeholder(path: &Path) -> Result<bool, String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_TAG_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES, FileAttributeTagInfo, GetFileInformationByHandleEx,
    };

    // Open the reparse point itself, including for directory placeholders.
    let file = File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(error)?;
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: file owns the handle throughout the call. The output buffer
    // has the type and byte length required by FileAttributeTagInfo.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            std::ptr::from_mut(&mut info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    if ok == 0 {
        return Err(error(std::io::Error::last_os_error()));
    }
    Ok(cloud_tag(info.ReparseTag))
}

// Reject links in every component, including junctions on Windows. The
// campaign root itself is a folder selected by the GM and may be an alias.
fn real_path(path: &Path, directory: bool) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(error(e)),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 && !cloud_placeholder(path)? {
            return Err("Screen files cannot use links or unsupported reparse points.".into());
        }
    }
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err("Screen files cannot use links or special files.".into());
    }
    Ok(true)
}

/// Only called with a fixed folder name or normalised asset components.
fn folder(root: &Path, rel: &str, create: bool) -> Result<PathBuf, String> {
    let mut path = root.to_path_buf();
    for part in rel.split('/') {
        path.push(part);
        if !real_path(&path, true)? && create {
            fs::create_dir(&path).map_err(error)?;
        }
    }
    Ok(path)
}

pub(super) fn files(root: &Path, dir: &str) -> Result<Vec<PathBuf>, String> {
    let dir = folder(root, dir, false)?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(error(e)),
    };
    let mut paths = vec![];
    for entry in entries {
        let path = entry.map_err(error)?.path();
        if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            paths.push(path);
        }
    }
    Ok(paths)
}

/// Media records the library leaves out, such as a sync tool's conflicted
/// copy. `media::original` refuses each of them, so nothing can show or play
/// one. They are listed for the GM and stay on disk untouched.
pub(super) fn skipped_records(root: &Path) -> Vec<super::SkippedFile> {
    let mut skipped: Vec<_> = files(root, RECORDS)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| {
            let name = path.file_name()?.to_string_lossy().into_owned();
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            let reason = if check_id(id).is_err() {
                "The file name is not a media ID. A sync tool may have made this copy.".to_owned()
            } else {
                media::original(root, id).err()?
            };
            Some(super::SkippedFile {
                path: format!("{RECORDS}/{name}"),
                reason,
            })
        })
        .collect();
    skipped.sort_by(|a, b| a.path.cmp(&b.path));
    skipped
}

/// Include a sentinel byte so an oversized document's header can still
/// identify which scene it belongs to without reading its entire body.
fn prefix(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    if !real_path(path, false)? {
        return Err("File missing from the campaign.".into());
    }
    let mut data = vec![];
    File::open(path)
        .map_err(error)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(error)?;
    Ok(data)
}

fn check_size(data: &[u8], limit: usize) -> Result<(), String> {
    if data.len() > limit {
        return Err(format!(
            "File exceeds the {} MiB limit.",
            limit / 1024 / 1024
        ));
    }
    Ok(())
}

pub(super) fn bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let data = prefix(path, limit)?;
    check_size(&data, limit)?;
    Ok(data)
}

/// Recheck the base immediately before the atomic replace. A new document
/// must never claim an existing filename even if another process raced us.
fn write(path: &Path, data: &[u8], base: Option<&str>) -> Result<(), String> {
    let mut tmp = tempfile::Builder::new()
        .prefix(WRITE_TEMP)
        .suffix(".tmp")
        .tempfile_in(path.parent().ok_or("Missing folder.")?)
        .map_err(error)?;
    tmp.write_all(data).map_err(error)?;
    tmp.as_file().sync_all().map_err(error)?;
    if let Some(base) = base {
        if digest(&bytes(path, MAX_DOCUMENT)?) != base {
            return Err(CONFLICT.into());
        }
        tmp.persist(path).map_err(error)?;
    } else {
        tmp.persist_noclobber(path).map_err(error)?;
    }
    Ok(())
}

fn document(meta: &impl Serialize, body: &str) -> Result<String, String> {
    // Preserve even the leading blank lines and final newline of GM notes.
    let header = yaml::to_string(meta).map_err(error)?;
    let text = format!("---\n{}---\n{body}", header);
    if text.len() > MAX_DOCUMENT {
        return Err("Layout or media record exceeds 1 MiB.".into());
    }
    Ok(text)
}

struct Layout {
    path: PathBuf,
    header: yaml::Value,
    scene: Scene,
}

fn layout(path: PathBuf, requested: Option<&str>) -> Result<Option<Layout>, String> {
    let data = prefix(&path, MAX_DOCUMENT)?;
    parse_layout(path, &data, |id| requested.is_none() || requested == id)
}

fn parse_layout(
    path: PathBuf,
    data: &[u8],
    selected: impl FnOnce(Option<&str>) -> bool,
) -> Result<Option<Layout>, String> {
    let text = std::str::from_utf8(data);
    // A malformed body must not hide a valid ID. Only use the valid prefix
    // for identification, never to display or rewrite a damaged document.
    let readable = match text {
        Ok(s) => s,
        Err(e) => std::str::from_utf8(&data[..e.valid_up_to()]).map_err(error)?,
    };
    let parsed = frontmatter::split(readable)
        .ok_or_else(|| "Scene frontmatter is missing.".to_string())
        .and_then(|(yaml, notes)| {
            yaml::from_str::<yaml::Value>(yaml)
                .map(|header| (header, notes))
                .map_err(error)
        });
    // Revalidate a live scene independently of unrelated drafts. An ID on
    // a newer version still counts, preventing accidental replacement.
    let id = parsed
        .as_ref()
        .ok()
        .and_then(|(header, _)| header["id"].as_str());
    if !selected(id) {
        return Ok(None);
    }
    check_size(data, MAX_DOCUMENT)?;
    text.map_err(error)?;
    let (header, notes) = parsed?;
    let mut scene = current_scene(&header, notes)?;
    scene.revision = Some(digest(data));
    Ok(Some(Layout {
        path,
        header,
        scene,
    }))
}

/// Check the version before decoding individual fields. A sync restore can
/// introduce an older file after the campaign has already been opened.
fn current_scene(header: &yaml::Value, notes: &str) -> Result<Scene, String> {
    if header["version"].as_u64() != Some(u64::from(LATEST_SCENE_VERSION)) {
        return Err(
            "Unsupported scene version. Close the campaign and reopen it to check for an upgrade."
                .into(),
        );
    }
    if header.get("audioMode").is_some() {
        return Err("Current scenes use audio groups instead of audioMode.".into());
    }
    let scene = decode_scene(header, notes)?;
    validate(&scene)?;
    Ok(scene)
}

fn decode_scene(header: &yaml::Value, notes: &str) -> Result<Scene, String> {
    let mut editable = header.clone();
    if let Some(cues) = editable
        .get_mut("visualCues")
        .and_then(yaml::Value::as_sequence_mut)
    {
        for cue in cues {
            if let Some(recipe) = cue.get_mut("recipe") {
                visual::recipe::strip_extensions(recipe)?;
            }
        }
    }
    let mut scene: Scene = yaml::from_value(editable).map_err(error)?;
    scene.notes = notes.to_owned();
    check_id(&scene.id)?;
    Ok(scene)
}

fn find(root: &Path, id: &str) -> Result<Option<Layout>, String> {
    find_in(root, SCENES, id)
}

fn find_in(root: &Path, dir: &str, id: &str) -> Result<Option<Layout>, String> {
    check_id(id)?;
    let mut found = None;
    for path in files(root, dir)? {
        if let Some(layout) = layout(path, Some(id))?
            && found.replace(layout).is_some()
        {
            return Err("Two scenes have the same ID. Resolve the duplicate files first.".into());
        }
    }
    Ok(found)
}

pub fn read_scene(state: &AppState, id: &str) -> Result<Scene, String> {
    find(&state.root().map_err(error)?, id)?
        .map(|entry| entry.scene)
        .ok_or_else(|| "Scene is missing.".into())
}

/// Only unique, readable copies can count as saved on a screen. A file we
/// cannot read at all could be a duplicate of any ID, so fail the whole scan.
pub(crate) fn read_saved_scenes<'a>(
    state: &AppState,
    ids: impl IntoIterator<Item = &'a str>,
) -> Result<HashMap<String, Scene>, String> {
    let mut remaining: HashSet<_> = ids.into_iter().collect();
    let mut saved = HashMap::new();
    for path in files(&state.root().map_err(error)?, SCENES)? {
        let data = prefix(&path, MAX_DOCUMENT)?;
        let entry = parse_layout(path, &data, |id| {
            let Some(id) = id else { return false };
            // Claim the ID before validating the body. Even a damaged
            // sibling makes a previous or subsequent match ambiguous.
            if remaining.remove(id) {
                return true;
            }
            saved.remove(id);
            false
        });
        if let Ok(Some(layout)) = entry {
            saved.insert(layout.scene.id.clone(), layout.scene);
        }
    }
    Ok(saved)
}

/// Preserve future keys on the same layer even after a reorder. Recognised
/// fields always come from the draft, never from another item's position.
fn preserve_unknown(current: &mut yaml::Value, old: &yaml::Value) {
    preserve_unknown_except(current, old, &[]);
}

// Recognised optional fields that have been cleared must stay absent.
fn preserve_unknown_except(current: &mut yaml::Value, old: &yaml::Value, optional: &[&str]) {
    if let (Some(current), Some(old)) = (current.as_mapping_mut(), old.as_mapping()) {
        for (key, value) in old {
            if !current.contains_key(key) && !key.as_str().is_some_and(|k| optional.contains(&k)) {
                current.insert(key.clone(), value.clone());
            }
        }
    }
}

fn save(open: &mut OpenCampaign, mut scene: Scene) -> Result<Value, String> {
    let root = &open.root;
    if scene.id.is_empty() {
        scene.id = Uuid::new_v4().to_string();
    }
    validate(&scene)?;
    let old = find(root, &scene.id)?;
    if old.as_ref().and_then(|l| l.scene.revision.as_ref()) != scene.revision.as_ref() {
        return Err(CONFLICT.into());
    }
    let mut header = yaml::to_value(&scene).map_err(error)?;
    let path = if let Some(old) = old {
        preserve_unknown(&mut header, &old.header);
        mix::preserve_tracks(&mut header, &old.header, &scene, &old.scene);
        visual::preserve_cues(&mut header, &old.header, &scene, &old.scene)?;
        for (index, item) in scene.items.iter().enumerate() {
            if let Some(i) = old.scene.items.iter().position(|other| other.id == item.id) {
                let current = &mut header["items"][index];
                let previous = &old.header["items"][i];
                preserve_unknown_except(
                    current,
                    previous,
                    &[
                        "frameLocked",
                        "style",
                        "compact",
                        "durationSeconds",
                        "countdownNumber",
                        "progress",
                        "dice",
                    ],
                );
                for key in ["progress", "dice"] {
                    if current.get(key).is_some() {
                        preserve_unknown(&mut current[key], &previous[key]);
                    }
                }
                if item.style.is_some() {
                    preserve_unknown(&mut current["style"], &previous["style"]);
                }
                if item.view.is_some() {
                    preserve_unknown(&mut current["view"], &previous["view"]);
                }
            }
        }
        old.path
    } else {
        let mut slug = slugify(&scene.name);
        slug.truncate(80);
        folder(root, SCENES, true)?.join(format!("{slug}-{}.md", scene.id))
    };
    let mapping = header.as_mapping_mut().ok_or("Invalid scene metadata.")?;
    mapping.remove("notes");
    mapping.remove("revision");
    let text = document(&header, &scene.notes)?;
    write(&path, text.as_bytes(), scene.revision.as_deref())?;
    let revision = digest(text.as_bytes());
    open.seen.insert(path, revision.clone());
    scene.revision = Some(revision);
    serde_json::to_value(scene).map_err(error)
}

// Keep failures by path until we know which observations are still current.
// A partial sync write can leave a transient warning or even a duplicate ID.
type LayoutEntries = BTreeMap<PathBuf, Result<Scene, String>>;

fn read_layouts(root: &Path, include: impl Fn(&Path) -> bool) -> Result<LayoutEntries, String> {
    let mut entries = LayoutEntries::new();
    for path in files(root, SCENES)? {
        if include(&path)
            && let Some(entry) = layout(path.clone(), None).transpose()
        {
            entries.insert(path, entry.map(|layout| layout.scene));
        }
    }
    Ok(entries)
}

struct LayoutScan {
    entries: LayoutEntries,
    saved: HashMap<PathBuf, String>,
}

impl LayoutScan {
    fn read(state: &AppState, root: &Path) -> Result<Self, String> {
        // Each scan needs its own snapshot. Another GM's concurrent scan
        // may retire a saved revision before this one finishes reading.
        let layouts = root.join(SCENES);
        let mut saved = HashMap::new();
        if let Some(open) = state.lock().map_err(error)?.as_ref()
            && open.root == root
        {
            for (path, revision) in &open.seen {
                if path.parent() == Some(&layouts) {
                    saved.insert(path.clone(), revision.clone());
                }
            }
        }
        let entries = read_layouts(root, |_| true)?;
        Ok(Self { entries, saved })
    }

    fn finish(mut self, state: &AppState, root: &Path) -> Result<LayoutEntries, String> {
        self.saved.retain(|path, revision| {
            self.entries
                .get(path)
                .and_then(|entry| entry.as_ref().ok())
                .and_then(|scene| scene.revision.as_ref())
                != Some(revision)
        });
        if self.saved.is_empty() {
            return Ok(self.entries);
        }
        // The watcher may already have skipped a byte-identical restore.
        // Retire only the mismatched hints before rereading those paths.
        // Later restores will notify, and a newer save keeps its own hint.
        if let Some(open) = state.lock().map_err(error)?.as_mut()
            && open.root == root
        {
            for (path, revision) in &self.saved {
                if open.seen.get(path) == Some(revision) {
                    open.seen.remove(path);
                }
            }
        }
        for path in self.saved.keys() {
            self.entries.remove(path);
        }
        self.entries
            .extend(read_layouts(root, |path| self.saved.contains_key(path))?);
        Ok(self.entries)
    }
}

fn list(state: &AppState, local: bool, root: &Path, layouts_only: bool) -> Result<Value, String> {
    let mut warnings = vec![];
    let mut scenes = vec![];
    let mut ids = HashSet::new();
    let scan = LayoutScan::read(state, root)?;
    for (path, entry) in scan.finish(state, root)? {
        match entry {
            Ok(scene) => {
                if !ids.insert(scene.id.clone()) {
                    return Err(
                        "Two scenes have the same ID. Resolve the duplicate files first.".into(),
                    );
                }
                scenes.push(scene);
            }
            Err(e) => warnings.push(format!(
                "{}: {e}",
                path.file_name().unwrap_or_default().to_string_lossy()
            )),
        }
    }
    scenes.sort_by(|a, b| {
        a.order
            .total_cmp(&b.order)
            .then(a.name.cmp(&b.name))
            .then(a.id.cmp(&b.id))
    });
    let mut result = json!({
        "scenes":scenes, "sceneVersion":LATEST_SCENE_VERSION, "sceneChecks":true,
        "playbackRevision":crate::table::PLAYBACK_REVISION
    });
    // A layout-only read must not hash originals or probe playback copies.
    // Omit media entirely so an empty collection still means "all removed".
    if !layouts_only {
        let clip_host = local.then_some(state);
        let mut media_warnings = Vec::new();
        let (media, clips) = media::list(clip_host, root, &mut media_warnings)?;
        result["media"] = json!(media);
        if clip_host.is_some() {
            result["clips"] = json!(clips);
            result["builtInSounds"] = json!(clips::built_in_sounds());
        }
        if !media_warnings.is_empty() {
            result["mediaWarnings"] = json!(media_warnings);
            warnings.extend(media_warnings);
        }
    }
    result["records"] = json!(records::list(root, &mut warnings)?);
    result["trash"] = json!(trash::entries(root, &mut warnings)?);
    result["warnings"] = json!(warnings);
    Ok(result)
}

#[cfg(test)]
pub fn command(state: &AppState, mut input: Value) -> Result<Value, String> {
    if input.get("playbackRevision").is_none() {
        input["playbackRevision"] = json!(crate::table::PLAYBACK_REVISION);
    }
    command_with_guard(state, input, true, || Ok(())).map(|(output, _)| output)
}

/// Re-authorise remote writers after any expensive image work. Retain the
/// seat guard through the file commit, always before the campaign lock.
pub fn command_with_guard<G>(
    state: &AppState,
    input: Value,
    local: bool,
    authorise: impl FnOnce() -> Result<G, String>,
) -> Result<(Value, DiskChanges), String> {
    let campaign = state.current_campaign().ok_or("No campaign is open.")?;
    if let Some(id) = input.get("campaignId")
        && id.as_str() != Some(&campaign.id)
    {
        return Err("The open campaign changed.".into());
    }
    EditorSupport::deserialize(&input)
        .map_err(error)?
        .require_current()?;
    if input["action"] == "effects" && input["campaignId"] != campaign.id {
        return Err("The open campaign changed.".into());
    }
    if input["action"] == "save" && input["scene"].get("audioMode").is_some() {
        return Err("Current scenes use audio groups instead of audioMode.".into());
    }
    let action: Action = serde_json::from_value(input).map_err(error)?;
    let root = Path::new(&campaign.path);
    // Read-only work and expensive image validation need no campaign lock.
    let import = match &action {
        Action::List { layouts_only } => {
            return Ok((
                list(state, local, root, *layouts_only)?,
                DiskChanges::default(),
            ));
        }
        Action::PageReferences => {
            return Ok((references::pages(root)?, DiskChanges::default()));
        }
        Action::Inspect { id } => return Ok((media::inspect(root, id)?, DiskChanges::default())),
        Action::Import { name, data } => Some(media::prepare(name, data)?),
        Action::Approve {
            id,
            revision,
            approved: true,
        } => {
            media::validate_approval(root, id, revision)?;
            None
        }
        _ => None,
    };
    let _seat = authorise()?;
    let effect_query = match &action {
        Action::Effects { request } => effects::query(root, local, request)?,
        _ => None,
    };
    let mut guard = state.lock().map_err(error)?;
    let open = guard
        .as_mut()
        .filter(|open| open.root == root && open.meta.id == campaign.id)
        .ok_or("The open campaign changed.")?;
    if let Action::Effects { request } = action {
        if let Some(output) = effect_query {
            return Ok((output, DiskChanges::default()));
        }
        let output = effects::commit(open, local, request)?;
        let changes = DiskChanges::effects();
        drop(guard);
        state.bump_with(changes.clone());
        return Ok((output, changes));
    }
    // Return the same hint to the local window that remote GMs receive
    // through the change log. Layout saves cannot invalidate other artwork.
    let changes = match &action {
        Action::Save { .. }
        | Action::SaveRecord { .. }
        | Action::Restore { .. }
        | Action::Delete { .. } => DiskChanges::scene_layouts(),
        _ => DiskChanges::scene_assets(),
    };
    let output = match action {
        Action::Save { scene } => save(open, scene)?,
        Action::SaveRecord { record } => records::save(root, record)?,
        Action::Restore { id, revision } => trash::transfer(root, &id, &revision, true)?,
        Action::Delete { id, revision } => {
            let moved = trash::transfer(root, &id, &revision, false)?;
            // Sync can restore an older version before the deletion event
            // arrives. Discard only layout hints, never element versions.
            let layouts = root.join(SCENES);
            open.seen
                .retain(|path, _| path.parent() != Some(layouts.as_path()));
            moved
        }
        Action::Import { name, .. } => media::import(root, name, import.ok_or("Missing image.")?)?,
        Action::Approve {
            id,
            revision,
            approved,
        } => media::approve(root, &id, &revision, approved)?,
        Action::Remove {
            id,
            revision,
            references,
            trash_references,
        } => {
            references::check_picture_references(root, &id, references, trash_references)?;
            media::remove(root, &id, &revision)?
        }
        Action::List { .. }
        | Action::PageReferences
        | Action::Inspect { .. }
        | Action::Effects { .. } => unreachable!(),
    };
    drop(guard);
    state.bump_with(changes.clone());
    Ok((output, changes))
}
