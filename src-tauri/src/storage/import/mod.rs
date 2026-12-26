//! Imports that create or update many linked pages as one batch.
//!
//! A reader for each source (see [`vault`]) decides what to write. The rest
//! is shared: a [`Batch`] stages complete files in a hidden folder on the
//! campaign's own drive, then commits them with renames while holding the
//! campaign lock. `commit.json` lists every rename first, so an interrupted
//! commit can be undone at once or finished when the campaign next opens.

pub(super) mod archive;
pub(super) mod clean;
pub(super) mod fields;
mod markdown;
pub(crate) mod pack;
mod record;
pub(crate) mod vault;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::elements;
use super::links::looks_like_uuid;
use super::model::ElementMeta;
use super::slug::{file_stem, slugify};
use super::{AppState, DiskChanges, TableEntry};
use record::Record;

pub(super) const DIR: &str = "imports";
const STAGE: &str = ".staging-";
const MANIFEST: &str = "commit.json";
const MANIFEST_LIMIT: u64 = 64 * 1024 * 1024;
/// Left free after an import, for the campaign's own saves.
const SPARE_BYTES: u64 = 64 * 1024 * 1024;
/// How many files are flushed at once.
const FLUSHERS: usize = 8;

const CHANGED: &str =
    "The campaign changed during the import. Nothing was imported. Review the notes again.";

/// Opening a campaign finishes interrupted commits. Never let that meet a
/// commit still running in this process.
static COMMIT: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Scanning,
    Comparing,
    Copying,
    Writing,
    /// Renaming into place. Too late to cancel.
    Saving,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Progress {
    pub phase: Phase,
    pub done: usize,
    pub total: usize,
}

/// Reports progress. An error means the GM cancelled.
pub(crate) type Report<'a> = dyn FnMut(Progress) -> Result<(), String> + 'a;

/// A batch that stopped and could not be finished safely.
#[derive(Debug, Clone, Serialize)]
pub struct Interrupted {
    pub folder: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastImport {
    pub id: String,
    pub name: String,
    pub imported_at: String,
    pub updated_at: Option<String>,
    pub pages: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct History {
    pub imports: Vec<PastImport>,
    pub interrupted: Vec<Interrupted>,
}

/// What one import did, from its record.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub id: String,
    pub name: String,
    pub imported_at: String,
    pub created: Vec<String>,
    pub updated: Vec<String>,
    pub skipped: Vec<record::Skipped>,
    pub unconverted: Vec<record::Unconverted>,
    pub unlisted: usize,
    pub missing: Vec<String>,
}

/// The properties a page's source file had. GM-only.
#[derive(Debug, Clone, Serialize)]
pub struct ImportedProperties {
    pub source: String,
    pub key: String,
    pub properties: String,
}

impl From<Record> for ImportReport {
    fn from(r: Record) -> Self {
        Self {
            id: r.id,
            name: r.source.name,
            imported_at: r.updated_at.unwrap_or(r.imported_at),
            created: r.created,
            updated: r.updated,
            skipped: r.skipped,
            unconverted: r.unconverted,
            unlisted: r.unlisted,
            missing: r.missing,
        }
    }
}

impl AppState {
    pub fn import_history(&self) -> Result<History, String> {
        let root = self.root().map_err(|e| e.to_string())?;
        Ok(History {
            imports: record::all(&root)
                .into_iter()
                .map(|r| PastImport {
                    pages: r.items.len(),
                    id: r.id,
                    name: r.source.name,
                    imported_at: r.imported_at,
                    updated_at: r.updated_at,
                })
                .collect(),
            interrupted: interrupted(&root),
        })
    }

    pub fn import_report(&self, id: &str) -> Result<ImportReport, String> {
        let root = self.root().map_err(|e| e.to_string())?;
        record::all(&root)
            .into_iter()
            .find(|r| r.id == id)
            .map(Into::into)
            .ok_or_else(|| "That import record is no longer in the campaign.".into())
    }

    pub fn imported_properties(&self, page: &str) -> Result<Option<ImportedProperties>, String> {
        let root = self.root().map_err(|e| e.to_string())?;
        for record in record::all(&root) {
            if let Some(item) = record.items.into_iter().rev().find(|i| i.id == page) {
                return Ok(
                    (!item.properties.trim().is_empty()).then_some(ImportedProperties {
                        source: record.source.name,
                        key: item.key,
                        properties: item.properties,
                    }),
                );
            }
        }
        Ok(None)
    }
}

/// Whether `path` is an ordinary file or folder, not a link or junction.
pub(super) fn real(path: &Path, directory: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        let kind = meta.file_type();
        !kind.is_symlink() && kind.is_dir() == directory && kind.is_file() != directory
    })
}

pub(super) fn sha256(bytes: &[u8]) -> String {
    hex(Sha256::digest(bytes).as_slice())
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `None` when the file is missing, unreadable or not an ordinary file.
fn digest(path: &Path) -> Option<String> {
    if !real(path, false) {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        match file.read(&mut buffer).ok()? {
            0 => return Some(hex(hash.finalize().as_slice())),
            n => hash.update(&buffer[..n]),
        }
    }
}

fn save_error(e: impl std::fmt::Display) -> String {
    format!("Could not write to the campaign folder: {e}")
}

/// Picks free campaign paths without testing every earlier number again.
#[derive(Default)]
struct Names {
    next: HashMap<String, usize>,
    taken: HashSet<String>,
}

impl Names {
    fn free(&mut self, root: &Path, dir: &str, name: &str, ext: &str) -> String {
        let base = format!("{dir}/{}", file_stem(name));
        let next = self.next.entry(format!("{base}.{ext}")).or_insert(1);
        loop {
            let path = match *next {
                1 => format!("{base}.{ext}"),
                n => format!("{base}-{n}.{ext}"),
            };
            *next += 1;
            if !root.join(&path).exists() && self.taken.insert(path.clone()) {
                return path;
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Previous {
    /// A copy of the bytes being replaced, in the staging folder.
    file: String,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Move {
    from: String,
    to: String,
    sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<Previous>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    moves: Vec<Move>,
}

/// Complete files waiting to be published together. Dropping it before the
/// commit starts removes them.
struct Batch {
    root: PathBuf,
    dir: PathBuf,
    names: Names,
    moves: Vec<Move>,
    /// What the index will hold for each page. The text itself is on disk.
    pages: Vec<TableEntry>,
    created: HashSet<String>,
}

impl Drop for Batch {
    fn drop(&mut self) {
        if !self.dir.join(MANIFEST).exists() {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}

impl Batch {
    fn new(root: &Path) -> Result<Self, String> {
        let imports = root.join(DIR);
        fs::create_dir_all(&imports).map_err(save_error)?;
        if !real(&imports, true) {
            return Err(
                "The campaign's imports folder is a link. Replace it with a folder.".into(),
            );
        }
        let dir = imports.join(format!("{STAGE}{}", super::model::new_id()));
        fs::create_dir(&dir).map_err(save_error)?;
        Ok(Self {
            root: root.to_owned(),
            dir,
            names: Names::default(),
            moves: Vec::new(),
            pages: Vec::new(),
            created: HashSet::new(),
        })
    }

    fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let mut file = fs::File::create_new(self.dir.join(name)).map_err(save_error)?;
        file.write_all(bytes).map_err(save_error)
    }

    fn stage(&mut self, to: String, bytes: &[u8], old: Option<&[u8]>) -> Result<(), String> {
        let n = self.moves.len();
        let from = format!("{n}.new");
        self.write(&from, bytes)?;
        let previous = old
            .map(|old| {
                let file = format!("{n}.old");
                self.write(&file, old)?;
                Ok::<_, String>(Previous {
                    file,
                    sha256: sha256(old),
                })
            })
            .transpose()?;
        self.moves.push(Move {
            from,
            to,
            sha256: sha256(bytes),
            previous,
        });
        Ok(())
    }

    /// Stages a large file piece by piece. `fill` returns its SHA-256.
    fn stage_with(
        &mut self,
        to: String,
        fill: impl FnOnce(&mut fs::File) -> Result<String, String>,
    ) -> Result<(), String> {
        let from = format!("{}.new", self.moves.len());
        let mut file = fs::File::create_new(self.dir.join(&from)).map_err(save_error)?;
        let sha256 = fill(&mut file)?;
        self.moves.push(Move {
            from,
            to,
            sha256,
            previous: None,
        });
        Ok(())
    }

    /// Where the file staged last is now, and its SHA-256.
    fn last(&self) -> Option<(PathBuf, String)> {
        let item = self.moves.last()?;
        Some((self.dir.join(&item.from), item.sha256.clone()))
    }

    /// Stages a file for `assets/<group>/` and returns the path it will have.
    fn asset(
        &mut self,
        group: &str,
        name: &str,
        ext: &str,
        bytes: &[u8],
    ) -> Result<String, String> {
        let path = self
            .names
            .free(&self.root, &format!("assets/{group}"), name, ext);
        self.stage(path.clone(), bytes, None)?;
        Ok(path)
    }

    /// Stages a page and reads it back with the normal reader.
    fn document(
        &mut self,
        meta: &ElementMeta,
        body: &str,
        old: Option<&[u8]>,
    ) -> Result<(), String> {
        let text = elements::exact_document(meta, body).map_err(|e| e.to_string())?;
        let path = self.root.join(&meta.path);
        let page = elements::parse(&self.root, &path, &text)
            .ok()
            .filter(|page| page.meta.id == meta.id && page.body == body)
            .ok_or_else(|| format!("Could not write a page for {}.", meta.name))?;
        self.stage(meta.path.clone(), text.as_bytes(), old)?;
        self.pages.push(TableEntry::at(&self.root, &page));
        Ok(())
    }

    fn create(&mut self, mut meta: ElementMeta, body: &str) -> Result<(), String> {
        let dir = format!("elements/{}", slugify(&meta.kind));
        meta.path = self.names.free(&self.root, &dir, &meta.name, "md");
        self.created.insert(meta.id.clone());
        self.document(&meta, body, None)
    }

    /// Stages new text for a page. `reviewed` is the version the GM saw.
    fn update(&mut self, meta: &ElementMeta, body: &str, reviewed: &str) -> Result<(), String> {
        let old = fs::read(self.root.join(&meta.path)).map_err(|_| CHANGED)?;
        if std::str::from_utf8(&old).map(elements::version_of).ok() != Some(reviewed.to_owned()) {
            return Err(CHANGED.into());
        }
        self.document(meta, body, Some(&old))
    }

    /// Stages new contents for a file that is not a page. `reviewed` is the
    /// SHA-256 of what the GM saw.
    fn replace(&mut self, path: String, bytes: &[u8], reviewed: &str) -> Result<(), String> {
        let old = fs::read(self.root.join(&path)).map_err(|_| CHANGED)?;
        if sha256(&old) != reviewed {
            return Err(CHANGED.into());
        }
        self.stage(path, bytes, Some(&old))
    }

    fn record(&mut self, record: &Record) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(record).map_err(save_error)?;
        let path = record.path();
        let old = fs::read(self.root.join(&path)).ok();
        self.stage(path, &bytes, old.as_deref())
    }

    /// Puts the staged files on disk. A power cut could otherwise leave an
    /// empty file where the list says a complete one is waiting.
    fn flush(&self) -> io::Result<()> {
        let (dir, moves, next) = (&self.dir, &self.moves, AtomicUsize::new(0));
        let work = || -> io::Result<()> {
            while let Some(item) = moves.get(next.fetch_add(1, Ordering::Relaxed)) {
                fs::OpenOptions::new()
                    .write(true)
                    .open(dir.join(&item.from))?
                    .sync_all()?;
            }
            Ok(())
        };
        // Several at once, as a large vault has thousands.
        std::thread::scope(|scope| {
            let all: Vec<_> = (0..FLUSHERS).map(|_| scope.spawn(work)).collect();
            all.into_iter().try_for_each(|one| {
                one.join()
                    .unwrap_or_else(|_| Err(io::Error::other("a file could not be saved")))
            })
        })
    }

    /// Publishes everything or nothing. `campaign_id` is the campaign the
    /// batch was reviewed for.
    fn commit(mut self, state: &AppState, campaign_id: &str) -> Result<(), String> {
        // What recovery would refuse is never started.
        if let Some(item) = self.moves.iter().find(|item| !allowed(item)) {
            return Err(format!(
                "An import cannot write to {}. Rename that file and try again. Nothing was imported.",
                item.to
            ));
        }
        self.flush().map_err(save_error)?;
        let _running = COMMIT.lock().map_err(|_| "Import unavailable.")?;
        let mut guard = state.lock().map_err(|e| e.to_string())?;
        let open = guard
            .as_mut()
            .filter(|o| o.meta.id == campaign_id && o.root == self.root)
            .ok_or("Another campaign is open. Nothing was imported.")?;
        if super::campaign::read_meta(&self.root).map(|m| m.id).ok() != Some(campaign_id.into()) {
            return Err(CHANGED.into());
        }
        for page in &self.pages {
            let id = &page.summary.meta.id;
            if self.created.contains(id) == open.index.contains_key(id)
                || open
                    .fog_edits
                    .get(id)
                    .is_some_and(super::fog::Editing::active)
            {
                return Err(CHANGED.into());
            }
        }
        for item in &self.moves {
            let target = self.root.join(&item.to);
            let expected = item.previous.as_ref().map(|p| p.sha256.clone());
            if expected.is_none() && target.symlink_metadata().is_ok()
                || expected.is_some() && digest(&target) != expected
            {
                return Err(CHANGED.into());
            }
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(save_error)?;
            }
        }
        let manifest = serde_json::to_vec(&Manifest {
            version: 1,
            moves: self.moves.clone(),
        })
        .map_err(save_error)?;
        // Named only once complete, so a crash here leaves no half list.
        let pending = self.dir.join("commit.tmp");
        let saved = fs::File::create_new(&pending).and_then(|mut file| {
            file.write_all(&manifest)?;
            file.sync_all()
        });
        saved
            .and_then(|()| fs::rename(&pending, self.dir.join(MANIFEST)))
            .map_err(save_error)?;
        elements::sync_dir(&self.dir);

        let mut done = Vec::new();
        for (n, item) in self.moves.iter().enumerate() {
            let moved = match fault(n) {
                Some(Fault::Crash) => return Err("stopped".into()),
                Some(Fault::Error) => Err(io::Error::other("test")),
                None => publish(&self.root, &self.dir, item),
            };
            if let Err(e) = moved {
                return Err(if undo(&self.root, &self.dir, &done) {
                    let _ = fs::remove_file(self.dir.join(MANIFEST));
                    format!("{} Nothing was imported.", save_error(e))
                } else {
                    format!(
                        "{} Some files are still in place. Close and reopen the campaign to finish the import.",
                        save_error(e)
                    )
                });
            }
            done.push(item);
        }
        if let Some(Fault::Crash) = fault(self.moves.len()) {
            return Err("stopped".into());
        }
        settle(&self.root, &self.moves);
        clear(&self.dir);

        let mut note = DiskChanges::list();
        let under = |dirs: &[&str]| {
            self.moves
                .iter()
                .any(|item| dirs.iter().any(|dir| item.to.starts_with(dir)))
        };
        let media = under(&["screen-media/", "assets/screen/"]);
        note.scenes_changed = media || under(&["scenes/"]);
        note.scene_files_only = note.scenes_changed && !media;
        note.scene_layouts_only = note.scene_files_only;
        for page in self.pages.drain(..) {
            let path = self.root.join(&page.summary.meta.path);
            let id = page.summary.meta.id.clone();
            note.element_ids.push(id.clone());
            note.versions.insert(id.clone(), page.version.clone());
            open.seen.insert(path.clone(), page.version.clone());
            open.index.insert(id.clone(), path);
            open.table_index.insert(id, page);
        }
        drop(guard);
        state.bump_with(note);
        Ok(())
    }
}

/// Puts the renames on disk, new folders included, before the list goes.
fn settle(root: &Path, moves: &[Move]) {
    let mut dirs = HashSet::new();
    for item in moves {
        let mut dir = Path::new(&item.to).parent();
        while let Some(path) = dir.filter(|path| dirs.insert(path.to_owned())) {
            elements::sync_dir(&root.join(path));
            dir = path.parent();
        }
    }
}

/// Removes a finished or abandoned staging folder. The list goes first: a
/// folder without one is safe to delete.
fn clear(dir: &Path) {
    if fs::remove_file(dir.join(MANIFEST)).is_ok() || !dir.join(MANIFEST).exists() {
        let _ = fs::remove_dir_all(dir);
    }
}

fn publish(root: &Path, dir: &Path, item: &Move) -> io::Result<()> {
    let (from, to) = (dir.join(&item.from), root.join(&item.to));
    if item.previous.is_some() {
        fs::rename(from, to)
    } else {
        rename_new(&from, &to)
    }
}

/// A rename that fails when something already has the new name.
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    let temp = tempfile::TempPath::try_from_path(from)?;
    temp.persist_noclobber(to).map_err(|e| {
        // The staged file is still needed. Do not let its guard delete it.
        let _ = e.path.keep();
        e.error
    })
}

/// Reverses completed moves, latest first. Files changed since by another
/// program are left alone and reported as a failure.
fn undo(root: &Path, dir: &Path, done: &[&Move]) -> bool {
    let mut clean = true;
    for item in done.iter().rev() {
        let to = root.join(&item.to);
        let undone = digest(&to).as_ref() == Some(&item.sha256)
            && match &item.previous {
                Some(old) => {
                    fs::copy(&to, dir.join(&item.from)).is_ok()
                        && fs::rename(dir.join(&old.file), &to).is_ok()
                }
                None => rename_new(&to, &dir.join(&item.from)).is_ok(),
            };
        clean &= undone;
    }
    clean
}

#[derive(Clone, Copy)]
#[allow(dead_code)]
enum Fault {
    Error,
    Crash,
}

#[cfg(not(test))]
fn fault(_: usize) -> Option<Fault> {
    None
}

#[cfg(test)]
thread_local! {
    static FAULT: std::cell::Cell<Option<(usize, Fault)>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn fault(at: usize) -> Option<Fault> {
    FAULT.get().filter(|(n, _)| *n == at).map(|(_, f)| f)
}

/// Whether `path` is an import's staging folder. Backups leave them out.
pub(super) fn is_staging(root: &Path, path: &Path) -> bool {
    path.parent().is_some_and(|p| p == root.join(DIR))
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix(STAGE))
            .is_some_and(looks_like_uuid)
}

fn staging(root: &Path) -> Vec<PathBuf> {
    if !real(&root.join(DIR), true) {
        return Vec::new();
    }
    fs::read_dir(root.join(DIR))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| is_staging(root, path) && real(path, true))
        .collect()
}

/// A list read back from disk may have been changed by hand. Accept only
/// the places an import writes to.
fn allowed(item: &Move) -> bool {
    let plain = |name: &str| {
        !name.is_empty()
            && name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    };
    let staged = |name: &str, ext: &str| {
        name.strip_suffix(ext)
            .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
    };
    // A page that is updated keeps the file name it has, which the GM or
    // another program may have chosen. One name each, never a way out.
    let own = |name: &str| {
        !name.is_empty()
            && !name.ends_with(['.', ' '])
            && !name.contains('\\')
            && !(cfg!(windows) && name.contains(':'))
    };
    let updated = item.previous.is_some();
    let parts: Vec<&str> = item.to.split('/').collect();
    let target = match parts[..] {
        ["elements", kind, file] if updated => own(kind) && own(file) && file.ends_with(".md"),
        ["scenes", file] if updated => own(file) && file.ends_with(".md"),
        ["elements", kind, file] => plain(kind) && file.strip_suffix(".md").is_some_and(plain),
        ["assets", "images" | "docs", file] => file.split_once('.').is_some_and(|(stem, ext)| {
            plain(stem)
                && (matches!(ext, "png" | "jpg" | "webp" | "gif" | "pdf")
                    || ext == "txt" && parts[1] == "docs")
        }),
        // Adventure packs also bring map pictures and a PDF's own text.
        ["assets", "maps", file] => file.split_once('.').is_some_and(|(stem, ext)| {
            plain(stem) && matches!(ext, "png" | "jpg" | "webp" | "gif")
        }),
        // And scenes with their pictures.
        ["scenes", file] => file.strip_suffix(".md").is_some_and(plain),
        ["screen-media", file] => file.strip_suffix(".md").is_some_and(looks_like_uuid),
        ["assets", "screen", file] => file.split_once('.').is_some_and(|(stem, ext)| {
            looks_like_uuid(stem) && matches!(ext, "png" | "jpg" | "mp4")
        }),
        ["screen-media", "cuts", clip, file] => file.split_once('.').is_some_and(|(cut, ext)| {
            looks_like_uuid(clip)
                && looks_like_uuid(cut)
                && matches!(ext, "md" | "video.json" | "audio.json")
        }),
        ["assets", "screen", "prepared", clip, file] => {
            file.split_once('.').is_some_and(|(cut, ext)| {
                looks_like_uuid(clip)
                    && looks_like_uuid(cut)
                    && matches!(ext, "video.mp4" | "audio.mp4" | "poster.jpg")
            })
        }
        [DIR, file] => file.strip_suffix(".json").is_some_and(looks_like_uuid),
        _ => false,
    };
    target
        && staged(&item.from, ".new")
        && item
            .previous
            .as_ref()
            .is_none_or(|p| staged(&p.file, ".old"))
}

fn manifest(dir: &Path) -> Option<Vec<Move>> {
    let path = dir.join(MANIFEST);
    if !real(&path, false) {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(MANIFEST_LIMIT)
        .read_to_end(&mut bytes)
        .ok()?;
    let manifest: Manifest = serde_json::from_slice(&bytes).ok()?;
    (manifest.version == 1 && manifest.moves.iter().all(allowed)).then_some(manifest.moves)
}

/// Finishes one interrupted commit, or changes nothing and names the files
/// that no longer match.
fn finish(root: &Path, dir: &Path) -> Result<(), Vec<String>> {
    let moves = manifest(dir).ok_or_else(|| vec![MANIFEST.to_owned()])?;
    let mut left = Vec::new();
    let mut wrong = Vec::new();
    for item in &moves {
        let to = root.join(&item.to);
        let parent = to.parent().filter(|p| p.exists());
        if parent.is_some_and(|p| !real(p, true)) {
            wrong.push(item.to.clone());
            continue;
        }
        let now = digest(&to);
        if now.as_ref() == Some(&item.sha256) {
            continue;
        }
        let waiting = digest(&dir.join(&item.from)).as_ref() == Some(&item.sha256);
        let untouched = match &item.previous {
            Some(old) => now.as_ref() == Some(&old.sha256),
            None => to.symlink_metadata().is_err(),
        };
        if waiting && untouched {
            left.push(item);
        } else {
            wrong.push(item.to.clone());
        }
    }
    if !wrong.is_empty() {
        return Err(wrong);
    }
    for item in left {
        if let Some(parent) = root.join(&item.to).parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Anything not moved now is tried again on the next open.
        publish(root, dir, item).map_err(|_| vec![item.to.clone()])?;
    }
    settle(root, &moves);
    clear(dir);
    Ok(())
}

/// Runs before a campaign is indexed. Removes staging that never reached
/// its commit and finishes commits that did.
pub(super) fn recover(root: &Path) {
    let Ok(_running) = COMMIT.lock() else { return };
    for dir in staging(root) {
        if dir.join(MANIFEST).symlink_metadata().is_err() {
            clear(&dir);
        } else if let Err(files) = finish(root, &dir) {
            eprintln!("import: {} file(s) need attention", files.len());
        }
    }
}

fn interrupted(root: &Path) -> Vec<Interrupted> {
    let Ok(_running) = COMMIT.lock() else {
        return Vec::new();
    };
    staging(root)
        .into_iter()
        .filter(|dir| dir.join(MANIFEST).symlink_metadata().is_ok())
        .map(|dir| {
            let changed = |item: &Move| {
                let now = digest(&root.join(&item.to));
                now.as_ref() != Some(&item.sha256)
            };
            Interrupted {
                folder: elements::relative(root, &dir),
                files: match manifest(&dir) {
                    Some(moves) => moves
                        .iter()
                        .filter(|item| changed(item))
                        .map(|item| item.to.clone())
                        .take(50)
                        .collect(),
                    None => vec![MANIFEST.to_owned()],
                },
            }
        })
        .collect()
}

/// Refuses an import that would leave the campaign's drive full.
fn check_space(root: &Path, needed: u64) -> Result<(), String> {
    match super::upgrade::free_space(root) {
        Ok(free) if free < needed.saturating_add(SPARE_BYTES) => Err(format!(
            "The campaign's drive needs {} MB free for this import and has {} MB.",
            needed.saturating_add(SPARE_BYTES).div_ceil(1024 * 1024),
            free / (1024 * 1024)
        )),
        // Not every network share reports its free space.
        _ => Ok(()),
    }
}
