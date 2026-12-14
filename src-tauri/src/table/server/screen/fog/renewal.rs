//! Reserve specific displays for a verified fog or map detail edit.
//! A reservation never extends the TV lease or blocks Blank. A host error
//! after the file commit withdraws the affected copies.
use super::*;
use crate::storage::Element;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum MapChange {
    Fog,
    Details,
}

impl MapChange {
    fn eligible(self, session: &Session) -> bool {
        session.phase == Phase::Connected
            && session.lease.is_some()
            && (session.ack == Some(session.revision)
                || (self == Self::Details && session.pending_map_redraw))
    }
}

struct Copy {
    slot: usize,
    revision: u64,
    token: Option<String>,
    size: Option<[u32; 2]>,
    item: Presentation,
    eligible: bool,
}
impl Copy {
    fn current(&self, session: &Session) -> bool {
        session.revealing && session.revision == self.revision && session.token == self.token
    }
}

pub(super) struct Renewal<'a> {
    hub: &'a ScreenHub,
    copies: Vec<Copy>,
    change: MapChange,
    pub committed: bool,
}

impl<'a> Renewal<'a> {
    pub fn is_empty(&self) -> bool {
        self.copies.is_empty()
    }

    pub fn reserve(hub: &'a ScreenHub, id: &str, change: MapChange) -> Result<Self, String> {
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
                    return Err("Wait for the current map update to finish.".into());
                }
                copies.push(Copy {
                    slot,
                    revision: s.revision,
                    token: s.token.clone(),
                    size: s.dimensions,
                    item: item.clone(),
                    eligible: change.eligible(s),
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
            change,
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
            if !copy.eligible {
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
                let (picture, _, proof) = Picture::after_map_edit(state, &old.scene).ok()?;
                Some((Arc::new(picture), proof))
            });
            let Some((picture, proof)) = updated else {
                continue;
            };
            // Compare the old permission proof with only this verified map
            // revision substituted. No editor drafts or other changes qualify.
            if !share::scene::prior_to_map_edit(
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
                    || !self.change.eligible(session)
                    || session.dimensions != copy.size
                    || state.version() != epoch
                    || displays.removing.as_deref() == Some(&picture.scene.id)
                {
                    return Ok(false);
                }
                let mut item = copy.item.clone();
                item.fingerprint = proof.clone();
                if self.change == MapChange::Details && old.digest == picture.digest {
                    // Private or disabled details can change the proof without
                    // changing any pixels. Keep the existing paint and pointer.
                    session.item = Some(item);
                    session.revealing = false;
                    session.changed.send_replace(());
                } else {
                    item.picture = Some(picture.clone());
                    let deadline = session.render_due;
                    session.present(&item, false, now);
                    if self.change == MapChange::Details {
                        session.pending_map_redraw = true;
                        // A burst of edits must never extend the paint deadline.
                        if deadline.is_some() {
                            session.render_due = deadline;
                        }
                    }
                }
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
