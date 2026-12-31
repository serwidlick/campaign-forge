//! The pause, the agreed list and Ask the table over real sockets. The
//! first test is the promise the feature rests on: whoever presses, the
//! table sees, sends, saves and prints the same.
use super::*;
use crate::storage::safety::{List, SafetyEdit, SafetySettings};
use crate::table::server::safety::{self, host_view};
use tauri::Listener;

impl Table {
    /// Sits down from an app with the pause button.
    async fn sit(&self, name: &str) -> JoinResponse {
        self.sit_with(name, true).await
    }

    async fn sit_with(&self, name: &str, safety_v1: bool) -> JoinResponse {
        self.http
            .post(format!("{}/api/join", self.origin))
            .json(&json!({"name": name, "code": self.served.code,
                "liveProtocol": LIVE_PROTOCOL, "safetyV1": safety_v1,
                "playbackRevision": crate::table::PLAYBACK_REVISION}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    /// A seated player's socket, its first safety frame and its epoch.
    async fn player(&self, name: &str) -> (ClientSocket, share::safety::SafetyFrame, u64) {
        let token = self.sit(name).await.token;
        self.socket(&token, true).await
    }

    async fn socket(
        &self,
        token: &str,
        player: bool,
    ) -> (ClientSocket, share::safety::SafetyFrame, u64) {
        let mut socket = connect(&self.origin, &self.http, None, token, player).await;
        let first = receive(&mut socket).await;
        let safety = first.safety.expect("the first frame carries the pause");
        assert!(first.safety_round.is_some());
        (socket, safety, first.epoch.unwrap())
    }

    async fn gm(&self, name: &str) -> (ClientSocket, String, u64) {
        let token = self.sit(name).await.token;
        self.pair(&token, name, true);
        let (socket, _, epoch) = self.socket(&token, false).await;
        (socket, token, epoch)
    }

    fn change(&self, edit: &SafetyEdit) -> SafetySettings {
        let state = self.app.state::<AppState>();
        let campaign = state.current_campaign().unwrap().id;
        state.edit_table_safety(&campaign, edit).unwrap()
    }

    fn pause_id(&self) -> Option<String> {
        self.served.safety.current().0.map(|p| p.id)
    }

    /// Waits until this many people could press.
    async fn can_pause(&self, people: usize) {
        let mut changes = self.served.safety.subscribe();
        tokio::time::timeout(Duration::from_secs(10), async {
            while changes.current().1 != people {
                changes.changed().await;
            }
        })
        .await
        .unwrap_or_else(|_| {
            panic!(
                "expected {people} who could pause, have {}",
                changes.current().1
            )
        });
    }
}

async fn press(socket: &mut ClientSocket, epoch: u64) {
    command(socket, json!({"t": "safetyPause", "epoch": epoch})).await;
}

async fn paused(socket: &mut ClientSocket) -> String {
    let frame = frame_until(socket, |f| {
        f.safety.as_ref().is_some_and(|s| s.pause.is_some())
    })
    .await;
    frame.safety.unwrap().pause.unwrap().id
}

async fn resumed(socket: &mut ClientSocket) {
    frame_until(socket, |f| {
        f.safety.as_ref().is_some_and(|s| s.pause.is_none())
    })
    .await;
}

/// Every raw frame until the socket goes quiet.
async fn raw_frames(socket: &mut ClientSocket) -> Vec<String> {
    let mut frames = Vec::new();
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(700), socket.next()).await
    {
        if let Frame::Text(text) = frame {
            frames.push(text.to_string());
        }
    }
    frames
}

/// Random ids are the one thing allowed to differ between runs.
fn without_ids(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while !rest.is_empty() {
        if rest.get(..36).is_some_and(crate::storage::looks_like_uuid) {
            out.push_str("<id>");
            rest = &rest[36..];
        } else {
            let c = rest.chars().next().unwrap();
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

/// A frame without its number, and the number.
fn numbered(frame: &str) -> (String, u64) {
    let mut frame: Value = serde_json::from_str(frame).unwrap();
    let number = frame.as_object_mut().unwrap().remove("version");
    (frame.to_string(), number.unwrap().as_u64().unwrap())
}

/// The runs happen at different times. That no time changes with a pause is
/// checked within each run.
fn without_times(mut value: Value) -> Value {
    match &mut value {
        Value::Object(fields) => {
            for (name, field) in fields.iter_mut() {
                *field = if ["joinedAt", "lastSeen", "since"].contains(&name.as_str()) {
                    json!("<time>")
                } else {
                    without_times(field.take())
                };
            }
        }
        Value::Array(items) => {
            for item in items {
                *item = without_times(item.take());
            }
        }
        _ => {}
    }
    value
}

/// Every file under `dir`: name, bytes and when it was written.
fn files(dir: &std::path::Path) -> Vec<(String, Vec<u8>, std::time::SystemTime)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(files(&path));
        } else {
            found.push((
                path.display().to_string(),
                std::fs::read(&path).unwrap(),
                path.metadata().unwrap().modified().unwrap(),
            ));
        }
    }
    found.sort();
    found
}

const PRESSER: &str = "CAMPAIGN_FORGE_TEST_PRESSER";
const STATUS: &str = "=== HostStatus";
const TRANSCRIPT: &str = "CAMPAIGN_FORGE_TEST_TRANSCRIPT";

/// One table of three players and a joined GM, in which the player named by
/// [`PRESSER`] pauses. Writes everything anyone could have observed to
/// [`TRANSCRIPT`]. Run in a process of its own by the test below, which
/// reads what the process printed as its log.
#[tokio::test]
#[ignore = "run by nobody_can_tell_which_player_paused"]
async fn one_player_pauses() {
    let (Ok(presser), Ok(transcript)) = (std::env::var(PRESSER), std::env::var(TRANSCRIPT)) else {
        return;
    };
    let presser: usize = presser.parse().unwrap();
    let table = plain_table().await;
    let (_stop, closing) = watch::channel(false);
    tokio::spawn(safety::run(
        table.app.handle().clone(),
        table.served.safety.clone(),
        table.served.safety_rounds.clone(),
        closing,
    ));
    let mut sockets = Vec::new();
    for name in ["Ana", "Bo", "Cy"] {
        sockets.push(table.player(name).await);
    }
    let (gm, _, _) = table.gm("Dana").await;
    sockets.push((gm, sockets[0].1.clone(), 0));
    table.can_pause(3).await;
    // How many frames each device has had, by the last one's own number.
    let mut had = Vec::new();
    for (socket, ..) in &mut sockets {
        let last = raw_frames(socket).await.pop();
        had.push(last.map(|frame| numbered(&frame).1));
    }

    let events = Arc::new(Mutex::new(Vec::new()));
    for name in [
        "table://safety",
        "table://roster",
        "table://chats",
        crate::watcher::FILES_CHANGED_EVENT,
    ] {
        let events = events.clone();
        table.app.listen_any(name, move |event| {
            events
                .lock()
                .unwrap()
                .push(format!("{name} {}", event.payload()));
        });
    }
    // Everything the hosting window can ask for.
    table.host();
    let status = || {
        let mut status = serde_json::to_value(
            table
                .app
                .state::<crate::table::TableState>()
                .host_status()
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        // People who sat down within the same second come in any order.
        status["players"]
            .as_array_mut()
            .unwrap()
            .sort_by_key(|p| p["name"].to_string());
        status
    };
    let folder = files(table._folder.path());
    let before = status();
    // `last_seen` has whole seconds: a touch now would show.
    tokio::time::sleep(Duration::from_millis(1100)).await;

    let epoch = sockets[presser].2;
    press(&mut sockets[presser].0, epoch).await;

    let mut out = Vec::new();
    let mut players = Vec::new();
    for (n, (socket, ..)) in sockets.iter_mut().enumerate() {
        let frames = raw_frames(socket).await;
        assert_eq!(frames.len(), 1, "one frame each: {frames:?}");
        if n < 3 {
            // A player's frames are numbered per device. That count says only
            // that this is their next one.
            let (frame, number) = numbered(&frames[0]);
            if let Some(before) = had[n] {
                assert_eq!(number, before + 1);
            }
            out.push(without_ids(&frame));
            players.push(frame);
        } else {
            out.push(without_ids(&frames[0]));
        }
    }
    assert!(
        players.iter().all(|f| *f == players[0]),
        "every player's frame is the same, id and all"
    );
    let after = status();
    let mut otherwise = after.clone();
    otherwise["safety"] = before["safety"].clone();
    assert_eq!(
        before, otherwise,
        "nothing but the pause changed, last-heard times included"
    );
    assert_eq!(folder, files(table._folder.path()), "nothing was written");
    out.extend(events.lock().unwrap().iter().map(|e| without_ids(e)));
    out.push(STATUS.into());
    out.push(without_ids(&without_times(after).to_string()));
    std::fs::write(transcript, out.join("\n")).unwrap();
    table.close().await;
}

#[test]
fn nobody_can_tell_which_player_paused() {
    let folder = tempfile::tempdir().unwrap();
    let runs: Vec<(String, String)> = (0..3)
        .map(|presser| {
            let transcript = folder.path().join(format!("{presser}.txt"));
            let run = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "table::server::live::tests::safety::one_player_pauses",
                    "--ignored",
                    "--nocapture",
                ])
                .env(PRESSER, presser.to_string())
                .env(TRANSCRIPT, &transcript)
                .output()
                .unwrap();
            let printed = format!(
                "{}{}",
                String::from_utf8_lossy(&run.stdout),
                String::from_utf8_lossy(&run.stderr)
            );
            assert!(run.status.success(), "{printed}");
            // The test runner's own line says how long the run took.
            let log = printed
                .lines()
                .map(|line| line.split("; finished in ").next().unwrap())
                .collect::<Vec<_>>()
                .join("\n");
            (
                std::fs::read_to_string(&transcript).expect("the run took place"),
                log,
            )
        })
        .collect();
    let (seen, log) = &runs[0];
    assert!(seen.contains(r#""pause":{"id":"<id>"}"#), "{seen}");
    assert!(seen.contains("table://safety "), "{seen}");
    // The status lists everyone at the table; nothing before it names anyone.
    let (news, status) = seen.split_once(STATUS).unwrap();
    assert!(status.contains("Ana") && status.contains(r#""canPause":3"#));
    for name in ["Ana", "Bo", "Cy", "guest:"] {
        assert!(!news.contains(name), "{name} in {news}");
    }
    assert!(!log.to_lowercase().contains("pause\""), "{log}");
    for (other_seen, other_log) in &runs[1..] {
        assert_eq!(seen, other_seen);
        assert_eq!(log, other_log);
    }
}

#[tokio::test]
async fn presses_and_resumes_that_cross_settle_on_one_pause() {
    let table = plain_table().await;
    let (mut ana, first, ana_epoch) = table.player("Ana").await;
    assert_eq!(first.pause, None);
    assert!(first.pause_enabled);
    let (mut bo, _, bo_epoch) = table.player("Bo").await;
    let (mut gm, _, gm_epoch) = table.gm("Dana").await;

    // Two at once: one pause.
    press(&mut ana, ana_epoch).await;
    press(&mut bo, bo_epoch).await;
    let id = paused(&mut ana).await;
    assert_eq!(paused(&mut bo).await, id);
    assert_eq!(paused(&mut gm).await, id);
    drain(&mut gm).await;
    press(&mut bo, bo_epoch).await;
    silent(&mut gm).await;

    // A player can't resume; a GM can, naming the pause.
    let resume = |id: &str, epoch: u64| json!({"t": "safetyResume", "epoch": epoch, "id": id});
    command(&mut ana, resume(&id, ana_epoch)).await;
    drain(&mut ana).await;
    assert_eq!(table.pause_id(), Some(id.clone()));
    command(&mut gm, resume(&id, gm_epoch)).await;
    resumed(&mut ana).await;

    // Pressed again as the GM resumes: a new pause, and a second, late
    // click on Resume for the first one leaves it alone.
    press(&mut ana, ana_epoch).await;
    let second = paused(&mut ana).await;
    assert_ne!(second, id);
    command(&mut gm, resume(&id, gm_epoch)).await;
    drain(&mut gm).await;
    assert_eq!(table.pause_id(), Some(second));
    table.close().await;
}

#[tokio::test]
async fn only_a_current_gm_resumes_and_any_seat_pauses() {
    let table = plain_table().await;
    let token = table.sit("Ana").await.token;
    let (mut ana, _, old_epoch) = table.socket(&token, true).await;
    let (mut gm, _, gm_epoch) = table.gm("Dana").await;

    // Paired since its last frame: the old epoch still pauses.
    table.pair(&token, "Mira", false);
    press(&mut ana, old_epoch).await;
    let id = paused(&mut gm).await;

    // A GM's stale epoch doesn't resume, and neither does a revoked GM.
    command(
        &mut gm,
        json!({"t": "safetyResume", "epoch": gm_epoch + 7, "id": id}),
    )
    .await;
    drain(&mut gm).await;
    assert!(table.pause_id().is_some());
    let state = table.app.state::<AppState>();
    let mut registry = players::load(&state);
    for record in &mut registry {
        record.gm = false;
    }
    players::save(&state, &registry).unwrap();
    command(
        &mut gm,
        json!({"t": "safetyResume", "epoch": gm_epoch, "id": id}),
    )
    .await;
    drain(&mut gm).await;
    assert_eq!(table.pause_id(), Some(id));
    table.close().await;
}

#[tokio::test]
async fn a_pause_outlives_whoever_asked_and_meets_whoever_arrives() {
    let table = plain_table().await;
    let token = table.sit("Ana").await.token;
    let (mut ana, _, epoch) = table.socket(&token, true).await;
    press(&mut ana, epoch).await;
    // Gone at once, without reading an answer.
    ana.close(None).await.unwrap();
    let (mut bo, first, bo_epoch) = table.player("Bo").await;
    let id = match first.pause {
        Some(pause) => pause.id,
        None => paused(&mut bo).await,
    };
    table.served.players.lock().unwrap().remove(&token);
    let (_cy, late, _) = table.player("Cy").await;
    assert_eq!(late.pause.unwrap().id, id, "the first frame carries it");

    // Turned off mid-pause: it stays until a GM resumes, and no new one starts.
    table.change(&SafetyEdit::Pause { on: false });
    let off = frame_until(&mut bo, |f| {
        f.safety.as_ref().is_some_and(|s| !s.pause_enabled)
    })
    .await;
    assert_eq!(off.safety.unwrap().pause.unwrap().id, id);
    table.served.safety.resume(&id);
    resumed(&mut bo).await;
    press(&mut bo, bo_epoch).await;
    silent(&mut bo).await;
    assert_eq!(table.pause_id(), None);
    table.close().await;

    // A new table starts unpaused: nothing about the last one was kept.
    let again = plain_table().await;
    let (_bo, fresh, _) = again.player("Bo").await;
    assert_eq!(fresh.pause, None);
    again.close().await;
}

#[tokio::test]
async fn the_count_is_of_different_people_who_have_the_button() {
    let table = plain_table().await;
    let ana = table.sit("Ana").await.token;
    let (_a, ..) = table.socket(&ana, true).await;
    table.can_pause(1).await;
    let (_b, ..) = table.player("Bo").await;
    table.can_pause(2).await;
    let cy = table.sit("Cy").await.token;
    let (mut c, ..) = table.socket(&cy, true).await;
    table.can_pause(3).await;

    // A GM and someone on an older app don't count.
    let (_gm, ..) = table.gm("Dana").await;
    let old = table.sit_with("Eli", false).await.token;
    let _e = connect(&table.origin, &table.http, None, &old, true).await;
    settle(&table, &["Dana", "Eli"], &mut []).await;
    table.can_pause(3).await;

    // Bo's second device makes nobody new: it is paired to the same player.
    let id = table.pair(&ana, "Mira", false);
    let second = table.sit("Tablet").await.token;
    let (_t, ..) = table.socket(&second, true).await;
    table.can_pause(4).await;
    {
        let mut seats = table.served.players.lock().unwrap();
        let device = seats[&ana].device.clone();
        let seat = seats.get_mut(&second).unwrap();
        seat.player_id = Some(id);
        seat.device = device;
        seat.epoch += 1;
    }
    table.served.roster.wake();
    table.can_pause(3).await;

    // Disconnected, though still on the roster.
    c.close(None).await.unwrap();
    table.can_pause(2).await;
    assert!(table.served.roster.current().iter().any(|e| e.name == "Cy"));
    table.close().await;
}

#[tokio::test]
async fn the_agreed_list_goes_to_paired_players_and_those_with_the_code() {
    use ed25519_dalek::{Signer, SigningKey};
    let table = plain_table().await;
    table.change(&SafetyEdit::Add {
        list: List::Lines,
        text: "Harm to children".into(),
    });
    table.served.easy.set(true);
    let join_with = async |key: &SigningKey, name: &str, code: Option<&str>| {
        let nonce = uuid::Uuid::new_v4().to_string();
        table
            .served
            .nonces
            .lock()
            .unwrap()
            .insert(nonce.clone(), Instant::now());
        let Json(joined) = join(
            State(table.served.clone()),
            ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 0))),
            Json(JoinRequest {
                playback_revision: None,
                map_fog_v1: false,
                theories_v1: false,
                safety_v1: true,
                rolls_v1: true,
                live_protocol: Some(LIVE_PROTOCOL.into()),
                name: name.into(),
                code: code.map(Into::into),
                device: Some(DeviceProof {
                    public_key: BASE64_STANDARD.encode(key.verifying_key().to_bytes()),
                    label: String::new(),
                    signature: BASE64_STANDARD.encode(key.sign(nonce.as_bytes()).to_bytes()),
                    nonce,
                    player_app: false,
                }),
                gm_only: false,
                rejoin: false,
                paired: false,
            }),
        )
        .await
        .unwrap_or_else(|ApiError(status, why)| panic!("{status}: {why}"));
        joined.token
    };
    let ava = SigningKey::from_bytes(&[7; 32]);
    let bo = SigningKey::from_bytes(&[8; 32]);

    // One tap, or a wrong code: seated, without the list or a hint of it.
    let guest = join_with(&ava, "Ava", None).await;
    let (mut socket, frame, _) = table.socket(&guest, true).await;
    assert!(!frame.listed && frame.lines.is_empty());
    let wrong = join_with(&bo, "Bo", Some("000000")).await;
    assert!(!table.socket(&wrong, true).await.1.listed);

    // The code on a listed table, and the same device back without it.
    let code = table.served.code.clone();
    for typed in [Some(code.as_str()), None] {
        let trusted = join_with(&bo, "Bo", typed).await;
        assert_eq!(
            table.socket(&trusted, true).await.1.lines,
            ["Harm to children"]
        );
    }

    // Paired mid-socket: the list arrives with the new identity.
    table.pair(&guest, "Mira", false);
    let told = frame_until(&mut socket, |f| f.safety.as_ref().is_some_and(|s| s.listed)).await;
    assert_eq!(told.safety.unwrap().lines, ["Harm to children"]);
    table.close().await;
}

#[tokio::test]
async fn one_player_cannot_fill_a_round_for_the_others() {
    let table = plain_table().await;
    let (mut ana, _, epoch) = table.player("Ana").await;
    let (mut bo, _, bo_epoch) = table.player("Bo").await;
    let rounds = &table.served.safety_rounds;
    rounds.open();
    let round = frame_until(&mut ana, |f| {
        f.safety_round.as_ref().is_some_and(|r| r.open.is_some())
    })
    .await
    .safety_round
    .unwrap()
    .open
    .unwrap();
    let answer = |epoch: u64, text: &str| {
        json!({"t": "safetyAnswer", "epoch": epoch, "round": round,
            "submission": uuid::Uuid::new_v4().to_string(), "entries": [text]})
    };
    let mut refused = 0;
    for _ in 0..12 {
        command(&mut ana, answer(epoch, "Flood")).await;
        let ack = frame_until(&mut ana, |f| f.safety_acks.is_some()).await;
        refused += usize::from(ack.safety_acks.unwrap()[0].error.is_some());
    }
    assert_eq!(refused, 4);
    command(&mut bo, answer(bo_epoch, "Gore")).await;
    let ack = frame_until(&mut bo, |f| f.safety_acks.is_some()).await;
    assert_eq!(ack.safety_acks.unwrap()[0].error, None);
    table.close().await;
}

#[tokio::test]
async fn a_round_tells_the_gm_nothing_until_it_closes() {
    let table = plain_table().await;
    let ana_token = table.sit("Ana").await.token;
    let (mut ana, _, epoch) = table.socket(&ana_token, true).await;
    let (mut bo, ..) = table.player("Bo").await;
    let (mut gm, ..) = table.gm("Dana").await;
    settle(
        &table,
        &["Ana", "Bo", "Dana"],
        &mut [&mut ana, &mut bo, &mut gm],
    )
    .await;

    let rounds = &table.served.safety_rounds;
    rounds.open();
    let opened = |f: &TableChange| f.safety_round.as_ref().is_some_and(|r| r.open.is_some());
    let round = frame_until(&mut ana, opened)
        .await
        .safety_round
        .unwrap()
        .open
        .unwrap();
    frame_until(&mut gm, opened).await;
    drain(&mut bo).await;
    drain(&mut gm).await;
    let before = host_view(&table.served.safety, rounds);

    let submission = uuid::Uuid::new_v4().to_string();
    let answer = |epoch: u64| {
        json!({"t": "safetyAnswer", "epoch": epoch, "round": round,
            "submission": submission, "entries": ["Gore", " Spiders "]})
    };
    command(&mut ana, answer(epoch)).await;
    let ack = frame_until(&mut ana, |f| f.safety_acks.is_some()).await;
    assert_eq!(ack.safety_acks.unwrap()[0].error, None);
    silent(&mut gm).await;
    silent(&mut bo).await;
    assert_eq!(host_view(&table.served.safety, rounds), before);

    // The answer went missing with the socket, so it is sent again.
    ana.close(None).await.unwrap();
    let (mut ana, _, epoch) = table.socket(&ana_token, true).await;
    command(&mut ana, answer(epoch)).await;
    frame_until(&mut ana, |f| f.safety_acks.is_some()).await;
    drain(&mut gm).await;
    drain(&mut bo).await;

    rounds.close(&round);
    let review = frame_until(&mut gm, |f| f.safety_round.is_some())
        .await
        .safety_round
        .unwrap();
    let mut texts: Vec<_> = review.review.iter().map(|e| e.text.as_str()).collect();
    texts.sort_unstable();
    assert_eq!(texts, ["Gore", "Spiders"]);
    // Players hear that it closed, and none of what was written.
    for socket in [&mut ana, &mut bo] {
        let frame = frame_until(socket, |f| {
            f.safety_round.as_ref().is_some_and(|r| r.open.is_none())
        })
        .await;
        assert!(frame.safety_round.unwrap().review.is_empty());
    }
    table.close().await;
}

impl Table {
    /// One command from a joined GM's device, as the app sends it.
    async fn gm_call(&self, token: &str, command: &str, args: Value) -> (StatusCode, Value) {
        let answer = self
            .http
            .post(format!("{}/api/gm/call", self.origin))
            .bearer_auth(token)
            .json(&json!({"command": command, "args": args}))
            .send()
            .await
            .unwrap();
        (answer.status(), answer.json().await.unwrap())
    }
}

#[tokio::test]
async fn a_joined_gm_edits_the_list_until_the_role_is_taken_back() {
    let table = plain_table().await;
    table.host();
    let campaign = table.app.state::<AppState>().current_campaign().unwrap().id;
    let (mut ana, ..) = table.player("Ana").await;
    let (_gm, gm, _) = table.gm("Dana").await;
    let player = table.sit("Bo").await.token;
    let edit = |edit: Value| json!({"campaignId": campaign, "edit": edit});
    let add = edit(json!({"do": "add", "list": "lines", "text": "Spiders"}));

    // An ordinary player is refused all three.
    for (command, args) in [
        ("table_safety", json!({})),
        ("edit_table_safety", add.clone()),
        ("table_safety_round", json!({"action": {"do": "open"}})),
    ] {
        let (status, _) = table.gm_call(&player, command, args).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{command}");
    }

    let (status, saved) = table.gm_call(&gm, "edit_table_safety", add.clone()).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let id = saved["lines"][0]["id"].clone();
    frame_until(&mut ana, |f| {
        f.safety.as_ref().is_some_and(|s| s.lines == ["Spiders"])
    })
    .await;
    let reword = edit(json!({"do": "edit", "id": id, "text": "Giant spiders"}));
    let to_veils = edit(json!({"do": "move", "id": id, "to": "veils"}));
    for args in [reword, to_veils] {
        let (status, why) = table.gm_call(&gm, "edit_table_safety", args).await;
        assert_eq!(status, StatusCode::OK, "{why}");
    }
    let (_, read) = table.gm_call(&gm, "table_safety", json!({})).await;
    assert_eq!(read["lines"], json!([]));
    assert_eq!(read["veils"][0]["text"], "Giant spiders");
    let elsewhere = json!({"campaignId": "another", "edit": {"do": "pause", "on": false}});
    let (status, _) = table.gm_call(&gm, "edit_table_safety", elsewhere).await;
    assert!(status.is_client_error());

    // The role is taken back: refused from the next call on, and the file
    // stays as it was.
    let state = table.app.state::<AppState>();
    let mut registry = players::load(&state);
    for record in &mut registry {
        record.gm = false;
    }
    players::save(&state, &registry).unwrap();
    let before = files(table._folder.path());
    for (command, args) in [
        ("table_safety", json!({})),
        ("edit_table_safety", add),
        ("table_safety_round", json!({"action": {"do": "open"}})),
        ("table_host_status", json!({})),
    ] {
        let (status, _) = table.gm_call(&gm, command, args).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{command}");
    }
    assert_eq!(before, files(table._folder.path()));
    assert_eq!(table.served.safety_rounds.for_gm().open, None);
    table.close().await;
}

#[tokio::test]
async fn a_joined_gm_runs_a_round_and_learns_nothing_before_it_closes() {
    let table = plain_table().await;
    table.host();
    let campaign = table.app.state::<AppState>().current_campaign().unwrap().id;
    let (mut ana, _, ana_epoch) = table.player("Ana").await;
    let (mut bo, _, bo_epoch) = table.player("Bo").await;
    let (mut gm, token, _) = table.gm("Dana").await;
    settle(
        &table,
        &["Ana", "Bo", "Dana"],
        &mut [&mut ana, &mut bo, &mut gm],
    )
    .await;
    // Asking is itself heard from the GM's device: leave its own time out.
    let status = async || {
        let (code, mut status) = table.gm_call(&token, "table_host_status", json!({})).await;
        assert_eq!(code, StatusCode::OK, "{status}");
        let players = status["players"].as_array_mut().unwrap();
        players.sort_by_key(|p| p["name"].to_string());
        for player in players {
            if player["name"] == "Dana" {
                player["lastSeen"] = Value::Null;
            }
        }
        status
    };
    let round = async |action: Value| {
        table
            .gm_call(&token, "table_safety_round", json!({"action": action}))
            .await
    };

    assert_eq!(round(json!({"do": "open"})).await.0, StatusCode::OK);
    let id = frame_until(&mut ana, |f| {
        f.safety_round.as_ref().is_some_and(|r| r.open.is_some())
    })
    .await
    .safety_round
    .unwrap()
    .open
    .unwrap();
    drain(&mut gm).await;
    let before = status().await;
    assert_eq!(before["safety"]["round"], json!(id));

    for (socket, epoch, text) in [(&mut ana, ana_epoch, "Gore"), (&mut bo, bo_epoch, "Rats")] {
        command(
            socket,
            json!({"t": "safetyAnswer", "epoch": epoch, "round": id,
                "submission": uuid::Uuid::new_v4().to_string(), "entries": [text]}),
        )
        .await;
        let ack = frame_until(socket, |f| f.safety_acks.is_some()).await;
        assert_eq!(ack.safety_acks.unwrap()[0].error, None);
    }
    // Neither the socket nor asking outright tells of the two answers, and
    // no entry can be taken before the round closes.
    silent(&mut gm).await;
    assert_eq!(before, status().await);
    let (code, _) = round(json!({"do": "discard", "id": id})).await;
    assert!(code.is_client_error());
    let (_, settings) = table.gm_call(&token, "table_safety", json!({})).await;
    assert!(!settings.to_string().contains("Gore"));

    assert_eq!(
        round(json!({"do": "close", "id": id})).await.0,
        StatusCode::OK
    );
    let review = status().await["safety"]["review"].clone();
    let entry = |text: &str| {
        let entries = review.as_array().unwrap();
        assert_eq!(entries.len(), 2);
        entries.iter().find(|e| e["text"] == text).unwrap()["id"].clone()
    };
    let accept = json!({"do": "accept", "campaignId": campaign, "id": entry("Gore"),
        "list": "veils", "text": "Gore, in detail"});
    let (code, why) = round(accept.clone()).await;
    assert_eq!(code, StatusCode::OK, "{why}");
    // Twice, as when two GMs go through the entries: it is saved once.
    assert!(round(accept).await.0.is_client_error());
    let (code, _) = round(json!({"do": "discard", "id": entry("Rats")})).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(status().await["safety"]["review"], json!([]));
    let (_, settings) = table.gm_call(&token, "table_safety", json!({})).await;
    assert_eq!(settings["veils"].as_array().unwrap().len(), 1);
    assert_eq!(settings["veils"][0]["text"], "Gore, in detail");
    assert_eq!(settings["lines"], json!([]));
    table.close().await;
}
