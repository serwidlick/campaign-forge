//! Transient overlays belong to one confirmed picture on a single receiver.
//! The host owns deadlines. A receipt or an overlay poll never grants a lease.
use super::*;
use scenes::{CueEvent, VisualCue};

mod active;
mod control;
use active::{Active, Projection};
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
    seq: u64,
    pub(super) end_ms: Option<u64>,
}

impl SoundLink {
    pub(super) fn replaced_by(self, state: &State, incoming: &[VisualCue]) -> bool {
        state
            .active
            .iter()
            .any(|a| a.seq == self.seq && incoming.iter().any(|c| c.id == a.cue.id))
    }

    pub(super) fn active(self, state: &State) -> bool {
        state.active.iter().any(|a| a.seq == self.seq)
    }
}

// Reserve a sequence for each member in scene order, including silent cues.
#[derive(Clone)]
pub(super) struct LinkedTrack {
    pub(super) id: String,
    offset: u64,
    duration_ms: Option<u32>,
}

impl LinkedTrack {
    pub(super) fn link(&self, state: &State, at: u64) -> SoundLink {
        SoundLink {
            seq: state.seq + self.offset,
            end_ms: self.duration_ms.map(|ms| at + u64::from(ms)),
        }
    }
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
    seq: u64,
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
    seq: u64,
    id: String,
    request_id: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    sound: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Removal {
    Expired,
    VisualFailure,
    SoundFailure,
}

// Keep final receipts through later requests and short expiries. Active
// rows already carry their own paint status, so only retirements go here.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Retired {
    seq: u64,
    id: String,
    request_id: String,
    state: Outcome,
}

impl Active {
    fn retire(&self, state: Outcome) -> Retired {
        Retired {
            seq: self.seq,
            id: self.cue.id.clone(),
            request_id: self.request_id.clone(),
            state,
        }
    }
}

#[derive(Default)]
pub(super) struct State {
    pub(super) supported: bool,
    seq: u64,
    pending: Vec<(VisualCue, u64)>,
    retired: std::collections::VecDeque<Retired>,
    // Bounded by the 12 distinct cue IDs in the confirmed scene.
    active: Vec<Active>,
    last: Option<ResultSummary>,
    failures: Vec<Failure>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    #[serde(skip_serializing_if = "Option::is_none")]
    presentation_id: Option<String>,
    visual_seq: u64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    keep_visuals: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_visuals: Option<Vec<ActiveSummary>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_failures: Vec<Failure>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_receipts: Vec<Retired>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_cues: Vec<CueSummary>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    visual_cue_groups: Vec<scenes::VisualCueGroup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visual_result: Option<ResultSummary>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    visual_busy: bool,
}

impl State {
    fn supports(&self, cue: &VisualCue) -> bool {
        self.supported && cue.version().is_some()
    }

    fn manual_active(&self, id: &str) -> bool {
        self.active
            .iter()
            .any(|a| a.origin != Origin::Automatic && a.cue.id == id)
    }

    fn start(
        &mut self,
        cue: VisualCue,
        request_id: String,
        start: u64,
        origin: Origin,
        projection: Option<Projection>,
        hold: bool,
    ) {
        self.seq += 1;
        self.stop_where(|a| a.cue.id == cue.id);
        self.failures.retain(|f| f.id != cue.id);
        self.pending.retain(|(pending, _)| pending.id != cue.id);
        self.active.push(Active {
            seq: self.seq,
            start,
            end: (!(hold && cue.weather())).then_some(start + u64::from(cue.duration_ms)),
            cue,
            origin,
            projection,
            request_id: request_id.clone(),
            painted: false,
        });
        self.last = Some(ResultSummary {
            request_id,
            state: Outcome::Pending,
        });
    }

    pub(super) fn advance_picture(&mut self) {
        if !self.active.is_empty() || !self.pending.is_empty() {
            self.seq += 1;
        }
        self.active.clear();
        self.pending.clear();
        self.retired.clear();
        self.last = None;
        self.failures.clear();
    }

    fn waiting(&self) -> bool {
        self.active.iter().any(|a| !a.painted)
    }

    fn observe(&mut self, req: &Poll, now: u64) {
        let (Some(snapshot), Some(painted)) = (req.visual_seq, &req.visual_layers) else {
            return;
        };
        if snapshot > self.seq {
            return;
        }
        // A different member may have changed the enclosing snapshot while
        // this report was travelling. Only accept plays the TV could see.
        self.remove_unavailable(Removal::VisualFailure, |a| {
            a.seq <= snapshot && req.visual_failed.contains(&a.seq)
        });
        for a in &mut self.active {
            if a.seq <= snapshot
                && !a.painted
                && now >= a.start
                && !a.expired(now)
                && painted.contains(&a.seq)
            {
                a.painted = true;
            }
        }
        if let Some(last) = &mut self.last
            && last.state == Outcome::Pending
            && self
                .active
                .iter()
                .all(|a| a.request_id != last.request_id || a.painted)
        {
            last.state = Outcome::Painted;
        }
    }

    pub(super) fn expire(&mut self, now: u64) {
        self.remove_unavailable(Removal::Expired, |a| a.expired(now));
    }

    fn stop_where(&mut self, remove: impl Fn(&Active) -> bool) {
        self.active.retain(|a| {
            if !remove(a) {
                return true;
            }
            let outcome = if a.painted {
                Outcome::Painted
            } else {
                Outcome::Cleared
            };
            self.retired.push_back(a.retire(outcome));
            false
        });
        self.trim_receipts();
    }

    fn trim_receipts(&mut self) {
        while self.retired.len() > 48 {
            self.retired.pop_front();
        }
    }

    fn remove_unavailable(&mut self, reason: Removal, remove: impl Fn(&Active) -> bool) {
        let before = self.active.len();
        self.active.retain(|a| {
            if !remove(a) {
                return true;
            }
            let missed = !a.painted || reason != Removal::Expired;
            if missed {
                self.failures.push(Failure {
                    seq: a.seq,
                    id: a.cue.id.clone(),
                    request_id: a.request_id.clone(),
                    sound: reason == Removal::SoundFailure,
                });
                if let Some(last) = &mut self.last
                    && last.request_id == a.request_id
                {
                    last.state = Outcome::Missed;
                }
            }
            self.retired.push_back(a.retire(if missed {
                Outcome::Missed
            } else {
                Outcome::Painted
            }));
            false
        });
        if self.active.len() != before {
            self.trim_receipts();
            self.seq += 1;
        }
    }

    pub(super) fn receipt_wait(&self) -> Duration {
        if self.waiting() {
            Duration::from_millis(100)
        } else if self
            .active
            .iter()
            .any(|a| a.cue.card() || a.cue.shows_artwork())
        {
            Duration::from_secs(1)
        } else {
            POLL
        }
    }

    pub(super) fn output_key(&self) -> u64 {
        self.seq
    }

    pub(super) fn check(&self) -> VisualCheck {
        VisualCheck {
            seq: self.seq,
            assets: self
                .active
                .iter()
                .filter(|a| a.cue.card() || a.cue.shows_artwork())
                .map(|a| (a.seq, a.cue.clone()))
                .collect(),
        }
    }
}

// Source checks happen off-lock. Never use a check for an older snapshot
// to authorise a new occurrence or revoke a later replacement.
pub(super) struct VisualCheck {
    seq: u64,
    assets: Vec<(u64, VisualCue)>,
}

impl VisualCheck {
    pub(super) fn matches(&self, state: &State) -> bool {
        self.seq == state.seq
    }

    pub(super) fn valid(&self, state: &AppState, item: &Presentation, seq: u64) -> bool {
        let Some(picture) = &item.picture else {
            return false;
        };
        let Some((_, cue)) = self.assets.iter().find(|(id, _)| *id == seq) else {
            return false;
        };
        item.card_approvals.get(&cue.id).is_some_and(|expected| {
            share::scene::visual::visual_approval(state, &picture.scene, cue)
                .is_ok_and(|p| p == *expected)
        })
    }

    pub(super) fn blocked(&self, state: &AppState, item: &Presentation) -> Vec<String> {
        if self.assets.is_empty() {
            return vec![];
        }
        let picture = item.picture.as_ref();
        let approvals = share::scene::visual::approvals(
            state,
            self.assets
                .iter()
                .map(|(_, c)| c)
                .filter(|c| picture.is_some_and(|p| p.scene.visual_cues.contains(c))),
        );
        self.assets
            .iter()
            .map(|(_, c)| c)
            .filter(|c| {
                !item
                    .card_approvals
                    .get(&c.id)
                    .is_some_and(|expected| approvals.get(&c.id) == Some(expected))
            })
            .map(|c| c.id.clone())
            .collect()
    }
}

impl Session {
    // Expiry, replacement, revocation and picture changes all end a link.
    // Ordinary polls and receipts need no scan of the audio channels.
    pub(super) fn update_visual(&mut self, update: impl FnOnce(&mut Self)) {
        let before = self.visual.seq;
        update(self);
        if self.visual.seq != before && self.playback.release_visual_sounds(&self.visual) {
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
        self.update_visual(|s| {
            let seq = s.visual.seq;
            s.visual.remove_unavailable(Removal::VisualFailure, |a| {
                (a.cue.kind == kind || kind == "image" && a.cue.shows_artwork())
                    && a.cue.source_id.as_deref() == Some(id)
            });
            if seq != s.visual.seq {
                s.changed.send_replace(());
            }
        });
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
                    cue: button,
                    speaker: speaker.unwrap_or(false),
                    unavailable_sound: speaker.err(),
                    unavailable_visual: self.unavailable_visual(cue),
                }
            })
            .collect();
        Summary {
            presentation_id: self
                .item
                .as_ref()
                .filter(|i| i.picture.is_some())
                .map(|i| i.occurrence.clone()),
            active_visuals: current
                .supported
                .then(|| current.active.iter().map(|a| a.summary(now)).collect()),
            visual_failures: current.failures.clone(),
            visual_receipts: current.retired.iter().cloned().collect(),
            visual_seq: current.seq,
            keep_visuals: self.keeps_visuals(),
            visual_cues,
            visual_cue_groups: picture
                .map(|p| p.scene.visual_cue_groups.clone())
                .unwrap_or_default(),
            visual_result: current.last.clone(),
            visual_busy: self.visual_busy(),
        }
    }

    pub(super) fn queue_visual(&mut self, event: CueEvent) {
        if self.visual.supported
            && !self.background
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
            if self.visual.manual_active(&cue.id) {
                return;
            }
            self.visual
                .pending
                .retain(|(old, _)| old.cue_event != Some(event));
            self.visual
                .pending
                .push((cue.clone(), playback::clock() + 5000));
        }
    }

    pub(super) fn observe_visual(&mut self, req: &Poll) {
        self.update_visual(|s| s.apply_visual_report(req));
    }

    fn apply_visual_report(&mut self, req: &Poll) {
        self.visual.supported = req.visual_seq.is_some() && req.visual_layers.is_some();
        if req.background
            || !self.visual.supported
            || (req.ack.is_none() && (self.sent.is_some() || self.source_confirmed))
        {
            if !self.visual.active.is_empty()
                || !self.visual.pending.is_empty()
                || self.visual.last.is_some()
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
        let failed = self.playback.failed_visual_links(req.playback.as_ref());
        if !failed.is_empty() {
            self.visual.remove_unavailable(Removal::SoundFailure, |a| {
                failed.iter().any(|link| link.seq == a.seq)
            });
        }
        self.visual.observe(req, now);
        if !self.visual_busy() {
            let at = now + playback::LEAD_MS;
            for (cue, deadline) in std::mem::take(&mut self.visual.pending) {
                if now < deadline
                    && !self.visual.manual_active(&cue.id)
                    && self.unavailable_visual(&cue).is_none()
                {
                    self.visual.start(
                        cue,
                        Uuid::new_v4().to_string(),
                        at,
                        Origin::Automatic,
                        None,
                        false,
                    );
                }
            }
        }
    }

    fn can_receive_visual(&self, req: &Poll) -> bool {
        !req.background
            && req.visual_seq.is_some()
            && req.visual_layers.is_some()
            && req.ack == Some(self.revision)
            && self.ack == req.ack
            && self.phase == Phase::Connected
            && self.item.as_ref().is_some_and(|i| i.picture.is_some())
    }

    pub(super) fn visual_changed(&self, req: &Poll) -> bool {
        self.can_receive_visual(req) && req.visual_seq != Some(self.visual.seq)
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
            && (!self.visual.waiting() || self.pointer_wait(req, now).is_zero())
        {
            return None;
        }
        let clear_only = self.visual_changed(req) && self.visual.active.is_empty();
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
        if self.visual_changed(req) && self.visual.active.iter().any(|a| a.projection.is_some()) {
            return None;
        }
        Some(json!({"state":"visual","revision":self.revision,"visual":self.visual.wire()}))
    }

    pub(super) fn attach_visual(
        &mut self,
        frame: &mut Value,
        req: &Poll,
        check: &VisualCheck,
        blocked: &[String],
        checking: Instant,
    ) -> Result<(), String> {
        if req.visual_layers.is_none() || req.visual_seq.is_none() || req.background {
            return Ok(());
        }
        if !check.matches(&self.visual) {
            // A camera update must carry the surviving plays. Omitting the
            // snapshot would clear them permanently on a receiver that has
            // already consumed those sequences. Retry with fresh approvals.
            if !self.visual.active.is_empty() {
                return Err(STALE.into());
            }
        } else if !check.assets.is_empty() {
            for (_, cue) in &check.assets {
                if blocked.contains(&cue.id)
                    && let Some(id) = &cue.source_id
                {
                    self.revoke_card(
                        if cue.shows_artwork() {
                            "image"
                        } else {
                            &cue.kind
                        },
                        id,
                    );
                }
            }
            self.next_check = Some(checking + Duration::from_secs(1));
        }
        frame["visual"] = self.visual.wire();
        Ok(())
    }
}
