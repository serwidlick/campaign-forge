//! The GM's table server: a small HTTP API on the local network that hands
//! players the shared parts of the open campaign.
//!
//! ```text
//! GET  /api/table                       who is hosting what (no auth; the
//!                                       players' names only with a session)
//! GET  /api/host-proof?nonce=<hex>      the host signs which table and run
//!                                       this is (no auth, see `proof`)
//! POST /api/join   {name, liveProtocol, code or device proof} -> {token, info}
//! GET  /api/elements                    shared summaries
//! GET  /api/elements/{id}               one shared element
//! GET  /api/assets/{*path}              a shared map image
//! POST /api/search {query}              shared pages with these words in them
//! PATCH /api/elements/{id}/sheet        the owner of a character edits its sheet
//! PUT   /api/elements/{id}/sheet        legacy clients, merge unambiguous edits only
//! POST /api/notes  {name, body}         a player writes a note into the campaign
//! PUT  /api/notes/{id}                  the author changes or shares a note
//! DELETE /api/notes/{id}                the author deletes a note
//! POST /api/theories                    start the players' theory board
//! POST /api/theories/{id}/edits {op}    a player edits it (see `theories`)
//! POST /api/live/ticket                 mint a single-use WebSocket ticket
//! POST /api/screen/v3/preflight         read the required playback revision
//! POST /api/screen/v3/pair              request GM approval for one display
//! POST /api/screen/v3/poll              acknowledge and refresh the presentation
//! POST /api/screen/v3/frame             fetch only this TV's approved pixels
//! GET  /api/live                        upgrade to the live table WebSocket
//!                                       (two-way: devices send messages,
//!                                       typing and seen marks on it; see
//!                                       `messages`)
//!
//! POST /api/gm/call {command, args}     a GM's device: run any storage command
//! GET  /api/gm/assets/{*path}           a GM's device: any asset
//! POST /api/gm/preview-asset            a GM's device: an asset as seen by a player
//! POST /api/gm/v3/screen-asset          a GM's device: one current display resource
//! POST /api/gm/upload/{kind}?id&name    a GM's device: import a file's bytes
//! ```
//!
//! The same server also serves a small web page at `/` so a phone or
//! tablet can sit at the table from its browser, with the same API.
//!
//! The host checks the live protocol and join code or paired-device proof
//! (a broadcast table takes a new device's key alone, see [`EasyJoin`])
//! before issuing a session token. Protected HTTP requests use that bearer.
//! Each WebSocket authenticates with a single-use ticket. GM-only commands
//! additionally check the device's current role.

mod live;
mod rate;
use live::{Tickets, issue_ticket, load_tls, upgrade};
pub mod games;
pub use games::GamesHub;
pub mod messages;
pub use messages::MessageHub;
pub mod rolls;
pub use rolls::RollHub;
mod roster;
pub(super) mod screen;
mod search;
mod stash;
pub(super) mod theories;
use roster::ROSTER_GRACE;
pub use roster::RosterHub;
pub mod safety;
pub use safety::SafetyHub;
pub mod safety_rounds;
pub use safety_rounds::RoundHub;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::prelude::*;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

use crate::identity;
use crate::storage::{AppState, DiskChanges, Element, ElementSummary, MAX_DOCUMENT_BYTES};

use super::discovery;
use super::gm;
use super::players;
use super::proof::{self, HostIdentity, HostProof};
use super::recovery::{self, Recovery};
use super::share::{self, Viewer};

pub(super) const LIVE_PROTOCOL: &str = "table.ws.v1";

/// Sent to players once the GM has stopped hosting.
pub const CLOSED_MESSAGE: &str = "the GM ended the table";

/// What a player learns about the table on joining.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    #[serde(default)]
    pub playback_revision: Option<u32>,
    #[serde(default)]
    pub map_fog_v1: bool,
    /// The host keeps secrets and shows them only to those who learned them.
    #[serde(default)]
    pub secrets_v1: bool,
    /// This host keeps private relations from players. A joined GM may only
    /// write them when it does.
    #[serde(default)]
    pub relations_v1: bool,
    /// Players never receive a quest's `status`, so a GM may set one.
    #[serde(default)]
    pub quest_status_v1: bool,
    /// This host answers the stash commands of a second GM.
    #[serde(default)]
    pub party_stash_v1: bool,
    /// The host answers `POST /api/search`.
    #[serde(default)]
    pub search_v1: bool,
    #[serde(default)]
    pub live_protocol: Option<String>,
    pub name: String,
    #[serde(default)]
    pub system: Option<String>,
    /// The campaign's calendar setting, passed through verbatim.
    #[serde(default)]
    pub calendar: Option<Value>,
    pub version: u64,
    /// The campaign's paired players, so a sheet's owner id can be shown
    /// as a name. Names only; devices stay with the GM.
    #[serde(default)]
    pub players: Vec<PlayerName>,
    /// Broadcast: a new device may sit down without the code. A hint for
    /// the join form; the join itself decides.
    #[serde(default)]
    pub open: bool,
    /// New each time hosting starts. A device whose seat is gone while the
    /// run is the same was sent away; another run is a restart. Missing on
    /// older hosts.
    #[serde(default)]
    pub run: Option<String>,
    /// The same for as long as this host serves this campaign.
    #[serde(default)]
    pub table: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerName {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    #[serde(skip)]
    pub(super) playback_revision: Option<u32>,
    #[serde(skip)]
    pub map_fog_v1: bool,
    /// The device's app can show the theory board.
    #[serde(skip)]
    pub(super) theories_v1: bool,
    /// Its app has the pause button and shows pauses.
    pub safety_v1: bool,
    /// Its app can answer roll requests.
    #[serde(skip)]
    pub(super) rolls_v1: bool,
    /// Whoever joined on this device entered the join code.
    #[serde(skip)]
    pub(super) entered_code: bool,
    pub name: String,
    pub joined_at: String,
    pub last_seen: String,
    /// Public management handle. Older GM clients read the wire field "token".
    #[serde(rename = "token")]
    pub connection_id: String,
    /// Present when the app joined (a browser joins without a key).
    pub device: Option<ConnectedDevice>,
    /// Set once the device is paired with a player in the campaign.
    pub player_id: Option<String>,
    /// The paired player is a GM: this connection gets the GM API.
    pub gm: bool,
    /// At least one live socket is open for this seat right now.
    pub online: bool,
    /// Live-socket accounting, kept under the same lock as the seat so a
    /// removed seat takes its presence with it.
    #[serde(skip)]
    pub(super) presence: Presence,
    /// Opaque id the public roster uses for a guest seat. Never the bearer
    /// token or the management `connection_id`.
    #[serde(skip)]
    pub(super) roster_key: String,
    /// Bumped whenever this seat becomes someone else (pairing), under the
    /// seats lock. Message commands carry the epoch their device last saw,
    /// and a stale one is refused, so nothing is ever sent as the wrong
    /// person.
    #[serde(skip)]
    pub epoch: u64,
}

/// Live sockets for one seat, and when they came and went.
#[derive(Debug, Clone, Default)]
pub(super) struct Presence {
    pub sockets: u32,
    pub first_connected: Option<Instant>,
    /// When its newest socket opened.
    pub last_opened: Option<Instant>,
    pub last_closed: Option<Instant>,
    /// When the device reported going idle (Unix ms); `None` while in use.
    pub away_since: Option<u64>,
}

impl Player {
    /// Whether this seat still holds its name: heard from recently (an HTTP
    /// request or a heartbeat), a socket open, or a socket closed within the
    /// roster's grace period. A name is never released before the roster
    /// stops showing it.
    fn holds_name(&self, now: Instant, grace: Duration) -> bool {
        let cutoff = chrono::Utc::now() - SEAT_TIMEOUT;
        let heard_from = chrono::DateTime::parse_from_rfc3339(&self.last_seen)
            .is_ok_and(|t| t.with_timezone(&chrono::Utc) >= cutoff);
        heard_from
            || self.presence.sockets > 0
            || self
                .presence
                .last_closed
                .is_some_and(|closed| now.saturating_duration_since(closed) < grace)
    }

    /// Whether a socket was opened for this seat after `since`.
    pub(super) fn connected_since(&self, since: Instant) -> bool {
        self.presence.last_opened.is_some_and(|at| at > since)
    }

    fn roster_seat(&self) -> share::RosterSeat {
        share::RosterSeat {
            roster_key: self.roster_key.clone(),
            name: self.name.clone(),
            player_id: self.player_id.clone(),
            fingerprint: self.device.as_ref().map(|d| d.fingerprint.clone()),
            sockets: self.presence.sockets,
            first_connected: self.presence.first_connected,
            last_closed: self.presence.last_closed,
            away_since: self.presence.away_since,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedDevice {
    pub fingerprint: String,
    pub public_key: String,
    pub label: String,
    /// The phone app. Its seat never gets GM rights, whoever it belongs to.
    pub player_app: bool,
}

/// Proof that the joining app holds a device key: a signature over a nonce
/// this server handed out moments ago.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceProof {
    pub public_key: String,
    #[serde(default)]
    pub label: String,
    pub nonce: String,
    pub signature: String,
    /// The phone app says so. Older versions of it do not.
    #[serde(default)]
    pub player_app: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Challenge {
    pub nonce: String,
}

/// How long a challenge nonce stays valid.
const CHALLENGE_TTL: Duration = Duration::from_secs(120);

/// Wrong join codes one address may send before it is locked out, and for
/// how long. Six digits are a million codes; at LAN speed that is minutes
/// of guessing unless each miss costs something.
const CODE_ATTEMPTS: u32 = 5;
const CODE_LOCKOUT: Duration = Duration::from_secs(60);
/// An address's misses are forgotten after this long without another.
const CODE_MEMORY: Duration = Duration::from_secs(600);
/// One-tap joins one address may make while the table is broadcast before
/// it needs the code: a family sharing a phone and a few reloads, not a
/// flood of seats. The count is forgotten after [`CODE_MEMORY`] without one.
const EASY_JOINS: u32 = 12;

/// How recently a seated guest must have been heard from to still hold
/// their name. Connected clients answer WebSocket heartbeats.
const SEAT_TIMEOUT: chrono::Duration = chrono::Duration::seconds(60);

/// Most seats a table holds at once. It bounds everything kept per person
/// (conversations, typing, send limits) whatever joins. When full, seats
/// that no longer hold their name are cleared to make room first.
pub const MAX_SEATS: usize = 64;

/// Recent events from one address: wrong join codes, or one-tap joins.
#[derive(Debug, Clone, Copy)]
struct AddressCount {
    count: u32,
    last: Instant,
}

/// What the lockout says about a join attempt from one address.
#[derive(Debug, PartialEq, Eq)]
enum Attempt {
    /// The code was right, or no code was tried; misses are forgotten.
    Allowed,
    /// The code was wrong; counted.
    Wrong,
    /// The address is locked out for this much longer, whatever it sent.
    Locked(Duration),
}

/// Records a one-tap join from `ip`; false once that address has made
/// [`EASY_JOINS`] of them lately.
fn easy_join(joins: &mut HashMap<IpAddr, AddressCount>, ip: IpAddr, now: Instant) -> bool {
    joins.retain(|_, f| now.duration_since(f.last) < CODE_MEMORY);
    let entry = joins.entry(ip).or_insert(AddressCount {
        count: 0,
        last: now,
    });
    if entry.count >= EASY_JOINS {
        return false;
    }
    entry.count += 1;
    entry.last = now;
    true
}

/// Records a join attempt from `ip` and says whether it may go on. A locked
/// address is refused even with the right code, so guessing cannot pay.
fn code_attempt(
    failures: &mut HashMap<IpAddr, AddressCount>,
    ip: IpAddr,
    correct: bool,
    now: Instant,
) -> Attempt {
    failures.retain(|_, f| now.duration_since(f.last) < CODE_MEMORY);
    if let Some(f) = failures.get(&ip)
        && f.count >= CODE_ATTEMPTS
    {
        let since = now.duration_since(f.last);
        if since < CODE_LOCKOUT {
            return Attempt::Locked(CODE_LOCKOUT - since);
        }
        // The lock has run out: start counting afresh.
        failures.remove(&ip);
    }
    if correct {
        failures.remove(&ip);
        return Attempt::Allowed;
    }
    let f = failures.entry(ip).or_insert(AddressCount {
        count: 0,
        last: now,
    });
    f.count += 1;
    f.last = now;
    if f.count >= CODE_ATTEMPTS {
        eprintln!(
            "table: {ip} sent {} wrong join codes and is locked out for {} s",
            f.count,
            CODE_LOCKOUT.as_secs()
        );
    }
    Attempt::Wrong
}

/// Whether a guest may sit down as `name`. Notes and sheets from before
/// pairing are matched by the name their player joined with, so the name
/// is the identity: a guest may not take a paired player's name, nor the
/// name of someone at the table right now. The exception is the same
/// device coming back (`device`, its proven fingerprint): someone who
/// left, or whose page reloaded, may sit down again under their own name
/// at once.
fn name_taken(
    registry: &[players::PlayerRecord],
    seated: &HashMap<String, Player>,
    name: &str,
    device: Option<&str>,
    now: Instant,
    grace: Duration,
) -> Option<&'static str> {
    if registry
        .iter()
        .any(|p| p.has_joined() && same_name(&p.name, name))
    {
        return Some(
            "that is a paired player's name: use another, or have the GM pair this device as them",
        );
    }
    let same_device = |p: &Player| {
        device.is_some_and(|fp| p.device.as_ref().is_some_and(|d| d.fingerprint == fp))
    };
    if seated
        .values()
        .any(|p| same_name(&p.name, name) && p.holds_name(now, grace) && !same_device(p))
    {
        return Some(
            "someone is already at the table under that name: use another, or wait a minute if that was you",
        );
    }
    None
}

/// Whether a typed guest name is, or could pass for, a player's id. Ids
/// are what notes, sheets and the stash name their owners by, so nobody
/// sits down under one: not anything shaped like an id, and not the id of
/// anyone in the registry, whatever its shape.
fn name_is_an_id(registry: &[players::PlayerRecord], name: &str) -> bool {
    let name = name.trim();
    crate::storage::looks_like_uuid(name) || registry.iter().any(|p| same_name(&p.id, name))
}

/// Names compare as notes authorize them: trimmed, ignoring ASCII case.
fn same_name(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// A recognized device can take over its own seat. An unpaired device has
/// to return under the same guest name.
fn replaces_device_seat(joining: &Player, seat: &Player) -> bool {
    joining
        .device
        .as_ref()
        .zip(seat.device.as_ref())
        .is_some_and(|(a, b)| a.fingerprint == b.fingerprint)
        && (joining.player_id.is_some()
            || (seat.player_id.is_none() && same_name(&seat.name, &joining.name)))
}

/// Whether a join takes an additional place at the table.
fn needs_new_seat(seats: &HashMap<String, Player>, joining: &Player) -> bool {
    !seats
        .values()
        .any(|seat| replaces_device_seat(joining, seat))
}

fn keep_roster_place(player: &mut Player, old: &Player, now: Instant) {
    player.roster_key.clone_from(&old.roster_key);
    player.presence.first_connected = old.presence.first_connected;
    // The same device: having entered the code once this session is enough.
    player.entered_code |= old.entered_code;
    // Keep this person in the roster until the new socket connects or the
    // disconnected grace period expires, so conversations survive rejoining.
    player.presence.last_closed = if old.presence.sockets > 0 {
        Some(now)
    } else {
        old.presence.last_closed
    };
}

/// Rotate the device's token without taking another place at the table.
fn seat_paired(
    seats: &mut HashMap<String, Player>,
    token: String,
    mut player: Player,
    now: Instant,
) {
    if let Some(old) = seats
        .values()
        .find(|seat| seat.player_id == player.player_id && replaces_device_seat(&player, seat))
    {
        keep_roster_place(&mut player, old, now);
    }
    seats.retain(|_, seat| !replaces_device_seat(&player, seat));
    seats.insert(token, player);
}

/// Admits a guest under `name` and seats them, in one critical section so
/// two joins cannot both pass the check. Older guest seats under the same
/// name hold it no longer (or the join is refused), so they are removed:
/// one name, one live holder. Their tokens stop working and any ticket
/// issued to them fails to register. The same device coming back keeps its
/// place in the roster (bubble, colour and conversations) by taking over
/// the old seat's roster key.
fn seat_guest(
    seats: &mut HashMap<String, Player>,
    registry: &[players::PlayerRecord],
    token: String,
    mut player: Player,
    now: Instant,
    grace: Duration,
) -> Result<(), &'static str> {
    let device = player.device.as_ref().map(|d| d.fingerprint.as_str());
    if let Some(why) = name_taken(registry, seats, &player.name, device, now, grace) {
        return Err(why);
    }
    if let Some(old) = seats
        .values()
        .find(|seat| replaces_device_seat(&player, seat))
    {
        keep_roster_place(&mut player, old, now);
    }
    seats.retain(|_, p| !(p.player_id.is_none() && same_name(&p.name, &player.name)));
    seats.insert(token, player);
    Ok(())
}

impl Player {
    /// Who this seat is in the roster: `player:<id>` or `guest:<opaque>`.
    pub fn person_key(&self) -> String {
        share::roster::person_key(self.player_id.as_deref(), &self.roster_key)
    }
}

/// Takes every seat of the person with roster key `key` away (one person may
/// sit on several devices) and returns how many went. Their next request is
/// refused as "not joined", and their open sockets close on the next wake,
/// so each of their devices goes back to its join screen.
pub fn remove_person(seats: &mut HashMap<String, Player>, key: &str) -> usize {
    let before = seats.len();
    seats.retain(|_, p| p.person_key() != key);
    before - seats.len()
}

/// The guest names a person sits under, before they are removed: those
/// names are then held for a while (`RosterHub::hold_name`).
pub fn guest_names_of(seats: &HashMap<String, Player>, key: &str) -> Vec<String> {
    seats
        .values()
        .filter(|p| p.player_id.is_none() && p.person_key() == key)
        .map(|p| p.name.clone())
        .collect()
}

impl TableInfo {
    /// What somebody who has not sat down may read: the table's name and
    /// system for the join screen, and what the host can do, so a client
    /// can tell whether it is able to join. The players and the campaign's
    /// own settings come with a seat (`JoinResponse::info`, or this route
    /// asked with a session token).
    fn before_joining(self) -> Self {
        Self {
            players: Vec::new(),
            calendar: None,
            ..self
        }
    }
}

pub type Players = Arc<Mutex<HashMap<String, Player>>>;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequest {
    #[serde(default)]
    pub playback_revision: Option<u32>,
    #[serde(default)]
    pub map_fog_v1: bool,
    #[serde(default)]
    pub theories_v1: bool,
    #[serde(default)]
    pub safety_v1: bool,
    #[serde(default)]
    pub rolls_v1: bool,
    #[serde(default)]
    pub live_protocol: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub device: Option<DeviceProof>,
    /// A seated device asking for its seat back after the host was started
    /// again. The device key is the whole claim: see `Recovery`.
    #[serde(default)]
    pub rejoin: bool,
    /// With `rejoin`: the device was paired with a player when it lost its
    /// seat, so it is not to come back as a guest. Older clients leave it out.
    #[serde(default)]
    pub paired: bool,
    /// The GM page asking: only a device already paired with a GM may sit
    /// down, and the code buys nothing.
    #[serde(default)]
    pub gm_only: bool,
}

/// Why a device the GM took off the table is not let back by itself.
pub const SENT_AWAY: &str = "the GM took this device off the table, so it has to be joined by hand";

/// Why a device that was paired when it lost its seat, and no longer is, is
/// not let back by itself.
pub const UNPAIRED: &str =
    "the GM removed this device from its player, so it has to be joined by hand";

/// Why the GM page turns a device away.
pub const NOT_A_GM_DEVICE: &str = "This page is only for the GM's own devices. Open the table's main page in this browser, sit down with the code, then have the GM pair it and press Make GM.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResponse {
    pub token: String,
    pub info: TableInfo,
    /// The name the table knows this player by (the GM's, once paired).
    pub name: String,
    #[serde(default)]
    pub player_id: Option<String>,
    /// True when the device was already paired and no code was needed.
    #[serde(default)]
    pub recognized: bool,
    /// The device belongs to a GM: the app should show the GM view, fed
    /// from this table, instead of the player view.
    #[serde(default)]
    pub gm: bool,
}

/// What the GM is showing right now, to everyone or to one person. `seq`
/// grows on every change so players can tell a new spotlight from one they
/// already opened.
#[derive(Debug, Clone, Default)]
pub struct Spotlight {
    pub seq: u64,
    pub element: Option<String>,
    /// Shown to this person only (a roster key); `None` is everyone.
    pub to: Option<String>,
}

impl Spotlight {
    /// The element a viewer is told about. A GM's device always hears of it
    /// (its window only refreshes the host's status); anyone else only when
    /// it is meant for them and they can see that element.
    pub fn for_viewer(
        &self,
        gm: bool,
        person: &str,
        can_see: impl Fn(&str) -> bool,
    ) -> Option<&str> {
        let id = self.element.as_deref()?;
        if gm {
            return Some(id);
        }
        let for_them = self.to.as_deref().is_none_or(|to| to == person);
        (for_them && can_see(id)).then_some(id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[derive(Default)]
pub struct TableChange {
    pub version: u64,
    /// The GM stopped hosting; the player should leave.
    #[serde(default)]
    pub closed: bool,
    /// Element the GM is showing everyone, if any.
    #[serde(default)]
    pub spotlight: Option<String>,
    #[serde(default)]
    pub spotlight_seq: u64,
    /// Whether the asking device counts as a GM right now; the GM can grant
    /// or revoke that while the device is connected.
    #[serde(default)]
    pub gm: bool,
    /// For a GM's device: what changed since the last event, so its window can
    /// reload exactly what the hosting window would on an outside edit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes: Option<DiskChanges>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<PlayerDelta>,
    #[serde(default)]
    pub player_id: Option<String>,
    /// The recipient's exact name for legacy ownership, sent on identity reset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub player_name: Option<String>,
    /// Who is at the table. Present on a socket's first frame and whenever
    /// it changes; a frame without it leaves the client's copy alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roster: Option<Vec<share::RosterEntry>>,
    /// The host's clock (Unix ms) when a frame carrying the roster was sent,
    /// so clients can turn `awaySince` into "away for 7 min" whatever their
    /// own clock says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_time: Option<u64>,
    /// Which roster entry is the device receiving this frame, sent with the
    /// roster so its bubble can be marked as "you". A guest's key is opaque,
    /// so the device could not work it out for itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub you: Option<String>,
    /// The seat's identity epoch, sent with `you`. Message commands carry it
    /// back so a re-paired device cannot send as who it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epoch: Option<u64>,
    /// This person's conversations: the whole set, or what changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chats: Option<messages::Chats>,
    /// Answers to this socket's `send` commands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acks: Option<Vec<messages::ChatAck>>,
    /// Who is typing to this person now, whenever that changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typing: Option<Vec<String>>,
    /// Who else is writing in the general conversation, whenever that
    /// changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub general_typing: Option<Vec<String>>,
    /// Whether players may message each other, and what the Chat plugin
    /// leaves this person able to do, whenever either changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_rules: Option<messages::ChatRules>,
    /// The minigames: the GM's switches and every open room, whenever any
    /// of it changes (the whole picture each time, it is small).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub games: Option<games::GamesFrame>,
    /// Answers to this socket's game commands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_acks: Option<Vec<games::GameAck>>,
    /// The plugins switched on for this player, on a socket's first frame
    /// and whenever the set changes. Never sent to a GM's device, which
    /// reads the settings themselves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugins: Option<Vec<share::plugins::SharedPlugin>>,
    /// The theory board as this player may see it, on a socket's first
    /// frame and whenever that view changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theories: Option<theories::BoardFrame>,
    /// The party stash as this player may see it, on a socket's first frame
    /// and whenever it changes. Once more, closed and empty, when it is
    /// switched off for them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stash: Option<share::stash::SharedStash>,
    /// The pause, whether the button is on and the agreed list: on a
    /// socket's first frame and whenever it changes. Never who paused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safety: Option<share::safety::SafetyFrame>,
    /// The round of Ask the table, on the first frame and when it changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safety_round: Option<safety_rounds::RoundFrame>,
    /// Answers to this socket's `safetyAnswer` commands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub safety_acks: Option<Vec<safety_rounds::AnswerAck>>,
    /// Roll requests as this device may see them, on a socket's first frame
    /// and whenever that view changes. An app may answer only after one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rolls: Option<share::rolls::RollsFrame>,
    /// Answers to this socket's `rollAnswer` commands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roll_acks: Option<Vec<rolls::RollAck>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlayerDelta {
    pub reset: bool,
    pub upserts: Vec<ElementSummary>,
    pub removed: Vec<String>,
    /// The `version` of each upserted page, as opening it would give, so a
    /// device can tell which pages changed since it opened them.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub versions: HashMap<String, String>,
    /// How the versions were made; only those of one scheme compare.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheme: Option<u32>,
}

type Served<R = tauri::Wry> = Arc<ServerState<R>>;

struct ServerState<R: tauri::Runtime> {
    /// The host's key and this run, for `TableInfo` and the host proof.
    host: Arc<HostIdentity>,
    /// Who may come back by themselves after a restart.
    recovery: Arc<Recovery>,
    screen: Arc<screen::ScreenHub>,
    secure: bool,
    tickets: Arc<Mutex<Tickets>>,
    handshakes: Arc<tokio::sync::Semaphore>,
    app: AppHandle<R>,
    code: String,
    players: Players,
    /// Flips to true when the GM stops hosting.
    closing: watch::Receiver<bool>,
    spotlight: watch::Receiver<Spotlight>,
    /// Outstanding challenge nonces and when they were issued.
    nonces: Arc<Mutex<HashMap<String, Instant>>>,
    /// Wrong join codes by address, for the lockout.
    failures: Arc<Mutex<HashMap<IpAddr, AddressCount>>>,
    /// Who is at the table, published by the roster task.
    roster: Arc<RosterHub>,
    /// Table messages, in memory for the session.
    messages: Arc<MessageHub>,
    /// Minigames, in memory for the session.
    games: Arc<GamesHub>,
    /// Each seat's view of the theory board, and its edits lately.
    theories: theories::Desk,
    /// The pause, in memory only, and Ask the table's rounds.
    safety: Arc<SafetyHub>,
    safety_rounds: Arc<RoundHub>,
    /// Roll requests and their results, in memory for the session.
    rolls: Arc<RollHub>,
    /// The tables broadcasting on the network, for the phone page's rooms
    /// list (a browser cannot listen for them itself). None when
    /// mDNS is unavailable here.
    rooms: Option<Arc<discovery::Browser>>,
    /// One-tap joins while the table is broadcast.
    easy: Arc<EasyJoin>,
    /// One-tap joins by address, to bound them.
    easy_joins: Arc<Mutex<HashMap<IpAddr, AddressCount>>>,
    searches: Arc<search::SearchGate>,
    /// Stash claims and returns by person, to bound them.
    claims: rate::Rate,
}

/// Whether a broadcast table lets new devices sit down without the code.
/// A table the GM broadcasts is open to anyone on the network who taps
/// Join; unbroadcast, the code is needed as always. A one-tap join must
/// come with a device key (the app and the web page both sign one), and a
/// device the GM has removed this session needs the code to come back.
#[derive(Debug, Default)]
pub struct EasyJoin {
    on: std::sync::atomic::AtomicBool,
    turned_away: Mutex<std::collections::HashSet<String>>,
}

impl EasyJoin {
    pub fn set(&self, on: bool) {
        self.on.store(on, std::sync::atomic::Ordering::Relaxed);
    }

    pub fn is_on(&self) -> bool {
        self.on.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// From now on this device needs the code.
    pub fn turn_away(&self, fingerprint: &str) {
        if let Ok(mut away) = self.turned_away.lock() {
            away.insert(fingerprint.to_owned());
        }
    }

    /// Whether a new device with key `fingerprint` (if any) may sit down
    /// without the code.
    fn admits(&self, fingerprint: Option<&str>) -> bool {
        let Some(fingerprint) = fingerprint else {
            return false;
        };
        self.is_on()
            && self
                .turned_away
                .lock()
                .is_ok_and(|away| !away.contains(fingerprint))
    }
}

/// A table on the network, as the phone page's rooms list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Room {
    pub name: String,
    pub system: Option<String>,
    /// The table's own phone page.
    pub url: String,
    /// The table serving the page that asked: the one they are on.
    pub here: bool,
}

/// A discovered address (`ip:port`, or an `https://` origin) as the page a
/// browser opens; port 80 is left off.
fn room_url(address: &str) -> String {
    if address.starts_with("https://") {
        return format!("{}/", address.trim_end_matches('/'));
    }
    let address = address.strip_suffix(":80").unwrap_or(address);
    format!("http://{address}/")
}

/// The tables in `found`, the one `here` says is this table (when it is
/// broadcasting) marked and first.
fn rooms_of(
    found: Vec<discovery::FoundTable>,
    here: impl Fn(&discovery::FoundTable) -> bool,
) -> Vec<Room> {
    let mut rooms: Vec<Room> = found
        .into_iter()
        .filter(|t| !t.screens_only)
        .filter_map(|t| {
            let here = here(&t);
            let url = room_url(t.addresses.first()?);
            Some(Room {
                name: t.name,
                system: t.system,
                url,
                here,
            })
        })
        .collect();
    // Stable: the rest keep discovery's order (by name).
    rooms.sort_by_key(|r| !r.here);
    rooms
}

/// A running server; dropping the stop sender ends it.
pub struct Running {
    pub(super) screen: Arc<screen::ScreenHub>,
    pub origin: Option<String>,
    pub port: u16,
    pub players: Players,
    pub stop: watch::Sender<bool>,
    pub spotlight: watch::Sender<Spotlight>,
    pub roster: Arc<RosterHub>,
    pub messages: Arc<MessageHub>,
    pub games: Arc<GamesHub>,
    pub safety: Arc<SafetyHub>,
    pub safety_rounds: Arc<RoundHub>,
    pub rolls: Arc<RollHub>,
    pub easy: Arc<EasyJoin>,
    pub(super) recovery: Arc<Recovery>,
    /// Whether devices will know this host again after a restart.
    pub(super) recognizable: bool,
}

/// Where a table keeps what it needs to be resumed, and what it starts with.
pub struct Resumable {
    pub file: Option<std::path::PathBuf>,
    pub campaign: String,
    /// The port it had before, tried first.
    pub port: Option<u16>,
    pub start: recovery::Start,
}

/// Ports tried in order. 80 first: phones then open the table at a bare
/// address with no port, and an ordinary user may bind it on Windows and
/// macOS when nothing else holds it (Linux needs a capability and falls
/// through). Then a fixed high port. A browser keeps its device key per
/// origin, which includes the port, so a phone paired tonight is only
/// recognised next week if the table comes back on the same one. A random
/// port is the last resort.
const PREFERRED_PORTS: [u16; 2] = [80, 47530];

/// The largest request body, for every route that does not set its own.
/// Handlers for people at the table take theirs as [`FromSeat`] or [`FromGm`].
const BODY_LIMIT: usize = 16 * 1024;
/// A player's own page: a note or a character sheet.
const PAGE_LIMIT: usize = 4 * 1024 * 1024;
/// A whole document from a GM's other machine, plus room for a base64 image
/// in a JSON call.
const GM_LIMIT: usize = MAX_DOCUMENT_BYTES as usize + 16 * 1024 * 1024;
/// How long to go on taking in a body that was refused.
const REFUSED_BODY: Duration = Duration::from_secs(30);

/// Binds the first free preferred port (or any free one) on every
/// interface and serves until `stop` is sent. `game_rules` are the GM's
/// minigame switches as saved with the campaign.
pub async fn start(
    app: AppHandle,
    code: String,
    game_rules: games::GameRules,
    resumable: Resumable,
) -> Result<Running, String> {
    let tls = load_tls().await?;
    let ports = if tls.is_some() {
        [443, 47531]
    } else {
        PREFERRED_PORTS
    };
    let mut listener = None;
    for port in resumable.port.into_iter().chain(ports) {
        if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
            listener = Some(l);
            break;
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => tokio::net::TcpListener::bind(("0.0.0.0", 0))
            .await
            .map_err(|e| format!("could not open a port: {e}"))?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let players: Players = Arc::default();
    let (stop, mut stop_rx) = watch::channel(false);
    let (spotlight, spotlight_rx) = watch::channel(Spotlight::default());
    let roster = Arc::new(RosterHub::new(ROSTER_GRACE));
    let messages = Arc::new(MessageHub::default());
    // Before anyone can connect: who the campaign has chat on for.
    messages.set_audience(share::chat::audience_now(&app.state::<AppState>()));
    let games = Arc::new(GamesHub::new(game_rules));
    let safety = Arc::new(SafetyHub::default());
    let safety_rounds = Arc::new(RoundHub::default());
    let rolls = Arc::new(RollHub::default());
    let easy = Arc::new(EasyJoin::default());
    for device in &resumable.start.removed {
        easy.turn_away(device);
    }
    // Without a key store the table still works, but devices cannot recognise
    // this host after a restart. The key is not kept anywhere less safe: the
    // GM is told that players will have to join again.
    let (key, recognizable) = match identity::HostKey::load_or_create() {
        Ok(key) => (key, true),
        Err(e) => {
            eprintln!("table: {e}; players will have to join again after a restart");
            (identity::HostKey::temporary(), false)
        }
    };
    let host = Arc::new(HostIdentity::new(key));
    let table_id = host.table(&resumable.campaign);
    let recovery = Arc::new(Recovery::new(
        resumable.file,
        resumable.campaign,
        table_id,
        code.clone(),
        port,
        players.clone(),
        resumable.start,
    ));
    let screen = Arc::new(screen::ScreenHub::new(&app.state::<AppState>())?);

    let origin = tls.as_ref().map(|(host, _)| {
        if port == 443 {
            format!("https://{host}")
        } else {
            format!("https://{host}:{port}")
        }
    });
    let served = Arc::new(ServerState {
        host,
        recovery: recovery.clone(),
        screen: screen.clone(),
        secure: tls.is_some(),
        tickets: Arc::default(),
        handshakes: Arc::new(tokio::sync::Semaphore::new(32)),
        app,
        code,
        players: players.clone(),
        closing: stop_rx.clone(),
        spotlight: spotlight_rx,
        nonces: Arc::default(),
        failures: Arc::default(),
        roster: roster.clone(),
        messages: messages.clone(),
        games: games.clone(),
        theories: Default::default(),
        safety: safety.clone(),
        safety_rounds: safety_rounds.clone(),
        rolls: rolls.clone(),
        rooms: discovery::Browser::start().ok().map(Arc::new),
        easy: easy.clone(),
        easy_joins: Arc::default(),
        searches: Arc::default(),
        claims: stash::rate(),
    });
    tauri::async_runtime::spawn(roster::run(served.clone()));
    tauri::async_runtime::spawn(messages::run(
        served.app.clone(),
        messages.clone(),
        stop_rx.clone(),
    ));
    tauri::async_runtime::spawn(games::run(games.clone(), stop_rx.clone()));
    tauri::async_runtime::spawn(safety::run(
        served.app.clone(),
        safety.clone(),
        safety_rounds.clone(),
        stop_rx.clone(),
    ));
    tauri::async_runtime::spawn(rolls::run(
        served.app.clone(),
        players.clone(),
        rolls.clone(),
        roster.subscribe(),
        stop_rx.clone(),
    ));
    tauri::async_runtime::spawn(recovery::run(recovery.clone(), stop_rx.clone()));
    let mut reconcile_stop = stop.subscribe();
    let reconcile_app = served.app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = reconcile_stop.changed() => break,
                _ = tokio::time::sleep(Duration::from_secs(30)) => {
                    let app = reconcile_app.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().refresh_table()).await;
                }
            }
        }
    });
    let router = routes()
        .route("/gm", get(gm_page))
        .route("/gm/", get(gm_page))
        .fallback(get(app_asset))
        .with_state(served);

    let listener = listener.into_std().map_err(|e| e.to_string())?;
    let handle = axum_server::Handle::new();
    let shutdown = handle.clone();
    tauri::async_runtime::spawn(async move {
        let _ = stop_rx.changed().await;
        shutdown.graceful_shutdown(Some(Duration::from_secs(5)));
    });
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    if let Some((_, config)) = tls {
        let server = axum_server::from_tcp_rustls(listener, config).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn(server.handle(handle).serve(service));
    } else {
        let server = axum_server::from_tcp(listener).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn(server.handle(handle).serve(service));
    }

    Ok(Running {
        screen,
        port,
        origin,
        players,
        stop,
        spotlight,
        roster,
        messages,
        games,
        safety,
        safety_rounds,
        rolls,
        easy,
        recovery,
        recognizable,
    })
}

// ---- The phone page ------------------------------------------------------

const PLAYER_PAGE: &str = include_str!("../../web/player.html");
const PLAYER_SCRIPT: &str = include_str!("../../web/marked.umd.js");
/// TweetNaCl: Ed25519 for the browser. `crypto.subtle` is withheld on plain
/// HTTP, which is all a LAN address gets, so the page signs with this.
const PLAYER_NACL: &str = include_str!("../../web/nacl-fast.min.js");
/// DOMPurify: the page shows Markdown written by the GM and by other
/// players, and marked passes raw HTML and any link scheme through.
const PLAYER_PURIFY: &str = include_str!("../../web/purify.min.js");
const PLAYER_ICON: &[u8] = include_bytes!("../../icons/128x128.png");

const JS: &str = "application/javascript; charset=utf-8";
const CSS: &str = "text/css; charset=utf-8";

/// The phone page's Content Security Policy. Only the page's own scripts
/// run: the files it ships and its two inline blocks, allowed by hash, so
/// whatever a note smuggles past the sanitiser cannot run or phone home.
/// Pictures and PDFs come as blob URLs the page makes from authenticated
/// fetches; a PDF may open in a frame or a plugin of the browser's.
fn page_csp() -> &'static str {
    static CSP: OnceLock<String> = OnceLock::new();
    CSP.get_or_init(|| {
        let scripts = inline_hashes(PLAYER_PAGE, "<script>", "</script>");
        let styles = inline_hashes(PLAYER_PAGE, "<style>", "</style>");
        format!(
            "default-src 'self'; script-src 'self'{scripts}; style-src 'self'{styles}; \
             img-src 'self' blob: data:; connect-src 'self'; frame-src 'self' blob:; \
             object-src 'self' blob:; base-uri 'self'; form-action 'self'; \
             frame-ancestors 'none'"
        )
    })
}

/// `'sha256-…'` sources for every inline block between `open` and `close`,
/// hashed exactly as a browser does: the text between the tags, after the
/// HTML parser's newline normalisation (CRLF and lone CR become LF). A
/// Windows checkout with `core.autocrlf` embeds the page with CRLF, which
/// the browser never sees, so hashing the raw bytes would block the page.
fn inline_hashes(html: &str, open: &str, close: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(start) = rest.find(open) {
        let body = &rest[start + open.len()..];
        let Some(end) = body.find(close) else {
            break;
        };
        let text = body[..end].replace("\r\n", "\n").replace('\r', "\n");
        let digest = Sha256::digest(text.as_bytes());
        out.push_str(&format!(" 'sha256-{}'", BASE64_STANDARD.encode(digest)));
        rest = &body[end + close.len()..];
    }
    out
}

/// A response with the headers everything the server serves to a browser
/// gets: the type, no sniffing, no referrer; the page also gets its CSP.
fn served(content_type: &'static str, body: impl IntoResponse, csp: Option<&str>) -> Response {
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    if let Some(csp) = csp
        && let Ok(value) = HeaderValue::from_str(csp)
    {
        headers.insert(header::CONTENT_SECURITY_POLICY, value);
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

/// Browsers supply Host and Origin independently. Build the expected origin from
/// the listener scheme and a validated authority, including the effective port.
fn request_origin(secure: bool, headers: &HeaderMap) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    authority_origin(secure, host)
}

fn authority_origin(secure: bool, host: &str) -> Option<String> {
    if !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
    {
        return None;
    }
    let scheme = if secure { "https" } else { "http" };
    let url = reqwest::Url::parse(&format!("{scheme}://{host}")).ok()?;
    Some(url.origin().ascii_serialization())
}

fn socket_csp(policy: &str, secure: bool, headers: &HeaderMap) -> String {
    match request_origin(secure, headers) {
        Some(origin) => {
            let socket = origin.replacen("http", "ws", 1);
            policy.replace("connect-src ", &format!("connect-src {socket} "))
        }
        None => policy.to_owned(),
    }
}

/// Everything the table serves besides the app's own files for a GM's
/// browser. Tests and the loopback browser harness serve it unchanged.
fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    let page = DefaultBodyLimit::max(PAGE_LIMIT);
    let gm = DefaultBodyLimit::max(GM_LIMIT);
    Router::new()
        .merge(screen::routes())
        .merge(player_routes())
        .merge(search::routes())
        .route("/api/join", post(join))
        .route("/api/elements", get(elements))
        .route("/api/elements/{id}", get(element))
        .route("/api/encounters/{id}/tokens/{combatant}", put(move_token))
        .route("/api/notes", post(create_note).layer(page))
        .route(
            "/api/notes/{id}",
            put(update_note).delete(delete_note).layer(page),
        )
        .route("/api/assets/{*path}", get(asset))
        .route("/api/live/ticket", post(issue_ticket))
        .route("/api/live", get(upgrade))
        .route("/api/presence", post(report_presence))
        .route("/api/gm/call", post(gm_call).layer(gm))
        .route("/api/gm/assets/{*path}", get(gm_asset))
        .route("/api/gm/preview-asset", post(gm_preview_asset))
        .route("/api/gm/upload/{kind}", post(gm_upload).layer(gm))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// The real phone client and the same sheet endpoint used by joined desktops.
fn player_routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new()
        .route("/", get(player_page))
        .route("/marked.umd.js", get(player_script))
        .route("/nacl-fast.min.js", get(player_nacl))
        .route("/purify.min.js", get(player_purify))
        .route("/icon.png", get(player_icon))
        .route("/site/scrollbars.css", get(scrollbars_style))
        .route("/site/tips.css", get(tips_style))
        .route("/api/table", get(table_info))
        .route("/api/host-proof", get(host_proof))
        .route("/api/rooms", get(rooms))
        .route("/api/challenge", get(challenge))
        .route("/table-live.js", get(live_script))
        .route("/table-return.js", get(return_script))
        .route("/read-marks.js", get(read_marks))
        .route("/text-search.js", get(search::script))
        .route("/table-presence.js", get(presence_script))
        .route("/table-presence.css", get(presence_style))
        .route("/presence/{file}", get(presence_module))
        .route("/table-games.js", get(games_script))
        .route("/table-games.css", get(games_style))
        .route("/games/{file}", get(games_module))
        .route("/turn-alert.js", get(turn_alert_script))
        .route("/turn-banner.js", get(turn_banner_script))
        .route("/turn-alert.css", get(turn_alert_style))
        .route("/table-safety.js", get(safety_script))
        .route("/table-safety.css", get(safety_style))
        .route("/safety/{file}", get(safety_module))
        .route("/sheet-5e.js", get(sheet_model))
        .route("/sheet-edits.js", get(sheet_edits))
        .route(
            "/api/elements/{id}/sheet",
            put(update_sheet)
                .patch(update_sheet)
                .layer(DefaultBodyLimit::max(PAGE_LIMIT)),
        )
        .merge(rolls::routes())
        .merge(theories::routes())
        .merge(stash::routes())
}

async fn sheet_model() -> Response {
    served(JS, include_str!("../../../src/lib/sheet-5e.js"), None)
}

async fn sheet_edits() -> Response {
    served(JS, include_str!("../../../src/lib/sheet-edits.js"), None)
}

async fn live_script() -> Response {
    served(JS, include_str!("../../../src/lib/table-live.js"), None)
}

async fn return_script() -> Response {
    served(JS, include_str!("../../../src/lib/table-return.js"), None)
}

async fn read_marks() -> Response {
    served(JS, include_str!("../../../src/lib/read-marks.js"), None)
}

async fn scrollbars_style() -> Response {
    served(CSS, include_str!("../../../site/scrollbars.css"), None)
}

async fn tips_style() -> Response {
    served(CSS, include_str!("../../../site/tips.css"), None)
}

/// The self-contained "who is at the table" bubbles, shared with the app:
/// the entry module, its stylesheet and the modules it is built from.
async fn presence_script() -> Response {
    served(JS, include_str!("../../../src/lib/table-presence.js"), None)
}

async fn presence_style() -> Response {
    served(
        CSS,
        include_str!("../../../src/lib/table-presence.css"),
        None,
    )
}

/// The presence modules, compiled in. Only these names are served, so the
/// route cannot reach anything else.
const PRESENCE_MODULES: &[(&str, &str)] = &[
    (
        "activities.js",
        include_str!("../../../src/lib/presence/activities.js"),
    ),
    (
        "bubble.js",
        include_str!("../../../src/lib/presence/bubble.js"),
    ),
    ("dock.js", include_str!("../../../src/lib/presence/dock.js")),
    ("drag.js", include_str!("../../../src/lib/presence/drag.js")),
    (
        "haptics.js",
        include_str!("../../../src/lib/presence/haptics.js"),
    ),
    (
        "hover-tip.js",
        include_str!("../../../src/lib/presence/hover-tip.js"),
    ),
    (
        "motion.js",
        include_str!("../../../src/lib/presence/motion.js"),
    ),
    (
        "element.js",
        include_str!("../../../src/lib/presence/element.js"),
    ),
    (
        "icons.js",
        include_str!("../../../src/lib/presence/icons.js"),
    ),
    ("idle.js", include_str!("../../../src/lib/presence/idle.js")),
    (
        "prefs.js",
        include_str!("../../../src/lib/presence/prefs.js"),
    ),
    (
        "statuses.js",
        include_str!("../../../src/lib/presence/statuses.js"),
    ),
    ("time.js", include_str!("../../../src/lib/presence/time.js")),
    ("view.js", include_str!("../../../src/lib/presence/view.js")),
    ("card.js", include_str!("../../../src/lib/presence/card.js")),
    (
        "card-motion.js",
        include_str!("../../../src/lib/presence/card-motion.js"),
    ),
    (
        "card-sections.js",
        include_str!("../../../src/lib/presence/card-sections.js"),
    ),
    ("chat.js", include_str!("../../../src/lib/presence/chat.js")),
    (
        "conversation.js",
        include_str!("../../../src/lib/presence/conversation.js"),
    ),
    (
        "messages.js",
        include_str!("../../../src/lib/presence/messages.js"),
    ),
    (
        "placement.js",
        include_str!("../../../src/lib/presence/placement.js"),
    ),
];

async fn presence_module(Path(file): Path<String>) -> Response {
    match PRESENCE_MODULES.iter().find(|(name, _)| *name == file) {
        Some((_, body)) => served(JS, *body, None),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The minigames lobby and boards, shared with the app the same way: the
/// entry module, its stylesheet and one module per game.
async fn games_script() -> Response {
    served(JS, include_str!("../../../src/lib/table-games.js"), None)
}

async fn games_style() -> Response {
    served(CSS, include_str!("../../../src/lib/table-games.css"), None)
}

/// "You're up" and "you're next", shared with the app the same way.
async fn turn_alert_script() -> Response {
    served(JS, include_str!("../../../src/lib/turn-alert.js"), None)
}

async fn turn_banner_script() -> Response {
    served(JS, include_str!("../../../src/lib/turn-banner.js"), None)
}

async fn turn_alert_style() -> Response {
    served(CSS, include_str!("../../../src/lib/turn-alert.css"), None)
}

/// The pause button, the agreed list and Ask the table, shared with the app
/// the same way.
async fn safety_script() -> Response {
    served(JS, include_str!("../../../src/lib/table-safety.js"), None)
}

async fn safety_style() -> Response {
    served(CSS, include_str!("../../../src/lib/table-safety.css"), None)
}

const SAFETY_MODULES: &[(&str, &str)] = &[
    (
        "element.js",
        include_str!("../../../src/lib/safety/element.js"),
    ),
    ("pause.js", include_str!("../../../src/lib/safety/pause.js")),
    (
        "round-form.js",
        include_str!("../../../src/lib/safety/round-form.js"),
    ),
    ("round.js", include_str!("../../../src/lib/safety/round.js")),
    (
        "wording.js",
        include_str!("../../../src/lib/safety/wording.js"),
    ),
];

async fn safety_module(Path(file): Path<String>) -> Response {
    match SAFETY_MODULES.iter().find(|(name, _)| *name == file) {
        Some((_, body)) => served(JS, *body, None),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

const GAMES_MODULES: &[(&str, &str)] = &[
    (
        "battleships.js",
        include_str!("../../../src/lib/games/battleships.js"),
    ),
    ("boxes.js", include_str!("../../../src/lib/games/boxes.js")),
    ("card.js", include_str!("../../../src/lib/games/card.js")),
    (
        "catalogue.js",
        include_str!("../../../src/lib/games/catalogue.js"),
    ),
    (
        "connect.js",
        include_str!("../../../src/lib/games/connect.js"),
    ),
    (
        "controller.js",
        include_str!("../../../src/lib/games/controller.js"),
    ),
    ("dom.js", include_str!("../../../src/lib/games/dom.js")),
    (
        "element.js",
        include_str!("../../../src/lib/games/element.js"),
    ),
    ("liars.js", include_str!("../../../src/lib/games/liars.js")),
    ("lobby.js", include_str!("../../../src/lib/games/lobby.js")),
    ("mines.js", include_str!("../../../src/lib/games/mines.js")),
    (
        "noughts.js",
        include_str!("../../../src/lib/games/noughts.js"),
    ),
    ("pairs.js", include_str!("../../../src/lib/games/pairs.js")),
    ("pig.js", include_str!("../../../src/lib/games/pig.js")),
    (
        "reversi.js",
        include_str!("../../../src/lib/games/reversi.js"),
    ),
];

async fn games_module(Path(file): Path<String>) -> Response {
    match GAMES_MODULES.iter().find(|(name, _)| *name == file) {
        Some((_, body)) => served(JS, *body, None),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn player_page<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
) -> Response {
    let csp = socket_csp(page_csp(), s.secure, &headers);
    served("text/html; charset=utf-8", PLAYER_PAGE, Some(&csp))
}

async fn player_script() -> Response {
    served(JS, PLAYER_SCRIPT, None)
}

async fn player_nacl() -> Response {
    served(JS, PLAYER_NACL, None)
}

async fn player_purify() -> Response {
    served(JS, PLAYER_PURIFY, None)
}

async fn player_icon() -> Response {
    served("image/png", PLAYER_ICON, None)
}

// ---- The GM page: the whole app, in a browser ------------------------------
//
// The same frontend the desktop window shows is served at `/gm`, from the
// assets built into this executable (or, in development, from the `dist`
// folder, so `pnpm build` refreshes it). The page is only the app's code,
// which anyone may have; what it can do is decided by `/api/join` with
// `gmOnly`, which seats nobody but a device paired with a GM, and by the
// `/api/gm/` routes, which answer only such a device.

/// The app's CSP from `tauri.conf.json` comes with the HTML, as the app's
/// own window gets it; the browser is told the same.
fn app_asset_response(s: &Served, path: &str, request_headers: &HeaderMap) -> Option<Response> {
    let asset = s.app.asset_resolver().get(path.to_owned())?;
    let mut response = asset.bytes.into_response();
    let headers = response.headers_mut();
    if let Ok(mime) = HeaderValue::from_str(&asset.mime_type) {
        headers.insert(header::CONTENT_TYPE, mime);
    }
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if let Some(csp) = asset.csp_header.as_deref() {
        let csp = socket_csp(csp, s.secure, request_headers);
        if let Ok(value) = HeaderValue::from_str(&csp) {
            headers.insert(header::CONTENT_SECURITY_POLICY, value);
        }
    }
    Some(response)
}

async fn gm_page(State(s): State<Served>, headers: HeaderMap) -> Response {
    app_asset_response(&s, "/index.html", &headers).unwrap_or_else(|| {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "The GM page is not built into this copy of Campaign Forge. In development, run `pnpm build` once so the dist folder exists.",
        )
            .into_response()
    })
}

/// Scripts, styles and images the GM page refers to by absolute path.
async fn app_asset(State(s): State<Served>, uri: axum::http::Uri, headers: HeaderMap) -> Response {
    if uri.path().starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    app_asset_response(&s, uri.path(), &headers)
        .unwrap_or_else(|| (StatusCode::NOT_FOUND, "not found").into_response())
}

// ---- Handlers -------------------------------------------------------------

pub(super) struct ApiError(pub StatusCode, pub String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

/// The error text is passed through verbatim: the frontend recognises some
/// of it (a `conflict:` prefix on a stale save).
pub(super) fn storage_error(e: crate::storage::StorageError) -> ApiError {
    let status = match &e {
        crate::storage::StorageError::Conflict(_) => StatusCode::CONFLICT,
        crate::storage::StorageError::InvalidInput(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    ApiError(status, e.to_string())
}

fn info_of<R: tauri::Runtime>(s: &Served<R>) -> Result<TableInfo, ApiError> {
    let state = s.app.state::<AppState>();
    let meta = state.current_campaign().ok_or_else(|| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "the GM has no campaign open".to_owned(),
        )
    })?;
    Ok(TableInfo {
        playback_revision: Some(super::PLAYBACK_REVISION),
        map_fog_v1: true,
        secrets_v1: true,
        relations_v1: true,
        quest_status_v1: true,
        party_stash_v1: true,
        search_v1: true,
        live_protocol: Some(LIVE_PROTOCOL.to_owned()),
        run: Some(s.host.run().to_owned()),
        table: Some(s.host.table(&meta.id)),
        name: meta.name,
        system: meta.system,
        calendar: meta.extra.get("calendar").cloned(),
        // Not the campaign's change counter: anyone may ask, and it moves
        // with changes no player may know of.
        version: 0,
        open: s.easy.is_on(),
        players: players::load(&state)
            .into_iter()
            .map(|p| PlayerName {
                id: p.id,
                name: p.name,
            })
            .collect(),
    })
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// A request proves liveness. Server pushes only check the current authorization.
fn authed<R: tauri::Runtime>(s: &Served<R>, headers: &HeaderMap) -> Result<Who, ApiError> {
    authorize(s, bearer(headers), true)
}

/// The seat token a request carries, or "" when it has none.
fn bearer(headers: &HeaderMap) -> &str {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .unwrap_or("")
}

fn authorize<R: tauri::Runtime>(s: &Served<R>, token: &str, seen: bool) -> Result<Who, ApiError> {
    if *s.closing.borrow() {
        return Err(ApiError(StatusCode::GONE, CLOSED_MESSAGE.to_owned()));
    }
    let mut seats = s.players.lock().map_err(|_| poisoned())?;
    let unauthorized = || {
        ApiError(
            StatusCode::UNAUTHORIZED,
            "not joined to this table".to_owned(),
        )
    };
    let p = seats.get_mut(token).ok_or_else(unauthorized)?;
    if let Some(id) = &p.player_id {
        let identity = p.device.as_ref().and_then(|d| {
            s.app
                .state::<AppState>()
                .paired_identity(&d.fingerprint, id)
        });
        let Some((name, gm)) = identity else {
            seats.remove(token);
            return Err(unauthorized());
        };
        let gm = gm && !p.device.as_ref().is_some_and(|d| d.player_app);
        if gm && p.playback_revision != Some(super::PLAYBACK_REVISION) {
            return Err(ApiError(
                StatusCode::CONFLICT,
                super::PLAYBACK_UPDATE.into(),
            ));
        }
        p.gm = gm;
        p.name = name;
    }
    if seen {
        p.last_seen = now();
    }
    Ok(Who {
        map_fog_v1: p.map_fog_v1,
        theories_v1: p.theories_v1,
        agreed_list: p.player_id.is_some() || p.entered_code,
        name: p.name.clone(),
        player_id: p.player_id.clone(),
        gm: p.gm,
        roster_key: share::roster::person_key(p.player_id.as_deref(), &p.roster_key),
        epoch: p.epoch,
    })
}

/// A joined connection's identity, as the sharing rules see it.
struct Who {
    map_fog_v1: bool,
    theories_v1: bool,
    /// Gets the agreed safety list: paired, or joined with the code.
    agreed_list: bool,
    name: String,
    player_id: Option<String>,
    gm: bool,
    /// The roster entry that is this connection's person.
    roster_key: String,
    /// The seat's identity epoch (see `Player::epoch`).
    epoch: u64,
}

impl Who {
    fn viewer(&self) -> Viewer<'_> {
        Viewer {
            name: &self.name,
            player_id: self.player_id.as_deref(),
        }
    }

    fn require_gm(&self) -> Result<(), ApiError> {
        if self.gm {
            Ok(())
        } else {
            Err(ApiError(
                StatusCode::FORBIDDEN,
                "the GM has not made this player a GM".to_owned(),
            ))
        }
    }
}

/// A request body, and the joined connection that sent it. For any other
/// device nothing of it is kept.
struct FromSeat<T>(Who, T);

/// The same, for a GM's connection only.
struct FromGm<T>(Who, T);

impl<R: tauri::Runtime, T: FromRequest<Served<R>>> FromRequest<Served<R>> for FromSeat<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, s: &Served<R>) -> Result<Self, ApiError> {
        let (who, body) = body_from(request, s, |headers| authed(s, headers)).await?;
        Ok(Self(who, body))
    }
}

impl<R: tauri::Runtime, T: FromRequest<Served<R>>> FromRequest<Served<R>> for FromGm<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, s: &Served<R>) -> Result<Self, ApiError> {
        let gm = |headers: &HeaderMap| {
            let who = authed(s, headers)?;
            who.require_gm()?;
            Ok(who)
        };
        let (who, body) = body_from(request, s, gm).await?;
        Ok(Self(who, body))
    }
}

/// Reads a body only for whom `check` lets in, before it and after: a large
/// one takes a while, and the seat may be gone by then.
async fn body_from<S, T: FromRequest<S>>(
    request: Request,
    state: &S,
    check: impl Fn(&HeaderMap) -> Result<Who, ApiError>,
) -> Result<(Who, T), ApiError> {
    let headers = request.headers().clone();
    if let Err(refused) = check(&headers) {
        // Closing with data unread can cost the device its answer. Take in
        // the rest while the answer goes out, and drop it.
        let mut rest = request.into_body().into_data_stream();
        tokio::spawn(tokio::time::timeout(REFUSED_BODY, async move {
            while let Some(Ok(_)) = rest.next().await {}
        }));
        return Err(refused);
    }
    let body = T::from_request(request, state).await.map_err(|refused| {
        let status = refused.into_response().status();
        let why = match status {
            StatusCode::PAYLOAD_TOO_LARGE => "this is too large to send to the table",
            _ => "the table could not read this request",
        };
        ApiError(status, why.to_owned())
    })?;
    Ok((check(&headers)?, body))
}

fn poisoned() -> ApiError {
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        "player list poisoned".to_owned(),
    )
}

/// A fresh nonce for the app to sign with its device key.
async fn challenge<R: tauri::Runtime>(
    State(s): State<Served<R>>,
) -> Result<Json<Challenge>, ApiError> {
    let nonce = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let mut nonces = s.nonces.lock().map_err(|_| poisoned())?;
    nonces.retain(|_, issued| issued.elapsed() < CHALLENGE_TTL);
    nonces.insert(nonce.clone(), Instant::now());
    Ok(Json(Challenge { nonce }))
}

/// Anyone on the network may ask, so a caller without a seat gets only
/// what a join screen needs. A missing, stale or refused token is not an
/// error here: a client asks before it has one.
async fn table_info<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
) -> Result<Json<TableInfo>, ApiError> {
    let info = info_of(&s)?;
    Ok(Json(match authorize(&s, bearer(&headers), false) {
        Ok(_) => info,
        Err(_) => info.before_joining(),
    }))
}

#[derive(Debug, Deserialize)]
struct ProofQuery {
    #[serde(default)]
    nonce: String,
}

/// Signs the asking device's nonce with the host key, so it can tell this
/// table from another machine at the same address.
async fn host_proof<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    Query(query): Query<ProofQuery>,
) -> Result<Response, ApiError> {
    let nonce = proof::parse_nonce(&query.nonce).ok_or_else(|| {
        ApiError(
            StatusCode::BAD_REQUEST,
            "a host proof needs 32 bytes to sign, as 64 hex digits".to_owned(),
        )
    })?;
    let campaign = s
        .app
        .state::<AppState>()
        .current_campaign()
        .ok_or_else(|| {
            ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "the GM has no campaign open".to_owned(),
            )
        })?;
    let proof: HostProof = s.host.prove(&campaign.id, &nonce);
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(proof)).into_response())
}

/// The tables broadcasting on this network, this one marked, for the phone
/// page's rooms list: names and pages only, what their announcements
/// already say to anyone listening.
async fn rooms<R: tauri::Runtime>(State(s): State<Served<R>>) -> Json<Vec<Room>> {
    let Some(browser) = &s.rooms else {
        return Json(Vec::new());
    };
    Json(rooms_of(browser.tables(), discovery::FoundTable::is_ours))
}

async fn join<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(req): Json<JoinRequest>,
) -> Result<Json<JoinResponse>, ApiError> {
    if req.live_protocol.as_deref() != Some(LIVE_PROTOCOL) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Update your Campaign Forge client or reload this page to join this WebSocket table."
                .into(),
        ));
    }
    // A device proves itself by signing a nonce we issued; the nonce is
    // single-use and short-lived, so a captured join cannot be replayed.
    let device = match req.device {
        Some(proof) => {
            let fresh = {
                let mut nonces = s.nonces.lock().map_err(|_| poisoned())?;
                nonces
                    .remove(&proof.nonce)
                    .is_some_and(|issued| issued.elapsed() < CHALLENGE_TTL)
            };
            if !fresh {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    "the join challenge expired; try again".to_owned(),
                ));
            }
            let fingerprint =
                identity::verify(&proof.public_key, proof.nonce.as_bytes(), &proof.signature)
                    .ok_or_else(|| {
                        ApiError(
                            StatusCode::BAD_REQUEST,
                            "device signature did not verify".to_owned(),
                        )
                    })?;
            Some(ConnectedDevice {
                fingerprint,
                public_key: proof.public_key,
                label: proof.label,
                player_app: proof.player_app,
            })
        }
        None => None,
    };

    let state = s.app.state::<AppState>();
    let registry = players::load(&state);
    let known = device
        .as_ref()
        .and_then(|d| players::find_by_device(&registry, &d.fingerprint))
        .cloned();
    let player_app = device.as_ref().is_some_and(|d| d.player_app);
    let gm = !player_app && known.as_ref().is_some_and(|p| p.gm);

    if req.gm_only && !gm {
        return Err(ApiError(StatusCode::FORBIDDEN, NOT_A_GM_DEVICE.to_owned()));
    }
    // Check the paired identity even if a client omitted gmOnly. An
    // incompatible reconnect must never replace the GM's working seat.
    if gm {
        super::require_playback(req.playback_revision)
            .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    }

    // After a restart: a guest who was seated then sits down as they were,
    // without the code. Anyone else goes on to the usual rules.
    let returning = match &device {
        Some(d) if req.rejoin => {
            if s.recovery.is_removed(&d.fingerprint) {
                return Err(ApiError(StatusCode::FORBIDDEN, SENT_AWAY.to_owned()));
            }
            // A broadcast table would otherwise seat it as a guest.
            if req.paired && known.is_none() {
                return Err(ApiError(StatusCode::FORBIDDEN, UNPAIRED.to_owned()));
            }
            s.recovery
                .returning(&d.fingerprint)
                .filter(|_| known.is_none())
        }
        _ => None,
    };

    let at = Instant::now();
    let code = req.code.as_deref().map(str::trim).unwrap_or("");
    let open = known.is_none()
        && (returning.is_some()
            || s.easy
                .admits(device.as_ref().map(|d| d.fingerprint.as_str())));
    // A broadcast table asks for no code, so none typed (or a stale one)
    // can lock anyone out; the joins themselves are bounded, and once an
    // address has used them up the code still gets it in.
    let easy = open && {
        let mut joins = s.easy_joins.lock().map_err(|_| poisoned())?;
        easy_join(&mut joins, peer.ip(), at)
    };
    if open && !easy && code.is_empty() {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "too many joins from this device: enter the join code, or try again in a few minutes"
                .to_owned(),
        ));
    }
    // The join code also decides who gets the agreed safety list. On a
    // broadcast table it isn't needed to sit down, so a wrong one there is
    // counted like any other guess and costs only the list.
    let mut entered_code = returning.as_ref().is_some_and(|g| g.entered_code);
    if easy && !code.is_empty() {
        let mut failures = s.failures.lock().map_err(|_| poisoned())?;
        entered_code |=
            code_attempt(&mut failures, peer.ip(), code == s.code, at) == Attempt::Allowed;
    }
    if !easy && known.is_none() {
        if code.is_empty() {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "this device is new to the GM: enter the join code".to_owned(),
            ));
        }
        let attempt = {
            let mut failures = s.failures.lock().map_err(|_| poisoned())?;
            code_attempt(&mut failures, peer.ip(), code == s.code, at)
        };
        match attempt {
            Attempt::Allowed => entered_code = true,
            Attempt::Wrong => {
                return Err(ApiError(
                    StatusCode::FORBIDDEN,
                    "wrong join code".to_owned(),
                ));
            }
            Attempt::Locked(wait) => {
                return Err(ApiError(
                    StatusCode::TOO_MANY_REQUESTS,
                    format!(
                        "too many wrong join codes from this device; try again in {} seconds",
                        wait.as_secs().max(1)
                    ),
                ));
            }
        }
    }

    // The name a guest joins with is their identity for their notes, so it is
    // kept exactly as typed (trimmed); only the roster cleans it for display.
    let typed = returning.as_ref().map_or(req.name.trim(), |g| &g.name);
    let name = match &known {
        Some(p) => p.name.clone(),
        None if typed.is_empty() => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "give yourself a name first".to_owned(),
            ));
        }
        // One answer whether or not the id is anybody's, so it tells a
        // caller nothing about who plays here.
        None if name_is_an_id(&registry, typed) => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "that looks like an ID, not a name: give yourself another name".to_owned(),
            ));
        }
        None => typed.to_owned(),
    };

    let info = info_of(&s)?;
    let token = uuid::Uuid::new_v4().to_string();
    let stamp = now();
    let player_id = known.as_ref().map(|p| p.id.clone());
    let app_key = device
        .as_ref()
        .filter(|d| d.player_app)
        .map(|d| d.fingerprint.clone());
    let fingerprint = device.as_ref().map(|d| d.fingerprint.clone());
    let seat = Player {
        playback_revision: req.playback_revision,
        map_fog_v1: req.map_fog_v1,
        theories_v1: req.theories_v1,
        safety_v1: req.safety_v1,
        rolls_v1: req.rolls_v1,
        entered_code,
        name: name.clone(),
        joined_at: stamp.clone(),
        last_seen: stamp,
        connection_id: uuid::Uuid::new_v4().to_string(),
        device,
        player_id: player_id.clone(),
        gm,
        online: false,
        presence: Presence::default(),
        roster_key: uuid::Uuid::new_v4().to_string(),
        epoch: 0,
    };
    {
        let mut seats = s.players.lock().map_err(|_| poisoned())?;
        // A device taking back its own seat needs no new place.
        let full = |seats: &HashMap<String, Player>| {
            seats.len() >= MAX_SEATS && needs_new_seat(seats, &seat)
        };
        if full(&seats) {
            // Only guests who no longer hold their name make room; a paired
            // player's or GM's device keeps its seat however long it sleeps.
            let (now, grace) = (Instant::now(), s.roster.grace());
            seats.retain(|_, p| p.player_id.is_some() || p.holds_name(now, grace));
        }
        if full(&seats) {
            return Err(ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "the table is full".to_owned(),
            ));
        }
        // Spent by another request since it was looked up.
        if let Some(guest) = &returning
            && s.recovery.returning(&guest.fingerprint).is_none()
        {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "this device has already come back to the table".to_owned(),
            ));
        }
        if known.is_some() {
            seat_paired(&mut seats, token.clone(), seat, Instant::now());
        } else {
            if s.roster.name_held(&seat.name) {
                return Err(ApiError(
                    StatusCode::CONFLICT,
                    "the GM has just taken that name off the table: use another, or try again in a minute"
                        .to_owned(),
                ));
            }
            seat_guest(
                &mut seats,
                &registry,
                token.clone(),
                seat,
                Instant::now(),
                s.roster.grace(),
            )
            .map_err(|why| ApiError(StatusCode::CONFLICT, why.to_owned()))?;
        }
        if let Some(fingerprint) = &fingerprint {
            s.recovery.seated(fingerprint);
        }
    }
    s.recovery.touch();
    s.roster.wake();
    if let Some(p) = &known {
        // Paired before the app said what it is.
        if let Some(key) = app_key
            && p.devices
                .iter()
                .any(|d| d.fingerprint == key && !d.player_app)
        {
            let _ = players::mark_player_app(&state, &key);
        }
        let _ = players::touch(&state, &p.id);
    }
    Ok(Json(JoinResponse {
        token,
        info,
        name,
        recognized: known.is_some(),
        player_id,
        gm,
    }))
}

/// What a device says about itself: whether its user has gone idle.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceReport {
    pub away: bool,
}

/// A device reports that its user went idle, or came back. Away keeps the
/// time it started, so a repeated report does not reset "away for".
async fn report_presence<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    FromSeat(_, Json(report)): FromSeat<Json<PresenceReport>>,
) -> Result<StatusCode, ApiError> {
    let token = bearer(&headers);
    {
        let mut seats = s.players.lock().map_err(|_| poisoned())?;
        let seat = seats.get_mut(token).ok_or_else(|| {
            ApiError(
                StatusCode::UNAUTHORIZED,
                "not joined to this table".to_owned(),
            )
        })?;
        seat.presence.away_since = if report.away {
            seat.presence.away_since.or_else(|| Some(unix_ms()))
        } else {
            None
        };
    }
    s.roster.wake();
    Ok(StatusCode::NO_CONTENT)
}

/// Now, in Unix milliseconds: the roster's clock for "away since".
pub(super) fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

async fn elements<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
) -> Result<Json<Vec<ElementSummary>>, ApiError> {
    let who = authed(&s, &headers)?;
    let state = s.app.state::<AppState>();
    share::shared_summaries_for(&state, Some(&who.viewer()), who.map_fog_v1)
        .map(Json)
        .map_err(storage_error)
}

async fn element<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Element>, ApiError> {
    let who = authed(&s, &headers)?;
    let state = s.app.state::<AppState>();
    match share::shared_element_for(&state, &id, Some(&who.viewer()), who.map_fog_v1)
        .map_err(storage_error)?
    {
        Some(e) => Ok(Json(e)),
        None => Err(ApiError(StatusCode::NOT_FOUND, "not shared".to_owned())),
    }
}

/// Keep the permission, byte-alias and post-read checks identical for
/// seated players and both local and remote GM previews.
fn shared_asset(
    state: &AppState,
    path: &str,
    viewer: Option<&Viewer<'_>>,
) -> Result<Vec<u8>, ApiError> {
    let denied = || ApiError(StatusCode::NOT_FOUND, "not shared".to_owned());
    if path.starts_with(share::fog::PREFIX) {
        return share::fog::asset(state, path, viewer).map_err(|_| denied());
    }
    let allowed = || {
        share::shared_asset_paths(state, viewer)
            .map(|paths| paths.contains(path))
            .map_err(storage_error)
    };
    if !allowed()? {
        return Err(denied());
    }
    let bytes = crate::storage::scenes::read_player_asset(state, path).map_err(|_| denied())?;
    share::scene::check_player_asset(state, viewer, &bytes).map_err(|_| denied())?;
    if !allowed()? {
        return Err(denied());
    }
    Ok(bytes)
}

pub(super) fn preview_asset(
    state: &AppState,
    path: &str,
    player_id: Option<&str>,
) -> Result<Vec<u8>, ApiError> {
    let registry = players::load(state);
    let viewer = player_id
        .and_then(|id| players::find_by_id(&registry, id))
        .map(|p| Viewer {
            name: &p.name,
            player_id: Some(&p.id),
        });
    shared_asset(state, path, viewer.as_ref())
}

async fn asset<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(path): Path<String>,
) -> Result<Response, ApiError> {
    serve_asset(s, headers, AssetRequest::Seat(path)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssetPreview {
    path: String,
    player_id: Option<String>,
}

async fn gm_preview_asset<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    FromGm(_, Json(input)): FromGm<Json<AssetPreview>>,
) -> Result<Response, ApiError> {
    serve_asset(s, headers, AssetRequest::Preview(input)).await
}

enum AssetRequest {
    Seat(String),
    Preview(AssetPreview),
}

async fn serve_asset<R: tauri::Runtime>(
    s: Served<R>,
    headers: HeaderMap,
    request: AssetRequest,
) -> Result<Response, ApiError> {
    let who = authed(&s, &headers)?;
    let preview = matches!(request, AssetRequest::Preview(_));
    if preview {
        who.require_gm()?;
    }
    tokio::task::spawn_blocking(move || {
        let state = s.app.state::<AppState>();
        let (path, bytes) = match &request {
            AssetRequest::Preview(input) => (
                &input.path,
                preview_asset(&state, &input.path, input.player_id.as_deref())?,
            ),
            AssetRequest::Seat(path) => {
                if !who.map_fog_v1 && path.starts_with(share::fog::PREFIX) {
                    return Err(ApiError(StatusCode::NOT_FOUND, "not shared".into()));
                }
                (path, shared_asset(&state, path, Some(&who.viewer()))?)
            }
        };
        let current = authorize(&s, bearer(&headers), false)?;
        if preview {
            current.require_gm()?;
        }
        if current.epoch != who.epoch {
            return Err(ApiError(StatusCode::NOT_FOUND, "not shared".to_owned()));
        }
        Ok((
            [
                (header::CONTENT_TYPE, content_type_of(path)),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response())
    })
    .await
    .map_err(|_| poisoned())?
}

fn content_type_of(path: &str) -> &'static str {
    match path.rsplit('.').next().map(str::to_ascii_lowercase) {
        Some(ext) if ext == "png" => "image/png",
        Some(ext) if ext == "jpg" || ext == "jpeg" => "image/jpeg",
        Some(ext) if ext == "webp" => "image/webp",
        Some(ext) if ext == "gif" => "image/gif",
        Some(ext) if ext == "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

// ---- A GM's device --------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct GmCall {
    pub command: String,
    #[serde(default)]
    pub args: Value,
}

#[derive(Debug, Deserialize)]
pub struct UploadQuery {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

/// Runs a storage or table command for a GM working from another machine.
async fn gm_call<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    FromGm(who, Json(req)): FromGm<Json<GmCall>>,
) -> Result<Json<Value>, ApiError> {
    if req.command == "table_screen" {
        return screen::remote(s, &headers, who, req.args).await;
    }
    if req.command == "table_watch_screen" {
        return screen::remote_watch(s, &headers, who, req.args).await;
    }
    if req.command == "scene_command" {
        return screen::remote_library(s, &headers, who, req.args).await;
    }
    if req.command == "patch_campaign" {
        return screen::remote_patch(s, &headers, who, req.args).await;
    }
    if req.command == "save_element" {
        return screen::remote_save(s, &headers, who, req.args).await;
    }
    gm::call(&s.app, &req.command, req.args).await.map(Json)
}

/// Any asset of the campaign, for a GM's device.
async fn gm_asset<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(path): Path<String>,
) -> Result<Response, ApiError> {
    authed(&s, &headers)?.require_gm()?;
    let bytes = s
        .app
        .state::<AppState>()
        .read_asset(&path)
        .map_err(storage_error)?;
    Ok(([(header::CONTENT_TYPE, content_type_of(&path))], bytes).into_response())
}

/// A file from a GM's other machine, imported as if picked on this one.
async fn gm_upload<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    Path(kind): Path<String>,
    Query(q): Query<UploadQuery>,
    FromGm(_, body): FromGm<Bytes>,
) -> Result<Json<Value>, ApiError> {
    gm::upload(&s.app, &kind, q.id.as_deref(), q.name.as_deref(), &body).map(Json)
}

/// A player updating the sheet of the character the GM assigned to them.
async fn update_sheet<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    method: axum::http::Method,
    FromSeat(who, Json(sheet)): FromSeat<Json<Value>>,
) -> Result<Json<Element>, ApiError> {
    let state = s.app.state::<AppState>();
    let base = headers
        .get("x-base-version")
        .and_then(|h| h.to_str().ok())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| {
            ApiError(
                StatusCode::PRECONDITION_REQUIRED,
                "reload the sheet in a current client before saving".to_owned(),
            )
        })?;
    let patch = method == axum::http::Method::PATCH;
    match share::update_sheet(
        &state,
        &id,
        &who.viewer(),
        who.map_fog_v1,
        sheet,
        base,
        patch,
    )
    .map_err(storage_error)?
    {
        Some(e) => Ok(Json(e)),
        None => Err(ApiError(
            StatusCode::FORBIDDEN,
            "this character is not yours to edit".to_owned(),
        )),
    }
}

/// Where a player wants their token: a grid cell, column then row.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenMove {
    cell: [i64; 2],
}

/// A player moving their own character's token on the battle map. The new
/// place reaches every client the way any encounter change does.
async fn move_token<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    Path((id, combatant)): Path<(String, String)>,
    FromSeat(who, Json(input)): FromSeat<Json<TokenMove>>,
) -> Result<StatusCode, ApiError> {
    let state = s.app.state::<AppState>();
    let checked = share::token_move(&state, &id, &who.viewer(), &combatant, input.cell)
        .map_err(storage_error)?
        .map_err(|refusal| ApiError(StatusCode::FORBIDDEN, refusal.message().to_owned()))?;
    // Saved as the GM's own encounter edits are: a screen showing this
    // encounter is redrawn from the new file, not withdrawn for changing
    // underneath its approved picture.
    use tauri::Emitter as _;
    let saved = screen::save_scene_source(s.app.clone(), s.screen.clone(), None, checked)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    let _ = s.app.emit(
        crate::watcher::FILES_CHANGED_EVENT,
        DiskChanges::element(&saved.meta.id, &saved.version),
    );
    Ok(StatusCode::NO_CONTENT)
}

/// A player writing a note: a new file in the GM's campaign folder, theirs
/// and the GM's until they share it.
async fn create_note<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    FromSeat(who, Json(input)): FromSeat<Json<share::NoteInput>>,
) -> Result<Json<Element>, ApiError> {
    let state = s.app.state::<AppState>();
    share::create_note(&state, &who.viewer(), who.map_fog_v1, input)
        .map(Json)
        .map_err(storage_error)
}

/// The author of a note changing its title, body or sharing.
async fn update_note<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    Path(id): Path<String>,
    FromSeat(who, Json(input)): FromSeat<Json<share::NoteInput>>,
) -> Result<Json<Element>, ApiError> {
    let state = s.app.state::<AppState>();
    match share::update_note(&state, &id, &who.viewer(), who.map_fog_v1, input)
        .map_err(storage_error)?
    {
        Some(e) => Ok(Json(e)),
        None => Err(ApiError(
            StatusCode::FORBIDDEN,
            "this note is not yours to edit".to_owned(),
        )),
    }
}

/// The author of a note deleting it, file and all.
async fn delete_note<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let who = authed(&s, &headers)?;
    let state = s.app.state::<AppState>();
    if share::delete_note(&state, &id, &who.viewer()).map_err(storage_error)? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError(
            StatusCode::FORBIDDEN,
            "this note is not yours to delete".to_owned(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(last: u8) -> IpAddr {
        IpAddr::V4(std::net::Ipv4Addr::new(192, 168, 1, last))
    }

    #[test]
    fn asset_preview_uses_the_selected_player_and_checks_private_copies() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(dir.path().to_str().unwrap().into(), "Table".into(), None)
            .unwrap();
        let id = "11111111-2222-3333-4444-555555555555";
        let registry = serde_json::from_value::<Vec<players::PlayerRecord>>(json!([
            { "id":id, "name":"Mira" }
        ]))
        .unwrap();
        players::save(&state, &registry).unwrap();
        let path = "assets/portrait.png";
        let original = dir.path().join(path);
        std::fs::create_dir_all(dir.path().join("assets/screen")).unwrap();
        std::fs::write(&original, b"portrait").unwrap();
        let extra = json!({"shared": true, "audience": [id], "portrait": path});
        state
            .create_element(
                "character",
                "Mira",
                Some(serde_json::from_value(extra).unwrap()),
            )
            .unwrap();

        assert!(preview_asset(&state, path, None).is_err());
        assert!(preview_asset(&state, path, Some("unknown")).is_err());
        assert_eq!(
            preview_asset(&state, path, Some(id)).ok(),
            Some(b"portrait".to_vec())
        );
        let viewer = Viewer {
            name: "Mira",
            player_id: Some(id),
        };
        assert!(shared_asset(&state, path, Some(&viewer)).is_ok());

        std::fs::copy(&original, dir.path().join("assets/screen/private.png")).unwrap();
        assert!(state.read_asset(path).is_ok()); // The GM's unrestricted view still works.
        assert!(preview_asset(&state, path, Some(id)).is_err());
        assert!(shared_asset(&state, path, Some(&viewer)).is_err());
    }

    #[test]
    fn the_rooms_list_marks_this_table_and_links_each_page() {
        let table = |name: &str, addr: &str, endpoint: &str| discovery::FoundTable {
            id: name.to_owned(),
            name: name.to_owned(),
            system: None,
            addresses: vec![addr.to_owned()],
            endpoints: vec![endpoint.parse().unwrap()],
            screens_only: name == "Hidden",
        };
        let rooms = rooms_of(
            vec![
                table("Ours", "192.168.1.20:80", "192.168.1.20:80"),
                table("Vault", "192.168.1.31:80", "192.168.1.31:80"),
                // Unlisted, and connecting a screen: not a player's room.
                table("Hidden", "192.168.1.32:80", "192.168.1.32:80"),
                table("Keep", "192.168.1.20:47530", "192.168.1.20:47530"),
                table("Secure", "https://gm.lan", "192.168.1.40:443"),
            ],
            |t| t.name == "Ours",
        );
        let listed: Vec<_> = rooms.iter().map(|r| (r.url.as_str(), r.here)).collect();
        // This table first; another on this machine's address is not it.
        assert_eq!(
            listed,
            [
                ("http://192.168.1.20/", true),
                ("http://192.168.1.31/", false),
                ("http://192.168.1.20:47530/", false),
                ("https://gm.lan/", false)
            ]
        );
    }

    #[test]
    fn wrong_codes_lock_an_address_out_and_the_lock_runs_out() {
        let mut failures = HashMap::new();
        let t0 = Instant::now();
        for _ in 0..CODE_ATTEMPTS {
            assert_eq!(
                code_attempt(&mut failures, ip(7), false, t0),
                Attempt::Wrong
            );
        }
        // Locked now, even with the right code, and other addresses are not.
        assert!(matches!(
            code_attempt(&mut failures, ip(7), true, t0 + Duration::from_secs(1)),
            Attempt::Locked(_)
        ));
        assert_eq!(
            code_attempt(&mut failures, ip(8), true, t0 + Duration::from_secs(1)),
            Attempt::Allowed
        );
        // Once the lock has run out the right code gets in.
        assert_eq!(
            code_attempt(&mut failures, ip(7), true, t0 + CODE_LOCKOUT),
            Attempt::Allowed
        );
        assert!(!failures.contains_key(&ip(7)));
    }

    #[test]
    fn one_tap_joins_are_bounded_per_address_and_forgotten() {
        let mut joins = HashMap::new();
        let t0 = Instant::now();
        for _ in 0..EASY_JOINS {
            assert!(easy_join(&mut joins, ip(7), t0));
        }
        assert!(!easy_join(&mut joins, ip(7), t0));
        assert!(easy_join(&mut joins, ip(8), t0));
        assert!(easy_join(&mut joins, ip(7), t0 + CODE_MEMORY));
    }

    #[test]
    fn a_right_code_forgets_earlier_misses() {
        let mut failures = HashMap::new();
        let t0 = Instant::now();
        assert_eq!(
            code_attempt(&mut failures, ip(7), false, t0),
            Attempt::Wrong
        );
        assert_eq!(
            code_attempt(&mut failures, ip(7), true, t0),
            Attempt::Allowed
        );
        assert!(failures.is_empty());
    }

    const GRACE: Duration = Duration::from_secs(60);

    fn guest_seat(name: &str, seconds_ago: i64) -> Player {
        let when = (chrono::Utc::now() - chrono::Duration::seconds(seconds_ago))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        Player {
            playback_revision: None,
            map_fog_v1: false,
            theories_v1: false,
            safety_v1: false,
            rolls_v1: false,
            entered_code: false,
            name: name.to_owned(),
            joined_at: when.clone(),
            last_seen: when,
            connection_id: format!("seat-{name}"),
            device: None,
            player_id: None,
            gm: false,
            online: false,
            presence: Presence::default(),
            roster_key: format!("roster-{name}"),
            epoch: 0,
        }
    }

    fn seated(name: &str, seconds_ago: i64) -> HashMap<String, Player> {
        HashMap::from([("tok".to_owned(), guest_seat(name, seconds_ago))])
    }

    #[test]
    fn a_guest_name_is_never_an_id() {
        let registry = vec![players::PlayerRecord {
            id: "p1".to_owned(),
            name: "Mira".to_owned(),
            devices: Vec::new(),
            last_seen: None,
            gm: false,
        }];
        let id = "11111111-2222-3333-4444-555555555555";
        // Shaped like an id, whether or not anybody has it.
        assert!(name_is_an_id(&registry, id));
        assert!(name_is_an_id(&[], &id.to_uppercase()));
        assert!(name_is_an_id(&[], &format!("  {id}\t")));
        // A registry written by hand may hold ids of any shape.
        assert!(name_is_an_id(&registry, "p1"));
        assert!(name_is_an_id(&registry, " P1 "));
        assert!(!name_is_an_id(&[], "p1"));
        assert!(!name_is_an_id(&registry, "Tam"));
        assert!(!name_is_an_id(&registry, "Mira"));
    }

    #[test]
    fn guests_cannot_take_a_paired_or_seated_name() {
        let now = Instant::now();
        let mut registry = vec![players::PlayerRecord {
            id: "p1".to_owned(),
            name: "Mira".to_owned(),
            devices: Vec::new(),
            last_seen: Some("2026-12-01T19:00:00Z".to_owned()),
            gm: false,
        }];
        assert!(name_taken(&registry, &HashMap::new(), " mira ", None, now, GRACE).is_some());
        // The GM only wrote this name down: its owner still has to join.
        registry[0].last_seen = None;
        assert!(name_taken(&registry, &HashMap::new(), "Mira", None, now, GRACE).is_none());
        assert!(name_taken(&registry, &HashMap::new(), "Tam", None, now, GRACE).is_none());
        assert!(name_taken(&[], &seated("Tam", 5), "TAM", None, now, GRACE).is_some());
        // A name whose holder has gone quiet is free again.
        assert!(name_taken(&[], &seated("Tam", 300), "Tam", None, now, GRACE).is_none());
    }

    #[test]
    fn an_open_or_recently_closed_socket_holds_the_name() {
        let now = Instant::now();
        let mut seats = seated("Tam", 300);
        let seat = seats.get_mut("tok").unwrap();
        seat.presence.sockets = 1;
        assert!(name_taken(&[], &seats, "tam", None, now, GRACE).is_some());
        let seat = seats.get_mut("tok").unwrap();
        seat.presence.sockets = 0;
        seat.presence.last_closed = Some(now - Duration::from_secs(10));
        assert!(name_taken(&[], &seats, "tam", None, now, GRACE).is_some());
        // Away past the grace period, and silent over HTTP: free again.
        let seat = seats.get_mut("tok").unwrap();
        seat.presence.last_closed = Some(now - GRACE - Duration::from_secs(1));
        assert!(name_taken(&[], &seats, "tam", None, now, GRACE).is_none());
    }

    #[test]
    fn a_guest_saving_over_http_keeps_their_name_after_the_roster_drops_them() {
        let now = Instant::now();
        // The socket closed long ago, but a note was saved five seconds ago.
        let mut seats = seated("Tam", 5);
        let seat = seats.get_mut("tok").unwrap();
        seat.presence.first_connected = Some(now - Duration::from_secs(400));
        seat.presence.last_closed = Some(now - Duration::from_secs(300));
        let (roster, _) = share::build_roster(
            &[seat.roster_seat()],
            &[],
            share::RosterHost::default(),
            GRACE,
            now,
        );
        assert_eq!(roster.len(), 1, "only the host is shown");
        assert!(name_taken(&[], &seats, "Tam", None, now, GRACE).is_some());
    }

    #[test]
    fn admission_keeps_one_holder_per_guest_name() {
        let now = Instant::now();
        let mut seats = HashMap::new();
        seat_guest(
            &mut seats,
            &[],
            "a".into(),
            guest_seat("Tam", 0),
            now,
            GRACE,
        )
        .unwrap();
        // While the first holder is protected the name is refused.
        assert!(
            seat_guest(
                &mut seats,
                &[],
                "b".into(),
                guest_seat("TAM", 0),
                now,
                GRACE
            )
            .is_err()
        );
        assert_eq!(seats.len(), 1);
        // Once it holds the name no longer, a newcomer replaces it, and the
        // old token stops working.
        let old = seats.get_mut("a").unwrap();
        old.last_seen = (chrono::Utc::now() - chrono::Duration::seconds(300))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        old.presence.last_closed = Some(now - GRACE - Duration::from_secs(1));
        seat_guest(
            &mut seats,
            &[],
            "b".into(),
            guest_seat("tam", 0),
            now,
            GRACE,
        )
        .unwrap();
        assert!(!seats.contains_key("a"));
        assert!(seats.contains_key("b"));
        // Another name is untouched.
        seat_guest(
            &mut seats,
            &[],
            "c".into(),
            guest_seat("Jules", 0),
            now,
            GRACE,
        )
        .unwrap();
        assert_eq!(seats.len(), 2);
    }

    #[test]
    fn stored_names_keep_their_exact_spelling() {
        // Notes authorize by the joined name, so admission must not rewrite
        // it; only the roster cleans names for display.
        let now = Instant::now();
        let odd = format!("Mary  Jane\u{7}{}", "x".repeat(50));
        let mut seats = HashMap::new();
        seat_guest(&mut seats, &[], "a".into(), guest_seat(&odd, 0), now, GRACE).unwrap();
        assert_eq!(seats["a"].name, odd);
        let viewer = Viewer {
            name: &seats["a"].name,
            player_id: None,
        };
        let mut extra = crate::storage::Extra::new();
        extra.insert("author".into(), json!(odd));
        assert!(share::is_own_note(share::NOTE_KIND, &extra, &viewer));
    }

    #[test]
    fn inline_blocks_are_hashed_like_a_browser_does() {
        let html = "<script src=\"/a.js\"></script><script>alert(1)</script><style>b{}</style>";
        // SHA-256 of "alert(1)", as a CSP would list it.
        assert_eq!(
            inline_hashes(html, "<script>", "</script>"),
            " 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI='"
        );
        assert_eq!(
            inline_hashes(html, "<style>", "</style>")
                .matches("sha256-")
                .count(),
            1
        );
        assert!(page_csp().contains("script-src 'self' 'sha256-"));
    }

    #[test]
    fn inline_blocks_hash_the_same_whatever_the_line_endings() {
        // Escapes, not a multi-line literal: rustc turns CRLF in source into
        // LF, while `include_str!` keeps a CRLF checkout's bytes as they are.
        let lf = "<script>\nlet a = 1;\nlet b = 2;\n</script><style>\nb{}\n</style>";
        let crlf = "<script>\r\nlet a = 1;\r\nlet b = 2;\r\n</script><style>\r\nb{}\r\n</style>";
        let cr = "<script>\rlet a = 1;\rlet b = 2;\r</script><style>\rb{}\r</style>";
        for (open, close) in [("<script>", "</script>"), ("<style>", "</style>")] {
            let expected = inline_hashes(lf, open, close);
            assert_eq!(inline_hashes(crlf, open, close), expected);
            assert_eq!(inline_hashes(cr, open, close), expected);
        }
        // What a browser lists for the LF script: SHA-256 of its text.
        assert_eq!(
            inline_hashes(crlf, "<script>", "</script>"),
            format!(
                " 'sha256-{}'",
                BASE64_STANDARD.encode(Sha256::digest("\nlet a = 1;\nlet b = 2;\n"))
            )
        );
    }

    #[test]
    fn the_same_device_rejoins_under_its_name_at_once() {
        let now = Instant::now();
        let with_device = |name: &str, fp: &str| {
            let mut seat = guest_seat(name, 0);
            seat.device = Some(ConnectedDevice {
                fingerprint: fp.into(),
                public_key: "key".into(),
                label: "phone".into(),
                player_app: false,
            });
            seat
        };
        let mut seats = HashMap::new();
        let first = with_device("Tam", "fp-tam");
        let key = first.roster_key.clone();
        seat_guest(&mut seats, &[], "old".into(), first, now, GRACE).unwrap();
        seats.get_mut("old").unwrap().presence.sockets = 1;
        // Another device may not take the name while Tam holds it...
        let mut other = with_device("tam", "fp-other");
        other.roster_key = "roster-other".into();
        assert!(seat_guest(&mut seats, &[], "x".into(), other, now, GRACE).is_err());
        // ...but Tam's own device, back from leaving, sits straight down, in
        // the same place on the roster; the old seat is gone.
        let mut again = with_device("Tam", "fp-tam");
        again.roster_key = "roster-new".into();
        seat_guest(&mut seats, &[], "new".into(), again, now, GRACE).unwrap();
        assert!(!seats.contains_key("old"));
        assert_eq!(seats["new"].roster_key, key);
        // Until the new socket connects the person stays on the roster as
        // just disconnected, so their conversations are not ended.
        assert_eq!(seats["new"].presence.sockets, 0);
        assert_eq!(seats["new"].presence.last_closed, Some(now));
        // At a full table, taking back your own seat needs no new place.
        let mine = with_device("Tam", "fp-tam");
        assert!(!needs_new_seat(&seats, &mine));
        assert!(needs_new_seat(&seats, &with_device("Tam", "fp-other")));
        assert!(needs_new_seat(&seats, &guest_seat("Tam", 0)));
        // Without a device there is nothing to recognise: refused as before.
        assert!(
            seat_guest(
                &mut seats,
                &[],
                "y".into(),
                guest_seat("Tam", 0),
                now,
                GRACE
            )
            .is_err()
        );
    }

    #[test]
    fn a_removed_guests_name_is_held_for_the_grace_period() {
        let hub = RosterHub::new(GRACE);
        let mut seats = HashMap::from([("t".to_owned(), guest_seat("Tam", 0))]);
        let key = seats["t"].person_key();
        let names = guest_names_of(&seats, &key);
        assert_eq!(names, vec!["Tam".to_owned()]);
        for name in &names {
            hub.hold_name(name);
        }
        assert_eq!(remove_person(&mut seats, &key), 1);
        assert!(hub.name_held(" tam "), "held, whatever the case");
        assert!(!hub.name_held("Bo"));
        hub.advance(GRACE);
        assert!(!hub.name_held("Tam"), "free again after the grace period");
    }

    #[test]
    fn every_presence_module_is_served() {
        // Phones load the bubbles from the host; one missing module and the
        // whole component fails to import there, silently.
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/presence");
        let mut on_disk: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".js"))
            .collect();
        on_disk.sort();
        let mut served: Vec<String> = PRESENCE_MODULES
            .iter()
            .map(|(name, _)| (*name).to_owned())
            .collect();
        served.sort();
        assert_eq!(served, on_disk);
    }

    #[test]
    fn every_games_module_is_served() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/games");
        let mut on_disk: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".js"))
            .collect();
        on_disk.sort();
        let mut served: Vec<String> = GAMES_MODULES
            .iter()
            .map(|(name, _)| (*name).to_owned())
            .collect();
        served.sort();
        assert_eq!(served, on_disk);
    }

    #[test]
    fn every_safety_module_is_served() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/safety");
        let mut on_disk: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        on_disk.sort();
        let mut served: Vec<String> = SAFETY_MODULES
            .iter()
            .map(|(name, _)| (*name).to_owned())
            .collect();
        served.sort();
        assert_eq!(served, on_disk);
    }

    #[test]
    fn a_spotlight_for_one_person_reaches_only_them() {
        let everyone = Spotlight {
            seq: 1,
            element: Some("cave".into()),
            to: None,
        };
        let sees_all = |_: &str| true;
        assert_eq!(
            everyone.for_viewer(false, "guest:a", sees_all),
            Some("cave")
        );
        assert_eq!(
            everyone.for_viewer(false, "player:b", sees_all),
            Some("cave")
        );

        let for_ava = Spotlight {
            to: Some("player:ava".into()),
            ..everyone.clone()
        };
        assert_eq!(
            for_ava.for_viewer(false, "player:ava", sees_all),
            Some("cave")
        );
        assert_eq!(for_ava.for_viewer(false, "player:bo", sees_all), None);
        assert_eq!(for_ava.for_viewer(false, "guest:x", sees_all), None);
        // A GM's device hears of it whoever it is for.
        assert_eq!(
            for_ava.for_viewer(true, "player:gm", sees_all),
            Some("cave")
        );
        // Meant for them is not enough: they must be able to see it.
        assert_eq!(for_ava.for_viewer(false, "player:ava", |_| false), None);
        assert_eq!(
            Spotlight::default().for_viewer(true, "player:gm", sees_all),
            None
        );
    }

    #[test]
    fn removing_a_person_takes_all_their_seats_and_nobody_else() {
        let mut seats = HashMap::new();
        seats.insert("t1".to_owned(), guest_seat("Ava", 0));
        let mut bo_phone = guest_seat("Bo", 0);
        bo_phone.player_id = Some("bo".into());
        let mut bo_laptop = guest_seat("Bo laptop", 0);
        bo_laptop.player_id = Some("bo".into());
        seats.insert("t2".to_owned(), bo_phone);
        seats.insert("t3".to_owned(), bo_laptop);
        seats.insert("t4".to_owned(), guest_seat("Cy", 0));

        assert_eq!(remove_person(&mut seats, "player:bo"), 2);
        assert_eq!(remove_person(&mut seats, "guest:roster-Ava"), 1);
        assert_eq!(remove_person(&mut seats, "guest:roster-Ava"), 0);
        // A guest is known by their opaque roster key, never by name.
        assert_eq!(remove_person(&mut seats, "guest:Cy"), 0);
        assert_eq!(remove_person(&mut seats, "host"), 0);
        let left: Vec<&str> = seats.values().map(|p| p.name.as_str()).collect();
        assert_eq!(left, ["Cy"]);
    }
}
