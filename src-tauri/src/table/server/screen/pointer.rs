//! Ephemeral scene coordinates for the already approved public picture.
//! A pointer update never changes a frame key, a receipt or a display lease.
use super::*;

const LIFETIME: Duration = Duration::from_secs(2);

/// Accept only bounded marks, never arbitrary text, paths or HTML.
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Mark {
    Ping {},
    Ink { path: Vec<[f64; 2]> },
    Timer { seconds: u16 },
}

impl Mark {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Ping {} => true,
            Self::Ink { path } => {
                (1..=48).contains(&path.len())
                    && path.iter().flatten().all(|n| (0.0..=1.0).contains(n))
            }
            Self::Timer { seconds } => (1..=3600).contains(seconds),
        }
    }
}

#[derive(Clone, Default)]
pub(super) struct Pointer {
    seq: u64,
    point: Option<[f64; 2]>,
    expires: Option<Instant>,
    mark: Option<Mark>,
}

impl Pointer {
    pub(super) fn json(&self) -> Value {
        let mut result = json!({"seq":self.seq,"point":self.point});
        if let Some(mark) = &self.mark {
            result["mark"] = json!(mark);
            result["remainingMs"] = json!(self.expires.map_or(0, |until| {
                until.saturating_duration_since(Instant::now()).as_millis()
            }));
        }
        result
    }

    pub(super) fn cursor_only(&self) -> Self {
        if self.mark.is_none() {
            self.clone()
        } else {
            Self {
                seq: self.seq + 1,
                ..Self::default()
            }
        }
    }
}

impl Session {
    pub(super) fn set_pointer(&mut self, point: Option<[f64; 2]>, now: Instant) {
        self.set_mark(point, None, now);
    }
    pub(super) fn set_mark(&mut self, point: Option<[f64; 2]>, mark: Option<Mark>, now: Instant) {
        // Heartbeats have their own sequence so a stationary pointer is
        // refreshed without accumulating a queue of obsolete mouse positions.
        self.pointer = Pointer {
            seq: self.pointer.seq + 1,
            point,
            mark,
            expires: point.map(|_| now + LIFETIME),
        };
        self.pointer_changed.send_replace(());
    }

    pub(super) fn expire_pointer(&mut self, now: Instant) {
        if self.pointer.expires.is_some_and(|until| now >= until) {
            self.set_pointer(None, now);
        }
    }

    pub(super) fn pointer_wait(&self, req: &Poll, now: Instant) -> Duration {
        let Some(seq) = req.pointer_seq else {
            return POLL;
        };
        if self.item.as_ref().is_none_or(|item| item.picture.is_none()) {
            return POLL;
        }
        if seq != self.pointer.seq {
            return Duration::ZERO;
        }
        self.pointer
            .expires
            .map_or(POLL, |until| until.saturating_duration_since(now))
    }

    pub(super) fn pointer_reply(&self, token: &str, req: &Poll, now: Instant) -> Option<Value> {
        // Recheck after waiting. A Blank, replacement, expired lease or
        // scheduled permission refresh takes precedence over every pointer.
        if req.pointer_seq? == self.pointer.seq
            || self.token.as_deref() != Some(token)
            || self.phase != Phase::Connected
            || self.ack != Some(self.revision)
            || req.ack != self.ack
            || self.item.as_ref()?.picture.is_none()
            || now >= self.lease?
            || now >= self.next_check?
        {
            return None;
        }
        let mut reply = self.pointer.json();
        reply["state"] = json!("pointer");
        reply["revision"] = json!(self.revision);
        Some(reply)
    }
}
