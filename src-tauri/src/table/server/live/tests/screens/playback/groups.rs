use super::*;

fn group(name: &str, mode: &str) -> Value {
    json!({"id":Uuid::new_v4().to_string(),"name":name,"mode":mode})
}

fn track(scene: &Value, group: &Value, kind: &str) -> Value {
    let mut t = scene["tracks"][0].clone();
    t["id"] = json!(Uuid::new_v4().to_string());
    t["groupId"] = group["id"].clone();
    t["kind"] = json!(kind);
    t
}

async fn grouped_poll(table: &Table, token: &str, current: Value, pending: Value) -> Value {
    // A groups-capable receiver can repeat queues without also advertising
    // the legacy scene-wide audioPlaylist flag.
    let input = json!({"pages":1,"dimensions":[1280,720],
        "playback":{"audio":true,"video":true,"audioGroups":true,
            "current":current,"pending":pending}});
    read(request(&table.http, &table.origin, "poll", token, input).await).await
}

fn preview(scene: &Value, target: u8) -> Value {
    json!({"action":"preview", "sceneVersion":4, "audioGroups":true,"scene":scene,"target":target})
}

async fn show(table: &Table, mut req: Value) {
    let reviewed = command(&table.served, req.clone()).await.unwrap();
    req["action"] = json!("show");
    req["proof"] = reviewed["preview"]["proof"].clone();
    command(&table.served, req).await.unwrap();
}

#[tokio::test]
async fn music_jumps_keep_the_movie_ambience_and_overlapping_cues_running() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let film = video_track(&clips::test_video_clip(&state, [50, 70, 90]), 0., 1.);
    let mut songs = group("Private queue", "playlist");
    songs["repeat"] = json!(true);
    let mut bed = group("Private loops", "together");
    bed["level"] = json!(0.5);
    let mut cues = group("Private lines", "cues");
    cues["duckMusic"] = json!(true);
    let mut rain = track(&scene, &bed, "effect");
    rain["manual"] = json!(true);
    let mut cue = track(&scene, &cues, "dialogue");
    cue["delayMs"] = json!(60_000);
    cue["overlap"] = json!(true);
    let music = track(&scene, &songs, "music");
    let other = track(&scene, &songs, "ambience");
    scene["version"] = json!(4);
    scene["audioGroups"] = json!([songs, bed, cues]);
    scene["tracks"] = json!([music, rain, cue, other, film]);
    let tv = connect(&table, 1).await;
    let req = preview(&scene, 1);
    assert!(
        command(host, req.clone())
            .await
            .unwrap_err()
            .contains("audio groups")
    );
    let poll = |current, pending| grouped_poll(&table, &tv, current, pending);
    poll(Value::Null, Value::Null).await;
    show(&table, req).await;
    let waiting = poll(Value::Null, Value::Null).await;
    let pending = &waiting["playback"]["pending"];
    let frame = poll(Value::Null, report(pending, "ready")).await;
    let active = &frame["playback"]["current"];
    let wire = active.to_string();
    for clip_group in [&songs, &bed, &cues] {
        assert!(!wire.contains(clip_group["name"].as_str().unwrap()));
        assert!(!wire.contains(clip_group["id"].as_str().unwrap()));
    }
    let channels = &active["tracks"];
    assert_eq!(channels[0]["playlistMs"], 800);
    assert_eq!(channels[0]["loop"], false);
    assert_eq!(channels[1]["loop"], true);
    assert_eq!(channels[1]["manual"], false);
    assert_eq!(channels[1]["level"], 0.35);
    assert_eq!(channels[2]["manual"], true);
    assert_eq!(channels[2]["loop"], false);
    assert_eq!(channels[2]["duckMusic"], true);
    assert_eq!(channels[3]["delayMs"], 400);

    let adjust = |p: &Value, op: &str, target: &Value| {
        json!({
            "action":"playback","target":1,
            "playback":{"id":p["id"],"seq":p["seq"],"op":op,"trackId":target["id"],"muted":true,
                "value":if op=="group" {0.25} else {400.}}
        })
    };
    for (op, target) in [
        ("trigger", &rain),
        ("groupSeek", &bed),
        ("groupPause", &cues),
        ("stopCue", &music),
    ] {
        assert!(command(host, adjust(active, op, target)).await.is_err());
    }
    let mut p = active.clone();
    for (op, target) in [
        ("trigger", &cue),
        ("trigger", &cue),
        ("group", &bed),
        ("groupPause", &songs),
        ("groupSeek", &songs),
    ] {
        p = command(host, adjust(&p, op, target)).await.unwrap()["playback"].clone();
    }
    assert!(p.get("playlistDurationMs").is_none());
    let info = &p["audioGroups"][0];
    assert_eq!(info["paused"], true);
    assert_eq!(info["positionMs"], 400);
    assert_eq!(info["playlistDurationMs"], 800);
    assert_eq!(info["repeat"], true);
    assert_eq!(p["audioGroups"][1]["level"], 0.25);
    assert_eq!(p["tracks"][2]["cueActive"], true);
    assert_eq!(p["tracks"][3]["playlistStartMs"], 400);
    let updated = poll(report(active, "playing"), Value::Null).await;
    let current = &updated["playback"]["current"];
    assert_eq!(current["startMs"], active["startMs"]);
    assert_eq!(current["positionMs"], active["positionMs"]);
    let after = &current["tracks"];
    assert_eq!(after[0]["groupPositionMs"], 400);
    assert_eq!(after[0]["playlistSeekMs"], 400);
    assert_eq!(after[3]["playlistSeekMs"], 400);
    assert!(after[1].get("playlistSeekMs").is_none());
    assert_eq!(after[0]["groupPaused"], true);
    assert!(after[1].get("groupPaused").is_none());
    assert_eq!(after[1]["level"], 0.175);
    assert_eq!(after[4], channels[4]);
    assert_eq!(after[5], channels[5]);
    for i in [6, 7] {
        assert!(after[i]["triggerMs"].is_u64());
    }
    let stopped = command(host, adjust(&p, "stopCue", &cue)).await.unwrap();
    assert_eq!(stopped["playback"]["tracks"][2]["cueActive"], false);
    let final_frame = poll(report(current, "playing"), Value::Null).await;
    assert_eq!(
        final_frame["playback"]["current"]["tracks"]
            .as_array()
            .unwrap()
            .len(),
        6
    );
    table.close().await;
}

#[tokio::test]
async fn independent_shuffled_playlists_share_slots_before_routing() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let mut one = group("First", "playlist");
    one["shuffle"] = json!(true);
    let mut two = group("Second", "playlist");
    two["repeat"] = json!(true);
    let a = track(&scene, &one, "music");
    let b = track(&scene, &two, "effect");
    let c = track(&scene, &one, "music");
    let d = track(&scene, &two, "music");
    scene["version"] = json!(4);
    scene["audioGroups"] = json!([one, two]);
    scene["tracks"] = json!([a, b, c, d]);
    let left = connect(&table, 1).await;
    let right = connect(&table, 2).await;
    for tv in [&left, &right] {
        grouped_poll(&table, tv, Value::Null, Value::Null).await;
    }
    let mut req = preview(&scene, 0);
    req["routing"] = json!({"tracks":{(b["id"].as_str().unwrap()):[1]}});
    show(&table, req).await;
    let l = grouped_poll(&table, &left, Value::Null, Value::Null).await;
    let r = grouped_poll(&table, &right, Value::Null, Value::Null).await;
    let left = &l["playback"]["pending"]["tracks"];
    let right = &r["playback"]["pending"]["tracks"];
    assert_eq!(left[0], right[0]);
    assert_eq!(left[2], right[1]);
    assert_eq!(left[3], right[2]);
    let mut slots = [
        left[0]["delayMs"].as_u64().unwrap(),
        left[2]["delayMs"].as_u64().unwrap(),
    ];
    slots.sort_unstable();
    assert_eq!(slots, [0, 400]);
    assert_eq!(left[1]["manual"], false);
    assert_eq!(left[1]["delayMs"], 0);
    assert_eq!(right[2]["delayMs"], 400);
    assert_eq!(right[2]["playlistMs"], 800);
    table.close().await;
}

#[tokio::test]
async fn loop_gaps_share_one_seed_and_only_show_cues_trigger_at_commit() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let bed = group("Weather", "together");
    let cues = group("Events", "cues");
    let mut thunder = track(&scene, &bed, "effect");
    thunder["loopGapMs"] = json!([2000, 9000]);
    let mut welcome = track(&scene, &cues, "dialogue");
    welcome["cueEvent"] = json!("show");
    let mut turn = track(&scene, &cues, "effect");
    turn["cueEvent"] = json!("turn");
    scene["version"] = json!(4);
    scene["audioGroups"] = json!([bed, cues]);
    scene["tracks"] = json!([thunder, welcome, turn]);
    let screens = [connect(&table, 1).await, connect(&table, 2).await];
    let poll = |i: usize, pending| grouped_poll(&table, &screens[i], Value::Null, pending);
    poll(0, Value::Null).await;
    poll(1, Value::Null).await;
    show(&table, preview(&scene, 0)).await;
    let waiting = poll(0, Value::Null).await;
    let pending = &waiting["playback"]["pending"];
    let seed = &pending["tracks"][0]["gapSeed"];
    assert!(seed.is_u64());
    assert!(pending["tracks"][1]["triggerMs"].is_null());
    let ready = report(pending, "ready");
    poll(0, ready.clone()).await;
    for i in [1, 0] {
        let frame = poll(i, ready.clone()).await;
        let current = &frame["playback"]["current"];
        assert_eq!(current["tracks"][0]["loopGapMs"], json!([2000, 9000]));
        assert_eq!(&current["tracks"][0]["gapSeed"], seed);
        assert_eq!(current["tracks"][1]["triggerMs"], current["startMs"]);
        assert!(current["tracks"][2]["triggerMs"].is_null());
        assert!(!current.to_string().contains("cueEvent"));
    }
    table.close().await;
}

#[tokio::test]
async fn encounter_edits_trigger_only_public_turn_changes_on_an_active_screen() {
    use crate::storage::{Element, SaveElementInput};

    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let mut encounter = state
        .create_element(
            "encounter",
            "At the inn",
            Some(
                serde_json::from_value(json!({
                    "shared":true,"status":"running","round":1,"turn":0,
                    "combatants":[
                    {"id":"mira","name":"Mira","showOnScreen":true,"hp":17},
                    {"id":"keeper","name":"Unknown","screenName":"Keeper","showOnScreen":true},
                    {"id":"guide","name":"Warden","showOnScreen":true},
                        {"name":"Surprise","showOnScreen":false}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let cues = group("Rotations", "cues");
    let mut line = track(&scene, &cues, "dialogue");
    line["cueEvent"] = json!("turn");
    scene["version"] = json!(4);
    scene["items"] = json!([{"id":Uuid::new_v4().to_string(),"kind":"initiative",
        "sourceId":encounter.meta.id,"rect":[0,0,1,1],"fit":"contain"}]);
    scene["audioGroups"] = json!([cues]);
    scene["tracks"] = json!([line]);
    let tv = connect(&table, 1).await;
    grouped_poll(&table, &tv, Value::Null, Value::Null).await;
    show(&table, preview(&scene, 1)).await;
    let waiting = grouped_poll(&table, &tv, Value::Null, Value::Null).await;
    let ready = report(&waiting["playback"]["pending"], "ready");
    let first = grouped_poll(&table, &tv, Value::Null, ready).await;
    let mut live = first["playback"]["current"].clone();
    assert!(live["tracks"][0]["triggerMs"].is_null());
    // A confirmed frame is required for any encounter save to renew the
    // screen. Keep reporting the active playback as the roster redraws.
    let ack = json!({"pages":1,"dimensions":[1280,720],"ack":first["revision"],
        "playback":{"audio":true,"video":true,"audioGroups":true,"current":report(&live,"ready")}});
    read(request(&table.http, &table.origin, "poll", &tv, ack).await).await;
    let save = async |encounter: Element, live: &mut Value| {
        let input = SaveElementInput {
            id: encounter.meta.id,
            name: encounter.meta.name,
            tags: encounter.meta.tags,
            body: encounter.body,
            extra: Some(encounter.meta.extra),
            base_version: Some(encounter.version),
        };
        let saved = screen::save_scene_source(host.app.clone(), host.screen.clone(), None, input)
            .await
            .unwrap();
        let frame = grouped_poll(&table, &tv, report(live, "ready"), Value::Null).await;
        let updated = &frame["playback"]["current"];
        assert_eq!(updated["id"], live["id"]);
        *live = updated.clone();
        saved
    };
    let original = live["seq"].as_u64().unwrap();
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["hp"] = json!(9);
    encounter = save(encounter, &mut live).await;
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["screenName"] = json!("Guide");
    encounter = save(encounter, &mut live).await;
    assert_eq!(live["seq"], original);
    assert!(live["tracks"][0]["triggerMs"].is_null());
    encounter.meta.extra.insert("turn".into(), json!(1));
    encounter = save(encounter, &mut live).await;
    assert!(live["tracks"][0]["triggerMs"].is_u64());
    assert_eq!(live["seq"], original + 1);
    // Removing an earlier row moves the current marker, not the turn.
    encounter
        .meta
        .extra
        .get_mut("combatants")
        .unwrap()
        .as_array_mut()
        .unwrap()
        .remove(0);
    encounter.meta.extra.insert("turn".into(), json!(0));
    encounter = save(encounter, &mut live).await;
    assert_eq!(live["seq"], original + 1);
    // Removing the active row keeps index 0 but advances to a new character.
    encounter
        .meta
        .extra
        .get_mut("combatants")
        .unwrap()
        .as_array_mut()
        .unwrap()
        .remove(0);
    encounter = save(encounter, &mut live).await;
    assert_eq!(live["seq"], original + 2);
    let fired = live["tracks"][0]["triggerMs"].as_u64().unwrap();
    // Losing the marker to a private combatant must never announce their turn.
    encounter.meta.extra.insert("turn".into(), json!(1));
    encounter = save(encounter, &mut live).await;
    assert_eq!(live["seq"], original + 2);
    assert_eq!(live["tracks"][0]["triggerMs"], fired);
    let paused = command(
        host,
        json!({"action":"playback","target":1,"playback":{
            "id":live["id"],"seq":live["seq"],"op":"pause"
        }}),
    )
    .await
    .unwrap();
    live = paused["playback"].clone();
    encounter.meta.extra.insert("turn".into(), json!(0));
    save(encounter, &mut live).await;
    assert_eq!(live["seq"], original + 3);
    assert_eq!(live["tracks"][0]["triggerMs"], fired);
    table.close().await;
}

async fn switch_pair(
    table: &Table,
    screens: &[String; 2],
    request: Value,
    current: [Value; 2],
) -> [Value; 2] {
    let poll = |i: usize, pending| grouped_poll(table, &screens[i], current[i].clone(), pending);
    show(table, request).await;
    let waiting = poll(0, Value::Null).await;
    let ready = report(&waiting["playback"]["pending"], "ready");
    poll(0, ready.clone()).await;
    let right = poll(1, ready.clone()).await;
    let left = poll(0, ready).await;
    [left, right].map(|f| f["playback"]["current"].clone())
}

#[tokio::test]
async fn finished_speaker_keeps_the_shared_playhead_for_a_split_playlist() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let source = save_mix(&state, &id, &cut);
    let split = |name: &str| {
        let mut scene = source.clone();
        let mut queue = group(name, "playlist");
        queue["continueOnShow"] = json!(true);
        let first = track(&source, &queue, "music");
        let second = track(&source, &queue, "music");
        scene["id"] = json!("");
        scene["revision"] = Value::Null;
        scene["name"] = json!(name);
        scene["version"] = json!(4);
        scene["audioGroups"] = json!([queue]);
        scene["tracks"] = json!([first, second]);
        let saved = scenes::command(
            &state,
            json!({"action":"save","sceneVersion":4,"audioGroups":true,"scene":scene}),
        )
        .unwrap();
        let mut request = preview(&saved, 0);
        request["routing"] = json!({"tracks":{
            (first["id"].as_str().unwrap()): [1],
            (second["id"].as_str().unwrap()): [2]
        }});
        request
    };
    let screens = [connect(&table, 1).await, connect(&table, 2).await];
    for screen in &screens {
        grouped_poll(&table, screen, Value::Null, Value::Null).await;
    }
    let first = split("Entrance");
    let next = split("Hall");
    let queue = &first["scene"]["audioGroups"][0]["id"];
    let active = switch_pair(&table, &screens, first.clone(), [Value::Null, Value::Null]).await;
    for (i, program) in active.iter().enumerate() {
        assert_eq!(program["tracks"].as_array().unwrap().len(), 1);
        assert_eq!(
            program["tracks"][0]["id"],
            first["scene"]["tracks"][i]["id"]
        );
        assert_eq!(program["tracks"][0]["delayMs"], 400 * i);
    }

    // Freeze the shared clock inside the second track so rendering time
    // cannot let this short fixture reach the end of the playlist.
    let mut live = active[0].clone();
    for op in ["groupPause", "groupSeek"] {
        let reply = command(
            &table.served,
            json!({"action":"playback","target":0,
                "playback":{"id":live["id"],"seq":live["seq"],"op":op,
                    "trackId":queue,"muted":true,"value":560}
            }),
        )
        .await
        .unwrap();
        live = reply["screens"][0]["playback"].clone();
    }
    // The left receiver has exhausted its only track. The right one
    // has its track primed at 160 ms while the group is paused.
    let reports = [report(&live, "finished"), report(&live, "ready")];
    let continued = switch_pair(&table, &screens, next, reports).await;
    for program in continued {
        assert_ne!(program["id"], live["id"]);
        assert_eq!(program["tracks"][0]["groupPositionMs"], 560);
        assert_eq!(program["tracks"][0]["playlistSeekMs"], 560);
    }
    table.close().await;
}

#[tokio::test]
async fn playlist_continuation_requires_the_same_order_timing_and_shared_position() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let source = save_mix(&state, &id, &cut);
    let make_scene = |name: &str, delay: u64, repeat: bool, copies: usize| {
        let mut scene = source.clone();
        scene["id"] = json!("");
        scene["revision"] = Value::Null;
        scene["name"] = json!(name);
        scene["version"] = json!(4);
        let bed = group("Other loop", "together");
        let mut tracks = vec![track(&source, &bed, "ambience")];
        let mut groups = vec![bed];
        for _ in 0..copies {
            let mut queue = group(name, "playlist");
            queue["continueOnShow"] = json!(true);
            queue["repeat"] = json!(repeat);
            for lead in [delay, 20 - delay] {
                let mut entry = track(&source, &queue, "music");
                entry["delayMs"] = json!(lead);
                tracks.push(entry);
            }
            groups.push(queue);
        }
        scene["audioGroups"] = json!(groups);
        scene["tracks"] = json!(tracks);
        scenes::command(
            &state,
            json!({
                "action":"save","sceneVersion":4,"audioGroups":true,"scene":scene
            }),
        )
        .unwrap()
    };
    let a = make_scene("Arrival", 0, false, 1);
    let b = make_scene("Inn", 0, false, 1);
    let swapped = make_scene("Inn", 20, false, 1);
    let repeat = make_scene("Inn", 20, true, 1);
    let duplicate = make_scene("Comparison", 20, true, 2);
    let screens = [connect(&table, 1).await, connect(&table, 2).await];
    for screen in &screens {
        grouped_poll(&table, screen, Value::Null, Value::Null).await;
    }
    let mut active =
        switch_pair(&table, &screens, preview(&a, 0), [Value::Null, Value::Null]).await;
    let mut playing = &a;
    for (next, positions, expected) in [
        (&b, [560, 560], 560),     // different names and IDs, identical ordered streams
        (&a, [120, 180], 0),       // separate operations on these screens
        (&b, [820, 820], 0),       // play-once playlist completed
        (&swapped, [100, 100], 0), // same duration, different delays
        (&repeat, [100, 100], 0),
        (&duplicate, [100, 100], 0), // ambiguous match in the incoming scene
        (&repeat, [100, 100], 0),    // ambiguous match in the outgoing scene
    ] {
        for (i, program) in active.iter_mut().enumerate() {
            for op in ["groupPause", "groupSeek"] {
                let reply = command(&table.served,json!({"action":"playback","target":i+1,
                    "playback":{"id":program["id"],"seq":program["seq"],"op":op,
                        "trackId":playing["audioGroups"][1]["id"],"muted":true,"value":positions[i]}
                })).await.unwrap();
                *program = reply["playback"].clone();
            }
        }
        let reports = active.each_ref().map(|p| report(p, "playing"));
        active = switch_pair(&table, &screens, preview(next, 0), reports).await;
        for program in &active {
            let tracks = program["tracks"].as_array().unwrap();
            assert!(tracks[0].get("groupPositionMs").is_none());
            for t in &tracks[1..] {
                assert_eq!(t["groupPositionMs"].as_u64().unwrap_or_default(), expected);
                assert_ne!(t["groupPaused"], true);
            }
        }
        playing = next;
    }
    table.close().await;
}
