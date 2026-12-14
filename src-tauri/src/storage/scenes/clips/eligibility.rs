//! Conservative preflight for whole-file remux experiments. This only admits
//! familiar MP4 headers. It cannot establish packet privacy or decodability.
//! Any uncertain layout falls back to encoding from the checked snapshot.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub(super) struct Candidate {
    pub(super) video_codec: String,
    pub(super) audio_rate: Option<u32>,
}

pub(super) fn candidate(path: &Path, duration_ms: u64, audio: Option<usize>) -> Option<Candidate> {
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !(1..=14_400_000).contains(&duration_ms) {
        return None;
    }
    // Skip the payload. Accept only one ordinary movie and one data box.
    let mut offset = 0u64;
    let mut movie = None;
    let mut media = false;
    for _ in 0..16 {
        if offset == meta.len() {
            return inspect(movie.as_deref().filter(|_| media)?, duration_ms, audio);
        }
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut header = [0; 8];
        file.read_exact(&mut header).ok()?;
        let size = word(&header, 0)?;
        let len = size.checked_sub(8)?;
        let end = offset.checked_add(size.into())?;
        if end > meta.len() || (offset == 0 && &header[4..] != b"ftyp") {
            return None;
        }
        match &header[4..] {
            b"ftyp" if offset == 0 && len >= 8 => (),
            b"free" => (),
            b"mdat" if !media && len > 0 => media = true,
            b"moov" if movie.is_none() && len <= 32 * 1024 * 1024 => {
                let mut data = vec![0; len as usize];
                file.read_exact(&mut data).ok()?;
                movie = Some(data);
            }
            _ => return None,
        }
        offset = end;
    }
    None
}

fn word(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

fn short(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?))
}

// Reject malformed siblings and duplicate fields instead of using whichever
// description happens to come first. Only the movie can have multiple tracks.
struct Boxes<'a>(Vec<(&'a [u8], &'a [u8])>);

impl<'a> Boxes<'a> {
    fn read(mut data: &'a [u8]) -> Option<Self> {
        let mut result = Self(Vec::new());
        while !data.is_empty() {
            let len = word(data, 0)? as usize;
            let name = data.get(4..8)?;
            if result.0.len() >= 64 || (name != b"trak" && result.get(name).is_some()) {
                return None;
            }
            result.0.push((name, data.get(8..len)?));
            data = &data[len..];
        }
        Some(result)
    }

    fn get(&self, name: &[u8]) -> Option<&'a [u8]> {
        self.0.iter().find(|(n, _)| *n == name).map(|(_, d)| *d)
    }
}

fn identity(data: &[u8], start: usize) -> bool {
    [1 << 16, 0, 0, 0, 1 << 16, 0, 0, 0, 1 << 30]
        .iter()
        .enumerate()
        .all(|(i, &n)| word(data, start + i * 4) == Some(n))
}

fn inspect(data: &[u8], duration_ms: u64, audio: Option<usize>) -> Option<Candidate> {
    let movie = Boxes::read(data)?;
    let header = movie.get(b"mvhd")?;
    if movie.get(b"mvex").is_some()
        || header.first()? != &0
        || !identity(header, 36)
        || word(header, 12)? != 1000
        || word(header, 16)? as u64 != duration_ms
    {
        return None;
    }
    let mut codec = None;
    let mut audio_rate = None;
    let mut sounds = 0;
    for (_, bytes) in movie.0.into_iter().filter(|(name, _)| *name == b"trak") {
        let track = Boxes::read(bytes)?;
        let media = Boxes::read(track.get(b"mdia")?)?;
        match media.get(b"hdlr")?.get(8..12)? {
            b"vide" if codec.is_none() => {
                let info = Track::read(&track, &media)?;
                if info.duration > duration_ms || duration_ms - info.duration > 100 {
                    return None;
                }
                codec = Some(info.video()?);
            }
            b"soun" => {
                if audio == Some(sounds) {
                    audio_rate = Track::read(&track, &media)
                        .filter(|t| t.duration <= duration_ms && duration_ms - t.duration <= 100)
                        .and_then(|t| t.audio());
                }
                sounds += 1;
            }
            _ => return None,
        }
    }
    Some(Candidate {
        video_codec: codec?,
        audio_rate,
    })
}

struct Track<'a> {
    header: &'a [u8],
    table: Boxes<'a>,
    scale: u32,
    count: u32,
    step: u32,
    duration: u64,
    shift: u32,
}

impl<'a> Track<'a> {
    fn read(track: &Boxes<'a>, media: &Boxes<'a>) -> Option<Self> {
        let header = track.get(b"tkhd")?;
        let clock = media.get(b"mdhd")?;
        let info = Boxes::read(media.get(b"minf")?)?;
        let refs = Boxes::read(info.get(b"dinf")?)?.get(b"dref")?;
        // One self-contained data reference. Never follow external media.
        if refs != b"\0\0\0\0\0\0\0\x01\0\0\0\x0curl \0\0\0\x01"
            || word(header, 0)? != 3
            || !identity(header, 40)
            || clock.first()? != &0
        {
            return None;
        }
        let table = Boxes::read(info.get(b"stbl")?)?;
        let stts = table.get(b"stts")?;
        let count = word(stts, 8)?;
        let step = word(stts, 12)?;
        let ticks = count.checked_mul(step)?;
        let scale = word(clock, 12)?;
        let duration = u64::from(word(header, 20)?);
        let sizes = table.get(b"stsz")?;
        let entries = if word(sizes, 4)? == 0 { count } else { 0 };
        // Require one constant-rate run describing every sample in full.
        if stts.len() != 16
            || word(stts, 0)? != 0
            || word(stts, 4)? != 1
            || count == 0
            || step == 0
            || scale == 0
            || word(clock, 16)? != ticks
            || (u64::from(ticks) * 1000).div_ceil(scale.into()) != duration
            || word(sizes, 0)? != 0
            || word(sizes, 8)? != count
            || sizes.len() as u64 != 12 + u64::from(entries) * 4
        {
            return None;
        }
        let mut shift = 0;
        if let Some(edits) = track.get(b"edts") {
            let list = Boxes::read(edits)?.get(b"elst")?;
            if list.len() != 20
                || word(list, 0)? != 0
                || word(list, 4)? != 1
                || u64::from(word(list, 8)?) != duration
                || word(list, 16)? != 1 << 16
            {
                return None;
            }
            shift = word(list, 12)?;
        }
        Some(Self {
            header,
            table,
            scale,
            count,
            step,
            duration,
            shift,
        })
    }

    fn entry(&self, name: &[u8]) -> Option<&'a [u8]> {
        let stsd = self.table.get(b"stsd")?;
        let entries = Boxes::read(stsd.get(8..)?)?;
        let entry = entries.get(name)?;
        (word(stsd, 0)? == 0
            && word(stsd, 4)? == 1
            && entries.0.len() == 1
            && short(entry, 6)? == 1)
            .then_some(entry)
    }

    fn video(&self) -> Option<String> {
        let avc = self.entry(b"avc1")?;
        let w = u32::from(short(avc, 24)?);
        let h = u32::from(short(avc, 26)?);
        if !(2..=1920).contains(&w)
            || !(2..=1080).contains(&h)
            || (w | h) & 1 != 0
            || word(self.header, 76)? != w << 16
            || word(self.header, 80)? != h << 16
            || self.scale > self.step.checked_mul(30)?
            || self.count > 432_000
            || self.table.get(b"sgpd").is_some()
            || self.table.get(b"sbgp").is_some()
        {
            return None;
        }
        let config = Boxes::read(avc.get(78..)?)?;
        if config.get(b"clap").is_some() || config.get(b"sinf").is_some() {
            return None;
        }
        if let Some(aspect) = config.get(b"pasp")
            && (aspect.len() != 8 || word(aspect, 0)? == 0 || word(aspect, 0)? != word(aspect, 4)?)
        {
            return None;
        }
        let codec = avc_codec(config.get(b"avcC")?)?;
        if (self.shift != 0 && codec != "4D401F")
            || (codec == "4D401F" && w.div_ceil(16) * h.div_ceil(16) > 3600)
        {
            return None;
        }
        let sync = self.table.get(b"stss")?;
        if word(sync, 0)? != 0
            || word(sync, 8)? != 1
            || sync.len() as u64 != 8 + u64::from(word(sync, 4)?) * 4
        {
            return None;
        }
        let mut previous = 0;
        for &item in sync[8..].as_chunks::<4>().0 {
            let sample = u32::from_be_bytes(item);
            if sample <= previous || sample > self.count {
                return None;
            }
            previous = sample;
        }
        timeline(self.table.get(b"ctts"), self.count, self.step, self.shift)?;
        Some(codec.into())
    }

    fn audio(&self) -> Option<u32> {
        let audio = self.entry(b"mp4a")?;
        if !matches!(self.scale, 44_100 | 48_000)
            || self.step != 1024
            || self.shift != 0
            || self.table.get(b"ctts").is_some()
            || short(audio, 8)? != 0
            || short(audio, 16)? != 2
            || word(audio, 24)? != self.scale << 16
        {
            return None;
        }
        // FFmpeg can mark every AAC packet as requiring one previous packet
        // for seeking. Permit this only when the entire track begins at zero.
        match (self.table.get(b"sgpd"), self.table.get(b"sbgp")) {
            (None, None) => (),
            (Some(desc), Some(group))
                if desc == b"\x01\0\0\0roll\0\0\0\x02\0\0\0\x01\xff\xff"
                    && group.len() == 20
                    && group.get(..12)? == b"\0\0\0\0roll\0\0\0\x01"
                    && word(group, 12)? == self.count
                    && word(group, 16)? == 1 => {}
            _ => return None,
        }
        let config = Boxes::read(audio.get(28..)?)?;
        let esds = config.get(b"esds")?;
        let es = descriptor(esds.get(4..)?, 3)?;
        let decoder = descriptor(es.get(3..)?, 4)?;
        let asc = descriptor(decoder.get(13..)?, 5)?;
        if es.get(2)? != &0 || decoder.get(..2)? != [0x40, 0x15] || config.get(b"sinf").is_some() {
            return None;
        }
        // AAC-LC, frequency index 4 or 3, stereo, 1024 samples. The optional
        // standard sync extension explicitly disables spectral replication.
        let expected = if self.scale == 44_100 { 0x1210 } else { 0x1190 };
        let suffix = asc.get(2..)?;
        let compatible = matches!(suffix, [] | [0x56, 0xe5, 0]) || suffix == [0; 14];
        (short(asc, 0)? == expected && compatible).then_some(self.scale)
    }
}

// One SPS and PPS, 4-byte NAL lengths and the same profile in the SPS.
// Admit only the two 8-bit AVC configurations nominated for this trial.
fn avc_codec(config: &[u8]) -> Option<&'static str> {
    let id = match config.get(..6)? {
        [1, 0x4d, 0x40, 0x1f, 255, 225] => "4D401F",
        [1, 0x42, 0xc0, 0x28, 255, 225] => "42C028",
        _ => return None,
    };
    let end = 8 + usize::from(short(config, 6)?);
    let sps = config.get(8..end)?;
    let len = usize::from(short(config, end + 1)?);
    (sps.first()? & 31 == 7
        && sps.get(1..4)? == &config[1..4]
        && config[end] == 1
        && config.len() == end + 3 + len
        && config.get(end + 3)? & 31 == 8)
        .then_some(id)
}

// CTTS runs must form a permutation of exactly the visible presentation
// slots. An edit can compensate for B-frame reorder but cannot hide a frame.
fn timeline(ctts: Option<&[u8]>, count: u32, step: u32, shift: u32) -> Option<()> {
    let Some(data) = ctts else {
        return (shift == 0).then_some(());
    };
    if word(data, 0)? != 0
        || data.len() as u64 != 8 + u64::from(word(data, 4)?) * 8
        || word(data, 12)? != shift
        || shift > step.checked_mul(2)?
    {
        return None;
    }
    let mut slots = vec![false; count as usize];
    let mut decoded = 0;
    let mut reordered = false;
    for run in data[8..].as_chunks::<8>().0 {
        let n = word(run, 0)?;
        let offset = word(run, 4)?;
        reordered |= offset != shift;
        if n == 0 || n > count - decoded || offset > step.checked_mul(4)? {
            return None;
        }
        for _ in 0..n {
            let pts = (decoded * step).checked_add(offset)?.checked_sub(shift)?;
            let seen = slots.get_mut((pts / step) as usize)?;
            if !pts.is_multiple_of(step) || *seen {
                return None;
            }
            *seen = true;
            decoded += 1;
        }
    }
    (decoded == count && (shift == 0 || reordered)).then_some(())
}

fn descriptor(data: &[u8], kind: u8) -> Option<&[u8]> {
    if data.first()? != &kind {
        return None;
    }
    let mut len = 0;
    for (i, &byte) in data.iter().enumerate().skip(1).take(4) {
        len = (len << 7) | usize::from(byte & 127);
        if byte & 128 == 0 {
            return data.get(i + 1..i + 1 + len);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(fields: &[u32]) -> Vec<u8> {
        fields.iter().flat_map(|f| f.to_be_bytes()).collect()
    }

    #[test]
    fn reorder_must_cover_each_display_slot_exactly_once() {
        // Frames are presented in the order 0, 2, 1, 3.
        let valid = words(&[0, 4, 1, 1001, 1, 2002, 1, 0, 1, 1001]);
        assert_eq!(timeline(Some(&valid), 4, 1001, 1001), Some(()));
        assert_eq!(timeline(None, 4, 1001, 0), Some(()));
        assert!(timeline(None, 4, 1001, 1001).is_none());
        for invalid in [
            words(&[0, 1, 4, 1001]),          // Unnecessary shift.
            words(&[0, 2, 1, 1001, 3, 0]),    // Duplicate display slot.
            words(&[0, 2, 1, 1001, 3, 2002]), // Ends after the visible range.
            words(&[0, 1, u32::MAX, 1001]),
            valid[..valid.len() - 1].to_vec(),
        ] {
            assert!(timeline(Some(&invalid), 4, 1001, 1001).is_none());
        }
    }

    #[test]
    fn codec_requires_the_matching_sps_and_no_extra_configuration() {
        let mut config = vec![
            1, 77, 64, 31, 255, 225, 0, 5, 103, 77, 64, 31, 1, 1, 0, 2, 104, 1,
        ];
        assert_eq!(avc_codec(&config), Some("4D401F"));
        for n in 0..config.len() {
            assert!(avc_codec(&config[..n]).is_none());
        }
        config[9] = 100;
        assert!(avc_codec(&config).is_none());
        config[9] = 77;
        config.push(1);
        assert!(avc_codec(&config).is_none());
    }

    #[test]
    fn only_stereo_lc_audio_without_an_excluded_prefix_qualifies() {
        // MP4 sample entry with a short ES descriptor and AAC AudioSpecificConfig.
        let mut stsd = words(&[
            0,
            1,
            0,
            u32::from_be_bytes(*b"mp4a"),
            0,
            1,
            0,
            0,
            2 << 16 | 16,
            0,
            44_100 << 16,
            36,
            u32::from_be_bytes(*b"esds"),
            0,
        ]);
        stsd.extend([
            3, 22, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 2, 0x12, 0x10,
        ]);
        stsd[8..12].copy_from_slice(&72u32.to_be_bytes());
        let check = |stsd: &[u8], shift| {
            Track {
                header: &[],
                table: Boxes(vec![(b"stsd", stsd)]),
                scale: 44_100,
                count: 328_537,
                step: 1024,
                duration: 7_628_615,
                shift,
            }
            .audio()
        };
        assert_eq!(check(&stsd, 0), Some(44_100));
        assert_eq!(check(&stsd, 1024), None);
        let mut padded = stsd.clone();
        padded[11] += 14;
        padded[47] += 14;
        padded[57] += 14;
        padded[62] += 14;
        padded[77] += 14;
        padded.extend([0; 14]);
        assert_eq!(check(&padded, 0), Some(44_100));
        *padded.last_mut().unwrap() = 1;
        assert_eq!(check(&padded, 0), None);
        *stsd.last_mut().unwrap() = 8; // mono
        assert_eq!(check(&stsd, 0), None);
    }
}
