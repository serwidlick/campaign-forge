//! Authorise and commit an exact picture audience, never a mixer group.
//! Validate all sources off-lock and repeat the audience check at commit.
use super::*;
use std::collections::VecDeque;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    target: usize,
    pairing_revision: u64,
    revision: u64,
    seq: u64,
    weather_seq: Option<u64>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(in super::super) struct Request {
    request_id: String,
    cue_id: Option<String>,
    group_id: Option<String>,
    visual_targets: Vec<Target>,
    accept_by_ms: u64,
    visual_only: bool,
    weather: bool,
    weather_timed: bool,
}

impl Request {
    fn weather_for(&self, cue: &VisualCue) -> bool {
        self.weather || (self.group_id.is_some() && cue.weather())
    }

    // Only a group ID crosses the command boundary. Resolve its members on
    // the approved presentation, never from the GM's current editor draft.
    fn resolve(&self, scene: &Scene, trigger: bool) -> Result<Vec<VisualCue>, String> {
        let Some(id) = &self.group_id else {
            if !trigger {
                return Ok(vec![]);
            }
            let cue = scene
                .visual_cues
                .iter()
                .find(|c| Some(&c.id) == self.cue_id.as_ref())
                .ok_or("That visual is no longer available.")?;
            if self.weather && !cue.weather() {
                return Err("Choose a weather cue.".into());
            }
            return Ok(vec![cue.clone()]);
        };
        if !scene
            .visual_cue_groups
            .iter()
            .any(|g| g.id == *id && g.mode == scenes::VisualCueGroupMode::Together)
        {
            return Err("Choose a Together group on the current picture.".into());
        }
        if !trigger {
            return Ok(vec![]);
        }
        let members: Vec<_> = scene
            .visual_cues
            .iter()
            .filter(|c| c.group_id.as_ref() == Some(id))
            .cloned()
            .collect();
        if members.is_empty() {
            return Err("Add a cue to this group first.".into());
        }
        for (index, cue) in members.iter().enumerate() {
            if members[..index]
                .iter()
                .any(|other| (!cue.weather() && !other.weather()) || cue.kind == other.kind)
            {
                return Err("These cues share a visual layer. Choose one foreground and one of each weather effect.".into());
            }
        }
        Ok(members)
    }

    fn tracks(&self, cues: &[VisualCue]) -> Vec<LinkedTrack> {
        let mut tracks = Vec::new();
        if !self.visual_only {
            let mut offset = 0;
            for cue in cues {
                let weather = self.weather_for(cue);
                if weather {
                    offset += 1;
                }
                if let Some(id) = &cue.track_id {
                    tracks.push(LinkedTrack {
                        id: id.clone(),
                        weather_offset: weather.then_some(offset),
                        duration_ms: (!weather || self.weather_timed).then_some(cue.duration_ms),
                    });
                }
            }
        }
        tracks
    }
}

// Only IDs within the acceptance window need retaining. A retransmission
// after eviction cannot reuse its expected sequence or its deadline.
#[derive(Default)]
pub(in super::super) struct Recent(VecDeque<(String, u64)>);

impl Recent {
    fn record(&mut self, id: &str, now: u64) {
        while self.0.len() >= 128 || self.0.front().is_some_and(|(_, t)| now >= t + 5000) {
            self.0.pop_front();
        }
        self.0.push_back((id.to_owned(), now));
    }
}

struct ActionPlan {
    projected: Option<Arc<Value>>,
    artwork: Option<Arc<weather::Artwork>>,
    slots: Vec<usize>,
    cues: Vec<VisualCue>,
    picture: Presentation,
}

impl Displays {
    pub(in super::super) fn splits_show(&self, index: usize) -> bool {
        self.slots[index].item.as_ref().is_some_and(|current| {
            self.slots.iter().enumerate().any(|(i, s)| {
                i != index
                    && s.item
                        .as_ref()
                        .is_some_and(|p| p.occurrence == current.occurrence)
            })
        })
    }

    // A single-TV pan splits the edited TV out of a joint presentation.
    // Redrawing or editing the entire group keeps its original identity.
    pub(in super::super) fn live_occurrence(
        &self,
        index: usize,
        target: usize,
    ) -> Result<String, String> {
        let current = &self.slots[index].item.as_ref().ok_or(STALE)?.occurrence;
        if target != 0 && self.splits_show(index) {
            return Ok(Uuid::new_v4().to_string());
        }
        Ok(current.clone())
    }

    fn visual_plan(&self, epoch: &str, cmd: &Command) -> Result<Option<ActionPlan>, String> {
        let request = &cmd.visual;
        let now = playback::clock();
        if self.stopped
            || cmd.epoch.as_deref() != Some(epoch)
            || request.request_id.is_empty()
            || request.request_id.len() > 80
            || !request.request_id.is_ascii()
            || !(1..=MAX_SCREENS).contains(&request.visual_targets.len())
        {
            return Err(STALE.into());
        }
        if self
            .visual_requests
            .0
            .iter()
            .any(|(id, _)| id == &request.request_id)
        {
            return Ok(None);
        }
        if !(now..=now + 5000).contains(&request.accept_by_ms) {
            return Err(
                "The visual request expired. Check the screens before trying again.".into(),
            );
        }
        let trigger = matches!(cmd.action, Action::TriggerVisual);
        let grouped = request.group_id.is_some();
        if grouped && (cmd.editor.version() < 12 || request.cue_id.is_some() || request.weather) {
            return Err("Use a current GM app and choose only one cue group.".into());
        }
        if request.weather_timed && (!(request.weather || grouped) || !trigger) {
            return Err(STALE.into());
        }
        let occurrence = cmd.presentation_id.as_ref().ok_or(STALE)?;
        let mut slots = Vec::with_capacity(request.visual_targets.len());
        let mut shared = None;
        for target in &request.visual_targets {
            let i = target.target.checked_sub(1).ok_or(STALE)?;
            let s = self.slots.get(i).ok_or(STALE)?;
            let item = s.item.as_ref().ok_or(STALE)?;
            let picture = item.picture.as_ref().ok_or(STALE)?;
            if slots.contains(&i)
                || s.phase != Phase::Connected
                || s.approved_at != target.pairing_revision
                || target.revision != s.revision
                || target.seq
                    != if request.weather {
                        s.visual.weather.seq
                    } else {
                        s.visual.seq
                    }
                || &item.occurrence != occurrence
                || (grouped && target.weather_seq != Some(s.visual.weather.seq))
            {
                return Err(STALE.into());
            }
            let (first, fingerprint) = shared.get_or_insert((picture, &item.fingerprint));
            if grouped {
                if !s.visual.weather.layered {
                    return Err(format!(
                        "Update Screen {} for grouped visual cues.",
                        target.target
                    ));
                }
                if first.scene.visual_cue_groups != picture.scene.visual_cue_groups
                    || first.scene.visual_cues != picture.scene.visual_cues
                {
                    return Err(STALE.into());
                }
            }
            if request.weather {
                let weather = &s.visual.weather;
                let stopping = if !trigger && cmd.editor.version() >= 7 {
                    request.cue_id.as_deref()
                } else {
                    None
                };
                if (!trigger || cmd.editor.version() < 7)
                    && weather.incompatible(cmd.editor.version(), stopping)
                {
                    return Err(format!(
                        "Update this GM app to control the atmosphere on Screen {}.",
                        target.target
                    ));
                }
                if cmd.editor.version() < 7 && (weather.multiple() || request.weather_timed) {
                    return Err("Update this GM app to control layered weather.".into());
                }
                if request.weather_timed && !weather.layered {
                    return Err(format!(
                        "Update Screen {} for layered weather.",
                        target.target
                    ));
                }
                if !trigger
                    && cmd.editor.version() >= 7
                    && let Some(id) = request.cue_id.as_deref()
                    && (!weather.layered || !weather.contains(id))
                {
                    return Err(STALE.into());
                }
            }
            if trigger {
                if !s.visual.supported || (request.weather && !s.visual.weather.supported) {
                    return Err(format!(
                        "Update Screen {} or choose a supported screen.",
                        target.target
                    ));
                }
                if s.visual_busy()
                    || picture.motion_frame
                    || s.background
                    || s.ack != Some(s.revision)
                    || !s.can_redraw()
                    || first.digest != picture.digest
                    || *fingerprint != &item.fingerprint
                    || self.removing.as_ref() == Some(&picture.scene.id)
                {
                    return Err("Wait for the selected screens to confirm the same picture.".into());
                }
            }
            slots.push(i);
        }
        // A GM can address an individual TV or every member of the Show.
        // Clear can also address the subset still playing a particular cue.
        if trigger
            && slots.len() > 1
            && self.slots.iter().enumerate().any(|(i, s)| {
                !slots.contains(&i) && s.item.as_ref().is_some_and(|p| &p.occurrence == occurrence)
            })
        {
            return Err(STALE.into());
        }
        let cues = request.resolve(&shared.ok_or(STALE)?.0.scene, trigger)?;
        let picture = self.slots[slots[0]].item.clone().ok_or(STALE)?;
        for cue in &cues {
            for &i in &slots {
                let screen = &self.slots[i];
                if cue.recipe.is_some() {
                    if !request.weather_for(cue) || !screen.visual.weather.layered {
                        return Err(format!(
                            "Screen {} needs layered weather for this atmosphere.",
                            i + 1
                        ));
                    }
                    if cue.version().is_none_or(|v| v > cmd.editor.version()) {
                        return Err(format!(
                            "Update this GM app to start the atmosphere on Screen {}.",
                            i + 1
                        ));
                    }
                }
                if let Some(reason) = screen.unavailable_visual(cue) {
                    return Err(format!("Screen {}. {reason}", i + 1));
                }
                if (cue.card() || cue.shows_artwork())
                    && screen
                        .item
                        .as_ref()
                        .and_then(|p| p.card_approvals.get(&cue.id))
                        != picture.card_approvals.get(&cue.id)
                {
                    return Err(
                        "Show the same approved picture to the selected screens first.".into(),
                    );
                }
            }
        }
        Ok(Some(ActionPlan {
            projected: None,
            artwork: None,
            slots,
            cues,
            picture,
        }))
    }

    fn commit_visual(
        &mut self,
        plan: ActionPlan,
        cmd: &Command,
        owner: Option<&Controller>,
        sound: Option<playback::LinkedSounds>,
    ) -> Result<(), String> {
        let request = &cmd.visual;
        let now = playback::clock();
        if now > request.accept_by_ms {
            return Err("The visual request expired.".into());
        }
        let at = if let Some(sound) = sound {
            sound.commit(self, owner, now)?;
            now + playback::LEAD_MS
        } else {
            // Small coalescing window for a common start on silent displays.
            now + 75
        };
        let mode = if request.weather_timed {
            weather::Mode::Timed
        } else if cmd.editor.version() < 7 {
            weather::Mode::Legacy
        } else {
            weather::Mode::Held
        };
        let origin = if request.group_id.is_some() {
            Origin::Together
        } else {
            Origin::Manual
        };
        for i in plan.slots {
            let s = &mut self.slots[i];
            s.update_visual(|s| {
                if plan.cues.is_empty() {
                    if let Some(id) = &request.group_id {
                        s.visual.weather.stop_group(id, &request.request_id);
                        if !s
                            .visual
                            .active
                            .as_ref()
                            .is_some_and(|a| a.origin.group(&a.cue) == Some(id))
                        {
                            return;
                        }
                    } else if request.weather {
                        s.visual
                            .weather
                            .stop(request.cue_id.as_deref(), request.request_id.clone());
                        return;
                    }
                    s.visual.stop();
                    s.visual.last = Some(ResultSummary {
                        request_id: request.request_id.clone(),
                        state: Outcome::Cleared,
                    });
                }
                for cue in &plan.cues {
                    if request.weather_for(cue) {
                        s.visual.weather.start(
                            cue.clone(),
                            at,
                            request.request_id.clone(),
                            mode,
                            if cue.shows_artwork() {
                                plan.artwork.clone()
                            } else {
                                None
                            },
                            origin,
                        );
                    } else {
                        s.visual.start(
                            cue.clone(),
                            request.request_id.clone(),
                            at,
                            origin,
                            plan.projected.clone(),
                        );
                    }
                }
            });
            s.changed.send_replace(());
        }
        self.visual_requests.record(&request.request_id, now);
        Ok(())
    }
}

impl ScreenHub {
    pub(in super::super) fn control_visual(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        cmd: &Command,
        target: usize,
    ) -> Result<Status, String> {
        let version = state.version();
        let snapshot = if matches!(cmd.action, Action::TriggerVisual) {
            self.change(|displays, _| {
                let Some(plan) = displays.visual_plan(&self.epoch, cmd)? else {
                    return Ok(None);
                };
                let tracks = cmd.visual.tracks(&plan.cues);
                let sound = playback::LinkedSounds::snapshot(displays, &plan.slots, &tracks)?;
                Ok(Some((plan.picture, plan.cues, sound)))
            })?
        } else {
            None
        };
        let (approved, cues, sound) = match snapshot {
            Some((item, cues, link)) => (Some(item), cues, link),
            None => (None, vec![], None),
        };
        let mut projected = None;
        let mut artwork = None;
        for cue in cues.iter().filter(|cue| cue.uses_source()) {
            let item = approved.as_ref().ok_or(STALE)?;
            let _permit = state.scene_renders.try_acquire().map_err(|_| media::BUSY)?;
            let picture = item.picture.as_ref().ok_or(STALE)?;
            let proof = item.card_approvals.get(&cue.id).map(String::as_str);
            let effect =
                share::scene::visual::project_visual_verified(state, &picture.scene, cue, proof)?;
            if cue.shows_artwork() {
                artwork = Some(weather::Artwork::separate(effect)?);
            } else if !cmd.visual.weather_for(cue) {
                projected = Some(Arc::new(effect));
            }
        }
        if let Some(item) = &approved {
            item.verify_sources(state)?;
        }
        if let Some(link) = &sound {
            link.validate(state, &self.campaign)?;
        }
        self.check_campaign(state)?;
        let presenter = approved.as_ref().and_then(|item| item.owner.as_ref());
        let _seats = Controller::authorise_presentation(state, &self.campaign, owner, presenter)?;
        self.change(|displays, _| {
            if let Some(mut plan) = displays.visual_plan(&self.epoch, cmd)? {
                if !plan.cues.is_empty() {
                    let old = approved.as_ref().ok_or(STALE)?;
                    if version != state.version()
                        || old.fingerprint != plan.picture.fingerprint
                        || old.card_approvals != plan.picture.card_approvals
                        || plan.cues != cues
                    {
                        return Err(STALE.into());
                    }
                    plan.projected = projected;
                    plan.artwork = artwork;
                }
                displays.commit_visual(plan, cmd, owner, sound)?;
            }
            Ok(displays.status(&self.epoch, target))
        })
    }
}
