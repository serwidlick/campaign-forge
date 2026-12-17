//! A copy or sync can change file times without changing the recording.
//! Only the private stage may restore those times. Never rewrite a current
//! record or rely on the library's in-memory verification cache.
use super::*;

fn outputs<'a>(files: &Files, spec: &'a Spec) -> Vec<(PathBuf, &'a Fingerprint)> {
    let mut paths = Vec::new();
    if let Some(poster) = &spec.poster {
        paths.push((files.poster(), poster));
    }
    for (video, stream) in [(false, &spec.audio), (true, &spec.video)] {
        if let Some(stream) = stream {
            paths.push((files.media(video), &stream.media));
            paths.push((files.index(video), &stream.index));
        }
    }
    paths
}

fn complete(paths: &[(PathBuf, &Fingerprint)]) -> Result<bool, String> {
    for (path, _) in paths {
        if !real_path(path, false)? {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn outputs_present(root: &Path, spec: &Spec) -> Result<bool, String> {
    let files = Files::new(root, &spec.clip_id, &spec.id, false)?;
    complete(&outputs(&files, spec))
}

fn restore_time(path: &Path, expected: &Fingerprint) -> Result<(), String> {
    // Hash even if the length and timestamp already agree.
    if verify(path, expected)? != expected.modified_ns {
        let time = UNIX_EPOCH + Duration::from_nanos(expected.modified_ns);
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(time))
            .map_err(|e| format!("Cannot restore the timestamp for {}: {e}", path.display()))?;
    }
    Ok(())
}

pub(crate) fn verify_staged(root: &Path) -> Result<(), String> {
    // Mode::Deliver never adds entries to this empty cache. Do not open
    // the campaign or perform the library's Inspect pass on this state.
    let fresh = AppState::default();
    for path in files(root, RECORDS)? {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or("Invalid media filename.")?;
        let item = media::original(root, id).map_err(|e| format!("{}: {e}", path.display()))?;
        if item.clip.is_none() || !real_path(&item.path, false)? {
            continue;
        }
        let info = metadata(&item)?;
        let mut source_time = None;
        for path in files(root, &prepared::records(id))? {
            let record = read(&path)
                .and_then(|(header, _)| parse_cut(&path, &header, &item.record, info, true))
                .map_err(|e| format!("{}: {e}", path.display()))?;
            if record.approval.is_none() {
                continue;
            }
            let spec = &record.spec;
            let files = Files::new(root, id, &spec.id, false)?;
            let paths = outputs(&files, spec);
            // Missing files remain unavailable and are reported by the
            // reference check. Neither missing nor revoked cuts set times.
            if !complete(&paths)? {
                continue;
            }
            match source_time {
                Some(time) if time != spec.source.modified_ns => {
                    return Err(format!(
                        "Conflicting recording timestamps at {}. Check the playback copies in Media before upgrading.",
                        path.display()
                    ));
                }
                None => {
                    restore_time(&item.path, &spec.source)?;
                    source_time = Some(spec.source.modified_ns);
                }
                _ => {}
            }
            for (output, expected) in paths {
                restore_time(&output, expected)?;
            }
            for (video, stream) in [(false, &spec.audio), (true, &spec.video)] {
                if let Some(stream) = stream {
                    let index = files.index(video);
                    fragments::Index::load(&index, &stream.index.sha256, stream.media.size)
                        .map_err(|e| format!("{}: {e}", index.display()))?;
                }
            }
            let delivered = prepared::load(&fresh, root, &item, &spec.id, Mode::Deliver)
                .map_err(|e| format!("{}: {e}", path.display()))?;
            if !delivered.cut.approved {
                return Err(format!(
                    "Cannot verify playback at {}. Choose a drive that preserves precise file timestamps.",
                    path.display()
                ));
            }
        }
    }
    Ok(())
}
