//! Turns, moves and drags on a picture that a TV already shows.
//!
//! A TV that draws tokens itself keeps the map and every token, so a new turn
//! only has to say where they go. When the GM drags the map, it also gets the
//! change to the still picture under them. That is worked out when the TV
//! asks, from what it has to where the map is by then, so a slow TV skips
//! steps and never falls behind.
//!
//! The frame key, the paint receipt and the lease all stay those of the
//! picture the TV confirmed. A pointer works the same way. Anything this
//! cannot express is a new picture, as before.
use super::*;
use share::scene::{Fresh, Shown};
use std::collections::BTreeSet;

/// More than this is slower than a new picture.
const MAX_SHEET: usize = 1024 * 1024;
/// A drag has stopped when the map rests for this long. Only then is it
/// worth keeping a TV busy with the exact pixels.
const REST: Duration = Duration::from_millis(120);

#[derive(Default)]
pub(super) struct Pieces {
    supported: bool,
    held: Option<Held>,
    moved_at: Option<Instant>,
    /// The last number given to a changed still picture. Never used twice.
    number: u64,
}

/// The sprites and the still picture one TV has for the picture it shows.
struct Held {
    revision: u64,
    sprites: BTreeSet<u64>,
    /// What it still needs for the current pieces. Sent until it says that
    /// it shows them, so a lost reply or a skipped turn costs nothing.
    fresh: Fresh,
    still: Still,
    /// The last change sent, until the TV says that it shows it.
    sent: Option<(Still, BTreeSet<u64>)>,
}

/// The still picture on a TV, and the number the TV knows it by. It is 0
/// until the first change.
#[derive(Clone)]
struct Still {
    number: u64,
    shown: Shown,
}

/// Everything needed to work out a change without holding the display lock.
pub(super) struct Change {
    revision: u64,
    from: Still,
    sprites: BTreeSet<u64>,
    picture: Arc<Picture>,
    sharpen: bool,
}

/// A change that is ready to send.
pub(super) struct Changed {
    revision: u64,
    from: u64,
    shown: Shown,
    sprites: BTreeSet<u64>,
    pieces: Value,
}

impl Change {
    /// None when only a new picture will do.
    pub(super) fn work_out(self) -> Option<Changed> {
        let staged = self.picture.staged()?;
        let (change, shown) = self.from.shown.change_to(&staged.stage, self.sharpen)?;
        let needed = staged.stage.needs(&staged.pieces, &self.sprites);
        let fresh = staged.stage.pack(needed)?;
        let mut pieces = staged.json();
        pieces["still"] = change;
        if let Some(sheet) = fresh.sheet {
            pieces["fresh"] = sheet;
        }
        Some(Changed {
            revision: self.revision,
            from: self.from.number,
            shown,
            sprites: fresh.ids,
            pieces,
        })
    }
}

impl Held {
    /// Whether this TV can show these pieces on the still picture it has,
    /// with nothing but the sprites that are packed already.
    fn is_ready(&self, staged: &media::Staged) -> bool {
        self.still.shown.same_base(&staged.stage)
            && staged
                .stage
                .needs(&staged.pieces, &self.sprites)
                .is_subset(&self.fresh.ids)
    }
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
            still: Still {
                number: 0,
                shown: Shown::exactly(&staged.stage),
            },
            sent: None,
        });
    }

    pub(super) fn observe_pieces(&mut self, req: &Poll, now: Instant) {
        self.pieces.supported = req.pieces.is_some() && req.still.is_some();
        if !self.pieces.supported {
            self.pieces.held = None;
            return;
        }
        let shows_these = self
            .item
            .as_ref()
            .and_then(|item| item.picture.as_ref()?.staged())
            .is_some_and(|staged| req.pieces.as_ref() == Some(&staged.tag));
        if req.ack == Some(self.revision)
            && let Some(held) = &mut self.pieces.held
            && held.revision == self.revision
        {
            if let Some((still, sprites)) = held
                .sent
                .take_if(|(still, _)| Some(still.number) == req.still)
            {
                held.still = still;
                held.sprites.extend(sprites);
            }
            if req.still != Some(held.still.number) {
                // It shows a change that another reply replaced since.
                return self.send_whole(self.revision, now);
            }
            if shows_these {
                let fresh = std::mem::take(&mut held.fresh);
                held.sprites.extend(fresh.ids);
            }
        }
    }

    /// Whether this TV shows a confirmed picture that it can change itself.
    pub(super) fn takes_changes(&self) -> bool {
        self.phase == Phase::Connected
            && self.pieces.supported
            && self.held().is_some()
            && self.ack == Some(self.revision)
            && self.source_confirmed
            && !self.background
            && !self.playback.switching()
    }

    /// Whether this TV can move a map by itself. A lit place on the map has
    /// to move with it, and comes with a new picture.
    pub(super) fn can_follow(&self) -> bool {
        self.takes_changes() && !self.visual.highlights()
    }

    /// Whether this TV only needs new pieces to show the next picture.
    fn can_swap(&self, next: &Picture) -> bool {
        self.takes_changes()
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
        self.output.swap(keep_visuals, false);
        if !keep_visuals {
            self.update_visual(|s| s.visual.advance_picture());
        }
        self.replace_shown(item, picture);
        true
    }

    /// Move the maps of the confirmed picture and keep everything else. The
    /// TV asks for the change when it is ready for one. False leaves the
    /// session as it was, for a new picture instead.
    pub(super) fn follow_camera(&mut self, item: &Presentation, now: Instant) -> bool {
        let Some(picture) = item.picture.as_deref() else {
            return false;
        };
        let follows = self.can_follow()
            && self
                .item
                .as_ref()
                .and_then(|item| item.picture.as_deref())
                .is_some_and(|old| {
                    old.change(picture) == Some(change::Change::Camera)
                        && old
                            .staged()
                            .zip(picture.staged())
                            .is_some_and(|(old, next)| next.stage.same_kind(&old.stage))
                });
        if !follows {
            return false;
        }
        // The change brings every sprite that the TV lacks by then.
        if let Some(held) = &mut self.pieces.held {
            held.fresh = Fresh::default();
        }
        self.output.swap(true, true);
        self.pieces.moved_at = Some(now);
        self.replace_shown(item, picture);
        true
    }

    fn replace_shown(&mut self, item: &Presentation, picture: &Picture) {
        self.swaps += 1;
        self.pointer = self.pointer.redraw();
        self.countdowns.present(item, false);
        if let Some(paint) = &mut self.last_paint {
            paint.variant = picture.variant().map(str::to_owned);
        }
        self.revealing = false;
        self.item = Some(item.clone());
        self.changed.send_replace(());
    }

    /// The pieces for a TV that shows this picture on another turn. The
    /// caller checks the lease, as for every other quick reply.
    pub(super) fn pieces_for(&self, req: &Poll) -> Option<Value> {
        let (held, picture) = self.shown_to(req)?;
        let staged = picture.staged()?;
        if req.pieces.as_ref() == Some(&staged.tag) || !held.is_ready(staged) {
            return None;
        }
        let mut pieces = staged.json();
        if let Some(sheet) = &held.fresh.sheet {
            pieces["fresh"] = sheet.clone();
        }
        Some(pieces)
    }

    fn shown_to(&self, req: &Poll) -> Option<(&Held, &Arc<Picture>)> {
        let held = self.held()?;
        if self.phase != Phase::Connected
            || self.background
            || self.revealing
            || self.ack != Some(self.revision)
            || req.ack != self.ack
            || req.still != Some(held.still.number)
        {
            return None;
        }
        Some((held, self.item.as_ref()?.picture.as_ref()?))
    }

    /// When this TV is due a change to its still picture. A new place for
    /// the map goes at once, and the exact pixels only while it rests.
    fn still_due(&self, req: &Poll) -> Option<(bool, Instant)> {
        let (held, picture) = self.shown_to(req)?;
        let staged = picture.staged()?;
        let moved = self.pieces.moved_at?;
        if !held.is_ready(staged) {
            return Some((false, moved));
        }
        // New pieces on the same still picture go first, and by themselves.
        let rests = req.pieces.as_ref() == Some(&staged.tag) && !held.still.shown.is_exact();
        rests.then_some((true, moved + REST))
    }

    pub(super) fn still_wait(&self, req: &Poll, now: Instant) -> Duration {
        self.still_due(req)
            .map_or(Duration::MAX, |(_, due)| due.saturating_duration_since(now))
    }

    /// The change to work out for this TV, if it is due one and its sources
    /// do not need their regular check first.
    pub(super) fn still_change(&self, token: &str, req: &Poll, now: Instant) -> Option<Change> {
        let (sharpen, due) = self.still_due(req)?;
        let (held, picture) = self.shown_to(req)?;
        if now < due || !self.is_checked(token, now) {
            return None;
        }
        Some(Change {
            revision: self.revision,
            from: held.still.clone(),
            sprites: held.sprites.clone(),
            picture: picture.clone(),
            sharpen,
        })
    }

    /// Add a change to a reply. The TV can have been cleared, or have got
    /// another picture, since it was worked out.
    pub(super) fn send_change(&mut self, req: &Poll, changed: Changed) -> Option<Value> {
        self.shown_to(req)?;
        let held = self.pieces.held.as_mut()?;
        if held.revision != changed.revision || held.still.number != changed.from {
            return None;
        }
        self.pieces.number += 1;
        let number = self.pieces.number;
        let mut pieces = changed.pieces;
        pieces["still"]["from"] = json!(changed.from);
        pieces["still"]["to"] = json!(number);
        let shown = changed.shown;
        held.sent = Some((Still { number, shown }, changed.sprites));
        Some(pieces)
    }

    /// The change was too large. Send this TV the whole picture instead.
    pub(super) fn send_whole(&mut self, revision: u64, now: Instant) {
        let picture = self.item.as_ref().and_then(|item| item.picture.clone());
        if let Some(picture) = picture.filter(|_| self.revision == revision) {
            self.advance_frame(Some(&picture.geometry));
            self.render_due = Some(now + LEASE);
        }
    }

    fn is_checked(&self, token: &str, now: Instant) -> bool {
        self.token.as_deref() == Some(token)
            && self.lease.is_some_and(|until| now < until)
            && self.next_check.is_some_and(|due| now < due)
    }

    /// Add the pieces to a reply that does not read any files, or make one.
    pub(super) fn quick_reply(
        &self,
        token: &str,
        req: &Poll,
        reply: Option<Value>,
        changed: Option<Value>,
        now: Instant,
    ) -> Option<Value> {
        let pieces = changed.or_else(|| self.pieces_for(req));
        let Some(pieces) = pieces.filter(|_| self.is_checked(token, now)) else {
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
            self.quick_reply(token, req, None, None, now)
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
