use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use walkdir::WalkDir;

use super::campaign::ELEMENTS_DIR;
use super::error::StorageError;
use super::frontmatter;
use super::links::extract_links;
use super::model::{Element, ElementMeta, Extra, SaveElementInput, new_id, now_rfc3339};
use super::side_by_side::side_by_side;
use super::slug::{file_stem, slugify};
use crate::table::share::last_public_change;

#[cfg(test)]
thread_local! {
    /// How often this thread has read every page.
    pub(super) static VISITS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How many pages are held at once. A campaign can have thousands.
const PAGES_AT_ONCE: usize = 256;

/// A file a scan left out because it could not be read or understood. It
/// stays on disk untouched and is listed for the GM, never for players.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    /// Relative to the campaign folder, with forward slashes.
    pub path: String,
    pub reason: String,
}

impl SkippedFile {
    pub(super) fn at(root: &Path, path: &Path, reason: impl Into<String>) -> Self {
        Self {
            path: relative(root, path),
            reason: reason.into(),
        }
    }
}

const NO_FRONTMATTER: &str = "missing frontmatter block";

fn unreadable(error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::InvalidData {
        "The text is not valid UTF-8.".into()
    } else {
        format!("The file could not be read: {error}")
    }
}

/// What a walk had to leave out.
pub(super) struct Left {
    pub files: Vec<SkippedFile>,
    /// Pages that may be a second copy of a skipped one, by lower-case ID.
    /// A sync tool can leave an old copy beside a file it damaged or holds,
    /// from when the page was still shared. Nobody can tell which is right,
    /// so players get neither, as with any two files of one ID.
    pub copies: HashSet<String>,
}

/// Stands for a skipped file where copies of a page are counted: its ID, and
/// nothing anybody may see.
pub(super) fn unreadable_copy(id: String) -> Element {
    Element {
        meta: ElementMeta {
            id,
            kind: String::new(),
            name: String::new(),
            tags: Vec::new(),
            created_at: String::new(),
            updated_at: String::new(),
            player_updated_at: None,
            path: String::new(),
            extra: Extra::new(),
        },
        links: Vec::new(),
        body: String::new(),
        version: String::new(),
    }
}

/// The ID a skipped file names in its header, when that much can be read.
fn claimed_id(path: &Path) -> Option<String> {
    let mut head = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(64 * 1024)
        .read_to_end(&mut head)
        .ok()?;
    let head = String::from_utf8_lossy(&head);
    let mut lines = head.lines();
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let id = lines
        .take_while(|line| line.trim_end() != "---")
        .find_map(|line| line.strip_prefix("id:"))?
        .trim()
        .trim_matches(['"', '\'']);
    (!id.is_empty()).then(|| id.to_ascii_lowercase())
}

/// Whether one file name is the other with something added, as in
/// "mayor (conflicted copy).md" or "mayor.sync-conflict-20261227.md".
fn named_alike(a: &Path, b: &Path) -> bool {
    let stem = |path: &Path| Some(path.file_stem()?.to_str()?.to_lowercase());
    let (Some(a_stem), Some(b_stem)) = (stem(a), stem(b)) else {
        return false;
    };
    let extends = |long: &str, short: &str| {
        long.strip_prefix(short)
            .is_some_and(|rest| !rest.starts_with(char::is_alphanumeric))
    };
    a.parent() == b.parent() && (extends(&a_stem, &b_stem) || extends(&b_stem, &a_stem))
}

/// Visit the same set of live Markdown files for indexing and duplicate checks.
pub(super) fn visit(
    root: &Path,
    inspect: impl FnMut(&Path, Element) -> Result<(), StorageError>,
) -> Result<(), StorageError> {
    visit_reporting(root, inspect).map(|_| ())
}

/// As [`visit`], and returns the files it had to leave out. One bad file must
/// not hide every other page, so only `inspect` itself can stop the walk.
pub(super) fn visit_reporting(
    root: &Path,
    mut inspect: impl FnMut(&Path, Element) -> Result<(), StorageError>,
) -> Result<Left, StorageError> {
    #[cfg(test)]
    VISITS.set(VISITS.get() + 1);
    let mut skipped = Vec::new();
    let mut copies = HashSet::new();
    let dir = root.join(ELEMENTS_DIR);
    if !dir.is_dir() {
        return Ok(Left {
            files: skipped,
            copies,
        });
    }
    let mut seen = Vec::new();

    let mut inspect_all = |paths: &mut Vec<PathBuf>, skipped: &mut Vec<SkippedFile>| {
        let pages = side_by_side(paths, 8, |path| read(root, path));
        for (path, page) in paths.iter().zip(pages) {
            match page {
                Ok(element) => {
                    seen.push((path.clone(), element.meta.id.to_ascii_lowercase()));
                    inspect(path, element)?;
                }
                // The user may keep a stray Markdown file in the folder. It
                // was never a page, so it is not worth a notice.
                Err(StorageError::InvalidFrontmatter { reason, .. })
                    if reason == NO_FRONTMATTER => {}
                Err(StorageError::InvalidFrontmatter { reason, .. }) => {
                    skipped.push(SkippedFile::at(
                        root,
                        path,
                        format!("The page header could not be read: {reason}"),
                    ));
                }
                // Deleted between the walk and the read: gone, not skipped.
                Err(StorageError::Io { source, .. })
                    if source.kind() == std::io::ErrorKind::NotFound => {}
                Err(StorageError::Io { source, .. }) => {
                    skipped.push(SkippedFile::at(root, path, unreadable(&source)));
                }
                Err(other) => return Err(other),
            }
        }
        paths.clear();
        Ok(())
    };
    let mut paths = Vec::new();
    for entry in WalkDir::new(&dir)
        .min_depth(2)
        .max_depth(2)
        .sort_by_file_name()
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => {
                let reason = e
                    .io_error()
                    .map_or_else(|| format!("The file could not be read: {e}"), unreadable);
                skipped.push(SkippedFile::at(root, e.path().unwrap_or(&dir), reason));
                continue;
            }
        };
        let is_markdown = entry.path().extension().and_then(|e| e.to_str()) == Some("md");
        if !entry.file_type().is_file() || !is_markdown {
            continue;
        }
        paths.push(entry.into_path());
        if paths.len() == PAGES_AT_ONCE {
            inspect_all(&mut paths, &mut skipped)?;
        }
    }
    inspect_all(&mut paths, &mut skipped)?;
    for file in &skipped {
        let path = root.join(&file.path);
        let claimed = claimed_id(&path);
        let twins = seen.iter().filter(|(other, id)| match &claimed {
            Some(claimed) => id == claimed,
            None => named_alike(&path, other),
        });
        copies.extend(twins.map(|(_, id)| id.clone()));
    }
    Ok(Left {
        files: skipped,
        copies,
    })
}

/// The index only shows one path per ID. Before moving a file to or from
/// trash, look for a second live copy even if the watcher hasn't run yet.
pub fn check_unique(root: &Path, id: &str, current: Option<&Path>) -> Result<(), StorageError> {
    visit(root, |path, element| {
        if element.meta.id == id && current != Some(path) {
            return Err(StorageError::InvalidInput(format!(
                "Another file has this element's ID ({}). Reconcile the copies before deleting or restoring.",
                element.meta.path
            )));
        }
        if current == Some(path) && element.meta.id != id {
            return Err(StorageError::Conflict(id.to_owned()));
        }
        Ok(())
    })
}

pub struct Scan {
    pub entries: Vec<super::TableEntry>,
    /// element id -> absolute path of its Markdown file
    pub index: HashMap<String, PathBuf>,
    pub skipped: Vec<SkippedFile>,
}

/// Walks `elements/` and returns every element's metadata, an id -> path
/// index and the files that could not be read.
pub fn scan(root: &Path) -> Result<Scan, StorageError> {
    let mut summaries = Vec::new();
    let mut index = HashMap::<String, PathBuf>::new();
    let mut ids = std::collections::HashSet::new();
    let mut duplicates = std::collections::HashSet::new();
    let left = visit_reporting(root, |path, element| {
        let key = element.meta.id.to_ascii_lowercase();
        if !ids.insert(key.clone()) {
            duplicates.insert(key);
        }
        // Prefer the shorter filename over a sync client's conflict copy.
        if let Some(other) = index.get(&element.meta.id) {
            if file_name_len(other) <= file_name_len(path) {
                return Ok(());
            }
            summaries.retain(|s: &super::TableEntry| s.summary.meta.id != element.meta.id);
        }
        index.insert(element.meta.id.clone(), path.to_path_buf());
        summaries.push(super::TableEntry::at(root, &element));
        Ok(())
    })?;

    for entry in &mut summaries {
        let id = entry.summary.meta.id.to_ascii_lowercase();
        entry.duplicate = duplicates.contains(&id) || left.copies.contains(&id);
    }
    summaries.sort_by(|a, b| {
        a.summary
            .meta
            .kind
            .cmp(&b.summary.meta.kind)
            .then_with(|| a.summary.meta.name.cmp(&b.summary.meta.name))
    });
    Ok(Scan {
        entries: summaries,
        index,
        skipped: left.files,
    })
}

fn file_name_len(path: &Path) -> usize {
    path.file_name().map_or(usize::MAX, |n| n.len())
}

pub fn read(root: &Path, path: &Path) -> Result<Element, StorageError> {
    let text = fs::read_to_string(path).map_err(|e| StorageError::io(path, e))?;
    parse(root, path, &text)
}

pub(super) fn parse(root: &Path, path: &Path, text: &str) -> Result<Element, StorageError> {
    let (yaml, body) =
        frontmatter::split(text).ok_or_else(|| StorageError::InvalidFrontmatter {
            path: path.to_path_buf(),
            reason: NO_FRONTMATTER.into(),
        })?;
    let mut meta: ElementMeta =
        serde_yaml_ng::from_str(yaml).map_err(|e| StorageError::InvalidFrontmatter {
            path: path.to_path_buf(),
            reason: e.to_string(),
        })?;
    meta.path = relative(root, path);
    Ok(Element {
        meta,
        links: extract_links(body),
        body: body.to_owned(),
        version: version_of(text),
    })
}

/// Fingerprint of a file's exact text. Two reads of an unchanged file give
/// the same version; any edit, by this app or anything else, changes it.
pub fn version_of(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Frontmatter keys owned by `ElementMeta` or derived at runtime. They are
/// stripped from `extra` so a caller can never produce duplicate YAML keys.
const RESERVED_KEYS: [&str; 11] = [
    "id",
    "type",
    "name",
    "tags",
    "createdAt",
    "updatedAt",
    "playerUpdatedAt",
    "path",
    "links",
    "body",
    "version",
];

fn sanitize_extra(mut extra: Extra) -> Extra {
    for key in RESERVED_KEYS {
        extra.remove(key);
    }
    extra
}

pub fn create(
    root: &Path,
    kind: &str,
    name: &str,
    extra: Option<Extra>,
) -> Result<Element, StorageError> {
    let body = format!("# {}\n", name.trim());
    create_as(root, &new_id(), kind, name, &body, extra)
}

/// Creates a page with an id and body chosen beforehand, for a write that
/// must be repeatable. The caller has checked that the id is free.
pub(super) fn create_as(
    root: &Path,
    id: &str,
    kind: &str,
    name: &str,
    body: &str,
    extra: Option<Extra>,
) -> Result<Element, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidInput("element name is empty".into()));
    }
    let kind_slug = slugify(kind);
    let dir = root.join(ELEMENTS_DIR).join(&kind_slug);
    fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;

    let path = unique_path(&dir, &file_stem(name));
    let now = now_rfc3339();
    let meta = ElementMeta {
        id: id.to_owned(),
        kind: kind_slug,
        name: name.to_owned(),
        tags: Vec::new(),
        created_at: now.clone(),
        updated_at: now,
        player_updated_at: None,
        path: relative(root, &path),
        extra: sanitize_extra(extra.unwrap_or_default()),
    };
    let version = write(&path, &meta, body)?;
    Ok(Element {
        meta,
        links: extract_links(body),
        body: body.to_owned(),
        version,
    })
}

/// `public` holds the ids every player can see; see [`last_public_change`].
pub fn save(
    root: &Path,
    path: &Path,
    mut input: SaveElementInput,
    editing: bool,
    public: &HashSet<String>,
) -> Result<Element, StorageError> {
    let existing = read(root, path)?;
    // The caller edited the version it loaded. If the file has changed since
    // (a sync client brought in another device's edit, or another program
    // wrote it), refuse rather than silently overwrite that change.
    if let Some(base) = &input.base_version
        && *base != existing.version
    {
        return Err(StorageError::Conflict(existing.meta.id));
    }
    if input.id != existing.meta.id {
        return Err(StorageError::Conflict(input.id));
    }
    super::fog::guard(&existing, input.extra.as_mut(), editing)?;
    super::secrets::guard(&existing, input.extra.as_mut());
    let name = input.name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidInput("element name is empty".into()));
    }
    let mut meta = ElementMeta {
        name: name.to_owned(),
        tags: input
            .tags
            .into_iter()
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty())
            .collect(),
        updated_at: now_rfc3339(),
        extra: match input.extra {
            Some(extra) => sanitize_extra(extra),
            None => existing.meta.extra.clone(),
        },
        ..existing.meta.clone()
    };
    meta.player_updated_at = last_public_change(&existing, &meta, &input.body, public);
    let version = write(path, &meta, &input.body)?;
    Ok(Element {
        meta,
        links: extract_links(&input.body),
        body: input.body,
        version,
    })
}

/// Update only the frontmatter for a version-checked field edit. Keep the
/// original Markdown byte for byte, including deliberate leading blank lines.
pub(super) fn write_fields(
    root: &Path,
    path: &Path,
    page: &Element,
    extra: Extra,
    public: &HashSet<String>,
) -> Result<String, StorageError> {
    let (doc, version) = prepare_fields(page, extra, public)?;
    commit_fields(root, path, page, &doc, false).map_err(|failed| failed.error)?;
    Ok(version)
}

/// The whole file a field edit would write, and the version it would have.
pub(super) fn prepare_fields(
    page: &Element,
    extra: Extra,
    public: &HashSet<String>,
) -> Result<(String, String), StorageError> {
    let mut meta = page.meta.clone();
    meta.updated_at = now_rfc3339();
    meta.extra = extra;
    meta.player_updated_at = last_public_change(page, &meta, &page.body, public);
    let doc = exact_document(&meta, &page.body)?;
    let version = version_of(&doc);
    Ok((doc, version))
}

/// A field edit that was not saved.
pub(super) struct NotSaved {
    pub error: StorageError,
    /// It failed while replacing the file. On a network drive that can also
    /// mean the file was replaced and only the answer got lost.
    pub replacing: bool,
}

/// Replaces the file `page` was read from with `doc`, unless it changed
/// since. With `flush`, the new file is on disk before this returns.
pub(super) fn commit_fields(
    root: &Path,
    path: &Path,
    page: &Element,
    doc: &str,
    flush: bool,
) -> Result<(), NotSaved> {
    use std::io::Write;
    let refused = |error| NotSaved {
        error,
        replacing: false,
    };
    let dir = path.parent().unwrap_or(root);
    let mut temp =
        tempfile::NamedTempFile::new_in(dir).map_err(|e| refused(StorageError::io(path, e)))?;
    temp.write_all(doc.as_bytes())
        .and_then(|()| {
            if flush {
                temp.as_file().sync_all()
            } else {
                Ok(())
            }
        })
        .map_err(|e| refused(StorageError::io(path, e)))?;
    if read(root, path).map_err(refused)?.version != page.version {
        return Err(refused(StorageError::Conflict(page.meta.id.clone())));
    }
    temp.persist(path).map_err(|e| NotSaved {
        error: StorageError::io(path, e.error),
        replacing: true,
    })?;
    if flush {
        sync_dir(dir);
    }
    Ok(())
}

/// Puts a rename in `dir` on disk where the system needs telling. Not every
/// file system can, and the file's own contents are safe either way.
pub(super) fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(dir) = fs::File::open(dir) {
        let _ = dir.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// Makes the element at `path` a `kind`: rewrites `type` and moves the file
/// into that kind's folder, keeping its file name where free. Every other
/// frontmatter key survives, so nothing is lost if the change is undone.
/// Returns the element at its new path.
pub fn change_kind(
    root: &Path,
    path: &Path,
    kind: &str,
    base_version: &str,
    public: &HashSet<String>,
) -> Result<Element, StorageError> {
    let kind_slug = slugify(kind);
    if kind_slug.is_empty() {
        return Err(StorageError::InvalidInput("element kind is empty".into()));
    }
    let existing = read(root, path)?;
    // Even a no-op returns a version the editor will use for its next save.
    if existing.version != base_version {
        return Err(StorageError::Conflict(existing.meta.id));
    }
    if existing.meta.kind == kind_slug {
        return Ok(existing);
    }
    let dir = root.join(ELEMENTS_DIR).join(&kind_slug);
    fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
    // A file moved into the right folder by hand only needs its `type`
    // fixed; it keeps its name and stays where it is.
    let in_place = path.parent() == Some(dir.as_path());
    let target = if in_place {
        path.to_path_buf()
    } else {
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(slugify)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| file_stem(&existing.meta.name));
        unique_path(&dir, &stem)
    };

    let mut meta = ElementMeta {
        kind: kind_slug,
        updated_at: now_rfc3339(),
        path: relative(root, &target),
        ..existing.meta.clone()
    };
    if meta.extra.contains_key("fog") {
        meta.extra
            .insert("shared".into(), serde_json::Value::Bool(false));
        if let Some(mask) = meta
            .extra
            .get_mut("fog")
            .and_then(serde_json::Value::as_object_mut)
            && mask.get("version").and_then(serde_json::Value::as_u64) == Some(1)
        {
            mask.insert("published".into(), serde_json::Value::Bool(false));
        }
    }
    super::secrets::change_kind(&existing.meta.kind, &meta.kind, &mut meta.extra);
    meta.player_updated_at = last_public_change(&existing, &meta, &existing.body, public);
    let version = write(&target, &meta, &existing.body)?;
    // The new file is complete before the old one goes, so a crash in
    // between leaves a duplicate id (which the scan tolerates), never a loss.
    if !in_place {
        fs::remove_file(path).map_err(|e| StorageError::io(path, e))?;
    }
    Ok(Element {
        meta,
        links: existing.links,
        body: existing.body,
        version,
    })
}

/// Writes the element file and returns its new version.
pub(super) fn write(path: &Path, meta: &ElementMeta, body: &str) -> Result<String, StorageError> {
    let doc = document(meta, body)?;
    // Write to a sibling temp file and rename so a crash never leaves a
    // half-written element behind.
    let version = version_of(&doc);
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, doc).map_err(|e| StorageError::io(&tmp, e))?;
    fs::rename(&tmp, path).map_err(|e| StorageError::io(path, e))?;
    Ok(version)
}

pub(super) fn document(meta: &ElementMeta, body: &str) -> Result<String, StorageError> {
    // `path` is runtime-only and skipped when empty; clear it before writing.
    let mut persisted = meta.clone();
    persisted.path = String::new();
    let yaml = serde_yaml_ng::to_string(&persisted)?;
    Ok(frontmatter::join(&yaml, body))
}

/// Like [`document`], but keeps the body byte for byte.
pub(super) fn exact_document(meta: &ElementMeta, body: &str) -> Result<String, StorageError> {
    let mut persisted = meta.clone();
    persisted.path = String::new();
    let yaml = serde_yaml_ng::to_string(&persisted)?;
    Ok(format!("---\n{}\n---\n{body}", yaml.trim_end_matches('\n')))
}

pub(super) fn unique_path(dir: &Path, slug: &str) -> PathBuf {
    unique_path_where(dir, slug, |path| !path.exists())
}

pub(super) fn unique_path_where(
    dir: &Path,
    slug: &str,
    available: impl Fn(&Path) -> bool,
) -> PathBuf {
    let candidate = dir.join(format!("{slug}.md"));
    if available(&candidate) {
        return candidate;
    }
    (2..)
        .map(|n| dir.join(format!("{slug}-{n}.md")))
        .find(|candidate| available(candidate))
        .expect("unbounded range always yields a free path")
}

pub(super) fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}
