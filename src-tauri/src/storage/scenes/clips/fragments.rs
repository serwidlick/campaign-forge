//! The encoder emits an MP4 initialisation block followed by moof/mdat
//! pairs. Keep a verified seek index alongside each immutable output. The
//! player never chooses a byte offset into either a cut or an original.
use super::*;
use std::io::{Seek, SeekFrom};

mod timing;
pub(super) use timing::Timing;
use timing::child;

const MAX_FRAGMENT: u64 = 2 * 1024 * 1024;
const MAX_PARTS: usize = 4 * 3600 + 4;
const INVALID: &str = "Invalid playback fragments. Prepare the clip again.";
const TOO_LARGE: &str = "A playback segment exceeds 2 MiB. Reduce the source resolution.";

#[derive(Debug, Deserialize, Serialize)]
struct Fragment {
    offset: u64,
    ms: u64,
    sha256: String,
    // Optional additions to the digest-bound sidecar. Old readers ignore
    // them and existing approvals retain their original bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ticks: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timing: Option<Timing>,
    // The init keeps the track clock even if the final sample run cannot
    // supply a complete Timing record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scale: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Index(Vec<Fragment>);

#[cfg(desktop)]
pub(super) struct PreviewIndex {
    pub(super) offset: u64,
    pub(super) bytes: Vec<u8>,
}

impl Index {
    pub(super) fn load(path: &Path, hash: &str, size: u64) -> Result<Self, String> {
        let raw = bytes(path, MAX_PARTS * 160)?;
        if digest(&raw) != hash {
            return Err(INVALID.into());
        }
        let index: Self = serde_json::from_slice(&raw).map_err(error)?;
        if !(2..=MAX_PARTS).contains(&index.0.len())
            || index.0[0].offset != 0
            || index.0[1].ms != 0
            || index.0[1..].windows(2).any(|w| w[0].ms >= w[1].ms)
        {
            return Err(INVALID.into());
        }
        for i in 0..index.0.len() {
            index.range(i, size)?;
        }
        Ok(index)
    }

    fn range(&self, index: usize, size: u64) -> Result<(u64, usize), String> {
        let start = self.0.get(index).ok_or(INVALID)?.offset;
        let end = self.0.get(index + 1).map_or(size, |s| s.offset);
        if start >= end || end > size || end - start > MAX_FRAGMENT {
            return Err(INVALID.into());
        }
        Ok((start, (end - start) as usize))
    }

    pub(super) fn times(&self) -> Vec<u64> {
        self.0[1..].iter().map(|part| part.ms).collect()
    }

    pub(super) fn timing(&self, path: &Path, size: u64) -> Result<Option<Timing>, String> {
        if let Some(t) = self.0[0].timing {
            return t
                .valid()
                .then_some(Some(t))
                .ok_or_else(|| INVALID.to_string());
        }
        // Legacy copies have only millisecond starts. Read two bounded,
        // verified fragments once when opening a track, never on each poll.
        let init = self.read(path, size, 0)?;
        let Some(scale) = timing::timescale(&init) else {
            return Ok(None);
        };
        let last = self.read(path, size, self.0.len() - 1)?;
        Ok(child(&last, b"moof")
            .and_then(|m| child(m, b"traf"))
            .and_then(|t| timing::tail(t, scale)))
    }

    // The desktop player opens one file, unlike the screen player which
    // requests fragments by number. Put a global MP4 segment index (sidx)
    // between moov and the first moof so it can seek without scanning mdat.
    // Our encoder uses one track per file, zero-based timestamps and
    // moof-relative offsets. None of the original boxes need rewriting.
    #[cfg(desktop)]
    pub(super) fn preview_index(
        &self,
        size: u64,
        video: bool,
        duration_ms: u64,
        timing: Option<Timing>,
    ) -> Result<PreviewIndex, String> {
        let parts = &self.0[1..]; // Index::load validated the init and all ranges.
        let len = 32 + 12 * parts.len();
        let mut bytes = Vec::with_capacity(len);
        let track_scale = timing.map(|t| t.scale).or(self.0[0].scale);
        let scale = track_scale.unwrap_or(if video { 90_000 } else { 48_000 });
        if scale == 0 {
            return Err(INVALID.into());
        }
        // Without the original clock, use absolute millisecond endpoints.
        // Rounding each duration would accumulate seconds of error.
        let from_ms = |ms: u64| ms.saturating_mul(u64::from(scale)) / 1000;
        let start = |p: &Fragment| track_scale.and(p.ticks).unwrap_or_else(|| from_ms(p.ms));
        let earliest = u32::try_from(start(&parts[0])).map_err(|_| INVALID)?;
        bytes.extend_from_slice(&(len as u32).to_be_bytes());
        bytes.extend_from_slice(b"sidx");
        bytes.extend_from_slice(&0_u32.to_be_bytes()); // version 0, no flags
        bytes.extend_from_slice(&1_u32.to_be_bytes()); // track ID
        bytes.extend_from_slice(&scale.to_be_bytes());
        bytes.extend_from_slice(&earliest.to_be_bytes());
        bytes.extend_from_slice(&[0; 6]); // first offset, reserved
        bytes.extend_from_slice(&(parts.len() as u16).to_be_bytes());
        for (i, part) in parts.iter().enumerate() {
            let next = parts.get(i + 1);
            let length = next.map_or(size, |p| p.offset) - part.offset;
            let end = next
                .map(start)
                .or_else(|| timing.map(|t| t.end))
                .unwrap_or_else(|| from_ms(duration_ms).max(start(part).saturating_add(1)));
            let ticks = u32::try_from(
                end.checked_sub(start(part))
                    .filter(|n| *n > 0)
                    .ok_or(INVALID)?,
            )
            .map_err(|_| INVALID)?;
            bytes.extend_from_slice(&(length as u32).to_be_bytes());
            bytes.extend_from_slice(&ticks.to_be_bytes());
            // Each fragment begins at a random access point (SAP type 1).
            bytes.extend_from_slice(&0x9000_0000_u32.to_be_bytes());
        }
        Ok(PreviewIndex {
            offset: parts[0].offset,
            bytes,
        })
    }

    pub(super) fn read(&self, path: &Path, size: u64, index: usize) -> Result<Vec<u8>, String> {
        let (start, len) = self.range(index, size)?;
        let mut file = File::open(path).map_err(error)?;
        file.seek(SeekFrom::Start(start)).map_err(error)?;
        let mut data = vec![0; len];
        file.read_exact(&mut data).map_err(error)?;
        if digest(&data) != self.0[index].sha256 {
            return Err(INVALID.into());
        }
        Ok(data)
    }
}

#[cfg(desktop)]
mod build {
    use super::*;

    const BASELINE: &[u8; 8] = b"avcC\x01\x42\xc0\x28";

    // Inspect only the length-prefixed slice data emitted by the local
    // stream-copy experiment. A muxer keyframe flag alone is insufficient.
    #[cfg(test)]
    fn starts_with_idr(mut bytes: &[u8]) -> Option<bool> {
        let mut first = None;
        while !bytes.is_empty() {
            let len = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
            let (unit, rest) = bytes.get(4..)?.split_at_checked(len)?;
            let header = *unit.first()?;
            if header & 0x80 != 0 || !matches!(header & 31, 1 | 5) {
                return None;
            }
            first.get_or_insert(header & 31 == 5);
            bytes = rest;
        }
        first
    }

    // Read only the narrow structure produced by our own FFmpeg command.
    // Source files are separately probed and never parsed as fragments.
    fn read_box(file: &mut File, data: &mut Vec<u8>, kind: &[u8; 4]) -> Result<(), String> {
        let mut header = [0_u8; 8];
        file.read_exact(&mut header).map_err(|_| INVALID)?;
        let size = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        if size < 8 || &header[4..] != kind {
            return Err(INVALID.into());
        }
        if size + data.len() > MAX_FRAGMENT as usize {
            return Err(TOO_LARGE.into());
        }
        data.extend_from_slice(&header);
        let start = data.len();
        data.resize(start + size - 8, 0);
        file.read_exact(&mut data[start..])
            .map_err(|_| INVALID.into())
    }

    impl Index {
        pub(in super::super) fn build(
            path: &Path,
            video: bool,
            progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            Self::scan(
                path,
                video,
                BASELINE,
                progress,
                |parts, mut part, data, _| {
                    part.sha256 = digest(data);
                    parts.push(part);
                    Ok(())
                },
            )
        }

        // Only the offline remux experiment can choose another codec or
        // attach dependent fragments to an earlier random access point.
        #[cfg(test)]
        pub(in super::super) fn index_track(
            path: &Path,
            video: bool,
            copied_codec: Option<&str>,
            progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let avcc = match copied_codec {
                Some("4D401F") => b"avcC\x01\x4d\x40\x1f",
                Some("42C028") => BASELINE,
                None => return Self::build(path, video, progress),
                _ => return Err(INVALID.into()),
            };
            let mut group = Sha256::new();
            let mut previous_end = None;
            Self::scan(path, video, avcc, progress, |parts, part, data, timing| {
                let offset = part.offset;
                if offset != 0 {
                    if previous_end.is_some() && previous_end != part.ticks {
                        return Err(INVALID.into());
                    }
                    previous_end = Some(timing.ok_or(INVALID)?.end);
                }
                let independent = offset == 0
                    || !video
                    || starts_with_idr(child(data, b"mdat").ok_or(INVALID)?).ok_or(INVALID)?;
                if independent {
                    group = Sha256::new();
                    parts.push(part);
                } else if parts.len() < 2 {
                    return Err(INVALID.into());
                }
                let current = parts.last_mut().ok_or(INVALID)?;
                if offset - current.offset + data.len() as u64 > MAX_FRAGMENT {
                    return Err(TOO_LARGE.into());
                }
                group.update(data);
                current.sha256 = hex_digest(&group.clone().finalize().into());
                Ok(())
            })
        }

        fn scan(
            path: &Path,
            video: bool,
            avcc: &[u8; 8],
            mut progress: impl FnMut(u8) -> Result<(), String>,
            mut append: impl FnMut(
                &mut Vec<Fragment>,
                Fragment,
                &[u8],
                Option<Timing>,
            ) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let mut file = File::open(path).map_err(error)?;
            let size = file.metadata().map_err(error)?.len();
            let mut sha = Sha256::new();
            let mut parts: Vec<Fragment> = Vec::new();
            let mut data = Vec::new();
            let mut offset = 0_u64;
            let mut scale = if video { 90_000 } else { 48_000 };
            let mut timing = None;
            while offset < size {
                progress((offset.saturating_mul(100) / size) as u8)?;
                data.clear();
                let ticks = if offset == 0 {
                    read_box(&mut file, &mut data, b"ftyp")?;
                    read_box(&mut file, &mut data, b"moov")?;
                    scale = timing::timescale(&data).unwrap_or(scale);
                    if video && !data.windows(8).any(|w| w == avcc) {
                        return Err("Use an FFmpeg build with the H.264 baseline encoder.".into());
                    }
                    0
                } else {
                    read_box(&mut file, &mut data, b"moof")?;
                    let traf = child(&data[8..], b"traf").ok_or(INVALID)?;
                    let ticks = timing::start(traf).ok_or(INVALID)?;
                    timing = timing::tail(traf, scale);
                    read_box(&mut file, &mut data, b"mdat")?;
                    ticks
                };
                let part = Fragment {
                    offset,
                    ms: ticks.checked_mul(1000).ok_or(INVALID)? / u64::from(scale),
                    ticks: Some(ticks),
                    timing: None,
                    scale: None,
                    sha256: String::new(),
                };
                append(&mut parts, part, &data, timing)?;
                if parts.len() > MAX_PARTS {
                    return Err(INVALID.into());
                }
                sha.update(&data);
                offset += data.len() as u64;
            }
            if parts.len() < 2
                || parts[1].ms != 0
                || parts[1..].windows(2).any(|w| w[0].ms >= w[1].ms)
            {
                return Err("The selected range has no usable samples or frames.".into());
            }
            parts[0].timing = timing;
            if timing.is_none() {
                parts[0].scale = Some(scale);
            }
            let bytes = serde_json::to_vec(&Index(parts)).map_err(error)?;
            Ok((hex_digest(&sha.finalize().into()), bytes))
        }
    }
}
