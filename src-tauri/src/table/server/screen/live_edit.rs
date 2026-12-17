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

impl Picture {
    // A camera gesture can cross several maps and finish with a full-size
    // repaint of the same view. A source swap or layer edit is a new picture.
    // Check the layout itself, independently of sampling and animation hints.
    pub(super) fn camera_only(&self, next: &Self) -> bool {
        let old = &self.scene;
        let new = &next.scene;
        if old.canvas != new.canvas || old.items.len() != new.items.len() {
            return false;
        }
        let mut has_map = false;
        for (before, after) in old.items.iter().zip(&new.items) {
            let movable = before.kind == "map" && !before.hidden && !before.locked;
            has_map |= movable;
            if before == after {
                continue;
            }
            if !movable {
                return false;
            }
            let mut camera = before.clone();
            camera.view.clone_from(&after.view);
            camera.fit.clone_from(&after.fit);
            if &camera != after {
                return false;
            }
        }
        has_map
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
        let camera = self
            .item
            .as_ref()
            .and_then(|old| old.picture.as_deref())
            .zip(item.picture.as_deref())
            .filter(|(old, next)| {
                (updating && old.camera_only(next))
                    || (keep_visuals
                        && !new_show
                        && old.scene.visual_cues == next.scene.visual_cues)
            })
            .map(|(_, next)| &next.geometry);
        self.reset_picture(camera);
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
        Some(Motion {
            previous: self.revision,
            transform: share::scene::movement(&old.geometry, &new.geometry)?,
        })
    }
}

impl ScreenHub {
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
            if !cmd.editor.can_open(&picture.scene) {
                return Err("Update the GM app to open this scene.".into());
            }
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
        let include_frame = matches!(cmd.action, Action::ReadLive) && cmd.include_frame;
        let check_sources = editing || marking || include_frame;
        let valid = !check_sources || snapshot.verify_sources(state).is_ok();
        // Now playing needs the exact painted PNG, including its transparent
        // overlay for video. Encode once outside both locks. Recovery and
        // live editing keep their lightweight responses.
        let frame = if include_frame {
            if !valid {
                // A preview read must never interrupt a redraw on the TVs.
                return Err(STALE.into());
            }
            let picture = snapshot.picture.as_ref().ok_or(STALE)?;
            let moving = !picture.scene.still && picture.scene.visible_videos().next().is_some();
            let frame = LiveFrame {
                data: BASE64_STANDARD.encode(&picture.png),
                poster: moving.then(|| {
                    picture
                        .video_poster
                        .as_ref()
                        .unwrap_or(&picture.thumbnail)
                        .clone()
                }),
            };
            Some(frame)
        } else {
            None
        };
        self.check_campaign(state)?;
        let presenter = if marking || include_frame {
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
            status.live_frame = frame;
            // Recovery includes whole-body handouts but never authorises a send.
            status.live_proof = editing.then_some(proof);
            Ok(status)
        })
    }

    // Both a pointer sample and a live edit must refer to this exact
    // confirmed picture. Neither can bypass a whole-body handout preview.
    pub(super) fn live_picture<'a>(
        &self,
        displays: &'a Displays,
        slots: &[usize],
        target: usize,
        owner: Option<&Controller>,
        cmd: &Command,
    ) -> Result<&'a Picture, String> {
        let (picture, proof) = self.confirmed_picture(displays, slots, target, owner)?;
        if !cmd.editor.supports_tracks(&picture.scene)
            || picture.live_eligibility() != LiveEligibility::Ready
            || cmd.proof.as_ref() != Some(&proof)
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
                    s.phase == Phase::Connected && !s.revealing && s.ack == Some(s.revision)
                })
                .and_then(|item| item.picture.as_deref().map(|picture| (item, picture)))
            else {
                return Err("Wait for a confirmed picture on each selected screen.".into());
            };
            let current = shared.get_or_insert((picture, &item.fingerprint));
            if current.0.digest != picture.digest || current.1 != &item.fingerprint {
                return Err(
                    "Choose a single screen or show the same scene on all screens first.".into(),
                );
            }
            audience.push((i, &s.token, s.revision, s.dimensions));
        }
        let (picture, _) = shared.ok_or(STALE)?;
        // Separate from the proof for a single preview + Show. A TV only
        // receives its own opaque frame key, never the GM's approval.
        let binding = serde_json::to_vec(&(
            "editLive",
            &self.epoch,
            &self.campaign,
            target,
            (target == 0).then(|| displays.group_revision()),
            audience,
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
        timer: Option<&pointer::CameraTimer>,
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
                        displays.slots[target - 1].revision
                    };
                    if displays.stopped || revision != sent.current.revision {
                        return Err(STALE.into());
                    }
                    if slots
                        .iter()
                        .map(|&i| &displays.slots[i])
                        .all(|s| s.ack == Some(s.revision))
                    {
                        let (_, proof) = self.confirmed_picture(displays, &slots, target, owner)?;
                        let mut status = displays.status(&self.epoch, target);
                        status.live_proof = Some(proof);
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
