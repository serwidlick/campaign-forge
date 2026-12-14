//! Private media on the campaign computer. A clip is never a picture or a
//! playback approval. No source path outside the campaign goes in its record.
use super::*;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

#[cfg(desktop)]
mod desktop;
mod fragments;
mod prepared;
#[cfg(all(test, desktop))]
mod tests;
#[cfg(desktop)]
pub(crate) mod youtube;
#[cfg(all(test, desktop))]
pub(crate) use encode::ffmpeg as test_ffmpeg;
pub(crate) use prepared::{Checks, Stream, poster, resolve};
#[cfg(all(test, desktop))]
pub(crate) use tests::test_playback_clip;
#[cfg(desktop)]
mod encode;
#[cfg(desktop)]
pub(crate) use desktop::{import, preview, remove};
#[cfg(desktop)]
pub(crate) use encode::{approve, prepare, remove_cut};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Metadata {
    size: u64,
    sha256: String,
    modified_ns: u64,
    codec: String,
    duration_ms: u64,
    #[serde(default)]
    audio_tracks: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Clip {
    pub id: String,
    pub name: String,
    extension: String,
    revision: String,
    codec: String,
    duration_ms: u64,
    size: u64,
    status: &'static str,
    audio_tracks: usize,
    cuts: Vec<prepared::Cut>,
}

fn modified(meta: &fs::Metadata) -> Result<u64, String> {
    Ok(meta
        .modified()
        .map_err(error)?
        .duration_since(UNIX_EPOCH)
        .map_err(error)?
        .as_nanos() as u64)
}

fn stamp(path: &Path) -> Result<Option<(u64, u64)>, String> {
    if !real_path(path, false)? {
        return Ok(None);
    }
    let meta = fs::metadata(path).map_err(error)?;
    Ok(Some((meta.len(), modified(&meta)?)))
}

fn source_status(
    state: &AppState,
    item: &media::Original,
    current: Option<(u64, u64)>,
) -> Result<&'static str, String> {
    let Some(current) = current else {
        return Ok("missing");
    };
    let info = metadata(item)?;
    let expected = prepared::Fingerprint {
        size: info.size,
        modified_ns: info.modified_ns,
        sha256: info.sha256.clone(),
    };
    Ok(
        if state.clip_checks.matches(
            &item.path,
            &item.path,
            &expected,
            current,
            prepared::Mode::Inspect,
        )? {
            "ready"
        } else {
            "changed"
        },
    )
}

fn metadata(item: &media::Original) -> Result<&Metadata, String> {
    item.clip
        .as_ref()
        .filter(|info| {
            info.size > 0
                && info.duration_ms > 0
                && info.sha256.len() == 64
                && info.sha256.bytes().all(|b| b.is_ascii_hexdigit())
                && item.record.approved_sha256.is_none()
        })
        .ok_or_else(|| "Invalid private clip record.".into())
}

impl Metadata {
    fn audio_tracks(&self) -> usize {
        self.audio_tracks
            .unwrap_or_else(|| usize::from(self.codec != "H.264"))
    }
}

fn revision(item: &media::Original, current: Option<(u64, u64)>) -> String {
    digest(format!("{}:{current:?}", item.record_revision).as_bytes())
}

pub(super) fn summary(state: &AppState, item: &media::Original) -> Result<Clip, String> {
    let info = metadata(item)?;
    let current = stamp(&item.path)?;
    let revision = revision(item, current);
    let status = source_status(state, item, current)?;
    Ok(Clip {
        id: item.record.id.clone(),
        name: item.record.name.clone(),
        extension: item.record.extension.clone(),
        revision,
        size: current.map_or(0, |s| s.0),
        status,
        codec: info.codec.clone(),
        duration_ms: info.duration_ms,
        audio_tracks: info.audio_tracks(),
        cuts: prepared::list(state, item)?,
    })
}
