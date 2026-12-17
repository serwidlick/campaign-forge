//! Desktop-only conversion for private clip metadata and prepared playback
//! records. The caller writes the returned changes to its verified copy.
use super::prepared::{CURRENT_VERSION, Files, Fingerprint, Record};
use super::*;

type Changes = BTreeMap<PathBuf, Vec<u8>>;

fn read(path: &Path) -> Result<(yaml::Value, String), String> {
    let raw = bytes(path, MAX_DOCUMENT)?;
    let (head, body) = frontmatter::split(std::str::from_utf8(&raw).map_err(error)?)
        .ok_or("Missing media frontmatter.")?;
    Ok((yaml::from_str(head).map_err(error)?, body.to_owned()))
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
    for path in files(root, RECORDS)? {
        let (mut header, body) = read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        // A picture can have a user-owned field named clip.
        match header["version"].as_u64() {
            Some(1) => continue,
            Some(2) => {}
            _ => {
                return Err(format!(
                    "Unsupported media record at {}. Check the file version before upgrading.",
                    path.display()
                ));
            }
        }
        let source: media::Record = yaml::from_value(header.clone()).map_err(error)?;
        check_id(&source.id)?;
        if path.file_stem() != Some(source.id.as_ref()) {
            return Err(format!("Mismatched media ID at {}.", path.display()));
        }
        owners.insert(source.id.clone());
        if header["clip"]["audioTracks"].is_null() {
            let Some(out) = &mut changes else {
                return Ok(true);
            };
            let count = count_tracks(root, &source, &header["clip"])
                .map_err(|e| format!("{}: {e}", path.display()))?;
            header["clip"]["audioTracks"] = count.into();
            out.insert(
                relative(root, &path)?,
                document(&header, &body)?.into_bytes(),
            );
        }
        let info: Metadata = yaml::from_value(header["clip"].clone())
            .map_err(|e| format!("{}: {e}", path.display()))?;
        let mut verified_source = None;
        for path in files(root, &prepared::records(&source.id))? {
            let (mut cut, body) = read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            if cut["spec"]["version"].as_u64() == Some(CURRENT_VERSION.into()) {
                continue;
            }
            let Some(out) = &mut changes else {
                return Ok(true);
            };
            let record: Record =
                yaml::from_value(cut.clone()).map_err(|e| format!("{}: {e}", path.display()))?;
            let expected = &record.spec.source;
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .ok_or("Invalid playback filename.")?;
            record
                .spec
                .validate(&source.id, id, info.duration_ms)
                .map_err(|e| format!("{}: {e}", path.display()))?;
            if !record.spec.matches_source(&info, &source.extension) {
                return Err(format!(
                    "Mismatched playback copy at {}. Restore its original media record.",
                    path.display()
                ));
            }
            let stamp = match verified_source {
                Some(ns) => ns,
                None => {
                    let ns = verify(&source_path(root, &source)?, expected)?;
                    verified_source = Some(ns);
                    ns
                }
            };
            convert(root, record, stamp, &mut cut, out)
                .map_err(|e| format!("{}: {e}", path.display()))?;
            out.insert(relative(root, &path)?, document(&cut, &body)?.into_bytes());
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
            if !owners.contains(id)
                && let Some(cut) = files(root, &prepared::records(id))?.first()
            {
                return Err(format!(
                    "Missing original media record for {}. Restore {RECORDS}/{id}.md before upgrading.",
                    cut.display()
                ));
            }
        }
    }
    Ok(false)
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
    if !Checks::default().matches(path, path, expected, current, prepared::Mode::Verify)? {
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
    if !matches!((spec.version, &spec.remux), (1, None) | (2, Some(_))) {
        return Err(format!(
            "Unsupported playback copy version {}.",
            spec.version
        ));
    }
    let approved = match (&record.approval, &record.revoked_binding) {
        (Some(binding), None) | (None, Some(binding)) if *binding == record.binding()? => {
            record.approval.is_some()
        }
        // Unbound private v1 copies receive an integrity binding only.
        (None, None) if spec.version == 1 => false,
        _ => {
            return Err(
                "Invalid or changed playback approval. Review the copy before upgrading.".into(),
            );
        }
    };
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
    let key = if approved {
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
