//! A visual audience follows the committed picture, including silent TVs.
use super::*;

async fn receive(table: &Table, token: &str, frame: &Value) -> Value {
    let mut input = json!({"pages":1,"dimensions":[1280,720],"ack":frame["revision"],
        "visualLayers":[],"visualSeq":0,"pointerSeq":999,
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

    scene["audioGroups"][0]["mode"] = json!("cues");
    scene["tracks"][0]["kind"] = json!("effect");
    scene["tracks"][0]["manual"] = json!(true);
    scene["tracks"][0]["loop"] = json!(false);
    scene["visualCues"] = json!([{
        "id":cue,"name":"GM secret","kind":"edge","color":"#aa4499","icon":"bell",
        "durationMs":4000,"trackId":scene["tracks"][0]["id"],
    }]);
    let mut repeating = scene["tracks"][0].clone();
    repeating["id"] = json!(Uuid::new_v4().to_string());
    repeating["repeatUntilStopped"] = json!(true);
    let mut linked = scene["visualCues"][0].clone();
    linked["id"] = json!(Uuid::new_v4().to_string());
    linked["trackId"] = repeating["id"].clone();
    scene["tracks"].as_array_mut().unwrap().push(repeating);
    scene["visualCues"]
        .as_array_mut()
        .unwrap()
        .push(linked.clone());
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    let mut show = json!({"action":"preview","playbackRevision":crate::table::PLAYBACK_REVISION,
        "scene":scene,"target":0,"routing":{"audioTarget":1}});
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
    let mut trigger = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":"triggerVisual","epoch":status["epoch"],"revision":status["revision"],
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
    assert_eq!(symbol["visual"]["layers"][0]["cue"]["icon"], "bell");
    assert_eq!(
        bell["visual"]["layers"][0]["startMs"],
        symbol["visual"]["layers"][0]["startMs"]
    );
    assert_eq!(
        bell["playback"]["current"]["tracks"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["triggerMs"],
        symbol["visual"]["layers"][0]["startMs"]
    );
    assert_eq!(
        bell["playback"]["current"]["tracks"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["visualEndMs"],
        symbol["visual"]["layers"][0]["endMs"]
    );
    assert!(symbol.get("playback").is_none());
    assert!(!symbol.to_string().contains("GM secret"));
    assert!(!symbol.to_string().contains(&cue));
    let clear = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":"clearVisual","presentationId":accepted["presentationId"],
        "requestId":"clear","acceptByMs":accepted["nowMs"].as_u64().unwrap()+4000,
        "visualTargets":[{"target":1,"revision":targets[0]["revision"],
            "pairingRevision":targets[0]["pairingRevision"],"seq":accepted["visualSeq"],"plays":[accepted["activeVisuals"][0]["seq"]]}]});
    let cleared = command(host, clear).await.unwrap();
    assert_ne!(cleared["playback"]["seq"], accepted["playback"]["seq"]);
    assert_eq!(cleared["activeVisuals"], json!([]));
    assert_eq!(cleared["screens"][1]["activeVisuals"][0]["id"], cue);
    // The current protocol keeps linked voices independent of transport pause.
    let paused = command(
        host,
        json!({"action":"playback","target":1,"playback":{
            "op":"pause","id":cleared["playback"]["id"],"seq":cleared["playback"]["seq"]
        }}),
    )
    .await
    .unwrap();
    assert!(paused["visualCues"][0].get("unavailableSound").is_none());
    table.close().await;
}

#[tokio::test]
async fn grouped_visuals_stage_every_sound_and_bind_each_to_its_own_deadline() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);

    let uuid = || Uuid::new_v4().to_string();
    let good = uuid();
    let bad = uuid();
    let surf = uuid();
    let excess = uuid();
    scene["visualCueGroups"] = json!([
        {"id":good,"name":"Secret storm","mode":"together"},
        {"id":surf,"name":"Surf","mode":"together"},
        {"id":excess,"name":"One more","mode":"together"},
        {"id":bad,"name":"Missing track","mode":"together"}
    ]);
    let mut first = scene["tracks"][0].clone();
    scene["audioGroups"][0]["mode"] = json!("cues");
    first["manual"] = json!(true);
    first["kind"] = json!("effect");
    first["loop"] = json!(false);
    let mut second = first.clone();
    second["id"] = json!(uuid());
    scene["tracks"] = json!([first, second]);
    scene["visualCues"] = json!([
        {"id":uuid(),"name":"Bell","groupId":good,"kind":"edge","color":"#aa4499",
          "icon":"bell","durationMs":4000,"trackId":first["id"]},
        {"id":uuid(),"name":"Fog","groupId":good,"kind":"mist","color":"#aaaaff","durationMs":2000},
        {"id":uuid(),"name":"Rain","groupId":good,"kind":"rain","color":"#4499aa",
          "durationMs":6000,"trackId":second["id"]},
        {"id":uuid(),"name":"Surf","groupId":good,"kind":"waves","color":"#116699",
          "durationMs":5000,"trackId":first["id"]},
        {"id":uuid(),"name":"Fog","groupId":bad,"kind":"mist","color":"#aaaaff",
          "durationMs":2000,"trackId":first["id"]},
        {"id":uuid(),"name":"Missing","groupId":bad,"kind":"rain","color":"#4499aa",
          "durationMs":6000,"trackId":uuid()}
    ]);
    for i in 0..6 {
        scene["visualCues"].as_array_mut().unwrap().push(json!({
            "id":uuid(),"name":format!("Surf {i}"),"groupId":if i < 5 {&surf} else {&excess},
            "kind":"waves","color":"#116699","durationMs":30000,"trackId":first["id"]
        }));
    }
    let tv = connect(&table, 1).await;
    let editor = json!({"target":1,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let mut show = editor.clone();
    show["action"] = json!("preview");
    show["scene"] = scene;
    let preview = command(host, show.clone()).await.unwrap();
    show["action"] = json!("show");
    show["proof"] = preview["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let wait = poll(&table, &tv, Value::Null, Value::Null).await;
    let frame = poll(
        &table,
        &tv,
        Value::Null,
        report(&wait["playback"]["pending"], "ready"),
    )
    .await;
    let probe = json!({"pages":1,"dimensions":[1280,720],"ack":frame["revision"],
        "visualSeq":0,"visualLayers":[],
        "pointerSeq":999,"playback":{"audio":true,"video":true,
        "current":report(&frame["playback"]["current"],"playing")}});
    read(request(&table.http, &table.origin, "poll", &tv, probe.clone()).await).await;
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let request_group = |status: &Value, group: &str, action: &str| {
        let mut input = editor.clone();
        let fields = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":action,"groupId":group,
            "requestId":uuid(),"presentationId":status["presentationId"],
            "visualTargets":[{"target":1,"revision":status["revision"],"pairingRevision":status["pairingRevision"],
                "seq":status["visualSeq"],"plays":status["activeVisuals"].as_array().unwrap().iter().map(|a|&a["seq"]).collect::<Vec<_>>()}],
            "acceptByMs":status["nowMs"].as_u64().unwrap()+4000});
        input
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        input
    };
    assert!(
        command(host, request_group(&status, &bad, "triggerVisual"))
            .await
            .unwrap_err()
            .contains("visual only")
    );
    let unchanged = command(host, json!({"action":"status"})).await.unwrap();
    assert_eq!(unchanged["playback"]["seq"], status["playback"]["seq"]);
    assert_eq!(unchanged["visualSeq"], status["visualSeq"]);
    let play = request_group(&status, &good, "triggerVisual");
    let accepted = command(host, play.clone()).await.unwrap();
    let retry = command(host, play).await.unwrap();
    assert_eq!(accepted["playback"]["seq"], retry["playback"]["seq"]);
    let packet = read(request(&table.http, &table.origin, "poll", &tv, probe.clone()).await).await;
    let all = packet["playback"]["current"]["tracks"].as_array().unwrap();
    let tracks: Vec<_> = all.iter().filter(|t| t["visualLinked"] == true).collect();
    assert_eq!(tracks.len(), 3);
    assert!(
        all.iter()
            .filter(|t| t["visualLinked"] != true)
            .all(|t| t["triggerMs"].is_null())
    );
    let visual = &packet["visual"];
    assert!(visual["layers"][0]["startMs"].is_number());
    assert_eq!(tracks[0]["triggerMs"], visual["layers"][0]["startMs"]);
    assert_eq!(tracks[1]["triggerMs"], visual["layers"][0]["startMs"]);
    assert_eq!(tracks[0]["visualEndMs"], visual["layers"][0]["endMs"]);
    assert_eq!(tracks[1]["visualEndMs"], visual["layers"][2]["endMs"]);
    assert_ne!(tracks[0]["visualEndMs"], tracks[1]["visualEndMs"]);
    assert_ne!(tracks[0]["id"], tracks[2]["id"]);
    assert_eq!(tracks[2]["triggerMs"], visual["layers"][3]["startMs"]);
    assert_eq!(tracks[2]["visualEndMs"], visual["layers"][3]["endMs"]);
    assert!(!packet.to_string().contains(&good));
    assert!(!packet.to_string().contains("Secret storm"));
    // Five more linked voices take this speaker to its eight extra channels.
    // Replacing those same five must first release their previous allocation.
    let full = command(host, request_group(&accepted, &surf, "triggerVisual"))
        .await
        .unwrap();
    let full = command(host, request_group(&full, &surf, "triggerVisual"))
        .await
        .unwrap();
    let extra = request_group(&full, &excess, "triggerVisual");
    assert!(
        command(host, extra)
            .await
            .unwrap_err()
            .contains("sound channels")
    );
    let unchanged = command(host, json!({"action":"status"})).await.unwrap();
    assert_eq!(unchanged["visualSeq"], full["visualSeq"]);
    assert_eq!(unchanged["playback"]["seq"], full["playback"]["seq"]);
    // A normal, non-overlapping Audio trigger must not seize any linked voice.
    let standalone = command(host, json!({"action":"playback","target":1,
        "playback":{"op":"trigger","trackId":first["id"],"id":full["playback"]["id"],"seq":full["playback"]["seq"]}}))
        .await.unwrap();
    let mixed = read(request(&table.http, &table.origin, "poll", &tv, probe.clone()).await).await;
    let voices = mixed["playback"]["current"]["tracks"].as_array().unwrap();
    assert_eq!(
        voices.iter().filter(|v| v["visualLinked"] == true).count(),
        8
    );
    let triggered = voices
        .iter()
        .find(|v| v["visualLinked"].is_null() && v["triggerMs"].is_number())
        .unwrap();
    let remaining = command(host, request_group(&standalone, &surf, "clearVisual"))
        .await
        .unwrap();
    assert_eq!(remaining["activeVisuals"].as_array().unwrap().len(), 4);
    let cleared = command(host, request_group(&remaining, &good, "clearVisual"))
        .await
        .unwrap();
    assert_ne!(cleared["playback"]["seq"], accepted["playback"]["seq"]);
    assert_eq!(cleared["activeVisuals"], json!([]));
    let after = read(request(&table.http, &table.origin, "poll", &tv, probe).await).await;
    let voices = after["playback"]["current"]["tracks"].as_array().unwrap();
    assert!(voices.iter().all(|v| v["visualLinked"].is_null()));
    assert!(
        voices
            .iter()
            .any(|v| v["id"] == triggered["id"] && v["triggerMs"] == triggered["triggerMs"])
    );
    table.close().await;
}

#[tokio::test]
async fn weather_owns_only_its_linked_voice_even_when_the_mix_is_paused() {
    check_weather_voices(VoiceCheck::Timed).await;
}

#[tokio::test]
async fn losing_a_painted_recipe_releases_only_its_own_voice() {
    check_weather_voices(VoiceCheck::Recipe).await;
}

#[tokio::test]
async fn a_late_fragment_failure_spares_a_replay_and_unrelated_sound() {
    check_weather_voices(VoiceCheck::FailedLink).await;
}

enum VoiceCheck {
    Timed,
    Recipe,
    FailedLink,
}

async fn check_weather_voices(check: VoiceCheck) {
    let with_recipe = matches!(check, VoiceCheck::Recipe);
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let library = scenes::command(&state, json!({"action":"list"})).unwrap();
    let sound = &library["builtInSounds"][0];
    let mut scene = save_mix(
        &state,
        sound["id"].as_str().unwrap(),
        sound["cuts"][0]["id"].as_str().unwrap(),
    );
    let track = scene["tracks"][0]["id"].clone();
    let group = Uuid::new_v4().to_string();

    scene["audioGroups"] = json!([{"id":group,"name":"Cues","mode":"cues"}]);
    scene["tracks"][0]["groupId"] = json!(group);
    scene["tracks"][0]["kind"] = json!("dialogue");
    scene["tracks"][0]["overlap"] = json!(true);
    let effect = |kind: &str| {
        json!({
            "id":Uuid::new_v4().to_string(),"kind":kind,"name":kind,"durationMs":1000,
            "color":"#4499aa","strength":55,"trackId":track
        })
    };
    let rain = effect("rain");
    let waves = effect("waves");
    scene["visualCues"] = json!([rain, waves]);
    let mut ash = effect("atmosphere");
    if with_recipe {
        let data: Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/effect-recipes.json"
        )))
        .unwrap();

        ash["recipe"] = data["valid"][1].clone();
        scene["visualCues"]
            .as_array_mut()
            .unwrap()
            .push(ash.clone());
    }
    let tv = connect(&table, 1).await;
    let poll = |current: Value, pending: Value, ack: Value| {
        let input = json!({"pages":1,"dimensions":[1280,720],"ack":ack,"pointerSeq":999,
            "visualSeq":0,"visualLayers":[],
            "playback":{"audio":true,"video":true,"current":current,"pending":pending}});
        let table = &table;
        let tv = &tv;
        async move { read(request(&table.http, &table.origin, "poll", tv, input).await).await }
    };
    poll(Value::Null, Value::Null, Value::Null).await;
    let editor = json!({"target":1,"playbackRevision":crate::table::PLAYBACK_REVISION});
    let mut show = editor.clone();
    show["action"] = json!("preview");
    show["scene"] = scene;
    let preview = command(host, show.clone()).await.unwrap();
    show["action"] = json!("show");
    show["proof"] = preview["preview"]["proof"].clone();
    command(host, show).await.unwrap();
    let wait = poll(Value::Null, Value::Null, Value::Null).await;
    let ready = report(&wait["playback"]["pending"], "ready");
    let frame = poll(Value::Null, ready, Value::Null).await;
    let program = &frame["playback"]["current"];
    let ack = &frame["revision"];
    poll(report(program, "playing"), Value::Null, ack.clone()).await;
    let mix = |p: &Value, op: &str| {
        json!({"action":"playback","target":1,
        "playback":{"op":op,"trackId":track,"id":p["id"],"seq":p["seq"]}})
    };
    // The same recording has a separately triggered instance before the pause.
    let solo = command(host, mix(program, "trigger")).await.unwrap();
    let paused = command(host, mix(&solo["playback"], "pause"))
        .await
        .unwrap();
    let weather = |status: &Value, cue: &Value, action: &str, timed: bool| {
        let mut req = editor.clone();
        let slot = &status["screens"][0];
        let fields = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"action":action,"holdWeather":!timed && action=="triggerVisual",
            "requestId":Uuid::new_v4().to_string(),"cueId":cue["id"],"presentationId":slot["presentationId"],
            "visualTargets":[{"target":1,"revision":ack,"pairingRevision":slot["pairingRevision"],"seq":slot["visualSeq"],"plays":slot["activeVisuals"].as_array().unwrap().iter().map(|a|&a["seq"]).collect::<Vec<_>>()}],
            "acceptByMs":status["nowMs"].as_u64().unwrap()+4000});
        req.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        req
    };
    let kept = command(host, weather(&paused, &rain, "triggerVisual", false))
        .await
        .unwrap();
    if matches!(check, VoiceCheck::FailedLink) {
        let both = command(host, weather(&kept, &waves, "triggerVisual", false))
            .await
            .unwrap();
        let packet = poll(report(program, "paused"), Value::Null, ack.clone()).await;
        let mix = &packet["playback"]["current"];
        let tracks = mix["tracks"].as_array().unwrap();
        assert_eq!(tracks.len(), 4);
        let mut receipt = json!({"pages":1,"dimensions":[1280,720],"ack":ack,
            "visualSeq":both["visualSeq"],"visualLayers":[],
            "playback":{"audio":true,"video":true,"current":report(mix,"paused")}});
        let send =
            async |input| read(request(&table.http, &table.origin, "poll", &tv, input).await).await;
        // Rain's fragment was still in flight when the GM stopped and
        // restarted it. Neither its stale ID nor the standalone voice owns a play.
        let stopped = command(host, weather(&both, &rain, "clearVisual", false))
            .await
            .unwrap();
        let replay = command(host, weather(&stopped, &rain, "triggerVisual", false))
            .await
            .unwrap();
        let stale = json!({"playbackId":mix["id"],"trackId":tracks[2]["id"],"index":0});
        assert_eq!(
            request(&table.http, &table.origin, "media", &tv, stale)
                .await
                .status(),
            StatusCode::CONFLICT
        );
        receipt["playback"]["current"]["failedLinks"] = json!([tracks[2]["id"], tracks[1]["id"]]);
        let after = send(receipt.clone()).await;
        let next = &after["playback"]["current"];
        assert_eq!(next["seq"], replay["playback"]["seq"]);
        assert_eq!(next["tracks"].as_array().unwrap().len(), 4);
        assert_ne!(next["tracks"][3]["id"], tracks[2]["id"]);
        assert_eq!(next["tracks"][2]["id"], tracks[3]["id"]);
        // Waves is still the same play even though both sequences advanced.
        // Only the program that issued its voice can report it failed.
        receipt["playback"]["current"]["failedLinks"] = json!([tracks[3]["id"]]);
        let mut other = receipt.clone();
        other["playback"]["current"]["id"] = json!(Uuid::new_v4().to_string());
        assert_eq!(send(other).await["playback"]["current"]["seq"], next["seq"]);
        let failed = send(receipt).await;
        let surviving = &failed["playback"]["current"];
        assert_eq!(surviving["paused"], true);
        assert_eq!(surviving["tracks"].as_array().unwrap().len(), 3);
        for (remaining, prior) in [0_usize, 1, 3].into_iter().enumerate() {
            assert_eq!(
                surviving["tracks"][remaining]["id"],
                next["tracks"][prior]["id"]
            );
        }
        let status = command(host, json!({"action":"status"})).await.unwrap();
        assert_eq!(status["playback"]["interrupted"], false);
        assert_eq!(status["activeVisuals"].as_array().unwrap().len(), 1);
        assert_eq!(status["activeVisuals"][0]["id"], rain["id"]);
        assert_eq!(status["visualFailures"].as_array().unwrap().len(), 1);
        assert_eq!(status["visualFailures"][0]["id"], waves["id"]);
        assert_eq!(status["visualFailures"][0]["sound"], true);
        table.close().await;
        return;
    }
    if with_recipe {
        let accepted = command(host, weather(&kept, &ash, "triggerVisual", false))
            .await
            .unwrap();
        let packet = poll(report(program, "paused"), Value::Null, ack.clone()).await;
        let mix = &packet["playback"]["current"];
        let voices = mix["tracks"].as_array().unwrap();
        assert_eq!(voices.len(), 4);
        let layers = packet["visual"]["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 2);
        assert_eq!(layers[1]["cue"]["kind"], "atmosphere");
        let address = json!({"epoch":accepted["epoch"],"target":1,"pairingRevision":accepted["pairingRevision"]});
        let watch = async |current: bool| {
            let mut input = address.clone();
            input["playbackRevision"] = json!(if current {
                crate::table::PLAYBACK_REVISION
            } else {
                0
            });
            let reply = screen::watch_screen(
                host.app.clone(),
                host.screen.clone(),
                None,
                serde_json::from_value(input).unwrap(),
            )
            .await;
            reply.map(|output| output["output"]["visual"]["layers"].clone())
        };
        assert!(watch(false).await.is_err());
        assert_eq!(watch(true).await.unwrap(), json!(layers));
        let start = layers[1]["startMs"].as_u64().unwrap();
        let now = packet["visual"]["nowMs"].as_u64().unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(
            start.saturating_sub(now) + 30,
        ))
        .await;
        let mut receipt = json!({"pages":1,"dimensions":[1280,720],"ack":ack,"pointerSeq":999,
            "visualSeq":accepted["visualSeq"],
            "visualLayers":[layers[0]["seq"],layers[1]["seq"]],
            "playback":{"audio":true,"video":true,"current":report(mix,"paused")}});
        let _ = read(request(&table.http, &table.origin, "poll", &tv, receipt.clone()).await).await;
        let mut status = editor.clone();
        status["action"] = json!("status");
        let painted = command(host, status.clone()).await.unwrap();
        assert_eq!(painted["activeVisuals"][1]["painted"], true);
        receipt["visualFailed"] = json!([layers[1]["seq"]]);
        let failed = read(request(&table.http, &table.origin, "poll", &tv, receipt).await).await;
        let surviving = &failed["playback"]["current"];
        assert_eq!(surviving["paused"], true);
        assert_eq!(surviving["tracks"].as_array().unwrap().len(), 3);
        for (i, voice) in voices.iter().enumerate().take(3) {
            assert_eq!(surviving["tracks"][i]["id"], voice["id"]);
        }
        let result = command(host, status).await.unwrap();
        assert_eq!(result["visualFailures"][0]["id"], ash["id"]);
        assert_eq!(result["activeVisuals"][0]["id"], rain["id"]);
        assert_eq!(watch(true).await.unwrap(), json!([layers[0]]));
        table.close().await;
        return;
    }
    let timed = command(host, weather(&kept, &waves, "triggerVisual", true))
        .await
        .unwrap();
    let both = poll(report(program, "paused"), Value::Null, ack.clone()).await;
    let observe = || {
        let input = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":timed["epoch"],"target":1,"pairingRevision":timed["pairingRevision"]});
        screen::watch_screen(
            host.app.clone(),
            host.screen.clone(),
            None,
            serde_json::from_value(input).unwrap(),
        )
    };
    let initial = observe().await.unwrap();
    assert_eq!(
        initial["output"]["visual"]["layers"],
        both["visual"]["layers"]
    );
    assert!(initial["output"].get("playback").is_none());
    let active = &both["playback"]["current"];
    assert_eq!(active["paused"], true);
    let tracks = active["tracks"].as_array().unwrap();
    assert_eq!(tracks.len(), 4);
    assert!(tracks[1].get("visualLinked").is_none());
    assert_eq!(tracks[2]["visualLinked"], true);
    assert!(tracks[2].get("visualEndMs").is_none());
    let wave = &both["visual"]["layers"][1];
    assert_eq!(tracks[3]["triggerMs"], wave["startMs"]);
    assert_eq!(tracks[3]["visualEndMs"], wave["endMs"]);
    let cleared = command(host, weather(&timed, &rain, "clearVisual", false))
        .await
        .unwrap();
    assert_eq!(cleared["activeVisuals"].as_array().unwrap().len(), 1);
    let after = poll(report(active, "paused"), Value::Null, ack.clone()).await;
    let monitor = observe().await.unwrap();
    assert_eq!(
        monitor["output"]["visual"]["layers"],
        after["visual"]["layers"]
    );
    assert!(monitor["version"].as_u64() > initial["version"].as_u64());
    let remaining = &after["playback"]["current"];
    assert_eq!(remaining["tracks"].as_array().unwrap().len(), 3);
    assert_eq!(remaining["tracks"][2]["id"], tracks[3]["id"]);
    tokio::time::sleep(std::time::Duration::from_millis(1300)).await;
    let expired = poll(report(remaining, "paused"), Value::Null, ack.clone()).await;
    let clear = observe().await.unwrap();
    assert_eq!(clear["output"]["visual"]["layers"], json!([]));
    assert!(clear["version"].as_u64() > monitor["version"].as_u64());
    let current = &expired["playback"]["current"];
    assert_eq!(current["tracks"].as_array().unwrap().len(), 2);
    assert_eq!(current["tracks"][1]["id"], tracks[1]["id"]);
    assert_eq!(current["paused"], true);
    table.close().await;
}
