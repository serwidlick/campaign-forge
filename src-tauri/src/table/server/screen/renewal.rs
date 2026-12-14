//! Reserve specific displays for a verified map, fog or encounter edit.
//! A reservation never extends the TV lease or blocks Blank. A host error
//! after the file commit withdraws the affected copies.
use super::*;
use crate::storage::Element;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum SourceChange {
    Fog,
    Save,
}

struct Copy {
    slot: usize,
    revision: u64,
    token: Option<String>,
    item: Presentation,
}
impl Copy {
    fn current(&self, session: &Session) -> bool {
        session.revealing && session.revision == self.revision && session.token == self.token
    }
}

// Shared only across copies with the same scene digest and approved sources
// in one attempt. Delivery and controller checks still run for every display.
struct Redraw {
    picture: Arc<Picture>,
    proof: String,
}

impl Redraw {
    fn prepare(
        state: &AppState,
        old: &Picture,
        original_proof: &str,
        previous: &Element,
        saved: &Element,
    ) -> Option<Self> {
        // A single page can also appear as a handout. Never take a new
        // title or body into that layer without its own preview.
        if (previous.meta.name != saved.meta.name || previous.body != saved.body)
            && old.scene.items.iter().any(|layer| {
                !layer.hidden
                    && layer.kind == "handout"
                    && layer.source_id.as_ref() == Some(&saved.meta.id)
            })
        {
            return None;
        }
        let (picture, _, proof) = Picture::after_source_edit(state, &old.scene).ok()?;
        // Substitute only the exact revision we saved. An unrelated change
        // to the previously approved sources requires another preview.
        if !share::scene::prior_to_source_edit(
            state,
            &old.scene,
            previous,
            &saved.version,
            original_proof,
        ) {
            return None;
        }
        Some(Self {
            picture: Arc::new(picture),
            proof,
        })
    }
}

pub(super) struct Renewal<'a> {
    hub: &'a ScreenHub,
    _edit: std::sync::MutexGuard<'a, ()>,
    copies: Vec<Copy>,
    change: SourceChange,
    pub committed: bool,
}

impl<'a> Renewal<'a> {
    pub fn is_empty(&self) -> bool {
        self.copies.is_empty()
    }

    pub fn reserve(hub: &'a ScreenHub, id: &str, change: SourceChange) -> Result<Self, String> {
        // Each save proves its predecessor against the other sources on disk.
        // Avoid interleaving two such writes, without holding the display lock.
        let edit = hub.source_edits.lock().map_err(|_| ENDED)?;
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
                    matches!(
                        layer.kind.as_str(),
                        "map" | "initiative" | "handout" | "portrait"
                    ) && !layer.hidden
                        && layer.source_id.as_deref() == Some(id)
                }) {
                    continue;
                }
                debug_assert!(!s.revealing);
                copies.push(Copy {
                    slot,
                    revision: s.revision,
                    token: s.token.clone(),
                    item: item.clone(),
                });
            }
            for copy in &copies {
                displays.slots[copy.slot].revealing = true;
            }
            Ok(copies)
        })?;
        Ok(Self {
            hub,
            _edit: edit,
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
        let mut count = 0;
        // An unrelated save can invalidate a scan. Retry from disk with the
        // original proof, skipping any copy already installed or superseded.
        for _ in 0..3 {
            let epoch = state.version();
            let mut rendered = HashMap::new();
            for copy in &self.copies {
                if state.version() != epoch {
                    break;
                }
                if self.hub.change(|displays, _| {
                    let s = &displays.slots[copy.slot];
                    Ok(copy.current(s) && s.can_redraw())
                }) != Ok(true)
                {
                    continue;
                }
                let Some(old) = &copy.item.picture else {
                    continue;
                };
                let key = (&old.digest, &copy.item.fingerprint);
                let redraw = rendered.entry(key).or_insert_with(|| {
                    if state.version() != epoch || self.hub.check_campaign(state).is_err() {
                        return None;
                    }
                    Redraw::prepare(state, old, &copy.item.fingerprint, previous, saved)
                });
                if let Some(redraw) = redraw
                    && self.install(state, copy, redraw, caller, epoch) == Ok(true)
                {
                    count += 1;
                }
            }
            if state.version() == epoch {
                break;
            }
        }
        count
    }

    fn install(
        &self,
        state: &AppState,
        copy: &Copy,
        redraw: &Redraw,
        caller: Option<&Controller>,
        epoch: u64,
    ) -> Result<bool, String> {
        let Redraw { picture, proof } = redraw;
        if !picture.valid(state, proof) {
            return Ok(false);
        }
        self.hub.check_campaign(state)?;
        let prior = copy.item.owner.as_ref();
        // When a remote GM edits another GM's presentation, verify both.
        // Both use the same host seat lock. Release it before the second
        // file read, then recheck the original seat under the final guard.
        if let (Some(_), Some(owner)) = (caller, prior) {
            drop(owner.authorise(state, &self.hub.campaign)?);
        }
        let seats = caller
            .or(prior)
            .map(|owner| owner.authorise(state, &self.hub.campaign))
            .transpose()?;
        if let (Some(_), Some(owner), Some(seats)) = (caller, prior, &seats)
            && !seats.get(&owner.token).is_some_and(|s| owner.holds_seat(s))
        {
            return Ok(false);
        }
        self.hub.change(|displays, now| {
            let session = &mut displays.slots[copy.slot];
            if displays.stopped
                || !copy.current(session)
                || !session.can_redraw()
                || session.dimensions.is_none()
                || state.version() != epoch
                || displays.removing.as_deref() == Some(&picture.scene.id)
            {
                return Ok(false);
            }
            let mut item = copy.item.clone();
            item.fingerprint = proof.clone();
            if self.change == SourceChange::Save
                && copy
                    .item
                    .picture
                    .as_ref()
                    .is_some_and(|old| old.digest == picture.digest)
            {
                // Private or disabled details can change the proof without
                // changing any pixels. Keep the existing paint and pointer.
                session.item = Some(item);
                session.revealing = false;
                session.changed.send_replace(());
            } else {
                item.picture = Some(picture.clone());
                let deadline = session.render_due;
                session.present(&item, false, now);
                session.source_confirmed = true;
                // A burst of edits must never extend the paint deadline.
                if deadline.is_some() {
                    session.render_due = deadline;
                }
            }
            Ok(true)
        })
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
