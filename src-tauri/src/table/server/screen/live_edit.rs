//! Live editing can only continue the exact picture a GM chose to edit.
//! The next approval is issued only after every selected TV paints this one.
use super::*;

impl Session {
    pub(super) fn present(&mut self, item: &Presentation, updating: bool, now: Instant) {
        // Only the next frame of this live edit may inherit the pointer.
        // Carry its absolute expiry too, so painting never keeps it alive.
        let previous = updating.then(|| (self.motion_to(item), self.pointer));
        self.clear();
        if let Some((motion, pointer)) = previous {
            self.motion = motion;
            self.pointer = pointer;
        }
        self.expired = false;
        self.item = Some(item.clone());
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
                .filter(|_| s.phase == Phase::Connected && s.ack == Some(s.revision))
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
        let (picture, fingerprint) = shared.ok_or(STALE)?;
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
            fingerprint,
        ))
        .map_err(|e| e.to_string())?;
        Ok((picture, format!("{:x}", Sha256::digest(binding))))
    }

    pub(super) async fn confirm_update(
        &self,
        sent: Status,
        owner: Option<&Controller>,
    ) -> Result<Status, String> {
        let target = sent.current.target;
        let slots: Vec<_> = sent
            .screens
            .iter()
            .filter(|s| s.phase == Phase::Connected && (target == 0 || s.target == target))
            .map(|s| s.target - 1)
            .collect();
        // Capture the next notification under the same lock as the receipt
        // check. This covers an acknowledgement arriving before we subscribe,
        // and leaves no mutex or worker parked while a TV downloads its PNG.
        let wait = async {
            loop {
                let mut pending = None;
                let status = self.change(|displays, _| {
                    let mut status = displays.status(&self.epoch, target);
                    if displays.stopped || status.current.revision != sent.current.revision {
                        return Err(STALE.into());
                    }
                    if let Some(screen) = slots
                        .iter()
                        .map(|&i| &displays.slots[i])
                        .find(|s| s.ack != Some(s.revision))
                    {
                        pending = Some(screen.changed.subscribe());
                    } else {
                        let (_, proof) = self.confirmed_picture(displays, &slots, target, owner)?;
                        status.live_proof = Some(proof);
                    }
                    Ok(status)
                })?;
                let Some(mut changed) = pending else {
                    return Ok(status);
                };
                changed.changed().await.map_err(|_| ENDED)?;
            }
        };
        tokio::time::timeout(Duration::from_secs(3), wait)
            .await
            .map_err(|_| {
                "Live edit unconfirmed. Check the screen before editing again.".to_owned()
            })?
    }
}
