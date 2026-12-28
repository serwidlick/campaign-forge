//! Reserve specific displays for a verified map, fog or encounter edit.
//! A reservation never extends the TV lease or blocks Blank. A host error
//! after the file commit withdraws the affected copies.
use super::*;
use crate::storage::Element;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum SourceChange {
    Unchanged,
    Redraw,
    Date,
    ApplyFog,
    Withdraw,
}

struct Copy {
    slot: usize,
    revision: u64,
    token: Option<String>,
    item: Presentation,
    direct: bool,
    map_link: bool,
    // A combatant's page. Only its portrait and name are on the screen.
    token_page: bool,
}
impl Copy {
    fn current(&self, session: &Session) -> bool {
        session.revealing && session.edition() == self.revision && session.token == self.token
    }
}

// Shared only across copies with the same scene digest and approved sources
// in one attempt. Delivery and controller checks still run for every display.
struct Redraw {
    picture: Arc<Picture>,
    proof: String,
    keep_frame: bool,
    turn_changed: bool,
    keep_visuals: bool,
}

// The encounter follows the active combatant through a reordering. Its
// private ID is used only on the host, after the rendered board has already
// established that the new turn can be shown to the players.
fn active_combatant(encounter: &Element) -> Option<&str> {
    let data = &encounter.meta.extra;
    let turn = usize::try_from(data.get("turn")?.as_u64()?).ok()?;
    data.get("combatants")?
        .get(turn)?
        .get("id")?
        .as_str()
        .filter(|id| !id.is_empty())
}

fn public_turn_changed(new: &Picture, previous: &Element, saved: &Element) -> bool {
    if new.active_turn.is_none()
        || saved.meta.kind != "encounter"
        || !new.scene.items.iter().any(|item| {
            !item.hidden
                && item.kind == "initiative"
                && item.source_id.as_ref() == Some(&saved.meta.id)
        })
    {
        return false;
    }
    if previous.meta.extra.get("status") != saved.meta.extra.get("status") {
        return true;
    }
    // Reordering or changing a public label must not trigger a turn cue.
    matches!((active_combatant(previous), active_combatant(saved)), (Some(a), Some(b)) if a != b)
}

impl Session {
    pub(super) fn trigger_turn(&mut self, cue_at: &mut Option<u64>) {
        self.queue_visual(scenes::CueEvent::Turn);
        let at = *cue_at.get_or_insert_with(|| playback::clock() + playback::LEAD_MS);
        if self.playback.trigger_turn(at) {
            self.changed.send_replace(());
        }
    }
}

impl Redraw {
    fn prepare(
        state: &AppState,
        old: &Picture,
        original_proof: &str,
        previous: &Element,
        saved: &Element,
        change: SourceChange,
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
        let mut show = old.show.clone();
        if saved.meta.kind == "encounter" {
            show.reset_encounter(&saved.meta.id);
        }
        let (mut picture, _, proof) =
            Picture::after_source_edit(state, &old.scene, old, &show).ok()?;
        // A pin or turn update must not approve a new handout label,
        // event countdown or battle grid in another layer of the scene.
        if old.geometry.reviewed != picture.geometry.reviewed
            || (change != SourceChange::Date && old.date_labels != picture.date_labels)
        {
            return None;
        }
        let keep_frame = change != SourceChange::ApplyFog && picture.digest == old.digest;
        if keep_frame {
            // Keep the live edit session while updating host-only dependencies.
            picture.approved_sources.clone_from(&old.approved_sources);
        }
        // Substitute only the exact revision we saved. An unrelated change
        // to the previously approved sources requires another preview. Keep
        // this between drawing and `valid`: read any earlier, it could miss a
        // file that changed just before it was drawn.
        if !share::scene::prior_to_source_edit(
            state,
            &old.scene,
            previous,
            &saved.version,
            original_proof,
        ) {
            return None;
        }
        let turn_changed = public_turn_changed(&picture, previous, saved)
            && (old.show == picture.show || old.active_turn != picture.active_turn);
        // Moving a token repaints this encounter without starting a turn, and
        // so does a new portrait on one. If a public turn disappears, still
        // discard its queued announcement.
        let battle_redraw = old.active_turn == picture.active_turn
            && (old.geometry.shows_token(&saved.meta.id)
                || (saved.meta.kind == "encounter"
                    && picture.scene.items.iter().any(|item| {
                        !item.hidden
                            && item.kind == "battle"
                            && item.source_id.as_ref() == Some(&saved.meta.id)
                    })));
        Some(Self {
            picture: Arc::new(picture),
            proof,
            keep_frame,
            turn_changed,
            keep_visuals: turn_changed || battle_redraw || saved.meta.kind == "event",
        })
    }
}

pub(super) struct Renewal<'a> {
    hub: &'a ScreenHub,
    _edit: std::sync::MutexGuard<'a, ()>,
    copies: Vec<Copy>,
    pub committed: bool,
}

/// Only a changed picture needs a new receipt. Slot revisions survive
/// disconnects, so a replacement screen cannot inherit this wait.
pub(super) struct PendingPaint {
    slot: usize,
    revision: u64,
}

impl PendingPaint {
    fn deadline(&self, screen: &Session, started: Instant) -> Option<Instant> {
        if !screen.can_redraw()
            || screen.background
            || screen.revision != self.revision
            || (screen.ack == Some(self.revision) && !screen.awaits_change())
        {
            return None;
        }
        // A missing TV gets one second to pick up the frame. Once issued,
        // let a slow decoder finish within the receiver's 7s request limit.
        // A late poll or retry must not restart the budget for this save.
        let request = Duration::from_secs(7);
        let budget = if screen.sent == Some(self.revision) && !screen.awaits_change() {
            request
        } else {
            Duration::from_secs(1)
        };
        Some((started + budget).min(screen.last_seen + request))
    }

    pub async fn wait(self, hub: &ScreenHub, started: Instant) {
        // Subscribe under the same lock as acknowledge. Volume changes can
        // wake us too. Blank or a newer picture ends this wait immediately.
        while let Ok(Some((until, mut updates))) = hub.change(|displays, now| {
            let screen = &displays.slots[self.slot];
            Ok(self
                .deadline(screen, started)
                .filter(|until| now < *until)
                .map(|until| (until, screen.changed.subscribe())))
        }) {
            // Issuing the frame does not wake subscribers. Recheck once
            // at the pickup deadline before giving up on the receiver.
            if let Ok(Err(_)) = tokio::time::timeout_at(until.into(), updates.changed()).await {
                break;
            }
        }
    }
}

#[test]
fn turn_wait_only_gives_an_in_flight_frame_the_remaining_request_time() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.phase = Phase::Connected;
    screen.lease = Some(now + LEASE);
    screen.source_confirmed = true;
    let paint = PendingPaint {
        slot: 0,
        revision: screen.revision,
    };
    let deadline = |s: &Session| paint.deadline(s, now);
    assert_eq!(deadline(&screen), Some(now + Duration::from_secs(1)));
    screen.sent = Some(screen.revision);
    screen.last_seen = now - Duration::from_secs(2);
    assert_eq!(deadline(&screen), Some(now + Duration::from_secs(5)));
    screen.last_seen = now + Duration::from_secs(2);
    assert_eq!(deadline(&screen), Some(now + Duration::from_secs(7)));
    screen.last_seen = now - Duration::from_secs(8);
    assert!(deadline(&screen).unwrap() < now);
    screen.last_seen = now;
    screen.background = true;
    assert!(deadline(&screen).is_none());
    screen.background = false;
    screen.ack = screen.sent;
    assert!(deadline(&screen).is_none());
    screen.ack = None;
    screen.phase = Phase::Closing;
    assert!(deadline(&screen).is_none());
}

impl<'a> Renewal<'a> {
    pub fn is_empty(&self) -> bool {
        self.copies.is_empty()
    }

    pub fn reserve(hub: &'a ScreenHub, id: &str) -> Result<Self, String> {
        Self::reserve_matching(hub, Some(id))
    }

    pub fn reserve_calendar(hub: &'a ScreenHub) -> Result<Self, String> {
        Self::reserve_matching(hub, None)
    }

    fn reserve_matching(hub: &'a ScreenHub, source: Option<&str>) -> Result<Self, String> {
        // Each save proves its predecessor against the other sources on disk.
        // Avoid interleaving two such writes, without holding the display lock.
        let edit = hub.source_edits.lock().map_err(|_| ENDED)?;
        let key = source.map(str::to_ascii_lowercase);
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
                let direct = picture.scene.items.iter().any(|layer| {
                    !layer.hidden
                        && match source {
                            Some(id) => {
                                matches!(
                                    layer.kind.as_str(),
                                    "map"
                                        | "initiative"
                                        | "battle"
                                        | "handout"
                                        | "portrait"
                                        | "date"
                                ) && layer.source_id.as_deref() == Some(id)
                            }
                            None => layer.kind == "date",
                        }
                });
                let map_link = key
                    .as_ref()
                    .is_some_and(|id| picture.geometry.map_links.contains(id));
                let token_page = source.is_some_and(|id| picture.geometry.shows_token(id));
                if !direct && !map_link && !token_page {
                    continue;
                }
                debug_assert!(!s.revealing);
                copies.push(Copy {
                    slot,
                    revision: s.edition(),
                    token: s.token.clone(),
                    item: item.clone(),
                    direct,
                    map_link,
                    token_page,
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
            committed: false,
        })
    }

    // A page may be selected directly on one TV and supply an indirect
    // map detail on another. Release unaffected copies, including any
    // paint in flight, before attempting a redraw.
    fn retain_changed(
        &mut self,
        change: SourceChange,
        access_changed: bool,
        unreviewed_pin: bool,
        looks_changed: bool,
    ) {
        let _ = self.hub.change(|displays, _| {
            self.copies.retain(|copy| {
                let screen = &mut displays.slots[copy.slot];
                if !copy.current(screen) {
                    return false;
                }
                if copy.map_link && unreviewed_pin {
                    screen.fail();
                    return false;
                }
                if copy.direct && change == SourceChange::Withdraw {
                    screen.clear();
                    return false;
                }
                if (copy.direct && change != SourceChange::Unchanged)
                    || (copy.map_link && access_changed)
                    || (copy.token_page && looks_changed)
                {
                    return true;
                }
                screen.revealing = false;
                screen.changed.send_replace(());
                false
            });
            Ok(())
        });
    }

    pub fn refresh(
        &mut self,
        state: &AppState,
        previous: &Element,
        saved: &Element,
        caller: Option<&Controller>,
        change: SourceChange,
    ) -> Vec<PendingPaint> {
        let access_changed = self.copies.iter().any(|copy| copy.map_link)
            && share::scene::map_link_visible(state, &previous.meta)
                != share::scene::map_link_visible(state, &saved.meta);
        // Changing access on its own can refresh a shared marker. A turn
        // save must not double as approval for a new pin or linked caption.
        let unreviewed_pin = saved.meta.kind == "encounter"
            && change != SourceChange::Unchanged
            && (access_changed || previous.meta.name != saved.meta.name)
            && share::scene::map_link_visible(state, &saved.meta);
        let looks_changed = share::scene::looks_differ(&previous.meta, &saved.meta);
        self.retain_changed(change, access_changed, unreviewed_pin, looks_changed);
        if self.copies.is_empty() {
            return Vec::new();
        }
        self.refresh_with(state, caller, |old, proof| {
            Redraw::prepare(state, old, proof, previous, saved, change)
        })
    }

    pub fn refresh_calendar(
        &self,
        state: &AppState,
        previous: &Value,
        saved: &Value,
        caller: Option<&Controller>,
    ) -> Vec<PendingPaint> {
        self.refresh_with(state, caller, |old, original| {
            let mut show = old.show.clone();
            show.reset_day();
            let (mut picture, _, proof) =
                Picture::after_source_edit(state, &old.scene, old, &show).ok()?;
            if old.geometry.reviewed != picture.geometry.reviewed
                || !share::scene::prior_to_calendar_edit(
                    state, &old.scene, previous, saved, original,
                )
            {
                return None;
            }
            let keep_frame = picture.digest == old.digest;
            if keep_frame {
                picture.approved_sources.clone_from(&old.approved_sources);
            }
            Some(Redraw {
                picture: Arc::new(picture),
                proof,
                keep_frame,
                turn_changed: false,
                keep_visuals: true,
            })
        })
    }

    fn refresh_with(
        &self,
        state: &AppState,
        caller: Option<&Controller>,
        prepare: impl Fn(&Picture, &str) -> Option<Redraw>,
    ) -> Vec<PendingPaint> {
        let mut paints = Vec::new();
        let mut cue_at = None;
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
                let key = (&old.digest, &old.approved_sources, &copy.item.fingerprint);
                let redraw = rendered.entry(key).or_insert_with(|| {
                    if state.version() != epoch || self.hub.check_campaign(state).is_err() {
                        return None;
                    }
                    prepare(old, &copy.item.fingerprint)
                });
                if let Some(redraw) = redraw
                    && let Ok(Some(paint)) =
                        self.install(state, copy, redraw, caller, epoch, &mut cue_at)
                {
                    paints.push(paint);
                }
            }
            if state.version() == epoch {
                break;
            }
        }
        paints
    }

    fn install(
        &self,
        state: &AppState,
        copy: &Copy,
        redraw: &Redraw,
        caller: Option<&Controller>,
        epoch: u64,
        cue_at: &mut Option<u64>,
    ) -> Result<Option<PendingPaint>, String> {
        let Redraw {
            picture,
            proof,
            keep_frame,
            turn_changed,
            keep_visuals,
        } = redraw;
        if !picture.valid(state, proof) {
            return Ok(None);
        }
        self.hub.check_campaign(state)?;
        let _seats = Controller::authorise_presentation(
            state,
            &self.hub.campaign,
            caller,
            copy.item.owner.as_ref(),
        )?;
        let mut packed = self.hub.pack_pieces(picture);
        let fresh = packed.get_mut(copy.slot).and_then(Option::take);
        self.hub.change(|displays, now| {
            let session = &mut displays.slots[copy.slot];
            if displays.stopped
                || !copy.current(session)
                || !session.can_redraw()
                || session.dimensions.is_none()
                || state.version() != epoch
                || displays.removing.as_deref() == Some(&picture.scene.id)
            {
                return Ok(None);
            }
            let mut item = copy.item.clone();
            item.fingerprint = proof.clone();
            item.picture = Some(picture.clone());
            if *keep_frame {
                // Private or disabled details can change the proof without
                // changing any pixels. Keep the existing paint and pointer.
                session.item = Some(item);
                session.output.source_changed();
                session.revealing = false;
                session.changed.send_replace(());
                Ok(None)
            } else {
                let deadline = session.render_due;
                let update = Update {
                    fresh: fresh.as_ref(),
                    live: false,
                    keep_visuals: *keep_visuals,
                    confirm: true,
                };
                let route = session.update_picture(&item, &update, now);
                if route == Route::Whole {
                    session.source_confirmed = true;
                    // A burst of edits must never extend the paint deadline.
                    if deadline.is_some() {
                        session.render_due = deadline;
                    }
                }
                if *turn_changed {
                    session.trigger_turn(cue_at);
                }
                // With new pieces alone there is no paint to wait for.
                Ok((route != Route::Pieces).then_some(PendingPaint {
                    slot: copy.slot,
                    revision: session.revision,
                }))
            }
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
                // A portrait that could not be redrawn is checked by the next
                // poll like any other source. Most saves of a character do
                // not touch it, and must not take a fight off the TV.
                if self.committed && (copy.direct || copy.map_link) {
                    s.fail();
                } else {
                    s.revealing = false;
                    s.changed.send_replace(());
                }
            }
            Ok(())
        });
    }
}
