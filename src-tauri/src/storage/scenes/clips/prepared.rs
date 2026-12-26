//! Validation shared by the private library and the host's presentation
//! policy. Resolving a stream verifies a small record and a digest-bound
//! fragment index. Neither polling nor seeking hashes an entire movie.
use super::*;
use std::sync::Arc;

const PRIVATE: &str = "Enable screen access for this playback copy in Media.";
const CHANGED: &str = "The approved media changed. Check the file in Media.";
pub(super) const CURRENT_VERSION: u32 = 3;
pub(super) const MAX_DURATION: u64 = 4 * 60 * 60 * 1000;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::storage) struct Fingerprint {
    pub size: u64,
    pub modified_ns: u64,
    pub sha256: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub(super) struct Output {
    pub media: Fingerprint,
    pub index: Fingerprint,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Remux {
    pub video_codec: String,
    // None means silent video or separately converted audio.
    pub audio_rate: Option<u32>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Spec {
    pub version: u32,
    pub clip_id: String,
    pub id: String,
    pub source: Fingerprint,
    pub start_ms: u64,
    pub end_ms: u64,
    pub audio_track: Option<usize>,
    pub video: Option<Output>,
    pub audio: Option<Output>,
    pub poster: Option<Fingerprint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remux: Option<Remux>,
}

impl Spec {
    pub(super) fn validate(
        &self,
        clip: &str,
        id: &str,
        duration: u64,
    ) -> Result<Option<AvcProfile>, String> {
        let profile = match &self.remux {
            Some(remux) => {
                Some(AvcProfile::from_id(&remux.video_codec).ok_or("Unsupported video codec.")?)
            }
            None => self.video.as_ref().map(|_| AvcProfile::Baseline),
        };
        if self.remux.as_ref().is_some_and(|remux| {
            self.video.is_none()
                || self.start_ms != 0
                || self.end_ms != duration
                || remux.audio_rate.is_some_and(|rate| {
                    self.audio_track.is_none() || !matches!(rate, 44100 | 48000)
                })
        }) || self.id != id
            || self.clip_id != clip
            || self.end_ms <= self.start_ms
            || self.end_ms - self.start_ms > MAX_DURATION
            || self.audio_track.is_some() != self.audio.is_some()
            || self.video.is_some() != self.poster.is_some()
            || self.video.is_none() && self.audio.is_none()
        {
            return Err("Invalid playback copy record.".into());
        }
        Ok(profile)
    }
    pub(super) fn matches_source(&self, info: &Metadata, extension: &str) -> bool {
        self.source.sha256 == info.sha256
            && self.source.size == info.size
            && self.end_ms <= info.duration_ms
            && self.video.is_some() == (extension == "mp4" && !info.sound_only())
            && self
                .audio_track
                .is_none_or(|track| track < info.audio_tracks)
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    pub spec: Spec,
    pub approval: Option<String>,
    // Revocation clears access, but keeps the original settings check.
    #[serde(rename = "revokedBinding", skip_serializing_if = "Option::is_none")]
    pub revoked_binding: Option<String>,
    // A re-approval cannot validate an old preview or late segment request.
    pub nonce: String,
    #[serde(flatten)]
    pub extra: yaml::Mapping,
}

impl Record {
    // Preparing a cut makes just these verified streams available. Publish
    // their binding with the record, never as a second step after a preview.
    #[cfg(desktop)]
    pub(super) fn for_screens(spec: Spec) -> Result<Self, String> {
        let mut record = Self {
            spec,
            approval: None,
            revoked_binding: None,
            nonce: Uuid::new_v4().to_string(),
            extra: yaml::Mapping::new(),
        };
        record.approval = Some(record.binding()?);
        Ok(record)
    }

    pub(super) fn binding(&self) -> Result<String, String> {
        Ok(digest(
            &serde_json::to_vec(&(&self.spec, &self.nonce)).map_err(error)?,
        ))
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VideoTiming {
    last_sample_ms: u64,
    media_end_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Cut {
    pub id: String,
    pub revision: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub audio_track: Option<usize>,
    pub video: bool,
    pub remuxed_video: bool,
    pub remuxed_audio: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_codec: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_timing: Option<VideoTiming>,
    pub approved: bool,
    pub previous_approval: bool,
    pub size: u64,
    pub status: &'static str,
}

pub(super) fn records(clip_id: &str) -> String {
    format!("{RECORDS}/cuts/{clip_id}")
}

pub(super) struct Files {
    pub record: PathBuf,
    pub assets: PathBuf,
    id: String,
}

impl Files {
    pub(super) fn new(root: &Path, clip_id: &str, id: &str, create: bool) -> Result<Self, String> {
        check_id(clip_id)?;
        check_id(id)?;
        let dir = folder(root, &records(clip_id), create)?;
        let assets = folder(root, &format!("{ORIGINALS}/prepared/{clip_id}"), create)?;
        Ok(Self {
            record: dir.join(format!("{id}.md")),
            assets,
            id: id.to_owned(),
        })
    }
    pub(super) fn media(&self, video: bool) -> PathBuf {
        self.assets.join(format!(
            "{}.{}.mp4",
            self.id,
            if video { "video" } else { "audio" }
        ))
    }
    pub(super) fn index(&self, video: bool) -> PathBuf {
        self.record
            .with_extension(if video { "video.json" } else { "audio.json" })
    }
    pub(super) fn poster(&self) -> PathBuf {
        self.assets.join(format!("{}.poster.jpg", self.id))
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Mode {
    // A changed file time may just mean a restore. Only library work and
    // explicit approval can perform a new whole-file checksum.
    Inspect,
    Deliver,
    #[cfg(desktop)]
    Verify,
}

struct Checked {
    owner: PathBuf,
    stamp: (u64, u64),
    digest: String,
}

struct CachedIndex {
    source: PathBuf,
    revision: String,
    video: bool,
    derived: Arc<DerivedIndex>,
}

// Private rehearsal uses the same sample clock as delivery. LAN playback
// always verifies its own digest-bound index before serving a fragment.
#[derive(Default)]
struct DerivedIndex {
    timing: Mutex<Option<VideoTiming>>,
    #[cfg(desktop)]
    header: Mutex<Option<Arc<fragments::PreviewIndex>>>,
}

#[derive(Default)]
pub(crate) struct Checks {
    verified: Mutex<HashMap<PathBuf, Checked>>,
    indexes: Mutex<std::collections::VecDeque<CachedIndex>>,
    #[cfg(all(test, desktop))]
    stream_checks: std::sync::atomic::AtomicUsize,
}

impl Checks {
    #[cfg(all(test, desktop))]
    pub(crate) fn stream_checks(state: &AppState) -> usize {
        state
            .clip_checks
            .stream_checks
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) fn retain(&self, paths: &HashSet<PathBuf>) {
        if let Ok(mut entries) = self.verified.lock() {
            entries.retain(|_, e| paths.contains(&e.owner));
        }
        if let Ok(mut entries) = self.indexes.lock() {
            entries.retain(|e| paths.contains(&e.source));
        }
    }

    // The revision binds cut, source and output fingerprints. Never hold
    // the global cache lock for I/O.
    fn derived_index(
        &self,
        source: &Path,
        revision: &str,
        video: bool,
    ) -> Result<Arc<DerivedIndex>, String> {
        let mut entries = self.indexes.lock().map_err(error)?;
        if let Some(pos) = entries
            .iter()
            .position(|e| e.source == source && e.revision == revision && e.video == video)
        {
            let entry = entries.remove(pos).ok_or(CHANGED)?;
            let derived = entry.derived.clone();
            entries.push_back(entry);
            return Ok(derived);
        }
        // A four-hour table is under 174 KiB. Bound memory across scenes.
        if entries.len() >= 32 {
            entries.pop_front();
        }
        let derived = Arc::new(DerivedIndex::default());
        entries.push_back(CachedIndex {
            source: source.to_owned(),
            revision: revision.to_owned(),
            video,
            derived: derived.clone(),
        });
        Ok(derived)
    }

    fn video_timing(
        &self,
        source: &Path,
        revision: &str,
        files: &Files,
        video: &Output,
    ) -> Result<VideoTiming, String> {
        let derived = self.derived_index(source, revision, true)?;
        let mut cached = derived.timing.lock().map_err(error)?;
        if let Some(timing) = *cached {
            return Ok(timing);
        }
        let index =
            fragments::Index::load(&files.index(true), &video.index.sha256, video.media.size)?;
        let (last_sample_ms, media_end_ms) = index.timing()?.bounds_ms();
        let timing = VideoTiming {
            last_sample_ms,
            media_end_ms,
        };
        *cached = Some(timing);
        Ok(timing)
    }

    #[cfg(desktop)]
    pub(super) fn preview_index(
        &self,
        source: &Path,
        data: &Loaded,
        video: bool,
        output: &Output,
    ) -> Result<Arc<fragments::PreviewIndex>, String> {
        let derived = self.derived_index(source, &data.cut.revision, video)?;
        // Coalesce simultaneous cold range requests for this track alone.
        let mut cached = derived.header.lock().map_err(error)?;
        if let Some(header) = cached.as_ref() {
            return Ok(header.clone());
        }
        let size = output.media.size;
        let index = fragments::Index::load(&data.files.index(video), &output.index.sha256, size)?;
        let header = Arc::new(index.preview_index(size)?);
        *cached = Some(header.clone());
        Ok(header)
    }

    pub(super) fn matches(
        &self,
        owner: &Path,
        path: &Path,
        expected: &Fingerprint,
        current: (u64, u64),
        mode: Mode,
    ) -> Result<bool, String> {
        if current.0 != expected.size || expected.size == 0 || expected.sha256.len() != 64 {
            return Ok(false);
        }
        let verify = match mode {
            Mode::Deliver | Mode::Inspect => false,
            #[cfg(desktop)]
            Mode::Verify => true,
        };
        if !verify {
            if let Some(entry) = self
                .verified
                .lock()
                .map_err(error)?
                .get(path)
                .filter(|e| e.stamp == current)
            {
                return Ok(entry.digest == expected.sha256);
            }
            if current.1 == expected.modified_ns {
                return Ok(true);
            }
            if mode == Mode::Deliver {
                return Ok(false);
            }
        }
        self.verify(owner, path, expected, current, || Ok(()))
    }

    // Bypass the stamp cache for a fresh check, including after a long encode.
    pub(super) fn verify(
        &self,
        owner: &Path,
        path: &Path,
        expected: &Fingerprint,
        current: (u64, u64),
        mut check: impl FnMut() -> Result<(), String>,
    ) -> Result<bool, String> {
        let mut file = File::open(path).map_err(error)?;
        let mut sha = Sha256::new();
        let mut remaining = expected.size;
        while remaining > 0 {
            check()?;
            let chunk = remaining.min(512 * 1024);
            if std::io::copy(&mut (&mut file).take(chunk), &mut sha).map_err(error)? != chunk {
                return Err(CHANGED.into());
            }
            remaining -= chunk;
        }
        if stamp(path)? != Some(current) {
            return Err(CHANGED.into());
        }
        let hash = hex_digest(&sha.finalize().into());
        let matches = hash == expected.sha256;
        self.verified.lock().map_err(error)?.insert(
            path.to_owned(),
            Checked {
                owner: owner.to_owned(),
                stamp: current,
                digest: hash,
            },
        );
        Ok(matches)
    }
}

#[test]
fn derived_indexes_are_bounded_and_isolated_by_source_revision_and_track() {
    let checks = Checks::default();
    let source = Path::new("clip.mp4");
    let get = |revision: &str, video| checks.derived_index(source, revision, video).unwrap();
    let audio = get("first", false);
    assert!(Arc::ptr_eq(&audio, &get("first", false)));
    assert!(!Arc::ptr_eq(&audio, &get("first", true)));
    assert!(!Arc::ptr_eq(&audio, &get("second", false)));
    let other = checks
        .derived_index(Path::new("other.mp4"), "first", false)
        .unwrap();
    assert!(!Arc::ptr_eq(&audio, &other));
    for n in 0..32 {
        get(&n.to_string(), true);
    }
    let fresh = get("first", false);
    assert!(!Arc::ptr_eq(&audio, &fresh));
    checks.retain(&HashSet::new());
    assert!(!Arc::ptr_eq(&fresh, &get("first", false)));
}

pub(super) struct Loaded {
    pub files: Files,
    pub record: Record,
    pub cut: Cut,
    #[cfg(desktop)]
    pub raw: Vec<u8>,
}

pub(super) fn load(
    state: &AppState,
    root: &Path,
    item: &media::Original,
    id: &str,
    mode: Mode,
) -> Result<Loaded, String> {
    let info = metadata(item)?;
    let files = Files::new(root, &item.record.id, id, false)?;
    let raw = bytes(&files.record, MAX_DOCUMENT)?;
    let (header, _body) = frontmatter::split(std::str::from_utf8(&raw).map_err(error)?)
        .ok_or("Missing cut record.")?;
    let record: Record = yaml::from_str(header).map_err(error)?;
    let spec = &record.spec;
    if spec.version != CURRENT_VERSION {
        return Err("Unsupported playback copy version. Close the campaign and reopen it to check for an upgrade.".into());
    }
    let binding = match (&record.approval, &record.revoked_binding) {
        (Some(binding), None) | (None, Some(binding)) => binding,
        _ => return Err("Invalid playback copy binding.".into()),
    };
    let profile = spec.validate(&item.record.id, id, info.duration_ms)?;
    let mut checked = verify(
        state,
        &item.path,
        &files,
        spec,
        mode,
        &item.record_revision,
        &raw,
    )?;
    if !spec.matches_source(info, &item.record.extension) {
        checked.status = "changed";
    }
    if checked.status == "ready" && *binding != record.binding()? {
        checked.status = "settingsChanged";
    }
    // Only library and preparation results leave this module as Cut JSON.
    // Polling and serving segments must not pay for another catalog lookup.
    let video_timing = if mode == Mode::Inspect
        && checked.status == "ready"
        && let Some(video) = &spec.video
    {
        match state
            .clip_checks
            .video_timing(&item.path, &checked.revision, &files, video)
        {
            Ok(timing) => Some(timing),
            Err(_) => {
                checked.status = "changed";
                None
            }
        }
    } else {
        None
    };
    let cut = Cut {
        id: spec.id.clone(),
        revision: checked.revision,
        start_ms: spec.start_ms,
        end_ms: spec.end_ms,
        audio_track: spec.audio_track,
        video: spec.video.is_some(),
        remuxed_video: spec.remux.is_some(),
        remuxed_audio: spec.remux.as_ref().is_some_and(|r| r.audio_rate.is_some()),
        video_codec: profile.map(AvcProfile::codec),
        video_timing,
        size: checked.size,
        previous_approval: record.approval.is_some(),
        status: checked.status,
        approved: checked.status == "ready" && record.approval.is_some(),
    };
    Ok(Loaded {
        files,
        record,
        cut,
        #[cfg(desktop)]
        raw,
    })
}

struct Verification {
    revision: String,
    size: u64,
    status: &'static str,
}

// Compare the exact record bytes and file stamps to the approved snapshot.
// Active playback can reuse the parsed spec without reparsing two Markdown
// files per track, per poll and on both sides of every fragment read.
fn verify(
    state: &AppState,
    source: &Path,
    files: &Files,
    spec: &Spec,
    mode: Mode,
    source_revision: &str,
    raw: &[u8],
) -> Result<Verification, String> {
    let mut stamps = Vec::with_capacity(6);
    let mut size = 0;
    let mut changed = false;
    let mut verify = |path: &Path, expected: &Fingerprint| -> Result<u64, String> {
        let current = stamp(path)?;
        stamps.push(current);
        let Some(current) = current else {
            return Ok(0);
        };
        changed |= !state
            .clip_checks
            .matches(source, path, expected, current, mode)?;
        Ok(current.0)
    };
    verify(source, &spec.source)?;
    if let Some(poster) = &spec.poster {
        size += verify(&files.poster(), poster)?;
    }
    for (video, output) in [(false, &spec.audio), (true, &spec.video)] {
        if let Some(output) = output {
            size += verify(&files.media(video), &output.media)?;
            size += verify(&files.index(video), &output.index)?;
        }
    }
    let status = if changed {
        "changed"
    } else if stamps.iter().any(Option::is_none) {
        "missing"
    } else {
        "ready"
    };
    let base = digest(raw);
    let revision = digest(format!("{source_revision}:{base}:{stamps:?}").as_bytes());
    Ok(Verification {
        revision,
        size,
        status,
    })
}

pub(super) fn list(
    state: &AppState,
    item: &media::Original,
) -> Result<(Vec<Cut>, Vec<String>), String> {
    let root = item
        .record_path
        .parent()
        .and_then(Path::parent)
        .ok_or(CONFLICT)?;
    let mut cuts = vec![];
    let mut unreadable = vec![];
    for path in files(root, &records(&item.record.id))? {
        // Report every record that blocks deletion, even when its filename
        // or contents are invalid. Keep good copies and relinking available.
        if let Some(id) = path.file_stem().and_then(|s| s.to_str())
            && let Ok(data) = load(state, root, item, id, Mode::Inspect)
        {
            cuts.push(data.cut);
        } else {
            unreadable.push(
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    cuts.sort_by(|a, b| (a.start_ms, a.end_ms, &a.id).cmp(&(b.start_ms, b.end_ms, &b.id)));
    unreadable.sort_unstable();
    Ok((cuts, unreadable))
}

#[derive(Clone, Debug)]
pub(crate) struct Stream {
    pub mime: String,
    pub duration_ms: u64,
    pub sample_bounds_ms: (u64, u64),
    pub times: Vec<u64>,
    pub revision: String,
    root: PathBuf,
    data: StreamData,
}

#[derive(Clone, Debug)]
enum StreamData {
    Campaign(Arc<CampaignStream>),
    BuiltIn(&'static builtin::Sound),
}

#[derive(Debug)]
struct CampaignStream {
    spec: Spec,
    source: PathBuf,
    source_record: PathBuf,
    path: PathBuf,
    size: u64,
    index: fragments::Index,
}

const AUDIO_MIME: &str = r#"audio/mp4; codecs="mp4a.40.2""#;

pub(crate) fn resolve(
    state: &AppState,
    clip_id: &str,
    cut_id: &str,
    video: bool,
) -> Result<Stream, String> {
    let root = state.root().map_err(error)?;
    if let Some(sound) = builtin::resolve(clip_id, cut_id, video)? {
        return Ok(Stream {
            mime: AUDIO_MIME.into(),
            duration_ms: sound.bounds_ms.1,
            sample_bounds_ms: sound.bounds_ms,
            times: vec![0],
            revision: sound.revision.clone(),
            root,
            data: StreamData::BuiltIn(sound),
        });
    }
    let item = media::original(&root, clip_id)?;
    let data = load(state, &root, &item, cut_id, Mode::Deliver)?;
    if !data.cut.approved {
        return Err(PRIVATE.into());
    }
    let spec = &data.record.spec;
    let output = if video { &spec.video } else { &spec.audio }
        .as_ref()
        .ok_or(PRIVATE)?;
    let index = fragments::Index::load(
        &data.files.index(video),
        &output.index.sha256,
        output.media.size,
    )?;
    let mime = if video {
        AvcProfile::cut_mime(data.cut.video_codec.ok_or(CHANGED)?)
    } else {
        AUDIO_MIME.to_owned()
    };
    Ok(Stream {
        mime,
        duration_ms: data.cut.end_ms - data.cut.start_ms,
        sample_bounds_ms: index.timing()?.bounds_ms(),
        times: index.times(),
        revision: data.cut.revision,
        root,
        data: StreamData::Campaign(Arc::new(CampaignStream {
            source: item.path,
            source_record: item.record_path,
            path: data.files.media(video),
            size: output.media.size,
            spec: data.record.spec,
            index,
        })),
    })
}

pub(crate) fn poster(
    state: &AppState,
    clip_id: &str,
    cut_id: &str,
) -> Result<(Vec<u8>, String), String> {
    let root = state.root().map_err(error)?;
    let item = media::original(&root, clip_id)?;
    let data = load(state, &root, &item, cut_id, Mode::Deliver)?;
    if !data.cut.approved {
        return Err(PRIVATE.into());
    }
    let poster = data.record.spec.poster.ok_or(PRIVATE)?;
    let frame = bytes(&data.files.poster(), media::MAX_BYTES)?;
    if digest(&frame) != poster.sha256 || !frame.starts_with(&[0xff, 0xd8]) {
        return Err(CHANGED.into());
    }
    Ok((frame, data.cut.revision))
}

impl Stream {
    // check() verifies the entire cut, including both audio and video. Keep
    // the source path in the key so identical copies in different campaign
    // folders cannot share a result.
    pub(crate) fn validation_key(&self) -> impl std::hash::Hash + Eq + '_ {
        let (source, id) = match &self.data {
            StreamData::Campaign(file) => (&file.source, file.spec.id.as_str()),
            StreamData::BuiltIn(sound) => (&self.root, sound.cut_id),
        };
        (source, id, &self.revision)
    }

    pub fn check(&self, state: &AppState) -> Result<(), String> {
        #[cfg(all(test, desktop))]
        state
            .clip_checks
            .stream_checks
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if state.root().map_err(error)? != self.root {
            return Err(CHANGED.into());
        }
        // Bundled bytes are immutable and selected by an exact ID pair at
        // resolution. Only campaign files need their approvals rechecked.
        let StreamData::Campaign(file) = &self.data else {
            return Ok(());
        };
        // Re-check parent directories for links, including both originals.
        let files = Files::new(&self.root, &file.spec.clip_id, &file.spec.id, false)?;
        let source_revision = digest(&bytes(&file.source_record, MAX_DOCUMENT)?);
        let raw = bytes(&files.record, MAX_DOCUMENT)?;
        let data = verify(
            state,
            &file.source,
            &files,
            &file.spec,
            Mode::Deliver,
            &source_revision,
            &raw,
        )?;
        if data.status != "ready" || data.revision != self.revision {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub fn segment(&self, state: &AppState, index: usize) -> Result<Vec<u8>, String> {
        self.check(state)?;
        let bytes = match &self.data {
            StreamData::Campaign(file) => file.index.read(&file.path, file.size, index)?,
            StreamData::BuiltIn(sound) => sound.segment(index)?,
        };
        self.check(state)?;
        Ok(bytes)
    }
}
