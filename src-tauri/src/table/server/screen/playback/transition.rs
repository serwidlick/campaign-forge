//! A pending Show never takes ownership of the old frame or lease. Commit
//! under the display lock only after every selected pairing is still ready.
use super::*;

const READY_LIMIT: Duration = Duration::from_secs(10);

#[derive(Clone)]
struct Destination {
    slot: usize,
    revision: u64,
    last_copy: Option<String>,
    capabilities: Option<Capabilities>,
    dimensions: Option<[u32; 2]>,
}

#[derive(Clone)]
pub(super) struct Pending {
    pub item: Presentation,
    pub program: Program,
    proof: String,
    members: Arc<Vec<Destination>>,
    target: usize,
    deadline: Instant,
}

#[derive(Clone, Copy, Default)]
struct Offset {
    position: u64,
    seek_floor_ms: u64,
}

impl Program {
    fn playlist_offset(&self, playlist: Playlist, start: u64) -> Option<Offset> {
        if self.interrupted || self.stopped || self.status == StatusCode::Stopped {
            return None;
        }
        // A receiver reports Finished after its own last routed track.
        // Only the shared clock knows when the entire playlist ends.
        let group = self.unique_playlist(playlist)?;
        let position = group.clock.elapsed(self.elapsed(start));
        (playlist.repeat || position < playlist.duration_ms).then_some(Offset {
            position,
            seek_floor_ms: group.clock.seek_floor_ms,
        })
    }

    fn music_offset(&self, voice: &Voice, start: u64) -> Option<u64> {
        if self.interrupted || self.stopped {
            return None;
        }
        let previous = self
            .voices
            .iter()
            // A playlist playhead includes other tracks and their delays.
            // Never reuse it as a position within this recording.
            .find(|v| {
                v.playlist.is_none()
                    && v.track.video.is_none()
                    && v.stream.revision == voice.stream.revision
            })?;
        let elapsed = if previous.track.manual {
            let at = if self.paused { self.start } else { start };
            at.saturating_sub(previous.trigger?)
        } else if let Some(group) = self.group(previous) {
            group.clock.elapsed(self.elapsed(start))
        } else {
            self.elapsed(start)
        };
        Some(
            elapsed
                .saturating_add(previous.offset)
                .saturating_sub(previous.track.delay_ms),
        )
    }
}

impl Displays {
    // Staging a media switch does not advance the old picture revision.
    // A timed-out replacement can race both its own Show and a new proposal.
    // Retire the late proof without tearing down a different pending group.
    pub(in super::super) fn cancel_show(&mut self, slots: &[usize], cmd: &Command, target: usize) {
        let other = slots.iter().any(|&i| {
            self.slots[i]
                .playback
                .pending
                .as_ref()
                .is_some_and(|p| p.target != target || Some(&p.proof) != cmd.proof.as_ref())
        });
        for &i in slots {
            let slot = &mut self.slots[i];
            if other {
                slot.playback.generation += 1;
            } else {
                slot.playback.cancel_pending();
                slot.advance();
            }
        }
    }

    // Only a fresh Show reviewed for the exact pending group may supersede
    // it. Never cancel a subset or combine independent switches. The caller
    // holds the commit lock through all remaining validation and assignment.
    pub(in super::super) fn check_switch(
        &self,
        slots: &[usize],
        target: usize,
        expected: Option<&str>,
    ) -> Result<(), String> {
        if slots
            .iter()
            .all(|&i| match (&self.slots[i].playback.pending, expected) {
                (None, None) => true,
                (Some(p), Some(id)) => {
                    p.program.id == id
                        && p.target == target
                        && p.members.iter().map(|m| m.slot).eq(slots.iter().copied())
                }
                _ => false,
            })
        {
            Ok(())
        } else {
            Err(
                "The pending switch changed. Preview the same screens again or cancel the switch."
                    .into(),
            )
        }
    }

    pub(in super::super) fn stage_playback(
        &mut self,
        slots: &[usize],
        target: usize,
        item: Presentation,
        plan: Plan,
        proof: &str,
        now: Instant,
    ) -> Result<(), String> {
        let id = Uuid::new_v4().to_string();
        let members = Arc::new(
            slots
                .iter()
                .map(|&i| Destination {
                    slot: i,
                    revision: self.slots[i].revision,
                    last_copy: self.last_copy(i, target).map(str::to_owned),
                    capabilities: self.slots[i].playback.capabilities,
                    dimensions: self.slots[i].dimensions,
                })
                .collect::<Vec<_>>(),
        );
        let mut proposals = vec![];
        for &i in slots {
            let mut program = Program::new(&id, &item, plan.for_slot(i))?;
            // An explicitly silent TV needs no media support. It can take
            // part in the same cut without receiving any clip information.
            if program.voices.is_empty() {
                program.status = StatusCode::Ready;
            }
            program.check_size()?;
            proposals.push(Pending {
                proof: proof.to_owned(),
                item: item.clone(),
                program,
                members: members.clone(),
                target,
                deadline: now + READY_LIMIT,
            });
        }
        for (&i, pending) in slots.iter().zip(proposals) {
            let slot = &mut self.slots[i];
            slot.playback.error = None;
            slot.playback.generation += 1;
            slot.playback.pending = Some(pending);
            slot.changed.send_replace(());
        }
        Ok(())
    }

    pub(super) fn cancel_group(&mut self, id: &str, failure: Option<&str>) {
        for s in &mut self.slots {
            if s.playback
                .pending
                .as_ref()
                .is_some_and(|p| p.program.id == id)
            {
                s.playback.cancel_pending();
                if let Some(reason) = failure {
                    s.playback.error = Some(reason.into());
                }
                s.changed.send_replace(());
            }
        }
    }

    fn pending_problem(&self, p: &Pending, now: Instant) -> Option<String> {
        if self.stopped || self.removing.is_some() {
            return Some("The campaign changed. Preview again.".into());
        }
        if p.target == 0
            && self
                .slots
                .iter()
                .filter(|s| s.phase == Phase::Connected)
                .count()
                != p.members.len()
        {
            return Some("The group changed. Preview the new destinations.".into());
        }
        for member in p.members.iter() {
            let i = member.slot;
            let slot = &self.slots[i];
            let screen = i + 1;
            if slot.revision != member.revision
                || slot.phase != Phase::Connected
                || slot.playback.capabilities != member.capabilities
                || slot.dimensions != member.dimensions
                || self.last_copy(i, p.target) != member.last_copy.as_deref()
                || !slot
                    .playback
                    .pending
                    .as_ref()
                    .is_some_and(|other| other.program.id == p.program.id)
            {
                return Some(format!(
                    "Screen {screen} or its last live copy changed. Preview again."
                ));
            }
            let status = slot.playback.pending.as_ref()?.program.status;
            if matches!(
                status,
                StatusCode::Failed
                    | StatusCode::Interrupted
                    | StatusCode::Blocked
                    | StatusCode::Stopped
            ) {
                return Some(format!(
                    "Screen {screen} could not prepare playback ({status:?}). Check the screen and preview again."
                ));
            }
            if now >= p.deadline && status != StatusCode::Ready {
                return Some(format!(
                    "Screen {screen} was still buffering after 10 seconds. Preview again."
                ));
            }
        }
        if now >= p.deadline {
            return Some("The switch timed out. Preview again.".into());
        }
        None
    }

    pub(in super::super) fn expire_pending(&mut self, now: Instant) {
        for i in 0..self.slots.len() {
            if let Some(p) = &self.slots[i].playback.pending
                && let Some(reason) = self.pending_problem(p, now)
            {
                let id = p.program.id.clone();
                self.cancel_group(&id, Some(&reason));
            }
            let playback = &mut self.slots[i].playback;
            if playback
                .held_video
                .as_ref()
                .is_some_and(|held| now >= held.until)
            {
                playback.held_video = None;
            }
            if playback
                .tail
                .as_ref()
                .is_some_and(|(_, until)| clock() >= *until)
            {
                playback.tail = None;
            }
        }
    }
    fn ready(&self, p: &Pending) -> bool {
        p.members.iter().all(|m| {
            self.slots[m.slot]
                .playback
                .pending
                .as_ref()
                .is_some_and(|next| {
                    next.program.id == p.program.id && next.program.status == StatusCode::Ready
                })
        })
    }

    // Every routed track or playlist needs a shared playhead for the whole
    // Show. Restart on a mismatch. Silent destinations have no say.
    fn shared_offsets(&self, p: &Pending, start: u64) -> BTreeMap<String, Offset> {
        let mut offsets = BTreeMap::new();
        let mut agree = |id: &str, offset: Option<Offset>| {
            let offset = offset.unwrap_or_default();
            let shared = offsets.entry(id.to_owned()).or_insert(offset);
            if shared.position != offset.position {
                *shared = Offset::default();
            } else {
                // A scene switch during speaker calibration must preserve a
                // recent skip without imposing a fresh delay on continuation.
                shared.seek_floor_ms = shared.seek_floor_ms.max(offset.seek_floor_ms);
            }
        };
        for member in p.members.iter() {
            let playback = &self.slots[member.slot].playback;
            let next = &playback.pending.as_ref().expect("ready group").program;
            for voice in &next.voices {
                if voice.track.video.is_some() || voice.track.continue_on_show != Some(true) {
                    continue;
                }
                let offset = playback
                    .current
                    .as_ref()
                    .and_then(|old| old.music_offset(voice, start));
                agree(
                    &voice.id,
                    offset.map(|position| Offset {
                        position,
                        seek_floor_ms: 0,
                    }),
                );
            }
            for group in &next.scene.scene.audio_groups {
                if !group.continue_on_show || group.shuffle || group.mode != GroupMode::Playlist {
                    continue;
                }
                let Some(playlist) = next.audio_groups.get(&group.id).and_then(|g| g.playlist)
                else {
                    continue; // This group isn't routed to this screen.
                };
                let offset = next
                    .unique_playlist(playlist)
                    .and(playback.current.as_ref())
                    .and_then(|old| old.playlist_offset(playlist, start));
                agree(&group.id, offset);
            }
        }
        offsets
    }

    fn commit(&mut self, p: &Pending, now: Instant) {
        if !self.ready(p) || self.pending_problem(p, now).is_some() {
            return;
        }
        let start = clock() + LEAD_MS;
        let offsets = self.shared_offsets(p, start);
        for m in p.members.iter() {
            let slot = &mut self.slots[m.slot];
            let mut next = slot.playback.pending.take().expect("ready group").program;
            next.start = start;
            next.trigger_event(CueEvent::Show, start);
            next.seq += 1;
            next.status = StatusCode::Buffering;
            // Other members can still report the prepared sequence while
            // receiving their first committed frame. A lost buffer cannot.
            next.issued = true;
            for voice in &mut next.voices {
                voice.offset = offsets.get(&voice.id).map_or(0, |o| o.position);
            }
            for (id, group) in &mut next.audio_groups {
                if let Some(offset) = offsets.get(id) {
                    group.clock =
                        groups::GroupClock::continued(offset.position, offset.seek_floor_ms);
                }
            }
            let fade = next.scene.scene.crossfade_ms.unwrap_or_default();
            slot.playback.tail = None;
            slot.playback.held_video = HeldVideo::capture(slot);
            if let Some(mut old) = slot.playback.current.take()
                && !old.interrupted
                && !old.stopped
                && !old.paused
                && fade > 0
                && !next.voices.is_empty()
            {
                // A crossfade can extend audio transfers only, never video.
                old.voices.retain(|v| !v.visual && v.visual_link.is_none());
                if !old.voices.is_empty() {
                    slot.playback.tail = Some((old, start + fade));
                }
            }
            if !next.voices.is_empty() {
                slot.playback.current = Some(next);
            }
            slot.playback.generation += 1;
            slot.playback.media_show = Some(p.program.id.clone());
            slot.present(&p.item, false, now);
            slot.playback.first_revision = slot.revision;
        }
    }
}

impl ScreenHub {
    // Never hold a seat or display lock during disk reads. Validate an
    // immutable snapshot and check its identity again before making a cut.
    pub(in super::super) fn renew_playback(
        &self,
        state: &AppState,
        token: &str,
    ) -> Result<(), String> {
        let (current, tail, pending) = self.with_tv(token, |slot, _| {
            let pb = &slot.playback;
            Ok((
                pb.current.clone(),
                pb.tail.as_ref().map(|(p, _)| p.clone()),
                pb.pending.clone(),
            ))
        })?;
        if current.is_none() && tail.is_none() && pending.is_none() {
            return Ok(());
        }
        let valid = |p: &Program| p.validate(state, &self.campaign).is_ok();
        let current_ok = current.as_ref().is_none_or(valid);
        let tail_ok = tail.as_ref().is_none_or(valid);
        let mut ready = false;
        let mut pending_ok = true;
        let version = state.version();
        if let Some(p) = &pending {
            let group = self.change(|displays, _| {
                if !displays.ready(p) {
                    return Ok(vec![]);
                }
                Ok(p.members
                    .iter()
                    .filter_map(|m| {
                        displays.slots[m.slot]
                            .playback
                            .pending
                            .as_ref()
                            .map(|p| p.program.clone())
                    })
                    .collect::<Vec<_>>())
            })?;
            ready = !group.is_empty();
            pending_ok = if ready {
                self.refresh_variants(state, true)?;
                Program::validate_group(state, &self.campaign, &group).is_ok()
                    && self.verify_delivery(state, &p.item).is_ok()
                    && p.item.picture.as_ref().is_some_and(|pic| {
                        pic.scene.id.is_empty()
                            || scenes::read_scene(state, &pic.scene.id)
                                .is_ok_and(|saved| saved.revision == pic.scene.revision)
                    })
            } else {
                valid(&p.program)
            };
        }
        self.check_campaign(state)?;
        self.change(|displays, now| {
            let slot = displays.by_token(token)?;
            if !current_ok
                && slot.playback.current.as_ref().map(|v| &v.id) == current.as_ref().map(|v| &v.id)
            {
                slot.playback.current = None;
                slot.playback.tail = None;
                slot.playback.error =
                    Some("Playback stopped. Review the changed media or GM permissions.".into());
                slot.changed.send_replace(());
            }
            if !tail_ok
                && slot.playback.tail.as_ref().map(|(p, _)| &p.id) == tail.as_ref().map(|p| &p.id)
            {
                slot.playback.tail = None;
            }
            if let Some(p) = &pending {
                if !pending_ok {
                    displays.cancel_group(
                        &p.program.id,
                        Some("A prepared clip, scene or permission changed. Preview again."),
                    );
                } else if ready && state.version() == version {
                    displays.commit(p, now);
                }
            }
            Ok(())
        })
    }
}
