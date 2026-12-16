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

struct Layer {
    cue: VisualCue,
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
            request_id: self.request_id.clone(),
            painted: self.painted,
            remaining_ms: self.end.map(|end| end.saturating_sub(now.max(self.start))),
        }
    }

    fn wire(&self) -> Value {
        let mut value = json!({
            "seq": self.seq, "startMs": self.start,
            "cue": share::scene::visual::simple_visual(&self.cue),
        });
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
        if self.layered != layered || !supported {
            self.reset();
        } else if version < self.version {
            self.remove_unavailable(|layer| layer.cue.version().is_none_or(|v| v > version));
        }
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

    pub(super) fn start(&mut self, cue: VisualCue, start: u64, id: String, mode: Mode) {
        self.seq += 1;
        let stack = self.layered && !matches!(mode, Mode::Legacy);
        self.active.retain(|l| stack && l.cue.kind != cue.kind);
        self.active.push(Layer {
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

    pub(super) fn reset(&mut self) {
        if self.running() {
            self.active.clear();
            self.seq += 1;
        }
        self.last = None;
    }

    pub(super) fn waiting(&self) -> bool {
        self.active.iter().any(|l| !l.painted)
    }

    pub(super) fn observe(&mut self, req: &Poll, now: u64) {
        if req.weather_seq != Some(self.seq) {
            return;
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
                if let Some(last) = &mut self.last
                    && last.request_id == layer.request_id
                {
                    last.state = Outcome::Painted;
                }
            }
        }
    }

    pub(super) fn expire(&mut self, now: u64) {
        self.remove_unavailable(|layer| layer.expired(now));
    }

    fn remove_unavailable(&mut self, remove: impl Fn(&Layer) -> bool) {
        let before = self.active.len();
        self.active.retain(|layer| {
            if !remove(layer) {
                return true;
            }
            if !layer.painted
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

    pub(super) fn wire(&self, now: u64) -> Value {
        let mut active = self.active.iter().filter(|l| !l.expired(now));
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
