//! A display that presses Join instead of sending the room code. The GM
//! still compares its phrase before it shows anything.
use super::*;

async fn joinable(table: &Table) -> bool {
    let check = request(&table.http, &table.origin, "preflight", "", json!({})).await;
    let check = read(check).await;
    assert_eq!(check["playbackRevision"], crate::table::PLAYBACK_REVISION);
    check["joinable"].as_bool().unwrap()
}

async fn ask(table: &Table) -> reqwest::Response {
    request(&table.http, &table.origin, "pair", "", json!({})).await
}

async fn state(table: &Table, token: &str) -> Value {
    let poll = request(
        &table.http,
        &table.origin,
        "poll",
        token,
        json!({"pages":1}),
    )
    .await;
    read(poll).await
}

async fn error(response: reqwest::Response) -> String {
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let body: Value = response.json().await.unwrap();
    assert!(body.get("token").is_none());
    body["error"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_display_joins_without_the_code_once_the_gm_allows_it() {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    // Nothing to join until the GM opens the connection.
    assert!(!joinable(&table).await);
    assert!(
        error(ask(&table).await)
            .await
            .starts_with("Pairing is closed.")
    );

    command(s, json!({"action":"open"})).await.unwrap();
    assert!(joinable(&table).await);
    let asked = read(ask(&table).await).await;
    let token = asked["token"].as_str().unwrap().to_owned();
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(status["phase"], "pending");
    assert_eq!(status["phrase"], asked["phrase"]);
    // Asking gives no seat and no picture.
    assert_eq!(state(&table, &token).await["state"], "pending");
    assert!(s.players.lock().unwrap().is_empty());
    assert!(authorize(s, &token, false).is_err());
    // The place is taken, with or without the code.
    assert!(!joinable(&table).await);
    assert!(error(ask(&table).await).await.contains("another screen"));

    command(s, json!({"action":"allow"})).await.unwrap();
    assert_eq!(state(&table, &token).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn a_display_the_gm_denied_needs_the_code() {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    command(s, json!({"action":"open"})).await.unwrap();
    let asked = read(ask(&table).await).await;
    command(s, json!({"action":"deny"})).await.unwrap();
    let token = asked["token"].as_str().unwrap();
    let closed = state(&table, token).await;
    assert_eq!(closed["state"], "closed");
    assert!(closed["reason"].as_str().unwrap().contains("room code"));

    // It cannot take the place again and keep the real TV out.
    command(s, json!({"action":"open"})).await.unwrap();
    assert!(!joinable(&table).await);
    assert_eq!(
        error(ask(&table).await).await,
        "Use the room code to connect this screen."
    );
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(status["phase"], "pairing");

    // The code still works, and shows that the GM wants this device.
    let paired = json!({"code":s.code});
    read(request(&table.http, &table.origin, "pair", "", paired).await).await;
    command(s, json!({"action":"allow"})).await.unwrap();
    command(s, json!({"action":"open","target":2}))
        .await
        .unwrap();
    assert!(joinable(&table).await);
    read(ask(&table).await).await;
    table.close().await;
}

#[tokio::test]
async fn denying_a_display_that_had_the_code_does_not_shut_it_out() {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    command(s, json!({"action":"open"})).await.unwrap();
    let paired = json!({"code":s.code});
    read(request(&table.http, &table.origin, "pair", "", paired).await).await;
    command(s, json!({"action":"deny"})).await.unwrap();
    command(s, json!({"action":"open"})).await.unwrap();
    assert!(joinable(&table).await);
    table.close().await;
}

/// An unlisted table shows up on TVs just for as long as the GM waits for one.
#[tokio::test]
async fn the_table_is_announced_only_while_the_gm_waits_for_a_screen() {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    let open = s.screen.connecting();
    let waiting = || *open.borrow();
    assert!(!waiting());
    command(s, json!({"action":"open"})).await.unwrap();
    assert!(waiting());
    read(request(&table.http, &table.origin, "pair", "", json!({})).await).await;
    assert!(!waiting(), "one screen has the place");
    command(s, json!({"action":"deny"})).await.unwrap();
    assert!(!waiting());
    command(s, json!({"action":"open"})).await.unwrap();
    assert!(waiting());
    command(s, json!({"action":"cancel"})).await.unwrap();
    assert!(!waiting());

    command(s, json!({"action":"open"})).await.unwrap();
    assert!(waiting());
    s.screen.stop();
    assert!(!waiting(), "hosting ended");
    table.close().await;
}

/// A website can point a name of its own at the table. Its page then counts
/// as coming from the table's address, and only the code can stop it.
#[tokio::test]
async fn a_page_under_another_name_cannot_ask() {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    command(s, json!({"action":"open"})).await.unwrap();
    let port = table.origin.rsplit(':').next().unwrap();
    let send = |name: &str, path: &str, body: Value| {
        let host = format!("{name}:{port}");
        table
            .http
            .post(format!("{}/api/screen/v3/{path}", table.origin))
            .header(header::ORIGIN, format!("http://{host}"))
            .header(header::HOST, host)
            .json(&body)
            .send()
    };
    let other = send("table.example", "preflight", json!({})).await.unwrap();
    assert_eq!(read(other).await["joinable"], false);
    let other = send("table.example", "pair", json!({})).await.unwrap();
    assert_eq!(
        error(other).await,
        "Use the room code to connect this screen."
    );
    let forge = send("forge.local", "preflight", json!({})).await.unwrap();
    assert_eq!(read(forge).await["joinable"], true);
    // The code keeps working under any name.
    let paired = send("table.example", "pair", json!({"code":s.code}));
    read(paired.await.unwrap()).await;
    table.close().await;
}
