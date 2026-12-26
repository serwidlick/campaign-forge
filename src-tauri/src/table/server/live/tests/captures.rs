//! Captured lines reach every GM and nobody else.
use super::*;

const WORD: &str = "Quillfeather";

async fn call(table: &Table, token: &str, command: &str, args: Value) -> reqwest::Response {
    table
        .http
        .post(format!("{}/api/gm/call", table.origin))
        .bearer_auth(token)
        .json(&json!({"command": command, "args": args}))
        .send()
        .await
        .unwrap()
}

fn line(id: &str, text: &str) -> Value {
    json!({"id": id, "time": "2026-12-24T20:14:32+01:00", "text": text})
}

/// Every text frame waiting on a socket, as it came over the wire.
async fn raw_frames(socket: &mut ClientSocket) -> String {
    let mut out = String::new();
    while let Ok(Some(Ok(frame))) =
        tokio::time::timeout(Duration::from_millis(400), socket.next()).await
    {
        if let Frame::Text(text) = frame {
            out.push_str(&text);
        }
    }
    out
}

#[tokio::test]
async fn players_guests_and_screens_never_hear_of_a_captured_line() {
    let table = plain_table().await;
    // The screen has to be paired before anyone sits down.
    let screen = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let page = state
        .create_element(
            "location",
            "Harbor",
            Some(serde_json::from_value(json!({"shared": true})).unwrap()),
        )
        .unwrap();
    let page = state
        .save_element(crate::storage::SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: Vec::new(),
            body: "Private\n\n## Players know\n\nDocks".into(),
            extra: None,
            base_version: Some(page.version),
        })
        .unwrap();
    let gm = table.seat("Ava").await;
    table.pair(&gm.token, "Ava", true);
    let player = table.seat("Mira").await;
    table.pair(&player.token, "Mira", false);
    let guest = table.seat("Guest").await;

    let mut gm_socket = connect(&table.origin, &table.http, None, &gm.token, false).await;
    let mut sockets = Vec::new();
    // The GM's own device looking at the player view counts as a player.
    for token in [&player.token, &guest.token, &gm.token] {
        sockets.push(connect(&table.origin, &table.http, None, token, true).await);
    }
    for socket in sockets.iter_mut().chain([&mut gm_socket]) {
        raw_frames(socket).await;
    }

    // Written, retried, listed, edited, sorted and put back.
    let version = state.version();
    let append = json!({"campaignId": campaign, "line": line("3f2a91bc", WORD)});
    for _ in 0..2 {
        let saved = call(&table, &gm.token, "append_capture", append.clone()).await;
        assert!(saved.status().is_success());
    }
    let heard: Value = serde_json::from_str(&raw_frames(&mut gm_socket).await).unwrap();
    assert_eq!(heard["changes"]["capturesChanged"], true);
    assert_eq!(heard["changes"]["listChanged"], false);
    let at = json!({"date": "2026-12-24", "id": "3f2a91bc", "text": WORD});
    let prepare = json!({"campaignId": campaign, "target": page.meta.id, "lines": [at]});
    let ready: Value = call(&table, &gm.token, "prepare_capture_sort", prepare.clone())
        .await
        .json()
        .await
        .unwrap();
    let discard = json!({"campaignId": campaign, "lines": [at], "outcome": {"type": "discarded"}});
    let waiting = json!({"campaignId": campaign, "lines": [at], "outcome": {"type": "waiting"}});
    for args in [discard.clone(), waiting] {
        let done = call(&table, &gm.token, "settle_capture", args).await;
        assert!(done.status().is_success());
    }
    assert_eq!(
        state.version(),
        version,
        "the counter players see stood still"
    );
    for socket in &mut sockets {
        assert_eq!(raw_frames(socket).await, "");
    }

    // On the page, still outside what players know.
    let saved = call(
        &table,
        &gm.token,
        "save_element",
        json!({"input": {"id": page.meta.id, "name": "Harbor", "body": ready["body"],
            "baseVersion": ready["baseVersion"]}}),
    )
    .await;
    assert!(saved.status().is_success());
    let sorted = json!({"campaignId": campaign, "lines": [at],
        "outcome": {"type": "sorted", "id": page.meta.id}});
    let sorted = call(&table, &gm.token, "settle_capture", sorted).await;
    assert!(sorted.status().is_success());
    let on_disk = std::fs::read_to_string(table._folder.path().join(&page.meta.path)).unwrap();
    assert!(on_disk.contains(WORD));

    // The raw text of everything a player's device can ask for.
    let mut seen = String::new();
    for socket in &mut sockets {
        seen += &raw_frames(socket).await;
    }
    let element = format!("/api/elements/{}", page.meta.id);
    for token in [&player.token, &guest.token] {
        for path in [
            "/api/elements",
            element.as_str(),
            "/api/assets/captures/2026-12-24.md",
            "/api/assets/../captures/2026-12-24.md",
            "/api/assets/%2e%2e/captures/2026-12-24.md",
            "/api/elements/3f2a91bc",
        ] {
            let url = format!("{}{path}", table.origin);
            let answer = table.http.get(url).bearer_auth(token).send().await.unwrap();
            seen += &answer.text().await.unwrap();
        }
        for (command, args) in [
            ("list_captures", json!({"campaignId": campaign})),
            ("append_capture", append.clone()),
            ("prepare_capture_sort", prepare.clone()),
            ("settle_capture", discard.clone()),
        ] {
            let refused = call(&table, token, command, args).await;
            assert_eq!(refused.status(), StatusCode::FORBIDDEN);
            seen += &refused.text().await.unwrap();
        }
    }
    // A paired screen polls with a token of its own.
    let poll = table
        .http
        .post(format!("{}/api/screen/v3/poll", table.origin))
        .header(header::ORIGIN, &table.origin)
        .bearer_auth(&screen)
        .json(&json!({"pages": 1}))
        .send()
        .await
        .unwrap();
    assert_eq!(poll.status(), StatusCode::OK);
    seen += &poll.text().await.unwrap();
    let args = json!({"campaignId": campaign});
    let refused = call(&table, &screen, "list_captures", args).await;
    assert!(refused.status().is_client_error());
    seen += &refused.text().await.unwrap();
    let again = table.seat("Late").await;
    seen += &serde_json::to_string(&again.info).unwrap();
    let mut late = connect(&table.origin, &table.http, None, &again.token, true).await;
    seen += &raw_frames(&mut late).await;
    assert!(seen.contains("Docks") && seen.contains("Harbor"));
    let seen = seen.to_lowercase();
    for word in [WORD, "capture", "3f2a91bc", "20:14"] {
        assert!(!seen.contains(&word.to_lowercase()), "players saw {word}");
    }
    table.close().await;
}

#[tokio::test]
async fn two_joined_gms_and_the_host_write_at_once_until_one_is_no_longer_a_gm() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let ava = table.seat("Ava").await;
    table.pair(&ava.token, "Ava", true);
    let bo = table.seat("Bo").await;
    let bo_id = table.pair(&bo.token, "Bo", true);
    let send = |token: String, id: String| {
        let args = json!({"campaignId": campaign, "line": line(&id, &id)});
        let table = &table;
        async move { call(table, &token, "append_capture", args).await.status() }
    };
    for n in 0..8 {
        let (a, b, retry) = tokio::join!(
            send(ava.token.clone(), format!("a000000{n}")),
            send(bo.token.clone(), format!("b000000{n}")),
            send(ava.token.clone(), format!("a000000{n}")),
        );
        assert!(a.is_success() && b.is_success() && retry.is_success());
        let own = serde_json::from_value(line(&format!("c000000{n}"), "host")).unwrap();
        state.append_capture(&campaign, &own).unwrap();
    }
    let lines = state.list_captures(&campaign).unwrap().lines;
    assert_eq!(lines.len(), 24);
    assert!(lines.iter().all(|l| l.copies == 1));

    // A line kept back for another campaign is not let into this one.
    let args = json!({"campaignId": "another", "line": line("d0000000", "x")});
    let other = call(&table, &ava.token, "append_capture", args).await;
    assert_eq!(other.status(), StatusCode::BAD_REQUEST);
    let mut registry = players::load(&state);
    for record in &mut registry {
        if record.id == bo_id {
            record.gm = false;
        }
    }
    players::save(&state, &registry).unwrap();
    let revoked = send(bo.token.clone(), "e0000000".into()).await;
    assert_eq!(revoked, StatusCode::FORBIDDEN);
    assert_eq!(state.list_captures(&campaign).unwrap().lines.len(), 24);
    table.close().await;
}
