//! Explicit desktop imports only. The helper sees a single public video ID,
//! never a campaign path. Only a complete local file enters ordinary import.
mod convert;
#[cfg(test)]
mod tests;

use super::{AppState, Path, Value, desktop, encode};
use serde::Deserialize;
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::process::{Child, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const ADDRESS: &str = "Paste an HTTPS link to a single YouTube video.";
const TOOL: &str = "Install a supported Node.js version (22.22.2+, 24.15+ or 26+) on the campaign computer. Put node on PATH or set CAMPAIGN_FORGE_NODE to its full path.";
const LIMIT: &str = "Choose a shorter video or a lower quality. The limit is 4 hours and 2 GiB.";
const FAILED: &str = "YouTube import failed. Check your connection or import a local file instead.";
const DISK: &str = "Could not save the temporary media. Check available disk space.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    url: String,
    mode: Mode,
    quality: u16,
    authorised: bool,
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

// Never let a stalled transfer or encoder keep the job slot indefinitely.
fn wait_for_child(
    child: &mut Child,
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
            Err(_) => break FAILED.to_owned(),
        }
        if start.elapsed() >= Duration::from_secs(3600) {
            break "Media import timed out. Try a shorter video.".into();
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let _ = child.kill();
    let _ = child.wait();
    Err(err)
}

#[derive(Deserialize)]
struct Header {
    title: String,
    total: u64,
    #[serde(default)]
    muxed: bool,
}

fn size(input: &mut impl Read) -> Result<usize, String> {
    let mut bytes = [0; 4];
    input.read_exact(&mut bytes).map_err(|_| FAILED)?;
    Ok(u32::from_be_bytes(bytes) as usize)
}

// Both the packet length and the aggregate are bounded independently of
// the estimates reported by the service. Truncated packets never reach FFmpeg.
fn receive(
    input: impl Read,
    dir: &Path,
    mode: Mode,
    progress: &AtomicU8,
) -> Result<String, String> {
    let mut input = BufReader::new(input);
    let mut buffer = vec![0; 65536];
    let len = size(&mut input)?;
    if len > 2048 {
        return Err(FAILED.into());
    }
    input.read_exact(&mut buffer[..len]).map_err(|_| FAILED)?;
    let header: Header = serde_json::from_slice(&buffer[..len]).map_err(|_| FAILED)?;
    if header.total > MAX_BYTES {
        return Err(LIMIT.into());
    }
    let files: &[&str] = match mode {
        Mode::Audio => &["audio.bin"],
        Mode::Silent => &["video.bin"],
        Mode::Video if header.muxed => &["video.bin"],
        Mode::Video => &["video.bin", "audio.bin"],
    };
    let mut total = 0;
    for file in files {
        let mut output = File::create_new(dir.join(file)).map_err(|_| DISK)?;
        let before = total;
        loop {
            let n = size(&mut input)?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_BYTES {
                return Err(LIMIT.into());
            }
            let bytes = buffer.get_mut(..n).ok_or(FAILED)?;
            input.read_exact(bytes).map_err(|_| FAILED)?;
            output.write_all(bytes).map_err(|_| DISK)?;
            // 3 signals an indeterminate download when the total is unknown.
            let percent = (total * 74)
                .checked_div(header.total)
                .map_or(3, |part| 5 + part.min(74));
            progress.store(percent as u8, Ordering::Relaxed);
        }
        if total == before {
            return Err(FAILED.into());
        }
    }
    if (header.total != 0 && total != header.total)
        || input.read(&mut buffer[..1]).map_err(|_| FAILED)? != 0
    {
        return Err(FAILED.into());
    }
    Ok(header.title)
}

fn download(
    helper: &Path,
    id: &str,
    dir: &Path,
    request: &Request,
    progress: &mut impl FnMut(u8) -> Result<(), String>,
) -> Result<String, String> {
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
    let mut child = cmd
        .arg("--")
        .arg(helper.file_name().ok_or(FAILED)?)
        .arg(id)
        .arg(mode)
        .arg(request.quality.to_string())
        .arg(MAX_BYTES.to_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| TOOL)?;
    let pipe = child.stdout.take().expect("piped helper output");
    let percent = AtomicU8::new(2);
    std::thread::scope(|scope| {
        let reader = scope.spawn(|| receive(pipe, dir, request.mode, &percent));
        let status = wait_for_child(&mut child, || progress(percent.load(Ordering::Relaxed)))?;
        let received = reader.join().map_err(|_| FAILED)?;
        match status.code() {
            Some(0) => received,
            Some(10) => Err("Choose a publicly accessible, recorded YouTube video.".into()),
            Some(11) => Err(LIMIT.into()),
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
    mut progress: impl FnMut(u8) -> Result<(), String>,
) -> Result<Value, String> {
    let id = request.video_id()?;
    let root = desktop::campaign(state, campaign_id)?;
    let mut check = |percent| {
        progress(percent)?;
        if desktop::campaign(state, campaign_id)? != root {
            return Err("The open campaign changed.".into());
        }
        Ok(())
    };
    check(1)?;
    encode::ffmpeg()?;
    let temp = tempfile::Builder::new()
        .prefix("campaign-media-")
        .tempdir()
        .map_err(|_| DISK)?;
    let inputs = tempfile::tempdir_in(temp.path()).map_err(|_| DISK)?;
    let title = download(helper, &id, inputs.path(), &request, &mut check)?;
    let output = temp.path().join(filename(&title, &id, request.mode));
    convert::convert(
        inputs.path(),
        request.mode,
        request.quality,
        &output,
        &mut check,
    )?;
    // Release up to 2 GiB before the library stages its atomic copy.
    inputs
        .close()
        .map_err(|_| "Could not remove temporary media streams.")?;
    check(90)?;
    desktop::import(state, campaign_id, &output, None, |p| progress(90 + p / 10))
}
