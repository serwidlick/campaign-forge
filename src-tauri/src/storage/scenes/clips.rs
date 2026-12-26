//! Private media on the campaign computer. A clip is never a picture or a
//! playback approval. No source path outside the campaign goes in its record.
use super::*;
#[cfg(desktop)]
use std::process::{Child, ExitStatus};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
#[cfg(desktop)]
use std::time::{Duration, Instant};

mod avc;
pub(crate) use avc::AvcProfile;
mod builtin;
pub(super) use builtin::built_in_sounds;
#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
mod eligibility;
#[cfg(desktop)]
mod ffmpeg_progress;
mod fragments;
mod prepared;
#[cfg(desktop)]
pub(in crate::storage) mod standalone;
#[cfg(all(test, desktop))]
mod tests;
#[cfg(desktop)]
pub(crate) mod upgrade;
#[cfg(desktop)]
pub(crate) mod youtube;
#[cfg(all(test, desktop))]
pub(crate) use encode::ffmpeg as test_ffmpeg;
pub(crate) use prepared::{Checks, Stream, poster, resolve};
#[cfg(all(test, desktop))]
pub(crate) use tests::{make_legacy_clip, test_finished_clip, test_playback_clip, test_video_clip};
#[cfg(desktop)]
mod encode;
#[cfg(desktop)]
pub(crate) use desktop::{import, import_size, preview, remove};
#[cfg(desktop)]
pub(crate) use encode::{approve, prepare_selected, remove_cut};
#[cfg(all(test, desktop))]
pub(crate) use encode::{prepare, prepare_with_progress};

// Stop long jobs when the GM switches campaigns. During the final locked
// publish, the caller already checks the campaign and polls progress directly.
#[cfg(desktop)]
fn campaign_progress<P>(
    state: &AppState,
    campaign_id: &str,
    root: &Path,
    progress: &mut dyn FnMut(P) -> Result<(), String>,
    update: P,
) -> Result<(), String> {
    progress(update)?;
    if desktop::campaign(state, campaign_id)? != root {
        return Err("The open campaign changed.".into());
    }
    Ok(())
}

// Always reap the child before dropping its temporary files, even when
// cancellation arrives while the child is stalled and no bytes are moving.
#[cfg(desktop)]
fn wait_for_child(
    child: &mut Child,
    timeout: Duration,
    mut check: impl FnMut() -> Result<(), String>,
) -> Result<ExitStatus, String> {
    let start = Instant::now();
    let err = loop {
        if let Err(err) = check() {
            break err;
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(_) => break "Could not wait for media processing.".into(),
        }
        if start.elapsed() >= timeout {
            break "Media processing timed out. Try a shorter clip.".into();
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let _ = child.kill();
    let _ = child.wait();
    Err(err)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Metadata {
    size: u64,
    sha256: String,
    modified_ns: u64,
    codec: String,
    duration_ms: u64,
    audio_tracks: usize,
    /// The original is itself a finished playback copy, from an adventure
    /// pack. It has no other cuts and may hold only sound.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    standalone: bool,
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    standalone: bool,
    cuts: Vec<prepared::Cut>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    unreadable_cuts: Vec<String>,
}

#[cfg(desktop)]
impl Clip {
    /// Availability for an offline link check. A private or revoked cut can
    /// still be referenced. Its permission is never a consequence of a link.
    pub(super) fn available_cuts(&self) -> Result<impl Iterator<Item = &str>, String> {
        if let Some(name) = self.unreadable_cuts.first() {
            return Err(format!(
                "Unreadable playback record: {RECORDS}/cuts/{}/{name}",
                self.id
            ));
        }
        Ok(self
            .cuts
            .iter()
            .filter(|cut| self.status == "ready" && cut.status == "ready")
            .map(|cut| cut.id.as_str()))
    }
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

impl Metadata {
    fn sound_only(&self) -> bool {
        self.standalone && self.codec == "AAC"
    }

    fn valid_for(&self, record: &media::Record) -> bool {
        self.size > 0
            && self.duration_ms > 0
            && self.sha256.len() == 64
            && self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            && record.approved_sha256.is_none()
    }
}

fn metadata(item: &media::Original) -> Result<&Metadata, String> {
    item.clip
        .as_ref()
        .filter(|info| info.valid_for(&item.record))
        .ok_or_else(|| "Invalid private clip record.".into())
}

fn revision(item: &media::Original, current: Option<(u64, u64)>) -> String {
    digest(format!("{}:{current:?}", item.record_revision).as_bytes())
}

pub(super) fn summary(state: &AppState, item: &media::Original) -> Result<Clip, String> {
    let info = metadata(item)?;
    let current = stamp(&item.path)?;
    let revision = revision(item, current);
    let status = source_status(state, item, current)?;
    let (cuts, unreadable_cuts) = prepared::list(state, item)?;
    Ok(Clip {
        id: item.record.id.clone(),
        name: item.record.name.clone(),
        // An MP4 with only sound is not a film.
        extension: match info.sound_only() {
            true => "m4a".into(),
            false => item.record.extension.clone(),
        },
        revision,
        size: current.map_or(0, |s| s.0),
        status,
        codec: info.codec.clone(),
        duration_ms: info.duration_ms,
        audio_tracks: info.audio_tracks,
        standalone: info.standalone,
        cuts,
        unreadable_cuts,
    })
}
