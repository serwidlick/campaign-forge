//! The theory board over real sockets and requests: what each seat is sent,
//! byte for byte, and what it can find out by asking.
use super::*;
use crate::storage::plugins::{Audience, THEORIES};

const LABEL: &str = "SECRETLY-THE-KILLER";

struct Board {
    table: Table,
    /// Shared with everyone, and with Mira alone.
    open: String,
    private: String,
    mira: String,
    tam: String,
    guest: String,
    mira_id: String,
}

/// A whole answer: what a player could compare.
#[derive(Debug, Clone, PartialEq)]
struct Reply {
    status: StatusCode,
    headers: Vec<(String, String)>,
    body: String,
}

impl Reply {
    fn json(&self) -> Value {
        assert_eq!(self.status, StatusCode::OK, "{}", self.body);
        serde_json::from_str(&self.body).unwrap()
    }
}

async fn whole(response: reqwest::Response) -> Reply {
    let mut headers: Vec<_> = response
        .headers()
        .iter()
        .filter(|(name, _)| *name != header::DATE)
        .map(|(name, value)| (name.to_string(), value.to_str().unwrap().to_owned()))
        .collect();
    headers.sort();
    Reply {
        status: response.status(),
        headers,
        body: response.text().await.unwrap(),
    }
}

/// Everything a socket receives until it falls silent.
async fn everything(socket: &mut ClientSocket) -> String {
    let mut all = String::new();
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(400), socket.next()).await
    {
        all += frame.to_text().unwrap_or_default();
    }
    all
}

impl Board {
    async fn new() -> Self {
        Self::at(plain_table().await).await
    }

    async fn at(table: Table) -> Self {
        let mira = seat(&table, "Mira", true).await;
        let tam = seat(&table, "Tam", true).await;
        let guest = seat(&table, "Jules", true).await;
        let mira_id = table.pair(&mira, "Mira", false);
        table.pair(&tam, "Tam", false);
        let page = |name: &str, extra: Value| {
            table
                .app
                .state::<AppState>()
                .create_element("npc", name, Some(serde_json::from_value(extra).unwrap()))
                .unwrap()
                .meta
                .id
        };
        let open = page("The mayor", json!({"shared": true}));
        let private = page(
            "The vampire",
            json!({"shared": true, "audience": [mira_id]}),
        );
        let board = Self {
            open,
            private,
            mira,
            tam,
            guest,
            mira_id,
            table,
        };
        board.audience(Audience::Everyone);
        board
    }

    fn state(&self) -> tauri::State<'_, AppState> {
        self.table.app.state::<AppState>()
    }

    fn audience(&self, audience: Audience) {
        let id = self.state().current_campaign().unwrap().id;
        self.state()
            .set_plugin_audience(&id, THEORIES, audience)
            .unwrap();
    }

    fn share(&self, page: &str, change: Value) {
        let state = self.state();
        let page = state.read_element(page).unwrap();
        let mut extra = page.meta.extra.clone();
        extra.extend(change.as_object().unwrap().clone());
        state
            .save_element(crate::storage::SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(extra),
                base_version: Some(page.version),
            })
            .unwrap();
    }

    async fn post(&self, token: &str, path: &str, body: Value) -> Reply {
        let response = self
            .table
            .http
            .post(format!("{}/api/theories{path}", self.table.origin))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .unwrap();
        whole(response).await
    }

    async fn get(&self, token: &str, path: &str) -> Reply {
        let response = self
            .table
            .http
            .get(format!("{}{path}", self.table.origin))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        whole(response).await
    }

    async fn start(&self, token: &str) -> String {
        let answer = self.post(token, "", json!({})).await.json();
        answer["board"]["id"].as_str().unwrap().to_owned()
    }

    async fn edit(&self, token: &str, board: &str, edit: Value) -> Reply {
        self.post(token, &format!("/{board}/edits"), edit).await
    }

    async fn add(&self, token: &str, board: &str, edit: Value) -> String {
        let answer = self.edit(token, board, edit).await.json();
        answer["id"].as_str().unwrap().to_owned()
    }

    async fn live(&self, token: &str) -> ClientSocket {
        connect(&self.table.origin, &self.table.http, None, token, true).await
    }

    fn file(&self, board: &str) -> Vec<u8> {
        let page = self.state().read_element(board).unwrap();
        std::fs::read(self.table._folder.path().join(page.meta.path)).unwrap()
    }
}

async fn seat(table: &Table, name: &str, capable: bool) -> String {
    let mut body = json!({"name": name, "code": table.served.code,
        "liveProtocol": LIVE_PROTOCOL, "playbackRevision": crate::table::PLAYBACK_REVISION});
    if capable {
        body["theoriesV1"] = json!(true);
        body["mapFogV1"] = json!(true);
    }
    let joined: JoinResponse = table
        .http
        .post(format!("{}/api/join", table.origin))
        .json(&body)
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

async fn board_frame(socket: &mut ClientSocket) -> super::super::theories::BoardFrame {
    frame_until(socket, |frame| frame.theories.is_some())
        .await
        .theories
        .unwrap()
}

fn nothing_of(all: &str, words: &[&str]) {
    for word in words {
        assert!(!all.contains(word), "{word} in {all}");
    }
}

#[tokio::test]
async fn a_pin_to_a_page_someone_cannot_open_is_undetectable() {
    let table = plain_table().await;
    let screen = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let b = Board::at(table).await;
    let look = async || {
        let response = b
            .table
            .http
            .post(format!("{}/api/screen/v3/poll", b.table.origin))
            .header(header::ORIGIN, &b.table.origin)
            .bearer_auth(&screen)
            .json(&json!({"pages": 1}))
            .send()
            .await
            .unwrap();
        response.text().await.unwrap()
    };
    let board = b.start(&b.tam).await;
    assert_eq!(b.start(&b.guest).await, board);
    let public = b
        .add(
            &b.mira,
            &board,
            json!({"op":"addCard","id":"open","element":b.open,"x":10,"y":10}),
        )
        .await;
    let mut mira = b.live(&b.mira).await;
    let mut tam = b.live(&b.tam).await;
    let mut guest = b.live(&b.guest).await;
    for socket in [&mut mira, &mut tam, &mut guest] {
        assert_eq!(board_frame(socket).await.board.cards.len(), 1);
        drain(socket).await;
    }
    let info = b.get("", "/api/table").await;
    let blank = look().await;

    // Mira pins the page only she has, joins it to the open card and moves
    // it about. Nobody else's device hears a thing.
    let pin = b
        .add(
            &b.mira,
            &board,
            json!({"op":"addCard","id":"pin","element":b.private,"x":20,"y":20}),
        )
        .await;
    let thread = b
        .add(
            &b.mira,
            &board,
            json!({"op":"addThread","id":"th","from":public,"to":pin,"label":LABEL}),
        )
        .await;
    b.edit(
        &b.mira,
        &board,
        json!({"op":"moveCard","id":pin,"x":30,"y":30}),
    )
    .await
    .json();
    let hers = everything(&mut mira).await;
    assert!(hers.contains(LABEL) && hers.contains(&pin) && hers.contains(&b.private));
    assert_eq!(everything(&mut tam).await, "");
    assert_eq!(everything(&mut guest).await, "");
    assert_eq!(b.get("", "/api/table").await, info);
    assert_eq!(look().await, blank);
    let secrets = [
        b.private.as_str(),
        pin.as_str(),
        thread.as_str(),
        LABEL,
        "vampire",
    ];

    // A visible change after it: one frame, numbered as if nothing else had
    // happened since the last.
    let card = b
        .edit(
            &b.tam,
            &board,
            json!({"op":"addCard","id":"tam-1","text":"Who?","x":1,"y":1}),
        )
        .await;
    let answer = card.json();
    assert_eq!(answer["board"]["rev"], 3);
    assert_eq!(answer["board"]["cards"].as_array().unwrap().len(), 2);
    nothing_of(&card.body, &secrets);
    let text = everything(&mut tam).await;
    let frame: TableChange = serde_json::from_str(&text).expect("exactly one frame");
    assert_eq!(frame.theories.as_ref().unwrap().rev, 3);
    assert_eq!(frame.theories.unwrap().board.cards.len(), 2);
    nothing_of(&text, &secrets);

    // The same question about her rows and about made-up ones.
    for token in [&b.tam, &b.guest] {
        let mut all = String::new();
        let made_up = [
            "0123456789abcdef01234567".to_owned(),
            "fedcba9876543210fedcba98".to_owned(),
            uuid::Uuid::new_v4().to_string(),
        ];
        let hidden = [pin.clone(), thread.clone(), b.private.clone()];
        let asked = |[card, thread, page]: [String; 3]| {
            [
                json!({"op":"moveCard","id":card,"x":1,"y":1}),
                json!({"op":"editCard","id":card,"text":"x"}),
                json!({"op":"removeCard","id":card}),
                json!({"op":"restore","id":card}),
                json!({"op":"addThread","id":"n","from":public,"to":card,"label":""}),
                json!({"op":"editThread","id":thread,"label":"x"}),
                json!({"op":"removeThread","id":thread}),
                json!({"op":"restore","id":thread}),
                json!({"op":"addCard","id":"n","element":page,"x":1,"y":1}),
            ]
        };
        let before = b.file(&board);
        for (real, guess) in asked(hidden).into_iter().zip(asked(made_up)) {
            let real = b.edit(token, &board, real).await;
            assert_eq!(real, b.edit(token, &board, guess).await);
            assert_eq!(real.status, StatusCode::NOT_FOUND);
            all += &real.body;
        }
        assert_eq!(b.file(&board), before);
        for path in [
            "/api/elements".to_owned(),
            format!("/api/elements/{board}"),
            format!("/api/elements/{}", b.private),
            format!("/api/theories/{board}/edits"),
            "/api/theories".into(),
        ] {
            all += &b.get(token, &path).await.body;
        }
        all += &b.start(token).await;
        nothing_of(&all, &secrets);
        // Two frames at most have the answer to the last edit.
        nothing_of(&everything(&mut b.live(token).await).await, &secrets);
    }

    // Adding a row under the ID of a hidden one is an ordinary new row.
    for (n, sent) in [pin.as_str(), "pin", "never-used"].into_iter().enumerate() {
        let reply = b
            .edit(
                &b.guest,
                &board,
                json!({"op":"addCard","id":sent,"text":"Mine","x":1,"y":n}),
            )
            .await;
        let answer = reply.json();
        assert_ne!(answer["id"], json!(pin));
        assert_ne!(answer["id"], json!(sent));
        assert_eq!(
            answer["board"]["cards"].as_array().unwrap().len(),
            3 + n,
            "{answer}"
        );
        let id = answer["id"].as_str().unwrap().to_owned();
        b.edit(
            &b.guest,
            &board,
            json!({"op":"moveCard","id":id,"x":5,"y":5}),
        )
        .await
        .json();
    }

    // Everyone may open the page now: the card and its thread are there.
    drain(&mut tam).await;
    drain(&mut guest).await;
    b.share(&b.private, json!({"audience": []}));
    for socket in [&mut tam, &mut guest] {
        let seen = board_frame(socket).await;
        assert!(
            seen.board
                .cards
                .iter()
                .any(|card| card.id == pin && card.by == "Mira")
        );
        assert_eq!(seen.board.threads[0].label, LABEL);
    }
    b.edit(
        &b.tam,
        &board,
        json!({"op":"moveCard","id":pin,"x":9,"y":9}),
    )
    .await
    .json();
    drain(&mut tam).await;
    drain(&mut guest).await;

    // And taken back: gone, and what happens to it since is silent again.
    b.share(&b.private, json!({"audience": [b.mira_id]}));
    for (socket, token) in [(&mut tam, &b.tam), (&mut guest, &b.guest)] {
        let text = everything(socket).await;
        let frame: TableChange = serde_json::from_str(&text).expect("exactly one frame");
        // The delta names the page to forget. The board does not.
        let theirs = serde_json::to_string(&frame.theories.unwrap()).unwrap();
        nothing_of(&theirs, &secrets);
        let real = b
            .edit(token, &board, json!({"op":"moveCard","id":pin,"x":1,"y":1}))
            .await;
        let guess = b
            .edit(
                token,
                &board,
                json!({"op":"moveCard","id":"made-up","x":1,"y":1}),
            )
            .await;
        assert_eq!(real, guess);
    }
    b.edit(
        &b.mira,
        &board,
        json!({"op":"editThread","id":thread,"label":"NEW-LABEL"}),
    )
    .await
    .json();
    b.edit(&b.mira, &board, json!({"op":"removeCard","id":pin}))
        .await
        .json();
    assert_eq!(everything(&mut tam).await, "");
    assert_eq!(everything(&mut guest).await, "");
    assert_eq!(look().await, blank);
    b.table.close().await;
}

#[tokio::test]
async fn the_phone_page_gets_its_board_files() {
    let b = Board::new().await;
    let get = async |path: &str| {
        let url = format!("{}/theories/{path}", b.table.origin);
        whole(b.table.http.get(url).send().await.unwrap()).await
    };
    for (path, holds) in [
        ("board.js", "class TheoryBoard"),
        ("page.js", "from \"./board.js\""),
        ("page.css", ".theory-card"),
    ] {
        let reply = get(path).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert!(reply.body.contains(holds), "{path}");
    }
    assert_eq!(get("board.d.ts").await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn withdrawing_a_fogged_map_takes_its_card_away() {
    let b = Board::new().await;
    let gm = seat(&b.table, "GM", true).await;
    b.table.pair(&gm, "GM", true);
    let file = b.table._folder.path().join("assets/maps/fort.png");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(100, 50, image::Rgb([255, 0, 0]))
        .save(&file)
        .unwrap();
    let state = b.state();
    let map = state
        .create_element(
            "map",
            "Fort",
            Some(
                serde_json::from_value(
                    json!({"image":"assets/maps/fort.png","width":100,"height":50}),
                )
                .unwrap(),
            ),
        )
        .unwrap();
    let id = map.meta.id.clone();
    let fog = async |mut args: Value| -> Value {
        args["action"] = json!("fog");
        args["playbackRevision"] = json!(crate::table::PLAYBACK_REVISION);
        args["id"] = json!(id);
        args["baseVersion"] = json!(state.read_element(&id).unwrap().version);
        let reply = b
            .table
            .http
            .post(format!("{}/api/gm/call", b.table.origin))
            .bearer_auth(&gm)
            .json(&json!({"command":"scene_command","args":{"input":args}}))
            .send()
            .await
            .unwrap();
        whole(reply).await.json()
    };
    let begun = fog(json!({"operation":"begin"})).await;
    fog(
        json!({"operation":"apply","imageDigest":begun["imageDigest"],"token":begun["token"],
        "revealed":[{"outer":[[0,0],[50,0],[50,50],[0,50]],"holes":[]}]}),
    )
    .await;
    fog(json!({"operation":"publish","audience":[]})).await;

    let board = b.start(&b.tam).await;
    let mut guest = b.live(&b.guest).await;
    drain(&mut guest).await;
    let pin = b
        .add(
            &b.tam,
            &board,
            json!({"op":"addCard","id":"m","element":id,"x":1,"y":1}),
        )
        .await;
    assert_eq!(board_frame(&mut guest).await.board.cards[0].id, pin);
    drain(&mut guest).await;
    // For Mira alone, then for everyone again.
    fog(json!({"operation":"audience","audience":[b.mira_id]})).await;
    assert!(board_frame(&mut guest).await.board.cards.is_empty());
    let hers = board_frame(&mut b.live(&b.mira).await).await;
    assert_eq!(hers.board.cards.len(), 1);
    drain(&mut guest).await;
    b.edit(
        &b.mira,
        &board,
        json!({"op":"moveCard","id":pin,"x":2,"y":2}),
    )
    .await
    .json();
    assert_eq!(everything(&mut guest).await, "");
    assert_eq!(
        b.edit(
            &b.tam,
            &board,
            json!({"op":"moveCard","id":pin,"x":2,"y":2})
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    b.table.close().await;
}

#[tokio::test]
async fn refused_seats_change_nothing_and_hear_nothing() {
    let b = Board::new().await;
    let old = seat(&b.table, "Old app", false).await;
    let gm = seat(&b.table, "GM", true).await;
    b.table.pair(&gm, "GM", true);
    let board = b.start(&b.tam).await;
    let card = b
        .add(
            &b.tam,
            &board,
            json!({"op":"addCard","id":"a","text":"ONLY-CARD","x":1,"y":1}),
        )
        .await;
    let before = b.file(&board);
    let real = json!({"op":"moveCard","id":card,"x":2,"y":2});
    let guess = json!({"op":"moveCard","id":"made-up","x":2,"y":2});

    // An app without the board never hears that there is one.
    let all = everything(&mut b.live(&old).await).await;
    nothing_of(&all, &["theor", "ONLY-CARD", &board, &card]);
    let off = b.edit(&old, &board, real.clone()).await;
    assert_eq!(off.status, StatusCode::NOT_FOUND);
    assert_eq!(off, b.edit(&old, "made-up", guess.clone()).await);
    assert_eq!(b.post(&old, "", json!({})).await, off);

    // The GM reads the page; nobody edits as them.
    assert_eq!(
        b.edit(&gm, &board, real.clone()).await.status,
        StatusCode::FORBIDDEN
    );

    // Another page's ID, and a seat that was removed.
    for id in [b.open.as_str(), "made-up"] {
        assert_eq!(
            b.edit(&b.tam, id, real.clone()).await.status,
            StatusCode::NOT_FOUND
        );
    }
    b.table.served.players.lock().unwrap().remove(&b.guest);
    assert_eq!(
        b.edit(&b.guest, &board, real.clone()).await.status,
        StatusCode::UNAUTHORIZED
    );
    for bad in [
        json!({"op":"moveCard","id":card,"x":2,"y":2,"by":b.mira_id}),
        json!({"op":"moveCard","id":card,"x":-2,"y":2}),
        json!({"op":"setTheory","id":card}),
        json!({"op":"addCard","id":"n","text":"x".repeat(9000),"x":1,"y":1}),
    ] {
        assert!(b.edit(&b.tam, &board, bad).await.status.is_client_error());
    }

    // Off, or the GM's: one frame says the plugin went, and that is all.
    let mut live = b.live(&b.tam).await;
    assert_eq!(board_frame(&mut live).await.board.cards.len(), 1);
    drain(&mut live).await;
    for audience in [Audience::Off, Audience::Gm] {
        b.audience(audience);
        let all = everything(&mut live).await + &everything(&mut b.live(&b.tam).await).await;
        nothing_of(&all, &["theor", "ONLY-CARD", &board, &card]);
        let reply = b.edit(&b.tam, &board, real.clone()).await;
        assert_eq!(reply, off);
        assert_eq!(b.edit(&b.tam, "made-up", guess.clone()).await, off);
        assert_eq!(b.post(&b.tam, "", json!({})).await, off);
    }
    assert_eq!(b.file(&board), before);
    // On again: the board is back, for the open socket too.
    b.audience(Audience::Players);
    assert_eq!(board_frame(&mut live).await.board.cards.len(), 1);

    // Deleted while open.
    b.state().delete_element(&board).unwrap();
    assert_eq!(board_frame(&mut live).await.board.id, None);
    let gone = b.edit(&b.tam, &board, real).await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    assert_ne!(b.start(&b.tam).await, board);
    b.table.close().await;
}

#[tokio::test]
async fn three_devices_adding_thirty_cards_lose_none() {
    let b = Board::new().await;
    let mut starts = tokio::task::JoinSet::new();
    for token in [&b.mira, &b.tam, &b.guest] {
        let request = b
            .table
            .http
            .post(format!("{}/api/theories", b.table.origin))
            .bearer_auth(token);
        starts.spawn(async move {
            let answer: Value = request.send().await.unwrap().json().await.unwrap();
            answer["board"]["id"].as_str().unwrap().to_owned()
        });
    }
    let ids: std::collections::HashSet<_> = starts.join_all().await.into_iter().collect();
    assert_eq!(ids.len(), 1);
    let board = ids.into_iter().next().unwrap();
    let mut live = b.live(&b.guest).await;
    let add = async |token: &str, who: &str| {
        for n in 0..10 {
            let card = json!({"op":"addCard","id":format!("{who}-{n}"),"text":format!("{who} {n}"),"x":n,"y":n});
            // Every answer is lost once.
            let first = b.add(token, &board, card.clone()).await;
            assert_eq!(b.add(token, &board, card).await, first);
        }
    };
    tokio::join!(
        add(&b.mira, "mira"),
        add(&b.tam, "tam"),
        add(&b.guest, "guest")
    );
    let last = frame_until(&mut live, |frame| {
        frame
            .theories
            .as_ref()
            .is_some_and(|b| b.board.cards.len() == 30)
    })
    .await;
    let board = last.theories.unwrap().board;
    let texts: std::collections::HashSet<_> = board.cards.iter().map(|c| c.text.clone()).collect();
    assert_eq!(texts.len(), 30);
    let names: std::collections::HashSet<_> = board.cards.iter().map(|c| c.by.as_str()).collect();
    assert_eq!(names, ["Mira", "Tam", "Jules"].into());
    b.table.close().await;
}

#[tokio::test]
async fn a_seat_that_floods_the_board_is_told_to_wait() {
    let b = Board::new().await;
    let board = b.start(&b.tam).await;
    let mut limited = None;
    for _ in 0..80 {
        let reply = b
            .edit(
                &b.tam,
                &board,
                json!({"op":"moveCard","id":"x","x":1,"y":1}),
            )
            .await;
        if reply.status == StatusCode::TOO_MANY_REQUESTS {
            limited = Some(reply);
            break;
        }
    }
    assert!(limited.is_some());
    // Only that seat.
    assert_eq!(
        b.edit(
            &b.mira,
            &board,
            json!({"op":"moveCard","id":"x","x":1,"y":1})
        )
        .await
        .status,
        StatusCode::NOT_FOUND
    );
    b.table.close().await;
}

#[tokio::test]
async fn the_board_is_never_a_handout_on_a_screen() {
    let b = Board::new().await;
    let board = b.start(&b.tam).await;
    b.share(&board, json!({"shared": true}));
    assert!(share::screen_handout(&b.state(), &board).is_err());
    assert!(share::screen_handout(&b.state(), &b.open).is_ok());
    for token in [&b.tam, &b.guest] {
        let reply = b.get(token, &format!("/api/elements/{board}")).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
    }
    b.table.close().await;
}

#[test]
fn a_guest_cannot_pass_for_a_player_by_name() {
    let id = uuid::Uuid::new_v4().to_string();
    let guest = Viewer {
        name: &id,
        player_id: None,
    };
    assert_eq!(share::theories::author(&guest), "Guest");
    let player = Viewer {
        name: "Mira",
        player_id: Some(&id),
    };
    assert_eq!(share::theories::author(&player), id);
}

/// A learned secret is not on the list of pages others may link to, yet
/// whoever learned it can open it, so it can be pinned like any page.
#[tokio::test]
async fn a_learned_clue_can_be_pinned_and_goes_when_it_is_unlearned() {
    let b = Board::new().await;
    let state = b.state();
    let campaign = state.current_campaign().unwrap().id;
    let secret = state.create_element("secret", "Titleword", None).unwrap();
    let id = secret.meta.id.clone();
    state
        .save_element(crate::storage::SaveElementInput {
            id: id.clone(),
            name: secret.meta.name,
            tags: secret.meta.tags,
            body: "Notesword\n\n## Players know\n\nThe ring is hollow.\n".into(),
            extra: Some(secret.meta.extra),
            base_version: Some(secret.version),
        })
        .unwrap();
    let op = |op: Value| {
        let input = json!({ "campaignId": campaign, "id": id, "op": op });
        state
            .edit_secret(serde_json::from_value(input).unwrap())
            .unwrap();
    };
    op(json!({ "type": "setTitle", "title": "A hollow ring" }));
    let board = b.start(&b.tam).await;
    let pin = json!({"op":"addCard","id":"clue","element":id,"x":1,"y":1});
    // Nobody has learned it: the same answer as for a page that is not there.
    assert_eq!(
        b.edit(&b.mira, &board, pin.clone()).await.status,
        StatusCode::NOT_FOUND
    );
    let approve = share::secrets::preview(&state, &id, &json!("party"))
        .unwrap()
        .approve;
    op(json!({ "type": "learn", "row": "l1", "by": [b.mira_id], "approve": approve }));
    let card = b.add(&b.mira, &board, pin.clone()).await;
    // Live, for the one who knows it alone.
    let hers = board_frame(&mut b.live(&b.mira).await).await;
    assert_eq!(hers.board.cards.len(), 1);
    assert_eq!(hers.board.cards[0].element.as_deref(), Some(id.as_str()));
    let his = everything(&mut b.live(&b.tam).await).await;
    nothing_of(&his, &[&id, &card, "Titleword", "hollow"]);
    assert_eq!(
        b.edit(&b.tam, &board, pin).await.status,
        StatusCode::NOT_FOUND
    );
    let to = json!({"op":"moveCard","id":card,"x":2,"y":2});
    let moved = b.edit(&b.mira, &board, to.clone()).await;
    assert_eq!(moved.json()["board"]["cards"][0]["x"], 2);
    nothing_of(&moved.body, &["Titleword", "Notesword"]);

    op(json!({ "type": "unlearn", "row": "l1" }));
    let hers = board_frame(&mut b.live(&b.mira).await).await;
    assert!(hers.board.cards.is_empty());
    assert_eq!(
        b.edit(&b.mira, &board, to).await.status,
        StatusCode::NOT_FOUND
    );
    // Hidden, not lost: the card is still in the campaign's own file.
    assert!(String::from_utf8(b.file(&board)).unwrap().contains(&card));
    b.table.close().await;
}
