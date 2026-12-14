//! The encoder emits an MP4 initialisation block followed by moof/mdat
//! pairs. Keep a verified seek index alongside each immutable output. The
//! player never chooses a byte offset into either a cut or an original.
use super::*;
use std::io::{Seek, SeekFrom};

const MAX_FRAGMENT: u64 = 2 * 1024 * 1024;
const MAX_PARTS: usize = 4 * 3600 + 4;
const INVALID: &str = "Invalid playback fragments. Prepare the clip again.";
const TOO_LARGE: &str = "A playback segment exceeds 2 MiB. Reduce the source resolution.";

#[derive(Debug, Deserialize, Serialize)]
struct Fragment {
    offset: u64,
    ms: u64,
    sha256: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub(super) struct Index(Vec<Fragment>);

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

    fn child<'a>(mut bytes: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
        while bytes.len() >= 8 {
            let size = u32::from_be_bytes(bytes[..4].try_into().ok()?) as usize;
            if size < 8 || size > bytes.len() {
                return None;
            }
            if &bytes[4..8] == kind {
                return Some(&bytes[8..size]);
            }
            bytes = &bytes[size..];
        }
        None
    }

    fn start_ms(moof: &[u8], video: bool) -> Option<u64> {
        let tfdt = child(child(moof, b"traf")?, b"tfdt")?;
        let ticks = match tfdt.first()? {
            0 => u32::from_be_bytes(tfdt.get(4..8)?.try_into().ok()?) as u64,
            1 => u64::from_be_bytes(tfdt.get(4..12)?.try_into().ok()?),
            _ => return None,
        };
        Some(ticks / if video { 90 } else { 48 })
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
            mut progress: impl FnMut(u8) -> Result<(), String>,
        ) -> Result<(String, Vec<u8>), String> {
            let mut file = File::open(path).map_err(error)?;
            let size = file.metadata().map_err(error)?.len();
            let mut sha = Sha256::new();
            let mut parts = Vec::new();
            let mut data = Vec::new();
            let mut offset = 0_u64;
            while offset < size {
                progress((offset.saturating_mul(100) / size) as u8)?;
                if parts.len() >= MAX_PARTS {
                    return Err(INVALID.into());
                }
                data.clear();
                let ms = if offset == 0 {
                    read_box(&mut file, &mut data, b"ftyp")?;
                    read_box(&mut file, &mut data, b"moov")?;
                    if video && !data.windows(8).any(|w| w == b"avcC\x01\x42\xc0\x28") {
                        return Err("Use an FFmpeg build with the H.264 baseline encoder.".into());
                    }
                    0
                } else {
                    read_box(&mut file, &mut data, b"moof")?;
                    let ms = start_ms(&data[8..], video).ok_or(INVALID)?;
                    read_box(&mut file, &mut data, b"mdat")?;
                    ms
                };
                parts.push(Fragment {
                    offset,
                    ms,
                    sha256: digest(&data),
                });
                sha.update(&data);
                offset += data.len() as u64;
            }
            if parts.len() < 2
                || parts[1].ms != 0
                || parts[1..].windows(2).any(|w| w[0].ms >= w[1].ms)
            {
                return Err("The selected range has no usable samples or frames.".into());
            }
            let bytes = serde_json::to_vec(&Index(parts)).map_err(error)?;
            Ok((hex_digest(&sha.finalize().into()), bytes))
        }
    }
}
