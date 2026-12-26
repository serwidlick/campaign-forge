//! Faction clocks and the world review live in `campaign.json` for GMs only.
//! The raw text of everything a player, a guest or a paired screen receives
//! is searched for them.
use super::*;

const CLOCK: &str = "4c1f09ae-2d7b-4e60-9a35-1f8c6b7d2e10";
const EVENT: &str = "9a1b0c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const PRIVATE: [&str; 11] = [
    "\"clocks\"",
    "worldReview",
    "world_review",
    "harbour watch",
    "sergeant",
    "belongs to the Smugglers",
    "recording",
    "segments",
    "changed on disk",
    CLOCK,
    EVENT,
];

fn assert_public(what: &str, text: &str) {
    for secret in PRIVATE {
        assert!(!text.contains(secret), "{what} has {secret}: {text}");
    }
}

fn date(day: u32) -> Value {
    json!({"year": 1492, "month": 1, "day": day})
}

fn calendar() -> Value {
    json!({"months": [{"name": "Thaw", "days": 30}], "today": date(20)})
}

fn clock(faction: &str) -> Value {
    json!({
        "id": CLOCK, "owner": {"type": "faction", "id": faction},
        "name": "Buy the harbour watch", "size": 6, "value": 3, "every": 7,
        "through": date(1), "outcome": "The watch belongs to the Smugglers",
    })
}

fn approval(table: &Table, faction: &str, event: &str) -> Value {
    let id = table.app.state::<AppState>().current_campaign().unwrap().id;
    json!({"input": {
        "campaignId": id, "clock": CLOCK, "expected": clock(faction), "calendar": calendar(),
        "value": 4, "through": date(8),
        "event": {"event": event, "name": "A sergeant is bought", "when": date(8),
            "body": "## What happened\n\nThe sergeant took the money.\n\n## Players know\n"},
    }})
}

/// The text of every frame that arrives in the next moment.
async fn frames(socket: &mut ClientSocket) -> String {
    let mut text = String::new();
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(600), socket.next()).await
    {
        text.push_str(frame.to_text().unwrap_or_default());
    }
    text
}

async fn gm_call(table: &Table, token: &str, command: &str, args: &Value) -> (StatusCode, String) {
    let answer = table
        .http
        .post(format!("{}/api/gm/call", table.origin))
        .bearer_auth(token)
        .json(&json!({"command": command, "args": args}))
        .send()
        .await
        .unwrap();
    (answer.status(), answer.text().await.unwrap())
}

async fn poll(table: &Table, display: &str) {
    let answer = table
        .http
        .post(format!("{}/api/screen/v3/poll", table.origin))
        .header(header::ORIGIN, &table.origin)
        .bearer_auth(display)
        .json(&json!({"pages": 1}))
        .send()
        .await
        .unwrap();
    assert_eq!(answer.status(), StatusCode::OK);
    assert_public("the paired screen", &answer.text().await.unwrap());
}

async fn everything(table: &Table, token: &str, pages: &[&str]) -> String {
    let mut all = String::new();
    let mut paths: Vec<String> = ["table", "rooms", "challenge", "elements"]
        .map(|p| format!("/api/{p}"))
        .into();
    paths.extend(pages.iter().map(|id| format!("/api/elements/{id}")));
    // Refusals count too: an unknown page and the campaign file itself.
    paths.push("/api/elements/nothing".into());
    paths.push("/api/assets/campaign.json".into());
    paths.push("/api/assets/../campaign.json".into());
    for path in paths {
        let answer = table
            .http
            .get(format!("{}{path}", table.origin))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        let text = answer.text().await.unwrap();
        assert_public(&path, &text);
        all.push_str(&text);
    }
    all
}

#[tokio::test]
async fn players_guests_and_screens_never_receive_clocks_or_the_review() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let faction = state
        .create_element(
            "faction",
            "Salt Smugglers",
            Some(serde_json::from_value(json!({"shared": true})).unwrap()),
        )
        .unwrap()
        .meta
        .id;
    let settings = json!({
        "calendar": calendar(), "clocks": [clock(&faction)],
        "worldReview": {"through": date(1), "seen": [], "recording": null},
    });
    state
        .update_campaign(None, None, Some(serde_json::from_value(settings).unwrap()))
        .unwrap();

    let display = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let mut tokens = vec![];
    for name in ["Guest", "Mira", "Second"] {
        let body = table.join(name).await.text().await.unwrap();
        assert_public("the join answer", &body);
        let joined: JoinResponse = serde_json::from_str(&body).unwrap();
        // Players get the campaign's calendar as it is, today included.
        assert_eq!(joined.info.calendar, Some(calendar()));
        tokens.push(joined.token);
    }
    table.pair(&tokens[1], "Mira", false);
    table.pair(&tokens[2], "Second", true);

    let mut sockets = vec![];
    for token in &tokens[..2] {
        let text = everything(&table, token, &[&faction]).await;
        assert!(
            text.contains("Salt Smugglers"),
            "the page is shared: {text}"
        );
        // The commands stay shut, and the refusal says nothing.
        for command in ["world_review_version", "resolve_clock", "finish_recording"] {
            let (status, text) =
                gm_call(&table, token, command, &approval(&table, &faction, EVENT)).await;
            assert_eq!(status, StatusCode::FORBIDDEN);
            assert_public(command, &text);
        }
        let mut socket = connect(&table.origin, &table.http, None, token, true).await;
        let first = frames(&mut socket).await;
        assert!(first.contains("Salt Smugglers"));
        assert_public("the first frames", &first);
        sockets.push(socket);
    }
    poll(&table, &display).await;
    let mut gm = connect(&table.origin, &table.http, None, &tokens[2], false).await;
    frames(&mut gm).await;
    // Who has arrived is the last thing players hear for now.
    for socket in &mut sockets {
        assert_public("the arrivals", &frames(socket).await);
    }

    // The joined GM approves over the table, tries again as if the reply had
    // been lost, and is refused when somebody else was first.
    let (status, text) = gm_call(&table, &tokens[2], "world_review_version", &json!({})).await;
    assert_eq!((status, text.as_str()), (StatusCode::OK, "1"));
    let approve = approval(&table, &faction, EVENT);
    let (status, text) = gm_call(&table, &tokens[2], "resolve_clock", &approve).await;
    assert_eq!(status, StatusCode::OK, "{text}");
    let outcome: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(outcome["campaign"]["clocks"][0]["value"], 4);
    assert_eq!(outcome["event"]["id"], EVENT);
    let (status, text) = gm_call(&table, &tokens[2], "resolve_clock", &approve).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()["repeated"],
        true
    );
    let late = approval(&table, &faction, "1a1b0c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");
    let (status, _) = gm_call(&table, &tokens[2], "resolve_clock", &late).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let id = json!({"campaignId": approve["input"]["campaignId"], "event": EVENT});
    let (status, _) = gm_call(&table, &tokens[2], "finish_recording", &id).await;
    assert_eq!(status, StatusCode::OK);
    // Their own window hears what changed; a player's socket stays silent,
    // so no counter or empty frame gives the tick away as it happens.
    let news = frames(&mut gm).await;
    assert!(
        news.contains("campaignChanged") && news.contains(EVENT),
        "{news}"
    );
    for socket in &mut sockets {
        assert_eq!(frames(socket).await, "", "a decision reached a player");
    }

    // A clock that waits for its event, and a player saving meanwhile.
    let mut waiting = state.current_campaign().unwrap().extra["worldReview"].clone();
    waiting["recording"] = approve["input"]["event"].clone();
    let waiting = json!({"worldReview": waiting});
    state
        .update_campaign(None, None, Some(serde_json::from_value(waiting).unwrap()))
        .unwrap();
    for (token, socket) in tokens.iter().zip(&mut sockets) {
        everything(&table, token, &[&faction, EVENT]).await;
        assert_eq!(frames(socket).await, "");
    }
    poll(&table, &display).await;

    // Sharing the event gives its name and date away, as for any page, but
    // neither what happened nor which clock it came from.
    let page = state.read_element(EVENT).unwrap();
    let mut extra = page.meta.extra.clone();
    extra.insert("shared".into(), json!(true));
    state
        .save_element(crate::storage::SaveElementInput {
            id: page.meta.id,
            name: "Trouble at the docks".into(),
            tags: vec![],
            body: page.body,
            extra: Some(extra),
            base_version: Some(page.version),
        })
        .unwrap();
    for socket in &mut sockets {
        let text = frames(socket).await;
        assert!(text.contains("Trouble at the docks"), "{text}");
        for secret in PRIVATE.iter().filter(|s| **s != EVENT) {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
    }
    table.close().await;
}
