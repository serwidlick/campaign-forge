use super::*;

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
            "shared":true,"battle":{"map":map.meta.id},
            "combatants":[{"id":"a","name":"Scout","pos":[62,31]}]
        }),
    );
    let mut scene = sample();
    scene["items"][0] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"battle","sourceId":encounter.meta.id,
        "rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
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
