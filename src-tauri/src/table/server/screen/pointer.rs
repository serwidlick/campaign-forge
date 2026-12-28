//! Ephemeral scene coordinates for the already approved public picture.
//! A pointer update never changes a frame key, a receipt or a display lease.
use super::*;
use std::collections::VecDeque;

const LIFETIME: Duration = Duration::from_secs(2);
const MAX_PINGS: usize = 12;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Tool {
    Pointer,
    Ink,
    Ping,
    Timer,
}

impl Tool {
    fn for_mark(mark: Option<&Mark>) -> Self {
        match mark {
            Some(Mark::Ink { .. }) => Self::Ink,
            Some(Mark::Ping {}) => Self::Ping,
            Some(Mark::Timer { .. }) => Self::Timer,
            None => Self::Pointer,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Sample {
    Send { seq: u64, id: String },
    Renew,
    Release,
}

// This host-only grant is deliberately separate from the live layout
// session. The binding is a digest of the authenticated GM, picture and
// exact audience. A random activation prevents stale clears on that picture.
#[derive(Clone)]
struct Grant {
    activation: String,
    // During a live paint the old timer can still be displayed, but
    // neither picture accepts input until the new binding is confirmed.
    binding: Option<String>,
    group_revision: Option<u64>,
    dimensions: Option<[u32; 2]>,
    tool: Tool,
    last_sample: u64,
    expires: Instant,
}

#[derive(Clone, Deserialize)]
pub(super) struct LiveTimer {
    target: usize,
    proof: String,
}

impl LiveTimer {
    // A group update can include a private timer on just one TV. Never widen
    // the timer audience or take a subset of a group grant.
    fn audience<'a>(&self, moving: &'a [usize]) -> Option<&'a [usize]> {
        if self.target == 0 {
            return Some(moving);
        }
        let i = moving.iter().find(|&&i| i + 1 == self.target)?;
        Some(std::slice::from_ref(i))
    }
}

/// Only pass a literal RGB colour to the display, never a CSS expression.
#[derive(Clone, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Color(String);

impl TryFrom<String> for Color {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() == 7
            && value.starts_with('#')
            && value[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            Ok(Self(value))
        } else {
            Err("Choose a six-digit RGB colour.")
        }
    }
}

/// Accept only bounded marks, never arbitrary text, paths or HTML.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Mark {
    Ping {},
    Ink { path: Vec<[f64; 2]> },
    Timer { seconds: u16 },
}

impl Mark {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Ping {} => true,
            Self::Ink { path } => {
                (1..=48).contains(&path.len())
                    && path.iter().flatten().all(|n| (0.0..=1.0).contains(n))
            }
            Self::Timer { seconds } => (1..=3600).contains(seconds),
        }
    }
}

#[derive(Clone)]
struct Ping {
    seq: u64,
    sample_id: Option<String>,
    point: [f64; 2],
    color: Option<Color>,
    expires: Instant,
}

#[derive(Clone, Default)]
pub(super) struct Pointer {
    pub(super) seq: u64,
    grant: Option<Grant>,
    sample_id: Option<String>,
    point: Option<[f64; 2]>,
    color: Option<Color>,
    expires: Option<Instant>,
    mark: Option<Mark>,
    pings: VecDeque<Ping>,
}

impl Pointer {
    pub(super) fn json(&self) -> Value {
        self.json_at(Instant::now())
    }

    pub(super) fn json_at(&self, now: Instant) -> Value {
        let mut result = json!({"seq":self.seq,"point":self.point});
        if let Some(id) = &self.sample_id {
            result["sampleId"] = json!(id);
        }
        if let Some(color) = &self.color {
            result["color"] = json!(color);
        }
        if let Some(mark) = &self.mark {
            result["mark"] = json!(mark);
            result["remainingMs"] = json!(self.expires.map_or(0, |until| {
                until.saturating_duration_since(now).as_millis()
            }));
            // Each ping is sent only in the bounded snapshot. A slow poll
            // can recover clicks without restarting previously drawn rings.
            if matches!(mark, Mark::Ping {}) {
                result = json!({"seq":self.seq,"mark":mark});
                result["pings"] = Value::Array(
                    self.pings
                        .iter()
                        .filter_map(|ping| {
                            let left = ping.expires.saturating_duration_since(now).as_millis();
                            if left == 0 {
                                return None;
                            }
                            let mut item =
                                json!({"seq":ping.seq,"point":ping.point,"remainingMs":left});
                            if let Some(id) = &ping.sample_id {
                                item["sampleId"] = json!(id);
                            }
                            if let Some(color) = &ping.color {
                                item["color"] = json!(color);
                            }
                            Some(item)
                        })
                        .collect(),
                );
            }
        }
        result
    }

    pub(super) fn cursor_only(&self) -> Self {
        if self.mark.is_none() {
            self.clone()
        } else {
            Self {
                seq: self.seq + 1,
                ..Self::default()
            }
        }
    }

    pub(super) fn redraw(&self) -> Self {
        // A cursor on an owned picture can only resume after a new proof.
        // Keep the existing unowned, local cursor behaviour.
        if self.grant.is_some() {
            return Self {
                seq: self.seq + 1,
                ..Self::default()
            };
        }
        self.cursor_only()
    }
}

impl Displays {
    pub(super) fn restore_timer(&mut self, kept: Vec<(usize, Pointer)>) {
        let revision = self.group_revision();
        for (i, mut pointer) in kept {
            if let Some(grant) = &mut pointer.grant
                && grant.group_revision.is_some()
            {
                grant.group_revision = Some(revision);
            }
            self.slots[i].pointer = pointer;
        }
    }

    fn tool_targets(&self, slots: &[usize], tool: Tool) -> Result<(), String> {
        let mut show = None;
        for &i in slots {
            let s = &self.slots[i];
            let occurrence = &s.item.as_ref().ok_or(STALE)?.occurrence;
            if s.playback.switching() || s.background || s.dimensions.is_none() {
                return Err(format!("Wait for Screen {} to confirm the scene.", i + 1));
            }
            if show
                .replace(occurrence)
                .is_some_and(|old| old != occurrence)
            {
                return Err(format!(
                    "Screen {} is showing a different presentation.",
                    i + 1
                ));
            }
            if tool != Tool::Pointer && !s.table_marks {
                return Err(format!("Screen {} does not support this tool.", i + 1));
            }
        }
        Ok(())
    }

    pub(super) fn begin_tool(
        &mut self,
        slots: &[usize],
        cmd: &Command,
        binding: String,
        now: Instant,
    ) -> Result<String, String> {
        let tool = cmd.tool.ok_or(STALE)?;
        self.tool_targets(slots, tool)?;
        // Validate every slot before reserving any of them.
        for &i in slots {
            if self.slots[i].pointer.grant.is_some() {
                return Err(format!(
                    "A live tool is already in use on Screen {}.",
                    i + 1
                ));
            }
        }
        let id = Uuid::new_v4().to_string();
        let group_revision = (cmd.target == Some(0)).then(|| self.group_revision());
        for &i in slots {
            let s = &mut self.slots[i];
            s.pointer.grant = Some(Grant {
                activation: id.clone(),
                binding: Some(binding.clone()),
                group_revision,
                dimensions: s.dimensions,
                tool,
                last_sample: 0,
                expires: now + LIFETIME,
            });
        }
        Ok(id)
    }

    // A group cannot shrink to the surviving TVs after a split. Stop the
    // rest on the next host interaction even if the GM never reconnects.
    pub(super) fn expire_tools(&mut self, now: Instant) {
        let revision = self.group_revision();
        let stale = |s: &Session, grant: &Grant| {
            grant.expires <= now
                || s.dimensions != grant.dimensions
                || (grant.tool != Tool::Pointer && !s.table_marks)
                || s.background
                || s.playback.switching()
                || (grant.binding.is_some() && s.ack != Some(s.revision))
        };
        let group = self
            .slots
            .iter()
            .find_map(|s| s.pointer.grant.as_ref()?.group_revision);
        let lost_group = group.is_some_and(|g| {
            g != revision
                || self.slots.iter().any(|s| {
                    s.phase == Phase::Connected
                        && s.pointer
                            .grant
                            .as_ref()
                            .is_none_or(|grant| grant.group_revision != group || stale(s, grant))
                })
        });
        for s in &mut self.slots {
            if s.pointer.grant.as_ref().is_some_and(|grant| {
                stale(s, grant) || (lost_group && grant.group_revision.is_some())
            }) {
                s.release_tool(now);
            }
        }
    }
}

impl ScreenHub {
    // Only this GM's exact timer can cross a live paint. The original
    // sample and ownership deadlines continue through the paint.
    pub(super) fn carry_timer(
        &self,
        displays: &Displays,
        moving: &[usize],
        owner: Option<&Controller>,
        cmd: &Command,
        item: &Presentation,
    ) -> Option<Vec<(usize, Pointer)>> {
        let timer = cmd.timer.as_ref()?;
        if cmd.target != Some(0) && (timer.target == 0 || displays.splits_show(*moving.first()?)) {
            return None;
        }
        let slots = timer.audience(moving)?;
        let (old, binding) = self
            .confirmed_picture(displays, slots, timer.target, owner)
            .ok()?;
        let next = item.picture.as_deref()?;
        let can_carry = if cmd.scene_step.is_some() {
            // The host applied a validated turn or day step. Only the
            // temporary Show state may differ from the confirmed scene.
            old.scene == next.scene && old.show != next.show
        } else {
            matches!(
                old.change(next),
                Some(change::Change::Camera | change::Change::Value)
            )
        };
        if !can_carry {
            return None;
        }
        let mut kept = Vec::with_capacity(slots.len());
        for &i in slots {
            let mut pointer = displays.slots[i].pointer.clone();
            let grant = pointer.grant.as_mut()?;
            if grant.tool != Tool::Timer
                || grant.activation != timer.proof
                || grant.binding.as_ref() != Some(&binding)
            {
                return None;
            }
            grant.binding = None;
            kept.push((i, pointer));
        }
        Some(kept)
    }

    // Called after every moving TV has painted. A competing Show, release,
    // expired grant or lost group must never result in a new activation.
    pub(super) fn confirm_timer(
        &self,
        displays: &mut Displays,
        moving: &[usize],
        owner: Option<&Controller>,
        timer: &LiveTimer,
    ) -> Option<String> {
        let slots = timer.audience(moving)?;
        if !slots.iter().all(|&i| {
            displays.slots[i]
                .pointer
                .grant
                .as_ref()
                .is_some_and(|grant| grant.binding.is_none() && grant.activation == timer.proof)
        }) {
            return None;
        }
        let (_, binding) = self
            .confirmed_picture(displays, slots, timer.target, owner)
            .ok()?;
        let proof = Uuid::new_v4().to_string();
        for &i in slots {
            let grant = displays.slots[i].pointer.grant.as_mut()?;
            grant.binding = Some(binding.clone());
            grant.activation = proof.clone();
            grant.last_sample = 0;
        }
        Some(proof)
    }

    pub(super) fn update_pointer(
        &self,
        state: &AppState,
        cmd: &Command,
        target: usize,
        owner: Option<&Controller>,
    ) -> Result<Status, String> {
        // Reuse the receiver's recent source check while it is current.
        // A file change invalidates that check. Verify off-lock just as the
        // observer does, then revalidate the exact picture before writing.
        let version = state.version();
        let (snapshot, checked) = self.change(|displays, _| {
            let slots = displays.recipients(&self.epoch, cmd, target)?;
            let item = displays.slots[*slots.first().ok_or(STALE)?]
                .item
                .as_ref()
                .filter(|item| item.picture.is_some())
                .ok_or(STALE)?;
            let checked = slots
                .iter()
                .all(|&i| displays.slots[i].checked_picture(version));
            Ok((item.clone(), checked))
        })?;
        if !checked {
            snapshot.verify_sources(state)?;
        }
        self.check_campaign(state)?;
        let _seat = Controller::authorise_presentation(
            state,
            &self.campaign,
            owner,
            snapshot.owner.as_ref(),
        )?;
        self.change(|displays, now| {
            let slots = displays.recipients(&self.epoch, cmd, target)?;
            if version != state.version()
                || slots.iter().any(|&i| {
                    let slot = &displays.slots[i];
                    slot.item.as_ref().is_none_or(|p| {
                        p.occurrence != snapshot.occurrence || p.fingerprint != snapshot.fingerprint
                    })
                })
            {
                return Err(STALE.into());
            }
            let (picture, binding) = self.confirmed_picture(displays, &slots, target, owner)?;
            if picture.live_eligibility() != live_edit::LiveEligibility::Ready {
                return Err(STALE.into());
            }
            let tool = Tool::for_mark(cmd.mark.as_ref());
            displays.tool_targets(&slots, tool)?;
            if cmd
                .point
                .is_some_and(|p| !p.iter().all(|v| (0.0..=1.0).contains(v)))
            {
                return Err("Choose a point inside the scene.".into());
            }
            if let Some(mark) = &cmd.mark
                && (!mark.valid() || cmd.point.is_none())
            {
                return Err("This mark is unavailable on the selected screens.".into());
            }
            let proof = cmd.proof.as_deref().ok_or(STALE)?;
            let sample = cmd.sample.as_ref().ok_or(STALE)?;
            // Check every member before applying a sample to any display.
            for &i in &slots {
                let grant = displays.slots[i].pointer.grant.as_ref().ok_or(STALE)?;
                if grant.binding.as_ref() != Some(&binding) || grant.activation != proof {
                    return Err(STALE.into());
                }
                if let Sample::Send { seq, id } = sample
                    && (*seq <= grant.last_sample
                        || id.len() != 32
                        || !id.bytes().all(|x| x.is_ascii_hexdigit())
                        || (cmd.point.is_some() && grant.tool != tool))
                {
                    return Err(STALE.into());
                }
            }
            for i in slots {
                let s = &mut displays.slots[i];
                let Sample::Send { seq, id } = sample else {
                    if matches!(sample, Sample::Release) {
                        s.release_tool(now);
                    } else {
                        s.pointer.grant.as_mut().ok_or(STALE)?.expires = now + LIFETIME;
                    }
                    continue;
                };
                let grant = s.pointer.grant.as_mut().ok_or(STALE)?;
                grant.last_sample = *seq;
                grant.expires = now + LIFETIME;
                s.apply_mark(
                    cmd.point,
                    cmd.mark.clone(),
                    cmd.color.clone(),
                    Some(id.clone()),
                    now,
                );
            }
            Ok(displays.status(&self.epoch, target))
        })
    }
}

impl Session {
    fn release_tool(&mut self, now: Instant) {
        self.pointer.grant = None;
        if self.pointer.point.is_some() {
            self.set_pointer(None, now);
        }
    }

    pub(super) fn set_pointer(&mut self, point: Option<[f64; 2]>, now: Instant) {
        self.set_mark(point, None, None, now);
    }
    pub(super) fn set_mark(
        &mut self,
        point: Option<[f64; 2]>,
        mark: Option<Mark>,
        color: Option<Color>,
        now: Instant,
    ) {
        self.apply_mark(point, mark, color, None, now);
    }

    fn apply_mark(
        &mut self,
        point: Option<[f64; 2]>,
        mark: Option<Mark>,
        color: Option<Color>,
        sample_id: Option<String>,
        now: Instant,
    ) {
        // Heartbeats have their own sequence so a stationary pointer is
        // refreshed without accumulating a queue of obsolete mouse positions.
        let pointer = &mut self.pointer;
        pointer.seq += 1;
        pointer.sample_id = sample_id;
        pointer.point = point;
        let lifetime = match &mark {
            Some(Mark::Timer { seconds }) => LIFETIME.min(Duration::from_secs(u64::from(*seconds))),
            _ => LIFETIME,
        };
        pointer.expires = point.map(|_| now + lifetime);
        pointer.color = point.and(color);
        pointer.mark = mark;
        if let (Some(Mark::Ping {}), Some(point), Some(expires)) =
            (&pointer.mark, point, pointer.expires)
        {
            if pointer.pings.len() == MAX_PINGS {
                pointer.pings.pop_front();
            }
            pointer.pings.push_back(Ping {
                seq: pointer.seq,
                sample_id: pointer.sample_id.clone(),
                point,
                color: pointer.color.clone(),
                expires,
            });
        } else {
            pointer.pings.clear();
        }
        self.pointer_changed.send_replace(());
    }

    pub(super) fn expire_pointer(&mut self, now: Instant) {
        if self.pointer.expires.is_some_and(|until| now >= until) {
            self.set_pointer(None, now);
        }
    }

    pub(super) fn pointer_wait(&self, req: &Poll, now: Instant) -> Duration {
        let Some(seq) = req.pointer_seq else {
            return POLL;
        };
        if self.item.as_ref().is_none_or(|item| item.picture.is_none()) {
            return POLL;
        }
        if seq != self.pointer.seq {
            return Duration::ZERO;
        }
        self.pointer
            .expires
            .map_or(POLL, |until| until.saturating_duration_since(now))
    }

    pub(super) fn pointer_reply(&self, token: &str, req: &Poll, now: Instant) -> Option<Value> {
        // Recheck after waiting. A Blank, replacement, expired lease or
        // scheduled permission refresh takes precedence over every pointer.
        if req.pointer_seq? == self.pointer.seq
            || self.token.as_deref() != Some(token)
            || self.phase != Phase::Connected
            || self.ack != Some(self.revision)
            || req.ack != self.ack
            || self.item.as_ref()?.picture.is_none()
            || now >= self.lease?
            || now >= self.next_check?
        {
            return None;
        }
        let mut reply = self.pointer.json_at(now);
        reply["state"] = json!("pointer");
        reply["revision"] = json!(self.revision);
        Some(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::server::screen::tests::picture_fixture;

    #[test]
    fn temporary_turn_and_day_steps_carry_only_the_current_timer() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(dir.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let calendar = json!({"calendar":{
            "today":{"day":1,"month":1,"year":1},
            "months":[{"name":"Frost","days":30}]
        }});
        state
            .update_campaign(None, None, Some(serde_json::from_value(calendar).unwrap()))
            .unwrap();
        let encounter = json!({"shared":true,"status":"running","round":1,"turn":0,"combatants":[
            {"showOnScreen":true,"screenName":"Mira"},{"showOnScreen":true,"screenName":"Scout"}
        ]});
        let source = state
            .create_element(
                "encounter",
                "Battle",
                Some(serde_json::from_value(encounter).unwrap()),
            )
            .unwrap();
        let mut current = picture_fixture();
        let mut scene = current.picture.take().unwrap().scene.clone();
        let turn = Uuid::new_v4().to_string();
        let day = Uuid::new_v4().to_string();
        let annotations = scenes::MapAnnotations::default();
        scene.items = serde_json::from_value(json!([
            {"id":turn,"kind":"initiative","sourceId":source.meta.id,
             "fit":"contain","rect":[0,0,0.5,1],"annotations":annotations},
            {"id":day,"kind":"date","fit":"contain","rect":[0.5,0,0.5,1],"annotations":annotations}
        ]))
        .unwrap();
        let (picture, _, proof) = Picture::prepare(&state, &scene).unwrap();
        current.picture = Some(Arc::new(picture));
        current.fingerprint = proof;
        let advance = |old: &Presentation, step: &Value| {
            let step = serde_json::from_value(step.clone()).unwrap();
            let (picture, _, fingerprint) = Picture::prepare_live(
                &state,
                &scene,
                old.picture.as_ref().unwrap(),
                &old.fingerprint,
                false,
                Some(&step),
            )
            .unwrap();
            Presentation {
                picture: Some(Arc::new(picture)),
                fingerprint,
                ..old.clone()
            }
        };
        let next = json!({"kind":"next","id":turn});
        let tomorrow = json!({"kind":"day","id":day});
        let second = advance(&current, &next);
        let third = advance(&second, &tomorrow);
        check_live_timer([current, second, third], [next, tomorrow]);
    }

    #[test]
    fn camera_timer_keeps_the_original_group_and_expiry_until_the_last_paint() {
        check_camera_timer("map", false);
        check_camera_timer("battle", false);
        check_camera_timer("battle", true);
        check_camera_timer("progress", true);
    }

    fn check_camera_timer(kind: &str, mixed: bool) {
        let map = |x: f64| {
            let mut item = picture_fixture();
            let picture = Arc::get_mut(item.picture.as_mut().unwrap()).unwrap();
            if mixed {
                for other in ["map", "initiative"] {
                    picture.scene.items.push(
                        serde_json::from_value(json!({
                            "id":other,"kind":other,"sourceId":"coast","fit":"contain",
                            "annotations":crate::storage::scenes::MapAnnotations::default(),
                            "rect":[0,0,0.5,1]
                        }))
                        .unwrap(),
                    );
                }
            }
            picture.scene.items.push(
                serde_json::from_value(json!({
                    "id":"layer","kind":kind,"sourceId":"coast","fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default(),
                    "rect":[0,0,1,1],"view":{"center":[x,0.5],"zoom":2}
                }))
                .unwrap(),
            );
            if kind == "progress" {
                let counter = picture.scene.items.last_mut().unwrap();
                counter.source_id = None;
                counter.view = None;
                counter.progress = Some(scenes::Progress {
                    value: (x * 10.) as u16,
                    total: 10,
                });
            }
            item
        };
        check_live_timer([map(0.5), map(0.6), map(0.7)], [Value::Null, Value::Null]);
    }

    fn check_live_timer([first, next, last]: [Presentation; 3], steps: [Value; 2]) {
        let now = Instant::now();
        let hub = ScreenHub {
            epoch: "host".into(),
            campaign: Default::default(),
            source_edits: Mutex::new(()),
            displays: Mutex::new(Displays::new(now)),
            connecting: watch::channel(false).0,
        };
        let mut displays = Displays::new(now);
        let both = &[0, 1];
        for s in &mut displays.slots[..2] {
            s.phase = Phase::Connected;
            s.present(&first, false, now);
            s.dimensions = Some([1280, 720]);
            s.table_marks = true;
            s.ack = Some(s.revision);
        }
        let begin = |displays: &mut Displays, tool: &str| {
            let cmd = serde_json::from_value(json!({"action":"beginTool","target":0,"tool":tool}))
                .unwrap();
            let (_, binding) = hub.confirmed_picture(displays, both, 0, None).unwrap();
            displays.begin_tool(both, &cmd, binding, now).unwrap()
        };
        let update = |target, proof: &str, step: &Value| {
            serde_json::from_value(json!({
                "action":"updateLive","target":0,"timer":{"target":target,"proof":proof},
                "sceneControls":true,"sceneStep":step
            }))
            .unwrap()
        };
        // An owned cursor always needs a new activation after the paint.
        let cursor = begin(&mut displays, "pointer");
        let invalid = update(0, &cursor, &steps[0]);
        assert!(
            hub.carry_timer(&displays, both, None, &invalid, &next)
                .is_none()
        );
        for s in &mut displays.slots[..2] {
            s.set_pointer(Some([0.5, 0.5]), now);
            s.present_frame(&next, true, true, now);
            assert!(s.pointer.grant.is_none() && s.pointer.point.is_none());
            s.present(&first, false, now);
            s.ack = Some(s.revision);
        }
        let proof = begin(&mut displays, "timer");
        for s in &mut displays.slots[..2] {
            s.apply_mark(
                Some([0.5, 0.]),
                Some(Mark::Timer { seconds: 30 }),
                None,
                Some("sample".into()),
                now,
            );
        }
        if !steps[0].is_null() {
            let unrequested = update(0, &proof, &Value::Null);
            assert!(
                hub.carry_timer(&displays, both, None, &unrequested, &next)
                    .is_none()
            );
        }
        for invalid in [update(1, &proof, &steps[0]), update(0, "stale", &steps[0])] {
            assert!(
                hub.carry_timer(&displays, both, None, &invalid, &next)
                    .is_none()
            );
        }
        let cmd = update(0, &proof, &steps[0]);
        for lock in [true, false] {
            let mut changed = picture_fixture();
            let candidate = Arc::get_mut(changed.picture.as_mut().unwrap()).unwrap();
            let expected = next.picture.as_deref().unwrap();
            candidate.scene.clone_from(&expected.scene);
            candidate.show.clone_from(&expected.show);
            let layer = candidate.scene.items.last_mut().unwrap();
            if lock {
                layer.locked = true;
            } else {
                layer.source_id = Some("elsewhere".into());
            }
            assert!(
                hub.carry_timer(&displays, both, None, &cmd, &changed)
                    .is_none()
            );
        }
        let timer = cmd.timer.as_ref().unwrap();
        let kept = hub.carry_timer(&displays, both, None, &cmd, &next).unwrap();
        for s in &mut displays.slots[..2] {
            s.present_frame(&next, true, true, now);
        }
        displays.restore_timer(kept);
        let later = now + Duration::from_millis(750);
        displays.slots[0].ack = Some(displays.slots[0].revision);
        displays.expire_tools(later);
        assert!(
            hub.confirm_timer(&mut displays, both, None, timer)
                .is_none()
        );
        for s in &displays.slots[..2] {
            let sample = s.pointer.json_at(later);
            assert_eq!(sample["sampleId"], "sample");
            assert_eq!(sample["remainingMs"], 1250);
            assert!(s.pointer.grant.as_ref().unwrap().binding.is_none());
        }
        displays.slots[1].ack = Some(displays.slots[1].revision);
        let fresh = hub.confirm_timer(&mut displays, both, None, timer).unwrap();
        assert_ne!(fresh, proof);
        assert!(
            hub.confirm_timer(&mut displays, both, None, timer)
                .is_none()
        );
        let (_, binding) = hub.confirmed_picture(&displays, both, 0, None).unwrap();
        for s in &displays.slots[..2] {
            let grant = s.pointer.grant.as_ref().unwrap();
            assert_eq!(grant.activation, fresh);
            assert_eq!(grant.binding.as_ref(), Some(&binding));
            assert_eq!(grant.expires, now + LIFETIME);
        }
        let cmd = update(0, &fresh, &steps[1]);
        let kept = hub.carry_timer(&displays, both, None, &cmd, &last).unwrap();
        for s in &mut displays.slots[..2] {
            s.present_frame(&last, true, true, later);
            s.ack = Some(s.revision);
        }
        displays.restore_timer(kept);
        hub.confirm_timer(&mut displays, both, None, cmd.timer.as_ref().unwrap())
            .unwrap();
        for s in &displays.slots[..2] {
            assert_eq!(s.pointer.json_at(later)["remainingMs"], 1250);
            assert_eq!(s.pointer.grant.as_ref().unwrap().expires, now + LIFETIME);
        }
        displays.expire_tools(now + LIFETIME);
        for s in &displays.slots[..2] {
            assert!(s.pointer.grant.is_none() && s.pointer.mark.is_none());
        }
    }
}
