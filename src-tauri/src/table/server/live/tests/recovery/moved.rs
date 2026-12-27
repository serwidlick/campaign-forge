//! A host that answers at another address: who follows it, and what an
//! address that only claims to be the table gets to see.
use super::*;
use crate::table::moved::find;
use std::net::SocketAddr;

const WITHIN: Duration = Duration::from_secs(5);

fn at(line: &Line) -> SocketAddr {
    line.address().parse().unwrap()
}

/// Makes `session` the one the app has joined.
fn joined(night: &Night, session: &Session) {
    let state = night.table.app.state::<TableState>();
    *state.client.lock().unwrap() = Some(session.clone());
}

fn current(night: &Night) -> Session {
    let state = night.table.app.state::<TableState>();
    let client = state.client.lock().unwrap();
    client.clone().unwrap()
}

#[tokio::test]
async fn the_seat_moves_with_the_host_and_whatever_waits_moves_along() {
    let mut night = Night::begin().await;
    let session = night.sit(&DeviceKey::temporary(), "Tam").await;
    joined(&night, &session);
    let moved = Line::to(&night.table, 0).await;
    // Something still takes connections at the old address, and says nothing.
    let old = std::mem::replace(&mut night.line, moved).cut().await;
    let _silent = tokio::net::TcpListener::bind(("127.0.0.1", old))
        .await
        .unwrap();
    let app = night.table.app.handle().clone();
    let waiting =
        tokio::spawn(async move { crate::table::table_next_event(app.state(), true).await });
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!waiting.is_finished());

    let state = night.table.app.state::<TableState>();
    let there = at(&night.line);
    // Not announced yet at the first few looks.
    let looks = std::sync::atomic::AtomicUsize::new(0);
    let info = find(&state, &session, WITHIN, || {
        match looks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) {
            0..2 => Vec::new(),
            _ => vec![there],
        }
    })
    .await
    .expect("found");
    assert_eq!(info.address, there.to_string());
    assert_eq!(info.player_name, "Tam");
    let now = current(&night);
    assert!(now.same_seat(&session) && !now.same_place(&session));
    let first = tokio::time::timeout(Duration::from_secs(10), waiting)
        .await
        .expect("the waiting call goes on at the new address")
        .unwrap()
        .unwrap();
    assert!(first.delta.unwrap().reset);
    assert_eq!(night.table.served.players.lock().unwrap().len(), 1);
    drop(state);
    night.close().await;
}

#[tokio::test]
async fn a_host_that_was_also_restarted_is_found_and_then_gives_the_seat_back() {
    let mira = DeviceKey::temporary();
    let night = Night::begin().await;
    let session = night.sit(&mira, "Mira").await;
    night.pair(&mira, false);
    let night = night.restart(true, |_| {}).await;
    joined(&night, &session);
    let moved = Line::to(&night.table, 0).await;
    let state = night.table.app.state::<TableState>();
    let there = at(&moved);
    assert!(
        find(&state, &session, WITHIN, || vec![there])
            .await
            .is_some()
    );
    let found = current(&night);
    until_unknown(&found).await;
    let back = found.rejoin_with(&mira).await.unwrap();
    assert!(back.recognized && back.same_place(&found));
    assert!(back.next_event().await.unwrap().delta.unwrap().reset);
    drop(state);
    moved.cut().await;
    night.close().await;
}

#[tokio::test]
async fn an_impostor_is_only_asked_for_its_proof_and_the_real_host_is_still_found() {
    let night = Night::begin().await;
    let session = night.sit(&DeviceKey::temporary(), "Tam").await;
    joined(&night, &session);
    let campaign = night
        .table
        .app
        .state::<AppState>()
        .current_campaign()
        .unwrap()
        .id;
    let table_id = session.info.table.clone().unwrap();
    let key = session.host_key.clone().unwrap();

    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let asked = seen.clone();
    let impostor = Arc::new(HostIdentity::new(HostKey::temporary()));
    let answers = move |request: Request| {
        asked.lock().unwrap().push(format!(
            "{} {} {:?}",
            request.method(),
            request.uri().path(),
            request.headers().get(header::AUTHORIZATION)
        ));
        let nonce = request
            .uri()
            .query()
            .and_then(|q| proof::parse_nonce(q.strip_prefix("nonce=")?))
            .unwrap();
        // The right names, over a signature of its own.
        let mut answer = impostor.prove(&campaign, &nonce);
        answer.table = table_id.clone();
        answer.public_key = key.clone();
        async move { Json(answer) }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let posing = listener.local_addr().unwrap();
    let router = Router::new().fallback(answers);
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let state = night.table.app.state::<TableState>();
    let alone = find(&state, &session, Duration::from_secs(1), || vec![posing]).await;
    assert!(alone.is_none());
    assert!(current(&night).same_place(&session));
    assert_eq!(*seen.lock().unwrap(), ["GET /api/host-proof None"]);

    let real = Line::to(&night.table, 0).await;
    let there = at(&real);
    let info = find(&state, &session, WITHIN, || vec![posing, there]).await;
    assert_eq!(info.unwrap().address, there.to_string());
    assert_eq!(seen.lock().unwrap().len(), 2);
    drop(state);
    task.abort();
    real.cut().await;
    night.close().await;
}

#[tokio::test]
async fn a_search_ends_when_the_player_leaves_or_the_table_answers() {
    let night = Night::begin().await;
    let session = night.sit(&DeviceKey::temporary(), "Tam").await;
    let state = night.table.app.state::<TableState>();
    let moved = Line::to(&night.table, 0).await;
    let there = at(&moved);
    // Long before the search would give up by itself.
    let soon = Duration::from_secs(3);
    let ages = Duration::from_secs(60);

    // Left while looking.
    joined(&night, &session);
    let search = find(&state, &session, ages, Vec::new);
    let leave = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        state.client.lock().unwrap().take();
    };
    let (found, ()) = tokio::time::timeout(soon, async { tokio::join!(search, leave) })
        .await
        .expect("the search stopped");
    assert!(found.is_none());
    assert!(state.client.lock().unwrap().is_none());

    // The old address answered after all.
    joined(&night, &session);
    session.next_event().await.unwrap();
    let found = tokio::time::timeout(soon, find(&state, &session, ages, || vec![there])).await;
    assert!(found.expect("the search stopped").is_none());
    assert!(current(&night).same_place(&session));
    drop(state);
    moved.cut().await;
    night.close().await;
}
