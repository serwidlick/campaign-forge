//! Keep the source and both snapshots immutable. A rollback creates a
//! separate, deliberately unopenable review copy, never a live campaign.
use super::*;
use std::time::SystemTime;

pub(super) type Times = BTreeMap<PathBuf, SystemTime>;

// Use ZIP-style separators even when the archive is made on Windows.
fn portable_paths<T: Serialize, S: serde::Serializer>(
    values: &BTreeMap<PathBuf, T>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_map(
        values
            .iter()
            .map(|(p, v)| (p.to_string_lossy().replace('\\', "/"), v)),
    )
}

#[derive(Serialize, Deserialize)]
pub(super) struct Report {
    #[serde(serialize_with = "portable_paths")]
    pub before: Inventory,
    #[serde(serialize_with = "portable_paths")]
    pub after: Inventory,
    #[serde(serialize_with = "portable_paths")]
    pub times: Times,
    pub copy_name: String,
    pub warnings: Vec<String>,
}

impl Plan {
    pub(super) fn resolve_imports(
        &mut self,
        staging: &Path,
        output: &Path,
    ) -> Result<Vec<String>, String> {
        if self.imports.is_empty() {
            return Ok(vec![]);
        }
        // Verify even the files that will be put aside. Never run the normal
        // effect import recovery against the original folder.
        if inventory(staging)? != self.after {
            return Err("The staged imports did not match the recovery archive.".into());
        }
        let recovered = scenes::recover_effects(staging);
        let mut warnings = Vec::new();
        for path in &self.imports {
            let staged = staging.join(path);
            let moved = recovered.iter().find(|(from, _)| *from == staged);
            let entries: Vec<_> = self
                .after
                .keys()
                .filter(|p| p.starts_with(path))
                .cloned()
                .collect();
            if let Some((_, dest)) = moved {
                let prefix = dest.strip_prefix(staging).map_err(error)?;
                for old in entries {
                    let new = prefix.join(old.strip_prefix(path).map_err(error)?);
                    let entry = self.after.remove(&old).ok_or("Missing import entry.")?;
                    if self.after.insert(new, entry).is_some() {
                        return Err("Recovered import conflicts with an existing file.".into());
                    }
                }
                warnings.push(format!(
                    "Recovered verified effect pack at {}.",
                    prefix.display()
                ));
            } else {
                let dest = output.join("interrupted-imports").join(path);
                fs::create_dir_all(dest.parent().ok_or("Missing import folder.")?)
                    .map_err(error)?;
                fs::rename(staged, dest).map_err(error)?;
                for old in entries {
                    self.after.remove(&old);
                }
                warnings.push(format!(
                    "Check interrupted-imports/{} before retrying the import.",
                    path.display()
                ));
            }
        }
        Ok(warnings)
    }
}

pub(crate) fn is_recovery(root: &Path) -> bool {
    !campaign::exists(root)
        && root.join("inventory.json").is_file()
        && root.join("original.zip").is_file()
}

fn member_name(path: &Path, entry: &Entry) -> String {
    let mut name = path.to_string_lossy().replace('\\', "/");
    if entry.sha256.is_none() {
        name.push('/');
    }
    name
}

// The directory and archive can have been moved or edited since conversion.
// Never derive an output path from a ZIP member or an inventory key.
fn verify_archive(zip: &mut zip::ZipArchive<File>, before: &Inventory) -> Result<(), String> {
    if zip.len() != before.len() {
        return Err("Recovery archive file list changed.".into());
    }
    for (path, expected) in before {
        let name = member_name(path, expected);
        let member = zip.by_name(&name).map_err(error)?;
        if member.is_dir() != expected.sha256.is_none()
            || member.size() != expected.size
            || (expected.sha256.is_some() && hash(member).map_err(error)? != *expected)
        {
            return Err(format!("Recovery archive verification failed for {name}."));
        }
    }
    Ok(())
}

#[derive(Default, Serialize)]
struct Changes {
    added: Vec<PathBuf>,
    edited: Vec<PathBuf>,
    deleted: Vec<PathBuf>,
    carried: Vec<PathBuf>,
    withheld: Vec<PathBuf>,
}

fn carry(path: &Path) -> bool {
    // Elements (including maps and session notes) use the same format.
    // Use the latest visibility rules as well as the latest text. Nothing in
    // the others is approved for a screen, and the stash has to match the
    // sheets its claims went to.
    ["elements", ".trash", "conversations", "captures", "stash"]
        .iter()
        .any(|dir| path.starts_with(dir))
}

pub(crate) fn prepare_rollback(root: &Path) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(error)?;
    for name in ["inventory.json", "original.zip"] {
        let path = root.join(name);
        if !path.is_file() || path.canonicalize().map_err(error)? != path {
            return Err(format!("Invalid recovery file {name}."));
        }
    }
    let report: Report = serde_json::from_reader(io::BufReader::new(
        File::open(root.join("inventory.json")).map_err(error)?,
    ))
    .map_err(error)?;
    let name = Path::new(&report.copy_name);
    if !report.copy_name.ends_with(" (upgraded)") || name.file_name() != Some(name.as_os_str()) {
        return Err("Invalid upgraded folder name.".into());
    }
    let copy = root.join(name);
    if copy.canonicalize().map_err(error)? != copy {
        return Err("Choose the original recovery folder with its upgraded copy.".into());
    }
    let current = inventory(&copy)?;
    let mut meta = campaign::read_meta(&copy).map_err(error)?;
    let mut zip = zip::ZipArchive::new(File::open(root.join("original.zip")).map_err(error)?)
        .map_err(error)?;
    verify_archive(&mut zip, &report.before)?;
    let original: super::super::CampaignMeta =
        serde_json::from_reader(zip.by_name(campaign::CAMPAIGN_FILE).map_err(error)?)
            .map_err(error)?;
    if meta.id != original.id {
        return Err("The upgraded copy belongs to a different campaign.".into());
    }
    // Never reuse an earlier pairing, even when the GM has not changed it.
    if let Some(players) = meta.extra.get_mut("players").and_then(|p| p.as_array_mut()) {
        for player in players {
            let fields = player
                .as_object_mut()
                .ok_or("Invalid player in campaign settings.")?;
            fields.remove("devices");
            fields.remove("gm");
        }
    }
    meta.path.clear();
    let output = tempfile::Builder::new()
        .prefix("Rollback review-")
        .tempdir_in(&root)
        .map_err(error)?;
    let files = output.path().join("files");
    fs::create_dir(&files).map_err(error)?;
    let mut changes = Changes::default();
    for path in report.after.keys() {
        if !current.contains_key(path) {
            changes.deleted.push(path.clone());
        }
    }
    for (path, entry) in &current {
        let changed = report.after.get(path) != Some(entry);
        if changed {
            if report.after.contains_key(path) {
                changes.edited.push(path.clone());
            } else {
                changes.added.push(path.clone());
            }
        }
        if path
            .as_os_str()
            .eq_ignore_ascii_case(campaign::CAMPAIGN_FILE)
        {
            continue;
        }
        let dest = files.join(path);
        if entry.sha256.is_none() {
            fs::create_dir(&dest).map_err(error)?;
            continue;
        }
        let from_copy = changed || !report.before.contains_key(path);
        if from_copy && !carry(path) {
            changes.withheld.push(path.clone());
            continue;
        }
        // A changed media file or scene is never rolled back to an old
        // approval. A removed file never reappears just because it is in ZIP.
        if !from_copy && report.before[path].sha256.is_none() {
            changes.withheld.push(path.clone());
            continue;
        }
        let mut file = File::create_new(&dest).map_err(error)?;
        let expected = if from_copy {
            changes.carried.push(path.clone());
            io::copy(&mut File::open(copy.join(path)).map_err(error)?, &mut file).map_err(error)?;
            entry
        } else {
            let before = &report.before[path];
            let mut member = zip.by_name(&member_name(path, before)).map_err(error)?;
            io::copy(&mut member, &mut file).map_err(error)?;
            if let Some(time) = report.times.get(path) {
                file.set_modified(*time).map_err(error)?;
            }
            before
        };
        file.sync_all().map_err(error)?;
        drop(file);
        if hash(File::open(&dest).map_err(error)?).map_err(error)? != *expected
            || (!from_copy
                && report.times.get(path).is_some_and(|time| {
                    fs::metadata(&dest).and_then(|m| m.modified()).ok() != Some(*time)
                }))
        {
            return Err(format!("Could not restore {} exactly.", path.display()));
        }
    }
    if current != inventory(&copy)? {
        return Err("The upgraded campaign changed during recovery.".into());
    }
    for (name, value) in [
        (
            "changes.json",
            serde_json::to_value(changes).map_err(error)?,
        ),
        (
            "campaign.review.json",
            serde_json::to_value(meta).map_err(error)?,
        ),
    ] {
        let mut file = File::create_new(output.path().join(name)).map_err(error)?;
        serde_json::to_writer_pretty(&mut file, &value).map_err(error)?;
        file.sync_all().map_err(error)?;
    }
    Ok(output.keep())
}
