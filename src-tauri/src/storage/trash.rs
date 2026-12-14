//! Recently deleted elements.
//!
//! Deleting an element moves its unmodified Markdown to
//! `<campaign>/.trash/<folder>/<slug>.md` and records its deletion time and
//! original path in a sibling `.md.json`. Restoring puts the original file
//! back under `elements/`, so every link to it works again. Files deleted
//! more than [`KEEP_DAYS`] ago are removed when the campaign is opened.
//!
//! The folder sits beside `elements/`, so the element scan, search and
//! table never see what is in it.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use super::campaign::ELEMENTS_DIR;
use super::elements;
use super::error::StorageError;
use super::model::{Element, ElementSummary, now_rfc3339};
use super::slug::slugify;

pub const TRASH_DIR: &str = ".trash";

/// How long a deleted element is kept before [`prune`] removes it for good.
pub const KEEP_DAYS: i64 = 30;

const DELETED_AT: &str = "deletedAt";
const DELETED_FROM: &str = "deletedFrom";

/// A deleted element as the "Recently deleted" list shows it. Its `path` is
/// the file's place under `.trash/`; `deleted_from` is where it came from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedElement {
    #[serde(flatten)]
    pub summary: ElementSummary,
    pub deleted_at: String,
    pub deleted_from: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashMetadata {
    deleted_at: String,
    deleted_from: String,
}

impl TrashMetadata {
    fn summarize(&self, element: &Element) -> TrashedElement {
        let mut summary = element.summary();
        // These names belong to the list entry on the wire. The Markdown
        // still retains any custom fields with those names.
        summary.meta.extra.remove(DELETED_AT);
        summary.meta.extra.remove(DELETED_FROM);
        TrashedElement {
            summary,
            deleted_at: self.deleted_at.clone(),
            deleted_from: self.deleted_from.clone(),
        }
    }
}

struct Entry {
    path: PathBuf,
    element: Element,
    metadata: TrashMetadata,
    legacy: bool,
}

/// Only use one plain path component, even for paths written on another OS.
fn plain_component(name: &str) -> bool {
    !name.contains(['/', '\\', ':'])
        && matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        )
}

fn original_location(relative: &str) -> Option<(&str, &str)> {
    let mut parts = relative.split('/');
    if parts.next()? != ELEMENTS_DIR {
        return None;
    }
    let folder = parts.next()?;
    let file = parts.next()?;
    (parts.next().is_none()
        && plain_component(folder)
        && plain_component(file)
        && file.ends_with(".md"))
    .then_some((folder, file))
}

/// Only use real directories at the expected location. In particular, a
/// linked kind folder must not send a trash operation outside the campaign.
fn directory(parent: &Path, name: &str, create: bool) -> Result<PathBuf, StorageError> {
    let path = parent.join(name);
    if create {
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(StorageError::io(&path, e)),
        }
    }
    let actual_parent = fs::canonicalize(parent).map_err(|e| StorageError::io(parent, e))?;
    let actual_path = fs::canonicalize(&path).map_err(|e| StorageError::io(&path, e))?;
    let kind = fs::symlink_metadata(&path)
        .map_err(|e| StorageError::io(&path, e))?
        .file_type();
    if !kind.is_dir() || actual_path != actual_parent.join(name) {
        return Err(StorageError::InvalidInput(format!(
            "expected a directory inside the campaign: {}",
            path.display()
        )));
    }
    Ok(path)
}

fn sidecar(path: &Path) -> PathBuf {
    path.with_extension("md.json")
}

fn read_metadata(path: &Path, element: &Element) -> Result<(TrashMetadata, bool), StorageError> {
    let sidecar = sidecar(path);
    match fs::symlink_metadata(&sidecar) {
        Ok(meta) if meta.is_file() => {
            let bytes = fs::read(&sidecar).map_err(|e| StorageError::io(&sidecar, e))?;
            return Ok((serde_json::from_slice(&bytes)?, false));
        }
        Ok(_) => {
            return Err(StorageError::InvalidInput(format!(
                "expected a trash metadata file: {}",
                sidecar.display()
            )));
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(StorageError::io(&sidecar, e)),
    }
    // Old app-generated trash stored both fields in the Markdown. Files put
    // here by hand can have neither field; restore those without rewriting.
    let extra = &element.meta.extra;
    if let (Some(at), Some(from)) = (
        extra.get(DELETED_AT).and_then(|value| value.as_str()),
        extra.get(DELETED_FROM).and_then(|value| value.as_str()),
    ) && DateTime::parse_from_rfc3339(at).is_ok()
    {
        return Ok((
            TrashMetadata {
                deleted_at: at.to_owned(),
                deleted_from: from.to_owned(),
            },
            true,
        ));
    }
    Ok((TrashMetadata::default(), false))
}

/// The file stem to reuse for a moved file: its current one, else the name.
fn stem_of(path: &Path, name: &str) -> String {
    let mut stem = slugify(path.file_stem().and_then(|s| s.to_str()).unwrap_or(name));
    // Leave space for a collision suffix and the `.md.json` extension.
    stem.truncate(220);
    stem
}

fn absent(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err()
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), StorageError> {
    let dir = path
        .parent()
        .expect("managed files have a parent directory");
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| StorageError::io(dir, e))?;
    temp.write_all(bytes)
        .map_err(|e| StorageError::io(path, e))?;
    temp.persist_noclobber(path)
        .map_err(|e| StorageError::io(path, e.error))?;
    Ok(())
}

fn move_document(from: &Path, to: &Path, document: &str) -> Result<(), StorageError> {
    write_new(to, document.as_bytes())?;
    // The destination is complete before the source goes. A failed removal
    // rolls back the new copy so the caller can retry with the same source.
    if let Err(e) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(StorageError::io(from, e));
    }
    Ok(())
}

/// Moves the element at `path` into the trash.
pub fn delete(root: &Path, path: &Path) -> Result<(), StorageError> {
    let original = elements::relative(root, path);
    let (folder, file) = original_location(&original)
        .ok_or_else(|| StorageError::InvalidInput(format!("invalid element path: {original}")))?;
    let original_dir = directory(&directory(root, ELEMENTS_DIR, false)?, folder, false)?;
    if original_dir.join(file) != path
        || !fs::symlink_metadata(path)
            .map_err(|e| StorageError::io(path, e))?
            .is_file()
    {
        return Err(StorageError::InvalidInput(format!(
            "invalid element file: {original}"
        )));
    }
    let document = fs::read_to_string(path).map_err(|e| StorageError::io(path, e))?;
    let element = elements::parse(root, path, &document)?;
    let dir = directory(&directory(root, TRASH_DIR, true)?, folder, true)?;
    let target = elements::unique_path_where(&dir, &stem_of(path, &element.meta.name), |path| {
        absent(path) && absent(&sidecar(path))
    });

    let metadata = TrashMetadata {
        deleted_at: now_rfc3339(),
        deleted_from: original,
    };
    let metadata_path = sidecar(&target);
    // Write the metadata first. A crash may leave a metadata file without
    // Markdown, which the list ignores and future deletes won't reuse.
    write_new(&metadata_path, &serde_json::to_vec_pretty(&metadata)?)?;
    if let Err(e) = move_document(path, &target, &document) {
        if absent(&target) {
            let _ = fs::remove_file(&metadata_path);
        }
        return Err(e);
    }
    Ok(())
}

/// Every readable element file under `.trash/<folder>/`, with its path.
fn walk(root: &Path) -> Result<Vec<Entry>, StorageError> {
    let mut out = Vec::new();
    if fs::symlink_metadata(root.join(TRASH_DIR)).is_err_and(|e| e.kind() == ErrorKind::NotFound) {
        return Ok(out);
    }
    let dir = directory(root, TRASH_DIR, false)?;
    for entry in WalkDir::new(&dir)
        .min_depth(2)
        .max_depth(2)
        .sort_by_file_name()
    {
        let entry = entry.map_err(|e| StorageError::io(dir.clone(), std::io::Error::other(e)))?;
        let path = entry.path();
        let is_markdown = path.extension().and_then(|e| e.to_str()) == Some("md");
        if !entry.file_type().is_file() || !is_markdown {
            continue;
        }
        let Some(folder) = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|n| n.to_str())
            .filter(|name| plain_component(name))
        else {
            continue;
        };
        directory(&dir, folder, false)?;
        match elements::read(root, path) {
            Ok(element) => {
                let (metadata, legacy) = read_metadata(path, &element)?;
                out.push(Entry {
                    path: path.to_owned(),
                    element,
                    metadata,
                    legacy,
                });
            }
            // A stray or half-written file is not an element; leave it be.
            Err(StorageError::InvalidFrontmatter { .. }) => continue,
            Err(other) => return Err(other),
        }
    }
    Ok(out)
}

/// Deleted elements, most recently deleted first.
pub fn list(root: &Path) -> Result<Vec<TrashedElement>, StorageError> {
    let mut out: Vec<TrashedElement> = walk(root)?
        .iter()
        .map(|entry| entry.metadata.summarize(&entry.element))
        .collect();
    out.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| a.summary.meta.name.cmp(&b.summary.meta.name))
    });
    Ok(out)
}

fn find(root: &Path, id: &str) -> Result<Entry, StorageError> {
    walk(root)?
        .into_iter()
        .find(|entry| entry.element.meta.id == id)
        .ok_or_else(|| StorageError::ElementNotFound(id.to_owned()))
}

/// Puts a deleted element back under `elements/`, at its old file name when
/// that is still free, with its id, frontmatter and body as they were.
pub fn restore(
    root: &Path,
    id: &str,
    check: impl FnOnce(&super::Extra) -> Result<(), StorageError>,
) -> Result<Element, StorageError> {
    let Entry {
        path: trashed,
        mut element,
        metadata,
        legacy,
    } = find(root, id)?;
    check(&element.meta.extra)?;
    let (folder, original_file) = match original_location(&metadata.deleted_from) {
        Some((folder, file)) => (folder, Some(file)),
        None => {
            // A hand-moved file or invalid legacy location goes back to
            // the folder it actually occupied inside the trash.
            let folder = trashed
                .parent()
                .and_then(Path::file_name)
                .and_then(|n| n.to_str())
                .expect("the trash walker only returns files with a plain folder name");
            (folder, None)
        }
    };
    let dir = directory(&directory(root, ELEMENTS_DIR, true)?, folder, true)?;
    let target = original_file
        .map(|file| dir.join(file))
        .filter(|p| absent(p))
        .unwrap_or_else(|| {
            elements::unique_path_where(&dir, &stem_of(&trashed, &element.meta.name), absent)
        });

    let mut document = fs::read_to_string(&trashed).map_err(|e| StorageError::io(&trashed, e))?;
    if elements::version_of(&document) != element.version {
        return Err(StorageError::Conflict(id.to_owned()));
    }
    if legacy {
        element.meta.extra.remove(DELETED_AT);
        element.meta.extra.remove(DELETED_FROM);
        document = elements::document(&element.meta, &element.body)?;
        element.version = elements::version_of(&document);
    }
    move_document(&trashed, &target, &document)?;
    tidy(&trashed);
    element.meta.path = elements::relative(root, &target);
    Ok(element)
}

/// Removes a deleted element for good.
pub fn purge(root: &Path, id: &str) -> Result<(), StorageError> {
    let path = find(root, id)?.path;
    fs::remove_file(&path).map_err(|e| StorageError::io(&path, e))?;
    tidy(&path);
    Ok(())
}

/// Removes elements deleted more than `keep` ago. Returns how many went.
pub fn prune(root: &Path, keep: Duration) -> Result<usize, StorageError> {
    let cutoff = Utc::now() - keep;
    let mut removed = 0;
    for Entry { path, metadata, .. } in walk(root)? {
        let deleted_at =
            DateTime::parse_from_rfc3339(&metadata.deleted_at).map(|t| t.with_timezone(&Utc));
        // A file put here by hand, without a date, counts from its last write.
        let deleted_at = match deleted_at {
            Ok(t) => t,
            Err(_) => match fs::metadata(&path).and_then(|m| m.modified()) {
                Ok(mtime) => DateTime::<Utc>::from(mtime),
                Err(_) => continue,
            },
        };
        if deleted_at < cutoff {
            fs::remove_file(&path).map_err(|e| StorageError::io(&path, e))?;
            tidy(&path);
            removed += 1;
        }
    }
    Ok(removed)
}

/// Drops metadata for a removed file, then the kind folder if it is empty.
/// A leftover metadata file is safe to ignore.
fn tidy(removed: &Path) {
    let _ = fs::remove_file(sidecar(removed));
    if let Some(dir) = removed.parent() {
        let _ = fs::remove_dir(dir);
    }
}
