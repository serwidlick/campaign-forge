//! `looseEnds` in `campaign.json` names pages the GM is keeping quiet about.
//! Nothing a player or a guest receives may carry it.
use super::*;

const PRIVATE: [&str; 5] = [
    "looseEnds",
    "dismissed",
    "Sister Oda",
    "7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d",
    "2d7a4c1e-88b0-4f8e-9a55-6f0c1b7e3d20",
];

fn assert_public(what: &str, text: &str) {
    for secret in PRIVATE {
        assert!(!text.contains(secret), "{what} has {secret}: {text}");
    }
}

fn dismiss(table: &Table, sessions: u8) {
    let settings = json!({"looseEnds": {
        "sessions": sessions,
        "dismissed": {"seen-once": {PRIVATE[3]: {
            "name": PRIVATE[2], "on": "2026-12-24", "lastSession": PRIVATE[4]
        }}}
    }});
    let state = table.app.state::<AppState>();
    state
        .update_campaign(None, None, Some(serde_json::from_value(settings).unwrap()))
        .unwrap();
    assert_eq!(
        state.current_campaign().unwrap().extra["looseEnds"]["sessions"],
        sessions
    );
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

#[tokio::test]
async fn players_and_guests_never_receive_dismissed_loose_ends() {
    let table = plain_table().await;
    dismiss(&table, 3);
    let shared = table
        .app
        .state::<AppState>()
        .create_element(
            "location",
            "Harbour",
            Some(serde_json::from_value(json!({"shared":true})).unwrap()),
        )
        .unwrap()
        .meta
        .id;

    let mut tokens = vec![];
    for name in ["Guest", "Mira"] {
        let body = table.join(name).await.text().await.unwrap();
        assert!(body.contains("\"calendar\""), "the table info came: {body}");
        assert_public("the join answer", &body);
        let joined: JoinResponse = serde_json::from_str(&body).unwrap();
        tokens.push(joined.token);
    }
    table.pair(&tokens[1], "Mira", false);

    for token in &tokens {
        for path in [
            "/api/table".to_owned(),
            "/api/rooms".to_owned(),
            "/api/challenge".to_owned(),
            "/api/elements".to_owned(),
            format!("/api/elements/{shared}"),
        ] {
            let answer = table
                .http
                .get(format!("{}{path}", table.origin))
                .bearer_auth(token)
                .send()
                .await
                .unwrap();
            assert!(answer.status().is_success(), "{path}: {}", answer.status());
            assert_public(&path, &answer.text().await.unwrap());
        }
        // The GM's own ways to the setting and to the scenes stay shut.
        for (command, input) in [
            (
                "patch_campaign",
                json!({"campaignId":"x","expected":{},"extra":{}}),
            ),
            ("scene_command", json!({"action":"pageReferences"})),
        ] {
            let answer = table
                .http
                .post(format!("{}/api/gm/call", table.origin))
                .bearer_auth(token)
                .json(&json!({"command":command,"args":{"input":input}}))
                .send()
                .await
                .unwrap();
            assert_eq!(answer.status(), StatusCode::FORBIDDEN);
            assert_public(command, &answer.text().await.unwrap());
        }
        // Frames on arrival, and after the GM changes the setting.
        let mut socket = connect(&table.origin, &table.http, None, token, true).await;
        let first = frames(&mut socket).await;
        assert!(first.contains("Harbour"), "the first frame came: {first}");
        assert_public("the first frames", &first);
        dismiss(&table, 4);
        assert_public("frames after a change", &frames(&mut socket).await);
        dismiss(&table, 3);
    }

    // A GM at another machine can read which pages scenes use.
    table.pair(&tokens[0], "Second", true);
    let answer: Value = table
        .http
        .post(format!("{}/api/gm/call", table.origin))
        .bearer_auth(&tokens[0])
        .json(&json!({"command":"scene_command","args":{"input":{
            "action":"pageReferences",
            "playbackRevision":crate::table::PLAYBACK_REVISION
        }}}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(answer, json!({"pages":[],"unreadable":0}));
    table.close().await;
}
