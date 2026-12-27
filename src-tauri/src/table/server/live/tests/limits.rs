//! How much a device can make the host take in, before and after it sits
//! down, and how often.
use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const HUGE: usize = 300 * 1024 * 1024;

/// Announces a body of `length` bytes, of which nothing is sent yet.
async fn begin(table: &Table, request: &str, token: &str, length: usize) -> tokio::net::TcpStream {
    let address = table.origin.strip_prefix("http://").unwrap();
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    let head = format!(
        "{request} HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/json\r\nContent-Length: {length}\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream
}

/// Sends some more of the body and returns the status the host answers with.
async fn answer(stream: &mut tokio::net::TcpStream, more: &[u8]) -> u16 {
    stream.write_all(more).await.unwrap();
    let mut answer = [0; 12];
    tokio::time::timeout(Duration::from_secs(3), stream.read_exact(&mut answer))
        .await
        .expect("the host waits for the rest")
        .unwrap();
    std::str::from_utf8(&answer[9..]).unwrap().parse().unwrap()
}

async fn announce(table: &Table, request: &str, token: &str, length: usize, sent: usize) -> u16 {
    answer(
        &mut begin(table, request, token, length).await,
        &vec![b' '; sent],
    )
    .await
}

#[tokio::test]
async fn a_stranger_is_refused_before_their_request_is_read() {
    let table = plain_table().await;
    let requests = [
        "POST /api/gm/call",
        "POST /api/gm/upload/map",
        "POST /api/gm/preview-asset",
        "POST /api/notes",
        "PUT /api/notes/n",
        "PUT /api/elements/e/sheet",
        "PATCH /api/elements/e/sheet",
        "PUT /api/encounters/e/tokens/t",
        "POST /api/presence",
        "POST /api/stash/claims",
        "POST /api/theories/t/edits",
    ];
    for request in requests {
        assert_eq!(
            announce(&table, request, "none", HUGE, 0).await,
            401,
            "{request}"
        );
    }
    assert_eq!(
        announce(&table, "POST /api/join", "", HUGE, BODY_LIMIT + 1).await,
        413
    );
    table.close().await;
}

/// The app joins again on this answer, so it has to survive a large save.
#[tokio::test]
async fn a_refusal_arrives_while_the_file_is_still_being_sent() {
    let table = plain_table().await;
    let url = format!("{}/api/gm/upload/map", table.origin);
    for _ in 0..5 {
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let file = vec![0; 8 * 1024 * 1024];
        let answer = http.post(&url).bearer_auth("old").body(file).send().await;
        assert_eq!(answer.unwrap().status(), StatusCode::UNAUTHORIZED);
    }
    table.close().await;
}

#[tokio::test]
async fn a_seat_may_send_a_page_and_only_a_gm_a_file() {
    let table = plain_table().await;
    let mira = table.seat("Mira").await.token;
    for request in ["POST /api/gm/call", "POST /api/gm/upload/map"] {
        assert_eq!(
            announce(&table, request, &mira, HUGE, 0).await,
            403,
            "{request}"
        );
    }
    for (request, sent) in [
        ("POST /api/presence", BODY_LIMIT + 1),
        ("POST /api/stash/claims", BODY_LIMIT + 1),
        (
            "POST /api/theories/t/edits",
            crate::table::server::theories::EDIT_LIMIT + 1,
        ),
        ("POST /api/notes", PAGE_LIMIT + 1),
        ("PATCH /api/elements/e/sheet", PAGE_LIMIT + 1),
    ] {
        assert_eq!(
            announce(&table, request, &mira, HUGE, sent).await,
            413,
            "{request}"
        );
    }
    let body = "A long tale. ".repeat(80_000);
    let note = table
        .http
        .post(format!("{}/api/notes", table.origin))
        .bearer_auth(&mira)
        .json(&json!({"name": "Tale", "body": body}))
        .send()
        .await
        .unwrap();
    assert_eq!(note.status(), StatusCode::OK);

    let gm = table.seat("Ivel").await.token;
    table.pair(&gm, "Ivel", true);
    let file = table
        .http
        .post(format!("{}/api/gm/upload/none", table.origin))
        .bearer_auth(&gm)
        .body(vec![0; 20 * 1024 * 1024])
        .send()
        .await
        .unwrap();
    assert_eq!(file.status(), StatusCode::BAD_REQUEST);
    assert!(file.text().await.unwrap().contains("unknown upload kind"));
    table.close().await;
}

#[tokio::test]
async fn claims_in_a_loop_are_held_up_for_that_person_only() {
    let table = plain_table().await;
    let mira = table.seat("Mira").await.token;
    let bo = table.seat("Bo").await.token;
    let claim = async |token: &str, path: &str| {
        let request = table
            .http
            .post(format!("{}/api/stash/{path}", table.origin));
        let claim = json!({"id": uuid::Uuid::new_v4(), "entry": "00000001", "qty": 1});
        let answer = request
            .bearer_auth(token)
            .json(&claim)
            .send()
            .await
            .unwrap();
        (answer.status(), answer.text().await.unwrap())
    };
    let back = format!("claims/{}/return", uuid::Uuid::new_v4());
    let mut held = None;
    for n in 0..60 {
        let path = if n % 2 == 0 { "claims" } else { &back };
        let (status, text) = claim(&mira, path).await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            held = Some((n, text));
            break;
        }
    }
    let (n, text) = held.expect("sixty in a row were all let through");
    assert!(n >= 20, "held up after only {n}");
    assert!(text.contains("in a few seconds"), "{text}");
    assert_ne!(claim(&bo, "claims").await.0, StatusCode::TOO_MANY_REQUESTS);
    table.close().await;
}

/// Starting a request must not keep a seat, or a GM's access, alive.
#[tokio::test]
async fn a_request_is_refused_when_its_seat_goes_while_it_is_being_sent() {
    let table = plain_table().await;
    let gm = table.seat("Ivel").await.token;
    let id = table.pair(&gm, "Ivel", true);
    let campaign = table.app.state::<AppState>();
    let call = br#"{"command":"create_element","args":{"kind":"lore","name":"Late"}}"#;
    let pages = || campaign.table_entries().unwrap().len();
    let before = pages();

    let mut stream = begin(&table, "POST /api/gm/call", &gm, call.len()).await;
    stream.write_all(&call[..9]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut registry = players::load(&campaign);
    registry.iter_mut().find(|p| p.id == id).unwrap().gm = false;
    players::save(&campaign, &registry).unwrap();
    assert_eq!(answer(&mut stream, &call[9..]).await, 403);

    let note = br#"{"name":"Late","body":"x"}"#;
    let mut stream = begin(&table, "POST /api/notes", &gm, note.len()).await;
    stream.write_all(&note[..9]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    table.served.players.lock().unwrap().remove(&gm);
    assert_eq!(answer(&mut stream, &note[9..]).await, 401);
    assert_eq!(pages(), before);

    // The same call goes through for someone who is still a GM.
    let gm = table.seat("Maren").await.token;
    table.pair(&gm, "Maren", true);
    let mut stream = begin(&table, "POST /api/gm/call", &gm, call.len()).await;
    assert_eq!(answer(&mut stream, call).await, 200);
    assert_eq!(pages(), before + 1);
    table.close().await;
}
