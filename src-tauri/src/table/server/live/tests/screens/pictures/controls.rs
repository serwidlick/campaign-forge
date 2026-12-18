use super::*;

#[tokio::test]
async fn controls_continue_a_confirmed_show_and_bind_its_private_review() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let mut scene = sample();
    scene["items"][0]["kind"] = json!("progress");
    scene["items"][0]["text"] = json!("Alarm");
    scene["items"][0]["progress"] = json!({"value":2, "total":6});
    scene["items"][1]["kind"] = json!("text");
    scene["items"][1]["text"] = json!("The beacon is lit");
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let original = paint(&table, 1, &tv).await;
    let edit = command(host, json!({"action":"editLive","sceneControls":true}))
        .await
        .unwrap();
    assert_eq!(edit["sceneControls"], true);
    assert_eq!(edit["sceneId"], "");
    let mut change = json!({
        "action":"updateLive", "sceneControls":true, "proof":edit["liveProof"],
        "epoch":edit["epoch"], "revision":edit["revision"], "scene":scene
    });
    change["scene"]["items"][0]["progress"]["value"] = json!(3);
    let mut mixed = change.clone();
    mixed["scene"]["items"][0]["rect"][2] = json!(0.8);
    assert!(command(host, mixed.clone()).await.is_err());
    mixed["sceneControls"] = json!(false);
    assert!(
        command(host, mixed).await.is_err(),
        "a narrow proof cannot open the old editor"
    );
    assert!(frame(&table, &tv, &original).await.status().is_success());
    let (reply, updated) = tokio::join!(command(host, change.clone()), paint(&table, 1, &tv));
    let status = reply.unwrap();
    assert_eq!(status["presentationId"], edit["presentationId"]);
    assert_ne!(status["liveProof"], edit["liveProof"]);
    assert!(command(host, change.clone()).await.is_err());
    change["proof"] = status["liveProof"].clone();
    change["revision"] = status["revision"].clone();
    change["scene"]["items"][1]["hidden"] = json!(false);
    assert!(
        command(host, change.clone()).await.is_err(),
        "a reveal needs a private review"
    );
    change["action"] = json!("previewLive");
    let preview = command(host, change.clone()).await.unwrap();
    assert_eq!(preview["revision"], status["revision"]);
    assert!(frame(&table, &tv, &updated).await.status().is_success());
    change["action"] = json!("updateLive");
    change["reviewProof"] = preview["preview"]["proof"].clone();
    let mut changed = change.clone();
    changed["scene"]["items"][0]["hidden"] = json!(true);
    assert!(
        command(host, changed).await.is_err(),
        "an atomic swap needs its own approval"
    );
    let (reply, painted) = tokio::join!(command(host, change), paint(&table, 1, &tv));
    assert_eq!(reply.unwrap()["presentationId"], edit["presentationId"]);
    let bytes = frame(&table, &tv, &painted).await.bytes().await.unwrap();
    assert!(BASE64_STANDARD.encode(bytes) == preview["preview"]["data"]);
    table.close().await;
}

#[tokio::test]
async fn date_layers_follow_checked_local_and_joined_edits_without_replacing_the_show() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let other = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &tv, None).await;
    poll_media(&table, &other, None).await;
    let gm = table.seat("Calendar editor").await;
    table.pair(&gm.token, "Calendar editor", true);
    let state = table.app.state::<AppState>();
    let calendar = |day: u8| {
        json!({
            "today":{"day":day,"month":1,"year":57},
            "months":[{"name":"Frost","days":30}]
        })
    };
    let campaign = state
        .update_campaign(
            None,
            None,
            Some(serde_json::from_value(json!({"calendar":calendar(2)})).unwrap()),
        )
        .unwrap();
    let event = state
        .create_element(
            "event",
            "Snowfall",
            Some(
                serde_json::from_value(json!({
                    "when":{"day":6,"month":1,"year":57}
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut scene = sample();
    let id = scene["items"][0]["id"].as_str().unwrap().to_string();
    scene["items"][0]["kind"] = json!("date");
    scene["items"][0]["text"] = Value::Null;
    scene["items"][0]["sourceId"] = json!(event.meta.id);
    let preview = command(host, json!({"action":"preview","scene":scene}))
        .await
        .unwrap();
    assert_eq!(
        preview["preview"]["reviewRequired"], true,
        "a formerly private event needs review"
    );
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    paint(&table, 1, &tv).await;
    let (other_show, _) = review(&table, &sample(), 2).await;
    command(host, other_show).await.unwrap();
    let unchanged = paint(&table, 2, &other).await;
    let status = || command(host, json!({"action":"status"}));
    let initial = status().await.unwrap();
    assert_eq!(initial["dateLabels"][&id], "Snowfall\nIn 4 days");
    let patch = |day: u8| {
        json!({
            "campaignId":campaign.id, "expected":{"calendar":calendar(day)},"extra":{"calendar":calendar(day+1)}
        })
    };
    let (saved, _) = tokio::join!(
        performance::gm(&table, &gm.token, "patch_campaign", patch(2)),
        paint(&table, 1, &tv)
    );
    assert_eq!(saved["calendar"], calendar(3));
    let after = status().await.unwrap();
    assert_eq!(after["presentationId"], initial["presentationId"]);
    assert_eq!(after["dateLabels"][&id], "Snowfall\nIn 3 days");
    let local = |data| {
        screen::patch_campaign(
            host.app.clone(),
            host.screen.clone(),
            None,
            serde_json::from_value(data).unwrap(),
        )
    };
    assert!(local(patch(2)).await.is_err());
    assert_eq!(status().await.unwrap()["revision"], after["revision"]);
    let (reply, _) = tokio::join!(local(patch(3)), paint(&table, 1, &tv));
    assert_eq!(reply.unwrap().extra["calendar"], calendar(4));
    assert_eq!(
        status().await.unwrap()["dateLabels"][&id],
        "Snowfall\nIn 2 days"
    );
    let event_save = json!({"id":event.meta.id,"name":event.meta.name,"body":event.body,
        "extra":{"when":{"day":5,"month":1,"year":57}},"baseVersion":event.version});
    let (_, painted) = tokio::join!(
        performance::gm(&table, &gm.token, "save_element", event_save),
        paint(&table, 1, &tv)
    );
    assert!(painted.get("dateLabels").is_none());
    let final_status = status().await.unwrap();
    assert_eq!(final_status["dateLabels"][&id], "Snowfall\nIn 1 day");
    assert_eq!(final_status["presentationId"], initial["presentationId"]);
    // The calendar file commit survives an invalid or unavailable render.
    let mut invalid = patch(4);
    invalid["extra"]["calendar"]["months"] = json!([]);
    assert!(local(invalid).await.is_ok());
    let failed = status().await.unwrap();
    assert_eq!(failed["failed"], true);
    assert!(failed.get("retryPaint").is_none());
    assert!(command(host, json!({"action":"retryPaint"})).await.is_err());
    assert!(failed["presentationId"].is_null());
    assert_eq!(poll_media(&table, &other, None).await, unchanged);
    table.close().await;
}

// A version-checked change of the date is intentional. A different title
// can disclose private notes and still requires a fresh player preview.
#[tokio::test]
async fn renaming_a_displayed_event_never_approves_a_new_countdown_label() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let gm = table.seat("Timeline editor").await;
    table.pair(&gm.token, "Timeline editor", true);
    let state = table.app.state::<AppState>();
    state
        .update_campaign(
            None,
            None,
            Some(
                serde_json::from_value(json!({"calendar":{
                    "today":{"day":2,"month":1,"year":57},
                    "months":[{"name":"Frost","days":30}]
                }}))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut event = state
        .create_element(
            "event",
            "Ferry",
            Some(
                serde_json::from_value(json!({
                    "when":{"year":57, "month":1, "day":6}
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut scene = sample();
    let layer = &mut scene["items"][0];
    layer["kind"] = json!("date");
    layer["text"] = Value::Null;
    layer["sourceId"] = json!(event.meta.id);
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let before = paint(&table, 1, &tv).await;
    event.meta.name = "Ferry ambush".into();
    let saved = encounter_save::save(&table, &gm.token, event).await;
    assert_eq!(saved.meta.name, "Ferry ambush");
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    assert!(!frame(&table, &tv, &before).await.status().is_success());
    let status = command(host, json!({"action":"status"})).await.unwrap();
    assert_eq!(status["failed"], true);
    assert!(status.get("dateLabels").is_none());
    table.close().await;
}

#[tokio::test]
async fn advancing_a_turn_cannot_publish_an_indirect_pin_in_the_same_save() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    let (mut encounter, mut scene) = checks::battle_scene(&table);
    encounter.meta.extra.insert("shared".into(), json!(false));
    let mut encounter = encounter_save::save(&table, &gm.token, encounter).await;
    let map_id = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    let mut map = table.app.state::<AppState>().read_element(map_id).unwrap();
    map.meta.extra.insert(
        "pins".into(),
        json!([{
            "x":250,"y":100,"shared":true,"element":encounter.meta.id
        }]),
    );
    encounter_save::save(&table, &gm.token, map).await;
    scene["items"][0]["kind"] = json!("map");
    scene["items"][0]["sourceId"] = json!(map_id);
    scene["items"][0]["annotations"]["pins"] = json!(true);
    let (show, hidden) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let before = paint(&table, 1, &tv).await;
    encounter.meta.extra.insert("shared".into(), json!(true));
    encounter.meta.extra.insert("turn".into(), json!(1));
    encounter_save::save(&table, &gm.token, encounter).await;
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    assert!(!frame(&table, &tv, &before).await.status().is_success());
    let (_, visible) = review(&table, &scene, 1).await;
    assert!(hidden != visible);
    table.close().await;
}

#[tokio::test]
async fn anonymous_battles_allow_turn_saves_and_unconfirmed_receipts_can_be_retried_once() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    let (mut encounter, scene) = checks::battle_scene(&table);
    for row in encounter
        .meta
        .extra
        .get_mut("combatants")
        .unwrap()
        .as_array_mut()
        .unwrap()
    {
        row["showOnScreen"] = json!(false);
    }
    let mut encounter = encounter_save::save(&table, &gm.token, encounter).await;
    let id = encounter.meta.id.clone();
    let (show, _) = review(&table, &scene, 1).await;
    let initial = command(host, show).await.unwrap();
    let first = paint(&table, 1, &tv).await;
    assert!(first.get("turnRosters").is_none());
    let status = || command(host, json!({"action":"status"}));
    let shown = status().await.unwrap();
    assert_eq!(
        shown["turnRosters"][&id],
        json!({"names":[],"current":null,"running":true,"canStart":false,"canNext":false,"canPrevious":false})
    );
    assert!(shown.get("retryPaint").is_none());

    encounter.meta.extra.insert("turn".into(), json!(1));
    let saved = encounter_save::save(&table, &gm.token, encounter).await;
    let pending = poll_media(&table, &tv, first["revision"].as_u64()).await;
    assert_ne!(first["revision"], pending["revision"]);
    let original = frame(&table, &tv, &pending).await.bytes().await.unwrap();
    let current = status().await.unwrap();
    assert_eq!(current["retryPaint"], true);
    let retry =
        json!({"action":"retryPaint","revision":current["revision"],"epoch":current["epoch"]});
    assert!(
        command(host, json!({"action":"retryPaint","target":0}))
            .await
            .is_err()
    );
    let resent = command(host, retry.clone()).await.unwrap();
    assert_eq!(resent["presentationId"], initial["presentationId"]);
    assert_ne!(resent["revision"], current["revision"]);
    assert!(command(host, retry).await.is_err());
    assert!(!frame(&table, &tv, &pending).await.status().is_success());
    let painted = paint(&table, 1, &tv).await;
    assert_eq!(
        original,
        frame(&table, &tv, &painted).await.bytes().await.unwrap()
    );
    assert_eq!(
        table
            .app
            .state::<AppState>()
            .read_element(&id)
            .unwrap()
            .version,
        saved.version
    );
    assert!(command(host, json!({"action":"retryPaint"})).await.is_err());

    // Only the TV can confirm a receipt. A retry already in transit must
    // lose to Blank, even before the next receipt reaches the host.
    let mut encounter = saved;
    encounter.meta.extra.insert("turn".into(), json!(0));
    encounter_save::save(&table, &gm.token, encounter).await;
    let current = status().await.unwrap();
    assert_eq!(current["retryPaint"], true);
    command(host, json!({"action":"blank"})).await.unwrap();
    assert!(
        command(
            host,
            json!({"action":"retryPaint","revision":current["revision"],"epoch":current["epoch"]})
        )
        .await
        .is_err()
    );
    assert!(command(host, json!({"action":"retryPaint"})).await.is_err());
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn running_turn_board_can_lose_all_labels_but_new_presentations_still_require_one() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    let (mut encounter, mut scene) = checks::battle_scene(&table);
    let rows = encounter.meta.extra.get_mut("combatants").unwrap();
    rows[0]["screenName"] = json!("Pathfinder");
    rows[1]["showOnScreen"] = json!(false);
    let mut encounter = encounter_save::save(&table, &gm.token, encounter).await;
    let id = encounter.meta.id.clone();
    scene["items"][0]["kind"] = json!("initiative");
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    paint(&table, 1, &tv).await;
    let status = || command(host, json!({"action":"status"}));
    let shown = status().await.unwrap();
    assert_eq!(
        shown["turnRosters"][&id],
        json!({"names":["Pathfinder"],"current":0,"running":true,"canStart":false,"canNext":false,"canPrevious":false})
    );
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["showOnScreen"] = json!(false);
    let (_, painted) = tokio::join!(
        encounter_save::save(&table, &gm.token, encounter),
        paint(&table, 1, &tv)
    );
    assert!(painted.get("turnRosters").is_none());
    assert_eq!(
        status().await.unwrap()["turnRosters"][&id],
        json!({"names":[],"current":null,"running":true,"canStart":false,"canNext":false,"canPrevious":false})
    );
    assert!(
        command(host, json!({"action":"preview","scene":scene}))
            .await
            .is_err()
    );
    table.close().await;
}

// Steps use the same grant as other compact controls, with no candidate
// data for a client to smuggle into private rows or calendar settings.
fn step(edit: &Value, scene: &Value, index: usize, kind: &str) -> Value {
    json!({
        "action":"updateLive", "sceneControls":true, "proof":edit["liveProof"],
        "epoch":edit["epoch"], "revision":edit["revision"], "scene":scene,
        "sceneStep":{"kind":kind, "id":scene["items"][index]["id"]}
    })
}

#[tokio::test]
async fn steps_follow_only_the_confirmed_show_and_leave_authored_sources_untouched() {
    let table = plain_table().await;
    let host = &table.served;
    let first = pair_display(host, &table.http, &table.origin).await;
    let second = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &first, None).await;
    poll_media(&table, &second, None).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    let state = table.app.state::<AppState>();
    let calendar = json!({
        "today":{"day":30,"month":1,"year":1},
        "months":[{"name":"Frost","days":30}]
    });
    let campaign = state
        .update_campaign(
            None,
            None,
            Some(serde_json::from_value(json!({"calendar":calendar})).unwrap()),
        )
        .unwrap();
    let (mut encounter, mut layout) = checks::battle_scene(&table);
    encounter
        .meta
        .extra
        .insert("status".into(), json!("planned"));
    encounter.meta.extra.insert("round".into(), json!(0));
    let encounter = encounter_save::save(&table, &gm.token, encounter).await;
    let id = &encounter.meta.id;
    let annotations = crate::storage::scenes::MapAnnotations::default();
    layout["items"][0]["rect"] = json!([0, 0, 0.5, 1]);
    layout["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":id,
        "rect":[0.5,0,0.5,0.5],"fit":"contain","annotations":annotations
    });
    layout["items"]
        .as_array_mut()
        .unwrap()
        .resize(4, Value::Null);
    layout["items"][2] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"date","rect":[0.5,0.5,0.5,0.25],
        "fit":"contain","annotations":annotations
    });
    layout["items"][3] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"progress","rect":[0.5,0.75,0.5,0.25],
        "fit":"contain","annotations":annotations,"progress":{"value":1,"total":6}
    });
    let date = layout["items"][2]["id"].as_str().unwrap();
    for target in [1, 2] {
        let (show, _) = review(&table, &layout, target).await;
        command(host, show).await.unwrap();
    }
    let (_, untouched) = tokio::join!(paint(&table, 1, &first), paint(&table, 2, &second));
    let edit = || command(host, json!({"action":"editLive","sceneControls":true}));
    let initial = edit().await.unwrap();
    assert_eq!(initial["sceneSteps"], true);
    assert_eq!(initial["turnRosters"][id]["canStart"], true);
    assert_eq!(initial["canAdvanceDay"], true);
    let scene = &initial["live"];
    let start = step(&initial, scene, 0, "start");
    let mut mixed = start.clone();
    mixed["scene"]["items"][3]["progress"]["value"] = json!(3);
    let mut unscoped = start.clone();
    unscoped["sceneControls"] = json!(false);
    let mut unknown = start.clone();
    unknown["sceneStep"]["id"] = json!(Uuid::new_v4().to_string());
    for invalid in [
        mixed,
        unscoped,
        unknown,
        step(&initial, scene, 2, "start"),
        step(&initial, scene, 0, "day"),
        step(&initial, scene, 0, "next"),
    ] {
        assert!(command(host, invalid).await.is_err());
    }
    let send = async |input| {
        let (result, _) = tokio::join!(command(host, input), paint(&table, 1, &first));
        let status = result.unwrap();
        assert_eq!(status["presentationId"], initial["presentationId"]);
        status
    };
    let started = send(start.clone()).await;
    assert!(command(host, start).await.is_err());
    assert_eq!(started["turnRosters"][id]["current"], 0);
    assert_eq!(started["turnRosters"][id]["canPrevious"], false);
    let next = send(step(&started, scene, 1, "next")).await;
    assert_eq!(next["turnRosters"][id]["current"], 1);
    let day = send(step(&next, scene, 2, "day")).await;
    assert_eq!(day["dateLabels"][date], "1 Frost 2");
    assert_eq!(day["turnRosters"][id]["current"], 1);
    let recovered = command(host, json!({"action":"readLive"})).await.unwrap();
    assert_eq!(recovered["live"], *scene);
    assert!(recovered["live"].get("sceneStep").is_none());
    let mut progress = step(&day, scene, 0, "next");
    progress.as_object_mut().unwrap().remove("sceneStep");
    progress["scene"]["items"][3]["progress"]["value"] = json!(2);
    let changed = send(progress.clone()).await;
    assert_eq!(changed["dateLabels"][date], "1 Frost 2");
    assert_eq!(changed["turnRosters"][id]["current"], 1);
    let back = send(step(&changed, &progress["scene"], 0, "previous")).await;
    assert_eq!(back["turnRosters"][id]["current"], 0);
    assert_eq!(back["dateLabels"][date], "1 Frost 2");
    assert_eq!(state.read_element(id).unwrap().version, encounter.version);
    assert_eq!(
        state.current_campaign().unwrap().extra["calendar"],
        calendar
    );
    let other = command(host, json!({"action":"status","target":2}))
        .await
        .unwrap();
    assert_eq!(other["turnRosters"][id]["canStart"], true);
    assert_eq!(other["dateLabels"][date], "30 Frost 1");
    assert_eq!(poll_media(&table, &second, None).await, untouched);
    // Polling without an acknowledgement puts the second TV back in
    // "sending". Confirm the same frame so the next paint waits for the save.
    assert_eq!(paint(&table, 2, &second).await, untouched);

    // A real editor save is authoritative for the edited source only.
    let mut update = encounter.clone();
    update.meta.extra.insert("status".into(), json!("running"));
    update.meta.extra.insert("turn".into(), json!(1));
    update.meta.extra.insert("round".into(), json!(1));
    let (_, _, _) = tokio::join!(
        encounter_save::save(&table, &gm.token, update),
        paint(&table, 1, &first),
        paint(&table, 2, &second)
    );
    let after = edit().await.unwrap();
    assert_eq!(after["turnRosters"][id]["current"], 1);
    assert_eq!(after["dateLabels"][date], "1 Frost 2");
    let patch = json!({"campaignId":campaign.id, "expected":{"calendar":calendar},
        "extra":{"calendar":{"today":{"day":2,"month":1,"year":2},"months":calendar["months"]}}});
    let (_, _, _) = tokio::join!(
        performance::gm(&table, &gm.token, "patch_campaign", patch),
        paint(&table, 1, &first),
        paint(&table, 2, &second)
    );
    let fresh = edit().await.unwrap();
    assert_eq!(fresh["dateLabels"][date], "2 Frost 2");
    let last = send(step(&fresh, &fresh["live"], 2, "day")).await;
    assert_eq!(last["dateLabels"][date], "3 Frost 2");
    command(host, json!({"action":"blank"})).await.unwrap();
    assert!(
        command(host, step(&last, &fresh["live"], 2, "day"))
            .await
            .is_err()
    );
    let (show, _) = review(&table, &layout, 1).await;
    command(host, show).await.unwrap();
    paint(&table, 1, &first).await;
    let restarted = edit().await.unwrap();
    assert_eq!(restarted["dateLabels"][date], "2 Frost 2");
    assert_ne!(restarted["presentationId"], initial["presentationId"]);
    table.close().await;
}

#[tokio::test]
async fn temporary_turn_checks_the_exact_source_and_only_announces_a_new_public_row() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    let poll = |ack, seq| visuals::visual_poll(&table, &tv, ack, seq);
    poll(Value::Null, 0).await;
    let state = table.app.state::<AppState>();
    let mut encounter = state
        .create_element(
            "encounter",
            "Watch",
            Some(
                serde_json::from_value(json!({
                    "status":"running","turn":0,"round":1,"combatants":[
                        {"id":"a","name":"First","showOnScreen":true},
                        {"id":"b","name":"Hidden","showOnScreen":false},
                        {"id":"c","name":"Down","showOnScreen":true,"down":true},
                        {"id":"d","name":"Guide","showOnScreen":true}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut layout = sample();
    layout["items"][0]["kind"] = json!("initiative");
    layout["items"][0]["text"] = Value::Null;
    layout["items"][0]["sourceId"] = json!(encounter.meta.id);
    layout["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(),"name":"Turn","cueEvent":"turn",
        "kind":"edge","icon":"star","durationMs":4000,"color":"#aa5500"
    }]);
    let (show, _) = review(&table, &layout, 1).await;
    command(host, show).await.unwrap();
    let first = poll(Value::Null, 0).await;
    poll(first["revision"].clone(), 0).await;
    let edit = || command(host, json!({"action":"editLive","sceneControls":true}));
    let stale = edit().await.unwrap();
    // HP is private, so there is no new receipt. Even so, the old step
    // grant must not advance a newly saved encounter.
    encounter.meta.extra.get_mut("combatants").unwrap()[1]["hp"] = json!(4);
    let saved = encounter_save::save(&table, &gm.token, encounter).await;
    assert!(
        command(host, step(&stale, &stale["live"], 0, "next"))
            .await
            .is_err()
    );
    let initial = edit().await.unwrap();
    assert_eq!(initial["revision"], stale["revision"]);
    let advance = async |before: &Value| {
        let mut intent = step(before, &initial["live"], 0, "next");
        intent["sceneChecks"] = json!(true);
        let receipt = async {
            let status = || command(host, json!({"action":"status"}));
            while status().await.unwrap()["display"] != "sending" {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let next = poll(before["revision"].clone(), 0).await;
            assert_eq!(next["visual"]["layers"], json!([]));
            poll(
                next["revision"].clone(),
                next["visual"]["seq"].as_u64().unwrap(),
            )
            .await
        };
        let (reply, painted) = tokio::join!(
            command(host, intent),
            tokio::time::timeout(Duration::from_secs(6), receipt)
        );
        (reply.unwrap(), painted.unwrap())
    };
    let (hidden, ack) = advance(&initial).await;
    assert!(hidden["turnRosters"][&saved.meta.id]["current"].is_null());
    assert!(!hidden.to_string().contains("Hidden"));
    assert!(ack["visual"]["layers"].is_null() || ack["visual"]["layers"] == json!([]));
    let (guide, ack) = advance(&hidden).await;
    assert_eq!(guide["turnRosters"][&saved.meta.id]["current"], 2);
    assert_eq!(ack["visual"]["layers"][0]["cue"]["icon"], "star");
    assert_eq!(
        state.read_element(&saved.meta.id).unwrap().version,
        saved.version
    );
    table.close().await;
}
