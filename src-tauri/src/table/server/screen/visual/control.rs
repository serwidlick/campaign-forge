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
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(in super::super) struct Request {
    request_id: String,
    cue_id: Option<String>,
    visual_targets: Vec<Target>,
    accept_by_ms: u64,
    visual_only: bool,
    weather: bool,
    weather_timed: bool,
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
    cue: Option<VisualCue>,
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
        if request.weather_timed && (!request.weather || !trigger) {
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
            {
                return Err(STALE.into());
            }
            let (first, fingerprint) = shared.get_or_insert((picture, &item.fingerprint));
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
        let cue = if trigger {
            if slots.len() > 1
                && self.slots.iter().enumerate().any(|(i, s)| {
                    !slots.contains(&i)
                        && s.item.as_ref().is_some_and(|p| &p.occurrence == occurrence)
                })
            {
                return Err(STALE.into());
            }
            let picture = shared.ok_or(STALE)?.0;
            Some(
                picture
                    .scene
                    .visual_cues
                    .iter()
                    .find(|cue| Some(&cue.id) == request.cue_id.as_ref())
                    .ok_or("That visual is no longer available.")?
                    .clone(),
            )
        } else {
            None
        };
        let picture = self.slots[slots[0]].item.clone().ok_or(STALE)?;
        if let Some(cue) = &cue {
            if request.weather && !cue.weather() {
                return Err("Choose a weather cue.".into());
            }
            for &i in &slots {
                let screen = &self.slots[i];
                if cue.recipe.is_some() {
                    if !request.weather || !screen.visual.weather.layered {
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
            cue,
            picture,
        }))
    }

    fn commit_visual(
        &mut self,
        plan: ActionPlan,
        cmd: &Command,
        owner: Option<&Controller>,
        sound: Option<playback::LinkedSound>,
    ) -> Result<(), String> {
        let request = &cmd.visual;
        let now = playback::clock();
        if now > request.accept_by_ms {
            return Err("The visual request expired.".into());
        }
        let at = if let Some(sound) = sound {
            let start = now + playback::LEAD_MS;
            let cue = plan.cue.as_ref().ok_or(STALE)?;
            let end = (!request.weather || request.weather_timed)
                .then(|| start + u64::from(cue.duration_ms));
            sound.commit(self, owner, now, request.weather, end)?;
            start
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
        for i in plan.slots {
            let s = &mut self.slots[i];
            s.update_visual(|s| {
                if request.weather {
                    if let Some(cue) = &plan.cue {
                        s.visual.weather.start(
                            cue.clone(),
                            at,
                            request.request_id.clone(),
                            mode,
                            plan.artwork.clone(),
                        );
                    } else {
                        s.visual
                            .weather
                            .stop(request.cue_id.as_deref(), request.request_id.clone());
                    }
                } else if let Some(cue) = &plan.cue {
                    s.visual.start(
                        cue.clone(),
                        request.request_id.clone(),
                        at,
                        true,
                        plan.projected.clone(),
                    );
                } else {
                    s.visual.stop();
                    s.visual.last = Some(ResultSummary {
                        request_id: request.request_id.clone(),
                        state: Outcome::Cleared,
                    });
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
                let sound = match plan.cue.as_ref().and_then(|c| c.track_id.as_deref()) {
                    Some(id) if !cmd.visual.visual_only => {
                        Some(playback::LinkedSound::snapshot(displays, &plan.slots, id)?)
                    }
                    _ => None,
                };
                Ok(Some((plan.picture, plan.cue, sound)))
            })?
        } else {
            None
        };
        let (approved, cue, sound) = match snapshot {
            Some((item, cue, link)) => (Some(item), cue, link),
            None => (None, None, None),
        };
        let mut projected = None;
        let mut artwork = None;
        if let (Some(item), Some(cue)) = (&approved, &cue)
            && cue.uses_source()
        {
            let _permit = state.scene_renders.try_acquire().map_err(|_| media::BUSY)?;
            let picture = item.picture.as_ref().ok_or(STALE)?;
            let proof = item.card_approvals.get(&cue.id).map(String::as_str);
            let effect =
                share::scene::visual::project_visual_verified(state, &picture.scene, cue, proof)?;
            if cue.shows_artwork() {
                artwork = Some(weather::Artwork::separate(effect)?);
            } else {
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
                if plan.cue.is_some() {
                    let old = approved.as_ref().ok_or(STALE)?;
                    if version != state.version()
                        || old.fingerprint != plan.picture.fingerprint
                        || old.card_approvals != plan.picture.card_approvals
                        || plan.cue != cue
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
