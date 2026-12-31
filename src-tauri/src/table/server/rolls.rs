//! Roll requests: the GM asks, a player rolls or types a total, and the
//! results wait here until the GM uses them or closes the request.
//!
//! Nothing here writes to the campaign. The GM's open encounter applies the
//! initiative itself, as one edit of its own. Everything is in memory, so it
//! is lost if hosting stops. What each device hears is decided by
//! `share/rolls.rs`.

pub mod dice;

use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::Path;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

use self::dice::Dice;
use super::rate::Rate;
use super::safety::unpoisoned;
use super::{CSS, JS, Players, RosterHub, Router, Served, authorize, players, served, share};
use crate::storage::{AppState, ElementMeta, looks_like_uuid};
use share::Viewer;
use share::rolls::{Mode, Request, RollResult, Sees, Target};

/// Tauri event carrying the requests to the hosting GM's window.
const ROLLS_EVENT: &str = "table://rolls";

const MAX_LABEL: usize = 60;
/// Most requests open at once.
const MAX_OPEN: usize = 20;
/// Most characters and people in one request: the seats at a table.
const MAX_ASKED: usize = super::MAX_SEATS;
/// The furthest a modifier may be from 0.
const MAX_MODIFIER: i64 = 999;
/// The furthest the GM's private number may be from 0.
const MAX_NEEDED: i32 = 99_999;
/// Submissions remembered for each answer: enough for a correction or two
/// and a device sending them again.
const MAX_SEEN: usize = 16;

const INITIATIVE: &str = "Initiative";
const CLOSED: &str = "The GM has closed this request.";
const NEWER: &str = "You have answered on another device since.";
const LEFT: &str = "Someone you picked is no longer at the table. Check the list and ask again.";

/// What a player sends: the total of real dice, or how the host should roll.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(tag = "how", rename_all = "camelCase", deny_unknown_fields)]
pub enum Reply {
    Typed {
        total: i64,
        /// How many answers their card had when they sent this.
        #[serde(default)]
        after: u32,
    },
    Roll {
        modifier: i64,
        mode: Mode,
    },
}

/// The answer to `rollAnswer`, for the device that sent it alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollAck {
    pub submission: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Someone who can be asked: a character with an owner at the table, or a
/// person there without one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub character: Option<String>,
    pub name: String,
    pub person: String,
    pub person_name: String,
    /// Their app can answer a request.
    pub ready: bool,
    /// The character's page as it was when it was found to be theirs. Read
    /// again, it could be somebody else's by then, and the modifier would
    /// tell of a sheet they no longer see.
    #[serde(skip)]
    pub(super) page: Option<Page>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Page {
    path: String,
    extra: crate::storage::Extra,
}

/// What a GM does with requests.
#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", deny_unknown_fields)]
pub enum RollAction {
    /// With an `encounter` it is its initiative, and the rest is fixed.
    Ask {
        #[serde(default)]
        encounter: Option<String>,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        dice: Option<String>,
        #[serde(default)]
        sees: Option<Sees>,
        #[serde(default)]
        needed: Option<i32>,
        who: Vec<Asked>,
    },
    /// Forgets one result and asks for another.
    Again {
        request: String,
        target: String,
    },
    /// These totals are in the encounter now, so they stand.
    Use {
        request: String,
        rolls: Vec<UsedRoll>,
    },
    Close {
        request: String,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asked {
    #[serde(default)]
    pub character: Option<String>,
    /// With a character: whom the GM saw playing it. If that has changed,
    /// nothing is asked.
    #[serde(default)]
    pub person: Option<String>,
    /// The combatant's row, and the initiative it has now.
    #[serde(default)]
    pub row: Option<String>,
    #[serde(default)]
    pub had: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UsedRoll {
    pub target: String,
    pub total: i32,
}

#[derive(Default)]
struct State {
    requests: Vec<Request>,
    /// Counts results, so they are shown in the order they came.
    results: u64,
}

pub struct RollHub {
    state: Mutex<State>,
    tx: watch::Sender<u64>,
    rate: Rate,
}

impl Default for RollHub {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            tx: watch::channel(0).0,
            rate: Rate::new(20, Duration::from_secs(10)),
        }
    }
}

impl RollHub {
    pub(super) fn subscribe(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }

    pub fn requests(&self) -> Vec<Request> {
        unpoisoned(&self.state).requests.clone()
    }

    /// Runs a change and wakes everyone waiting, unless nothing changed.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> (bool, T)) -> T {
        let (changed, value) = change(&mut unpoisoned(&self.state));
        if changed {
            self.tx.send_modify(|n| *n += 1);
        }
        value
    }

    /// Opens a request. Asking for the initiative of a row again replaces
    /// what was asked for it before.
    fn ask(&self, request: Request) -> Result<(), String> {
        self.change(|s| {
            let replaced = |old: &Request, t: &Target| {
                old.encounter.is_some()
                    && old.encounter == request.encounter
                    && request.targets.iter().any(|new| new.row == t.row)
            };
            // An initiative request with nothing but used answers is done.
            let left = |r: &&Request| {
                let mut kept = r.targets.iter().filter(|t| !replaced(r, t));
                kept.any(|t| r.encounter.is_none() || !t.used)
            };
            // Counted first: a refused request must not cost anyone an answer.
            if s.requests.iter().filter(left).count() >= MAX_OPEN {
                let full = format!("{MAX_OPEN} roll requests are open. Close one first.");
                return (false, Err(full));
            }
            for old in &mut s.requests {
                let gone: Vec<bool> = old.targets.iter().map(|t| replaced(old, t)).collect();
                let mut gone = gone.into_iter();
                old.targets.retain(|_| !gone.next().unwrap_or(false));
            }
            s.requests.retain(|r| !finished(r));
            s.requests.push(request);
            (true, Ok(()))
        })
    }

    fn close(&self, request: &str) {
        self.change(|s| {
            let before = s.requests.len();
            s.requests.retain(|r| r.id != request);
            (s.requests.len() != before, ())
        });
    }

    /// Marks results as used, if they are still what the GM used. An
    /// initiative request is done with once all of them are.
    fn use_rolls(&self, request: &str, rolls: &[UsedRoll]) {
        self.change(|s| {
            let Some(at) = s.requests.iter().position(|r| r.id == request) else {
                return (false, ());
            };
            let mut changed = false;
            for target in &mut s.requests[at].targets {
                let total = target.result.as_ref().map(|r| r.total);
                if !target.used
                    && rolls
                        .iter()
                        .any(|r| r.target == target.id && Some(r.total) == total)
                {
                    target.used = true;
                    changed = true;
                }
            }
            if finished(&s.requests[at]) {
                s.requests.remove(at);
            }
            (changed, ())
        });
    }

    /// Puts a fresh card up in place of a result. The new id refuses any
    /// late answer to the old one.
    fn again(
        &self,
        request: &str,
        target: &str,
        who: &Candidate,
        modifier: i32,
    ) -> Result<(), String> {
        self.change(|s| {
            let Some(target) = find(s, request, target) else {
                return (false, Err("That request is closed.".to_owned()));
            };
            target.id = uuid::Uuid::new_v4().to_string();
            if target.used {
                target.had = target.result.as_ref().map(|r| r.total);
            }
            target.person.clone_from(&who.person);
            target.person_name.clone_from(&who.person_name);
            target.name.clone_from(&who.name);
            target.modifier = modifier;
            target.ready = who.ready;
            target.gone = false;
            target.used = false;
            target.result = None;
            target.shown = None;
            target.answers = 0;
            target.seen.clear();
            (true, Ok(()))
        })
    }

    fn target(&self, request: &str, target: &str) -> Option<Target> {
        find(&mut unpoisoned(&self.state), request, target).cloned()
    }

    /// Takes the answer of the person with roster key `person`, whose right
    /// to give it the caller has checked.
    pub(super) fn answer(
        &self,
        person: &str,
        (request, target): (&str, &str),
        submission: String,
        reply: Reply,
        now: Instant,
        random: &mut dyn FnMut() -> u32,
    ) -> RollAck {
        let error = self
            .change(|s| {
                let taken = self.take(
                    s,
                    person,
                    (request, target),
                    &submission,
                    reply,
                    now,
                    random,
                );
                (taken == Ok(true), taken)
            })
            .err()
            .map(str::to_owned);
        RollAck { submission, error }
    }

    /// Whether anything changed: a submission sent again counts once.
    #[allow(clippy::too_many_arguments)]
    fn take(
        &self,
        s: &mut State,
        person: &str,
        (request, target): (&str, &str),
        submission: &str,
        reply: Reply,
        now: Instant,
        random: &mut dyn FnMut() -> u32,
    ) -> Result<bool, &'static str> {
        if !looks_like_uuid(submission) {
            return Err("That answer can't be read.");
        }
        let next = s.results + 1;
        let open = s.requests.iter_mut().find(|r| r.id == request);
        let open = open.ok_or(CLOSED)?;
        // Someone else's looks the same as one that is gone.
        let target = open
            .targets
            .iter_mut()
            .find(|t| t.id == target && t.person == person && !t.gone)
            .ok_or(CLOSED)?;
        if target.seen.iter().any(|id| id == submission) {
            return Ok(false);
        }
        if !self.rate.allow(person, now) {
            return Err("That was a lot of answers at once. Try again in a few seconds.");
        }
        if target.used {
            return Err("The GM has already used this roll.");
        }
        let dice = Dice::parse(&open.dice).ok_or(CLOSED)?;
        let before = target.result.as_ref();
        if before.is_some_and(|r| !r.typed) {
            return Err("This has been rolled already.");
        }
        let result = match reply {
            Reply::Typed { .. } if open.sees == Sees::Hidden => {
                return Err("The GM rolls this one out of sight. Choose Roll for me.");
            }
            // They have answered elsewhere since: the last word stands.
            Reply::Typed { after, .. } if after != target.answers => return Err(NEWER),
            Reply::Typed { total, .. } => typed(dice, total)?,
            Reply::Roll { .. } if before.is_some() => {
                return Err("You have typed a total. Change that instead.");
            }
            Reply::Roll { modifier, mode } => roll(dice, modifier, mode, random)?,
        };
        let shown = target.shown.take();
        target.shown =
            Some(shown.unwrap_or_else(|| (next, uuid::Uuid::new_v4().simple().to_string())));
        target.result = Some(result);
        target.answers += 1;
        if target.seen.len() >= MAX_SEEN {
            target.seen.remove(0);
        }
        target.seen.push(submission.to_owned());
        s.results = next;
        Ok(true)
    }

    /// Closes what `holds` says its player can no longer answer (`None`),
    /// and notes whether each app can.
    fn reconcile(&self, holds: impl Fn(&Target) -> Option<bool>) {
        self.change(|s| {
            let mut changed = false;
            for target in s.requests.iter_mut().flat_map(|r| &mut r.targets) {
                if target.gone || target.used {
                    continue;
                }
                match holds(target) {
                    None => {
                        target.gone = true;
                        changed = true;
                    }
                    Some(ready) if ready != target.ready => {
                        target.ready = ready;
                        changed = true;
                    }
                    Some(_) => {}
                }
            }
            (changed, ())
        });
    }

    fn has_open(&self) -> bool {
        unpoisoned(&self.state)
            .requests
            .iter()
            .flat_map(|r| &r.targets)
            .any(|t| !t.gone && !t.used)
    }

    /// Runs one GM command, from the hosting window or a joined GM.
    pub fn act(
        &self,
        state: &AppState,
        seats: &Players,
        roster: &RosterHub,
        action: RollAction,
    ) -> Result<(), String> {
        match action {
            RollAction::Close { request } => self.close(&request),
            RollAction::Use { request, rolls } => self.use_rolls(&request, &rolls),
            RollAction::Again { request, target } => {
                let old = self
                    .target(&request, &target)
                    .ok_or("That request is closed.")?;
                let mut who = candidates(state, seats, roster)?
                    .into_iter()
                    .find(|c| match &old.character {
                        Some(id) => c.character.as_ref() == Some(id),
                        None => c.person == old.person,
                    })
                    .ok_or_else(|| format!("Nobody at the table can roll for {}.", old.name))?;
                // Asked as themselves, they stay that, also when they play
                // somebody by now.
                if old.character.is_none() {
                    who.character = None;
                    who.page = None;
                    who.name.clone_from(&who.person_name);
                }
                // Initiative is for the character, whoever plays it. Any
                // other wording was written for the person who was asked.
                let open = self.requests().into_iter().find(|r| r.id == request);
                let open = open.ok_or("That request is closed.")?;
                if who.person != old.person && open.encounter.is_none() {
                    return Err(format!(
                        "{} Make a new request to ask them.",
                        plays_now(&who)
                    ));
                }
                let dice = Dice::parse(&open.dice).ok_or("That request is closed.")?;
                let modifier = starts_at(who.page.as_ref(), &open.label, dice, old.written);
                self.again(&request, &target, &who, modifier)?;
            }
            RollAction::Ask {
                encounter,
                label,
                dice,
                sees,
                needed,
                who,
            } => {
                let label = match &encounter {
                    Some(_) => INITIATIVE.to_owned(),
                    None => clean_label(label.as_deref().unwrap_or(""))
                        .ok_or("Say what to roll for, in up to 60 characters.")?,
                };
                let dice = match dice.as_deref().filter(|_| encounter.is_none()) {
                    None => "d20",
                    Some(text) => text,
                };
                let dice = Dice::parse(dice)
                    .filter(|d| i64::from(d.modifier).abs() <= MAX_MODIFIER)
                    .ok_or("Use 1 to 20 dice with 2 to 1,000 sides, such as 2d6+1.")?;
                if needed.is_some_and(|n| n.abs() > MAX_NEEDED) {
                    return Err("That private number is too large.".into());
                }
                let targets = targets(state, seats, roster, &label, dice, who)?;
                self.ask(Request {
                    id: uuid::Uuid::new_v4().to_string(),
                    sees: match &encounter {
                        Some(_) => Sees::Player,
                        None => sees.unwrap_or(Sees::Player),
                    },
                    encounter,
                    label,
                    dice: dice.name(),
                    needed,
                    targets,
                })?;
            }
        }
        Ok(())
    }
}

/// Whether nothing is left to do for an initiative request.
fn finished(request: &Request) -> bool {
    request.encounter.is_some() && request.targets.iter().all(|t| t.used)
}

/// What a card starts with: what the GM wrote with the dice, and what the
/// character's sheet adds as it is now.
fn starts_at(page: Option<&Page>, label: &str, dice: Dice, written: i32) -> i32 {
    let from_sheet = match page {
        Some(page) if dice.is_d20() => share::rolls::sheet_modifier(&page.extra, label),
        _ => 0,
    };
    (written + from_sheet).clamp(-(MAX_MODIFIER as i32), MAX_MODIFIER as i32)
}

fn plays_now(who: &Candidate) -> String {
    format!("{} plays {} now.", who.person_name, who.name)
}

fn find<'a>(s: &'a mut State, request: &str, target: &str) -> Option<&'a mut Target> {
    s.requests
        .iter_mut()
        .find(|r| r.id == request)?
        .targets
        .iter_mut()
        .find(|t| t.id == target)
}

/// One trimmed line. Everyone who shows it treats it as plain text.
fn clean_label(text: &str) -> Option<String> {
    crate::storage::safety::clean_text(text).filter(|t| t.chars().count() <= MAX_LABEL)
}

fn typed(dice: Dice, total: i64) -> Result<RollResult, &'static str> {
    let least = i64::from(dice.count) - MAX_MODIFIER;
    let most = i64::from(dice.count) * i64::from(dice.sides) + MAX_MODIFIER;
    if !(least..=most).contains(&total) {
        return Err("Those dice can't come to that total.");
    }
    Ok(RollResult {
        total: i32::try_from(total).map_err(|_| "Those dice can't come to that total.")?,
        typed: true,
        rolls: Vec::new(),
        kept: None,
        modifier: 0,
        mode: Mode::Normal,
    })
}

fn roll(
    dice: Dice,
    modifier: i64,
    mode: Mode,
    random: &mut dyn FnMut() -> u32,
) -> Result<RollResult, &'static str> {
    let modifier = i32::try_from(modifier)
        .ok()
        .filter(|m| i64::from(*m).abs() <= MAX_MODIFIER)
        .ok_or("Use a modifier between -999 and 999.")?;
    if mode != Mode::Normal && !dice.is_d20() {
        return Err("Only a single d20 has advantage.");
    }
    let count = if mode == Mode::Normal { dice.count } else { 2 };
    let rolls: Vec<u32> = (0..count)
        .map(|_| dice::die(dice.sides, &mut *random))
        .collect();
    let kept = match mode {
        Mode::Normal => None,
        Mode::Advantage => rolls.iter().max().copied(),
        Mode::Disadvantage => rolls.iter().min().copied(),
    };
    let counted = kept.unwrap_or_else(|| rolls.iter().sum());
    Ok(RollResult {
        // At most 20 dice of 1,000 sides.
        total: counted as i32 + modifier,
        typed: false,
        rolls,
        kept,
        modifier,
        mode,
    })
}

// ---- Who can be asked ------------------------------------------------------

/// Somebody with a seat that is not a GM's. A GM's phone app counts: it only
/// has the player view.
struct Person {
    key: String,
    name: String,
    player_id: Option<String>,
    /// One of their devices can answer: of those connected, if any are.
    ready: bool,
    connected: bool,
    /// When the last of those devices to leave did.
    closed: Option<Instant>,
}

impl Person {
    fn viewer(&self) -> Viewer<'_> {
        Viewer {
            name: &self.name,
            player_id: self.player_id.as_deref(),
        }
    }
}

fn people(state: &AppState, seats: &Players) -> Vec<Person> {
    let registry = players::load(state);
    let mut found: Vec<Person> = Vec::new();
    for seat in unpoisoned(seats).values() {
        let asked = match (&seat.player_id, &seat.device) {
            // An unpaired device keeps its seat until it next asks for
            // something, but it is no longer this person's.
            (Some(id), Some(device)) => players::find_by_id(&registry, id).is_some_and(|r| {
                (!r.gm || device.player_app)
                    && r.devices
                        .iter()
                        .any(|d| d.fingerprint == device.fingerprint)
            }),
            (Some(_), None) => false,
            (None, _) => !seat.gm,
        };
        if !asked {
            continue;
        }
        let key = seat.person_key();
        let connected = seat.presence.sockets > 0;
        let closed = seat.presence.last_closed;
        let Some(person) = found.iter_mut().find(|p| p.key == key) else {
            found.push(Person {
                key,
                name: seat.name.clone(),
                player_id: seat.player_id.clone(),
                ready: seat.rolls_v1,
                connected,
                closed,
            });
            continue;
        };
        person.closed = person.closed.max(closed);
        if person.connected == connected {
            person.ready |= seat.rolls_v1;
        } else if connected {
            person.ready = seat.rolls_v1;
            person.connected = true;
        }
    }
    found
}

/// Everyone who can be asked, characters first, each by name.
pub fn candidates(
    state: &AppState,
    seats: &Players,
    roster: &RosterHub,
) -> Result<Vec<Candidate>, String> {
    let listed = roster.current();
    // The roster counts every device, also a GM's laptop, which can't answer.
    // So those that can are held to its grace period here.
    let (now, grace) = (roster.now(), roster.grace());
    let here = |p: &Person| {
        p.connected
            || p.closed
                .is_some_and(|at| now.saturating_duration_since(at) < grace)
    };
    let people: Vec<Person> = people(state, seats)
        .into_iter()
        .filter(|p| here(p) && listed.iter().any(|e| e.key == p.key))
        .collect();
    let mut found = Vec::new();
    // While a page has a conflict copy, the table withholds it from players.
    // Read the folder again first: that is what notices the copy going.
    state.refresh_table().map_err(|e| e.to_string())?;
    let pages = state.table_entries().map_err(|e| e.to_string())?;
    for page in pages.into_iter().filter(|p| !p.duplicate) {
        let page = page.summary;
        let owner = people
            .iter()
            .find(|p| share::owns_character(&page.meta, &p.viewer()));
        if let Some(person) = owner {
            found.push(candidate(person, Some(page.meta)));
        }
    }
    let without: Vec<_> = people
        .iter()
        .filter(|p| !found.iter().any(|c: &Candidate| c.person == p.key))
        .map(|p| candidate(p, None))
        .collect();
    found.extend(without);
    found.sort_by_key(|c| (c.character.is_none(), c.name.to_lowercase()));
    Ok(found)
}

fn candidate(person: &Person, character: Option<ElementMeta>) -> Candidate {
    let person_name = share::roster::display_name(&person.name);
    let (character, name, page) = match character {
        Some(ElementMeta {
            id,
            name,
            path,
            extra,
            ..
        }) => (Some(id), name, Some(Page { path, extra })),
        None => (None, person_name.clone(), None),
    };
    Candidate {
        character,
        name,
        person: person.key.clone(),
        person_name,
        ready: person.ready,
        page,
    }
}

/// Checks everyone picked against who can be asked now.
fn targets(
    state: &AppState,
    seats: &Players,
    roster: &RosterHub,
    label: &str,
    dice: Dice,
    who: Vec<Asked>,
) -> Result<Vec<Target>, String> {
    if who.is_empty() || who.len() > MAX_ASKED {
        return Err("Pick who should roll.".into());
    }
    let can = candidates(state, seats, roster)?;
    let mut targets: Vec<Target> = Vec::with_capacity(who.len());
    for asked in who {
        let found = can.iter().find(|c| match &asked.character {
            Some(id) => c.character.as_ref() == Some(id),
            None => c.character.is_none() && Some(&c.person) == asked.person.as_ref(),
        });
        let who = found.ok_or(LEFT)?.clone();
        if asked.person.as_ref().is_some_and(|p| *p != who.person) {
            return Err(format!("{} Check the list and ask again.", plays_now(&who)));
        }
        let modifier = starts_at(who.page.as_ref(), label, dice, dice.modifier);
        targets.push(Target {
            id: uuid::Uuid::new_v4().to_string(),
            row: asked.row,
            had: asked.had,
            person: who.person,
            person_name: who.person_name,
            character: who.character,
            path: who.page.map(|p| p.path),
            name: who.name,
            modifier,
            written: dice.modifier,
            ready: who.ready,
            gone: false,
            used: false,
            result: None,
            shown: None,
            answers: 0,
            seen: Vec::new(),
        });
    }
    Ok(targets)
}

/// Whether `target` is still its person's to answer, and if so whether
/// their app can. Reads the character's page as it is now. A page that is
/// there but can't be read, such as one another program is still writing,
/// says nothing about whose it is, so the target keeps what it had.
fn holds(state: &AppState, people: &[Person], target: &Target) -> Option<bool> {
    let person = people.iter().find(|p| p.key == target.person)?;
    let Some(id) = target.character.as_deref() else {
        return Some(person.ready);
    };
    let theirs = match state.read_element(id) {
        Ok(e) => e.meta.id == id && share::can_edit_sheet(&e, &person.viewer()),
        // The index forgets a page it can't read, so ask for the file.
        Err(_) => target
            .path
            .as_deref()
            .is_some_and(|path| state.element_file_exists(path)),
    };
    theirs.then_some(person.ready)
}

/// Closes requests whose character changed hands or whose person is now
/// someone else. A device that is only asleep or out of reach keeps its
/// card. Cheap while nothing is being asked.
pub(super) fn reconcile(state: &AppState, seats: &Players, hub: &RollHub) {
    if !hub.has_open() {
        return;
    }
    let people = people(state, seats);
    // The pages are read before the hub is locked.
    let now: Vec<_> = hub
        .requests()
        .iter()
        .flat_map(|r| &r.targets)
        .filter(|t| !t.gone && !t.used)
        .map(|t| (t.id.clone(), holds(state, &people, t)))
        .collect();
    hub.reconcile(|target| {
        now.iter()
            .find(|(id, _)| *id == target.id)
            .map_or(Some(target.ready), |(_, held)| *held)
    });
}

/// The identity epoch under which this device may answer `target` right now.
/// Called before the seats are locked, and compared once they are.
pub(super) fn may_answer<R: tauri::Runtime>(
    s: &Served<R>,
    token: &str,
    request: &str,
    target: &str,
) -> Option<u64> {
    let who = authorize(s, token, false).ok().filter(|who| !who.gm)?;
    let target = s.rolls.target(request, target)?;
    let state = s.app.state::<AppState>();
    let theirs = target.person == who.roster_key
        && target.character.as_deref().is_none_or(|id| {
            state
                .read_element(id)
                .is_ok_and(|e| e.meta.id == id && share::can_edit_sheet(&e, &who.viewer()))
        });
    theirs.then_some(who.epoch)
}

pub(super) fn refused(submission: String) -> RollAck {
    RollAck {
        submission,
        error: Some(CLOSED.to_owned()),
    }
}

/// Tells the hosting window of each change until the table closes, and
/// notices characters changing hands while no player is connected.
pub(super) async fn run<R: tauri::Runtime>(
    app: AppHandle<R>,
    seats: Players,
    hub: std::sync::Arc<RollHub>,
    mut roster: watch::Receiver<Vec<share::RosterEntry>>,
    mut closing: watch::Receiver<bool>,
) {
    let mut changes = hub.subscribe();
    let mut campaign = app.state::<AppState>().changes();
    let mut told = Vec::new();
    loop {
        if *closing.borrow_and_update() {
            return;
        }
        campaign.borrow_and_update();
        roster.borrow_and_update();
        reconcile(&app.state::<AppState>(), &seats, &hub);
        changes.borrow_and_update();
        let now = hub.requests();
        if told != now {
            let _ = app.emit(ROLLS_EVENT, &now);
            told = now;
        }
        tokio::select! {
            result = changes.changed() => if result.is_err() { return },
            result = campaign.changed() => if result.is_err() { return },
            result = roster.changed() => if result.is_err() { return },
            result = closing.changed() => if result.is_err() { return },
        }
    }
}

// ---- The phone page's copy of the card -------------------------------------

pub(super) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new()
        .route("/table-rolls.js", get(script))
        .route("/table-rolls.css", get(style))
        .route("/rolls/{file}", get(module))
}

async fn script() -> Response {
    served(JS, include_str!("../../../../src/lib/table-rolls.js"), None)
}

async fn style() -> Response {
    served(
        CSS,
        include_str!("../../../../src/lib/table-rolls.css"),
        None,
    )
}

const MODULES: &[(&str, &str)] = &[
    (
        "control.js",
        include_str!("../../../../src/lib/rolls/control.js"),
    ),
    (
        "element.js",
        include_str!("../../../../src/lib/rolls/element.js"),
    ),
    (
        "wording.js",
        include_str!("../../../../src/lib/rolls/wording.js"),
    ),
];

async fn module(Path(file): Path<String>) -> Response {
    match MODULES.iter().find(|(name, _)| *name == file) {
        Some((_, body)) => served(JS, *body, None),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests;
