use super::*;
mod awake;
mod captures;
mod chat_plugin;
mod clocks;
mod host_proof;
mod limits;
mod loose_ends;
mod network;
mod recovery;
mod rolls;
mod safety;
mod screens;
mod search;
mod sheets;
mod stash;
mod theories;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::{Message as Frame, client::IntoClientRequest};
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};

#[test]
fn tickets_expire_and_can_only_be_consumed_once() {
    let now = Instant::now();
    let mut tickets = Tickets::default();
    let first = tickets.issue("seat", now).unwrap();
    let second_tab = tickets.issue("seat", now).unwrap();
    assert_eq!(tickets.take(&second_tab, now).as_deref(), Some("seat"));
    assert_eq!(tickets.take(&first, now).as_deref(), Some("seat"));
    assert!(tickets.take(&first, now).is_none());
    let expired = tickets.issue("seat", now).unwrap();
    assert!(
        tickets
            .take(&expired, now + Duration::from_secs(20))
            .is_none()
    );
}

type ClientSocket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

async fn receive(socket: &mut ClientSocket) -> TableChange {
    let frame = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

/// Reads roster-only frames until the roster satisfies `done`, within one
/// overall deadline.
async fn roster_until(
    socket: &mut ClientSocket,
    mut roster: Vec<share::RosterEntry>,
    done: impl Fn(&[share::RosterEntry]) -> bool,
) -> Vec<share::RosterEntry> {
    let converge = async move {
        while !done(&roster) {
            let frame = receive(socket).await;
            assert!(frame.delta.is_none(), "expected a roster-only frame");
            assert!(
                frame.changes.is_none(),
                "a roster frame carries no file changes"
            );
            roster = frame
                .roster
                .expect("a frame with no other news carries the roster");
        }
        roster
    };
    tokio::time::timeout(Duration::from_secs(10), converge)
        .await
        .expect("the roster converged in time")
}

fn here(roster: &[share::RosterEntry], name: &str) -> bool {
    roster
        .iter()
        .any(|e| e.name == name && e.state == share::roster::RosterState::Active)
}

async fn connect(
    origin: &str,
    http: &reqwest::Client,
    connector: Option<Connector>,
    token: &str,
    player: bool,
) -> ClientSocket {
    let ticket: Value = http
        .post(format!("{origin}/api/live/ticket"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut request = format!("{}/api/live", origin.replacen("http", "ws", 1))
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("sec-websocket-protocol", LIVE_PROTOCOL.parse().unwrap());
    request
        .headers_mut()
        .insert("origin", origin.parse().unwrap());
    let (mut socket, _) =
        tokio_tungstenite::connect_async_tls_with_config(request, None, false, connector)
            .await
            .unwrap();
    socket
        .send(Frame::Text(
            json!({"ticket": ticket["ticket"], "player": player})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    socket
}

#[tokio::test]
async fn trusted_table_reconnects_after_an_offline_unshare() {
    exercise_table(true).await;
}

#[tokio::test]
async fn plain_lan_table_reconnects_after_an_offline_unshare() {
    exercise_table(false).await;
}

async fn exercise_table(secure: bool) {
    let (tls, connector, http) = if secure {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let tls = RustlsConfig::from_pem(
            cert.cert.pem().into_bytes(),
            cert.signing_key.serialize_pem().into_bytes(),
        )
        .await
        .unwrap();
        let mut roots = rustls::RootCertStore::empty();
        roots.add(cert.cert.der().clone()).unwrap();
        let client_tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let connector = Connector::Rustls(Arc::new(client_tls));
        let http = reqwest::Client::builder()
            .no_proxy()
            .add_root_certificate(reqwest::Certificate::from_der(cert.cert.der()).unwrap())
            .build()
            .unwrap();
        (Some(tls), Some(connector), http)
    } else {
        (
            None,
            None,
            reqwest::Client::builder().no_proxy().build().unwrap(),
        )
    };
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let scheme = if secure { "https" } else { "http" };
    let origin = format!("{scheme}://{address}");
    let app = tauri::test::mock_app();
    app.manage(AppState::default());
    let campaign = app.state::<AppState>();
    let folder = tempfile::tempdir().unwrap();
    campaign
        .create_campaign(
            folder.path().to_str().unwrap().to_owned(),
            "test".into(),
            None,
        )
        .unwrap();
    let visible = campaign
        .create_element(
            "character",
            "Scout",
            Some(serde_json::from_value(json!({"shared":true,"sheet":{"owner":"Mira"}})).unwrap()),
        )
        .unwrap();
    let hidden = campaign.create_element("location", "Secret", None).unwrap();
    let (stop, closing) = watch::channel(false);
    let (spot, spotlight) = watch::channel(Spotlight {
        seq: 1,
        element: Some(visible.meta.id.clone()),
        to: None,
    });
    let served = Arc::new(ServerState {
        host: Arc::new(HostIdentity::new(identity::HostKey::temporary())),
        recovery: no_recovery(),
        screen: Arc::new(screen::ScreenHub::new(&campaign).unwrap()),
        secure,
        app: app.handle().clone(),
        code: "123456".into(),
        players: Arc::default(),
        nonces: Arc::default(),
        failures: Arc::default(),
        tickets: Arc::default(),
        handshakes: Arc::new(tokio::sync::Semaphore::new(4)),
        closing,
        spotlight,
        roster: Arc::new(RosterHub::new(Duration::from_secs(60))),
        messages: Arc::new(MessageHub::default()),
        games: Arc::default(),
        theories: Default::default(),
        safety: Arc::default(),
        safety_rounds: Arc::default(),
        rolls: Arc::default(),
        rooms: None,
        easy: Arc::default(),
        easy_joins: Arc::default(),
        searches: Arc::default(),
        claims: crate::table::server::stash::rate(),
    });
    tokio::spawn(roster::run(served.clone()));
    let router = routes().with_state(served.clone());
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    let task = match tls {
        Some(config) => tokio::spawn(
            axum_server::from_tcp_rustls(listener, config)
                .unwrap()
                .serve(service),
        ),
        None => tokio::spawn(axum_server::from_tcp(listener).unwrap().serve(service)),
    };
    screens::pair_display(&served, &http, &origin).await;
    let mut foreign = format!("{}/api/live", origin.replacen("http", "ws", 1))
        .into_client_request()
        .unwrap();
    foreign
        .headers_mut()
        .insert("sec-websocket-protocol", LIVE_PROTOCOL.parse().unwrap());
    foreign
        .headers_mut()
        .insert("origin", "http://another-table.local".parse().unwrap());
    let denied =
        tokio_tungstenite::connect_async_tls_with_config(foreign, None, false, connector.clone())
            .await;
    assert!(
        matches!(denied, Err(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status() == StatusCode::FORBIDDEN)
    );
    let incompatible = http
        .post(format!("{origin}/api/join"))
        .json(&json!({"name":"Mira","code":"123456"}))
        .send()
        .await
        .unwrap();
    assert_eq!(incompatible.status(), StatusCode::BAD_REQUEST);
    assert!(
        incompatible
            .text()
            .await
            .unwrap()
            .contains("Update your Campaign Forge client")
    );
    assert!(served.players.lock().unwrap().is_empty());
    let joined: JoinResponse = http
        .post(format!("{origin}/api/join"))
        .json(&json!({"name":"Mira","code":"123456", "liveProtocol":LIVE_PROTOCOL}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(joined.info.live_protocol.as_deref(), Some(LIVE_PROTOCOL));
    let record = players::bind_device(
        &campaign,
        None,
        "Mira",
        players::PlayerDevice {
            fingerprint: "test-device".into(),
            public_key: "test-key".into(),
            label: "test".into(),
            added_at: String::new(),
            player_app: false,
        },
    )
    .unwrap();
    {
        let mut players = served.players.lock().unwrap();
        let seat = players.get_mut(&joined.token).unwrap();
        seat.player_id = Some(record.id);
        seat.device = Some(ConnectedDevice {
            fingerprint: "test-device".into(),
            public_key: "test-key".into(),
            label: "test".into(),
            player_app: false,
        });
        assert_ne!(seat.connection_id, joined.token);
    }
    let mut socket = connect(&origin, &http, connector.clone(), &joined.token, true).await;
    let first = receive(&mut socket).await;
    assert_eq!(first.spotlight.as_ref(), Some(&visible.meta.id));
    roster_until(&mut socket, first.roster.clone().unwrap(), |r| {
        here(r, "Mira")
    })
    .await;
    let snapshot = first.delta.unwrap();
    assert!(snapshot.reset);
    assert_eq!(snapshot.upserts.len(), 1);
    assert_eq!(snapshot.upserts[0].meta.id, visible.meta.id);
    spot.send_replace(Spotlight {
        seq: 2,
        element: Some(hidden.meta.id.clone()),
        to: None,
    });
    let clear = receive(&mut socket).await;
    assert!(clear.spotlight.is_none());
    assert!(
        !serde_json::to_string(&clear)
            .unwrap()
            .contains(&hidden.meta.id)
    );
    socket.close(None).await.unwrap();
    let sheet_url = format!("{origin}/api/elements/{}/sheet", visible.meta.id);
    let save = || {
        http.put(&sheet_url)
            .bearer_auth(&joined.token)
            .json(&json!({"level":2}))
    };
    assert_eq!(
        save().send().await.unwrap().status(),
        StatusCode::PRECONDITION_REQUIRED
    );
    assert!(
        save()
            .header("x-base-version", &visible.version)
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert_eq!(
        save()
            .header("x-base-version", &visible.version)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let mut handout = campaign.read_element(&visible.meta.id).unwrap();
    handout.meta.extra.insert("shared".into(), json!(false));
    campaign
        .save_element(crate::storage::SaveElementInput {
            id: handout.meta.id,
            name: handout.meta.name,
            tags: handout.meta.tags,
            body: handout.body,
            extra: Some(handout.meta.extra),
            base_version: Some(handout.version),
        })
        .unwrap();
    let mut socket = connect(&origin, &http, connector.clone(), &joined.token, true).await;
    let reconnected = receive(&mut socket).await;
    roster_until(&mut socket, reconnected.roster.clone().unwrap(), |r| {
        here(r, "Mira")
    })
    .await;
    let next = reconnected.delta.unwrap();
    assert!(next.reset && next.upserts.is_empty());
    let shared = campaign
        .create_element(
            "location",
            "Harbor",
            Some(serde_json::from_value(json!({"shared":true})).unwrap()),
        )
        .unwrap();
    let update = receive(&mut socket).await.delta.unwrap();
    assert!(!update.reset);
    assert_eq!(update.upserts[0].meta.id, shared.meta.id);
    // Forget the paired device while its socket is still subscribed.
    players::save(&campaign, &[]).unwrap();
    spot.send_replace(Spotlight {
        seq: 3,
        element: Some(shared.meta.id),
        to: None,
    });
    let end = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap();
    assert!(!matches!(end, Some(Ok(Frame::Text(_)))));
    assert_eq!(
        http.post(format!("{origin}/api/live/ticket"))
            .bearer_auth(&joined.token)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let other: JoinResponse = http
        .post(format!("{origin}/api/join"))
        .json(&json!({"name":"Jules","code":"123456","liveProtocol":LIVE_PROTOCOL}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut active = connect(&origin, &http, connector, &other.token, true).await;
    let seated = receive(&mut active).await;
    assert!(seated.delta.unwrap().reset);
    roster_until(&mut active, seated.roster.unwrap(), |r| {
        here(r, "Jules") && r.len() == 2
    })
    .await;
    stop.send_replace(true);
    assert!(receive(&mut active).await.closed);
    task.abort();
}

/// A plain LAN table with a short roster grace period, for roster tests.
struct Table {
    origin: String,
    http: reqwest::Client,
    served: Served<tauri::test::MockRuntime>,
    app: tauri::App<tauri::test::MockRuntime>,
    stop: watch::Sender<bool>,
    /// Held so live sockets keep their spotlight channel open.
    _spotlight: watch::Sender<Spotlight>,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
    _folder: tempfile::TempDir,
}

/// Long enough that no test can see a seat expire by accident; tests step
/// past it with `RosterHub::advance` instead.
const TEST_GRACE: Duration = Duration::from_secs(60);

async fn plain_table() -> Table {
    plain_table_with_code("123456").await
}

#[tokio::test]
async fn players_never_receive_the_improvise_setting() {
    let table = plain_table().await;
    let campaign = table.app.state::<AppState>();
    let extra = serde_json::from_value(json!({
        "improvise": { "npc": { "name": "11111111-2222-3333-4444-555555555555" } },
        "calendar": { "months": [{ "name": "Thaw", "days": 30 }] },
    }))
    .unwrap();
    campaign.update_campaign(None, None, Some(extra)).unwrap();
    let meta = campaign.current_campaign().unwrap();
    assert!(meta.extra.contains_key("improvise"));
    let raw = json!(info_of(&table.served).ok().unwrap()).to_string();
    assert!(raw.contains("Thaw"), "{raw}");
    assert!(
        !raw.contains("improvise") && !raw.contains("11111111"),
        "{raw}"
    );
}

/// Nowhere to keep it, and nobody to come back.
fn no_recovery() -> Arc<Recovery> {
    Arc::new(Recovery::new(
        None,
        String::new(),
        String::new(),
        String::new(),
        0,
        Arc::default(),
        crate::table::recovery::Start::default(),
    ))
}

async fn plain_table_with_code(code: &str) -> Table {
    let app = tauri::test::mock_app();
    app.manage(AppState::default());
    app.manage(crate::table::TableState::default());
    let folder = tempfile::tempdir().unwrap();
    app.state::<AppState>()
        .create_campaign(
            folder.path().to_str().unwrap().to_owned(),
            "test".into(),
            None,
        )
        .unwrap();
    // Chat is a plugin, off in a new campaign. The tests of messages and
    // of game invitations are about a table whose GM has switched it on.
    let campaign = app.state::<AppState>().current_campaign().unwrap().id;
    app.state::<AppState>()
        .set_plugin_audience(
            &campaign,
            "chat",
            crate::storage::plugins::Audience::Everyone,
        )
        .unwrap();
    let key = identity::HostKey::temporary();
    serve(app, folder, code, key, Arc::default(), no_recovery()).await
}

/// Hosts the campaign open in `app`.
async fn serve(
    app: tauri::App<tauri::test::MockRuntime>,
    folder: tempfile::TempDir,
    code: &str,
    key: identity::HostKey,
    players: Players,
    recovery: Arc<Recovery>,
) -> Table {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let origin = format!("http://127.0.0.1:{port}");
    let (stop, closing) = watch::channel(false);
    let (spotlight_tx, spotlight) = watch::channel(Spotlight::default());
    let served = Arc::new(ServerState {
        host: Arc::new(HostIdentity::new(key)),
        recovery,
        screen: Arc::new(screen::ScreenHub::new(&app.state::<AppState>()).unwrap()),
        secure: false,
        app: app.handle().clone(),
        code: code.into(),
        players,
        nonces: Arc::default(),
        failures: Arc::default(),
        tickets: Arc::default(),
        handshakes: Arc::new(tokio::sync::Semaphore::new(8)),
        closing,
        spotlight,
        roster: Arc::new(RosterHub::new(TEST_GRACE)),
        messages: Arc::new(MessageHub::default()),
        games: Arc::new(GamesHub::new(games::GameRules {
            enabled: true,
            ..games::GameRules::default()
        })),
        theories: Default::default(),
        safety: Arc::default(),
        safety_rounds: Arc::default(),
        rolls: Arc::default(),
        rooms: None,
        easy: Arc::default(),
        easy_joins: Arc::default(),
        searches: Arc::default(),
        claims: crate::table::server::stash::rate(),
    });
    tokio::spawn(roster::run(served.clone()));
    let router = routes().with_state(served.clone());
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    let task = tokio::spawn(axum_server::from_tcp(listener).unwrap().serve(service));
    Table {
        origin,
        http: reqwest::Client::builder().no_proxy().build().unwrap(),
        served,
        app,
        stop,
        _spotlight: spotlight_tx,
        task,
        _folder: folder,
    }
}

impl Table {
    async fn join(&self, name: &str) -> reqwest::Response {
        self.http
            .post(format!("{}/api/join", self.origin))
            .json(
                &json!({"name": name, "code": self.served.code, "liveProtocol": LIVE_PROTOCOL,
                "playbackRevision":crate::table::PLAYBACK_REVISION}),
            )
            .send()
            .await
            .unwrap()
    }

    async fn seat(&self, name: &str) -> JoinResponse {
        self.join(name)
            .await
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    /// Connects and reads frames until this table's roster satisfies `done`.
    async fn watch(
        &self,
        token: &str,
        player: bool,
        done: impl Fn(&[share::RosterEntry]) -> bool,
    ) -> (ClientSocket, TableChange) {
        let mut socket = connect(&self.origin, &self.http, None, token, player).await;
        let first = receive(&mut socket).await;
        roster_until(&mut socket, first.roster.clone().unwrap(), done).await;
        (socket, first)
    }

    /// Pairs a joined seat with a new player record, as the GM would.
    fn pair(&self, token: &str, name: &str, gm: bool) -> String {
        let campaign = self.app.state::<AppState>();
        let fingerprint = format!("device-{name}");
        let mut record = players::bind_device(
            &campaign,
            None,
            name,
            players::PlayerDevice {
                fingerprint: fingerprint.clone(),
                public_key: "key".into(),
                label: "label".into(),
                added_at: String::new(),
                player_app: false,
            },
        )
        .unwrap();
        if gm {
            let mut registry = players::load(&campaign);
            for r in &mut registry {
                if r.id == record.id {
                    r.gm = true;
                }
            }
            players::save(&campaign, &registry).unwrap();
            record.gm = true;
        }
        {
            let mut seats = self.served.players.lock().unwrap();
            let seat = seats.get_mut(token).unwrap();
            seat.player_id = Some(record.id.clone());
            seat.name.clone_from(&record.name);
            seat.gm = record.gm;
            seat.device = Some(ConnectedDevice {
                fingerprint,
                public_key: "key".into(),
                label: "label".into(),
                player_app: false,
            });
            seat.epoch += 1;
        }
        // As `Host::bind_device` does: the seat changed after the registry.
        self.served.roster.wake();
        self.served.messages.wake();
        record.id
    }

    /// Makes this the table the app is hosting, as `table_start_hosting`
    /// does, for whatever reads or changes the host's own state.
    fn host(&self) {
        let host = crate::table::Host {
            screen: self.served.screen.clone(),
            port: 0,
            code: self.served.code.clone(),
            addresses: Vec::new(),
            network: crate::table::network::Network::new(
                0,
                None,
                Vec::new(),
                Box::new(|_, _| Err("not announced in tests".into())),
            ),
            host_name: None,
            players: self.served.players.clone(),
            stop: self.stop.clone(),
            spotlight: self._spotlight.clone(),
            roster: self.served.roster.clone(),
            messages: self.served.messages.clone(),
            games: self.served.games.clone(),
            safety: self.served.safety.clone(),
            safety_rounds: self.served.safety_rounds.clone(),
            rolls: self.served.rolls.clone(),
            host_seen: Mutex::default(),
            registration: None,
            announce_error: None,
            broadcast: false,
            easy: self.served.easy.clone(),
            recovery: self.served.recovery.clone(),
            recognizable: true,
            port_changed: false,
            awake: crate::awake::KeepAwake::new(false),
        };
        *self
            .app
            .state::<crate::table::TableState>()
            .host
            .lock()
            .unwrap() = Some(host);
    }

    async fn close(self) {
        self.stop.send_replace(true);
        self.task.abort();
    }
}

fn state_of(roster: &[share::RosterEntry], name: &str) -> Option<share::roster::RosterState> {
    roster.iter().find(|e| e.name == name).map(|e| e.state)
}

#[tokio::test]
async fn playback_mismatch_spares_active_gm_seats_and_ordinary_players() {
    use ed25519_dalek::{Signer, SigningKey};
    let table = plain_table().await;
    let campaign = table.app.state::<AppState>();
    let key = SigningKey::from_bytes(&[31; 32]);
    let public_key = BASE64_STANDARD.encode(key.verifying_key().to_bytes());
    players::bind_device(
        &campaign,
        None,
        "GM",
        players::PlayerDevice {
            fingerprint: identity::fingerprint_of(&key.verifying_key()),
            public_key: public_key.clone(),
            label: "device".into(),
            added_at: String::new(),
            player_app: false,
        },
    )
    .unwrap();
    let mut records = players::load(&campaign);
    records[0].gm = true;
    players::save(&campaign, &records).unwrap();
    let reconnect = async |revision: Option<u32>| {
        let nonce = uuid::Uuid::new_v4().to_string();
        table
            .served
            .nonces
            .lock()
            .unwrap()
            .insert(nonce.clone(), Instant::now());
        // App joins do not know the paired role in advance and omit gmOnly.
        let mut body = json!({
            "name":"GM", "liveProtocol":LIVE_PROTOCOL,
            "device":{"label":"device","publicKey":public_key,
                "signature":BASE64_STANDARD.encode(key.sign(nonce.as_bytes()).to_bytes()),
                "nonce":nonce}
        });
        if let Some(revision) = revision {
            body["playbackRevision"] = json!(revision);
        }
        table
            .http
            .post(format!("{}/api/join", table.origin))
            .json(&body)
            .send()
            .await
            .unwrap()
    };
    let joined: JoinResponse = reconnect(Some(crate::table::PLAYBACK_REVISION))
        .await
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(joined.gm);
    for revision in [None, Some(0)] {
        let rejected = reconnect(revision).await;
        assert_eq!(rejected.status(), StatusCode::CONFLICT);
        assert!(rejected.text().await.unwrap().contains("Update"));
        assert!(authorize(&table.served, &joined.token, false).is_ok_and(|who| who.gm));
    }
    let guest: JoinResponse = table
        .http
        .post(format!("{}/api/join", table.origin))
        .json(&json!({"name":"Guest","code":table.served.code,"liveProtocol":LIVE_PROTOCOL}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!guest.gm);
    assert!(authorize(&table.served, &guest.token, false).is_ok());
    table.pair(&guest.token, "Guest", true);
    assert!(matches!(
        authorize(&table.served, &guest.token, false),
        Err(ApiError(StatusCode::CONFLICT, _))
    ));
    table.close().await;
}

#[tokio::test]
async fn a_paired_device_can_rejoin_a_full_table_without_taking_another_seat() {
    use ed25519_dalek::{Signer, SigningKey};

    let table = plain_table().await;
    let campaign = table.app.state::<AppState>();
    let (first_key, second_key) = (
        SigningKey::from_bytes(&[1; 32]),
        SigningKey::from_bytes(&[2; 32]),
    );
    let device = |key: &SigningKey| players::PlayerDevice {
        fingerprint: identity::fingerprint_of(&key.verifying_key()),
        public_key: BASE64_STANDARD.encode(key.verifying_key().to_bytes()),
        label: "device".into(),
        added_at: String::new(),
        player_app: false,
    };
    let record = players::bind_device(&campaign, None, "Ava", device(&first_key)).unwrap();
    players::bind_device(&campaign, Some(&record.id), "Ava", device(&second_key)).unwrap();
    let join_device = async |key: &SigningKey| {
        let nonce = uuid::Uuid::new_v4().to_string();
        table
            .served
            .nonces
            .lock()
            .unwrap()
            .insert(nonce.clone(), Instant::now());
        let proof = DeviceProof {
            public_key: device(key).public_key,
            label: "device".into(),
            signature: BASE64_STANDARD.encode(key.sign(nonce.as_bytes()).to_bytes()),
            nonce,
            player_app: false,
        };
        let Json(joined) = join(
            State(table.served.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Json(JoinRequest {
                playback_revision: Some(crate::table::PLAYBACK_REVISION),
                map_fog_v1: false,
                theories_v1: false,
                safety_v1: false,
                rolls_v1: false,
                live_protocol: Some(LIVE_PROTOCOL.into()),
                name: String::new(),
                code: None,
                device: Some(proof),
                gm_only: false,
                rejoin: false,
                paired: false,
            }),
        )
        .await
        .unwrap_or_else(|ApiError(status, message)| panic!("join failed with {status}: {message}"));
        assert!(joined.recognized);
        assert_eq!(joined.player_id.as_deref(), Some(record.id.as_str()));
        joined.token
    };

    let old = join_device(&first_key).await;
    let other = join_device(&second_key).await;
    for n in 0..MAX_SEATS - 2 {
        table.seat(&format!("Guest {n}")).await;
    }
    let first_connected = Instant::now();
    {
        let mut seats = table.served.players.lock().unwrap();
        let presence = &mut seats.get_mut(&old).unwrap().presence;
        presence.first_connected = Some(first_connected);
        presence.sockets = 1;
    }

    let replacement = join_device(&first_key).await;
    assert!(matches!(
        authorize(&table.served, &old, false),
        Err(ApiError(StatusCode::UNAUTHORIZED, _))
    ));
    assert!(authorize(&table.served, &other, false).is_ok());
    assert!(authorize(&table.served, &replacement, false).is_ok());
    {
        let seats = table.served.players.lock().unwrap();
        assert_eq!(seats.len(), MAX_SEATS);
        let presence = &seats[&replacement].presence;
        assert_eq!(presence.first_connected, Some(first_connected));
        assert_eq!(presence.sockets, 0);
        assert!(presence.last_closed.is_some());
    }
    table.close().await;
}

#[tokio::test]
async fn the_roster_follows_people_coming_and_going() {
    let table = plain_table().await;
    let ava = table.seat("Ava").await;
    let (mut a, first) = table
        .watch(&ava.token, true, |r| here(r, "Ava") && r.len() == 2)
        .await;
    let roster = first.roster.unwrap();
    assert_eq!(roster[0].key, "host");
    assert_eq!(roster[0].name, share::roster::DEFAULT_GM_NAME);

    let bo = table.seat("Bo").await;
    let mut b = connect(&table.origin, &table.http, None, &bo.token, true).await;
    let roster = roster_until(&mut a, roster, |r| here(r, "Bo")).await;
    assert_eq!(roster.len(), 3);
    assert!(roster[2].key.starts_with("guest:"));
    // Nothing private reaches the roster.
    let wire = serde_json::to_string(&roster).unwrap();
    for secret in [&bo.token, &ava.token] {
        assert!(!wire.contains(secret.as_str()));
    }
    for seat in table.served.players.lock().unwrap().values() {
        assert!(!wire.contains(&seat.connection_id));
    }

    // Bo's socket drops: away, then gone once the grace period ends.
    b.close(None).await.unwrap();
    let roster = roster_until(&mut a, roster, |r| {
        state_of(r, "Bo") == Some(share::roster::RosterState::Disconnected)
    })
    .await;
    // Past the grace period (stepped, not waited for), Bo is gone.
    table.served.roster.advance(TEST_GRACE);
    let roster = roster_until(&mut a, roster, |r| state_of(r, "Bo").is_none()).await;
    assert_eq!(roster.len(), 2);

    // The GM names themselves in the campaign settings.
    let campaign = table.app.state::<AppState>();
    let mut extra = campaign.current_campaign().unwrap().extra;
    extra.insert("gmName".into(), json!("Dungeon Dan"));
    campaign.update_campaign(None, None, Some(extra)).unwrap();
    roster_until(&mut a, roster, |r| r[0].name == "Dungeon Dan").await;
    table.close().await;
}

#[tokio::test]
async fn a_gm_socket_gets_roster_frames_without_file_changes() {
    let table = plain_table().await;
    let gm = table.seat("Ava").await;
    table.pair(&gm.token, "Ava", true);
    let (mut socket, first) = table
        .watch(&gm.token, false, |r| {
            r.iter()
                .any(|e| e.name == "Ava" && e.role == share::roster::RosterRole::Gm)
        })
        .await;
    assert!(first.gm);
    assert!(
        first.changes.is_some(),
        "a GM's first frame reloads everything"
    );
    let bo = table.seat("Bo").await;
    let _b = connect(&table.origin, &table.http, None, &bo.token, true).await;
    // `roster_until` asserts every frame on the way has no delta or changes.
    roster_until(&mut socket, first.roster.unwrap(), |r| here(r, "Bo")).await;

    // A GM socket reconnecting starts with the roster again.
    socket.close(None).await.unwrap();
    let (_socket, again) = table
        .watch(&gm.token, false, |r| here(r, "Bo") && here(r, "Ava"))
        .await;
    assert!(again.roster.is_some());
    table.close().await;
}

#[tokio::test]
async fn pairing_a_guest_changes_their_roster_entry() {
    let table = plain_table().await;
    let watcher_seat = table.seat("Watcher").await;
    let (mut watcher, first) = table
        .watch(&watcher_seat.token, true, |r| here(r, "Watcher"))
        .await;
    let cy = table.seat("Cy").await;
    let _c = connect(&table.origin, &table.http, None, &cy.token, true).await;
    let roster = roster_until(&mut watcher, first.roster.unwrap(), |r| {
        r.iter()
            .any(|e| e.name == "Cy" && e.role == share::roster::RosterRole::Guest)
    })
    .await;
    let id = table.pair(&cy.token, "Cy", false);
    let key = format!("player:{id}");
    roster_until(&mut watcher, roster, |r| {
        r.iter()
            .any(|e| e.key == key && e.role == share::roster::RosterRole::Player && e.name == "Cy")
            && !r
                .iter()
                .any(|e| e.role == share::roster::RosterRole::Guest && e.name == "Cy")
    })
    .await;
    table.close().await;
}

#[tokio::test]
async fn each_socket_is_told_which_roster_entry_is_its_own() {
    let table = plain_table().await;
    let cy = table.seat("Cy").await;
    let mut socket = connect(&table.origin, &table.http, None, &cy.token, true).await;
    let first = receive(&mut socket).await;
    assert_eq!(first.player_name.as_deref(), Some("Cy"));
    let guest = first.you.clone().expect("the first frame says who you are");
    assert!(guest.starts_with("guest:"), "{guest}");
    // The key is the one the roster uses for this seat.
    roster_until(&mut socket, first.roster.unwrap(), |r| {
        r.iter().any(|e| e.key == guest && e.name == "Cy")
    })
    .await;
    // Paired mid-socket: the next identity frame keeps the exact name for legacy ownership.
    let id = table.pair(&cy.token, "Cy  Rivera", false);
    let paired = format!("player:{id}");
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let frame = receive(&mut socket).await;
            if frame.roster.is_some() {
                assert!(
                    frame.you.is_some(),
                    "a roster frame always says who you are"
                );
            } else {
                assert!(frame.you.is_none(), "only roster frames say who you are");
            }
            if frame.you.as_deref() == Some(paired.as_str()) {
                assert_eq!(frame.player_name.as_deref(), Some("Cy  Rivera"));
                break;
            }
        }
    })
    .await
    .expect("told the paired key");
    table.close().await;
}

#[tokio::test]
async fn a_seat_removed_after_its_ticket_gets_no_presence() {
    let table = plain_table().await;
    let dee = table.seat("Dee").await;
    let ticket: Value = table
        .http
        .post(format!("{}/api/live/ticket", table.origin))
        .bearer_auth(&dee.token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    table.served.players.lock().unwrap().remove(&dee.token);
    let mut request = format!("{}/api/live", table.origin.replacen("http", "ws", 1))
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("sec-websocket-protocol", LIVE_PROTOCOL.parse().unwrap());
    let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
    socket
        .send(Frame::Text(
            json!({"ticket": ticket["ticket"], "player": true})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    let end = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap();
    assert!(!matches!(end, Some(Ok(Frame::Text(_)))));
    assert!(table.served.players.lock().unwrap().is_empty());
    table.close().await;
}

/// Review finding H1: a guest who joined under a paired player's id was
/// taken for the author of that player's notes.
#[tokio::test]
async fn a_guest_cannot_sit_down_as_a_player_id_or_reach_that_players_notes() {
    let table = plain_table().await;
    let mira = table.seat("Mira").await;
    let id = table.pair(&mira.token, "Mira", false);
    let note = table
        .http
        .post(format!("{}/api/notes", table.origin))
        .bearer_auth(&mira.token)
        .json(&json!({"name": "Mine", "body": "for my eyes"}))
        .send()
        .await
        .unwrap();
    assert!(note.status().is_success(), "{}", note.status());
    let note: Value = note.json().await.unwrap();
    let note = note["id"].as_str().unwrap().to_owned();

    // Nobody who has not sat down is told who the players are.
    let anonymous = table
        .http
        .get(format!("{}/api/table", table.origin))
        .send()
        .await
        .unwrap();
    assert!(anonymous.status().is_success());
    let anonymous = anonymous.text().await.unwrap();
    assert!(!anonymous.contains(&id), "{anonymous}");
    assert!(!anonymous.contains("Mira"), "{anonymous}");
    let info: Value = serde_json::from_str(&anonymous).unwrap();
    assert_eq!(info["players"], json!([]));
    assert_eq!(info["liveProtocol"], json!(LIVE_PROTOCOL));
    assert_eq!(
        info["playbackRevision"],
        json!(crate::table::PLAYBACK_REVISION)
    );
    assert!(info["name"].is_string());
    // A made-up or stale token is nobody too.
    let stale = table
        .http
        .get(format!("{}/api/table", table.origin))
        .bearer_auth("not-a-seat")
        .send()
        .await
        .unwrap();
    assert!(stale.status().is_success());
    assert!(!stale.text().await.unwrap().contains(&id));

    // Knowing the id anyway buys no seat under it.
    let before = table.served.players.lock().unwrap().len();
    for name in [id.clone(), id.to_uppercase(), format!("  {id} ")] {
        let refused = table.join(&name).await;
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST, "{name}");
    }
    let unused = table.join("9b2f7c1e-0d3a-4e5f-8a6b-7c8d9e0f1a2b").await;
    assert_eq!(unused.status(), StatusCode::BAD_REQUEST);
    assert_eq!(table.served.players.lock().unwrap().len(), before);

    // A seat that holds the id as its name all the same (an older host's,
    // say) reads, changes and deletes nothing of hers.
    let guest = table.seat("Guest").await;
    table
        .served
        .players
        .lock()
        .unwrap()
        .get_mut(&guest.token)
        .unwrap()
        .name
        .clone_from(&id);
    let page = format!("{}/api/elements/{note}", table.origin);
    let read = table
        .http
        .get(&page)
        .bearer_auth(&guest.token)
        .send()
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::NOT_FOUND);
    let list = table
        .http
        .get(format!("{}/api/elements", table.origin))
        .bearer_auth(&guest.token)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!list.contains(&note), "{list}");
    let address = format!("{}/api/notes/{note}", table.origin);
    let change = table
        .http
        .put(&address)
        .bearer_auth(&guest.token)
        .json(&json!({"name": "Theirs", "body": "taken"}))
        .send()
        .await
        .unwrap();
    assert!(!change.status().is_success(), "{}", change.status());
    let delete = table
        .http
        .delete(&address)
        .bearer_auth(&guest.token)
        .send()
        .await
        .unwrap();
    assert!(!delete.status().is_success(), "{}", delete.status());
    let kept = table.app.state::<AppState>().read_element(&note).unwrap();
    assert_eq!(kept.meta.name, "Mine");
    assert!(kept.body.contains("for my eyes"));

    // Mira herself, and anyone seated, still get the players' names.
    let hers = table
        .http
        .get(format!("{}/api/table", table.origin))
        .bearer_auth(&mira.token)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(hers.contains(&id) && hers.contains("Mira"), "{hers}");
    let own = table
        .http
        .get(&page)
        .bearer_auth(&mira.token)
        .send()
        .await
        .unwrap();
    assert!(own.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn simultaneous_joins_under_one_name_admit_exactly_one() {
    let table = plain_table().await;
    let (first, second) = tokio::join!(table.join("Eli"), table.join("ELI"));
    let mut statuses = [first.status(), second.status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);
    assert_eq!(table.served.players.lock().unwrap().len(), 1);
    table.close().await;
}

#[tokio::test]
async fn presence_counts_every_socket_and_survives_a_poisoned_lock() {
    use super::super::roster::PresenceGuard;
    let table = plain_table().await;
    let fay = table.seat("Fay").await;
    let presence = |t: &Table| {
        t.served
            .players
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)[&fay.token]
            .presence
            .clone()
    };
    let one = PresenceGuard::register(&table.served, &fay.token).unwrap();
    let two = PresenceGuard::register(&table.served, &fay.token).unwrap();
    assert_eq!(presence(&table).sockets, 2);
    drop(one);
    assert_eq!(presence(&table).sockets, 1);
    assert!(presence(&table).last_closed.is_none());
    let seats = table.served.players.clone();
    let _ = std::thread::spawn(move || {
        let _held = seats.lock().unwrap();
        panic!("poison the seat list");
    })
    .join();
    drop(two);
    let after = presence(&table);
    assert_eq!(after.sockets, 0);
    assert!(after.last_closed.is_some());
    // The seat list stays poisoned; recover it so the table can close.
    table.served.players.clear_poison();
    table.close().await;
}

#[tokio::test]
async fn a_socket_found_dead_counts_as_closed_at_its_last_pong() {
    use super::super::roster::PresenceGuard;
    let table = plain_table().await;
    let gil = table.seat("Gil").await;
    let last_closed = |t: &Table| {
        t.served.players.lock().unwrap()[&gil.token]
            .presence
            .last_closed
    };
    let silent_since = Instant::now() - Duration::from_secs(50);
    let mut dead = PresenceGuard::register(&table.served, &gil.token).unwrap();
    dead.lost_at(silent_since);
    drop(dead);
    assert_eq!(last_closed(&table), Some(silent_since));
    // A later, ordinary close is not moved back by an older silent one.
    drop(PresenceGuard::register(&table.served, &gil.token).unwrap());
    let closed_now = last_closed(&table);
    assert!(closed_now > Some(silent_since));
    let mut stale = PresenceGuard::register(&table.served, &gil.token).unwrap();
    stale.lost_at(silent_since);
    drop(stale);
    assert_eq!(last_closed(&table), closed_now);
    table.close().await;
}

#[tokio::test]
async fn idle_reports_make_people_away_and_back() {
    use share::roster::RosterState;
    let table = plain_table().await;
    let ava = table.seat("Ava").await;
    let (mut a, first) = table.watch(&ava.token, true, |r| here(r, "Ava")).await;
    let roster = first.roster.unwrap();
    assert!(
        first.server_time.is_some(),
        "a roster frame carries the host clock"
    );
    let report = |away: bool| {
        table
            .http
            .post(format!("{}/api/presence", table.origin))
            .bearer_auth(&ava.token)
            .json(&json!({ "away": away }))
            .send()
    };
    assert_eq!(report(true).await.unwrap().status(), StatusCode::NO_CONTENT);
    let roster = roster_until(&mut a, roster, |r| {
        state_of(r, "Ava") == Some(RosterState::Away)
    })
    .await;
    let since = roster.iter().find(|e| e.name == "Ava").unwrap().away_since;
    assert!(since.is_some());
    // Saying so again keeps the original time.
    report(true).await.unwrap();
    assert_eq!(
        report(false).await.unwrap().status(),
        StatusCode::NO_CONTENT
    );
    let roster = roster_until(&mut a, roster, |r| here(r, "Ava")).await;
    assert!(roster.iter().all(|e| e.away_since.is_none()));
    // Without a seat there is nothing to report.
    let stranger = table
        .http
        .post(format!("{}/api/presence", table.origin))
        .bearer_auth("not-a-seat")
        .json(&json!({ "away": true }))
        .send()
        .await
        .unwrap();
    assert_eq!(stranger.status(), StatusCode::UNAUTHORIZED);

    // The hosting GM's own window reports through the hub.
    table.served.roster.set_host_away(true);
    let roster = roster_until(&mut a, roster, |r| r[0].state == RosterState::Away).await;
    assert!(roster[0].away_since.is_some());
    table.served.roster.set_host_away(false);
    roster_until(&mut a, roster, |r| r[0].state == RosterState::Active).await;
    table.close().await;
}

#[test]
fn origin_and_csp_follow_the_address_used_by_the_browser() {
    for (secure, host, expected) in [
        (false, "GM-Laptop.lan:80", "http://gm-laptop.lan"),
        (true, "[::1]:47531", "https://[::1]:47531"),
        (false, "10.0.0.10:47530", "http://10.0.0.10:47530"),
    ] {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        assert_eq!(request_origin(secure, &headers).as_deref(), Some(expected));
        assert!(
            socket_csp(page_csp(), secure, &headers).contains(&expected.replacen("http", "ws", 1))
        );
    }
    for host in ["bad;host", "user@host", "host/path", "host:65536"] {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        assert!(request_origin(false, &headers).is_none());
    }
}

// ---- Messages over the socket ------------------------------------------------

async fn command(socket: &mut ClientSocket, value: Value) {
    socket
        .send(Frame::Text(value.to_string().into()))
        .await
        .unwrap();
}

/// Reads frames until one satisfies `done`, within one deadline.
async fn frame_until(
    socket: &mut ClientSocket,
    done: impl Fn(&TableChange) -> bool,
) -> TableChange {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let frame = receive(socket).await;
            if done(&frame) {
                return frame;
            }
        }
    })
    .await
    .expect("the expected frame never came")
}

/// Reads and discards whatever arrives until the socket goes quiet.
async fn drain(socket: &mut ClientSocket) {
    while tokio::time::timeout(Duration::from_millis(300), socket.next())
        .await
        .is_ok()
    {}
}

/// No frame at all arrives for a while.
async fn silent(socket: &mut ClientSocket) {
    let next = tokio::time::timeout(Duration::from_millis(600), socket.next()).await;
    assert!(next.is_err(), "expected no frame, got {next:?}");
}

/// A seat's socket, with its key and epoch from the first frame.
async fn open(table: &Table, token: &str) -> (ClientSocket, String, u64) {
    let mut socket = connect(&table.origin, &table.http, None, token, true).await;
    let first = receive(&mut socket).await;
    assert!(
        first.chats.as_ref().unwrap().snapshot,
        "the first frame is a snapshot"
    );
    (socket, first.you.unwrap(), first.epoch.unwrap())
}

/// Waits until the published roster has everyone in `all` here, then lets
/// each socket read the frames that brought it there.
async fn settle(table: &Table, all: &[&str], sockets: &mut [&mut ClientSocket]) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !all.iter().all(|n| here(&table.served.roster.current(), n)) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("everyone arrived");
    for socket in sockets {
        drain(socket).await;
    }
}

#[tokio::test]
async fn messages_travel_the_socket_to_the_two_people_only() {
    let table = plain_table().await;
    let (ava, bo, cy) = (
        table.seat("Ava").await,
        table.seat("Bo").await,
        table.seat("Cy").await,
    );
    let all = ["Ava", "Bo", "Cy"];
    let (mut a, _, a_epoch) = open(&table, &ava.token).await;
    let (mut b, b_key, _) = open(&table, &bo.token).await;
    let (mut c, _, _) = open(&table, &cy.token).await;
    settle(&table, &all, &mut [&mut a, &mut b, &mut c]).await;

    command(
        &mut b,
        json!({"t": "typing", "epoch": 0, "to": "nobody", "on": true}),
    )
    .await;
    command(
        &mut a,
        json!({"t": "typing", "epoch": a_epoch, "to": b_key, "on": true}),
    )
    .await;
    let typing = frame_until(&mut b, |f| f.typing.is_some()).await;
    assert_eq!(typing.typing.unwrap().len(), 1);
    command(
        &mut a,
        json!({"t": "typing", "epoch": a_epoch, "to": b_key, "on": false}),
    )
    .await;
    command(
        &mut a,
        json!({"t": "send", "epoch": a_epoch, "to": b_key, "clientId": "m1", "text": "  hello Bo  "}),
    )
    .await;
    let ack = frame_until(&mut a, |f| f.acks.is_some()).await;
    let ack = &ack.acks.unwrap()[0];
    assert_eq!(ack.client_id, "m1");
    assert!(ack.error.is_none(), "{ack:?}");
    let got = frame_until(&mut b, |f| {
        f.chats
            .as_ref()
            .is_some_and(|c| c.conversations.iter().any(|c| !c.messages.is_empty()))
    })
    .await;
    let conversation = &got.chats.unwrap().conversations[0];
    assert_eq!(conversation.messages[0].text, "hello Bo");
    assert_eq!(conversation.messages[0].client_id, None);
    assert_eq!(conversation.unread, 1);
    // Cy hears nothing of it: not a message, not typing, not an empty frame.
    silent(&mut c).await;
    table.close().await;
}

#[tokio::test]
async fn the_general_conversation_reaches_everyone_and_a_mute_only_its_owner() {
    let table = plain_table().await;
    let (ava, bo, cy) = (
        table.seat("Ava").await,
        table.seat("Bo").await,
        table.seat("Cy").await,
    );
    let all = ["Ava", "Bo", "Cy"];
    let (mut a, _, a_epoch) = open(&table, &ava.token).await;
    let (mut b, _, b_epoch) = open(&table, &bo.token).await;
    let (mut c, _, _) = open(&table, &cy.token).await;
    settle(&table, &all, &mut [&mut a, &mut b, &mut c]).await;

    command(
        &mut a,
        json!({"t": "send", "epoch": a_epoch, "to": "general", "clientId": "g1", "text": "hello table"}),
    )
    .await;
    let general = |f: &TableChange| {
        f.chats.as_ref().and_then(|c| {
            c.conversations
                .iter()
                .find(|c| c.with == "general" && !c.messages.is_empty())
                .cloned()
        })
    };
    let to_b = general(&frame_until(&mut b, |f| general(f).is_some()).await).unwrap();
    assert_eq!(to_b.messages[0].text, "hello table");
    assert_eq!(to_b.messages[0].client_id, None);
    assert_eq!(to_b.unread, 1);
    let to_c = general(&frame_until(&mut c, |f| general(f).is_some()).await).unwrap();
    assert_eq!(to_c.cid, to_b.cid);
    let ack = frame_until(&mut a, |f| f.acks.is_some()).await;
    assert_eq!(ack.acks.unwrap()[0].cid.as_deref(), Some(to_b.cid.as_str()));
    drain(&mut a).await;

    // Bo mutes it: Bo's next frame says so, and nobody else hears of it.
    command(
        &mut b,
        json!({"t": "mute", "epoch": b_epoch, "cid": to_b.cid, "on": true}),
    )
    .await;
    let muted = frame_until(&mut b, |f| {
        f.chats
            .as_ref()
            .is_some_and(|c| c.conversations.iter().any(|c| c.muted))
    })
    .await;
    assert!(muted.chats.unwrap().conversations.iter().all(|c| c.muted));
    silent(&mut a).await;
    silent(&mut c).await;
    table.close().await;
}

#[tokio::test]
async fn a_re_paired_device_cannot_send_as_who_it_was() {
    let table = plain_table().await;
    let (ava, bo) = (table.seat("Ava").await, table.seat("Bo").await);
    let all = ["Ava", "Bo"];
    let (mut a, _, a_epoch) = open(&table, &ava.token).await;
    let (mut _b, b_key, _) = open(&table, &bo.token).await;
    settle(&table, &all, &mut [&mut a, &mut _b]).await;
    table.pair(&ava.token, "Ava", false);
    command(
        &mut a,
        json!({"t": "send", "epoch": a_epoch, "to": b_key, "clientId": "old", "text": "hi"}),
    )
    .await;
    // The refusal, and the new identity with its new epoch and a fresh
    // snapshot, may come in one frame or two.
    let (mut refused, mut renewed) = (false, false);
    tokio::time::timeout(Duration::from_secs(10), async {
        while !(refused && renewed) {
            let f = receive(&mut a).await;
            if let Some(acks) = &f.acks {
                assert_eq!(acks[0].error.as_deref(), Some("identity changed"));
                refused = true;
            }
            // The first frame under the new epoch starts the chats over;
            // later roster frames repeat the epoch without them.
            if !renewed && f.epoch.is_some_and(|e| e > a_epoch) {
                assert!(f.chats.as_ref().unwrap().snapshot);
                assert!(f.you.as_deref().unwrap().starts_with("player:"));
                renewed = true;
            }
        }
    })
    .await
    .expect("refused and renewed");
    table.close().await;
}

#[tokio::test]
async fn leaving_the_table_ends_the_conversation() {
    let table = plain_table().await;
    let (ava, bo) = (table.seat("Ava").await, table.seat("Bo").await);
    let all = ["Ava", "Bo"];
    let (mut a, _, a_epoch) = open(&table, &ava.token).await;
    let (mut b, b_key, _) = open(&table, &bo.token).await;
    settle(&table, &all, &mut [&mut a, &mut b]).await;
    command(
        &mut a,
        json!({"t": "send", "epoch": a_epoch, "to": b_key, "clientId": "m1", "text": "stay?"}),
    )
    .await;
    let ack = frame_until(&mut a, |f| f.acks.is_some()).await;
    let cid = ack.acks.unwrap()[0].cid.clone().unwrap();
    drop(b);
    // Past Bo's grace, the roster drops him and the conversation ends.
    tokio::time::sleep(Duration::from_millis(200)).await;
    table
        .served
        .roster
        .advance(TEST_GRACE + Duration::from_secs(1));
    let ended = frame_until(&mut a, |f| {
        f.chats
            .as_ref()
            .is_some_and(|c| c.conversations.iter().any(|c| c.ended && c.cid == cid))
    })
    .await;
    assert!(!ended.chats.unwrap().snapshot);
    // A late resend into it is refused.
    command(
        &mut a,
        json!({"t": "send", "epoch": a_epoch, "to": b_key, "cid": cid, "clientId": "m2", "text": "hello?"}),
    )
    .await;
    let ack = frame_until(&mut a, |f| f.acks.is_some()).await;
    assert!(ack.acks.unwrap()[0].error.is_some());
    table.close().await;
}

#[tokio::test]
async fn a_stray_frame_still_ends_the_socket() {
    let table = plain_table().await;
    let ava = table.seat("Ava").await;
    let (mut a, _, _) = open(&table, &ava.token).await;
    settle(&table, &["Ava"], &mut [&mut a]).await;
    command(&mut a, json!({"t": "shout", "text": "hi"})).await;
    let end = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match a.next().await {
                None | Some(Err(_)) | Some(Ok(Frame::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await;
    assert!(end.is_ok(), "the socket stayed open");
    table.close().await;
}

/// Stopping drops the host's spotlight channel right after it raises the stop
/// signal, so a socket can wake to both at once. Several sockets, because
/// which of the two it looks at first is random.
#[tokio::test]
async fn stopping_tells_every_device_that_the_table_closed() {
    let mut table = plain_table().await;
    let mut sockets = Vec::new();
    for n in 0..8 {
        let seat = table.seat(&format!("Player {n}")).await;
        let mut socket = connect(&table.origin, &table.http, None, &seat.token, true).await;
        receive(&mut socket).await;
        sockets.push(socket);
    }
    table.host();
    // The app has one sender of the spotlight, and the host owns it.
    table._spotlight = watch::channel(Spotlight::default()).0;

    crate::table::table_stop_hosting(table.app.state()).unwrap();

    let mut missed = 0;
    for socket in &mut sockets {
        let told = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match socket.next().await {
                    Some(Ok(Frame::Text(text))) if text != "heartbeat" => {
                        if serde_json::from_str::<TableChange>(&text).unwrap().closed {
                            return true;
                        }
                    }
                    Some(Ok(_)) => {}
                    None | Some(Err(_)) => return false,
                }
            }
        })
        .await
        .expect("the socket ends when the table stops");
        missed += usize::from(!told);
    }
    assert_eq!(missed, 0, "devices never told that the table closed");
    table.close().await;
}

#[tokio::test]
async fn a_spotlight_for_one_person_and_removing_a_person_reach_the_right_sockets() {
    let table = plain_table().await;
    let cave = table
        .app
        .state::<AppState>()
        .create_element(
            "location",
            "Cave",
            Some(serde_json::from_value(json!({"shared": true})).unwrap()),
        )
        .unwrap()
        .meta
        .id;
    let ava = table.seat("Ava").await;
    let bo = table.seat("Bo").await;
    let (mut a, first_a) = table.watch(&ava.token, true, |r| here(r, "Ava")).await;
    let (mut b, _) = table
        .watch(&bo.token, true, |r| here(r, "Ava") && here(r, "Bo"))
        .await;
    frame_until(&mut a, |f| f.roster.as_ref().is_some_and(|r| here(r, "Bo"))).await;
    let ava_key = first_a
        .you
        .clone()
        .expect("the first frame says who you are");
    assert!(ava_key.starts_with("guest:"));

    // Shown to Ava only: her socket hears of it, Bo's never does.
    table._spotlight.send_replace(Spotlight {
        seq: 1,
        element: Some(cave.clone()),
        to: Some(ava_key.clone()),
    });
    let shown = frame_until(&mut a, |f| f.spotlight.is_some()).await;
    assert_eq!(shown.spotlight.as_deref(), Some(cave.as_str()));
    let quiet = tokio::time::timeout(Duration::from_millis(600), async {
        loop {
            let frame = receive(&mut b).await;
            assert!(frame.spotlight.is_none(), "Bo was shown Ava's spotlight");
        }
    })
    .await;
    assert!(
        quiet.is_err(),
        "Bo's socket kept reading until the deadline"
    );

    // To everyone: now Bo has it too.
    table._spotlight.send_replace(Spotlight {
        seq: 2,
        element: Some(cave.clone()),
        to: None,
    });
    let everyone = frame_until(&mut b, |f| f.spotlight.is_some()).await;
    assert_eq!(everyone.spotlight.as_deref(), Some(cave.as_str()));

    // Ava is removed: her socket closes, she is no longer joined, and Bo's
    // roster loses her. Bo keeps his seat.
    let removed =
        crate::table::server::remove_person(&mut table.served.players.lock().unwrap(), &ava_key);
    assert_eq!(removed, 1);
    table.served.roster.wake();
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match a.next().await {
                None | Some(Err(_)) | Some(Ok(Frame::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "Ava's socket closed");
    let ticket = table
        .http
        .post(format!("{}/api/live/ticket", table.origin))
        .bearer_auth(&ava.token)
        .send()
        .await
        .unwrap();
    assert_eq!(ticket.status(), StatusCode::UNAUTHORIZED);
    frame_until(&mut b, |f| {
        f.roster
            .as_ref()
            .is_some_and(|r| r.iter().all(|e| e.name != "Ava") && here(r, "Bo"))
    })
    .await;
    table.close().await;
}

#[tokio::test]
async fn a_broadcast_table_seats_a_new_device_without_the_code() {
    use ed25519_dalek::{Signer, SigningKey};

    let table = plain_table().await;
    let join_with = async |key: Option<&SigningKey>, name: &str, code: Option<&str>| {
        let device = key.map(|key| {
            let nonce = uuid::Uuid::new_v4().to_string();
            table
                .served
                .nonces
                .lock()
                .unwrap()
                .insert(nonce.clone(), Instant::now());
            DeviceProof {
                public_key: BASE64_STANDARD.encode(key.verifying_key().to_bytes()),
                label: "device".into(),
                signature: BASE64_STANDARD.encode(key.sign(nonce.as_bytes()).to_bytes()),
                nonce,
                player_app: false,
            }
        });
        join(
            State(table.served.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Json(JoinRequest {
                playback_revision: Some(crate::table::PLAYBACK_REVISION),
                map_fog_v1: false,
                theories_v1: false,
                safety_v1: false,
                rolls_v1: false,
                live_protocol: Some(LIVE_PROTOCOL.into()),
                name: name.into(),
                code: code.map(Into::into),
                device,
                gm_only: false,
                rejoin: false,
                paired: false,
            }),
        )
        .await
        .map(|Json(joined)| joined.token)
        .map_err(|ApiError(status, _)| status)
    };
    let join_as = async |key: Option<&SigningKey>, name: &str| join_with(key, name, None).await;
    let ava = SigningKey::from_bytes(&[7; 32]);
    let bo = SigningKey::from_bytes(&[8; 32]);

    // Not broadcast: a new device needs the code, key or not.
    assert!(!info_of(&table.served).ok().unwrap().open);
    assert_eq!(join_as(Some(&ava), "Ava").await, Err(StatusCode::FORBIDDEN));

    // Broadcast: a new device's key is enough; no key, still the code.
    table.served.easy.set(true);
    assert!(info_of(&table.served).ok().unwrap().open);
    join_as(Some(&ava), "Ava").await.unwrap();
    assert_eq!(join_as(None, "Cy").await, Err(StatusCode::FORBIDDEN));

    // A device the GM sent away needs the code to come back.
    table
        .served
        .easy
        .turn_away(&identity::fingerprint_of(&bo.verifying_key()));
    assert_eq!(join_as(Some(&bo), "Bo").await, Err(StatusCode::FORBIDDEN));

    // An address that has used up its one-tap joins still gets in with the code.
    let dee = SigningKey::from_bytes(&[9; 32]);
    crate::table::server::easy_join(
        &mut table.served.easy_joins.lock().unwrap(),
        [127, 0, 0, 1].into(),
        Instant::now(),
    );
    table
        .served
        .easy_joins
        .lock()
        .unwrap()
        .values_mut()
        .for_each(|f| f.count = crate::table::server::EASY_JOINS);
    assert_eq!(
        join_as(Some(&dee), "Dee").await,
        Err(StatusCode::TOO_MANY_REQUESTS)
    );
    let code = table.served.code.clone();
    join_with(Some(&dee), "Dee", Some(&code)).await.unwrap();
    table.close().await;
}

#[tokio::test]
async fn game_commands_change_every_players_picture_and_answer_the_sender() {
    let table = plain_table().await;
    let (ava, bo, cy) = (
        table.seat("Ava").await,
        table.seat("Bo").await,
        table.seat("Cy").await,
    );
    let all = ["Ava", "Bo", "Cy"];
    let (mut a, a_key, a_epoch) = open(&table, &ava.token).await;
    let (mut b, b_key, b_epoch) = open(&table, &bo.token).await;
    let (mut c, _, _) = open(&table, &cy.token).await;
    settle(&table, &all, &mut [&mut a, &mut b, &mut c]).await;

    // Ava opens a room; she is told which, and everyone sees it waiting.
    command(
        &mut a,
        json!({"t": "gameCreate", "epoch": a_epoch, "clientId": "g1", "game": "noughts"}),
    )
    .await;
    let ack = frame_until(&mut a, |f| f.game_acks.is_some()).await;
    let ack = &ack.game_acks.unwrap()[0];
    assert_eq!(ack.client_id, "g1");
    assert_eq!(ack.error, None, "{ack:?}");
    let room = ack.room.clone().expect("the new room's id");
    let seen = frame_until(&mut c, |f| {
        f.games.as_ref().is_some_and(|g| !g.rooms.is_empty())
    })
    .await;
    let view = &seen.games.unwrap().rooms[0];
    assert_eq!(view.id, room);
    assert_eq!(view.seats, vec![a_key.clone()]);
    assert_eq!(view.phase, crate::table::server::games::Phase::Waiting);

    // Bo takes the other seat: the game starts for everyone.
    command(
        &mut b,
        json!({"t": "gameJoin", "epoch": b_epoch, "clientId": "g2", "room": room}),
    )
    .await;
    let joined = frame_until(&mut b, |f| f.game_acks.is_some()).await;
    let joined = &joined.game_acks.unwrap()[0];
    assert_eq!(joined.client_id, "g2");
    assert_eq!(joined.error, None, "{joined:?}");
    let started = frame_until(&mut c, |f| {
        f.games.as_ref().is_some_and(|g| {
            g.rooms
                .first()
                .is_some_and(|r| r.phase == crate::table::server::games::Phase::Playing)
        })
    })
    .await;
    let view = &started.games.unwrap().rooms[0];
    assert_eq!(view.seats, vec![a_key.clone(), b_key.clone()]);
    assert_eq!(view.turn, Some(0));

    // Bo moves out of turn and is told so; Ava's move is taken.
    command(
        &mut b,
        json!({"t": "gameMove", "epoch": b_epoch, "clientId": "g3", "room": room, "move": {"cell": 4}}),
    )
    .await;
    let refused = frame_until(&mut b, |f| f.game_acks.is_some()).await;
    let refused = &refused.game_acks.unwrap()[0];
    assert_eq!(refused.client_id, "g3");
    assert_eq!(refused.error.as_deref(), Some("not your turn"));
    command(
        &mut a,
        json!({"t": "gameMove", "epoch": a_epoch, "clientId": "g4", "room": room, "move": {"cell": 4}}),
    )
    .await;
    let moved = frame_until(&mut c, |f| {
        f.games
            .as_ref()
            .is_some_and(|g| g.rooms.first().is_some_and(|r| r.turn == Some(1)))
    })
    .await;
    let state = moved.games.unwrap().rooms[0].state.clone().unwrap();
    assert_eq!(state["board"][4], json!(0));
    let taken = frame_until(&mut a, |f| f.game_acks.is_some()).await;
    let taken = &taken.game_acks.unwrap()[0];
    assert_eq!(taken.client_id, "g4");
    assert_eq!(taken.error, None, "{taken:?}");

    // A stale epoch cannot play as anyone.
    command(
        &mut a,
        json!({"t": "gameMove", "epoch": a_epoch + 7, "clientId": "g5", "room": room, "move": {"cell": 0}}),
    )
    .await;
    let stale = frame_until(&mut a, |f| f.game_acks.is_some()).await;
    assert_eq!(
        stale.game_acks.unwrap()[0].error.as_deref(),
        Some("identity changed")
    );
    table.close().await;
}

#[tokio::test]
async fn players_are_told_which_plugins_are_on_for_them() {
    use crate::storage::plugins::Audience;
    let ids = |f: &TableChange| {
        f.plugins
            .as_ref()
            .map(|p| p.iter().map(|p| p.id.clone()).collect::<Vec<_>>())
    };
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    // The test table has chat switched on; this test is about a plugin
    // that is off, so chat is put back to how a new campaign has it.
    state
        .set_plugin_audience(&campaign, "chat", Audience::Off)
        .unwrap();
    let set = |audience| {
        state
            .set_plugin_audience(&campaign, "dice-tray", audience)
            .unwrap();
    };

    // Nothing is on: the first frame says so, rather than saying nothing.
    let mira = table.seat("Mira").await;
    let mut socket = connect(&table.origin, &table.http, None, &mira.token, true).await;
    let first = receive(&mut socket).await;
    assert_eq!(ids(&first), Some(Vec::new()));
    drain(&mut socket).await;

    set(Audience::Everyone);
    let on = frame_until(&mut socket, |f| f.plugins.is_some()).await;
    assert_eq!(ids(&on), Some(vec!["dice-tray".to_owned()]));
    assert_eq!(on.plugins.unwrap()[0].name, "Dice tray");

    // Players only is the same set for a player: nothing to say.
    set(Audience::Players);
    silent(&mut socket).await;

    // GM only takes it away from the players at the table.
    set(Audience::Gm);
    let off = frame_until(&mut socket, |f| f.plugins.is_some()).await;
    assert_eq!(ids(&off), Some(Vec::new()));
    set(Audience::Off);
    silent(&mut socket).await;

    // A player who sits down later starts with what is on now.
    set(Audience::Players);
    let bo = table.seat("Bo").await;
    let mut late = connect(&table.origin, &table.http, None, &bo.token, true).await;
    assert_eq!(
        ids(&receive(&mut late).await),
        Some(vec!["dice-tray".to_owned()])
    );

    // A GM's device reads the settings themselves and is sent no list.
    let gm = table.seat("Ava").await;
    table.pair(&gm.token, "Ava", true);
    let mut gm_socket = connect(&table.origin, &table.http, None, &gm.token, false).await;
    assert!(receive(&mut gm_socket).await.plugins.is_none());

    // The same GM device looking at the player view is a player there.
    let mut as_player = connect(&table.origin, &table.http, None, &gm.token, true).await;
    assert_eq!(
        ids(&receive(&mut as_player).await),
        Some(vec!["dice-tray".to_owned()])
    );
    table.close().await;
}

#[tokio::test]
async fn a_device_paired_mid_socket_is_told_its_plugins_again() {
    use crate::storage::plugins::Audience;
    let ids = |f: &TableChange| {
        f.plugins
            .as_ref()
            .map(|p| p.iter().map(|p| p.id.clone()).collect::<Vec<_>>())
    };
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    // The test table has chat switched on; this test is about one plugin,
    // so chat is put back to how a new campaign has it.
    state
        .set_plugin_audience(&campaign, "chat", Audience::Off)
        .unwrap();
    state
        .set_plugin_audience(&campaign, "dice-tray", Audience::Players)
        .unwrap();

    let cy = table.seat("Cy").await;
    let mut socket = connect(&table.origin, &table.http, None, &cy.token, false).await;
    let first = receive(&mut socket).await;
    assert_eq!(ids(&first), Some(vec!["dice-tray".to_owned()]));
    drain(&mut socket).await;

    // Paired as a player: a new identity starts over with the full list,
    // though the set itself has not changed.
    table.pair(&cy.token, "Cy", false);
    let renewed = frame_until(&mut socket, |f| f.player_name.is_some()).await;
    assert_eq!(ids(&renewed), Some(vec!["dice-tray".to_owned()]));
    drain(&mut socket).await;

    // Paired as a GM: the device reads the settings itself from here on,
    // and a change to the set sends it no list.
    table.pair(&cy.token, "Cy", true);
    let promoted = frame_until(&mut socket, |f| f.player_name.is_some()).await;
    assert!(promoted.gm);
    assert!(promoted.plugins.is_none());
    drain(&mut socket).await;
    state
        .set_plugin_audience(&campaign, "dice-tray", Audience::Gm)
        .unwrap();
    let after = frame_until(&mut socket, |f| f.changes.is_some()).await;
    assert!(after.plugins.is_none());
    table.close().await;
}

/// Joins with a device key, saying whether it is the phone app.
async fn join_with_key(table: &Table, seed: u8, app: bool, gm_only: bool) -> reqwest::Response {
    use ed25519_dalek::{Signer, SigningKey};
    let key = SigningKey::from_bytes(&[seed; 32]);
    let nonce = uuid::Uuid::new_v4().to_string();
    table
        .served
        .nonces
        .lock()
        .unwrap()
        .insert(nonce.clone(), Instant::now());
    table
        .http
        .post(format!("{}/api/join", table.origin))
        .json(&json!({
            "name": "Dana", "code": table.served.code, "liveProtocol": LIVE_PROTOCOL,
            "playbackRevision": crate::table::PLAYBACK_REVISION, "gmOnly": gm_only,
            "rollsV1": true,
            "device": {
                "label": "device", "nonce": nonce, "playerApp": app,
                "publicKey": BASE64_STANDARD.encode(key.verifying_key().to_bytes()),
                "signature": BASE64_STANDARD.encode(key.sign(nonce.as_bytes()).to_bytes()),
            }
        }))
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn the_phone_app_never_sits_down_as_a_gm() {
    use ed25519_dalek::SigningKey;
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let device = |seed: u8| {
        let key = SigningKey::from_bytes(&[seed; 32]).verifying_key();
        players::PlayerDevice {
            fingerprint: identity::fingerprint_of(&key),
            public_key: BASE64_STANDARD.encode(key.to_bytes()),
            label: "device".into(),
            added_at: String::new(),
            // Paired before the app said what it is.
            player_app: false,
        }
    };
    let (phone, laptop) = (41, 42);
    let dana = players::bind_device(&state, None, "Dana", device(phone)).unwrap();
    let mut registry = players::load(&state);
    registry[0].gm = true;
    players::save(&state, &registry).unwrap();
    let join = async |seed, app| -> JoinResponse {
        let answer = join_with_key(&table, seed, app, false).await;
        answer.error_for_status().unwrap().json().await.unwrap()
    };

    let seat = join(phone, true).await;
    assert!(seat.recognized && !seat.gm);
    assert!(authorize(&table.served, &seat.token, true).is_ok_and(|who| !who.gm));
    let mut socket = connect(&table.origin, &table.http, None, &seat.token, false).await;
    let first = receive(&mut socket).await;
    assert!(!first.gm && first.changes.is_none() && first.delta.is_some());
    assert_eq!(
        join_with_key(&table, phone, true, true).await.status(),
        StatusCode::FORBIDDEN
    );
    // The host remembers what the device is, and shows no GM who isn't one.
    let known = players::load(&state).remove(0);
    assert!(known.devices[0].player_app && known.gm && !known.is_gm());

    // Dana's laptop is still a GM's, and does not carry the phone with it.
    players::bind_device(&state, Some(&dana.id), "Dana", device(laptop)).unwrap();
    assert!(players::load(&state)[0].is_gm());
    assert!(join(laptop, false).await.gm);
    assert!(!join(phone, true).await.gm);
    table.close().await;
}

#[test]
fn a_private_edit_sends_players_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = folder.path().to_str().unwrap().to_owned();
    state.create_campaign(root, "Table".into(), None).unwrap();
    let extra = serde_json::from_value(json!({"shared": true})).unwrap();
    let page = state
        .create_element("location", "Harbor", Some(extra))
        .unwrap();
    let save = |body: &str| {
        let page = state.read_element(&page.meta.id).unwrap();
        state
            .save_element(crate::storage::SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: body.into(),
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap();
    };
    let mut view = PlayerView::default();
    let mut frame = |reset| {
        let update = view.update(share::shared_versions(&state, None, true).unwrap(), reset);
        (update.upserts.len(), update.removed.len())
    };
    save("Smugglers\n\n## Players know\n\nDocks");
    assert_eq!(frame(true), (1, 0));
    save("Pirates\n\n## Players know\n\nDocks");
    assert_eq!(frame(false), (0, 0));
    // A quest's status is the GM's, and stays so on a page of another kind.
    let held = state.read_element(&page.meta.id).unwrap();
    let mut extra = held.meta.extra.clone();
    extra.insert("status".into(), json!("dropped"));
    state
        .save_element(crate::storage::SaveElementInput {
            id: held.meta.id,
            name: held.meta.name,
            tags: held.meta.tags,
            body: held.body,
            extra: Some(extra),
            base_version: Some(held.version),
        })
        .unwrap();
    assert_eq!(frame(false), (0, 0));
    // Only the text differs, which the page list does not carry.
    save("Pirates\n\n## Players know\n\nOld docks");
    assert_eq!(frame(false), (1, 0));
    assert_eq!(frame(false), (0, 0));
    assert_eq!(frame(true), (1, 0));
    state.delete_element(&page.meta.id).unwrap();
    assert_eq!(frame(false), (0, 1));
}
