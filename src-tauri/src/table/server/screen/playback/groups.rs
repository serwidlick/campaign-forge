//! Track kind describes the recording. In a grouped mix the playback mode
//! comes from its group. Keep the saved settings intact when applying it.
use super::*;

fn legacy_slot(scene: &Scene, track: &Track) -> bool {
    scene.audio_mode.unwrap_or_default() != AudioMode::Together
        && !track.manual
        && matches!(track.kind.as_str(), "music" | "ambience" | "dialogue")
}

pub(super) fn effective_track(scene: &Scene, original: &Track) -> Track {
    let mut track = original.clone();
    let mode = scene
        .audio_groups
        .iter()
        .find(|g| track.group_id.as_ref() == Some(&g.id))
        .map(|g| g.mode);
    if let Some(mode) = mode {
        track.manual = mode == GroupMode::Cues;
    } else if track.kind == "effect" {
        track.manual = true;
    }
    // Disable the entire loop range before checking playback bounds. Those
    // settings belong to Together and are restored when switching back.
    if mode.map_or_else(
        || legacy_slot(scene, &track),
        |mode| mode != GroupMode::Together,
    ) {
        track.r#loop = false;
        track.loop_start_ms = None;
        track.loop_end_ms = None;
        track.continue_on_show = None;
    }
    track
}

pub(super) fn schedule(scene: &Scene, voices: &mut [Voice]) {
    if scene.audio_groups.is_empty() {
        let repeat = scene.audio_mode == Some(AudioMode::RepeatPlaylist);
        queue(
            voices.iter_mut().filter(|v| legacy_slot(scene, &v.track)),
            repeat,
            false,
        );
    }
    for group in &scene.audio_groups {
        if group.mode == GroupMode::Playlist {
            let entries = voices
                .iter_mut()
                .filter(|v| v.track.group_id.as_ref() == Some(&group.id));
            queue(entries, group.repeat, group.shuffle);
        }
    }
}

fn queue<'a>(entries: impl Iterator<Item = &'a mut Voice>, repeat: bool, shuffle: bool) {
    let mut slots: Vec<_> = entries.collect();
    let Some(first) = slots.first() else { return };
    // Include the complete order before routing. The same recording may
    // occupy several slots and a speaker can receive only a subset.
    let mut signature = (!shuffle && first.track.group_id.is_some()).then(Sha256::new);
    // Randomise time slots only, once per Show, so every screen agrees.
    // The reviewed streams, their order in the proof and video stacking
    // remain unchanged. Live controls can sort by playlistStartMs.
    if shuffle {
        slots.sort_by_cached_key(|_| Uuid::new_v4());
    }
    let mut duration_ms = 0;
    for voice in &mut slots {
        if let Some(hash) = &mut signature {
            hash.update(voice.stream.revision.as_bytes());
            hash.update(voice.stream.duration_ms.to_le_bytes());
            hash.update(voice.track.delay_ms.to_le_bytes());
        }
        voice.track.delay_ms += duration_ms;
        duration_ms = voice.track.delay_ms + voice.stream.duration_ms;
    }
    let playlist = Playlist {
        duration_ms,
        repeat,
        signature: signature.map(|hash| hash.finalize().into()),
    };
    for voice in slots {
        voice.playlist = Some(playlist);
    }
}

// Group clocks use scene elapsed time, not wall time. A whole-scene pause
// freezes every group without moving independently paused groups on resume.
#[derive(Clone, Copy, Default)]
pub(super) struct GroupClock {
    from: u64,
    position: u64,
    pub paused: bool,
    // On a delayed speaker an explicit jump must never reach back into
    // skipped audio. Keep the boundary through transport pauses.
    pub seek_floor_ms: u64,
}

impl GroupClock {
    pub fn continued(position: u64, seek_floor_ms: u64) -> Self {
        Self {
            position,
            seek_floor_ms,
            ..Default::default()
        }
    }

    pub fn elapsed(&self, scene_ms: u64) -> u64 {
        if self.paused {
            self.position
        } else {
            self.position
                .saturating_add(scene_ms.saturating_sub(self.from))
        }
    }

    pub fn seek(&mut self, scene_ms: u64, position: u64) {
        self.from = scene_ms;
        self.position = position;
        self.seek_floor_ms = position;
    }

    pub fn pause(&mut self, scene_ms: u64, paused: bool) {
        if self.paused != paused {
            self.position = self.elapsed(scene_ms);
            self.from = scene_ms;
            self.paused = paused;
        }
    }

    pub fn write(&self, wire: &mut Value) {
        if self.from != 0 || self.position != 0 || self.paused {
            wire["groupFromMs"] = json!(self.from);
            wire["groupPositionMs"] = json!(self.position);
            wire["groupPaused"] = json!(self.paused);
        }
    }
}

#[derive(Clone)]
pub(super) struct LiveGroup {
    pub level: f64,
    pub clock: GroupClock,
    pub mode: GroupMode,
    pub duck_music: bool,
    pub playlist: Option<Playlist>,
}

impl LiveGroup {
    pub fn routed(scene: &Scene, voices: &[Voice]) -> BTreeMap<String, Self> {
        scene
            .audio_groups
            .iter()
            .filter_map(|g| {
                let voice = voices
                    .iter()
                    .find(|v| v.track.group_id.as_ref() == Some(&g.id))?;
                Some((
                    g.id.clone(),
                    Self {
                        level: g.level,
                        clock: GroupClock::default(),
                        mode: g.mode,
                        duck_music: g.mode == GroupMode::Cues && g.duck_music,
                        playlist: voice.playlist,
                    },
                ))
            })
            .collect()
    }
}

impl Program {
    // Automatic cues restart their original voice. Overlapping copies are
    // reserved for deliberate manual triggers and have their own clocks.
    pub(super) fn trigger_event(&mut self, event: CueEvent, at: u64) -> bool {
        let mut fired = false;
        for voice in &mut self.voices {
            if !voice.extra
                && voice.track.manual
                && voice.track.group_id.is_some()
                && voice.track.cue_event.as_ref() == Some(&event)
            {
                voice.trigger = Some(at);
                fired = true;
            }
        }
        fired
    }

    pub(super) fn group(&self, voice: &Voice) -> Option<&LiveGroup> {
        self.audio_groups.get(voice.track.group_id.as_ref()?)
    }

    // IDs are scene-local. Identical independently controlled playlists
    // have no unambiguous predecessor, even if one shares the same name.
    pub(super) fn unique_playlist(&self, playlist: Playlist) -> Option<&LiveGroup> {
        playlist.signature?;
        let mut matching = self
            .audio_groups
            .values()
            .filter(|g| g.playlist == Some(playlist));
        let only = matching.next()?;
        matching.next().is_none().then_some(only)
    }

    pub(super) fn group_summary(&self, elapsed: u64) -> Vec<Value> {
        self.scene
            .scene
            .audio_groups
            .iter()
            .filter_map(|g| {
                let live = self.audio_groups.get(&g.id)?;
                let mut info = json!({
                    "id": g.id, "name":g.name, "mode":live.mode,
                    "level":live.level, "paused":live.clock.paused,
                    "positionMs":live.clock.elapsed(elapsed), "duckMusic":live.duck_music,
                });
                if let Some(playlist) = live.playlist {
                    info["playlistDurationMs"] = json!(playlist.duration_ms);
                    info["repeat"] = json!(playlist.repeat);
                }
                Some(info)
            })
            .collect()
    }
}

#[test]
fn group_transport_is_relative_to_scene_time() {
    let mut group = GroupClock::default();
    group.pause(321, true);
    assert_eq!(group.elapsed(600), 321);
    group.seek(800, 110);
    assert_eq!(group.elapsed(1000), 110);
    group.pause(1100, false);
    assert_eq!(group.elapsed(1200), 210);
    group.pause(1300, true);
    group.pause(1300, false);
    assert_eq!(group.seek_floor_ms, 110);
    group.pause(1500, false);
    assert_eq!(group.elapsed(1700), 710);
}
