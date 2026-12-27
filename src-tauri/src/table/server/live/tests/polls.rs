//! The GM's poll over real sockets, and on a paired TV.
use super::*;
use crate::table::server::polls::{PlayerPoll, PollCommand};

fn run(table: &Table, command: Value) {
    let command: PollCommand = serde_json::from_value(command).unwrap();
    table.served.polls.run(command, Instant::now()).unwrap();
}

/// Starts a poll and returns its id.
fn start(table: &Table) -> String {
    run(
        table,
        json!({
            "action": "start",
            "question": "What should the party do?",
            "options": ["Be a murder hobo", "Leave the poor merchant alone"],
            "onScreen": true,
        }),
    );
    table.served.polls.on_screen(None).1.unwrap().id
}

async fn vote(socket: &mut ClientSocket, epoch: u64, poll: &str, option: usize) {
    command(
        socket,
        json!({"t": "pollVote", "epoch": epoch, "poll": poll, "option": option}),
    )
    .await;
}

fn current(frame: &TableChange) -> Option<&PlayerPoll> {
    frame.poll.as_ref()?.current.as_ref()
}

async fn ask(table: &Table, token: &str, seq: Option<u64>) -> reqwest::Response {
    let body = seq.map_or(json!({}), |seq| json!({ "seq": seq }));
    table
        .http
        .post(format!("{}/api/screen/v3/question", table.origin))
        .header(header::ORIGIN, &table.origin)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .unwrap()
}

async fn shown(table: &Table, token: &str, seq: Option<u64>) -> Value {
    let response = ask(table, token, seq).await;
    assert_eq!(response.status(), StatusCode::OK);
    response.json().await.unwrap()
}

#[tokio::test]
async fn a_vote_reaches_every_player_without_saying_whose_it_is() {
    let table = plain_table().await;
    let ana = table.seat("Ana").await;
    let bo = table.seat("Bo").await;
    let (mut ana, _, epoch) = open(&table, &ana.token).await;
    let (mut bo, _, _) = open(&table, &bo.token).await;
    settle(&table, &["Ana", "Bo"], &mut [&mut ana, &mut bo]).await;

    let poll = start(&table);
    frame_until(&mut ana, |f| current(f).is_some_and(|p| p.can_vote)).await;

    // From before this device last changed who it is: ignored.
    vote(&mut ana, epoch + 1, &poll, 0).await;
    vote(&mut ana, epoch, &poll, 1).await;
    let hers = frame_until(&mut ana, |f| current(f).is_some_and(|p| p.mine.is_some())).await;
    let hers = current(&hers).unwrap();
    assert_eq!(
        (hers.mine, hers.poll.voted, hers.poll.voters),
        (Some(1), 1, 2)
    );

    let his = frame_until(&mut bo, |f| current(f).is_some_and(|p| p.poll.voted == 1)).await;
    let his = current(&his).unwrap();
    assert_eq!(his.mine, None);
    assert_eq!(his.poll.options[1].votes, 1);

    run(&table, json!({"action": "end", "id": poll}));
    frame_until(&mut bo, |f| {
        f.poll.as_ref().is_some_and(|p| p.current.is_none())
    })
    .await;
}

#[tokio::test]
async fn a_tv_follows_the_poll_until_the_gm_blanks_it() {
    let table = plain_table().await;
    let tv = screens::pair_display(&table.served, &table.http, &table.origin).await;
    let nothing = shown(&table, &tv, None).await;
    assert_eq!(nothing, json!({"seq": 0, "poll": null}));

    // A waiting TV is answered the moment the poll starts.
    let (up, poll) = tokio::join!(shown(&table, &tv, Some(0)), async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        start(&table)
    });
    assert_eq!(up["poll"]["id"], poll.as_str());
    assert!(up["poll"].get("mine").is_none());

    let screens = |table: &Table| {
        let host = table
            .served
            .polls
            .host(|at| table.served.screen.question_screens(at))
            .unwrap();
        (host.screens_connected, host.screens_showing)
    };
    assert_eq!(screens(&table), (1, 0), "not until the TV says it has it");
    let seq = up["seq"].as_u64();
    let (gone, ()) = tokio::join!(shown(&table, &tv, seq), async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(screens(&table), (1, 1));
        screens::command(&table.served, json!({"action": "blank", "target": 1}))
            .await
            .unwrap();
    });
    assert_eq!(gone["poll"], Value::Null);
    assert_eq!(screens(&table), (1, 0));

    run(&table, json!({"action": "screen", "id": poll, "on": true}));
    assert_eq!(
        shown(&table, &tv, Some(0)).await["poll"]["id"],
        poll.as_str()
    );

    let stranger = ask(&table, "not-a-display", None).await;
    assert_eq!(stranger.status(), StatusCode::UNAUTHORIZED);
}

/// Stands in for `gm::call`, whose reply also carries the host status.
pub(super) fn remote(
    s: &Served<tauri::test::MockRuntime>,
    args: &Value,
) -> Result<Json<Value>, ApiError> {
    let mut input = args["input"].clone();
    input.as_object_mut().unwrap().remove("playbackRevision");
    if input["action"] != "status" {
        let command: PollCommand = serde_json::from_value(input).unwrap();
        s.polls
            .run(command, Instant::now())
            .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    }
    let poll = s.polls.host(|at| s.screen.question_screens(at));
    Ok(Json(json!({ "poll": poll })))
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires node, playwright-core and a local Chromium browser"]
async fn browser_poll_walkthrough() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let table = plain_table().await;
    let seat = table.seat("Fixture GM").await;
    table.pair(&seat.token, "Fixture GM", true);
    let fixture = json!({
        "origin": table.origin, "token": seat.token, "code": table.served.code,
    });
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/polls.mjs")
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
    assert!(status.success(), "Browser poll walkthrough failed");
}
