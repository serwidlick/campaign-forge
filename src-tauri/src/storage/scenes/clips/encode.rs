//! Desktop preparation runs before the GM reviews any output. FFmpeg receives
//! an immutable, checked local snapshot and a fixed demuxer. Only the selected
//! stream is decoded and re-encoded. No input packet, chapter or tag is copied.
use super::prepared::{Files, Fingerprint, Mode, Output, Record, Spec};
use super::*;
use std::process::{Command, Stdio};
use tempfile::TempPath;

const TOOL: &str = "Install FFmpeg with libx264 and AAC support on the campaign computer. Put ffmpeg on PATH or set CAMPAIGN_FORGE_FFMPEG to its full path.";

pub(crate) fn ffmpeg() -> Result<Command, String> {
    let path = if let Some(path) = std::env::var_os("CAMPAIGN_FORGE_FFMPEG") {
        PathBuf::from(path)
    } else {
        let paths = std::env::var_os("PATH").ok_or(TOOL)?;
        std::env::split_paths(&paths)
            .filter(|p| p.is_absolute())
            .map(|p| p.join(format!("ffmpeg{}", std::env::consts::EXE_SUFFIX)))
            .find(|p| p.is_file())
            .ok_or(TOOL)?
    };
    if !path.is_absolute() || !path.is_file() {
        return Err(TOOL.into());
    }
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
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

fn temporary(dir: &Path) -> Result<NamedTempFile, String> {
    tempfile::Builder::new()
        .prefix(".scene-import-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(error)
}

fn run(mut cmd: Command, dir: &Path) -> Result<TempPath, String> {
    let file = temporary(dir)?;
    let status = cmd
        .arg("pipe:1")
        .stdin(Stdio::null())
        .stdout(file.reopen().map_err(error)?)
        .stderr(Stdio::null())
        .status()
        .map_err(|_| TOOL)?;
    if !status.success() {
        return Err("FFmpeg could not prepare this range. Check the selected stream, free space and encoder support for H.264 and AAC.".into());
    }
    file.as_file().sync_all().map_err(error)?;
    Ok(file.into_temp_path())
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
    trim: String,
    files: &'a Files,
    staged: Vec<(TempPath, PathBuf)>,
}

impl Encoder<'_> {
    fn encode(&mut self, audio: Option<usize>) -> Result<Output, String> {
        let mut cmd = ffmpeg()?;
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
                "-threads",
                "2",
            ]);
        let video = audio.is_none();
        if let Some(track) = audio {
            cmd.arg("-map")
                .arg(format!("0:a:{track}"))
                .args(["-vn", "-af"])
                .arg(format!("atrim={},asetpts=PTS-STARTPTS", self.trim))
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
            let filter = format!("trim={},fps=30,setpts=PTS-STARTPTS,{fit},{even}", self.trim);
            cmd.args(["-map", "0:v:0", "-an", "-vf", &filter])
                .args([
                    "-c:v",
                    "libx264",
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
        let media = run(cmd, self.dir)?;
        let (sha256, index) = fragments::Index::build(&media, video)?;
        let mut sidecar = temporary(self.dir)?;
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
    fn poster(&mut self) -> Result<Fingerprint, String> {
        let video = &self.staged.last().ok_or(CONFLICT)?.0;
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
            "-q:v",
            "2",
            "-f",
            "image2pipe",
        ]);
        let file = run(cmd, self.dir)?;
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

pub(crate) fn prepare(
    state: &AppState,
    campaign_id: &str,
    id: &str,
    expected: &str,
    start_ms: u64,
    end_ms: u64,
    audio_track: Option<usize>,
) -> Result<Value, String> {
    let root = desktop::campaign(state, campaign_id)?;
    let item = media::original(&root, id)?;
    let info = metadata(&item)?;
    if revision(&item, stamp(&item.path)?) != expected {
        return Err(CONFLICT.into());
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
    if audio_track.is_some_and(|i| i >= info.audio_tracks())
        || audio_track.is_none() && demuxer != "mov"
    {
        return Err("Choose an available audio track.".into());
    }
    ffmpeg()?;
    let dir = folder(&root, ORIGINALS, false)?;
    let (snapshot, size, hash) = desktop::stage(&item.path, &dir, &mut |_| Ok(()))?;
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
        files: &files,
        staged: vec![],
        trim: format!(
            "start={}.{:03}:end={}.{:03}",
            start_ms / 1000,
            start_ms % 1000,
            end_ms / 1000,
            end_ms % 1000
        ),
    };
    let audio = audio_track.map(|i| encoder.encode(Some(i))).transpose()?;
    let (video, poster) = if demuxer == "mov" {
        (Some(encoder.encode(None)?), Some(encoder.poster()?))
    } else {
        (None, None)
    };
    let record = Record {
        spec: Spec {
            version: 1,
            id: cut_id.clone(),
            clip_id: id.to_owned(),
            source,
            start_ms,
            end_ms,
            audio_track,
            video,
            audio,
            poster,
        },
        approval: None,
        nonce: Uuid::new_v4().to_string(),
        extra: yaml::Mapping::new(),
    };
    let text = document(&record, "")?;
    change(state, &root, campaign_id, || {
        let current = media::original(&root, id)?;
        if revision(&current, stamp(&current.path)?) != expected {
            return Err(CONFLICT.into());
        }
        Files::new(&root, id, &cut_id, false)?;
        encoder.publish(&text)
    })?;
    let cut = prepared::load(state, &root, &item, &cut_id, Mode::Deliver)?.cut;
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
    let item = media::original(&root, id)?;
    if approved {
        let reviewed = prepared::load(state, &root, &item, cut_id, Mode::Verify)?;
        if reviewed.cut.revision != expected || reviewed.cut.status != "ready" {
            return Err(CONFLICT.into());
        }
        if !state
            .clip_checks
            .reviewed(&reviewed.files.record, &reviewed.cut)?
        {
            return Err("Preview each prepared output before approving the playback copy.".into());
        }
    }
    change(state, &root, campaign_id, || {
        let item = media::original(&root, id)?;
        let mut data = prepared::load(state, &root, &item, cut_id, Mode::Deliver)?;
        if data.cut.revision != expected || (approved && data.cut.status != "ready") {
            return Err(CONFLICT.into());
        }
        data.record.nonce = Uuid::new_v4().to_string();
        data.record.approval = if approved {
            Some(data.record.binding()?)
        } else {
            None
        };
        // Preserve handwritten notes and unknown fields at every depth.
        let (header, body) =
            frontmatter::split(std::str::from_utf8(&data.raw).map_err(error)?).ok_or(CONFLICT)?;
        let mut header: yaml::Value = yaml::from_str(header).map_err(error)?;
        header["nonce"] = data.record.nonce.into();
        header["approval"] = yaml::to_value(data.record.approval).map_err(error)?;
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
