//! Roll requests over real sockets: who hears of what, and whose answers
//! count.
use super::*;
use crate::table::server::rolls::{RollAction, may_answer, reconcile};
use crate::table::{SaveElementInput, TableState};
use share::rolls::{MyRoll, Request, RollsFrame};

impl Table {
    async fn sit_to_roll(&self, name: &str, rolls_v1: bool) -> String {
        let joined: JoinResponse = self
            .http
            .post(format!("{}/api/join", self.origin))
            .json(&json!({"name": name, "code": self.served.code,
                "liveProtocol": LIVE_PROTOCOL, "rollsV1": rolls_v1,
                "playbackRevision": crate::table::PLAYBACK_REVISION}))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        joined.token
    }

    /// A player's socket, once everyone can see them, and their epoch.
    async fn roller(&self, name: &str) -> (ClientSocket, String, u64) {
        let token = self.sit_to_roll(name, true).await;
        let (socket, first) = self.watch(&token, true, |r| here(r, name)).await;
        assert_eq!(first.rolls, Some(RollsFrame::default()));
        (socket, token, first.epoch.unwrap())
    }

    fn character(&self, name: &str, owner: &str) -> Element {
        let extra = json!({"shared": true, "sheet": {"owner": owner,
            "abilities": {"dex": 16}}});
        self.app
            .state::<AppState>()
            .create_element(
                "character",
                name,
                Some(serde_json::from_value(extra).unwrap()),
            )
            .unwrap()
    }

    /// Saves the page under `name`, with its fields as `edit` leaves them.
    fn rewrite(&self, page: &Element, name: &str, edit: impl FnOnce(&mut crate::storage::Extra)) {
        let state = self.app.state::<AppState>();
        let now = state.read_element(&page.meta.id).unwrap();
        let mut extra = now.meta.extra.clone();
        edit(&mut extra);
        state
            .save_element(SaveElementInput {
                id: page.meta.id.clone(),
                name: name.into(),
                tags: Vec::new(),
                body: now.body,
                extra: Some(extra),
                base_version: None,
            })
            .unwrap();
    }

    fn roll(&self, action: Value) -> Result<(), String> {
        let action: RollAction = serde_json::from_value(action).unwrap();
        self.app
            .state::<TableState>()
            .roll(&self.app.state::<AppState>(), action)
    }

    fn requests(&self) -> Vec<Request> {
        self.served.rolls.requests()
    }
}

async fn asked(socket: &mut ClientSocket) -> MyRoll {
    let frame = frame_until(socket, |f| {
        f.rolls.as_ref().is_some_and(|r| !r.mine.is_empty())
    })
    .await;
    frame.rolls.unwrap().mine.remove(0)
}

fn answer(epoch: u64, roll: &MyRoll, submission: &str, reply: Value) -> Value {
    json!({"t": "rollAnswer", "epoch": epoch, "request": roll.request,
        "target": roll.target, "submission": submission, "reply": reply})
}

/// The host's reply to one answer, and the frame it came in.
async fn told(socket: &mut ClientSocket) -> (Option<String>, TableChange) {
    let frame = frame_until(socket, |f| f.roll_acks.is_some()).await;
    let ack = frame.roll_acks.clone().unwrap().remove(0);
    (ack.error, frame)
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[tokio::test]
async fn initiative_is_asked_answered_and_used() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    table.character("Borin", "Bo");
    let (mut ana, token, epoch) = table.roller("Ana").await;
    let (mut bo, _, bo_epoch) = table.roller("Bo").await;
    drain(&mut ana).await;
    drain(&mut bo).await;

    let people = table
        .app
        .state::<TableState>()
        .roll_people(&table.app.state::<AppState>())
        .unwrap();
    let names: Vec<_> = people.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Ayla", "Borin"]);

    table
        .roll(json!({"do": "ask", "encounter": "secret-ambush",
            "who": [{"character": ayla.meta.id, "row": "row-7", "had": null}]}))
        .unwrap();
    let roll = asked(&mut ana).await;
    assert!(roll.initiative);
    assert_eq!((roll.name.as_deref(), roll.modifier), (Some("Ayla"), 3));
    let wire = serde_json::to_string(&roll).unwrap();
    assert!(!wire.contains("ambush") && !wire.contains("row-7"));
    silent(&mut bo).await;

    // Someone else's request, and an identity from before.
    let typed = |total: i32| json!({"how": "typed", "total": total});
    command(&mut bo, answer(bo_epoch, &roll, &id(), typed(20))).await;
    assert!(told(&mut bo).await.0.is_some());
    command(&mut ana, answer(epoch + 1, &roll, &id(), typed(20))).await;
    assert!(told(&mut ana).await.0.is_some());
    assert_eq!(table.requests()[0].targets[0].result, None);

    // The reply is lost with the connection: sent again, it counts once.
    let submission = id();
    let sent = answer(
        epoch,
        &roll,
        &submission,
        json!({"how": "roll", "modifier": 3, "mode": "advantage"}),
    );
    command(&mut ana, sent.clone()).await;
    let mut revision = table.served.rolls.subscribe();
    if table.requests()[0].targets[0].result.is_none() {
        tokio::time::timeout(Duration::from_secs(5), revision.changed())
            .await
            .unwrap()
            .unwrap();
    }
    drop(ana);
    let result = table.requests()[0].targets[0].result.clone().unwrap();
    assert_eq!(result.rolls.len(), 2);
    let mut ana = connect(&table.origin, &table.http, None, &token, true).await;
    assert!(asked(&mut ana).await.answered);
    // Only the roster told Bo that Ana was gone for a moment.
    drain(&mut bo).await;
    command(&mut ana, sent).await;
    assert_eq!(told(&mut ana).await.0, None);
    let held = &table.requests()[0].targets[0];
    assert_eq!(held.result.as_ref(), Some(&result));
    silent(&mut bo).await;

    table
        .roll(json!({"do": "use", "request": roll.request,
            "rolls": [{"target": roll.target, "total": result.total}]}))
        .unwrap();
    let gone = frame_until(&mut ana, |f| f.rolls.is_some()).await;
    assert_eq!(gone.rolls, Some(RollsFrame::default()));
    command(&mut ana, answer(epoch, &roll, &id(), typed(20))).await;
    assert!(told(&mut ana).await.0.is_some(), "the request is closed");
    table.close().await;
}

#[tokio::test]
async fn results_reach_only_whom_the_gm_chose() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut ana, _, epoch) = table.roller("Ana").await;
    let (mut bo, ..) = table.roller("Bo").await;
    let gm = table.sit_to_roll("Dana", true).await;
    table.pair(&gm, "Dana", true);
    let (mut dana, first) = table.watch(&gm, false, |r| here(r, "Dana")).await;
    assert_eq!(first.rolls.unwrap().gm, Some(Vec::new()));
    drain(&mut ana).await;
    drain(&mut bo).await;

    for sees in ["player", "hidden", "everyone"] {
        table
            .roll(json!({"do": "ask", "label": "Perception", "sees": sees,
                "needed": 4321, "who": [{"character": ayla.meta.id}]}))
            .unwrap();
        let roll = asked(&mut ana).await;
        let reply = json!({"how": "roll", "modifier": 700, "mode": "normal"});
        command(&mut ana, answer(epoch, &roll, &id(), reply)).await;
        let (error, frame) = told(&mut ana).await;
        assert_eq!(error, None);
        let own = frame.rolls.clone().unwrap().mine.remove(0);
        assert!(own.answered);
        assert_eq!(own.result.is_some(), sees != "hidden");
        let wire = serde_json::to_string(&frame).unwrap();
        assert!(!wire.contains("4321"), "{wire}");

        let heard = frame_until(&mut dana, |f| {
            f.rolls
                .as_ref()
                .and_then(|r| r.gm.as_ref())
                .is_some_and(|all| all.iter().any(|r| r.targets[0].result.is_some()))
        })
        .await;
        let all = heard.rolls.unwrap().gm.unwrap();
        assert_eq!(all[0].needed, Some(4321));
        let total = all[0].targets[0].result.as_ref().unwrap().total;
        if sees == "everyone" {
            let shared = frame_until(&mut bo, |f| f.rolls.is_some()).await;
            let shared = shared.rolls.unwrap();
            assert!(shared.mine.is_empty());
            assert_eq!((shared.shared[0].total, shared.shared.len()), (total, 1));
            assert_eq!(shared.shared[0].name, "Ayla");
        } else {
            assert!(total > 700);
            // Not even an empty frame, whose timing would tell.
            silent(&mut bo).await;
        }
        table
            .roll(json!({"do": "close", "request": roll.request}))
            .unwrap();
        frame_until(&mut ana, |f| {
            f.rolls.as_ref().is_some_and(|r| r.mine.is_empty())
        })
        .await;
    }
    table.close().await;
}

#[tokio::test]
async fn a_request_closes_when_the_character_or_the_seat_changes() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut ana, token, epoch) = table.roller("Ana").await;
    let ask = json!({"do": "ask", "label": "Stealth", "who": [{"character": ayla.meta.id}]});
    table.roll(ask.clone()).unwrap();
    let roll = asked(&mut ana).await;

    let state = table.app.state::<AppState>();
    let page = state.read_element(&ayla.meta.id).unwrap();
    let mut extra = page.meta.extra.clone();
    extra["sheet"]["owner"] = json!("Bo");
    state
        .save_element(SaveElementInput {
            id: page.meta.id.clone(),
            name: page.meta.name.clone(),
            tags: Vec::new(),
            body: page.body.clone(),
            extra: Some(extra.clone()),
            base_version: None,
        })
        .unwrap();
    frame_until(&mut ana, |f| {
        f.rolls.as_ref().is_some_and(|r| r.mine.is_empty())
    })
    .await;
    let typed = json!({"how": "typed", "total": 20});
    command(&mut ana, answer(epoch, &roll, &id(), typed.clone())).await;
    assert!(told(&mut ana).await.0.is_some());
    assert!(table.requests()[0].targets[0].gone);
    assert!(table.roll(ask.clone()).is_err(), "Bo isn't here");

    // Hers again, and then her device becomes someone else's.
    extra["sheet"]["owner"] = json!("Ana");
    state
        .save_element(SaveElementInput {
            id: page.meta.id.clone(),
            name: page.meta.name.clone(),
            tags: Vec::new(),
            body: page.body,
            extra: Some(extra),
            base_version: None,
        })
        .unwrap();
    table.roll(ask).unwrap();
    let roll = asked(&mut ana).await;
    table.pair(&token, "Zed", false);
    let moved = frame_until(&mut ana, |f| f.delta.as_ref().is_some_and(|d| d.reset)).await;
    assert_eq!(moved.rolls, Some(RollsFrame::default()));
    command(&mut ana, answer(epoch, &roll, &id(), typed)).await;
    assert!(told(&mut ana).await.0.is_some());
    assert!(table.requests()[1].targets[0].gone);
    table.close().await;
}

#[tokio::test]
async fn a_shared_result_never_shows_a_name_from_before_the_page_was_shared() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("The Traitor", "Ana");
    let token = table.sit_to_roll("Ana", true).await;
    table.pair(&token, "Ana", false);
    let ana_id = players::load(&table.app.state::<AppState>())[0].id.clone();
    table.rewrite(&ayla, "The Traitor", |extra| {
        extra.insert("audience".into(), json!([ana_id]));
    });
    let (mut ana, first) = table.watch(&token, true, |r| here(r, "Ana")).await;
    let epoch = first.epoch.unwrap();
    let (mut bo, ..) = table.roller("Bo").await;
    table
        .roll(json!({"do": "ask", "label": "Luck", "sees": "everyone",
            "who": [{"character": ayla.meta.id}]}))
        .unwrap();
    let roll = asked(&mut ana).await;
    let typed = json!({"how": "typed", "total": 20});
    command(&mut ana, answer(epoch, &roll, &id(), typed)).await;
    let name = |f: &TableChange| Some(f.rolls.as_ref()?.shared.first()?.name.clone());
    let first = frame_until(&mut bo, |f| name(f).is_some()).await;
    assert_eq!(name(&first).unwrap(), "Ana");

    table.rewrite(&ayla, "Ayla", |_| {});
    table.rewrite(&ayla, "Ayla", |extra| {
        extra.remove("audience");
    });
    let shared = frame_until(&mut bo, |f| name(f).is_some()).await;
    assert_eq!(name(&shared).unwrap(), "Ayla");
    table.close().await;
}

#[tokio::test]
async fn a_request_reaches_only_the_player_the_gm_picked() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut ana, ..) = table.roller("Ana").await;
    let (mut bo, ..) = table.roller("Bo").await;
    let state = table.app.state::<AppState>();
    let picked = table.app.state::<TableState>().roll_people(&state).unwrap()[0].clone();
    assert_eq!(picked.person_name, "Ana");
    let who = json!([{"character": ayla.meta.id, "person": picked.person}]);
    let ask = json!({"do": "ask", "label": "Your secret", "who": who});
    table.roll(ask.clone()).unwrap();
    asked(&mut ana).await;
    table
        .roll(json!({"do": "ask", "encounter": "ambush",
            "who": [{"character": ayla.meta.id, "row": "row-7"}]}))
        .unwrap();

    table.rewrite(&ayla, "Ayla", |extra| {
        extra["sheet"]["owner"] = json!("Bo");
    });
    let again = |n: usize| {
        let request = &table.requests()[n];
        json!({"do": "again", "request": request.id, "target": request.targets[0].id})
    };
    for action in [ask, again(0)] {
        let error = table.roll(action).unwrap_err();
        assert!(error.starts_with("Bo plays Ayla now."), "{error}");
    }
    // Initiative is the character's, whoever plays it now.
    table.roll(again(1)).unwrap();
    assert!(asked(&mut bo).await.initiative);
    table.close().await;
}

#[tokio::test]
async fn an_answer_held_up_on_one_device_does_not_undo_a_newer_one() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut phone, token, epoch) = table.roller("Ana").await;
    table
        .roll(json!({"do": "ask", "label": "Dexterity", "dice": "d20+2",
            "who": [{"character": ayla.meta.id}]}))
        .unwrap();
    let roll = asked(&mut phone).await;
    assert_eq!((roll.modifier, roll.answers), (5, 0));
    let mut tablet = connect(&table.origin, &table.http, None, &token, true).await;
    asked(&mut tablet).await;
    let typed = |total: i32, after: u32| json!({"how": "typed", "total": total, "after": after});
    command(&mut tablet, answer(epoch, &roll, &id(), typed(17, 0))).await;
    assert_eq!(told(&mut tablet).await.0, None);
    // Sent before the phone had heard of it.
    command(&mut phone, answer(epoch, &roll, &id(), typed(12, 0))).await;
    let error = told(&mut phone).await.0.unwrap();
    assert!(error.contains("another device"), "{error}");
    let held = || table.requests()[0].targets[0].clone();
    assert_eq!(held().result.unwrap().total, 17);
    command(&mut phone, answer(epoch, &roll, &id(), typed(12, 1))).await;
    assert_eq!(told(&mut phone).await.0, None);
    assert_eq!(held().result.unwrap().total, 12);

    // Asked again, the card starts from the sheet as it is now.
    table.rewrite(&ayla, "Ayla", |extra| {
        extra["sheet"]["abilities"]["dex"] = json!(10);
    });
    table
        .roll(json!({"do": "again", "request": roll.request, "target": roll.target}))
        .unwrap();
    assert_eq!((held().modifier, held().answers), (2, 0));
    table.close().await;
}

#[tokio::test]
async fn a_person_asked_as_themselves_stays_that_when_asked_again() {
    let table = plain_table().await;
    table.host();
    let (mut ana, ..) = table.roller("Ana").await;
    let state = table.app.state::<AppState>();
    let person = table.app.state::<TableState>().roll_people(&state).unwrap()[0]
        .person
        .clone();
    table
        .roll(json!({"do": "ask", "label": "Dexterity", "dice": "d20+2",
            "who": [{"person": person}]}))
        .unwrap();
    let roll = asked(&mut ana).await;
    assert_eq!((roll.name.as_deref(), roll.modifier), (None, 2));

    // They play somebody by now, whose sheet has nothing to do with it.
    table.character("Ayla", "Ana");
    table
        .roll(json!({"do": "again", "request": roll.request, "target": roll.target}))
        .unwrap();
    let held = table.requests()[0].targets[0].clone();
    assert_ne!(held.id, roll.target);
    assert_eq!((held.name.as_str(), held.modifier), ("Ana", 2));
    assert_eq!(held.character, None);
    table.close().await;
}

#[tokio::test]
async fn a_character_with_a_conflict_copy_cannot_be_asked_for() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (_ana, ..) = table.roller("Ana").await;
    let state = table.app.state::<AppState>();
    let file =
        std::path::PathBuf::from(state.current_campaign().unwrap().path).join(&ayla.meta.path);
    let copy = file.with_file_name("ayla (conflicted copy).md");
    let ask = json!({"do": "ask", "label": "Luck", "who": [{"character": ayla.meta.id}]});
    std::fs::copy(&file, &copy).unwrap();
    state
        .apply_disk_changes(std::slice::from_ref(&copy))
        .unwrap();
    assert!(table.roll(ask.clone()).is_err());
    std::fs::remove_file(&copy).unwrap();
    state
        .apply_disk_changes(std::slice::from_ref(&copy))
        .unwrap();
    table.roll(ask).unwrap();
    table.close().await;
}

#[tokio::test]
async fn a_page_that_cannot_be_read_for_a_moment_keeps_its_request() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut ana, _, epoch) = table.roller("Ana").await;
    table
        .roll(json!({"do": "ask", "label": "Stealth", "who": [{"character": ayla.meta.id}]}))
        .unwrap();
    let roll = asked(&mut ana).await;

    let state = table.app.state::<AppState>();
    let file =
        std::path::PathBuf::from(state.current_campaign().unwrap().path).join(&ayla.meta.path);
    let whole = std::fs::read(&file).unwrap();
    let check = || {
        state
            .apply_disk_changes(std::slice::from_ref(&file))
            .unwrap();
        crate::table::server::rolls::reconcile(&state, &table.served.players, &table.served.rolls);
        table.requests()[0].targets[0].gone
    };
    // Another program has written only the start of the page.
    std::fs::write(&file, &whole[..12]).unwrap();
    assert!(!check(), "a half-written page closed the request");
    std::fs::write(&file, &whole).unwrap();
    assert!(!check());
    let typed = json!({"how": "typed", "total": 20});
    command(&mut ana, answer(epoch, &roll, &id(), typed)).await;
    assert_eq!(told(&mut ana).await.0, None);

    // A page that is really deleted does close it.
    std::fs::remove_file(&file).unwrap();
    assert!(check(), "a deleted page kept the request open");
    table.close().await;
}

#[tokio::test]
async fn an_app_without_the_card_is_noticed_and_left_alone() {
    let table = plain_table().await;
    table.host();
    let token = table.sit_to_roll("Ana", false).await;
    let (mut ana, _) = table.watch(&token, true, |r| here(r, "Ana")).await;
    let people = table
        .app
        .state::<TableState>()
        .roll_people(&table.app.state::<AppState>())
        .unwrap();
    assert_eq!(
        (people[0].character.as_ref(), people[0].ready),
        (None, false)
    );
    table
        .roll(json!({"do": "ask", "label": "Luck", "dice": "2d6+1",
            "who": [{"person": people[0].person}]}))
        .unwrap();
    let roll = asked(&mut ana).await;
    assert_eq!((roll.dice.as_str(), roll.modifier), ("2d6", 1));
    assert!(!table.requests()[0].targets[0].ready);
    for bad in [
        json!({"do": "ask", "label": "", "who": [{"person": people[0].person}]}),
        json!({"do": "ask", "label": "x", "dice": "d66", "who": [{"person": people[0].person}]}),
        json!({"do": "ask", "label": "x", "who": []}),
        json!({"do": "ask", "label": "x", "who": [{"person": "host"}]}),
    ] {
        assert!(table.roll(bad.clone()).is_err(), "{bad}");
    }
    table.close().await;
}

#[tokio::test]
async fn a_second_gm_can_ask_and_a_player_cannot() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let (mut ana, token, _) = table.roller("Ana").await;
    let gm = table.sit_to_roll("Dana", true).await;
    table.pair(&gm, "Dana", true);
    let ask = |token: &str| {
        table
            .http
            .post(format!("{}/api/gm/call", table.origin))
            .bearer_auth(token)
            .json(&json!({"command": "table_roll", "args": {"action":
                {"do": "ask", "label": "Insight", "who": [{"character": ayla.meta.id}]}}}))
            .send()
    };
    assert_eq!(ask(&token).await.unwrap().status(), StatusCode::FORBIDDEN);
    assert!(ask(&gm).await.unwrap().status().is_success());
    assert_eq!(asked(&mut ana).await.label, "Insight");
    table.close().await;
}

#[tokio::test]
async fn a_gms_phone_app_is_asked_as_a_player_and_keeps_its_card() {
    use ed25519_dalek::SigningKey;
    let table = plain_table().await;
    table.host();
    let state = table.app.state::<AppState>();
    let device = |seed: u8| {
        let key = SigningKey::from_bytes(&[seed; 32]).verifying_key();
        players::PlayerDevice {
            fingerprint: identity::fingerprint_of(&key),
            public_key: BASE64_STANDARD.encode(key.to_bytes()),
            label: "device".into(),
            added_at: String::new(),
            player_app: false,
        }
    };
    let (phone, laptop) = (51, 52);
    let dana = players::bind_device(&state, None, "Dana", device(phone)).unwrap();
    // Marked as a GM by an earlier version.
    set_gm(&table, &dana.id, true);
    let sit = async |seed, app| {
        let answer = join_with_key(&table, seed, app, false).await;
        let seat: JoinResponse = answer.error_for_status().unwrap().json().await.unwrap();
        table.watch(&seat.token, app, |r| here(r, "Dana")).await
    };
    let doran = table.character("Doran", "Dana");
    let ask = json!({"do": "ask", "label": "Stealth", "who": [{"character": doran.meta.id}]});

    let (mut socket, first) = sit(phone, true).await;
    assert!(!first.gm);
    table.roll(ask).unwrap();
    let roll = asked(&mut socket).await;

    // Their laptop, a GM's, comes to the table: the card stays the phone's.
    players::bind_device(&state, Some(&dana.id), "Dana", device(laptop)).unwrap();
    let (_laptop, first) = sit(laptop, false).await;
    assert!(first.gm && first.rolls.unwrap().gm.is_some());
    let target = &table.requests()[0].targets[0];
    assert!(!target.gone && target.ready);

    // The phone sleeps, comes back with a new seat, and answers.
    drop(socket);
    let (mut socket, first) = sit(phone, true).await;
    let rolls = first.rolls.unwrap();
    assert!(rolls.gm.is_none());
    assert_eq!(rolls.mine, [roll.clone()]);
    let typed = json!({"how": "typed", "total": 20});
    command(
        &mut socket,
        answer(first.epoch.unwrap(), &roll, &id(), typed),
    )
    .await;
    assert_eq!(told(&mut socket).await.0, None);
    assert!(table.requests()[0].targets[0].result.is_some());
    table.close().await;
}

#[tokio::test]
async fn a_change_of_role_takes_away_the_cards_of_the_old_one() {
    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    let token = table.sit_to_roll("Ana", true).await;
    let ana_id = table.pair(&token, "Ana", false);
    // The desktop app, which becomes the GM's screen when its player does.
    let (mut ana, first) = table.watch(&token, false, |r| here(r, "Ana")).await;
    let epoch = first.epoch.unwrap();
    let ask = json!({"do": "ask", "label": "Stealth", "needed": 4321,
        "who": [{"character": ayla.meta.id}]});
    table.roll(ask.clone()).unwrap();
    let roll = asked(&mut ana).await;
    let typed = json!({"how": "typed", "total": 20});

    // A GM has no card, and the one they had can't be answered any more.
    set_gm(&table, &ana_id, true);
    let gm = frame_until(&mut ana, |f| f.gm).await.rolls.unwrap();
    assert!(gm.mine.is_empty() && gm.gm.is_some());
    command(&mut ana, answer(epoch, &roll, &id(), typed.clone())).await;
    assert!(told(&mut ana).await.0.is_some());
    assert!(table.roll(ask.clone()).is_err(), "a GM is not asked");

    // A player again: nothing of the GM's list, and a new card arrives.
    set_gm(&table, &ana_id, false);
    let player = frame_until(&mut ana, |f| !f.gm).await;
    assert_eq!(player.rolls, Some(RollsFrame::default()));
    table.roll(ask).unwrap();
    let frame = frame_until(&mut ana, |f| {
        f.rolls.as_ref().is_some_and(|r| !r.mine.is_empty())
    })
    .await;
    assert!(
        !serde_json::to_string(&frame.rolls)
            .unwrap()
            .contains("4321")
    );
    let roll = frame.rolls.unwrap().mine.remove(0);

    // Taken out of the players: the request closes and their seat ends.
    players::save(&table.app.state::<AppState>(), &[]).unwrap();
    assert!(may_answer(&table.served, &token, &roll.request, &roll.target).is_none());
    reconcile(
        &table.app.state::<AppState>(),
        &table.served.players,
        &table.served.rolls,
    );
    assert!(table.requests()[1].targets[0].gone);
    table.close().await;
}

/// Dana, a GM who has the phone app as well, sat down on each device asked for.
struct Dana<'a> {
    table: &'a Table,
    id: String,
    ask: Value,
}

const DANAS_PHONE: u8 = 61;
const DANAS_LAPTOP: u8 = 62;

impl<'a> Dana<'a> {
    fn new(table: &'a Table) -> Self {
        let state = table.app.state::<AppState>();
        let bind = |id: Option<&str>, seed: u8| {
            let key = ed25519_dalek::SigningKey::from_bytes(&[seed; 32]).verifying_key();
            let device = players::PlayerDevice {
                fingerprint: identity::fingerprint_of(&key),
                public_key: BASE64_STANDARD.encode(key.to_bytes()),
                label: "device".into(),
                added_at: String::new(),
                player_app: seed == DANAS_PHONE,
            };
            players::bind_device(&state, id, "Dana", device).unwrap().id
        };
        let id = bind(None, DANAS_PHONE);
        bind(Some(&id), DANAS_LAPTOP);
        set_gm(table, &id, true);
        let doran = table.character("Doran", "Dana");
        let who = json!([{"character": doran.meta.id}]);
        let ask = json!({"do": "ask", "label": "Stealth", "sees": "everyone", "who": who});
        Self { table, id, ask }
    }

    /// A socket of `seed`'s device, on the player page with `player`.
    async fn sit(&self, seed: u8, player: bool) -> (ClientSocket, TableChange, String) {
        let answer = join_with_key(self.table, seed, seed == DANAS_PHONE, false).await;
        let seat: JoinResponse = answer.error_for_status().unwrap().json().await.unwrap();
        let here = |r: &[share::RosterEntry]| here(r, "Dana");
        let (socket, first) = self.table.watch(&seat.token, player, here).await;
        (socket, first, seat.token)
    }

    fn offered(&self) -> bool {
        let state = self.table.app.state::<AppState>();
        let people = self.table.app.state::<TableState>().roll_people(&state);
        people.unwrap().iter().any(|c| c.person_name == "Dana")
    }
}

#[tokio::test]
async fn a_gm_whose_phone_app_is_gone_is_not_asked() {
    let table = plain_table().await;
    table.host();
    let dana = Dana::new(&table);
    let (mut laptop, ..) = dana.sit(DANAS_LAPTOP, false).await;
    assert!(!dana.offered(), "only the laptop is here");
    let (mut phone, _, token) = dana.sit(DANAS_PHONE, true).await;
    assert!(dana.offered());
    table.roll(dana.ask.clone()).unwrap();
    asked(&mut phone).await;

    // The phone sleeps for longer than the roster waits: its card stays, and
    // nothing new is asked of it.
    drop(phone);
    let closed = async || {
        while table.served.players.lock().unwrap()[&token]
            .presence
            .sockets
            > 0
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), closed())
        .await
        .unwrap();
    assert!(dana.offered(), "it may be back in a moment");
    table.served.roster.advance(Duration::from_secs(61));
    assert!(!dana.offered());
    assert!(table.roll(dana.ask.clone()).is_err());
    let check = || {
        let state = table.app.state::<AppState>();
        reconcile(&state, &table.served.players, &table.served.rolls);
        table.requests()[0].targets[0].gone
    };
    assert!(!check(), "a sleeping phone lost its card");

    // Unpaired, while the laptop stays: nobody is left to answer.
    let state = table.app.state::<AppState>();
    let mut registry = players::load(&state);
    let record = registry.iter_mut().find(|p| p.id == dana.id).unwrap();
    record.devices.retain(|d| !d.player_app);
    players::save(&state, &registry).unwrap();
    assert!(check(), "the request waits for a phone that is not theirs");
    drain(&mut laptop).await;
    table.close().await;
}

#[tokio::test]
async fn a_gm_at_the_player_page_gets_results_but_no_card() {
    let table = plain_table().await;
    table.host();
    let dana = Dana::new(&table);
    let (mut phone, first, _) = dana.sit(DANAS_PHONE, true).await;
    let (mut page, at_page, token) = dana.sit(DANAS_LAPTOP, true).await;
    assert_eq!(at_page.rolls, Some(RollsFrame::default()));
    drain(&mut page).await;
    table.roll(dana.ask.clone()).unwrap();
    let roll = asked(&mut phone).await;
    silent(&mut page).await;
    assert!(may_answer(&table.served, &token, &roll.request, &roll.target).is_none());

    let typed = json!({"how": "typed", "total": 20});
    let sent = answer(first.epoch.unwrap(), &roll, &id(), typed);
    command(&mut phone, sent).await;
    assert_eq!(told(&mut phone).await.0, None);
    let told = frame_until(&mut page, |f| f.rolls.is_some()).await;
    let told = told.rolls.unwrap();
    assert!(told.mine.is_empty() && told.gm.is_none());
    assert_eq!(told.shared[0].total, 20);
    table.close().await;
}

fn set_gm(table: &Table, player: &str, gm: bool) {
    let state = table.app.state::<AppState>();
    let mut registry = players::load(&state);
    registry.iter_mut().find(|p| p.id == player).unwrap().gm = gm;
    players::save(&state, &registry).unwrap();
}

#[tokio::test]
#[ignore = "requires node, playwright-core and a local Chromium browser"]
async fn browser_rolls_walkthrough() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let table = plain_table().await;
    table.host();
    let ayla = table.character("Ayla", "Ana");
    // Her other device, which only watches.
    let (_app, token, _) = table.roller("Ana").await;
    table
        .roll(json!({"do": "ask", "label": "Stealth", "who": [{"character": ayla.meta.id}]}))
        .unwrap();
    let fixture = json!({"origin": table.origin, "token": token});
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/table-rolls-host.mjs")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = process.stdin.take().unwrap();
        stdin.write_all(fixture.to_string().as_bytes()).unwrap();
        drop(stdin);
        process.wait().unwrap()
    })
    .await
    .unwrap();
    let requests = table.requests();
    table.close().await;
    assert!(status.success(), "The phone page could not answer");
    let result = requests[0].targets[0].result.as_ref().unwrap();
    assert_eq!((result.rolls.len(), result.modifier), (2, 3));
}
