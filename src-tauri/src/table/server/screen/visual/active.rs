//! A cue ID identifies an editable row. A sequence identifies one play of
//! that row on this screen. Neither the drawing type nor its name owns it.
use super::*;

#[derive(Clone)]
pub(super) struct Projection {
    effect: Arc<Value>,
    image: Option<Bytes>,
}

impl Projection {
    pub(super) fn new(cue: &VisualCue, mut effect: Value) -> Result<Self, String> {
        // Never put image bytes in polls. All displays share one approved
        // rendition, fetched only for the lifetime of an active play.
        let image = if cue.card() || cue.shows_artwork() {
            let encoded = effect
                .as_object_mut()
                .and_then(|o| o.remove("data"))
                .ok_or(STALE)?;
            Some(Bytes::from(
                BASE64_STANDARD
                    .decode(encoded.as_str().ok_or(STALE)?)
                    .map_err(|_| STALE)?,
            ))
        } else {
            None
        };
        Ok(Self {
            effect: Arc::new(effect),
            image,
        })
    }
}

pub(super) struct Active {
    pub(super) cue: VisualCue,
    pub(super) origin: Origin,
    pub(super) seq: u64,
    pub(super) start: u64,
    pub(super) end: Option<u64>,
    pub(super) request_id: String,
    pub(super) painted: bool,
    pub(super) projection: Option<Projection>,
}

impl Active {
    pub(super) fn expired(&self, now: u64) -> bool {
        match self.end {
            Some(end) => now >= end,
            None => !self.painted && now >= self.start + 5000,
        }
    }

    pub(super) fn summary(&self, now: u64) -> ActiveSummary {
        ActiveSummary {
            seq: self.seq,
            id: self.cue.id.clone(),
            group_id: self.origin.group(&self.cue).map(str::to_owned),
            request_id: self.request_id.clone(),
            painted: self.painted,
            remaining_ms: self.end.map(|end| end.saturating_sub(now.max(self.start))),
        }
    }

    // Do not send names, IDs, group membership, sound links or source paths.
    fn wire(&self) -> Value {
        let mut packet = json!({"seq": self.seq, "startMs": self.start});
        if let Some(end) = self.end {
            packet["endMs"] = json!(end);
        }
        if let Some(projection) = &self.projection {
            packet["cue"] = projection.effect.as_ref().clone();
            if projection.image.is_some() {
                packet["cue"]["visualSeq"] = json!(self.seq);
            }
        } else if let Some(effect) = share::scene::visual::simple_visual(&self.cue) {
            packet["cue"] = effect;
        } else if self.cue.family() == Some(scenes::VisualFamily::Highlight) {
            packet["hiddenFocus"] = json!(true);
        }
        packet
    }
}

impl State {
    pub(in super::super) fn move_camera(&mut self, geometry: &share::scene::Geometry) {
        for active in &mut self.active {
            if active.cue.family() == Some(scenes::VisualFamily::Highlight) {
                active.projection =
                    geometry
                        .highlights
                        .get(&active.cue.id)
                        .map(|effect| Projection {
                            effect: effect.clone(),
                            image: None,
                        });
            }
        }
    }

    /// Whether a place on a map is lit up, which has to move with the map.
    pub(in super::super) fn highlights(&self) -> bool {
        let now = playback::clock();
        let lit = |a: &Active| a.cue.family() == Some(scenes::VisualFamily::Highlight);
        self.active.iter().any(|a| lit(a) && !a.expired(now))
    }

    pub(in super::super) fn visual_asset(&self, seq: u64) -> Option<Bytes> {
        self.active
            .iter()
            .find(|a| a.seq == seq && !a.expired(playback::clock()))?
            .projection
            .as_ref()?
            .image
            .clone()
    }

    pub(super) fn wire(&self) -> Value {
        self.monitor(&[])
    }

    pub(in super::super) fn monitor(&self, blocked: &[String]) -> Value {
        let now = playback::clock();
        let layers: Vec<_> = self
            .active
            .iter()
            .filter(|a| !a.expired(now) && !blocked.contains(&a.cue.id))
            .map(Active::wire)
            .collect();
        json!({"seq": self.seq,"nowMs":now,"layers":layers})
    }
}
