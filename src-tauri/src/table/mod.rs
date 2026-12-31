//! Playing at a table over the local network.
//!
//! The GM hosts: a small HTTP server ([`server`]) hands out the shared parts
//! of the open campaign, announced with mDNS ([`discovery`]). Players join
//! from their own copy of the app ([`client`]) with the six-digit code the GM
//! reads out. [`share`] decides what "shared" means, for the server and for
//! the GM's own preview alike. A player the GM has marked as a GM gets the
//! whole campaign instead ([`gm`]): the GM's own second machine at the table.

mod client;
mod clocks;
mod discovery;
mod gm;
mod network;
pub mod players;
mod proof;
mod receiver;
mod recovery;
mod server;
pub mod share;

/// Playback peers move together. The player socket and scene files have
/// their own independent versions.
pub(crate) const PLAYBACK_REVISION: u32 = 3;
const PLAYBACK_UPDATE: &str =
    "Update the host and Campaign Forge apps together, then reload the table and screen pages.";

pub(crate) fn require_playback(revision: Option<u32>) -> Result<(), String> {
    if revision == Some(PLAYBACK_REVISION) {
        Ok(())
    } else {
        Err(PLAYBACK_UPDATE.to_owned())
    }
}

#[test]
fn native_and_web_clients_use_the_same_playback_revision() {
    assert!(
        include_str!("../../web/playback-revision.js").contains(&format!(
            "export const playbackRevision = {PLAYBACK_REVISION};"
        ))
    );
    assert!(
        include_str!("../../web/player.html")
            .contains(&format!("playbackRevision: {PLAYBACK_REVISION},"))
    );
}

// Shared by the host clock and installed transport. The bundled MP3
// contains forty 24 ms frames. Keep the browser's screen-sound.js in sync.
mod sound_timing {
    pub(super) const SEGMENTS: u8 = 8;
    pub(super) const CLIP_MS: i32 = 960 * SEGMENTS as i32;
    pub(super) const LEAD_MS: i32 = 1500;
}

use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tokio::sync::watch;

use crate::awake::{AwakeStatus, KeepAwake};
use crate::identity::HostKey;
use crate::storage::{AppState, Element, SaveElementInput};

pub use client::SessionInfo;
pub use discovery::FoundTable;
pub use gm::shared_stash;
pub use server::{Player, TableChange};

/// Everything about hosting and joining, managed by Tauri.
#[derive(Default)]
pub struct TableState {
    host: Mutex<Option<Host>>,
    client: Mutex<Option<client::Session>>,
    receiver: receiver::Receiver,
    browser: Mutex<Option<discovery::Browser>>,
}

struct Host {
    screen: std::sync::Arc<server::screen::ScreenHub>,
    port: u16,
    code: String,
    addresses: Vec<String>,
    /// Where this computer is on the network, followed while hosting.
    network: network::Network,
    /// `forge.local` while the mDNS announcement is up, so browsers can use
    /// a name instead of an IP.
    host_name: Option<String>,
    players: server::Players,
    stop: watch::Sender<bool>,
    spotlight: watch::Sender<server::Spotlight>,
    roster: std::sync::Arc<server::RosterHub>,
    messages: std::sync::Arc<server::MessageHub>,
    games: std::sync::Arc<server::GamesHub>,
    safety: std::sync::Arc<server::SafetyHub>,
    safety_rounds: std::sync::Arc<server::RoundHub>,
    rolls: std::sync::Arc<server::RollHub>,
    /// The hosting window's own seen reports (their rate limit).
    host_seen: Mutex<server::messages::ChatView>,
    /// Kept alive while hosting; dropping it unregisters the service.
    registration: Option<Box<dyn discovery::Announcement>>,
    announce_error: Option<String>,
    /// Whether the table is listed on the network (the GM's switch, on for
    /// every new table). Off, `forge.local` still answers.
    broadcast: bool,
    /// One-tap joins, on while the table is broadcast.
    easy: std::sync::Arc<server::EasyJoin>,
    recovery: std::sync::Arc<recovery::Recovery>,
    /// Whether devices will know this host again after a restart.
    recognizable: bool,
    /// Resumed, but on another port than before.
    port_changed: bool,
    /// Held while hosting; dropping it lets the computer sleep again.
    awake: KeepAwake,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatus {
    pub port: u16,
    pub code: String,
    /// `ip:port` pairs players can type if discovery fails.
    pub addresses: Vec<String>,
    /// Whether this computer has any address on a network right now.
    pub on_network: bool,
    /// Set for a while after the address players were told first is gone.
    pub address_change: Option<network::AddressChange>,
    /// mDNS name browsers can open instead of an IP, when announced.
    pub host_name: Option<String>,
    pub players: Vec<Player>,
    /// Set when the table is up but could not be announced on the network.
    pub announce_error: Option<String>,
    /// Element currently shown, if any.
    pub spotlight: Option<String>,
    /// Who it is shown to (a roster key), or `None` for everyone.
    pub spotlight_to: Option<String>,
    /// Who is at the table, as everyone there sees it.
    pub roster: Vec<share::RosterEntry>,
    /// Whether players may message each other (the host panel's switch).
    pub message_rules: server::messages::MessageRules,
    /// Whether the table is listed on the network for players' rooms lists
    /// and Find tables (the host panel's switch).
    pub broadcast: bool,
    /// The minigame switches (the host panel's), the games the host knows,
    /// and every open room.
    pub game_rules: server::games::GameRules,
    pub game_catalogue: std::borrow::Cow<'static, [server::games::GameInfo]>,
    pub game_rooms: Vec<server::games::RoomView>,
    /// The pause and Ask the table, with nothing about who.
    pub safety: server::safety::HostSafety,
    /// Roll requests and their results.
    pub rolls: Vec<share::rolls::Request>,
    /// Whether the table could be resumed after a crash.
    pub resumable: bool,
    /// Whether players would then come back by themselves. Not when this
    /// computer has nowhere safe to keep its host key.
    pub players_return: bool,
    /// Resumed on another port: browsers have to open the new address.
    pub port_changed: bool,
    /// Whether this computer is kept from sleeping while it hosts.
    pub awake: AwakeStatus,
}

/// A table that went down while hosting, for the GM to resume or not.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoneTable {
    pub started_at: chrono::DateTime<chrono::Utc>,
    /// When it was last known to be running.
    pub last_seen: chrono::DateTime<chrono::Utc>,
    /// Whether devices will recognise it and sit back down by themselves.
    pub players_return: bool,
}

impl Host {
    fn status(&self) -> HostStatus {
        let mut players: Vec<Player> = self
            .players
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        players.sort_by(|a, b| a.joined_at.cmp(&b.joined_at));
        let games = self.games.frame();
        HostStatus {
            port: self.port,
            code: self.code.clone(),
            addresses: self.addresses.clone(),
            on_network: self.network.is_up(),
            address_change: self.address_change(std::time::Instant::now()),
            host_name: self.host_name.clone(),
            players,
            announce_error: self.announce_error.clone(),
            spotlight: self.spotlight.borrow().element.clone(),
            spotlight_to: self.spotlight.borrow().to.clone(),
            roster: self.roster.current(),
            message_rules: self.messages.rules(),
            broadcast: self.broadcast,
            game_rules: games.rules,
            game_catalogue: games.catalogue,
            game_rooms: games.rooms,
            safety: server::safety::host_view(&self.safety, &self.safety_rounds),
            rolls: self.rolls.requests(),
            resumable: self.recovery.is_kept(),
            players_return: self.recognizable,
            port_changed: self.port_changed,
            awake: self.awake.status(),
        }
    }
}

impl Drop for Host {
    /// Only stopping and quitting get here. After a crash the file is left,
    /// which is how the next start knows.
    fn drop(&mut self) {
        self.recovery.end();
        self.screen.stop();
        let _ = self.stop.send(true);
    }
}

type CommandResult<T> = Result<T, String>;

fn lock<T>(m: &Mutex<T>) -> CommandResult<std::sync::MutexGuard<'_, T>> {
    m.lock().map_err(|_| "table state poisoned".to_owned())
}

/// Six digits from a fresh UUID. Not cryptography; it keeps the neighbours
/// out, which is all a living-room table needs.
fn join_code() -> String {
    let bytes = uuid::Uuid::new_v4();
    let n = u32::from_le_bytes([
        bytes.as_bytes()[0],
        bytes.as_bytes()[1],
        bytes.as_bytes()[2],
        bytes.as_bytes()[3],
    ]);
    format!("{:06}", n % 1_000_000)
}

/// Shows an unlisted table to the screens on the network while the GM is
/// connecting one. Best effort: the address and room code always work.
async fn announce_to_screens(
    app: AppHandle,
    hub: std::sync::Arc<server::screen::ScreenHub>,
    mut stop: watch::Receiver<bool>,
) {
    let mut connecting = hub.connecting();
    loop {
        let open = *connecting.borrow_and_update();
        if let Ok(mut guard) = app.state::<TableState>().host.lock()
            && let Some(host) = guard.as_mut()
            && std::sync::Arc::ptr_eq(&host.screen, &hub)
            && let Some(registration) = host.registration.as_mut()
        {
            let _ = registration.show_to_screens(open);
        }
        tokio::select! {
            _ = stop.changed() => return,
            changed = connecting.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            // It also closes by itself, with nobody asking.
            () = tokio::time::sleep(std::time::Duration::from_secs(1)), if open => hub.expire(),
        }
    }
}

// ---- Hosting --------------------------------------------------------------

/// Starts hosting. `broadcast` (on unless said otherwise) lists the table
/// on the network from the start; off, only `forge.local` is announced.
/// `keep_awake` (likewise) keeps this computer from sleeping meanwhile.
#[tauri::command]
pub async fn table_start_hosting(
    app: AppHandle,
    table: State<'_, TableState>,
    broadcast: Option<bool>,
    keep_awake: Option<bool>,
) -> CommandResult<HostStatus> {
    let how = Hosting::Fresh(broadcast.unwrap_or(true));
    host_table(app, table, how, keep_awake.unwrap_or(true)).await
}

/// Hosts the table that went down, with its code, listing choice and guests,
/// and its port when that is free. `keep_awake` as for a new one.
#[tauri::command]
pub async fn table_resume_hosting(
    app: AppHandle,
    table: State<'_, TableState>,
    keep_awake: Option<bool>,
) -> CommandResult<HostStatus> {
    host_table(app, table, Hosting::Resumed, keep_awake.unwrap_or(true)).await
}

/// The open campaign's table that went down while hosting, if there is one.
/// Off the main thread: a key store may take its time.
#[tauri::command(async)]
pub fn table_gone(
    app: AppHandle,
    table: State<'_, TableState>,
) -> CommandResult<Option<GoneTable>> {
    if lock(&table.host)?.is_some() {
        return Ok(None);
    }
    let campaign = app.state::<AppState>().current_campaign();
    Ok(campaign
        .and_then(|meta| gone_table(&app, &meta.id))
        .map(|saved| GoneTable {
            started_at: saved.started_at,
            last_seen: saved.updated_at,
            players_return: recognized_as(&saved, HostKey::load_or_create()),
        }))
}

/// Whether players would take a host with `key` for the one that went down.
/// They would not when either run had to use a temporary key.
fn recognized_as(saved: &recovery::SavedTable, key: Result<HostKey, String>) -> bool {
    key.is_ok_and(|key| proof::HostIdentity::new(key).table(&saved.campaign) == saved.table)
}

/// The GM would rather not resume it: it is not offered again.
#[tauri::command]
pub fn table_forget_gone(app: AppHandle, table: State<'_, TableState>) -> CommandResult<()> {
    // Held throughout, so a table that starts meanwhile keeps its own file.
    let host = lock(&table.host)?;
    let campaign = app.state::<AppState>().current_campaign();
    if host.is_none()
        && let Some(campaign) = campaign
        && let Some(file) = session_file(&app)
    {
        recovery::decline(&file, &campaign.id, chrono::Utc::now())
            .map_err(|e| format!("could not keep the list of devices you removed: {e}"))?;
    }
    Ok(())
}

fn session_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    Some(dir.join(recovery::FILE_NAME))
}

fn gone_table(app: &AppHandle, campaign: &str) -> Option<recovery::SavedTable> {
    recovery::read(&session_file(app)?, campaign, chrono::Utc::now())
}

enum Hosting {
    /// A new table, listed on the network or not.
    Fresh(bool),
    Resumed,
}

async fn host_table(
    app: AppHandle,
    table: State<'_, TableState>,
    how: Hosting,
    keep_awake: bool,
) -> CommandResult<HostStatus> {
    let meta = app
        .state::<AppState>()
        .current_campaign()
        .ok_or_else(|| "open a campaign before hosting a table".to_owned())?;
    if let Some(existing) = lock(&table.host)?.as_ref() {
        return Ok(existing.status());
    }
    let file = session_file(&app);
    let now = chrono::Utc::now();
    let (code, port, start) = match how {
        Hosting::Fresh(listed) => {
            let start = recovery::fresh(file.as_deref(), &meta.id, listed, now);
            (join_code(), None, start)
        }
        Hosting::Resumed => {
            let gone = gone_table(&app, &meta.id)
                .ok_or("There is no table to resume. Start hosting instead.")?;
            let start = recovery::Start {
                listed: gone.listed,
                guests: gone.guests,
                removed: gone.removed,
            };
            (gone.code, Some(gone.port), start)
        }
    };
    if let Some(file) = &file {
        recovery::make_room(file, &meta.id, now);
    }
    let broadcast = start.listed;
    let ips = discovery::lan_ipv4_addresses().unwrap_or_default();
    let game_rules = server::games::GameRules::from_meta(&meta.extra);
    let running = server::start(
        app.clone(),
        code.clone(),
        game_rules,
        server::Resumable {
            file,
            campaign: meta.id.clone(),
            port,
            start,
        },
    )
    .await?;
    let (now_on, origin) = (running.port, running.origin.clone());
    let announce: network::Announce = Box::new(move |ips, listed| {
        let system = meta.system.as_deref();
        discovery::register(&meta.name, system, ips, now_on, origin.as_deref(), listed)
            .map(|r| Box::new(r) as Box<dyn discovery::Announcement>)
    });
    let network = network::Network::new(now_on, running.origin, ips, announce);
    let (registration, announce_error) = match network.announce(broadcast) {
        Ok(r) => (Some(r), None),
        Err(e) => (None, Some(e)),
    };
    // Listed, a table lets new devices tap Join without the code; an
    // announcement that failed lists nothing, so asks for the code.
    let easy = broadcast && registration.is_some();
    running.easy.set(easy);
    let host = Host {
        screen: running.screen,
        port: running.port,
        code,
        addresses: network.addresses(),
        host_name: registration.as_ref().and_then(|_| network.host_name()),
        network,
        players: running.players,
        stop: running.stop,
        spotlight: running.spotlight,
        roster: running.roster,
        messages: running.messages,
        games: running.games,
        safety: running.safety,
        safety_rounds: running.safety_rounds,
        rolls: running.rolls,
        host_seen: Mutex::default(),
        registration,
        announce_error,
        broadcast,
        easy: running.easy,
        recovery: running.recovery,
        recognizable: running.recognizable,
        port_changed: port.is_some_and(|port| port != running.port),
        awake: ask_awake(keep_awake).await,
    };
    // From the start, so a table with only paired devices can be resumed.
    host.recovery.begin();
    let announcing = announce_to_screens(app.clone(), host.screen.clone(), host.stop.subscribe());
    let stop = host.stop.subscribe();
    let status = table.open(host)?;
    tauri::async_runtime::spawn(announcing);
    tauri::async_runtime::spawn(network::follow(
        app.clone(),
        stop,
        network::PACE,
        discovery::lan_ipv4_addresses,
    ));
    Ok(status)
}

/// On Linux this waits for D-Bus, so never on the window's own thread.
async fn ask_awake(on: bool) -> KeepAwake {
    tauri::async_runtime::spawn_blocking(move || KeepAwake::new(on))
        .await
        .unwrap_or_else(|_| KeepAwake::unavailable())
}

#[tauri::command]
pub fn table_stop_hosting(table: State<'_, TableState>) -> CommandResult<()> {
    // Dropping the host stops the server and unregisters the service.
    *lock(&table.host)? = None;
    Ok(())
}

impl TableState {
    fn open(&self, host: Host) -> CommandResult<HostStatus> {
        let status = host.status();
        *lock(&self.host)? = Some(host);
        Ok(status)
    }

    /// Called when the app is quitting: tell waiting players the table
    /// closed and give the server a moment to deliver that before the
    /// process goes away.
    pub fn shutdown(&self) {
        let had_players = {
            let Ok(mut guard) = self.host.lock() else {
                return;
            };
            let had = guard
                .as_ref()
                .is_some_and(|h| h.players.lock().map(|p| !p.is_empty()).unwrap_or(false));
            *guard = None;
            had
        };
        if had_players {
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
    }
}

impl TableState {
    pub fn host_status(&self) -> CommandResult<Option<HostStatus>> {
        Ok(lock(&self.host)?.as_ref().map(Host::status))
    }

    /// Shows an element on every player's screen, or only to the person
    /// with roster key `to` (`id` `None` clears it). That person must be at
    /// the table and able to see the element, or nothing changes.
    pub fn set_spotlight(
        &self,
        state: &AppState,
        id: Option<String>,
        to: Option<String>,
    ) -> CommandResult<HostStatus> {
        let guard = lock(&self.host)?;
        let host = guard
            .as_ref()
            .ok_or_else(|| "not hosting a table".to_owned())?;
        let to = if id.is_some() { to } else { None };
        if id.as_deref().is_some_and(|id| state.editing_fog(id)) {
            return Err("Apply or discard the fog draft before showing the map.".into());
        }
        if let (Some(id), Some(key)) = (&id, &to) {
            let (name, player_id, capable) = host
                .players
                .lock()
                .map_err(|_| "player list poisoned".to_owned())?
                .values()
                .find(|p| &p.person_key() == key)
                .map(|p| (p.name.clone(), p.player_id.clone(), p.map_fog_v1))
                .ok_or_else(|| "They are no longer at the table.".to_owned())?;
            let viewer = share::Viewer {
                name: &name,
                player_id: player_id.as_deref(),
            };
            let visible = share::shared_element_for(state, id, Some(&viewer), capable)
                .map_err(|e| e.to_string())?
                .is_some();
            if !visible {
                return Err(format!(
                    "{} cannot see that element yet. Share it with them first.",
                    share::roster::display_name(&name)
                ));
            }
        }
        host.spotlight.send_modify(|s| {
            s.seq += 1;
            s.element = id;
            s.to = to;
        });
        Ok(host.status())
    }

    /// Takes a person away from the table: every seat they hold goes, and
    /// each of their devices is sent back to its join screen. They may join
    /// again (a guest needs the code; a paired device does not). Only the
    /// hosting window can do this; it is not reachable from `/api/gm/call`.
    pub fn remove_person(&self, key: &str) -> CommandResult<HostStatus> {
        if key == "host" {
            return Err("The host cannot be removed from their own table.".to_owned());
        }
        let guard = lock(&self.host)?;
        let host = guard
            .as_ref()
            .ok_or_else(|| "not hosting a table".to_owned())?;
        let removed = {
            let mut seats = host
                .players
                .lock()
                .map_err(|_| "player list poisoned".to_owned())?;
            // A removed guest's name is held for a minute, as when they
            // leave: guest notes are matched by name.
            for name in server::guest_names_of(&seats, key) {
                host.roster.hold_name(&name);
            }
            // Sent away means needing the code to come back, broadcast or not.
            for seat in seats.values().filter(|p| p.person_key() == key) {
                if let Some(device) = &seat.device {
                    host.easy.turn_away(&device.fingerprint);
                    host.recovery.remove(&device.fingerprint);
                }
            }
            server::remove_person(&mut seats, key)
        };
        if removed == 0 {
            return Err("They have already left the table.".to_owned());
        }
        // Written before the GM hears it is done: a crash straight after
        // must not let them back in.
        host.recovery.save();
        // Nothing stays shown to someone who is not there.
        host.spotlight.send_if_modified(|s| {
            if s.to.as_deref() != Some(key) {
                return false;
            }
            s.seq += 1;
            s.element = None;
            s.to = None;
            true
        });
        // Their sockets notice on the roster's next publish and close.
        host.roster.wake();
        Ok(host.status())
    }

    /// Pairs a connected device with a player: an existing one (`player_id`)
    /// or a new one named `name`. From then on that device joins without a
    /// code and counts as that player for audiences and character ownership.
    pub fn bind_device<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        connection_id: &str,
        player_id: Option<&str>,
        name: Option<&str>,
    ) -> CommandResult<HostStatus> {
        let guard = lock(&self.host)?;
        let host = guard
            .as_ref()
            .ok_or_else(|| "not hosting a table".to_owned())?;
        let (device, join_name, revision) = {
            let players = host
                .players
                .lock()
                .map_err(|_| "player list poisoned".to_owned())?;
            let p = players
                .values()
                .find(|p| p.connection_id == connection_id)
                .ok_or_else(|| "that connection is gone".to_owned())?;
            let d = p.device.clone().ok_or_else(|| {
                "that device cannot be paired (it joined from a browser)".to_owned()
            })?;
            (d, p.name.clone(), p.playback_revision)
        };
        let state = app.state::<AppState>();
        let player_app = device.player_app;
        if !player_app
            && revision != Some(PLAYBACK_REVISION)
            && player_id.is_some_and(|id| {
                players::find_by_id(&players::load(&state), id).is_some_and(|p| p.gm)
            })
        {
            return Err(PLAYBACK_UPDATE.to_owned());
        }
        let record = players::bind_device(
            &state,
            player_id,
            name.unwrap_or(&join_name),
            players::PlayerDevice {
                fingerprint: device.fingerprint,
                public_key: device.public_key,
                label: device.label,
                added_at: String::new(),
                player_app,
            },
        )
        .map_err(|e| e.to_string())?;
        if let Ok(mut players) = host.players.lock()
            && let Some(p) = players
                .values_mut()
                .find(|p| p.connection_id == connection_id)
        {
            p.player_id = Some(record.id.clone());
            p.name = record.name.clone();
            p.gm = record.gm && !player_app;
            // A new person on this seat: commands sent as the old one are
            // refused from now on.
            p.epoch += 1;
        }
        host.recovery.touch();
        // The registry was saved before the seat changed; rebuild from both.
        host.roster.wake();
        // Wake its sockets even if the roster looks the same (re-paired as
        // the same player): the new epoch must reach them with a snapshot.
        host.messages.wake();
        Ok(host.status())
    }
}

/// Shows an element on every player's screen, or only to `to` (a roster
/// key); `None` clears the spotlight.
#[tauri::command]
pub fn table_spotlight(
    app: AppHandle,
    table: State<'_, TableState>,
    id: Option<String>,
    to: Option<String>,
) -> CommandResult<HostStatus> {
    table.set_spotlight(&app.state::<AppState>(), id, to)
}

/// Lists the table on the network or takes it off the lists. Listed, new
/// devices may tap Join without the code; off, players join by address and
/// code as always, and seated phones keep `forge.local`.
/// The hosting window only: not in the `/api/gm/call` dispatcher.
#[tauri::command]
pub fn table_set_broadcast(table: State<'_, TableState>, on: bool) -> CommandResult<HostStatus> {
    let mut guard = lock(&table.host)?;
    let host = guard
        .as_mut()
        .ok_or_else(|| "not hosting a table".to_owned())?;
    let registration = host.registration.as_mut().ok_or_else(|| {
        "The table could not be announced on this network, so it is not listed anyway.".to_owned()
    })?;
    registration.set_listed(on)?;
    host.broadcast = on;
    host.easy.set(on);
    host.recovery.set_listed(on);
    Ok(host.status())
}

/// Keeps this computer awake while it hosts, or lets it sleep.
/// The hosting window only: not in the `/api/gm/call` dispatcher.
#[tauri::command]
pub async fn table_set_keep_awake(
    table: State<'_, TableState>,
    on: bool,
) -> CommandResult<HostStatus> {
    let awake = ask_awake(on).await;
    let mut guard = lock(&table.host)?;
    let host = guard
        .as_mut()
        .ok_or_else(|| "not hosting a table".to_owned())?;
    host.awake = awake;
    Ok(host.status())
}

/// Takes a person (by roster key) away from the table. The hosting window
/// only: not in the `/api/gm/call` dispatcher.
#[tauri::command]
pub fn table_remove_person(table: State<'_, TableState>, key: String) -> CommandResult<HostStatus> {
    table.remove_person(&key)
}

#[tauri::command]
pub fn table_bind_device(
    app: AppHandle,
    table: State<'_, TableState>,
    token: String,
    player_id: Option<String>,
    name: Option<String>,
) -> CommandResult<HostStatus> {
    table.bind_device(&app, &token, player_id.as_deref(), name.as_deref())
}

/// The campaign's players and their paired devices.
#[tauri::command]
pub fn table_players(app: AppHandle) -> CommandResult<Vec<players::PlayerRecord>> {
    Ok(players::load(&app.state::<AppState>()))
}

#[tauri::command]
pub fn table_host_status(table: State<'_, TableState>) -> CommandResult<Option<HostStatus>> {
    table.host_status()
}

pub(crate) async fn patch_campaign(
    app: AppHandle,
    input: crate::storage::CampaignPatch,
) -> CommandResult<crate::storage::CampaignMeta> {
    if input.extra.contains_key("calendar") {
        let table = app.state::<TableState>();
        let hub = lock(&table.host)?.as_ref().map(|host| host.screen.clone());
        if let Some(hub) = hub {
            return server::screen::patch_campaign(app, hub, None, input).await;
        }
    }
    app.state::<AppState>()
        .patch_campaign(input)
        .map_err(|e| e.to_string())
}

pub(crate) async fn save_element(
    app: AppHandle,
    input: SaveElementInput,
) -> CommandResult<Element> {
    let table = app.state::<TableState>();
    // Every page saves through here. A table in trouble must not stop that.
    let hub = lock(&table.host)
        .ok()
        .and_then(|host| host.as_ref().map(|host| host.screen.clone()));
    if let Some(hub) = hub
        && hub.needs_source_save(&input)
    {
        return server::screen::save_scene_source(app, hub, None, input).await;
    }
    app.state::<AppState>()
        .save_element(input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn table_screen(
    app: AppHandle,
    table: State<'_, TableState>,
    input: server::screen::Command,
) -> CommandResult<server::screen::Status> {
    let hub = lock(&table.host)?
        .as_ref()
        .ok_or("The table is no longer hosting.")?
        .screen
        .clone();
    server::screen::control(app, hub, None, input).await
}

#[tauri::command]
pub async fn table_watch_screen(
    app: AppHandle,
    table: State<'_, TableState>,
    input: server::screen::Watch,
) -> CommandResult<Value> {
    let hub = hosting(&table)?.as_ref().unwrap().screen.clone();
    server::screen::watch_screen(app, hub, None, input).await
}

#[tauri::command]
pub async fn table_watch_asset(
    app: AppHandle,
    table: State<'_, TableState>,
    input: Value,
    remote: bool,
) -> CommandResult<tauri::ipc::Response> {
    let bytes = if remote {
        session(&table)?.watch_asset(&input).await?
    } else {
        let hub = hosting(&table)?.as_ref().unwrap().screen.clone();
        server::screen::read_asset(app, hub, None, input)
            .await?
            .to_vec()
    };
    Ok(tauri::ipc::Response::new(bytes))
}

/// Private scene preparation is also available with no table running.
#[tauri::command]
pub async fn scene_command(
    app: AppHandle,
    table: State<'_, TableState>,
    input: Value,
) -> CommandResult<Value> {
    let hub = lock(&table.host)?.as_ref().map(|host| host.screen.clone());
    server::screen::library(app, hub, None, input).await
}

// ---- Messages (the hosting window) ------------------------------------------

/// Who the Chat plugin is on for in the open campaign right now. Each
/// command below reads it before taking the host lock and hands it to the
/// hub, so the GM's own sends are checked against the setting as it is.
fn chat_audience(app: &AppHandle) -> crate::storage::plugins::Audience {
    share::chat::audience_now(&app.state::<AppState>())
}

fn hosting(table: &TableState) -> CommandResult<std::sync::MutexGuard<'_, Option<Host>>> {
    let guard = lock(&table.host)?;
    if guard.is_none() {
        return Err("not hosting a table".to_owned());
    }
    Ok(guard)
}

/// The hosting GM sends a message. Only this window speaks as the host;
/// none of these commands is reachable from `/api/gm/call`.
#[tauri::command]
pub fn table_send_message(
    app: AppHandle,
    table: State<'_, TableState>,
    to: String,
    cid: Option<String>,
    text: String,
    client_id: String,
) -> CommandResult<server::messages::ChatAck> {
    let audience = chat_audience(&app);
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.messages.set_audience(audience);
    Ok(host.messages.send(
        0,
        server::messages::HOST_KEY,
        server::messages::Outgoing {
            to: &to,
            cid: cid.as_deref(),
            client_id: &client_id,
            text: &text,
            invite: None,
        },
        std::time::Instant::now(),
        server::messages::unix_now(),
    ))
}

#[tauri::command]
pub fn table_set_typing(
    app: AppHandle,
    table: State<'_, TableState>,
    to: String,
    on: bool,
) -> CommandResult<()> {
    let audience = chat_audience(&app);
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.messages.set_audience(audience);
    host.messages.typing(
        0,
        server::messages::HOST_KEY,
        &to,
        on,
        std::time::Instant::now(),
    );
    Ok(())
}

#[tauri::command]
pub fn table_mark_seen(
    app: AppHandle,
    table: State<'_, TableState>,
    cid: String,
    seq: u64,
) -> CommandResult<()> {
    let audience = chat_audience(&app);
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.messages.set_audience(audience);
    let mut view = lock(&host.host_seen)?;
    host.messages.seen(
        &mut view,
        server::messages::HOST_KEY,
        &cid,
        seq,
        std::time::Instant::now(),
    );
    Ok(())
}

/// The hosting GM mutes (or unmutes) one of their conversations.
#[tauri::command]
pub fn table_mute_chat(
    app: AppHandle,
    table: State<'_, TableState>,
    cid: String,
    on: bool,
) -> CommandResult<()> {
    let audience = chat_audience(&app);
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.messages.set_audience(audience);
    host.messages
        .mute(server::messages::HOST_KEY, &cid, on)
        .then_some(())
        .ok_or_else(|| "not in that conversation".to_owned())
}

/// The GM's minigame switches: whether games are on, and which. Saved with
/// the campaign so next session starts the same way. Rooms of games no
/// longer offered close at once. The hosting window only.
#[tauri::command]
pub fn table_game_rules(
    app: AppHandle,
    table: State<'_, TableState>,
    enabled: bool,
    games: Vec<String>,
) -> CommandResult<server::games::GameRules> {
    let rules = {
        let guard = hosting(&table)?;
        let host = guard.as_ref().expect("checked");
        host.games
            .set_rules(server::games::GameRules { enabled, games })
    };
    let state = app.state::<AppState>();
    if state.current_campaign().is_some() {
        let mut extra = crate::storage::Extra::new();
        extra.insert(server::games::RULES_KEY.to_owned(), rules.saved());
        state
            .update_campaign(None, None, Some(extra))
            .map_err(|e| e.to_string())?;
    }
    Ok(rules)
}

/// Closes a game room, whatever its state. The hosting window only.
#[tauri::command]
pub fn table_game_close(table: State<'_, TableState>, room: String) -> CommandResult<HostStatus> {
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.games
        .close(None, &room, std::time::Instant::now(), server::unix_ms())
        .map_err(|why| why.message())?;
    Ok(host.status())
}

// ---- Safety ------------------------------------------------------------------

/// The hosting GM pauses the table: the same pause a player's button
/// raises. Prints and returns nothing about it.
#[tauri::command]
pub fn table_safety_pause(app: AppHandle, table: State<'_, TableState>) -> CommandResult<()> {
    let enabled = server::safety::enabled_now(&app.state::<AppState>());
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.safety.set_enabled(enabled);
    host.safety.pause();
    Ok(())
}

/// The hosting GM ends the pause `id`, and no newer one.
#[tauri::command]
pub fn table_safety_resume(table: State<'_, TableState>, id: String) -> CommandResult<()> {
    let guard = hosting(&table)?;
    guard.as_ref().expect("checked").safety.resume(&id);
    Ok(())
}

/// What a GM does with a round of Ask the table.
#[derive(Debug, serde::Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", deny_unknown_fields)]
pub enum RoundAction {
    Open,
    Close {
        id: String,
    },
    /// Saves a reviewed entry, reworded or not, in one of the lists.
    #[serde(rename_all = "camelCase")]
    Accept {
        campaign_id: String,
        id: String,
        list: crate::storage::safety::List,
        text: String,
    },
    Discard {
        id: String,
    },
}

impl TableState {
    /// Runs one round action, for the hosting window or a joined GM.
    pub fn safety_round(&self, state: &AppState, action: RoundAction) -> CommandResult<()> {
        let rounds = {
            let guard = hosting(self)?;
            guard.as_ref().expect("checked").safety_rounds.clone()
        };
        let gone = || "Another GM has already gone through that entry.".to_owned();
        match action {
            RoundAction::Open => rounds.open(),
            RoundAction::Close { id } => rounds.close(&id),
            RoundAction::Discard { id } => {
                rounds.take(&id).ok_or_else(gone)?;
            }
            RoundAction::Accept {
                campaign_id,
                id,
                list,
                text,
            } => {
                // Out of the review first, so two GMs can't both save it.
                let entry = rounds.take(&id).ok_or_else(gone)?;
                let add = crate::storage::safety::SafetyEdit::Add { list, text };
                if let Err(e) = state.edit_table_safety(&campaign_id, &add) {
                    rounds.put_back(entry);
                    return Err(e.to_string());
                }
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub fn table_safety_round(
    app: AppHandle,
    table: State<'_, TableState>,
    action: RoundAction,
) -> CommandResult<()> {
    table.safety_round(&app.state::<AppState>(), action)
}

// ---- Roll requests -----------------------------------------------------------

/// The parts of a hosted table that asking for rolls needs.
type RollDesk = (
    std::sync::Arc<server::RollHub>,
    server::Players,
    std::sync::Arc<server::RosterHub>,
);

impl TableState {
    /// Taken out of the lock, so no page is read while it is held.
    fn roll_desk(&self) -> CommandResult<RollDesk> {
        let guard = hosting(self)?;
        let host = guard.as_ref().expect("checked");
        Ok((
            host.rolls.clone(),
            host.players.clone(),
            host.roster.clone(),
        ))
    }

    /// Who can be asked to roll, for the hosting window or a joined GM.
    pub fn roll_people(&self, state: &AppState) -> CommandResult<Vec<server::rolls::Candidate>> {
        let (_, players, roster) = self.roll_desk()?;
        server::rolls::candidates(state, &players, &roster)
    }

    /// Runs one roll action, for the hosting window or a joined GM.
    pub fn roll(&self, state: &AppState, action: server::rolls::RollAction) -> CommandResult<()> {
        let (rolls, players, roster) = self.roll_desk()?;
        rolls.act(state, &players, &roster, action)
    }
}

#[tauri::command]
pub fn table_roll_people(
    app: AppHandle,
    table: State<'_, TableState>,
) -> CommandResult<Vec<server::rolls::Candidate>> {
    table.roll_people(&app.state::<AppState>())
}

#[tauri::command]
pub fn table_roll(
    app: AppHandle,
    table: State<'_, TableState>,
    action: server::rolls::RollAction,
) -> CommandResult<()> {
    table.roll(&app.state::<AppState>(), action)
}

/// Whether players may message each other (the GM always may, and may
/// always be messaged).
#[tauri::command]
pub fn table_message_rules(
    table: State<'_, TableState>,
    players_may_message: bool,
) -> CommandResult<server::messages::MessageRules> {
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    let rules = server::messages::MessageRules {
        players_may_message,
    };
    host.messages.set_rules(rules);
    Ok(rules)
}

/// The hosting GM's conversations, typing and rules as they are now; the
/// `table://chats` event then carries what changes.
#[tauri::command]
pub fn table_chats(
    app: AppHandle,
    table: State<'_, TableState>,
) -> CommandResult<server::messages::ChatFrame> {
    let audience = chat_audience(&app);
    let guard = hosting(&table)?;
    let host = guard.as_ref().expect("checked");
    host.messages.set_audience(audience);
    Ok(host.messages.host_snapshot(std::time::Instant::now()))
}

// ---- Discovery ------------------------------------------------------------

/// Starts browsing (idempotent) and returns what has been found so far.
#[tauri::command]
pub fn table_discover(table: State<'_, TableState>) -> CommandResult<Vec<FoundTable>> {
    let mut guard = lock(&table.browser)?;
    if guard.is_none() {
        *guard = Some(discovery::Browser::start()?);
    }
    Ok(guard.as_ref().map(|b| b.tables()).unwrap_or_default())
}

#[tauri::command]
pub fn table_discover_stop(table: State<'_, TableState>) -> CommandResult<()> {
    *lock(&table.browser)? = None;
    Ok(())
}

// ---- Joining --------------------------------------------------------------

/// A display uses its own approval and never joins as a player or GM.
#[tauri::command]
pub async fn table_screen_request(
    table: State<'_, TableState>,
    address: String,
    endpoints: Option<Vec<std::net::SocketAddr>>,
    action: receiver::Action,
    body: Value,
    token: Option<String>,
) -> CommandResult<tauri::ipc::Response> {
    let bytes = table
        .receiver
        .request(
            &address,
            endpoints.as_deref().unwrap_or_default(),
            action,
            body,
            token.as_deref(),
        )
        .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn table_join(
    table: State<'_, TableState>,
    address: String,
    name: String,
    code: Option<String>,
    endpoints: Option<Vec<std::net::SocketAddr>>,
) -> CommandResult<SessionInfo> {
    let session = client::Session::join(
        &address,
        &name,
        code.as_deref(),
        endpoints.unwrap_or_default(),
    )
    .await?;
    let info = session.summary();
    if let Some(old) = lock(&table.client)?.replace(session) {
        old.disconnect();
    }
    Ok(info)
}

/// What the joined table's address says about itself now. Public, and no
/// proof of anything: `table_rejoin` asks for that.
#[tauri::command]
pub async fn table_host_info(table: State<'_, TableState>) -> CommandResult<server::TableInfo> {
    session(&table)?.host_info().await
}

/// What came of asking a restarted host for this seat back.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejoined {
    pub session: Option<SessionInfo>,
    /// Why not, for the join form.
    pub refused: Option<String>,
}

/// Sits down again at the joined table after its host was restarted. Fails
/// only when the host cannot be reached, which is worth trying again.
#[tauri::command]
pub async fn table_rejoin(table: State<'_, TableState>, paired: bool) -> CommandResult<Rejoined> {
    let old = session(&table)?;
    let back = match old.rejoin(paired).await {
        Ok(back) => back,
        Err(client::NoSeat::Refused(why)) => {
            return Ok(Rejoined {
                session: None,
                refused: Some(why),
            });
        }
        Err(client::NoSeat::Unreachable(why)) => return Err(why),
    };
    let info = back.summary();
    let mut joined = lock(&table.client)?;
    // They left, or sat down elsewhere, while this was on its way.
    if !joined.as_ref().is_some_and(|now| now.same_seat(&old)) {
        return Err("no longer at this table".to_owned());
    }
    *joined = Some(back);
    old.disconnect();
    Ok(Rejoined {
        session: Some(info),
        refused: None,
    })
}

#[tauri::command]
pub fn table_leave(table: State<'_, TableState>) -> CommandResult<()> {
    if let Some(old) = lock(&table.client)?.take() {
        old.disconnect();
    }
    Ok(())
}

/// The joined table, if any; lets the frontend re-attach after a reload.
#[tauri::command]
pub fn table_session(table: State<'_, TableState>) -> CommandResult<Option<SessionInfo>> {
    Ok(lock(&table.client)?.as_ref().map(client::Session::summary))
}

fn session(table: &TableState) -> CommandResult<client::Session> {
    lock(&table.client)?
        .clone()
        .ok_or_else(|| "not joined to a table".to_owned())
}

#[tauri::command]
pub async fn table_fetch_element(
    table: State<'_, TableState>,
    id: String,
) -> CommandResult<Option<Element>> {
    session(&table)?.element(&id).await
}

/// A player's search in the text of the pages shared with them.
#[tauri::command]
pub async fn table_search(
    table: State<'_, TableState>,
    query: String,
) -> CommandResult<Vec<share::search::TextMatch>> {
    session(&table)?.search(&query).await
}

#[tauri::command]
pub async fn table_update_sheet(
    table: State<'_, TableState>,
    id: String,
    sheet: serde_json::Value,
    base_version: String,
) -> CommandResult<Element> {
    session(&table)?
        .update_sheet(&id, sheet, &base_version, false)
        .await
}

#[tauri::command]
pub async fn table_patch_sheet(
    table: State<'_, TableState>,
    id: String,
    patch: serde_json::Value,
    base_version: String,
) -> CommandResult<Element> {
    session(&table)?
        .update_sheet(&id, patch, &base_version, true)
        .await
}

#[tauri::command]
pub async fn table_claim_stash(
    table: State<'_, TableState>,
    claim: serde_json::Value,
) -> CommandResult<serde_json::Value> {
    session(&table)?.claim_stash(&claim).await
}

#[tauri::command]
pub async fn table_return_stash(
    table: State<'_, TableState>,
    claim: String,
) -> CommandResult<serde_json::Value> {
    session(&table)?.return_stash(&claim).await
}

#[tauri::command]
pub async fn table_move_token(
    table: State<'_, TableState>,
    encounter: String,
    combatant: String,
    cell: [i64; 2],
) -> CommandResult<()> {
    session(&table)?
        .move_token(&encounter, &combatant, cell)
        .await
}

#[tauri::command]
pub async fn table_create_note(
    table: State<'_, TableState>,
    input: share::NoteInput,
) -> CommandResult<Element> {
    session(&table)?.create_note(&input).await
}

#[tauri::command]
pub async fn table_update_note(
    table: State<'_, TableState>,
    id: String,
    input: share::NoteInput,
) -> CommandResult<Element> {
    session(&table)?.update_note(&id, &input).await
}

/// Starts the players' theory board (no `board`), or makes one edit to it.
#[tauri::command]
pub async fn table_theories(
    table: State<'_, TableState>,
    board: Option<String>,
    edit: Option<Value>,
) -> CommandResult<Value> {
    session(&table)?
        .theories(board.as_deref().zip(edit.as_ref()))
        .await
}

/// This window's user went idle, or came back: shown to everyone at the
/// table. Hosting, it is the GM's own status; joined, it goes to the host.
#[tauri::command]
pub async fn table_report_presence(table: State<'_, TableState>, away: bool) -> CommandResult<()> {
    if let Some(host) = lock(&table.host)?.as_ref() {
        host.roster.set_host_away(away);
    }
    let joined = lock(&table.client)?.clone();
    if let Some(session) = joined {
        session.report_presence(away).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn table_delete_note(table: State<'_, TableState>, id: String) -> CommandResult<()> {
    session(&table)?.delete_note(&id).await
}

#[tauri::command]
pub async fn table_fetch_asset(
    table: State<'_, TableState>,
    path: String,
) -> CommandResult<tauri::ipc::Response> {
    let bytes = session(&table)?.asset(&path).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Sends one message command (send, typing, seen) on the joined table's
/// live socket.
#[tauri::command]
pub async fn table_live_send(table: State<'_, TableState>, command: Value) -> CommandResult<()> {
    session(&table)?.send_live(&command).await
}

#[tauri::command]
pub async fn table_next_event(
    table: State<'_, TableState>,
    subscribe: bool,
) -> CommandResult<TableChange> {
    let reader = {
        let mut guard = lock(&table.client)?;
        let session = guard.as_mut().ok_or("not joined to a table")?;
        if subscribe {
            session.restart_reader();
        }
        session.clone()
    };
    reader.next_event().await
}

// ---- Working as a GM from another machine ---------------------------------

/// Runs one of the GM's storage or table commands on the hosting machine.
/// `command` and `args` are exactly what the frontend would hand `invoke`
/// locally; the answer is the command's result as JSON.
#[tauri::command]
pub async fn table_gm_call(
    table: State<'_, TableState>,
    command: String,
    args: Value,
) -> CommandResult<Value> {
    session(&table)?.gm_call(&command, args).await
}

/// Any asset of the hosted campaign, shared or not.
#[tauri::command]
pub async fn table_gm_asset(
    table: State<'_, TableState>,
    path: String,
) -> CommandResult<tauri::ipc::Response> {
    let bytes = session(&table)?.gm_asset(&path).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Player preview transfers binary assets directly, including large PDFs.
#[tauri::command]
pub async fn read_shared_asset(
    app: AppHandle,
    table: State<'_, TableState>,
    path: String,
    player_id: Option<String>,
    remote: bool,
) -> CommandResult<tauri::ipc::Response> {
    let bytes = if remote {
        session(&table)?
            .gm_preview_asset(&path, player_id.as_deref())
            .await?
    } else {
        tokio::task::spawn_blocking(move || {
            server::preview_asset(&app.state::<AppState>(), &path, player_id.as_deref())
                .map_err(|e| e.1)
        })
        .await
        .map_err(|_| "Could not preview this asset.")??
    };
    Ok(tauri::ipc::Response::new(bytes))
}

/// Imports a file from this machine's disk into the hosted campaign:
/// `kind` is `map` or `image` (with the element `id`) or `document`.
#[tauri::command]
pub async fn table_gm_import(
    table: State<'_, TableState>,
    kind: String,
    id: Option<String>,
    source: String,
) -> CommandResult<Value> {
    session(&table)?
        .gm_import(&kind, id.as_deref(), &source)
        .await
}
