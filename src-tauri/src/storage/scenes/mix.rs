//! Authored mix defaults live in the scene. Routing and transport are
//! properties of a Show and are never saved with the campaign.
use super::*;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub clip_id: String,
    pub cut_id: String,
    pub name: String,
    pub kind: String,
    pub level: f64,
    pub pan: f64,
    pub muted: bool,
    pub manual: bool,
    pub r#loop: bool,
    pub fade_in_ms: u64,
    pub fade_out_ms: u64,
    pub delay_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_start_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_end_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlap: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_on_show: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<Video>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub rect: [f64; 4],
    pub fit: String,
    pub hidden: bool,
    pub locked: bool,
    pub rate: f64,
    pub poster_ms: u64,
    pub end: String,
    pub audio: bool,
}

impl Scene {
    pub(crate) fn video(&self) -> Option<&Video> {
        self.tracks
            .iter()
            .find_map(|t| t.video.as_ref())
            .filter(|v| !v.hidden)
    }
    pub(crate) fn has_media(&self) -> bool {
        self.tracks
            .iter()
            .any(|t| t.video.as_ref().is_none_or(|v| !v.hidden))
    }
}

pub(super) fn validate_tracks(scene: &Scene) -> Result<(), String> {
    if scene.version < 3
        && (!scene.tracks.is_empty() || scene.master.is_some() || scene.crossfade_ms.is_some())
    {
        return Err("Audio and video need scene version 3.".into());
    }
    if scene.tracks.len() > 16
        || !(0.0..=1.0).contains(&scene.master.unwrap_or(1.))
        || scene.crossfade_ms.unwrap_or(0) > 60_000
    {
        return Err(
            "Use at most 16 tracks, a master volume up to 100% and crossfades up to one minute."
                .into(),
        );
    }
    let mut ids: HashSet<_> = scene.items.iter().map(|item| &item.id).collect();
    let mut video = false;
    for t in &scene.tracks {
        check_id(&t.id)?;
        check_id(&t.clip_id)?;
        check_id(&t.cut_id)?;
        check_name(&t.name)?;
        if !ids.insert(&t.id)
            || !matches!(
                t.kind.as_str(),
                "music" | "ambience" | "dialogue" | "effect" | "video"
            )
            || !(0.0..=1.0).contains(&t.level)
            || !(-1.0..=1.0).contains(&t.pan)
            || t.delay_ms > 3_600_000
            || t.fade_in_ms > 60_000
            || t.fade_out_ms > 60_000
            || t.loop_end_ms
                .is_some_and(|end| end <= t.loop_start_ms.unwrap_or(0))
            || t.video.is_some() != (t.kind == "video")
        {
            return Err("Check track IDs, channel type, level, pan, fades and loop region.".into());
        }
        if let Some(v) = &t.video {
            let [x, y, w, h] = v.rect;
            if video
                || !matches!(v.end.as_str(), "hold" | "poster" | "blank")
                || !matches!(v.fit.as_str(), "contain" | "cover")
                || !(0.5..=2.).contains(&v.rate)
                || v.rect.iter().any(|n| !(0.0..=1.).contains(n))
                || w == 0.
                || h == 0.
                || x + w > 1. + 1e-9
                || y + h > 1. + 1e-9
            {
                return Err("Use one video inside the canvas at 0.5× to 2× speed.".into());
            }
            video = true;
        }
    }
    Ok(())
}

pub(super) fn preserve_tracks(
    header: &mut yaml::Value,
    old: &yaml::Value,
    scene: &Scene,
    previous: &Scene,
) {
    if scene.version < 3 {
        return;
    }
    for key in ["tracks", "master", "crossfadeMs"] {
        let remove = match key {
            "tracks" => scene.tracks.is_empty(),
            "master" => scene.master.is_none(),
            _ => scene.crossfade_ms.is_none(),
        };
        if remove && let Some(map) = header.as_mapping_mut() {
            map.remove(key);
        }
    }
    for (i, track) in scene.tracks.iter().enumerate() {
        let Some(j) = previous.tracks.iter().position(|t| t.id == track.id) else {
            continue;
        };
        let current = &mut header["tracks"][i];
        let prior = &old["tracks"][j];
        let omitted: Vec<_> = [
            "loopStartMs",
            "loopEndMs",
            "continueOnShow",
            "overlap",
            "video",
        ]
        .into_iter()
        .filter(|k| current.get(*k).is_none())
        .collect();
        preserve_unknown(current, prior);
        if let Some(m) = current.as_mapping_mut() {
            for key in omitted {
                m.remove(key);
            }
        }
        if track.video.is_some() {
            preserve_unknown(&mut current["video"], &prior["video"]);
        }
    }
}

#[cfg(desktop)]
pub(super) fn check_clip_references(
    root: &Path,
    clip_id: &str,
    cut_id: Option<&str>,
) -> Result<(), String> {
    for directory in [SCENES, trash::TRASH] {
        for path in files(root, directory)? {
            let Some(entry) = layout(path, None)
                .map_err(|_| "Repair unreadable scenes before removing media.")?
            else {
                continue;
            };
            if entry
                .scene
                .tracks
                .iter()
                .any(|t| t.clip_id == clip_id && cut_id.is_none_or(|id| t.cut_id == id))
            {
                return Err(format!(
                    "Used in “{}”. Remove the track from the scene before deleting this file.",
                    entry.scene.name
                ));
            }
        }
    }
    Ok(())
}
