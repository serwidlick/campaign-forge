//! The party stash over a loopback table: races, lost answers, permissions,
//! and what players receive, searched as raw text.
use super::*;
use crate::storage::stash::StashEdit;

const SECRETS: [&str; 6] = [
    "Ring of Doom",
    "Attunes at the next full moon",
    "Smuggler",
    "Notes about the hoard",
    "ATTIC-CHARACTER",
    "gmNotes",
];

struct Stash {
    table: Table,
    /// Pages: Mira's shared character, her private item and an open item.
    character: String,
    private_item: String,
    open_item: String,
}

impl Stash {
    async fn new() -> Self {
        let table = plain_table().await;
        let state = table.app.state::<AppState>();
        let page = |kind: &str, name: &str, extra: Value| {
            state
                .create_element(kind, name, Some(serde_json::from_value(extra).unwrap()))
                .unwrap()
                .meta
                .id
        };
        let private_item = page("item", "Ring of Doom", json!({}));
        let open_item = page("item", "Rope", json!({"shared": true}));
        let character = page(
            "character",
            "Ash",
            json!({"shared": true, "sheet": {"owner": "", "currency": {"gp": 1}}}),
        );
        let this = Self {
            character,
            private_item,
            open_item,
            table,
        };
        this.add("00000001", json!({"state":"offered","item":this.private_item,"name":"Tarnished ring","gmNotes":"Attunes at the next full moon"}));
        this.add(
            "00000002",
            json!({"state":"offered","item":this.private_item,"qty":20,"notes":"A bundle"}),
        );
        this.add("00000003", json!({"state":"offered","item":this.open_item}));
        this.add(
            "00000004",
            json!({"name":"Smuggler’s chest","coins":{"gp":120}}),
        );
        this.edit(json!({"kind":"notes","expected":"","text":"Notes about the hoard"}));
        this
    }

    fn state(&self) -> tauri::State<'_, AppState> {
        self.table.app.state::<AppState>()
    }

    fn edit(&self, change: Value) {
        let campaign = self.state().current_campaign().unwrap().id;
        let edit: StashEdit =
            serde_json::from_value(json!({"campaignId": campaign, "change": change})).unwrap();
        self.state().edit_stash(edit).unwrap();
    }

    fn add(&self, id: &str, fields: Value) {
        self.edit(json!({"kind":"add","id":id,"fields":fields}));
    }

    fn audience(&self, audience: &str) {
        let campaign = self.state().current_campaign().unwrap().id;
        self.state()
            .set_plugin_audience(
                &campaign,
                "party-stash",
                serde_json::from_value(json!(audience)).unwrap(),
            )
            .unwrap();
    }

    fn save(&self, id: &str, change: impl FnOnce(&mut crate::storage::Extra)) {
        let mut page = self.state().read_element(id).unwrap();
        change(&mut page.meta.extra);
        self.state()
            .save_element(crate::storage::SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap();
    }

    fn own(&self, owner: &str) {
        self.save(&self.character, |extra| {
            extra["sheet"]["owner"] = json!(owner)
        });
    }

    async fn claim(&self, token: &str, claim: Value) -> (StatusCode, String) {
        let answer = self
            .table
            .http
            .post(format!("{}/api/stash/claims", self.table.origin))
            .bearer_auth(token)
            .json(&claim)
            .send()
            .await
            .unwrap();
        (answer.status(), answer.text().await.unwrap())
    }

    async fn give_back(&self, token: &str, id: &str) -> (StatusCode, String) {
        let answer = self
            .table
            .http
            .post(format!(
                "{}/api/stash/claims/{id}/return",
                self.table.origin
            ))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        (answer.status(), answer.text().await.unwrap())
    }

    fn rows(&self) -> Vec<Value> {
        self.state()
            .read_element(&self.character)
            .unwrap()
            .meta
            .extra["sheet"]
            .get("inventory")
            .and_then(|rows| rows.as_array().cloned())
            .unwrap_or_default()
    }
}

fn claim_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// The next frame that mentions the stash, as the text that was sent.
async fn stash_text(socket: &mut ClientSocket) -> (String, share::stash::SharedStash) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let frame = socket.next().await.unwrap().unwrap();
            let text = frame.to_text().unwrap().to_owned();
            if let Ok(TableChange {
                stash: Some(stash), ..
            }) = serde_json::from_str(&text)
            {
                return (text, stash);
            }
        }
    })
    .await
    .expect("a frame with the stash")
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

#[tokio::test]
async fn a_claim_over_the_table_is_answered_once_and_shown_to_everyone() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let guest = t.table.seat("Guest").await;
    let id = t.table.pair(&mira.token, "Mira", false);
    t.own(&id);
    let mut mira_live = connect(&t.table.origin, &t.table.http, None, &mira.token, true).await;
    let mut guest_live = connect(&t.table.origin, &t.table.http, None, &guest.token, true).await;
    stash_text(&mut mira_live).await;
    let (_, seen) = stash_text(&mut guest_live).await;
    assert_eq!(
        seen.entries
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        ["Tarnished ring", "Unidentified item", "Rope"]
    );
    let claim = json!({"id":claim_id(),"entry":"00000002","character":t.character,"qty":5});
    // The first answer is lost, so the client asks again.
    for _ in 0..2 {
        let (status, body) = t.claim(&mira.token, claim.clone()).await;
        assert_eq!(
            (status, body.as_str()),
            (StatusCode::OK, r#"{"state":"done"}"#)
        );
    }
    assert_eq!(t.rows().len(), 1);
    assert_eq!(t.rows()[0]["qty"], 5);
    let (_, own) = stash_text(&mut mira_live).await;
    assert_eq!(own.entries[1].qty, Some(15));
    assert_eq!(own.entries[1].mine[0].id, claim["id"]);
    let (text, seen) = stash_text(&mut guest_live).await;
    assert_eq!(seen.entries[1].claimed_by, ["Mira"]);
    assert!(seen.entries[1].mine.is_empty());
    // Whose character it was, and the claim's ID, are not for the others.
    for private in [claim["id"].as_str().unwrap(), t.private_item.as_str()] {
        assert!(!text.contains(private), "{text}");
    }
    let stash = &text[text.find("\"stash\"").unwrap()..];
    assert!(!stash.contains(&t.character), "{stash}");
    // And back again.
    let (status, _) = t
        .give_back(&guest.token, claim["id"].as_str().unwrap())
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body) = t
        .give_back(&mira.token, claim["id"].as_str().unwrap())
        .await;
    assert_eq!(
        (status, body.as_str()),
        (StatusCode::OK, r#"{"state":"returned"}"#)
    );
    assert!(t.rows().is_empty());
    t.table.close().await;
}

#[tokio::test]
async fn two_players_claiming_the_last_one_get_one_success_and_one_conflict() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let taylor = t.table.seat("Taylor").await;
    t.own("Mira");
    let birch = t
        .state()
        .create_element(
            "character",
            "Birch",
            Some(
                serde_json::from_value(json!({"shared":true,"sheet":{"owner":"Taylor"}})).unwrap(),
            ),
        )
        .unwrap()
        .meta
        .id;
    let claim =
        |character: &str| json!({"id":claim_id(),"entry":"00000001","character":character,"qty":1});
    let (a, b) = tokio::join!(
        t.claim(&mira.token, claim(&t.character)),
        t.claim(&taylor.token, claim(&birch))
    );
    let mut answers = [a, b];
    answers.sort_by_key(|(status, _)| status.as_u16());
    assert_eq!(answers[0].0, StatusCode::OK);
    assert_eq!(answers[1].0, StatusCode::CONFLICT);
    assert_eq!(answers[1].1, r#"{"error":"Already claimed."}"#);
    let other = t.state().read_element(&birch).unwrap();
    let theirs = other.meta.extra["sheet"]["inventory"]
        .as_array()
        .map_or(0, Vec::len);
    assert_eq!(t.rows().len() + theirs, 1);
    t.table.close().await;
}

#[tokio::test]
async fn only_an_assigned_player_can_claim_and_refusals_give_nothing_away() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let id = t.table.pair(&mira.token, "Mira", false);
    t.own(&id);
    // Somebody using Mira's player ID as their name is still a guest. The
    // join refuses such a name now, so the seat is given it directly.
    assert_eq!(t.table.join(&id).await.status(), StatusCode::BAD_REQUEST);
    let impostor = t.table.seat("Impostor").await;
    let seats = &t.table.served.players;
    seats
        .lock()
        .unwrap()
        .get_mut(&impostor.token)
        .unwrap()
        .name
        .clone_from(&id);
    let other = t.table.seat("Taylor").await;
    let hidden = t
        .state()
        .create_element(
            "character",
            "ATTIC-CHARACTER",
            Some(serde_json::from_value(json!({"sheet":{"owner":id}})).unwrap()),
        )
        .unwrap()
        .meta
        .id;
    let claim = |entry: &str, character: &str| json!({"id":claim_id(),"entry":entry,"character":character,"qty":1});
    let mut refusals = Vec::new();
    for (token, character) in [
        (&impostor.token, &t.character),
        (&other.token, &t.character),
        (&mira.token, &hidden),
        (&mira.token, &claim_id()),
    ] {
        refusals.push(t.claim(token, claim("00000001", character)).await);
    }
    assert!(
        refusals
            .iter()
            .all(|r| r.0 == StatusCode::FORBIDDEN && *r == refusals[0])
    );
    // A prepared entry answers like one that never was.
    let prepared = t.claim(&mira.token, claim("00000004", &t.character)).await;
    let missing = t.claim(&mira.token, claim("0000000f", &t.character)).await;
    assert_eq!(prepared, missing);
    assert_eq!(prepared.0, StatusCode::NOT_FOUND);
    // Contents, prices and more than there is.
    for change in [
        json!({"name":"Holy Avenger"}),
        json!({"notes":"mine"}),
        json!({"weight":"0"}),
        json!({"coins":{"gp":100}}),
        json!({"qty":0}),
        json!({"qty":2}),
        json!({"qty":-1}),
        json!({"qty":1.5}),
    ] {
        let mut sent = claim("00000001", &t.character);
        sent.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        assert!(
            t.claim(&mira.token, sent).await.0.is_client_error(),
            "{change}"
        );
    }
    assert!(t.rows().is_empty());
    let (status, _) = t
        .claim("no-such-seat", claim("00000001", &t.character))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    t.table.close().await;
}

#[tokio::test]
async fn off_and_gm_only_send_nothing_at_all() {
    for audience in [None, Some("off"), Some("gm")] {
        let t = Stash::new().await;
        if let Some(audience) = audience {
            t.audience(audience);
        }
        let mira = t.table.seat("Mira").await;
        t.own("Mira");
        let mut live = connect(&t.table.origin, &t.table.http, None, &mira.token, true).await;
        t.edit(json!({"kind":"update","id":"00000002","expected":{"qty":20},"fields":{"qty":21}}));
        let mut all = everything(&mut live).await;
        let (status, body) = t
            .claim(
                &mira.token,
                json!({"id":claim_id(),"entry":"00000001","character":t.character,"qty":1}),
            )
            .await;
        // The same whether there is such an entry or character or not.
        let other = t
            .claim(&mira.token, json!({"id":claim_id(),"entry":"x"}))
            .await;
        assert_eq!((status, &body), (StatusCode::NOT_FOUND, &other.1));
        all += &everything(&mut live).await;
        for word in [
            "stash",
            "Tarnished",
            "00000001",
            "Unidentified",
            &t.private_item,
        ]
        .iter()
        .chain(&SECRETS)
        {
            assert!(!all.contains(word), "{word} in {all}");
        }
        assert!(t.rows().is_empty());
        t.table.close().await;
    }
}

#[tokio::test]
async fn closing_or_withdrawing_empties_every_open_device() {
    let t = Stash::new().await;
    t.audience("players");
    let mira = t.table.seat("Mira").await;
    t.own("Mira");
    let mut live = connect(&t.table.origin, &t.table.http, None, &mira.token, true).await;
    assert_eq!(stash_text(&mut live).await.1.entries.len(), 3);
    t.edit(json!({"kind":"update","id":"00000001","expected":{"state":"offered"},"fields":{"state":"prepared"}}));
    let (text, seen) = stash_text(&mut live).await;
    assert_eq!(seen.entries.len(), 2);
    assert!(!text.contains("Tarnished"));
    // A change to a prepared entry is not even a reason for a frame.
    drain(&mut live).await;
    t.edit(
        json!({"kind":"update","id":"00000001","expected":{"notes":null},"fields":{"notes":"x"}}),
    );
    silent(&mut live).await;
    t.audience("gm");
    let (text, seen) = stash_text(&mut live).await;
    assert_eq!(seen, share::stash::SharedStash::default());
    assert!(
        text.contains(r#""stash":{"open":false,"entries":[]}"#),
        "{text}"
    );
    // A retry that never reached the disk finds it closed.
    let (status, _) = t
        .claim(
            &mira.token,
            json!({"id":claim_id(),"entry":"00000002","character":t.character,"qty":1}),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(t.rows().is_empty());
    t.table.close().await;
}

#[tokio::test]
async fn nothing_private_is_in_any_text_a_player_receives() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let id = t.table.pair(&mira.token, "Mira", false);
    let guest = t.table.seat("Guest").await;
    t.own(&id);
    let mut all = String::new();
    let mut live = connect(&t.table.origin, &t.table.http, None, &guest.token, true).await;
    let mut own = connect(&t.table.origin, &t.table.http, None, &mira.token, true).await;
    let mut claims = Vec::new();
    // Private, for one other player, with a broken audience, then deleted.
    for access in [
        json!({"shared": false}),
        json!({"shared": true, "audience": ["someone-else"]}),
        json!({"shared": true, "audience": "Mira"}),
        json!(null),
    ] {
        if let Some(access) = access.as_object() {
            t.save(&t.private_item, |extra| extra.extend(access.clone()));
        } else {
            t.state().delete_element(&t.private_item).unwrap();
        }
        let claim = claim_id();
        let (status, body) = t
            .claim(
                &mira.token,
                json!({"id":claim,"entry":"00000002","character":t.character,"qty":1}),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        all += &body;
        claims.push(claim);
        let page = t
            .table
            .http
            .get(format!("{}/api/elements/{}", t.table.origin, t.character))
            .bearer_auth(&guest.token)
            .send()
            .await
            .unwrap();
        all += &page.text().await.unwrap();
        all += &everything(&mut live).await;
        // Mira may know her own claims, but nothing of the page either.
        let hers = everything(&mut own).await;
        for word in SECRETS.iter().chain([&t.private_item.as_str()]) {
            assert!(!hers.contains(word), "{word} in {hers}");
        }
    }
    assert!(
        t.rows()
            .iter()
            .all(|row| row["name"] == "Unidentified item")
    );
    // The sheet on disk doesn't say either.
    let page = t.state().read_element(&t.character).unwrap();
    all += &serde_json::to_string(&page).unwrap();
    let claims = claims.iter().map(String::as_str);
    for word in SECRETS
        .into_iter()
        .chain([t.private_item.as_str()])
        .chain(claims)
    {
        assert!(!all.contains(word), "{word} in {all}");
    }
    t.table.close().await;
}

#[tokio::test]
async fn an_item_page_is_linked_only_for_those_who_can_open_both_pages() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let guest = t.table.seat("Guest").await;
    let id = t.table.pair(&mira.token, "Mira", false);
    t.own(&id);
    let claim = json!({"id":claim_id(),"entry":"00000001","character":t.character,"qty":1});
    assert_eq!(t.claim(&mira.token, claim).await.0, StatusCode::OK);
    let row = t.rows()[0]["id"].clone();
    let mut hers = connect(&t.table.origin, &t.table.http, None, &mira.token, true).await;
    let mut theirs = connect(&t.table.origin, &t.table.http, None, &guest.token, true).await;
    let (_, seen) = stash_text(&mut hers).await;
    assert!(seen.links.is_empty());
    assert_eq!(seen.entries[0].item, None);
    assert_eq!(seen.entries[2].item.as_deref(), Some(t.open_item.as_str()));
    stash_text(&mut theirs).await;
    // Mira identifies the ring: the GM shows her the page.
    t.save(&t.private_item, |extra| {
        extra.insert("shared".into(), json!(true));
        extra.insert("audience".into(), json!([id]));
    });
    let (_, seen) = stash_text(&mut hers).await;
    assert_eq!(
        serde_json::to_value(&seen.links).unwrap(),
        json!([{"character":t.character,"row":row,"item":t.private_item}])
    );
    assert_eq!(
        seen.entries[0].item.as_deref(),
        Some(t.private_item.as_str())
    );
    // Its name stays what everyone calls it.
    assert_eq!(seen.entries[0].name, "Tarnished ring");
    let guests = everything(&mut theirs).await;
    assert!(!guests.contains(&t.private_item) && !guests.contains("Doom"));
    // With the page open to all but the character hidden, there is no link.
    t.save(&t.private_item, |extra| {
        extra.remove("audience");
    });
    assert_eq!(stash_text(&mut theirs).await.1.links.len(), 1);
    t.save(&t.character, |extra| {
        extra.insert("audience".into(), json!([id]));
    });
    let (text, seen) = stash_text(&mut theirs).await;
    assert!(seen.links.is_empty());
    let stash = &text[text.find("\"stash\"").unwrap()..];
    assert!(!stash.contains(&t.character));
    // The sheet itself never says which page it was.
    let page = t.state().read_element(&t.character).unwrap();
    assert!(
        !serde_json::to_string(&page)
            .unwrap()
            .contains(&t.private_item)
    );
    t.table.close().await;
}

#[tokio::test]
async fn a_sheet_saved_before_a_claim_keeps_both() {
    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    t.own("Mira");
    let url = format!("{}/api/elements/{}", t.table.origin, t.character);
    let read = || async {
        let page: Element = t
            .table
            .http
            .get(&url)
            .bearer_auth(&mira.token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        page
    };
    let save = |version: String| {
        t.table
            .http
            .patch(format!("{url}/sheet"))
            .bearer_auth(&mira.token)
            .header("x-base-version", version)
            .json(&json!({"version":1,"changes":[{"path":["hp","current"],"value":7}]}))
            .send()
    };
    let before = read().await;
    let claim = json!({"id":claim_id(),"entry":"00000001","character":t.character,"qty":1});
    assert_eq!(t.claim(&mira.token, claim).await.0, StatusCode::OK);
    // Another device still has the sheet from before. Its save is refused,
    // never merged over the claim, and works on the version it now reads.
    assert_eq!(
        save(before.version).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let now = read().await;
    assert_eq!(save(now.version).await.unwrap().status(), StatusCode::OK);
    let sheet = read().await.meta.extra["sheet"].clone();
    assert_eq!(sheet["hp"]["current"], 7);
    assert_eq!(sheet["inventory"].as_array().unwrap().len(), 1);
    t.table.close().await;
}

#[tokio::test]
#[ignore = "requires node, playwright-core and a local Chromium browser"]
async fn browser_party_stash_walkthrough() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let t = Stash::new().await;
    t.audience("everyone");
    let mira = t.table.seat("Mira").await;
    let guest = t.table.seat("Guest").await;
    t.own(&t.table.pair(&mira.token, "Mira", false));
    let fixture = json!({
        "origin": t.table.origin, "token": mira.token, "guestToken": guest.token,
        "character": t.character,
    });
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/party-stash-phone.mjs")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(fixture.to_string().as_bytes())
            .unwrap();
        process.wait().unwrap()
    })
    .await
    .unwrap();
    assert!(status.success(), "Browser stash walkthrough failed");
    let page = t.state().read_element(&t.character).unwrap();
    assert_eq!(page.meta.extra["sheet"]["hp"]["current"], 4);
    let rows: Vec<_> = t
        .rows()
        .iter()
        .map(|row| (row["name"].clone(), row["qty"].clone()))
        .collect();
    assert_eq!(
        rows,
        [
            (json!("Unidentified item"), json!(5)),
            (json!("Tarnished ring"), json!(1)),
            (json!("Rope"), json!(1)),
        ]
    );
    t.table.close().await;
}
