//! Versioned GM-only companions. Layouts are still the only Markdown files
//! directly under scenes/. Record IDs and entry IDs survive file renames.
use super::*;

const DIRS: [&str; 4] = [
    "scenes/templates",
    "scenes/playlists",
    "scenes/collections",
    "scenes/bookmarks",
];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    #[serde(default)]
    pub(super) id: String,
    name: String,
    version: u32,
    #[serde(default)]
    archived: bool,
    pub(super) data: Data,
    revision: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Data {
    Template {
        canvas: [u32; 2],
        slots: Vec<Slot>,
    },
    Playlist {
        cues: Vec<Cue>,
    },
    Collection {
        favourites: bool,
        scenes: Vec<String>,
    },
    Bookmark {
        map_id: String,
        image_digest: String,
        view: View,
    },
}

// Deliberately no content, camera, source link, lock, approval or target.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Slot {
    id: String,
    kind: String,
    rect: [f64; 4],
    fit: String,
    transparent: bool,
    annotations: MapAnnotations,
    style: Option<FrameStyle>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    compact: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Cue {
    pub(super) id: String,
    pub(super) scene_id: String,
    pub(super) session_id: Option<String>,
    pub(super) beat_id: Option<String>,
    note: String,
}

impl Record {
    fn directory(&self) -> &'static str {
        match self.data {
            Data::Template { .. } => DIRS[0],
            Data::Playlist { .. } => DIRS[1],
            Data::Collection { .. } => DIRS[2],
            Data::Bookmark { .. } => DIRS[3],
        }
    }

    fn validate(&self) -> Result<(), String> {
        let expected = if matches!(self.data, Data::Template { .. }) {
            TEMPLATE_VERSION
        } else {
            1
        };
        check_id(&self.id)?;
        check_name(&self.name)?;
        if self.version != expected {
            return Err("Unsupported scene record version.".into());
        }
        let mut ids = HashSet::new();
        match &self.data {
            Data::Template { canvas, slots } => {
                // Video slots occupy track positions, separate from the 16
                // foreground layers. They carry no cut ID or playback state.
                let mut videos = 0;
                for slot in slots {
                    if !ids.insert(&slot.id) {
                        return Err("Two slots have the same ID.".into());
                    }
                    if slot.kind == "video" {
                        videos += 1;
                        check_id(&slot.id)?;
                        if videos > 16
                            || slot.compact
                            || slot.transparent
                            || slot.annotations.any()
                            || slot
                                .style
                                .as_ref()
                                .is_some_and(|s| s.align != "center" || s.placement != "middle")
                            || !mix::valid_video_frame(
                                slot.rect,
                                &slot.fit,
                                slot.style.as_ref().map(|style| style.border.as_str()),
                            )
                        {
                            return Err("Use up to 16 video frames inside the canvas.".into());
                        }
                    }
                }
                let items = slots
                    .iter()
                    .filter(|slot| slot.kind != "video")
                    .map(|slot| SceneItem {
                        id: slot.id.clone(),
                        kind: slot.kind.clone(),
                        rect: slot.rect,
                        fit: slot.fit.clone(),
                        transparent: slot.transparent,
                        annotations: slot.annotations,
                        style: slot.style.clone(),
                        hidden: false,
                        locked: false,
                        frame_locked: false,
                        compact: slot.compact,
                        progress: None,
                        dice: None,
                        duration_seconds: None,
                        countdown_number: None,
                        source_id: None,
                        text: None,
                        view: None,
                    })
                    .collect();
                validate_layout(&Scene {
                    still: false,
                    id: String::new(),
                    name: self.name.clone(),
                    version: LATEST_SCENE_VERSION,
                    order: 0.,
                    canvas: *canvas,
                    tracks: vec![],
                    visual_cues: vec![],
                    visual_cue_groups: vec![],
                    audio_groups: vec![],
                    master: None,
                    crossfade_ms: None,
                    items,
                    notes: String::new(),
                    revision: None,
                })?;
            }
            Data::Playlist { cues } => {
                if cues.len() > 500 {
                    return Err("Use up to 500 cues per playlist.".into());
                }
                for cue in cues {
                    check_id(&cue.id)?;
                    check_id(&cue.scene_id)?;
                    if !ids.insert(&cue.id) || cue.note.chars().count() > 2048 {
                        return Err(
                            "Use distinct cue IDs and at most 2,048 characters per note.".into(),
                        );
                    }
                    if let Some(id) = &cue.session_id {
                        check_link(id)?;
                    }
                    if let Some(id) = &cue.beat_id {
                        if cue.session_id.is_none() {
                            return Err("Choose a session before linking a beat.".into());
                        }
                        check_link(id)?;
                    }
                }
            }
            Data::Collection { scenes, .. } => {
                for id in scenes {
                    check_id(id)?;
                    if !ids.insert(id) {
                        return Err("A scene can only appear once per collection.".into());
                    }
                }
            }
            Data::Bookmark {
                map_id,
                image_digest,
                view,
            } => {
                check_link(map_id)?;
                if image_digest.len() != 64
                    || !image_digest.bytes().all(|b| b.is_ascii_hexdigit())
                    || !(1.0..=8.0).contains(&view.zoom)
                    || !view.center.iter().all(|n| (0.0..=1.0).contains(n))
                {
                    return Err("Invalid camera bookmark or map revision.".into());
                }
            }
        }
        Ok(())
    }
}

#[cfg(any(desktop, test))]
pub(super) fn validate_template(header: &yaml::Value) -> Result<(), String> {
    let record: Record = yaml::from_value(header.clone()).map_err(error)?;
    if !matches!(record.data, Data::Template { .. }) {
        return Err("Expected a scene template.".into());
    }
    record.validate()
}

fn check_link(id: &str) -> Result<(), String> {
    if id.trim().is_empty() || id.len() > 256 || id.contains(['/', '\\', '\0']) {
        Err("Link by a stable campaign ID.".into())
    } else {
        Ok(())
    }
}

struct Stored {
    record: Record,
    path: PathBuf,
    header: yaml::Value,
    body: String,
}

fn read(path: PathBuf, dir: &str) -> Result<Stored, String> {
    let data = bytes(&path, MAX_DOCUMENT)?;
    let (head, body) = frontmatter::split(std::str::from_utf8(&data).map_err(error)?)
        .ok_or("Missing record metadata.")?;
    let header: yaml::Value = yaml::from_str(head).map_err(error)?;
    let mut record: Record = yaml::from_value(header.clone()).map_err(error)?;
    record.validate()?;
    if dir != record.directory() {
        return Err("The record is in the wrong scene folder.".into());
    }
    record.revision = Some(digest(&data));
    Ok(Stored {
        record,
        path,
        header,
        body: body.to_owned(),
    })
}

pub(super) fn list(root: &Path, warnings: &mut Vec<String>) -> Result<Vec<Record>, String> {
    let mut records = vec![];
    let mut ids = HashSet::new();
    for dir in DIRS {
        for path in files(root, dir)? {
            match read(path.clone(), dir) {
                Ok(stored) if ids.insert(stored.record.id.clone()) => records.push(stored.record),
                Ok(_) => {
                    return Err(format!(
                        "Resolve the duplicate scene record ID at {dir}/{}.",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    ));
                }
                Err(e) => warnings.push(format!(
                    "{dir}/{}: {e}",
                    path.file_name().unwrap_or_default().to_string_lossy()
                )),
            }
        }
    }
    records.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok(records)
}

fn merge_unknown(header: &mut yaml::Value, old: &yaml::Value) {
    preserve_unknown(header, old);
    preserve_unknown(&mut header["data"], &old["data"]);
    for key in ["cues", "slots"] {
        if let (Some(items), Some(previous)) = (
            header["data"]
                .get_mut(key)
                .and_then(yaml::Value::as_sequence_mut),
            old["data"][key].as_sequence(),
        ) {
            for item in items {
                if let Some(prior) = previous.iter().find(|other| other["id"] == item["id"]) {
                    if key == "slots" {
                        preserve_unknown_except(item, prior, &["compact"]);
                    } else {
                        preserve_unknown(item, prior);
                    }
                    preserve_unknown(&mut item["style"], &prior["style"]);
                }
            }
        }
    }
    if let Some(view) = header["data"].get_mut("view") {
        preserve_unknown(view, &old["data"]["view"]);
    }
}

pub(super) fn save(root: &Path, mut record: Record) -> Result<Value, String> {
    let dir = record.directory();
    let new = record.id.is_empty();
    if new {
        if record.revision.is_some() {
            return Err(CONFLICT.into());
        }
        record.id = Uuid::new_v4().to_string();
    }
    record.validate()?;
    let mut original = None;
    for path in files(root, dir)? {
        // Refuse an ambiguous write even if one of the candidate records
        // uses a future schema. Reading never rewrites an unsupported file.
        let raw = bytes(&path, MAX_DOCUMENT)?;
        let Some((head, _)) = frontmatter::split(std::str::from_utf8(&raw).map_err(error)?) else {
            continue;
        };
        let header: yaml::Value = yaml::from_str(head).map_err(error)?;
        if header["id"].as_str() == Some(record.id.as_str()) {
            if original.is_some() || new {
                return Err(CONFLICT.into());
            }
            original = Some(read(path, dir)?);
        } else if matches!(
            &record.data,
            Data::Collection {
                favourites: true,
                ..
            }
        ) && header["data"]["favourites"].as_bool() == Some(true)
        {
            return Err("Refresh the scene library before changing favourites.".into());
        }
    }
    if !new
        && (original.is_none()
            || original.as_ref().and_then(|s| s.record.revision.as_ref())
                != record.revision.as_ref())
    {
        return Err(CONFLICT.into());
    }
    let mut header = yaml::to_value(&record).map_err(error)?;
    let (path, body) = if let Some(old) = original {
        merge_unknown(&mut header, &old.header);
        (old.path, old.body)
    } else {
        (
            folder(root, dir, true)?.join(format!("{}.md", record.id)),
            String::new(),
        )
    };
    header
        .as_mapping_mut()
        .ok_or("Invalid scene record.")?
        .remove("revision");
    let text = document(&header, &body)?;
    write(&path, text.as_bytes(), record.revision.as_deref())?;
    record.revision = Some(digest(text.as_bytes()));
    serde_json::to_value(record).map_err(error)
}

// Old sessions can have beats with no ID. Preserve every private field
// verbatim and assign IDs only in response to the GM's explicit action.
// Existing duplicate IDs cannot be safely guessed or relinked.
pub(crate) fn save_beat_ids(
    state: &AppState,
    campaign: &crate::storage::CampaignMeta,
    id: &str,
    revision: &str,
) -> Result<crate::storage::Element, String> {
    use crate::storage::elements;
    let mut guard = state.lock().map_err(error)?;
    let open = guard.as_mut().ok_or(CONFLICT)?;
    if open.meta.id != campaign.id || open.meta.path != campaign.path {
        return Err(CONFLICT.into());
    }
    let path = open.index.get(id).ok_or(CONFLICT)?.clone();
    let page = elements::read(&open.root, &path).map_err(error)?;
    if page.meta.id != id || page.meta.kind != "session" || page.version != revision {
        return Err("The session changed. Reopen the latest copy before linking a beat.".into());
    }
    let mut fields = page.meta.extra.clone();
    let beats = fields
        .get_mut("beats")
        .and_then(Value::as_array_mut)
        .ok_or("The session has no beats.")?;
    let mut used: HashSet<String> = beats
        .iter()
        .filter_map(|b| b["id"].as_str().map(str::to_owned))
        .collect();
    let mut changed = false;
    for beat in beats {
        let Some(data) = beat.as_object_mut() else {
            continue;
        };
        match data.get("id") {
            Some(Value::String(s)) if s.trim().is_empty() => {}
            None | Some(Value::Null) => {}
            _ => continue,
        }
        let id = loop {
            let candidate = Uuid::new_v4().simple().to_string()[..8].to_owned();
            if used.insert(candidate.clone()) {
                break candidate;
            }
        };
        data.insert("id".to_owned(), Value::String(id));
        changed = true;
    }
    if !changed {
        return Ok(page);
    }
    elements::check_unique(&open.root, id, Some(&path)).map_err(error)?;
    let saved = open.write_fields(path, &page, fields).map_err(error)?;
    drop(guard);
    state.bump_with(DiskChanges::element(id, &saved.version));
    Ok(saved)
}
