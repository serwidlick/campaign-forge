use super::*;

#[tokio::test]
async fn a_revoked_card_clears_without_dropping_the_playing_picture() {
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let poll = async |ack: Value, seq: u64| {
        read(request(&table.http, &table.origin, "poll", &token,
            json!({"ack":ack,"dimensions":[1280,720],"pages":1,"visualSeq":seq,"visualLayers":[],"pointerSeq":999})
        ).await).await
    };
    poll(Value::Null, 0).await;
    let gm = |input| {
        screen::library(
            host.app.clone(),
            Some(host.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(32, 32)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    let image = gm(json!({"action":"import","name":"Private.jpg","data":BASE64_STANDARD.encode(bytes.get_ref())})).await.unwrap();
    let mut scene = sample();
    let id = Uuid::new_v4().to_string();
    scene["visualCues"] = json!([{
        "id":id, "kind":"image", "sourceId":image["id"], "placement":"left",
        "durationMs":8000, "name":"Secret notes", "color":"#00AAAA"
    }]);
    let preview = json!({"action":"preview","scene":scene,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let mut show = preview.clone();
    show["action"] = json!("show");
    show["proof"] = command(host, preview.clone()).await.unwrap()["preview"]["proof"].clone();
    let approved = gm(
        json!({"action":"approve","id":image["id"],"approved":true,"revision":image["revision"]}),
    )
    .await
    .unwrap();
    assert!(
        command(host, show.clone()).await.is_err(),
        "changing a card needs a fresh review"
    );
    show["proof"] = command(host, preview).await.unwrap()["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let base = poll(Value::Null, 0).await;
    let revision = &base["revision"];
    assert_eq!(base["visual"]["layers"], json!([]));
    poll(revision.clone(), 0).await;
    let trigger = async || {
        let status = command(host, json!({"action":"status"})).await.unwrap();
        let screen = &status["screens"][0];
        command(host,json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":"triggerVisual","cueId":id,"requestId":Uuid::new_v4().to_string(),
            "presentationId":screen["presentationId"],"acceptByMs":status["nowMs"].as_u64().unwrap()+3000,
            "visualTargets":[{"target":1,"seq":screen["visualSeq"],"pairingRevision":screen["pairingRevision"],"revision":revision}]
        })).await
    };
    trigger().await.unwrap();
    let card = poll(revision.clone(), 0).await;
    assert_eq!(&card["revision"], revision);
    let payload = &card["visual"]["layers"][0]["cue"];
    assert_eq!(payload["kind"], "image");
    assert!(payload.get("data").is_none());
    for private in ["name", "id", "sourceId", "trackId"] {
        assert!(payload.get(private).is_none());
    }
    let seq = card["visual"]["seq"].as_u64().unwrap();
    assert_eq!(payload["visualSeq"], seq);
    let image_for_tv = |play: u64| {
        request(
            &table.http,
            &table.origin,
            "frame",
            &token,
            json!({"frame":base["frame"],"revision":revision,"visualSeq":play}),
        )
    };
    assert_eq!(image_for_tv(seq + 1).await.status(), 409);
    let response = image_for_tv(seq).await;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "image/png");
    let bytes = response.bytes().await.unwrap();
    assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let address = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":status["epoch"], "target":1, "pairingRevision":status["pairingRevision"]});
    let watch = screen::watch_screen(
        host.app.clone(),
        host.screen.clone(),
        None,
        serde_json::from_value(address.clone()).unwrap(),
    )
    .await
    .unwrap();
    let effect = &watch["output"]["visual"]["layers"][0];
    assert_eq!(effect["cue"]["visualSeq"], seq);
    assert!(effect["cue"].get("data").is_none());
    assert_eq!(effect["startMs"], card["visual"]["layers"][0]["startMs"]);
    assert_eq!(effect["endMs"], card["visual"]["layers"][0]["endMs"]);
    let asset = || {
        let mut input = address.clone();
        input["visualSeq"] = json!(seq);
        input["revision"] = revision.clone();
        screen::read_asset(host.app.clone(), host.screen.clone(), None, input)
    };
    assert_eq!(asset().await.unwrap(), bytes);
    gm(json!({"action":"approve","id":image["id"],"approved":false,"revision":approved["revision"]})).await.unwrap();
    assert!(asset().await.is_err());
    assert_eq!(image_for_tv(seq).await.status(), 409);
    let clear = poll(revision.clone(), seq).await;
    assert_eq!(clear["state"], "visual");
    assert_eq!(clear["visual"]["layers"], json!([]));
    assert!(trigger().await.is_err());
    let after = command(host, json!({"action":"status"})).await.unwrap();
    assert_eq!(after["display"], "showing");
    assert_eq!(&after["revision"], revision);
    table.close().await;
}

// A pointer-only fast reply carries no visual field at all.
fn assert_no_visual(reply: &Value) {
    if reply["state"] == "pointer" {
        assert!(reply.get("visual").is_none());
    } else {
        assert_eq!(reply["visual"]["layers"], json!([]));
    }
}

pub(super) async fn visual_poll(table: &Table, token: &str, ack: Value, seq: u64) -> Value {
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"ack":ack,"dimensions":[1280,720],"pages":1,"visualSeq":seq,"visualLayers":[],"pointerSeq":999}),
        )
        .await,
    )
    .await
}

#[tokio::test]
async fn installed_display_reads_twelve_large_cards_outside_the_control_poll() {
    use crate::table::receiver::{Action, Receiver};
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let tv = Receiver::default();
    let post = |action, body| tv.request(&table.origin, &[], action, body, Some(&token));
    let gm = |input| {
        screen::library(
            host.app.clone(),
            Some(host.screen.clone()),
            None,
            playback_input(input),
        )
    };
    // A deterministic, incompressible source makes the inline equivalent
    // exceed the installed bridge's 4 MiB control response limit.
    let mut seed = 37_u32;
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_fn(336, 336, |_, _| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let [_, r, g, b] = seed.to_le_bytes();
        image::Rgb([r, g, b])
    })
    .write_to(&mut png, image::ImageFormat::Png)
    .unwrap();
    let image = gm(json!({"action":"import","name":"Private card","data":BASE64_STANDARD.encode(png.get_ref())})).await.unwrap();
    gm(json!({"action":"approve","id":image["id"],"revision":image["revision"],"approved":true}))
        .await
        .unwrap();
    let group = Uuid::new_v4().to_string();
    let mut scene = sample();
    scene["visualCueGroups"] = json!([{"id":group, "mode":"together", "name":"Private group"}]);
    scene["visualCues"] = Value::Array((1..=12).map(|n|json!({
        "id":Uuid::new_v4().to_string(),"groupId":group, "kind":"image", "sourceId":image["id"],
        "placement":"left", "durationMs":30000,"name":format!("Private {n}"),"color":"#0055BB"
    })).collect());
    visual_poll(&table, &token, Value::Null, 0).await;
    let mut show = json!({"action":"preview","scene":scene});
    show["proof"] = command(host, show.clone()).await.unwrap()["preview"]["proof"].clone();
    show["action"] = json!("show");
    command(host, show).await.unwrap();
    let base = visual_poll(&table, &token, Value::Null, 0).await;
    let rev = &base["revision"];
    visual_poll(&table, &token, rev.clone(), 0).await;
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let screen = &status["screens"][0];
    command(host,json!({"action":"triggerVisual","groupId":group,"requestId":Uuid::new_v4().to_string(),
        "presentationId":screen["presentationId"],"acceptByMs":status["nowMs"].as_u64().unwrap()+5000,
        "visualTargets":[{"target":1,"seq":screen["visualSeq"],"pairingRevision":screen["pairingRevision"],"revision":rev}]
    })).await.unwrap();
    let packet = post(Action::Poll, json!({"ack":rev,"dimensions":[1280,720],"pages":1,"visualSeq":0,"visualLayers":[],"pointerSeq":999})).await.unwrap();
    assert_eq!(&packet[..7], &[0, 200, 0, 0, 0, 0, 0]);
    assert!(packet.len() < 8192);
    let body: Value = serde_json::from_slice(&packet[7..]).unwrap();
    let layers = body["visual"]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 12);
    let mut plays = std::collections::BTreeSet::new();
    for layer in layers {
        let play = layer["seq"].as_u64().unwrap();
        assert!(plays.insert(play));
        assert_eq!(layer["cue"]["visualSeq"], play);
        assert!(layer["cue"].get("data").is_none());
    }
    let reads = plays.iter().map(|seq| {
        post(
            Action::Frame,
            json!({"frame":base["frame"],"revision":rev,"visualSeq":seq}),
        )
    });
    let mut total = 0;
    for response in futures_util::future::join_all(reads).await {
        let bytes = response.unwrap();
        assert_eq!(&bytes[..7], &[0, 200, 1, 0, 0, 0, 0]);
        assert!(bytes[7..].starts_with(b"\x89PNG\r\n\x1a\n"));
        total += BASE64_STANDARD.encode(&bytes[7..]).len();
    }
    assert!(total > 4 * 1024 * 1024);
    command(host, json!({"action":"blank"})).await.unwrap();
    let stale = post(
        Action::Frame,
        json!({"frame":base["frame"],"revision":rev,"visualSeq":layers[0]["seq"]}),
    )
    .await
    .unwrap();
    assert_eq!(u16::from_be_bytes([stale[0], stale[1]]), 409);
    table.close().await;
}

#[tokio::test]
async fn a_still_keeps_approved_visuals_and_fires_show_only_on_its_first_paint() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    let poll = |ack, seq| visual_poll(&table, &token, ack, seq);
    poll(Value::Null, 0).await;
    let mut scene = sample();
    scene["visualCues"] = json!([{
       "id":Uuid::new_v4().to_string(),"name":"GM-only guide","cueEvent":"show",
       "kind":"focus","center":[0.3,0.5],"radius":0.2,"durationMs":4000,"color":"#aa5500"
    }]);
    let mut input = json!({"action":"preview","scene":scene,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let review = command(s, input.clone()).await.unwrap();
    input["action"] = json!("show");
    input["proof"] = review["preview"]["proof"].clone();
    input["scene"]["visualCues"][0]["radius"] = json!(0.4);
    assert!(command(s, input.clone()).await.is_err());
    input["scene"] = scene.clone();
    command(s, input).await.unwrap();
    let pending = poll(Value::Null, 0).await;
    assert_eq!(pending["state"], "present");
    assert_eq!(pending["visual"]["layers"], json!([]));
    let effect = poll(pending["revision"].clone(), 0).await;
    assert_eq!(effect["state"], "visual");
    assert_eq!(effect["visual"]["layers"][0]["cue"]["radius"], 0.2);
    let status = command(s, json!({"action":"status"})).await.unwrap();
    let watch = screen::watch_screen(
        s.app.clone(),
        s.screen.clone(),
        None,
        serde_json::from_value(
            json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":status["epoch"],"target":1,"pairingRevision":status["pairingRevision"]}),
        )
        .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(
        watch["output"]["visual"]["layers"][0]["cue"],
        effect["visual"]["layers"][0]["cue"]
    );
    assert_eq!(watch["output"]["visual"]["seq"], effect["visual"]["seq"]);
    assert!(!effect.to_string().contains("GM-only guide"));
    let link = command(
        s,
        json!({"action":"editLive","playbackRevision":crate::table::PLAYBACK_REVISION}),
    )
    .await
    .unwrap();
    let update = |draft: &Value| {
        command(
            s,
            json!({"action":"updateLive","scene":draft,"proof":link["liveProof"],
        "playbackRevision":crate::table::PLAYBACK_REVISION}),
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
    assert_eq!(recovered["visual"]["layers"], json!([]));
    let receipt = poll(recovered["revision"].clone(), 2).await;
    assert_no_visual(&receipt);
    let result = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(result["activeVisuals"], json!([]));
    assert_eq!(result["visualSeq"], 2);
    table.close().await;
}

#[tokio::test]
async fn a_player_token_move_keeps_cue_clocks_without_announcing_a_turn() {
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let player = table.seat("Mira").await;
    let poll = |ack, seq| visual_poll(&table, &token, ack, seq);
    poll(Value::Null, 0).await;
    let state = table.app.state::<AppState>();
    let create = |kind, name, fields| {
        state
            .create_element(kind, name, Some(serde_json::from_value(fields).unwrap()))
            .unwrap()
    };
    let path = "assets/maps/cellar.png";
    let file = table._folder.path().join(path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::new(100, 50).save(file).unwrap();
    let map = create(
        "map",
        "Cellar",
        json!({
            "shared":true,"image":path,"width":100,"height":50,"grid":{"size":25}
        }),
    );
    let scout = create(
        "character",
        "Scout",
        json!({"shared":true,"sheet":{"owner":"Mira"}}),
    );
    let fight = create(
        "encounter",
        "Cellar fight",
        json!({
            "shared":true,"status":"running","turn":0,"battle":{"map":map.meta.id},
            "combatants":[{"id":"a","name":"Scout","element":scout.meta.id,"pos":[0,0]}]
        }),
    );
    let mut other = create(
        "encounter",
        "Watch",
        json!({
            "shared":true,"status":"running","round":1,"turn":0,
            "combatants":[{"id":"guard","name":"Guard","showOnScreen":true}]
        }),
    );
    let mut scene = sample();
    scene["items"] = json!([
        {"id":Uuid::new_v4().to_string(),"kind":"battle","sourceId":fight.meta.id,
         "rect":[0,0,0.6,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()},
        {"id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":other.meta.id,
         "rect":[0.6,0,0.4,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()}
    ]);
    scene["visualCues"] = json!([
        {"id":Uuid::new_v4().to_string(),"name":"Guide","cueEvent":"show","kind":"focus",
         "center":[0.3,0.5],"radius":0.2,"durationMs":30000,"color":"#aa5500"},
        {"id":Uuid::new_v4().to_string(),"name":"Turn","cueEvent":"turn","kind":"edge",
         "icon":"star","durationMs":4000,"color":"#aa5500"}
    ]);
    let mut show = json!({"action":"preview","scene":scene});
    show["proof"] = command(host, show.clone()).await.unwrap()["preview"]["proof"].clone();
    show["action"] = json!("show");
    command(host, show).await.unwrap();
    let first = poll(Value::Null, 0).await;
    let effect = poll(first["revision"].clone(), 0).await;
    let seq = effect["visual"]["seq"].as_u64().unwrap();
    assert_eq!(effect["visual"]["layers"][0]["cue"]["kind"], "focus");

    let moved = table
        .http
        .put(format!(
            "{}/api/encounters/{}/tokens/a",
            table.origin, fight.meta.id
        ))
        .bearer_auth(&player.token)
        .json(&json!({"cell":[2,1]}))
        .send()
        .await
        .unwrap();
    assert_eq!(moved.status(), StatusCode::NO_CONTENT);
    let board = poll(first["revision"].clone(), seq).await;
    assert_ne!(board["revision"], first["revision"]);
    assert_eq!(board["keepVisuals"], true);
    // Ask for the full snapshot after paint, when a queued turn would fire.
    let painted = poll(board["revision"].clone(), 0).await;
    for reply in [&board, &painted] {
        assert_eq!(reply["visual"]["seq"], seq);
        assert_eq!(reply["visual"]["layers"], effect["visual"]["layers"]);
    }

    // The battle item must not extend cues over an unrelated label change.
    other.meta.extra.get_mut("combatants").unwrap()[0]["screenName"] = json!("Lookout");
    screen::save_scene_source(
        host.app.clone(),
        host.screen.clone(),
        None,
        crate::storage::SaveElementInput {
            id: other.meta.id,
            name: other.meta.name,
            tags: other.meta.tags,
            body: other.body,
            extra: Some(other.meta.extra),
            base_version: Some(other.version),
        },
    )
    .await
    .unwrap();
    let renamed = poll(board["revision"].clone(), seq).await;
    assert_ne!(renamed["revision"], board["revision"]);
    assert!(renamed.get("keepVisuals").is_none());
    assert_eq!(renamed["visual"]["layers"], json!([]));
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
    scene["items"] = json!([{"id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()}]);
    scene["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(),"name":"Private","cueEvent":"turn",
        "kind":"edge","icon":"star","durationMs":4000,"color":"#aa5500"
    }]);
    let mut show = json!({"action":"preview","scene":scene,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let review = command(host, show.clone()).await.unwrap();
    show["action"] = json!("show");
    show["proof"] = review["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let first = poll(Value::Null, 0).await;
    let ack = poll(first["revision"].clone(), 0).await;
    assert_no_visual(&ack);
    let encounter = save(encounter, 1).await;
    let skipped = poll(first["revision"].clone(), 0).await;
    assert_ne!(first["revision"], skipped["revision"]);
    assert_eq!(skipped["visual"]["layers"], json!([]));
    // No paint of turn 1. The newer hidden turn must cancel its effect.
    let encounter = save(encounter, 2).await;
    let hidden = poll(skipped["revision"].clone(), 0).await;
    assert_ne!(skipped["revision"], hidden["revision"]);
    let ack = poll(
        hidden["revision"].clone(),
        hidden["visual"]["seq"].as_u64().unwrap(),
    )
    .await;
    assert_no_visual(&ack);
    let seq = hidden["visual"]["seq"].as_u64().unwrap();
    let mut encounter = save(encounter, 0).await;
    let visible = poll(hidden["revision"].clone(), seq).await;
    assert_eq!(visible["visual"]["layers"], json!([]));
    let effect = poll(visible["revision"].clone(), seq).await;
    assert_eq!(effect["visual"]["layers"][0]["cue"]["icon"], "star");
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
    assert_no_visual(&ack);
    table.close().await;
}

#[tokio::test]
async fn artwork_is_fetched_for_one_approved_occurrence_and_revoked_independently() {
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let poll = async |ack: Value, seq: u64| {
        read(request(&table.http,&table.origin,"poll",&token,
            json!({"ack":ack,"dimensions":[1280,720],"pages":1,"visualSeq":seq,"visualLayers":[],"pointerSeq":999})).await).await
    };
    poll(Value::Null, 0).await;
    let gm = |input| {
        screen::library(
            host.app.clone(),
            Some(host.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let mut png = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(700, 280, image::Rgba([255, 150, 60, 105]))
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let original=gm(json!({"action":"import","name":"Private sigil","data":BASE64_STANDARD.encode(png.get_ref())})).await.unwrap();
    let approve = async |record: &Value, approved: bool| {
        gm(json!({"action":"approve","id":record["id"],"revision":record["revision"],"approved":approved})).await.unwrap()
    };
    let image = approve(&original, true).await;
    let data: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/effect-recipes.json"
    )))
    .unwrap();
    let mut scene = sample();
    let id = Uuid::new_v4().to_string();
    let rain = Uuid::new_v4().to_string();
    scene["visualCues"] = json!([
        {"id":id,"kind":"atmosphere","sourceId":image["id"],"recipe":data["valid"][2],
        "name":"Private sigil","durationMs":8000,"color":"#eeeeee"},
        {"id":rain,"kind":"rain","name":"Storm","durationMs":4000,"color":"#5479af"}]);
    let editor = json!({"target":1,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let mut show = editor.clone();
    show["action"] = json!("preview");
    show["scene"] = scene;
    show["proof"] = command(host, show.clone()).await.unwrap()["preview"]["proof"].clone();
    show["action"] = json!("show");
    command(host, show).await.unwrap();
    let base = poll(Value::Null, 0).await;
    let rev = &base["revision"];
    poll(rev.clone(), 0).await;
    let status = async || {
        let mut req = editor.clone();
        req["action"] = json!("status");
        command(host, req).await.unwrap()
    };
    let trigger = async |cue: &str| {
        let snapshot = status().await;
        let seat = &snapshot["screens"][0];
        let mut input = editor.clone();
        let fields = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":"triggerVisual","holdWeather":true,"cueId":cue,"requestId":Uuid::new_v4().to_string(),
            "presentationId":seat["presentationId"],"acceptByMs":snapshot["nowMs"].as_u64().unwrap()+3000,
            "visualTargets":[{"target":1,"seq":seat["visualSeq"],"pairingRevision":seat["pairingRevision"],"revision":rev}]});
        input
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        command(host, input).await
    };
    trigger(&rain).await.unwrap();
    let snapshot = trigger(&id).await.unwrap();
    assert!(!snapshot.to_string().contains("iVBOR"));
    let packet = poll(rev.clone(), 0).await;
    let weather = &packet["visual"];
    let layer = weather["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["cue"]["kind"] == "atmosphere")
        .unwrap();
    let seq = layer["seq"].as_u64().unwrap();
    assert_eq!(layer["cue"]["visualSeq"], seq);
    for field in [
        "iVBOR",
        "sourceId",
        "Private sigil",
        "hidden",
        "mist",
        image["id"].as_str().unwrap(),
    ] {
        assert!(!weather.to_string().contains(field));
    }
    let fetch = async |seq: u64, revision: Value| {
        request(
            &table.http,
            &table.origin,
            "frame",
            &token,
            json!({"frame":base["frame"],"revision":revision,"visualSeq":seq}),
        )
        .await
    };
    let asset = fetch(seq, rev.clone()).await;
    assert!(asset.status().is_success());
    let bytes = asset.bytes().await.unwrap();
    assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 512);
    assert!(!fetch(seq + 1, rev.clone()).await.status().is_success());
    assert!(!fetch(seq, json!(0)).await.status().is_success());
    let address = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"target":1,"epoch":snapshot["epoch"],"pairingRevision":snapshot["pairingRevision"],
        "revision":rev,"visualSeq":seq});
    let observe =
        || screen::read_asset(host.app.clone(), host.screen.clone(), None, address.clone());
    assert_eq!(observe().await.unwrap(), bytes);
    let mut other = address.clone();
    other["target"] = json!(2);
    assert!(
        screen::read_asset(host.app.clone(), host.screen.clone(), None, other)
            .await
            .is_err()
    );
    approve(&image, false).await;
    assert!(observe().await.is_err());
    assert!(!fetch(seq, rev.clone()).await.status().is_success());
    assert!(trigger(&id).await.is_err());
    let after = status().await;
    assert_eq!(after["revision"], *rev);
    assert_eq!(after["display"], "showing");
    assert_eq!(after["activeVisuals"].as_array().unwrap().len(), 1);
    assert_eq!(after["activeVisuals"][0]["id"], rain);
    table.close().await;
}
