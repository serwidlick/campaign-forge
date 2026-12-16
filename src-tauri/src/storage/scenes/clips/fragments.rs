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
pub(super) const INVALID: &str = "Invalid playback fragments. Prepare the clip again.";
pub(super) const TOO_LARGE: &str =
    "A playback segment exceeds 2 MiB. Reduce the source resolution.";

// The bundled loops each fit in a single media fragment. Keep it resident
// across loop boundaries, with the global seek index for desktop auditions.
pub(super) fn single_audio(data: &[u8]) -> Option<(usize, (u64, u64))> {
    let init = [b"ftyp", b"moov", b"sidx"]
        .into_iter()
        .try_fold(0, |offset, kind| {
            let rest = data.get(offset..)?;
            (rest.get(4..8)? == kind).then_some(offset + 8 + child(rest, kind)?.len())
        })?;
    let media = data.get(init..)?;
    if init as u64 > MAX_FRAGMENT
        || media.len() as u64 > MAX_FRAGMENT
        || media.get(4..8)? != b"moof"
    {
        return None;
    }
    let track = child(child(data, b"moov")?, b"trak")?;
    let handler = child(child(track, b"mdia")?, b"hdlr")?;
    if handler.get(8..12)? != b"soun" {
        return None;
    }
    let moof = child(media, b"moof")?;
    let mdat = child(media, b"mdat")?;
    if moof.len() + mdat.len() + 16 != media.len() {
        return None;
    }
    let traf = child(moof, b"traf")?;
    let mut remaining = mdat.len();
    let timing = timing::samples(traf, timing::timescale(data)?, |_, _, _, size| {
        remaining = remaining.checked_sub(size.filter(|&n| n > 0)? as usize)?;
        Some(())
    })?;
    (remaining == 0 && timing::start(traf)? == 0).then_some((init, timing.bounds_ms()))
}

#[test]
fn built_in_audio_rejects_non_audio_and_incomplete_sample_data() {
    let mut bytes = include_bytes!("../../../../sounds/rain.m4a").to_vec();
    let handler = bytes.windows(4).position(|b| b == b"soun").unwrap();
    bytes[handler..handler + 4].copy_from_slice(b"vide");
    assert!(single_audio(&bytes).is_none());
    bytes[handler..handler + 4].copy_from_slice(b"soun");
    // Keep the top-level boxes well formed but cut off the final packet.
    let mdat = bytes.windows(4).position(|b| b == b"mdat").unwrap() - 4;
    bytes.pop();
    let size = u32::try_from(bytes.len() - mdat).unwrap();
    bytes[mdat..mdat + 4].copy_from_slice(&size.to_be_bytes());
    assert!(single_audio(&bytes).is_none());
}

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

    // Check each copied sample. The muxer's keyframe flag alone is
    // insufficient, and parameter sets must come from the verified init.
    fn starts_with_idr(mut bytes: &[u8]) -> Option<bool> {
        let mut first = None;
        while !bytes.is_empty() {
            let len = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
            let (unit, rest) = bytes.get(4..)?.split_at_checked(len)?;
            let header = *unit.first()?;
            if header & 0x80 != 0 || !matches!(header & 31, 1 | 5) {
                return None;
            }
            let idr = header & 31 == 5;
            if (idr && header & 0x60 == 0) || *first.get_or_insert(idr) != idr {
                return None;
            }
            bytes = rest;
        }
        first
    }

    fn field(bytes: &[u8], at: usize) -> Option<u32> {
        Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
    }

    // FFmpeg emits one track, one run and moof-relative offsets. Check
    // every sample's size, decode time and original presentation slot.
    fn verify_run(
        moof: &[u8],
        traf: &[u8],
        mut payload: &[u8],
        expected: &eligibility::Expected,
        received: &mut u32,
        video: bool,
    ) -> Option<(Timing, bool)> {
        let head = child(traf, b"tfhd")?;
        let clock = child(traf, b"tfdt")?;
        let run = child(traf, b"trun")?;
        let flags = field(run, 0)?;
        let fragment = child(moof, b"mfhd")?;
        if fragment.len() != 8
            || field(fragment, 0)? != 0
            || !matches!((field(clock, 0)?, clock.len()), (0, 8) | (0x01000000, 12))
            || moof.len() != 24 + traf.len()
            || traf.len() != 24 + head.len() + clock.len() + run.len()
            || field(head, 0)? != 0x020038
            || head.len() != 20
            || field(head, 4)? != 1
            || flags & !0x0100_0f05 != 0
            || flags & 1 == 0
            || flags & 0x404 == 0x404
            || field(run, 8)? as usize != moof.len() + 16
        {
            return None;
        }
        let first_flags = if flags & 4 != 0 {
            field(run, 12)?
        } else if flags & 0x400 != 0 {
            field(run, 12 + 4 * (flags & 0x300).count_ones() as usize)?
        } else {
            field(head, 16)?
        };
        let first = *received;
        let mut independent = !video;
        let step = u64::from(expected.step);
        let timing = timing::samples(traf, expected.scale, |dts, pts, duration, size| {
            let index = *received;
            if index >= expected.count
                || dts != u64::from(index) * step
                || duration != expected.step
                || pts != expected.presentation(index)
            {
                return None;
            }
            let (sample, rest) = payload.split_at_checked(size? as usize)?;
            if sample.is_empty() {
                return None;
            }
            payload = rest;
            if video {
                let idr = starts_with_idr(sample)?;
                // The first slice must begin at macroblock zero (ue(v) = 1 bit).
                if sample.get(5)? & 0x80 == 0 {
                    return None;
                }
                if first == index {
                    independent = idr;
                }
            }
            *received += 1;
            Some(())
        })?;
        if !payload.is_empty()
            || timing.end != u64::from(*received) * step
            || (independent
                && (first_flags & 0x10000 != 0
                    || expected.presentation(first) != u64::from(first) * step))
        {
            return None;
        }
        Some((timing, independent))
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
        if size > MAX_FRAGMENT as usize - data.len() {
            return Err(TOO_LARGE.into());
        }
        data.extend_from_slice(&header);
        let start = data.len();
        data.resize(start + size - 8, 0);
        file.read_exact(&mut data[start..])
            .map_err(|_| INVALID.into())
    }

    #[derive(Clone, Copy)]
    enum Input<'a> {
        Encoded,
        Remux(&'a eligibility::Expected),
        // Small test fixtures deliberately omit MP4 sample tables.
        #[cfg(test)]
        Fixture(&'a str),
    }

    impl Index {
        pub(in super::super) fn build(
            path: &Path,
            video: bool,
            progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            Self::scan(path, video, Input::Encoded, progress)
        }

        pub(in super::super) fn build_remux(
            path: &Path,
            video: bool,
            candidate: &eligibility::Candidate,
            progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let track = candidate.expected(video).ok_or(INVALID)?;
            Self::scan(path, video, Input::Remux(track), progress)
        }

        #[cfg(test)]
        pub(in super::super) fn index_track(
            path: &Path,
            video: bool,
            copied_codec: Option<&str>,
            progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let input = copied_codec.map_or(Input::Encoded, Input::Fixture);
            Self::scan(path, video, input, progress)
        }

        fn scan(
            path: &Path,
            video: bool,
            input: Input<'_>,
            mut progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let mut file = File::open(path).map_err(error)?;
            let size = file.metadata().map_err(error)?.len();
            let mut sha = Sha256::new();
            let mut parts: Vec<Fragment> = Vec::new();
            let mut data = Vec::new();
            let mut offset = 0_u64;
            let mut scale = if video { 90_000 } else { 48_000 };
            let mut timing: Option<Timing> = None;
            let mut samples = 0;
            let mut group = Sha256::new();
            while offset < size {
                progress((offset.saturating_mul(100) / size) as u8)?;
                data.clear();
                let mut independent = true;
                let ticks = if offset == 0 {
                    read_box(&mut file, &mut data, b"ftyp")?;
                    read_box(&mut file, &mut data, b"moov")?;
                    scale = timing::timescale(&data).unwrap_or(scale);
                    match input {
                        Input::Remux(expected) => expected.check_init(&data).ok_or(INVALID)?,
                        Input::Encoded => {
                            let baseline = AvcProfile::Baseline.header();
                            if video && !data.windows(baseline.len()).any(|w| w == baseline) {
                                return Err(
                                    "Use an FFmpeg build with the H.264 baseline encoder.".into()
                                );
                            }
                        }
                        #[cfg(test)]
                        Input::Fixture(codec) => {
                            let avcc = AvcProfile::from_id(codec).ok_or(INVALID)?.header();
                            if video && !data.windows(avcc.len()).any(|w| w == avcc) {
                                return Err(INVALID.into());
                            }
                        }
                    }
                    0
                } else {
                    read_box(&mut file, &mut data, b"moof")?;
                    let header_end = data.len();
                    read_box(&mut file, &mut data, b"mdat")?;
                    let moof = &data[8..header_end];
                    let traf = child(moof, b"traf").ok_or(INVALID)?;
                    let ticks = timing::start(traf).ok_or(INVALID)?;
                    let payload = &data[header_end + 8..];
                    if !matches!(input, Input::Encoded) && timing.is_some_and(|t| t.end != ticks) {
                        return Err(INVALID.into());
                    }
                    timing = match input {
                        Input::Encoded => timing::tail(traf, scale),
                        Input::Remux(expected) => {
                            let (tail, sync) =
                                verify_run(moof, traf, payload, expected, &mut samples, video)
                                    .ok_or(INVALID)?;
                            independent = sync;
                            Some(tail)
                        }
                        #[cfg(test)]
                        Input::Fixture(_) => {
                            independent = !video || starts_with_idr(payload).ok_or(INVALID)?;
                            Some(timing::tail(traf, scale).ok_or(INVALID)?)
                        }
                    };
                    ticks
                };
                // A muxer may produce a dependent tail. Never advertise a
                // seek point there. Its bytes belong to the preceding group.
                if independent {
                    if parts.len() >= MAX_PARTS {
                        return Err(INVALID.into());
                    }
                    group = Sha256::new();
                    parts.push(Fragment {
                        offset,
                        ms: ticks.checked_mul(1000).ok_or(INVALID)? / u64::from(scale),
                        ticks: Some(ticks),
                        timing: None,
                        scale: None,
                        sha256: String::new(),
                    });
                } else if parts.len() < 2 {
                    return Err(INVALID.into());
                }
                let part = parts.last_mut().ok_or(INVALID)?;
                if offset - part.offset + data.len() as u64 > MAX_FRAGMENT {
                    return Err(TOO_LARGE.into());
                }
                group.update(&data);
                part.sha256 = hex_digest(&group.clone().finalize().into());
                sha.update(&data);
                offset += data.len() as u64;
            }
            if let Input::Remux(track) = input
                && samples != track.count
            {
                return Err(INVALID.into());
            }
            if parts.len() < 2
                || parts[1].ms != 0
                || parts[1..].windows(2).any(|w| w[0].ms >= w[1].ms)
            {
                if matches!(input, Input::Remux(_)) {
                    return Err(INVALID.into());
                }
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
