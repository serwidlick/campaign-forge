//! Reads an Obsidian vault, or any folder of Markdown, for the import
//! pipeline. The folder is only ever opened for reading, and everything in
//! it is treated as untrusted: links are never followed out of it, sizes
//! are bounded, and nothing it says reaches a page's frontmatter except its
//! tags. Messages name files by their path within the vault only.

pub(super) mod convert;
#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use walkdir::WalkDir;

use super::record::{self, Asset, ChangedLink, Item, Record, Skipped, Unconverted};
use super::{Batch, CHANGED, ImportReport, Names, Phase, Progress, Report, check_space, sha256};
use crate::storage::model::{Extra, new_id, now_rfc3339};
use crate::storage::{AppState, ElementMeta, assets, frontmatter};
use crate::table::share;

const SOURCE_KIND: &str = "markdown-folder";
const MAX_NOTES: usize = 20_000;
/// Every file and folder looked at, so a whole drive is refused early.
const MAX_ENTRIES: usize = 200_000;
const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;
/// Longer properties are kept in the record but not read for tags.
const MAX_YAML_BYTES: usize = 64 * 1024;
/// Characters of each side of a preview.
const PREVIEW_CHARS: usize = 100_000;

/// Kinds a note can become. A map, document or encounter needs more than a
/// body.
const KINDS: [&str; 12] = [
    "arc",
    "session",
    "journal",
    "note",
    "character",
    "faction",
    "creature",
    "location",
    "item",
    "quest",
    "event",
    "lore",
];
const FALLBACK: &str = "note";

/// A built-in kind for a folder, tag or property such as `01 NPCs`.
fn kind_for(word: &str) -> Option<&'static str> {
    let word = word
        .trim_start_matches(|c: char| !c.is_alphabetic())
        .trim_end()
        .to_lowercase();
    Some(match word.as_str() {
        "arc" | "arcs" | "storyline" | "storylines" => "arc",
        "session" | "sessions" | "session notes" | "recap" | "recaps" => "session",
        "journal" | "journals" | "journal entry" | "journal entries" | "diary" => "journal",
        "note" | "notes" => "note",
        "character" | "characters" | "npc" | "npcs" | "pc" | "pcs" | "people" | "person"
        | "cast" => "character",
        "faction" | "factions" | "organisation" | "organisations" | "organization"
        | "organizations" | "guild" | "guilds" => "faction",
        "creature" | "creatures" | "monster" | "monsters" | "beast" | "beasts" | "bestiary" => {
            "creature"
        }
        "location" | "locations" | "place" | "places" | "city" | "cities" | "town" | "towns"
        | "region" | "regions" | "settlement" | "settlements" => "location",
        "item" | "items" | "magic items" | "treasure" | "loot" | "equipment" | "artifact"
        | "artifacts" | "artefact" | "artefacts" => "item",
        "quest" | "quests" | "mission" | "missions" => "quest",
        "event" | "events" => "event",
        "lore" | "history" | "religion" | "myth" | "myths" | "deity" | "deities" | "gods" => "lore",
        _ => return None,
    })
}

fn without_note_extension(name: &str) -> &str {
    for ext in [".md", ".markdown"] {
        if let Some(cut) = name.len().checked_sub(ext.len())
            && cut > 0
            && name.is_char_boundary(cut)
            && name[cut..].eq_ignore_ascii_case(ext)
        {
            return &name[..cut];
        }
    }
    name
}

/// Names compare without case and in one Unicode form: a vault copied from a
/// Mac can store accents separately from their letters.
fn fold(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

enum FileKind {
    Picture(&'static str),
    Pdf,
    Other,
}

fn file_kind(name: &str) -> FileKind {
    let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext);
    match ext.to_ascii_lowercase().as_str() {
        "png" => FileKind::Picture("png"),
        "jpg" | "jpeg" => FileKind::Picture("jpg"),
        "webp" => FileKind::Picture("webp"),
        "gif" => FileKind::Picture("gif"),
        "pdf" => FileKind::Pdf,
        _ => FileKind::Other,
    }
}

struct Entry {
    /// Path within the vault, forward slashes.
    key: String,
    /// The folder part of `key`; empty at the root.
    folder: String,
    /// File name, without the extension for a note.
    name: String,
    size: u64,
    modified: Option<SystemTime>,
    content: Content,
}

enum Content {
    Note(Box<Note>),
    File(FileKind),
}

impl Entry {
    fn note(&self) -> Option<&Note> {
        match &self.content {
            Content::Note(note) => Some(note),
            Content::File(_) => None,
        }
    }

    fn is_pdf(&self) -> bool {
        matches!(self.content, Content::File(FileKind::Pdf))
    }
}

struct Note {
    sha256: String,
    links: Vec<Link>,
    tags: Vec<String>,
    aliases: Vec<String>,
    kind: &'static str,
    /// Why that kind was suggested, or `None` for the fallback.
    reason: Option<String>,
    warnings: Vec<String>,
}

/// One distinct link in a note.
struct Link {
    raw: String,
    target: String,
}

/// A scanned vault. The text stays on disk and is read again, and checked
/// against its digest, whenever it is needed.
pub struct Vault {
    root: PathBuf,
    name: String,
    entries: Vec<Entry>,
    keys: HashMap<String, usize>,
    paths: HashMap<String, Vec<usize>>,
    names: HashMap<String, Vec<usize>>,
    aliases: HashMap<String, Vec<usize>>,
    skipped: Vec<Skipped>,
}

enum Found {
    One(usize),
    Several(Vec<usize>),
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum ReadError {
    TooLarge,
    Unreadable,
}

fn skipped(key: impl Into<String>, reason: &str) -> Skipped {
    Skipped {
        key: key.into(),
        reason: reason.into(),
    }
}

/// Reads one file inside `root`, refusing anything a link leads out to.
fn read_file(root: &Path, key: &str, limit: u64) -> Result<Vec<u8>, ReadError> {
    let path = root.join(key);
    let inside = super::real(&path, false)
        && path
            .canonicalize()
            .is_ok_and(|resolved| resolved.starts_with(root));
    if !inside {
        return Err(ReadError::Unreadable);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| ReadError::Unreadable)?;
    if bytes.len() as u64 > limit {
        return Err(ReadError::TooLarge);
    }
    Ok(bytes)
}

/// Splits a note into its properties, as written, and its body.
fn split(text: &str) -> (&str, &str) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    frontmatter::split(text).unwrap_or(("", text))
}

#[derive(Default)]
struct Properties {
    tags: Vec<String>,
    aliases: Vec<String>,
    kinds: Vec<(String, String)>,
    readable: bool,
}

fn properties(yaml: &str) -> Properties {
    use serde_yaml_ng::Value;
    let mut out = Properties {
        readable: yaml.trim().is_empty(),
        ..Default::default()
    };
    if yaml.len() > MAX_YAML_BYTES {
        return out;
    }
    let Ok(Value::Mapping(map)) = serde_yaml_ng::from_str::<Value>(yaml) else {
        return out;
    };
    out.readable = true;
    let scalar = |value: &Value| match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    };
    let list = |value: &Value, split: &[char]| match value {
        Value::Sequence(items) => items.iter().filter_map(scalar).collect(),
        Value::String(s) => s.split(split).map(str::to_owned).collect::<Vec<_>>(),
        other => scalar(other).into_iter().collect(),
    };
    for (key, value) in &map {
        let Some(key) = key.as_str() else { continue };
        match key.to_lowercase().as_str() {
            "tags" | "tag" => out.tags.extend(
                list(value, &[',', ' ', '\n'])
                    .iter()
                    .filter_map(|t| convert::clean_tag(t)),
            ),
            "aliases" | "alias" => out.aliases.extend(
                list(value, &[','])
                    .into_iter()
                    .map(|a| a.trim().to_owned())
                    .filter(|a| !a.is_empty()),
            ),
            name @ ("type" | "kind") => {
                out.kinds
                    .extend(scalar(value).map(|v| (name.to_owned(), v)));
            }
            _ => {}
        }
    }
    out
}

fn suggest(folder: &str, properties: &Properties, tags: &[String]) -> (&'static str, String) {
    for (name, value) in &properties.kinds {
        if let Some(kind) = kind_for(value) {
            return (kind, format!("{name} property"));
        }
    }
    for part in folder.rsplit('/') {
        if let Some(kind) = kind_for(part) {
            return (kind, format!("folder {part}"));
        }
    }
    for tag in tags {
        if let Some(kind) = tag.split('/').find_map(kind_for) {
            return (kind, format!("tag {tag}"));
        }
    }
    (FALLBACK, String::new())
}

/// Tags whose own name says players should not read them.
fn telling_tag(tag: &str) -> bool {
    tag.to_lowercase().split(['/', '-', '_', ' ']).any(|part| {
        matches!(
            part,
            "gm" | "dm" | "secret" | "secrets" | "hidden" | "private" | "spoiler" | "spoilers"
        )
    })
}

fn read_note(folder: &str, bytes: &[u8]) -> Option<Note> {
    let text = std::str::from_utf8(bytes).ok()?;
    let (yaml, body) = split(text);
    let properties = properties(yaml);
    let scan = convert::scan(body);
    let mut tags = Vec::new();
    convert::add_tags(&mut tags, properties.tags.iter().cloned());
    convert::add_tags(&mut tags, scan.tags.iter().cloned());
    let (kind, reason) = suggest(folder, &properties, &tags);

    let mut warnings = Vec::new();
    let section = share::player_body(body).1;
    if section {
        warnings.push(
            "Has a Players know heading. Sharing the page would send that section to players."
                .into(),
        );
    } else if scan.comments {
        warnings.push(
            "Contains hidden comments. Sharing the page would send them to players unless you add a Players know section."
                .into(),
        );
    }
    let telling: Vec<_> = tags.iter().filter(|t| telling_tag(t)).cloned().collect();
    if !telling.is_empty() {
        warnings.push(format!(
            "Players would see the tags on a shared page, including {}.",
            telling.join(", ")
        ));
    }
    if !properties.readable {
        warnings.push(
            "Its properties could not be read. They are kept as written, without their tags."
                .into(),
        );
    }
    if !scan.reference_links.is_empty() {
        warnings
            .push("Uses reference-style links to other files. Those links stay as written.".into());
    }
    let mut seen = HashSet::new();
    let links = scan
        .references
        .iter()
        .filter(|r| seen.insert(r.raw(body)))
        .map(|r| Link {
            raw: r.raw(body).to_owned(),
            target: r.target.clone(),
        })
        .collect();
    Some(Note {
        sha256: sha256(bytes),
        links,
        tags,
        aliases: properties.aliases,
        kind,
        reason: (!reason.is_empty()).then_some(reason),
        warnings,
    })
}

/// Joins a link's path to a folder. `None` when it leaves the vault.
fn join(folder: &str, target: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

impl Vault {
    /// Walks `folder` and reads every note in it.
    pub fn open(folder: &Path, campaign: &Path, report: &mut Report<'_>) -> Result<Self, String> {
        let unreadable = |_| "Could not open that folder.".to_owned();
        let root = folder.canonicalize().map_err(unreadable)?;
        let campaign = campaign.canonicalize().map_err(unreadable)?;
        if root.starts_with(&campaign) || campaign.starts_with(&root) {
            return Err(
                "Choose a folder outside this campaign that does not contain it either.".into(),
            );
        }
        let name = root
            .file_name()
            .map_or_else(|| "Vault".into(), |n| n.to_string_lossy().into_owned());
        let mut vault = Self {
            root,
            name,
            entries: Vec::new(),
            keys: HashMap::new(),
            paths: HashMap::new(),
            names: HashMap::new(),
            aliases: HashMap::new(),
            skipped: Vec::new(),
        };
        let notes = vault.walk(report)?;
        let total = notes.len();
        for (done, (key, size, modified)) in notes.into_iter().enumerate() {
            report(Progress {
                phase: Phase::Scanning,
                done,
                total,
            })?;
            let folder = key.rsplit_once('/').map_or("", |(folder, _)| folder);
            let note = match read_file(&vault.root, &key, MAX_NOTE_BYTES) {
                Ok(bytes) => read_note(folder, &bytes).ok_or("Not UTF-8 text."),
                Err(ReadError::TooLarge) => Err("Larger than 8 MB."),
                Err(ReadError::Unreadable) => Err("Could not be read."),
            };
            match note {
                Ok(note) => vault.add(key, size, modified, Content::Note(Box::new(note))),
                Err(reason) => vault.skipped.push(skipped(key, reason)),
            }
        }
        if !vault.entries.iter().any(|e| e.note().is_some()) {
            return Err("That folder has no Markdown notes to import.".into());
        }
        vault.index();
        Ok(vault)
    }

    /// Lists the notes and adds every other file.
    #[allow(clippy::type_complexity)]
    fn walk(
        &mut self,
        report: &mut Report<'_>,
    ) -> Result<Vec<(String, u64, Option<SystemTime>)>, String> {
        let mut notes = Vec::new();
        let mut seen = 0usize;
        let root = self.root.clone();
        let hidden = |name: &std::ffi::OsStr| name.to_string_lossy().starts_with('.');
        let walk = WalkDir::new(&root)
            .min_depth(1)
            .follow_links(false)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| !hidden(e.file_name()));
        for entry in walk {
            seen += 1;
            if seen > MAX_ENTRIES {
                return Err("That folder holds too many files. Choose the vault itself.".into());
            }
            if seen.is_multiple_of(200) {
                report(Progress {
                    phase: Phase::Scanning,
                    done: 0,
                    total: 0,
                })?;
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    let key = e.path().map(|p| self.key(p).0).unwrap_or_default();
                    self.skipped.push(skipped(key, "Could not be read."));
                    continue;
                }
            };
            let (key, exact) = self.key(entry.path());
            if entry.file_type().is_symlink() {
                self.skipped.push(skipped(
                    key,
                    "A link to somewhere else. Links are not followed.",
                ));
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }
            if !exact {
                self.skipped
                    .push(skipped(key, "Its name cannot be read as text."));
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                self.skipped.push(skipped(key, "Could not be read."));
                continue;
            };
            let name = entry.file_name().to_string_lossy();
            if without_note_extension(&name) != name {
                if notes.len() == MAX_NOTES {
                    return Err(format!(
                        "That folder has more than {MAX_NOTES} notes. Import it in parts."
                    ));
                }
                notes.push((key, meta.len(), meta.modified().ok()));
                continue;
            }
            let kind = file_kind(&name);
            if matches!(kind, FileKind::Other) {
                self.skipped.push(skipped(
                    key.clone(),
                    "This type of file stays in the vault.",
                ));
            }
            self.add(key, meta.len(), meta.modified().ok(), Content::File(kind));
        }
        Ok(notes)
    }

    /// A path within the vault, and whether it is exactly the file's name.
    fn key(&self, path: &Path) -> (String, bool) {
        let relative = path.strip_prefix(&self.root).unwrap_or(Path::new(""));
        let mut exact = true;
        let parts: Vec<_> = relative
            .components()
            .filter_map(|c| match c {
                Component::Normal(part) => {
                    // A backslash in a name would read as a separator later.
                    exact &= part.to_str().is_some_and(|p| !p.contains('\\'));
                    Some(part.to_string_lossy())
                }
                _ => None,
            })
            .collect();
        (parts.join("/"), exact)
    }

    fn add(&mut self, key: String, size: u64, modified: Option<SystemTime>, content: Content) {
        let (folder, file) = key.rsplit_once('/').unwrap_or(("", &key));
        let name = match content {
            Content::Note(_) => without_note_extension(file),
            Content::File(_) => file,
        };
        self.entries.push(Entry {
            folder: folder.to_owned(),
            name: name.to_owned(),
            size,
            modified,
            content,
            key,
        });
    }

    fn index(&mut self) {
        self.entries.sort_by(|a, b| {
            (a.folder.to_lowercase(), a.name.to_lowercase(), &a.key).cmp(&(
                b.folder.to_lowercase(),
                b.name.to_lowercase(),
                &b.key,
            ))
        });
        for (n, entry) in self.entries.iter().enumerate() {
            self.keys.insert(entry.key.clone(), n);
            let path = without_note_extension(&entry.key);
            self.paths.entry(fold(path)).or_default().push(n);
            self.names.entry(fold(&entry.name)).or_default().push(n);
            for alias in entry.note().map(|n| n.aliases.as_slice()).unwrap_or(&[]) {
                let owners = self.aliases.entry(fold(alias)).or_default();
                if !owners.contains(&n) {
                    owners.push(n);
                }
            }
        }
    }

    /// Narrows several matches: notes before files, then exact spelling.
    fn pick(&self, matches: &[usize], exact: impl Fn(&Entry) -> bool) -> Found {
        let notes: Vec<usize> = matches
            .iter()
            .copied()
            .filter(|n| self.entries[*n].note().is_some())
            .collect();
        let matches = if notes.is_empty() {
            matches.to_vec()
        } else {
            notes
        };
        match matches[..] {
            [] => Found::Missing,
            [one] => Found::One(one),
            _ => {
                let same: Vec<usize> = matches
                    .iter()
                    .copied()
                    .filter(|n| exact(&self.entries[*n]))
                    .collect();
                match same[..] {
                    [one] => Found::One(one),
                    _ => Found::Several(matches),
                }
            }
        }
    }

    /// Finds what a link names: the path from the vault root, then from the
    /// note's own folder, then a file name, then an alias. Only files found
    /// by the scan can match, so a link can never reach outside the vault.
    fn resolve(&self, target: &str, folder: &str) -> Found {
        let target = without_note_extension(target.trim());
        let relative = target.starts_with("./") || target.starts_with("../");
        let bases: &[&str] = if relative { &[folder] } else { &["", folder] };
        for base in bases {
            let Some(path) = join(base, target).filter(|p| !p.is_empty()) else {
                continue;
            };
            if let Some(matches) = self.paths.get(&fold(&path)) {
                return self.pick(matches, |e| without_note_extension(&e.key) == path);
            }
        }
        if relative {
            return Found::Missing;
        }
        let Some(path) = join("", target).filter(|p| !p.is_empty()) else {
            return Found::Missing;
        };
        let (within, name) = path.rsplit_once('/').unwrap_or(("", &path));
        let within = fold(within);
        let matches: Vec<usize> = self
            .names
            .get(&fold(name))
            .into_iter()
            .flatten()
            .copied()
            .filter(|n| {
                let folder = fold(&self.entries[*n].folder);
                within.is_empty()
                    || folder == within
                    || folder
                        .strip_suffix(&within)
                        .is_some_and(|rest| rest.ends_with('/'))
            })
            .collect();
        if !matches.is_empty() {
            return self.pick(&matches, |e| e.name == name);
        }
        match self.aliases.get(&fold(target)) {
            Some(owners) => self.pick(owners, |_| false),
            None => Found::Missing,
        }
    }

    /// The match sharing the most folders with the note, if one stands out.
    fn nearest(&self, matches: &[usize], folder: &str) -> Option<usize> {
        let from: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
        let distance = |n: &usize| {
            let to: Vec<&str> = self.entries[*n]
                .folder
                .split('/')
                .filter(|p| !p.is_empty())
                .collect();
            let shared = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
            from.len() + to.len() - 2 * shared
        };
        let best = matches.iter().map(distance).min()?;
        let mut nearest = matches.iter().filter(|n| distance(n) == best);
        let first = nearest.next().copied();
        nearest.next().is_none().then_some(first).flatten()
    }

    /// Reads a note again, refusing one edited since the scan.
    fn text(&self, n: usize) -> Result<String, String> {
        let entry = &self.entries[n];
        read_file(&self.root, &entry.key, MAX_NOTE_BYTES)
            .ok()
            .filter(|bytes| {
                entry
                    .note()
                    .is_some_and(|note| note.sha256 == sha256(bytes))
            })
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .ok_or_else(|| self.moved_on(n))
    }

    fn moved_on(&self, n: usize) -> String {
        format!(
            "{} changed after it was scanned. Nothing was imported. Choose the folder again.",
            self.entries[n].key
        )
    }

    /// Reads a picture or PDF: `Err` stops the import, `Ok(Err)` leaves this
    /// one file out with a reason.
    fn file(&self, n: usize) -> Result<Result<Vec<u8>, String>, String> {
        let entry = &self.entries[n];
        let limit = if entry.is_pdf() {
            assets::MAX_DOCUMENT_BYTES
        } else {
            assets::MAX_IMAGE_BYTES as u64
        };
        let same = fs::metadata(self.root.join(&entry.key))
            .is_ok_and(|m| m.len() == entry.size && m.modified().ok() == entry.modified);
        if !same {
            return Err(self.moved_on(n));
        }
        if entry.size > limit {
            return Ok(Err(format!(
                "{} is larger than {} MB.",
                entry.name,
                limit / (1024 * 1024)
            )));
        }
        let bytes = match read_file(&self.root, &entry.key, limit) {
            Ok(bytes) => bytes,
            Err(_) => return Err(self.moved_on(n)),
        };
        let valid = match entry.content {
            Content::File(FileKind::Pdf) => bytes.starts_with(b"%PDF-"),
            _ => assets::image_extension(&bytes).is_ok(),
        };
        Ok(if valid {
            Ok(bytes)
        } else {
            Err(format!(
                "{} is not the type of file its name says.",
                entry.name
            ))
        })
    }

    fn notes(&self) -> impl Iterator<Item = (usize, &Entry, &Note)> {
        self.entries
            .iter()
            .enumerate()
            .filter_map(|(n, e)| e.note().map(|note| (n, e, note)))
    }
}

// ---- Review ---------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Not imported before.
    New,
    /// The same text as an earlier note that has gone from the folder.
    Renamed,
    /// Converts to what the campaign already received.
    Unchanged,
    /// The note changed and the page's text was not edited here.
    Changed,
    /// The note and the page's text both changed.
    Edited,
    /// The page was deleted here.
    Deleted,
}

/// The campaign page an earlier import made from a note.
struct Known {
    id: String,
    version: String,
    /// Index into the record's items.
    item: usize,
}

struct Reviewed {
    state: State,
    known: Option<Known>,
    renamed_from: Option<String>,
    shared: bool,
    page_changes: bool,
}

/// How this scan relates to the campaign, and the IDs new pages will have.
/// Fixed for the whole review, so a preview shows what will be written.
pub struct Review {
    record: Option<Record>,
    ids: Vec<String>,
    notes: HashMap<usize, Reviewed>,
    missing: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    /// A new page.
    Import,
    /// A new page although one like it is already here.
    Separate,
    Skip,
    Update,
    /// Update a page whose text was edited here.
    Replace,
    /// The page an earlier name of this note made. Update that one.
    Relink,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteChoice {
    key: String,
    kind: String,
    action: Action,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkChoice {
    note: String,
    target: String,
    /// What the link should open, or `None` to leave its text alone.
    key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choices {
    notes: Vec<NoteChoice>,
    links: Vec<LinkChoice>,
    first_picture_is_portrait: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Earlier {
    pub id: String,
    pub imported_at: String,
    pub pages: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSummary {
    pub name: String,
    pub notes: usize,
    /// Imports of a folder with this name.
    pub earlier: Vec<Earlier>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbiguousLink {
    pub target: String,
    pub matches: Vec<String>,
    pub nearest: Option<String>,
    /// The choice made in an earlier import, still valid.
    pub chosen: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewNote {
    pub key: String,
    pub folder: String,
    pub name: String,
    pub kind: String,
    pub reason: Option<String>,
    pub tags: Vec<String>,
    pub warnings: Vec<String>,
    /// Links naming nothing in the folder.
    pub missing: Vec<String>,
    pub ambiguous: Vec<AmbiguousLink>,
    /// Pictures and PDFs an import of this note would copy.
    pub files: Vec<String>,
    pub state: State,
    pub page_id: Option<String>,
    pub renamed_from: Option<String>,
    pub shared: bool,
    /// An update would change what the page itself holds.
    pub page_changes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultReview {
    pub name: String,
    pub notes: Vec<ReviewNote>,
    pub skipped: Vec<Skipped>,
    /// Notes imported earlier that are no longer in the folder.
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultPreview {
    pub original: String,
    pub converted: String,
    pub cut: bool,
}

/// What a picture or PDF becomes.
enum Placed {
    Picture(String),
    Page(String),
    Refused(String),
}

/// Everything needed to turn a link into its replacement.
struct Links<'a> {
    vault: &'a Vault,
    /// Notes that have, or will have, a page.
    pages: HashMap<usize, String>,
    files: HashMap<usize, Placed>,
    chosen: HashMap<(usize, &'a str), Option<usize>>,
    /// Which entry a recorded page ID belongs to, after renames.
    owners: HashMap<&'a str, usize>,
}

struct Converted {
    body: String,
    changed: Vec<ChangedLink>,
    unconverted: Vec<(String, String)>,
    /// The first embedded picture that was copied.
    picture: Option<String>,
}

type Earliest<'a> = HashMap<&'a str, &'a str>;

fn earlier_links(item: Option<&Item>) -> Earliest<'_> {
    item.map(|i| {
        i.changed_links
            .iter()
            .map(|c| (c.from.as_str(), c.to.as_str()))
            .collect()
    })
    .unwrap_or_default()
}

impl Links<'_> {
    /// The entry a link means, given the GM's choices and then the choice
    /// recorded by an earlier import. `Err` says why it means none.
    fn locate(
        &self,
        note: usize,
        raw: &str,
        target: &str,
        earlier: &Earliest<'_>,
    ) -> Result<usize, &'static str> {
        match self.vault.resolve(target, &self.vault.entries[note].folder) {
            Found::One(n) => Ok(n),
            Found::Missing => Err("Nothing in the folder has this name."),
            Found::Several(matches) => match self.chosen.get(&(note, target)) {
                Some(Some(n)) if matches.contains(n) => Ok(*n),
                Some(_) => Err("You chose to leave this link."),
                None => earlier
                    .get(raw)
                    .and_then(|to| self.owners.get(to))
                    .filter(|n| matches.contains(n))
                    .copied()
                    .ok_or("Several files match this link."),
            },
        }
    }

    fn files_of(&self, note: usize, item: Option<&Item>) -> BTreeSet<usize> {
        let earlier = earlier_links(item);
        self.vault.entries[note]
            .note()
            .into_iter()
            .flat_map(|n| &n.links)
            .filter_map(|link| {
                self.locate(note, &link.raw, &link.target, &earlier)
                    .ok()
                    .filter(|n| {
                        matches!(
                            self.vault.entries[*n].content,
                            Content::File(FileKind::Picture(_) | FileKind::Pdf)
                        )
                    })
            })
            .collect()
    }

    fn convert(&self, note: usize, body: &str, item: Option<&Item>) -> Converted {
        let earlier = earlier_links(item);
        let scan = convert::scan(body);
        let mut changed = Vec::new();
        let mut unconverted: Vec<(String, String)> = scan
            .reference_links
            .iter()
            .map(|raw| (raw.clone(), "A reference-style link.".to_owned()))
            .collect();
        let mut picture = None;
        let mut seen = HashSet::new();
        let out = convert::convert(body, &scan, |reference| {
            let raw = reference.raw(body);
            let first = seen.insert(raw.to_owned());
            let mut leave = |reason: &str| {
                if first {
                    unconverted.push((raw.to_owned(), reason.to_owned()));
                }
            };
            let entry = match self.locate(note, raw, &reference.target, &earlier) {
                Ok(entry) => entry,
                Err(reason) => {
                    leave(reason);
                    return None;
                }
            };
            // A link keeps the page it was given before, even if that page
            // has since been deleted here or a separate copy was made.
            let before = earlier
                .get_key_value(raw)
                .map(|(_, to)| *to)
                .filter(|to| self.owners.get(to) == Some(&entry));
            let (to, is_page) = match (&self.vault.entries[entry].content, self.files.get(&entry)) {
                (Content::File(FileKind::Other), _) => {
                    leave("This type of file stays in the vault.");
                    return None;
                }
                (_, Some(Placed::Refused(reason))) => {
                    leave(reason);
                    return None;
                }
                (_, Some(Placed::Picture(path))) => (path.as_str(), false),
                (_, Some(Placed::Page(id))) => (before.unwrap_or(id), true),
                _ => match before.or_else(|| self.pages.get(&entry).map(String::as_str)) {
                    Some(id) => (id, true),
                    None => {
                        leave("That note was left out of the import.");
                        return None;
                    }
                },
            };
            if first {
                changed.push(ChangedLink {
                    from: raw.to_owned(),
                    to: to.to_owned(),
                });
            }
            if is_page {
                Some(convert::Output::Page(to.to_owned()))
            } else {
                if reference.embed && picture.is_none() {
                    picture = Some(to.to_owned());
                }
                Some(convert::Output::Picture(to.to_owned()))
            }
        });
        Converted {
            body: out,
            changed,
            unconverted,
            picture,
        }
    }
}

fn body_digest(body: &str) -> String {
    // Saving a page can add or remove a line end at either edge.
    sha256(frontmatter::body_content(body).as_bytes())
}

fn same_tags(a: &[String], b: &[String]) -> bool {
    let fold = |tags: &[String]| {
        tags.iter()
            .map(|t| t.to_lowercase())
            .collect::<BTreeSet<_>>()
    };
    fold(a) == fold(b)
}

/// The page's tags after an update. Tags added or removed here stay so.
fn merge_tags(page: &[String], before: &[String], after: &[String]) -> Vec<String> {
    let set = |tags: &[String]| {
        tags.iter()
            .map(|t| t.to_lowercase())
            .collect::<HashSet<_>>()
    };
    let (old, new) = (set(before), set(after));
    let mut out: Vec<String> = page
        .iter()
        .filter(|t| {
            let t = t.to_lowercase();
            !old.contains(&t) || new.contains(&t)
        })
        .cloned()
        .collect();
    convert::add_tags(
        &mut out,
        after
            .iter()
            .filter(|t| !old.contains(&t.to_lowercase()))
            .cloned(),
    );
    out
}

impl Review {
    fn item(&self, note: usize) -> Option<&Item> {
        let known = self.notes.get(&note)?.known.as_ref()?;
        self.record.as_ref()?.items.get(known.item)
    }

    fn asset(&self, key: &str) -> Option<&Asset> {
        self.record
            .as_ref()?
            .assets
            .iter()
            .rev()
            .find(|a| a.key == key)
    }

    /// Which entries the recorded pages belong to.
    fn owners<'a>(&'a self, vault: &'a Vault) -> HashMap<&'a str, usize> {
        let mut out = HashMap::new();
        let Some(record) = &self.record else {
            return out;
        };
        for item in &record.items {
            if let Some(n) = vault.keys.get(&item.key) {
                out.insert(item.id.as_str(), *n);
            }
        }
        for (n, note) in &self.notes {
            if let (Some(_), Some(known)) = (&note.renamed_from, &note.known)
                && let Some(item) = record.items.get(known.item)
            {
                out.insert(item.id.as_str(), *n);
            }
        }
        out
    }

    /// The Document an earlier import made from a PDF.
    fn document<'a>(&'a self, key: &str) -> Option<&'a Item> {
        self.record
            .as_ref()?
            .items
            .iter()
            .rev()
            .find(|i| i.key == key)
    }

    /// Where a file already is, or would go, without copying it.
    fn predict(
        &self,
        state: &AppState,
        vault: &Vault,
        root: &Path,
        names: &mut Names,
        n: usize,
        compare: bool,
    ) -> Placed {
        let entry = &vault.entries[n];
        let Content::File(FileKind::Picture(ext)) = &entry.content else {
            return match self.document(&entry.key) {
                Some(item) if state.read_element(&item.id).is_err() => {
                    Placed::Refused("Its Document was deleted here.".into())
                }
                Some(item) => Placed::Page(item.id.clone()),
                None => Placed::Page(self.ids[n].clone()),
            };
        };
        if let Some(asset) = self.asset(&entry.key)
            && super::real(&root.join(&asset.path), false)
            && (!compare
                || super::digest(&vault.root.join(&entry.key)).as_ref() == Some(&asset.sha256))
        {
            return Placed::Picture(asset.path.clone());
        }
        let stem = entry.name.rsplit_once('.').map_or("", |(stem, _)| stem);
        Placed::Picture(names.free(root, "assets/images", stem, ext))
    }
}

/// Imports of a folder with this vault's name.
pub fn summary(state: &AppState, vault: &Vault) -> Result<VaultSummary, String> {
    let root = state.root().map_err(|e| e.to_string())?;
    Ok(VaultSummary {
        name: vault.name.clone(),
        notes: vault.notes().count(),
        earlier: record::all(&root)
            .into_iter()
            .filter(|r| r.source.kind == SOURCE_KIND && fold(&r.source.name) == fold(&vault.name))
            .map(|r| Earlier {
                id: r.id,
                imported_at: r.updated_at.unwrap_or(r.imported_at),
                pages: r.items.len(),
            })
            .collect(),
    })
}

/// Compares the scan with the campaign. `earlier` names the import record
/// to continue, once the GM confirms this is the same vault.
pub fn review(
    state: &AppState,
    vault: &Vault,
    earlier: Option<&str>,
    report: &mut Report<'_>,
) -> Result<(Review, VaultReview), String> {
    let root = state.root().map_err(|e| e.to_string())?;
    let record = match earlier {
        Some(id) => Some(
            record::all(&root)
                .into_iter()
                .find(|r| r.id == id && r.source.kind == SOURCE_KIND)
                .ok_or("That import record is no longer in the campaign.")?,
        ),
        None => None,
    };
    let mut review = Review {
        record,
        ids: vault.entries.iter().map(|_| new_id()).collect(),
        notes: HashMap::new(),
        missing: Vec::new(),
    };
    review.match_pages(state, vault);
    let states = review.compare(state, vault, &root, report)?;
    for (n, state, shared, page_changes) in states {
        if let Some(note) = review.notes.get_mut(&n) {
            note.state = state;
            note.shared = shared;
            note.page_changes = page_changes;
        }
    }
    let view = review.view(vault, &root);
    Ok((review, view))
}

impl Review {
    /// Pairs each note with the page an earlier import made from it.
    fn match_pages(&mut self, state: &AppState, vault: &Vault) {
        let blank = |state| Reviewed {
            state,
            known: None,
            renamed_from: None,
            shared: false,
            page_changes: false,
        };
        let mut items: HashMap<&str, usize> = HashMap::new();
        let recorded = self.record.as_ref().map_or(&[][..], |r| &r.items);
        for (n, item) in recorded.iter().enumerate() {
            items.insert(&item.key, n);
        }
        let mut gone: HashMap<&str, Vec<usize>> = HashMap::new();
        for (key, item) in &items {
            if !vault.keys.contains_key(*key) {
                gone.entry(&recorded[*item].source_sha256)
                    .or_default()
                    .push(*item);
            }
        }
        let mut fresh: HashMap<&str, usize> = HashMap::new();
        for (_, entry, note) in vault.notes() {
            if !items.contains_key(entry.key.as_str()) {
                *fresh.entry(&note.sha256).or_default() += 1;
            }
        }
        let known = |item: usize| {
            state
                .read_element(&recorded[item].id)
                .ok()
                .map(|page| Known {
                    id: page.meta.id,
                    version: page.version,
                    item,
                })
        };
        let mut notes = HashMap::new();
        let mut renamed = HashSet::new();
        for (n, entry, note) in vault.notes() {
            let reviewed = if let Some(item) = items.get(entry.key.as_str()) {
                match known(*item) {
                    Some(page) => Reviewed {
                        known: Some(page),
                        ..blank(State::Unchanged)
                    },
                    None => blank(State::Deleted),
                }
            } else {
                // Only a one-to-one match is worth suggesting. Several empty
                // notes, for example, all have the same digest.
                let matched = match gone.get(note.sha256.as_str()).map(Vec::as_slice) {
                    Some([item]) if fresh[note.sha256.as_str()] == 1 => known(*item),
                    _ => None,
                };
                match matched {
                    Some(page) => {
                        let old = recorded[page.item].key.clone();
                        renamed.insert(old.clone());
                        Reviewed {
                            known: Some(page),
                            renamed_from: Some(old),
                            ..blank(State::Renamed)
                        }
                    }
                    None => blank(State::New),
                }
            };
            notes.insert(n, reviewed);
        }
        let mut missing: Vec<String> = items
            .keys()
            .filter(|key| !vault.keys.contains_key(**key) && !renamed.contains(**key))
            .map(|key| (*key).to_owned())
            .collect();
        missing.sort();
        self.missing = missing;
        self.notes = notes;
    }

    /// Converts every note with a page again and compares the results.
    #[allow(clippy::type_complexity)]
    fn compare(
        &self,
        state: &AppState,
        vault: &Vault,
        root: &Path,
        report: &mut Report<'_>,
    ) -> Result<Vec<(usize, State, bool, bool)>, String> {
        let mut links = Links {
            vault,
            pages: self
                .notes
                .iter()
                .filter(|(_, note)| note.state != State::Deleted)
                .map(|(n, note)| {
                    let id = note.known.as_ref().map_or(&self.ids[*n], |k| &k.id);
                    (*n, id.clone())
                })
                .collect(),
            files: HashMap::new(),
            chosen: HashMap::new(),
            owners: self.owners(vault),
        };
        let mut names = Names::default();
        let mut out = Vec::new();
        let total = self.notes.values().filter(|n| n.known.is_some()).count();
        for (n, entry, note) in vault.notes() {
            let Some(reviewed) = self.notes.get(&n) else {
                continue;
            };
            let (Some(known), Some(item)) = (&reviewed.known, self.item(n)) else {
                continue;
            };
            report(Progress {
                phase: Phase::Comparing,
                done: out.len(),
                total,
            })?;
            for file in links.files_of(n, Some(item)) {
                links
                    .files
                    .entry(file)
                    .or_insert_with(|| self.predict(state, vault, root, &mut names, file, true));
            }
            let text = vault.text(n)?;
            let (yaml, body) = split(&text);
            let body = body_digest(&links.convert(n, body, Some(item)).body);
            let page = state
                .read_element(&known.id)
                .map_err(|_| format!("The page for {} could not be read.", entry.key))?;
            let new_text = body != item.body_sha256;
            let same =
                !new_text && same_tags(&note.tags, &item.tags) && yaml == item.properties.as_str();
            let edited = body_digest(&page.body) != item.body_sha256;
            let outcome = match reviewed.state {
                State::Renamed => State::Renamed,
                _ if same => State::Unchanged,
                _ if edited && new_text => State::Edited,
                _ => State::Changed,
            };
            let tags = merge_tags(&page.meta.tags, &item.tags, &note.tags);
            out.push((
                n,
                outcome,
                share::is_shared(&page.meta.extra) || page.meta.extra.contains_key("fog"),
                new_text || !same_tags(&tags, &page.meta.tags),
            ));
        }
        Ok(out)
    }

    /// Whether the campaign already holds this file as it is in the vault.
    fn holds(&self, vault: &Vault, root: &Path, n: usize) -> bool {
        let entry = &vault.entries[n];
        if entry.is_pdf() {
            return self.document(&entry.key).is_some();
        }
        self.asset(&entry.key).is_some_and(|asset| {
            super::real(&root.join(&asset.path), false)
                && super::digest(&vault.root.join(&entry.key)).as_ref() == Some(&asset.sha256)
        })
    }

    fn view(&self, vault: &Vault, root: &Path) -> VaultReview {
        let mut held = HashMap::new();
        let links = Links {
            vault,
            pages: HashMap::new(),
            files: HashMap::new(),
            chosen: HashMap::new(),
            owners: self.owners(vault),
        };
        let key = |n: usize| vault.entries[n].key.clone();
        let notes = vault
            .notes()
            .map(|(n, entry, note)| {
                let reviewed = &self.notes[&n];
                let item = self.item(n);
                let earlier = earlier_links(item);
                let mut missing = Vec::new();
                let mut ambiguous: Vec<AmbiguousLink> = Vec::new();
                for link in &note.links {
                    match vault.resolve(&link.target, &entry.folder) {
                        Found::One(_) => {}
                        Found::Missing => missing.push(link.raw.clone()),
                        Found::Several(matches) => {
                            let chosen = links
                                .locate(n, &link.raw, &link.target, &earlier)
                                .ok()
                                .map(key);
                            match ambiguous.iter_mut().find(|a| a.target == link.target) {
                                Some(known) => known.chosen = known.chosen.take().or(chosen),
                                None => ambiguous.push(AmbiguousLink {
                                    target: link.target.clone(),
                                    nearest: vault.nearest(&matches, &entry.folder).map(key),
                                    matches: matches.into_iter().map(key).collect(),
                                    chosen,
                                }),
                            }
                        }
                    }
                }
                missing.truncate(100);
                ReviewNote {
                    key: entry.key.clone(),
                    folder: entry.folder.clone(),
                    name: page_name(entry),
                    kind: note.kind.into(),
                    reason: note.reason.clone(),
                    tags: note.tags.clone(),
                    warnings: note.warnings.clone(),
                    missing,
                    ambiguous,
                    files: links
                        .files_of(n, item)
                        .into_iter()
                        .filter(|f| {
                            !*held
                                .entry(*f)
                                .or_insert_with(|| self.holds(vault, root, *f))
                        })
                        .map(key)
                        .collect(),
                    state: reviewed.state,
                    page_id: reviewed.known.as_ref().map(|k| k.id.clone()),
                    renamed_from: reviewed.renamed_from.clone(),
                    shared: reviewed.shared,
                    page_changes: reviewed.page_changes,
                }
            })
            .collect();
        VaultReview {
            name: vault.name.clone(),
            notes,
            skipped: vault.skipped.iter().take(500).cloned().collect(),
            missing: self.missing.clone(),
        }
    }
}

fn page_name(entry: &Entry) -> String {
    let name = if entry.note().is_some() {
        entry.name.as_str()
    } else {
        entry
            .name
            .rsplit_once('.')
            .map_or(entry.name.as_str(), |(stem, _)| stem)
    };
    let name: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    match name.trim() {
        "" => "Untitled".into(),
        name => name.to_owned(),
    }
}

// ---- Writing --------------------------------------------------------------

struct Plan<'a> {
    actions: HashMap<usize, (Action, &'static str)>,
    links: Links<'a>,
}

/// Checks the window's choices against the review. It names files by key
/// and can never introduce a path, an ID or a kind of its own.
fn plan<'a>(vault: &'a Vault, review: &'a Review, choices: &Choices) -> Result<Plan<'a>, String> {
    const INVALID: &str = "Those choices do not match the review. Choose the folder again.";
    let mut actions = HashMap::new();
    for choice in &choices.notes {
        let n = *vault.keys.get(&choice.key).ok_or(INVALID)?;
        let note = review.notes.get(&n).ok_or(INVALID)?;
        let kind = KINDS
            .into_iter()
            .find(|k| *k == choice.kind)
            .ok_or(INVALID)?;
        use Action::*;
        let possible = match note.state {
            State::New => matches!(choice.action, Import | Separate | Skip),
            State::Renamed => matches!(choice.action, Import | Separate | Relink | Skip),
            State::Unchanged | State::Deleted => matches!(choice.action, Separate | Skip),
            State::Changed => matches!(choice.action, Update | Separate | Skip),
            State::Edited => matches!(choice.action, Replace | Separate | Skip),
        };
        if !possible || actions.insert(n, (choice.action, kind)).is_some() {
            return Err(INVALID.into());
        }
    }
    let mut chosen = HashMap::new();
    for choice in &choices.links {
        let n = *vault.keys.get(&choice.note).ok_or(INVALID)?;
        let link = vault.entries[n]
            .note()
            .and_then(|note| note.links.iter().find(|l| l.target == choice.target))
            .ok_or(INVALID)?;
        let to = match &choice.key {
            Some(key) => Some(*vault.keys.get(key).ok_or(INVALID)?),
            None => None,
        };
        chosen.insert((n, link.target.as_str()), to);
    }
    let pages = review
        .notes
        .iter()
        .filter_map(|(n, note)| {
            let action = actions.get(n).map_or(Action::Skip, |(a, _)| *a);
            let known = note.known.as_ref().map(|k| k.id.clone());
            let id = match action {
                Action::Import | Action::Separate => Some(review.ids[*n].clone()),
                Action::Skip if note.state == State::Renamed => None,
                _ => known,
            };
            id.map(|id| (*n, id))
        })
        .collect();
    Ok(Plan {
        actions,
        links: Links {
            vault,
            pages,
            files: HashMap::new(),
            chosen,
            owners: review.owners(vault),
        },
    })
}

impl Plan<'_> {
    fn action(&self, n: usize) -> Action {
        self.actions.get(&n).map_or(Action::Skip, |(a, _)| *a)
    }
}

pub fn preview(
    state: &AppState,
    vault: &Vault,
    review: &Review,
    key: &str,
    choices: &Choices,
) -> Result<VaultPreview, String> {
    let root = state.root().map_err(|e| e.to_string())?;
    let mut plan = plan(vault, review, choices)?;
    let n = *vault.keys.get(key).ok_or("That note is not in the scan.")?;
    let item = review.item(n);
    let mut names = Names::default();
    for file in plan.links.files_of(n, item) {
        let placed = review.predict(state, vault, &root, &mut names, file, false);
        plan.links.files.insert(file, placed);
    }
    let text = vault.text(n)?;
    let converted = plan.links.convert(n, split(&text).1, item).body;
    let cut = |text: &str| match text.char_indices().nth(PREVIEW_CHARS) {
        Some((at, _)) => (text[..at].to_owned(), true),
        None => (text.to_owned(), false),
    };
    let (original, long) = cut(&text);
    let (converted, longer) = cut(&converted);
    Ok(VaultPreview {
        original,
        converted,
        cut: long || longer,
    })
}

fn new_page(id: &str, kind: &str, name: String, tags: Vec<String>, more: Extra) -> ElementMeta {
    let now = now_rfc3339();
    let mut extra = Extra::new();
    extra.insert("shared".into(), false.into());
    extra.extend(more);
    ElementMeta {
        id: id.to_owned(),
        kind: kind.to_owned(),
        name,
        tags,
        created_at: now.clone(),
        updated_at: now,
        player_updated_at: None,
        path: String::new(),
        extra,
    }
}

/// Writes the reviewed batch: everything in it, or nothing.
pub fn import(
    state: &AppState,
    campaign_id: &str,
    vault: &Vault,
    review: &Review,
    choices: &Choices,
    report: &mut Report<'_>,
) -> Result<ImportReport, String> {
    let mut plan = plan(vault, review, choices)?;
    let (root, public, here) = {
        let guard = state.lock().map_err(|e| e.to_string())?;
        let open = guard
            .as_ref()
            .filter(|o| o.meta.id == campaign_id)
            .ok_or("Another campaign is open. Nothing was imported.")?;
        let here: HashSet<(String, String)> = open
            .table_index
            .values()
            .map(|e| {
                (
                    e.summary.meta.kind.clone(),
                    fold(e.summary.meta.name.trim()),
                )
            })
            .collect();
        (open.root.clone(), open.public_ids(), here)
    };
    let included: Vec<usize> = vault
        .notes()
        .map(|(n, ..)| n)
        .filter(|n| plan.action(*n) != Action::Skip)
        .collect();
    if included.is_empty() {
        return Err("Choose at least one note to import.".into());
    }
    let mut files = BTreeSet::new();
    let mut needed = 0;
    for n in &included {
        let entry = &vault.entries[*n];
        let (action, kind) = plan.actions[n];
        let name = page_name(entry);
        if action == Action::Import && here.contains(&(kind.to_owned(), fold(&name))) {
            return Err(format!(
                "The campaign already has a page called {name}. Skip {} or create a separate page.",
                entry.key
            ));
        }
        let item = review.item(*n);
        let earlier = earlier_links(item);
        for link in entry.note().into_iter().flat_map(|note| &note.links) {
            let open = matches!(
                vault.resolve(&link.target, &entry.folder),
                Found::Several(_)
            ) && !plan.links.chosen.contains_key(&(*n, link.target.as_str()))
                && plan
                    .links
                    .locate(*n, &link.raw, &link.target, &earlier)
                    .is_err();
            if open {
                return Err(format!("A link in {} still needs a choice.", entry.key));
            }
        }
        files.extend(plan.links.files_of(*n, item));
        needed += entry.size * 2;
    }
    needed += files.iter().map(|n| vault.entries[*n].size).sum::<u64>();
    check_space(&root, needed)?;

    let mut record = review
        .record
        .clone()
        .unwrap_or_else(|| Record::new(SOURCE_KIND, &vault.name));
    if review.record.is_some() {
        record.updated_at = Some(now_rfc3339());
    }
    record.created.clear();
    record.updated.clear();
    record.unconverted.clear();
    record.skipped = vault.skipped.clone();
    record.missing = review.missing.clone();

    let mut batch = Batch::new(&root)?;
    let total = files.len();
    for (done, n) in files.into_iter().enumerate() {
        report(Progress {
            phase: Phase::Copying,
            done,
            total,
        })?;
        let placed = copy(state, vault, review, n, &mut batch, &mut record)?;
        if let Placed::Refused(reason) = &placed {
            record.skipped.push(skipped(&vault.entries[n].key, reason));
        }
        plan.links.files.insert(n, placed);
    }

    let total = included.len();
    for (done, n) in included.into_iter().enumerate() {
        report(Progress {
            phase: Phase::Writing,
            done,
            total,
        })?;
        write_note(
            state,
            vault,
            review,
            &plan,
            n,
            choices.first_picture_is_portrait,
            &public,
            &mut batch,
            &mut record,
        )?;
    }
    for (n, entry, _) in vault.notes() {
        if plan.action(n) == Action::Skip {
            let reason = match review.notes[&n].state {
                State::Unchanged => continue,
                State::New | State::Renamed => "You left this note out.",
                State::Changed => "Changed in the vault. The campaign page was kept.",
                State::Edited => "Changed in the vault and here. The campaign page was kept.",
                State::Deleted => "Its page was deleted here.",
            };
            record.skipped.push(skipped(&entry.key, reason));
        }
    }
    record.trim();
    batch.record(&record)?;
    report(Progress {
        phase: Phase::Saving,
        done: 0,
        total: 0,
    })?;
    batch.commit(state, campaign_id)?;
    Ok(record.into())
}

/// Stages one picture or PDF, or finds the copy an earlier import made.
fn copy(
    state: &AppState,
    vault: &Vault,
    review: &Review,
    n: usize,
    batch: &mut Batch,
    record: &mut Record,
) -> Result<Placed, String> {
    let entry = &vault.entries[n];
    let bytes = match vault.file(n)? {
        Ok(bytes) => bytes,
        Err(reason) => return Ok(Placed::Refused(reason)),
    };
    let digest = sha256(&bytes);
    let stem = page_name(entry);
    if !entry.is_pdf() {
        if let Some(known) = review
            .asset(&entry.key)
            .filter(|a| a.sha256 == digest && super::real(&batch.root.join(&a.path), false))
        {
            return Ok(Placed::Picture(known.path.clone()));
        }
        // The bytes decide the extension, whatever the file is called.
        let ext = assets::image_extension(&bytes).map_err(|e| e.to_string())?;
        let path = batch.asset("images", &stem, ext, &bytes)?;
        record.assets.retain(|a| a.key != entry.key);
        record.assets.push(Asset {
            key: entry.key.clone(),
            path: path.clone(),
            sha256: digest,
        });
        return Ok(Placed::Picture(path));
    }
    if let Some(item) = review.document(&entry.key) {
        if state.read_element(&item.id).is_err() {
            return Ok(Placed::Refused("Its Document was deleted here.".into()));
        }
        if item.source_sha256 != digest {
            record.skipped.push(skipped(
                &entry.key,
                "The PDF changed in the vault. The campaign's Document was kept.",
            ));
        }
        return Ok(Placed::Page(item.id.clone()));
    }
    let id = review.ids[n].clone();
    let path = batch.asset("docs", &stem, "pdf", &bytes)?;
    let mut details = Extra::new();
    details.insert("file".into(), path.clone().into());
    details.insert("fileName".into(), stem.clone().into());
    details.insert("fileBytes".into(), bytes.len().into());
    let body = format!("# {stem}\n");
    let item = Item {
        key: entry.key.clone(),
        id: id.clone(),
        tags: Vec::new(),
        source_sha256: digest.clone(),
        body_sha256: body_digest(&body),
        properties: String::new(),
        changed_links: Vec::new(),
    };
    batch.create(new_page(&id, "document", stem, Vec::new(), details), &body)?;
    record.assets.push(Asset {
        key: entry.key.clone(),
        path,
        sha256: digest,
    });
    record.created.push(id.clone());
    record.items.push(item);
    Ok(Placed::Page(id))
}

#[allow(clippy::too_many_arguments)]
fn write_note(
    state: &AppState,
    vault: &Vault,
    review: &Review,
    plan: &Plan<'_>,
    n: usize,
    portrait: bool,
    public: &HashSet<String>,
    batch: &mut Batch,
    record: &mut Record,
) -> Result<(), String> {
    let entry = &vault.entries[n];
    let (action, kind) = plan.actions[&n];
    let text = vault.text(n)?;
    let (yaml, body) = split(&text);
    let note = entry.note().ok_or(CHANGED)?;
    let earlier = review.item(n);
    let converted = plan.links.convert(n, body, earlier);
    record.unconverted.extend(
        converted
            .unconverted
            .into_iter()
            .map(|(raw, reason)| Unconverted {
                key: entry.key.clone(),
                text: raw.chars().take(200).collect(),
                reason,
            }),
    );
    let mut item = Item {
        key: entry.key.clone(),
        id: review.ids[n].clone(),
        tags: note.tags.clone(),
        source_sha256: note.sha256.clone(),
        body_sha256: body_digest(&converted.body),
        properties: yaml.to_owned(),
        changed_links: converted.changed,
    };
    if matches!(action, Action::Import | Action::Separate) {
        let mut extra = Extra::new();
        if kind == "character" {
            extra.insert("role".into(), "npc".into());
        }
        if let Some(path) = converted.picture.filter(|_| portrait) {
            extra.insert("portrait".into(), path.into());
        }
        let meta = new_page(&item.id, kind, page_name(entry), note.tags.clone(), extra);
        batch.create(meta, &converted.body)?;
        record.created.push(item.id.clone());
        record.items.push(item);
        return Ok(());
    }

    let (Some(known), Some(before)) = (&review.notes[&n].known, earlier) else {
        return Err(CHANGED.into());
    };
    let page = state.read_element(&known.id).map_err(|_| CHANGED)?;
    if page.version != known.version {
        return Err(CHANGED.into());
    }
    item.id.clone_from(&known.id);
    let new_text = item.body_sha256 != before.body_sha256;
    // Renaming a note never decides for the GM that new text should replace
    // an edited page, or reach players through a shared one.
    let keep = action == Action::Relink
        && new_text
        && (body_digest(&page.body) != before.body_sha256 || review.notes[&n].shared);
    if keep {
        item = Item {
            key: entry.key.clone(),
            ..before.clone()
        };
        record.skipped.push(skipped(
            &entry.key,
            "Matched to its renamed page. The page's text was kept.",
        ));
    } else {
        let mut meta = page.meta.clone();
        meta.tags = merge_tags(&page.meta.tags, &before.tags, &note.tags);
        let body = if new_text {
            &converted.body
        } else {
            &page.body
        };
        if new_text || meta.tags != page.meta.tags {
            meta.updated_at = now_rfc3339();
            meta.player_updated_at = share::last_public_change(&page, &meta, body, public);
            batch.update(&meta, body, &known.version)?;
            record.updated.push(known.id.clone());
        }
    }
    record.items[known.item] = item;
    Ok(())
}
