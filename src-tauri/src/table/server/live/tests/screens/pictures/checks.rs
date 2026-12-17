use super::*;
use crate::storage::{Element, SaveElementInput};

#[tokio::test]
async fn rejected_text_keeps_both_receipts_and_the_original_edit_proof() {
    let table = plain_table().await;
    let host = &table.served;
    let first = pair_display(host, &table.http, &table.origin).await;
    let second = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &first, None).await;
    poll_media(&table, &second, None).await;
    let mut scene = sample();
    let (show, _) = review(&table, &scene, 0).await;
    command(host, show).await.unwrap();
    let (a, b) = tokio::join!(paint(&table, 1, &first), paint(&table, 2, &second));
    let edit = command(host, json!({"action":"editLive","target":0}))
        .await
        .unwrap();
    assert_eq!(edit["sceneChecks"], true);
    let update = |draft: &Value, opt_in: bool| {
        command(
            host,
            json!({
                "action":"updateLive", "target":0, "sceneChecks":opt_in,
                "epoch":edit["epoch"], "revision":edit["revision"],
                "scene":draft, "proof":edit["liveProof"]
            }),
        )
    };
    scene["items"][0]["text"] = json!("1/");
    let gm = |input| {
        screen::library(
            host.app.clone(),
            Some(host.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let campaign = table.app.state::<AppState>().current_campaign().unwrap();
    let checks = gm(json!({"action":"checkScene","campaignId":campaign.id,"scene":scene}))
        .await
        .unwrap();
    assert_eq!(checks["issues"][0]["code"], "text");
    assert!(
        gm(json!({"action":"checkScene","campaignId":"stale","scene":scene}))
            .await
            .is_err()
    );
    assert!(update(&scene, false).await.is_err());
    let reply = update(&scene, true).await.unwrap();
    assert_eq!(reply["editRejected"]["itemId"], scene["items"][0]["id"]);
    assert_eq!(reply["editRejected"]["code"], "text");
    assert_eq!(reply["revision"], edit["revision"]);
    assert_eq!(reply["liveProof"], edit["liveProof"]);
    // A new poll without an ack would explicitly discard that TV's receipt.
    // Verify the exact previous revisions and approved frame keys in place.
    for (index, token, painted) in [(0, &first, &a), (1, &second, &b)] {
        assert_eq!(reply["screens"][index]["revision"], painted["revision"]);
        assert!(frame(&table, token, painted).await.status().is_success());
    }
    scene["items"][0]["text"] = json!("1/2");
    let (receipt, _, _) = tokio::join!(
        update(&scene, true),
        paint(&table, 1, &first),
        paint(&table, 2, &second)
    );
    let receipt = receipt.unwrap();
    assert!(receipt.get("editRejected").is_none());
    assert_ne!(receipt["liveProof"], edit["liveProof"]);
    scene["items"][0]["text"] = json!("1/");
    assert!(
        update(&scene, true).await.is_err(),
        "a stale proof cannot be recovered"
    );
    table.close().await;
}

#[tokio::test]
async fn rejected_battle_resize_keeps_both_receipts_until_zoom_corrects_the_grid() {
    let table = plain_table().await;
    let host = &table.served;
    let first = pair_display(host, &table.http, &table.origin).await;
    let second = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &first, None).await;
    poll_media(&table, &second, None).await;

    let (_, mut scene) = battle_scene(&table);
    let (show, _) = review(&table, &scene, 0).await;
    command(host, show).await.unwrap();
    let (a, b) = tokio::join!(paint(&table, 1, &first), paint(&table, 2, &second));
    let edit = command(host, json!({"action":"editLive","target":0}))
        .await
        .unwrap();
    let update = |draft: &Value, moving: bool| {
        command(
            host,
            json!({
                "action":"updateLive", "target":0, "sceneChecks":true, "moving":moving,
                "epoch":edit["epoch"], "revision":edit["revision"],
                "scene":draft, "proof":edit["liveProof"]
            }),
        )
    };

    // A subpixel frame rounds to zero. A 192 px frame fits the artwork
    // but shrinks an 8 px grid cell to 1.536 px, even after settling.
    for (width, moving, code) in [
        (0.0001, true, "layout"),
        (0.1, true, "grid"),
        (0.1, false, "grid"),
    ] {
        scene["items"][0]["rect"][2] = json!(width);
        let reply = update(&scene, moving).await.unwrap();
        assert_eq!(reply["editRejected"]["code"], code);
        assert_eq!(reply["editRejected"]["itemId"], scene["items"][0]["id"]);
        assert_eq!(reply["revision"], edit["revision"]);
        assert_eq!(reply["liveProof"], edit["liveProof"]);
        for (index, token, painted) in [(0, &first, &a), (1, &second, &b)] {
            assert_eq!(reply["screens"][index]["revision"], painted["revision"]);
            assert_eq!(reply["screens"][index]["display"], "showing");
            assert!(frame(&table, token, painted).await.status().is_success());
        }
    }

    scene["items"][0]["view"] = json!({"center":[0.5,0.5],"zoom":2});
    let (receipt, next_a, next_b) = tokio::join!(
        update(&scene, false),
        paint(&table, 1, &first),
        paint(&table, 2, &second)
    );
    let receipt = receipt.unwrap();
    assert!(receipt.get("editRejected").is_none());
    assert!(receipt["liveProof"].is_string());
    assert_ne!(receipt["liveProof"], edit["liveProof"]);
    assert_ne!(next_a["revision"], a["revision"]);
    assert_ne!(next_b["revision"], b["revision"]);
    assert_eq!(receipt["screens"][0]["revision"], next_a["revision"]);
    assert_eq!(receipt["screens"][1]["revision"], next_b["revision"]);
    table.close().await;
}

fn battle_scene(table: &Table) -> (Element, Value) {
    let state = table.app.state::<AppState>();
    let path = "assets/maps/arena.png";
    let file = table._folder.path().join(path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::new(1000, 500).save(file).unwrap();
    let create = |kind, name, fields| {
        state
            .create_element(kind, name, Some(serde_json::from_value(fields).unwrap()))
            .unwrap()
    };
    let map = create(
        "map",
        "Arena",
        json!({
            "shared":true,"image":path,"width":1000,"height":500,"grid":{"size":8}
        }),
    );
    let encounter = create(
        "encounter",
        "Duel",
        json!({
            "shared":true,"status":"running","turn":0,"battle":{"map":map.meta.id},
            "combatants":[
                {"id":"a","name":"Scout","pos":[62,31],"showOnScreen":true},
                {"id":"b","name":"Guard","pos":[65,31],"showOnScreen":true}
            ]
        }),
    );
    let mut scene = sample();
    scene["items"][0] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"battle","sourceId":encounter.meta.id,
        "rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    (encounter, scene)
}

#[tokio::test]
async fn revoking_a_remote_gm_during_a_rejected_edit_never_returns_a_continuation_proof() {
    use futures_util::FutureExt;
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let joined = table.seat("Editor").await;
    table.pair(&joined.token, "Editor", true);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", joined.token).parse().unwrap(),
    );
    let remote = |input| {
        let who = authed(host, &headers).ok().unwrap();
        screen::remote(
            host.clone(),
            &headers,
            who,
            json!({"input":playback_input(input)}),
        )
    };

    // The host owns the confirmed picture. A second GM may edit that
    // picture only for as long as the requesting seat remains authorised.
    let mut scene = sample();
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let original = paint(&table, 1, &tv).await;
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let edit = remote(json!({
        "action":"editLive", "epoch":status["epoch"], "revision":status["revision"]
    }))
    .await
    .ok()
    .unwrap()
    .0;
    scene["items"][0]["text"] = json!("1/");
    let attempt = || {
        remote(json!({
            "action":"updateLive", "sceneChecks":true, "epoch":edit["epoch"],
            "revision":edit["revision"], "proof":edit["liveProof"], "scene":scene
        }))
    };
    let rejected = attempt().await.ok().unwrap().0;
    assert_eq!(rejected["editRejected"]["code"], "text");
    assert_eq!(rejected["liveProof"], edit["liveProof"]);

    let request = attempt();
    tokio::pin!(request);
    {
        // Dispatch the authenticated command with the seat lock held.
        // The worker must reacquire that lock after the render refusal.
        let mut seats = host.players.lock().unwrap();
        assert!(request.as_mut().now_or_never().is_none());
        seats.get_mut(&joined.token).unwrap().gm = false;
    }
    let error = request
        .await
        .expect_err("a revoked GM received private status");
    assert_eq!(error.0, StatusCode::CONFLICT);
    assert_eq!(error.1, "GM access has been revoked.");
    let confirmed = command(host, json!({"action":"editLive"})).await.unwrap();
    assert_eq!(confirmed["revision"], original["revision"]);
    assert_eq!(confirmed["live"]["items"][0]["text"], "Meet at dawn");
    assert!(frame(&table, &tv, &original).await.status().is_success());
    table.close().await;
}

async fn save_source(table: &Table, element: Element) {
    screen::save_scene_source(
        table.served.app.clone(),
        table.served.screen.clone(),
        None,
        SaveElementInput {
            id: element.meta.id,
            name: element.meta.name,
            tags: element.meta.tags,
            body: element.body,
            extra: Some(element.meta.extra),
            base_version: Some(element.version),
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn withdrawing_a_battle_source_while_resizing_invalidates_the_pending_receipt() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let (mut encounter, mut scene) = battle_scene(&table);
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let original = paint(&table, 1, &tv).await;
    let edit = command(host, json!({"action":"editLive"})).await.unwrap();
    scene["items"][0]["rect"][2] = json!(0.6);
    let mut resize = Box::pin(command(
        host,
        json!({
            "action":"updateLive", "sceneChecks":true, "moving":true,
            "epoch":edit["epoch"], "revision":edit["revision"], "proof":edit["liveProof"], "scene":scene
        }),
    ));
    let pending = tokio::select! {
        result = &mut resize => panic!("Resize finished before paint: {result:?}"),
        next = poll_media(&table, &tv, original["revision"].as_u64()) => next
    };
    assert_ne!(pending["revision"], original["revision"]);
    assert!(frame(&table, &tv, &pending).await.status().is_success());
    // The TV has downloaded the new frame but has not acknowledged it.
    encounter.meta.extra.insert("shared".into(), json!(false));
    save_source(&table, encounter).await;
    let late = poll_media(&table, &tv, pending["revision"].as_u64()).await;
    assert_eq!(late["state"], "blank");
    assert!(resize.await.unwrap_err().contains("screen changed"));
    for old in [&original, &pending] {
        assert!(!frame(&table, &tv, old).await.status().is_success());
    }
    assert!(command(host, json!({"action":"editLive"})).await.is_err());
    assert!(
        command(host, json!({"action":"preview","scene":scene}))
            .await
            .is_err()
    );
    table.close().await;
}

#[tokio::test]
async fn battle_pans_preserve_the_linked_turn_highlight_and_never_replay_its_cue() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let poll = |ack| visuals::visual_poll(&table, &tv, ack, 0);
    poll(Value::Null).await;
    let (mut encounter, mut scene) = battle_scene(&table);
    scene["items"][0]["rect"][2] = json!(0.7);
    scene["items"][0]["view"] = json!({"center":[0.5,0.5],"zoom":2.0});
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.7,0,0.3,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    scene["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(),"name":"Private turn","cueEvent":"turn",
        "kind":"edge","icon":"star","durationMs":30000,"color":"#aa5500"
    }]);
    let (show, _) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let first = poll(Value::Null).await;
    poll(first["revision"].clone()).await;

    // Wait for the actual render before reporting a receipt. Keep visual
    // support on every poll so a transport reset cannot mimic a new cue.
    let paint_next = async |previous: &Value| {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let status = command(host, json!({"action":"status"})).await.unwrap();
                if status["display"] == "sending" {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let next = poll(previous["revision"].clone()).await;
        assert_ne!(next["revision"], previous["revision"]);
        assert!(frame(&table, &tv, &next).await.status().is_success());
        let ack = poll(next["revision"].clone()).await;
        (next, ack)
    };
    let pan = |edit: &Value, draft: &Value| {
        command(
            host,
            json!({
                "action":"updateLive","sceneChecks":true,"moving":true,"scene":draft,
                "epoch":edit["epoch"],"revision":edit["revision"],"proof":edit["liveProof"]
            }),
        )
    };
    let edit = command(host, json!({"action":"editLive"})).await.unwrap();
    scene["items"][0]["view"]["center"][0] = json!(0.45);
    let (before, (moved, _)) = tokio::join!(pan(&edit, &scene), paint_next(&first));
    let before = before.unwrap();
    assert_eq!(before["activeVisuals"], json!([]));

    encounter.meta.extra.insert("turn".into(), json!(1));
    let (_, (changed, effect)) = tokio::join!(save_source(&table, encounter), paint_next(&moved));
    assert_eq!(changed["visual"]["layers"], json!([]));
    assert_eq!(effect["visual"]["layers"][0]["cue"]["icon"], "star");
    assert!(
        pan(&before, &scene).await.is_err(),
        "the old proof survived the turn"
    );
    let fresh = command(host, json!({"action":"editLive"})).await.unwrap();
    assert_eq!(fresh["live"]["items"][0]["view"], scene["items"][0]["view"]);
    scene["items"][0]["view"]["center"][0] = json!(0.55);
    let (after, (moved_again, ack)) = tokio::join!(pan(&fresh, &scene), paint_next(&changed));
    assert_eq!(after.unwrap()["display"], "showing");
    assert_eq!(moved_again["keepVisuals"], true);
    for packet in [&moved_again, &ack] {
        assert_eq!(packet["visual"]["seq"], effect["visual"]["seq"]);
        assert_eq!(packet["visual"]["layers"], effect["visual"]["layers"]);
    }
    let (_, approved) = review(&table, &scene, 1).await;
    let pixels = frame(&table, &tv, &moved_again)
        .await
        .bytes()
        .await
        .unwrap();
    assert!(BASE64_STANDARD.encode(pixels) == approved);
    table.close().await;
}
