//! FFmpeg receives an immutable, checked local snapshot and a fixed demuxer.
//! Only complete, opted-in movies can reuse compressed samples. Trims
//! always decode and encode from the private source.
use super::prepared::{Files, Fingerprint, Mode, Output, Record, Remux, Spec};
use super::*;
use std::ops::Range;
use std::process::{Command, Stdio};
use tempfile::TempPath;

mod remux;
#[cfg(test)]
mod trial;

const FAILED: &str = "FFmpeg could not prepare this range. Check the selected stream, free space and encoder support for H.264 and AAC.";
const TOOL: &str = "Install FFmpeg with libx264 and AAC support on the campaign computer. Put ffmpeg on PATH or set CAMPAIGN_FORGE_FFMPEG to its full path.";

pub(crate) fn ffmpeg() -> Result<Command, String> {
    let mut cmd = desktop::media_tool("ffmpeg", "CAMPAIGN_FORGE_FFMPEG", TOOL)?;
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-threads",
        "2",
        "-protocol_whitelist",
        "file",
    ]);
    Ok(cmd)
}

// Leave CPU capacity for decoding and the live table. Limit only the
// output encoder here, independently of the input and filter threads.
fn video_threads(cpus: usize) -> usize {
    if cpus == 1 {
        return 1;
    }
    cpus.div_ceil(2).clamp(2, 8)
}

pub(super) fn video_encoder_threads() -> usize {
    std::thread::available_parallelism().map_or(2, |n| video_threads(n.get()))
}

#[test]
fn video_encoding_scales_with_available_cpus_and_caps_at_eight() {
    for (cpus, threads) in [(1, 1), (2, 2), (4, 2), (8, 4), (16, 8), (64, 8)] {
        assert_eq!(video_threads(cpus), threads);
    }
}

fn run(
    mut cmd: Command,
    dir: &Path,
    duration_ms: Option<u64>,
    progress: impl FnMut(u8) -> Result<(), String>,
) -> Result<Option<TempPath>, String> {
    let file = desktop::staging_file(dir)?;
    let mut child = cmd
        .args(["-progress", "pipe:2", "-nostats", "pipe:1"])
        .stdout(file.reopen().map_err(error)?)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| TOOL)?;
    let timeout = if duration_ms.is_some() {
        ffmpeg_progress::ENCODE_TIMEOUT
    } else {
        Duration::from_secs(60) // Single poster frame.
    };
    let status = ffmpeg_progress::wait(&mut child, duration_ms, timeout, progress)?;
    if !status.success() {
        return Ok(None);
    }
    file.as_file().sync_all().map_err(error)?;
    Ok(Some(file.into_temp_path()))
}

pub(super) fn describe(path: &Path, sha256: String) -> Result<Fingerprint, String> {
    let (size, modified_ns) = stamp(path)?.ok_or(CONFLICT)?;
    Ok(Fingerprint {
        size,
        modified_ns,
        sha256,
    })
}

struct Encoder<'a> {
    dir: &'a Path,
    snapshot: &'a Path,
    demuxer: &'static str,
    range: Range<u64>,
    files: &'a Files,
    staged: Vec<(TempPath, PathBuf)>,
}

impl Encoder<'_> {
    fn input(&self, cmd: &mut Command) {
        cmd.args(["-f", self.demuxer, "-i"])
            .arg(self.snapshot)
            .args([
                "-map_metadata",
                "-1",
                "-map_metadata:s",
                "-1",
                "-map_chapters",
                "-1",
                "-sn",
                "-dn",
                "-fflags",
                "+bitexact",
            ]);
    }

    fn encode(
        &mut self,
        audio: Option<usize>,
        window: Range<u8>,
        progress: &mut dyn FnMut(u8) -> Result<(), String>,
    ) -> Result<Output, String> {
        let mut cmd = ffmpeg()?;
        let video = audio.is_none();
        // Seek near a late video cut instead of decoding hours of frames.
        // Preserve the input timeline and let trim enforce the exact window
        // after the previous keyframe. Seeking AAC can change decoded samples.
        let seek_seconds = (self.range.start / 1000).saturating_sub(1);
        if video && seek_seconds > 0 {
            cmd.args(["-copyts", "-start_at_zero", "-ss"])
                .arg(seek_seconds.to_string());
        }
        cmd.args(["-filter_threads", "2"]);
        self.input(&mut cmd);
        let seconds = |ms: u64| format!("{}.{:03}", ms / 1000, ms % 1000);
        let trim = format!(
            "start={}:end={}",
            seconds(self.range.start),
            seconds(self.range.end)
        );
        if let Some(track) = audio {
            cmd.args(["-threads", "2", "-map"])
                .arg(format!("0:a:{track}"))
                .args(["-vn", "-af"])
                .arg(format!("atrim={trim},asetpts=PTS-STARTPTS"))
                .args([
                    "-c:a",
                    "aac",
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                    "-b:a",
                    "160k",
                    "-frag_duration",
                    "1000000",
                    "-movflags",
                    "+empty_moov+default_base_moof+skip_trailer",
                ]);
        } else {
            // Reset timestamps after rounding to 30 fps. Some FFmpeg builds
            // otherwise hold the final frame until the *source* end time.
            let fit = r"scale=w=min(iw\,1920):h=min(ih\,1080):force_original_aspect_ratio=decrease";
            let even = "scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1";
            let filter = format!("trim={trim},fps=30,setpts=PTS-STARTPTS,{fit},{even}");
            cmd.arg("-threads")
                .arg(video_encoder_threads().to_string())
                .args(["-map", "0:v:0", "-an", "-vf", &filter])
                .args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-profile:v",
                    "baseline",
                    "-level:v",
                    "4.0",
                    "-bf",
                    "0",
                    "-pix_fmt",
                    "yuv420p",
                ])
                .args([
                    "-g",
                    "30",
                    "-keyint_min",
                    "30",
                    "-sc_threshold",
                    "0",
                    "-b:v",
                    "3000k",
                    "-maxrate",
                    "5000k",
                    "-bufsize",
                    "5000k",
                ])
                .args([
                    "-bsf:v",
                    "filter_units=remove_types=6",
                    "-video_track_timescale",
                    "90000",
                ])
                .args([
                    "-movflags",
                    "+frag_keyframe+empty_moov+default_base_moof+skip_trailer",
                ]);
        }
        cmd.args(["-f", "mp4"]);
        // Leave room for the index, poster (97), source check (98) and save (99).
        let check = window.end - 4;
        let duration_ms = self.range.end - self.range.start;
        let media = run(cmd, self.dir, Some(duration_ms), |p| {
            progress(window.start + (u16::from(p) * u16::from(check - window.start) / 100) as u8)
        })?
        .ok_or(FAILED)?;
        let indexed = (window.end - 1).min(if video { 96 } else { 97 });
        let (sha256, index) =
            fragments::Index::build(&media, video, |p| progress((check + p / 25).min(indexed)))?;
        progress(indexed)?;
        self.stage_track(video, media, sha256, index)
    }

    fn stage_track(
        &mut self,
        video: bool,
        media: TempPath,
        sha256: String,
        index: Vec<u8>,
    ) -> Result<Output, String> {
        let mut sidecar = desktop::staging_file(self.dir)?;
        sidecar.write_all(&index).map_err(error)?;
        sidecar.as_file().sync_all().map_err(error)?;
        let sidecar = sidecar.into_temp_path();
        let output = Output {
            media: describe(&media, sha256)?,
            index: describe(&sidecar, digest(&index))?,
        };
        self.staged.push((sidecar, self.files.index(video)));
        self.staged.push((media, self.files.media(video)));
        Ok(output)
    }

    // Decode the approved picture from the silent output, not the source.
    fn poster(
        &mut self,
        progress: &mut dyn FnMut(u8) -> Result<(), String>,
    ) -> Result<Fingerprint, String> {
        progress(97)?;
        let target = self.files.media(true);
        let (video, _) = self
            .staged
            .iter()
            .find(|(_, path)| path == &target)
            .ok_or(CONFLICT)?;
        let mut cmd = ffmpeg()?;
        cmd.args(["-f", "mov", "-i"]).arg(video).args([
            "-map",
            "0:v:0",
            "-map_metadata",
            "-1",
            "-an",
            "-sn",
            "-dn",
            "-frames:v",
            "1",
            "-c:v",
            "mjpeg",
            "-threads",
            "2",
            "-q:v",
            "2",
            "-f",
            "image2pipe",
        ]);
        let file = run(cmd, self.dir, None, |_| progress(97))?.ok_or(FAILED)?;
        let frame = bytes(&file, media::MAX_BYTES)?;
        media::decode(&frame)?;
        let fingerprint = describe(&file, digest(&frame))?;
        self.staged.push((file, self.files.poster()));
        Ok(fingerprint)
    }

    fn publish(self, text: &str) -> Result<(), String> {
        let mut installed = vec![];
        let commit = || {
            for (tmp, path) in self.staged {
                tmp.persist_noclobber(&path).map_err(error)?;
                installed.push(path);
            }
            write(&self.files.record, text.as_bytes(), None)
        };
        if let Err(e) = commit() {
            for path in installed {
                let _ = fs::remove_file(path);
            }
            return Err(e);
        }
        Ok(())
    }
}

fn change<T>(
    state: &AppState,
    root: &Path,
    campaign_id: &str,
    apply: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let guard = state.lock().map_err(error)?;
    if !guard
        .as_ref()
        .is_some_and(|open| open.root == root && open.meta.id == campaign_id)
    {
        return Err(CONFLICT.into());
    }
    let result = apply()?;
    drop(guard);
    state.bump_with(DiskChanges::scene_files());
    Ok(result)
}

#[cfg(test)]
pub(crate) fn prepare(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    expected: &str,
    start_ms: u64,
    end_ms: u64,
    audio_track: Option<usize>,
) -> Result<Value, String> {
    prepare_with_progress(
        state,
        campaign_id,
        id,
        expected,
        start_ms..end_ms,
        audio_track,
        &mut |_| Ok(()),
    )
}

#[cfg(test)]
pub(crate) fn prepare_with_progress(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    expected: &str,
    range: Range<u64>,
    audio_track: Option<usize>,
    progress: &mut dyn FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    prepare_selected(
        state,
        campaign_id,
        id,
        expected,
        range,
        (audio_track, true),
        progress,
    )
}

pub(crate) fn prepare_selected(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    expected: &str,
    range: Range<u64>,
    (audio_track, allow_remux): (Option<usize>, bool),
    progress: &mut dyn FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    let (start_ms, end_ms) = (range.start, range.end);
    let root = desktop::campaign(state, campaign_id)?;
    let item = media::original(&root, id)?;
    let info = metadata(&item)?;
    if revision(&item, stamp(&item.path)?) != expected {
        return Err(CONFLICT.into());
    }
    if info.standalone {
        return Err("This recording came from an adventure pack as a finished playback copy. Import the original recording to prepare another one.".into());
    }
    let demuxer = match item.record.extension.as_str() {
        "mp4" => "mov",
        "mp3" => "mp3",
        "wav" => "wav",
        _ => return Err(CONFLICT.into()),
    };
    if start_ms >= end_ms || end_ms > info.duration_ms || end_ms - start_ms > prepared::MAX_DURATION
    {
        return Err("Choose a range within the clip, up to four hours.".into());
    }
    if audio_track.is_some_and(|i| i >= info.audio_tracks)
        || audio_track.is_none() && demuxer != "mov"
    {
        return Err("Choose an available audio track.".into());
    }
    ffmpeg()?;
    let mut check = |p| campaign_progress(state, campaign_id, &root, progress, p);
    let dir = folder(&root, ORIGINALS, false)?;
    let (snapshot, size, hash) = desktop::stage(&item.path, &dir, &mut |p| check(p / 10))?;
    if size != info.size || hash != info.sha256 {
        return Err("The original changed. Relink it or import a new file.".into());
    }
    let source = describe(&item.path, hash)?;
    let cut_id = Uuid::new_v4().to_string();
    let files = Files::new(&root, id, &cut_id, true)?;
    let mut encoder = Encoder {
        dir: &dir,
        snapshot: snapshot.path(),
        demuxer,
        range,
        files: &files,
        staged: vec![],
    };
    let has_video = demuxer == "mov";
    let candidate = if allow_remux && has_video && start_ms == 0 && end_ms == info.duration_ms {
        check(10)?;
        eligibility::candidate(encoder.snapshot, end_ms, audio_track)
    } else {
        None
    };
    // Try the picture first. If rejected, no copied sound can survive into
    // the converted result. Reserve space in the progress bar for fallback.
    let mut start = 10;
    let mut video = None;
    let mut audio = None;
    let mut remux = None;
    if let Some(source) = candidate {
        video = encoder.try_copy(&source, None, 10..20, &mut check)?;
        start = 20;
        if video.is_some() {
            if let Some(track) = audio_track
                && source.audio_rate.is_some()
            {
                audio = encoder.try_copy(&source, Some(track), 20..30, &mut check)?;
                start = 30;
            }
            remux = Some(Remux {
                video_codec: source.video_codec,
                audio_rate: source.audio_rate.filter(|_| audio.is_some()),
            });
        }
    }
    if let Some(track) = audio_track
        && audio.is_none()
    {
        let end = if has_video && video.is_none() { 30 } else { 99 };
        audio = Some(encoder.encode(Some(track), start..end, &mut check)?);
        start = end;
    }
    if has_video && video.is_none() {
        video = Some(encoder.encode(None, start..99, &mut check)?);
    }
    let poster = has_video.then(|| encoder.poster(&mut check)).transpose()?;
    // A sync client can replace the original while FFmpeg reads the snapshot,
    // even preserving its timestamp. Check the bytes outside the campaign lock.
    let current = stamp(&item.path)?.ok_or(CONFLICT)?;
    if current != (source.size, source.modified_ns)
        || !state
            .clip_checks
            .verify(&item.path, &item.path, &source, current, || check(98))?
    {
        return Err("The original changed. Relink it or import a new file.".into());
    }
    let record = Record::for_screens(Spec {
        version: prepared::CURRENT_VERSION,
        remux,
        id: cut_id.clone(),
        clip_id: id.to_owned(),
        source,
        start_ms,
        end_ms,
        audio_track,
        video,
        audio,
        poster,
    })?;
    let text = document(&record, "")?;
    check(99)?;
    change(state, &root, campaign_id, || {
        let current = media::original(&root, id)?;
        if revision(&current, stamp(&current.path)?) != expected {
            return Err(CONFLICT.into());
        }
        Files::new(&root, id, &cut_id, false)?;
        // Recheck cancellation if acquiring the campaign lock took time.
        progress(99)?;
        encoder.publish(&text)
    })?;
    let cut = prepared::load(state, &root, &item, &cut_id, Mode::Inspect)?.cut;
    Ok(json!(cut))
}

pub(crate) fn approve(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    cut_id: &str,
    expected: &str,
    approved: bool,
) -> Result<(), String> {
    let root = desktop::campaign(state, campaign_id)?;
    if approved {
        // Verify the bytes outside the campaign lock before restoring access.
        let item = media::original(&root, id)?;
        let verified = prepared::load(state, &root, &item, cut_id, Mode::Verify)?;
        if verified.cut.revision != expected || verified.cut.status != "ready" {
            return Err(CONFLICT.into());
        }
    }
    change(state, &root, campaign_id, || {
        let item = media::original(&root, id)?;
        let mut data = prepared::load(state, &root, &item, cut_id, Mode::Deliver)?;
        if data.cut.revision != expected || (approved && data.cut.status != "ready") {
            return Err(CONFLICT.into());
        }
        if approved {
            data.record.nonce = Uuid::new_v4().to_string();
            data.record.approval = Some(data.record.binding()?);
            data.record.revoked_binding = None;
        } else if let Some(binding) = data.record.approval.take() {
            data.record.revoked_binding = Some(binding);
        }
        // Preserve handwritten notes and unknown fields at every depth.
        let (header, body) =
            frontmatter::split(std::str::from_utf8(&data.raw).map_err(error)?).ok_or(CONFLICT)?;
        let mut header: yaml::Value = yaml::from_str(header).map_err(error)?;
        header["nonce"] = data.record.nonce.into();
        header["approval"] = yaml::to_value(data.record.approval).map_err(error)?;
        if let Some(binding) = data.record.revoked_binding {
            header["revokedBinding"] = binding.into();
        } else if let Some(fields) = header.as_mapping_mut() {
            fields.remove("revokedBinding");
        }
        let text = document(&header, body)?;
        write(
            &data.files.record,
            text.as_bytes(),
            Some(&digest(&data.raw)),
        )
    })
}

pub(crate) fn remove_cut(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    cut_id: &str,
    expected: &str,
) -> Result<(), String> {
    let root = desktop::campaign(state, campaign_id)?;
    let item = media::original(&root, id)?;
    let checked = prepared::load(state, &root, &item, cut_id, Mode::Verify)?;
    if checked.cut.revision != expected {
        return Err(CONFLICT.into());
    }
    if checked.cut.status == "changed" {
        return Err("Move the changed file aside before deleting this playback copy.".into());
    }
    change(state, &root, campaign_id, || {
        let item = media::original(&root, id)?;
        let data = prepared::load(state, &root, &item, cut_id, Mode::Deliver)?;
        if data.cut.revision != expected {
            return Err(CONFLICT.into());
        }
        check_clip_references(&root, id, Some(cut_id))?;
        let mut paths = vec![];
        if data.cut.audio_track.is_some() {
            paths.extend([data.files.media(false), data.files.index(false)]);
        }
        if data.cut.video {
            paths.extend([
                data.files.media(true),
                data.files.index(true),
                data.files.poster(),
            ]);
        }
        paths.push(data.files.record);
        for path in paths {
            if real_path(&path, false)? {
                fs::remove_file(path).map_err(error)?;
            }
        }
        Ok(())
    })
}
