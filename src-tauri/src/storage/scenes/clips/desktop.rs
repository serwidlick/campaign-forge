//! Local import and audition. Mobile builds never open a campaign folder.
use super::*;
use std::io::{Seek, SeekFrom};
use std::process::Command;
use tempfile::NamedTempFile;

const CHUNK: usize = 512 * 1024;

/// Resolve from an explicit setting or an absolute PATH entry. Never search
/// relative to a campaign folder or open a console while the GM is presenting.
pub(super) fn media_tool(name: &str, setting: &str, missing: &str) -> Result<Command, String> {
    let from_path = || {
        let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
        std::env::split_paths(&std::env::var_os("PATH")?)
            .filter(|p| p.is_absolute())
            .map(|p| p.join(&file))
            .find(|p| p.is_file())
    };
    let path = std::env::var_os(setting)
        .map(PathBuf::from)
        .or_else(from_path)
        .filter(|p| p.is_absolute() && p.is_file())
        .ok_or(missing)?;
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(std::process::Stdio::null());
    Ok(cmd)
}

pub(crate) struct Preview {
    pub mime: &'static str,
    pub size: u64,
    source: PreviewSource,
}

enum PreviewSource {
    Campaign(File, Option<std::sync::Arc<fragments::PreviewIndex>>),
    BuiltIn(&'static [u8]),
}

impl Preview {
    // A WebView may request everything from the current playback position.
    // Cap the response even for an open-ended range.
    pub fn read(&mut self, start: u64, end: u64) -> Result<Vec<u8>, String> {
        if start > end || start >= self.size {
            return Err("Invalid media range.".into());
        }
        let len = (end.min(self.size - 1) - start + 1).min(CHUNK as u64);
        let (file, index) = match &mut self.source {
            PreviewSource::Campaign(file, index) => (file, index),
            PreviewSource::BuiltIn(bytes) => {
                return Ok(bytes[start as usize..(start + len) as usize].to_vec());
            }
        };
        let mut data = vec![0; len as usize];
        if let Some(index) = index {
            // Translate both ends of the virtual range. The disk bytes on
            // either side of the inserted sidx are contiguous in the file.
            let skipped = |pos: u64| {
                pos.saturating_sub(index.offset)
                    .min(index.bytes.len() as u64)
            };
            let left = skipped(start);
            let right = skipped(start + len);
            let before = index.offset.saturating_sub(start).min(len) as usize;
            let after = before + (right - left) as usize;
            data[before..after].copy_from_slice(&index.bytes[left as usize..right as usize]);
            file.seek(SeekFrom::Start(start - left)).map_err(error)?;
            file.read_exact(&mut data[..before]).map_err(error)?;
            file.read_exact(&mut data[after..]).map_err(error)?;
        } else {
            file.seek(SeekFrom::Start(start)).map_err(error)?;
            file.read_exact(&mut data).map_err(error)?;
        }
        Ok(data)
    }
}

pub(crate) fn preview(state: &AppState, key: &str) -> Result<Preview, String> {
    let (campaign_id, rest) = key.split_once('.').ok_or(CONFLICT)?;
    let (id, expected) = rest.split_once('.').ok_or(CONFLICT)?;
    let root = campaign(state, campaign_id)?;
    if let Some((cut_id, rest)) = expected.split_once('.') {
        let (revision, kind) = rest.split_once('.').ok_or(CONFLICT)?;
        let video = match kind {
            "audio" => false,
            "video" => true,
            _ => return Err(CONFLICT.into()),
        };
        if let Some(sound) = builtin::resolve(id, cut_id, video)? {
            if revision != sound.revision {
                return Err(CONFLICT.into());
            }
            return Ok(Preview {
                source: PreviewSource::BuiltIn(sound.audio),
                size: sound.audio.len() as u64,
                mime: "audio/mp4",
            });
        }
        let item = media::original(&root, id)?;
        let data = prepared::load(state, &root, &item, cut_id, prepared::Mode::Deliver)?;
        let spec = &data.record.spec;
        let output = if video { &spec.video } else { &spec.audio }
            .as_ref()
            .ok_or(CONFLICT)?;
        if data.cut.revision != revision || data.cut.status != "ready" {
            return Err(CONFLICT.into());
        }
        let index = state
            .clip_checks
            .preview_index(&item.path, &data, video, output)?;
        let size = output
            .media
            .size
            .checked_add(index.bytes.len() as u64)
            .ok_or(CONFLICT)?;
        let file = File::open(data.files.media(video)).map_err(error)?;
        if campaign(state, campaign_id)? != root {
            return Err(CONFLICT.into());
        }
        return Ok(Preview {
            source: PreviewSource::Campaign(file, Some(index)),
            size,
            mime: if video { "video/mp4" } else { "audio/mp4" },
        });
    }
    let item = media::original(&root, id)?;
    let current = stamp(&item.path)?;
    let info = metadata(&item)?;
    if revision(&item, current) != expected || source_status(state, &item, current)? != "ready" {
        return Err(CONFLICT.into());
    }
    let mime = match item.record.extension.as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" if info.sound_only() => "audio/mp4",
        "mp4" => "video/mp4",
        _ => return Err(CONFLICT.into()),
    };
    let file = File::open(&item.path).map_err(error)?;
    let meta = file.metadata().map_err(error)?;
    if revision(&item, Some((meta.len(), modified(&meta)?))) != expected
        || campaign(state, campaign_id)? != root
    {
        return Err(CONFLICT.into());
    }
    Ok(Preview {
        source: PreviewSource::Campaign(file, None),
        mime,
        size: info.size,
    })
}

pub(super) fn campaign(state: &AppState, campaign_id: &str) -> Result<PathBuf, String> {
    // Called on each download/encode poll and preview range request. Avoid
    // cloning all campaign settings while holding the shared campaign lock.
    state
        .lock()
        .map_err(error)?
        .as_ref()
        .filter(|open| open.meta.id == campaign_id)
        .map(|open| open.root.clone())
        .ok_or_else(|| "The open campaign changed.".into())
}

pub(super) fn staging_file(dir: &Path) -> Result<NamedTempFile, String> {
    tempfile::Builder::new()
        .prefix(".scene-import-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(error)
}

// Hash the complete input and optionally copy it in the same bounded pass.
fn hash_into(
    input: &mut File,
    mut output: impl Write,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<(u64, String), String> {
    let before = input.metadata().map_err(error)?;
    let size = before.len();
    if !before.is_file() || size == 0 {
        return Err("Choose a non-empty media file.".into());
    }
    let mut buf = vec![0; CHUNK];
    let mut sha = Sha256::new();
    let mut copied = 0;
    while copied < size {
        progress((copied.saturating_mul(95) / size) as u8)?;
        let n = input.read(&mut buf).map_err(error)?;
        if n == 0 || copied + n as u64 > size {
            return Err(CONFLICT.into());
        }
        output.write_all(&buf[..n]).map_err(error)?;
        sha.update(&buf[..n]);
        copied += n as u64;
    }
    let after = input.metadata().map_err(error)?;
    if size != after.len() || before.modified().ok() != after.modified().ok() {
        return Err(CONFLICT.into());
    }
    Ok((size, hex_digest(&sha.finalize().into())))
}

// Files selected by the GM and playback snapshots must always be copied.
pub(super) fn stage(
    source: &Path,
    dir: &Path,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<(NamedTempFile, u64, String), String> {
    let mut input = File::open(source).map_err(error)?;
    let mut tmp = staging_file(dir)?;
    let (size, sha) = hash_into(&mut input, &mut tmp, progress)?;
    tmp.as_file().sync_all().map_err(error)?;
    progress(95)?;
    Ok((tmp, size, sha))
}

// Only the importer's disposable FFmpeg output may move. Rename onto our
// own reserved temp path so cancellation still removes the unpublished
// bytes. A campaign on another volume needs the ordinary streaming copy.
fn stage_download(
    source: &Path,
    dir: &Path,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<(NamedTempFile, u64, String), String> {
    let path = staging_file(dir)?.into_temp_path();
    let mut file = File::options()
        .read(true)
        .write(true)
        .open(source)
        .map_err(error)?;
    if fs::rename(source, &path).is_err() {
        drop(file);
        drop(path);
        return stage(source, dir, progress);
    }
    let (size, sha) = hash_into(&mut file, std::io::sink(), progress)?;
    file.sync_all().map_err(error)?;
    progress(95)?;
    Ok((NamedTempFile::from_parts(file, path), size, sha))
}

// Existing picture records don't have a source checksum until approval.
// Compare only candidates of the same type and size. For clips the digest
// is recorded on import, so finding duplicates needs no full media scan.
fn duplicate(
    state: &AppState,
    root: &Path,
    ext: &str,
    size: u64,
    sha: &str,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<Option<String>, String> {
    for path in files(root, RECORDS)? {
        progress(97)?;
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(item) = media::original(root, id) else {
            continue;
        };
        if item.record.extension != ext {
            continue;
        }
        let same = if let Some(info) = &item.clip {
            info.size == size
                && info.sha256 == sha
                && source_status(state, &item, stamp(&item.path)?)? == "ready"
        } else {
            media::file_digest(&item.path, &[size as usize])?
                .is_some_and(|hash| hex_digest(&hash) == sha)
        };
        if same {
            return Ok(Some(id.to_owned()));
        }
    }
    Ok(None)
}

enum Input<'a> {
    Local { relink_id: Option<&'a str> },
    Download,
}

// Check the whole selection before staging the first file. Leave unreadable
// paths to the normal per-file error handling so the other imports still run.
pub(crate) fn import_size(
    state: &AppState,
    campaign_id: &str,
    paths: &[String],
) -> Result<u64, String> {
    campaign(state, campaign_id)?;
    Ok(paths
        .iter()
        .map(Path::new)
        .filter(|path| path.is_absolute() && real_path(path, false).unwrap_or(false))
        .filter_map(|path| fs::metadata(path).ok())
        .fold(0u64, |total, file| total.saturating_add(file.len())))
}

pub(crate) fn import(
    state: &AppState,
    campaign_id: &str,
    source: &Path,
    relink_id: Option<&str>,
    progress: impl FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    import_file(
        state,
        campaign_id,
        source,
        Input::Local { relink_id },
        progress,
    )
}

pub(super) fn import_download(
    state: &AppState,
    campaign_id: &str,
    output: &Path,
    progress: impl FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    import_file(state, campaign_id, output, Input::Download, progress)
}

fn import_file(
    state: &AppState,
    campaign_id: &str,
    source: &Path,
    input: Input<'_>,
    mut progress: impl FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    let root = campaign(state, campaign_id)?;
    let name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Choose a named file.")?
        .to_string();
    check_name(&name)?;
    let mut ext = source
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if ext == "jpeg" {
        ext = "jpg".into();
    }
    let image = matches!(ext.as_str(), "png" | "jpg");
    if !image && !matches!(ext.as_str(), "mp3" | "wav" | "mp4") {
        return Err("Choose a PNG, JPEG, MP3, PCM WAV or H.264 MP4 file.".into());
    }
    if !source.is_absolute() || !real_path(source, false)? {
        return Err("Choose an existing media file.".into());
    }
    if image && fs::metadata(source).map_err(error)?.len() > media::MAX_BYTES as u64 {
        return Err("Choose a PNG or JPEG up to 16 MiB.".into());
    }
    let originals = folder(&root, ORIGINALS, true)?;
    let ((tmp, size, sha), relink_id) = match input {
        Input::Local { relink_id } => (stage(source, &originals, &mut progress)?, relink_id),
        Input::Download => (stage_download(source, &originals, &mut progress)?, None),
    };
    // Close the writer before recording its modification time on Windows.
    let tmp = tmp.into_temp_path();
    let clip = if image {
        let data = bytes(&tmp, media::MAX_BYTES)?;
        media::decode(&data)?;
        if data.starts_with(b"\x89PNG") != (ext == "png") {
            return Err("The picture format and extension differ.".into());
        }
        None
    } else {
        let info = probe::probe(&tmp, &ext)?;
        Some(Metadata {
            size,
            sha256: sha.clone(),
            modified_ns: modified(&fs::metadata(&tmp).map_err(error)?)?,
            codec: info.codec,
            duration_ms: info.duration_ms,
            audio_tracks: info.audio_tracks,
            standalone: false,
        })
    };
    let existing = if relink_id.is_none() {
        duplicate(state, &root, &ext, size, &sha, &mut progress)?
    } else {
        None
    };
    progress(99)?;

    // Only publish complete, validated files. Recheck the destination after
    // slow work so switching campaigns mid-copy cannot redirect an import.
    let guard = state.lock().map_err(error)?;
    if !guard
        .as_ref()
        .is_some_and(|open| open.root == root && open.meta.id == campaign_id)
    {
        return Err("The open campaign changed.".into());
    }
    // A save may have held the campaign lock while the GM cancelled.
    progress(99)?;
    if let Some(id) = existing {
        return Ok(json!({"id":id,"duplicate":true}));
    }
    let id = if let Some(id) = relink_id {
        let item = media::original(&root, id)?;
        if metadata(&item)?.sha256 != sha || item.record.extension != ext {
            return Err("Choose an exact copy of the original clip.".into());
        }
        if real_path(&item.path, false)? {
            return Err("Move the changed copy aside before relinking.".into());
        }
        tmp.persist_noclobber(&item.path).map_err(error)?;
        id.to_owned()
    } else {
        media::store(&root, name, &ext, clip, |path| {
            tmp.persist_noclobber(path).map_err(error)
        })?
    };
    drop(guard);
    state.bump_with(if image {
        DiskChanges::scene_assets()
    } else {
        DiskChanges::scene_files()
    });
    Ok(json!({"id":id,"duplicate":false}))
}

pub(crate) fn remove(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    expected: &str,
) -> Result<(), String> {
    let root = campaign(state, campaign_id)?;
    let item = media::original(&root, id)?;
    let clip = summary(state, &item)?;
    if clip.revision != expected || clip.status == "changed" {
        return Err(CONFLICT.into());
    }
    if !clip.unreadable_cuts.is_empty() {
        return Err(
            "Repair the unreadable playback copies listed in Media before deleting the original."
                .into(),
        );
    }
    let guard = state.lock().map_err(error)?;
    if !guard
        .as_ref()
        .is_some_and(|open| open.root == root && open.meta.id == campaign_id)
    {
        return Err(CONFLICT.into());
    }
    let item = media::original(&root, id)?;
    check_clip_references(&root, id, None)?;
    if !files(&root, &prepared::records(id))?.is_empty() {
        return Err("Remove the playback copies before deleting the original.".into());
    }
    let current = stamp(&item.path)?;
    if revision(&item, current) != expected {
        return Err(CONFLICT.into());
    }
    if current.is_some() {
        fs::remove_file(&item.path).map_err(error)?;
    }
    fs::remove_file(item.record_path).map_err(error)?;
    drop(guard);
    state.bump_with(DiskChanges::scene_files());
    Ok(())
}
