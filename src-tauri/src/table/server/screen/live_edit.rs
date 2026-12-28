//! Live editing can only continue the exact picture a GM chose to edit.
//! The next approval is issued only after every selected TV paints this one.
use super::*;
use futures_util::future::select_all;

#[derive(Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) enum LiveEligibility {
    Ready,
    WholeBody,
    Poster,
}

// Proofs issued to the compact controls cannot be reused by an older,
// unrestricted editor command (or a tool session) by dropping a flag.
fn live_proof(proof: String, scoped: bool, fingerprint: &str) -> String {
    if scoped {
        format!(
            "{:x}",
            Sha256::digest(format!("sceneControls:{proof}:{fingerprint}"))
        )
    } else {
        proof
    }
}

impl Picture {
    pub(super) fn change(&self, next: &Self) -> Option<change::Change> {
        if self.show != next.show {
            return None;
        }
        change::classify(&self.scene, &next.scene)
    }

    pub(super) fn live_eligibility(&self) -> LiveEligibility {
        if self.whole_body {
            LiveEligibility::WholeBody
        } else if self.scene.still {
            LiveEligibility::Poster
        } else {
            LiveEligibility::Ready
        }
    }
}

impl Session {
    pub(super) fn can_retry_paint(&self) -> bool {
        self.phase == Phase::Connected
            && !self.background
            && !self.revealing
            && !self.playback.switching()
            && self.dimensions.is_some()
            && self.render_due.is_some()
            && self.ack != Some(self.revision)
            && self.item.as_ref().is_some_and(|p| p.picture.is_some())
    }

    pub(super) fn present(&mut self, item: &Presentation, updating: bool, now: Instant) {
        self.present_frame(item, updating, false, now);
    }

    // Turn and battle renewals refresh the same scene. Preserve cue clocks
    // while reprojecting map highlights against the new public geometry.
    pub(super) fn present_frame(
        &mut self,
        item: &Presentation,
        updating: bool,
        keep_visuals: bool,
        now: Instant,
    ) {
        let new_show = !updating
            && self
                .item
                .as_ref()
                .is_none_or(|old| old.occurrence != item.occurrence);
        // Only the next frame of this live edit may inherit the pointer.
        // Carry its absolute expiry too, so painting never keeps it alive.
        let previous = updating.then(|| (self.motion_to(item), self.pointer.redraw()));
        let confirmed = updating && self.source_confirmed;
        // A redraw changes the picture only. A new Show or Blank clears
        // playback explicitly, independently of picture revisions.
        let mut camera_only = false;
        let camera = self
            .item
            .as_ref()
            .and_then(|old| old.picture.as_deref())
            .zip(item.picture.as_deref())
            .filter(|(old, next)| {
                camera_only = updating && old.change(next) == Some(change::Change::Camera);
                camera_only
                    || (keep_visuals
                        && !new_show
                        && old.scene.visual_cues == next.scene.visual_cues)
            })
            .map(|(_, next)| &next.geometry);
        self.reset_picture(camera);
        self.output.camera_only = camera_only;
        self.source_confirmed = confirmed;
        if let Some((motion, pointer)) = previous {
            self.motion = motion;
            self.pointer = pointer;
        }
        self.expired = false;
        #[cfg(test)]
        {
            self.last_delivery = Some((now, 0));
        }
        self.countdowns.present(item, new_show);
        self.item = Some(item.clone());
        if new_show {
            self.queue_visual(scenes::CueEvent::Show);
        }
        self.render_due = Some(now + LEASE);
    }

    fn motion_to(&self, next: &Presentation) -> Option<Motion> {
        if self.ack != Some(self.revision) {
            return None;
        }
        let old = self.item.as_ref()?.picture.as_ref()?;
        let new = next.picture.as_ref()?;
        if old.show != new.show {
            return None;
        }
        Some(Motion {
            previous: self.revision,
            edition: self.edition(),
            transform: share::scene::movement(&old.geometry, &new.geometry)?,
        })
    }
}

impl ScreenHub {
    // Redeliver only the outstanding picture, never a failed or withdrawn
    // one. A new receipt ID invalidates both late failures and stale retries.
    pub(super) fn retry_paint(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        cmd: &Command,
        target: usize,
    ) -> Result<Status, String> {
        let index = target.checked_sub(1).ok_or(STALE)?;
        let check = |d: &Displays| -> Result<(), String> {
            let s = d.slots.get(index).ok_or(STALE)?;
            s.check(&self.epoch, cmd)?;
            if d.stopped || !s.can_retry_paint() {
                return Err(STALE.into());
            }
            Ok(())
        };
        let version = state.version();
        let item = self.change(|d, _| {
            check(d)?;
            d.slots[index].item.clone().ok_or_else(|| STALE.to_owned())
        })?;
        let picture = item.picture.as_deref().ok_or(STALE)?;
        item.verify_sources(state)?;
        self.check_campaign(state)?;
        let _seat =
            Controller::authorise_presentation(state, &self.campaign, owner, item.owner.as_ref())?;
        self.change(|d, _| {
            check(d)?;
            let s = &mut d.slots[index];
            if state.version() != version
                || d.removing.as_deref() == Some(&picture.scene.id)
                || s.item
                    .as_ref()
                    .is_none_or(|p| p.fingerprint != item.fingerprint)
            {
                return Err(STALE.into());
            }
            // Keep the same Show, cue clocks, source confirmation, paint
            // deadline and lease. Only a receiver can acknowledge a paint.
            let confirmed = s.source_confirmed;
            s.advance_frame(Some(&picture.geometry));
            s.source_confirmed = confirmed;
            Ok(d.status(&self.epoch, target))
        })
    }

    // A picture may still be confirmed between a source edit and the next
    // TV renewal. Check the public bytes off-lock before granting live entry,
    // then bind the result to exactly the same recipients and paint.
    pub(super) fn open_live(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        cmd: &Command,
        target: usize,
    ) -> Result<Status, String> {
        let editing = matches!(cmd.action, Action::EditLive);
        let marking = matches!(cmd.action, Action::BeginTool);
        let version = state.version();
        let (snapshot, proof) = self.change(|displays, _| {
            let slots = displays.recipients(&self.epoch, cmd, target)?;
            let (picture, proof) = self.confirmed_picture(displays, &slots, target, owner)?;
            if editing || marking {
                match picture.live_eligibility() {
                    LiveEligibility::Ready => {}
                    LiveEligibility::WholeBody => {
                        return Err(
                            "This handout shows its whole body. Use Preview then Show.".into()
                        );
                    }
                    LiveEligibility::Poster => {
                        return Err(
                            "This screen shows a still poster. Use Preview then Show.".into()
                        );
                    }
                }
            }
            let item = displays.slots[*slots.first().ok_or(STALE)?]
                .item
                .as_ref()
                .ok_or(STALE)?;
            Ok((item.clone(), proof))
        })?;
        let check_sources = editing || marking;
        let valid = !check_sources || snapshot.verify_sources(state).is_ok();
        self.check_campaign(state)?;
        let presenter = if marking {
            snapshot.owner.as_ref()
        } else {
            None
        };
        let _seat = Controller::authorise_presentation(state, &self.campaign, owner, presenter)?;
        self.change(|displays, now| {
            let slots = displays.recipients(&self.epoch, cmd, target)?;
            let (picture, current) = self.confirmed_picture(displays, &slots, target, owner)?;
            if proof != current || (check_sources && state.version() != version) {
                return Err(STALE.into());
            }
            if !valid {
                if marking {
                    return Err(STALE.into());
                }
                for i in slots {
                    displays.slots[i].fail();
                }
                return Err("A source changed. Preview the scene again before showing it.".into());
            }
            let mut status = displays.status(&self.epoch, target);
            if marking {
                // A tool permission can only submit marks. Never return the
                // private scene or the proof accepted by updateLive.
                status.tool_proof = Some(displays.begin_tool(&slots, cmd, proof, now)?);
                return Ok(status);
            }
            status.live = Some(picture.scene.clone());
            // Recovery includes whole-body handouts but never authorises a send.
            status.live_proof =
                editing.then(|| live_proof(proof, cmd.scene_controls, &snapshot.fingerprint));
            Ok(status)
        })
    }

    // An edit grant belongs to this confirmed picture and cannot bypass
    // a whole-body handout preview.
    pub(super) fn live_picture<'a>(
        &self,
        displays: &'a Displays,
        slots: &[usize],
        target: usize,
        owner: Option<&Controller>,
        cmd: &Command,
    ) -> Result<&'a Picture, String> {
        let (picture, proof) = self.confirmed_picture(displays, slots, target, owner)?;
        let item = displays.slots[*slots.first().ok_or(STALE)?]
            .item
            .as_ref()
            .ok_or(STALE)?;
        if picture.live_eligibility() != LiveEligibility::Ready
            || cmd.proof.as_ref() != Some(&live_proof(proof, cmd.scene_controls, &item.fingerprint))
        {
            return Err(STALE.into());
        }
        Ok(picture)
    }

    pub(super) fn confirmed_picture<'a>(
        &self,
        displays: &'a Displays,
        slots: &[usize],
        target: usize,
        owner: Option<&Controller>,
    ) -> Result<(&'a Picture, String), String> {
        let mut audience = Vec::with_capacity(slots.len());
        let mut shared = None;
        for &i in slots {
            let s = &displays.slots[i];
            let Some((item, picture)) = s
                .item
                .as_ref()
                .filter(|_| {
                    s.phase == Phase::Connected
                        && !s.revealing
                        && !s.background
                        && !s.playback.switching()
                        && s.ack == Some(s.revision)
                })
                .and_then(|item| item.picture.as_deref().map(|picture| (item, picture)))
            else {
                return Err("Wait for a confirmed picture on each selected screen.".into());
            };
            let current = shared.get_or_insert((picture, &item.fingerprint, &item.occurrence));
            if current.0.digest != picture.digest
                || current.1 != &item.fingerprint
                || current.2 != &item.occurrence
            {
                return Err(
                    "Choose a single screen or show the same scene on all screens first.".into(),
                );
            }
            audience.push((i, &s.token, s.edition(), s.dimensions));
        }
        let (picture, _, occurrence) = shared.ok_or(STALE)?;
        // Separate from the proof for a single preview + Show. A TV only
        // receives its own opaque frame key, never the GM's approval.
        let binding = serde_json::to_vec(&(
            "editLive",
            &self.epoch,
            &self.campaign,
            target,
            (target == 0).then(|| displays.group_revision()),
            audience,
            occurrence,
            owner.map(|o| (&o.token, o.epoch, &o.player)),
            &picture.digest,
            // The approved picture stays the same across a pixel-identical
            // source save. Each send still checks the current source fingerprint.
            &picture.approved_sources,
        ))
        .map_err(|e| e.to_string())?;
        Ok((picture, format!("{:x}", Sha256::digest(binding))))
    }

    pub(super) async fn confirm_update(
        &self,
        sent: Status,
        owner: Option<&Controller>,
        timer: Option<&pointer::LiveTimer>,
        scoped: bool,
    ) -> Result<Status, String> {
        let target = sent.current.target;
        let slots: Vec<_> = sent
            .screens
            .iter()
            .filter(|s| s.phase == Phase::Connected && (target == 0 || s.target == target))
            .map(|s| s.target - 1)
            .collect();
        // Subscribe under the receipt lock. Any slot (even a new pairing)
        // can invalidate the group while another TV is still painting.
        let wait = async {
            let mut updates = Vec::new();
            loop {
                let status = self.change(|displays, _| {
                    let revision = if target == 0 {
                        displays.group_revision()
                    } else {
                        displays.slots[target - 1].edition()
                    };
                    if displays.stopped || revision != sent.current.revision {
                        return Err(STALE.into());
                    }
                    if slots
                        .iter()
                        .map(|&i| &displays.slots[i])
                        .all(|s| s.ack == Some(s.revision) && !s.awaits_change())
                    {
                        let (_, proof) = self.confirmed_picture(displays, &slots, target, owner)?;
                        let mut status = displays.status(&self.epoch, target);
                        let item = displays.slots[*slots.first().ok_or(STALE)?]
                            .item
                            .as_ref()
                            .ok_or(STALE)?;
                        status.live_proof = Some(live_proof(proof, scoped, &item.fingerprint));
                        status.tool_proof =
                            timer.and_then(|t| self.confirm_timer(displays, &slots, owner, t));
                        return Ok(Some(status));
                    }
                    if updates.is_empty() {
                        if target == 0 {
                            updates.extend(displays.slots.iter().map(|s| s.changed.subscribe()));
                        } else {
                            updates.push(displays.slots[target - 1].changed.subscribe());
                        }
                    }
                    Ok(None)
                })?;
                if let Some(status) = status {
                    return Ok(status);
                }
                match updates.as_mut_slice() {
                    [one] => one.changed().await,
                    group => {
                        select_all(group.iter_mut().map(|rx| Box::pin(rx.changed())))
                            .await
                            .0
                    }
                }
                .map_err(|_| ENDED)?;
            }
        };
        tokio::time::timeout(Duration::from_secs(3), wait)
            .await
            .map_err(|_| {
                "Live edit unconfirmed. Check the screen before editing again.".to_owned()
            })?
    }
}
