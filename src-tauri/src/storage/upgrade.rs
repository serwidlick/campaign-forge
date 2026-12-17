//! Desktop-only, one-way upgrade. Never open the source, even to back it up.
//! A private recovery folder contains the ZIP, inventory and published copy.
use super::{StorageError, backup, campaign, scenes};
use scenes::clips::upgrade as media;
use scenes::upgrade::{self as format, Kind};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use walkdir::WalkDir;
#[cfg(test)]
mod tests;

const STAGING: &str = ".forge-upgrade-staging";
const DIRS: [(&str, Kind); 3] = [
    ("scenes", Kind::Scene),
    ("scenes/.trash", Kind::Scene),
    ("scenes/templates", Kind::Template),
];

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn document(path: &Path) -> Option<Kind> {
    if !path.extension()?.eq_ignore_ascii_case("md") {
        return None;
    }
    let parent = path.parent()?;
    DIRS.iter()
        .find(|(dir, _)| {
            if cfg!(any(windows, target_os = "macos")) {
                parent
                    .to_string_lossy()
                    .replace('\\', "/")
                    .eq_ignore_ascii_case(dir)
            } else {
                parent == Path::new(dir)
            }
        })
        .map(|(_, k)| *k)
}

// No full media scan during an ordinary open. Reject a partial conversion
// before campaign::open can create folders, prune trash or recover imports.
pub(super) fn check_open(root: &Path) -> Result<(), StorageError> {
    campaign::read_meta(root)?;
    reject_staging(root)?;
    check_documents(root)?;
    if media::needs_upgrade(root).map_err(StorageError::InvalidInput)? {
        return Err(StorageError::NeedsUpgrade);
    }
    Ok(())
}

fn reject_staging(root: &Path) -> Result<(), StorageError> {
    if root
        .canonicalize()
        .map_err(|e| StorageError::io(root, e))?
        .file_name()
        .is_some_and(|n| n == STAGING)
    {
        return Err(StorageError::InvalidInput(
            "This upgrade was interrupted. Open the original campaign and try again.".into(),
        ));
    }
    Ok(())
}

fn check_documents(root: &Path) -> Result<(), StorageError> {
    let mut ids = HashSet::new();
    for (dir, kind) in DIRS {
        for path in scenes::files(root, dir).map_err(StorageError::InvalidInput)? {
            let raw = scenes::bytes(&path, scenes::MAX_DOCUMENT).map_err(|reason| {
                StorageError::InvalidFrontmatter {
                    path: path.clone(),
                    reason,
                }
            })?;
            let id = format::read_current(kind, &raw).map_err(|_| StorageError::NeedsUpgrade)?;
            if !ids.insert((kind == Kind::Template, id)) {
                return Err(StorageError::InvalidInput(format!(
                    "Duplicate document ID at {}. Resolve the duplicate first.",
                    path.display()
                )));
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
struct Entry {
    size: u64,
    // Directories have no digest. Empty files have the SHA-256 of zero bytes.
    sha256: Option<String>,
}

type Inventory = BTreeMap<PathBuf, Entry>;

fn hash(mut source: impl Read) -> io::Result<Entry> {
    let mut digest = Sha256::new();
    let size = io::copy(&mut source, &mut digest)?;
    Ok(Entry {
        size,
        sha256: Some(format!("{:x}", digest.finalize())),
    })
}

fn inventory(root: &Path) -> Result<Inventory, String> {
    let mut files = Inventory::new();
    for item in WalkDir::new(root)
        .min_depth(1)
        .into_iter()
        .filter_entry(|e| e.file_name() != ".git")
    {
        let item = item.map_err(error)?;
        let path = item.path();
        let relative = path.strip_prefix(root).map_err(error)?;
        if scenes::is_import_temp(root, path) {
            return Err(format!(
                "Finish or recover the interrupted import at {} before upgrading.",
                relative.display()
            ));
        }
        if item.path_is_symlink()
            || (!item.file_type().is_file() && !item.file_type().is_dir())
            || path.canonicalize().map_err(error)? != path
            || relative.to_str().is_none()
            || (cfg!(unix) && item.file_name().to_string_lossy().contains('\\'))
        {
            return Err(format!("Cannot safely copy {}.", relative.display()));
        }
        let entry = if item.file_type().is_dir() {
            Entry {
                size: 0,
                sha256: None,
            }
        } else {
            hash(File::open(path).map_err(error)?).map_err(error)?
        };
        files.insert(relative.to_owned(), entry);
    }
    Ok(files)
}

pub(crate) struct Plan {
    source: PathBuf,
    id: String,
    name: String,
    before: Inventory,
    after: Inventory,
    changes: usize,
    // Only the rewritten records and indexes. Movie and sound bytes are
    // streamed straight from the verified ZIP.
    media: BTreeMap<PathBuf, Vec<u8>>,
}

pub(crate) fn inspect(source: &Path) -> Result<Plan, String> {
    let source = source.canonicalize().map_err(error)?;
    reject_staging(&source).map_err(error)?;
    let meta = campaign::read_meta(&source).map_err(error)?;
    let before = inventory(&source)?;
    let mut after = before.clone();
    let mut changes = 0;
    let mut ids = HashSet::new();
    for (path, entry) in &mut after {
        let Some(kind) = document(path) else { continue };
        let raw = scenes::bytes(&source.join(path), scenes::MAX_DOCUMENT)
            .map_err(|e| format!("{}: {e}", path.display()))?;
        if hash(raw.as_slice()).map_err(error)? != *entry {
            return Err("The campaign changed during inspection. Try again.".into());
        }
        let doc = format::inspect(kind, &raw).map_err(|e| format!("{}: {e}", path.display()))?;
        if !ids.insert((kind == Kind::Template, doc.id)) {
            return Err(format!(
                "Duplicate document ID at {}. Resolve the duplicate first.",
                path.display()
            ));
        }
        if let Some(bytes) = doc.converted {
            *entry = hash(bytes.as_slice()).map_err(error)?;
            changes += 1;
        }
    }
    let media = media::inspect(&source)?;
    for (path, value) in &media {
        let entry = after
            .get_mut(path)
            .filter(|e| e.sha256.is_some() && document(path).is_none())
            .ok_or_else(|| format!("Unexpected media file during upgrade: {}", path.display()))?;
        *entry = hash(value.as_slice()).map_err(error)?;
    }
    if changes == 0 && media.is_empty() {
        return Err("The campaign no longer needs an upgrade. Open it again.".into());
    }
    Ok(Plan {
        source,
        id: meta.id,
        name: meta.name,
        before,
        after,
        changes,
        media,
    })
}

impl Plan {
    fn required_space(&self) -> u64 {
        // Two copies, ZIP directory and file headers, inventory and allocation overhead.
        self.before
            .values()
            .chain(self.after.values())
            .fold(1 << 20, |total, e| {
                total.saturating_add(e.size).saturating_add(8192)
            })
    }

    pub(crate) fn summary(&self) -> String {
        let docs = self.before.keys().filter(|p| document(p).is_some()).count();
        format!(
            "{} needs an upgrade for scenes or playback.\n\nFiles to update in the new copy\nScenes and templates: {} of {}\nMedia records and indexes: {}\n\nThe original folder stays untouched. Choose a private folder outside the campaign for the copy, recovery ZIP and file inventory. Allow about {} MiB. Git history stays in the original.\n\nClose other copies of the campaign and pause syncing before continuing.",
            self.name,
            self.changes,
            docs,
            self.media.len(),
            self.required_space().div_ceil(1 << 20)
        )
    }

    pub(crate) fn publish(self, parent: &Path) -> Result<(PathBuf, usize), String> {
        let parent = parent.canonicalize().map_err(error)?;
        if parent.starts_with(&self.source) {
            return Err("Choose a folder outside the campaign.".into());
        }
        let available = free_space(&parent).map_err(error)?;
        if available < self.required_space() {
            return Err(format!(
                "Only {} MiB free. Choose another folder or free at least {} MiB.",
                available >> 20,
                (self.required_space() - available).div_ceil(1 << 20)
            ));
        }
        // A unique private parent also prevents overwriting an existing copy on retry.
        let mut builder = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let output = builder
            .prefix("Campaign Forge recovery-")
            .tempdir_in(parent)
            .map_err(error)?;
        let backup_path = output.path().join("original.zip");
        let archive = backup::build_archive(&self.source, &backup_path, &self.id).map_err(error)?;
        let staging = output.path().join(STAGING);
        fs::create_dir(&staging).map_err(error)?;
        self.restore(archive.reopen().map_err(error)?, &staging)?;
        check_documents(&staging).map_err(error)?;
        if media::needs_upgrade(&staging)? {
            return Err("The staged copy still contains outdated media.".into());
        }
        let warnings = format::check_references(&staging)?;
        if inventory(&staging)? != self.after
            || campaign::read_meta(&staging).map_err(error)?.id != self.id
        {
            return Err("The upgraded copy did not match the expected contents.".into());
        }
        let mut report = File::create_new(output.path().join("inventory.json")).map_err(error)?;
        serde_json::to_writer_pretty(
            &mut report,
            &serde_json::json!({"before": self.before, "after": self.after, "warnings": warnings}),
        )
        .map_err(error)?;
        report.sync_all().map_err(error)?;
        archive.persist_noclobber(&backup_path).map_err(error)?;
        if inventory(&self.source)? != self.before {
            return Err(
                "The campaign changed during upgrade. Close other editors and try again.".into(),
            );
        }
        let name = self
            .source
            .file_name()
            .ok_or("Choose a campaign folder.")?
            .to_string_lossy();
        let destination = output.path().join(format!("{name} (upgraded)"));
        fs::rename(staging, &destination).map_err(error)?;
        let _ = output.keep();
        Ok((destination, warnings.len()))
    }

    // Read each member from the verified archive by an inventoried relative
    // path. Stream media to disk without buffering entire movies in memory.
    fn restore(&self, file: File, staging: &Path) -> Result<(), String> {
        let mut zip = zip::ZipArchive::new(file).map_err(error)?;
        if zip.len() != self.before.len() {
            return Err("The recovery ZIP does not match the file list.".into());
        }
        for (path, expected) in &self.before {
            let mut name = path
                .to_str()
                .ok_or("Invalid ZIP filename.")?
                .replace('\\', "/");
            if expected.sha256.is_none() {
                name.push('/');
            }
            let mut member = zip.by_name(&name).map_err(error)?;
            let target = staging.join(path);
            if member.is_dir() != expected.sha256.is_none() || member.size() != expected.size {
                return Err(format!("Invalid ZIP entry: {name}"));
            }
            if member.is_dir() {
                fs::create_dir(target).map_err(error)?;
                continue;
            }
            let mut dest = File::create_new(&target).map_err(error)?;
            if let Some(kind) = document(path) {
                let mut raw = Vec::new();
                member.read_to_end(&mut raw).map_err(error)?;
                if hash(raw.as_slice()).map_err(error)? != *expected {
                    return Err(format!("Backup verification failed for {name}."));
                }
                let doc = format::inspect(kind, &raw)?;
                let converted = doc.converted.as_deref().unwrap_or(&raw);
                format::read_current(kind, converted)?;
                dest.write_all(converted).map_err(error)?;
            } else {
                if let Some(converted) = self.media.get(path) {
                    // For converted files the staged hash verifies the new
                    // bytes, so independently verify the original ZIP entry.
                    if hash(&mut member).map_err(error)? != *expected {
                        return Err(format!("Backup verification failed for {name}."));
                    }
                    dest.write_all(converted).map_err(error)?;
                } else {
                    // The staged hash check verifies every unchanged archive member.
                    io::copy(&mut member, &mut dest).map_err(error)?;
                }
                // A fresh host checks prepared media against the approved file
                // timestamps before anyone has opened the local media list.
                let modified = fs::metadata(self.source.join(path))
                    .and_then(|m| m.modified())
                    .map_err(error)?;
                dest.set_modified(modified).map_err(error)?;
                dest.sync_all().map_err(error)?;
                drop(dest);
                if (path.starts_with("assets/screen") || path.starts_with("screen-media/cuts"))
                    && fs::metadata(&target)
                        .and_then(|m| m.modified())
                        .map_err(error)?
                        != modified
                {
                    return Err(format!(
                        "The destination cannot preserve the timestamp for {name}. Choose a folder on a drive with precise file timestamps."
                    ));
                }
                continue;
            }
            dest.sync_all().map_err(error)?;
        }
        Ok(())
    }
}

#[cfg(windows)]
fn free_space(path: &Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: wide is NUL terminated and the optional outputs may be null.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(free)
    }
}

#[cfg(unix)]
fn free_space(path: &Path) -> io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: c is NUL terminated and a successful call initializes stat.
    if unsafe { libc::statvfs(c.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let stat = unsafe { stat.assume_init() };
    Ok((u128::from(stat.f_bavail) * u128::from(stat.f_frsize)).min(u64::MAX as u128) as u64)
}
