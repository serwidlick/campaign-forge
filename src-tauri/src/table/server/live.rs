//! HTTPS table transport. Every WebSocket starts with a fresh authorized view.
use super::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum_server::tls_rustls::RustlsConfig;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicU64, Ordering};

use super::games::{self, GameAck};
use super::messages::{ChatAck, ChatView, Command, GameInvite, Outgoing, Refusal};
use super::rolls::{self, RollAck};
use super::safety;
use super::safety_rounds::AnswerAck;

/// Largest frame a device may send: a maximum message after JSON escaping,
/// with room for its fields.
const MAX_INCOMING: usize = 8 * 1024;

/// Each live socket's id, for its typing lease. 0 is the hosting window.
static NEXT_SOCKET: AtomicU64 = AtomicU64::new(1);
/// The stream retains only the previous authorized view. Reconnection always
/// starts with a replacement snapshot, including after host or role changes.
#[derive(Default)]
struct PlayerView(HashMap<String, Sent>);

/// A page as this player last had it.
struct Sent {
    /// The file's version, kept only to skip the work for unchanged files.
    file: String,
    summary: [u8; 32],
    /// Its name now.
    name: String,
    /// What they would read on opening the page.
    page: String,
}

impl PlayerView {
    fn update(&mut self, entries: Vec<share::Shared>, reset: bool) -> PlayerDelta {
        let mut next = HashMap::with_capacity(entries.len());
        let mut upserts = Vec::new();
        let mut versions = HashMap::new();
        let visible = share::shared_ids(&entries);
        for shared in entries {
            // A link or map pin can change visibility without its own file changing.
            let summary = serde_json::to_vec(&shared.summary).expect("serializable summary");
            let summary = Sha256::digest(summary).into();
            let id = shared.summary.meta.id.clone();
            let name = shared.summary.meta.name.clone();
            let before = self.0.remove(&id);
            let same = before.as_ref().is_some_and(|b| b.summary == summary);
            let page = match before {
                Some(before) if same && before.file == shared.version => before.page,
                // A changed file is news only if this player's part changed.
                before => {
                    let page = shared.player_version(&visible);
                    if !reset && !(same && before.is_some_and(|b| b.page == page)) {
                        upserts.push(shared.summary.clone());
                        versions.insert(id.clone(), page.clone());
                    }
                    page
                }
            };
            if reset {
                upserts.push(shared.summary);
                versions.insert(id.clone(), page.clone());
            }
            next.insert(
                id,
                Sent {
                    file: shared.version,
                    summary,
                    name,
                    page,
                },
            );
        }
        // Whatever was not taken out above is no longer visible.
        let removed = self.0.drain().map(|(id, _)| id).collect();
        self.0 = next;
        PlayerDelta {
            reset,
            upserts,
            removed,
            versions,
            scheme: Some(share::VERSION_SCHEME),
        }
    }
}

/// TLS is opt-in during the migration. Partial configuration fails closed.
pub(super) async fn load_tls() -> Result<Option<(String, RustlsConfig)>, String> {
    let host = std::env::var_os("CAMPAIGN_FORGE_TLS_HOST");
    let cert = std::env::var_os("CAMPAIGN_FORGE_TLS_CERT");
    let key = std::env::var_os("CAMPAIGN_FORGE_TLS_KEY");
    if host.is_none() && cert.is_none() && key.is_none() {
        return Ok(None);
    }
    let (Some(host), Some(cert), Some(key)) = (host, cert, key) else {
        return Err("secure hosting requires CAMPAIGN_FORGE_TLS_HOST, CAMPAIGN_FORGE_TLS_CERT and CAMPAIGN_FORGE_TLS_KEY".into());
    };
    let host = host
        .into_string()
        .map_err(|_| "invalid TLS hostname")?
        .to_ascii_lowercase();
    let valid = host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    });
    if !valid || host.len() > 253 {
        return Err("CAMPAIGN_FORGE_TLS_HOST must be the certificate hostname".into());
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let config = RustlsConfig::from_pem_file(cert, key)
        .await
        .map_err(|e| format!("could not load the table TLS certificate and key: {e}"))?;
    Ok(Some((host, config)))
}

#[derive(Default)]
pub(super) struct Tickets(HashMap<String, (String, Instant)>);

impl Tickets {
    fn issue(&mut self, token: &str, now: Instant) -> Option<String> {
        self.0.retain(|_, (_, expiry)| *expiry > now);
        if self.0.len() >= 1024 || self.0.values().filter(|(seat, _)| seat == token).count() >= 8 {
            return None;
        }
        let ticket = uuid::Uuid::new_v4().to_string();
        self.0.insert(
            ticket.clone(),
            (token.to_owned(), now + Duration::from_secs(20)),
        );
        Some(ticket)
    }
    fn take(&mut self, ticket: &str, now: Instant) -> Option<String> {
        self.0
            .remove(ticket)
            .filter(|(_, expiry)| *expiry > now)
            .map(|(token, _)| token)
    }
}

pub(super) async fn issue_ticket<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let token = bearer(&headers);
    authorize(&s, token, true)?;
    let ticket = s
        .tickets
        .lock()
        .map_err(|_| poisoned())?
        .issue(token, Instant::now())
        .ok_or_else(|| {
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "too many pending table connections".into(),
            )
        })?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "ticket": ticket })),
    )
        .into_response())
}

pub(super) async fn upgrade<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    if let Some(origin) = headers.get(header::ORIGIN)
        && request_origin(s.secure, &headers)
            .is_none_or(|expected| origin.as_bytes() != expected.as_bytes())
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "unexpected table origin".into(),
        ));
    }
    let ws = ws
        .protocols([LIVE_PROTOCOL])
        .max_message_size(MAX_INCOMING)
        .max_frame_size(MAX_INCOMING);
    if ws.selected_protocol().is_none() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "unsupported table protocol".into(),
        ));
    }
    let permit = s
        .handshakes
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError(StatusCode::SERVICE_UNAVAILABLE, "table busy".into()))?;
    Ok(ws.on_upgrade(move |mut socket| async move {
        let Ok(Some(Ok(Message::Text(text)))) =
            tokio::time::timeout(Duration::from_secs(5), socket.recv()).await
        else {
            return;
        };
        #[derive(Deserialize)]
        struct Hello {
            ticket: String,
            #[serde(default)]
            player: bool,
        }
        let Ok(hello) = serde_json::from_str::<Hello>(&text) else {
            return;
        };
        let token = s
            .tickets
            .lock()
            .ok()
            .and_then(|mut t| t.take(&hello.ticket, Instant::now()));
        drop(permit);
        if let Some(token) = token {
            live(s, socket, token, hello.player).await;
        }
    }))
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_secs(5), socket.send(message)).await,
        Ok(Ok(()))
    )
}

async fn live<R: tauri::Runtime>(
    s: Served<R>,
    mut socket: WebSocket,
    token: String,
    player_view: bool,
) {
    // Count this socket for as long as the loop runs. A seat removed since
    // its ticket was issued gets nothing.
    let Some(mut presence) = super::roster::PresenceGuard::register(&s, &token) else {
        return;
    };
    let state = s.app.state::<AppState>();
    // Reconcile missed external edits before taking the first snapshot.
    let app = s.app.clone();
    if !matches!(
        tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().refresh_table()).await,
        Ok(Ok(()))
    ) {
        return;
    }
    let mut versions = state.changes();
    // Only a GM's socket waits on this or says anything about it.
    let mut captures = state.capture_changes();
    let mut previous_captures = *captures.borrow_and_update();
    let mut spots = s.spotlight.clone();
    let mut closed = s.closing.clone();
    let mut roster = s.roster.subscribe();
    let mut chat_revision = s.messages.subscribe();
    let mut games_revision = s.games.subscribe();
    let mut safety_changes = s.safety.subscribe();
    let mut rounds_revision = s.safety_rounds.subscribe();
    let mut rolls_revision = s.rolls.subscribe();
    let socket_id = NEXT_SOCKET.fetch_add(1, Ordering::Relaxed);
    // What this socket has been told about its person's conversations, and
    // answers to its sends still to go out.
    let mut chat_view = ChatView::default();
    let mut acks: Vec<ChatAck> = Vec::new();
    // The games revision this socket last saw, and answers to its game
    // commands still to go out.
    let mut games_seen = 0;
    let mut game_acks: Vec<GameAck> = Vec::new();
    // The safety and round frames as last sent, and answers to this socket's
    // `safetyAnswer` commands. A pause gets no answer: the frame everyone
    // receives is the only confirmation.
    let mut previous_safety = None;
    let mut previous_round = None;
    let mut answer_acks: Vec<AnswerAck> = Vec::new();
    // The same for roll requests.
    let mut previous_rolls = None;
    let mut roll_acks: Vec<RollAck> = Vec::new();
    // The first frame always carries the roster.
    let mut roster_due = true;
    let mut view = PlayerView::default();
    let mut identity = None;
    let mut previous_version = 0;
    let mut previous_spot = None;
    // The plugins this socket was last told are on for its player.
    let mut previous_plugins = None;
    // The revision of the theory board this socket last had, and how many
    // frames it has been sent.
    let mut board_sent = None;
    let mut frames = 0;
    let mut stash_view = super::stash::StashFrames::default();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
    heartbeat.tick().await;
    let mut last_pong = Instant::now();
    loop {
        if *closed.borrow() || closed.has_changed().is_err() {
            break;
        }
        let current = *versions.borrow_and_update();
        let mut who = match authorize(&s, &token, false) {
            Ok(who) => who,
            Err(_) => break,
        };
        let gm_seat = who.gm;
        if player_view {
            who.gm = false;
        }
        let spot = spots.borrow_and_update().clone();
        // The epoch is part of who this is: a re-pairing, even back to the
        // same player, starts the chats over with a fresh snapshot.
        let key = (who.gm, who.player_id.clone(), who.name.clone(), who.epoch);
        let reset = identity.as_ref() != Some(&key);
        let changed = current != previous_version;
        let gm = who.gm;
        let current_captures = *captures.borrow_and_update();
        let captured = gm && current_captures != previous_captures;
        let mut delta = None;
        if !who.gm && (reset || changed) {
            let Ok(entries) = share::shared_versions(&state, Some(&who.viewer()), who.map_fog_v1)
            else {
                break;
            };
            let update = view.update(entries, reset);
            if reset || !update.upserts.is_empty() || !update.removed.is_empty() {
                delta = Some(update);
            }
        }
        let spotlight = spot
            .for_viewer(who.gm, &who.roster_key, |id| view.0.contains_key(id))
            .map(str::to_owned);
        let visible_spot = spotlight.map(|id| (spot.seq, id));
        let spotlight_changed = previous_spot != visible_spot;
        let send_roster = reset || roster_due;
        // A new identity (pairing) starts the conversations over: the next
        // frame carries the new person's whole set.
        if reset {
            chat_view.reset();
            games_seen = 0;
        }
        // Who has chat is read from the campaign for every frame, so a
        // change by the GM is in force before anything more is sent.
        s.messages.set_audience(share::chat::audience_now(&state));
        let chat = s
            .messages
            .frame_for(&who.roster_key, &mut chat_view, Instant::now());
        // A GM's device runs the GM screen, which has no lobby; the host
        // panel reads the rooms from the status instead.
        let games_frame = if who.gm {
            None
        } else {
            s.games.frame_since(&who.roster_key, &mut games_seen)
        };
        // A player hears which plugins are on for players: all of them on a
        // new identity, then again whenever the GM changes the set.
        let plugins = if who.gm {
            None
        } else {
            let now = state
                .current_campaign()
                .map(|meta| share::plugins::for_players(&meta.extra))
                .unwrap_or_default();
            let now = theories::known_to(now, who.theories_v1);
            let told = (reset || previous_plugins.as_ref() != Some(&now)).then(|| now.clone());
            previous_plugins = Some(now);
            told
        };
        if reset {
            board_sent = None;
        }
        // Only when what this player sees of the board changed. A change to
        // a card they cannot see is no reason for a frame.
        let mut board = None;
        if !who.gm && who.theories_v1 && (reset || changed) {
            let pages = view.0.keys().cloned().collect();
            // If the campaign has moved on, the loop comes round again.
            if let Ok(now) = theories::frame(&s, &token, &pages, current) {
                let rev = now.as_ref().map(|b| b.rev);
                board = now.filter(|_| rev != board_sent);
                board_sent = rev;
            }
        }
        let stash = if !who.gm && (reset || changed) {
            stash_view.next(&state, &who.viewer(), reset, |id| view.0.contains_key(id))
        } else {
            None
        };
        // The whole safety frame, first on every socket and whenever it
        // changes, so whoever arrives during a pause sees it.
        let (pause, can_pause) = safety_changes.current();
        let safety_now = share::safety::frame(
            &state
                .current_campaign()
                .map(|meta| meta.extra)
                .unwrap_or_default(),
            pause,
            can_pause,
            who.gm || who.agreed_list,
        );
        let safety_frame =
            (reset || previous_safety.as_ref() != Some(&safety_now)).then(|| safety_now.clone());
        previous_safety = Some(safety_now);
        rounds_revision.borrow_and_update();
        let round_now = if who.gm {
            s.safety_rounds.for_gm()
        } else {
            s.safety_rounds.for_players()
        };
        let round_frame =
            (reset || previous_round.as_ref() != Some(&round_now)).then(|| round_now.clone());
        previous_round = Some(round_now);
        // Only when this device's part of the requests changed: a frame for
        // any other reason would show that somebody had answered.
        if reset || changed {
            rolls::reconcile(&state, &s.players, &s.rolls);
        }
        rolls_revision.borrow_and_update();
        let requests = s.rolls.requests();
        let rolls_now = if who.gm {
            share::rolls::for_gm(&requests)
        } else {
            share::rolls::for_player(&requests, &who.roster_key, !gm_seat, |id| {
                view.0.get(id).map(|page| page.name.as_str())
            })
        };
        let rolls_frame =
            (reset || previous_rolls.as_ref() != Some(&rolls_now)).then(|| rolls_now.clone());
        previous_rolls = Some(rolls_now);
        if reset
            || safety_frame.is_some()
            || round_frame.is_some()
            || !answer_acks.is_empty()
            || rolls_frame.is_some()
            || !roll_acks.is_empty()
            || board.is_some()
            || delta.is_some()
            || stash.is_some()
            || (who.gm && changed)
            || captured
            || spotlight_changed
            || send_roster
            || !chat.is_empty()
            || !acks.is_empty()
            || games_frame.is_some()
            || plugins.is_some()
            || !game_acks.is_empty()
        {
            frames += 1;
            let response = TableChange {
                // The campaign's own counter would tell a player that
                // something they cannot see has changed.
                version: if who.gm { current } else { frames },
                gm: who.gm,
                player_id: who.player_id,
                player_name: reset.then_some(who.name),
                delta,
                spotlight: visible_spot.as_ref().map(|(_, id)| id.clone()),
                spotlight_seq: spot.seq,
                // Only when files moved: an empty note would still make a GM
                // window run its change handlers.
                changes: (who.gm && (reset || changed || captured)).then(|| {
                    if reset {
                        DiskChanges::everything()
                    } else {
                        let mut note = state.changes_since(previous_version);
                        note.captures_changed |= captured;
                        note
                    }
                }),
                closed: false,
                roster: send_roster.then(|| roster.borrow_and_update().clone()),
                server_time: send_roster.then(super::unix_ms),
                you: send_roster.then(|| who.roster_key.clone()),
                epoch: send_roster.then_some(who.epoch),
                chats: chat.chats,
                acks: (!acks.is_empty()).then(|| std::mem::take(&mut acks)),
                typing: chat.typing,
                general_typing: chat.general_typing,
                message_rules: chat.rules,
                games: games_frame,
                plugins,
                theories: board,
                stash,
                game_acks: (!game_acks.is_empty()).then(|| std::mem::take(&mut game_acks)),
                safety: safety_frame,
                safety_round: round_frame,
                safety_acks: (!answer_acks.is_empty()).then(|| std::mem::take(&mut answer_acks)),
                rolls: rolls_frame,
                roll_acks: (!roll_acks.is_empty()).then(|| std::mem::take(&mut roll_acks)),
            };
            let Ok(json) = serde_json::to_string(&response) else {
                break;
            };
            // A permission or content change raced projection. Rebuild from the
            // new revision before sending, replacing the unacknowledged view.
            // The conversations start over too (a snapshot), and the acks
            // wait for the next frame.
            // So can a re-pairing: a frame built for the old identity must not
            // reach the device that is now someone else.
            let epoch_now = s
                .players
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&token)
                .map(|p| p.epoch);
            if state.version() != current
                || spots.has_changed().unwrap_or(false)
                || epoch_now != Some(who.epoch)
            {
                identity = None;
                if let Some(pending) = response.acks {
                    acks = pending;
                }
                if let Some(pending) = response.game_acks {
                    game_acks = pending;
                }
                if let Some(pending) = response.safety_acks {
                    answer_acks = pending;
                }
                if let Some(pending) = response.roll_acks {
                    roll_acks = pending;
                }
                // The games picture goes out again with the rebuilt frame.
                games_seen = 0;
                continue;
            }
            if !send(&mut socket, Message::Text(json.into())).await {
                break;
            }
            if send_roster {
                roster_due = false;
            }
        }
        previous_spot = visible_spot;
        identity = Some(key);
        previous_version = current;
        previous_captures = current_captures;
        tokio::select! {
            result = versions.changed() => { if result.is_err() { break; } }
            result = captures.changed(), if gm => { if result.is_err() { break; } }
            result = spots.changed() => { if result.is_err() { break; } }
            result = roster.changed() => {
                if result.is_err() { break; }
                roster_due = true;
            }
            result = chat_revision.changed() => { if result.is_err() { break; } }
            result = games_revision.changed() => { if result.is_err() { break; } }
            ok = safety_changes.changed() => { if !ok { break; } }
            result = rounds_revision.changed() => { if result.is_err() { break; } }
            result = rolls_revision.changed() => { if result.is_err() { break; } }
            _ = closed.changed() => {}
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Pong(_))) => {
                    if authorize(&s, &token, true).is_err() { break; }
                    last_pong = Instant::now();
                }
                Some(Ok(Message::Text(text))) => {
                    // Anything that is not a command ends the socket, as any
                    // stray message always has.
                    let Ok(command) = serde_json::from_str::<Command>(&text) else { break; };
                    match handle_command(&s, &token, socket_id, &mut chat_view, command) {
                        Some(Ack::Chat(ack)) => acks.push(ack),
                        Some(Ack::Game(ack)) => game_acks.push(ack),
                        Some(Ack::Answer(ack)) => answer_acks.push(ack),
                        Some(Ack::Roll(ack)) => roll_acks.push(ack),
                        None => {}
                    }
                }
                _ => break,
            },
            _ = heartbeat.tick() => {
                if last_pong.elapsed() > Duration::from_secs(45) {
                    // Silent since its last pong: gone since then.
                    presence.lost_at(last_pong);
                    break;
                }
                if !send(&mut socket, Message::Text("heartbeat".into())).await || !send(&mut socket, Message::Ping(Bytes::new())).await { break; }
            }
        }
    }
    // Said here and not in the loop: stopping also drops the host's channels
    // and refuses every seat, and the loop may notice one of those first. The
    // device cannot ask again, because the server no longer accepts anyone.
    if *closed.borrow() || closed.has_changed().is_err() {
        let _ = send(
            &mut socket,
            Message::Text(r#"{"closed":true,"version":0,"spotlightSeq":0,"gm":false}"#.into()),
        )
        .await;
    }
    // Whatever this socket was typing, or watching, ends with it.
    s.messages.drop_socket(socket_id);
    s.games.drop_socket(socket_id);
}

/// The answer to a command, for the socket that sent it.
enum Ack {
    Chat(ChatAck),
    Game(GameAck),
    Answer(AnswerAck),
    Roll(RollAck),
}

/// Runs one command from a socket, under its seat's identity right now.
/// The seats lock is held across the hub call (seats, then hub), so a
/// pairing cannot slip in between the epoch check and the change it guards.
fn handle_command<R: tauri::Runtime>(
    s: &Served<R>,
    token: &str,
    socket: u64,
    view: &mut ChatView,
    command: Command,
) -> Option<Ack> {
    // Who has chat, as the campaign says right now: read before the seats
    // lock, and in force for this command.
    s.messages
        .set_audience(share::chat::audience_now(&s.app.state::<AppState>()));
    s.safety
        .set_enabled(safety::enabled_now(&s.app.state::<AppState>()));
    // Resuming needs the GM role as the registry has it now, not as it was
    // when the socket opened.
    let resumes = matches!(command, Command::SafetyResume { .. })
        && authorize(s, token, false).is_ok_and(|who| who.gm);
    // So does whose character it is, which is in its page.
    let may_roll = match &command {
        Command::RollAnswer {
            request, target, ..
        } => rolls::may_answer(s, token, request, target),
        _ => None,
    };
    let seats = s.players.lock().unwrap_or_else(PoisonError::into_inner);
    // A seat removed meanwhile: the socket closes on its next check.
    let seat = seats.get(token)?;
    let key = share::roster::person_key(seat.player_id.as_deref(), &seat.roster_key);
    let stale = command.epoch() != seat.epoch;
    let now = Instant::now();
    let at = super::unix_ms();
    // A game command's answer: the room it touched, or why not.
    let game = |client_id: &str, room: Option<&str>, result: Result<(), games::Refusal>| {
        Some(Ack::Game(match result {
            Ok(()) => GameAck {
                client_id: client_id.to_owned(),
                room: room.map(str::to_owned),
                error: None,
            },
            Err(why) => why.ack(client_id, room),
        }))
    };
    match command {
        Command::Send {
            to,
            cid,
            client_id,
            text,
            ..
        } => Some(Ack::Chat(if stale {
            Refusal::IdentityChanged.ack(&client_id)
        } else {
            s.messages.send(
                socket,
                &key,
                Outgoing {
                    to: &to,
                    cid: cid.as_deref(),
                    client_id: &client_id,
                    text: &text,
                    invite: None,
                },
                now,
                at,
            )
        })),
        Command::Invite {
            to,
            client_id,
            room,
            ..
        } => Some(Ack::Chat(if stale {
            Refusal::IdentityChanged.ack(&client_id)
        } else {
            match s.games.invite(&key, &room) {
                Err(why) => ChatAck {
                    client_id,
                    error: Some(why.message()),
                    ..Default::default()
                },
                Ok(info) => s.messages.send(
                    socket,
                    &key,
                    Outgoing {
                        to: &to,
                        cid: None,
                        client_id: &client_id,
                        text: &format!("Come and play {}", info.name),
                        invite: Some(GameInvite {
                            room,
                            game: info.id.to_string(),
                        }),
                    },
                    now,
                    at,
                ),
            }
        })),
        Command::Typing { to, on, .. } => {
            // Stopping is always allowed: the lease belongs to the socket.
            if !on || !stale {
                s.messages.typing(socket, &key, &to, on && !stale, now);
            }
            None
        }
        Command::Seen { cid, seq, .. } => {
            if !stale {
                s.messages.seen(view, &key, &cid, seq, now);
            }
            None
        }
        Command::Mute { cid, on, .. } => {
            // A choice, not a message: it shows up in the next frame, so it
            // needs no answer.
            if !stale {
                s.messages.mute(&key, &cid, on);
            }
            None
        }
        Command::GameCreate {
            client_id,
            game: id,
            ..
        } => {
            if stale {
                return game(&client_id, None, Err(games::Refusal::IdentityChanged));
            }
            match s.games.create(&key, &id, now, at) {
                Ok(room) => game(&client_id, Some(&room), Ok(())),
                Err(why) => game(&client_id, None, Err(why)),
            }
        }
        Command::GameJoin {
            client_id, room, ..
        } => game(
            &client_id,
            Some(&room),
            if stale {
                Err(games::Refusal::IdentityChanged)
            } else {
                s.games.join(&key, &room, now, at)
            },
        ),
        Command::GameStart {
            client_id, room, ..
        } => game(
            &client_id,
            Some(&room),
            if stale {
                Err(games::Refusal::IdentityChanged)
            } else {
                s.games.start(&key, &room, now, at)
            },
        ),
        Command::GameLeave {
            client_id, room, ..
        } => game(
            &client_id,
            Some(&room),
            if stale {
                Err(games::Refusal::IdentityChanged)
            } else {
                s.games.leave(&key, &room, now, at)
            },
        ),
        Command::GameClose {
            client_id, room, ..
        } => game(
            &client_id,
            Some(&room),
            if stale {
                Err(games::Refusal::IdentityChanged)
            } else {
                s.games.close(Some(&key), &room, now, at)
            },
        ),
        Command::GameMove {
            client_id,
            room,
            action,
            ..
        } => game(
            &client_id,
            Some(&room),
            if stale {
                Err(games::Refusal::IdentityChanged)
            } else {
                s.games.play(&key, &room, &action, now, at)
            },
        ),
        Command::GameWatch { room, .. } => {
            // Looking is never anyone else's business: no identity needed,
            // and no answer.
            s.games.watch(socket, room.as_deref());
            None
        }
        Command::SafetyPause { .. } => {
            // Having a seat is all that was needed. Nothing about it goes
            // any further: not to the hub, a log or an answer.
            s.safety.pause();
            None
        }
        Command::SafetyResume { id, .. } => {
            if resumes && !stale {
                s.safety.resume(&id);
            }
            None
        }
        Command::SafetyAnswer {
            round,
            submission,
            entries,
            ..
        } => Some(Ack::Answer(
            s.safety_rounds.answer(&key, &round, submission, &entries),
        )),
        Command::RollAnswer {
            request,
            target,
            submission,
            reply,
            ..
        } => Some(Ack::Roll(if stale || may_roll != Some(seat.epoch) {
            rolls::refused(submission)
        } else {
            s.rolls.answer(
                &key,
                (&request, &target),
                submission,
                reply,
                now,
                &mut rolls::dice::os_random,
            )
        })),
    }
}

#[cfg(test)]
mod tests;
