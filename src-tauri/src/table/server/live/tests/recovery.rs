//! A host that goes down without a word and is started again: who comes
//! back by themselves, as whom, and who does not.
use super::*;
use crate::identity::{DeviceKey, HostKey};
use crate::table::TableState;
use crate::table::client::{NoSeat, Seat, Session, take_seat};
use crate::table::recognized_as;
use crate::table::recovery::{FILE_NAME, SavedTable, Start, decline, fresh, read};

/// Stands between the players and the host at one fixed address. Dropping it
/// cuts every connection without a close frame, as a crash does, and the
/// next host is reached at the same address.
struct Line {
    task: tokio::task::JoinHandle<()>,
    port: u16,
}

impl Line {
    async fn to(table: &Table, port: u16) -> Self {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let host = table.origin.strip_prefix("http://").unwrap().to_owned();
        let task = tokio::spawn(async move {
            let mut lines = tokio::task::JoinSet::new();
            loop {
                let (mut player, _) = listener.accept().await.unwrap();
                let host = host.clone();
                lines.spawn(async move {
                    let mut host = tokio::net::TcpStream::connect(host).await.unwrap();
                    let _ = tokio::io::copy_bidirectional(&mut player, &mut host).await;
                });
            }
        });
        Self { task, port }
    }

    async fn cut(self) -> u16 {
        self.task.abort();
        let _ = self.task.await;
        self.port
    }

    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }
}

/// How the first table went, before the GM hosts again.
#[derive(Clone, Copy, PartialEq)]
enum Gone {
    Crashed,
    /// Crashed, and then **Don't resume**.
    Declined,
    /// **Stop hosting**, or quitting.
    Stopped,
}

struct Night {
    table: Table,
    line: Line,
    key: HostKey,
    file: std::path::PathBuf,
    _data: tempfile::TempDir,
}

fn recovery_for(
    app: &tauri::App<tauri::test::MockRuntime>,
    file: &std::path::Path,
    key: &HostKey,
    code: &str,
    players: &Players,
    start: Start,
) -> Arc<Recovery> {
    let campaign = app.state::<AppState>().current_campaign().unwrap().id;
    let table = HostIdentity::new(key.clone()).table(&campaign);
    Arc::new(Recovery::new(
        Some(file.to_owned()),
        campaign,
        table,
        code.into(),
        80,
        players.clone(),
        start,
    ))
}

impl Night {
    async fn begin() -> Self {
        let made = plain_table().await;
        made.task.abort();
        let data = tempfile::tempdir().unwrap();
        let file = data.path().join(FILE_NAME);
        let key = HostKey::temporary();
        let players = Players::default();
        let recovery = recovery_for(&made.app, &file, &key, "123456", &players, Start::default());
        let table = serve(
            made.app,
            made._folder,
            "123456",
            key.clone(),
            players,
            recovery,
        )
        .await;
        table.host();
        let line = Line::to(&table, 0).await;
        Self {
            table,
            line,
            key,
            file,
            _data: data,
        }
    }

    /// The host goes down, `meanwhile` happens to the campaign, and the GM
    /// resumes the table or starts a fresh one.
    async fn restart(self, resume: bool, meanwhile: impl FnOnce(&AppState)) -> Self {
        self.restart_after(Gone::Crashed, resume, meanwhile).await
    }

    async fn restart_after(
        self,
        gone: Gone,
        resume: bool,
        meanwhile: impl FnOnce(&AppState),
    ) -> Self {
        let Night {
            table,
            line,
            key,
            file,
            _data,
        } = self;
        table.served.recovery.save();
        let first = table.served.recovery.clone();
        let port = line.cut().await;
        table.task.abort();
        let Table { app, _folder, .. } = table;
        // Nothing of the first run is told that it ended.
        std::mem::forget(app.state::<TableState>().host.lock().unwrap().take());
        meanwhile(&app.state::<AppState>());
        let saved = saved(&app, &file).expect("a table to resume");
        let now = chrono::Utc::now();
        match gone {
            Gone::Crashed => {}
            Gone::Declined => decline(&file, &saved.campaign, now).unwrap(),
            Gone::Stopped => first.end(),
        }
        assert_eq!(
            read(&file, &saved.campaign, now).is_some(),
            gone == Gone::Crashed
        );
        let start = if resume {
            Start {
                listed: saved.listed,
                guests: saved.guests,
                removed: saved.removed,
            }
        } else {
            fresh(Some(&file), &saved.campaign, saved.listed, now)
        };
        let code = if resume { &saved.code } else { "654321" };
        let players = Players::default();
        let recovery = recovery_for(&app, &file, &key, code, &players, start);
        let table = serve(app, _folder, code, key.clone(), players, recovery).await;
        table.host();
        table.served.recovery.begin();
        let line = Line::to(&table, port).await;
        Self {
            table,
            line,
            key,
            file,
            _data,
        }
    }

    async fn sit(&self, key: &DeviceKey, name: &str) -> Session {
        let key = key.clone();
        Session::join_with(
            move || Ok(key),
            &self.line.address(),
            name,
            Some(&self.table.served.code),
            Vec::new(),
        )
        .await
        .unwrap()
    }

    /// Pairs a seated device from the host panel, as a GM when asked.
    fn pair(&self, key: &DeviceKey, gm: bool) -> String {
        self.pair_as(key, None);
        let campaign = self.table.app.state::<AppState>();
        if gm {
            set_gm(&campaign, &key.fingerprint(), true);
        }
        players::find_by_device(&players::load(&campaign), &key.fingerprint())
            .unwrap()
            .id
            .clone()
    }

    /// Pairs a seated device with a player on the list, or as a new one.
    fn pair_as(&self, key: &DeviceKey, player: Option<&str>) {
        let seat = {
            let seats = self.table.served.players.lock().unwrap();
            seats
                .values()
                .find(|p| {
                    p.device
                        .as_ref()
                        .is_some_and(|d| d.fingerprint == key.fingerprint())
                })
                .unwrap()
                .connection_id
                .clone()
        };
        let state = self.table.app.state::<TableState>();
        state
            .bind_device(self.table.app.handle(), &seat, player, None)
            .unwrap();
    }

    fn person(&self, key: &DeviceKey) -> String {
        let seats = self.table.served.players.lock().unwrap();
        seats
            .values()
            .find(|p| {
                p.device
                    .as_ref()
                    .is_some_and(|d| d.fingerprint == key.fingerprint())
            })
            .unwrap()
            .person_key()
    }

    /// Asks for a seat back without the client's own checks.
    async fn ask(&self, key: &DeviceKey, name: &str) -> Result<JoinResponse, NoSeat> {
        let seat = Seat::Back { paired: false };
        take_seat(&self.table.http, &self.table.origin, key, name, None, seat).await
    }

    /// Asks for a seat as the phone app does: a new one, or after a restart
    /// the one it had when it was paired.
    async fn ask_as_app(&self, key: &DeviceKey, back: bool) -> reqwest::Response {
        let base = &self.table.origin;
        let http = &self.table.http;
        let challenge = http.get(format!("{base}/api/challenge")).send().await;
        let challenge: Value = challenge.unwrap().json().await.unwrap();
        let nonce = challenge["nonce"].as_str().unwrap();
        http.post(format!("{base}/api/join"))
            .json(&json!({
                "name": "Robin", "liveProtocol": LIVE_PROTOCOL, "rejoin": back, "paired": back,
                "code": if back { None } else { Some(&self.table.served.code) },
                "device": {
                    "label": "phone", "nonce": nonce, "playerApp": true,
                    "publicKey": key.public_key_b64(),
                    "signature": key.sign_b64(nonce.as_bytes()),
                }
            }))
            .send()
            .await
            .unwrap()
    }

    async fn close(self) {
        self.line.cut().await;
        self.table.close().await;
    }
}

fn saved(app: &tauri::App<tauri::test::MockRuntime>, file: &std::path::Path) -> Option<SavedTable> {
    let campaign = app.state::<AppState>().current_campaign().unwrap().id;
    read(file, &campaign, chrono::Utc::now())
}

fn set_gm(state: &AppState, fingerprint: &str, gm: bool) {
    let mut registry = players::load(state);
    for player in &mut registry {
        if player.devices.iter().any(|d| d.fingerprint == fingerprint) {
            player.gm = gm;
        }
    }
    players::save(state, &registry).unwrap();
}

/// The live socket fails until the restarted host says it knows no such seat.
async fn until_unknown(session: &Session) {
    for _ in 0..5 {
        match session.next_event().await {
            Err(why) if why == "TABLE_UNAUTHORIZED" => return,
            _ => {}
        }
    }
    panic!("the restarted host still knows the old seat");
}

/// Asks for the seat back as the app does, trying again when nobody answers.
/// The first try may go out on a kept connection that the crash has cut.
async fn come_back(session: &Session, key: &DeviceKey) -> Result<Session, NoSeat> {
    come_back_as(session, key, false).await
}

async fn come_back_as(session: &Session, key: &DeviceKey, paired: bool) -> Result<Session, NoSeat> {
    for _ in 0..5 {
        match session.rejoin_with(key, paired).await {
            Err(NoSeat::Unreachable(_)) => {}
            answer => return answer,
        }
    }
    session.rejoin_with(key, paired).await
}

fn refused<T>(result: Result<T, NoSeat>) -> String {
    match result {
        Err(NoSeat::Refused(why)) => why,
        Err(NoSeat::Unreachable(why)) => panic!("unreachable: {why}"),
        Ok(_) => panic!("seated"),
    }
}

#[tokio::test]
async fn everyone_comes_back_as_they_were_after_a_crash() {
    let (mira, tam, gm) = (
        DeviceKey::temporary(),
        DeviceKey::temporary(),
        DeviceKey::temporary(),
    );
    let night = Night::begin().await;
    let sessions = [
        night.sit(&mira, "Mira").await,
        night.sit(&tam, "Tam").await,
        night.sit(&gm, "Robin").await,
    ];
    let mira_id = night.pair(&mira, false);
    night.pair(&gm, true);
    for session in &sessions {
        assert!(session.next_event().await.unwrap().delta.is_some() || !session.gm);
    }
    // Only the guest is in the file: the campaign lists the paired devices.
    night.table.served.recovery.save();
    let kept = saved(&night.table.app, &night.file).unwrap();
    assert_eq!(kept.guests.len(), 1);
    assert_eq!(kept.guests[0].name, "Tam");
    assert!(kept.guests[0].entered_code);

    let night = night.restart(true, |_| {}).await;
    let mut back = Vec::new();
    for (session, key) in sessions.iter().zip([&mira, &tam, &gm]) {
        until_unknown(session).await;
        let now = session.host_info().await.unwrap();
        assert_ne!(now.run, session.info.run);
        assert_eq!(now.table, session.info.table);
        let again = come_back(session, key).await.unwrap();
        // Everything still works, starting with a whole snapshot.
        let first = again.next_event().await.unwrap();
        assert_eq!(first.gm, again.gm);
        assert!(again.gm || first.delta.unwrap().reset);
        back.push(again);
    }
    let who: Vec<_> = back
        .iter()
        .map(|s| (s.player_name.as_str(), s.player_id.is_some(), s.gm))
        .collect();
    assert_eq!(
        who,
        [
            ("Mira", true, false),
            ("Tam", false, false),
            ("Robin", true, true)
        ]
    );
    assert_eq!(back[0].player_id.as_ref(), Some(&mira_id));
    // Tam still gets the agreed safety list.
    assert!(
        night
            .table
            .served
            .players
            .lock()
            .unwrap()
            .values()
            .any(|p| p.name == "Tam" && p.entered_code)
    );
    // They can all still be asked for a roll.
    assert!(
        night
            .table
            .served
            .players
            .lock()
            .unwrap()
            .values()
            .all(|p| p.rolls_v1)
    );
    // The saved entry was good for one return.
    assert!(refused(night.ask(&tam, "Tam").await).contains("enter the join code"));
    night.close().await;
}

#[tokio::test]
async fn the_gm_is_told_when_a_table_will_not_be_recognized() {
    let tam = DeviceKey::temporary();
    let night = Night::begin().await;
    let session = night.sit(&tam, "Tam").await;
    night.table.served.recovery.save();
    let gone = saved(&night.table.app, &night.file).unwrap();
    // What the resume card says matches what the player's app goes by.
    assert_eq!(session.info.table.as_ref(), Some(&gone.table));
    assert!(recognized_as(&gone, Ok(night.key.clone())));
    assert!(!recognized_as(&gone, Ok(HostKey::temporary())));
    assert!(!recognized_as(&gone, Err("no key store".into())));
    night.close().await;
}

#[tokio::test]
async fn a_gm_whose_role_was_taken_back_meanwhile_returns_as_a_player() {
    let gm = DeviceKey::temporary();
    let night = Night::begin().await;
    night.sit(&gm, "Robin").await;
    night.pair(&gm, true);
    let session = night.sit(&gm, "Robin").await;
    assert!(session.gm);
    let night = night
        .restart(true, |state| set_gm(state, &gm.fingerprint(), false))
        .await;
    let back = come_back(&session, &gm).await.unwrap();
    assert!(!back.gm && back.player_id.is_some());
    assert!(!back.next_event().await.unwrap().gm);
    night.close().await;
}

#[tokio::test]
async fn a_gms_phone_app_returns_as_a_player_and_their_computer_as_the_gm() {
    let (phone, computer) = (DeviceKey::temporary(), DeviceKey::temporary());
    let night = Night::begin().await;
    night.ask_as_app(&phone, false).await;
    let robin = night.pair(&phone, false);
    night.sit(&computer, "Robin's computer").await;
    night.pair_as(&computer, Some(&robin));
    set_gm(
        &night.table.app.state::<AppState>(),
        &computer.fingerprint(),
        true,
    );
    let session = night.sit(&computer, "Robin").await;
    assert!(session.gm);

    let night = night.restart(true, |_| {}).await;
    assert!(come_back_as(&session, &computer, true).await.unwrap().gm);
    let answer = night.ask_as_app(&phone, true).await;
    let seat: JoinResponse = answer.error_for_status().unwrap().json().await.unwrap();
    assert_eq!(seat.player_id.as_ref(), Some(&robin));
    assert!(seat.recognized && !seat.gm);
    assert!(authorize(&night.table.served, &seat.token, true).is_ok_and(|who| !who.gm));

    // Without its pairing it is turned away, though Robin is still a GM.
    let night = night
        .restart(true, |state| {
            let mut registry = players::load(state);
            registry[0]
                .devices
                .retain(|d| d.fingerprint != phone.fingerprint());
            players::save(state, &registry).unwrap();
        })
        .await;
    let answer = night.ask_as_app(&phone, true).await;
    assert_eq!(answer.status(), StatusCode::FORBIDDEN);
    assert!(answer.text().await.unwrap().contains(UNPAIRED));
    night.close().await;
}

#[tokio::test]
async fn a_fresh_table_takes_back_paired_devices_and_not_guests() {
    let (mira, tam) = (DeviceKey::temporary(), DeviceKey::temporary());
    let night = Night::begin().await;
    let first = night.sit(&mira, "Mira").await;
    let second = night.sit(&tam, "Tam").await;
    night.pair(&mira, false);
    let night = night.restart(false, |_| {}).await;
    assert!(come_back(&first, &mira).await.unwrap().recognized);
    assert!(refused(come_back(&second, &tam).await).contains("enter the join code"));
    night.close().await;
}

#[tokio::test]
async fn a_removed_device_is_not_let_back_before_or_after_a_restart() {
    let (mira, tam) = (DeviceKey::temporary(), DeviceKey::temporary());
    let night = Night::begin().await;
    night.sit(&mira, "Mira").await;
    let guest = night.sit(&tam, "Tam").await;
    night.pair(&mira, false);
    let state = night.table.app.state::<TableState>();
    for key in [&mira, &tam] {
        state.remove_person(&night.person(key)).unwrap();
        // On disk before the GM hears that it is done.
        let kept = saved(&night.table.app, &night.file).unwrap();
        assert!(kept.removed.contains(&key.fingerprint()));
    }
    drop(state);
    assert_eq!(refused(night.ask(&mira, "Mira").await), SENT_AWAY);
    assert_eq!(refused(night.ask(&tam, "Tam").await), SENT_AWAY);
    // The host has not been restarted, so the app does not even ask.
    assert_eq!(guest.host_info().await.unwrap().run, guest.info.run);

    for (gone, resume) in [
        (Gone::Crashed, true),
        (Gone::Crashed, false),
        (Gone::Declined, false),
        (Gone::Stopped, false),
    ] {
        let night = Night::begin().await;
        let session = night.sit(&mira, "Mira").await;
        night.pair(&mira, false);
        let person = night.person(&mira);
        night
            .table
            .app
            .state::<TableState>()
            .remove_person(&person)
            .unwrap();
        let night = night.restart_after(gone, resume, |_| {}).await;
        assert_eq!(refused(come_back(&session, &mira).await), SENT_AWAY);
        // By hand, under the usual rules, a paired device still gets in, and
        // then it counts as back.
        night.sit(&mira, "Mira").await;
        assert!(night.ask(&mira, "Mira").await.is_ok());
        night.close().await;
    }
    night.close().await;
}

/// Forgets every device of the players, or removes the players: what the
/// panel's **forget** and **Unpair**, and its **Remove**, save.
fn unpair(state: &AppState, remove: bool) {
    let mut registry = players::load(state);
    if remove {
        registry.clear();
    }
    for player in &mut registry {
        player.devices.clear();
    }
    players::save(state, &registry).unwrap();
}

#[tokio::test]
async fn a_device_whose_pairing_is_gone_is_joined_by_hand_and_paired_again() {
    let mira = DeviceKey::temporary();
    for remove in [false, true] {
        for broadcast in [false, true] {
            // Before the crash or after it, resumed or hosted afresh.
            for (before, resume) in [(true, true), (false, true), (false, false)] {
                let case = format!("{remove} {broadcast} {before} {resume}");
                let night = Night::begin().await;
                let session = night.sit(&mira, "Mira").await;
                let id = night.pair(&mira, false);
                if before {
                    unpair(&night.table.app.state::<AppState>(), remove);
                }
                let night = night
                    .restart(resume, |state| {
                        if !before {
                            unpair(state, remove)
                        }
                    })
                    .await;
                night.table.served.easy.set(broadcast);
                let answer = come_back_as(&session, &mira, true).await;
                assert_eq!(refused(answer), UNPAIRED, "{case}");
                assert!(night.table.served.players.lock().unwrap().is_empty());

                // By hand. A player who is still on the list keeps the name
                // to themselves until the GM pairs the device with them.
                let name = if remove { "Mira" } else { "Nell" };
                let session = night.sit(&mira, name).await;
                assert_eq!(session.player_id, None, "{case}");
                if !remove {
                    night.pair_as(&mira, Some(&id));
                } else {
                    night.pair(&mira, false);
                }
                let night = night.restart(true, |_| {}).await;
                let back = come_back_as(&session, &mira, true).await.unwrap();
                assert_eq!(back.player_name, "Mira", "{case}");
                assert_eq!(back.player_id.as_ref() == Some(&id), !remove, "{case}");
                night.close().await;
            }
        }
    }
}

#[tokio::test]
async fn an_older_app_whose_pairing_is_gone_meets_the_usual_rules() {
    let mira = DeviceKey::temporary();
    for (remove, broadcast, answer) in [
        (false, false, Some("enter the join code")),
        (true, false, Some("enter the join code")),
        (false, true, Some("a paired player's name")),
        (true, true, None),
    ] {
        let night = Night::begin().await;
        let session = night.sit(&mira, "Mira").await;
        night.pair(&mira, false);
        let night = night.restart(true, |state| unpair(state, remove)).await;
        night.table.served.easy.set(broadcast);
        let back = come_back(&session, &mira).await;
        match answer {
            Some(why) => assert!(refused(back).contains(why)),
            None => assert_eq!(back.unwrap().player_id, None),
        }
        night.close().await;
    }
}

#[tokio::test]
async fn a_guests_place_needs_the_guests_own_key() {
    let (tam, other) = (DeviceKey::temporary(), DeviceKey::temporary());
    let night = Night::begin().await;
    night.sit(&tam, "Tam").await;
    let night = night.restart(true, |_| {}).await;
    // Under their name with another key.
    refused(night.ask(&other, "Tam").await);
    // With their public key, so their fingerprint, but another signature.
    let nonce: Challenge = night
        .table
        .http
        .get(format!("{}/api/challenge", night.table.origin))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let forged = night
        .table
        .http
        .post(format!("{}/api/join", night.table.origin))
        .json(&json!({
            "name": "Tam", "rejoin": true, "liveProtocol": LIVE_PROTOCOL,
            "device": {
                "publicKey": tam.public_key_b64(),
                "nonce": nonce.nonce,
                "signature": other.sign_b64(nonce.nonce.as_bytes()),
            },
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status(), StatusCode::BAD_REQUEST);
    // None of that used Tam's entry up.
    assert_eq!(night.ask(&tam, "someone").await.unwrap().name, "Tam");
    night.close().await;
}

#[tokio::test]
async fn a_name_taken_meanwhile_is_refused_without_spending_the_entry() {
    let (tam, other) = (DeviceKey::temporary(), DeviceKey::temporary());
    let night = Night::begin().await;
    night.sit(&tam, "Tam").await;
    let night = night.restart(true, |_| {}).await;
    night.sit(&other, "Tam").await;
    assert!(refused(night.ask(&tam, "Tam").await).contains("already at the table"));
    let person = night.person(&other);
    night
        .table
        .app
        .state::<TableState>()
        .remove_person(&person)
        .unwrap();
    night.table.served.roster.advance(TEST_GRACE);
    assert!(night.ask(&tam, "Tam").await.is_ok());
    night.close().await;
}

#[tokio::test]
async fn stopping_and_quitting_leave_nothing_to_resume() {
    for quit in [false, true] {
        let night = Night::begin().await;
        night.sit(&DeviceKey::temporary(), "Tam").await;
        night.table.served.recovery.save();
        assert!(night.file.exists());
        let state = night.table.app.state::<TableState>();
        if quit {
            state.shutdown();
        } else {
            *state.host.lock().unwrap() = None;
        }
        drop(state);
        assert!(!night.file.exists());
        night.table.served.recovery.save();
        assert!(!night.file.exists());
        night.close().await;
    }
}

#[tokio::test]
async fn a_resumed_table_lets_the_computer_sleep_once_it_ends() {
    let system = crate::awake::fake::System::default();
    for quit in [false, true] {
        let night = Night::begin().await.restart(true, |_| {}).await;
        let state = night.table.app.state::<TableState>();
        let mut host = state.host.lock().unwrap().take().unwrap();
        host.awake = system.keep_awake(true);
        let status = state.open(host).unwrap();
        assert_eq!(status.awake.state, crate::awake::AwakeState::On);
        assert!(status.resumable);
        assert_eq!(system.held(), 1);
        if quit {
            state.shutdown();
        } else {
            crate::table::table_stop_hosting(night.table.app.state()).unwrap();
        }
        assert_eq!(system.held(), 0);
        assert!(!night.file.exists());
        drop(state);
        night.close().await;
    }
}

#[tokio::test]
async fn a_player_who_returns_is_told_that_their_game_is_gone() {
    let mira = DeviceKey::temporary();
    for game in ["battleships", "pairs", "liars"] {
        let night = Night::begin().await;
        let session = night.sit(&mira, "Mira").await;
        let person = night.person(&mira);
        let playing = async {
            session.next_event().await.unwrap();
            let games = &night.table.served.games;
            while games
                .create(&person, game, std::time::Instant::now(), 0)
                .is_err()
            {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            loop {
                let seen = session.next_event().await.unwrap().games;
                if seen.is_some_and(|games| games.rooms.len() == 1) {
                    break;
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), playing)
            .await
            .expect("a game under way");
        let night = night.restart(true, |_| {}).await;
        let back = come_back(&session, &mira).await.unwrap();
        // An empty list, not silence: that would leave the old board up.
        let first = back.next_event().await.unwrap();
        let picture = first.games.expect("the games, from the first frame");
        assert!(picture.rooms.is_empty());
        assert!(picture.rules.enabled);
        night.close().await;
    }
}

#[tokio::test]
async fn a_resumed_table_follows_the_network_until_it_is_stopped() {
    use crate::table::discovery::LanAddress;
    use crate::table::network::{Pace, follow};
    let mira = DeviceKey::temporary();
    let night = Night::begin().await;
    let session = night.sit(&mira, "Mira").await;
    let night = night.restart(true, |_| {}).await;
    // Nothing about the old address is kept, so none can be announced.
    let file = std::fs::read_to_string(&night.file).unwrap();
    assert!(!file.to_lowercase().contains("address"));
    let pace = Pace {
        settled: std::time::Duration::from_millis(5),
        confirm: std::time::Duration::from_millis(5),
    };
    let elsewhere = LanAddress {
        ip: std::net::Ipv4Addr::new(172, 20, 10, 2),
        is_virtual: false,
    };
    let watcher = tokio::spawn(follow(
        night.table.app.handle().clone(),
        night.table.stop.subscribe(),
        pace,
        move || Some(vec![elsewhere]),
    ));
    let state = night.table.app.state::<TableState>();
    let moved = async {
        loop {
            let status = state.host_status().unwrap().unwrap();
            if !status.addresses.is_empty() {
                return status;
            }
            tokio::time::sleep(pace.settled).await;
        }
    };
    let limit = std::time::Duration::from_secs(10);
    let status = tokio::time::timeout(limit, moved).await.unwrap();
    assert!(status.addresses[0].starts_with("172.20.10.2:"));
    assert_eq!(status.code, "123456");
    // The move leaves the seats alone: Mira still comes back.
    assert!(come_back(&session, &mira).await.is_ok());
    assert!(status.resumable && night.file.exists());

    *state.host.lock().unwrap() = None;
    tokio::time::timeout(limit, watcher).await.unwrap().unwrap();
    assert!(!night.file.exists());
    drop(state);
    night.close().await;
}

#[tokio::test]
async fn an_impostor_with_the_right_table_id_is_only_asked_for_its_proof() {
    let tam = DeviceKey::temporary();
    let night = Night::begin().await;
    let session = night.sit(&tam, "Tam").await;
    let campaign = night
        .table
        .app
        .state::<AppState>()
        .current_campaign()
        .unwrap()
        .id;
    let table_id = session.info.table.clone().unwrap();
    let port = night.line.cut().await;

    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let asked = seen.clone();
    let impostor = Arc::new(HostIdentity::new(HostKey::temporary()));
    let answers = move |request: Request| {
        let path = request.uri().path().to_owned();
        assert!(request.headers().get(header::AUTHORIZATION).is_none());
        asked.lock().unwrap().push(path);
        let nonce = request
            .uri()
            .query()
            .and_then(|q| proof::parse_nonce(q.strip_prefix("nonce=")?))
            .unwrap();
        let mut answer = impostor.prove(&campaign, &nonce);
        answer.table = table_id.clone();
        async move { Json(answer) }
    };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .unwrap();
    let router = Router::new().fallback(answers);
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    refused(come_back(&session, &tam).await);
    assert_eq!(*seen.lock().unwrap(), ["/api/host-proof"]);
    task.abort();
    night.table.close().await;
}
