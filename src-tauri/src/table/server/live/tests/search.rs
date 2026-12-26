//! Search and page versions over the real routes and socket.
use super::*;
use crate::storage::SaveElementInput;

async fn ask(table: &Table, token: &str, query: &str) -> (StatusCode, String) {
    let response = (table.http.post(format!("{}/api/search", table.origin)))
        .bearer_auth(token)
        .json(&json!({ "query": query }))
        .send()
        .await
        .unwrap();
    (response.status(), response.text().await.unwrap())
}

fn add(table: &Table, name: &str, extra: Value, body: &str) -> Element {
    let state = table.app.state::<AppState>();
    let extra = serde_json::from_value(extra).unwrap();
    let page = state.create_element("location", name, Some(extra)).unwrap();
    save(table, &page.meta.id, |page| page.body = body.into())
}

fn save(table: &Table, id: &str, change: impl FnOnce(&mut Element)) -> Element {
    let state = table.app.state::<AppState>();
    let mut page = state.read_element(id).unwrap();
    change(&mut page);
    state
        .save_element(SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        })
        .unwrap()
}

#[tokio::test]
async fn a_seated_player_searches_only_what_they_may_open() {
    let table = plain_table().await;
    let joined = table.seat("Mira").await;
    assert!(joined.info.search_v1);
    let mira = table.pair(&joined.token, "Mira", false);
    let public = "Privateword\n\n## Players know\n\nThe bell rings.";
    add(&table, "Harbor", json!({"shared": true}), public);
    let letter = json!({"shared": true, "audience": [mira]});
    let letter = add(&table, "Letter", letter, "Meet at the bell.");
    let guest = table.seat("Tam").await;

    let (status, _) = ask(&table, "nobody", "bell").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let count = |(status, body): (StatusCode, String)| {
        assert_eq!(status, StatusCode::OK, "{body}");
        serde_json::from_str::<Vec<Value>>(&body).unwrap().len()
    };
    assert_eq!(count(ask(&table, &joined.token, "bell").await), 2);
    assert_eq!(count(ask(&table, &guest.token, "bell").await), 1);
    // Private words and nonsense: the same status and the same bytes.
    let nothing = ask(&table, &guest.token, "zyxwvut").await;
    assert_eq!(ask(&table, &guest.token, "Privateword").await, nothing);
    assert_eq!(ask(&table, &guest.token, "Meet at").await, nothing);

    save(&table, &letter.meta.id, |page| {
        page.meta.extra.insert("shared".into(), json!(false));
    });
    assert_eq!(ask(&table, &joined.token, "Meet at").await, nothing);

    let (status, body) = ask(&table, &joined.token, "b").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("2 to 100"));
    let (status, _) = ask(&table, &joined.token, &"b".repeat(4000)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);

    // Too many in a row are put off, private words or not.
    let mut last = StatusCode::OK;
    for _ in 0..20 {
        let (status, body) = ask(&table, &guest.token, "Privateword").await;
        last = status;
        if status != StatusCode::OK {
            assert!(body.contains("SEARCH_BUSY"));
            break;
        }
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    // The other player is not held up by it.
    assert_eq!(count(ask(&table, &joined.token, "bell").await), 1);
    table.close().await;
}

#[tokio::test]
async fn the_list_carries_the_version_that_opening_a_page_gives() {
    let table = plain_table().await;
    let joined = table.seat("Mira").await;
    let mira = table.pair(&joined.token, "Mira", false);
    let inn = add(&table, "Inn", json!({}), "Rooms.");
    let link = format!(
        "Spies\n\n## Players know\n\nBy [the Gull](cf://element/{}).",
        inn.meta.id
    );
    let harbor = add(&table, "Harbor", json!({"shared": true}), &link);
    let id = harbor.meta.id.clone();
    let mut socket = connect(&table.origin, &table.http, None, &joined.token, true).await;
    let next = async |socket: &mut ClientSocket| loop {
        if let Some(delta) = receive(socket).await.delta {
            break delta;
        }
    };
    let open = async || {
        let page: Value = (table
            .http
            .get(format!("{}/api/elements/{id}", table.origin)))
        .bearer_auth(&joined.token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
        page["version"].as_str().unwrap().to_owned()
    };
    let first = next(&mut socket).await;
    assert!(first.reset && first.scheme.is_some());
    assert_eq!(first.versions.len(), 1);
    assert_eq!(first.versions[&id], open().await);

    // Private text, and one more player: nothing to mark. The second still
    // sends the page, with the version it had.
    save(&table, &id, |page| {
        page.body = page.body.replace("Spies", "Smugglers");
    });
    save(&table, &id, |page| {
        page.meta.extra.insert("audience".into(), json!([mira]));
    });
    let audience = next(&mut socket).await;
    assert_eq!(audience.versions, first.versions);
    assert_eq!(open().await, first.versions[&id]);

    // A name that can be read now is a change, and so is new public text.
    save(&table, &inn.meta.id, |page| {
        page.meta.extra.insert("shared".into(), json!(true));
    });
    let named = next(&mut socket).await;
    assert_eq!(named.versions.len(), 2);
    assert_ne!(named.versions[&id], first.versions[&id]);
    save(&table, &id, |page| page.body += "\n\nIt is on fire.");
    let edited = next(&mut socket).await;
    assert_eq!(edited.versions.len(), 1);
    assert_ne!(edited.versions[&id], named.versions[&id]);
    assert_eq!(edited.versions[&id], open().await);
    table.close().await;
}
