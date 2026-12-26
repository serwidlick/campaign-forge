//! Makes adventure packs: a selection of pages, their pictures and nothing
//! else, in one file another campaign can import.
//!
//! Nothing is copied from the campaign as it stands. Every page is rebuilt
//! from the fields listed in [`fields`], under a new ID and file name, and
//! every picture is taken apart and cleaned. The GM reviews the finished
//! file, not a description of it: a review builds the pack and reads it back
//! with the importer. Saving builds it a second time and publishes it only
//! if every byte is the same.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use super::assets::ImportKind;
use super::import::archive::{MANIFEST, MAX_FILES, MAX_TEXT, MAX_TOTAL};
use super::import::fields::{self, Rewrite, player_character, references, rows};
use super::import::pack::{
    FORMAT, Listed, Manifest, Pack, PackView, VERSION, pack_id_for, sidecar,
};
use super::import::{Phase, Progress, Report, clean, hex, real, sha256};
use super::links::{extract_links, looks_like_uuid};
use super::model::{ElementMeta, Extra, new_id, now_rfc3339};
use super::scenes::pack::{self as scenes, Links, standalone};
use super::scenes::{Scene, Track};
use super::slug::{file_stem, numbered};
use super::{AppState, ElementSummary, elements};

/// Which release each pack was, and what went into it. GM-only.
const RECORDS: &str = "adventure-packs";
const CHANGED: &str = "The campaign changed since the review. Review the pack again.";

/// What the GM ticked.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    /// The pages the pack starts from: an arc, or any pages the GM added.
    pub roots: Vec<String>,
    /// Offered pages the GM ticked.
    pub include: Vec<String>,
    /// Suggested pages the GM unticked.
    pub exclude: Vec<String>,
    /// Keep how far the adventure was played instead of clearing it.
    pub keep_progress: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Details {
    pub title: String,
    pub author: String,
    pub terms: String,
    pub description: String,
    pub content_notes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Group {
    Needed,
    Linked,
    /// Can't go into a pack.
    Left,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub group: Group,
    pub why: String,
    pub included: bool,
    /// A player character: only an individual tick includes it.
    pub player_character: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    version: u32,
    pack_id: String,
    release: u32,
    saved_at: String,
    details: Details,
    selection: Selection,
}

/// A pack exported before, to offer its next release.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastPack {
    pub pack_id: String,
    pub release: u32,
    pub saved_at: String,
    pub details: Details,
    pub selection: Selection,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReview {
    #[serde(flatten)]
    pub view: PackView,
    /// By the page's path in the pack: what was changed or left out of it.
    pub changes: BTreeMap<String, Vec<String>>,
    /// Pages whose words include the name of somebody who plays here.
    pub names: Vec<String>,
    pub file_name: String,
}

/// A reviewed pack, waiting to be saved.
pub(crate) struct Export {
    campaign_id: String,
    selection: Selection,
    details: Details,
    pack_id: String,
    release: u32,
    created_at: String,
    sha256: String,
    pack: Pack,
    /// Removed with this. The open pack reads from it.
    _file: tempfile::TempPath,
}

impl Export {
    /// One file of the pack as it will be saved.
    pub fn file(&self, name: &str) -> Result<Vec<u8>, String> {
        self.pack.file(name)
    }
}

struct Source {
    root: PathBuf,
    campaign_id: String,
    rules: String,
    people: Vec<String>,
    pages: BTreeMap<String, ElementSummary>,
    scenes: Vec<scenes::Saved>,
    /// Which scene a playlist links to which session.
    cues: Vec<(String, String)>,
    /// Names of screen pictures by ID.
    pictures: HashMap<String, String>,
    /// Films and sounds scenes play, by the ID of their playback copy.
    recordings: HashMap<String, Playable>,
}

struct Playable {
    /// What the first scene calls it, to show in the list.
    name: String,
    clip: String,
    /// Why it can't go into a pack.
    problem: Option<String>,
}

fn source(state: &AppState) -> Result<Source, String> {
    let root = state.root().map_err(|e| e.to_string())?;
    let mut scenes = scenes::saved(&root);
    let (cues, pictures) = (scenes::cues(&root), scenes::pictures(&root));
    let mut recordings: HashMap<String, Playable> = HashMap::new();
    for track in scenes.iter().flat_map(|s| &s.scene.tracks) {
        let (clip, cut) = (&track.clip_id, &track.cut_id);
        if !standalone::built_in(clip, cut) && !recordings.contains_key(cut) {
            let problem = standalone::shareable(state, &root, clip, cut).err();
            recordings.insert(
                cut.clone(),
                Playable {
                    name: track.name.clone(),
                    clip: clip.clone(),
                    problem,
                },
            );
        }
    }
    let guard = state.lock().map_err(|e| e.to_string())?;
    let open = guard
        .as_ref()
        .filter(|open| open.root == root)
        .ok_or("No campaign is open.")?;
    // IDs decide what is ticked, so a scene can't share one with a page.
    scenes.retain(|s| !open.table_index.contains_key(&s.scene.id));
    let name = |value: &Value| value.as_str().map(str::to_owned);
    let people = open
        .meta
        .extra
        .get("players")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| p.get("name").and_then(name))
        .chain(open.meta.extra.get("gmName").and_then(name))
        .chain(open.table_index.values().filter_map(|e| {
            let sheet = e.summary.meta.extra.get("sheet")?;
            sheet.get("owner").and_then(name)
        }))
        .map(|n| n.trim().to_lowercase())
        .filter(|n| n.chars().count() > 2)
        .collect::<BTreeSet<_>>();
    Ok(Source {
        root: open.root.clone(),
        campaign_id: open.meta.id.clone(),
        rules: match open.meta.extra.get("rules").and_then(Value::as_str) {
            Some("generic") => "generic",
            _ => "dnd5e",
        }
        .into(),
        people: people.into_iter().collect(),
        pages: open
            .table_index
            .iter()
            .map(|(id, e)| (id.to_ascii_lowercase(), e.summary.clone()))
            .collect(),
        scenes,
        cues,
        pictures,
        recordings,
    })
}

/// Why a page can never be in a pack.
fn refused(page: &ElementSummary) -> Option<&'static str> {
    let extra = &page.meta.extra;
    if extra.contains_key("secret") || extra.contains_key("theory") {
        return Some("Secrets and theories stay in the campaign.");
    }
    match fields::kind(&page.meta.kind) {
        Some(kind) => kind.private,
        None => Some("Packs can't hold this kind of page."),
    }
}

/// One page leading to another: its ID, why, and whether it is suggested.
type Edge = (String, String, bool);

/// What can have a row of its own.
enum Thing<'a> {
    Page(&'a ElementSummary),
    Scene(&'a scenes::Saved),
    Picture(&'a str),
    Recording(&'a Playable),
}

impl Thing<'_> {
    fn row(&self) -> (&str, &str) {
        match self {
            Self::Page(page) => (&page.meta.kind, &page.meta.name),
            Self::Scene(saved) => ("scene", &saved.scene.name),
            Self::Picture(name) => ("picture", name),
            Self::Recording(playable) => ("recording", &playable.name),
        }
    }
}

/// Collects what a scene shows.
#[derive(Default)]
struct Shown {
    needed: Vec<String>,
    played: Vec<String>,
}

impl Links for Shown {
    fn page(&mut self, id: &str) -> Option<String> {
        self.needed.push(id.to_ascii_lowercase());
        Some(id.to_owned())
    }

    fn picture(&mut self, id: &str) -> Option<String> {
        self.page(id)
    }

    fn track(&mut self, track: &Track) -> Option<(String, String)> {
        self.played.push(track.cut_id.clone());
        None
    }

    fn text(&mut self, text: &str) -> String {
        text.to_owned()
    }
}

impl Source {
    fn thing(&self, id: &str) -> Option<Thing<'_>> {
        let scene = || self.scenes.iter().find(|s| s.scene.id == id);
        self.pages
            .get(id)
            .map(Thing::Page)
            .or_else(|| scene().map(Thing::Scene))
            .or_else(|| self.pictures.get(id).map(|name| Thing::Picture(name)))
            .or_else(|| self.recordings.get(id).map(Thing::Recording))
    }

    fn edges(&self, id: &str) -> Vec<Edge> {
        let page = match self.thing(id) {
            Some(Thing::Page(page)) => page,
            Some(Thing::Scene(saved)) => {
                let mut shown = Shown::default();
                scenes::rewrite(&mut saved.scene.clone(), &mut shown);
                let name = &saved.scene.name;
                let needed = shown.needed.into_iter();
                let played = shown.played.into_iter();
                let mut out: Vec<Edge> = needed
                    .map(|id| (id, format!("Shown in {name}"), true))
                    .chain(played.map(|id| (id, format!("Played in {name}"), false)))
                    .collect();
                out.extend(
                    extract_links(&json!(saved.scene).to_string())
                        .into_iter()
                        .map(|id| (id, format!("Linked from {}", saved.scene.name), false)),
                );
                return out;
            }
            _ => return Vec::new(),
        };
        let (kind, name) = (&*page.meta.kind, &page.meta.name);
        let mut out: Vec<Edge> = Vec::new();
        if kind == "arc" {
            let mut sessions: Vec<_> = self
                .pages
                .iter()
                .filter(|(_, p)| {
                    p.meta.kind == "session"
                        && p.meta
                            .extra
                            .get("arc")
                            .and_then(Value::as_str)
                            .is_some_and(|arc| arc.trim().eq_ignore_ascii_case(id))
                })
                .collect();
            sessions.sort_by(|(_, a), (_, b)| {
                let number = |p: &ElementSummary| {
                    p.meta
                        .extra
                        .get("number")
                        .and_then(Value::as_f64)
                        .unwrap_or(f64::MAX)
                };
                number(a)
                    .total_cmp(&number(b))
                    .then_with(|| a.meta.name.cmp(&b.meta.name))
            });
            out.extend(
                sessions
                    .into_iter()
                    .map(|(id, _)| (id.clone(), format!("Session in {name}"), true)),
            );
        }
        if let Some(kind) = fields::kind(kind) {
            for (at, target) in references(kind, &page.meta.extra) {
                let (why, suggest) = match &*at {
                    "arc" => ("Arc of", false),
                    "beats.encounterId" => ("Encounter in", true),
                    "battle.map" => ("Battle map of", true),
                    "combatants.element" => ("Combatant in", true),
                    _ => ("Marked on", false),
                };
                out.push((target, format!("{why} {name}"), suggest));
            }
        }
        // Journal entries about an arc or session point at it themselves.
        if matches!(kind, "arc" | "session") {
            for (journal, entry) in &self.pages {
                let scope = entry.meta.extra.get("scope").and_then(|s| s.get("id"));
                if entry.meta.kind == "journal"
                    && scope
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.eq_ignore_ascii_case(id))
                {
                    out.push((journal.clone(), format!("Journal of {name}"), false));
                }
            }
        }
        for (session, scene) in &self.cues {
            if session == id {
                out.push((scene.clone(), format!("Scene for {name}"), false));
            }
        }
        let play = matches!(kind, "arc" | "session" | "encounter");
        let written = Value::Object(page.meta.extra.clone()).to_string();
        for target in page.links.iter().cloned().chain(extract_links(&written)) {
            // Another arc or session would bring its own adventure along.
            let suggest = play
                && self
                    .pages
                    .get(&target)
                    .is_some_and(|p| !matches!(&*p.meta.kind, "arc" | "session"));
            out.push((target, format!("Linked from {name}"), suggest));
        }
        out
    }

    /// Follows the selection's links and says why each page came up.
    fn contents(&self, selection: &Selection) -> Vec<Row> {
        let listed = |all: &[String], id: &str| all.iter().any(|x| x.eq_ignore_ascii_case(id));
        let mut rows: Vec<Row> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        let mut queue: VecDeque<Edge> = selection
            .roots
            .iter()
            .map(|id| (id.to_ascii_lowercase(), "You chose this page".into(), true))
            .collect();
        while let Some((id, why, suggest)) = queue.pop_front() {
            let Some(thing) = self.thing(&id) else {
                continue;
            };
            let (private, pc) = match thing {
                Thing::Page(page) => (
                    refused(page).map(str::to_owned),
                    player_character(&page.meta.kind, &page.meta.extra),
                ),
                Thing::Recording(playable) => (playable.problem.clone(), false),
                _ => (None, false),
            };
            let (kind, name) = thing.row();
            let n = *at.entry(id.clone()).or_insert_with(|| {
                rows.push(Row {
                    id: id.clone(),
                    kind: kind.to_owned(),
                    name: name.to_owned(),
                    group: if private.is_some() {
                        Group::Left
                    } else {
                        Group::Linked
                    },
                    why: private.clone().unwrap_or_else(|| why.clone()),
                    included: false,
                    player_character: pc,
                });
                rows.len() - 1
            });
            let row = &mut rows[n];
            if private.is_some() {
                continue;
            }
            if suggest && !pc && row.group != Group::Needed {
                row.group = Group::Needed;
                row.why = why;
            }
            let include = !listed(&selection.exclude, &id)
                && (suggest && !pc || listed(&selection.include, &id));
            if include && !row.included {
                row.included = true;
                queue.extend(self.edges(&id));
            }
        }
        rows
    }
}

pub fn contents(state: &AppState, selection: &Selection) -> Result<Vec<Row>, String> {
    Ok(source(state)?.contents(selection))
}

fn saved(root: &Path, pack_id: &str) -> Option<Saved> {
    if !looks_like_uuid(pack_id) || !real(&root.join(RECORDS), true) {
        return None;
    }
    let path = root.join(RECORDS).join(format!("{pack_id}.json"));
    if !real(&path, false) {
        return None;
    }
    let mut bytes = Vec::new();
    let file = File::open(path).ok()?;
    file.take(16 * 1024 * 1024).read_to_end(&mut bytes).ok()?;
    let saved: Saved = serde_json::from_slice(&bytes).ok()?;
    (saved.version == 1 && saved.pack_id == pack_id).then_some(saved)
}

/// Packs exported from this campaign, latest first.
pub fn past(state: &AppState) -> Result<Vec<PastPack>, String> {
    let root = state.root().map_err(|e| e.to_string())?;
    if !real(&root.join(RECORDS), true) {
        return Ok(Vec::new());
    }
    let mut out: Vec<PastPack> = fs::read_dir(root.join(RECORDS))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let s = saved(&root, name.to_str()?.strip_suffix(".json")?)?;
            Some(PastPack {
                pack_id: s.pack_id,
                release: s.release,
                saved_at: s.saved_at,
                details: s.details,
                selection: s.selection,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        b.saved_at
            .cmp(&a.saved_at)
            .then_with(|| a.pack_id.cmp(&b.pack_id))
    });
    Ok(out)
}

/// The pack file being written, with the list of what is in it.
struct Writer<'a> {
    total: u64,
    zip: ZipWriter<&'a mut File>,
    files: Vec<Listed>,
    names: HashSet<String>,
}

fn failed(e: impl std::fmt::Display) -> String {
    format!("Could not write the pack: {e}")
}

impl Writer<'_> {
    fn free(&mut self, dir: &str, name: &str, ext: &str) -> String {
        let stem = file_stem(name);
        (1..)
            .map(|n| match n {
                1 => format!("{dir}/{stem}.{ext}"),
                n => format!("{dir}/{}.{ext}", numbered(&stem, n)),
            })
            .find(|path| self.names.insert(path.clone()))
            .expect("unbounded range always yields a free name")
    }

    fn room(&mut self, bytes: u64) -> Result<(), String> {
        self.total += bytes;
        if self.total > MAX_TOTAL || self.files.len() >= MAX_FILES {
            return Err("A pack can hold up to 2 GiB and 5,000 files. Leave something out.".into());
        }
        Ok(())
    }

    /// Copies a film or sound, which must still be the one that was checked.
    fn put_part(&mut self, path: &str, part: &standalone::Part) -> Result<(), String> {
        self.room(part.size)?;
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .last_modified_time(zip::DateTime::default());
        self.zip.start_file(path, options).map_err(failed)?;
        let mut file = File::open(&part.path).map_err(failed)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 256 * 1024];
        loop {
            match file.read(&mut buffer).map_err(failed)? {
                0 => break,
                n => {
                    hash.update(&buffer[..n]);
                    self.zip.write_all(&buffer[..n]).map_err(failed)?;
                }
            }
        }
        if hex(hash.finalize().as_slice()) != part.sha256 {
            return Err(CHANGED.into());
        }
        self.files.push(Listed {
            path: path.to_owned(),
            bytes: part.size,
            sha256: part.sha256.clone(),
        });
        Ok(())
    }

    fn put(&mut self, path: &str, bytes: &[u8]) -> Result<(), String> {
        self.room(bytes.len() as u64)?;
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .last_modified_time(zip::DateTime::default());
        self.zip.start_file(path, options).map_err(failed)?;
        self.zip.write_all(bytes).map_err(failed)?;
        self.files.push(Listed {
            path: path.to_owned(),
            bytes: bytes.len() as u64,
            sha256: sha256(bytes),
        });
        Ok(())
    }
}

/// A file under `assets/` that is really there: no link on the way to it.
fn asset_path(root: &Path, rel: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = rel.split('/').collect();
    let odd = |part: &&str| {
        part.is_empty() || matches!(*part, "." | "..") || part.contains(['\\', ':', '\0'])
    };
    if parts.len() < 3
        || parts[0] != "assets"
        || parts[1].eq_ignore_ascii_case("screen")
        || parts.iter().any(odd)
    {
        return None;
    }
    let mut path = root.to_owned();
    for (n, part) in parts.iter().enumerate() {
        path.push(part);
        if !real(&path, n + 1 < parts.len()) {
            return None;
        }
    }
    Some(path)
}

/// Copies the pictures and PDFs pages ask for, each once.
struct Assets<'a, 'z> {
    root: &'a Path,
    out: Writer<'z>,
    placed: HashMap<String, Result<(String, u64), String>>,
    /// A failure to write, which ends the export.
    error: Option<String>,
}

impl Assets<'_, '_> {
    fn copy(&mut self, group: &str, rel: &str, name: &str) -> Result<(String, u64), String> {
        let key = format!("{group}\n{rel}");
        if let Some(known) = self.placed.get(&key) {
            return known.clone();
        }
        let found = self.prepare(group, rel);
        let result = found.and_then(|(ext, bytes, text)| {
            let path = self.out.free(&format!("assets/{group}"), name, ext);
            let len = bytes.len() as u64;
            let written = self.out.put(&path, &bytes).and_then(|()| match text {
                Some(text) => self.out.put(&sidecar(&path), text.as_bytes()),
                None => Ok(()),
            });
            if let Err(e) = written {
                self.error = Some(e.clone());
                return Err(e);
            }
            Ok((path, len))
        });
        self.placed.insert(key, result.clone());
        result
    }

    fn prepare(
        &self,
        group: &str,
        rel: &str,
    ) -> Result<(&'static str, Vec<u8>, Option<String>), String> {
        let path = asset_path(self.root, rel).ok_or("The file is missing.")?;
        if group == "docs" {
            let bytes = ImportKind::Document
                .read(&path)
                .map_err(|e| e.to_string())?;
            let clean = clean::pdf(&bytes)?;
            let text = asset_path(self.root, &sidecar(rel))
                .and_then(|path| ImportKind::Image.read(&path).ok())
                .and_then(|bytes| String::from_utf8(bytes).ok());
            return Ok(("pdf", clean, text));
        }
        let bytes = ImportKind::Image.read(&path).map_err(|e| e.to_string())?;
        let picture = clean::picture(&bytes)?;
        Ok((picture.ext, picture.bytes, None))
    }
}

/// Follows a scene's references into the pack being written.
struct SceneLinks<'a, 'z> {
    state: &'a AppState,
    source: &'a Source,
    pack_id: &'a str,
    pages: &'a HashMap<String, Option<String>>,
    /// Screen pictures and recordings the GM ticked.
    chosen: &'a HashSet<&'a str>,
    /// Pictures already in the pack, or why one can't be.
    placed: &'a mut HashMap<String, Result<String, String>>,
    played: &'a mut HashMap<String, Result<(String, String), String>>,
    out: &'a mut Writer<'z>,
    notes: BTreeSet<String>,
    error: Option<String>,
}

impl SceneLinks<'_, '_> {
    fn put(&mut self, id: &str) -> Result<String, String> {
        let (name, bytes) = scenes::picture(&self.source.root, id)?;
        let picture = clean::picture(&bytes)?;
        super::scenes::decode(&picture.bytes)?;
        let record = scenes::Picture {
            id: pack_id_for(self.pack_id, id),
            name: self.text(&name),
            extension: picture.ext.into(),
        };
        let write = |out: &mut Writer<'_>| {
            let file = format!("assets/screen/{}.{}", record.id, record.extension);
            out.put(&file, &picture.bytes)?;
            let text = record.text()?;
            out.put(&format!("screen-media/{}.md", record.id), text.as_bytes())
        };
        if let Err(e) = write(self.out) {
            self.error = Some(e);
        }
        Ok(record.id)
    }

    fn put_recording(&mut self, track: &Track) -> Result<(String, String), String> {
        let (clip, cut) = (&track.clip_id, &track.cut_id);
        let found = standalone::recording(self.state, &self.source.root, clip, cut)?;
        let poster = found
            .poster
            .map(|bytes| clean::picture(&bytes))
            .transpose()?;
        let record = scenes::Recording {
            id: pack_id_for(self.pack_id, &format!("clip {clip} {cut}")),
            cut: pack_id_for(self.pack_id, &format!("copy {clip} {cut}")),
            // The clip's own name is often that of a file, and another scene
            // may call it something this pack leaves out.
            name: self.text(&track.name),
            duration_ms: found.duration_ms,
            video: found.video.is_some(),
            audio: found.audio.is_some(),
        };
        let write = |out: &mut Writer<'_>| {
            let file = format!("assets/screen/{}", record.id);
            if let Some(part) = &found.video {
                out.put_part(&format!("{file}.mp4"), part)?;
            }
            if let Some(part) = &found.audio {
                out.put_part(&format!("{file}.m4a"), part)?;
            }
            if let Some(poster) = &poster {
                out.put(&format!("{file}.jpg"), &poster.bytes)?;
            }
            let text = record.text()?;
            out.put(&format!("screen-media/{}.md", record.id), text.as_bytes())
        };
        if let Err(e) = write(self.out) {
            self.error = Some(e);
        }
        Ok((record.id, record.cut))
    }
}

impl Links for SceneLinks<'_, '_> {
    fn page(&mut self, id: &str) -> Option<String> {
        self.pages.get(&id.to_ascii_lowercase()).cloned().flatten()
    }

    fn picture(&mut self, id: &str) -> Option<String> {
        if !self.chosen.contains(id) {
            return None;
        }
        if !self.placed.contains_key(id) {
            let result = self.put(id);
            self.placed.insert(id.to_owned(), result);
        }
        match &self.placed[id] {
            Ok(id) => Some(id.clone()),
            Err(reason) => {
                self.notes.insert(format!("Left out a picture: {reason}"));
                None
            }
        }
    }

    fn track(&mut self, track: &Track) -> Option<(String, String)> {
        let (clip, cut) = (&track.clip_id, &track.cut_id);
        if standalone::built_in(clip, cut) {
            return Some((clip.clone(), cut.clone()));
        }
        let known = self.source.recordings.get(cut);
        if !self.chosen.contains(&**cut) || known.is_none_or(|r| r.clip != *clip) {
            return None;
        }
        if !self.played.contains_key(cut) {
            let result = self.put_recording(track);
            self.played.insert(cut.clone(), result);
        }
        match &self.played[cut] {
            Ok(ids) => Some(ids.clone()),
            Err(reason) => {
                self.notes.insert(format!("Left out a recording: {reason}"));
                None
            }
        }
    }

    fn text(&mut self, text: &str) -> String {
        // Scenes show pictures as layers. Their words can't bring files.
        let mut files = |_: &str, _: &str| None;
        let mut to = Rewrite::new(self.pages, &mut files, false);
        let text = to.text(text);
        self.notes.append(&mut to.notes);
        text
    }
}

struct Plan<'a> {
    details: &'a Details,
    selection: &'a Selection,
    pack_id: &'a str,
    release: u32,
    created_at: &'a str,
}

type Changes = BTreeMap<String, Vec<String>>;

/// Writes a whole pack. The same campaign and plan always give the same
/// bytes.
fn build(
    state: &AppState,
    source: &Source,
    plan: &Plan<'_>,
    file: &mut File,
    report: &mut Report<'_>,
) -> Result<Changes, String> {
    let chosen = source.contents(plan.selection);
    let included: Vec<&Row> = chosen.iter().filter(|row| row.included).collect();
    let (layouts, included): (Vec<&Row>, Vec<&Row>) =
        included.into_iter().partition(|row| row.kind == "scene");
    let (pictures, included): (Vec<&Row>, Vec<&Row>) = included
        .into_iter()
        .partition(|row| matches!(&*row.kind, "picture" | "recording"));
    if included.is_empty() && layouts.is_empty() {
        return Err("Choose at least one page or scene for the pack.".into());
    }
    // Every other page is known to be left out.
    let mut targets: HashMap<String, Option<String>> =
        source.pages.keys().map(|id| (id.clone(), None)).collect();
    for row in &included {
        targets.insert(row.id.clone(), Some(pack_id_for(plan.pack_id, &row.id)));
    }
    let mut assets = Assets {
        root: &source.root,
        out: Writer {
            total: 0,
            zip: ZipWriter::new(file),
            files: Vec::new(),
            names: HashSet::new(),
        },
        placed: HashMap::new(),
        error: None,
    };
    let mut changes = Changes::new();
    for (done, row) in included.iter().enumerate() {
        report(Progress {
            phase: Phase::Copying,
            done,
            total: included.len(),
        })?;
        let summary = &source.pages[&row.id];
        let page = state
            .read_element(&summary.meta.id)
            .map_err(|e| format!("{}: {e}", row.name))?;
        // The file may have changed since the campaign was indexed.
        let now = ElementSummary {
            meta: page.meta.clone(),
            links: page.links.clone(),
        };
        if page.meta.kind != row.kind
            || refused(&now).is_some()
            || player_character(&page.meta.kind, &page.meta.extra) != row.player_character
        {
            return Err(CHANGED.into());
        }
        let (path, notes) = write_page(source, plan, &page, &targets, &mut assets)?;
        if !notes.is_empty() {
            changes.insert(path, notes);
        }
    }
    let chosen: HashSet<&str> = pictures.iter().map(|row| &*row.id).collect();
    let (mut placed, mut played) = (HashMap::new(), HashMap::new());
    let ticked = |s: &&scenes::Saved| layouts.iter().any(|row| row.id == s.scene.id);
    for (n, saved) in source.scenes.iter().filter(ticked).enumerate() {
        report(Progress {
            phase: Phase::Writing,
            done: n,
            total: layouts.len(),
        })?;
        let mut links = SceneLinks {
            state,
            source,
            pack_id: plan.pack_id,
            pages: &targets,
            chosen: &chosen,
            placed: &mut placed,
            played: &mut played,
            out: &mut assets.out,
            notes: BTreeSet::new(),
            error: None,
        };
        let (path, notes) = write_scene(plan, saved, n, &mut links)?;
        if !notes.is_empty() {
            changes.insert(path, notes);
        }
    }
    let Writer {
        mut zip, mut files, ..
    } = assets.out;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let details = plan.details;
    let manifest = Manifest {
        format: FORMAT.into(),
        version: VERSION,
        pack_id: plan.pack_id.into(),
        release: plan.release,
        title: details.title.trim().into(),
        author: details.author.trim().into(),
        terms: details.terms.trim().into(),
        description: details.description.trim().into(),
        content_notes: details
            .content_notes
            .iter()
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty())
            .collect(),
        rules: source.rules.clone(),
        scene_version: super::scenes::LATEST_SCENE_VERSION,
        created_at: plan.created_at.into(),
        root: included
            .first()
            .map(|row| pack_id_for(plan.pack_id, &row.id)),
        files,
    };
    manifest.check()?;
    let bytes = serde_json::to_vec_pretty(&manifest).map_err(failed)?;
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::default());
    zip.start_file(MANIFEST, options).map_err(failed)?;
    zip.write_all(&bytes).map_err(failed)?;
    zip.finish().map_err(failed)?;
    Ok(changes)
}

fn write_scene(
    plan: &Plan<'_>,
    saved: &scenes::Saved,
    order: usize,
    links: &mut SceneLinks<'_, '_>,
) -> Result<(String, Vec<String>), String> {
    let mut scene: Scene = saved.scene.clone();
    let lost = scenes::rewrite(&mut scene, links);
    if let Some(e) = links.error.take() {
        return Err(e);
    }
    if !plan.selection.keep_progress {
        scenes::reset(&mut scene);
    }
    scene.id = pack_id_for(plan.pack_id, &scene.id);
    scene.order = order as f64;
    let mut notes = std::mem::take(&mut links.notes);
    notes.extend(lost.notes());
    for field in &saved.unknown {
        notes.insert(format!("Left out private or unknown data: {field}."));
    }
    let text = scenes::text(&scene).map_err(|e| format!("{}: {e}", saved.scene.name))?;
    let path = links.out.free("scenes", &scene.name, "md");
    links.out.put(&path, text.as_bytes())?;
    Ok((path, notes.into_iter().collect()))
}

fn write_page(
    source: &Source,
    plan: &Plan<'_>,
    page: &super::Element,
    targets: &HashMap<String, Option<String>>,
    assets: &mut Assets<'_, '_>,
) -> Result<(String, Vec<String>), String> {
    let kind = fields::kind(&page.meta.kind).ok_or(CHANGED)?;
    let name = page.meta.name.trim().to_owned();
    let mut extra = page.meta.extra.clone();
    let mut notes = prepare(source, &mut extra, kind.id, targets);
    let mut file_size = None;
    let mut refused = Vec::new();
    let mut files = |group: &str, rel: &str| {
        let group = match (kind.id, group) {
            ("map", "maps") => "maps",
            ("document", "docs") => "docs",
            // A PDF belongs to its Document, not to text that links to it.
            (_, "docs" | "screen") => return None,
            _ => "images",
        };
        match assets.copy(group, rel, &name) {
            Ok((path, len)) => {
                file_size = (group == "docs").then_some(len);
                Some(path)
            }
            Err(reason) => {
                refused.push(format!("Left out a file: {reason}"));
                None
            }
        }
    };
    let mut to = Rewrite::new(targets, &mut files, false);
    let mut clean_extra = to.extra(kind, &extra);
    let body = to.text(&page.body);
    let clean_name = to.text(&name);
    let tags = page.meta.tags.iter().map(|tag| to.text(tag)).collect();
    notes.extend(std::mem::take(&mut to.notes));
    drop(to);
    notes.extend(refused);
    if let Some(e) = assets.error.take() {
        return Err(e);
    }
    if !plan.selection.keep_progress {
        fields::reset(kind.id, &mut clean_extra);
    }
    if kind.id == "document" {
        // The file's old name can say where it came from.
        clean_extra.remove("fileName");
        clean_extra.remove("fileBytes");
        if let Some(bytes) = file_size {
            clean_extra.insert("fileName".into(), clean_name.clone().into());
            clean_extra.insert("fileBytes".into(), bytes.into());
            notes.insert("Holds a whole PDF. Check that you may share it.".into());
        }
    }
    let cites = page.links.iter().any(|id| {
        source
            .pages
            .get(id)
            .is_some_and(|p| p.meta.kind == "document")
    });
    if cites {
        notes.insert("Cites an imported book. Check that you may share its text.".into());
    }
    let meta = ElementMeta {
        id: targets
            .get(&page.meta.id.to_ascii_lowercase())
            .cloned()
            .flatten()
            .ok_or(CHANGED)?,
        kind: kind.id.into(),
        name: clean_name,
        tags,
        created_at: plan.created_at.into(),
        updated_at: plan.created_at.into(),
        player_updated_at: None,
        path: String::new(),
        extra: clean_extra,
    };
    let text = elements::exact_document(&meta, &body).map_err(|e| e.to_string())?;
    if text.len() as u64 > MAX_TEXT {
        return Err(format!(
            "{name} is longer than the 1 MiB a pack page can have."
        ));
    }
    let path = assets
        .out
        .free(&format!("elements/{}", kind.id), &meta.name, "md");
    assets.out.put(&path, text.as_bytes())?;
    Ok((path, notes.into_iter().collect()))
}

/// Takes out rows that would say too much, before the fields are filtered.
fn prepare(
    source: &Source,
    extra: &mut Extra,
    kind: &str,
    targets: &HashMap<String, Option<String>>,
) -> BTreeSet<String> {
    let mut notes = BTreeSet::new();
    match kind {
        "map" => {
            if extra.contains_key("fog") {
                notes.insert(
                    "Holds the whole map picture, including what players have not uncovered."
                        .into(),
                );
            }
            if let Some(all) = extra.get_mut("drawings").and_then(Value::as_array_mut) {
                let before = all.len();
                all.retain(|d| d.get("hidden").is_none_or(|h| *h == json!(false)));
                if all.len() < before {
                    notes.insert("Left out drawings that are hidden from players.".into());
                }
            }
        }
        "encounter" => {
            let party = |row: &Value| {
                let id = row.get("element").and_then(Value::as_str).unwrap_or("");
                let id = id.trim().to_ascii_lowercase();
                targets.get(&id).is_some_and(Option::is_none)
                    && source
                        .pages
                        .get(&id)
                        .is_some_and(|p| player_character(&p.meta.kind, &p.meta.extra))
            };
            if let Some(all) = extra.get_mut("combatants").and_then(Value::as_array_mut) {
                let before = all.len();
                all.retain(|row| !party(row));
                if all.len() < before {
                    notes.insert("Left out the player characters in this fight.".into());
                    extra.insert("turn".into(), 0.into());
                }
            }
            for row in rows(extra, "combatants") {
                // Its limits on who may see it can't travel. Hide it instead.
                if row.contains_key("audience") || row.get("shared") == Some(&json!(false)) {
                    row.insert("hidden".into(), true.into());
                }
            }
        }
        _ => {}
    }
    notes
}

fn file_digest(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    let mut file = File::open(path)?;
    let mut buffer = vec![0; 256 * 1024];
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(hex(hash.finalize().as_slice())),
            n => hash.update(&buffer[..n]),
        }
    }
}

/// Builds the pack where nobody sees it yet, and reads it back.
pub fn review(
    state: &AppState,
    selection: Selection,
    details: Details,
    pack_id: Option<&str>,
    report: &mut Report<'_>,
) -> Result<(Export, ExportReview), String> {
    let source = source(state)?;
    let (pack_id, release) = match pack_id {
        None => (new_id(), 1),
        Some(id) => {
            let last = saved(&source.root, id).ok_or("That pack is no longer in the campaign.")?;
            (last.pack_id, last.release + 1)
        }
    };
    let created_at = now_rfc3339();
    let plan = Plan {
        details: &details,
        selection: &selection,
        pack_id: &pack_id,
        release,
        created_at: &created_at,
    };
    let mut temp = NamedTempFile::new().map_err(failed)?;
    let changes = build(state, &source, &plan, temp.as_file_mut(), report)?;
    let path = temp.into_temp_path();
    let sha256 = file_digest(&path).map_err(failed)?;
    let pack = Pack::open(&path, report)?;
    let view = pack.view();
    let mut names = Vec::new();
    for page in &view.pages {
        let text = pack.file(&page.path)?;
        if mentions(&String::from_utf8_lossy(&text), &source.people) {
            names.push(page.path.clone());
        }
    }
    for file in &view.files {
        if let Some(name) = &file.name
            && mentions(name, &source.people)
        {
            names.push(file.path.clone());
        }
    }
    let cover = serde_json::to_string(&details).map_err(failed)?;
    if mentions(&cover, &source.people) {
        names.push(MANIFEST.into());
    }
    let review = ExportReview {
        file_name: format!("{}.adventure.zip", file_stem(&details.title)),
        view,
        changes,
        names,
    };
    Ok((
        Export {
            campaign_id: source.campaign_id,
            selection,
            details,
            pack_id,
            release,
            created_at,
            sha256,
            pack,
            _file: path,
        },
        review,
    ))
}

/// Whether the text has one of these names as a whole word.
fn mentions(text: &str, people: &[String]) -> bool {
    let text = text.to_lowercase();
    people.iter().any(|name| {
        text.match_indices(name.as_str()).any(|(at, _)| {
            let before = text[..at].chars().next_back();
            let after = text[at + name.len()..].chars().next();
            !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
        })
    })
}

/// Publishes a reviewed pack. `rights` is the GM's statement that they may
/// share what is in it, given again for every export.
pub fn save(
    state: &AppState,
    export: &Export,
    destination: &Path,
    rights: bool,
    report: &mut Report<'_>,
) -> Result<(), String> {
    if !rights {
        return Err("Confirm that you have the right to share what is in this pack.".into());
    }
    let source = source(state)?;
    if source.campaign_id != export.campaign_id {
        return Err("Another campaign is open. Nothing was saved.".into());
    }
    let parent = destination
        .parent()
        .and_then(|p| p.canonicalize().ok())
        .ok_or("Choose a folder.")?;
    let root = source.root.canonicalize().map_err(failed)?;
    if parent.starts_with(&root) {
        return Err("Choose a folder outside the campaign.".into());
    }
    let zip = destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if !zip || destination.symlink_metadata().is_ok() {
        return Err("Choose a new .zip filename.".into());
    }
    let mut temp = NamedTempFile::new_in(parent).map_err(failed)?;
    let plan = Plan {
        details: &export.details,
        selection: &export.selection,
        pack_id: &export.pack_id,
        release: export.release,
        created_at: &export.created_at,
    };
    build(state, &source, &plan, temp.as_file_mut(), report)?;
    temp.as_file().sync_all().map_err(failed)?;
    if file_digest(temp.path()).map_err(failed)? != export.sha256 {
        return Err(CHANGED.into());
    }
    report(Progress {
        phase: Phase::Saving,
        done: 0,
        total: 0,
    })?;
    remember(&source.root, export)?;
    temp.persist_noclobber(destination)
        .map_err(|e| failed(e.error))?;
    Ok(())
}

/// Keeps the pack's ID and release, so its next export is an update.
fn remember(root: &Path, export: &Export) -> Result<(), String> {
    let dir = root.join(RECORDS);
    fs::create_dir_all(&dir).map_err(failed)?;
    if !real(&dir, true) {
        return Err(
            "The campaign's adventure-packs folder is a link. Replace it with a folder.".into(),
        );
    }
    let last = saved(root, &export.pack_id).map_or(0, |s| s.release);
    if last >= export.release {
        return Err(CHANGED.into());
    }
    let bytes = serde_json::to_vec_pretty(&Saved {
        version: 1,
        pack_id: export.pack_id.clone(),
        release: export.release,
        saved_at: now_rfc3339(),
        details: export.details.clone(),
        selection: export.selection.clone(),
    })
    .map_err(failed)?;
    let mut temp = NamedTempFile::new_in(&dir).map_err(failed)?;
    temp.write_all(&bytes).map_err(failed)?;
    temp.persist(dir.join(format!("{}.json", export.pack_id)))
        .map_err(|e| failed(e.error))?;
    Ok(())
}
