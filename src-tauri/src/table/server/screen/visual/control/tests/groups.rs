use super::*;

fn grouped(ids: &[&str]) -> Displays {
    let mut d = recipe_displays();
    for screen in &mut d.slots[..2] {
        let item = screen.item.as_mut().unwrap();
        let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
        scene.version = 12;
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
    let targets: Vec<_> = d.slots[..2]
        .iter()
        .enumerate()
        .map(|(i, s)| {
            json!({
                "target":i+1, "revision":s.revision, "pairingRevision":s.approved_at,
                "seq":s.visual.seq, "weatherSeq":s.visual.weather.seq
            })
        })
        .collect();
    serde_json::from_value(json!({
        "sceneVersion":12,"audioGroups":true,"visualCuesV1":true,"visualCuesV2":true,
        "visualCuesV3":true,"visualCuesV4":true,"recipeLevel":3,"visualCueGroups":true,
        "epoch":"host","action":action,"presentationId":"test","groupId":"private-storm",
        "requestId":Uuid::new_v4().to_string(),"acceptByMs":playback::clock()+3000,
        "weatherTimed":action=="triggerVisual","visualTargets":targets
    }))
    .unwrap()
}

#[test]
fn common_start_independent_expiry_and_no_group_details_on_receivers() {
    let mut d = grouped(&["private-cue-id", "rain", "forest"]);
    let play = group_request(&d, "triggerVisual");
    dispatch(&mut d, &play).unwrap();
    dispatch(&mut d, &play).unwrap();
    let at = d.slots[0].visual.active.as_ref().unwrap().start;
    for s in &mut d.slots[..2] {
        let packet = s.visual.wire(None);
        assert_eq!(packet["seq"], 1);
        assert_eq!(packet["weather"]["seq"], 2);
        assert_eq!(packet["startMs"], at);
        let layers = &packet["weather"]["layers"];
        for i in 0..2 {
            assert_eq!(layers[i]["startMs"], at);
        }
        assert_eq!(packet["endMs"], at + 1000);
        assert_eq!(layers[0]["endMs"], at + 5000);
        assert_eq!(layers[1]["endMs"], at + 2500);
        for output in [packet, s.visual.monitor(3, true)] {
            let wire = output.to_string();
            assert!(!wire.contains("private-storm") && !wire.contains("Ambush"));
            assert!(!wire.contains(&play.visual.request_id));
        }
        let mut summary = s.visual_summary();
        let status = json!(summary);
        assert_eq!(status["visualCueGroups"][0]["name"], "Ambush");
        assert_eq!(status["visualCues"][0]["groupId"], "private-storm");
        for member in [
            &status["visualCue"],
            &status["weatherCues"][0],
            &status["weatherCues"][1],
        ] {
            assert_eq!(member["groupId"], "private-storm");
            assert_eq!(member["requestId"], play.visual.request_id);
        }
        summary.retain_legacy_buttons(11);
        assert!(!json!(summary).to_string().contains("private-storm"));
        let old = summary.weather_cues.unwrap();
        assert_ne!(old[0].request_id, old[1].request_id);
        let mut receipt = Poll {
            weather_seq: Some(2),
            weather_layers: Some(vec![1]),
            ..Default::default()
        };
        s.visual.weather.observe(&receipt, at);
        assert_eq!(
            s.visual.weather.last.as_ref().unwrap().state,
            Outcome::Pending
        );
        receipt.weather_layers = Some(vec![2]);
        s.visual.weather.observe(&receipt, at + 1);
        assert_eq!(
            s.visual.weather.last.as_ref().unwrap().state,
            Outcome::Painted
        );
        s.visual.expire(at + 1001);
        assert!(s.visual.active.is_none());
        assert!(s.visual.weather.multiple());
        s.visual.expire(at + 2501);
        assert!(!s.visual.weather.contains("forest"));
        assert!(s.visual.weather.contains("rain"));
        s.visual.expire(at + 5001);
        assert!(!s.visual.weather.running());
        assert_eq!(
            s.visual.weather.last.as_ref().unwrap().state,
            Outcome::Painted
        );
    }
}

#[test]
fn stop_group_spares_manual_retriggers_and_unrelated_weather() {
    let mut d = grouped(&["private-cue-id", "rain", "mist"]);
    let mut play = group_request(&d, "triggerVisual");
    play.visual.weather_timed = false;
    dispatch(&mut d, &play).unwrap();
    assert!(
        d.slots[0].visual.wire(None)["weather"]["layers"][0]
            .get("endMs")
            .is_none()
    );
    let stale = group_request(&d, "clearVisual");
    let rain = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &rain).unwrap();
    assert!(dispatch(&mut d, &stale).is_err());
    let thunder = layer_command(&d, &[1, 2], "thunder");
    dispatch(&mut d, &thunder).unwrap();
    let stale = group_request(&d, "clearVisual");
    let solo = command(&d, &[2]);
    dispatch(&mut d, &solo).unwrap();
    assert!(dispatch(&mut d, &stale).is_err());
    assert!(d.slots[0].visual.weather.contains("mist"));
    let stop = group_request(&d, "clearVisual");
    dispatch(&mut d, &stop).unwrap();
    dispatch(&mut d, &stop).unwrap();
    for (i, s) in d.slots[..2].iter().enumerate() {
        assert_eq!(s.visual.active.is_some(), i == 1);
        assert_eq!(s.visual.weather.contains("rain"), i == 0);
        assert!(!s.visual.weather.contains("mist"));
        assert!(s.visual.weather.contains("thunder"));
        let status = json!(s.visual_summary());
        assert_eq!(status["weatherResult"]["requestId"], stop.visual.request_id);
        assert_eq!(status["weatherResult"]["state"], "cleared");
        assert!(status["visualCue"]["groupId"].is_null());
        assert!(status["weatherCues"][0]["groupId"].is_null());
    }
    assert_eq!(
        d.slots[0].visual.last.as_ref().unwrap().request_id,
        stop.visual.request_id
    );
    assert_eq!(
        d.slots[1].visual.last.as_ref().unwrap().request_id,
        solo.visual.request_id
    );
}

#[test]
fn one_incompatible_member_or_display_rejects_the_whole_operation() {
    for ids in [&["rain", "storm"][..], &["ash", "forest"], &[]] {
        let mut d = grouped(ids);
        let play = group_request(&d, "triggerVisual");
        assert!(dispatch(&mut d, &play).is_err());
        assert!(!d.slots[0].visual.weather.running());
    }
    let mut d = grouped(&["private-cue-id", "rain", "forest"]);
    let mut play = group_request(&d, "triggerVisual");
    play.visual.group_id = Some("individual".into());
    assert!(dispatch(&mut d, &play).is_err());
    play.visual.group_id = Some("private-storm".into());
    play.visual.cue_id = Some("rain".into());
    assert!(dispatch(&mut d, &play).is_err());
    play.visual.cue_id = None;
    play.editor = weather_editor(11);
    assert!(dispatch(&mut d, &play).is_err());
    let mut missing = group_request(&d, "triggerVisual");
    missing.visual.visual_targets[1].weather_seq = None;
    assert!(dispatch(&mut d, &missing).is_err());
    let play = group_request(&d, "triggerVisual");
    d.slots[1].visual.weather.recipe_level = 1;
    assert!(dispatch(&mut d, &play).is_err());
    assert!(d.slots[0].visual.active.is_none());
    assert!(!d.slots[0].visual.weather.running());
    d.slots[1].visual.weather.recipe_level = 2;
    dispatch(&mut d, &play).unwrap();
    let weather = &mut d.slots[0].visual.weather;
    weather.observe(
        &Poll {
            weather_seq: Some(2),
            weather_layers: Some(vec![1]),
            weather_failed: Some(2),
            ..Default::default()
        },
        playback::clock() + 100,
    );
    assert_eq!(weather.last.as_ref().unwrap().state, Outcome::Missed);
    assert!(weather.contains("rain"));
    assert!(d.slots[1].visual.weather.contains("forest"));
}
