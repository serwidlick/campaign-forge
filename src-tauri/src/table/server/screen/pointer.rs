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
    activation: Option<String>, // Older senders only have an Edit live proof.
    binding: String,
    group_revision: Option<u64>,
    dimensions: Option<[u32; 2]>,
    tool: Tool,
    last_sample: u64,
    expires: Instant,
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
            // Older receivers use the latest point above. A slower poll can
            // recover every recent click without restarting earlier effects.
            if matches!(mark, Mark::Ping {}) {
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
                activation: Some(id.clone()),
                binding: binding.clone(),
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
                || s.ack != Some(s.revision)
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
            if !cmd.editor.supports_tracks(&picture.scene)
                || picture.live_eligibility() != live_edit::LiveEligibility::Ready
            {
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
            for &i in &slots {
                let grant = displays.slots[i].pointer.grant.as_ref();
                if let Some(sample) = &cmd.sample {
                    let grant = grant.ok_or(STALE)?;
                    if grant.binding != binding || grant.activation.as_deref() != Some(proof) {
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
                } else if proof != binding
                    || grant
                        .is_some_and(|grant| grant.activation.is_some() || grant.binding != binding)
                {
                    // An older Edit client may only update its own live proof.
                    return Err(STALE.into());
                }
            }
            let group_revision = (target == 0).then(|| displays.group_revision());
            for i in slots {
                let s = &mut displays.slots[i];
                let sample_id = match &cmd.sample {
                    Some(Sample::Release) => {
                        s.release_tool(now);
                        continue;
                    }
                    Some(Sample::Renew) => {
                        s.pointer.grant.as_mut().ok_or(STALE)?.expires = now + LIFETIME;
                        continue;
                    }
                    Some(Sample::Send { seq, id }) => {
                        let grant = s.pointer.grant.as_mut().ok_or(STALE)?;
                        grant.last_sample = *seq;
                        grant.expires = now + LIFETIME;
                        Some(id.clone())
                    }
                    None => {
                        s.pointer.grant = cmd.point.map(|_| Grant {
                            activation: None,
                            binding: binding.clone(),
                            group_revision,
                            dimensions: s.dimensions,
                            tool,
                            last_sample: 0,
                            expires: now + LIFETIME,
                        });
                        None
                    }
                };
                s.apply_mark(
                    cmd.point,
                    cmd.mark.clone(),
                    cmd.color.clone(),
                    sample_id,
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
        pointer.expires = point.map(|_| now + LIFETIME);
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
