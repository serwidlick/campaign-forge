//! A fixed, synthetic click track for checking a paired screen. No filenames,
//! campaign assets or receiver-controlled timing enter this diagnostic.
use super::*;
use crate::table::sound_timing::{CLIP_MS, LEAD_MS, SEGMENTS};

const LEAD: Duration = Duration::from_millis(LEAD_MS as u64);
const DURATION: Duration = Duration::from_millis(CLIP_MS as u64);

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum State {
    #[serde(skip_deserializing)]
    Unsupported,
    #[serde(skip_deserializing)]
    Ready,
    Buffering,
    Playing,
    Blocked,
    TimedOut,
    Failed,
    Finished,
    Interrupted,
}

#[derive(Deserialize)]
pub(super) struct Receipt {
    supported: bool,
    revision: Option<u64>,
    status: Option<State>,
}

#[derive(Default)]
pub(super) struct SoundTest {
    pub(super) state: Option<State>,
    start: Option<Instant>,
    // Stable across cancelShow, which retires a pending command but
    // keeps the current presentation. Set only when offered to the TV.
    issued_revision: Option<u64>,
}

impl SoundTest {
    // Keep the capability, never the command, across presentation changes.
    pub(super) fn reset(&mut self) {
        self.start = None;
        self.issued_revision = None;
        if self.supported() {
            self.state = Some(State::Ready);
        }
    }

    fn supported(&self) -> bool {
        !matches!(self.state, None | Some(State::Unsupported))
    }

    pub(super) fn active(&self) -> bool {
        self.start.is_some()
    }

    pub(super) fn issue(&mut self, revision: u64) -> Option<u64> {
        self.start?;
        Some(*self.issued_revision.get_or_insert(revision))
    }

    fn playable(&self, now: Instant) -> bool {
        self.start.is_some_and(|start| now < start + DURATION)
    }

    pub(super) fn clear_deadline(&self) -> Option<Instant> {
        self.start.map(|start| start + (LEASE - LEAD))
    }

    pub(super) fn expire(&mut self, now: Instant, acknowledged: bool) {
        // Give a TV which already received this test one poll interval to
        // report its own end result. Do not start a late TV in this window
        // or extend the download or playback deadline.
        let grace = if acknowledged { POLL } else { Duration::ZERO };
        if self
            .start
            .is_some_and(|start| now >= start + DURATION + grace)
        {
            self.start = None;
            self.state = Some(if self.state == Some(State::Blocked) {
                State::TimedOut
            } else {
                State::Interrupted
            });
        }
    }
}

impl Session {
    pub(super) fn check_sound_test(&self, target: usize, now: Instant) -> Result<(), String> {
        if self.background {
            return Err(format!(
                "Bring Screen {target} to the foreground to test sound."
            ));
        }
        if self.item.is_some()
            || self.ack != Some(self.revision)
            || now.duration_since(self.last_seen) >= LEASE
        {
            return Err(format!("Wait for Screen {target} to confirm it is blank."));
        }
        if !self.sound_test.supported() {
            return Err(format!("Screen {target} does not support the sound test."));
        }
        if self.sound_test.active() && self.sound_test.state != Some(State::Blocked) {
            return Err(format!(
                "A sound test is already running on Screen {target}."
            ));
        }
        Ok(())
    }

    pub(super) fn start_sound_test(&mut self, now: Instant) {
        self.clear();
        self.sound_test.start = Some(now + LEAD);
        self.sound_test.state = Some(State::Buffering);
    }

    pub(super) fn observe_sound(&mut self, req: &Poll) {
        let test = &mut self.sound_test;
        let Some(report) = &req.sound_test else {
            *test = SoundTest::default();
            return;
        };
        if !report.supported {
            test.start = None;
            test.state = Some(State::Unsupported);
            return;
        }
        if !test.supported() {
            test.state = Some(State::Ready);
        }
        if !test.active() {
            return;
        }
        // A hidden receiver can confirm Blank, but cannot run a sound test.
        if req.background || req.ack.is_none() {
            test.start = None;
            test.state = Some(State::Interrupted);
        } else if test.issued_revision.is_some()
            && report.revision == test.issued_revision
            && let Some(status) = report.status
        {
            test.state = Some(status);
            if matches!(
                status,
                State::Failed | State::Finished | State::Interrupted | State::TimedOut
            ) {
                test.start = None;
            }
        }
    }

    // A segment cannot acknowledge a paint, renew a lease or even refresh
    // last_seen. The receiver gets a clock offset, never a host timestamp.
    pub(super) fn sound_segment_delay(
        &self,
        token: &str,
        revision: u64,
        index: u8,
        now: Instant,
    ) -> Result<i64, String> {
        if self.phase != Phase::Connected
            || self.token.as_deref() != Some(token)
            || self.sound_test.issued_revision != Some(revision)
            || index >= SEGMENTS
            || !self.sound_test.playable(now)
        {
            return Err(STALE.into());
        }
        let start = self.sound_test.start.ok_or(STALE)?;
        Ok(start.saturating_duration_since(now).as_millis() as i64
            - now.saturating_duration_since(start).as_millis() as i64)
    }
}
