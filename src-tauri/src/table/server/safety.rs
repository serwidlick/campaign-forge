//! The pause. Someone at the table asks everyone to stop, and nobody is
//! told who.
//!
//! The hub is what makes that true: [`SafetyHub::pause`] takes no arguments,
//! so no caller can hand it a person, a seat, a socket or an address, and
//! there is nothing here to store, send or log one. Nothing in this module
//! prints, writes a file or answers the sender. The shared frame, the same
//! on every device, is the only confirmation there is.

use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

use super::Player;
use super::safety_rounds::{ReviewEntry, RoundHub};
use crate::storage::{AppState, safety};
use crate::table::players::{self, PlayerRecord};
use crate::table::share::safety::Pause;

/// Tauri event carrying [`HostSafety`] to the hosting GM's window.
const SAFETY_EVENT: &str = "table://safety";

#[derive(Debug, Clone, PartialEq, Eq)]
struct State {
    pause: Option<Pause>,
    enabled: bool,
    can_pause: usize,
}

pub struct SafetyHub {
    tx: watch::Sender<State>,
}

impl Default for SafetyHub {
    fn default() -> Self {
        Self {
            tx: watch::channel(State {
                pause: None,
                enabled: true,
                can_pause: 0,
            })
            .0,
        }
    }
}

/// Whether the campaign has the pause button on right now.
pub fn enabled_now(state: &AppState) -> bool {
    state
        .current_campaign()
        .is_none_or(|meta| safety::read(&meta.extra).pause)
}

impl SafetyHub {
    /// Pauses the table. Does nothing when it is paused already or the GM
    /// has turned the button off.
    pub fn pause(&self) {
        self.tx.send_if_modified(|s| {
            if !s.enabled || s.pause.is_some() {
                return false;
            }
            s.pause = Some(Pause {
                id: uuid::Uuid::new_v4().to_string(),
            });
            true
        });
    }

    /// Ends the pause `id`. A late click naming an earlier pause does not
    /// end a newer one.
    pub fn resume(&self, id: &str) {
        self.tx.send_if_modified(|s| {
            if s.pause.as_ref().is_none_or(|p| p.id != id) {
                return false;
            }
            s.pause = None;
            true
        });
    }

    /// The GM's switch, read from the campaign before each pause. Turning
    /// it off leaves a pause in force until a GM resumes.
    pub fn set_enabled(&self, on: bool) {
        // Sockets learn of the switch from the campaign change itself.
        self.tx.send_if_modified(|s| {
            s.enabled = on;
            false
        });
    }

    pub(super) fn set_can_pause(&self, people: usize) {
        self.tx.send_if_modified(|s| {
            let changed = s.can_pause != people;
            s.can_pause = people;
            changed
        });
    }

    /// The pause in force and how many people could press the button.
    pub fn current(&self) -> (Option<Pause>, usize) {
        let s = self.tx.borrow();
        (s.pause.clone(), s.can_pause)
    }

    pub(super) fn subscribe(&self) -> SafetyChanges {
        SafetyChanges(self.tx.subscribe())
    }
}

/// Wakes a socket when the pause or the count changes.
pub(super) struct SafetyChanges(watch::Receiver<State>);

impl SafetyChanges {
    /// The pause in force and the count, marked as seen.
    pub(super) fn current(&mut self) -> (Option<Pause>, usize) {
        let s = self.0.borrow_and_update();
        (s.pause.clone(), s.can_pause)
    }

    pub(super) async fn changed(&mut self) -> bool {
        self.0.changed().await.is_ok()
    }
}

/// How many people could press the button: different people, not GMs, with
/// a live connection from an app that has the button.
pub(super) fn people_who_can_pause<'a>(
    seats: impl Iterator<Item = &'a Player>,
    registry: &[PlayerRecord],
) -> usize {
    seats
        .filter(|p| p.safety_v1 && p.presence.sockets > 0)
        .filter(|p| match &p.player_id {
            Some(id) => {
                !players::find_by_id(registry, id).is_some_and(players::PlayerRecord::is_gm)
            }
            None => true,
        })
        .map(Player::person_key)
        .collect::<HashSet<_>>()
        .len()
}

/// What the hosting GM's window shows. There is no person in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSafety {
    pub pause: Option<Pause>,
    pub can_pause: usize,
    /// The round open right now, if any (`safety_rounds`).
    pub round: Option<String>,
    /// Answers of closed rounds still to go through.
    pub review: Vec<ReviewEntry>,
}

pub fn host_view(hub: &SafetyHub, rounds: &RoundHub) -> HostSafety {
    let (pause, can_pause) = hub.current();
    let round = rounds.for_gm();
    HostSafety {
        pause,
        can_pause,
        round: round.open,
        review: round.review,
    }
}

/// Tells the hosting window of each change until the table closes.
pub(super) async fn run<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: std::sync::Arc<SafetyHub>,
    rounds: std::sync::Arc<RoundHub>,
    mut closing: watch::Receiver<bool>,
) {
    let mut changes = hub.subscribe();
    let mut round_changes = rounds.subscribe();
    let mut told = None;
    loop {
        if *closing.borrow_and_update() {
            return;
        }
        let now = host_view(&hub, &rounds);
        if told.as_ref() != Some(&now) {
            let _ = app.emit(SAFETY_EVENT, &now);
            told = Some(now);
        }
        tokio::select! {
            ok = changes.changed() => if !ok { return },
            result = round_changes.changed() => if result.is_err() { return },
            result = closing.changed() => if result.is_err() { return },
        }
    }
}

pub(super) fn unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(hub: &SafetyHub) -> Option<String> {
        hub.current().0.map(|p| p.id)
    }

    #[test]
    fn one_pause_at_a_time_and_only_its_own_id_ends_it() {
        let hub = SafetyHub::default();
        hub.pause();
        let first = id(&hub).unwrap();
        hub.pause();
        assert_eq!(
            id(&hub).as_ref(),
            Some(&first),
            "a second press changes nothing"
        );
        hub.resume(&first);
        assert_eq!(id(&hub), None);
        hub.pause();
        let second = id(&hub).unwrap();
        assert_ne!(first, second);
        hub.resume(&first);
        assert_eq!(id(&hub), Some(second), "a late resume clears nothing newer");
    }

    #[test]
    fn a_press_that_changes_nothing_wakes_nobody() {
        let hub = SafetyHub::default();
        hub.pause();
        let rx = hub.subscribe();
        hub.pause();
        hub.resume("another");
        hub.set_enabled(false);
        assert!(!rx.0.has_changed().unwrap());
    }

    #[test]
    fn the_switch_stops_new_pauses_and_leaves_the_one_in_force() {
        let hub = SafetyHub::default();
        hub.pause();
        let current = id(&hub).unwrap();
        hub.set_enabled(false);
        assert_eq!(id(&hub).as_ref(), Some(&current));
        hub.resume(&current);
        hub.pause();
        assert_eq!(id(&hub), None);
    }
}
