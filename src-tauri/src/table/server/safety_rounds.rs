//! **Ask the table**: a round in which every player gets the same form and
//! may suggest lines and veils.
//!
//! While a round is open the GM learns only that it is open. An answer
//! wakes nobody, changes nothing any GM is sent and is acknowledged only to
//! the device that sent it. Once the GM closes the round the entries are
//! deduplicated and shuffled, and the answers they came in are dropped, so
//! not even their number is left. An answer is kept under the random id its
//! device gave it, never a seat. How often each seat answered is counted apart
//! from the answers, under a number made up for this round, only to keep one
//! device from filling it. Everything is in memory: it is lost if
//! hosting stops, and only entries the GM accepts reach the campaign.
//!
//! This is separate from the pause (`safety`): its own hub, commands and
//! frame field.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use super::safety::unpoisoned;
use crate::storage::{looks_like_uuid, safety};

/// Most entries in one answer.
pub const MAX_ANSWER: usize = 5;
/// Most answers in one round: several devices for every seat, and a bound
/// on what a misbehaving device can make the host remember.
const MAX_ANSWERS: usize = 256;
/// Most answers from one seat: a few devices, and pages opened again.
const MAX_FROM_SEAT: u8 = 8;

/// A suggestion waiting for the GM. The id is made after the shuffle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewEntry {
    pub id: String,
    pub text: String,
}

/// What a socket is told about rounds. `review` is only ever on a GM's.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundFrame {
    /// The open round's id.
    #[serde(default)]
    pub open: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review: Vec<ReviewEntry>,
}

/// The answer to `safetyAnswer`, for the device that sent it alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnswerAck {
    pub submission: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug)]
struct Round {
    id: String,
    answers: HashMap<String, Vec<String>>,
    /// How many answers each seat gave, by a hash that means nothing outside
    /// this round. Nothing ties a count to an answer.
    seats: HashMap<u64, u8>,
    salt: RandomState,
}

#[derive(Debug, Default)]
struct State {
    round: Option<Round>,
    review: Vec<ReviewEntry>,
}

#[derive(Debug)]
pub struct RoundHub {
    state: Mutex<State>,
    tx: watch::Sender<u64>,
}

impl Default for RoundHub {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            tx: watch::channel(0).0,
        }
    }
}

impl RoundHub {
    fn bump(&self) {
        self.tx.send_modify(|n| *n += 1);
    }

    pub(super) fn subscribe(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }

    /// Opens a round; a round already open stays as it is.
    pub fn open(&self) {
        {
            let mut s = unpoisoned(&self.state);
            if s.round.is_some() {
                return;
            }
            s.round = Some(Round {
                id: uuid::Uuid::new_v4().to_string(),
                answers: HashMap::new(),
                seats: HashMap::new(),
                salt: RandomState::new(),
            });
        }
        self.bump();
    }

    /// Takes one device's answer. Deliberately wakes nobody.
    pub fn answer(
        &self,
        seat: &str,
        round: &str,
        submission: String,
        entries: &[String],
    ) -> AnswerAck {
        let error = self
            .take_answer(seat, round, &submission, entries)
            .err()
            .map(str::to_owned);
        AnswerAck { submission, error }
    }

    fn take_answer(
        &self,
        seat: &str,
        round: &str,
        submission: &str,
        entries: &[String],
    ) -> Result<(), &'static str> {
        const UNREADABLE: &str = "Send up to five entries of one line each.";
        if !looks_like_uuid(submission) || entries.len() > MAX_ANSWER {
            return Err(UNREADABLE);
        }
        let entries = entries
            .iter()
            .filter(|e| !e.trim().is_empty())
            .map(|e| safety::clean_text(e))
            .collect::<Option<Vec<_>>>()
            .ok_or(UNREADABLE)?;
        let mut s = unpoisoned(&self.state);
        let open = s
            .round
            .as_mut()
            .filter(|r| r.id == round)
            .ok_or("The GM closed this round before your answer arrived.")?;
        // Sent again after a lost connection: it counts once.
        if open.answers.contains_key(submission) {
            return Ok(());
        }
        if open.answers.len() >= MAX_ANSWERS {
            return Err("This round can't take any more answers.");
        }
        let given = open.seats.entry(open.salt.hash_one(seat)).or_default();
        if *given >= MAX_FROM_SEAT {
            return Err("You have already answered this round several times.");
        }
        *given += 1;
        open.answers.insert(submission.to_owned(), entries);
        Ok(())
    }

    /// Closes round `id` and puts its entries up for review, each once and
    /// in random order.
    pub fn close(&self, id: &str) {
        {
            let mut s = unpoisoned(&self.state);
            let Some(round) = s.round.take_if(|r| r.id == id) else {
                return;
            };
            let waiting: HashSet<&str> = s.review.iter().map(|e| e.text.as_str()).collect();
            let fresh: HashSet<String> = round
                .answers
                .into_values()
                .flatten()
                .filter(|text| !waiting.contains(text.as_str()))
                .collect();
            s.review.extend(fresh.into_iter().map(|text| ReviewEntry {
                id: uuid::Uuid::new_v4().to_string(),
                text,
            }));
            // The ids are random, so their order is a shuffle.
            s.review.sort_by(|a, b| a.id.cmp(&b.id));
        }
        self.bump();
    }

    /// Takes an entry out of the review: discarded, or about to be saved.
    /// `None` when another GM has dealt with it.
    pub fn take(&self, id: &str) -> Option<ReviewEntry> {
        let taken = {
            let mut s = unpoisoned(&self.state);
            let at = s.review.iter().position(|e| e.id == id)?;
            s.review.remove(at)
        };
        self.bump();
        Some(taken)
    }

    /// Puts an entry back that could not be saved.
    pub fn put_back(&self, entry: ReviewEntry) {
        {
            let mut s = unpoisoned(&self.state);
            s.review.push(entry);
            s.review.sort_by(|a, b| a.id.cmp(&b.id));
        }
        self.bump();
    }

    pub(super) fn for_players(&self) -> RoundFrame {
        RoundFrame {
            open: unpoisoned(&self.state).round.as_ref().map(|r| r.id.clone()),
            review: Vec::new(),
        }
    }

    pub fn for_gm(&self) -> RoundFrame {
        let s = unpoisoned(&self.state);
        RoundFrame {
            open: s.round.as_ref().map(|r| r.id.clone()),
            review: s.review.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn submission() -> String {
        uuid::Uuid::new_v4().to_string()
    }

    fn entries(texts: &[&str]) -> Vec<String> {
        texts.iter().map(|t| (*t).to_owned()).collect()
    }

    fn texts(hub: &RoundHub) -> Vec<String> {
        let mut texts: Vec<_> = hub.for_gm().review.into_iter().map(|e| e.text).collect();
        texts.sort();
        texts
    }

    #[test]
    fn the_gm_learns_nothing_until_the_round_closes() {
        let hub = RoundHub::default();
        hub.open();
        let round = hub.for_gm().open.unwrap();
        let before = hub.for_gm();
        let rx = hub.subscribe();
        for answer in [&["Gore", "Spiders"][..], &[], &["Gore"]] {
            let ack = hub.answer("ana", &round, submission(), &entries(answer));
            assert_eq!(ack.error, None);
        }
        assert_eq!(hub.for_gm(), before);
        assert!(!rx.has_changed().unwrap(), "an answer wakes nobody");
        hub.close(&round);
        assert_eq!(texts(&hub), ["Gore", "Spiders"]);
        assert!(hub.for_players().review.is_empty());
        let wire = serde_json::to_string(&hub.for_gm()).unwrap();
        assert!(!wire.contains("answers"));
    }

    #[test]
    fn an_answer_sent_again_counts_once() {
        let hub = RoundHub::default();
        hub.open();
        let round = hub.for_gm().open.unwrap();
        let same = submission();
        assert_eq!(
            hub.answer("ana", &round, same.clone(), &entries(&["Gore"]))
                .error,
            None
        );
        assert_eq!(
            hub.answer("ana", &round, same, &entries(&["Other"])).error,
            None
        );
        hub.close(&round);
        assert_eq!(texts(&hub), ["Gore"]);
    }

    #[test]
    fn one_seat_cannot_shut_the_others_out() {
        let hub = RoundHub::default();
        hub.open();
        let round = hub.for_gm().open.unwrap();
        let first = submission();
        let send = |seat: &str, id: String, text: &str| {
            hub.answer(seat, &round, id, &entries(&[text])).error
        };
        assert_eq!(send("bo", first.clone(), "Rats"), None);
        for _ in 1..MAX_FROM_SEAT {
            assert_eq!(send("bo", submission(), "Rats"), None);
        }
        for _ in 0..MAX_ANSWERS {
            assert!(send("bo", submission(), "Flood").is_some());
        }
        // An answer already taken is still confirmed, and Ana still gets in.
        assert_eq!(send("bo", first, "Rats"), None);
        assert_eq!(send("ana", submission(), "Gore"), None);
        let held = format!("{hub:?}");
        assert!(!held.contains("bo\"") && !held.contains("ana"), "{held}");
        hub.close(&round);
        assert_eq!(texts(&hub), ["Gore", "Rats"]);
        // The next round starts afresh.
        hub.open();
        let next = hub.for_gm().open.unwrap();
        let again = hub.answer("bo", &next, submission(), &entries(&["Rats"]));
        assert_eq!(again.error, None);
    }

    #[test]
    fn late_wrong_and_oversized_answers_are_refused() {
        let hub = RoundHub::default();
        hub.open();
        let round = hub.for_gm().open.unwrap();
        for (id, answer) in [
            (submission(), entries(&["a\nb"])),
            (submission(), entries(&["x".repeat(201).as_str()])),
            (submission(), entries(&["a", "b", "c", "d", "e", "f"])),
            ("Bo".to_owned(), entries(&["a"])),
        ] {
            assert!(hub.answer("ana", &round, id, &answer).error.is_some());
        }
        assert!(
            hub.answer("ana", "other", submission(), &entries(&["a"]))
                .error
                .is_some()
        );
        hub.close(&round);
        assert!(
            hub.answer("ana", &round, submission(), &entries(&["a"]))
                .error
                .is_some()
        );
        assert!(texts(&hub).is_empty());
    }

    #[test]
    fn a_reviewed_entry_is_dealt_with_once() {
        let hub = RoundHub::default();
        hub.open();
        let round = hub.for_gm().open.unwrap();
        hub.answer("ana", &round, submission(), &entries(&["Gore"]));
        hub.close("another round");
        assert!(hub.for_gm().open.is_some());
        hub.close(&round);
        let entry = hub.for_gm().review.remove(0);
        let taken = hub.take(&entry.id).unwrap();
        assert!(hub.take(&entry.id).is_none());
        hub.put_back(taken);
        assert_eq!(hub.for_gm().review, [entry]);
    }
}
