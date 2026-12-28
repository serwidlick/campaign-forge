//! Playback copies that work without the recording they were cut from.
//!
//! An adventure pack carries only what a prepared copy plays: a converted
//! picture, a converted sound and a poster. Never the original, which can
//! hold material outside the cut, and never a remuxed copy, which is the
//! whole original in another wrapper. [`check`] accepts only the exact MP4
//! layout our own converter writes, with every byte of media accounted for,
//! so nothing can hide between samples or in a title.
//!
//! In the campaign that imports it, the prepared file is the original: a
//! clip that starts at zero, ends with its media and has one private copy.
use super::prepared::{CURRENT_VERSION, Mode, Output, Record, Spec};
use super::*;
use std::io;

pub(in crate::storage) use super::prepared::Fingerprint;

const LAYOUT: &str = "It is not a playback copy this app made. Prepare the clip again.";
const REMUXED: &str = "This copy repackages the whole original recording. Prepare another copy with “Use fast preparation” unticked to share it.";
const MAX_MOVIE: usize = 64 * 1024;
const MAX_PART: usize = 2 * 1024 * 1024;

fn word(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

/// The boxes in `data`, which they must fill exactly.
fn boxes(mut data: &[u8]) -> Option<Vec<(&[u8], &[u8])>> {
    let mut out = Vec::new();
    while !data.is_empty() {
        let size = word(data, 0)? as usize;
        out.push((data.get(4..8)?, data.get(8..size)?));
        data = &data[size..];
        if out.len() > 16 {
            return None;
        }
    }
    Some(out)
}

/// Reads boxes that must all be there, in this order.
fn exactly<'a>(data: &'a [u8], names: &[&[u8; 4]]) -> Option<Vec<&'a [u8]>> {
    let found = boxes(data)?;
    (found.len() == names.len() && found.iter().zip(names).all(|((a, _), b)| *a == *b))
        .then(|| found.into_iter().map(|(_, body)| body).collect())
}

fn zero(data: &[u8]) -> bool {
    data.iter().all(|b| *b == 0)
}

/// The header of a one-track file: no title, date, comment or name.
fn movie(data: &[u8], video: bool) -> Option<()> {
    let mut all = boxes(data)?;
    // FFmpeg leaves an empty tag list behind.
    if all.last()?.0 == b"udta" {
        let (_, tags) = all.pop()?;
        let empty = b"\0\0\0\x35meta\0\0\0\0\0\0\0\x21hdlr\0\0\0\0\0\0\0\0mdirappl\0\0\0\0\0\0\0\0\0\0\0\0\x08ilst";
        if tags != empty {
            return None;
        }
    }
    let [(b"mvhd", head), (b"trak", track), (b"mvex", extends)] = all[..] else {
        return None;
    };
    let extends = exactly(extends, &[b"trex"])?[0];
    let track = exactly(track, &[b"tkhd", b"mdia"])?;
    let media = exactly(track[1], &[b"mdhd", b"hdlr", b"minf"])?;
    let kind: &[u8; 4] = if video { b"vmhd" } else { b"smhd" };
    let info = exactly(media[2], &[kind, b"dinf", b"stbl"])?;
    let handler: &[u8] = if video {
        b"\0\0\0\0\0\0\0\0vide\0\0\0\0\0\0\0\0\0\0\0\0VideoHandler\0"
    } else {
        b"\0\0\0\0\0\0\0\0soun\0\0\0\0\0\0\0\0\0\0\0\0SoundHandler\0"
    };
    let source = b"\0\0\0\x1cdref\0\0\0\0\0\0\0\x01\0\0\0\x0curl \0\0\0\x01";
    let table = exactly(info[2], &[b"stsd", b"stts", b"stsc", b"stsz", b"stco"])?;
    if head.len() != 100
        || !zero(&head[..12])
        || track[0].len() != 84
        || !zero(&track[0][4..12])
        || media[0].len() != 24
        || !zero(&media[0][..12])
        || media[1] != handler
        || info[0].len() != if video { 12 } else { 8 }
        || info[1] != source
        || extends.len() != 24
        || !table[1..].iter().all(|t| t.len() <= 12 && zero(t))
        || word(table[0], 0)? != 0
        || word(table[0], 4)? != 1
    {
        return None;
    }
    let entry = exactly(&table[0][8..], &[if video { b"avc1" } else { b"mp4a" }])?[0];
    let (fields, rest) = entry.split_at_checked(if video { 78 } else { 28 })?;
    if video {
        // Four bytes of size and 72 dots per inch are fixed. The encoder's
        // own name is the only text.
        let name = &fields[42..74];
        let len = usize::from(name[0]);
        if len > 31 || !zero(&name[1 + len..]) || len > 0 && !name[1..].starts_with(b"Lavc") {
            return None;
        }
    }
    let mut config = false;
    for (name, body) in boxes(rest)? {
        match name {
            b"avcC" if video && !config && body.len() <= 128 => {
                config = AvcProfile::from_config(body) == Some(AvcProfile::Baseline);
            }
            b"esds" if !video && !config && body.len() <= 64 => config = true,
            b"pasp" if video && body.len() == 8 => {}
            b"btrt" if body.len() == 12 => {}
            _ => return None,
        }
    }
    config.then_some(())
}

/// One fragment: its samples must be the whole of `payload`.
fn fragment(moof: &[u8], mut payload: &[u8], scale: u32, video: bool) -> Option<()> {
    let parts = exactly(moof, &[b"mfhd", b"traf"])?;
    let run = exactly(parts[1], &[b"tfhd", b"tfdt", b"trun"])?;
    if parts[0].len() != 8
        || !zero(&parts[0][..4])
        || run[0].len() > 24
        || !matches!((run[1].first()?, run[1].len()), (0, 8) | (1, 12))
        || word(run[2], 0)? & 1 == 0
        || word(run[2], 8)? as usize != moof.len() + 16
    {
        return None;
    }
    fragments::each_sample(parts[1], scale, |size| {
        let (sample, rest) = payload.split_at_checked(size as usize)?;
        payload = rest;
        (!sample.is_empty() && (!video || slices(sample))).then_some(())
    })?;
    payload.is_empty().then_some(())
}

/// Only coded picture data: no messages and no parameter sets.
fn slices(mut sample: &[u8]) -> bool {
    while !sample.is_empty() {
        let unit = word(sample, 0).and_then(|len| sample[4..].split_at_checked(len as usize));
        let Some((unit, rest)) = unit else {
            return false;
        };
        if !unit
            .first()
            .is_some_and(|head| matches!(head & 0x9f, 1 | 5))
        {
            return false;
        }
        sample = rest;
    }
    true
}

type TopBox = ([u8; 4], Vec<u8>);

fn next(input: &mut impl Read, most: usize) -> Result<Option<TopBox>, String> {
    let mut head = [0; 8];
    if input.read(&mut head[..1]).map_err(error)? == 0 {
        return Ok(None);
    }
    input.read_exact(&mut head[1..]).map_err(|_| LAYOUT)?;
    let size = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
    let len = size.checked_sub(8).filter(|n| *n <= most).ok_or(LAYOUT)?;
    let mut body = vec![0; len];
    input.read_exact(&mut body).map_err(|_| LAYOUT)?;
    Ok(Some(([head[4], head[5], head[6], head[7]], body)))
}

/// Checks a whole prepared file and builds its seek index. `duration_ms` is
/// how long it says it is.
pub(in crate::storage) fn check<'a>(
    mut open: impl FnMut() -> Box<dyn Read + 'a>,
    size: u64,
    video: bool,
    duration_ms: u64,
) -> Result<Vec<u8>, String> {
    let mut input = io::BufReader::new(open());
    let Some((kind, brand)) = next(&mut input, 64)? else {
        return Err(LAYOUT.into());
    };
    let plain = |b: &u8| b.is_ascii_alphanumeric() || matches!(b, 0 | 2);
    if &kind != b"ftyp" || !brand.iter().all(plain) {
        return Err(LAYOUT.into());
    }
    let (kind, head) = next(&mut input, MAX_MOVIE)?.ok_or(LAYOUT)?;
    if &kind != b"moov" {
        return Err(LAYOUT.into());
    }
    movie(&head, video).ok_or(LAYOUT)?;
    let mut init = (head.len() as u32 + 8).to_be_bytes().to_vec();
    init.extend(b"moov");
    init.extend(&head);
    let scale = fragments::timescale(&init).ok_or(LAYOUT)?;
    while let Some((kind, moof)) = next(&mut input, MAX_PART)? {
        let (after, payload) = next(&mut input, MAX_PART)?.ok_or(LAYOUT)?;
        if &kind != b"moof" || &after != b"mdat" {
            return Err(LAYOUT.into());
        }
        fragment(&moof, &payload, scale, video).ok_or(LAYOUT)?;
    }
    let (_, index) = fragments::Index::read_from(&mut open(), size, video)?;
    let end = fragments::Index::parse(&index, size)?
        .timing()?
        .bounds_ms()
        .1;
    // A last AAC packet can run a little over.
    if !(1..=prepared::MAX_DURATION).contains(&duration_ms) || end > duration_ms + 100 {
        return Err("Its length doesn't match its record.".into());
    }
    Ok(index)
}

/// One prepared file, to be copied as it is.
pub(in crate::storage) struct Part {
    pub path: PathBuf,
    pub size: u64,
    pub sha256: String,
}

pub(in crate::storage) struct Recording {
    pub duration_ms: u64,
    pub video: Option<Part>,
    pub audio: Option<Part>,
    pub poster: Option<Vec<u8>>,
}

pub(in crate::storage) fn built_in(clip: &str, cut: &str) -> bool {
    builtin::resolve(clip, cut, false).is_ok_and(|found| found.is_some())
}

/// Why this copy can't go into a pack, without reading its media.
pub(in crate::storage) fn shareable(
    state: &AppState,
    root: &Path,
    clip: &str,
    cut: &str,
) -> Result<(), String> {
    ready(state, root, clip, cut, Mode::Inspect).map(|_| ())
}

fn ready(
    state: &AppState,
    root: &Path,
    clip: &str,
    cut: &str,
    mode: Mode,
) -> Result<prepared::Loaded, String> {
    let item = media::original(root, clip).map_err(|_| "Its recording is missing.")?;
    let data = prepared::load(state, root, &item, cut, mode)
        .map_err(|_| "Its playback copy is missing or can't be read.")?;
    if data.cut.status != "ready" {
        return Err(
            "Its playback copy or original changed or is missing. Check it in Media.".into(),
        );
    }
    if data.record.spec.remux.is_some() {
        return Err(REMUXED.into());
    }
    Ok(data)
}

/// Finds the files of a playback copy and checks every byte of them.
pub(in crate::storage) fn recording(
    state: &AppState,
    root: &Path,
    clip: &str,
    cut: &str,
) -> Result<Recording, String> {
    let data = ready(state, root, clip, cut, Mode::Verify)?;
    let spec = &data.record.spec;
    let duration_ms = spec.end_ms - spec.start_ms;
    let part = |output: &Option<Output>, video: bool| -> Result<Option<Part>, String> {
        let Some(output) = output else {
            return Ok(None);
        };
        let path = data.files.media(video);
        let size = output.media.size;
        File::open(&path).map_err(error)?;
        let open = || match File::open(&path) {
            Ok(file) => Box::new(file) as Box<dyn Read>,
            Err(_) => Box::new(io::empty()),
        };
        check(open, size, video, duration_ms)?;
        Ok(Some(Part {
            sha256: output.media.sha256.clone(),
            path,
            size,
        }))
    };
    let poster = match &spec.poster {
        Some(expected) => {
            let frame = bytes(&data.files.poster(), media::MAX_BYTES)?;
            if digest(&frame) != expected.sha256 {
                return Err(CONFLICT.into());
            }
            Some(frame)
        }
        None => None,
    };
    Ok(Recording {
        duration_ms,
        video: part(&spec.video, true)?,
        audio: part(&spec.audio, false)?,
        poster,
    })
}

/// Checksums of the media of a clip's only playback copy, and its ID.
pub(in crate::storage) fn only_copy(
    state: &AppState,
    root: &Path,
    clip: &str,
) -> Option<(String, Vec<String>)> {
    let all = files(root, &prepared::records(clip)).ok()?;
    let [path] = &all[..] else { return None };
    let cut = path.file_stem()?.to_str()?;
    let data = ready(state, root, clip, cut, Mode::Inspect).ok()?;
    let spec = &data.record.spec;
    let parts = [&spec.video, &spec.audio];
    let mut sums: Vec<String> = parts
        .into_iter()
        .flatten()
        .map(|o| o.media.sha256.clone())
        .collect();
    sums.extend(spec.poster.as_ref().map(|p| p.sha256.clone()));
    Some((cut.to_owned(), sums))
}

/// Where the files of a clip and its copy go, relative to the campaign.
pub(in crate::storage) struct Places {
    pub original: String,
    pub record: String,
    pub cut: String,
    clip: String,
    id: String,
}

impl Places {
    pub fn new(clip: &str, cut: &str) -> Self {
        Self {
            original: format!("{ORIGINALS}/{clip}.mp4"),
            record: format!("{RECORDS}/{clip}.md"),
            cut: format!("{}/{cut}.md", prepared::records(clip)),
            clip: clip.to_owned(),
            id: cut.to_owned(),
        }
    }

    pub fn media(&self, video: bool) -> String {
        let kind = if video { "video" } else { "audio" };
        format!("{ORIGINALS}/prepared/{}/{}.{kind}.mp4", self.clip, self.id)
    }

    pub fn poster(&self) -> String {
        format!("{ORIGINALS}/prepared/{}/{}.poster.jpg", self.clip, self.id)
    }

    pub fn index(&self, video: bool) -> String {
        let kind = if video { "video" } else { "audio" };
        format!("{}/{}.{kind}.json", prepared::records(&self.clip), self.id)
    }
}

/// The size, time and checksum of a file as it will stay after a rename.
pub(in crate::storage) fn describe(path: &Path, sha256: String) -> Result<Fingerprint, String> {
    encode::describe(path, sha256)
}

/// What a new clip's records say, once its files are in place.
pub(in crate::storage) struct Install<'a> {
    pub name: &'a str,
    pub duration_ms: u64,
    pub original: Fingerprint,
    /// Each file with its seek index.
    pub video: Option<(Fingerprint, Fingerprint)>,
    pub audio: Option<(Fingerprint, Fingerprint)>,
    pub poster: Option<Fingerprint>,
}

impl Install<'_> {
    /// The clip's record and its copy's, which no screen may play yet.
    pub fn texts(self, clip: &str, cut: &str) -> Result<(String, String), String> {
        check_name(self.name)?;
        let info = Metadata {
            size: self.original.size,
            sha256: self.original.sha256.clone(),
            modified_ns: self.original.modified_ns,
            codec: match (&self.video, &self.audio) {
                (Some(_), Some(_)) => "H.264 + AAC",
                (Some(_), None) => "H.264",
                _ => "AAC",
            }
            .into(),
            duration_ms: self.duration_ms,
            audio_tracks: usize::from(self.audio.is_some()),
            standalone: true,
        };
        let head = json!({"version": 2, "id": clip, "name": self.name,
            "extension": "mp4", "approvedSha256": null, "clip": info});
        let output = |(media, index)| Output { media, index };
        let spec = Spec {
            version: CURRENT_VERSION,
            clip_id: clip.to_owned(),
            id: cut.to_owned(),
            source: self.original,
            start_ms: 0,
            end_ms: self.duration_ms,
            audio_track: self.audio.is_some().then_some(0),
            video: self.video.map(output),
            audio: self.audio.map(output),
            poster: self.poster,
            remux: None,
        };
        spec.validate(clip, cut, self.duration_ms)?;
        let mut record = Record::for_screens(spec)?;
        record.revoked_binding = record.approval.take();
        Ok((document(&head, "")?, document(&record, "")?))
    }
}

pub(in crate::storage) fn check_folders(root: &Path) -> Result<(), String> {
    for dir in [format!("{RECORDS}/cuts"), format!("{ORIGINALS}/prepared")] {
        folder(root, &dir, false)?;
    }
    Ok(())
}
