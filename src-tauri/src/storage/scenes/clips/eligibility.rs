//! Conservative preflight for whole-file remuxing. This only admits familiar
//! MP4 layouts. It cannot establish packet privacy or decoder support.
//! Any uncertain layout falls back to encoding from the checked snapshot.

use super::AvcProfile;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::Path;

pub(super) struct Candidate {
    pub(super) video_codec: String,
    pub(super) audio_rate: Option<u32>,
    video: Expected,
    audio: Option<Expected>,
}

// Keep the selected streams' packet timelines and configuration to check
// against FFmpeg's output. Timestamps are in the destination track's clock.
pub(super) struct Expected {
    pub(super) count: u32,
    pub(super) scale: u32,
    pub(super) step: u32,
    order: Vec<u32>,
    picture: Option<(u16, u16, Vec<u8>)>,
}

impl Candidate {
    pub(super) fn expected(&self, video: bool) -> Option<&Expected> {
        if video {
            Some(&self.video)
        } else {
            self.audio.as_ref()
        }
    }
}

impl Expected {
    pub(super) fn presentation(&self, sample: u32) -> u64 {
        let slot = self.order.get(sample as usize).copied().unwrap_or(sample);
        u64::from(slot) * u64::from(self.step)
    }

    // The real decoder configuration must belong to the one MP4 track.
    // Searching for an avcC byte pattern elsewhere in moov is insufficient.
    pub(super) fn check_init(&self, init: &[u8]) -> Option<()> {
        let top = Boxes::read(init)?;
        let movie = Boxes::read(top.get(b"moov")?)?;
        if movie.0.iter().filter(|(n, _)| *n == b"trak").count() != 1 {
            return None;
        }
        let track = Boxes::read(movie.get(b"trak")?)?;
        let header = track.get(b"tkhd")?;
        let media = Boxes::read(track.get(b"mdia")?)?;
        let clock = media.get(b"mdhd")?;
        let handler = media.get(b"hdlr")?.get(8..12)?;
        let info = Boxes::read(media.get(b"minf")?)?;
        let table = Boxes::read(info.get(b"stbl")?)?;
        let defaults = Boxes::read(movie.get(b"mvex")?)?.get(b"trex")?;
        if track.get(b"edts").is_some()
            || header.first()? != &0
            || word(header, 12)? != 1
            || !identity(header, 40)
            || clock.first()? != &0
            || word(clock, 12)? != self.scale
            || word(defaults, 4)? != 1
            || word(defaults, 8)? != 1
            || !self_contained(&info)?
        {
            return None;
        }
        if let Some((width, height, config)) = &self.picture {
            let avc = entry(&table, b"avc1")?;
            let emitted = video_config(avc)?;
            if handler != b"vide"
                || short(avc, 24)? != *width
                || short(avc, 26)? != *height
                || word(header, 76)? != u32::from(*width) << 16
                || word(header, 80)? != u32::from(*height) << 16
                || emitted != config.as_slice()
            {
                return None;
            }
        } else if handler != b"soun"
            || audio_config(entry(&table, b"mp4a")?, self.scale)? != self.scale
        {
            return None;
        }
        Some(())
    }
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
    let mut media = None;
    for _ in 0..16 {
        if offset == meta.len() {
            return inspect(movie.as_deref()?, duration_ms, audio, media?);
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
            b"mdat" if media.is_none() && len > 0 => media = Some(offset + 8..end),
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

fn inspect(
    data: &[u8],
    duration_ms: u64,
    audio: Option<usize>,
    payload: Range<u64>,
) -> Option<Candidate> {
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
    let mut video = None;
    let mut selected_audio = None;
    let mut sounds = 0;
    for (_, bytes) in movie.0.into_iter().filter(|(name, _)| *name == b"trak") {
        let track = Boxes::read(bytes)?;
        let media = Boxes::read(track.get(b"mdia")?)?;
        match media.get(b"hdlr")?.get(8..12)? {
            b"vide" if video.is_none() => {
                let info = Track::read(&track, &media, &payload)?;
                if info.duration > duration_ms || duration_ms - info.duration > 100 {
                    return None;
                }
                video = Some(info.video()?);
            }
            b"soun" => {
                if audio == Some(sounds) {
                    selected_audio = Track::read(&track, &media, &payload)
                        .filter(|t| t.duration <= duration_ms && duration_ms - t.duration <= 100)
                        .and_then(|t| {
                            Some(Expected {
                                scale: t.audio()?,
                                count: t.count,
                                step: t.step,
                                order: Vec::new(),
                                picture: None,
                            })
                        });
                }
                sounds += 1;
            }
            _ => return None,
        }
    }
    if audio.is_some_and(|selected| selected >= sounds) {
        return None;
    }
    let (video_codec, video) = video?;
    Some(Candidate {
        video_codec,
        video,
        audio_rate: selected_audio.as_ref().map(|t| t.scale),
        audio: selected_audio,
    })
}

fn self_contained(info: &Boxes<'_>) -> Option<bool> {
    let refs = Boxes::read(info.get(b"dinf")?)?.get(b"dref")?;
    Some(refs == b"\0\0\0\0\0\0\0\x01\0\0\0\x0curl \0\0\0\x01")
}

// The selected packets must be accounted for once, in order, inside the
// local mdat. Check the tables without reading or decoding the payload.
fn chunks(table: &Boxes<'_>, sizes: &[u8], count: u32, payload: &Range<u64>) -> Option<()> {
    let offsets = table.get(b"stco")?;
    let mapping = table.get(b"stsc")?;
    let total = word(offsets, 4)?;
    let runs = word(mapping, 4)?;
    if table.get(b"co64").is_some()
        || table.get(b"stz2").is_some()
        || word(offsets, 0)? != 0
        || word(mapping, 0)? != 0
        || total == 0
        || total > count
        || runs == 0
        || runs > total
        || offsets.len() != 8 + total as usize * 4
        || mapping.len() != 8 + runs as usize * 12
        || word(mapping, 8)? != 1
    {
        return None;
    }
    let fixed = word(sizes, 4)?;
    let mut sample = 0;
    let mut end = payload.start;
    let mut entries = mapping[8..].as_chunks::<12>().0.iter().peekable();
    while let Some(run) = entries.next() {
        let first = word(run, 0)?;
        let next = match entries.peek() {
            Some(other) => word(*other, 0)?,
            None => total + 1,
        };
        let n = word(run, 4)?;
        if next <= first || next > total + 1 || n == 0 || word(run, 8)? != 1 {
            return None;
        }
        for chunk in first..next {
            let start = u64::from(word(offsets, 4 + chunk as usize * 4)?);
            if start < end || n > count - sample {
                return None;
            }
            end = start;
            for i in sample..sample + n {
                let size = if fixed == 0 {
                    word(sizes, 12 + i as usize * 4)?
                } else {
                    fixed
                };
                if size == 0 {
                    return None;
                }
                end += u64::from(size);
            }
            if end > payload.end {
                return None;
            }
            sample += n;
        }
    }
    (sample == count).then_some(())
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
    fn read(track: &Boxes<'a>, media: &Boxes<'a>, payload: &Range<u64>) -> Option<Self> {
        let header = track.get(b"tkhd")?;
        let clock = media.get(b"mdhd")?;
        let info = Boxes::read(media.get(b"minf")?)?;
        // One self-contained data reference. Never follow external media.
        if !self_contained(&info)?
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
            || !(1..=675_000).contains(&count)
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
        chunks(&table, sizes, count, payload)?;
        let mut shift = 0;
        if let Some(edits) = track.get(b"edts") {
            let list = Boxes::read(edits)?.get(b"elst")?;
            if edits.len() != 28
                || list.len() != 20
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

    fn video(&self) -> Option<(String, Expected)> {
        let avc = entry(&self.table, b"avc1")?;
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
        let config = video_config(avc)?;
        let codec = avc_codec(config)?;
        if (self.shift != 0 && codec == AvcProfile::Baseline)
            || (codec == AvcProfile::Main31 && w.div_ceil(16) * h.div_ceil(16) > 3600)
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
        let order = timeline(self.table.get(b"ctts"), self.count, self.step, self.shift)?;
        let ticks = u64::from(self.step) * 90_000;
        if !ticks.is_multiple_of(self.scale.into()) {
            return None;
        }
        Some((
            codec.id().into(),
            Expected {
                count: self.count,
                step: u32::try_from(ticks / u64::from(self.scale)).ok()?,
                scale: 90_000,
                order,
                picture: Some((short(avc, 24)?, short(avc, 26)?, config.to_vec())),
            },
        ))
    }

    fn audio(&self) -> Option<u32> {
        let audio = entry(&self.table, b"mp4a")?;
        if !matches!(self.scale, 44_100 | 48_000)
            || self.step != 1024
            || self.shift != 0
            || self.table.get(b"ctts").is_some()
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
        audio_config(audio, self.scale)
    }
}

fn entry<'a>(table: &Boxes<'a>, name: &[u8]) -> Option<&'a [u8]> {
    let stsd = table.get(b"stsd")?;
    let entries = Boxes::read(stsd.get(8..)?)?;
    let entry = entries.get(name)?;
    (word(stsd, 0)? == 0 && word(stsd, 4)? == 1 && entries.0.len() == 1 && short(entry, 6)? == 1)
        .then_some(entry)
}

fn video_config(avc: &[u8]) -> Option<&[u8]> {
    let config = Boxes::read(avc.get(78..)?)?;
    if config.get(b"clap").is_some() || config.get(b"sinf").is_some() {
        return None;
    }
    if let Some(aspect) = config.get(b"pasp")
        && (aspect.len() != 8 || word(aspect, 0)? == 0 || word(aspect, 0)? != word(aspect, 4)?)
    {
        return None;
    }
    config.get(b"avcC")
}

fn audio_config(audio: &[u8], scale: u32) -> Option<u32> {
    if short(audio, 8)? != 0 || short(audio, 16)? != 2 || word(audio, 24)? != scale << 16 {
        return None;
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
    let expected = if scale == 44_100 { 0x1210 } else { 0x1190 };
    let suffix = asc.get(2..)?;
    let compatible = matches!(suffix, [] | [0x56, 0xe5, 0]) || suffix == [0; 14];
    (short(asc, 0)? == expected && compatible).then_some(scale)
}

// One SPS and PPS, 4-byte NAL lengths and the same profile in the SPS.
// Require a known 8-bit AVC configuration, with 4:2:0 chroma in High.
fn avc_codec(config: &[u8]) -> Option<AvcProfile> {
    let profile = AvcProfile::from_config(config)?;
    if config.get(4..6)? != [255, 225] {
        return None;
    }
    let end = 8 + usize::from(short(config, 6)?);
    let sps = config.get(8..end)?;
    let len = usize::from(short(config, end + 1)?);
    let suffix = config.get(end + 3 + len..)?;
    (sps.first()? & 0x9f == 7
        && sps.get(1..4)? == &config[1..4]
        && config[end] == 1
        && (suffix.is_empty()
            || (profile == AvcProfile::High40 && suffix == [0xfd, 0xf8, 0xf8, 0]))
        && len > 0
        && config.get(end + 3)? & 0x9f == 8)
        .then_some(profile)
}

// CTTS runs must form a permutation of exactly the visible presentation
// slots. An edit can compensate for B-frame reorder but cannot hide a frame.
fn timeline(ctts: Option<&[u8]>, count: u32, step: u32, shift: u32) -> Option<Vec<u32>> {
    let Some(data) = ctts else {
        return (shift == 0).then(Vec::new);
    };
    if word(data, 0)? != 0
        || data.len() as u64 != 8 + u64::from(word(data, 4)?) * 8
        || word(data, 12)? != shift
        || shift > step.checked_mul(2)?
    {
        return None;
    }
    let mut slots = vec![false; count as usize];
    let mut order = Vec::with_capacity(count as usize);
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
            order.push(pts / step);
            decoded += 1;
        }
    }
    (decoded == count && (shift == 0 || reordered)).then_some(order)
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
    fn only_complete_ordered_in_file_chunks_are_eligible() {
        let sizes = words(&[0, 0, 3, 5, 6, 7]);
        let mapping = words(&[0, 2, 1, 2, 1, 2, 1, 1]);
        let allowed = |start, next, mapping: &[u8]| {
            let offsets = words(&[0, 2, start, next]);
            let table = Boxes(vec![(b"stco", &offsets), (b"stsc", mapping)]);
            chunks(&table, &sizes, 3, &(100..130)).is_some()
        };
        assert!(allowed(100, 123, &mapping));
        assert!(!allowed(99, 123, &mapping));
        assert!(!allowed(100, 110, &mapping));
        assert!(!allowed(100, 124, &mapping));
        assert!(!allowed(100, 123, &words(&[0, 1, 1, 1, 1])));
        assert!(!allowed(100, 123, &words(&[0, 1, 1, u32::MAX, 1])));
    }

    #[test]
    fn import_and_cut_records_use_the_screen_profiles() {
        for (codec, flag) in AvcProfile::cases() {
            let id = codec.strip_prefix("avc1.").unwrap();
            let bytes = u32::from_str_radix(id, 16).unwrap().to_be_bytes();
            let mut config = [1, 0, 0, 0, 255, 225, 0, 5, 103, 0, 0, 0, 1, 1, 0, 2, 104, 1];
            config[1..4].copy_from_slice(&bytes[1..]);
            config[9..12].copy_from_slice(&bytes[1..]);
            let imported = avc_codec(&config);
            assert_eq!(imported, AvcProfile::from_id(id), "{codec}");
            assert_eq!(imported.map(AvcProfile::codec), flag.map(|_| codec));
        }
    }

    #[test]
    fn high_profile_must_be_eight_bit_420_when_extended() {
        let mut avcc = vec![
            1, 100, 0, 40, 255, 225, 0, 5, 103, 100, 0, 40, 1, 1, 0, 2, 104, 1,
        ];
        assert_eq!(avc_codec(&avcc), Some(AvcProfile::High40));
        avcc.extend([0xfd, 0xf8, 0xf8, 0]);
        assert_eq!(avc_codec(&avcc), Some(AvcProfile::High40));
        avcc[19] = 0xfa;
        assert!(avc_codec(&avcc).is_none());
        avcc[19] = 0xf8;
        avcc[18] = 0xfe;
        assert!(avc_codec(&avcc).is_none());
    }

    fn atom(name: &[u8; 4], contents: &[u8]) -> Vec<u8> {
        [
            &((contents.len() as u32 + 8).to_be_bytes())[..],
            name,
            contents,
        ]
        .concat()
    }

    // A minimal single-track MP4 using the same timing boxes as FFmpeg.
    fn init(config: &[u8], scale: u32) -> Vec<u8> {
        let mut avc = vec![0; 78];
        avc[7] = 1;
        avc[24..28].copy_from_slice(&[0, 160, 0, 90]);
        avc.extend(atom(b"avcC", config));
        let stsd = [words(&[0, 1]), atom(b"avc1", &avc)].concat();
        let stbl = atom(b"stbl", &atom(b"stsd", &stsd));
        let reference = [words(&[0, 1]), atom(b"url ", &words(&[1]))].concat();
        let dinf = atom(b"dinf", &atom(b"dref", &reference));
        let minf = atom(b"minf", &[dinf, stbl].concat());
        let mdhd = atom(b"mdhd", &words(&[0, 0, 0, scale, 0, 0]));
        let hdlr = atom(b"hdlr", &words(&[0, 0, u32::from_be_bytes(*b"vide")]));
        let mdia = atom(b"mdia", &[mdhd, hdlr, minf].concat());
        let mut header = [0; 21];
        header[0] = 3;
        header[3] = 1;
        header[10] = 1 << 16;
        header[14] = 1 << 16;
        header[18] = 1 << 30;
        header[19] = 160 << 16;
        header[20] = 90 << 16;
        let trak = atom(b"trak", &[atom(b"tkhd", &words(&header)), mdia].concat());
        let mvex = atom(b"mvex", &atom(b"trex", &words(&[0, 1, 1, 0, 0, 0])));
        [
            atom(b"ftyp", b"iso5"),
            atom(b"moov", &[trak, mvex].concat()),
        ]
        .concat()
    }

    fn fragment(start: u32, offsets: &[i32], nal: u8) -> Vec<u8> {
        let count = offsets.len() as u32;
        let head = atom(b"tfhd", &words(&[0x020038, 1, 3000, 6, 0x01010000]));
        let clock = atom(b"tfdt", &words(&[0, start]));
        let mut fields = vec![0x01000805, count, 108 + 4 * count, 0x02000000];
        fields.extend(offsets.iter().map(|&n| n as u32));
        let run = atom(b"trun", &words(&fields));
        let traf = atom(b"traf", &[head, clock, run].concat());
        let moof = atom(b"moof", &[atom(b"mfhd", &words(&[0, 1])), traf].concat());
        let mut payload = [0, 0, 0, 2, 0x41, 0x80].repeat(count as usize);
        payload[4] = nal;
        [moof, atom(b"mdat", &payload)].concat()
    }

    #[test]
    fn remux_requires_matching_config_complete_coverage_and_random_access() {
        use super::super::fragments::{INVALID, Index};
        let config = vec![
            1, 77, 64, 31, 255, 225, 0, 5, 103, 77, 64, 31, 1, 1, 0, 2, 104, 1,
        ];
        let candidate = Candidate {
            video_codec: "4D401F".into(),
            video: Expected {
                count: 4,
                scale: 90_000,
                step: 3000,
                order: vec![0, 2, 1, 3],
                picture: Some((160, 90, config.clone())),
            },
            audio_rate: None,
            audio: None,
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("video.mp4");
        let check = |contents: &[&[u8]]| {
            std::fs::write(&file, contents.concat()).unwrap();
            Index::build_remux(&file, true, &candidate, |_| Ok(()))
                .map(|(_, bytes)| serde_json::from_slice::<Index>(&bytes).unwrap().times())
        };
        let header = init(&config, 90_000);
        let offsets = &[0, 3000, -3000];
        let start = fragment(0, offsets, 0x65);
        let dependent = fragment(9000, &[0], 0x41);
        let key = fragment(9000, &[0], 0x65);
        assert_eq!(check(&[&header, &start, &dependent]).unwrap(), vec![0]);
        assert_eq!(check(&[&header, &start, &key]).unwrap(), vec![0, 100]);
        assert_eq!(check(&[&header, &start]).unwrap_err(), INVALID);
        assert_eq!(check(&[&header, &start, &key, &key]).unwrap_err(), INVALID);
        for bad in [
            fragment(0, offsets, 0x41),    // No initial IDR.
            fragment(0, offsets, 0x05),    // An IDR cannot be a non-reference slice.
            fragment(0, offsets, 0x06),    // Extra non-slice payload.
            fragment(1, offsets, 0x65),    // Wrong base timestamp.
            fragment(0, &[0, 0, 0], 0x65), // Changed presentation order.
        ] {
            assert_eq!(check(&[&header, &bad, &key]).unwrap_err(), INVALID);
        }
        let mut modified = config.clone();
        modified[17] ^= 1;
        for bad in [init(&config, 44_100), init(&modified, 90_000)] {
            assert_eq!(check(&[&bad, &start, &key]).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn reorder_must_cover_each_display_slot_exactly_once() {
        // Frames are presented in the order 0, 2, 1, 3.
        let valid = words(&[0, 4, 1, 1001, 1, 2002, 1, 0, 1, 1001]);
        assert_eq!(
            timeline(Some(&valid), 4, 1001, 1001),
            Some(vec![0, 2, 1, 3])
        );
        assert_eq!(timeline(None, 4, 1001, 0), Some(vec![]));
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
        assert_eq!(avc_codec(&config), Some(AvcProfile::Main31));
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
