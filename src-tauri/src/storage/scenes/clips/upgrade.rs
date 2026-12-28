//! Desktop-only conversion for private clip metadata and prepared playback
//! records. The caller writes the returned changes to its verified copy.
use super::prepared::{CURRENT_VERSION, Files, Fingerprint, Mode, Record, Spec};
use super::*;

mod recovery;
pub(crate) use recovery::verify_staged;

type Changes = BTreeMap<PathBuf, Vec<u8>>;

fn read(path: &Path) -> Result<(yaml::Value, String), String> {
    let raw = bytes(path, MAX_DOCUMENT)?;
    let (head, body) = frontmatter::split(std::str::from_utf8(&raw).map_err(error)?)
        .ok_or("Missing media frontmatter.")?;
    Ok((yaml::from_str(head).map_err(error)?, body.to_owned()))
}

/// A file that cannot be a record: one that cannot be read or decoded, or
/// one named like a sync tool's conflicted copy. One such file must not stop
/// the campaign opening. Only the offline inspector, which has to account
/// for every file before it converts any, still refuses it.
fn stray(path: &Path) -> bool {
    let named = path
        .file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|id| check_id(id).is_ok());
    !named || read(path).is_err()
}

fn relative(root: &Path, path: &Path) -> Result<PathBuf, String> {
    path.strip_prefix(root).map(Path::to_owned).map_err(error)
}

/// Ordinary opens inspect only private Markdown, never the movies or indexes.
pub(crate) fn needs_upgrade(root: &Path) -> Result<bool, String> {
    scan(root, None)
}

pub(crate) fn inspect(root: &Path) -> Result<Changes, String> {
    let mut changes = Changes::new();
    scan(root, Some(&mut changes))?;
    Ok(changes)
}

fn scan(root: &Path, mut changes: Option<&mut Changes>) -> Result<bool, String> {
    let mut owners = HashSet::new();
    let mut blocked = vec![];
    for path in files(root, RECORDS)? {
        match scan_source(
            root,
            &path,
            changes.as_deref_mut(),
            &mut owners,
            &mut blocked,
        ) {
            Ok(true) => return Ok(true),
            Ok(false) => {}
            // An ordinary open leaves out a file that is no record at all,
            // as the library does. Its playback copies stay out of reach
            // with it, so they need no owner here.
            Err(_) if changes.is_none() && stray(&path) => {
                if let Some(id) = path.file_stem().and_then(|s| s.to_str()) {
                    owners.insert(id.to_owned());
                }
            }
            Err(e) => blocked.push(format!("{}: {e}", path.display())),
        }
    }
    // A missing owner must not make its prepared files invisible during
    // preflight. Empty cut directories can remain after normal deletion.
    let cuts = folder(root, &format!("{RECORDS}/cuts"), false)?;
    if real_path(&cuts, true)? {
        for entry in fs::read_dir(&cuts).map_err(error)? {
            let entry = entry.map_err(error)?;
            let kind = entry.file_type().map_err(error)?;
            if kind.is_file() {
                continue;
            }
            let path = entry.path();
            let id = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("Invalid playback folder.")?;
            if !owners.contains(id) {
                for cut in files(root, &prepared::records(id))? {
                    blocked.push(format!(
                        "Missing original media record for {}. Restore {RECORDS}/{id}.md before upgrading.",
                        cut.display()
                    ));
                }
            }
        }
    }
    if !blocked.is_empty() {
        blocked.sort();
        return Err(blocked.join("\n"));
    }
    Ok(false)
}

fn scan_source(
    root: &Path,
    path: &Path,
    mut changes: Option<&mut Changes>,
    owners: &mut HashSet<String>,
    blocked: &mut Vec<String>,
) -> Result<bool, String> {
    let (mut header, body) = read(path)?;
    let source: media::Record = yaml::from_value(header.clone()).map_err(error)?;
    check_id(&source.id)?;
    check_name(&source.name)?;
    if path.file_stem() != Some(source.id.as_ref()) {
        return Err("Mismatched media ID.".into());
    }
    // A picture can have a user-owned field named clip.
    match (source.version, source.extension.as_str()) {
        (1, "png" | "jpg") => return Ok(false),
        (2, "mp3" | "mp4" | "wav") => {}
        _ => {
            return Err(format!(
                "Unsupported media record version {} or file type.",
                source.version
            ));
        }
    }
    if header["clip"]["audioTracks"].is_null() {
        let Some(out) = &mut changes else {
            return Ok(true);
        };
        header["clip"]["audioTracks"] = count_tracks(root, &source, &header["clip"])?.into();
        out.insert(
            relative(root, path)?,
            document(&header, &body)?.into_bytes(),
        );
    }
    let info: Metadata = yaml::from_value(header["clip"].clone()).map_err(error)?;
    if !info.valid_for(&source) {
        return Err("Invalid private clip record.".into());
    }
    owners.insert(source.id.clone());
    let mut legacy = vec![];
    let mut approved_source = None;
    for path in files(root, &prepared::records(&source.id))? {
        let result = read(&path).and_then(|(header, body)| {
            // An ordinary open must not require current fields on an older
            // cut. Only the offline inspector can interpret that format.
            if changes.is_none()
                && header["spec"]["version"].as_u64() != Some(CURRENT_VERSION.into())
            {
                return Ok(None);
            }
            let record = parse_cut(&path, &header, &source, &info, changes.is_some())?;
            Ok(Some((record, header, body)))
        });
        let (record, header, body) = match result {
            Ok(None) => return Ok(true),
            Ok(Some(data)) => data,
            // The library already lists such a copy as unreadable.
            Err(_) if changes.is_none() && stray(&path) => continue,
            Err(e) => {
                blocked.push(format!("{}: {e}", path.display()));
                continue;
            }
        };
        if record.spec.version == CURRENT_VERSION {
            // A current sibling can bind the same bytes to a pre-restore
            // timestamp. It must remain byte-identical in the new copy.
            if changes.is_some()
                && record.approval.is_some()
                && recovery::outputs_present(root, &record.spec)?
            {
                let time = record.spec.source.modified_ns;
                if let Some((first, expected)) = &approved_source {
                    if time != *expected {
                        blocked.push(format!("Conflicting recording timestamps in {first} and {}. Restore a matching set of playback files from backup or prepare the affected copies again in the app that created them.", path.display()));
                    }
                } else {
                    approved_source = Some((path.display().to_string(), time));
                }
            }
        } else {
            legacy.push((path, record, header, body));
        }
    }
    let Some(out) = changes else { return Ok(false) };
    if let Some((_, first, _, _)) = legacy.first() {
        let original = verify(&source_path(root, &source)?, &first.spec.source)?;
        let modified = approved_source.map_or(original, |(_, time)| time);
        for (path, record, mut header, body) in legacy {
            match convert(root, record, modified, &mut header, out) {
                Ok(()) => {
                    out.insert(
                        relative(root, &path)?,
                        document(&header, &body)?.into_bytes(),
                    );
                }
                Err(e) => blocked.push(format!("{}: {e}", path.display())),
            }
        }
    }
    Ok(false)
}

fn parse_cut(
    path: &Path,
    header: &yaml::Value,
    source: &media::Record,
    info: &Metadata,
    inspect: bool,
) -> Result<Record, String> {
    let record: Record = yaml::from_value(header.clone()).map_err(error)?;
    let spec = &record.spec;
    if !matches!(
        (spec.version, &spec.remux),
        (1, None) | (2, Some(_)) | (CURRENT_VERSION, _)
    ) {
        return Err(format!(
            "Unsupported playback copy version {}.",
            spec.version
        ));
    }
    let id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("Invalid playback filename.")?;
    check_id(id)?;
    spec.validate(&source.id, id, info.duration_ms)?;
    if spec.version == CURRENT_VERSION
        && record.approval.is_some() == record.revoked_binding.is_some()
    {
        return Err("Invalid playback copy binding.".into());
    }
    if inspect {
        if !spec.matches_source(info, &source.extension) {
            return Err("Mismatched playback copy. Restore its original media record.".into());
        }
        match (&record.approval, &record.revoked_binding) {
            (Some(binding), None) | (None, Some(binding)) if *binding == record.binding()? => {}
            // Unbound private v1 copies receive an integrity binding only.
            (None, None) if spec.version == 1 => {}
            _ => {
                return Err(
                    "Invalid or changed playback approval. Review the copy before upgrading."
                        .into(),
                );
            }
        }
    }
    Ok(record)
}

fn source_path(root: &Path, source: &media::Record) -> Result<PathBuf, String> {
    if !matches!(source.extension.as_str(), "mp4" | "wav" | "mp3") {
        return Err("Unsupported media type.".into());
    }
    Ok(folder(root, ORIGINALS, false)?.join(format!("{}.{}", source.id, source.extension)))
}

fn count_tracks(root: &Path, source: &media::Record, clip: &yaml::Value) -> Result<usize, String> {
    let path = source_path(root, source)?;
    let expected: Fingerprint = yaml::from_value(clip.clone()).map_err(error)?;
    verify(&path, &expected)?;
    Ok(probe::probe(&path, &source.extension)?.audio_tracks)
}

// Never bind different bytes to an existing approval, even if the file has
// the same length and modification time as the approved one.
fn verify(path: &Path, expected: &Fingerprint) -> Result<u64, String> {
    let current =
        stamp(path)?.ok_or_else(|| format!("Missing playback file {}.", path.display()))?;
    if !Checks::default().matches(path, path, expected, current, Mode::Verify)? {
        return Err(format!("Changed playback file {}.", path.display()));
    }
    Ok(current.1)
}

fn convert(
    root: &Path,
    record: Record,
    modified: u64,
    header: &mut yaml::Value,
    out: &mut Changes,
) -> Result<(), String> {
    let spec = &record.spec;
    let files = Files::new(root, &spec.clip_id, &spec.id, false)?;
    let target = &mut header["spec"];
    target["version"] = CURRENT_VERSION.into();
    target["source"]["modifiedNs"] = modified.into();
    if let Some(poster) = &spec.poster {
        target["poster"]["modifiedNs"] = verify(&files.poster(), poster)?.into();
    }
    for (name, video, stream) in [("audio", false, &spec.audio), ("video", true, &spec.video)] {
        let Some(stream) = stream else { continue };
        let media = files.media(video);
        let index = files.index(video);
        let fields = &mut target[name];
        fields["media"]["modifiedNs"] = verify(&media, &stream.media)?.into();
        fields["index"]["modifiedNs"] = verify(&index, &stream.index)?.into();
        let raw = bytes(&index, fragments::MAX_INDEX)?;
        if digest(&raw) != stream.index.sha256 {
            return Err(CONFLICT.into());
        }
        if fragments::Index::parse(&raw, stream.media.size).is_err() {
            // Only old transcoded cuts predate exact timing. Remux indexes
            // bind sample-verified groups and must never be repartitioned.
            if spec.remux.is_some() {
                return Err(fragments::INVALID.into());
            }
            let fixed = rebuild(&raw, &media, video, &stream.media.sha256)?;
            fields["index"]["sha256"] = digest(&fixed).into();
            fields["index"]["size"] = fixed.len().into();
            out.insert(relative(root, &index)?, fixed);
        }
    }
    let current: Record = yaml::from_value(header.clone()).map_err(error)?;
    let key = if record.approval.is_some() {
        "approval"
    } else {
        "revokedBinding"
    };
    header[key] = current.binding()?.into();
    Ok(())
}

// Preserve the old segment boundaries, hashes and any user-owned fields.
// A rebuilt clock comes exclusively from authenticated MP4 samples.
pub(super) fn rebuild(
    raw: &[u8],
    media: &Path,
    video: bool,
    expected_sha: &str,
) -> Result<Vec<u8>, String> {
    let (sha, exact) = fragments::Index::build(media, video, |_| Ok(()))?;
    let mut old: Vec<Value> = serde_json::from_slice(raw).map_err(error)?;
    let new: Vec<Value> = serde_json::from_slice(&exact).map_err(error)?;
    if sha != expected_sha || old.len() != new.len() {
        return Err(fragments::INVALID.into());
    }
    for (part, replacement) in old.iter_mut().zip(&new) {
        for key in ["offset", "ms", "sha256", "ticks", "timing"] {
            match part.get(key) {
                None if matches!(key, "ticks" | "timing") && replacement.get(key).is_some() => {
                    part[key] = replacement[key].clone();
                }
                field if field == replacement.get(key) => {}
                _ => return Err(fragments::INVALID.into()),
            }
        }
    }
    let bytes = serde_json::to_vec(&old).map_err(error)?;
    check_size(&bytes, fragments::MAX_INDEX)?;
    fragments::Index::parse(&bytes, media.metadata().map_err(error)?.len())?;
    Ok(bytes)
}
