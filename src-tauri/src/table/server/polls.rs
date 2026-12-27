//! A live poll at the table: the GM asks the party a question, the players
//! answer on their own devices, and the TVs show the votes as they come in.
//!
//! - One poll at a time. Starting another replaces it.
//! - Players and guests vote; a GM never does. A person has one vote however
//!   many devices they hold, and may change it while voting is open.
//! - Votes are anonymous. Only the counts leave this hub, and each person
//!   hears which option is theirs. Nobody is told who chose what, the GM
//!   included.
//! - A vote outlives its voter's connection: phones lock seconds after a
//!   tap, and that must not take the answer back.
//! - Kept in memory for the session, like messages and games. Nothing is
//!   written to the campaign folder.
//!
//! Locking follows the games hub: a socket command takes the seats lock
//! (identity), then this hub's lock, and releases both.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use super::super::share::RosterEntry;
use super::super::share::roster::RosterRole;

/// Longest question and option, in Unicode scalar values: what still reads
/// from across the room.
pub const MAX_QUESTION: usize = 160;
pub const MAX_OPTION: usize = 80;
pub const MIN_OPTIONS: usize = 2;
pub const MAX_OPTIONS: usize = 6;
/// Changes of mind one person may make in any window of this length. Every
/// vote reaches every device, so a held-down button must not flood them.
const VOTE_BURST: usize = 10;
const VOTE_WINDOW: Duration = Duration::from_secs(5);

/// What the GM can do with the poll.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum PollCommand {
    #[serde(rename_all = "camelCase")]
    Start {
        question: String,
        options: Vec<String>,
        on_screen: bool,
    },
    /// Stop (or take again) votes; the result stays up.
    #[serde(rename_all = "camelCase")]
    Voting { id: String, open: bool },
    /// Put the poll on the TVs, or take it off them.
    #[serde(rename_all = "camelCase")]
    Screen { id: String, on: bool },
    /// Take the poll away from everyone.
    #[serde(rename_all = "camelCase")]
    End { id: String },
}

struct Poll {
    id: String,
    question: String,
    options: Vec<String>,
    /// Person key to option.
    votes: HashMap<String, usize>,
    open: bool,
    /// Since when, and since which revision, it has been on the TVs.
    shown: Option<(Instant, u64)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollOption {
    pub text: String,
    pub votes: usize,
}

/// The poll without anything personal in it: what a TV shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollView {
    pub id: String,
    pub question: String,
    pub options: Vec<PollOption>,
    pub open: bool,
    pub voted: usize,
    /// Everyone who has voted or still could.
    pub voters: usize,
}

/// The poll as one player sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPoll {
    #[serde(flatten)]
    pub poll: PollView,
    pub can_vote: bool,
    /// The option this person chose.
    #[serde(default)]
    pub mine: Option<usize>,
}

/// Always sent whole. `current` is null once there is no poll.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollFrame {
    pub current: Option<PlayerPoll>,
}

/// The poll as the GM's controls see it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPoll {
    #[serde(flatten)]
    pub poll: PollView,
    pub on_screen: bool,
    /// TVs connected, and how many of them have the poll up.
    pub screens_connected: usize,
    pub screens_showing: usize,
}

struct Hub {
    revision: u64,
    /// The people who may vote, as the roster was last published.
    voters: HashSet<String>,
    poll: Option<Poll>,
    recent: HashMap<String, VecDeque<Instant>>,
}

pub struct PollHub {
    inner: Mutex<Hub>,
    /// Bumped on every change; sockets and TVs watch it.
    revision: watch::Sender<u64>,
}

impl Default for PollHub {
    fn default() -> Self {
        Self {
            // Starts at one, so a socket that has seen nothing is behind.
            inner: Mutex::new(Hub {
                revision: 1,
                voters: HashSet::new(),
                poll: None,
                recent: HashMap::new(),
            }),
            revision: watch::channel(1).0,
        }
    }
}

const GONE: &str = "That poll has been replaced or ended.";

/// One line, trimmed: a TV has no room for a stray line break.
fn line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn checked(question: &str, options: &[String]) -> Result<(String, Vec<String>), String> {
    let question = line(question);
    if question.is_empty() {
        return Err("Write a question first.".into());
    }
    if question.chars().count() > MAX_QUESTION {
        return Err(format!(
            "Keep the question to {MAX_QUESTION} characters so it fits on a TV."
        ));
    }
    let options: Vec<String> = options
        .iter()
        .map(|o| line(o))
        .filter(|o| !o.is_empty())
        .collect();
    if !(MIN_OPTIONS..=MAX_OPTIONS).contains(&options.len()) {
        return Err(format!(
            "A poll needs {MIN_OPTIONS} to {MAX_OPTIONS} answers."
        ));
    }
    if options.iter().any(|o| o.chars().count() > MAX_OPTION) {
        return Err(format!("Keep each answer to {MAX_OPTION} characters."));
    }
    let distinct: HashSet<String> = options.iter().map(|o| o.to_lowercase()).collect();
    if distinct.len() != options.len() {
        return Err("Two of the answers are the same.".into());
    }
    Ok((question, options))
}

impl PollHub {
    fn hub(&self) -> MutexGuard<'_, Hub> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn commit(&self, mut hub: MutexGuard<'_, Hub>) {
        hub.revision += 1;
        let revision = hub.revision;
        drop(hub);
        self.revision.send_replace(revision);
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.revision.subscribe()
    }

    /// Runs one of the GM's commands. Every command after Start names its
    /// poll, so a late click never lands on the one that replaced it.
    pub fn run(&self, command: PollCommand, now: Instant) -> Result<(), String> {
        let mut hub = self.hub();
        // The revision this change commits as.
        let next = hub.revision + 1;
        match command {
            PollCommand::Start {
                question,
                options,
                on_screen,
            } => {
                let (question, options) = checked(&question, &options)?;
                hub.recent.clear();
                hub.poll = Some(Poll {
                    id: uuid::Uuid::new_v4().to_string(),
                    question,
                    options,
                    votes: HashMap::new(),
                    open: true,
                    shown: on_screen.then_some((now, next)),
                });
            }
            PollCommand::Voting { id, open } => hub.named(&id)?.open = open,
            PollCommand::Screen { id, on } => {
                hub.named(&id)?.shown = on.then_some((now, next));
            }
            PollCommand::End { id } => {
                hub.named(&id)?;
                hub.poll = None;
            }
        }
        self.commit(hub);
        Ok(())
    }

    /// Records a vote. One that cannot count changes nothing: the frame the
    /// device has, or is about to get, already says how things stand.
    pub fn vote(&self, person: &str, id: &str, option: usize, now: Instant) {
        let mut hub = self.hub();
        if !hub.voters.contains(person) {
            return;
        }
        let counts = hub.poll.as_ref().is_some_and(|p| {
            p.id == id && p.open && option < p.options.len() && p.votes.get(person) != Some(&option)
        });
        if !counts {
            return;
        }
        let recent = hub.recent.entry(person.to_owned()).or_default();
        recent.retain(|at| now.saturating_duration_since(*at) < VOTE_WINDOW);
        if recent.len() >= VOTE_BURST {
            return;
        }
        recent.push_back(now);
        if let Some(poll) = &mut hub.poll {
            poll.votes.insert(person.to_owned(), option);
        }
        self.commit(hub);
    }

    /// The roster just built: who may vote now.
    pub fn set_present(&self, roster: &[RosterEntry]) {
        let voters: HashSet<String> = roster
            .iter()
            .filter(|e| matches!(e.role, RosterRole::Player | RosterRole::Guest))
            .map(|e| e.key.clone())
            .collect();
        let mut hub = self.hub();
        if voters == hub.voters {
            return;
        }
        hub.voters = voters;
        if hub.poll.is_some() {
            self.commit(hub);
        }
    }

    /// A guest was paired as a player: their vote goes with them, or they
    /// could cast a second. A vote they already have as that player stands.
    pub fn rename(&self, from: &str, to: &str) {
        let mut hub = self.hub();
        let Some(poll) = &mut hub.poll else { return };
        if from == to {
            return;
        }
        let Some(option) = poll.votes.remove(from) else {
            return;
        };
        poll.votes.entry(to.to_owned()).or_insert(option);
        self.commit(hub);
    }

    /// `person`'s view, when it has changed since revision `seen` (which is
    /// brought up to date).
    pub fn frame_since(&self, person: &str, seen: &mut u64) -> Option<PollFrame> {
        let hub = self.hub();
        if hub.revision == *seen {
            return None;
        }
        *seen = hub.revision;
        Some(PollFrame {
            current: hub.poll.as_ref().map(|poll| PlayerPoll {
                poll: hub.view(poll),
                can_vote: hub.voters.contains(person),
                mine: poll.votes.get(person).copied(),
            }),
        })
    }

    /// What a TV blanked at `blanked` should show, and the number it answers
    /// with to hear of the next change. Zero means nothing is up.
    pub fn on_screen(&self, blanked: Option<Instant>) -> (u64, Option<PollView>) {
        let hub = self.hub();
        hub.poll
            .as_ref()
            .filter(|p| {
                p.shown
                    .is_some_and(|(at, _)| blanked.is_none_or(|b| at > b))
            })
            .map_or((0, None), |poll| (hub.revision, Some(hub.view(poll))))
    }

    /// The GM's view. `screens` says, given when the poll went up and at
    /// which revision, how many TVs are connected and how many show it.
    pub fn host(
        &self,
        screens: impl FnOnce(Option<(Instant, u64)>) -> (usize, usize),
    ) -> Option<HostPoll> {
        // Ask about the TVs without this hub's lock: they have their own.
        let (poll, shown) = {
            let hub = self.hub();
            let poll = hub.poll.as_ref()?;
            (hub.view(poll), poll.shown)
        };
        let (screens_connected, screens_showing) = screens(shown);
        Some(HostPoll {
            poll,
            on_screen: shown.is_some(),
            screens_connected,
            screens_showing,
        })
    }
}

impl Hub {
    fn named(&mut self, id: &str) -> Result<&mut Poll, String> {
        self.poll
            .as_mut()
            .filter(|p| p.id == id)
            .ok_or_else(|| GONE.to_owned())
    }

    fn view(&self, poll: &Poll) -> PollView {
        let mut options: Vec<PollOption> = poll
            .options
            .iter()
            .map(|text| PollOption {
                text: text.clone(),
                votes: 0,
            })
            .collect();
        for &option in poll.votes.values() {
            options[option].votes += 1;
        }
        let waiting = self
            .voters
            .iter()
            .filter(|key| !poll.votes.contains_key(*key))
            .count();
        PollView {
            id: poll.id.clone(),
            question: poll.question.clone(),
            options,
            open: poll.open,
            voted: poll.votes.len(),
            voters: poll.votes.len() + waiting,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::share::roster::RosterState;
    use serde_json::json;

    fn entry(key: &str, role: RosterRole) -> RosterEntry {
        RosterEntry {
            key: key.into(),
            name: key.into(),
            role,
            state: RosterState::Active,
            away_since: None,
        }
    }

    fn table() -> PollHub {
        let hub = PollHub::default();
        hub.set_present(&[
            entry("host", RosterRole::Host),
            entry("player:gm", RosterRole::Gm),
            entry("player:ava", RosterRole::Player),
            entry("guest:bo", RosterRole::Guest),
        ]);
        hub
    }

    fn start(hub: &PollHub, on_screen: bool, now: Instant) -> String {
        hub.run(
            PollCommand::Start {
                question: "What should the party do?".into(),
                options: vec!["Fight".into(), "Leave".into(), "Steal".into()],
                on_screen,
            },
            now,
        )
        .unwrap();
        view(hub, "player:ava").poll.id
    }

    fn view(hub: &PollHub, person: &str) -> PlayerPoll {
        hub.frame_since(person, &mut 0).unwrap().current.unwrap()
    }

    fn counts(hub: &PollHub) -> Vec<usize> {
        let poll = view(hub, "player:ava").poll;
        poll.options.iter().map(|o| o.votes).collect()
    }

    #[test]
    fn everyone_has_one_vote_and_may_change_it() {
        let (hub, now) = (table(), Instant::now());
        let id = start(&hub, true, now);
        assert_eq!(view(&hub, "player:ava").poll.voters, 2);
        hub.vote("player:ava", &id, 0, now);
        hub.vote("guest:bo", &id, 1, now);
        assert_eq!(counts(&hub), [1, 1, 0]);
        hub.vote("player:ava", &id, 1, now);
        assert_eq!(counts(&hub), [0, 2, 0]);
        let ava = view(&hub, "player:ava");
        assert_eq!((ava.mine, ava.poll.voted, ava.poll.voters), (Some(1), 2, 2));
    }

    #[test]
    fn only_players_at_the_table_count_and_only_while_voting_is_open() {
        let (hub, now) = (table(), Instant::now());
        let id = start(&hub, true, now);
        for person in ["host", "player:gm", "guest:stranger"] {
            hub.vote(person, &id, 0, now);
            assert!(!view(&hub, person).can_vote);
        }
        hub.vote("player:ava", &id, 3, now);
        hub.vote("player:ava", "an older poll", 0, now);
        assert_eq!(counts(&hub), [0, 0, 0]);
        let voting = |open| {
            let id = id.clone();
            hub.run(PollCommand::Voting { id, open }, now).unwrap();
        };
        voting(false);
        hub.vote("player:ava", &id, 0, now);
        assert_eq!(counts(&hub), [0, 0, 0]);
        voting(true);
        hub.vote("player:ava", &id, 0, now);
        assert_eq!(counts(&hub), [1, 0, 0]);
    }

    #[test]
    fn a_vote_outlives_its_phone_and_follows_a_pairing() {
        let (hub, now) = (table(), Instant::now());
        let id = start(&hub, true, now);
        hub.vote("guest:bo", &id, 2, now);
        hub.set_present(&[entry("player:ava", RosterRole::Player)]);
        let poll = view(&hub, "player:ava").poll;
        assert_eq!((poll.voted, poll.voters), (1, 2));

        hub.rename("guest:bo", "player:bo");
        hub.set_present(&[
            entry("player:ava", RosterRole::Player),
            entry("player:bo", RosterRole::Player),
        ]);
        let bo = view(&hub, "player:bo");
        assert_eq!((bo.mine, bo.poll.voted, bo.poll.voters), (Some(2), 1, 2));
    }

    #[test]
    fn blanking_a_tv_keeps_the_poll_off_it_until_it_is_shown_again() {
        let (hub, now) = (table(), Instant::now());
        let later = |s| now + Duration::from_secs(s);
        let id = start(&hub, false, now);
        let screen = |on, at| {
            let id = id.clone();
            hub.run(PollCommand::Screen { id, on }, at).unwrap();
        };
        assert_eq!(hub.on_screen(None), (0, None));
        screen(true, later(1));
        assert!(hub.on_screen(None).1.is_some());
        assert_eq!(hub.on_screen(Some(later(2))), (0, None));
        // Another vote does not bring it back. Showing it again does.
        hub.vote("player:ava", &id, 0, later(3));
        assert_eq!(hub.on_screen(Some(later(2))), (0, None));
        screen(true, later(4));
        assert!(hub.on_screen(Some(later(2))).1.is_some());
        screen(false, later(5));
        assert_eq!(hub.on_screen(None), (0, None));
    }

    #[test]
    fn a_late_command_never_touches_the_poll_that_replaced_its_own() {
        let (hub, now) = (table(), Instant::now());
        let old = start(&hub, true, now);
        let new = start(&hub, true, now);
        assert_eq!(
            hub.run(PollCommand::End { id: old }, now),
            Err(GONE.to_owned())
        );
        hub.run(PollCommand::End { id: new }, now).unwrap();
        let frame = hub.frame_since("player:ava", &mut 0).unwrap();
        assert_eq!(
            serde_json::to_value(frame).unwrap(),
            json!({"current": null})
        );
        assert!(hub.host(|_| (0, 0)).is_none());
    }

    #[test]
    fn questions_and_answers_are_cleaned_and_bounded() {
        let check = |q: &str, o: &[&str]| {
            checked(q, &o.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>())
        };
        assert_eq!(
            check(" What\nnow? ", &["Run ", "", "  Hide"]),
            Ok(("What now?".into(), vec!["Run".into(), "Hide".into()]))
        );
        assert!(check("  ", &["a", "b"]).is_err());
        assert!(check("Q", &["a", " "]).is_err());
        assert!(check("Q", &["a", "b", "c", "d", "e", "f", "g"]).is_err());
        assert!(check("Q", &["Run", "run"]).is_err());
        assert!(check(&"é".repeat(MAX_QUESTION), &["a", "b"]).is_ok());
        assert!(check(&"é".repeat(MAX_QUESTION + 1), &["a", "b"]).is_err());
        assert!(check("Q", &["a", &"x".repeat(MAX_OPTION + 1)]).is_err());
    }

    #[test]
    fn a_held_down_button_does_not_flood_the_table() {
        let (hub, now) = (table(), Instant::now());
        let id = start(&hub, true, now);
        let before = *hub.subscribe().borrow();
        for i in 0..50 {
            hub.vote("player:ava", &id, i % 2, now);
        }
        assert_eq!(*hub.subscribe().borrow() - before, VOTE_BURST as u64);
        hub.vote("player:ava", &id, 2, now + VOTE_WINDOW);
        assert_eq!(counts(&hub), [0, 0, 1]);
    }

    #[test]
    fn who_voted_for_what_never_leaves_the_host() {
        let (hub, now) = (table(), Instant::now());
        let id = start(&hub, true, now);
        hub.vote("guest:bo", &id, 1, now);
        for sent in [
            json!(hub.frame_since("player:ava", &mut 0)),
            json!(hub.on_screen(None).1),
            json!(hub.host(|_| (1, 1))),
        ] {
            assert!(!sent.to_string().contains("guest:bo"));
        }
    }
}
