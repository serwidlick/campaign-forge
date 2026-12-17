//! Standalone scene format validation and one-way offline conversion.
//! The caller owns the source snapshot, staging directory and publication.

pub(crate) use super::TEMPLATE_VERSION;
use super::*;
#[cfg(desktop)]
mod references;
#[cfg(desktop)]
pub(crate) use references::check_references;
#[cfg(test)]
mod tests;

pub(crate) const SCENE_VERSION: u32 = LATEST_SCENE_VERSION;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum AudioMode {
    #[default]
    Together,
    Playlist,
    RepeatPlaylist,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Scene,
    Template,
}

pub(crate) struct Document {
    pub id: String,
    /// Current inputs are already valid. Preserve their original bytes.
    pub converted: Option<Vec<u8>>,
}

impl Kind {
    fn version(self) -> u32 {
        match self {
            Self::Scene => SCENE_VERSION,
            Self::Template => TEMPLATE_VERSION,
        }
    }
}

fn parse(raw: &[u8]) -> Result<(yaml::Value, &str), String> {
    check_size(raw, MAX_DOCUMENT)?;
    let (head, body) = frontmatter::split(std::str::from_utf8(raw).map_err(error)?)
        .ok_or("Missing scene or template frontmatter.")?;
    let header = yaml::from_str(head).map_err(error)?;
    Ok((header, body))
}

/// Validate the current schema directly. Never use the converter as a reader.
pub(crate) fn read_current(kind: Kind, raw: &[u8]) -> Result<String, String> {
    let (header, body) = parse(raw)?;
    validate_current(kind, &header, body)?;
    header["id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "Missing document ID.".into())
}

fn validate_current(kind: Kind, header: &yaml::Value, body: &str) -> Result<(), String> {
    match kind {
        Kind::Template => records::validate_template(header),
        Kind::Scene => current_scene(header, body).map(|_| ()),
    }
}

/// An offline inspection must exercise all transformations, including final
/// size limits, before the caller decides whether a campaign can be staged.
pub(crate) fn inspect(kind: Kind, raw: &[u8]) -> Result<Document, String> {
    let (mut header, body) = parse(raw)?;
    let id = header["id"]
        .as_str()
        .ok_or("Missing document ID.")?
        .to_owned();
    check_id(&id)?;
    let version = header["version"]
        .as_u64()
        .ok_or("Missing or invalid document version.")?;
    let latest = u64::from(kind.version());
    if !(1..=latest).contains(&version) {
        return Err(format!("Unsupported {kind:?} version {version}."));
    }
    let updated_tracks = kind == Kind::Scene && fill_cue_levels(&mut header)?;
    if version == latest && !updated_tracks {
        validate_current(kind, &header, body)?;
        return Ok(Document {
            id,
            converted: None,
        });
    }
    match kind {
        // v13 already has explicit audio groups and repeats. Preserve the
        // entire tree, including future keys, and upgrade only the header.
        Kind::Scene if version >= 13 => {}
        Kind::Scene => {
            expand_annotations(header.get_mut("items").ok_or("Missing scene items.")?)?;
            let mode = header
                .as_mapping_mut()
                .ok_or("Missing layout.")?
                .remove("audioMode")
                .map(yaml::from_value::<Option<AudioMode>>)
                .transpose()
                .map_err(error)?
                .flatten();
            let scene = decode_scene(&header, body)?;
            validate_source(&header, &scene, mode)?;
            group_audio(&mut header, &scene, mode.unwrap_or_default())?;
        }
        Kind::Template => {
            let slots = header
                .get_mut("data")
                .and_then(|data| data.get_mut("slots"))
                .ok_or("Missing template slots.")?;
            expand_annotations(slots)?;
        }
    }
    header["version"] = kind.version().into();
    // Only change known fields on the original tree. Rebuilding from a Scene
    // would lose private recipe metadata, unknown keys and Markdown notes.
    let converted = document(&header, body)?.into_bytes();
    read_current(kind, &converted)?;
    Ok(Document {
        id,
        converted: Some(converted),
    })
}

// Music was lowered by default when this setting was omitted, including
// in early v13 drafts. Preserve any explicit choice, even for video sound.
fn fill_cue_levels(header: &mut yaml::Value) -> Result<bool, String> {
    let Some(tracks) = header.get_mut("tracks") else {
        return Ok(false);
    };
    let mut changed = false;
    for track in tracks.as_sequence_mut().ok_or("Invalid scene tracks.")? {
        if !track.is_mapping() {
            return Err("Invalid scene track.".into());
        }
        if track.get("lowerDuringCues").is_none() {
            track["lowerDuringCues"] = (track["kind"].as_str() == Some("music")).into();
            changed = true;
        }
    }
    Ok(changed)
}

/// Only the offline tool interprets which features were valid in older
/// versions. Check fields that conversion will replace, then pass the
/// transformed document through the complete shipping validator.
fn validate_source(
    header: &yaml::Value,
    scene: &Scene,
    mode: Option<AudioMode>,
) -> Result<(), String> {
    if scene.version == 1
        && scene.items.iter().any(|item| {
            matches!(item.kind.as_str(), "initiative" | "battle")
                || item.frame_locked
                || item.style.is_some()
        })
    {
        return Err("This layout needs scene version 2.".into());
    }
    if scene.version < 3
        && (!scene.tracks.is_empty()
            || mode.is_some()
            || scene.master.is_some()
            || scene.crossfade_ms.is_some())
    {
        return Err("Audio and video need scene version 3.".into());
    }
    if !scene.audio_groups.is_empty() && (scene.version < 4 || mode.is_some()) {
        return Err("Audio groups need scene version 4 and replace scene-wide playback.".into());
    }
    if scene.tracks.len() > 16 || scene.audio_groups.len() > 16 {
        return Err("Use at most 16 tracks and 16 audio groups.".into());
    }
    for (index, track) in scene.tracks.iter().enumerate() {
        if !header["tracks"][index].is_mapping()
            || header["tracks"][index].get("repeatUntilStopped").is_some()
        {
            return Err("Unexpected track format before scene version 13.".into());
        }
        if scene.audio_groups.is_empty()
            && (track.group_id.is_some()
                || track.cue_event.is_some()
                || track.loop_gap_ms.is_some())
        {
            return Err("Unexpected group settings on an ungrouped track.".into());
        }
    }
    if (!scene.visual_cue_groups.is_empty() && scene.version < 12)
        || scene
            .visual_cues
            .iter()
            .any(|cue| !source_supports_cue(scene.version, cue))
    {
        return Err("Visual cues do not match the saved scene version.".into());
    }
    Ok(())
}

// Only the offline converter needs to know which cues existed in v1–12.
// New presets never change the accepted contents of historical documents.
fn source_supports_cue(version: u32, cue: &VisualCue) -> bool {
    let first = match cue.kind.as_str() {
        "focus" | "title" | "edge" => 5,
        "highlight" | "image" | "portrait" | "rain" | "mist" => 6,
        "thunder" => 7,
        "waves" => 8,
        "atmosphere" => {
            return cue.recipe.as_ref().is_some_and(|recipe| {
                (1..=3).contains(&recipe.version) && version >= 8 + u32::from(recipe.version)
            });
        }
        _ => return false,
    };
    version >= first && (version >= 7 || (cue.strength.is_none() && cue.flash.is_none()))
}

fn expand_annotations(items: &mut yaml::Value) -> Result<(), String> {
    for item in items
        .as_sequence_mut()
        .ok_or("Missing scene items or template slots.")?
    {
        // A missing field has always meant private. Reject partial objects,
        // explicit nulls and non-booleans before creating a current file.
        if !item.is_mapping() {
            return Err("Invalid item or template slot.".into());
        }
        let all = match item.get("annotations") {
            Some(v) if v.is_mapping() => continue,
            Some(v) => v.as_bool().ok_or("Invalid map visibility.")?,
            None => false,
        };
        item["annotations"] = yaml::to_value(MapAnnotations::all(all)).map_err(error)?;
    }
    Ok(())
}

/// Derive a UUIDv8 in a scene-local namespace. The counter handles an
/// existing ID equal to a generated one without renumbering any input.
fn group_id(scene: &Scene, role: &str, used: &mut HashSet<String>) -> String {
    let mut counter = 0_u32;
    loop {
        let hash = Sha256::new()
            .chain_update(b"campaign-forge/scene-v13/")
            .chain_update(&scene.id)
            .chain_update(role)
            .chain_update(counter.to_be_bytes())
            .finalize();
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&hash[..16]);
        bytes[6] = (bytes[6] & 0x0f) | 0x80;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        let id = Uuid::from_bytes(bytes).to_string();
        if used.insert(id.clone()) {
            return id;
        }
        counter += 1;
    }
}

fn group_audio(header: &mut yaml::Value, scene: &Scene, mode: AudioMode) -> Result<(), String> {
    if !scene.audio_groups.is_empty() || scene.tracks.is_empty() {
        // A saved loop on an existing Cues or Playlist member is dormant.
        return Ok(());
    }
    let mut used: HashSet<_> = std::iter::once(&scene.id)
        .chain(scene.items.iter().map(|item| &item.id))
        .chain(scene.tracks.iter().map(|track| &track.id))
        .chain(scene.visual_cues.iter().map(|cue| &cue.id))
        .chain(scene.visual_cue_groups.iter().map(|group| &group.id))
        .cloned()
        .collect();
    let mut groups = vec![];
    for (manual, name, playback) in [
        (
            false,
            "Soundtrack",
            if mode == AudioMode::Together {
                GroupMode::Together
            } else {
                GroupMode::Playlist
            },
        ),
        (true, "Cues", GroupMode::Cues),
    ] {
        let mut members = scene
            .tracks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.video.is_none() && (t.manual || t.kind == "effect") == manual)
            .peekable();
        if members.peek().is_none() {
            continue;
        }
        let group = AudioGroup {
            id: group_id(scene, name, &mut used),
            name: name.into(),
            mode: playback,
            level: 1.,
            repeat: !manual && mode == AudioMode::RepeatPlaylist,
            shuffle: false,
            continue_on_show: false,
            duck_music: false,
        };
        for (index, track) in members {
            let row = &mut header["tracks"][index];
            row["groupId"] = group.id.clone().into();
            // Overlap uses a disposable voice that always plays once.
            if manual && track.r#loop && track.overlap != Some(true) {
                row["repeatUntilStopped"] = true.into();
            }
        }
        groups.push(group);
    }
    if !groups.is_empty() {
        header["audioGroups"] = yaml::to_value(groups).map_err(error)?;
    }
    Ok(())
}
