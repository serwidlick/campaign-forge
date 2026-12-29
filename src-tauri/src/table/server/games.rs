//! Minigames at the table: something for players to do while the GM gets
//! set up. Each game is a small turn-based or solo board kept in the host's
//! memory for the session; the host decides every move, so nobody can play
//! out of turn or move for someone else. Nothing is written to disk except
//! the GM's switches, which live in `campaign.json` under `tableGames`.
//!
//! - The GM turns minigames on and chooses which games are offered. Off,
//!   nothing is offered and every room closes.
//! - Anyone at the table opens a room for an offered game and sits in its
//!   first seat. Others join until the game is full; a full game starts by
//!   itself, a game that can take more starts when its opener presses
//!   Start with enough people seated. A one-player game starts at once.
//! - Everyone at the table sees every room and may watch it. A room's
//!   view is the same for players and watchers unless the game keeps
//!   something from the other side (a fleet in Battleships, a cup of dice
//!   in Liar's Dice): then each
//!   seat is sent its own view and everyone else what a watcher may see.
//! - A person sits in one unfinished room at a time, so a game is something
//!   picked up and put down, not a backlog. Leaving a game in progress ends
//!   it ("Mira left"); leaving the roster does the same to every game they
//!   were in.
//! - Rooms go when their people are done with them: a finished game is
//!   cleared a couple of minutes after its last move, a room nobody joined
//!   after ten, and an abandoned game in progress after half an hour.
//!
//! Locking follows the message hub: a socket command takes the seats lock
//! (identity), then this hub's lock, and releases both. The roster task
//! replaces the present set on its own, after its seats snapshot.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::watch;

use super::super::share::RosterEntry;
use crate::storage::Extra;

mod battleships;
mod boxes;
mod connect;
mod liars;
mod mines;
mod noughts;
mod pairs;
mod pig;
mod reversi;

/// Rooms open at once, whatever the table size: enough for a table of six
/// to all be busy, small enough that every frame carrying them stays small.
pub const MAX_ROOMS: usize = 12;
/// How long a room is kept after its last change, by phase.
const WAITING_FOR: Duration = Duration::from_secs(10 * 60);
const PLAYING_FOR: Duration = Duration::from_secs(30 * 60);
const OVER_FOR: Duration = Duration::from_secs(120);
/// Moves one person may make in any window of this length. Rolling dice
/// as fast as a thumb can tap stays well under it.
const MOVE_BURST: usize = 20;
const MOVE_WINDOW: Duration = Duration::from_secs(2);

/// The key `campaign.json` keeps the GM's switches under.
pub const RULES_KEY: &str = "tableGames";

/// A game on offer: what the lobby shows for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    pub id: Cow<'static, str>,
    pub name: Cow<'static, str>,
    pub blurb: Cow<'static, str>,
    /// Players it takes: `min..=max`. One and one is a solo game.
    pub min: usize,
    pub max: usize,
}

/// Every game the host knows, in the order the lobby lists them. The
/// client has a renderer for each id (`src/lib/games/`).
pub const CATALOGUE: &[GameInfo] = &[
    GameInfo {
        id: Cow::Borrowed("noughts"),
        name: Cow::Borrowed("Noughts & Crosses"),
        blurb: Cow::Borrowed("Three in a row wins. Over in a minute."),
        min: 2,
        max: 2,
    },
    GameInfo {
        id: Cow::Borrowed("connect"),
        name: Cow::Borrowed("Connect Four"),
        blurb: Cow::Borrowed("Drop discs; four in a line wins."),
        min: 2,
        max: 2,
    },
    GameInfo {
        id: Cow::Borrowed("reversi"),
        name: Cow::Borrowed("Reversi"),
        blurb: Cow::Borrowed("Flank a line of their discs to flip it. Most discs at the end wins."),
        min: 2,
        max: 2,
    },
    GameInfo {
        id: Cow::Borrowed("battleships"),
        name: Cow::Borrowed("Battleships"),
        blurb: Cow::Borrowed("Hunt the fleet you cannot see. Sink all four ships to win."),
        min: 2,
        max: 2,
    },
    GameInfo {
        id: Cow::Borrowed("boxes"),
        name: Cow::Borrowed("Dots & Boxes"),
        blurb: Cow::Borrowed("Draw a side; close a box to claim it and draw again."),
        min: 2,
        max: 4,
    },
    GameInfo {
        id: Cow::Borrowed("pairs"),
        name: Cow::Borrowed("Pairs"),
        blurb: Cow::Borrowed(
            "Turn two cards; a matching pair is yours and you go again. Most pairs wins.",
        ),
        min: 2,
        max: 4,
    },
    GameInfo {
        id: Cow::Borrowed("pig"),
        name: Cow::Borrowed("Pig"),
        blurb: Cow::Borrowed(
            "Roll a die as often as you dare and bank before a 1 takes it all. First to 50.",
        ),
        min: 2,
        max: 6,
    },
    GameInfo {
        id: Cow::Borrowed("liars"),
        name: Cow::Borrowed("Liar's Dice"),
        blurb: Cow::Borrowed(
            "Bid on the dice under every cup, or call the last bid a lie. Last one with a die wins.",
        ),
        min: 2,
        max: 6,
    },
    GameInfo {
        id: Cow::Borrowed("mines"),
        name: Cow::Borrowed("Minesweeper"),
        blurb: Cow::Borrowed("Clear the field without stepping on one of the ten mines."),
        min: 1,
        max: 1,
    },
];

pub fn info(id: &str) -> Option<&'static GameInfo> {
    CATALOGUE.iter().find(|g| g.id == id)
}

fn all_game_ids() -> Vec<String> {
    CATALOGUE.iter().map(|g| g.id.to_string()).collect()
}

/// The GM's switches: whether minigames are on at all, and which games are
/// offered while they are. New games are offered by default: a campaign
/// saved before a game existed does not have to opt into it (`from_meta`
/// tells such a game from one the GM switched off).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRules {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "all_game_ids")]
    pub games: Vec<String>,
}

impl Default for GameRules {
    fn default() -> Self {
        Self {
            enabled: false,
            games: all_game_ids(),
        }
    }
}

/// What `campaign.json` holds: the switches, and every game the app knew
/// when they were saved. A game that is not among those did not exist yet,
/// so the GM never switched it off and it is offered.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedRules {
    #[serde(default)]
    enabled: bool,
    games: Option<Vec<String>>,
    known: Option<Vec<String>>,
}

/// The games there were before saves listed what they knew: a save
/// without `known` knew these.
const FIRST_GAMES: [&str; 6] = ["noughts", "connect", "reversi", "boxes", "pig", "mines"];

impl GameRules {
    /// The switches saved with the campaign, or the defaults. Games added
    /// to the app since the save are offered.
    pub fn from_meta(extra: &Extra) -> Self {
        let Some(saved) = extra
            .get(RULES_KEY)
            .and_then(|v| serde_json::from_value::<SavedRules>(v.clone()).ok())
        else {
            return Self::default();
        };
        let Some(mut games) = saved.games else {
            return Self {
                enabled: saved.enabled,
                games: all_game_ids(),
            };
        };
        let known = saved
            .known
            .unwrap_or_else(|| FIRST_GAMES.iter().map(|id| (*id).to_owned()).collect());
        games.extend(
            CATALOGUE
                .iter()
                .filter(|g| !known.iter().any(|k| *k == g.id))
                .map(|g| g.id.to_string()),
        );
        Self {
            enabled: saved.enabled,
            games,
        }
        .cleaned()
    }

    /// What is written to `campaign.json`: the switches and the games known
    /// now, so one added later is told apart from one switched off.
    pub fn saved(&self) -> Value {
        serde_json::json!({
            "enabled": self.enabled,
            "games": self.games,
            "known": all_game_ids(),
        })
    }

    /// Only known games are kept, each once, in the catalogue's order.
    pub fn cleaned(mut self) -> Self {
        let wanted: HashSet<&str> = self.games.iter().map(String::as_str).collect();
        self.games = CATALOGUE
            .iter()
            .filter(|g| wanted.contains(&*g.id))
            .map(|g| g.id.to_string())
            .collect();
        self
    }

    pub fn offers(&self, id: &str) -> bool {
        self.enabled && self.games.iter().any(|g| g == id)
    }
}

/// A source of randomness for the games that need one. Dice and mines come
/// from the host, never the device, so a roll is a roll.
pub trait Random {
    /// A number in `0..n`.
    fn below(&mut self, n: u64) -> u64;
}

/// Fresh UUID bytes: not cryptography, but no device can predict them.
pub struct Entropy;

impl Random for Entropy {
    fn below(&mut self, n: u64) -> u64 {
        let bytes = uuid::Uuid::new_v4();
        let word = u64::from_le_bytes(bytes.as_bytes()[..8].try_into().expect("8 bytes"));
        word % n.max(1)
    }
}

/// How a game ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Outcome {
    /// Seat `seat` won.
    Win {
        seat: usize,
    },
    Draw,
    /// A solo game lost (a mine, say).
    Lost,
    /// Someone seated left before the end (their person key).
    Abandoned {
        by: String,
    },
}

/// One game's rules. The hub owns seating, turns' bookkeeping and the
/// outcome's effect on the room; a game only says whose move it is, what a
/// move does, how it looks and when it is over.
pub trait Game: Send {
    /// Whose move, by seat; `None` once over.
    fn turn(&self) -> Option<usize>;
    /// Applies `action` for `seat`, whose turn it is. An error is the
    /// reason the move is refused, shown to that player.
    fn apply(
        &mut self,
        seat: usize,
        action: &Value,
        random: &mut dyn Random,
    ) -> Result<(), &'static str>;
    fn outcome(&self) -> Option<Outcome>;
    /// The board as everyone sees it.
    fn view(&self) -> Value;
    /// The board as `seat` sees it (`None`: a watcher, or the GM). Only a
    /// game with something to hide from the other side says otherwise.
    fn view_for(&self, _seat: Option<usize>) -> Value {
        self.view()
    }
    /// The seats the game waits for while nobody has the turn (those not
    /// yet ready in Battleships), so they can be called back to it.
    fn awaits(&self) -> Vec<usize> {
        Vec::new()
    }
    /// Whether `seat` is out of a game that goes on without it (no dice
    /// left in Liar's Dice). Such a seat is free to leave and to play
    /// something else; the game is not abandoned when it goes.
    fn out(&self, _seat: usize) -> bool {
        false
    }
}

/// A fresh board of game `id` for `players` seats, when `id` is known.
fn make(id: &str, players: usize, random: &mut dyn Random) -> Option<Box<dyn Game>> {
    Some(match id {
        "noughts" => Box::new(noughts::Noughts::new()),
        "connect" => Box::new(connect::Connect::new()),
        "reversi" => Box::new(reversi::Reversi::new()),
        "battleships" => Box::new(battleships::Battleships::new(random)),
        "boxes" => Box::new(boxes::Boxes::new(players)),
        "pairs" => Box::new(pairs::Pairs::new(players, random)),
        "pig" => Box::new(pig::Pig::new(players)),
        "liars" => Box::new(liars::Liars::new(players, random)),
        "mines" => Box::new(mines::Mines::new(random)),
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Waiting,
    Playing,
    Over,
}

struct Room {
    id: String,
    game: &'static GameInfo,
    /// Who opened it: starts it, and may close it while waiting.
    creator: String,
    /// Person keys, in seat order.
    seats: Vec<String>,
    phase: Phase,
    board: Option<Box<dyn Game>>,
    outcome: Option<Outcome>,
    updated: Instant,
    updated_at: u64,
    /// Grows on every change, so a client can tell a new state from one it
    /// has drawn.
    seq: u64,
}

impl Room {
    fn active(&self) -> bool {
        self.phase != Phase::Over
    }

    fn seat_of(&self, person: &str) -> Option<usize> {
        self.seats.iter().position(|s| s == person)
    }

    /// Seats the game under way goes on without.
    fn out(&self) -> Vec<usize> {
        match (&self.board, self.phase) {
            (Some(board), Phase::Playing) => (0..self.seats.len())
                .filter(|&seat| board.out(seat))
                .collect(),
            _ => Vec::new(),
        }
    }

    /// Whether `person` holds a seat here that still counts: the room is
    /// not over and their seat is not out of the game.
    fn holds(&self, person: &str) -> bool {
        self.active()
            && self
                .seat_of(person)
                .is_some_and(|seat| !self.out().contains(&seat))
    }

    fn touch(&mut self, now: Instant, at: u64) {
        self.updated = now;
        self.updated_at = at;
        self.seq += 1;
    }

    fn start(&mut self, random: &mut dyn Random) {
        self.board = make(&self.game.id, self.seats.len(), random);
        self.phase = Phase::Playing;
    }

    fn end(&mut self, outcome: Outcome) {
        self.outcome = Some(outcome);
        self.phase = Phase::Over;
    }

    /// When this room is cleared if nothing else happens to it.
    fn expires(&self) -> Instant {
        self.updated
            + match self.phase {
                Phase::Waiting => WAITING_FOR,
                Phase::Playing => PLAYING_FOR,
                Phase::Over => OVER_FOR,
            }
    }

    /// The room as `viewer` (a person key) sees it; `None` is a watcher.
    fn view(&self, watching: usize, viewer: Option<&str>) -> RoomView {
        let seat = viewer.and_then(|person| self.seat_of(person));
        RoomView {
            id: self.id.clone(),
            game: self.game.id.to_string(),
            creator: self.creator.clone(),
            seats: self.seats.clone(),
            phase: self.phase,
            turn: self.board.as_ref().and_then(|b| b.turn()),
            outcome: self.outcome.clone(),
            awaits: match (&self.board, self.phase) {
                (Some(board), Phase::Playing) if board.turn().is_none() => board.awaits(),
                _ => Vec::new(),
            },
            out: self.out(),
            state: self.board.as_ref().map(|b| b.view_for(seat)),
            watching,
            seq: self.seq,
            updated_at: self.updated_at,
        }
    }
}

/// A room as every device sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomView {
    pub id: String,
    pub game: String,
    pub creator: String,
    pub seats: Vec<String>,
    pub phase: Phase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<Outcome>,
    /// Seats a game under way waits for while nobody has the turn.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub awaits: Vec<usize>,
    /// Seats out of a game still under way: free to go and play elsewhere.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub out: Vec<usize>,
    /// The board, once started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
    /// Sockets looking at this room right now.
    #[serde(default)]
    pub watching: usize,
    pub seq: u64,
    /// Unix ms, host clock.
    pub updated_at: u64,
}

/// What every frame about games carries: the whole picture, since it is
/// small (a dozen rooms at most).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamesFrame {
    pub rules: GameRules,
    /// The host's own list. The app hands it on to its page as it came, since
    /// the host may be another version with other games.
    #[serde(default)]
    pub catalogue: Cow<'static, [GameInfo]>,
    pub rooms: Vec<RoomView>,
}

impl Default for GamesFrame {
    fn default() -> Self {
        Self {
            rules: GameRules::default(),
            catalogue: Cow::Borrowed(CATALOGUE),
            rooms: Vec::new(),
        }
    }
}

/// The answer to one game command, on the socket that sent it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameAck {
    pub client_id: String,
    /// The room the command made or acted on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Why a command was refused, in words the player sees.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    IdentityChanged,
    NotAtTable,
    NotOffered,
    NoSuchRoom,
    TooManyRooms,
    AlreadyPlaying,
    Full,
    Started,
    NotStarted,
    Over,
    NotSeated,
    NotYourTurn,
    NotEnoughPlayers,
    NotAllowed,
    TooFast,
    Invalid(&'static str),
}

impl Refusal {
    pub fn message(self) -> String {
        match self {
            Refusal::IdentityChanged => "identity changed".into(),
            Refusal::NotAtTable => "you are not at the table".into(),
            Refusal::NotOffered => "the GM is not offering that game".into(),
            Refusal::NoSuchRoom => "that game is gone".into(),
            Refusal::TooManyRooms => "too many games are open; finish or close one first".into(),
            Refusal::AlreadyPlaying => "you are already in a game; leave it first".into(),
            Refusal::Full => "that game is full".into(),
            Refusal::Started => "that game has already started".into(),
            Refusal::NotStarted => "that game has not started".into(),
            Refusal::Over => "that game is over".into(),
            Refusal::NotSeated => "you are not in that game".into(),
            Refusal::NotYourTurn => "not your turn".into(),
            Refusal::NotEnoughPlayers => "not enough players yet".into(),
            Refusal::NotAllowed => "only the person who opened the game can do that".into(),
            Refusal::TooFast => "too fast".into(),
            Refusal::Invalid(why) => (*why).into(),
        }
    }

    pub fn ack(self, client_id: &str, room: Option<&str>) -> GameAck {
        GameAck {
            client_id: client_id.to_owned(),
            room: room.map(str::to_owned),
            error: Some(self.message()),
        }
    }
}

struct Hub {
    revision: u64,
    rules: GameRules,
    /// Everyone on the roster as last published.
    present: HashSet<String>,
    rooms: Vec<Room>,
    /// Which room each live socket is looking at.
    watching: HashMap<u64, String>,
    moves: HashMap<String, VecDeque<Instant>>,
}

pub struct GamesHub {
    inner: Mutex<Hub>,
    /// Bumped on every change; sockets watch it and send the new picture.
    revision: watch::Sender<u64>,
}

impl Default for GamesHub {
    fn default() -> Self {
        Self::new(GameRules::default())
    }
}

impl GamesHub {
    pub fn new(rules: GameRules) -> Self {
        Self {
            // Starts at one: a socket that has seen nothing (revision 0)
            // is always sent the first picture.
            inner: Mutex::new(Hub {
                revision: 1,
                rules: rules.cleaned(),
                present: HashSet::new(),
                rooms: Vec::new(),
                watching: HashMap::new(),
                moves: HashMap::new(),
            }),
            revision: watch::channel(0).0,
        }
    }

    fn hub(&self) -> std::sync::MutexGuard<'_, Hub> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn commit(&self, mut hub: std::sync::MutexGuard<'_, Hub>) {
        hub.revision += 1;
        let revision = hub.revision;
        drop(hub);
        self.revision.send_replace(revision);
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.revision.subscribe()
    }

    /// The GM's switches change: rooms of games no longer offered close.
    pub fn set_rules(&self, rules: GameRules) -> GameRules {
        let rules = rules.cleaned();
        let mut hub = self.hub();
        if hub.rules == rules {
            return rules;
        }
        hub.rules = rules.clone();
        let offered = hub.rules.clone();
        hub.rooms.retain(|r| offered.offers(&r.game.id));
        hub.prune_watching();
        self.commit(hub);
        rules
    }

    /// The roster just built: anyone no longer on it leaves every game.
    pub fn set_present(&self, roster: &[RosterEntry], now: Instant, at: u64) {
        let mut hub = self.hub();
        let present: HashSet<String> = roster.iter().map(|e| e.key.clone()).collect();
        if present == hub.present {
            return;
        }
        let gone: Vec<String> = hub.present.difference(&present).cloned().collect();
        hub.present = present;
        let mut changed = false;
        for person in gone {
            changed |= hub.vacate(&person, now, at);
        }
        hub.prune_watching();
        if changed {
            self.commit(hub);
        }
    }

    /// Opens a room for `game` with `person` in its first seat; a solo game
    /// starts at once.
    pub fn create(
        &self,
        person: &str,
        game: &str,
        now: Instant,
        at: u64,
    ) -> Result<String, Refusal> {
        let mut hub = self.hub();
        if !hub.present.contains(person) {
            return Err(Refusal::NotAtTable);
        }
        if !hub.rules.offers(game) {
            return Err(Refusal::NotOffered);
        }
        let info = info(game).ok_or(Refusal::NotOffered)?;
        if hub.active_room(person).is_some() {
            return Err(Refusal::AlreadyPlaying);
        }
        if hub.rooms.len() >= MAX_ROOMS {
            return Err(Refusal::TooManyRooms);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let mut room = Room {
            id: id.clone(),
            game: info,
            creator: person.to_owned(),
            seats: vec![person.to_owned()],
            phase: Phase::Waiting,
            board: None,
            outcome: None,
            updated: now,
            updated_at: at,
            seq: 0,
        };
        if info.max == 1 {
            room.start(&mut Entropy);
        }
        hub.rooms.push(room);
        self.commit(hub);
        Ok(id)
    }

    /// Takes the next seat in a waiting room; the game starts when full.
    pub fn join(&self, person: &str, room: &str, now: Instant, at: u64) -> Result<(), Refusal> {
        let mut hub = self.hub();
        if !hub.present.contains(person) {
            return Err(Refusal::NotAtTable);
        }
        let seated_elsewhere = hub.active_room(person).is_some_and(|r| r.id != room);
        let r = hub.room_mut(room)?;
        if r.seat_of(person).is_some() {
            return Ok(());
        }
        match r.phase {
            Phase::Waiting => {}
            Phase::Playing => return Err(Refusal::Started),
            Phase::Over => return Err(Refusal::Over),
        }
        if seated_elsewhere {
            return Err(Refusal::AlreadyPlaying);
        }
        if r.seats.len() >= r.game.max {
            return Err(Refusal::Full);
        }
        r.seats.push(person.to_owned());
        if r.seats.len() == r.game.max {
            r.start(&mut Entropy);
        }
        r.touch(now, at);
        self.commit(hub);
        Ok(())
    }

    /// The opener starts a waiting game with enough people seated.
    pub fn start(&self, person: &str, room: &str, now: Instant, at: u64) -> Result<(), Refusal> {
        let mut hub = self.hub();
        let r = hub.room_mut(room)?;
        if r.phase != Phase::Waiting {
            return Err(Refusal::Started);
        }
        if r.creator != person {
            return Err(Refusal::NotAllowed);
        }
        if r.seats.len() < r.game.min {
            return Err(Refusal::NotEnoughPlayers);
        }
        r.start(&mut Entropy);
        r.touch(now, at);
        self.commit(hub);
        Ok(())
    }

    /// Gives up a seat. Waiting: the seat is freed (the last one out closes
    /// the room). Playing: the game ends, abandoned by them. Over: the room
    /// is cleared for everyone.
    pub fn leave(&self, person: &str, room: &str, now: Instant, at: u64) -> Result<(), Refusal> {
        let mut hub = self.hub();
        let r = hub.room_mut(room)?;
        if r.seat_of(person).is_none() {
            return Err(Refusal::NotSeated);
        }
        // Out of a game that goes on: there is nothing left to give up.
        if r.active() && !r.holds(person) {
            return Ok(());
        }
        hub.vacate_room(room, person, now, at);
        hub.prune_watching();
        self.commit(hub);
        Ok(())
    }

    /// Closes a room: the GM (`None`) at any time, or anyone seated once it
    /// is over. While it waits, a seated person's close is a leave: the
    /// room passes to whoever has been in it longest and closes only when
    /// nobody is left. A game under way is given up, not closed.
    pub fn close(
        &self,
        person: Option<&str>,
        room: &str,
        now: Instant,
        at: u64,
    ) -> Result<(), Refusal> {
        let mut hub = self.hub();
        let r = hub.room_mut(room)?;
        if let Some(person) = person {
            if r.seat_of(person).is_none() {
                return Err(Refusal::NotSeated);
            }
            match r.phase {
                Phase::Waiting => {
                    hub.vacate_room(room, person, now, at);
                    hub.prune_watching();
                    self.commit(hub);
                    return Ok(());
                }
                Phase::Playing => return Err(Refusal::Started),
                Phase::Over => {}
            }
        }
        hub.rooms.retain(|r| r.id != room);
        hub.prune_watching();
        self.commit(hub);
        Ok(())
    }

    /// Whether `person` may ask someone to `room`: they sit in it, it is
    /// still waiting, and a seat is free. The game, for the invitation's
    /// words.
    pub fn invite(&self, person: &str, room: &str) -> Result<&'static GameInfo, Refusal> {
        let mut hub = self.hub();
        let r = hub.room_mut(room)?;
        if r.seat_of(person).is_none() {
            return Err(Refusal::NotSeated);
        }
        match r.phase {
            Phase::Waiting => {}
            Phase::Playing => return Err(Refusal::Started),
            Phase::Over => return Err(Refusal::Over),
        }
        if r.seats.len() >= r.game.max {
            return Err(Refusal::Full);
        }
        Ok(r.game)
    }

    /// One move by `person` in `room`, under the game's rules.
    pub fn play(
        &self,
        person: &str,
        room: &str,
        action: &Value,
        now: Instant,
        at: u64,
    ) -> Result<(), Refusal> {
        self.play_with(person, room, action, now, at, &mut Entropy)
    }

    pub fn play_with(
        &self,
        person: &str,
        room: &str,
        action: &Value,
        now: Instant,
        at: u64,
        random: &mut dyn Random,
    ) -> Result<(), Refusal> {
        let mut hub = self.hub();
        {
            let moves = hub.moves.entry(person.to_owned()).or_default();
            moves.retain(|t| now.saturating_duration_since(*t) < MOVE_WINDOW);
            if moves.len() >= MOVE_BURST {
                return Err(Refusal::TooFast);
            }
            moves.push_back(now);
        }
        let r = hub.room_mut(room)?;
        let seat = r.seat_of(person).ok_or(Refusal::NotSeated)?;
        match r.phase {
            Phase::Playing => {}
            Phase::Waiting => return Err(Refusal::NotStarted),
            Phase::Over => return Err(Refusal::Over),
        }
        let board = r.board.as_mut().ok_or(Refusal::NotStarted)?;
        if board.turn().is_some_and(|t| t != seat) {
            return Err(Refusal::NotYourTurn);
        }
        board
            .apply(seat, action, random)
            .map_err(Refusal::Invalid)?;
        if let Some(outcome) = board.outcome() {
            r.end(outcome);
        }
        r.touch(now, at);
        self.commit(hub);
        Ok(())
    }

    /// What `socket` is looking at (`None`: the lobby, or nothing).
    pub fn watch(&self, socket: u64, room: Option<&str>) {
        let mut hub = self.hub();
        let before = hub.watching.get(&socket).cloned();
        match room.filter(|id| hub.rooms.iter().any(|r| r.id == *id)) {
            Some(id) => hub.watching.insert(socket, id.to_owned()),
            None => hub.watching.remove(&socket),
        };
        if hub.watching.get(&socket) != before.as_ref() {
            self.commit(hub);
        }
    }

    pub fn drop_socket(&self, socket: u64) {
        self.watch(socket, None);
    }

    /// Clears rooms past their time; returns when the next one is due.
    pub fn expire(&self, now: Instant) -> Option<Instant> {
        let mut hub = self.hub();
        let before = hub.rooms.len();
        hub.rooms.retain(|r| r.expires() > now);
        let changed = hub.rooms.len() != before;
        if changed {
            hub.prune_watching();
        }
        hub.moves.retain(|_, m| {
            m.retain(|t| now.saturating_duration_since(*t) < MOVE_WINDOW);
            !m.is_empty()
        });
        let next = hub.rooms.iter().map(Room::expires).min();
        if changed {
            self.commit(hub);
        }
        next
    }

    /// The whole picture as it is now, as a watcher sees it.
    pub fn frame(&self) -> GamesFrame {
        let hub = self.hub();
        hub.frame(None)
    }

    /// The picture as `person` sees it, when it has changed since revision
    /// `seen` (which is brought up to date).
    pub fn frame_since(&self, person: &str, seen: &mut u64) -> Option<GamesFrame> {
        let hub = self.hub();
        if hub.revision == *seen {
            return None;
        }
        *seen = hub.revision;
        Some(hub.frame(Some(person)))
    }
}

impl Hub {
    fn frame(&self, viewer: Option<&str>) -> GamesFrame {
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for id in self.watching.values() {
            *counts.entry(id.as_str()).or_default() += 1;
        }
        GamesFrame {
            rules: self.rules.clone(),
            catalogue: Cow::Borrowed(CATALOGUE),
            rooms: self
                .rooms
                .iter()
                .map(|r| r.view(counts.get(r.id.as_str()).copied().unwrap_or(0), viewer))
                .collect(),
        }
    }

    fn room_mut(&mut self, id: &str) -> Result<&mut Room, Refusal> {
        self.rooms
            .iter_mut()
            .find(|r| r.id == id)
            .ok_or(Refusal::NoSuchRoom)
    }

    fn active_room(&self, person: &str) -> Option<&Room> {
        self.rooms.iter().find(|r| r.holds(person))
    }

    /// Takes `person` out of every room they are in. True when anything changed.
    fn vacate(&mut self, person: &str, now: Instant, at: u64) -> bool {
        let rooms: Vec<String> = self
            .rooms
            .iter()
            .filter(|r| r.holds(person))
            .map(|r| r.id.clone())
            .collect();
        for id in &rooms {
            self.vacate_room(id, person, now, at);
        }
        !rooms.is_empty()
    }

    /// `person` stands up from `room`. The opener leaving hands the room to
    /// whoever has been seated longest (seats are in order of arrival);
    /// the last one out of a waiting room closes it.
    fn vacate_room(&mut self, room: &str, person: &str, now: Instant, at: u64) {
        let Some(index) = self.rooms.iter().position(|r| r.id == room) else {
            return;
        };
        let r = &mut self.rooms[index];
        if r.creator == person
            && let Some(next) = r.seats.iter().find(|s| *s != person)
        {
            r.creator = next.clone();
        }
        match r.phase {
            Phase::Waiting => {
                r.seats.retain(|s| s != person);
                if r.seats.is_empty() {
                    self.rooms.remove(index);
                    return;
                }
                r.touch(now, at);
            }
            Phase::Playing => {
                r.end(Outcome::Abandoned {
                    by: person.to_owned(),
                });
                r.touch(now, at);
            }
            Phase::Over => {
                self.rooms.remove(index);
            }
        }
    }

    /// Sockets looking at a room that is gone look at nothing.
    fn prune_watching(&mut self) {
        let live: HashSet<&str> = self.rooms.iter().map(|r| r.id.as_str()).collect();
        let live: HashSet<String> = live.into_iter().map(str::to_owned).collect();
        self.watching.retain(|_, id| live.contains(id));
    }
}

/// Clears rooms on time until the table closes.
pub async fn run(hub: Arc<GamesHub>, mut closing: watch::Receiver<bool>) {
    let mut revision = hub.subscribe();
    loop {
        if *closing.borrow_and_update() {
            break;
        }
        let next = hub.expire(Instant::now());
        let expiry = async {
            match next {
                Some(at) => tokio::time::sleep_until(at.into()).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            result = revision.changed() => if result.is_err() { break },
            result = closing.changed() => if result.is_err() { break },
            () = expiry => {}
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::TableChange;
    use super::*;
    use crate::table::share::roster::{RosterRole, RosterState};
    use serde_json::json;

    /// Hands out the numbers it was given, then zeros.
    pub(crate) struct Fixed(pub VecDeque<u64>);

    impl Random for Fixed {
        fn below(&mut self, n: u64) -> u64 {
            self.0.pop_front().unwrap_or(0) % n.max(1)
        }
    }

    fn entry(key: &str) -> RosterEntry {
        RosterEntry {
            key: key.into(),
            name: key.into(),
            role: RosterRole::Player,
            state: RosterState::Active,
            away_since: None,
        }
    }

    fn table(enabled: bool) -> GamesHub {
        let hub = GamesHub::new(GameRules {
            enabled,
            games: all_game_ids(),
        });
        hub.set_present(
            &[
                entry("host"),
                entry("player:a"),
                entry("player:b"),
                entry("guest:c"),
            ],
            Instant::now(),
            1,
        );
        hub
    }

    fn now() -> Instant {
        Instant::now()
    }

    #[test]
    fn rules_default_off_with_every_game_and_read_from_the_campaign() {
        let rules = GameRules::default();
        assert!(!rules.enabled);
        assert_eq!(rules.games.len(), CATALOGUE.len());
        let mut extra = Extra::new();
        extra.insert(
            RULES_KEY.into(),
            json!({ "enabled": true, "games": ["pig", "nope", "pig"] }),
        );
        let rules = GameRules::from_meta(&extra).cleaned();
        assert!(rules.enabled);
        // Pig was ticked; the games added since that save are offered too.
        assert_eq!(rules.games, ["battleships", "pairs", "pig", "liars"]);
        assert!(rules.offers("pig"));
        assert!(!rules.offers("noughts"));
        // A campaign saved before a game existed offers it.
        extra.insert(RULES_KEY.into(), json!({ "enabled": true }));
        assert_eq!(GameRules::from_meta(&extra).games.len(), CATALOGUE.len());
    }

    #[test]
    fn a_game_added_since_the_save_is_offered_and_one_switched_off_stays_off() {
        let load = |saved: Value| {
            let mut extra = Extra::new();
            extra.insert(RULES_KEY.into(), saved);
            GameRules::from_meta(&extra)
        };
        // Saved by a version with the first six games and no `known`: the
        // ones it left ticked stay, Pig stays off, the newer games are on.
        let old = load(json!({
            "enabled": true,
            "games": ["noughts", "connect", "reversi", "boxes", "mines"],
        }));
        assert!(!old.offers("pig"));
        for id in ["noughts", "mines", "battleships", "pairs", "liars"] {
            assert!(old.offers(id), "{id}");
        }
        // What is saved now says what was known, so switching a newer game
        // off holds, and a game not known then would still be offered.
        let rules = GameRules {
            enabled: true,
            games: vec!["noughts".into(), "pairs".into()],
        };
        let saved = rules.saved();
        assert_eq!(saved["known"].as_array().unwrap().len(), CATALOGUE.len());
        assert_eq!(load(saved.clone()), rules);
        let mut before_pairs = saved;
        before_pairs["known"] = json!(["noughts", "battleships"]);
        before_pairs["games"] = json!(["noughts"]);
        let loaded = load(before_pairs);
        assert!(loaded.offers("pairs") && loaded.offers("mines"));
        assert!(!loaded.offers("battleships"));
    }

    #[test]
    fn a_seat_out_of_a_game_that_goes_on_is_free_to_leave_and_play_elsewhere() {
        let hub = table(true);
        let room = hub.create("player:a", "liars", now(), 1).unwrap();
        hub.join("player:b", &room, now(), 2).unwrap();
        hub.join("guest:c", &room, now(), 3).unwrap();
        hub.start("player:a", &room, now(), 4).unwrap();
        // The first cups are rolled for real; every roll after a call is a
        // 1. From then on a bid of one 1 is true (the caller pays) and a bid
        // of one 6 is a lie (the bidder pays). Seat 0 lies on its own turn
        // and calls a true bid on the others, so it runs out of dice.
        let mut ones = Fixed(Default::default());
        let mut act = |action: Value, at: u64| {
            let view = hub.frame().rooms[0].clone();
            let seat = view.turn.expect("under way");
            hub.play_with(&view.seats[seat], &room, &action, now(), at, &mut ones)
                .unwrap();
            seat
        };
        act(json!({"act": "bid", "count": 1, "face": 1}), 5);
        act(json!({"act": "call"}), 5);
        let mut at = 10;
        while hub.frame().rooms[0].out.is_empty() {
            let face = if hub.frame().rooms[0].turn == Some(0) {
                6
            } else {
                1
            };
            act(json!({"act": "bid", "count": 1, "face": face}), at);
            act(json!({"act": "call"}), at);
            at += 1;
            assert!(at < 40, "seat 0 should have run out");
        }
        let view = hub.frame().rooms[0].clone();
        assert_eq!(view.phase, Phase::Playing);
        assert_eq!(view.out, vec![0]);
        // Out, they may open another game, and leaving this one (or the
        // table) does not end it for the two still playing.
        hub.leave("player:a", &room, now(), 20).unwrap();
        let solo = hub.create("player:a", "mines", now(), 21).unwrap();
        hub.set_present(
            &[entry("host"), entry("player:b"), entry("guest:c")],
            now(),
            22,
        );
        let frame = hub.frame();
        let liars = frame.rooms.iter().find(|r| r.id == room).unwrap();
        assert_eq!(liars.phase, Phase::Playing);
        assert_eq!(liars.outcome, None);
        // Their own game went with them.
        let mines = frame.rooms.iter().find(|r| r.id == solo).unwrap();
        assert_eq!(mines.phase, Phase::Over);
        // Someone still in it leaving does end it.
        hub.leave("guest:c", &room, now(), 23).unwrap();
        assert_eq!(
            hub.frame()
                .rooms
                .iter()
                .find(|r| r.id == room)
                .unwrap()
                .phase,
            Phase::Over
        );
    }

    #[test]
    fn nothing_is_offered_while_the_gm_has_games_off() {
        let hub = table(false);
        assert_eq!(
            hub.create("player:a", "noughts", now(), 1),
            Err(Refusal::NotOffered)
        );
        let hub = table(true);
        assert_eq!(
            hub.create("player:a", "unknown", now(), 1),
            Err(Refusal::NotOffered)
        );
        assert_eq!(
            hub.create("stranger", "noughts", now(), 1),
            Err(Refusal::NotAtTable)
        );
    }

    #[test]
    fn a_full_game_starts_itself_and_a_solo_game_starts_at_once() {
        let hub = table(true);
        let room = hub.create("player:a", "noughts", now(), 1).unwrap();
        assert_eq!(hub.frame().rooms[0].phase, Phase::Waiting);
        hub.join("player:b", &room, now(), 2).unwrap();
        let view = &hub.frame().rooms[0];
        assert_eq!(view.phase, Phase::Playing);
        assert_eq!(view.turn, Some(0));
        assert_eq!(view.seats, vec!["player:a", "player:b"]);
        assert_eq!(hub.join("guest:c", &room, now(), 3), Err(Refusal::Started));
        let solo = hub.create("guest:c", "mines", now(), 4).unwrap();
        let view = hub
            .frame()
            .rooms
            .into_iter()
            .find(|r| r.id == solo)
            .unwrap();
        assert_eq!(view.phase, Phase::Playing);
    }

    #[test]
    fn one_unfinished_game_per_person() {
        let hub = table(true);
        let first = hub.create("player:a", "pig", now(), 1).unwrap();
        assert_eq!(
            hub.create("player:a", "noughts", now(), 2),
            Err(Refusal::AlreadyPlaying)
        );
        let other = hub.create("player:b", "noughts", now(), 3).unwrap();
        assert_eq!(
            hub.join("player:a", &other, now(), 4),
            Err(Refusal::AlreadyPlaying)
        );
        // Joining a room you already sit in is fine.
        hub.join("player:a", &first, now(), 5).unwrap();
        // Leaving the waiting room frees them.
        hub.leave("player:a", &first, now(), 6).unwrap();
        assert!(hub.frame().rooms.iter().all(|r| r.id != first));
        hub.join("player:a", &other, now(), 7).unwrap();
    }

    #[test]
    fn the_opener_starts_a_variable_game_with_enough_people() {
        let hub = table(true);
        let room = hub.create("player:a", "pig", now(), 1).unwrap();
        assert_eq!(
            hub.start("player:a", &room, now(), 2),
            Err(Refusal::NotEnoughPlayers)
        );
        hub.join("player:b", &room, now(), 3).unwrap();
        assert_eq!(
            hub.start("player:b", &room, now(), 4),
            Err(Refusal::NotAllowed)
        );
        hub.start("player:a", &room, now(), 5).unwrap();
        assert_eq!(hub.frame().rooms[0].phase, Phase::Playing);
        assert_eq!(
            hub.start("player:a", &room, now(), 6),
            Err(Refusal::Started)
        );
    }

    #[test]
    fn moves_are_checked_for_seat_turn_and_rules() {
        let hub = table(true);
        let room = hub.create("player:a", "noughts", now(), 1).unwrap();
        assert_eq!(
            hub.play("player:a", &room, &json!({"cell": 0}), now(), 2),
            Err(Refusal::NotStarted)
        );
        hub.join("player:b", &room, now(), 3).unwrap();
        assert_eq!(
            hub.play("guest:c", &room, &json!({"cell": 0}), now(), 4),
            Err(Refusal::NotSeated)
        );
        assert_eq!(
            hub.play("player:b", &room, &json!({"cell": 0}), now(), 5),
            Err(Refusal::NotYourTurn)
        );
        hub.play("player:a", &room, &json!({"cell": 0}), now(), 6)
            .unwrap();
        assert_eq!(
            hub.play("player:b", &room, &json!({"cell": 0}), now(), 7),
            Err(Refusal::Invalid("that square is taken"))
        );
        assert_eq!(
            hub.play("player:b", &room, &json!({"cell": 9}), now(), 7),
            Err(Refusal::Invalid("no such square"))
        );
        let view = &hub.frame().rooms[0];
        assert_eq!(view.turn, Some(1));
        assert_eq!(view.state.as_ref().unwrap()["board"][0], json!(0));
    }

    #[test]
    fn a_win_ends_the_room_and_nobody_moves_after() {
        let hub = table(true);
        let room = hub.create("player:a", "noughts", now(), 1).unwrap();
        hub.join("player:b", &room, now(), 2).unwrap();
        // a: 0, b: 3, a: 1, b: 4, a: 2 -> a has the top row.
        for cell in [0, 3, 1, 4, 2] {
            let mover = match cell {
                0..=2 => "player:a",
                _ => "player:b",
            };
            hub.play(mover, &room, &json!({"cell": cell}), now(), 3)
                .unwrap();
        }
        let view = &hub.frame().rooms[0];
        assert_eq!(view.phase, Phase::Over);
        assert_eq!(view.outcome, Some(Outcome::Win { seat: 0 }));
        assert_eq!(view.turn, None);
        assert_eq!(
            hub.play("player:b", &room, &json!({"cell": 5}), now(), 4),
            Err(Refusal::Over)
        );
        // Finished, both are free to play again, and either may clear it.
        hub.create("player:a", "noughts", now(), 5).unwrap();
        assert_eq!(
            hub.close(Some("guest:c"), &room, now(), 6),
            Err(Refusal::NotSeated)
        );
        hub.close(Some("player:b"), &room, now(), 6).unwrap();
        assert_eq!(hub.frame().rooms.len(), 1);
    }

    #[test]
    fn the_opener_leaving_hands_the_room_on_and_the_last_one_out_closes_it() {
        let hub = table(true);
        let room = hub.create("player:a", "pig", now(), 1).unwrap();
        hub.join("player:b", &room, now(), 2).unwrap();
        hub.join("guest:c", &room, now(), 3).unwrap();
        // The opener's Close is a Leave while others wait: the room goes to
        // the longest seated, and the newcomer cannot close it either.
        assert_eq!(
            hub.close(Some("guest:d"), &room, now(), 4),
            Err(Refusal::NotSeated)
        );
        hub.close(Some("player:a"), &room, now(), 4).unwrap();
        let view = hub.frame().rooms[0].clone();
        assert_eq!(view.creator, "player:b");
        assert_eq!(view.seats, vec!["player:b", "guest:c"]);
        assert_eq!(
            hub.start("guest:c", &room, now(), 5),
            Err(Refusal::NotAllowed)
        );
        // Leaving does the same for the new opener.
        hub.leave("player:b", &room, now(), 6).unwrap();
        assert_eq!(hub.frame().rooms[0].creator, "guest:c");
        hub.leave("guest:c", &room, now(), 7).unwrap();
        assert!(hub.frame().rooms.is_empty(), "nobody left: closed");

        // An invitation goes out from a seat in a waiting room with space.
        let room = hub.create("player:a", "boxes", now(), 8).unwrap();
        assert_eq!(hub.invite("player:b", &room), Err(Refusal::NotSeated));
        assert_eq!(hub.invite("player:a", &room).unwrap().id, "boxes");
        assert_eq!(hub.invite("player:a", "nowhere"), Err(Refusal::NoSuchRoom));
        hub.close(None, &room, now(), 8).unwrap();
        let room = hub.create("player:a", "noughts", now(), 8).unwrap();
        hub.join("player:b", &room, now(), 9).unwrap();
        assert_eq!(hub.invite("player:a", &room), Err(Refusal::Started));
        hub.close(None, &room, now(), 9).unwrap();

        // Under way, the opener giving up ends the game and still hands the
        // room on, so whoever is left can clear it.
        let room = hub.create("player:a", "noughts", now(), 8).unwrap();
        hub.join("player:b", &room, now(), 9).unwrap();
        hub.leave("player:a", &room, now(), 10).unwrap();
        let view = hub.frame().rooms[0].clone();
        assert_eq!(view.phase, Phase::Over);
        assert_eq!(view.creator, "player:b");
    }

    #[test]
    fn leaving_a_game_in_progress_abandons_it() {
        let hub = table(true);
        let room = hub.create("player:a", "connect", now(), 1).unwrap();
        hub.join("player:b", &room, now(), 2).unwrap();
        assert_eq!(
            hub.close(Some("player:a"), &room, now(), 3),
            Err(Refusal::Started)
        );
        hub.leave("player:b", &room, now(), 3).unwrap();
        let view = &hub.frame().rooms[0];
        assert_eq!(view.phase, Phase::Over);
        assert_eq!(
            view.outcome,
            Some(Outcome::Abandoned {
                by: "player:b".into()
            })
        );
        // The board stays on show for whoever is looking.
        assert!(view.state.is_some());
    }

    #[test]
    fn leaving_the_table_leaves_every_game() {
        let hub = table(true);
        let waiting = hub.create("player:a", "pig", now(), 1).unwrap();
        hub.join("player:b", &waiting, now(), 2).unwrap();
        let playing = hub.create("guest:c", "mines", now(), 3).unwrap();
        hub.set_present(&[entry("host"), entry("player:b")], now(), 4);
        let frame = hub.frame();
        let waiting = frame.rooms.iter().find(|r| r.id == waiting).unwrap();
        assert_eq!(waiting.seats, vec!["player:b"]);
        assert_eq!(waiting.creator, "player:b");
        let playing = frame.rooms.iter().find(|r| r.id == playing).unwrap();
        assert_eq!(
            playing.outcome,
            Some(Outcome::Abandoned {
                by: "guest:c".into()
            })
        );
        // The last one out of a waiting room closes it.
        hub.set_present(&[entry("host")], now(), 5);
        assert!(hub.frame().rooms.iter().all(|r| r.id != waiting.id));
    }

    #[test]
    fn the_gm_closes_anything_and_switching_a_game_off_closes_its_rooms() {
        let hub = table(true);
        let pig = hub.create("player:a", "pig", now(), 1).unwrap();
        let mines = hub.create("player:b", "mines", now(), 2).unwrap();
        hub.close(None, &pig, now(), 3).unwrap();
        assert_eq!(hub.frame().rooms.len(), 1);
        hub.set_rules(GameRules {
            enabled: true,
            games: vec!["pig".into()],
        });
        assert!(hub.frame().rooms.is_empty());
        assert_eq!(hub.close(None, &mines, now(), 3), Err(Refusal::NoSuchRoom));
        let again = hub.create("player:b", "pig", now(), 3).unwrap();
        hub.set_rules(GameRules {
            enabled: false,
            games: all_game_ids(),
        });
        assert!(hub.frame().rooms.is_empty());
        assert_eq!(
            hub.join("player:a", &again, now(), 4),
            Err(Refusal::NoSuchRoom)
        );
    }

    #[test]
    fn rooms_expire_by_phase_and_the_hub_says_when_next() {
        let hub = table(true);
        let start = now();
        let waiting = hub.create("player:a", "pig", start, 1).unwrap();
        let over = hub.create("player:b", "noughts", start, 1).unwrap();
        hub.join("guest:c", &over, start, 1).unwrap();
        hub.leave("guest:c", &over, start, 1).unwrap();
        assert_eq!(hub.expire(start), Some(start + OVER_FOR));
        assert_eq!(hub.frame().rooms.len(), 2);
        assert_eq!(hub.expire(start + OVER_FOR), Some(start + WAITING_FOR));
        assert_eq!(hub.frame().rooms.len(), 1);
        assert_eq!(hub.frame().rooms[0].id, waiting);
        assert_eq!(hub.expire(start + WAITING_FOR), None);
        assert!(hub.frame().rooms.is_empty());
    }

    #[test]
    fn watchers_are_counted_per_room_and_dropped_with_their_socket() {
        let hub = table(true);
        let room = hub.create("player:a", "mines", now(), 1).unwrap();
        hub.watch(7, Some(&room));
        hub.watch(8, Some(&room));
        hub.watch(9, Some("nowhere"));
        assert_eq!(hub.frame().rooms[0].watching, 2);
        hub.drop_socket(7);
        assert_eq!(hub.frame().rooms[0].watching, 1);
        hub.close(None, &room, now(), 2).unwrap();
        hub.watch(8, None);
        assert!(hub.frame().rooms.is_empty());
    }

    #[test]
    fn frames_are_sent_only_when_something_changed() {
        let hub = table(true);
        let mut seen = 0;
        assert!(hub.frame_since("player:a", &mut seen).is_some());
        assert!(hub.frame_since("player:a", &mut seen).is_none());
        hub.create("player:a", "pig", now(), 1).unwrap();
        let frame = hub.frame_since("player:a", &mut seen).unwrap();
        assert_eq!(frame.rooms.len(), 1);
        assert_eq!(frame.catalogue.len(), CATALOGUE.len());
        assert!(hub.frame_since("player:a", &mut seen).is_none());
    }

    #[test]
    fn a_hidden_fleet_is_sent_only_to_the_seat_it_belongs_to() {
        let hub = table(true);
        let room = hub.create("player:a", "battleships", now(), 1).unwrap();
        hub.join("player:b", &room, now(), 2).unwrap();
        let ships = |person: Option<&str>, seat: usize| {
            let frame = match person {
                Some(person) => hub.frame_since(person, &mut 0).unwrap(),
                None => hub.frame(),
            };
            let state = frame.rooms[0].state.clone().unwrap();
            !state["seas"][seat]["ships"].is_null()
        };
        assert!(ships(Some("player:a"), 0));
        assert!(!ships(Some("player:a"), 1));
        assert!(!ships(Some("player:b"), 0));
        assert!(ships(Some("player:b"), 1));
        // Someone watching, and the GM's host panel, see neither.
        for seat in 0..2 {
            assert!(!ships(Some("guest:c"), seat));
            assert!(!ships(None, seat));
        }
        // Both set up at once: nobody has the turn until both are ready,
        // and the room says whom it waits for meanwhile.
        assert_eq!(hub.frame().rooms[0].turn, None);
        assert_eq!(hub.frame().rooms[0].awaits, vec![0, 1]);
        hub.play("player:b", &room, &json!({"act": "shuffle"}), now(), 3)
            .unwrap();
        hub.play("player:b", &room, &json!({"act": "ready"}), now(), 4)
            .unwrap();
        assert_eq!(hub.frame().rooms[0].awaits, vec![0]);
        hub.play("player:a", &room, &json!({"act": "ready"}), now(), 5)
            .unwrap();
        assert_eq!(hub.frame().rooms[0].turn, Some(0));
        assert!(hub.frame().rooms[0].awaits.is_empty());
        assert_eq!(
            hub.play("player:b", &room, &json!({"cell": 0}), now(), 6),
            Err(Refusal::NotYourTurn)
        );
    }

    #[test]
    fn a_flood_of_moves_is_refused() {
        let hub = table(true);
        let room = hub.create("player:a", "mines", now(), 1).unwrap();
        let start = now();
        for i in 0..MOVE_BURST {
            // Flagging and unflagging the same cell is always legal.
            hub.play(
                "player:a",
                &room,
                &json!({"act": "flag", "cell": 0}),
                start,
                i as u64,
            )
            .unwrap();
        }
        assert_eq!(
            hub.play(
                "player:a",
                &room,
                &json!({"act": "flag", "cell": 0}),
                start,
                99
            ),
            Err(Refusal::TooFast)
        );
        hub.play(
            "player:a",
            &room,
            &json!({"act": "flag", "cell": 0}),
            start + MOVE_WINDOW,
            100,
        )
        .unwrap();
    }

    #[test]
    fn the_app_hands_its_page_the_games_as_the_host_sent_them() {
        let hub = table(true);
        hub.create("player:a", "liars", now(), 1).unwrap();
        let mut sent = json!({ "version": 1, "games": hub.frame() });
        // A newer host may offer a game this app has never heard of.
        sent["games"]["catalogue"][0]["id"] = json!("chess");
        // A browser gets the text itself; the app reads it into this first.
        let read: TableChange = serde_json::from_str(&sent.to_string()).unwrap();
        let passed_on = serde_json::to_value(read).unwrap();
        assert_eq!(passed_on["games"], sent["games"]);
    }

    #[test]
    fn views_serialize_as_the_clients_expect() {
        let hub = table(true);
        let room = hub.create("player:a", "noughts", now(), 7).unwrap();
        let json = serde_json::to_value(hub.frame()).unwrap();
        assert_eq!(json["rules"]["enabled"], json!(true));
        assert_eq!(json["catalogue"][0]["id"], json!("noughts"));
        assert_eq!(json["catalogue"][0]["min"], json!(2));
        let view = &json["rooms"][0];
        assert_eq!(view["id"], json!(room));
        assert_eq!(view["phase"], json!("waiting"));
        assert_eq!(view["updatedAt"], json!(7));
        assert!(view.get("state").is_none());
        assert!(view.get("outcome").is_none());
        let outcome = serde_json::to_value(Outcome::Abandoned { by: "x".into() }).unwrap();
        assert_eq!(outcome, json!({ "kind": "abandoned", "by": "x" }));
        assert_eq!(
            serde_json::to_value(Outcome::Win { seat: 1 }).unwrap(),
            json!({ "kind": "win", "seat": 1 })
        );
    }
}
