//! A weather command changes one snapshot. Each layer keeps its own sequence,
//! start and receipt so a second effect cannot restart the first one.
use super::*;

#[derive(Clone, Copy)]
pub(super) enum Mode {
    // Older GM apps only have a single weather toggle, even on a new display.
    Legacy,
    Held,
    Timed,
}

/// Reuse a verified, metadata-free rendition across the entire audience.
/// Only the small public settings are ever included in poll replies.
pub(super) struct Artwork {
    pub(super) bytes: Bytes,
    effect: Value,
}

impl Artwork {
    pub(super) fn separate(mut effect: Value) -> Result<Arc<Self>, String> {
        let encoded = effect
            .as_object_mut()
            .and_then(|o| o.remove("data"))
            .ok_or(STALE)?;
        let bytes = BASE64_STANDARD
            .decode(encoded.as_str().ok_or(STALE)?)
            .map_err(|_| STALE)?
            .into();
        Ok(Arc::new(Self { bytes, effect }))
    }
}

struct Layer {
    artwork: Option<Arc<Artwork>>,
    cue: VisualCue,
    origin: Origin,
    seq: u64,
    start: u64,
    end: Option<u64>,
    request_id: String,
    painted: bool,
}

impl Layer {
    fn expired(&self, now: u64) -> bool {
        match self.end {
            Some(end) => now >= end,
            None => !self.painted && now >= self.start + 5000,
        }
    }

    fn summary(&self, now: u64) -> ActiveSummary {
        ActiveSummary {
            id: self.cue.id.clone(),
            group_id: self.origin.group(&self.cue).map(str::to_owned),
            request_id: self.request_id.clone(),
            painted: self.painted,
            remaining_ms: self.end.map(|end| end.saturating_sub(now.max(self.start))),
        }
    }

    fn wire(&self) -> Value {
        let mut value = json!({
            "seq": self.seq, "startMs": self.start,
            "cue": self.artwork.as_ref().map(|a|a.effect.clone()).or_else(|| share::scene::visual::simple_visual(&self.cue)),
        });
        if self.artwork.is_some() {
            value["cue"]["artworkSeq"] = json!(self.seq);
        }
        if let Some(end) = self.end {
            value["endMs"] = json!(end);
        }
        value
    }
}

#[derive(Default)]
pub(super) struct Weather {
    pub(super) supported: bool,
    pub(super) layered: bool,
    pub(super) version: u32,
    pub(super) recipe_level: u8,
    pub(super) failure: Option<Failure>,
    pub(super) seq: u64,
    pub(super) last: Option<ResultSummary>,
    // Bounded by the validated presets, one per kind or one total on v2 TVs.
    active: Vec<Layer>,
}

impl Weather {
    pub(super) fn configure(&mut self, enhanced: bool, req: &Poll) {
        let supported = enhanced && req.weather_seq.is_some();
        let layered = supported && req.weather_layers.is_some();
        let version = req.weather_version.unwrap_or(7);
        let recipe_level = if layered { req.recipe_level } else { 0 };
        if self.layered != layered || !supported {
            self.reset();
        } else if version < self.version || recipe_level < self.recipe_level {
            self.remove_unavailable(true, |layer| match layer.cue.recipe_level() {
                0 => layer.cue.version().is_none_or(|v| v > version),
                level => level > recipe_level,
            });
        }
        self.recipe_level = recipe_level;
        self.supported = supported;
        self.layered = layered;
        self.version = version;
    }

    pub(super) fn running(&self) -> bool {
        !self.active.is_empty()
    }

    pub(super) fn multiple(&self) -> bool {
        self.active.len() > 1
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.active.iter().any(|layer| layer.cue.id == id)
    }

    pub(super) fn has_sequence(&self, seq: u64) -> bool {
        self.active.iter().any(|layer| layer.seq == seq)
    }

    pub(super) fn artwork(&self) -> Option<&VisualCue> {
        self.active
            .iter()
            .find(|l| l.artwork.is_some())
            .map(|l| &l.cue)
    }

    pub(super) fn asset(&self, seq: u64) -> Option<Bytes> {
        self.active
            .iter()
            .find(|l| l.seq == seq && !l.expired(playback::clock()))?
            .artwork
            .as_ref()
            .map(|art| art.bytes.clone())
    }

    pub(super) fn revoke(&mut self, id: &str) -> bool {
        if let Some(seq) = self
            .active
            .iter()
            .find(|l| l.artwork.is_some() && l.cue.source_id.as_deref() == Some(id))
            .map(|l| l.seq)
        {
            self.fail(seq);
            return true;
        }
        false
    }

    pub(super) fn incompatible(&self, version: u32, id: Option<&str>) -> bool {
        self.active.iter().any(|l| {
            id.is_none_or(|id| l.cue.id == id)
                && l.cue.recipe_level() > 0
                && l.cue.version().is_none_or(|v| v > version)
        })
    }

    pub(super) fn start(
        &mut self,
        cue: VisualCue,
        start: u64,
        id: String,
        mode: Mode,
        artwork: Option<Arc<Artwork>>,
        origin: Origin,
    ) {
        if cue.recipe.is_some() {
            self.failure = None;
        }
        self.seq += 1;
        let stack = self.layered && !matches!(mode, Mode::Legacy);
        self.active.retain(|l| stack && l.cue.kind != cue.kind);
        self.active.push(Layer {
            artwork,
            origin,
            seq: self.seq,
            start,
            end: matches!(mode, Mode::Timed).then(|| start + u64::from(cue.duration_ms)),
            cue,
            request_id: id.clone(),
            painted: false,
        });
        self.last = Some(ResultSummary {
            request_id: id,
            state: Outcome::Pending,
        });
    }

    pub(super) fn stop(&mut self, id: Option<&str>, request_id: String) {
        self.seq += 1;
        self.active
            .retain(|l| self.layered && id.is_some_and(|id| l.cue.id != id));
        self.last = Some(ResultSummary {
            request_id,
            state: Outcome::Cleared,
        });
    }

    pub(super) fn stop_group(&mut self, group_id: &str, request_id: &str) {
        let before = self.active.len();
        self.active
            .retain(|l| l.origin.group(&l.cue) != Some(group_id));
        if self.active.len() < before {
            self.seq += 1;
            self.last = Some(ResultSummary {
                request_id: request_id.to_owned(),
                state: Outcome::Cleared,
            });
        }
    }

    pub(super) fn reset(&mut self) {
        if self.running() {
            self.active.clear();
            self.seq += 1;
        }
        self.last = None;
        self.failure = None;
    }

    pub(super) fn waiting(&self) -> bool {
        self.active.iter().any(|l| !l.painted)
    }

    pub(super) fn observe(&mut self, req: &Poll, now: u64) {
        if req.weather_seq != Some(self.seq) {
            return;
        }
        if let Some(seq) = req.weather_failed {
            self.fail(seq);
        }
        for layer in &mut self.active {
            if layer.painted || now < layer.start || layer.expired(now) {
                continue;
            }
            let painted = if self.layered {
                req.weather_layers
                    .as_ref()
                    .is_some_and(|seqs| seqs.contains(&layer.seq))
            } else {
                req.weather_painted == Some(layer.seq)
            };
            if painted {
                layer.painted = true;
            }
        }
        // One request may own several weather layers. A partial receipt
        // cannot mark the entire request painted or revive a missed layer.
        if let Some(last) = &mut self.last
            && last.state == Outcome::Pending
            && self
                .active
                .iter()
                .all(|l| l.request_id != last.request_id || l.painted)
        {
            last.state = Outcome::Painted;
        }
    }

    // Match the layer's occurrence, not just its slot. A late decode
    // failure can follow a paint receipt and a subsequent rain trigger.
    fn fail(&mut self, seq: u64) {
        let Some(layer) = self
            .active
            .iter()
            .find(|l| l.seq == seq && l.cue.recipe.is_some())
        else {
            return;
        };
        if let Some(last) = &mut self.last
            && last.request_id == layer.request_id
        {
            last.state = Outcome::Missed;
        }
        self.remove_unavailable(true, |l| l.seq == seq);
    }

    pub(super) fn expire(&mut self, now: u64) {
        self.remove_unavailable(false, |layer| layer.expired(now));
    }

    fn remove_unavailable(&mut self, failed: bool, remove: impl Fn(&Layer) -> bool) {
        let before = self.active.len();
        self.active.retain(|layer| {
            if !remove(layer) {
                return true;
            }
            if layer.cue.recipe.is_some() && (!layer.painted || failed) {
                self.failure = Some(Failure {
                    id: layer.cue.id.clone(),
                    request_id: layer.request_id.clone(),
                });
            }
            if (!layer.painted || failed)
                && let Some(last) = &mut self.last
                && last.request_id == layer.request_id
            {
                last.state = Outcome::Missed;
            }
            false
        });
        if before != self.active.len() {
            self.seq += 1;
        }
    }

    pub(super) fn summary(&self, now: u64) -> Option<ActiveSummary> {
        self.active.last().map(|l| l.summary(now))
    }

    pub(super) fn layers(&self, now: u64) -> Option<Vec<ActiveSummary>> {
        self.layered
            .then(|| self.active.iter().map(|l| l.summary(now)).collect())
    }

    pub(super) fn wire(&self, now: u64, level: u8, include_artwork: bool) -> Value {
        let mut active = self.active.iter().filter(|l| {
            !l.expired(now)
                && l.cue.recipe_level() <= level
                && (include_artwork || l.artwork.is_none())
        });
        if self.layered {
            let layers: Vec<_> = active.map(Layer::wire).collect();
            json!({"seq": self.seq, "layers": layers})
        } else {
            active
                .next()
                .map_or_else(|| json!({"seq": self.seq}), Layer::wire)
        }
    }
}
