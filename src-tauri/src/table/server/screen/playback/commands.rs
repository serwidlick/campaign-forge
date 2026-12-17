//! Live controls reference an exact playback and sequence, never just a TV
//! number. Mixer changes leave the clock and picture revision alone.
use super::*;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Play,
    Pause,
    Restart,
    Seek,
    Retry,
    Stop,
    ResumeAudio,
    Takeover,
    Cancel,
    Calibrate,
    Level,
    Pan,
    Mute,
    Solo,
    Trigger,
    StopCue,
    Duck,
    Group,
    GroupSeek,
    GroupPause,
    FadeIn,
    FadeOut,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in super::super) struct Control {
    op: Operation,
    id: Option<String>,
    seq: Option<u64>,
    sequences: Option<BTreeMap<usize, u64>>,
    track_id: Option<String>,
    value: Option<f64>,
    delay_ms: Option<u64>,
    muted: Option<bool>,
}

impl Control {
    fn value(&self, min: f64, max: f64) -> Result<f64, String> {
        self.value
            .filter(|v| (min..=max).contains(v))
            .ok_or_else(|| "Choose a valid mixer value.".into())
    }
    fn level(&self) -> Result<f64, String> {
        self.value(0., 1.)
    }
    fn flag(&self) -> Result<bool, String> {
        self.muted.ok_or_else(|| "Choose on or off.".into())
    }
}

fn same_controller(a: Option<&Controller>, b: Option<&Controller>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.epoch == b.epoch && a.token == b.token && a.player == b.player,
        _ => false,
    }
}

struct ControlTime {
    now: u64,
    speaker_delay_ms: u64,
}

impl ControlTime {
    fn scheduled(&self) -> u64 {
        self.now + LEAD_MS
    }

    // A receiver closes removed channels immediately, even when the next cue
    // is scheduled ahead. Keep a one-shot through both delays and its last sample.
    fn effect_active(&self, trigger: u64, delay_ms: u64, duration_ms: u64) -> bool {
        self.now < trigger + self.speaker_delay_ms + delay_ms + duration_ms
    }
}

impl Program {
    fn stop_audio(&mut self) {
        self.stopped = true;
        self.voices.retain(|v| !v.extra);
        // A manual movie keeps its trigger on both channels so restoring
        // sound later rejoins the running film at the correct point.
        for v in self.voices.iter_mut().filter(|v| v.track.video.is_none()) {
            v.clear_trigger();
        }
        self.seq += 1;
        self.status = StatusCode::Buffering;
    }

    fn adjust(
        &mut self,
        control: &Control,
        owner: Option<&Controller>,
        time: ControlTime,
        link: Option<visual::SoundLink>,
    ) -> Result<(), String> {
        use Operation::*;
        if !same_controller(self.controller.as_ref(), owner)
            && control.op != Takeover
            && control.op != Stop
        {
            return Err("Another GM controls this mix. Take over playback first.".into());
        }
        if self.interrupted && !matches!(control.op, Retry | Takeover | Stop) {
            return Err("Retry this interrupted screen first.".into());
        }
        let key = control.track_id.as_deref();
        let at = time.scheduled();
        let position = self.elapsed(at);
        match control.op {
            Stop => {
                self.stop_audio();
                return Ok(());
            }
            ResumeAudio => {
                self.stopped = false;
            }
            Takeover => {
                self.controller = owner.cloned();
            }
            Retry | Restart | Seek | Play | Pause => {
                if control.op == Seek {
                    let max = self.seek_max_ms();
                    self.position = control.value(0., max as f64)? as u64;
                } else if control.op == Restart {
                    self.position = 0;
                } else {
                    self.position = position;
                }
                if matches!(control.op, Restart | Seek) {
                    self.playlist_seek_ms = self.position;
                    for group in self.audio_groups.values_mut() {
                        group.clock = groups::GroupClock::default();
                        group.clock.seek_floor_ms = self.position;
                    }
                    self.voices.retain(|v| !v.extra);
                    for v in &mut self.voices {
                        v.offset = 0;
                        v.clear_trigger();
                    }
                } else if self.paused {
                    // Keep absolute trigger clocks aligned with the frozen
                    // transport, including overlapping and delayed cues.
                    let held = at.saturating_sub(self.start);
                    for voice in &mut self.voices {
                        if voice.visual_link.is_none()
                            && let Some(t) = &mut voice.trigger
                        {
                            *t = t.saturating_add(held);
                        }
                    }
                }
                // After an emergency stop, movie transport must leave the
                // soundtrack silent until the GM explicitly resumes audio.
                if matches!(control.op, Restart | Play) && !self.has_video() {
                    self.stopped = false;
                }
                if control.op == Retry {
                    self.interrupted = false;
                    self.issued = false;
                }
                if !matches!(control.op, Seek | Retry) {
                    self.paused = control.op == Pause;
                }
                self.start = at;
                self.status = StatusCode::Buffering;
            }
            Level if key.is_none() => {
                self.master = control.level()?;
            }
            Duck => self.duck = control.flag()?,
            GroupSeek | GroupPause => {
                let now = self.elapsed(time.now);
                let group = self.audio_groups.get_mut(key.ok_or(STALE)?).ok_or(STALE)?;
                if control.op == GroupSeek {
                    let max = group.playlist.ok_or(STALE)?.duration_ms;
                    group
                        .clock
                        .seek(position, control.value(0., max as f64)? as u64);
                } else {
                    if group.mode == GroupMode::Cues {
                        return Err(STALE.into());
                    }
                    let pause = control.flag()?;
                    // Pause immediately; synchronise resume and seeks on
                    // the same lead time used to trigger a one-shot.
                    group.clock.pause(if pause { now } else { position }, pause);
                }
            }
            Group => {
                let kind = key.ok_or(STALE)?;
                if let Some(group) = self.audio_groups.get_mut(kind) {
                    group.level = control.level()?;
                } else if self
                    .voices
                    .iter()
                    .any(|v| !v.visual && v.track.group_id.is_none() && v.track.kind == kind)
                {
                    self.groups.insert(kind.to_owned(), control.level()?);
                } else {
                    return Err(STALE.into());
                }
            }
            StopCue => {
                let cue = self
                    .voices
                    .iter_mut()
                    .find(|v| {
                        !v.extra
                            && v.track.group_id.is_some()
                            && v.track.manual
                            && Some(v.track.id.as_str()) == key
                    })
                    .ok_or(STALE)?;
                cue.clear_trigger();
                self.voices.retain(|v| {
                    !v.extra || v.visual_link.is_some() || Some(v.track.id.as_str()) != key
                });
            }
            Trigger => {
                if (self.paused && link.is_none())
                    || (self.stopped
                        && !self
                            .voices
                            .iter()
                            .any(|v| v.visual && Some(v.track.id.as_str()) == key))
                {
                    return Err("Play the mix before triggering a cue.".into());
                }
                self.voices.retain(|v| {
                    !v.extra
                        || (self.paused && v.visual_link.is_none())
                        || v.trigger.is_some_and(|start| {
                            time.effect_active(start, v.track.delay_ms, v.stream.duration_ms)
                        })
                });
                let i = self
                    .voices
                    .iter()
                    .position(|v| !v.extra && Some(v.track.id.as_str()) == key && v.track.manual)
                    .ok_or(STALE)?;
                // A linked play always owns a disposable voice. The original
                // remains available to Audio even on a non-overlapping track.
                if link.is_some() || self.voices[i].track.overlap == Some(true) {
                    // The receiver rejects the entire deck above 32 channels.
                    // A video with sound already uses two of those slots.
                    if self.voices.len() >= 32
                        || self.voices.iter().filter(|v| v.extra).count() >= MAX_EXTRA_VOICES
                    {
                        return Err(if link.is_some() {
                            "No sound channels available. Uncheck Include linked sounds to play visuals only."
                        } else { "Wait for an effect to finish." }.into());
                    }
                    let mut extra = self.voices[i].clone();
                    extra.extra = true;
                    extra.id = Uuid::new_v4().to_string();
                    extra.trigger = Some(at);
                    extra.visual_link = link;
                    extra.track.r#loop = false;
                    self.voices.push(extra);
                    self.check_size()?;
                } else {
                    for v in &mut self.voices {
                        if v.visual_link.is_none() && Some(v.track.id.as_str()) == key {
                            v.trigger = Some(at);
                            v.visual_link = link;
                        }
                    }
                }
            }
            Level | Pan | Mute | Solo | FadeIn | FadeOut => {
                let mut found = false;
                for v in self
                    .voices
                    .iter_mut()
                    .filter(|v| !v.visual && Some(v.track.id.as_str()) == key)
                {
                    found = true;
                    match control.op {
                        Level => v.track.level = control.level()?,
                        Pan => v.track.pan = control.value(-1., 1.)?,
                        Mute => v.track.muted = control.flag()?,
                        Solo => v.solo = control.flag()?,
                        FadeIn => v.track.fade_in_ms = control.value(0., 60_000.)? as u64,
                        FadeOut => v.track.fade_out_ms = control.value(0., 60_000.)? as u64,
                        _ => unreachable!(),
                    }
                }
                if !found {
                    return Err(STALE.into());
                }
            }
            Calibrate | Cancel => return Err(STALE.into()),
        }
        self.seq += 1;
        Ok(())
    }
}

impl Playback {
    pub(in super::super) fn release_visual_sounds(&mut self, state: &visual::State) -> bool {
        let Some(program) = &mut self.current else {
            return false;
        };
        let mut changed = false;
        program.voices.retain_mut(|v| {
            if v.visual_link.is_some_and(|link| !link.active(state)) {
                changed = true;
                v.clear_trigger();
                return !v.extra;
            }
            true
        });
        if changed {
            program.seq += 1;
        }
        changed
    }

    // Consult the effective (group-adjusted), routed track, never the
    // library draft. Absence of this voice means this TV is silent for it.
    pub(in super::super) fn linked_speaker(&self, id: &str) -> Result<bool, &'static str> {
        let Some(p) = &self.current else {
            return Ok(false);
        };
        let Some(v) = p.voices.iter().find(|v| !v.extra && v.track.id == id) else {
            return Ok(false);
        };
        if !v.track.manual
            || v.track.video.is_some()
            || v.track.cue_event.is_some()
            || v.track.delay_ms != 0
        {
            return Err("Choose a manual sound with no delay or automatic trigger.");
        }
        // A legacy manual voice can loop indefinitely and has no Stop cue
        // control. Grouped cues already disable looping in effective_track.
        if v.track.r#loop {
            return Err("Turn off looping or move the sound into a Cues group.");
        }
        // Linked sounds follow the visual clock and never resume a paused mix.
        // An explicit Stop all audio still silences everything.
        if p.stopped
            || p.interrupted
            || matches!(
                p.status,
                StatusCode::Stopped
                    | StatusCode::Interrupted
                    | StatusCode::Blocked
                    | StatusCode::Failed
            )
        {
            return Err("Resume playback on the selected speakers first.");
        }
        Ok(true)
    }
}

/// Validate files off-lock, then apply all triggers to one copy of each
/// mix. No voices change until every speaker has accepted every sound.
pub(in super::super) struct LinkedSounds {
    speakers: BTreeMap<usize, (Program, Vec<visual::LinkedTrack>)>,
}

impl LinkedSounds {
    pub(in super::super) fn snapshot(
        d: &Displays,
        slots: &[usize],
        tracks: &[visual::LinkedTrack],
    ) -> Result<Option<Self>, String> {
        if tracks.is_empty() {
            return Ok(None);
        }
        let mut speakers = BTreeMap::new();
        for track in tracks {
            let mut routed = false;
            for &i in slots {
                let playback = &d.slots[i].playback;
                if playback.linked_speaker(&track.id)? {
                    let program = playback.current.as_ref().ok_or(STALE)?;
                    speakers
                        .entry(i)
                        .or_insert_with(|| (program.clone(), Vec::new()))
                        .1
                        .push(track.clone());
                    routed = true;
                }
            }
            if !routed {
                return Err(
                    "The linked sound is not routed to these screens. Play visual only.".into(),
                );
            }
        }
        Ok(Some(Self { speakers }))
    }

    pub(in super::super) fn validate(
        &self,
        state: &AppState,
        campaign: &(String, String),
    ) -> Result<(), String> {
        Program::validate_group(state, campaign, self.speakers.values().map(|(p, _)| p))
    }

    pub(in super::super) fn commit(
        mut self,
        d: &mut Displays,
        owner: Option<&Controller>,
        now: u64,
        incoming: &[scenes::VisualCue],
    ) -> Result<(), String> {
        for (i, (p, tracks)) in &mut self.speakers {
            let playback = &d.slots[*i].playback;
            let live = playback.current.as_ref().ok_or(STALE)?;
            if p.id != live.id || p.seq != live.seq {
                return Err(STALE.into());
            }
            p.status = live.status;
            p.issued = live.issued;
            // Stage replacements on the cloned mix. Count released channels
            // before reserving new ones, even when a group restarts at capacity.
            p.voices.retain(|v| {
                !v.visual_link
                    .is_some_and(|link| link.replaced_by(&d.slots[*i].visual, incoming))
            });
            for track in tracks {
                if !playback.linked_speaker(&track.id)? {
                    return Err(STALE.into());
                }
                let ctl = Control {
                    op: Operation::Trigger,
                    track_id: Some(track.id.clone()),
                    id: None,
                    seq: None,
                    sequences: None,
                    value: None,
                    delay_ms: None,
                    muted: None,
                };
                p.adjust(
                    &ctl,
                    owner,
                    ControlTime {
                        now,
                        speaker_delay_ms: playback.calibration.delay_ms,
                    },
                    Some(track.link(&d.slots[*i].visual, now + LEAD_MS)),
                )?;
            }
        }
        for (i, (p, _)) in self.speakers {
            d.slots[i].playback.current = Some(p);
        }
        Ok(())
    }
}

impl ScreenHub {
    pub(in super::super) fn control_playback(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        cmd: &Command,
        target: usize,
    ) -> Result<Status, String> {
        if cmd.epoch.as_deref() != Some(&self.epoch) {
            return Err(STALE.into());
        }
        let check = || {
            owner
                .map(|o| o.authorise(state, &self.campaign))
                .transpose()
        };
        if matches!(cmd.action, Action::StopAudio) {
            let _seat = check()?;
            return self.change(|d, _| {
                if d.stopped {
                    return Err(ENDED.into());
                }
                for s in &mut d.slots {
                    s.playback.cancel_pending();
                    s.playback.generation += 1;
                    s.playback.tail = None;
                    if let Some(p) = &mut s.playback.current {
                        p.stop_audio();
                    }
                    if s.sound_test.active() {
                        s.sound_test.reset();
                        s.advance();
                    }
                    s.changed.send_replace(());
                }
                Ok(d.status(&self.epoch, target))
            });
        }
        let ctl = cmd.playback.as_ref().ok_or(STALE)?;
        if matches!(ctl.op, Operation::Calibrate | Operation::Cancel) {
            let _seat = check()?;
            return self.change(|d, _| {
                if d.stopped || target == 0 {
                    return Err(STALE.into());
                }
                let s = &mut d.slots[target - 1];
                if s.phase != Phase::Connected {
                    return Err(STALE.into());
                }
                if ctl.op == Operation::Cancel {
                    let id = ctl.id.as_deref().ok_or(STALE)?;
                    if !s
                        .playback
                        .pending
                        .as_ref()
                        .is_some_and(|p| p.program.id == id)
                    {
                        return Err(STALE.into());
                    }
                    d.cancel_group(id, "Switch cancelled.");
                } else {
                    s.check(&self.epoch, cmd)?;
                    let pb = &mut s.playback;
                    if ctl.delay_ms.is_some_and(|n| n > 2000) {
                        return Err(STALE.into());
                    }
                    // Apply only the changed control under the pairing lock.
                    // A delayed volume command must not undo a later mute.
                    if ctl.value.is_some() {
                        pb.calibration.volume = ctl.level()?;
                    }
                    if let Some(muted) = ctl.muted {
                        pb.calibration.muted = muted;
                    }
                    if let Some(delay) = ctl.delay_ms {
                        pb.calibration.delay_ms = delay;
                    }
                    if let Some(p) = &mut pb.current {
                        p.seq += 1;
                    }
                    s.changed.send_replace(());
                }
                Ok(d.status(&self.epoch, target))
            });
        }
        let id = ctl.id.as_deref().ok_or(STALE)?;
        if target == 0 && cmd.presentation_id.is_some() && ctl.sequences.is_none() {
            return Err(STALE.into());
        }
        let snapshot = |d: &Displays| -> Result<Vec<(usize, Program, u64)>, String> {
            if d.stopped {
                return Err(ENDED.into());
            }
            let mut list = vec![];
            for (i, s) in d.slots.iter().enumerate() {
                if target != 0 && i + 1 != target {
                    continue;
                }
                // A one-TV edit splits picture audiences without restarting
                // the media program. Scope Now playing to that presentation.
                // The independent mixer can still address the full program.
                if let Some(occurrence) = &cmd.presentation_id
                    && s.item.as_ref().is_none_or(|p| &p.occurrence != occurrence)
                {
                    continue;
                }
                let Some(p) = s.playback.current.as_ref().filter(|p| p.id == id) else {
                    continue;
                };
                let seq = match &ctl.sequences {
                    Some(m) => m.get(&(i + 1)).copied(),
                    None => ctl.seq,
                };
                if s.phase != Phase::Connected || seq != Some(p.seq) {
                    return Err(STALE.into());
                }
                list.push((i, p.clone(), s.playback.calibration.delay_ms));
            }
            if list.is_empty()
                || ctl
                    .sequences
                    .as_ref()
                    .is_some_and(|m| m.len() != list.len())
            {
                return Err(STALE.into());
            }
            Ok(list)
        };
        let mut work = self.change(|d, _| snapshot(d))?;
        if ctl.op != Operation::Stop {
            Program::validate_group(state, &self.campaign, work.iter().map(|(_, p, _)| p))?;
        }
        let now = clock();
        for (_, p, delay) in &mut work {
            let time = ControlTime {
                now,
                speaker_delay_ms: *delay,
            };
            p.adjust(ctl, owner, time, None)?;
        }
        self.check_campaign(state)?;
        let _seat = check()?;
        self.change(|d, _| {
            if snapshot(d)?.len() != work.len() {
                return Err(STALE.into());
            }
            for (i, mut p, _) in work {
                let s = &mut d.slots[i];
                // A receipt can arrive while validating files. A mixer
                // adjustment must not roll that receiver back to buffering.
                if !matches!(
                    ctl.op,
                    Operation::Restart
                        | Operation::Retry
                        | Operation::Seek
                        | Operation::Play
                        | Operation::Pause
                        | Operation::Stop
                ) && let Some(live) = &s.playback.current
                {
                    p.issued = live.issued;
                    p.status = live.status;
                }
                if p.stopped {
                    s.playback.tail = None;
                }
                s.playback.current = Some(p);
                s.changed.send_replace(());
            }
            Ok(d.status(&self.epoch, target))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_polls_deliver_controls_between_requests_without_spinning() {
        let now = Instant::now();
        let mut tv = Session::new(now);
        tv.phase = Phase::Connected;
        tv.token = Some("tv".into());
        let item = crate::table::server::screen::tests::picture_fixture();
        tv.present(&item, false, now);
        tv.frame("tv", Some(tv.revision), now, now).unwrap();
        tv.playback.current = Some(Program::new("movie", &item, vec![]).unwrap());
        let mut poll: Poll = serde_json::from_value(json!({
            "pages":1, "ack":tv.revision, "dimensions":[1280,720],
            "playback":{"audio":true,"video":true,
                "current":{"id":"movie","seq":1,"status":"playing"}}
        }))
        .unwrap();
        let delay = |tv: &mut Session, req: &Poll| tv.poll_delay("tv", req, now).unwrap();
        let interval = Duration::from_millis(850);
        assert_eq!(delay(&mut tv, &poll), interval);
        poll.background = true;
        poll.ack = None;
        assert_eq!(delay(&mut tv, &poll), Duration::ZERO);
        assert_eq!(delay(&mut tv, &poll), interval);

        // There is no outstanding poll to wake when the GM presses Pause.
        let pause = serde_json::from_value(json!({"op":"pause"})).unwrap();
        let time = ControlTime {
            now: 1000,
            speaker_delay_ms: 0,
        };
        tv.playback
            .current
            .as_mut()
            .unwrap()
            .adjust(&pause, None, time, None)
            .unwrap();
        assert_eq!(delay(&mut tv, &poll), Duration::ZERO);
        let receipt = poll.playback.as_mut().unwrap();
        receipt.current.as_mut().unwrap().seq = 2;
        assert_eq!(delay(&mut tv, &poll), interval);

        // A hidden receiver cannot start a program it has never painted.
        tv.playback.current = Some(Program::new("next", &item, vec![]).unwrap());
        assert_eq!(delay(&mut tv, &poll), Duration::ZERO);
        poll.playback.as_mut().unwrap().current = None;
        assert_eq!(delay(&mut tv, &poll), interval);
        poll.background = false;
        poll.ack = Some(tv.revision);
        assert_eq!(delay(&mut tv, &poll), Duration::ZERO);
    }

    #[test]
    fn effect_expiry_uses_current_time_and_per_speaker_delay() {
        let timing = |now, speaker_delay_ms| ControlTime {
            now,
            speaker_delay_ms,
        };
        let start = 10_000;
        let end = start + 100 + 1_000;
        let active = |time: ControlTime| time.effect_active(start, 100, 1_000);
        assert!(active(timing(start - 1, 0)));
        let near_end = timing(end - 1, 0);
        assert!(near_end.scheduled() > end);
        assert!(active(near_end));
        assert!(!active(timing(end, 0)));
        assert!(active(timing(end, 800)));
        assert!(active(timing(end + 799, 800)));
        assert!(!active(timing(end + 800, 800)));
    }
}
