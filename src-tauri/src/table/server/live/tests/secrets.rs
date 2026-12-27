//! What each device at a table receives while a secret is sent and taken
//! back, as raw text.
use super::*;
use crate::storage::secrets::SecretEdit;

const PUBLIC: &str = "Fresh ink on old pages.";

struct Device {
    name: &'static str,
    token: String,
    socket: ClientSocket,
}

impl Device {
    /// Everything that arrives until the socket goes quiet.
    async fn frames(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        while let Ok(frame) =
            tokio::time::timeout(Duration::from_millis(600), self.socket.next()).await
        {
            if let Frame::Text(text) = frame.unwrap().unwrap() {
                out.push(text.to_string());
            }
        }
        out
    }
}

async fn get_raw(table: &Table, path: &str, token: &str) -> (StatusCode, String) {
    let response = table
        .http
        .get(format!("{}{path}", table.origin))
        .bearer_auth(token)
        .send()
        .await
        .unwrap();
    (response.status(), response.text().await.unwrap())
}

fn save(state: &AppState, id: &str, change: impl FnOnce(&mut crate::storage::Element)) {
    let mut page = state.read_element(id).unwrap();
    change(&mut page);
    state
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

#[tokio::test]
async fn a_secret_travels_only_to_those_it_was_sent_to() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let screen = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let mut devices = Vec::new();
    let mut ids = HashMap::new();
    for name in ["Mira", "Tam", "Guest"] {
        let token = table.seat(name).await.token;
        if name != "Guest" {
            ids.insert(name, table.pair(&token, name, false));
        }
        let socket = connect(&table.origin, &table.http, None, &token, true).await;
        devices.push(Device {
            name,
            token,
            socket,
        });
    }

    let npc = state
        .create_element("character", "Sourceword", None)
        .unwrap();
    let secret = state.create_element("secret", "Slugword", None).unwrap();
    let id = secret.meta.id.clone();
    let op = |op: Value| {
        let input = json!({ "campaignId": campaign, "id": id, "op": op });
        state
            .edit_secret(serde_json::from_value::<SecretEdit>(input).unwrap())
            .unwrap()
    };
    let approve = || {
        share::secrets::preview(&state, &id, &json!("party"))
            .unwrap()
            .approve
    };
    save(&state, &id, |page| {
        page.meta.name = "Titleword".into();
        page.meta.tags = vec!["Tagword".into()];
        page.body = format!("Notesword\n\n## Players know\n\n{PUBLIC}\n");
    });
    op(json!({ "type": "setTitle", "title": "A forgery" }));
    op(json!({ "type": "putSource", "row": "s1", "element": npc.meta.id, "note": "Hintword" }));
    // An open page that names it, so its text is searched as well.
    let open = state
        .create_element(
            "lore",
            "Harbour",
            Some(serde_json::from_value(json!({ "shared": true })).unwrap()),
        )
        .unwrap();
    save(&state, &open.meta.id, |page| {
        page.body = format!("See [Titleword](cf://element/{id}).");
    });
    for device in &mut devices {
        device.frames().await;
    }

    let mira = ids["Mira"].clone();
    let private = [
        "Slugword",
        "Titleword",
        "Tagword",
        "Notesword",
        "Hintword",
        "Sourceword",
        &npc.meta.id,
        "learned\"",
        "sources",
    ];
    // Who has it after each step, and whether anyone may hear of the step.
    let steps: Vec<(&str, Box<dyn Fn() + '_>, Vec<&str>, Vec<&str>)> = vec![
        (
            "recorded only",
            Box::new(|| {
                op(json!({ "type": "learn", "row": "l0", "by": "party" }));
                op(json!({ "type": "unlearn", "row": "l0" }));
            }),
            vec![],
            vec![],
        ),
        (
            "sent to one",
            Box::new(|| {
                op(json!({ "type": "learn", "row": "l1", "by": [mira], "approve": approve() }));
            }),
            vec!["Mira"],
            vec!["Mira"],
        ),
        (
            "private edits",
            Box::new(|| {
                save(&state, &id, |page| {
                    page.body = page.body.replace("Notesword", "Notesword two");
                });
                op(json!({ "type": "putSource", "row": "s1", "closed": true }));
                op(json!({ "type": "learn", "row": "l9", "by": [ids["Tam"]] }));
            }),
            vec!["Mira"],
            vec![],
        ),
        (
            "sent to all",
            Box::new(|| {
                op(json!({ "type": "learn", "row": "l2", "by": "party", "approve": approve() }));
            }),
            vec!["Mira", "Tam", "Guest"],
            vec!["Tam", "Guest"],
        ),
        (
            "one entry removed",
            Box::new(|| {
                op(json!({ "type": "unlearn", "row": "l2" }));
            }),
            vec!["Mira"],
            vec!["Tam", "Guest"],
        ),
        (
            "taken back",
            Box::new(|| {
                op(json!({ "type": "unlearn", "row": "l1" }));
            }),
            vec![],
            vec!["Mira"],
        ),
    ];
    for (step, run, has, told) in &steps {
        run();
        for device in &mut devices {
            let who = format!("{} after {step}", device.name);
            let frames = device.frames().await;
            assert_eq!(
                frames.len(),
                usize::from(told.contains(&device.name)),
                "{who}: {frames:?}"
            );
            let expected = has.contains(&device.name);
            let (status, one) =
                get_raw(&table, &format!("/api/elements/{id}"), &device.token).await;
            assert_eq!(status.is_success(), expected, "{who}: {one}");
            if !expected {
                // The same answer as for a page that never was.
                let never = uuid::Uuid::new_v4();
                let missing =
                    get_raw(&table, &format!("/api/elements/{never}"), &device.token).await;
                assert_eq!(
                    (status, one.replace(&id, "")),
                    (missing.0, missing.1.replace(&never.to_string(), ""))
                );
            }
            let (_, list) = get_raw(&table, "/api/elements", &device.token).await;
            let (_, page) = get_raw(
                &table,
                &format!("/api/elements/{}", open.meta.id),
                &device.token,
            )
            .await;
            assert_eq!(list.contains(&id), expected, "{who}: {list}");
            assert_eq!(list.contains("A forgery"), expected);
            assert!(!page.contains(&id), "{who}: {page}");
            for raw in frames.iter().chain([&one, &list, &page]) {
                for word in private {
                    assert!(!raw.contains(word), "{who} got {word}: {raw}");
                }
                assert!(expected || !raw.contains(PUBLIC), "{who}: {raw}");
            }
        }
        // The room itself and the TV say nothing at any point.
        let (_, info) = get_raw(&table, "/api/table", "").await;
        assert!(info.contains("\"version\":0"), "{info}");
        let tv = table
            .http
            .post(format!("{}/api/screen/v3/poll", table.origin))
            .header(header::ORIGIN, &table.origin)
            .bearer_auth(&screen)
            .json(&json!({ "pages": 1 }))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        for raw in [&info, &tv] {
            assert!(!raw.contains(&id) && !raw.contains("forgery"), "{raw}");
        }
        for path in ["/api/elements", &format!("/api/elements/{id}")] {
            assert_eq!(
                get_raw(&table, path, &screen).await.0,
                StatusCode::UNAUTHORIZED
            );
        }
    }
    drop(steps);
    table.close().await;
}

#[tokio::test]
async fn a_players_frames_do_not_count_the_gms_private_edits() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let token = table.seat("Guest").await.token;
    let mut socket = connect(&table.origin, &table.http, None, &token, true).await;
    let mut last = receive(&mut socket).await.version;
    drain(&mut socket).await;
    let page = state.create_element("lore", "Private", None).unwrap();
    for n in 0..5 {
        save(&state, &page.meta.id, |page| page.body = format!("{n}"));
    }
    silent(&mut socket).await;
    let extra = serde_json::from_value(json!({ "shared": true })).unwrap();
    state.create_element("lore", "Open", Some(extra)).unwrap();
    let frame = frame_until(&mut socket, |f| f.delta.is_some()).await;
    last += 2;
    assert!(frame.version <= last, "{} after {last}", frame.version);
    table.close().await;
}

#[tokio::test]
async fn a_screen_refuses_a_secret_and_drops_a_page_that_becomes_one() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let screen = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let secret = state.create_element("secret", "Titleword", None).unwrap();
    assert!(
        screens::preview_page(&table, &secret.meta.id)
            .await
            .is_err()
    );
    let page = state.create_element("lore", "Notice", None).unwrap();
    screens::show_page(&table, &page.meta.id).await;
    assert_eq!(screens::tv_frame(&table, &screen).await["title"], "Notice");
    state
        .change_element_kind(&page.meta.id, "secret", &page.version)
        .unwrap();
    assert_eq!(screens::tv_frame(&table, &screen).await["state"], "blank");
    table.close().await;
}
