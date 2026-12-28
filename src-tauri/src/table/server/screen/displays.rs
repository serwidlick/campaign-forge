//! One lock covers all slots so a group command either commits to every
//! approved screen in the preview or to none of them. Each TV still has
//! independent credentials, acknowledgements, paging and display deadlines.
use super::*;
use std::collections::HashSet;

/// After this many refusals, every device has to use the room code.
const REFUSED_LIMIT: usize = 32;

/// A device in the same home or venue. Anything else needs the room code.
fn is_local(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.is_private() || ip.is_link_local() || ip.is_loopback(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_unicast_link_local() || ip.is_loopback(),
    }
}

pub(super) struct Displays {
    pub(super) visual_requests: visual::Recent,
    pub(super) slots: [Session; MAX_SCREENS],
    pub(super) stopped: bool,
    pub(super) layouts_checked_at: u64,
    last_approval: u64,
    pub(super) removing: Option<String>,
    pub(super) removals: u64,
    /// Devices the GM denied after they asked without the room code. Asking
    /// takes the only open place, so they could keep a TV out by asking again.
    refused: HashSet<IpAddr>,
}

impl Displays {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            visual_requests: Default::default(),
            slots: std::array::from_fn(|_| Session::new(now)),
            stopped: false,
            layouts_checked_at: 0,
            last_approval: 0,
            removing: None,
            removals: 0,
            refused: HashSet::new(),
        }
    }

    /// Whether a device may take the open place without the room code. The GM
    /// still has to compare its phrase and allow it.
    pub(super) fn may_ask(&self, ip: IpAddr) -> bool {
        is_local(ip) && self.refused.len() < REFUSED_LIMIT && !self.refused.contains(&ip)
    }

    /// Whether a screen can press Join now.
    pub(super) fn joinable(&self, ip: IpAddr) -> bool {
        self.may_ask(ip) && self.connecting()
    }

    /// Whether the GM is waiting for a screen to connect.
    pub(super) fn connecting(&self) -> bool {
        self.slots.iter().any(|s| s.phase == Phase::Pairing)
    }

    /// The GM shared the room code with this device after all.
    pub(super) fn trust(&mut self, ip: IpAddr) {
        self.refused.remove(&ip);
    }

    // Only the bearer credential selects the TV. A retired credential may
    // retrieve its closed frame, never the next occupant's presentation.
    pub(super) fn by_token(&mut self, token: &str) -> Result<&mut Session, String> {
        self.slots
            .iter_mut()
            .find(|s| {
                s.token.as_deref() == Some(token)
                    || s.retired.as_ref().is_some_and(|(old, ..)| old == token)
            })
            .ok_or_else(|| ENDED.to_owned())
    }

    // Slot revisions never reset, including across a disconnect and reuse.
    pub(super) fn group_revision(&self) -> u64 {
        self.slots.iter().map(Session::edition).sum()
    }

    // Mirror LiveCopies: a spare TV only protects this layout after paint.
    // If it disappears before Show or Disconnect, ask for a fresh review.
    pub(super) fn last_copy(&self, index: usize, target: usize) -> Option<&str> {
        let variant = |i: usize| self.slots[i].item.as_ref()?.picture.as_ref()?.variant();
        let copy = variant(index)?;
        let has_spare = target != 0
            && self.slots.iter().enumerate().any(|(i, slot)| {
                i != index
                    && slot.phase == Phase::Connected
                    && slot.ack == Some(slot.revision)
                    && !slot.background
                    && !slot.playback.switching()
                    && variant(i) == Some(copy)
            });
        (!has_spare).then_some(copy)
    }

    fn group_summary(&self, screens: &[Summary]) -> Summary {
        let mut group = Summary {
            visual: Default::default(),
            date_labels: HashMap::new(),
            can_advance_day: false,
            turn_rosters: HashMap::new(),
            encounter_ids: Vec::new(),
            countdowns: vec![],
            countdown_seq: None,
            playback: Default::default(),
            // Report each receiver separately, including older browsers.
            sound_test: None,
            background: screens
                .iter()
                .any(|s| s.phase == Phase::Connected && s.background),
            fades: !screens.is_empty()
                && screens
                    .iter()
                    .filter(|s| s.phase == Phase::Connected)
                    .all(|s| s.fades),
            table_marks: !screens.is_empty()
                && screens
                    .iter()
                    .filter(|s| s.phase == Phase::Connected)
                    .all(|s| s.table_marks),
            motion_frame: screens.iter().any(|s| s.motion_frame),
            pairing_revision: 0,
            last_paint: None,
            live_eligibility: None,
            dimensions: None,
            scene_id: None,
            variant: None,
            last_confirmed: None,
            failed: false,
            retry_paint: false,
            target: 0,
            revision: self.group_revision(),
            phase: Phase::Idle,
            display: "offline",
            title: None,
            page: 0,
            pages: 0,
        };
        let mut connected = self.slots.iter().filter(|s| s.phase == Phase::Connected);
        let Some(first) = connected.next() else {
            return group;
        };
        group.phase = Phase::Connected;
        let same_item = connected.all(|s| {
            s.item.as_ref().map(|p| (&p.occurrence, &p.fingerprint))
                == first.item.as_ref().map(|p| (&p.occurrence, &p.fingerprint))
        });
        group.title = if same_item {
            first.item.as_ref().map(|p| p.title.clone())
        } else {
            Some("Different items".to_owned())
        };
        let has = |state| {
            screens
                .iter()
                .any(|s| s.phase == Phase::Connected && s.display == state)
        };
        // Never claim a successful clear or paint based on just one TV.
        group.display = ["expired", "clearing", "offline", "sending", "background"]
            .into_iter()
            .find(|state| has(*state))
            .unwrap_or(if !same_item {
                "mixed"
            } else if first.item.is_some() {
                "showing"
            } else {
                "blank"
            });
        group
    }

    pub(super) fn status(&self, epoch: &str, target: usize) -> Status {
        let mut screens = Vec::new();
        let mut expired_targets = Vec::new();
        for (index, slot) in self.slots.iter().enumerate() {
            if slot.phase != Phase::Idle {
                screens.push(slot.summary(index + 1));
            } else if slot.expired {
                expired_targets.push(index + 1);
            }
        }
        let (current, phrase) = if target == 0 {
            (self.group_summary(&screens), None)
        } else {
            let slot = &self.slots[target - 1];
            (slot.summary(target), slot.phrase.clone())
        };
        Status {
            scene_checks: true,
            scene_controls: true,
            scene_steps: true,
            supersede_playback: true,
            edit_rejected: None,
            now_ms: playback::clock(),
            group_revision: self.group_revision(),
            epoch: epoch.to_owned(),
            current,
            screens,
            expired_targets,
            phrase,
            preview: None,
            live: None,
            live_proof: None,
            tool_proof: None,
            cancelled_revision: None,
        }
    }

    // Commands validate the public one-based target before reaching here.
    // Return only indexes of the sessions this particular command can affect.
    pub(super) fn recipients(
        &self,
        epoch: &str,
        cmd: &Command,
        target: usize,
    ) -> Result<Vec<usize>, String> {
        if self.stopped {
            return Err(ENDED.into());
        }
        if target != 0 {
            let i = target - 1;
            let slot = &self.slots[i];
            slot.check(epoch, cmd)?;
            if cmd.scene.is_some() && slot.dimensions.is_none() {
                return Err(format!(
                    "Screen {target} cannot display pictures. Update or reconnect its browser."
                ));
            }
            if matches!(
                cmd.action,
                Action::Preview
                    | Action::Show
                    | Action::TestSound
                    | Action::CancelShow
                    | Action::ReadLive
                    | Action::EditLive
                    | Action::PreviewLive
                    | Action::UpdateLive
                    | Action::BeginTool
                    | Action::Pointer
            ) && slot.phase != Phase::Connected
            {
                return Err("Connect a screen first.".into());
            }
            return Ok(vec![i]);
        }
        if !matches!(
            cmd.action,
            Action::Preview
                | Action::Show
                | Action::TestSound
                | Action::Blank
                | Action::CancelShow
                | Action::ReadLive
                | Action::EditLive
                | Action::PreviewLive
                | Action::UpdateLive
                | Action::BeginTool
                | Action::Pointer
        ) {
            return Err("Choose an individual screen for this action.".into());
        }
        let revision = self.group_revision();
        let can_blank = matches!(cmd.action, Action::Blank)
            && cmd
                .revision
                .is_some_and(|r| (self.last_approval..=revision).contains(&r));
        if cmd.epoch.as_deref() != Some(epoch) || (!can_blank && cmd.revision != Some(revision)) {
            return Err(STALE.into());
        }
        let approved: Vec<_> = self
            .slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.phase == Phase::Connected)
            .map(|(i, _)| i)
            .collect();
        if approved.is_empty() {
            return Err("Connect a screen first.".into());
        }
        if cmd.scene.is_some()
            && let Some(&i) = approved
                .iter()
                .find(|&&i| self.slots[i].dimensions.is_none())
        {
            return Err(format!(
                "Screen {} cannot display pictures. Choose a compatible screen.",
                i + 1
            ));
        }
        Ok(approved)
    }

    pub(super) fn apply(
        &mut self,
        epoch: &str,
        cmd: &Command,
        target: usize,
        now: Instant,
    ) -> Result<Status, String> {
        if self.stopped {
            return Err(ENDED.into());
        }
        match cmd.action {
            Action::Status => {}
            Action::TestSound => {
                let slots = self.recipients(epoch, cmd, target)?;
                // Validate the entire selection before scheduling a single TV.
                for &i in &slots {
                    self.slots[i].check_sound_test(i + 1, now)?;
                }
                for i in slots {
                    self.slots[i].start_sound_test(now);
                }
            }
            Action::CancelShow => {
                // Never retire a newer revision after a lost response.
                if let Ok(slots) = self.recipients(epoch, cmd, target) {
                    self.cancel_show(&slots, cmd, target);
                    // Retire the command even if a different pending group
                    // must keep its picture revision until the cut.
                    let mut status = self.status(epoch, target);
                    status.cancelled_revision = cmd.revision;
                    return Ok(status);
                }
            }
            _ => {
                let slots = self.recipients(epoch, cmd, target)?;
                if matches!(cmd.action, Action::Open)
                    && self
                        .slots
                        .iter()
                        .any(|s| matches!(s.phase, Phase::Pairing | Phase::Pending))
                {
                    return Err("Finish the current pairing before adding a screen.".into());
                }
                // The only multi-recipient action here is Blank. Every slot
                // was checked to be connected while holding this same lock.
                for i in slots {
                    if matches!(cmd.action, Action::Disconnect)
                        && let Some(copy) = self.last_copy(i, target)
                        && cmd.proof.as_deref() != Some(copy)
                    {
                        return Err(
                            "This is now the last live copy. Choose Disconnect again to confirm."
                                .into(),
                        );
                    }
                    let asked_by = self.slots[i].asked_by;
                    self.slots[i].apply(cmd.action, cmd.page, now)?;
                    if matches!(cmd.action, Action::Deny) {
                        self.refused.extend(asked_by);
                    }
                }
                if matches!(cmd.action, Action::Allow) {
                    self.last_approval = self.group_revision();
                }
            }
        }
        Ok(self.status(epoch, target))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn only_a_few_devices_on_this_network_can_ask_without_the_code() {
        let mut displays = Displays::new(Instant::now());
        let may_ask = |displays: &Displays, ip: &str| displays.may_ask(ip.parse().unwrap());
        for ip in [
            "192.168.1.20",
            "10.0.0.4",
            "169.254.3.3",
            "::ffff:172.16.0.9",
            "fe80::1",
            "fd00::2",
        ] {
            assert!(may_ask(&displays, ip), "{ip}");
        }
        for ip in ["203.0.113.7", "100.64.0.1", "::ffff:8.8.8.8", "2001:db8::1"] {
            assert!(!may_ask(&displays, ip), "{ip}");
        }
        // Somebody who keeps changing address ends it for everybody.
        for n in 0..REFUSED_LIMIT {
            assert!(may_ask(&displays, "192.168.1.20"));
            displays
                .refused
                .insert(Ipv4Addr::new(10, 1, 0, n as u8).into());
        }
        assert!(!may_ask(&displays, "192.168.1.20"));
    }
}
