use super::*;

/// Rehearse an import and a repair in the same disposable campaign that
/// the browser connects to. Sharing is a separate, deliberate GM action.
fn character(table: &Table, owner: &str) -> Element {
    let mut sheet: crate::storage::Extra = serde_json::from_str(include_str!(
        "../../../../../../tests/fixtures/phone-character.json"
    ))
    .unwrap();
    let custom = sheet.remove("custom").unwrap();
    sheet.remove("owner");
    let changes: Vec<_> = sheet
        .into_iter()
        .map(|(key, value)| json!({"path":[key],"value":value}))
        .collect();
    let state = table.app.state::<AppState>();
    let meta = state.current_campaign().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let commit = |data: Value| {
        state
            .commit_character(serde_json::from_value(data).unwrap())
            .unwrap()
    };
    let mut page = commit(json!({
        "campaignId":meta.id,"campaignPath":meta.path,"id":id,"name":"Ash Rowan",
        "body":"# Ash Rowan\n\n## Players know\nA guide\n\n## GM notes\nPrivate notes",
        "patch":{"version":1,"changes":changes}
    }));
    assert!(!share::is_shared(&page.meta.extra));
    page.meta.extra.insert("shared".into(), json!(true));
    page.meta.extra["sheet"]["custom"] = custom;
    page.meta.extra["sheet"]["classes"][0]["subclass"] = json!("");
    let shared = state
        .save_element(crate::storage::SaveElementInput {
            id: id.clone(),
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        })
        .unwrap();
    let mut classes = shared.meta.extra["sheet"]["classes"].clone();
    classes[0]["subclass"] = json!("Circle of the Moon");
    commit(json!({
        "campaignId":meta.id,"campaignPath":meta.path,"id":id,"baseVersion":shared.version,
        "patch":{"version":1,"changes":[
            {"path":["owner"],"value":owner},{"path":["classes"],"value":classes}
        ]}
    }))
}

#[tokio::test]
async fn sheet_patch_requires_current_version_and_visible_owner() {
    let table = plain_table().await;
    let owner = table.seat("Mira").await;
    let other = table.seat("Taylor").await;
    let page = character(&table, "Mira");
    let mut assigned = page.clone();
    let player_id = uuid::Uuid::new_v4().to_string();
    assigned.meta.extra["sheet"]["owner"] = json!(player_id);
    assert!(share::can_edit_sheet(
        &assigned,
        &Viewer {
            name: "Mira",
            player_id: Some(&player_id)
        }
    ));
    assert!(!share::can_edit_sheet(
        &assigned,
        &Viewer {
            name: &player_id,
            player_id: None
        }
    ));
    let id = &page.meta.id;
    let url = format!("{}/api/elements/{id}/sheet", table.origin);
    let hp = json!({"version":1,"changes":[{"path":["hp","current"],"value":0}]});
    let send = |token: &str, data: &Value| table.http.patch(&url).bearer_auth(token).json(data);
    let patch =
        |token: &str, data: &Value| send(token, data).header("x-base-version", &page.version);
    assert_eq!(
        send(&owner.token, &hp).send().await.unwrap().status(),
        StatusCode::PRECONDITION_REQUIRED
    );
    assert_eq!(
        patch(&other.token, &hp).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    for edit in [
        json!({"path":["owner"],"value":"Taylor"}),
        json!({"path":["role"],"value":"npc"}),
        json!({"path":["audience"],"value":[]}),
        json!({"path":["shared"],"value":false}),
        json!({"path":["spellcasting","slots","1","used"],"value":4}),
        json!({"path":["resources"],"value":[{"id":"ee000001","used":3}]}),
    ] {
        let bad = json!({"version":1,"changes":[edit]});
        assert_eq!(
            patch(&owner.token, &bad).send().await.unwrap().status(),
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
    let campaign = table.app.state::<AppState>();
    assert_eq!(campaign.read_element(id).unwrap().version, page.version);
    let updated: Element = patch(&owner.token, &hp)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let saved = campaign.read_element(id).unwrap();
    // Players get a version of their own copy, never the file's.
    assert_ne!(updated.version, saved.version);
    let read: Element = table
        .http
        .get(format!("{}/api/elements/{id}", table.origin))
        .bearer_auth(&owner.token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(updated.version, read.version);
    assert!(updated.body.contains("A guide"));
    assert!(!updated.body.contains("Private notes"));
    assert_eq!(saved.body, page.body);
    assert_eq!(saved.meta.extra["sheet"]["hp"]["current"], 0);
    assert_eq!(saved.meta.extra["sheet"]["custom"]["legacy"], "Keep this");
    let path = table._folder.path().join(&page.meta.path);
    let changed = campaign.apply_disk_changes(&[path]).unwrap();
    assert!(changed.element_ids.contains(id));
    assert_eq!(
        patch(&owner.token, &hp).send().await.unwrap().status(),
        StatusCode::CONFLICT
    );

    let legacy = |edit: Value| {
        table
            .http
            .put(&url)
            .bearer_auth(&owner.token)
            .json(&edit)
            .header("x-base-version", &saved.version)
    };
    let loss = legacy(json!({"inventory":[{"id":"ff000002","qty":2}]}))
        .send()
        .await
        .unwrap();
    assert_eq!(loss.status(), StatusCode::BAD_REQUEST);
    assert!(loss.text().await.unwrap().contains("Refresh"));
    legacy(json!({"owner":"Taylor","hp":{"current":7}}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let mut after = campaign.read_element(id).unwrap();
    let sheet = &after.meta.extra["sheet"];
    assert_eq!(sheet["hp"]["current"], 7);
    assert_eq!(sheet["owner"], "Mira");
    for key in ["classes", "resources", "inventory", "actions", "custom"] {
        assert_eq!(sheet[key], page.meta.extra["sheet"][key]);
    }

    // A stale client must get a refusal even if it still has the old version.
    after
        .meta
        .extra
        .insert("audience".into(), json!(["another-player"]));
    campaign
        .save_element(crate::storage::SaveElementInput {
            id: id.clone(),
            name: after.meta.name,
            tags: after.meta.tags,
            body: after.body,
            extra: Some(after.meta.extra),
            base_version: Some(after.version),
        })
        .unwrap();
    assert_eq!(
        patch(&owner.token, &hp).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    table.close().await;
}

#[tokio::test]
#[ignore = "requires node, playwright-core and a local Chromium browser"]
async fn browser_player_sheet_walkthrough() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let table = plain_table().await;
    let seat = table.seat("Mira").await;
    let spectator = table.seat("Taylor").await;
    let owner = table.pair(&seat.token, "Mira", false);
    let page = character(&table, &owner);
    let fixture = json!({
        "origin": table.origin, "token": seat.token, "code": table.served.code,
        "id": page.meta.id, "name": "Mira", "sheet": page.meta.extra["sheet"],
        "spectatorToken": spectator.token
    });
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/player-sheet.mjs")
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
    table.close().await;
    assert!(status.success(), "Browser sheet walkthrough failed");
}
