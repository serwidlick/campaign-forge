//! Table messages: live chat between the people at a table, for the session
//! only (docs/plans/table-messages.md). Everything lives here, in memory:
//! conversations, seen marks, typing leases, the send limiter and the
//! de-duplication records. Nothing is written to disk.
//!
//! Besides the conversations between two people there is one general
//! conversation (`GENERAL_KEY`) that everyone at the table is in: it lasts
//! as long as the table does, and someone who sits down sees what is kept
//! of it with nothing counted as unread. Anyone may mute any conversation
//! they are in; the host keeps the choice per person, so their devices
//! agree, and the devices decide what a mute silences.
//!
//! Who has chat at all is the Chat plugin's audience, a campaign setting
//! (`storage/plugins.rs`). The rule is `share::chat`; the hub holds the
//! audience as last read (`set_audience`) and asks the rule on every send,
//! typing lease, seen report, mute and frame. Someone chat is not on for
//! is sent no conversation, not even the general one, and nothing they
//! send is taken. A change of audience ends the private conversations it
//! no longer allows, and starts the general conversation afresh whenever
//! it lets a side in that was shut out: what was said without them stays
//! unseen by them.
//!
//! Locking: a command takes the seats lock (to check the sender's identity
//! epoch and read their person key), then this hub's lock, and releases
//! both. The roster task takes the hub lock on its own, after its seats
//! snapshot, to replace the present set. Nothing here ever takes the seats
//! lock while holding the hub's, so the order is always seats, then hub.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use super::super::share::chat::{self, Access};
use super::super::share::{RosterEntry, roster::RosterRole};
use crate::storage::plugins::Audience;

/// The hosting GM's person key.
pub const HOST_KEY: &str = "host";
/// The general conversation's key, in place of a person's: everyone at the
/// table is in it. Person keys are `host`, `player:…` or `guest:…`, so it
/// can never be someone.
pub const GENERAL_KEY: &str = "general";

/// Longest message, in Unicode scalar values and in UTF-8 bytes.
pub const TEXT_MAX_CHARS: usize = 500;
pub const TEXT_MAX_BYTES: usize = 2_000;
/// Messages kept per conversation, and across the whole table.
const PER_CONVERSATION: usize = 100;
const MAX_MESSAGES: usize = 2_000;
const MAX_TEXT_BYTES: usize = 1024 * 1024;
/// Sends per person in any window of this length.
const SEND_BURST: usize = 5;
const SEND_WINDOW: Duration = Duration::from_secs(5);
/// How long a `clientId` is remembered, and how many per person. The cap is
/// above the most the send limit allows in the window, so a record is never
/// pushed out while a resend could still arrive.
const DEDUPE_TTL: Duration = Duration::from_secs(180);
const DEDUPE_CAP: usize = 192;
/// A typing lease lasts this long without a refresh; refreshes closer
/// together than `TYPING_REFRESH` are ignored.
pub const TYPING_TTL: Duration = Duration::from_secs(6);
const TYPING_REFRESH: Duration = Duration::from_secs(1);
/// Seen reports closer together than this, per socket, are ignored.
const SEEN_REFRESH: Duration = Duration::from_secs(1);
/// Largest snapshot of one person's conversations, serialized.
pub const SNAPSHOT_BUDGET: usize = 256 * 1024;

const _: () = assert!(DEDUPE_CAP >= SEND_BURST * (180 / 5));

/// A command a device sends on its socket: a message command, or one for
/// the minigames (`super::games`), which share the socket and the identity
/// epoch.
#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    #[serde(rename_all = "camelCase")]
    Send {
        epoch: u64,
        to: String,
        #[serde(default)]
        cid: Option<String>,
        client_id: String,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Typing { epoch: u64, to: String, on: bool },
    #[serde(rename_all = "camelCase")]
    Seen { epoch: u64, cid: String, seq: u64 },
    /// Mute (or unmute) a conversation this person is in, on all their
    /// devices.
    #[serde(rename_all = "camelCase")]
    Mute { epoch: u64, cid: String, on: bool },
    /// Ask someone to a waiting game room: a message with an invitation
    /// in it. The host writes the words; the room must be the sender's.
    #[serde(rename_all = "camelCase")]
    Invite {
        epoch: u64,
        to: String,
        client_id: String,
        room: String,
    },
    /// Open a room for a game and take its first seat.
    #[serde(rename_all = "camelCase")]
    GameCreate {
        epoch: u64,
        client_id: String,
        game: String,
    },
    #[serde(rename_all = "camelCase")]
    GameJoin {
        epoch: u64,
        client_id: String,
        room: String,
    },
    #[serde(rename_all = "camelCase")]
    GameStart {
        epoch: u64,
        client_id: String,
        room: String,
    },
    #[serde(rename_all = "camelCase")]
    GameLeave {
        epoch: u64,
        client_id: String,
        room: String,
    },
    #[serde(rename_all = "camelCase")]
    GameClose {
        epoch: u64,
        client_id: String,
        room: String,
    },
    #[serde(rename_all = "camelCase")]
    GameMove {
        epoch: u64,
        client_id: String,
        room: String,
        #[serde(rename = "move")]
        action: serde_json::Value,
    },
    /// Which room this socket is looking at, for the watcher count.
    #[serde(rename_all = "camelCase")]
    GameWatch {
        epoch: u64,
        #[serde(default)]
        room: Option<String>,
    },
    /// Pause the game for everyone. Accepted from any seat, whatever its
    /// epoch, since who sent it doesn't matter and isn't kept.
    #[serde(rename_all = "camelCase")]
    SafetyPause { epoch: u64 },
    /// A GM ends the pause `id`.
    #[serde(rename_all = "camelCase")]
    SafetyResume { epoch: u64, id: String },
    /// An answer to a round of Ask the table. `submission` is a random id
    /// the device keeps, so sending it again counts once.
    #[serde(rename_all = "camelCase")]
    SafetyAnswer {
        epoch: u64,
        round: String,
        submission: String,
        entries: Vec<String>,
    },
    /// An answer to a roll request (`super::rolls`). `submission` as above.
    #[serde(rename_all = "camelCase")]
    RollAnswer {
        epoch: u64,
        request: String,
        target: String,
        submission: String,
        reply: super::rolls::Reply,
    },
}

impl Command {
    pub fn epoch(&self) -> u64 {
        match self {
            Command::Send { epoch, .. }
            | Command::Typing { epoch, .. }
            | Command::Seen { epoch, .. }
            | Command::Mute { epoch, .. }
            | Command::Invite { epoch, .. }
            | Command::GameCreate { epoch, .. }
            | Command::GameJoin { epoch, .. }
            | Command::GameStart { epoch, .. }
            | Command::GameLeave { epoch, .. }
            | Command::GameClose { epoch, .. }
            | Command::GameMove { epoch, .. }
            | Command::GameWatch { epoch, .. }
            | Command::SafetyPause { epoch }
            | Command::SafetyResume { epoch, .. }
            | Command::SafetyAnswer { epoch, .. }
            | Command::RollAnswer { epoch, .. } => *epoch,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub seq: u64,
    pub from: String,
    pub text: String,
    /// Unix ms, host clock.
    pub at: u64,
    /// Only on the sender's own copies, so a pending send can be matched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// An invitation to a game room, shown with a Join button.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invite: Option<GameInvite>,
}

/// An invitation to a game room (`super::games`), carried by a message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInvite {
    pub room: String,
    pub game: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatConversation {
    pub cid: String,
    pub with: String,
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub seen_by_me: u64,
    #[serde(default)]
    pub seen_by_them: u64,
    /// Messages from them not yet seen by this person, counted by the host,
    /// so it stays right when old messages have been dropped.
    #[serde(default)]
    pub unread: u64,
    /// This person has muted it (their choice, on all their devices). Always
    /// sent, so an unmute reads as one.
    #[serde(default)]
    pub muted: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended: bool,
    /// Older messages were left out to keep a snapshot within budget.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub trimmed: bool,
}

/// What a frame says about a person's conversations: the whole set
/// (`snapshot`), or what changed.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chats {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub snapshot: bool,
    pub conversations: Vec<ChatConversation>,
}

/// The answer to one `send`, on the socket that sent it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAck {
    pub client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// For "too fast": how long to wait, in ms.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRules {
    pub players_may_message: bool,
}

impl Default for MessageRules {
    fn default() -> Self {
        Self {
            players_may_message: true,
        }
    }
}

/// The rules as one person's devices are told them: the players' switch,
/// and what the Chat plugin's audience leaves this person able to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRules {
    pub players_may_message: bool,
    /// A host from before the plugin says nothing, which means all.
    #[serde(default)]
    pub chat: Access,
}

/// A message on its way in: who it is for, the conversation it continues
/// (if the sender knew one), the sender's own id for it, and its text.
#[derive(Debug, Clone)]
pub struct Outgoing<'a> {
    pub to: &'a str,
    pub cid: Option<&'a str>,
    pub client_id: &'a str,
    pub text: &'a str,
    /// A game invitation to carry with the words.
    pub invite: Option<GameInvite>,
}

/// Why a command was refused. Sends report it in their ack; typing and seen
/// reports are dropped quietly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    IdentityChanged,
    NotReady,
    NotAtTable,
    NotAllowed,
    ConversationEnded,
    Invalid,
    Conflict,
    TooFast(Duration),
}

impl Refusal {
    pub fn ack(self, client_id: &str) -> ChatAck {
        let (error, retry) = match self {
            Refusal::IdentityChanged => ("identity changed", None),
            Refusal::NotReady => ("not ready", None),
            Refusal::NotAtTable => ("not at the table", None),
            Refusal::NotAllowed => ("not allowed", None),
            Refusal::ConversationEnded => ("conversation ended", None),
            Refusal::Invalid => ("invalid", None),
            Refusal::Conflict => ("conflict", None),
            Refusal::TooFast(wait) => ("too fast", Some(wait.as_millis() as u64)),
        };
        ChatAck {
            client_id: client_id.to_owned(),
            error: Some(error.to_owned()),
            retry_after: retry,
            ..Default::default()
        }
    }
}

struct Conversation {
    cid: String,
    /// The two people, or `GENERAL_KEY` twice for the general conversation.
    a: String,
    b: String,
    messages: VecDeque<ChatMessage>,
    next_seq: u64,
    seen: HashMap<String, u64>,
    /// Per reader: unseen messages to them that were dropped from the log.
    evicted_unread: HashMap<String, u64>,
}

impl Conversation {
    fn new(cid: String, a: String, b: String) -> Self {
        Conversation {
            cid,
            a,
            b,
            messages: VecDeque::new(),
            next_seq: 1,
            seen: HashMap::new(),
            evicted_unread: HashMap::new(),
        }
    }
    /// The general conversation: everyone present is in it.
    fn general(cid: String) -> Self {
        Conversation::new(cid, GENERAL_KEY.to_owned(), GENERAL_KEY.to_owned())
    }
    fn is_general(&self) -> bool {
        self.a == GENERAL_KEY
    }
    /// Who `key` is talking to: the other person, or the general key.
    fn other(&self, key: &str) -> &str {
        if self.a == key { &self.b } else { &self.a }
    }
    /// Whether `key` is in it. The general conversation holds everyone, so
    /// callers that need `key` present check the present set themselves.
    fn has(&self, key: &str) -> bool {
        self.is_general() || self.a == key || self.b == key
    }
    fn last_seq(&self) -> u64 {
        self.next_seq - 1
    }
    fn seen_by(&self, key: &str) -> u64 {
        self.seen.get(key).copied().unwrap_or(0)
    }
    /// Messages to `key` they have not seen, dropped ones included.
    fn unread_for(&self, key: &str) -> u64 {
        let seen = self.seen_by(key);
        let kept = self
            .messages
            .iter()
            .filter(|m| m.from != key && m.seq > seen)
            .count() as u64;
        kept + self.evicted_unread.get(key).copied().unwrap_or(0)
    }
    /// Drops the oldest message, keeping its readers' unread counts: the
    /// other person's, or everyone present's in the general conversation.
    fn drop_oldest(&mut self, present: &HashMap<String, RosterRole>) -> Option<ChatMessage> {
        let m = self.messages.pop_front()?;
        let readers: Vec<String> = if self.is_general() {
            present.keys().filter(|k| **k != m.from).cloned().collect()
        } else {
            vec![self.other(&m.from).to_owned()]
        };
        for reader in readers {
            if m.seq > self.seen_by(&reader) {
                *self.evicted_unread.entry(reader).or_default() += 1;
            }
        }
        Some(m)
    }
    /// A copy of `m` as `viewer` may see it: the client id only on the
    /// sender's own copies.
    fn copy_for(m: &ChatMessage, viewer: &str) -> ChatMessage {
        let mut m = m.clone();
        if m.from != viewer {
            m.client_id = None;
        }
        m
    }
}

struct Dedupe {
    client_id: String,
    hash: [u8; 32],
    ack: ChatAck,
    at: Instant,
}

struct Lease {
    from: String,
    to: String,
    expires: Instant,
    refreshed: Instant,
}

struct Hub {
    /// Moves with every change, under this lock, so a frame and the state
    /// it describes always agree on it.
    revision: u64,
    /// People on the roster as last published, and their roles.
    present: HashMap<String, RosterRole>,
    rules: MessageRules,
    /// Who the Chat plugin is on for, as last read from the campaign.
    audience: Audience,
    /// Whether the GM side and the player side have each had chat for the
    /// whole life of the general conversation, so could have read all of
    /// it. A side let back in after being shut out gets a fresh one.
    general_read_by: (bool, bool),
    conversations: HashMap<String, Conversation>,
    /// The live conversation between two people, by their sorted pair.
    by_pair: HashMap<(String, String), String>,
    /// The general conversation's id: one per table, never ended.
    general: String,
    /// Per person, the conversations they have muted.
    muted: HashMap<String, HashSet<String>>,
    /// Every retained message, oldest first, for table-wide eviction.
    order: VecDeque<(String, u64)>,
    total_messages: usize,
    total_bytes: usize,
    sends: HashMap<String, VecDeque<Instant>>,
    dedupe: HashMap<String, VecDeque<Dedupe>>,
    /// Typing leases by socket (the hosting window is socket 0).
    leases: HashMap<u64, Lease>,
    /// When each socket last started (or retargeted) a lease: at most one a
    /// second, so a device toggling typing cannot flood the table.
    typing_starts: HashMap<u64, Instant>,
}

impl Default for Hub {
    fn default() -> Self {
        let general = uuid::Uuid::new_v4().to_string();
        let mut conversations = HashMap::new();
        conversations.insert(general.clone(), Conversation::general(general.clone()));
        Hub {
            revision: 0,
            present: HashMap::new(),
            rules: MessageRules::default(),
            // Until the server says otherwise (it does before anyone can
            // connect): as tables were before the plugin.
            audience: Audience::Everyone,
            general_read_by: (true, true),
            conversations,
            by_pair: HashMap::new(),
            general,
            muted: HashMap::new(),
            order: VecDeque::new(),
            total_messages: 0,
            total_bytes: 0,
            sends: HashMap::new(),
            dedupe: HashMap::new(),
            leases: HashMap::new(),
            typing_starts: HashMap::new(),
        }
    }
}

fn pair(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_owned(), b.to_owned())
    } else {
        (b.to_owned(), a.to_owned())
    }
}

/// Whether `from` may message (or type to, or mark seen) `to`.
fn allowed(from: RosterRole, to: RosterRole, rules: MessageRules) -> bool {
    let gm = |r| matches!(r, RosterRole::Host | RosterRole::Gm);
    gm(from) || gm(to) || rules.players_may_message
}

/// Whether a typing lease still stands: both present, chat on for both,
/// and the pair allowed (the general conversation asks only that the
/// writer is present and has chat).
fn lease_allowed(
    lease: &Lease,
    roles: &HashMap<String, RosterRole>,
    rules: MessageRules,
    audience: Audience,
) -> bool {
    let Some(&from) = roles.get(&lease.from) else {
        return false;
    };
    if lease.to == GENERAL_KEY {
        return chat::admits(audience, from);
    }
    roles
        .get(&lease.to)
        .is_some_and(|&to| chat::may_exchange(audience, from, to) && allowed(from, to, rules))
}

/// Trims and checks a message's text.
pub fn clean_text(text: &str) -> Option<String> {
    let text = text.trim();
    let chars = text.chars().count();
    let ok = (1..=TEXT_MAX_CHARS).contains(&chars)
        && text.len() <= TEXT_MAX_BYTES
        && text
            .chars()
            .all(|c| !c.is_control() || c == '\n' || c == '\t');
    ok.then(|| text.to_owned())
}

fn valid_client_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Sent {
    seq: u64,
    me: u64,
    them: u64,
    unread: u64,
    muted: bool,
}

/// What one socket (or the hosting window) has been told so far, so each
/// frame carries only what changed.
#[derive(Default)]
pub struct ChatView {
    started: bool,
    /// Per conversation: last seq, seen marks, unread count and mute sent.
    sent: HashMap<String, Sent>,
    typing: Option<Vec<String>>,
    general_typing: Option<Vec<String>>,
    rules: Option<ChatRules>,
    last_seen_report: Option<Instant>,
}

impl ChatView {
    /// Starts over: the next frame carries a full snapshot (after an
    /// identity change, say).
    pub fn reset(&mut self) {
        *self = ChatView::default();
    }

    /// A view whose frames only ever carry changes: for the hosting window,
    /// which reads its snapshot with a command and merges changes after.
    fn changes_only() -> Self {
        ChatView {
            started: true,
            ..ChatView::default()
        }
    }
}

/// Tauri event carrying the hosting window's message changes.
pub const CHATS_EVENT: &str = "table://chats";

/// Now, as Unix ms on the host clock.
pub fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Expires typing leases on time, takes the Chat plugin's audience whenever
/// the campaign changes, and tells the hosting window what changed for it,
/// until the table closes.
pub async fn run<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    hub: Arc<MessageHub>,
    mut closing: watch::Receiver<bool>,
) {
    use tauri::{Emitter, Manager};
    let mut revision = hub.subscribe();
    let state = app.state::<crate::storage::AppState>();
    let mut campaign = state.changes();
    loop {
        if *closing.borrow_and_update() {
            break;
        }
        // The GM changing who has chat reaches the hub here even with
        // nobody connected, so the hosting window's own view follows.
        campaign.borrow_and_update();
        hub.set_audience(chat::audience_now(&state));
        let now = Instant::now();
        let next = hub.expire(now);
        let frame = hub.host_changes(now);
        if !frame.is_empty() {
            let _ = app.emit(CHATS_EVENT, &frame);
        }
        let expiry = async {
            match next {
                Some(at) => tokio::time::sleep_until(at.into()).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            result = revision.changed() => if result.is_err() { break },
            result = campaign.changed() => if result.is_err() { break },
            result = closing.changed() => if result.is_err() { break },
            () = expiry => {}
        }
    }
}

/// What a socket should send next about messages, if anything. The
/// hosting window gets the same shape as a Tauri event.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatFrame {
    /// The hub's revision this frame was made at. The hosting window uses it
    /// to drop events older than the snapshot it started from.
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chats: Option<Chats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typing: Option<Vec<String>>,
    /// Who else is writing in the general conversation now.
    #[serde(rename = "generalTyping", skip_serializing_if = "Option::is_none")]
    pub general_typing: Option<Vec<String>>,
    #[serde(rename = "messageRules", skip_serializing_if = "Option::is_none")]
    pub rules: Option<ChatRules>,
}

impl ChatFrame {
    pub fn is_empty(&self) -> bool {
        self.chats.is_none()
            && self.typing.is_none()
            && self.general_typing.is_none()
            && self.rules.is_none()
    }
}

pub struct MessageHub {
    inner: Mutex<Hub>,
    /// What the hosting window has been told: its snapshot and its change
    /// events share this one cursor, so nothing falls between them. Locked
    /// before the hub, never after.
    host_view: Mutex<ChatView>,
    /// Bumped on every change; sockets and the hosting window's task watch
    /// it and work out for themselves whether anything concerns them. Never
    /// sent anywhere.
    revision: watch::Sender<u64>,
}

impl Default for MessageHub {
    fn default() -> Self {
        Self {
            inner: Mutex::default(),
            host_view: Mutex::new(ChatView::changes_only()),
            revision: watch::channel(0).0,
        }
    }
}

impl MessageHub {
    fn hub(&self) -> std::sync::MutexGuard<'_, Hub> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Records a change made under `hub` and wakes everyone watching.
    fn commit(&self, mut hub: std::sync::MutexGuard<'_, Hub>) {
        hub.revision += 1;
        let revision = hub.revision;
        drop(hub);
        self.revision.send_replace(revision);
    }

    /// Wakes every socket to look again (after a seat's identity changed,
    /// say), without changing anything here.
    pub fn wake(&self) {
        let hub = self.hub();
        self.commit(hub);
    }

    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.revision.subscribe()
    }

    /// The hosting window's whole set, and from here on its change events
    /// carry what changed since (`host_changes`).
    pub fn host_snapshot(&self, now: Instant) -> ChatFrame {
        let mut view = self
            .host_view
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        view.reset();
        self.frame_for(HOST_KEY, &mut view, now)
    }

    /// What changed for the hosting window since it was last told.
    pub fn host_changes(&self, now: Instant) -> ChatFrame {
        let mut view = self
            .host_view
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        self.frame_for(HOST_KEY, &mut view, now)
    }

    /// Replaces the present set from the roster just built, ending every
    /// conversation and typing lease of anyone no longer on it. Called by the
    /// roster task before it publishes the same roster, so nobody can be
    /// messaged in between leaving and their conversations ending.
    pub fn set_present(&self, roster: &[RosterEntry]) {
        let mut hub = self.hub();
        let present: HashMap<String, RosterRole> =
            roster.iter().map(|e| (e.key.clone(), e.role)).collect();
        if present == hub.present {
            return;
        }
        let gone: Vec<String> = hub
            .conversations
            .values()
            .filter(|c| {
                !c.is_general() && (!present.contains_key(&c.a) || !present.contains_key(&c.b))
            })
            .map(|c| c.cid.clone())
            .collect();
        for cid in gone {
            hub.end(&cid);
        }
        // The general conversation goes on: someone leaving takes their
        // marks and mutes with them, and someone arriving starts reading
        // from here, so nothing said before they sat down counts as unread.
        let left: Vec<String> = hub
            .present
            .keys()
            .filter(|k| !present.contains_key(*k))
            .cloned()
            .collect();
        let arrived: Vec<String> = present
            .keys()
            .filter(|k| !hub.present.contains_key(*k))
            .cloned()
            .collect();
        for key in &left {
            hub.muted.remove(key);
        }
        let general = hub.general.clone();
        if let Some(c) = hub.conversations.get_mut(&general) {
            for key in &left {
                c.seen.remove(key);
                c.evicted_unread.remove(key);
            }
            let last = c.last_seq();
            for key in arrived {
                c.seen.insert(key.clone(), last);
                c.evicted_unread.remove(&key);
            }
        }
        hub.present = present;
        // Roles may have changed (a player made GM): end the conversations
        // chat's audience no longer allows, drop typing the rules no longer
        // allow, and whatever people who left were writing.
        hub.enforce();
        self.commit(hub);
    }

    /// Takes the Chat plugin's audience as the campaign has it now. Called
    /// before every command and every frame, so a change takes effect on
    /// the very next thing anyone sends or is sent; costs nothing when
    /// nothing changed.
    pub fn set_audience(&self, audience: Audience) {
        let mut hub = self.hub();
        if hub.audience == audience {
            return;
        }
        hub.audience = audience;
        // While chat is off nothing is said, so nobody misses anything.
        if audience != Audience::Off {
            let now = (audience.includes_gm(), audience.includes_players());
            let read = hub.general_read_by;
            if (now.0 && !read.0) || (now.1 && !read.1) {
                hub.restart_general();
            }
            hub.general_read_by = now;
        }
        hub.enforce();
        self.commit(hub);
    }

    /// Whether players may message each other right now.
    pub fn rules(&self) -> MessageRules {
        self.hub().rules
    }

    pub fn set_rules(&self, rules: MessageRules) {
        let mut hub = self.hub();
        if hub.rules == rules {
            return;
        }
        hub.rules = rules;
        hub.enforce();
        self.commit(hub);
    }

    /// Sends a message from `from`. The caller has checked the sender's
    /// identity (and, for a socket, still holds the seats lock). `at` is the
    /// host clock in Unix ms.
    pub fn send(
        &self,
        socket: u64,
        from: &str,
        message: Outgoing<'_>,
        now: Instant,
        at: u64,
    ) -> ChatAck {
        let Outgoing {
            to,
            cid,
            client_id,
            text,
            invite,
        } = message;
        if !valid_client_id(client_id) || to.len() > 128 {
            return Refusal::Invalid.ack(client_id);
        }
        let Some(text) = clean_text(text) else {
            return Refusal::Invalid.ack(client_id);
        };
        let mut hub = self.hub();
        let room = invite.as_ref().map(|i| i.room.as_str()).unwrap_or("");
        let hash: [u8; 32] = Sha256::digest(format!("{to}\n{text}\n{room}").as_bytes()).into();
        // A resend of something already posted gets the same answer.
        if let Some(records) = hub.dedupe.get_mut(from) {
            records.retain(|r| now.saturating_duration_since(r.at) < DEDUPE_TTL);
            if let Some(r) = records.iter().find(|r| r.client_id == client_id) {
                return if r.hash == hash {
                    r.ack.clone()
                } else {
                    Refusal::Conflict.ack(client_id)
                };
            }
        }
        let Some(&from_role) = hub.present.get(from) else {
            return Refusal::NotReady.ack(client_id);
        };
        if to == from {
            return Refusal::Invalid.ack(client_id);
        }
        // Chat is not on for the sender: nothing of theirs is taken.
        if !chat::admits(hub.audience, from_role) {
            return Refusal::NotAllowed.ack(client_id);
        }
        // The conversation this continues: the general one, or the pair's
        // (which may not exist yet).
        let current = if to == GENERAL_KEY {
            Some(hub.general.clone())
        } else {
            let Some(&to_role) = hub.present.get(to) else {
                return Refusal::NotAtTable.ack(client_id);
            };
            if !hub.may(from_role, to_role) {
                return Refusal::NotAllowed.ack(client_id);
            }
            hub.by_pair.get(&pair(from, to)).cloned()
        };
        if let Some(cid) = cid
            && current.as_deref() != Some(cid)
        {
            return Refusal::ConversationEnded.ack(client_id);
        }
        let sends = hub.sends.entry(from.to_owned()).or_default();
        sends.retain(|t| now.saturating_duration_since(*t) < SEND_WINDOW);
        if sends.len() >= SEND_BURST {
            let wait = SEND_WINDOW.saturating_sub(now.saturating_duration_since(sends[0]));
            return Refusal::TooFast(wait).ack(client_id);
        }
        sends.push_back(now);
        let cid = current.unwrap_or_else(|| {
            let key = pair(from, to);
            let cid = uuid::Uuid::new_v4().to_string();
            hub.conversations.insert(
                cid.clone(),
                Conversation::new(cid.clone(), key.0.clone(), key.1.clone()),
            );
            hub.by_pair.insert(key, cid.clone());
            cid
        });
        let conversation = hub.conversations.get_mut(&cid).expect("just found or made");
        let seq = conversation.next_seq;
        conversation.next_seq += 1;
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = text.len();
        conversation.messages.push_back(ChatMessage {
            id: id.clone(),
            seq,
            from: from.to_owned(),
            text,
            at,
            client_id: Some(client_id.to_owned()),
            invite,
        });
        // Writing in a conversation means having read it: everything up to
        // your own message is seen by you, dropped messages included.
        conversation.seen.insert(from.to_owned(), seq);
        conversation.evicted_unread.remove(from);
        hub.order.push_back((cid.clone(), seq));
        hub.total_messages += 1;
        hub.total_bytes += bytes;
        hub.evict(&cid);
        // Sending ends this socket's typing.
        hub.leases.remove(&socket);
        let ack = ChatAck {
            client_id: client_id.to_owned(),
            id: Some(id),
            cid: Some(cid),
            seq: Some(seq),
            ..Default::default()
        };
        let records = hub.dedupe.entry(from.to_owned()).or_default();
        records.push_back(Dedupe {
            client_id: client_id.to_owned(),
            hash,
            ack: ack.clone(),
            at: now,
        });
        while records.len() > DEDUPE_CAP {
            records.pop_front();
        }
        self.commit(hub);
        ack
    }

    /// Starts, refreshes or ends `socket`'s typing lease. One lease per
    /// socket: typing to someone new replaces it.
    pub fn typing(&self, socket: u64, from: &str, to: &str, on: bool, now: Instant) {
        let mut hub = self.hub();
        if !on {
            if hub.leases.remove(&socket).is_some() {
                self.commit(hub);
            }
            return;
        }
        let Some(&f) = hub.present.get(from) else {
            return;
        };
        if !chat::admits(hub.audience, f) {
            return;
        }
        if to != GENERAL_KEY {
            let Some(&t) = hub.present.get(to) else {
                return;
            };
            if from == to || !hub.may(f, t) {
                return;
            }
        }
        let changed = match hub.leases.get_mut(&socket) {
            Some(l) if l.to == to && l.from == from => {
                if now.saturating_duration_since(l.refreshed) < TYPING_REFRESH {
                    return;
                }
                l.refreshed = now;
                l.expires = now + TYPING_TTL;
                false
            }
            _ => {
                if hub
                    .typing_starts
                    .get(&socket)
                    .is_some_and(|t| now.saturating_duration_since(*t) < TYPING_REFRESH)
                {
                    return;
                }
                hub.typing_starts.insert(socket, now);
                hub.leases.insert(
                    socket,
                    Lease {
                        from: from.to_owned(),
                        to: to.to_owned(),
                        expires: now + TYPING_TTL,
                        refreshed: now,
                    },
                );
                true
            }
        };
        if changed {
            self.commit(hub);
        }
    }

    /// Ends a socket's typing, when it closes.
    pub fn drop_socket(&self, socket: u64) {
        self.hub().typing_starts.remove(&socket);
        self.typing(socket, "", "", false, Instant::now());
    }

    /// Records that `from` has read conversation `cid` up to `seq`.
    pub fn seen(&self, view: &mut ChatView, from: &str, cid: &str, seq: u64, now: Instant) {
        if view
            .last_seen_report
            .is_some_and(|t| now.saturating_duration_since(t) < SEEN_REFRESH)
        {
            return;
        }
        view.last_seen_report = Some(now);
        let mut hub = self.hub();
        let rules = hub.rules;
        let audience = hub.audience;
        let roles = hub.present.clone();
        let Some(c) = hub.conversations.get_mut(cid) else {
            return;
        };
        let Some(&role) = roles.get(from) else {
            return;
        };
        if !c.has(from) || !chat::admits(audience, role) {
            return;
        }
        if !c.is_general() {
            let other = c.other(from).to_owned();
            match roles.get(&other) {
                Some(&t) if chat::may_exchange(audience, role, t) && allowed(role, t, rules) => {}
                _ => return,
            }
        }
        let seq = seq.min(c.last_seq());
        if seq <= c.seen_by(from) {
            return;
        }
        c.seen.insert(from.to_owned(), seq);
        // Devices only report what they show, which is the kept log: every
        // dropped message is older, so now seen too.
        if c.messages.front().is_none_or(|m| seq >= m.seq) {
            c.evicted_unread.remove(from);
        }
        self.commit(hub);
    }

    /// Mutes (or unmutes) conversation `cid` for `from`, who must be in it
    /// and at the table. Returns whether the choice was taken.
    pub fn mute(&self, from: &str, cid: &str, on: bool) -> bool {
        let mut hub = self.hub();
        // Someone chat is not on for has no conversations to mute.
        if !hub
            .present
            .get(from)
            .is_some_and(|&role| chat::admits(hub.audience, role))
            || !hub.conversations.get(cid).is_some_and(|c| c.has(from))
        {
            return false;
        }
        let changed = if on {
            hub.muted
                .entry(from.to_owned())
                .or_default()
                .insert(cid.to_owned())
        } else {
            match hub.muted.get_mut(from) {
                Some(set) => {
                    let removed = set.remove(cid);
                    if set.is_empty() {
                        hub.muted.remove(from);
                    }
                    removed
                }
                None => false,
            }
        };
        if changed {
            self.commit(hub);
        }
        true
    }

    /// Drops expired typing leases; returns when the next one expires.
    pub fn expire(&self, now: Instant) -> Option<Instant> {
        let mut hub = self.hub();
        let before = hub.leases.len();
        hub.leases.retain(|_, l| l.expires > now);
        let changed = hub.leases.len() != before;
        // Records of people who have gone quiet, or left, go once their
        // window is over, so the hub never grows with everyone who ever sat
        // down.
        hub.dedupe.retain(|_, records| {
            records.retain(|r| now.saturating_duration_since(r.at) < DEDUPE_TTL);
            !records.is_empty()
        });
        hub.sends.retain(|_, sends| {
            sends.retain(|t| now.saturating_duration_since(*t) < SEND_WINDOW);
            !sends.is_empty()
        });
        // Wake again for whichever runs out first: a typing lease, or the
        // window of a de-duplication record or a send limit.
        let next = hub
            .leases
            .values()
            .map(|l| l.expires)
            .chain(
                hub.dedupe
                    .values()
                    .flat_map(|r| r.front().map(|r| r.at + DEDUPE_TTL)),
            )
            .chain(
                hub.sends
                    .values()
                    .flat_map(|s| s.front().map(|t| *t + SEND_WINDOW)),
            )
            .min();
        if changed {
            self.commit(hub);
        }
        next
    }

    /// What `key`'s socket (or the hosting window) should be sent now,
    /// given what `view` says it already has. The first call after a reset
    /// is a full snapshot.
    pub fn frame_for(&self, key: &str, view: &mut ChatView, now: Instant) -> ChatFrame {
        let hub = self.hub();
        let mut frame = ChatFrame {
            revision: hub.revision,
            ..ChatFrame::default()
        };
        let snapshot = !view.started;
        view.started = true;

        // Someone chat is not on for has no conversations: a snapshot says
        // so by being empty, and changes end whatever they were sent before.
        let admitted = hub.admits(key);
        let mut mine: Vec<&Conversation> = hub
            .conversations
            .values()
            .filter(|c| admitted && c.has(key))
            .collect();
        mine.sort_by(|a, b| a.cid.cmp(&b.cid));
        if snapshot {
            let conversations = snapshot_within_budget(&hub, &mine, key, SNAPSHOT_BUDGET);
            view.sent = mine
                .iter()
                .map(|c| (c.cid.clone(), sent_of(&hub, c, key)))
                .collect();
            frame.chats = Some(Chats {
                snapshot: true,
                conversations,
            });
        } else {
            let mut changed = Vec::new();
            let live: HashSet<&str> = mine.iter().map(|c| c.cid.as_str()).collect();
            for c in &mine {
                let now_sent = sent_of(&hub, c, key);
                let before = view.sent.get(&c.cid).copied();
                if before == Some(now_sent) {
                    continue;
                }
                let after = before.map_or(0, |b| b.seq);
                changed.push(ChatConversation {
                    cid: c.cid.clone(),
                    with: c.other(key).to_owned(),
                    messages: c
                        .messages
                        .iter()
                        .filter(|m| m.seq > after)
                        .map(|m| Conversation::copy_for(m, key))
                        .collect(),
                    seen_by_me: now_sent.me,
                    seen_by_them: now_sent.them,
                    unread: now_sent.unread,
                    muted: now_sent.muted,
                    ..Default::default()
                });
                view.sent.insert(c.cid.clone(), now_sent);
            }
            let ended: Vec<String> = view
                .sent
                .keys()
                .filter(|cid| !live.contains(cid.as_str()))
                .cloned()
                .collect();
            for cid in ended {
                view.sent.remove(&cid);
                changed.push(ChatConversation {
                    cid,
                    ended: true,
                    ..Default::default()
                });
            }
            if !changed.is_empty() {
                frame.chats = Some(Chats {
                    snapshot: false,
                    conversations: changed,
                });
            }
        }

        let mut typing: Vec<String> = hub
            .leases
            .values()
            .filter(|l| admitted && l.to == key && l.expires > now)
            .map(|l| l.from.clone())
            .collect();
        typing.sort();
        typing.dedup();
        if view.typing.as_ref() != Some(&typing) {
            view.typing = Some(typing.clone());
            frame.typing = Some(typing);
        }
        // Everyone else writing in the general conversation.
        let mut general_typing: Vec<String> = hub
            .leases
            .values()
            .filter(|l| admitted && l.to == GENERAL_KEY && l.from != key && l.expires > now)
            .map(|l| l.from.clone())
            .collect();
        general_typing.sort();
        general_typing.dedup();
        if view.general_typing.as_ref() != Some(&general_typing) {
            view.general_typing = Some(general_typing.clone());
            frame.general_typing = Some(general_typing);
        }
        let rules = ChatRules {
            players_may_message: hub.rules.players_may_message,
            chat: hub.access(key),
        };
        if view.rules != Some(rules) {
            view.rules = Some(rules);
            frame.rules = Some(rules);
        }
        frame
    }
}

/// What `key` is told of `c`: in the general conversation nobody is "them",
/// so nothing there is ever marked Seen.
fn sent_of(hub: &Hub, c: &Conversation, key: &str) -> Sent {
    Sent {
        seq: c.last_seq(),
        me: c.seen_by(key),
        them: if c.is_general() {
            0
        } else {
            c.seen_by(c.other(key))
        },
        unread: c.unread_for(key),
        muted: hub.is_muted(key, &c.cid),
    }
}

impl Hub {
    /// Whether chat is on for `key`. Someone the roster has not published
    /// yet has no role to judge by: they have chat only when everyone does.
    fn admits(&self, key: &str) -> bool {
        match self.present.get(key) {
            Some(&role) => chat::admits(self.audience, role),
            None => self.audience == Audience::Everyone,
        }
    }

    /// What `key`'s devices are told chat lets them do.
    fn access(&self, key: &str) -> Access {
        match self.present.get(key) {
            Some(&role) => chat::access(self.audience, role),
            None if self.audience == Audience::Everyone => Access::All,
            None => Access::Off,
        }
    }

    /// Whether `from` may message (or type to, or mark seen) `to`: chat is
    /// on for both, and the players' switch allows the pair.
    fn may(&self, from: RosterRole, to: RosterRole) -> bool {
        chat::may_exchange(self.audience, from, to) && allowed(from, to, self.rules)
    }

    /// Brings what is kept into line with chat's audience and the rules as
    /// they are now: ends every private conversation the audience does not
    /// allow, and every typing lease that no longer stands. The players'
    /// switch ends no conversation, only typing.
    fn enforce(&mut self) {
        let audience = self.audience;
        let gone: Vec<String> = self
            .conversations
            .values()
            .filter(|c| !c.is_general())
            .filter(|c| {
                !matches!(
                    (self.present.get(&c.a), self.present.get(&c.b)),
                    (Some(&a), Some(&b)) if chat::may_exchange(audience, a, b)
                )
            })
            .map(|c| c.cid.clone())
            .collect();
        for cid in gone {
            self.end(&cid);
        }
        let rules = self.rules;
        let roles = &self.present;
        self.leases
            .retain(|_, l| lease_allowed(l, roles, rules, audience));
    }

    /// Ends the general conversation and starts an empty one under a new
    /// id, read by nobody yet.
    fn restart_general(&mut self) {
        let old = std::mem::replace(&mut self.general, uuid::Uuid::new_v4().to_string());
        self.end(&old);
        self.conversations.insert(
            self.general.clone(),
            Conversation::general(self.general.clone()),
        );
    }

    fn is_muted(&self, key: &str, cid: &str) -> bool {
        self.muted.get(key).is_some_and(|set| set.contains(cid))
    }

    fn end(&mut self, cid: &str) {
        if let Some(c) = self.conversations.remove(cid) {
            self.by_pair.remove(&pair(&c.a, &c.b));
            self.total_messages -= c.messages.len();
            self.total_bytes -= c.messages.iter().map(|m| m.text.len()).sum::<usize>();
            for set in self.muted.values_mut() {
                set.remove(cid);
            }
            self.muted.retain(|_, set| !set.is_empty());
        }
    }

    /// Keeps the conversation at its cap and the table within its totals,
    /// the oldest message anywhere going first.
    fn evict(&mut self, cid: &str) {
        let present = &self.present;
        if let Some(c) = self.conversations.get_mut(cid) {
            while c.messages.len() > PER_CONVERSATION {
                let m = c.drop_oldest(present).expect("over the cap");
                self.total_messages -= 1;
                self.total_bytes -= m.text.len();
            }
        }
        while self.total_messages > MAX_MESSAGES || self.total_bytes > MAX_TEXT_BYTES {
            let Some((cid, seq)) = self.order.pop_front() else {
                break;
            };
            let Some(c) = self.conversations.get_mut(&cid) else {
                continue;
            };
            if c.messages.front().is_some_and(|m| m.seq == seq) {
                let m = c.drop_oldest(present).expect("checked");
                self.total_messages -= 1;
                self.total_bytes -= m.text.len();
            }
        }
        // The order list may hold entries already dropped by the per
        // conversation cap or a conversation ending; keep it from growing.
        if self.order.len() > 2 * MAX_MESSAGES {
            let live: HashSet<(String, u64)> = self
                .conversations
                .values()
                .flat_map(|c| c.messages.iter().map(|m| (c.cid.clone(), m.seq)))
                .collect();
            self.order.retain(|e| live.contains(e));
        }
    }
}

/// A person's whole set of conversations, newest messages kept first when
/// the serialized whole would pass `budget`.
fn snapshot_within_budget(
    hub: &Hub,
    mine: &[&Conversation],
    key: &str,
    budget: usize,
) -> Vec<ChatConversation> {
    let mut out: Vec<ChatConversation> = mine
        .iter()
        .map(|c| {
            let sent = sent_of(hub, c, key);
            ChatConversation {
                cid: c.cid.clone(),
                with: c.other(key).to_owned(),
                messages: c
                    .messages
                    .iter()
                    .map(|m| Conversation::copy_for(m, key))
                    .collect(),
                seen_by_me: sent.me,
                seen_by_them: sent.them,
                unread: sent.unread,
                muted: sent.muted,
                ..Default::default()
            }
        })
        .collect();
    let size = |m: &ChatMessage| serde_json::to_string(m).map_or(0, |s| s.len() + 1);
    let mut total: usize = out
        .iter()
        .map(|c| 160 + c.messages.iter().map(size).sum::<usize>())
        .sum();
    while total > budget {
        // Drop the oldest message of the longest conversation.
        let Some(c) = out.iter_mut().max_by_key(|c| c.messages.len()) else {
            break;
        };
        if c.messages.is_empty() {
            break;
        }
        let m = c.messages.remove(0);
        total -= size(&m);
        c.trimmed = true;
    }
    out
}

#[cfg(test)]
mod audience_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::table::share::roster::RosterState;

    /// `send` with its message spelled out, for short tests.
    trait Post {
        #[allow(clippy::too_many_arguments)]
        fn post(
            &self,
            socket: u64,
            from: &str,
            to: &str,
            cid: Option<&str>,
            client_id: &str,
            text: &str,
            now: Instant,
            at: u64,
        ) -> ChatAck;
    }

    impl Post for MessageHub {
        fn post(
            &self,
            socket: u64,
            from: &str,
            to: &str,
            cid: Option<&str>,
            client_id: &str,
            text: &str,
            now: Instant,
            at: u64,
        ) -> ChatAck {
            self.send(
                socket,
                from,
                Outgoing {
                    to,
                    cid,
                    client_id,
                    text,
                    invite: None,
                },
                now,
                at,
            )
        }
    }

    fn entry(key: &str, role: RosterRole) -> RosterEntry {
        RosterEntry {
            key: key.into(),
            name: key.into(),
            role,
            state: RosterState::Active,
            away_since: None,
        }
    }

    fn table() -> MessageHub {
        let hub = MessageHub::default();
        hub.set_present(&[
            entry(HOST_KEY, RosterRole::Host),
            entry("player:a", RosterRole::Player),
            entry("player:b", RosterRole::Player),
            entry("guest:c", RosterRole::Guest),
        ]);
        hub
    }

    fn send(hub: &MessageHub, from: &str, to: &str, id: &str, text: &str) -> ChatAck {
        hub.post(1, from, to, None, id, text, Instant::now(), 1)
    }

    /// The conversations with people, the general one left out.
    fn people(chats: Chats) -> Vec<ChatConversation> {
        chats
            .conversations
            .into_iter()
            .filter(|c| c.with != GENERAL_KEY)
            .collect()
    }

    /// The general conversation as a fresh snapshot shows it to `key`.
    fn general_for(hub: &MessageHub, key: &str, now: Instant) -> ChatConversation {
        hub.frame_for(key, &mut ChatView::default(), now)
            .chats
            .expect("a snapshot")
            .conversations
            .into_iter()
            .find(|c| c.with == GENERAL_KEY)
            .expect("the general conversation is in every snapshot")
    }

    #[test]
    fn text_is_trimmed_and_bounded() {
        assert_eq!(clean_text("  hi \n").as_deref(), Some("hi"));
        assert_eq!(clean_text("   "), None);
        assert_eq!(clean_text("a\u{0007}b"), None);
        assert_eq!(
            clean_text("line\nnext\tcol").as_deref(),
            Some("line\nnext\tcol")
        );
        assert!(clean_text(&"x".repeat(TEXT_MAX_CHARS)).is_some());
        assert!(clean_text(&"x".repeat(TEXT_MAX_CHARS + 1)).is_none());
        // 500 four-byte emoji are 2,000 bytes: allowed. 501 are not.
        assert!(clean_text(&"😀".repeat(500)).is_some());
        assert!(clean_text(&"😀".repeat(501)).is_none());
        // Padding does not count, and is not stored.
        let padded = format!("{}hi{}", " ".repeat(5000), " ".repeat(5000));
        assert_eq!(clean_text(&padded).as_deref(), Some("hi"));
    }

    #[test]
    fn messages_reach_only_the_two_people() {
        let hub = table();
        let ack = send(&hub, "player:a", "player:b", "m1", "hello");
        assert!(ack.error.is_none(), "{ack:?}");
        let now = Instant::now();
        let mut a = ChatView::default();
        let mut b = ChatView::default();
        let mut c = ChatView::default();
        let fa = hub.frame_for("player:a", &mut a, now);
        let fb = hub.frame_for("player:b", &mut b, now);
        let fc = hub.frame_for("guest:c", &mut c, now);
        let mine = people(fa.chats.unwrap()).remove(0);
        assert_eq!(mine.with, "player:b");
        assert_eq!(mine.messages[0].client_id.as_deref(), Some("m1"));
        let theirs = people(fb.chats.unwrap()).remove(0);
        assert_eq!(theirs.messages[0].text, "hello");
        assert_eq!(
            theirs.messages[0].client_id, None,
            "only the sender sees its client id"
        );
        assert!(people(fc.chats.unwrap()).is_empty());
        // Nothing changed for c: its next frame is empty.
        send(&hub, "player:a", "player:b", "m2", "again");
        assert!(hub.frame_for("guest:c", &mut c, now).is_empty());
        let next = hub.frame_for("player:b", &mut b, now).chats.unwrap();
        assert!(!next.snapshot);
        assert_eq!(next.conversations[0].messages.len(), 1);
        assert_eq!(next.conversations[0].messages[0].seq, 2);
    }

    #[test]
    fn resends_are_posted_once_and_conflicts_refused() {
        let hub = table();
        let first = send(&hub, "player:a", HOST_KEY, "m1", "hi");
        let again = send(&hub, "player:a", HOST_KEY, "m1", "hi");
        assert_eq!(first, again);
        assert_eq!(
            send(&hub, "player:a", HOST_KEY, "m1", "different")
                .error
                .as_deref(),
            Some("conflict")
        );
    }

    #[test]
    fn dedupe_outlasts_everything_the_send_limit_allows() {
        let hub = table();
        let start = Instant::now();
        let lost = hub.post(1, "player:a", HOST_KEY, None, "lost", "first", start, 1);
        // Another socket of the same person sends as fast as allowed for the
        // whole retry window.
        let mut t = start;
        let mut n = 0;
        while t.duration_since(start) < Duration::from_secs(170) {
            t += Duration::from_millis(1000);
            let ack = hub.post(
                2,
                "player:a",
                HOST_KEY,
                None,
                &format!("x{n}"),
                "more",
                t,
                1,
            );
            if ack.error.is_none() {
                n += 1;
            }
        }
        assert!(n > 160, "{n} sends");
        let resent = hub.post(1, "player:a", HOST_KEY, None, "lost", "first", t, 1);
        assert_eq!(resent, lost);
    }

    #[test]
    fn toggling_typing_cannot_flood_the_table() {
        let hub = table();
        let now = Instant::now();
        let start = *hub.subscribe().borrow();
        for _ in 0..50 {
            hub.typing(7, "player:a", "player:b", true, now);
            hub.typing(7, "player:a", "player:b", false, now);
            hub.typing(7, "player:a", "guest:c", true, now);
        }
        let changes = *hub.subscribe().borrow() - start;
        assert!(
            changes <= 3,
            "{changes} changes from one socket in one second"
        );
        // A second later it may start again.
        hub.typing(7, "player:a", "player:b", true, now + TYPING_REFRESH);
        let mut b = ChatView::default();
        assert_eq!(
            hub.frame_for("player:b", &mut b, now + TYPING_REFRESH)
                .typing,
            Some(vec!["player:a".to_owned()])
        );
    }

    #[test]
    fn records_of_people_who_left_are_pruned() {
        let hub = table();
        let start = Instant::now();
        hub.post(1, "guest:c", HOST_KEY, None, "m1", "bye", start, 1);
        assert!(!hub.hub().dedupe.is_empty());
        hub.set_present(&[entry(HOST_KEY, RosterRole::Host)]);
        hub.expire(start + DEDUPE_TTL);
        let h = hub.hub();
        assert!(h.dedupe.is_empty(), "dedupe records outlived their window");
        assert!(h.sends.is_empty(), "send buckets outlived their window");
    }

    #[test]
    fn the_hosting_window_misses_nothing_between_snapshot_and_changes() {
        let hub = table();
        let now = Instant::now();
        // A conversation starts and is in the snapshot...
        let cid = send(&hub, "player:a", HOST_KEY, "m1", "hi").cid.unwrap();
        let snap = hub.host_snapshot(now).chats.unwrap();
        assert!(snap.snapshot);
        assert!(snap.conversations.iter().any(|c| c.cid == cid));
        // ...and ends before the change publisher has looked: its end is
        // still announced, because both share one cursor.
        hub.set_present(&[entry(HOST_KEY, RosterRole::Host)]);
        let changes = hub.host_changes(now).chats.unwrap();
        assert!(
            changes
                .conversations
                .iter()
                .any(|c| c.ended && c.cid == cid)
        );
    }

    #[test]
    fn clean_up_wakes_when_a_record_expires() {
        let hub = table();
        let now = Instant::now();
        send(&hub, "player:a", HOST_KEY, "m1", "hi");
        let next = hub.expire(now).expect("a wake is due");
        assert!(next <= now + DEDUPE_TTL);
    }

    #[test]
    fn frames_carry_the_revision_of_the_state_they_show() {
        let hub = table();
        let before = hub.frame_for(HOST_KEY, &mut ChatView::default(), Instant::now());
        send(&hub, "player:a", HOST_KEY, "m1", "hi");
        let after = hub.frame_for(HOST_KEY, &mut ChatView::default(), Instant::now());
        assert!(after.revision > before.revision);
        assert_eq!(people(after.chats.unwrap())[0].messages.len(), 1);
    }

    #[test]
    fn the_send_limit_is_per_person_across_sockets() {
        let hub = table();
        let now = Instant::now();
        for i in 0..SEND_BURST {
            let ack = hub.post(
                i as u64,
                "player:a",
                HOST_KEY,
                None,
                &format!("m{i}"),
                "x",
                now,
                1,
            );
            assert!(ack.error.is_none());
        }
        let ack = hub.post(9, "player:a", HOST_KEY, None, "late", "x", now, 1);
        assert_eq!(ack.error.as_deref(), Some("too fast"));
        assert!(ack.retry_after.unwrap() > 0);
    }

    #[test]
    fn the_switch_governs_players_but_never_the_gm() {
        let hub = table();
        hub.set_rules(MessageRules {
            players_may_message: false,
        });
        assert_eq!(
            send(&hub, "player:a", "player:b", "m1", "psst")
                .error
                .as_deref(),
            Some("not allowed")
        );
        assert!(
            send(&hub, "player:a", HOST_KEY, "m2", "hi GM")
                .error
                .is_none()
        );
        assert!(send(&hub, HOST_KEY, "guest:c", "m3", "hi").error.is_none());
        // Typing follows the matrix too.
        hub.typing(5, "player:a", "player:b", true, Instant::now());
        let mut b = ChatView::default();
        assert_eq!(
            hub.frame_for("player:b", &mut b, Instant::now()).typing,
            Some(vec![])
        );
    }

    #[test]
    fn leaving_ends_conversations_and_their_late_resends() {
        let hub = table();
        let ack = send(&hub, "player:a", "guest:c", "m1", "bye soon");
        let cid = ack.cid.unwrap();
        let mut a = ChatView::default();
        hub.frame_for("player:a", &mut a, Instant::now());
        // c leaves the roster.
        hub.set_present(&[
            entry(HOST_KEY, RosterRole::Host),
            entry("player:a", RosterRole::Player),
        ]);
        let ended = hub
            .frame_for("player:a", &mut a, Instant::now())
            .chats
            .unwrap();
        assert!(ended.conversations[0].ended);
        assert_eq!(ended.conversations[0].cid, cid);
        // c comes back (a new seat, same key for this test): a resend naming
        // the old conversation is refused rather than landing in a new one.
        hub.set_present(&[
            entry(HOST_KEY, RosterRole::Host),
            entry("player:a", RosterRole::Player),
            entry("guest:c", RosterRole::Guest),
        ]);
        let late = hub.post(
            1,
            "player:a",
            "guest:c",
            Some(&cid),
            "m9",
            "still there?",
            Instant::now(),
            1,
        );
        assert_eq!(late.error.as_deref(), Some("conversation ended"));
        assert_eq!(
            send(&hub, "player:a", "player:z", "m10", "who?")
                .error
                .as_deref(),
            Some("not at the table")
        );
        assert_eq!(
            send(&hub, "player:z", "player:a", "m11", "me")
                .error
                .as_deref(),
            Some("not ready")
        );
    }

    #[test]
    fn a_snapshot_is_the_whole_set_even_when_empty() {
        let hub = table();
        let mut v = ChatView::default();
        let first = hub.frame_for("player:a", &mut v, Instant::now());
        let chats = first.chats.unwrap();
        assert!(chats.snapshot);
        // Only the general conversation, with nothing said in it yet: the
        // device learns its id, and that this table has one.
        assert_eq!(chats.conversations.len(), 1);
        assert_eq!(chats.conversations[0].with, GENERAL_KEY);
        assert!(chats.conversations[0].messages.is_empty());
        assert!(!chats.conversations[0].muted);
        assert_eq!(first.typing, Some(vec![]));
        assert_eq!(first.general_typing, Some(vec![]));
        assert_eq!(
            first.rules,
            Some(ChatRules {
                players_may_message: true,
                chat: Access::All,
            })
        );
        assert!(hub.frame_for("player:a", &mut v, Instant::now()).is_empty());
    }

    #[test]
    fn typing_is_per_socket_and_reaches_only_the_recipient() {
        let hub = table();
        let now = Instant::now();
        hub.typing(1, "player:a", "player:b", true, now);
        hub.typing(2, "player:a", "player:b", true, now);
        let mut b = ChatView::default();
        let mut c = ChatView::default();
        let mut a = ChatView::default();
        assert_eq!(
            hub.frame_for("player:b", &mut b, now).typing,
            Some(vec!["player:a".into()])
        );
        assert_eq!(hub.frame_for("guest:c", &mut c, now).typing, Some(vec![]));
        assert_eq!(hub.frame_for("player:a", &mut a, now).typing, Some(vec![]));
        // One tab stops: the other still types.
        hub.typing(1, "", "", false, now);
        assert!(hub.frame_for("player:b", &mut b, now).typing.is_none());
        // The other socket closes: nobody types.
        hub.drop_socket(2);
        assert_eq!(hub.frame_for("player:b", &mut b, now).typing, Some(vec![]));
        // Leases expire.
        hub.typing(3, "player:a", "player:b", true, now);
        assert!(hub.expire(now + TYPING_TTL / 2).is_some());
        assert!(hub.expire(now + TYPING_TTL).is_none());
        hub.frame_for("player:b", &mut b, now + TYPING_TTL);
        assert_eq!(
            hub.frame_for("player:b", &mut b, now + TYPING_TTL).typing,
            None
        );
        // A send ends the sending socket's lease.
        hub.typing(4, "player:a", "player:b", true, now);
        assert_eq!(
            hub.frame_for("player:b", &mut b, now).typing,
            Some(vec!["player:a".to_owned()])
        );
        hub.post(4, "player:a", "player:b", None, "s1", "done", now, 1);
        assert_eq!(hub.frame_for("player:b", &mut b, now).typing, Some(vec![]));
    }

    #[test]
    fn seen_moves_forward_reaches_both_sides_and_is_clamped() {
        let hub = table();
        let cid = send(&hub, "player:a", "player:b", "m1", "one").cid.unwrap();
        send(&hub, "player:a", "player:b", "m2", "two");
        let now = Instant::now();
        let mut a = ChatView::default();
        let mut b = ChatView::default();
        let snap = hub.frame_for("player:b", &mut b, now).chats.unwrap();
        assert_eq!(people(snap)[0].seen_by_me, 0);
        hub.frame_for("player:a", &mut a, now);
        let mut reader = ChatView::default();
        hub.seen(&mut reader, "player:b", &cid, 99, now);
        let to_a = hub.frame_for("player:a", &mut a, now).chats.unwrap();
        assert_eq!(
            to_a.conversations[0].seen_by_them, 2,
            "clamped to the latest"
        );
        let to_b = hub.frame_for("player:b", &mut b, now).chats.unwrap();
        assert_eq!(to_b.conversations[0].seen_by_me, 2);
        // Backwards is ignored; a stranger cannot mark it.
        hub.seen(
            &mut ChatView::default(),
            "player:b",
            &cid,
            1,
            now + Duration::from_secs(2),
        );
        hub.seen(&mut ChatView::default(), "guest:c", &cid, 2, now);
        assert!(hub.frame_for("player:a", &mut a, now).is_empty());
    }

    #[test]
    fn unread_counts_survive_dropped_messages() {
        let hub = table();
        let mut t = Instant::now();
        // b writes 60, then a replies 60: b's early messages are dropped by
        // the 100-message cap while a has read none of them.
        let mut cid = String::new();
        // b writes 120: the first 20 are dropped by the 100-message cap
        // while a has read none of them.
        let from_b = |hub: &MessageHub, t, i: &str| {
            hub.post(1, "player:b", "player:a", None, i, "from b", t, 1)
        };
        for i in 0..120 {
            t += Duration::from_secs(2);
            cid = from_b(&hub, t, &format!("b{i}")).cid.unwrap();
        }
        let unread = |hub: &MessageHub, t| {
            people(
                hub.frame_for("player:a", &mut ChatView::default(), t)
                    .chats
                    .unwrap(),
            )
            .remove(0)
        };
        let c = unread(&hub, t);
        assert_eq!(c.messages.len(), PER_CONVERSATION);
        assert_eq!(c.unread, 120, "a has read none of the 120 from b");
        // Reading what is shown clears it all.
        hub.seen(&mut ChatView::default(), "player:a", &cid, 120, t);
        assert_eq!(unread(&hub, t).unread, 0);
        // More arrive and are dropped unread; replying counts as reading.
        for i in 0..110 {
            t += Duration::from_secs(2);
            from_b(&hub, t, &format!("c{i}"));
        }
        assert_eq!(unread(&hub, t).unread, 110);
        t += Duration::from_secs(2);
        hub.post(2, "player:a", "player:b", None, "reply", "ok!", t, 1);
        assert_eq!(unread(&hub, t).unread, 0);
    }

    #[test]
    fn memory_and_snapshots_stay_within_their_caps() {
        let hub = MessageHub::default();
        let mut roster = vec![entry(HOST_KEY, RosterRole::Host)];
        for i in 0..40 {
            roster.push(entry(&format!("player:{i}"), RosterRole::Player));
        }
        hub.set_present(&roster);
        let big = "😀".repeat(500);
        let mut t = Instant::now();
        for round in 0..150 {
            for i in 0..40 {
                t += Duration::from_millis(1200);
                let ack = hub.post(
                    i,
                    &format!("player:{i}"),
                    HOST_KEY,
                    None,
                    &format!("r{round}-{i}"),
                    &big,
                    t,
                    1,
                );
                assert!(ack.error.is_none(), "{ack:?}");
            }
        }
        {
            let h = hub.hub();
            assert!(h.total_messages <= MAX_MESSAGES);
            assert!(h.total_bytes <= MAX_TEXT_BYTES);
            assert!(
                h.conversations
                    .values()
                    .all(|c| c.messages.len() <= PER_CONVERSATION)
            );
        }
        let snap = hub
            .frame_for(HOST_KEY, &mut ChatView::default(), t)
            .chats
            .unwrap();
        let size = serde_json::to_string(&snap).unwrap().len();
        assert!(size <= SNAPSHOT_BUDGET, "{size}");
        assert!(snap.conversations.iter().any(|c| c.trimmed));
    }

    #[test]
    fn the_general_conversation_reaches_everyone_and_nobody_is_shown_seen() {
        let hub = table();
        let now = Instant::now();
        let ack = send(&hub, "player:a", GENERAL_KEY, "g1", "hello all");
        assert!(ack.error.is_none(), "{ack:?}");
        let cid = ack.cid.clone().unwrap();
        for key in [HOST_KEY, "player:b", "guest:c"] {
            let general = general_for(&hub, key, now);
            assert_eq!(general.cid, cid);
            assert_eq!(general.messages[0].text, "hello all");
            assert_eq!(general.messages[0].client_id, None);
            assert_eq!(general.unread, 1, "{key}");
        }
        // The writer has read their own words, and sees their client id.
        let mine = general_for(&hub, "player:a", now);
        assert_eq!(mine.unread, 0);
        assert_eq!(mine.messages[0].client_id.as_deref(), Some("g1"));
        // Reading is per person, and the writer is never told "Seen".
        let mut a = ChatView::default();
        hub.frame_for("player:a", &mut a, now);
        hub.seen(&mut ChatView::default(), "player:b", &cid, 1, now);
        assert!(hub.frame_for("player:a", &mut a, now).is_empty());
        let b = general_for(&hub, "player:b", now);
        assert_eq!(b.seen_by_me, 1);
        assert_eq!(b.seen_by_them, 0);
        assert_eq!(b.unread, 0);
        // The switch is about players writing to each other, not the table.
        hub.set_rules(MessageRules {
            players_may_message: false,
        });
        assert!(
            send(&hub, "guest:c", GENERAL_KEY, "g2", "still here")
                .error
                .is_none()
        );
        // Someone not at the table is not in it.
        assert_eq!(
            send(&hub, "player:z", GENERAL_KEY, "g3", "hi")
                .error
                .as_deref(),
            Some("not ready")
        );
        hub.seen(&mut ChatView::default(), "player:z", &cid, 2, now);
        assert!(!hub.mute("player:z", &cid, true));
    }

    #[test]
    fn arriving_starts_the_general_conversation_read_and_leaving_takes_your_marks() {
        let hub = table();
        let now = Instant::now();
        send(&hub, HOST_KEY, GENERAL_KEY, "g1", "welcome");
        let cid = send(&hub, HOST_KEY, GENERAL_KEY, "g2", "sit down")
            .cid
            .unwrap();
        // d arrives: the words are there to read, none of them unread.
        let mut roster = vec![
            entry(HOST_KEY, RosterRole::Host),
            entry("player:a", RosterRole::Player),
            entry("player:b", RosterRole::Player),
            entry("guest:c", RosterRole::Guest),
            entry("player:d", RosterRole::Player),
        ];
        hub.set_present(&roster);
        let d = general_for(&hub, "player:d", now);
        assert_eq!(d.messages.len(), 2);
        assert_eq!(d.unread, 0);
        assert_eq!(d.seen_by_me, 2);
        // a was there for both, has read neither, and mutes it: their own
        // affair.
        assert!(hub.mute("player:a", &cid, true));
        let a = general_for(&hub, "player:a", now);
        assert!(a.muted);
        assert_eq!(a.unread, 2);
        assert!(!general_for(&hub, "player:b", now).muted);
        // a leaves and comes back: reading from here, no longer muted, and
        // it is the same conversation, which never ends.
        roster.retain(|e| e.key != "player:a");
        hub.set_present(&roster);
        send(&hub, HOST_KEY, GENERAL_KEY, "g3", "where did a go");
        roster.push(entry("player:a", RosterRole::Player));
        hub.set_present(&roster);
        let a = general_for(&hub, "player:a", now);
        assert_eq!(a.cid, cid);
        assert_eq!(a.messages.len(), 3);
        assert_eq!(a.unread, 0);
        assert!(!a.muted);
    }

    #[test]
    fn muting_is_per_person_shows_in_frames_and_ends_with_the_conversation() {
        let hub = table();
        let now = Instant::now();
        let cid = send(&hub, "player:a", "player:b", "m1", "hi").cid.unwrap();
        let mut a = ChatView::default();
        let mut b = ChatView::default();
        hub.frame_for("player:a", &mut a, now);
        hub.frame_for("player:b", &mut b, now);
        // A stranger to the conversation cannot mute it; b can, and only b
        // hears of it.
        assert!(!hub.mute("guest:c", &cid, true));
        assert!(!hub.mute("player:b", "no-such-conversation", true));
        assert!(hub.mute("player:b", &cid, true));
        assert!(hub.frame_for("player:a", &mut a, now).is_empty());
        let change = hub.frame_for("player:b", &mut b, now).chats.unwrap();
        assert!(!change.snapshot);
        assert_eq!(change.conversations.len(), 1);
        assert!(change.conversations[0].muted);
        assert!(change.conversations[0].messages.is_empty());
        // Muting again is nothing new; unmuting shows.
        assert!(hub.mute("player:b", &cid, true));
        assert!(hub.frame_for("player:b", &mut b, now).is_empty());
        assert!(hub.mute("player:b", &cid, false));
        let change = hub.frame_for("player:b", &mut b, now).chats.unwrap();
        assert!(!change.conversations[0].muted);
        // A mute goes with its conversation when that ends.
        assert!(hub.mute("player:b", &cid, true));
        hub.set_present(&[
            entry(HOST_KEY, RosterRole::Host),
            entry("player:b", RosterRole::Player),
            entry("guest:c", RosterRole::Guest),
        ]);
        assert!(
            hub.hub().muted.is_empty(),
            "a mute outlived its conversation"
        );
    }

    #[test]
    fn general_typing_reaches_everyone_but_the_writer() {
        let hub = table();
        let now = Instant::now();
        hub.typing(1, "player:a", GENERAL_KEY, true, now);
        hub.typing(2, "player:z", GENERAL_KEY, true, now);
        let mut a = ChatView::default();
        let mut b = ChatView::default();
        let fb = hub.frame_for("player:b", &mut b, now);
        assert_eq!(fb.general_typing, Some(vec!["player:a".to_owned()]));
        assert_eq!(fb.typing, Some(vec![]), "not to b in particular");
        assert_eq!(
            hub.frame_for("player:a", &mut a, now).general_typing,
            Some(vec![])
        );
        // Turning the players' switch off ends nothing here.
        hub.set_rules(MessageRules {
            players_may_message: false,
        });
        let after_switch = hub.frame_for("player:b", &mut b, now);
        assert!(after_switch.rules.is_some());
        assert!(after_switch.general_typing.is_none());
        // Leaving the table does.
        hub.set_present(&[
            entry(HOST_KEY, RosterRole::Host),
            entry("player:b", RosterRole::Player),
        ]);
        assert_eq!(
            hub.frame_for("player:b", &mut b, now).general_typing,
            Some(vec![])
        );
    }

    #[test]
    fn dropped_general_messages_stay_unread_for_everyone_who_missed_them() {
        let hub = table();
        let mut t = Instant::now();
        for i in 0..110 {
            t += Duration::from_secs(2);
            let ack = hub.post(
                1,
                HOST_KEY,
                GENERAL_KEY,
                None,
                &format!("g{i}"),
                "news",
                t,
                1,
            );
            assert!(ack.error.is_none(), "{ack:?}");
        }
        let b = general_for(&hub, "player:b", t);
        assert_eq!(b.messages.len(), PER_CONVERSATION);
        assert_eq!(b.unread, 110);
        assert_eq!(general_for(&hub, "guest:c", t).unread, 110);
        assert_eq!(general_for(&hub, HOST_KEY, t).unread, 0);
    }
}
