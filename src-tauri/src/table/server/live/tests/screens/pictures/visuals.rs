use super::*;

async fn visual_poll(table: &Table, token: &str, ack: Value, seq: u64) -> Value {
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"ack":ack,"dimensions":[1280,720],"pages":1,"visualSeq":seq,"pointerSeq":999}),
        )
        .await,
    )
    .await
}

#[tokio::test]
async fn a_still_keeps_approved_visuals_and_fires_show_only_on_its_first_paint() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    let poll = |ack, seq| visual_poll(&table, &token, ack, seq);
    poll(Value::Null, 0).await;
    let mut scene = sample();
    scene["version"] = json!(5);
    scene["visualCues"] = json!([{
       "id":Uuid::new_v4().to_string(),"name":"GM-only guide","cueEvent":"show",
       "kind":"focus","center":[0.3,0.5],"radius":0.2,"durationMs":4000,"color":"#aa5500"
    }]);
    let mut input = json!({"action":"preview","scene":scene,"sceneVersion":5,"audioGroups":true,"visualCuesV1":true});
    let review = command(s, input.clone()).await.unwrap();
    input["action"] = json!("show");
    input["proof"] = review["preview"]["proof"].clone();
    input["scene"]["visualCues"][0]["radius"] = json!(0.4);
    assert!(command(s, input.clone()).await.is_err());
    input["scene"] = scene.clone();
    command(s, input).await.unwrap();
    let pending = poll(Value::Null, 0).await;
    assert_eq!(pending["state"], "present");
    assert!(pending["visual"].get("cue").is_none());
    let effect = poll(pending["revision"].clone(), 0).await;
    assert_eq!(effect["state"], "visual");
    assert_eq!(effect["visual"]["cue"]["radius"], 0.2);
    assert!(!effect.to_string().contains("GM-only guide"));
    let link = command(
        s,
        json!({"action":"editLive","sceneVersion":5,"audioGroups":true,"visualCuesV1":true}),
    )
    .await
    .unwrap();
    let update = |draft: &Value| {
        command(
            s,
            json!({"action":"updateLive","scene":draft,"proof":link["liveProof"],
        "sceneVersion":5,"audioGroups":true,"visualCuesV1":true}),
        )
    };
    scene["visualCues"][0]["center"] = json!([0.4, 0.3]);
    assert!(update(&scene).await.is_err());
    scene.as_object_mut().unwrap().remove("visualCues");
    assert!(update(&scene).await.is_err());
    // Losing the picture clears the overlay. A fresh paint of that same
    // revision cannot fire the Show trigger again.
    let recovered = poll(Value::Null, 1).await;
    assert_eq!(recovered["revision"], pending["revision"]);
    assert!(recovered["visual"].get("cue").is_none());
    let receipt = poll(recovered["revision"].clone(), 2).await;
    assert!(receipt["visual"].get("cue").is_none());
    let result = command(s, json!({"action":"status"})).await.unwrap();
    assert!(result.get("visualCue").is_none());
    assert_eq!(result["visualSeq"], 2);
    table.close().await;
}

#[tokio::test]
async fn public_turn_visual_waits_for_the_new_board_and_drops_superseded_turns() {
    use crate::storage::{Element, SaveElementInput};
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let poll = |ack, seq| visual_poll(&table, &token, ack, seq);
    poll(Value::Null, 0).await;
    let state = table.app.state::<AppState>();
    let encounter = state
        .create_element(
            "encounter",
            "Watch",
            Some(
                serde_json::from_value(json!({
                    "shared":true,"status":"running","round":1,"turn":0,"combatants":[
                        {"id":"first","name":"First","showOnScreen":true},
                        {"id":"next","name":"Next","showOnScreen":true},
                        {"id":"hidden","name":"Secret","showOnScreen":false}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let save = async |mut e: Element, turn: u8| {
        e.meta.extra.insert("turn".to_owned(), json!(turn));
        screen::save_scene_source(
            host.app.clone(),
            host.screen.clone(),
            None,
            SaveElementInput {
                id: e.meta.id,
                name: e.meta.name,
                tags: e.meta.tags,
                body: e.body,
                extra: Some(e.meta.extra),
                base_version: Some(e.version),
            },
        )
        .await
        .unwrap()
    };
    let mut scene = sample();
    scene["version"] = json!(5);
    scene["items"] = json!([{"id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0,0,1,1],"fit":"contain"}]);
    scene["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(),"name":"Private","cueEvent":"turn",
        "kind":"edge","icon":"star","durationMs":4000,"color":"#aa5500"
    }]);
    let mut show = json!({"action":"preview","scene":scene,"sceneVersion":5,"audioGroups":true,"visualCuesV1":true});
    let review = command(host, show.clone()).await.unwrap();
    show["action"] = json!("show");
    show["proof"] = review["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let first = poll(Value::Null, 0).await;
    let ack = poll(first["revision"].clone(), 0).await;
    assert!(ack["visual"].get("cue").is_none());
    let encounter = save(encounter, 1).await;
    let skipped = poll(first["revision"].clone(), 0).await;
    assert_ne!(first["revision"], skipped["revision"]);
    assert!(skipped["visual"].get("cue").is_none());
    // No paint of turn 1. The newer hidden turn must cancel its effect.
    let encounter = save(encounter, 2).await;
    let hidden = poll(skipped["revision"].clone(), 0).await;
    assert_ne!(skipped["revision"], hidden["revision"]);
    let ack = poll(
        hidden["revision"].clone(),
        hidden["visual"]["seq"].as_u64().unwrap(),
    )
    .await;
    assert!(ack["visual"].get("cue").is_none());
    let seq = hidden["visual"]["seq"].as_u64().unwrap();
    let mut encounter = save(encounter, 0).await;
    let visible = poll(hidden["revision"].clone(), seq).await;
    assert!(visible["visual"].get("cue").is_none());
    let effect = poll(visible["revision"].clone(), seq).await;
    assert_eq!(effect["visual"]["cue"]["icon"], "star");
    // Editing the current label redraws the board without announcing a turn.
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["screenName"] = json!("Updated");
    save(encounter, 0).await;
    let renamed = poll(
        visible["revision"].clone(),
        effect["visual"]["seq"].as_u64().unwrap(),
    )
    .await;
    let ack = poll(
        renamed["revision"].clone(),
        renamed["visual"]["seq"].as_u64().unwrap(),
    )
    .await;
    assert!(ack["visual"].get("cue").is_none());
    table.close().await;
}
