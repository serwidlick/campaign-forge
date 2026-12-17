//! Authored mix defaults live in the scene. Routing and transport are
//! properties of a Show and are never saved with the campaign.
use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GroupMode {
    Playlist,
    Together,
    Cues,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CueEvent {
    Show,
    Turn,
}

fn unity() -> f64 {
    1.
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioGroup {
    pub id: String,
    pub name: String,
    pub mode: GroupMode,
    #[serde(default = "unity")]
    pub level: f64,
    #[serde(default)]
    pub repeat: bool,
    #[serde(default)]
    pub shuffle: bool,
    #[serde(default)]
    pub continue_on_show: bool,
    #[serde(default)]
    pub duck_music: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_gap_ms: Option<[u64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cue_event: Option<CueEvent>,
    pub clip_id: String,
    pub cut_id: String,
    pub name: String,
    pub kind: String,
    pub level: f64,
    pub pan: f64,
    pub muted: bool,
    pub manual: bool,
    pub r#loop: bool,
    /// Manual repeats are independent of a Together track's saved loop switch.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub repeat_until_stopped: bool,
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
    pub lower_during_cues: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<Video>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub rect: [f64; 4],
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub frame_locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop: Option<VideoCrop>,
    pub fit: String,
    pub hidden: bool,
    pub locked: bool,
    pub rate: f64,
    pub poster_ms: u64,
    pub end: String,
    pub audio: bool,
}

/// The anchor chooses a fraction of the excess picture along each axis.
/// Unlike a source coordinate it remains usable right up to both edges.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct VideoCrop {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

pub(super) fn valid_video_frame([x, y, w, h]: [f64; 4], fit: &str, border: Option<&str>) -> bool {
    matches!(fit, "contain" | "cover")
        && matches!(border, None | Some("none" | "white" | "gold"))
        && [x, y, w, h].iter().all(|n| (0.0..=1.0).contains(n))
        && w > 0.
        && h > 0.
        && x + w <= 1. + 1e-9
        && y + h <= 1. + 1e-9
}

impl Scene {
    /// Back to front, in the same order as the receiver's playback manifest.
    pub(crate) fn visible_videos(&self) -> impl Iterator<Item = (&Track, &Video)> {
        self.tracks
            .iter()
            .filter_map(|track| track.video.as_ref().map(|video| (track, video)))
            .filter(|(_, video)| !video.hidden)
    }

    pub(crate) fn has_media(&self) -> bool {
        self.tracks
            .iter()
            .any(|t| t.video.as_ref().is_none_or(|v| !v.hidden))
    }
}

pub(super) fn validate_tracks(scene: &Scene) -> Result<(), String> {
    if scene.tracks.len() > 16
        || !(0.0..=1.0).contains(&scene.master.unwrap_or(1.))
        || scene.crossfade_ms.unwrap_or(0) > 60_000
    {
        return Err(
            "Use at most 16 tracks, a master volume up to 100% and crossfades up to one minute."
                .into(),
        );
    }
    let groups = &scene.audio_groups;
    if groups.len() > 16 {
        return Err("Use at most 16 audio groups.".into());
    }
    let mut ids: HashSet<_> = scene.items.iter().map(|item| &item.id).collect();
    for group in groups {
        check_id(&group.id)?;
        check_name(&group.name)?;
        if !ids.insert(&group.id) || !(0.0..=1.0).contains(&group.level) {
            return Err("Use unique audio group IDs and levels between 0 and 100%.".into());
        }
    }
    for t in &scene.tracks {
        if t.repeat_until_stopped
            && (t.cue_event.is_some()
                || t.overlap == Some(true)
                || !groups
                    .iter()
                    .any(|g| t.group_id.as_ref() == Some(&g.id) && g.mode == GroupMode::Cues))
        {
            return Err("Repeat until stopped needs a manual Cues track without overlap.".into());
        }
        if (t.cue_event.is_some() || t.loop_gap_ms.is_some()) && t.group_id.is_none() {
            return Err("Automatic cues and loop pauses require an audio group.".into());
        }
        if let Some([min, max]) = t.loop_gap_ms
            && (min < 1000
                || min > max
                || max > 3_600_000
                || t.video.is_some()
                || t.loop_start_ms.unwrap_or(0) != 0
                || t.loop_end_ms.is_some())
        {
            return Err("Set whole-clip loop pauses between one second and one hour.".into());
        }
        match &t.group_id {
            Some(id) if t.video.is_none() && groups.iter().any(|g| &g.id == id) => {}
            None if t.video.is_some() => {}
            _ => return Err(
                "Assign every audio track to one group. Keep video sound linked to its picture."
                    .into(),
            ),
        }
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
            if let Some(crop) = v.crop
                && (v.fit != "cover"
                    || !(1.0..=8.0).contains(&crop.zoom)
                    || !(0.0..=1.0).contains(&crop.x)
                    || !(0.0..=1.0).contains(&crop.y))
            {
                return Err("Use Fill and a crop within the video from 1× to 8×.".into());
            }
            if !matches!(v.end.as_str(), "hold" | "poster" | "blank")
                || !valid_video_frame(v.rect, &v.fit, v.border.as_deref())
                || !(0.5..=2.).contains(&v.rate)
            {
                return Err("Keep each video inside the canvas at 0.5× to 2× speed.".into());
            }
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
    for (key, remove) in [
        ("tracks", scene.tracks.is_empty()),
        ("audioGroups", scene.audio_groups.is_empty()),
        ("master", scene.master.is_none()),
        ("crossfadeMs", scene.crossfade_ms.is_none()),
    ] {
        if remove && let Some(map) = header.as_mapping_mut() {
            map.remove(key);
        }
    }
    for (i, group) in scene.audio_groups.iter().enumerate() {
        if let Some(j) = previous.audio_groups.iter().position(|g| g.id == group.id) {
            preserve_unknown(&mut header["audioGroups"][i], &old["audioGroups"][j]);
        }
    }
    for (i, track) in scene.tracks.iter().enumerate() {
        let Some(j) = previous.tracks.iter().position(|t| t.id == track.id) else {
            continue;
        };
        let current = &mut header["tracks"][i];
        let prior = &old["tracks"][j];
        preserve_unknown_except(
            current,
            prior,
            &[
                "groupId",
                "cueEvent",
                "loopGapMs",
                "repeatUntilStopped",
                "loopStartMs",
                "loopEndMs",
                "continueOnShow",
                "overlap",
                "video",
            ],
        );
        if track.video.is_some() {
            preserve_unknown_except(
                &mut current["video"],
                &prior["video"],
                &["crop", "frameLocked", "border"],
            );
            if current["video"]["crop"].is_mapping() {
                preserve_unknown(&mut current["video"]["crop"], &prior["video"]["crop"]);
            }
        }
    }
}
