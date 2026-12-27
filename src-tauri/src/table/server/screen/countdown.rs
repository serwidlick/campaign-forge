//! Saved durations are immutable during play. The host alone starts, pauses
//! and resets their clocks, independent of short-lived pointer/timer grants.
use super::*;

fn timers(scene: &Scene) -> impl Iterator<Item = &scenes::SceneItem> {
    scene
        .items
        .iter()
        .filter(|i| !i.hidden && i.kind == "countdown")
}

pub(super) fn visible(scene: &Scene) -> bool {
    timers(scene).next().is_some()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    id: String,
    op: Op,
    targets: Vec<Target>,
    accept_by_ms: u64,
}

#[derive(Deserialize)]
struct Target {
    target: usize,
    revision: u64,
    seq: u64,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Op {
    Start,
    Pause,
    Reset,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Clock {
    id: String,
    number: u8,
    duration_ms: u64,
    remaining_ms: u64,
    until_ms: Option<u64>,
}

impl Clock {
    fn apply(&mut self, op: Op, now: u64) -> Result<(), String> {
        match op {
            Op::Start => {
                if self.until_ms.is_some_and(|end| end > now) {
                    return Err("This countdown is already running.".into());
                }
                if self.until_ms.is_some() || self.remaining_ms == 0 {
                    self.remaining_ms = self.duration_ms;
                }
                self.until_ms = Some(now + self.remaining_ms);
            }
            Op::Pause => {
                let end = self
                    .until_ms
                    .take()
                    .ok_or("This countdown is not running.")?;
                self.remaining_ms = end.saturating_sub(now);
            }
            Op::Reset => {
                self.until_ms = None;
                self.remaining_ms = self.duration_ms;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct State {
    pub(super) supported: bool,
    pub(super) seq: u64,
    pub(super) clocks: Vec<Clock>,
}

impl State {
    pub(super) fn clear(&mut self) {
        self.clocks.clear();
    }

    pub(super) fn changed(&self, req: &Poll) -> bool {
        !req.background && !self.clocks.is_empty() && req.countdown_seq != Some(self.seq)
    }

    pub(super) fn present(&mut self, item: &Presentation, new_show: bool) {
        let Some(picture) = &item.picture else {
            return self.clear();
        };
        let before = std::mem::take(&mut self.clocks);
        // Unnumbered v14 drafts use the same first-free rule as the editor.
        // Include hidden timers when reserving numbers, but never publish them.
        let items = &picture.scene.items;
        let mut free = (1..=16).filter(|n| !items.iter().any(|i| i.countdown_number == Some(*n)));
        self.clocks = items
            .iter()
            .filter(|i| i.kind == "countdown")
            .filter_map(|layer| {
                let number = layer.countdown_number.or_else(|| free.next())?;
                if layer.hidden {
                    return None;
                }
                let duration_ms = u64::from(layer.duration_seconds.unwrap_or(60)) * 1000;
                if !new_show
                    && let Some(old) = before
                        .iter()
                        .find(|c| c.id == layer.id && c.duration_ms == duration_ms)
                {
                    return Some(Clock {
                        number,
                        ..old.clone()
                    });
                }
                Some(Clock {
                    id: layer.id.clone(),
                    number,
                    duration_ms,
                    remaining_ms: duration_ms,
                    until_ms: None,
                })
            })
            .collect();
    }
}

impl Session {
    pub(super) fn attach_countdowns(&self, frame: &mut Value) {
        if self.countdowns.clocks.is_empty() {
            return;
        }
        let Some(picture) = self.item.as_ref().and_then(|p| p.picture.as_ref()) else {
            return;
        };
        // The matte and border were already flattened on the host. Do not
        // project private IDs, hidden layers or any of the GM controls.
        let layers: Vec<_> = timers(&picture.scene)
            .zip(&self.countdowns.clocks)
            .map(|(layer, clock)| {
                json!({
                    "rect": layer.rect,
                    "transparent":layer.transparent,
                    "border":layer.style.as_ref().map(|s| &s.border),
                    "align":layer.style.as_ref().map(|s| &s.align),
                    "placement":layer.style.as_ref().map(|s| &s.placement),
                    "remainingMs": clock.remaining_ms,
                    "untilMs": clock.until_ms
                })
            })
            .collect();
        frame["countdowns"] = json!({
            "seq": self.countdowns.seq,
            "nowMs": playback::clock(),
            "layers": layers,
        });
    }
}

impl Displays {
    // Refuse a lost acknowledgement, an independent Show of the same scene,
    // a stale controller or a changed audience before touching any clock.
    fn countdown_plan(
        &self,
        cmd: &Command,
        epoch: &str,
    ) -> Result<(Presentation, Vec<usize>, Clock), String> {
        let request = cmd.countdown.as_ref().ok_or(STALE)?;
        let occurrence = cmd.presentation_id.as_ref().ok_or(STALE)?;
        let now = playback::clock();
        if self.stopped
            || cmd.epoch.as_deref() != Some(epoch)
            || cmd.editor.playback_revision != Some(crate::table::PLAYBACK_REVISION)
            || !(1..=MAX_SCREENS).contains(&request.targets.len())
            || !(now..=now + 5000).contains(&request.accept_by_ms)
        {
            return Err(STALE.into());
        }
        let mut slots = vec![];
        let mut shared = None;
        for target in &request.targets {
            let index = target.target.checked_sub(1).ok_or(STALE)?;
            let screen = self.slots.get(index).ok_or(STALE)?;
            let item = screen.item.as_ref().ok_or(STALE)?;
            let picture = item.picture.as_ref().ok_or(STALE)?;
            let clock = screen
                .countdowns
                .clocks
                .iter()
                .find(|c| c.id == request.id)
                .ok_or(STALE)?;
            let (first, prior) = shared.get_or_insert((item, clock));
            if slots.contains(&index)
                || screen.edition() != target.revision
                || screen.countdowns.seq != target.seq
                || !screen.countdowns.supported
                || &item.occurrence != occurrence
                || first.fingerprint != item.fingerprint
                || *prior != clock
                || !screen.can_redraw()
                || screen.background
                || screen.revealing
                || screen.playback.switching()
                || picture.motion_frame
                || screen.ack != Some(screen.revision)
                || self.removing.as_ref() == Some(&picture.scene.id)
            {
                return Err(STALE.into());
            }
            slots.push(index);
        }
        if self.slots.iter().enumerate().any(|(i, s)| {
            !slots.contains(&i) && s.item.as_ref().is_some_and(|p| &p.occurrence == occurrence)
        }) {
            return Err(STALE.into());
        }
        let (item, clock) = shared.ok_or(STALE)?;
        let mut next = clock.clone();
        next.apply(request.op, now)?;
        Ok((item.clone(), slots, next))
    }

    fn commit_countdown(&mut self, slots: &[usize], clock: Clock) {
        for &index in slots {
            let screen = &mut self.slots[index];
            let state = &mut screen.countdowns;
            // The whole audience was checked under this same lock.
            if let Some(found) = state.clocks.iter_mut().find(|c| c.id == clock.id) {
                *found = clock.clone();
                state.seq += 1;
                screen.changed.send_replace(());
            }
        }
    }
}

#[cfg(test)]
mod tests;

impl ScreenHub {
    pub(super) fn control_countdown(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        cmd: &Command,
        target: usize,
    ) -> Result<Status, String> {
        let version = state.version();
        let approved = self.change(|d, _| d.countdown_plan(cmd, &self.epoch).map(|p| p.0))?;
        approved.verify_sources(state)?;
        self.check_campaign(state)?;
        let _seats = Controller::authorise_presentation(
            state,
            &self.campaign,
            owner,
            approved.owner.as_ref(),
        )?;
        self.change(|d, _| {
            let (item, slots, clock) = d.countdown_plan(cmd, &self.epoch)?;
            if version != state.version() || approved.fingerprint != item.fingerprint {
                return Err(STALE.into());
            }
            d.commit_countdown(&slots, clock);
            Ok(d.status(&self.epoch, target))
        })
    }
}
