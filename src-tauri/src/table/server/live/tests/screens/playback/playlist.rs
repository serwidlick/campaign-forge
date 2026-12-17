use super::*;

fn track(scene: &Value, kind: &str, delay_ms: u64) -> Value {
    let mut track = scene["tracks"][0].clone();
    track["id"] = json!(Uuid::new_v4().to_string());
    track["kind"] = json!(kind);
    if kind == "video" {
        track.as_object_mut().unwrap().remove("groupId");
    }
    track["delayMs"] = json!(delay_ms);
    track["continueOnShow"] = json!(true);
    track["loopStartMs"] = json!(100);
    track["loopEndMs"] = json!(200);
    track
}

async fn preview(
    table: &Table,
    scene: &Value,
    target: u8,
    routing: Value,
) -> Result<Value, String> {
    let mut input = json!({
        "action":"preview", "target":target, "scene":scene, "routing":routing,
    });
    let status = command(&table.served, input.clone()).await?;
    input["action"] = json!("show");
    input["proof"] = status["preview"]["proof"].clone();
    input["epoch"] = status["epoch"].clone();
    input["revision"] = status["revision"].clone();
    Ok(input)
}

#[tokio::test]
async fn playlist_slots_include_muted_and_separately_routed_tracks_across_speakers() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let mut first = track(&scene, "music", 10);
    first["muted"] = json!(true);
    let mut manual = track(&scene, "music", 50);
    manual["manual"] = json!(true);
    let mut effect = track(&scene, "effect", 60);
    let cues = Uuid::new_v4().to_string();
    for sound in [&mut manual, &mut effect] {
        sound["groupId"] = json!(cues);
        sound["repeatUntilStopped"] = json!(true);
        sound["loop"] = json!(false);
    }
    scene["audioGroups"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":cues,"mode":"cues","name":"Cues"}));
    let second = track(&scene, "ambience", 20);
    let third = track(&scene, "dialogue", 30);
    scene["audioGroups"][0]["mode"] = json!("playlist");
    scene["tracks"] = json!([first, manual, effect, second, third]);
    let routing = json!({"tracks":{
        (first["id"].as_str().unwrap()):[1],
        (second["id"].as_str().unwrap()):[2],
        (third["id"].as_str().unwrap()):[2],
    }});
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    let show = preview(&table, &scene, 0, routing).await.unwrap();
    let mut changed = show.clone();
    changed["scene"]["audioGroups"][0]["mode"] = json!("together");
    assert!(command(host, changed).await.is_err());
    command(host, show).await.unwrap();
    let waiting = poll(&table, &a, Value::Null, Value::Null).await;
    let pending = &waiting["playback"]["pending"];
    let ready = |tv| poll(&table, tv, Value::Null, report(pending, "ready"));
    ready(&a).await;
    let frame_b = ready(&b).await;
    let frame_a = ready(&a).await;
    let left = &frame_a["playback"]["current"];
    let right = &frame_b["playback"]["current"];
    assert_eq!(left["startMs"], right["startMs"]);
    let audio_a = left["tracks"].as_array().unwrap();
    let audio_b = right["tracks"].as_array().unwrap();
    assert_eq!((audio_a.len(), audio_b.len()), (3, 4));
    assert_eq!(audio_a[0]["muted"], true);
    // Each fixture is 400 ms. Only automatic audio consumes a slot.
    for (voice, slot) in [(&audio_a[0], 10), (&audio_b[2], 430), (&audio_b[3], 860)] {
        assert_eq!(voice["delayMs"], slot);
        assert_eq!(voice["loop"], false);
        assert!(voice["loopStartMs"].is_null());
        assert!(voice["loopEndMs"].is_null());
        assert!(voice.get("playlistMs").is_none());
    }
    for (voice, delay) in [(&audio_a[1], 50), (&audio_a[2], 60)] {
        assert_eq!(voice["manual"], true);
        assert_eq!(voice["loop"], true);
        assert_eq!(voice["delayMs"], delay);
        assert_eq!(voice["loopStartMs"], 100);
        assert_eq!(voice["loopEndMs"], 200);
    }
    let status = command(host, json!({"action":"status","target":0}))
        .await
        .unwrap();
    for screen in status["screens"].as_array().unwrap() {
        let playback = &screen["playback"];
        assert_eq!(playback["audioGroups"][0]["playlistDurationMs"], 1260);
        assert_eq!(playback["seekMaxMs"], 1260);
        assert_eq!(playback["audioGroups"][0]["repeat"], false);
    }
    let mixes = &status["screens"];
    assert_eq!(mixes[0]["playback"]["tracks"][0]["playlistStartMs"], 10);
    assert!(
        mixes[0]["playback"]["tracks"][1]
            .get("playlistStartMs")
            .is_none()
    );
    assert_eq!(mixes[1]["playback"]["tracks"][2]["playlistStartMs"], 430);
    // The first speaker can seek through the rest of the group's timeline.
    command(
        host,
        json!({"action":"playback","target":1,
            "playback":{"op":"seek","id":left["id"],"seq":left["seq"],"value":1200}
        }),
    )
    .await
    .unwrap();
    let seeked = poll(&table, &a, report(left, "playing"), Value::Null).await;
    let tracks = &seeked["playback"]["current"]["tracks"];
    assert_eq!(tracks[0]["playlistSeekMs"], 1200);
    assert!(tracks[1].get("playlistSeekMs").is_none());
    table.close().await;
}

#[tokio::test]
async fn repeating_playlists_require_support_only_where_scheduled_audio_is_routed() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let (film, sound, _) = clips::test_video_clip(&state, [45, 12, 76]);
    let mut video = track(&scene, "video", 20);
    video["clipId"] = json!(film);
    video["cutId"] = json!(sound);
    video["video"] = json!({"rect":[0,0,1,1],"fit":"cover","hidden":false,
        "locked":false,"rate":1,"posterMs":0,"end":"hold","audio":true});
    scene["audioGroups"][0]["mode"] = json!("playlist");
    scene["audioGroups"][0]["repeat"] = json!(true);
    let music = track(&scene, "music", 100);
    scene["tracks"] = json!([music, video]);
    let routing = json!({"audioTarget":1});
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    for tv in [&a, &b] {
        poll_capabilities(&table, tv, false, true, Value::Null, Value::Null).await;
    }
    let unsupported = preview(&table, &scene, 0, routing.clone())
        .await
        .unwrap_err();
    assert!(unsupported.contains("Screen 1") && unsupported.contains("cannot play this audio"));
    let capable = |pending| poll(&table, &a, Value::Null, pending);
    capable(Value::Null).await;
    command(host, preview(&table, &scene, 0, routing).await.unwrap())
        .await
        .unwrap();
    let waiting = capable(Value::Null).await;
    let pending = &waiting["playback"]["pending"];
    poll_capabilities(
        &table,
        &b,
        false,
        true,
        Value::Null,
        report(pending, "ready"),
    )
    .await;
    let frame = capable(report(pending, "ready")).await;
    let active = &frame["playback"]["current"];
    let tracks = active["tracks"].as_array().unwrap();
    assert_eq!(tracks.len(), 3);
    assert_eq!(tracks[0]["playlistMs"], 500);
    assert_eq!(tracks[0]["delayMs"], 100);
    assert_eq!(tracks[0]["loop"], false);
    for voice in &tracks[1..] {
        assert!(voice.get("playlistMs").is_none());
        assert_eq!(voice["delayMs"], 20);
        assert_eq!(voice["loop"], true);
    }
    let status = command(host, json!({"action":"status","target":0}))
        .await
        .unwrap();
    assert_eq!(
        status["screens"][0]["playback"]["audioGroups"][0]["repeat"],
        true
    );
    assert!(
        status["screens"][1]["playback"]
            .get("audioGroups")
            .is_none()
    );
    let interrupted = poll_capabilities(
        &table,
        &a,
        false,
        true,
        report(active, "playing"),
        Value::Null,
    )
    .await;
    assert!(interrupted["playback"]["current"].is_null());
    assert!(!fetch(&table, &a, active, 1).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn playlist_mode_requires_a_new_show_and_cannot_inherit_or_export_a_music_offset() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    scene["tracks"][0]["continueOnShow"] = json!(true);
    let tv = connect(&table, 1).await;
    let mut current = begin(&table, &tv, &scene, 1).await;
    for mode in ["playlist", "together"] {
        let painted = poll(&table, &tv, report(&current, "playing"), Value::Null).await;
        let ack = &painted["revision"];
        poll_after_paint(
            &table,
            &tv,
            report(&current, "playing"),
            Value::Null,
            ack.clone(),
        )
        .await;
        let editor = json!({"action":"editLive","target":1});
        let editing = command(host, editor).await.unwrap();
        assert_eq!(editing["live"]["tracks"], scene["tracks"]);
        scene["audioGroups"][0]["mode"] = json!(mode);
        let update =
            json!({"action":"updateLive","scene":scene,"proof":editing["liveProof"],"target":1});
        assert!(command(host, update).await.is_err());
        for op in ["pause", "seek"] {
            let reply = command(
                host,
                json!({"action":"playback","target":1,
                "playback":{"op":op,"id":current["id"],"seq":current["seq"],"value":210}}),
            )
            .await
            .unwrap();
            current = reply["playback"].clone();
        }
        command(host, preview(&table, &scene, 1, json!({})).await.unwrap())
            .await
            .unwrap();
        let waiting = poll_after_paint(
            &table,
            &tv,
            report(&current, "paused"),
            Value::Null,
            ack.clone(),
        )
        .await;
        let ready = report(&waiting["playback"]["pending"], "ready");
        let frame =
            poll_after_paint(&table, &tv, report(&current, "paused"), ready, ack.clone()).await;
        current = frame["playback"]["current"].clone();
        assert_eq!(current["id"], waiting["playback"]["pending"]["id"]);
        assert_eq!(current["tracks"][0]["offsetMs"], 0);
        assert_eq!(current["tracks"][0]["loop"], mode == "together");
    }
    table.close().await;
}
