//! Validate the current, private staged copy before publishing it. The
//! resulting warnings are for the GM's recovery inventory only. Existence
//! never implies approval, visibility or permission to play anything.
use super::*;
use crate::storage::{ElementMeta, StorageError, elements};

#[derive(Default)]
struct Sources {
    pages: HashMap<String, ElementMeta>,
    pictures: HashSet<String>,
    cuts: HashMap<String, HashSet<String>>,
    digests: HashMap<String, Option<String>>,
}

impl Sources {
    fn read(root: &Path) -> Result<Self, String> {
        let mut sources = Self::default();
        let mut ids = HashSet::new();
        elements::visit(root, |_, page| {
            if !ids.insert(page.meta.id.to_ascii_lowercase()) {
                return Err(StorageError::InvalidInput(format!(
                    "Duplicate element ID at {}.",
                    page.meta.path
                )));
            }
            sources.pages.insert(page.meta.id.clone(), page.meta);
            Ok(())
        })
        .map_err(error)?;
        // Only the digest checks on this local state are used. Opening the
        // campaign here would also run normal write-side recovery jobs.
        let state = AppState::default();
        let mut add = |clip: clips::Clip| -> Result<(), String> {
            let cuts = clip.available_cuts()?.map(str::to_owned).collect();
            if sources.cuts.insert(clip.id.clone(), cuts).is_some() {
                return Err(format!("Duplicate clip ID {}.", clip.id));
            }
            Ok(())
        };
        for sound in clips::built_in_sounds() {
            add(sound)?;
        }
        for path in files(root, RECORDS)? {
            let id = path
                .file_stem()
                .and_then(|v| v.to_str())
                .ok_or("Invalid media filename.")?;
            let item = media::original(root, id).map_err(|e| format!("{RECORDS}/{id}.md: {e}"))?;
            if item.clip.is_some() {
                add(clips::summary(&state, &item).map_err(|e| format!("{RECORDS}/{id}.md: {e}"))?)?;
            } else if real_path(&item.path, false)? {
                sources.pictures.insert(id.to_owned());
            }
        }
        Ok(sources)
    }

    fn asset(&mut self, root: &Path, id: &str, field: &str) -> Option<&str> {
        let page = self.pages.get(id)?;
        if field == "image" && page.kind != "map" {
            return None;
        }
        let path = page.extra.get(field)?.as_str()?;
        self.digests
            .entry(path.to_owned())
            .or_insert_with(|| media::source_digest(root, path).ok().flatten())
            .as_deref()
    }

    fn has_source(&mut self, root: &Path, kind: &str, id: &str) -> bool {
        match kind {
            "image" => self.pictures.contains(id),
            "map" | "highlight" => self.asset(root, id, "image").is_some(),
            "portrait" => self.asset(root, id, "portrait").is_some(),
            "initiative" => self
                .pages
                .get(id)
                .is_some_and(|page| page.kind == "encounter"),
            "battle" => {
                let map = self
                    .pages
                    .get(id)
                    .filter(|page| page.kind == "encounter")
                    .and_then(|page| page.extra.get("battle")?["map"].as_str())
                    .map(str::to_owned);
                map.is_some_and(|map| self.asset(root, &map, "image").is_some())
            }
            _ => self.pages.contains_key(id),
        }
    }

    fn check_scene(
        &mut self,
        root: &Path,
        scene: &Scene,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        for item in &scene.items {
            if let Some(id) = item.source_id.as_deref().filter(|id| !id.is_empty())
                && !self.has_source(root, &item.kind, id)
            {
                warnings.push(format!(
                    "Scene {}, layer {}: missing {} source {id}.",
                    scene.id, item.id, item.kind
                ));
            }
        }
        for track in &scene.tracks {
            if !self
                .cuts
                .get(&track.clip_id)
                .is_some_and(|cuts| cuts.contains(&track.cut_id))
            {
                warnings.push(format!(
                    "Scene {}, track {}: unavailable clip {}/{}.",
                    scene.id, track.id, track.clip_id, track.cut_id
                ));
            }
        }
        for cue in &scene.visual_cues {
            if let Some(id) = &cue.track_id
                && !scene.tracks.iter().any(|track| {
                    track.id == *id
                        && track.delay_ms == 0
                        && track.cue_event.is_none()
                        && !track.repeat_until_stopped
                        && scene.audio_groups.iter().any(|g| {
                            track.group_id.as_ref() == Some(&g.id) && g.mode == GroupMode::Cues
                        })
                })
            {
                warnings.push(format!(
                    "Scene {}, cue {}: unavailable linked sound {id}.",
                    scene.id, cue.id
                ));
            }
            let Some(id) = &cue.source_id else { continue };
            let kind = if cue.has_artwork() {
                "image"
            } else {
                &cue.kind
            };
            if !self.has_source(root, kind, id) {
                warnings.push(format!(
                    "Scene {}, cue {}: missing {kind} source {id}.",
                    scene.id, cue.id
                ));
            } else if let (Some(layer), Some(feature)) = (&cue.layer_id, &cue.feature_id) {
                let matched = scene.items.iter().any(|item| {
                    item.kind == "map" && item.id == *layer && item.source_id.as_ref() == Some(id)
                });
                if !matched
                    || !unique_member(&self.pages[id], &["pins", "routes", "territories"], feature)?
                {
                    warnings.push(format!(
                        "Scene {}, cue {}: missing map detail {id}/{layer}/{feature}.",
                        scene.id, cue.id
                    ));
                }
            }
        }
        Ok(())
    }
}

/// Beats and map marks have IDs local to the owning page. Missing IDs
/// stay unresolved and duplicate matches must never choose a winner.
fn unique_member(page: &ElementMeta, keys: &[&str], id: &str) -> Result<bool, String> {
    let mut matches = keys
        .iter()
        .filter_map(|key| page.extra.get(*key)?.as_array())
        .flatten()
        .filter(|item| item["id"].as_str() == Some(id));
    let found = matches.next().is_some();
    if matches.next().is_some() {
        return Err(format!("Duplicate reference ID {id} in {}.", page.path));
    }
    Ok(found)
}

pub(crate) fn check_references(root: &Path) -> Result<Vec<String>, String> {
    let mut sources = Sources::read(root)?;
    let mut warnings = vec![];
    effects::check_references(root, &sources.pictures, &mut warnings)?;
    let mut active = HashSet::new();
    let mut seen = HashSet::new();
    for dir in [SCENES, trash::TRASH] {
        for path in files(root, dir)? {
            let scene = layout(path.clone(), None)
                .map_err(|e| format!("{}: {e}", path.display()))?
                .ok_or("Missing scene.")?
                .scene;
            if !seen.insert(scene.id.clone()) {
                return Err(format!("Duplicate scene ID at {}.", path.display()));
            }
            sources.check_scene(root, &scene, &mut warnings)?;
            if dir == SCENES {
                active.insert(scene.id);
            }
        }
    }
    let mut errors = vec![];
    let records = records::list(root, &mut errors)?;
    if let Some(error) = errors.first() {
        return Err(format!("Scene records: {error}"));
    }
    let mut favourites = false;
    for record in records {
        let id = record.id;
        match record.data {
            records::Data::Template { .. } => {}
            records::Data::Playlist { cues } => {
                for cue in cues {
                    let entry = format!("Playlist {id}, entry {}", cue.id);
                    if !active.contains(&cue.scene_id) {
                        warnings.push(format!("{entry}: unavailable scene {}.", cue.scene_id));
                    }
                    let Some(session) = cue.session_id else {
                        continue;
                    };
                    let Some(page) = sources
                        .pages
                        .get(&session)
                        .filter(|page| page.kind == "session")
                    else {
                        warnings.push(format!("{entry}: missing session {session}."));
                        continue;
                    };
                    if let Some(beat) = cue.beat_id
                        && !unique_member(page, &["beats"], &beat)?
                    {
                        warnings.push(format!("{entry}: missing beat {session}/{beat}."));
                    }
                }
            }
            records::Data::Collection {
                favourites: stars,
                scenes,
            } => {
                if stars && favourites {
                    return Err("Multiple scene favourites collections.".into());
                }
                favourites |= stars;
                for scene in scenes {
                    if !active.contains(&scene) {
                        warnings.push(format!("Collection {id}: unavailable scene {scene}."));
                    }
                }
            }
            records::Data::Bookmark {
                map_id,
                image_digest,
                ..
            } => {
                if sources.asset(root, &map_id, "image") != Some(image_digest.as_str()) {
                    warnings.push(format!("Bookmark {id}: missing or changed map {map_id}."));
                }
            }
        }
    }
    warnings.sort();
    Ok(warnings)
}
