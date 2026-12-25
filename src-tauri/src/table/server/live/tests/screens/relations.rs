//! Raw answers from a real table: what a guest, two paired players and a
//! paired screen are sent about pages with shared and private relations.
use super::*;
use crate::storage::{Element, SaveElementInput};

const SECRET: &str = "secretly serves";
const SECRET_INVERSE: &str = "secretly served by";

fn page(table: &Table, name: &str, extra: Value) -> String {
    let extra = serde_json::from_value(extra).unwrap();
    let state = table.app.state::<AppState>();
    let page = state
        .create_element("character", name, Some(extra))
        .unwrap();
    page.meta.id
}

fn edited(table: &Table, id: &str, key: &str, value: Value) -> SaveElementInput {
    let mut page = table.app.state::<AppState>().read_element(id).unwrap();
    page.meta.extra.insert(key.into(), value);
    SaveElementInput {
        id: page.meta.id,
        name: page.meta.name,
        tags: page.meta.tags,
        body: page.body,
        extra: Some(page.meta.extra),
        base_version: Some(page.version),
    }
}

fn set(table: &Table, id: &str, key: &str, value: Value) {
    let input = edited(table, id, key, value);
    table.app.state::<AppState>().save_element(input).unwrap();
}

/// The page list and every page in `ids`, as sent, errors included.
async fn answers(table: &Table, token: &str, ids: &[&str]) -> String {
    let mut raw = String::new();
    let mut paths = vec!["/api/elements".to_owned()];
    paths.extend(ids.iter().map(|id| format!("/api/elements/{id}")));
    for path in paths {
        let url = format!("{}{path}", table.origin);
        let answer = table.http.get(url).bearer_auth(token).send().await.unwrap();
        raw += &answer.text().await.unwrap();
    }
    raw
}

async fn raw_frame(socket: &mut ClientSocket) -> String {
    let frame = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    frame.to_text().unwrap().to_owned()
}

async fn gm_call(table: &Table, token: &str, name: &str, args: Value) -> Value {
    let url = format!("{}/api/gm/call", table.origin);
    let call = json!({ "command": name, "args": args });
    let sent = table
        .http
        .post(url)
        .bearer_auth(token)
        .json(&call)
        .send()
        .await;
    sent.unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}

/// The next frame that changes pages, skipping the roster's own.
async fn next_delta(socket: &mut ClientSocket) -> (String, PlayerDelta) {
    loop {
        let raw = raw_frame(socket).await;
        let frame: TableChange = serde_json::from_str(&raw).unwrap();
        if let Some(delta) = frame.delta {
            return (raw, delta);
        }
    }
}

fn rows(delta: &PlayerDelta, id: &str) -> Option<Value> {
    let page = delta.upserts.iter().find(|e| e.meta.id == id)?;
    page.meta.extra.get("relations").cloned()
}

#[tokio::test]
async fn raw_answers_carry_a_relation_only_to_those_who_see_both_pages() {
    let table = plain_table().await;
    let screen = pair_display(&table.served, &table.http, &table.origin).await;
    let guest = table.seat("Guest").await;
    assert!(guest.info.relations_v1);
    let mira = table.seat("Mira").await;
    let tam = table.seat("Tam").await;
    let mira_id = table.pair(&mira.token, "Mira", false);
    table.pair(&tam.token, "Tam", false);

    let dara = page(&table, "Dara", json!({ "shared": true }));
    let keeper = page(
        &table,
        "Keeper",
        json!({ "shared": true, "audience": [mira_id] }),
    );
    let court = page(&table, "Court", json!({ "shared": true }));
    let hidden = page(&table, "Hidden cult", json!({}));
    let ivel = page(
        &table,
        "Ivel",
        json!({
            "shared": true,
            "sheet": { "owner": mira_id, "hp": { "max": 10, "current": 10 } },
            "relations": [
                { "id": "row-dara", "element": dara, "label": "sister of", "shared": true },
                { "id": "row-keeper", "element": keeper, "label": "guards", "shared": true },
                { "id": "row-court", "element": court, "label": SECRET, "inverse": SECRET_INVERSE },
                { "id": "row-hidden", "element": hidden, "label": "founded", "shared": true }
            ]
        }),
    );
    let private = |raw: &str| {
        for word in [SECRET, SECRET_INVERSE, "row-", "founded", "Hidden cult"] {
            assert!(!raw.contains(word), "{word} in {raw}");
        }
        // The error for a hidden page repeats the ID it was asked for.
        assert!(!raw.contains(&format!("\"element\":\"{hidden}\"")), "{raw}");
    };
    let all = [&*ivel, &*dara, &*keeper, &*court, &*hidden];
    for (token, guards) in [
        (&guest.token, false),
        (&mira.token, true),
        (&tam.token, false),
    ] {
        let raw = answers(&table, token, &all).await;
        private(&raw);
        assert!(raw.contains("sister of"));
        assert_eq!(raw.contains("guards"), guards, "{raw}");
        let mut socket = connect(&table.origin, &table.http, None, token, true).await;
        let (raw, delta) = next_delta(&mut socket).await;
        private(&raw);
        assert_eq!(raw.contains("guards"), guards, "{raw}");
        let expected = 1 + usize::from(guards);
        assert_eq!(
            rows(&delta, &ivel).unwrap().as_array().unwrap().len(),
            expected
        );
        socket.close(None).await.unwrap();
    }
    // Asking for the hidden target says no more than asking for no page.
    let ask = async |id: &str| {
        let url = format!("{}/api/elements/{id}", table.origin);
        let sent = table.http.get(url).bearer_auth(&tam.token).send().await;
        let answer = sent.unwrap();
        let status = answer.status();
        (status, answer.text().await.unwrap().replace(id, "ID"))
    };
    let nowhere = uuid::Uuid::new_v4().to_string();
    assert_eq!(ask(&hidden).await, ask(&nowhere).await);

    // A player's own save answers with their copy and keeps the file's.
    let before = table.app.state::<AppState>().read_element(&ivel).unwrap();
    let url = format!("{}/api/elements/{ivel}", table.origin);
    let seen: Element = table
        .http
        .get(&url)
        .bearer_auth(&mira.token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let saved = table
        .http
        .patch(format!("{url}/sheet"))
        .bearer_auth(&mira.token)
        .header("x-base-version", &seen.version)
        .json(&json!({"version":1,"changes":[{"path":["hp","current"],"value":3}]}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .text()
        .await
        .unwrap();
    private(&saved);
    let after = table.app.state::<AppState>().read_element(&ivel).unwrap();
    assert_eq!(
        after.meta.extra["relations"],
        before.meta.extra["relations"]
    );

    // A screen shows the page without any relation, and a private edit
    // does not take it off the display.
    let show = command(&table.served, json!({"action":"preview","id":ivel}))
        .await
        .unwrap();
    command(
        &table.served,
        json!({"action":"show","id":ivel,"proof":show["preview"]["proof"]}),
    )
    .await
    .unwrap();
    let shown = tv_frame(&table, &screen).await;
    assert_eq!(shown["state"], "present");
    let raw = shown.to_string();
    private(&raw);
    assert!(!raw.contains("sister of") && !raw.contains("relations"));
    set(
        &table,
        &ivel,
        "relations",
        json!([{ "element": court, "label": SECRET }]),
    );
    assert_eq!(tv_frame(&table, &screen).await, shown);
    table.close().await;
}

#[tokio::test]
async fn a_connected_player_loses_a_relation_as_soon_as_it_is_withdrawn() {
    let table = plain_table().await;
    let gm = table.seat("Second GM").await;
    table.pair(&gm.token, "Second GM", true);
    let guest = table.seat("Guest").await;
    let dara = page(&table, "Dara", json!({ "shared": true }));
    let ivel = page(&table, "Ivel", json!({ "shared": true }));
    let mut socket = connect(&table.origin, &table.http, None, &guest.token, true).await;
    let (_, first) = next_delta(&mut socket).await;
    assert_eq!(rows(&first, &ivel), None);

    // The joined GM adds a private row, then shares it. The first save must
    // send the player nothing, so the next frame is the second one's.
    let row = json!({ "id": "r1", "element": dara, "label": "sister of", "extra": "kept" });
    let mut shared = row.clone();
    shared["shared"] = json!(true);
    for rows in [json!([row]), json!([shared])] {
        let input = edited(&table, &ivel, "relations", rows.clone());
        let saved = gm_call(&table, &gm.token, "save_element", json!({ "input": input })).await;
        assert_eq!(saved["relations"], rows);
        // A joined GM receives the rows whole, in the list as well.
        let list = gm_call(&table, &gm.token, "list_elements", json!({})).await;
        assert!(list.to_string().contains("\"extra\":\"kept\""));
    }
    let (raw, delta) = next_delta(&mut socket).await;
    let public = json!([{ "element": dara, "label": "sister of" }]);
    assert_eq!(rows(&delta, &ivel), Some(public.clone()), "{raw}");
    assert_eq!(delta.upserts.len(), 1, "{raw}");

    // Making the target private removes it and takes the row off the source.
    set(&table, &dara, "shared", json!(false));
    let (raw, delta) = next_delta(&mut socket).await;
    assert_eq!(delta.removed, [dara.clone()]);
    assert_eq!(delta.upserts.len(), 1);
    assert!(
        !raw.contains("sister of") && !raw.contains("relations"),
        "{raw}"
    );
    set(&table, &dara, "shared", json!(true));
    let (_, delta) = next_delta(&mut socket).await;
    assert_eq!(rows(&delta, &ivel), Some(public));

    // So does unsharing the row, while both pages stay.
    set(&table, &ivel, "relations", json!([row]));
    let (raw, delta) = next_delta(&mut socket).await;
    assert_eq!(delta.upserts[0].meta.id, ivel);
    assert!(delta.removed.is_empty());
    assert!(
        !raw.contains("sister of") && !raw.contains("relations"),
        "{raw}"
    );
    table.close().await;
}
