use super::*;

fn grouped(ids: &[&str]) -> Displays {
    let mut d = recipe_displays();
    for screen in &mut d.slots[..2] {
        let item = screen.item.as_mut().unwrap();
        let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
        scene.version = crate::storage::scenes::LATEST_SCENE_VERSION;
        scene.visual_cue_groups = serde_json::from_value(json!([
            {"id":"private-storm","mode":"together","name":"Ambush"},
            {"id":"individual","mode":"individual","name":"Loose cues"}
        ]))
        .unwrap();
        for cue in &mut scene.visual_cues {
            cue.group_id = Some(
                if ids.contains(&cue.id.as_str()) {
                    "private-storm"
                } else {
                    "individual"
                }
                .into(),
            );
            if cue.kind == "rain" {
                cue.duration_ms = 5000;
            }
        }
    }
    d
}

fn group_request(d: &Displays, action: &str) -> Command {
    audience_request(d, action, 2)
}

fn audience_request(d: &Displays, action: &str, count: usize) -> Command {
    let targets: Vec<_> = d.slots[..count]
        .iter()
        .enumerate()
        .map(|(i, s)| {
            json!({
                "target":i+1, "revision":s.revision, "pairingRevision":s.approved_at,
                "plays":s.visual.active.iter().map(|a| a.seq).collect::<Vec<_>>(),
                "seq":s.visual.seq
            })
        })
        .collect();
    serde_json::from_value(json!({
        "playbackRevision":crate::table::PLAYBACK_REVISION,
        "epoch":"host","action":action,"presentationId":"test","groupId":"private-storm",
        "requestId":Uuid::new_v4().to_string(),"acceptByMs":playback::clock()+3000,
        "visualTargets":targets
    }))
    .unwrap()
}

#[test]
fn twelve_cues_run_on_eight_distinct_clocks_without_unbounded_receipts() {
    let now = Instant::now();
    let mut d = grouped(&["rain"]);
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    *scene = d.slots[0]
        .item
        .as_ref()
        .unwrap()
        .picture
        .as_ref()
        .unwrap()
        .scene
        .clone();
    let rain = scene
        .visual_cues
        .iter()
        .find(|c| c.id == "rain")
        .unwrap()
        .clone();
    scene.visual_cues = (0..12)
        .map(|i| {
            let mut cue = rain.clone();
            cue.id = Uuid::new_v4().to_string();
            cue.strength = Some((i + 1) * 5);
            cue
        })
        .collect();
    for (i, s) in d.slots.iter_mut().enumerate() {
        s.phase = Phase::Connected;
        s.present(&item, false, now);
        s.visual.supported = true;
        s.sent = Some(s.revision);
        s.ack = s.sent;
        s.lease = Some(now + LEASE);
        s.source_confirmed = true;
        s.visual.seq = i as u64;
    }
    for _ in 0..6 {
        let play = audience_request(&d, "triggerVisual", 8);
        dispatch(&mut d, &play).unwrap();
        let start = d.slots[0].visual.active[0].start;
        for s in &mut d.slots {
            let state = &mut s.visual;
            assert_eq!(state.active.len(), 12);
            assert!(state.active.iter().all(|a| a.start == start));
            state.observe(
                &Poll {
                    visual_seq: Some(state.seq),
                    visual_layers: Some(state.active.iter().map(|a| a.seq).collect()),
                    ..Default::default()
                },
                start,
            );
            assert!(state.active.iter().all(|a| a.painted));
        }
        let stop = audience_request(&d, "clearVisual", 8);
        dispatch(&mut d, &stop).unwrap();
        assert!(d.slots.iter().all(|s| s.visual.active.is_empty()));
    }
    for s in &d.slots {
        assert_eq!(s.visual.retired.len(), 48);
        assert!(s.visual.retired.iter().all(|r| r.state == Outcome::Painted));
    }
}

#[test]
fn common_start_independent_expiry_and_no_group_details_on_receivers() {
    let mut d = grouped(&["private-cue-id", "rain", "forest"]);
    let play = group_request(&d, "triggerVisual");
    dispatch(&mut d, &play).unwrap();
    dispatch(&mut d, &play).unwrap();
    let at = d.slots[0].visual.active[0].start;
    for s in &mut d.slots[..2] {
        let packet = s.visual.wire();
        assert_eq!(packet["seq"], 3);
        let layers = packet["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 3);
        for layer in layers {
            assert_eq!(layer["startMs"], at);
        }
        assert_eq!(layers[0]["endMs"], at + 1000);
        assert_eq!(layers[1]["endMs"], at + 5000);
        assert_eq!(layers[2]["endMs"], at + 2500);
        for output in [packet, s.visual.monitor(&[])] {
            let wire = output.to_string();
            assert!(!wire.contains("private-storm") && !wire.contains("Ambush"));
            assert!(!wire.contains(&play.visual.request_id));
        }
        let status = json!(s.visual_summary());
        assert_eq!(status["visualCueGroups"][0]["name"], "Ambush");
        assert_eq!(status["visualCues"][0]["groupId"], "private-storm");
        let members = status["activeVisuals"].as_array().unwrap();
        assert_eq!(members.len(), 3);
        for member in members {
            assert_eq!(member["groupId"], "private-storm");
            assert_eq!(member["requestId"], play.visual.request_id);
        }
        let mut receipt = Poll {
            visual_seq: Some(3),
            visual_layers: Some(vec![1, 2]),
            ..Default::default()
        };
        s.visual.observe(&receipt, at);
        assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Pending);
        receipt.visual_layers = Some(vec![3]);
        s.visual.observe(&receipt, at + 1);
        assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Painted);
        s.visual.expire(at + 1001);
        assert_eq!(s.visual.active.len(), 2);
        assert!(!s.visual.contains("private-cue-id"));
        s.visual.expire(at + 2501);
        assert!(!s.visual.contains("forest"));
        assert!(s.visual.contains("rain"));
        s.visual.expire(at + 5001);
        assert!(s.visual.active.is_empty());
        assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Painted);
    }
}

#[test]
fn overlapping_cards_and_artwork_keep_separate_bytes_and_approvals() {
    let mut displays = confirmed(Instant::now());
    let s = &mut displays.slots[0];
    let start = playback::clock();
    for (kind, source, byte) in [
        ("image", "first", 1_u8),
        ("atmosphere", "first", 2),
        ("image", "second", 3),
        ("atmosphere", "second", 4),
    ] {
        let mut cue = title();
        cue.kind = kind.into();
        cue.id = format!("{kind}-{source}");
        cue.source_id = Some(source.into());
        cue.text = None;
        cue.duration_ms = 30000;
        if kind == "atmosphere" {
            cue.placement = None;
            cue.recipe = Some(
                serde_json::from_value(json!({
                    "version":3,"layers":[{"id":"d98a38e7-0a68-4637-a0a1-538d62046b31",
                                             "renderer":"artwork","opacity":50}]
                }))
                .unwrap(),
            );
        }
        let public = json!({"kind":kind, "data":BASE64_STANDARD.encode([byte])});
        let projection = Projection::new(&cue, public).unwrap();
        s.visual.start(
            cue,
            "group".into(),
            start,
            Origin::Together,
            Some(projection),
            false,
        );
    }
    let monitor = s.visual.monitor(&[]);
    assert!(!monitor.to_string().contains("data"));
    for seq in [1_usize, 3] {
        assert_eq!(monitor["layers"][seq - 1]["cue"]["visualSeq"], seq);
        assert_eq!(monitor["layers"][seq]["cue"]["visualSeq"], seq + 1);
    }
    assert_eq!(s.visual.wire()["layers"], monitor["layers"]);
    for seq in 1..=4 {
        assert_eq!(s.visual.visual_asset(seq).unwrap().as_ref(), &[seq as u8]);
    }
    let poll = Poll {
        visual_seq: Some(4),
        visual_layers: Some(vec![1, 2, 3, 4]),
        ..Default::default()
    };
    let mut frame = s.public_frame();
    let check = s.visual.check();
    s.attach_visual(
        &mut frame,
        &poll,
        &check,
        &["image-first".into()],
        Instant::now(),
    )
    .unwrap();
    assert_eq!(frame["visual"]["layers"].as_array().unwrap().len(), 2);
    assert!(s.visual.visual_asset(1).is_none());
    assert!(s.visual.visual_asset(2).is_none());
    assert_eq!(s.visual.visual_asset(3).unwrap().as_ref(), &[3]);
    assert_eq!(s.visual.visual_asset(4).unwrap().as_ref(), &[4]);
}

#[test]
fn duplicate_drawings_including_atmospheres_and_titles_have_independent_ownership() {
    let mut d = grouped(&["rain", "storm", "ash", "forest", "private-cue-id"]);
    for s in &mut d.slots[..2] {
        let scene = &mut Arc::get_mut(s.item.as_mut().unwrap().picture.as_mut().unwrap())
            .unwrap()
            .scene;
        let mut another = scene.visual_cues[0].clone();
        another.id = "second-title".into();
        another.text = Some("North".into());
        scene.visual_cues.push(another);
    }
    let play = group_request(&d, "triggerVisual");
    dispatch(&mut d, &play).unwrap();
    for s in &d.slots[..2] {
        let packet = s.visual.wire();
        let layers = packet["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 6);
        for (index, layer) in layers.iter().enumerate() {
            assert_eq!(layer["seq"], index + 1);
            assert_eq!(layer["startMs"], layers[0]["startMs"]);
        }
        assert_eq!(layers[0]["cue"]["text"], "West Light");
        assert_eq!(layers[5]["cue"]["text"], "North");
    }
    let mut stop = command(&d, &[1]);
    stop.action = Action::ClearVisual;
    stop.visual.cue_id = Some("forest".into());
    dispatch(&mut d, &stop).unwrap();
    assert_eq!(d.slots[0].visual.active.len(), 5);
    assert!(!d.slots[0].visual.contains("forest"));
    assert!(d.slots[0].visual.contains("ash"));
    assert!(d.slots[1].visual.contains("forest"));
    let restart = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &restart).unwrap();
    assert_eq!(d.slots[0].visual.active.len(), 5);
    assert!(d.slots[0].visual.contains("storm"));
    let end = group_request(&d, "clearVisual");
    dispatch(&mut d, &end).unwrap();
    assert_eq!(d.slots[0].visual.active.len(), 1);
    assert_eq!(
        d.slots[0].visual.active[0].request_id,
        restart.visual.request_id
    );
    assert!(d.slots[1].visual.active.is_empty());
}

#[test]
fn stop_group_spares_manual_retriggers_and_unrelated_weather() {
    let mut d = grouped(&["private-cue-id", "rain", "mist"]);
    let mut play = group_request(&d, "triggerVisual");
    play.visual.hold_weather = true;
    dispatch(&mut d, &play).unwrap();
    assert!(d.slots[0].visual.wire()["layers"][1].get("endMs").is_none());
    let stop = group_request(&d, "clearVisual");
    let rain = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &rain).unwrap();
    let thunder = layer_command(&d, &[1, 2], "thunder");
    dispatch(&mut d, &thunder).unwrap();
    let solo = command(&d, &[2]);
    dispatch(&mut d, &solo).unwrap();
    assert!(d.slots[0].visual.contains("mist"));
    // The delayed stop applies only to surviving members of the original run.
    dispatch(&mut d, &stop).unwrap();
    dispatch(&mut d, &stop).unwrap();
    for (i, s) in d.slots[..2].iter().enumerate() {
        assert_eq!(s.visual.contains("private-cue-id"), i == 1);
        assert_eq!(s.visual.contains("rain"), i == 0);
        assert!(!s.visual.contains("mist"));
        assert!(s.visual.contains("thunder"));
        let status = json!(s.visual_summary());
        assert_eq!(status["visualResult"]["requestId"], stop.visual.request_id);
        assert_eq!(status["visualResult"]["state"], "cleared");
        assert!(
            status["activeVisuals"]
                .as_array()
                .unwrap()
                .iter()
                .all(|a| a["groupId"].is_null())
        );
    }
    assert_eq!(
        d.slots[1].visual.active.last().unwrap().request_id,
        solo.visual.request_id
    );
}

#[test]
fn one_incompatible_member_or_display_rejects_the_whole_operation() {
    let mut empty = grouped(&[]);
    let play = group_request(&empty, "triggerVisual");
    assert!(dispatch(&mut empty, &play).is_err());
    assert!(empty.slots[0].visual.active.is_empty());
    let mut d = grouped(&["private-cue-id", "rain", "forest"]);
    let mut play = group_request(&d, "triggerVisual");
    play.visual.group_id = Some("individual".into());
    assert!(dispatch(&mut d, &play).is_err());
    play.visual.group_id = Some("private-storm".into());
    play.visual.cue_id = Some("rain".into());
    assert!(dispatch(&mut d, &play).is_err());
    play.visual.cue_id = None;
    play.editor.playback_revision = None;
    assert!(dispatch(&mut d, &play).is_err());
    let mut stale = group_request(&d, "triggerVisual");
    stale.visual.visual_targets[1].seq += 1;
    assert!(dispatch(&mut d, &stale).is_err());
    let play = group_request(&d, "triggerVisual");
    d.slots[1].visual.supported = false;
    assert!(dispatch(&mut d, &play).is_err());
    assert!(d.slots[0].visual.active.is_empty());
    d.slots[1].visual.supported = true;
    dispatch(&mut d, &play).unwrap();
    let state = &mut d.slots[0].visual;
    state.observe(
        &Poll {
            visual_seq: Some(3),
            visual_layers: Some(vec![1, 2]),
            visual_failed: vec![3],
            ..Default::default()
        },
        playback::clock() + 100,
    );
    assert_eq!(state.last.as_ref().unwrap().state, Outcome::Missed);
    assert!(state.contains("rain"));
    assert!(d.slots[1].visual.contains("forest"));
}
