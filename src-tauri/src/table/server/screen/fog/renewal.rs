//! Reserve exact, already-painted revisions for one explicit reveal.
//! A reservation never extends the TV lease or blocks Blank. A host error
//! after the file commit withdraws the affected copies.
use super::*;
use crate::storage::Element;

struct Copy {
    slot: usize,
    revision: u64,
    token: Option<String>,
    size: Option<[u32; 2]>,
    item: Presentation,
    confirmed: bool,
}
impl Copy {
    fn current(&self, session: &Session) -> bool {
        session.revealing && session.revision == self.revision && session.token == self.token
    }
    fn eligible(&self, session: &Session) -> bool {
        self.confirmed
            && session.phase == Phase::Connected
            && session.dimensions == self.size
            && session.ack == Some(self.revision)
            && session.lease.is_some()
    }
}

pub(super) struct Renewal<'a> {
    hub: &'a ScreenHub,
    copies: Vec<Copy>,
    pub committed: bool,
}

impl<'a> Renewal<'a> {
    pub fn reserve(hub: &'a ScreenHub, id: &str) -> Result<Self, String> {
        let copies = hub.change(|displays, _| {
            if displays.stopped {
                return Err(ENDED.into());
            }
            let mut copies = Vec::new();
            for (slot, s) in displays.slots.iter().enumerate() {
                let Some(item) = &s.item else { continue };
                let Some(picture) = &item.picture else {
                    continue;
                };
                if !picture.scene.items.iter().any(|layer| {
                    layer.kind == "map" && !layer.hidden && layer.source_id.as_deref() == Some(id)
                }) {
                    continue;
                }
                if s.revealing {
                    return Err("Wait for the current reveal to finish.".into());
                }
                copies.push(Copy {
                    slot,
                    revision: s.revision,
                    token: s.token.clone(),
                    size: s.dimensions,
                    item: item.clone(),
                    confirmed: s.ack == Some(s.revision)
                        && s.lease.is_some()
                        && s.phase == Phase::Connected,
                });
            }
            for copy in &copies {
                displays.slots[copy.slot].revealing = true;
            }
            Ok(copies)
        })?;
        Ok(Self {
            hub,
            copies,
            committed: false,
        })
    }

    pub fn refresh(
        &self,
        state: &AppState,
        previous: &Element,
        saved: &Element,
        caller: Option<&Controller>,
    ) -> usize {
        let epoch = state.version();
        let mut count = 0;
        let mut rendered = HashMap::new();
        for copy in &self.copies {
            if !copy.confirmed {
                continue;
            }
            let Some(old) = &copy.item.picture else {
                continue;
            };
            let key = (&old.digest, &copy.item.fingerprint);
            let updated = rendered.entry(key).or_insert_with(|| {
                if state.version() != epoch || self.hub.check_campaign(state).is_err() {
                    return None;
                }
                let (picture, _, proof) = Picture::after_reveal(state, &old.scene).ok()?;
                Some((Arc::new(picture), proof))
            });
            let Some((picture, proof)) = updated else {
                continue;
            };
            // Compare the old permission proof with only this verified map
            // revision substituted. No editor drafts or other changes qualify.
            if !share::scene::prior_to_reveal(
                state,
                &old.scene,
                previous,
                &saved.version,
                &copy.item.fingerprint,
            ) || !picture.valid(state, proof)
                || self.hub.check_campaign(state).is_err()
            {
                continue;
            }
            let prior = copy.item.owner.as_ref();
            if prior.is_some_and(|o| o.authorise(state, &self.hub.campaign).is_err()) {
                continue;
            }
            let Ok(seats) = caller
                .or(prior)
                .map(|o| o.authorise(state, &self.hub.campaign))
                .transpose()
            else {
                continue;
            };
            // Both controllers are on this host. Check both under its seat
            // lock, without trying to acquire the same mutex a second time.
            if let (Some(prior), Some(seats)) = (prior, &seats)
                && !seats.get(&prior.token).is_some_and(|s| {
                    s.gm && s.epoch == prior.epoch && s.player_id.as_ref() == Some(&prior.player)
                })
            {
                continue;
            }
            let result = self.hub.change(|displays, now| {
                let session = &mut displays.slots[copy.slot];
                if displays.stopped
                    || !copy.current(session)
                    || !copy.eligible(session)
                    || state.version() != epoch
                    || displays.removing.as_deref() == Some(&picture.scene.id)
                {
                    return Ok(false);
                }
                let mut item = copy.item.clone();
                item.picture = Some(picture.clone());
                item.fingerprint = proof.clone();
                session.present(&item, false, now);
                Ok(true)
            });
            if result == Ok(true) {
                count += 1;
            }
        }
        count
    }
}

impl Drop for Renewal<'_> {
    fn drop(&mut self) {
        let _ = self.hub.change(|displays, _| {
            for copy in &self.copies {
                let s = &mut displays.slots[copy.slot];
                if !copy.current(s) {
                    continue;
                }
                if self.committed {
                    s.clear();
                } else {
                    s.revealing = false;
                    s.changed.send_replace(());
                }
            }
            Ok(())
        });
    }
}
