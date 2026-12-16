//! The wire manifest contains no GM names, local IDs for files or source
//! paths. A voice maps a public channel to one approved stream.
use super::*;
use std::collections::HashSet;

#[derive(Clone)]
pub(super) struct Voice {
    pub id: String,
    pub track: Track,
    pub stream: Arc<clips::Stream>,
    pub visual: bool,
    pub playlist: Option<Playlist>,
    pub solo: bool,
    pub trigger: Option<u64>,
    pub visual_link: Option<visual::SoundLink>,
    pub offset: u64,
    pub extra: bool,
    gap_seed: Option<u32>,
}

impl Voice {
    pub fn resolve(state: &AppState, t: Track, visual: bool) -> Result<Self, String> {
        let stream = clips::resolve(state, &t.clip_id, &t.cut_id, visual)
            .map_err(|e| format!("{}: {e}", t.name))?;
        let duration = stream.duration_ms;
        if t.loop_start_ms.is_some_and(|start| start >= duration)
            || t.loop_end_ms.is_some_and(|end| end > duration)
            || visual && t.video.as_ref().is_some_and(|v| v.poster_ms >= duration)
        {
            return Err(format!("Check the poster or loop range for {}.", t.name));
        }
        let id = if !visual && t.video.is_some() {
            format!("{}-audio", t.id)
        } else {
            t.id.clone()
        };
        // Choose once before routing, never per receiver or manifest poll.
        // effective_track turns off looping outside a Together group.
        let gap_seed = (t.group_id.is_some()
            && t.r#loop
            && t.loop_gap_ms.is_some()
            && t.loop_start_ms.unwrap_or(0) == 0
            && t.loop_end_ms.is_none())
        .then(|| Uuid::new_v4().as_u128() as u32);
        Ok(Self {
            id,
            gap_seed,
            track: t,
            stream: Arc::new(stream),
            visual,
            playlist: None,
            solo: false,
            trigger: None,
            visual_link: None,
            offset: 0,
            extra: false,
        })
    }

    pub fn clear_trigger(&mut self) {
        self.trigger = None;
        self.visual_link = None;
    }

    fn manifest(&self, program: &Program, solo: bool, include_index: bool) -> Value {
        let t = &self.track;
        let channel = if !self.visual && t.video.is_some() {
            "soundtrack"
        } else {
            &t.kind
        };
        let group = program.group(self);
        let group_level = group
            .map(|g| g.level)
            .or_else(|| program.groups.get(&t.kind).copied())
            .unwrap_or(1.);
        let lower = program.duck && t.lowers_during_cues();
        let level = t.level * group_level * if lower { 0.22 } else { 1. };
        let mut wire = json!({
            "id":self.id,"kind":channel,"mime":self.stream.mime,"durationMs":self.stream.duration_ms,
            "level":level,"pan":t.pan,"muted":t.muted || (solo&&!self.solo),
            "loop":t.r#loop,"manual":t.manual,
            "fadeInMs":t.fade_in_ms,"fadeOutMs":t.fade_out_ms,"delayMs":t.delay_ms,
            "loopStartMs":t.loop_start_ms,"loopEndMs":t.loop_end_ms,"offsetMs":self.offset,"triggerMs":self.trigger,
            "rate":t.video.as_ref().map_or(1.,|v|v.rate),"lowerDuringCues":t.lowers_during_cues(),
        });
        if let Some(link) = self.visual_link {
            // A held layer has no deadline. Omit both fields for normal audio.
            wire["visualLinked"] = json!(true);
            if let Some(end) = link.end_ms {
                wire["visualEndMs"] = json!(end);
            }
        }
        if let Some(playlist) = self.playlist {
            if playlist.repeat {
                wire["playlistMs"] = json!(playlist.duration_ms);
            }
            let floor = group.map_or(program.playlist_seek_ms, |g| g.clock.seek_floor_ms);
            if floor > 0 {
                wire["playlistSeekMs"] = json!(floor);
            }
        }
        if let Some(seed) = self.gap_seed {
            wire["gapSeed"] = json!(seed);
            wire["loopGapMs"] = json!(t.loop_gap_ms);
        }
        if let Some(group) = group {
            group.clock.write(&mut wire);
            // A manually engaged duck is already applied to level.
            if group.duck_music && !program.duck {
                wire["duckMusic"] = json!(true);
            }
        }
        if let Some((last, end)) = self.stream.sample_bounds_ms {
            wire["lastSampleMs"] = json!(last);
            wire["mediaEndMs"] = json!(end);
        }
        if include_index {
            wire["times"] = json!(self.stream.times);
        }
        if self.visual
            && let Some(v) = &t.video
        {
            wire["video"] = json!({"rect":v.rect,"fit":v.fit,"posterMs":v.poster_ms,"end":v.end});
        }
        wire
    }
}

#[derive(Clone)]
pub(super) struct Program {
    pub id: String,
    pub seq: u64,
    pub owner: Option<Controller>,
    pub controller: Option<Controller>,
    pub voices: Vec<Voice>,
    pub scene: Arc<Picture>,
    pub start: u64,
    pub position: u64,
    pub playlist_seek_ms: u64,
    pub paused: bool,
    pub stopped: bool,
    pub interrupted: bool,
    pub master: f64,
    pub groups: BTreeMap<String, f64>,
    pub audio_groups: BTreeMap<String, groups::LiveGroup>,
    pub duck: bool,
    pub status: StatusCode,
    pub issued: bool,
}

impl Program {
    pub fn new(id: &str, item: &Presentation, voices: Vec<Voice>) -> Result<Self, String> {
        let scene = item.picture.clone().ok_or(STALE)?;
        Ok(Self {
            id: id.into(),
            seq: 1,
            owner: item.owner.clone(),
            controller: item.owner.clone(),
            audio_groups: groups::LiveGroup::routed(&scene.scene, &voices),
            voices,
            start: 0,
            position: 0,
            playlist_seek_ms: 0,
            paused: false,
            stopped: false,
            interrupted: false,
            master: scene.scene.master.unwrap_or(1.),
            groups: BTreeMap::new(),
            duck: false,
            status: StatusCode::Buffering,
            scene,
            issued: false,
        })
    }
    pub fn compatible(&self, caps: Capabilities) -> bool {
        caps.check_voices(&self.voices).is_ok()
    }

    pub fn has_video(&self) -> bool {
        self.voices.iter().any(|v| v.visual)
    }

    pub fn observe(&mut self, report: Option<&Report>, connected: bool) {
        if self.interrupted {
            return;
        }
        if let Some(report) = report.filter(|r| r.id == self.id) {
            // A loss reported while a gain or seek command was in flight
            // still applies to this Show. Only Retry can start a fresh deck.
            if self.issued && matches!(report.status, StatusCode::Interrupted | StatusCode::Failed)
            {
                self.interrupt(report.status);
            } else if report.seq == self.seq {
                self.status = report.status;
            }
        } else if self.issued && !connected {
            self.interrupt(StatusCode::Interrupted);
        }
    }

    pub fn interrupt(&mut self, status: StatusCode) {
        if self.interrupted {
            return;
        }
        self.seq += 1;
        self.status = status;
        self.interrupted = true;
        self.voices.retain(|v| !v.extra);
        for voice in &mut self.voices {
            voice.clear_trigger();
        }
    }
    pub fn elapsed(&self, at: u64) -> u64 {
        if self.paused || self.start == 0 {
            self.position
        } else {
            self.position.saturating_add(at.saturating_sub(self.start))
        }
    }

    pub fn seek_max_ms(&self) -> u64 {
        self.voices
            .iter()
            .filter(|v| !v.extra)
            .map(|v| {
                if let Some(playlist) = v.playlist {
                    return playlist.duration_ms;
                }
                let rate = v.track.video.as_ref().map_or(1., |video| video.rate);
                v.track.delay_ms + (v.stream.duration_ms as f64 / rate).ceil() as u64
            })
            .max()
            .unwrap_or_default()
    }

    pub fn summary(&self, speaker_delay_ms: u64) -> Value {
        let scene = &self.scene.scene;
        let now = clock();
        let elapsed = self.elapsed(now);
        let cue_time = if self.paused { self.start } else { now };
        let tracks: Vec<_> = self
            .voices
            .iter()
            .filter(|v| !v.extra && (v.visual || v.track.video.is_none()))
            .map(|v| {
                // A movie stays available for transport and cues even on a
                // screen that didn't receive its soundtrack.
                let audio = if v.visual {
                    self.voices
                        .iter()
                        .find(|a| !a.visual && a.track.id == v.track.id)
                } else {
                    Some(v)
                };
                let t = &audio.unwrap_or(v).track;
                let mut track = json!({
                    "id": t.id, "clipId": t.clip_id, "cutId": t.cut_id,
                    "name": t.name, "kind": t.kind, "level": t.level, "muted": t.muted,
                    "hasAudio": audio.is_some(), "solo": audio.is_some_and(|a| a.solo),
                    "pan": t.pan, "manual": t.manual, "lowerDuringCues": t.lowers_during_cues(),
                    "durationMs": v.stream.duration_ms,
                    "fadeInMs": t.fade_in_ms, "fadeOutMs": t.fade_out_ms
                });
                if v.playlist.is_some() {
                    track["playlistStartMs"] = json!(t.delay_ms);
                }
                if let Some(id) = &t.group_id {
                    track["groupId"] = json!(id);
                    if t.manual {
                        // Overlap creates extra voices. One stop button covers
                        // all of them, including a delayed or paused cue.
                        track["cueActive"] = json!(self.voices.iter().any(|other| {
                            other.track.id == t.id
                                && other.trigger.is_some_and(|start| {
                                    let at = if other.visual_link.is_some() {
                                        now
                                    } else {
                                        cue_time
                                    };
                                    at < start
                                        + speaker_delay_ms
                                        + t.delay_ms
                                        + other.stream.duration_ms
                                })
                        }));
                    }
                }
                if v.visual {
                    // The GM previews the same prepared cut and clock as the
                    // receiver, even when the soundtrack has a different end.
                    let mut timing = json!({
                        "revision": v.stream.revision,
                        "triggerMs": v.trigger,
                        "offsetMs": v.offset,
                    });
                    if let Some((last, _)) = v.stream.sample_bounds_ms {
                        timing["lastSampleMs"] = json!(last);
                    }
                    track["videoTiming"] = timing;
                    // Count hidden videos too, so duplicate names match the
                    // editor even on a filtered mix.
                    if scene
                        .tracks
                        .iter()
                        .any(|other| other.id != t.id && other.name == t.name)
                        && let Some(index) = scene
                            .tracks
                            .iter()
                            .filter(|other| other.video.is_some())
                            .position(|other| other.id == t.id)
                    {
                        track["videoNumber"] = json!(index + 1);
                    }
                }
                track
            })
            .collect();
        let mut summary = json!({"id":self.id,"seq":self.seq,"name":scene.name,"sceneId":scene.id,"revision":scene.revision,
            "hasAudio":self.voices.iter().any(|v| !v.visual),
            "status":self.status,"tracks":tracks,"paused":self.paused,"stopped":self.stopped,"interrupted":self.interrupted,
            "positionMs":elapsed,"seekMaxMs":self.seek_max_ms(),"master":self.master,"groups":self.groups,"duck":self.duck,
            "controller":self.controller.as_ref().map(|c|&c.player)});
        if self.has_video() {
            // Unlike the elapsed position above, these anchors stay stable
            // across polls and include scheduled starts and seeks.
            summary["videoPreview"] = json!({"startMs":self.start,"positionMs":self.position});
        }
        if !self.audio_groups.is_empty() {
            summary["audioGroups"] = json!(self.group_summary(elapsed));
        } else if let Some(playlist) = self.voices.iter().find_map(|v| v.playlist) {
            summary["playlistDurationMs"] = json!(playlist.duration_ms);
            summary["repeatPlaylist"] = json!(playlist.repeat);
        }
        summary
    }
    pub fn check_size(&self) -> Result<(), String> {
        // Leave headroom for both active and pending manifests, including
        // overlapping cues, inside the installed receiver's response bound.
        if self
            .voices
            .iter()
            .map(|v| v.stream.times.len())
            .sum::<usize>()
            > 150_000
        {
            return Err("Shorten the tracks or split this mix into two scenes.".into());
        }
        Ok(())
    }
    pub fn manifest(&self, calibration: Calibration, include_index: bool) -> Value {
        self.project(calibration, include_index, false)
    }
    pub fn project(&self, calibration: Calibration, include_index: bool, silent: bool) -> Value {
        let scene = &self.scene.scene;
        let solo = self.voices.iter().any(|v| !v.visual && v.solo);
        let tracks: Vec<_> = self
            .voices
            .iter()
            .filter(|v| v.visual || (!self.stopped && !silent))
            .map(|v| v.manifest(self, solo, include_index))
            .collect();
        json!({"id":self.id,"seq":self.seq,"canvas":scene.canvas,"startMs":self.start,"positionMs":self.position,
           "paused":self.paused,"stopped":self.stopped,"volume":if calibration.muted{0.}else{self.master*calibration.volume},
           "delayMs":calibration.delay_ms,"crossfadeMs":scene.crossfade_ms.unwrap_or(0),"tracks":tracks})
    }
    pub fn validate(&self, state: &AppState, campaign: &(String, String)) -> Result<(), String> {
        Self::validate_group(state, campaign, [self])
    }

    // Share disk reads only while validating one immutable snapshot. Every
    // owner still needs a current seat, even on a silent destination.
    pub(super) fn validate_group<'a>(
        state: &AppState,
        campaign: &(String, String),
        programs: impl IntoIterator<Item = &'a Self>,
    ) -> Result<(), String> {
        let mut checked = HashSet::new();
        for program in programs {
            if let Some(owner) = &program.owner {
                drop(owner.authorise(state, campaign)?);
            }
            for voice in &program.voices {
                if !voice.extra && checked.insert(voice.stream.validation_key()) {
                    voice.stream.check(state)?;
                }
            }
        }
        Ok(())
    }
}
