//! Transient overlays belong to one confirmed picture on a single receiver.
//! The host owns deadlines. A receipt or an overlay poll never grants a lease.
use super::*;
use scenes::{CueEvent, VisualCue};

mod control;
mod weather;
pub(super) use control::{Recent, Request};

// Membership belongs to the saved definition, ownership to the occurrence.
// An individual or automatic retrigger must survive a later Stop group.
#[derive(Clone, Copy, PartialEq)]
enum Origin {
    Automatic,
    Manual,
    Together,
}

impl Origin {
    fn group(self, cue: &VisualCue) -> Option<&str> {
        cue.group_id.as_deref().filter(|_| self == Self::Together)
    }
}

// Track IDs can be retriggered independently. Bind the mixer voice to one
// occurrence on this display, including the original sequence of a layer.
#[derive(Clone, Copy)]
pub(super) struct SoundLink {
    weather: bool,
    seq: u64,
    pub(super) end_ms: Option<u64>,
}

impl SoundLink {
    pub(super) fn active(self, state: &State) -> bool {
        if self.weather {
            state.weather.has_sequence(self.seq)
        } else {
            state.active.is_some() && state.seq == self.seq
        }
    }
}

/// Derive the occurrence's sequence before mutating any screen. Every
/// weather layer, including silent ones, consumes one weather sequence.
#[derive(Clone)]
pub(super) struct LinkedTrack {
    pub(super) id: String,
    weather_offset: Option<u64>,
    duration_ms: Option<u32>,
}

impl LinkedTrack {
    pub(super) fn link(&self, state: &State, at: u64) -> SoundLink {
        SoundLink {
            weather: self.weather_offset.is_some(),
            seq: self
                .weather_offset
                .map_or(state.seq + 1, |n| state.weather.seq + n),
            end_ms: self.duration_ms.map(|ms| at + u64::from(ms)),
        }
    }
}

struct Active {
    cue: VisualCue,
    // A single immutable public projection is shared by the entire audience.
    projected: Option<Arc<Value>>,
    start: u64,
    end: u64,
    origin: Origin,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Pending,
    Painted,
    Missed,
    Cleared,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultSummary {
    request_id: String,
    state: Outcome,
}

// Keep the GM metadata typed. Pointer commands also refresh status. JSON
// object construction for all 12×8 definitions belongs outside the lock.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CueSummary {
    #[serde(skip_serializing_if = "Option::is_none")]
    recipe_level: Option<u8>,
    #[serde(flatten)]
    cue: VisualCue,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    speaker: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable_sound: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable_visual: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ActiveSummary {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_id: Option<String>,
    request_id: String,
    painted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    remaining_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Failure {
    id: String,
    request_id: String,
}

#[derive(Default)]
pub(super) struct State {
    pub(super) supported: bool,
    enhanced: bool,
    weather: weather::Weather,
    seq: u64,
    pending: Option<(VisualCue, u64)>,
    active: Option<Active>,
    last: Option<ResultSummary>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    #[serde(skip_serializing_if = "Option::is_none")]
    presentation_id: Option<String>,
    visual_seq: u64,
    visual_cues_v1: bool,
    visual_cues_v2: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_seq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recipe_level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_failure: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_cue: Option<ActiveSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_cues: Option<Vec<ActiveSummary>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weather_result: Option<ResultSummary>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_cues: Vec<CueSummary>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_cue_groups: Vec<scenes::VisualCueGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visual_cue: Option<ActiveSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visual_result: Option<ResultSummary>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    visual_busy: bool,
}

impl Summary {
    // Previous GM clients look up icons by preset name. Never send an
    // unknown button to one, even in the status of a different screen.
    pub(super) fn retain_legacy_buttons(&mut self, version: u32) {
        if version < 12 {
            self.visual_cue_groups.clear();
            for entry in &mut self.visual_cues {
                entry.cue.group_id = None;
            }
            if let Some(active) = &mut self.visual_cue {
                active.group_id = None;
            }
            // Older controls key weather rows by request alone. Preserve
            // one independent row (and stop target) per active member.
            for active in self
                .weather_cue
                .iter_mut()
                .chain(self.weather_cues.iter_mut().flatten())
            {
                if active.group_id.take().is_some() {
                    active.request_id = format!("{}:{}", active.request_id, active.id);
                }
            }
        }
        let known = |id: &str| {
            !self.visual_cues.iter().any(|entry| {
                entry.cue.id == id
                    && entry
                        .recipe_level
                        .is_some_and(|level| 8 + u32::from(level) > version)
            })
        };
        if let Some(layers) = &mut self.weather_cues {
            let count = layers.len();
            layers.retain(|l| known(&l.id));
            if layers.len() != count {
                self.weather_seq = None;
                self.weather_cue = None;
                self.weather_result = None;
            }
        }
        if self
            .weather_failure
            .as_ref()
            .is_some_and(|failure| !known(&failure.id))
        {
            self.weather_failure = None;
        }
        self.visual_cues.retain(|c| {
            c.recipe_level
                .map(|level| 8 + u32::from(level))
                .or_else(|| c.cue.version())
                .is_some_and(|required| required <= version.max(5))
        });
        if version >= 7 {
            return;
        }
        // A single Stop button must never accidentally clear several layers.
        if self
            .weather_cues
            .take()
            .is_some_and(|layers| layers.len() > 1)
        {
            self.weather_seq = None;
            self.weather_cue = None;
            self.weather_result = None;
        }
    }
}

impl State {
    fn playing(&self) -> (Option<u64>, u64) {
        (self.active.as_ref().map(|_| self.seq), self.weather.seq)
    }

    fn supports(&self, cue: &VisualCue) -> bool {
        if cue.recipe_level() > 0 {
            return self.weather.layered && self.weather.recipe_level >= cue.recipe_level();
        }
        match cue.version() {
            Some(5) => self.supported,
            Some(6) => self.enhanced,
            Some(version) if cue.weather() => {
                self.weather.layered && version <= self.weather.version
            }
            _ => false,
        }
    }

    pub(super) fn check(&self) -> VisualCheck {
        VisualCheck {
            seq: self.seq,
            weather_seq: self.weather.seq,
            artwork: self.weather.artwork().cloned(),
            card: self
                .active
                .as_ref()
                .filter(|a| a.cue.card())
                .map(|a| a.cue.clone()),
        }
    }

    pub(super) fn manual_active(&self) -> bool {
        self.active
            .as_ref()
            .is_some_and(|a| a.origin != Origin::Automatic)
    }

    fn start(
        &mut self,
        cue: VisualCue,
        request_id: String,
        start: u64,
        origin: Origin,
        projected: Option<Arc<Value>>,
    ) {
        self.pending = None;
        self.seq += 1;
        self.active = Some(Active {
            end: start + u64::from(cue.duration_ms),
            start,
            cue,
            projected,
            origin,
        });
        self.last = Some(ResultSummary {
            request_id,
            state: Outcome::Pending,
        });
    }

    fn stop(&mut self) {
        self.pending = None;
        self.seq += 1;
        self.active = None;
        if let Some(last) = &mut self.last {
            last.state = Outcome::Cleared;
        }
    }

    pub(super) fn advance_picture(&mut self) {
        self.weather.reset();
        if self.active.is_some() || self.pending.is_some() {
            self.stop();
        }
        self.last = None;
    }

    pub(super) fn move_camera(&mut self, geometry: &share::scene::Geometry) {
        // Offscreen details have no public coordinates. Keep the original
        // activation and deadline in case the camera returns in time.
        if let Some(active) = &mut self.active
            && active.cue.family() == Some(scenes::VisualFamily::Highlight)
        {
            active.projected = geometry.highlights.get(&active.cue.id).cloned();
        }
    }

    pub(super) fn expire(&mut self, now: u64) {
        self.weather.expire(now);
        if self.active.as_ref().is_some_and(|a| now >= a.end) {
            self.active = None;
            if let Some(last) = &mut self.last
                && last.state == Outcome::Pending
            {
                last.state = Outcome::Missed;
            }
        }
    }

    // The current receipt is independent of the picture receipt. Keep the
    // last outcome after a short cue ends so the GM's next status sees it.
    fn painted(&self) -> bool {
        self.last
            .as_ref()
            .is_some_and(|last| last.state == Outcome::Painted)
    }

    pub(super) fn receipt_wait(&self) -> Duration {
        if self.weather.waiting() || (self.active.is_some() && !self.painted()) {
            Duration::from_millis(100)
        } else if self.active.as_ref().is_some_and(|a| a.cue.card())
            || self.weather.artwork().is_some()
        {
            // Check a portrait or import even if the base picture is idle.
            Duration::from_secs(1)
        } else {
            POLL
        }
    }

    pub(super) fn output_key(&self) -> (u64, bool, u64) {
        (self.seq, self.active.is_some(), self.weather.seq)
    }

    pub(super) fn card_asset(&self, seq: u64) -> Option<Arc<Value>> {
        let active = self.active.as_ref()?;
        (self.seq == seq && active.cue.card() && playback::clock() < active.end)
            .then(|| active.projected.clone())?
    }

    pub(super) fn artwork_asset(&self, seq: u64) -> Option<Bytes> {
        self.weather.asset(seq)
    }

    pub(super) fn monitor(&self, level: u8, artwork_valid: bool) -> Value {
        self.project(None, true, level, artwork_valid)
    }

    fn wire(&self, received: Option<u64>) -> Value {
        self.project(received, false, self.weather.recipe_level, true)
    }

    fn project(
        &self,
        received: Option<u64>,
        separate_card: bool,
        level: u8,
        artwork_valid: bool,
    ) -> Value {
        let now = playback::clock();
        let mut packet = json!({"seq":self.seq,"nowMs":now});
        if self.weather.supported {
            packet["weather"] = self.weather.wire(now, level, artwork_valid);
        }
        if let Some(active) = &self.active
            && now < active.end
        {
            packet["startMs"] = json!(active.start);
            packet["endMs"] = json!(active.end);
            let cue = &active.cue;
            if let Some(projected) = &active.projected {
                // Acknowledged cards need only the clock on subsequent polls.
                packet["cue"] = if cue.card() && separate_card {
                    let mut fields = serde_json::Map::new();
                    for (key, value) in projected.as_object().into_iter().flatten() {
                        if key != "data" {
                            fields.insert(key.clone(), value.clone());
                        }
                    }
                    fields.insert("visualSeq".into(), json!(self.seq));
                    Value::Object(fields)
                } else if cue.card() && received == Some(self.seq) {
                    json!({"kind":cue.kind})
                } else {
                    projected.as_ref().clone()
                };
                return packet;
            }
            if let Some(effect) = share::scene::visual::simple_visual(cue) {
                packet["cue"] = effect;
            } else if cue.family() == Some(scenes::VisualFamily::Highlight) {
                packet["hiddenFocus"] = json!(true);
            }
        }
        packet
    }
}

// The visual sequence can change without the base picture changing. Check
// that exact occurrence off-lock, then ignore it if another cue won the race.
pub(super) struct VisualCheck {
    seq: u64,
    card: Option<VisualCue>,
    weather_seq: u64,
    artwork: Option<VisualCue>,
}

impl VisualCheck {
    pub(super) fn matches(&self, state: &State) -> bool {
        self.seq == state.seq && self.weather_seq == state.weather.seq
    }

    pub(super) fn valid(&self, state: &AppState, item: &Presentation) -> bool {
        Self::approved(self.card.as_ref(), state, item)
    }

    pub(super) fn artwork_valid(&self, state: &AppState, item: &Presentation) -> bool {
        Self::approved(self.artwork.as_ref(), state, item)
    }

    fn approved(cue: Option<&VisualCue>, state: &AppState, item: &Presentation) -> bool {
        let Some(cue) = cue else { return true };
        let Some(picture) = &item.picture else {
            return false;
        };
        item.card_approvals.get(&cue.id).is_some_and(|approval| {
            share::scene::visual::visual_approval(state, &picture.scene, cue)
                .is_ok_and(|proof| &proof == approval)
        })
    }
}

impl Session {
    // Expiry, replacement, revocation and picture changes all end a link.
    // Ordinary polls and receipts need no scan of the audio channels.
    pub(super) fn update_visual(&mut self, update: impl FnOnce(&mut Self)) {
        let before = self.visual.playing();
        update(self);
        if self.visual.playing() != before && self.playback.release_visual_sounds(&self.visual) {
            self.changed.send_replace(());
        }
    }

    pub(super) fn revoke_card(&mut self, kind: &str, id: &str) {
        if let Some(item) = &mut self.item
            && let Some(pic) = &item.picture
        {
            for cue in &pic.scene.visual_cues {
                if (cue.kind == kind || kind == "image" && cue.has_artwork())
                    && cue.source_id.as_deref() == Some(id)
                {
                    Arc::make_mut(&mut item.card_approvals).remove(&cue.id);
                }
            }
        }
        if kind == "image" {
            self.update_visual(|s| {
                if s.visual.weather.revoke(id) {
                    s.changed.send_replace(());
                }
            });
        }
        if self
            .visual
            .active
            .as_ref()
            .is_some_and(|a| a.cue.kind == kind && a.cue.source_id.as_deref() == Some(id))
        {
            self.update_visual(|s| s.visual.stop());
            self.changed.send_replace(());
        }
    }

    fn unavailable_visual(&self, cue: &VisualCue) -> Option<&'static str> {
        if !self.visual.supports(cue) {
            return Some("Update this display for this effect.");
        }
        if (cue.card() || cue.shows_artwork())
            && !self
                .item
                .as_ref()
                .is_some_and(|p| p.card_approvals.contains_key(&cue.id))
        {
            return Some("Approve the picture and show the scene again.");
        }
        None
    }

    fn visual_busy(&self) -> bool {
        self.revealing || self.playback.switching()
    }

    pub(super) fn visual_summary(&self) -> Summary {
        let now = playback::clock();
        let picture = self.item.as_ref().and_then(|i| i.picture.as_ref());
        let current = &self.visual;
        let visual_cues = picture
            .into_iter()
            .flat_map(|p| &p.scene.visual_cues)
            .map(|cue| {
                let speaker = cue
                    .track_id
                    .as_ref()
                    .map_or(Ok(false), |id| self.playback.linked_speaker(id));
                let mut button = cue.clone();
                button.recipe = None;
                if cue.recipe.is_some() {
                    button.source_id = None;
                }
                CueSummary {
                    recipe_level: cue.recipe.as_ref().map(|r| r.version),
                    cue: button,
                    speaker: speaker.unwrap_or(false),
                    unavailable_sound: speaker.err(),
                    unavailable_visual: self.unavailable_visual(cue),
                }
            })
            .collect();
        let visual_cue = current
            .active
            .as_ref()
            .zip(current.last.as_ref())
            .map(|(a, last)| ActiveSummary {
                id: a.cue.id.clone(),
                group_id: a.origin.group(&a.cue).map(str::to_owned),
                request_id: last.request_id.clone(),
                painted: current.painted(),
                remaining_ms: Some(a.end.saturating_sub(now).min(u64::from(a.cue.duration_ms))),
            });
        Summary {
            presentation_id: self
                .item
                .as_ref()
                .filter(|i| i.picture.is_some())
                .map(|i| i.occurrence.clone()),
            visual_cues_v1: current.supported,
            visual_cues_v2: current.enhanced,
            weather_seq: current.weather.supported.then_some(current.weather.seq),
            weather_version: current.weather.layered.then_some(current.weather.version),
            recipe_level: current
                .weather
                .layered
                .then_some(current.weather.recipe_level),
            weather_failure: current.weather.failure.clone(),
            weather_cue: current.weather.summary(now),
            weather_cues: current.weather.layers(now),
            weather_result: current.weather.last.clone(),
            visual_seq: current.seq,
            visual_cues,
            visual_cue_groups: picture
                .map(|p| p.scene.visual_cue_groups.clone())
                .unwrap_or_default(),
            visual_cue,
            visual_result: current.last.clone(),
            visual_busy: self.visual_busy(),
        }
    }

    pub(super) fn queue_visual(&mut self, event: CueEvent) {
        if self.visual.supported
            && !self.background
            && !self.visual.manual_active()
            && let Some(cue) = self
                .item
                .as_ref()
                .and_then(|item| item.picture.as_ref())
                .and_then(|p| {
                    p.scene
                        .visual_cues
                        .iter()
                        .find(|cue| cue.cue_event == Some(event))
                })
            && self.unavailable_visual(cue).is_none()
        {
            self.visual.pending = Some((cue.clone(), playback::clock() + 5000));
        }
    }

    pub(super) fn observe_visual(&mut self, req: &Poll) {
        self.update_visual(|s| s.apply_visual_report(req));
    }

    fn apply_visual_report(&mut self, req: &Poll) {
        self.visual.supported = req.visual_seq.is_some();
        self.visual.enhanced = self.visual.supported && req.visual_v2;
        self.visual.weather.configure(self.visual.enhanced, req);
        let lost_support = self
            .visual
            .active
            .as_ref()
            .is_some_and(|a| !self.visual.supports(&a.cue));
        if req.background
            || !self.visual.supported
            || lost_support
            // A camera update resets sent before delivery. Losing the
            // already confirmed predecessor still ends its effects.
            || (req.ack.is_none() && (self.sent.is_some() || self.source_confirmed))
        {
            if self.visual.active.is_some()
                || self.visual.pending.is_some()
                || self.visual.weather.running()
            {
                self.visual.advance_picture();
                self.changed.send_replace(());
            }
            return;
        }
        if req.ack != Some(self.revision) || self.sent != req.ack || self.phase != Phase::Connected
        {
            return;
        }
        let now = playback::clock();
        self.visual.weather.observe(req, now);
        if let Some((cue, deadline)) = self.visual.pending.take()
            && now < deadline
            && !self.visual_busy()
            && !self.visual.manual_active()
            && self.unavailable_visual(&cue).is_none()
        {
            let at = now + playback::LEAD_MS;
            let id = Uuid::new_v4().to_string();
            if cue.weather() && self.visual.weather.layered {
                self.visual.weather.start(
                    cue,
                    at,
                    id,
                    weather::Mode::Timed,
                    None,
                    Origin::Automatic,
                );
            } else {
                self.visual.start(cue, id, at, Origin::Automatic, None);
            }
        }
        if req.visual_seq == Some(self.visual.seq)
            && req.visual_painted == req.visual_seq
            && self
                .visual
                .active
                .as_ref()
                .is_some_and(|a| now >= a.start && now < a.end)
            && let Some(last) = &mut self.visual.last
        {
            last.state = Outcome::Painted;
        }
    }

    fn can_receive_visual(&self, req: &Poll) -> bool {
        !req.background
            && req.visual_seq.is_some()
            && req.ack == Some(self.revision)
            && self.ack == req.ack
            && self.phase == Phase::Connected
            && self.item.as_ref().is_some_and(|i| i.picture.is_some())
    }

    pub(super) fn visual_changed(&self, req: &Poll) -> bool {
        self.can_receive_visual(req)
            && (req.visual_seq != Some(self.visual.seq)
                || (self.visual.weather.supported
                    && req.weather_seq != Some(self.visual.weather.seq)))
    }

    pub(super) fn visual_reply(&self, token: &str, req: &Poll, now: Instant) -> Option<Value> {
        if !self.can_receive_visual(req)
            || self.token.as_deref() != Some(token)
            || now >= self.lease?
        {
            return None;
        }
        // A TV needs one more poll after the scheduled paint to return its
        // receipt. Don't rescan a campaign every 100 ms waiting for that poll.
        // Let changed pointer and playback sequences through first.
        if !self.visual_changed(req)
            && ((!self.visual.weather.waiting()
                && (self.visual.active.is_none() || self.visual.painted()))
                || self.pointer_wait(req, now).is_zero())
        {
            return None;
        }
        // A clear must get through even while waiting for a redraw, a media
        // switch or the next file check. A new effect must never bypass one.
        let visual_changed = req.visual_seq != Some(self.visual.seq);
        let weather_changed =
            self.visual.weather.supported && req.weather_seq != Some(self.visual.weather.seq);
        let clear_only = (visual_changed || weather_changed)
            && (!visual_changed || self.visual.active.is_none())
            && (!weather_changed || !self.visual.weather.running());
        // When clearing also stopped a voice, send the revised mix in the
        // same frame. A redraw or pending Show can still take the fast clear.
        if clear_only
            && !self.visual_busy()
            && self.playback.needs_update(req.playback.as_ref(), false)
        {
            return None;
        }
        if !clear_only
            && (self.visual_busy()
                || now >= self.next_check?
                || !self.playback.can_send_pointer(req.playback.as_ref()))
        {
            return None;
        }
        // Resolve new source-backed effects only on the checked delivery path.
        if weather_changed && self.visual.weather.artwork().is_some() {
            return None;
        }
        if req.visual_seq != Some(self.visual.seq)
            && self
                .visual
                .active
                .as_ref()
                .is_some_and(|a| a.projected.is_some())
        {
            return None;
        }
        Some(
            json!({"state":"visual","revision":self.revision,"visual":self.visual.wire(req.visual_seq)}),
        )
    }

    pub(super) fn attach_visual(
        &mut self,
        frame: &mut Value,
        req: &Poll,
        check: &VisualCheck,
        valid: bool,
        artwork_valid: bool,
        checking: Instant,
    ) {
        if req.visual_seq.is_none() || req.background {
            return;
        }
        if (self.visual.seq != check.seq && self.visual.active.is_some())
            || (self.visual.weather.seq != check.weather_seq
                && self.visual.weather.artwork().is_some())
        {
            // The next poll immediately sees the new sequence.
            return;
        }
        if self.visual.seq == check.seq
            && let Some(card) = &check.card
        {
            if !valid {
                if let Some(id) = &card.source_id {
                    self.revoke_card(&card.kind, id);
                }
            } else {
                self.next_check = Some(checking + Duration::from_secs(1));
            }
        }
        if self.visual.weather.seq == check.weather_seq
            && let Some(art) = &check.artwork
        {
            if !artwork_valid {
                if let Some(id) = &art.source_id {
                    self.revoke_card("image", id);
                }
            } else {
                self.next_check = Some(checking + Duration::from_secs(1));
            }
        }
        frame["visual"] = self.visual.wire(req.visual_seq);
    }
}
