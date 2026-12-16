//! A visual audience follows the committed picture, including silent TVs.
use super::*;

async fn receive(table: &Table, token: &str, frame: &Value) -> Value {
    let mut input = json!({"pages":1,"dimensions":[1280,720],"ack":frame["revision"],
        "visualSeq":0,"pointerSeq":999,
        "playback":{"audio":true,"video":true}});
    let p = &frame["playback"]["current"];
    if !p.is_null() {
        input["playback"]["current"] = report(p, "playing");
    }
    read(request(&table.http, &table.origin, "poll", token, input).await).await
}

#[tokio::test]
async fn a_single_speaker_control_checks_the_picture_even_when_the_program_matches() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let tv = connect(&table, 1).await;
    let program = begin(&table, &tv, &scene, 1).await;
    let current = command(host, json!({"action":"status"})).await.unwrap();
    let mut adjust = json!({
        "action":"playback", "target":1, "presentationId":"before-the-split",
        "playback":{"op":"level", "id":program["id"], "seq":program["seq"], "value":0.25}
    });
    assert!(command(host, adjust.clone()).await.is_err());
    adjust["presentationId"] = current["presentationId"].clone();
    let updated = command(host, adjust).await.unwrap();
    assert_eq!(updated["playback"]["master"], 0.25);
    table.close().await;
}

#[tokio::test]
async fn two_visuals_one_speaker_and_one_trigger_even_on_retry() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let cue = Uuid::new_v4().to_string();
    scene["version"] = json!(5);
    scene["tracks"][0]["kind"] = json!("effect");
    scene["tracks"][0]["manual"] = json!(true);
    scene["tracks"][0]["loop"] = json!(false);
    scene["visualCues"] = json!([{
        "id":cue,"name":"GM secret","kind":"edge","color":"#aa4499","icon":"bell",
        "durationMs":4000,"trackId":scene["tracks"][0]["id"],
    }]);
    let mut legacy = scene["tracks"][0].clone();
    legacy["id"] = json!(Uuid::new_v4().to_string());
    legacy["loop"] = json!(true);
    let mut linked = scene["visualCues"][0].clone();
    linked["id"] = json!(Uuid::new_v4().to_string());
    linked["trackId"] = legacy["id"].clone();
    scene["tracks"].as_array_mut().unwrap().push(legacy);
    scene["visualCues"]
        .as_array_mut()
        .unwrap()
        .push(linked.clone());
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    let mut show = json!({"action":"preview","sceneVersion":5,"visualCuesV1":true,
        "audioGroups":true,"scene":scene,"target":0,"routing":{"audioTarget":1}});
    let preview = command(host, show.clone()).await.unwrap();
    show["action"] = json!("show");
    show["proof"] = preview["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let pending = poll(&table, &a, Value::Null, Value::Null).await;
    let speaker = poll(
        &table,
        &a,
        Value::Null,
        report(&pending["playback"]["pending"], "ready"),
    )
    .await;
    let silent = poll(&table, &b, Value::Null, Value::Null).await;
    assert_eq!(speaker["state"], "present");
    assert_eq!(silent["state"], "present");
    receive(&table, &a, &speaker).await;
    receive(&table, &b, &silent).await;
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let targets=status["screens"].as_array().unwrap().iter().map(|s|json!({
        "target":s["target"],"revision":s["revision"],"pairingRevision":s["pairingRevision"],"seq":s["visualSeq"]
    })).collect::<Vec<_>>();
    assert_eq!(status["screens"][0]["visualCues"][0]["speaker"], true);
    assert!(
        status["screens"][1]["visualCues"][0]
            .get("speaker")
            .is_none()
    );
    let mut trigger = json!({"action":"triggerVisual","epoch":status["epoch"],"revision":status["revision"],
        "presentationId":status["presentationId"],"requestId":"first","cueId":cue,
        "visualTargets":[targets[1]],"acceptByMs":status["nowMs"].as_u64().unwrap()+4000});
    assert!(
        command(host, trigger.clone())
            .await
            .unwrap_err()
            .contains("visual only")
    );
    trigger["visualTargets"] = json!(targets);
    assert!(
        status["screens"][0]["visualCues"][1]["unavailableSound"]
            .as_str()
            .unwrap()
            .contains("looping")
    );
    let mut looping = trigger.clone();
    looping["cueId"] = linked["id"].clone();
    assert!(
        command(host, looping)
            .await
            .unwrap_err()
            .contains("looping")
    );
    let accepted = command(host, trigger.clone()).await.unwrap();
    let retry = command(host, trigger).await.unwrap();
    assert_eq!(accepted["playback"]["seq"], retry["playback"]["seq"]);
    assert_eq!(accepted["visualSeq"], retry["visualSeq"]);
    let bell = receive(&table, &a, &speaker).await;
    let symbol = receive(&table, &b, &silent).await;
    assert_eq!(bell["state"], "present");
    assert_eq!(symbol["state"], "visual");
    assert_eq!(symbol["visual"]["cue"]["icon"], "bell");
    assert_eq!(bell["visual"]["startMs"], symbol["visual"]["startMs"]);
    assert_eq!(
        bell["playback"]["current"]["tracks"][0]["triggerMs"],
        symbol["visual"]["startMs"]
    );
    assert!(symbol.get("playback").is_none());
    assert!(!symbol.to_string().contains("GM secret"));
    assert!(!symbol.to_string().contains(&cue));
    table.close().await;
}
