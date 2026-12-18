use super::*;

async fn clock_poll(table: &Table, token: &str, ack: Option<u64>, seq: u64) -> Value {
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"dimensions":[1280,720],"ack":ack,"countdownSeq":seq}),
        )
        .await,
    )
    .await
}

fn control(status: &Value, id: &str, op: &str) -> Value {
    let targets: Vec<_> = status["screens"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| json!({"revision":s["revision"], "target":s["target"], "seq":s["countdownSeq"]}))
        .collect();
    json!({
        "action":"countdown","epoch":status["epoch"],"revision":status["revision"],
        "presentationId":status["screens"][0]["presentationId"],
        "target":0,"countdown":{"op":op,"id":id,"targets":targets,
            "acceptByMs":status["nowMs"].as_u64().unwrap()+4000}
    })
}

#[tokio::test]
async fn saved_countdown_is_one_confirmed_show_with_a_shared_deadline() {
    let table = plain_table().await;
    let host = &table.served;
    let first = pair_display(host, &table.http, &table.origin).await;
    let second = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    let mut scene = sample();
    let id = scene["items"][0]["id"].as_str().unwrap().to_string();
    scene["items"][0]["kind"] = json!("countdown");
    scene["items"][0]["text"] = Value::Null;
    scene["items"][0]["durationSeconds"] = json!(90);
    scene["items"][0]["countdownNumber"] = json!(2);
    scene["items"][1]["kind"] = json!("countdown");
    scene["items"][1]["durationSeconds"] = json!(321);
    poll_media(&table, &first, None).await;
    clock_poll(&table, &second, None, 0).await;
    assert!(
        command(host, json!({"action":"preview","target":0,"scene":scene}))
            .await
            .is_err(),
        "an outdated display must not silently lose the clock"
    );
    clock_poll(&table, &first, None, 0).await;
    let (show, _) = review(&table, &scene, 0).await;
    let pending = command(host, show).await.unwrap();
    assert!(
        command(host, control(&pending, &id, "start"))
            .await
            .is_err()
    );
    for token in [&first, &second] {
        let fresh = clock_poll(&table, token, None, 0).await;
        let layers = &fresh["countdowns"]["layers"];
        assert_eq!(layers.as_array().unwrap().len(), 1);
        assert!(layers[0]["untilMs"].is_null());
        assert_eq!(layers[0]["remainingMs"], 90000);
        assert!(layers[0].get("number").is_none());
        assert!(!fresh.to_string().contains(&id));
        assert!(frame(&table, token, &fresh).await.status().is_success());
        // Force an immediate renewal by reporting an out-of-date sequence.
        clock_poll(&table, token, fresh["revision"].as_u64(), 99).await;
    }
    let status = command(host, json!({"action":"status","target":0}))
        .await
        .unwrap();
    assert_eq!(status["screens"][0]["countdowns"][0]["number"], 2);
    let start = control(&status, &id, "start");
    let mut stale = start.clone();
    stale["playbackRevision"] = json!(crate::table::PLAYBACK_REVISION - 1);
    assert!(command(host, stale).await.is_err());
    let mut split = start.clone();
    split["countdown"]["targets"].as_array_mut().unwrap().pop();
    assert!(command(host, split).await.is_err());
    // Countdown commands update neither the picture nor display revision.
    // An earlier replacement approval must still be invalidated by Start.
    let (replace, _) = review(&table, &sample(), 0).await;
    let started = command(host, start.clone()).await.unwrap();
    assert!(command(host, replace).await.is_err());
    assert!(
        command(host, start).await.is_err(),
        "replays cannot restart a clock"
    );
    let end = &started["screens"][0]["countdowns"][0]["untilMs"];
    assert!(end.is_number());
    for (index, token) in [&first, &second].into_iter().enumerate() {
        let ack = started["screens"][index]["revision"].as_u64();
        let current = clock_poll(&table, token, ack, 0).await;
        assert_eq!(current["countdowns"]["seq"], 1);
        assert_eq!(&current["countdowns"]["layers"][0]["untilMs"], end);
        assert_eq!(current["revision"].as_u64(), ack);
    }
    let pause = control(&started, &id, "pause");
    let held = command(host, pause.clone()).await.unwrap();
    assert!(held["screens"][0]["countdowns"][0]["untilMs"].is_null());
    assert!(
        held["screens"][0]["countdowns"][0]["remainingMs"]
            .as_u64()
            .unwrap()
            < 90000
    );
    let resumed = command(host, control(&held, &id, "start")).await.unwrap();
    assert!(
        command(host, pause).await.is_err(),
        "a prior pause cannot stop a later resume"
    );
    let reset = command(host, control(&resumed, &id, "reset"))
        .await
        .unwrap();
    assert_eq!(reset["screens"][1]["countdowns"][0]["remainingMs"], 90000);
    let delayed = control(&reset, &id, "start");
    let blank = command(host, json!({"action":"blank","target":0}))
        .await
        .unwrap();
    assert!(blank["screens"][0].get("countdowns").is_none());
    assert!(command(host, delayed).await.is_err());
    table.close().await;
}
