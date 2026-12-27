//! Turns and moves on a picture that a TV already shows.
//!
//! A TV that draws tokens itself keeps the map and every token, so a new turn
//! only has to say where they go. The frame key, the paint receipt and the
//! lease all stay those of the picture the TV confirmed. A pointer works the
//! same way. Anything this cannot express is a new picture, as before.
use super::*;
use share::scene::Fresh;
use std::collections::BTreeSet;

/// More than this is slower than a new picture.
const MAX_SHEET: usize = 1024 * 1024;

#[derive(Default)]
pub(super) struct Pieces {
    supported: bool,
    held: Option<Held>,
}

/// The sprites one TV has for the picture it shows.
struct Held {
    revision: u64,
    sprites: BTreeSet<u64>,
    /// What it still needs for the current pieces. Sent until it says that
    /// it shows them, so a lost reply or a skipped turn costs nothing.
    fresh: Fresh,
}

impl Session {
    fn held(&self) -> Option<&Held> {
        self.pieces
            .held
            .as_ref()
            .filter(|held| held.revision == self.revision)
    }

    /// The TV has downloaded this picture, with its pieces or flattened.
    pub(super) fn sent_picture(&mut self, picture: &Picture, with_pieces: bool) {
        self.pieces.held = picture.staged().filter(|_| with_pieces).map(|staged| Held {
            revision: self.revision,
            sprites: staged.stage.held(&staged.pieces),
            fresh: Fresh::default(),
        });
    }

    pub(super) fn observe_pieces(&mut self, req: &Poll) {
        self.pieces.supported = req.pieces.is_some();
        if !self.pieces.supported {
            self.pieces.held = None;
            return;
        }
        let staged = self
            .item
            .as_ref()
            .and_then(|item| item.picture.as_ref()?.staged())
            .filter(|staged| req.pieces.as_ref() == Some(&staged.tag));
        if req.ack == Some(self.revision)
            && staged.is_some()
            && let Some(held) = &mut self.pieces.held
            && held.revision == self.revision
        {
            let fresh = std::mem::take(&mut held.fresh);
            held.sprites.extend(fresh.ids);
        }
    }

    /// Whether this TV only needs new pieces to show the next picture.
    fn can_swap(&self, next: &Picture) -> bool {
        self.phase == Phase::Connected
            && self.pieces.supported
            && self.held().is_some()
            && self.ack == Some(self.revision)
            && self.source_confirmed
            && !self.background
            && !self.playback.switching()
            && self
                .item
                .as_ref()
                .and_then(|item| item.picture.as_deref())
                .is_some_and(|old| {
                    old.scene == next.scene
                        && old.geometry.highlights == next.geometry.highlights
                        && old
                            .staged()
                            .zip(next.staged())
                            .is_some_and(|(old, next)| next.stage.same_base(&old.stage))
                })
    }

    /// Change the pieces of the confirmed picture and keep everything else.
    /// False leaves the session as it was, for a new picture instead.
    pub(super) fn swap_pieces(
        &mut self,
        item: &Presentation,
        fresh: Option<&Fresh>,
        keep_visuals: bool,
    ) -> bool {
        let Some((picture, fresh)) = item.picture.as_deref().zip(fresh) else {
            return false;
        };
        let Some(staged) = picture.staged().filter(|_| self.can_swap(picture)) else {
            return false;
        };
        let Some(held) = &mut self.pieces.held else {
            return false;
        };
        // The TV may have downloaded its picture again since they were packed.
        if !staged
            .stage
            .needs(&staged.pieces, &held.sprites)
            .is_subset(&fresh.ids)
        {
            return false;
        }
        held.fresh = fresh.clone();
        self.swaps += 1;
        self.pointer = self.pointer.redraw();
        self.countdowns.present(item, false);
        self.output.swap(keep_visuals);
        if !keep_visuals {
            self.update_visual(|s| s.visual.advance_picture());
        }
        if let Some(paint) = &mut self.last_paint {
            paint.variant = picture.variant().map(str::to_owned);
        }
        self.revealing = false;
        self.item = Some(item.clone());
        self.changed.send_replace(());
        true
    }

    /// The pieces for a TV that shows this picture on another turn. The
    /// caller checks the lease, as for every other quick reply.
    pub(super) fn pieces_for(&self, req: &Poll) -> Option<Value> {
        let shown = req.pieces.as_ref()?;
        let held = self.held()?;
        if self.phase != Phase::Connected
            || self.background
            || self.revealing
            || self.ack != Some(self.revision)
            || req.ack != self.ack
        {
            return None;
        }
        let staged = self.item.as_ref()?.picture.as_ref()?.staged()?;
        if shown == &staged.tag {
            return None;
        }
        let mut pieces = staged.json();
        if let Some(sheet) = &held.fresh.sheet {
            pieces["fresh"] = sheet.clone();
        }
        Some(pieces)
    }

    /// Add the pieces to a reply that does not read any files, or make one.
    pub(super) fn quick_reply(
        &self,
        token: &str,
        req: &Poll,
        reply: Option<Value>,
        now: Instant,
    ) -> Option<Value> {
        let current = self.token.as_deref() == Some(token)
            && self.lease.is_some_and(|until| now < until)
            && self.next_check.is_some_and(|due| now < due);
        let Some(pieces) = self.pieces_for(req).filter(|_| current) else {
            return reply;
        };
        let mut reply = reply.unwrap_or_else(|| self.no_change());
        reply["pieces"] = pieces;
        Some(reply)
    }

    fn no_change(&self) -> Value {
        json!({"state":"pieces","revision":self.revision})
    }

    /// A save can overtake the regular check of a TV's sources. If it kept
    /// the picture, the TV keeps it too and asks again at once. It gets no
    /// new lease, and any pieces only once a check has passed.
    pub(super) fn kept_reply(&self, token: &str, req: &Poll, now: Instant) -> Option<Value> {
        let kept = self.token.as_deref() == Some(token)
            && req.pieces.is_some()
            && self.ack == Some(self.revision)
            && req.ack == self.ack
            && self.can_redraw()
            && !self.background
            && !self.revealing
            && self.lease.is_some_and(|until| now < until)
            && self
                .item
                .as_ref()
                .is_some_and(|item| item.picture.is_some());
        kept.then(|| {
            self.quick_reply(token, req, None, now)
                .unwrap_or_else(|| self.no_change())
        })
    }
}

impl ScreenHub {
    /// Pack what each TV lacks for this picture before taking the lock to
    /// show it. None for a TV that needs the whole picture.
    pub(super) fn pack_pieces(&self, picture: &Picture) -> Vec<Option<Fresh>> {
        let Some(staged) = picture.staged() else {
            return Vec::new();
        };
        let held = self.change(|displays, _| {
            Ok(displays
                .slots
                .iter()
                .map(|s| {
                    let held = s.held().filter(|_| s.can_swap(picture))?;
                    Some(staged.stage.needs(&staged.pieces, &held.sprites))
                })
                .collect::<Vec<_>>())
        });
        let mut packed: Vec<(BTreeSet<u64>, Option<Fresh>)> = Vec::new();
        held.unwrap_or_default()
            .into_iter()
            .map(|needed| {
                let needed = needed?;
                // Screens of a group nearly always need the same ones.
                if let Some((_, fresh)) = packed.iter().find(|(ids, _)| *ids == needed) {
                    return fresh.clone();
                }
                let fresh = staged
                    .stage
                    .pack(needed.clone())
                    .filter(|fresh| fresh.size() <= MAX_SHEET);
                packed.push((needed, fresh.clone()));
                fresh
            })
            .collect()
    }
}
