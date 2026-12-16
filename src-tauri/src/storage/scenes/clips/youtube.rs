//! Explicit desktop imports only. The helper sees a single public video ID,
//! never a campaign path. Only a complete local file enters ordinary import.
mod convert;
#[cfg(test)]
mod tests;

use super::{AppState, Path, Value, desktop, encode, wait_for_child};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const WARN_BYTES: u64 = 2 * 1024 * 1024 * 1024;
// Large downloads can exceed an hour. Still stop stalled transfers promptly.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(12 * 3600);
const DOWNLOAD_IDLE: Duration = Duration::from_secs(120);
const ADDRESS: &str = "Paste an HTTPS link to a single YouTube video.";
const TOOL: &str = "Install a supported Node.js version (22.22.2+, 24.15+ or 26+) on the campaign computer. Put node on PATH or set CAMPAIGN_FORGE_NODE to its full path.";
const FAILED: &str = "YouTube import failed. Check your connection or import a local file instead.";
const DISK: &str = "Could not save the temporary media. Check available disk space.";

// Conversion can take longer than the download. Report actual work within
// each stage so a multi-hour encode never looks like a stalled transfer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "stage",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Progress {
    Connecting,
    Downloading {
        bytes: u64,
        total: u64,
    },
    Converting {
        processed_ms: u64,
        duration_ms: Option<u64>,
    },
    Saving {
        percent: u8,
    },
}

struct DownloadWatch {
    last: Progress,
    advanced: Instant,
}

impl DownloadWatch {
    fn check(&mut self, update: Progress, now: Instant) -> Result<(), String> {
        if update != self.last {
            self.last = update;
            self.advanced = now;
        } else if now.duration_since(self.advanced) >= DOWNLOAD_IDLE {
            return Err("No download progress for two minutes. Check your connection and retry the YouTube import.".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    url: String,
    mode: Mode,
    quality: u16,
    authorised: bool,
    confirmed_download_bytes: Option<u64>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Video,
    Silent,
    Audio,
}

impl Request {
    fn video_id(&self) -> Result<String, String> {
        if !self.authorised {
            return Err("Confirm permission for automated access, download and use first.".into());
        }
        if !matches!(self.quality, 360 | 720 | 1080) {
            return Err("Choose 360p, 720p or 1080p.".into());
        }
        let raw = self.url.trim();
        if raw.len() > 2048 || raw.contains(['\\', '\r', '\n', '\t']) {
            return Err(ADDRESS.into());
        }
        let url = reqwest::Url::parse(raw).map_err(|_| ADDRESS)?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            return Err(ADDRESS.into());
        }
        let path = url.path().trim_end_matches('/');
        let id = match url.host_str() {
            Some("youtu.be") => path.strip_prefix('/').ok_or(ADDRESS)?.to_owned(),
            Some("youtube.com" | "www.youtube.com" | "music.youtube.com" | "m.youtube.com") => {
                if path == "/watch" {
                    let mut videos = url.query_pairs().filter(|(key, _)| key == "v");
                    let id = videos.next().ok_or(ADDRESS)?.1.into_owned();
                    if videos.next().is_some() {
                        return Err(ADDRESS.into());
                    }
                    id
                } else {
                    path.strip_prefix("/shorts/")
                        .or_else(|| path.strip_prefix("/embed/"))
                        .ok_or(ADDRESS)?
                        .to_owned()
                }
            }
            _ => return Err(ADDRESS.into()),
        };
        if id.len() != 11
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(ADDRESS.into());
        }
        Ok(id)
    }
}

#[derive(Deserialize)]
struct Header {
    title: String,
    total: u64,
    #[serde(default, rename = "durationMs")]
    duration_ms: Option<u64>,
    #[serde(default)]
    muxed: bool,
}

enum Download {
    Confirm(u64),
    Complete(Header),
}

fn size(input: &mut impl Read) -> Result<usize, String> {
    let mut bytes = [0; 4];
    input.read_exact(&mut bytes).map_err(|_| FAILED)?;
    Ok(u32::from_be_bytes(bytes) as usize)
}

// A metadata-only response must end before any stream data. For a confirmed
// transfer, bound each packet and enforce the declared total when known.
fn receive(
    input: impl Read,
    dir: &Path,
    request: &Request,
    progress: &Mutex<Progress>,
) -> Result<Download, String> {
    let mut input = BufReader::with_capacity(128 * 1024, input);
    let mut buffer = vec![0; 65536];
    let len = size(&mut input)?;
    if len > 2048 {
        return Err(FAILED.into());
    }
    input.read_exact(&mut buffer[..len]).map_err(|_| FAILED)?;
    let header: Header = serde_json::from_slice(&buffer[..len]).map_err(|_| FAILED)?;
    if (header.total == 0 || header.total >= WARN_BYTES)
        && request.confirmed_download_bytes != Some(header.total)
    {
        if input.read(&mut buffer[..1]).map_err(|_| FAILED)? != 0 {
            return Err(FAILED.into());
        }
        return Ok(Download::Confirm(header.total));
    }
    let report = |bytes| -> Result<(), String> {
        *progress.lock().map_err(|_| FAILED)? = Progress::Downloading {
            bytes,
            total: header.total,
        };
        Ok(())
    };
    report(0)?;
    let files: &[&str] = match request.mode {
        Mode::Audio => &["audio.bin"],
        Mode::Silent => &["video.bin"],
        Mode::Video if header.muxed => &["video.bin"],
        Mode::Video => &["video.bin", "audio.bin"],
    };
    let mut total = 0u64;
    for file in files {
        let file = File::create_new(dir.join(file)).map_err(|_| DISK)?;
        let mut output = BufWriter::with_capacity(512 * 1024, file);
        let before = total;
        loop {
            let n = size(&mut input)?;
            if n == 0 {
                break;
            }
            total = total.checked_add(n as u64).ok_or(FAILED)?;
            if header.total != 0 && total > header.total {
                return Err(FAILED.into());
            }
            let bytes = buffer.get_mut(..n).ok_or(FAILED)?;
            input.read_exact(bytes).map_err(|_| FAILED)?;
            output.write_all(bytes).map_err(|_| DISK)?;
            report(total)?;
        }
        if total == before {
            return Err(FAILED.into());
        }
        output.flush().map_err(|_| DISK)?;
    }
    if (header.total != 0 && total != header.total)
        || input.read(&mut buffer[..1]).map_err(|_| FAILED)? != 0
    {
        return Err(FAILED.into());
    }
    Ok(Download::Complete(header))
}

fn download(
    helper: &Path,
    id: &str,
    dir: &Path,
    request: &Request,
    progress: &mut impl FnMut(Progress) -> Result<(), String>,
) -> Result<Download, String> {
    if !helper.is_absolute() || !helper.is_file() {
        return Err(
            "The desktop YouTube importer is missing. Rebuild or reinstall Campaign Forge.".into(),
        );
    }
    let mode = match request.mode {
        Mode::Video => "video",
        Mode::Silent => "silent",
        Mode::Audio => "audio",
    };
    let mut cmd = desktop::media_tool("node", "CAMPAIGN_FORGE_NODE", TOOL)?;
    // Tauri canonicalizes resource paths. Windows accepts a verbatim working
    // directory, but Node cannot resolve a verbatim script argument.
    cmd.current_dir(helper.parent().ok_or(FAILED)?).env_clear();
    if let Some(system) = std::env::var_os("SystemRoot") {
        cmd.env("SystemRoot", system);
    }
    cmd.arg("--")
        .arg(helper.file_name().ok_or(FAILED)?)
        .arg(id)
        .arg(mode)
        .arg(request.quality.to_string())
        .arg(WARN_BYTES.to_string());
    if let Some(bytes) = request.confirmed_download_bytes {
        cmd.arg(bytes.to_string());
    }
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| TOOL)?;
    let pipe = child.stdout.take().expect("piped helper output");
    let transfer = Mutex::new(Progress::Connecting);
    let mut watch = DownloadWatch {
        last: Progress::Connecting,
        advanced: Instant::now(),
    };
    std::thread::scope(|scope| {
        let reader = scope.spawn(|| receive(pipe, dir, request, &transfer));
        let status = wait_for_child(&mut child, DOWNLOAD_TIMEOUT, || {
            let update = *transfer.lock().map_err(|_| FAILED)?;
            progress(update)?;
            watch.check(update, Instant::now())
        })?;
        let received = reader.join().map_err(|_| FAILED)?;
        match status.code() {
            Some(0) => received,
            Some(10) => Err("Choose a publicly accessible, recorded YouTube video.".into()),
            Some(11) => Err("Choose a recorded video up to four hours long.".into()),
            Some(12) => {
                Err("No compatible MP4 stream. Try another quality or import a local file.".into())
            }
            Some(14) => Err(TOOL.into()),
            _ => Err(received.err().unwrap_or_else(|| FAILED.into())),
        }
    })
}

fn filename(title: &str, id: &str, mode: Mode) -> String {
    let mut name = String::new();
    for ch in title.chars() {
        if name.len() >= 120 {
            break;
        }
        if !ch.is_control() && !r#"<>:"/\|?*"#.contains(ch) {
            name.push(ch);
        }
    }
    let title = name.trim().trim_matches('.');
    let label = if title.is_empty() { id } else { title };
    let ext = if matches!(mode, Mode::Audio) {
        "mp3"
    } else {
        "mp4"
    };
    format!("YouTube - {label}.{ext}")
}

pub(crate) fn import(
    state: &AppState,
    campaign_id: &str,
    helper: &Path,
    request: Request,
    mut progress: impl FnMut(Progress) -> Result<(), String>,
) -> Result<Value, String> {
    let id = request.video_id()?;
    let root = desktop::campaign(state, campaign_id)?;
    let mut check = |p| super::campaign_progress(state, campaign_id, &root, &mut progress, p);
    check(Progress::Connecting)?;
    encode::ffmpeg()?;
    let temp = tempfile::Builder::new()
        .prefix("campaign-media-")
        .tempdir()
        .map_err(|_| DISK)?;
    let inputs = tempfile::tempdir_in(temp.path()).map_err(|_| DISK)?;
    let header = match download(helper, &id, inputs.path(), &request, &mut check)? {
        Download::Confirm(bytes) => return Ok(serde_json::json!({"confirmDownload": bytes})),
        Download::Complete(header) => header,
    };
    let output = temp.path().join(filename(&header.title, &id, request.mode));
    convert::convert(
        inputs.path(),
        request.mode,
        request.quality,
        &output,
        header.duration_ms,
        &mut check,
    )?;
    // Drop the source streams before staging the result. The library moves
    // the temporary output on the same volume and copies it across volumes.
    inputs
        .close()
        .map_err(|_| "Could not remove temporary media streams.")?;
    check(Progress::Saving { percent: 0 })?;
    desktop::import_download(state, campaign_id, &output, |percent| {
        progress(Progress::Saving { percent })
    })
}
