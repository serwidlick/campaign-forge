//! Scenes in adventure packs.
//!
//! [`Scene`] is the list of what a pack may hold: a layout is always read
//! into it and written from it, so nothing else in the file can travel.
//! Whoever makes or imports a pack says where each reference leads.
use super::*;

use crate::storage::import::archive;
pub(in crate::storage) use clips::standalone;

/// Where the things a scene refers to are now. `None` leaves one out.
pub(in crate::storage) trait Links {
    fn page(&mut self, id: &str) -> Option<String>;
    fn picture(&mut self, id: &str) -> Option<String>;
    /// The clip and playback copy of a track.
    fn track(&mut self, track: &Track) -> Option<(String, String)>;
    fn text(&mut self, text: &str) -> String;
}

/// What a scene lost because it was left out.
#[derive(Default)]
pub(in crate::storage) struct Lost {
    pub layers: usize,
    pub cues: Vec<String>,
    pub tracks: Vec<String>,
}

impl Lost {
    pub fn notes(self) -> Vec<String> {
        let mut out = Vec::new();
        if self.layers > 0 {
            out.push(match self.layers {
                1 => "Emptied a layer whose page or picture stays behind.".into(),
                n => format!("Emptied {n} layers whose pages or pictures stay behind."),
            });
        }
        for cue in self.cues {
            out.push(format!(
                "Left out the visual cue “{cue}”: what it shows stays behind."
            ));
        }
        for track in self.tracks {
            out.push(format!("Left out the audio or video track “{track}”."));
        }
        out
    }
}

/// Follows every reference in a scene. IDs inside it stay as they are.
pub(in crate::storage) fn rewrite(scene: &mut Scene, to: &mut dyn Links) -> Lost {
    let mut lost = Lost::default();
    scene.name = to.text(&scene.name);
    scene.notes = to.text(&scene.notes);
    for item in &mut scene.items {
        if let Some(text) = &item.text {
            item.text = Some(to.text(text));
        }
        if let Some(id) = item.source_id.take().filter(|id| !id.is_empty()) {
            item.source_id = match &*item.kind {
                "image" => to.picture(&id),
                _ => to.page(&id),
            };
            lost.layers += usize::from(item.source_id.is_none());
        }
    }
    scene.tracks.retain_mut(|track| {
        track.name = to.text(&track.name);
        match to.track(track) {
            Some((clip, cut)) => {
                (track.clip_id, track.cut_id) = (clip, cut);
                true
            }
            None => {
                lost.tracks.push(track.name.clone());
                false
            }
        }
    });
    let used: HashSet<_> = scene.tracks.iter().map(|t| t.group_id.clone()).collect();
    scene
        .audio_groups
        .retain(|group| used.contains(&Some(group.id.clone())));
    if scene.tracks.is_empty() {
        scene.master = None;
        scene.crossfade_ms = None;
    }
    for group in &mut scene.audio_groups {
        group.name = to.text(&group.name);
    }
    let tracks: HashSet<_> = scene.tracks.iter().map(|t| t.id.clone()).collect();
    scene.visual_cues.retain_mut(|cue| {
        cue.name = to.text(&cue.name);
        cue.text = cue.text.as_ref().map(|text| to.text(text));
        cue.track_id = cue.track_id.take().filter(|id| tracks.contains(id));
        let Some(id) = &cue.source_id else {
            return true;
        };
        cue.source_id = if cue.kind == "image" || cue.has_artwork() {
            to.picture(id)
        } else {
            to.page(id)
        };
        if cue.source_id.is_none() {
            lost.cues.push(cue.name.clone());
        }
        cue.source_id.is_some()
    });
    for group in &mut scene.visual_cue_groups {
        group.name = to.text(&group.name);
    }
    lost
}

/// Clears what happened at the table.
pub(in crate::storage) fn reset(scene: &mut Scene) {
    for item in &mut scene.items {
        item.dice = None;
        if let Some(progress) = &mut item.progress {
            progress.value = 0;
        }
    }
}

pub(in crate::storage) struct Saved {
    pub scene: Scene,
    /// Within the campaign, with forward slashes.
    pub path: String,
    /// Names of the fields this app doesn't know.
    pub unknown: Vec<String>,
}

/// Every scene that can be read and is the only one with its ID.
pub(in crate::storage) fn saved(root: &Path) -> Vec<Saved> {
    let mut out: Vec<Saved> = Vec::new();
    let mut twice = HashSet::new();
    for path in files(root, SCENES).unwrap_or_default() {
        let Ok(Some(found)) = layout(path, None) else {
            continue;
        };
        if out.iter().any(|s| s.scene.id == found.scene.id) {
            twice.insert(found.scene.id.clone());
        }
        let known = yaml::to_value(&found.scene).unwrap_or_default();
        let mut unknown = Vec::new();
        strangers(&found.header, &known, "", &mut unknown);
        let name = found.path.file_name().unwrap_or_default().to_string_lossy();
        out.push(Saved {
            path: format!("{SCENES}/{name}"),
            unknown,
            scene: found.scene,
        });
    }
    out.retain(|s| !twice.contains(&s.scene.id));
    out.sort_by(|a, b| {
        let (a, b) = (&a.scene, &b.scene);
        a.order
            .total_cmp(&b.order)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

/// Fields with a value in the file that are not in the scene read from it.
fn strangers(file: &yaml::Value, known: &yaml::Value, at: &str, out: &mut Vec<String>) {
    match (file, known) {
        (yaml::Value::Mapping(file), yaml::Value::Mapping(known)) => {
            for (key, value) in file {
                let name = key.as_str().unwrap_or("?");
                let at = if at.is_empty() {
                    name.to_owned()
                } else {
                    format!("{at}.{name}")
                };
                match known.get(key) {
                    Some(known) => strangers(value, known, &at, out),
                    // Fields at their default are not written out again.
                    None if value.is_null() || value.as_bool() == Some(false) => {}
                    None if value.as_sequence().is_some_and(Vec::is_empty) => {}
                    None => out.push(at),
                }
            }
        }
        (yaml::Value::Sequence(file), yaml::Value::Sequence(known)) => {
            for (value, known) in file.iter().zip(known) {
                strangers(value, known, at, out);
            }
        }
        _ => {}
    }
}

/// Which scene goes with which session, from the GM's playlists.
pub(in crate::storage) fn cues(root: &Path) -> Vec<(String, String)> {
    records::list(root, &mut Vec::new())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|record| match record.data {
            records::Data::Playlist { cues } => Some(cues),
            _ => None,
        })
        .flatten()
        .filter_map(|cue| Some((cue.session_id?.to_ascii_lowercase(), cue.scene_id)))
        .collect()
}

/// The file a scene is kept in, without its revision.
pub(in crate::storage) fn text(scene: &Scene) -> Result<String, String> {
    validate(scene)?;
    let mut header = yaml::to_value(scene).map_err(error)?;
    let fields = header.as_mapping_mut().ok_or("Invalid scene metadata.")?;
    fields.remove("notes");
    fields.remove("revision");
    document(&header, &scene.notes)
}

/// Where a new scene is kept.
pub(in crate::storage) fn path(scene: &Scene) -> String {
    let mut slug = slugify(&scene.name);
    slug.truncate(80);
    format!("{SCENES}/{slug}-{}.md", scene.id)
}

/// Changes when anything about the scene does, except its ID and place in
/// the list.
pub(in crate::storage) fn fingerprint(scene: &Scene) -> String {
    let mut value = json!(scene);
    if let Some(fields) = value.as_object_mut() {
        for key in ["id", "revision", "order"] {
            fields.remove(key);
        }
    }
    digest(value.to_string().as_bytes())
}

pub(in crate::storage) enum Unpacked {
    Scene(Box<Scene>),
    /// Made for a later scene format than this app has.
    Newer {
        id: String,
        name: String,
    },
}

fn header(data: &[u8]) -> Result<(Value, &str), String> {
    let text = std::str::from_utf8(data).map_err(|_| "It is not a text file.")?;
    let (yaml, body) = frontmatter::split(text).ok_or("Its frontmatter is missing.")?;
    if body.contains('\0') {
        return Err("It is not a text file.".into());
    }
    Ok((archive::frontmatter(yaml)?, body))
}

/// Reads a scene from a pack, with the checks every saved scene gets.
pub(in crate::storage) fn unpack(data: &[u8]) -> Result<Unpacked, String> {
    let (header, notes) = header(data)?;
    if header["version"].as_u64() > Some(LATEST_SCENE_VERSION.into()) {
        let text = |key: &str| header[key].as_str().unwrap_or_default().to_owned();
        let (id, name) = (text("id"), text("name"));
        check_id(&id)?;
        check_name(&name)?;
        return Ok(Unpacked::Newer { id, name });
    }
    let mut scene = current_scene(&yaml::to_value(header).map_err(error)?, notes)?;
    scene.revision = None;
    Ok(Unpacked::Scene(Box::new(scene)))
}

/// A screen picture's name, extension and bytes.
pub(in crate::storage) fn picture(root: &Path, id: &str) -> Result<(String, Vec<u8>), String> {
    let item = media::original(root, id)?;
    if item.record.version != 1 {
        return Err("It is not a picture.".into());
    }
    let data = bytes(&item.path, media::MAX_BYTES)?;
    Ok((item.record.name, data))
}

/// Screen pictures by ID.
pub(in crate::storage) fn pictures(root: &Path) -> HashMap<String, String> {
    files(root, RECORDS)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| {
            let item = media::original(root, path.file_stem()?.to_str()?).ok()?;
            (item.record.version == 1).then_some((item.record.id, item.record.name))
        })
        .collect()
}

pub(in crate::storage) struct Picture {
    pub id: String,
    pub name: String,
    pub extension: String,
}

impl Picture {
    /// Its record, always without an approval.
    pub fn text(&self) -> Result<String, String> {
        document(
            &json!({"version": 1, "id": self.id, "name": self.name,
                "extension": self.extension, "approvedSha256": null}),
            "",
        )
    }
}

/// One finished playback copy, as a pack describes it.
pub(in crate::storage) struct Recording {
    pub id: String,
    pub cut: String,
    pub name: String,
    pub duration_ms: u64,
    pub video: bool,
    pub audio: bool,
}

impl Recording {
    pub fn text(&self) -> Result<String, String> {
        document(
            &json!({"version": 2, "id": self.id, "cutId": self.cut, "name": self.name,
                "durationMs": self.duration_ms, "video": self.video, "audio": self.audio}),
            "",
        )
    }
}

pub(in crate::storage) enum Media {
    Picture(Picture),
    Recording(Recording),
}

impl Media {
    pub fn unpack(data: &[u8]) -> Result<Self, String> {
        let (header, _) = header(data)?;
        let text = |key: &str| header[key].as_str().unwrap_or_default().to_owned();
        let flag = |key: &str| header[key].as_bool().unwrap_or_default();
        let (id, name) = (text("id"), text("name"));
        check_id(&id)?;
        check_name(&name)?;
        match header["version"].as_u64() {
            Some(1) if matches!(&*text("extension"), "png" | "jpg") => Ok(Self::Picture(Picture {
                id,
                name,
                extension: text("extension"),
            })),
            Some(2) if flag("video") || flag("audio") => {
                let cut = text("cutId");
                check_id(&cut)?;
                Ok(Self::Recording(Recording {
                    id,
                    cut,
                    name,
                    duration_ms: header["durationMs"].as_u64().unwrap_or_default(),
                    video: flag("video"),
                    audio: flag("audio"),
                }))
            }
            _ => Err("This app can't read this kind of screen media.".into()),
        }
    }
}

/// Refuses to write through a link in place of one of the scene folders.
pub(in crate::storage) fn check_folders(root: &Path) -> Result<(), String> {
    for dir in [SCENES, RECORDS, ORIGINALS] {
        folder(root, dir, false)?;
    }
    standalone::check_folders(root)
}
