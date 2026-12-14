//! Ephemeral scene coordinates for the already approved public picture.
//! A pointer update never changes a frame key, a receipt or a display lease.
use super::*;
use std::collections::VecDeque;

const LIFETIME: Duration = Duration::from_secs(2);
const MAX_PINGS: usize = 12;

/// Only pass a literal RGB colour to the display, never a CSS expression.
#[derive(Clone, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Color(String);

impl TryFrom<String> for Color {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() == 7
            && value.starts_with('#')
            && value[1..].bytes().all(|b| b.is_ascii_hexdigit())
        {
            Ok(Self(value))
        } else {
            Err("Choose a six-digit RGB colour.")
        }
    }
}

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

#[derive(Clone)]
struct Ping {
    seq: u64,
    point: [f64; 2],
    color: Option<Color>,
    expires: Instant,
}

#[derive(Clone, Default)]
pub(super) struct Pointer {
    seq: u64,
    point: Option<[f64; 2]>,
    color: Option<Color>,
    expires: Option<Instant>,
    mark: Option<Mark>,
    pings: VecDeque<Ping>,
}

impl Pointer {
    pub(super) fn json(&self) -> Value {
        self.json_at(Instant::now())
    }

    pub(super) fn json_at(&self, now: Instant) -> Value {
        let mut result = json!({"seq":self.seq,"point":self.point});
        if let Some(color) = &self.color {
            result["color"] = json!(color);
        }
        if let Some(mark) = &self.mark {
            result["mark"] = json!(mark);
            result["remainingMs"] = json!(self.expires.map_or(0, |until| {
                until.saturating_duration_since(now).as_millis()
            }));
            // Older receivers use the latest point above. A slower poll can
            // recover every recent click without restarting earlier effects.
            if matches!(mark, Mark::Ping {}) {
                result["pings"] = Value::Array(
                    self.pings
                        .iter()
                        .filter_map(|ping| {
                            let left = ping.expires.saturating_duration_since(now).as_millis();
                            if left == 0 {
                                return None;
                            }
                            let mut item =
                                json!({"seq":ping.seq,"point":ping.point,"remainingMs":left});
                            if let Some(color) = &ping.color {
                                item["color"] = json!(color);
                            }
                            Some(item)
                        })
                        .collect(),
                );
            }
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

impl ScreenHub {
    pub(super) fn update_pointer(
        &self,
        cmd: &Command,
        target: usize,
        owner: Option<&Controller>,
    ) -> Result<Status, String> {
        self.change(|displays, now| {
            let slots = displays.recipients(&self.epoch, cmd, target)?;
            self.live_picture(displays, &slots, target, owner, cmd)?;
            if cmd
                .point
                .is_some_and(|p| !p.iter().all(|v| (0.0..=1.0).contains(v)))
            {
                return Err("Choose a point inside the scene.".into());
            }
            if let Some(mark) = &cmd.mark
                && (!mark.valid()
                    || cmd.point.is_none()
                    || slots.iter().any(|i| !displays.slots[*i].table_marks))
            {
                return Err("This mark is unavailable on the selected screens.".into());
            }
            for i in slots {
                displays.slots[i].set_mark(cmd.point, cmd.mark.clone(), cmd.color.clone(), now);
            }
            Ok(displays.status(&self.epoch, target))
        })
    }
}

impl Session {
    pub(super) fn set_pointer(&mut self, point: Option<[f64; 2]>, now: Instant) {
        self.set_mark(point, None, None, now);
    }
    pub(super) fn set_mark(
        &mut self,
        point: Option<[f64; 2]>,
        mark: Option<Mark>,
        color: Option<Color>,
        now: Instant,
    ) {
        // Heartbeats have their own sequence so a stationary pointer is
        // refreshed without accumulating a queue of obsolete mouse positions.
        let pointer = &mut self.pointer;
        pointer.seq += 1;
        pointer.point = point;
        pointer.expires = point.map(|_| now + LIFETIME);
        pointer.color = point.and(color);
        pointer.mark = mark;
        if let (Some(Mark::Ping {}), Some(point), Some(expires)) =
            (&pointer.mark, point, pointer.expires)
        {
            if pointer.pings.len() == MAX_PINGS {
                pointer.pings.pop_front();
            }
            pointer.pings.push_back(Ping {
                seq: pointer.seq,
                point,
                color: pointer.color.clone(),
                expires,
            });
        } else {
            pointer.pings.clear();
        }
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
        let mut reply = self.pointer.json_at(now);
        reply["state"] = json!("pointer");
        reply["revision"] = json!(self.revision);
        Some(reply)
    }
}
