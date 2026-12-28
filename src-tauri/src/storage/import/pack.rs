//! Reads an adventure pack and imports it.
//!
//! A pack comes from a stranger. [`Pack::open`] checks all of it before the
//! GM sees a word: names, sizes, hashes, file types, page kinds and every
//! reference between pages. Each page is then rebuilt from the fields this
//! app knows ([`fields`](super::fields)), with new IDs and sharing off, and
//! goes through the same batch as any other import.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::archive::{self, Archive, MANIFEST, MAX_MANIFEST, MAX_TEXT};
use super::fields::{self, Rewrite, make_private};
use super::place::Place;
use super::record::{Asset, Item, PackSource, Record, Skipped, Unconverted};
use super::{Batch, ImportReport, Phase, Progress, Report, check_space, clean, digest, sha256};
use crate::storage::links::looks_like_uuid;
use crate::storage::model::{new_id, now_rfc3339};
use crate::storage::scenes::pack::{self as scenes, Links, Unpacked, standalone};
use crate::storage::scenes::{Scene, Track};
use crate::storage::{AppState, Element, ElementMeta, Extra, elements, frontmatter};
use crate::table::share::player_body;

pub(in crate::storage) const FORMAT: &str = "adventure-pack";
pub(in crate::storage) const VERSION: u32 = 1;
const SOURCE_KIND: &str = "adventure-pack";
/// The largest file a review shows. A PDF is the largest of the others.
const MAX_SHOWN: u64 = crate::storage::MAX_DOCUMENT_BYTES;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::storage) struct Listed {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

/// `adventure.json`, the pack's cover and table of contents.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::storage) struct Manifest {
    pub format: String,
    pub version: u32,
    pub pack_id: String,
    pub release: u32,
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub terms: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub content_notes: Vec<String>,
    #[serde(default)]
    pub rules: String,
    #[serde(default)]
    pub scene_version: u32,
    pub created_at: String,
    /// The page to open first.
    #[serde(default)]
    pub root: Option<String>,
    pub files: Vec<Listed>,
}

/// One line of the GM's own words, or several when `lines` is set.
pub(in crate::storage) fn wording(
    what: &str,
    text: &str,
    most: usize,
    lines: bool,
) -> Result<(), String> {
    if text.chars().count() > most {
        return Err(format!("The {what} is longer than {most} characters."));
    }
    if text
        .chars()
        .any(|c| c.is_control() && !(lines && matches!(c, '\n' | '\r' | '\t')))
    {
        return Err(format!("The {what} holds characters that can't be shown."));
    }
    Ok(())
}

impl Manifest {
    pub fn check(&self) -> Result<(), String> {
        if self.title.trim().is_empty() {
            return Err("The pack needs a title.".into());
        }
        wording("title", &self.title, 200, false)?;
        wording("author", &self.author, 200, false)?;
        wording("terms", &self.terms, 2_000, true)?;
        wording("description", &self.description, 10_000, true)?;
        wording("rules", &self.rules, 40, false)?;
        if self.content_notes.len() > 50 {
            return Err("Use at most 50 content notes.".into());
        }
        for note in &self.content_notes {
            wording("content note", note, 200, false)?;
        }
        let when = chrono::DateTime::parse_from_rfc3339(&self.created_at);
        if !looks_like_uuid(&self.pack_id)
            || self.release == 0
            || when.is_err()
            || self.root.as_deref().is_some_and(|id| !looks_like_uuid(id))
        {
            return Err("The pack's details are not valid.".into());
        }
        Ok(())
    }
}

pub(in crate::storage) struct Page {
    pub path: String,
    pub meta: ElementMeta,
    pub body: String,
    /// Changes when anything about the page does, except its dates.
    digest: String,
}

impl Page {
    fn kind(&self) -> &'static fields::Kind {
        fields::kind(&self.meta.kind).expect("checked when the pack was opened")
    }
}

struct Layout {
    path: String,
    scene: Scene,
    digest: String,
}

struct Media {
    /// What the bytes will be once cleaned.
    sha256: String,
    bytes: u64,
    size: Option<[usize; 2]>,
}

pub(crate) struct Pack {
    archive: Archive,
    pub(in crate::storage) manifest: Manifest,
    pages: Vec<Page>,
    scenes: Vec<Layout>,
    /// Scenes only a newer app can read: their path, ID and name.
    newer: Vec<(String, String, String)>,
    /// Screen pictures by ID.
    pictures: BTreeMap<String, scenes::Picture>,
    /// Films and sounds by ID, with a seek index for each file.
    recordings: BTreeMap<String, scenes::Recording>,
    indexes: HashMap<String, Vec<u8>>,
    /// Pictures, PDFs and PDF text by their name in the pack.
    assets: BTreeMap<String, Media>,
    bytes: u64,
}

fn page_digest(meta: &ElementMeta, body: &str) -> String {
    let all = serde_json::json!([meta.kind, meta.name, meta.tags, meta.extra, body]);
    sha256(all.to_string().as_bytes())
}

fn stem_of(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.split_once('.').map_or(name, |(stem, _)| stem)
}

/// The recovered text that belongs to a PDF.
pub(in crate::storage) fn sidecar(pdf: &str) -> String {
    format!("{}.txt", pdf.strip_suffix(".pdf").unwrap_or(pdf))
}

fn read_page(path: &str, bytes: &[u8]) -> Result<Page, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "It is not a text file.")?;
    let (yaml, body) = frontmatter::split(text).ok_or("Its frontmatter is missing.")?;
    if body.contains('\0') {
        return Err("It is not a text file.".into());
    }
    let mut meta: ElementMeta = serde_json::from_value(archive::frontmatter(yaml)?)
        .map_err(|e| format!("Its frontmatter can't be read: {e}"))?;
    meta.id.make_ascii_lowercase();
    if !looks_like_uuid(&meta.id) {
        return Err("Its ID is not valid.".into());
    }
    let kind = fields::kind(&meta.kind).filter(|k| k.private.is_none());
    if kind.is_none() || path.split('/').nth(1) != Some(&meta.kind) {
        return Err("Packs can't hold this kind of page.".into());
    }
    if meta.name.trim().is_empty() {
        return Err("It has no name.".into());
    }
    wording("page's name", &meta.name, 300, false)?;
    if meta.tags.len() > 200 {
        return Err("It has too many tags.".into());
    }
    for tag in &meta.tags {
        wording("tag", tag, 200, false)?;
    }
    meta.path = String::new();
    meta.player_updated_at = None;
    Ok(Page {
        path: path.to_owned(),
        body: body.to_owned(),
        meta,
        digest: String::new(),
    })
}

/// What a GM should know about a page before sharing it or its pack.
pub(in crate::storage) fn remarks(kind: &str, extra: &Extra, body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut remote = false;
    let mut html = false;
    for event in pulldown_cmark::Parser::new(body) {
        use pulldown_cmark::{Event, Tag};
        match event {
            Event::Html(_) | Event::InlineHtml(_) => html = true,
            Event::Start(Tag::Image { dest_url, .. }) => {
                remote |= dest_url
                    .get(..4)
                    .is_some_and(|s| s.eq_ignore_ascii_case("http"));
            }
            _ => {}
        }
    }
    if html {
        out.push("Holds HTML, which is shown as plain text and never run.".into());
    }
    if remote {
        out.push("Shows a picture from the internet. An import turns it into a link.".into());
    }
    if ["when", "until", "worldDate"]
        .iter()
        .any(|key| extra.contains_key(*key))
    {
        out.push("Has a date that depends on the campaign's calendar.".into());
    }
    if !body.trim().is_empty() && !matches!(kind, "arc" | "session") && !player_body(body).1 {
        out.push("Has no Players know section: sharing it shows players the whole text.".into());
    }
    out
}

/// New IDs of screen media, by ID in the pack.
#[derive(Default)]
struct MediaIds {
    pictures: HashMap<String, String>,
    /// A clip and its only playback copy.
    recordings: HashMap<String, (String, String)>,
}

/// Where a scene from the pack leads once imported.
struct SceneLinks<'a> {
    pages: &'a HashMap<String, Option<String>>,
    media: &'a MediaIds,
    cuts: &'a BTreeMap<String, scenes::Recording>,
    /// IDs in the pack of the pictures and recordings it needs.
    used: BTreeSet<String>,
    missing: BTreeSet<String>,
    notes: BTreeSet<String>,
}

impl<'a> SceneLinks<'a> {
    fn new(
        pack: &'a Pack,
        pages: &'a HashMap<String, Option<String>>,
        media: &'a MediaIds,
    ) -> Self {
        Self {
            pages,
            media,
            cuts: &pack.recordings,
            used: BTreeSet::new(),
            missing: BTreeSet::new(),
            notes: BTreeSet::new(),
        }
    }
}

impl Links for SceneLinks<'_> {
    fn page(&mut self, id: &str) -> Option<String> {
        let found = self.pages.get(&id.to_ascii_lowercase());
        if found.is_none() {
            self.missing.insert(format!("page {id}"));
        }
        found.cloned().flatten()
    }

    fn picture(&mut self, id: &str) -> Option<String> {
        self.used.insert(id.to_owned());
        let found = self.media.pictures.get(id).cloned();
        if found.is_none() {
            self.missing.insert(format!("picture {id}"));
        }
        found
    }

    fn track(&mut self, track: &Track) -> Option<(String, String)> {
        if standalone::built_in(&track.clip_id, &track.cut_id) {
            return Some((track.clip_id.clone(), track.cut_id.clone()));
        }
        let known = self.cuts.get(&track.clip_id);
        let found = known
            .filter(|r| r.cut == track.cut_id)
            .and_then(|r| self.media.recordings.get(&r.id).cloned());
        if found.is_none() {
            self.missing.insert(format!("recording {}", track.clip_id));
        }
        self.used.insert(track.clip_id.clone());
        found
    }

    fn text(&mut self, text: &str) -> String {
        let mut files = |_: &str, _: &str| None;
        let mut to = Rewrite::new(self.pages, &mut files, true);
        let text = to.text(text);
        self.notes.append(&mut to.notes);
        self.missing.append(&mut to.missing);
        text
    }
}

/// What a GM should know about a scene before importing it.
fn scene_remarks(scene: &Scene) -> Vec<String> {
    let mut out = Vec::new();
    if !scene.notes.trim().is_empty() {
        out.push("Holds the GM notes of this scene.".into());
    }
    out
}

impl Pack {
    /// Opens and checks a whole pack. One bad file refuses all of it.
    pub fn open(path: &Path, report: &mut Report<'_>) -> Result<Self, String> {
        let archive = Archive::open(path)?;
        let (bytes, _) = archive
            .read(MANIFEST, MAX_MANIFEST)
            .map_err(|_| "This ZIP file is not an adventure pack.")?;
        // Newer packs may be laid out differently, so look at this first.
        #[derive(Deserialize)]
        struct Cover {
            format: String,
            version: u64,
        }
        let cover: Cover = serde_json::from_slice(&bytes)
            .ok()
            .filter(|c: &Cover| c.format == FORMAT)
            .ok_or("This ZIP file is not an adventure pack.")?;
        if cover.version > u64::from(VERSION) {
            return Err(
                "This pack was made with a newer version of the app. Update the app to import it."
                    .into(),
            );
        }
        let manifest: Manifest = serde_json::from_slice(&bytes)
            .map_err(|e| format!("The pack's details can't be read: {e}"))?;
        manifest.check()?;
        let mut listed = BTreeMap::new();
        for file in &manifest.files {
            if listed
                .insert(&*file.path, (file.bytes, &*file.sha256))
                .is_some()
            {
                return Err(format!("The pack lists {:?} twice.", file.path));
            }
        }
        archive.verify(&listed, report)?;
        let bytes = archive.entries().map(|(_, len)| len).sum();
        let mut pack = Self {
            pages: Vec::new(),
            scenes: Vec::new(),
            newer: Vec::new(),
            pictures: BTreeMap::new(),
            recordings: BTreeMap::new(),
            indexes: HashMap::new(),
            assets: BTreeMap::new(),
            archive,
            manifest,
            bytes,
        };
        pack.load(report)?;
        Ok(pack)
    }

    fn load(&mut self, report: &mut Report<'_>) -> Result<(), String> {
        let names: Vec<String> = self.archive.entries().map(|(n, _)| n.to_owned()).collect();
        let total = names.len();
        for (done, name) in names.iter().enumerate() {
            report(Progress {
                phase: Phase::Comparing,
                done,
                total,
            })?;
            let blame = |e: String| format!("{name}: {e}");
            let place = Place::of(name);
            if place == Some(Place::Page) {
                let (bytes, _) = self.archive.read(name, MAX_TEXT)?;
                self.pages.push(read_page(name, &bytes).map_err(blame)?);
            } else if place == Some(Place::Scene) {
                let (bytes, _) = self.archive.read(name, MAX_TEXT)?;
                match scenes::unpack(&bytes).map_err(blame)? {
                    Unpacked::Scene(scene) => self.scenes.push(Layout {
                        path: name.clone(),
                        scene: *scene,
                        digest: String::new(),
                    }),
                    Unpacked::Newer { id, name: title } => {
                        self.newer.push((name.clone(), id, title));
                    }
                }
            } else if place == Some(Place::Media) {
                let (bytes, _) = self.archive.read(name, MAX_TEXT)?;
                let media = scenes::Media::unpack(&bytes).map_err(blame)?;
                let id = match &media {
                    scenes::Media::Picture(picture) => picture.id.clone(),
                    scenes::Media::Recording(recording) => recording.id.clone(),
                };
                if stem_of(name) != id {
                    return Err(blame("Its ID doesn't match its name.".into()));
                }
                match media {
                    scenes::Media::Picture(picture) => {
                        self.pictures.insert(id, picture);
                    }
                    scenes::Media::Recording(recording) => {
                        self.recordings.insert(id, recording);
                    }
                }
            } else if name != MANIFEST {
                let media = self.check_asset(name).map_err(blame)?;
                self.assets.insert(name.clone(), media);
            }
        }
        if self.pages.is_empty() && self.scenes.is_empty() {
            return Err("The pack has no pages or scenes this app can import.".into());
        }
        let mut ids = HashSet::new();
        for page in &self.pages {
            if !ids.insert(page.meta.id.clone()) {
                return Err(format!("{}: Another page has the same ID.", page.path));
            }
        }
        let layouts = self.scenes.iter().map(|s| (&s.path, &s.scene.id));
        for (path, id) in layouts.chain(self.newer.iter().map(|(path, id, _)| (path, id))) {
            if ids.contains(id) || !ids.insert(id.clone()) {
                return Err(format!("{path}: Another page or scene has the same ID."));
            }
        }
        for picture in self.pictures.values() {
            let path = screen_file(picture);
            if !self.assets.contains_key(&path) {
                return Err(format!("{path} is missing from the pack."));
            }
        }
        self.check_recordings(report)?;
        let ids: HashSet<String> = self.pages.iter().map(|p| p.meta.id.clone()).collect();
        // Every reference must lead somewhere before anything is offered.
        let same: HashMap<_, _> = ids
            .iter()
            .map(|id| (id.clone(), Some(id.clone())))
            .collect();
        let mut used = BTreeSet::new();
        let mut digests = Vec::new();
        for page in &self.pages {
            let mut here = BTreeSet::new();
            let mut files = |group: &str, path: &str| {
                let found = self.assets.contains_key(path) && fits(group, path);
                found.then(|| {
                    here.insert(path.to_owned());
                    path.to_owned()
                })
            };
            let mut to = Rewrite::new(&same, &mut files, true);
            rebuild(page, &mut to);
            if let Some(missing) = to.missing.first() {
                return Err(format!(
                    "{}: It refers to a {missing} that is not in the pack.",
                    page.path
                ));
            }
            // A picture that changed under the same name changes its page.
            let mut all = page_digest(&page.meta, &page.body);
            for path in &here {
                all += &self.assets[path].sha256;
                if let Some(text) = self
                    .assets
                    .get(&sidecar(path))
                    .filter(|_| fits("docs", path))
                {
                    all += &text.sha256;
                }
            }
            digests.push(sha256(all.as_bytes()));
            used.extend(here);
        }
        for (page, digest) in self.pages.iter_mut().zip(digests) {
            page.digest = digest;
        }
        let media = self.media_ids(|id| id.to_owned());
        let mut digests = Vec::new();
        for layout in &self.scenes {
            let mut links = SceneLinks::new(self, &same, &media);
            scenes::rewrite(&mut layout.scene.clone(), &mut links);
            if let Some(missing) = links.missing.first() {
                return Err(format!(
                    "{}: It refers to a {missing} that is not in the pack.",
                    layout.path
                ));
            }
            let mut all = scenes::fingerprint(&layout.scene);
            for path in links.used.iter().flat_map(|id| self.screen_files(id)) {
                all += &self.assets[&path].sha256;
                used.insert(path);
            }
            digests.push(sha256(all.as_bytes()));
        }
        for (layout, digest) in self.scenes.iter_mut().zip(digests) {
            layout.digest = digest;
        }
        for path in self.assets.keys() {
            // What a newer scene uses can't be known here.
            if let Some(Place::Still | Place::Film | Place::Sound) = Place::of(path) {
                let recorded = self.screen_files(stem_of(path)).contains(path);
                if recorded && (used.contains(path) || !self.newer.is_empty()) {
                    continue;
                }
            }
            let owner = match path.strip_suffix(".txt") {
                Some(stem) => format!("{stem}.pdf"),
                None => path.clone(),
            };
            if !used.contains(&owner) {
                return Err(format!("{path}: Nothing in the pack uses this file."));
            }
        }
        if self
            .manifest
            .root
            .as_ref()
            .is_some_and(|id| !ids.contains(id))
        {
            return Err("The pack's first page is missing.".into());
        }
        Ok(())
    }

    /// Every file of a screen picture or recording.
    fn screen_files(&self, id: &str) -> Vec<String> {
        if let Some(picture) = self.pictures.get(id) {
            return vec![screen_file(picture)];
        }
        let Some(recording) = self.recordings.get(id) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        if recording.video {
            out.push(format!("assets/screen/{id}.mp4"));
        }
        if recording.audio {
            out.push(format!("assets/screen/{id}.m4a"));
        }
        if recording.video {
            out.push(format!("assets/screen/{id}.jpg"));
        }
        out
    }

    fn media_ids(&self, mut new: impl FnMut(&str) -> String) -> MediaIds {
        MediaIds {
            pictures: self
                .pictures
                .keys()
                .map(|id| (id.clone(), new(id)))
                .collect(),
            recordings: self
                .recordings
                .values()
                .map(|r| (r.id.clone(), (new(&r.id), new(&r.cut))))
                .collect(),
        }
    }

    /// Reads every film and sound to its end.
    fn check_recordings(&mut self, report: &mut Report<'_>) -> Result<(), String> {
        let mut cuts = HashSet::new();
        let mut indexes = HashMap::new();
        for (done, (id, recording)) in self.recordings.iter().enumerate() {
            report(Progress {
                phase: Phase::Comparing,
                done,
                total: self.recordings.len(),
            })?;
            if !cuts.insert(&recording.cut) {
                return Err(format!(
                    "screen-media/{id}.md: Another recording has the same ID."
                ));
            }
            for path in self.screen_files(id) {
                let size = self
                    .archive
                    .len(&path)
                    .ok_or_else(|| format!("{path} is missing from the pack."))?;
                if path.ends_with(".jpg") {
                    continue;
                }
                let index = standalone::check(
                    || self.archive.reader(&path),
                    size,
                    path.ends_with(".mp4"),
                    recording.duration_ms,
                )
                .map_err(|e| format!("{path}: {e}"))?;
                indexes.insert(path, index);
            }
        }
        self.indexes = indexes;
        Ok(())
    }

    fn check_asset(&self, name: &str) -> Result<Media, String> {
        let place = Place::of(name).ok_or(UNKNOWN)?;
        if let Place::Film | Place::Sound = place {
            // Compared with the list already. Checked with its record.
            let listed = self.manifest.files.iter().find(|f| f.path == name);
            let listed = listed.ok_or("It is not in the pack's own list.")?;
            return Ok(Media {
                sha256: listed.sha256.clone(),
                bytes: listed.bytes,
                size: None,
            });
        }
        let limit = archive::limit(name).unwrap_or(0);
        let (bytes, sha) = self.archive.read(name, limit)?;
        match place {
            Place::Pdf => {
                let tail = &bytes[bytes.len().saturating_sub(1024)..];
                if !bytes.starts_with(b"%PDF-") || !tail.windows(5).any(|w| w == b"%%EOF") {
                    return Err("It is not a complete PDF.".into());
                }
            }
            Place::PdfText => {
                std::str::from_utf8(&bytes).map_err(|_| "It is not a text file.")?;
            }
            Place::Picture | Place::Still => {
                let picture = clean::picture(&bytes)?;
                if place == Place::Still {
                    // The limits of every other picture meant for a screen.
                    crate::storage::scenes::decode(&picture.bytes)?;
                }
                if !name.ends_with(&format!(".{}", picture.ext)) {
                    return Err("Its contents don't match its name.".into());
                }
                return Ok(Media {
                    sha256: sha256(&picture.bytes),
                    bytes: picture.bytes.len() as u64,
                    size: Some([picture.width, picture.height]),
                });
            }
            Place::Page
            | Place::Scene
            | Place::Media
            | Place::Film
            | Place::Sound
            | Place::Playback
            | Place::Record => return Err(UNKNOWN.into()),
        }
        Ok(Media {
            sha256: sha,
            bytes: bytes.len() as u64,
            size: None,
        })
    }

    /// An asset's bytes as they will be written, checked again on the way.
    fn asset(&self, name: &str) -> Result<Vec<u8>, String> {
        let known = self
            .assets
            .get(name)
            .ok_or("That file is not in the pack.")?;
        let (bytes, _) = self.archive.read(name, archive::limit(name).unwrap_or(0))?;
        let bytes = if known.size.is_some() {
            clean::picture(&bytes)?.bytes
        } else {
            bytes
        };
        if sha256(&bytes) != known.sha256 {
            return Err("The pack changed while it was open. Choose it again.".into());
        }
        Ok(bytes)
    }

    /// One file exactly as it is in the pack, for the review.
    pub fn file(&self, name: &str) -> Result<Vec<u8>, String> {
        // The window holds a whole file in memory to show it.
        let limit = archive::limit(name).unwrap_or(MAX_MANIFEST).min(MAX_SHOWN);
        Ok(self.archive.read(name, limit)?.0)
    }

    fn screen_name(&self, id: &str) -> Option<String> {
        let picture = self.pictures.get(id).map(|p| &p.name);
        picture
            .or_else(|| self.recordings.get(id).map(|r| &r.name))
            .cloned()
    }

    /// The pack's contents for the window. Page text is fetched one page at
    /// a time with [`Pack::file`].
    pub fn view(&self) -> PackView {
        let m = &self.manifest;
        PackView {
            pack_id: m.pack_id.clone(),
            title: m.title.clone(),
            author: m.author.clone(),
            terms: m.terms.clone(),
            description: m.description.clone(),
            content_notes: m.content_notes.clone(),
            rules: m.rules.clone(),
            release: m.release,
            created_at: m.created_at.clone(),
            root: m.root.clone(),
            bytes: self.bytes,
            pages: self
                .pages
                .iter()
                .map(|page| PageView {
                    unsupported: false,
                    id: page.meta.id.clone(),
                    kind: page.meta.kind.clone(),
                    name: page.meta.name.clone(),
                    player_character: fields::player_character(&page.meta.kind, &page.meta.extra),
                    path: page.path.clone(),
                    notes: remarks(&page.meta.kind, &page.meta.extra, &page.body),
                })
                .chain(self.scenes.iter().map(|layout| PageView {
                    id: layout.scene.id.clone(),
                    kind: "scene".into(),
                    name: layout.scene.name.clone(),
                    player_character: false,
                    unsupported: false,
                    path: layout.path.clone(),
                    notes: scene_remarks(&layout.scene),
                }))
                .chain(self.newer.iter().map(|(path, id, name)| PageView {
                    id: id.clone(),
                    kind: "scene".into(),
                    name: name.clone(),
                    player_character: false,
                    unsupported: true,
                    path: path.clone(),
                    notes: vec![NEWER.into()],
                }))
                .collect(),
            files: self
                .assets
                .iter()
                .map(|(path, media)| FileView {
                    name: self.screen_name(stem_of(path)),
                    path: path.clone(),
                    bytes: media.bytes,
                    size: media.size,
                })
                .collect(),
        }
    }
}

const UNKNOWN: &str = "This app can't import this file.";
const NEWER: &str = "Made with a newer version of the app. Update the app to import this scene.";

fn screen_file(picture: &scenes::Picture) -> String {
    format!("assets/screen/{}.{}", picture.id, picture.extension)
}

/// Pictures go with pictures and PDFs with Documents.
fn fits(group: &str, path: &str) -> bool {
    let place = if group == "docs" {
        Place::Pdf
    } else {
        Place::Picture
    };
    Place::of(path) == Some(place)
}

fn rebuild(page: &Page, to: &mut Rewrite<'_>) -> (Extra, String) {
    (to.extra(page.kind(), &page.meta.extra), to.text(&page.body))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackView {
    pub pack_id: String,
    pub title: String,
    pub author: String,
    pub terms: String,
    pub description: String,
    pub content_notes: Vec<String>,
    pub rules: String,
    pub release: u32,
    pub created_at: String,
    pub root: Option<String>,
    pub bytes: u64,
    pub pages: Vec<PageView>,
    pub files: Vec<FileView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageView {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub player_character: bool,
    /// Only a newer app can import it.
    pub unsupported: bool,
    pub path: String,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileView {
    pub path: String,
    /// What the GM calls a picture for screens.
    pub name: Option<String>,
    pub bytes: u64,
    /// Width and height of a picture.
    pub size: Option<[usize; 2]>,
}

/// How a pack compares with the last time it was imported here.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Earlier {
    Same,
    /// The pack is a later release than the one imported.
    Update,
    /// The pack is an earlier release than the one imported.
    Older,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastRelease {
    pub release: u32,
    pub imported_at: String,
    pub state: Earlier,
}

/// What an update would do with one page.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PageState {
    New,
    Unchanged,
    /// Changed in the pack and not here.
    Changed,
    /// Changed in the pack, and changed or shared here.
    Edited,
    /// Its page was deleted here.
    Deleted,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackReview {
    #[serde(flatten)]
    pub view: PackView,
    pub earlier: Option<PastRelease>,
    /// By the page's ID in the pack. Only an update has any.
    pub states: BTreeMap<String, PageState>,
    /// Pages from the last release that this one no longer has.
    pub gone: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PackChoices {
    /// IDs in the pack.
    pub skip: Vec<String>,
    /// Pages whose edits here the GM gives up for the new release.
    pub replace: Vec<String>,
    /// Import again as new pages, beside the earlier import.
    pub copy: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PackReport {
    #[serde(flatten)]
    pub report: ImportReport,
    /// The page to offer to open: the pack's arc or first page.
    pub root: Option<String>,
    /// How many scenes were written.
    pub scenes: usize,
}

struct Existing {
    id: String,
    version: String,
    path: String,
    created_at: String,
    /// A scene's place in the list, which an update leaves alone.
    order: Option<f64>,
    state: PageState,
}

/// One comparison with the open campaign. It keeps the IDs chosen for new
/// pages, so what the GM previews is what gets written.
pub(crate) struct Comparison {
    ids: HashMap<String, String>,
    media: MediaIds,
    record: Option<Record>,
    existing: HashMap<String, Existing>,
}

pub fn review(state: &AppState, pack: &Pack) -> Result<(Comparison, PackReview), String> {
    let root = state.root().map_err(|e| e.to_string())?;
    let record = super::record::all(&root).into_iter().find(|r| {
        r.source.kind == SOURCE_KIND
            && r.pack
                .as_ref()
                .is_some_and(|p| p.id == pack.manifest.pack_id)
    });
    let earlier = record.as_ref().and_then(|r| {
        let release = r.pack.as_ref()?.release;
        Some(PastRelease {
            release,
            imported_at: r
                .updated_at
                .clone()
                .unwrap_or_else(|| r.imported_at.clone()),
            state: match release.cmp(&pack.manifest.release) {
                std::cmp::Ordering::Less => Earlier::Update,
                std::cmp::Ordering::Equal => Earlier::Same,
                std::cmp::Ordering::Greater => Earlier::Older,
            },
        })
    });
    let mut out = Comparison {
        ids: pack
            .pages
            .iter()
            .map(|p| &p.meta.id)
            .chain(pack.scenes.iter().map(|s| &s.scene.id))
            .map(|id| (id.clone(), new_id()))
            .collect(),
        media: pack.media_ids(|_| new_id()),
        record: None,
        existing: HashMap::new(),
    };
    let mut states = BTreeMap::new();
    let mut gone = Vec::new();
    if let Some(record) =
        record.filter(|_| earlier.as_ref().is_some_and(|e| e.state == Earlier::Update))
    {
        let here = scenes::saved(&root);
        let pages = pack
            .pages
            .iter()
            .map(|page| (&page.meta.id, compare(state, &record, page)));
        let layouts = pack.scenes.iter().map(|layout| {
            let found = compare_scene(&here, &record, layout);
            (&layout.scene.id, found)
        });
        for (key, found) in pages.chain(layouts) {
            states.insert(
                key.clone(),
                found.as_ref().map_or(PageState::New, |e| e.state),
            );
            if let Some(found) = found {
                out.existing.insert(key.clone(), found);
            }
        }
        gone = no_longer(state, &here, pack, &record);
        out.record = Some(record);
    }
    Ok((
        out,
        PackReview {
            view: pack.view(),
            earlier,
            states,
            gone,
        },
    ))
}

fn compare(state: &AppState, record: &Record, page: &Page) -> Option<Existing> {
    let item = record.items.iter().rev().find(|i| i.key == page.meta.id)?;
    let Ok(here) = state.read_element(&item.id) else {
        return Some(Existing {
            id: item.id.clone(),
            version: String::new(),
            path: String::new(),
            created_at: String::new(),
            order: None,
            state: PageState::Deleted,
        });
    };
    let untouched = page_digest(&here.meta, &here.body) == item.body_sha256;
    Some(Existing {
        id: item.id.clone(),
        version: here.version,
        path: here.meta.path,
        created_at: here.meta.created_at,
        order: None,
        state: if item.source_sha256 == page.digest {
            PageState::Unchanged
        } else if untouched {
            PageState::Changed
        } else {
            PageState::Edited
        },
    })
}

fn compare_scene(here: &[scenes::Saved], record: &Record, layout: &Layout) -> Option<Existing> {
    let key = &layout.scene.id;
    let item = record.items.iter().rev().find(|i| i.key == *key)?;
    let found = here.iter().find(|s| s.scene.id == item.id);
    Some(Existing {
        id: item.id.clone(),
        version: found
            .and_then(|s| s.scene.revision.clone())
            .unwrap_or_default(),
        path: found.map(|s| s.path.clone()).unwrap_or_default(),
        created_at: String::new(),
        order: found.map(|s| s.scene.order),
        state: match found {
            None => PageState::Deleted,
            Some(_) if item.source_sha256 == layout.digest => PageState::Unchanged,
            Some(s) if scenes::fingerprint(&s.scene) == item.body_sha256 => PageState::Changed,
            Some(_) => PageState::Edited,
        },
    })
}

/// Names of pages and scenes here that came from an earlier release and are
/// not in this one.
fn no_longer(
    state: &AppState,
    here: &[scenes::Saved],
    pack: &Pack,
    record: &Record,
) -> Vec<String> {
    let held: HashSet<&str> = pack
        .pages
        .iter()
        .map(|p| &*p.meta.id)
        .chain(pack.scenes.iter().map(|s| &*s.scene.id))
        .chain(pack.newer.iter().map(|(_, id, _)| &**id))
        .collect();
    record
        .items
        .iter()
        .filter(|item| !held.contains(&*item.key))
        .filter_map(|item| {
            let scene = here.iter().find(|s| s.scene.id == item.id);
            match scene {
                Some(found) => Some(found.scene.name.clone()),
                None => Some(state.read_element(&item.id).ok()?.meta.name),
            }
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Create,
    Update,
    Keep,
    Leave,
}

impl Comparison {
    fn action(&self, id: &str, choices: &PackChoices) -> Action {
        let listed = |all: &[String]| all.iter().any(|one| one == id);
        let existing = self.existing.get(id).filter(|_| !choices.copy);
        match existing.map(|e| e.state) {
            None if listed(&choices.skip) => Action::Leave,
            None => Action::Create,
            Some(PageState::Deleted) => Action::Leave,
            Some(PageState::Changed) if !listed(&choices.skip) => Action::Update,
            Some(PageState::Edited) if listed(&choices.replace) => Action::Update,
            Some(_) => Action::Keep,
        }
    }

    /// Where a page or scene of the pack will be, or `None` when it won't.
    fn target(&self, id: &str, choices: &PackChoices) -> Option<String> {
        match self.action(id, choices) {
            Action::Leave => None,
            Action::Create => self.ids.get(id).cloned(),
            Action::Update | Action::Keep => self.existing.get(id).map(|e| e.id.clone()),
        }
    }

    /// Where each page of the pack will be.
    fn targets(&self, pack: &Pack, choices: &PackChoices) -> HashMap<String, Option<String>> {
        pack.pages
            .iter()
            .map(|page| {
                let id = &page.meta.id;
                (id.clone(), self.target(id, choices))
            })
            .collect()
    }
}

/// A page as it will be written, with notes on what had to change.
fn convert(
    page: &Page,
    id: &str,
    targets: &HashMap<String, Option<String>>,
    files: &mut fields::Files<'_>,
) -> (ElementMeta, String, BTreeSet<String>) {
    let mut to = Rewrite::new(targets, files, true);
    let (mut extra, body) = rebuild(page, &mut to);
    make_private(&mut extra);
    let now = now_rfc3339();
    let meta = ElementMeta {
        id: id.to_owned(),
        kind: page.meta.kind.clone(),
        name: page.meta.name.trim().to_owned(),
        tags: page.meta.tags.clone(),
        created_at: now.clone(),
        updated_at: now,
        player_updated_at: None,
        path: String::new(),
        extra,
    };
    (meta, body, to.notes)
}

/// A scene as it will be written, with notes on what had to change.
fn convert_scene(
    pack: &Pack,
    layout: &Layout,
    id: &str,
    order: f64,
    pages: &HashMap<String, Option<String>>,
    media: &MediaIds,
) -> (Scene, BTreeSet<String>, BTreeSet<String>) {
    let mut scene = layout.scene.clone();
    let mut links = SceneLinks::new(pack, pages, media);
    let lost = scenes::rewrite(&mut scene, &mut links);
    links.notes.extend(lost.notes());
    scene.id = id.to_owned();
    scene.order = order;
    (scene, links.notes, links.used)
}

/// The text one page will have in this campaign.
pub fn preview(
    pack: &Pack,
    comparison: &Comparison,
    id: &str,
    choices: &PackChoices,
) -> Result<String, String> {
    let targets = comparison.targets(pack, choices);
    if let Some(layout) = pack.scenes.iter().find(|s| s.scene.id == id) {
        let to = comparison.target(id, choices);
        let to = to.unwrap_or_else(|| id.to_owned());
        let order = layout.scene.order;
        let (scene, ..) = convert_scene(pack, layout, &to, order, &targets, &comparison.media);
        return scenes::text(&scene);
    }
    let page = pack
        .pages
        .iter()
        .find(|p| p.meta.id == id)
        .ok_or("That page is not in the pack.")?;
    let mut files = |_: &str, path: &str| Some(path.to_owned());
    let to = targets
        .get(id)
        .cloned()
        .flatten()
        .unwrap_or_else(|| page.meta.id.clone());
    let (meta, body, _) = convert(page, &to, &targets, &mut files);
    elements::exact_document(&meta, &body).map_err(|e| e.to_string())
}

/// Imports the pack: everything chosen, or nothing.
pub fn import(
    state: &AppState,
    campaign_id: &str,
    pack: &Pack,
    comparison: &Comparison,
    choices: &PackChoices,
    report: &mut Report<'_>,
) -> Result<PackReport, String> {
    let root = {
        let guard = state.lock().map_err(|e| e.to_string())?;
        guard
            .as_ref()
            .filter(|o| o.meta.id == campaign_id)
            .ok_or("Another campaign is open. Nothing was imported.")?
            .root
            .clone()
    };
    let targets = comparison.targets(pack, choices);
    let action = |page: &Page| comparison.action(&page.meta.id, choices);
    let writing: Vec<&Page> = pack
        .pages
        .iter()
        .filter(|p| matches!(action(p), Action::Create | Action::Update))
        .collect();
    let layouts: Vec<&Layout> = pack
        .scenes
        .iter()
        .filter(|s| {
            matches!(
                comparison.action(&s.scene.id, choices),
                Action::Create | Action::Update
            )
        })
        .collect();
    let updating = comparison.record.is_some() && !choices.copy;
    if writing.is_empty() && layouts.is_empty() && !updating {
        return Err("Choose at least one page or scene to import.".into());
    }
    // A film is kept twice: as the clip's original and as its playback copy.
    let films: u64 = pack
        .recordings
        .keys()
        .flat_map(|id| pack.screen_files(id))
        .filter_map(|path| pack.archive.len(&path))
        .sum();
    check_space(&root, pack.bytes.saturating_mul(2).saturating_add(films))?;
    if !layouts.is_empty() {
        scenes::check_folders(&root)?;
    }

    let mut record = comparison
        .record
        .clone()
        .filter(|_| updating)
        .unwrap_or_else(|| Record::new(SOURCE_KIND, &pack.manifest.title));
    if updating {
        record.updated_at = Some(now_rfc3339());
        record.source.name.clone_from(&pack.manifest.title);
    }
    record.pack = Some(PackSource {
        id: pack.manifest.pack_id.clone(),
        release: pack.manifest.release,
    });
    record.created.clear();
    record.updated.clear();
    record.skipped.clear();
    record.unconverted.clear();
    record.missing.clear();

    let mut batch = Batch::new(&root)?;
    // Only files used by the pages being written are copied.
    let mut wanted = BTreeSet::new();
    for page in &writing {
        let mut files = |_: &str, path: &str| {
            wanted.insert(path.to_owned());
            Some(path.to_owned())
        };
        convert(page, "", &targets, &mut files);
    }
    let mut placed = HashMap::new();
    for (done, path) in wanted.iter().enumerate() {
        report(Progress {
            phase: Phase::Copying,
            done,
            total: wanted.len(),
        })?;
        placed.insert(path.clone(), copy(pack, path, &mut batch, &mut record)?);
    }
    for (done, page) in writing.iter().enumerate() {
        report(Progress {
            phase: Phase::Writing,
            done,
            total: writing.len(),
        })?;
        write(comparison, page, &targets, &placed, &mut batch, &mut record)?;
    }
    let here = scenes::saved(&root);
    write_scenes(
        state,
        pack,
        comparison,
        choices,
        &layouts,
        &here,
        &mut batch,
        &mut record,
        report,
    )?;
    let pages = pack.pages.iter().map(|p| (&p.meta.id, &p.meta.name));
    let all = pages.chain(pack.scenes.iter().map(|s| (&s.scene.id, &s.scene.name)));
    for (id, name) in all {
        let reason = match (comparison.action(id, choices), comparison.existing.get(id)) {
            (Action::Leave, Some(_)) => "Its page was deleted here.",
            (Action::Leave, None) => "You left this page out.",
            (Action::Keep, Some(e)) if e.state == PageState::Edited => {
                "Changed in the pack and here. Your page was kept."
            }
            (Action::Keep, Some(e)) if e.state == PageState::Changed => {
                "Changed in the pack. You kept your page."
            }
            _ => continue,
        };
        record.skipped.push(Skipped {
            key: name.clone(),
            reason: reason.into(),
        });
    }
    for (_, _, name) in &pack.newer {
        record.skipped.push(Skipped {
            key: name.clone(),
            reason: NEWER.into(),
        });
    }
    if updating {
        record.missing = no_longer(state, &here, pack, &record);
    }
    record.trim();
    batch.record(&record)?;
    report(Progress {
        phase: Phase::Saving,
        done: 0,
        total: 0,
    })?;
    batch.commit(state, campaign_id)?;
    let root = pack
        .manifest
        .root
        .as_ref()
        .and_then(|id| targets.get(id).cloned().flatten())
        .or_else(|| record.created.first().cloned());
    Ok(PackReport {
        report: record.into(),
        root,
        scenes: layouts.len(),
    })
}

#[allow(clippy::too_many_arguments)]
fn write_scenes(
    state: &AppState,
    pack: &Pack,
    comparison: &Comparison,
    choices: &PackChoices,
    layouts: &[&Layout],
    here: &[scenes::Saved],
    batch: &mut Batch,
    record: &mut Record,
    report: &mut Report<'_>,
) -> Result<(), String> {
    let targets = comparison.targets(pack, choices);
    let mut placed = MediaIds::default();
    let last = here.iter().map(|s| s.scene.order).fold(0., f64::max);
    for (done, layout) in layouts.iter().enumerate() {
        report(Progress {
            phase: Phase::Writing,
            done,
            total: layouts.len(),
        })?;
        let key = &layout.scene.id;
        let id = comparison
            .target(key, choices)
            .ok_or("That scene is not in the pack.")?;
        let existing = comparison.existing.get(key).filter(|e| e.id == id);
        let order = existing
            .and_then(|e| e.order)
            .unwrap_or(last + 1. + done as f64);
        let ids = &comparison.media;
        let (.., used) = convert_scene(pack, layout, &id, order, &targets, ids);
        for key in used {
            if pack.recordings.contains_key(&key) {
                if let Entry::Vacant(place) = placed.recordings.entry(key) {
                    let to = copy_recording(state, pack, place.key(), ids, batch, record, report)?;
                    place.insert(to);
                }
            } else if let Entry::Vacant(place) = placed.pictures.entry(key) {
                let to = copy_screen(pack, place.key(), &ids.pictures, batch, record)?;
                place.insert(to);
            }
        }
        let (scene, notes, _) = convert_scene(pack, layout, &id, order, &targets, &placed);
        let text = scenes::text(&scene)?;
        // Read back, so a later comparison sees the same values.
        let Unpacked::Scene(now) = scenes::unpack(text.as_bytes())? else {
            return Err(format!("Could not write the scene {}.", scene.name));
        };
        match existing {
            Some(e) => batch.replace(e.path.clone(), text.as_bytes(), &e.version)?,
            None => batch.stage(scenes::path(&scene), text.as_bytes(), None)?,
        }
        record.items.retain(|i| i.key != *key || existing.is_none());
        record.items.push(Item {
            key: key.clone(),
            id,
            tags: Vec::new(),
            source_sha256: layout.digest.clone(),
            body_sha256: scenes::fingerprint(&now),
            properties: String::new(),
            changed_links: Vec::new(),
        });
        let added = "In your scenes. Allow its pictures and recordings in Media before showing it.";
        for reason in notes.into_iter().chain([added.to_owned()]) {
            record.unconverted.push(Unconverted {
                key: layout.scene.name.clone(),
                text: String::new(),
                reason,
            });
        }
    }
    Ok(())
}

/// Stages one screen picture, unapproved, and returns its new ID.
fn copy_screen(
    pack: &Pack,
    key: &str,
    ids: &HashMap<String, String>,
    batch: &mut Batch,
    record: &mut Record,
) -> Result<String, String> {
    let picture = pack
        .pictures
        .get(key)
        .ok_or("That picture is not in the pack.")?;
    let from = screen_file(picture);
    let sha = pack.assets[&from].sha256.clone();
    // An earlier release may have left the same picture here.
    let known = record.assets.iter().find(|asset| {
        asset.key == from
            && asset.sha256 == sha
            && digest(&batch.root.join(&asset.path)).as_ref() == Some(&sha)
            && scenes::picture(&batch.root, stem_of(&asset.path)).is_ok()
    });
    if let Some(known) = known {
        return Ok(stem_of(&known.path).to_owned());
    }
    let id = ids.get(key).cloned().unwrap_or_else(new_id);
    let new = scenes::Picture {
        id: id.clone(),
        name: picture.name.clone(),
        extension: picture.extension.clone(),
    };
    let to = screen_file(&new);
    batch.stage(to.clone(), &pack.asset(&from)?, None)?;
    batch.stage(
        format!("screen-media/{id}.md"),
        new.text()?.as_bytes(),
        None,
    )?;
    record.assets.retain(|asset| asset.key != from);
    record.assets.push(Asset {
        key: from,
        path: to,
        sha256: sha,
    });
    Ok(id)
}

/// Stages a recording as a clip with one private playback copy, and returns
/// the IDs of both.
fn copy_recording(
    state: &AppState,
    pack: &Pack,
    key: &str,
    ids: &MediaIds,
    batch: &mut Batch,
    record: &mut Record,
    report: &mut Report<'_>,
) -> Result<(String, String), String> {
    const GONE: &str = "That recording is not in the pack.";
    let recording = pack.recordings.get(key).ok_or(GONE)?;
    let files = pack.screen_files(key);
    let sums: Vec<String> = files
        .iter()
        .map(|path| pack.assets[path].sha256.clone())
        .collect();
    let from = files.first().ok_or(GONE)?.clone();
    // An earlier release may have left the same recording here.
    for asset in record.assets.iter().filter(|a| a.key == from) {
        let clip = stem_of(&asset.path);
        if let Some((cut, found)) = standalone::only_copy(state, &batch.root, clip)
            && found == sums
        {
            return Ok((clip.to_owned(), cut));
        }
    }
    let (clip, cut) = ids.recordings.get(key).cloned().ok_or(GONE)?;
    let places = standalone::Places::new(&clip, &cut);
    let mut film = |batch: &mut Batch, from: &str, to: String| {
        batch.stage_with(to, |file| {
            let sum = pack.archive.stream(from, |part| {
                report(Progress {
                    phase: Phase::Copying,
                    done: 0,
                    total: 0,
                })?;
                std::io::Write::write_all(file, part).map_err(super::save_error)
            })?;
            if sum != pack.assets[from].sha256 {
                return Err("The pack changed while it was open. Choose it again.".into());
            }
            Ok(sum)
        })?;
        staged(batch)
    };
    let original = film(batch, &from, places.original.clone())?;
    let (mut video, mut audio, mut poster) = (None, None, None);
    for from in &files {
        if from.ends_with(".jpg") {
            batch.stage(places.poster(), &pack.asset(from)?, None)?;
            poster = Some(staged(batch)?);
            continue;
        }
        let picture = from.ends_with(".mp4");
        let media = film(batch, from, places.media(picture))?;
        let index = pack.indexes.get(from).ok_or(GONE)?;
        batch.stage(places.index(picture), index, None)?;
        let both = Some((media, staged(batch)?));
        if picture {
            video = both;
        } else {
            audio = both;
        }
    }
    let sha256 = original.sha256.clone();
    let (head, copy) = standalone::Install {
        name: &recording.name,
        duration_ms: recording.duration_ms,
        original,
        video,
        audio,
        poster,
    }
    .texts(&clip, &cut)?;
    // The clip goes first: a copy without its clip would keep a campaign
    // from opening, and so from finishing an import that was cut short.
    batch.stage(places.record.clone(), head.as_bytes(), None)?;
    batch.stage(places.cut.clone(), copy.as_bytes(), None)?;
    record.assets.retain(|asset| asset.key != from);
    record.assets.push(Asset {
        key: from,
        path: places.original,
        sha256,
    });
    Ok((clip, cut))
}

fn staged(batch: &Batch) -> Result<standalone::Fingerprint, String> {
    let (path, sha256) = batch.last().ok_or("Nothing was staged.")?;
    standalone::describe(&path, sha256)
}

/// Stages one picture or PDF, or finds the copy an earlier release left.
fn copy(pack: &Pack, path: &str, batch: &mut Batch, record: &mut Record) -> Result<String, String> {
    let sha = pack
        .assets
        .get(path)
        .ok_or("That file is not in the pack.")?
        .sha256
        .clone();
    let text = sidecar(path);
    let text = pack.assets.get(&text).map(|media| (text, media));
    let same = |asset: &&Asset| {
        asset.sha256 == sha
            && fits(path.split('/').nth(1).unwrap_or_default(), &asset.path)
            && digest(&batch.root.join(&asset.path)).as_ref() == Some(&sha)
            && text.as_ref().is_none_or(|(_, media)| {
                digest(&batch.root.join(sidecar(&asset.path))).as_ref() == Some(&media.sha256)
            })
    };
    if let Some(known) = record.assets.iter().find(same) {
        return Ok(known.path.clone());
    }
    let bytes = pack.asset(path)?;
    let group = path.split('/').nth(1).unwrap_or("images");
    let (_, ext) = path.rsplit_once('.').unwrap_or_default();
    let to = loop {
        let to = batch
            .names
            .free(&batch.root, &format!("assets/{group}"), stem_of(path), ext);
        // A PDF must not adopt recovered text that belongs to another file.
        if ext != "pdf" || !batch.root.join(sidecar(&to)).exists() {
            break to;
        }
    };
    batch.stage(to.clone(), &bytes, None)?;
    if let Some((name, _)) = &text {
        batch.stage(sidecar(&to), &pack.asset(name)?, None)?;
    }
    record.assets.retain(|a| a.key != path);
    record.assets.push(Asset {
        key: path.to_owned(),
        path: to.clone(),
        sha256: sha,
    });
    Ok(to)
}

fn write(
    comparison: &Comparison,
    page: &Page,
    targets: &HashMap<String, Option<String>>,
    placed: &HashMap<String, String>,
    batch: &mut Batch,
    record: &mut Record,
) -> Result<(), String> {
    let key = &page.meta.id;
    let id = targets
        .get(key)
        .cloned()
        .flatten()
        .ok_or("That page is not in the pack.")?;
    let mut files = |_: &str, path: &str| placed.get(path).cloned();
    let (mut meta, body, notes) = convert(page, &id, targets, &mut files);
    let existing = comparison.existing.get(key).filter(|e| e.id == id);
    let written = |meta: &ElementMeta| -> Result<Element, String> {
        // Read back, so a later comparison sees the same values.
        let text = elements::exact_document(meta, &body).map_err(|e| e.to_string())?;
        elements::parse(&batch.root, &batch.root.join("elements/page.md"), &text)
            .map_err(|e| e.to_string())
    };
    let page_now = written(&meta)?;
    let item = Item {
        key: key.clone(),
        id: id.clone(),
        tags: Vec::new(),
        source_sha256: page.digest.clone(),
        body_sha256: page_digest(&page_now.meta, &page_now.body),
        properties: String::new(),
        changed_links: Vec::new(),
    };
    if let Some(existing) = existing {
        record.items.retain(|i| i.key != *key);
        meta.path.clone_from(&existing.path);
        meta.created_at.clone_from(&existing.created_at);
        batch.update(&meta, &body, &existing.version)?;
        record.updated.push(id);
    } else {
        batch.create(meta, &body)?;
        record.created.push(id);
    }
    record.items.push(item);
    let remarks = remarks(&page.meta.kind, &page_now.meta.extra, &body);
    for reason in notes.into_iter().chain(remarks) {
        record.unconverted.push(Unconverted {
            key: page.meta.name.clone(),
            text: String::new(),
            reason,
        });
    }
    Ok(())
}

/// The pack's own ID for something in the campaign. It stays the same in
/// every release and says nothing about the ID it came from.
pub(in crate::storage) fn pack_id_for(pack: &str, id: &str) -> String {
    let hash = sha256(format!("{pack}\n{}", id.to_ascii_lowercase()).as_bytes());
    format!(
        "{}-{}-4{}-8{}-{}",
        &hash[..8],
        &hash[8..12],
        &hash[13..16],
        &hash[17..20],
        &hash[20..32]
    )
}

#[cfg(test)]
mod tests;
