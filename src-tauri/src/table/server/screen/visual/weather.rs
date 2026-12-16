//! Sustained weather has a separate receipt. Stopping rain must not stop
//! a title, a card, a linked sound or any other channel on the same TV.
use super::*;

#[derive(Default)]
pub(super) struct Weather {
    pub(super) supported: bool,
    pub(super) seq: u64,
    pub(super) last: Option<ResultSummary>,
    active: Option<(VisualCue, u64)>,
}

impl Weather {
    pub(super) fn running(&self) -> bool {
        self.active.is_some()
    }

    pub(super) fn change(&mut self, cue: Option<VisualCue>, start: u64, request_id: String) {
        self.seq += 1;
        self.active = cue.map(|cue| (cue, start));
        self.last = Some(ResultSummary {
            request_id,
            state: if self.running() {
                Outcome::Pending
            } else {
                Outcome::Cleared
            },
        });
    }

    pub(super) fn reset(&mut self) {
        if self.active.take().is_some() {
            self.seq += 1;
        }
        self.last = None;
    }

    pub(super) fn waiting(&self) -> bool {
        self.last
            .as_ref()
            .is_some_and(|r| r.state == Outcome::Pending)
    }

    pub(super) fn observe(&mut self, req: &Poll, now: u64) {
        if req.weather_seq == Some(self.seq)
            && req.weather_painted == req.weather_seq
            && self.active.as_ref().is_some_and(|(_, start)| now >= *start)
            && let Some(result) = &mut self.last
        {
            result.state = Outcome::Painted;
        }
    }

    // Without a receipt, abandon a missed start instead of replaying it
    // when the TV rejoins much later.
    pub(super) fn expire(&mut self, now: u64) {
        if self.waiting()
            && self
                .active
                .as_ref()
                .is_some_and(|(_, start)| now >= start + 5000)
        {
            self.active = None;
            self.seq += 1;
            if let Some(result) = &mut self.last {
                result.state = Outcome::Missed;
            }
        }
    }

    pub(super) fn summary(&self) -> Option<ActiveSummary> {
        let (cue, _) = self.active.as_ref()?;
        let last = self.last.as_ref()?;
        Some(ActiveSummary {
            id: cue.id.clone(),
            request_id: last.request_id.clone(),
            painted: last.state == Outcome::Painted,
            remaining_ms: None,
        })
    }

    pub(super) fn wire(&self) -> Value {
        let mut data = json!({"seq":self.seq});
        if let Some((cue, start)) = &self.active {
            data["startMs"] = json!(start);
            data["cue"] = json!(share::scene::visual::simple_visual(cue));
        }
        data
    }
}
