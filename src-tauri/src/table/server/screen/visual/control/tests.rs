use super::*;
use crate::table::server::screen::tests::picture_fixture;

mod groups;

fn title() -> VisualCue {
    serde_json::from_value(json!({
        "id":"private-cue-id","name":"Secret notes","kind":"title","placement":"bottom",
        "color":"#004477","text":"West Light","durationMs":1000,
    }))
    .unwrap()
}

fn confirmed(now: Instant) -> Displays {
    let mut d = Displays::new(now);
    let mut item = picture_fixture();
    Arc::get_mut(item.picture.as_mut().unwrap())
        .unwrap()
        .scene
        .visual_cues
        .push(title());
    for (i, s) in d.slots.iter_mut().take(3).enumerate() {
        s.phase = Phase::Connected;
        s.token = Some(format!("tv{i}"));
        s.present(&item, false, now);
        s.visual.supported = true;
        s.sent = Some(s.revision);
        s.ack = s.sent;
        s.lease = Some(now + LEASE);
        s.next_check = Some(now + POLL);
        s.source_confirmed = true;
    }
    d.slots[2].item.as_mut().unwrap().occurrence = "independent".to_owned();
    d
}

fn command(d: &Displays, targets: &[usize]) -> Command {
    let audience = targets.iter().map(|&target|{
        let s = &d.slots[target-1];
        json!({"target":target,"revision":s.revision,"pairingRevision":s.approved_at,"seq":s.visual.seq})
    }).collect::<Vec<_>>();
    serde_json::from_value(json!({"epoch":"host","action":"triggerVisual","presentationId":"test",
        "requestId":Uuid::new_v4().to_string(),"cueId":title().id,"acceptByMs":playback::clock()+3000,"visualTargets":audience
    })).unwrap()
}

fn dispatch(d: &mut Displays, cmd: &Command) -> Result<(), String> {
    if let Some(plan) = d.visual_plan("host", cmd)? {
        d.commit_visual(plan, cmd, None, None)?;
    }
    Ok(())
}

#[test]
fn sustained_weather_and_timed_visuals_have_independent_receipts_and_stops() {
    let mut d = confirmed(Instant::now());
    let s = &mut d.slots[0];
    let mut item = picture_fixture();
    let mut rain = title();
    rain.id = "rain".into();
    rain.kind = "rain".into();
    rain.text = None;
    rain.placement = None;
    Arc::get_mut(item.picture.as_mut().unwrap())
        .unwrap()
        .scene
        .visual_cues = vec![title(), rain];
    s.item = Some(item);
    s.visual.enhanced = true;
    s.visual.weather.supported = true;
    let mut invalid = command(&d, &[1]);
    invalid.visual.weather = true;
    assert!(dispatch(&mut d, &invalid).is_err());
    let mut start = command(&d, &[1]);
    start.visual.weather = true;
    start.visual.cue_id = Some("rain".into());
    dispatch(&mut d, &start).unwrap();
    let title = command(&d, &[1]);
    dispatch(&mut d, &title).unwrap();
    let mut stop = command(&d, &[1]);
    stop.visual.weather = true;
    stop.action = Action::ClearVisual;
    let s = &mut d.slots[0];
    assert_eq!(s.visual.wire(None)["weather"]["cue"]["kind"], "rain");
    assert_eq!(s.visual.wire(None)["cue"]["kind"], "title");
    s.visual.weather.observe(
        &Poll {
            weather_seq: Some(1),
            weather_painted: Some(1),
            ..Default::default()
        },
        playback::clock() + 100,
    );
    assert!(!s.visual.weather.waiting());
    assert!(!s.visual.painted());
    dispatch(&mut d, &stop).unwrap();
    let s = &mut d.slots[0];
    assert!(!s.visual.weather.running());
    assert_eq!(s.visual.seq, 1);
    assert_eq!(s.visual.wire(None)["cue"]["kind"], "title");
    let mut restart = command(&d, &[1]);
    restart.visual.weather = true;
    restart.visual.cue_id = Some("rain".into());
    restart.visual.visual_targets[0].seq = 2;
    dispatch(&mut d, &restart).unwrap();
    dispatch(&mut d, &stop).unwrap();
    assert!(d.slots[0].visual.weather.running());
    d.slots[0].visual.expire(u64::MAX);
    assert!(
        !d.slots[0].visual.weather.running(),
        "a missed start cannot play on reconnect"
    );
}

#[test]
fn weather_requires_support_from_every_recipient() {
    let mut d = confirmed(Instant::now());
    for s in &mut d.slots[..2] {
        let mut item = picture_fixture();
        let mut rain = title();
        rain.kind = "rain".into();
        rain.text = None;
        rain.placement = None;
        Arc::get_mut(item.picture.as_mut().unwrap())
            .unwrap()
            .scene
            .visual_cues
            .push(rain);
        s.item = Some(item);
    }
    d.slots[0].visual.enhanced = true;
    let trigger = command(&d, &[1, 2]);
    assert!(dispatch(&mut d, &trigger).is_err());
    assert!(d.slots[0].visual.active.is_none());
    d.slots[1].visual.enhanced = true;
    dispatch(&mut d, &trigger).unwrap();
    let packet = d.slots[0].visual.wire(None);
    assert_eq!(packet["cue"]["kind"], "rain");
    assert!(packet["cue"].get("name").is_none());
    d.slots[0].observe_visual(&Poll {
        visual_seq: Some(1),
        ..Default::default()
    });
    assert!(d.slots[0].visual.active.is_none());
    assert!(d.slots[1].visual.active.is_some());
}

fn layered_displays() -> Displays {
    let mut d = confirmed(Instant::now());
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    scene.version = 8;
    scene.visual_cues = vec![title()];
    for (id, kind, strength) in [
        ("rain", "rain", 25),
        ("storm", "rain", 100),
        ("mist", "mist", 75),
        ("thunder", "thunder", 60),
        ("waves", "waves", 85),
    ] {
        let mut cue = title();
        cue.id = id.into();
        cue.kind = kind.into();
        cue.strength = Some(strength);
        cue.text = None;
        cue.placement = None;
        scene.visual_cues.push(cue);
    }
    for screen in &mut d.slots[..2] {
        screen.item = Some(item.clone());
        screen.visual.enhanced = true;
        screen.visual.weather.configure(true, &layered_poll(None));
    }
    d
}

fn layered_poll(weather_version: Option<u32>) -> Poll {
    Poll {
        weather_seq: Some(0),
        weather_layers: Some(vec![]),
        weather_version,
        ..Default::default()
    }
}

fn layer_command(d: &Displays, targets: &[usize], id: &str) -> Command {
    let mut cmd = command(d, targets);
    cmd.editor = weather_editor(7);
    cmd.visual.weather = true;
    cmd.visual.cue_id = Some(id.into());
    for target in &mut cmd.visual.visual_targets {
        target.seq = d.slots[target.target - 1].visual.weather.seq;
    }
    cmd
}

#[test]
fn displays_require_a_known_preset_and_the_selected_options() {
    let mut d = layered_displays();
    let display = &mut d.slots[0].visual;
    let mut cue = title();
    cue.text = None;
    cue.placement = None;
    cue.kind = "unknown".into();
    assert!(!display.supports(&cue));
    cue.kind = "rain".into();
    cue.strength = Some(35);
    assert!(display.supports(&cue));
    display.weather.layered = false;
    assert!(!display.supports(&cue));
    cue.strength = None;
    assert!(display.supports(&cue));
    cue.kind = "thunder".into();
    assert!(!display.supports(&cue));
}

fn weather_editor(version: u32) -> scenes::EditorSupport {
    serde_json::from_value(json!({
        "sceneVersion":version,"audioGroups":true,"visualCuesV1":true,
        "visualCuesV2":true,"visualCuesV3":version >= 7,"visualCuesV4":version >= 8,
        "recipeLevel":version.saturating_sub(8)
    }))
    .unwrap()
}

fn recipe_displays() -> Displays {
    let mut d = layered_displays();
    let data: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/effect-recipes.json"
    )))
    .unwrap();
    for screen in &mut d.slots[..2] {
        let mut item = picture_fixture();
        let picture = Arc::get_mut(item.picture.as_mut().unwrap()).unwrap();
        picture.scene = screen
            .item
            .as_ref()
            .unwrap()
            .picture
            .as_ref()
            .unwrap()
            .scene
            .clone();
        picture.scene.version = 10;
        for (id, i) in [("ash", 0), ("forest", 1)] {
            picture.scene.visual_cues.push(
                serde_json::from_value(json!({
                    "id":id,"name":"Secret","kind":"atmosphere","color":"#ffab44",
                    "durationMs":2500,"recipe":data["valid"][i]
                }))
                .unwrap(),
            );
        }
        screen.item = Some(item);
        screen.visual.weather.configure(
            true,
            &Poll {
                recipe_level: 2,
                ..layered_poll(Some(7))
            },
        );
    }
    d
}

#[test]
fn atmosphere_requires_editor_layered_request_and_each_display() {
    let mut d = recipe_displays();
    let mut trigger = layer_command(&d, &[1, 2], "forest");
    trigger.editor = weather_editor(9);
    assert!(dispatch(&mut d, &trigger).is_err());
    trigger.editor = weather_editor(10);
    trigger.visual.weather = false;
    assert!(dispatch(&mut d, &trigger).is_err());
    trigger.visual.weather = true;
    d.slots[1]
        .visual
        .weather
        .configure(true, &layered_poll(Some(99)));
    assert!(dispatch(&mut d, &trigger).unwrap_err().contains("Screen 2"));
    d.slots[1].visual.weather.configure(
        true,
        &Poll {
            recipe_level: 3,
            weather_seq: Some(0),
            ..Default::default()
        },
    );
    assert!(dispatch(&mut d, &trigger).unwrap_err().contains("Screen 2"));
    assert!(!d.slots[0].visual.weather.running());
    d.slots[1].visual.weather.configure(
        true,
        &Poll {
            recipe_level: 2,
            ..layered_poll(None)
        },
    );
    dispatch(&mut d, &trigger).unwrap();
    let rain = layer_command(&d, &[1, 2], "rain");
    dispatch(&mut d, &rain).unwrap();
    for s in &mut d.slots[..2] {
        let live = s.visual.wire(None);
        assert_eq!(live["weather"]["layers"].as_array().unwrap().len(), 2);
        assert!(!live.to_string().contains("Secret"));
        let old = s.visual.monitor(1, true);
        assert_eq!(old["weather"]["layers"].as_array().unwrap().len(), 1);
        assert_eq!(old["weather"]["layers"][0]["cue"]["kind"], "rain");
        let mut status = s.visual_summary();
        assert!(!json!(status).to_string().contains("density"));
        status.retain_legacy_buttons(9);
        assert!(!status.visual_cues.iter().any(|c| c.cue.id == "forest"));
        assert!(status.weather_seq.is_none());
        s.visual.weather.configure(
            true,
            &Poll {
                recipe_level: 1,
                ..layered_poll(Some(8))
            },
        );
        assert!(!s.visual.weather.contains("forest"));
        assert!(s.visual.weather.contains("rain"));
    }
}

#[test]
fn late_failure_after_paint_retires_only_the_matching_display_layer() {
    let mut d = recipe_displays();
    for id in ["ash", "rain"] {
        let mut cmd = layer_command(&d, &[1, 2], id);
        cmd.editor = weather_editor(10);
        dispatch(&mut d, &cmd).unwrap();
    }
    let s = &mut d.slots[0];
    let mut receipt = Poll {
        visual_v2: true,
        visual_seq: Some(0),
        weather_seq: Some(2),
        weather_layers: Some(vec![1, 2]),
        recipe_level: 2,
        ack: s.ack,
        ..Default::default()
    };
    s.visual.weather.observe(&receipt, playback::clock() + 200);
    assert!(!s.visual.weather.waiting());
    receipt.weather_failed = Some(1);
    receipt.ack = Some(s.revision + 1);
    s.observe_visual(&receipt);
    assert!(s.visual.weather.contains("ash"));
    receipt.ack = s.ack;
    s.observe_visual(&receipt);
    s.observe_visual(&receipt);
    assert_eq!(s.visual.weather.seq, 3);
    assert!(!s.visual.weather.contains("ash") && s.visual.weather.contains("rain"));
    assert_eq!(json!(s.visual_summary())["weatherFailure"]["id"], "ash");
    assert!(d.slots[1].visual.weather.contains("ash"));
    let mut again = layer_command(&d, &[1], "ash");
    again.editor = weather_editor(10);
    dispatch(&mut d, &again).unwrap();
    receipt.weather_seq = Some(4);
    d.slots[0].observe_visual(&receipt);
    assert!(d.slots[0].visual.weather.contains("ash"));
    assert!(d.slots[0].visual.weather.failure.is_none());
}

#[test]
fn waves_require_support_across_the_whole_audience() {
    let mut d = layered_displays();
    let modern = layered_poll(Some(8));
    d.slots[0].visual.weather.configure(true, &modern);
    let mut waves = layer_command(&d, &[1, 2], "waves");
    waves.editor = weather_editor(8);
    assert!(dispatch(&mut d, &waves).is_err());
    assert!(!d.slots[0].visual.weather.running());
    assert_eq!(d.slots[1].visual_summary().weather_version, Some(7));
    d.slots[1].visual.weather.configure(true, &modern);
    dispatch(&mut d, &waves).unwrap();
    let rain = layer_command(&d, &[1, 2], "rain");
    dispatch(&mut d, &rain).unwrap();
    for screen in &d.slots[..2] {
        let mut status = screen.visual_summary();
        assert_eq!(status.weather_version, Some(8));
        assert!(status.visual_cues.iter().any(|c| c.cue.kind == "waves"));
        status.retain_legacy_buttons(7);
        assert!(status.visual_cues.iter().all(|c| c.cue.kind != "waves"));
        assert_eq!(status.weather_cues.unwrap().len(), 2);
    }
    let weather = &mut d.slots[0].visual.weather;
    weather.configure(true, &layered_poll(None));
    assert!(!weather.contains("waves"));
    assert!(weather.contains("rain"));
}

#[test]
fn legacy_gm_keeps_one_stop_control_and_cannot_clear_a_newer_stack() {
    let mut d = layered_displays();
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    scene.version = 6;
    for kind in ["rain", "mist"] {
        let mut cue = title();
        cue.kind = kind.into();
        cue.id = kind.into();
        cue.text = None;
        cue.placement = None;
        scene.visual_cues.push(cue);
    }
    d.slots[0].item = Some(item);
    for id in ["rain", "mist"] {
        let mut cmd = layer_command(&d, &[1], id);
        cmd.editor = weather_editor(6);
        dispatch(&mut d, &cmd).unwrap();
    }
    let mut status = d.status("host", 1).current.visual;
    status.retain_legacy_buttons(6);
    assert_eq!(status.weather_cue.unwrap().id, "mist");
    assert_eq!(status.weather_seq, Some(2));
    let mut stop = layer_command(&d, &[1], "mist");
    stop.editor = weather_editor(6);
    stop.visual.cue_id = None;
    stop.action = Action::ClearVisual;
    dispatch(&mut d, &stop).unwrap();
    assert!(!d.slots[0].visual.weather.running());
    for id in ["rain", "mist"] {
        let cmd = layer_command(&d, &[1], id);
        dispatch(&mut d, &cmd).unwrap();
    }
    let mut stale = layer_command(&d, &[1], "rain");
    stale.editor = weather_editor(6);
    stale.visual.cue_id = None;
    stale.action = Action::ClearVisual;
    assert!(dispatch(&mut d, &stale).is_err());
    assert!(d.slots[0].visual.weather.multiple());
}

#[test]
fn camera_frames_keep_cue_deadlines_and_weather_but_replacements_clear_them() {
    let mut d = layered_displays();
    let scene = &d.slots[0]
        .item
        .as_ref()
        .unwrap()
        .picture
        .as_ref()
        .unwrap()
        .scene;
    let map = |source: &str, x: f64| {
        let mut item = picture_fixture();
        let picture = Arc::get_mut(item.picture.as_mut().unwrap()).unwrap();
        picture.scene = scene.clone();
        picture.scene.items.push(
            serde_json::from_value(json!({
                "id":"map", "kind":"map", "sourceId":source, "fit":"contain",
                "rect":[0,0,1,1], "view":{"center":[x,0.5],"zoom":2}
            }))
            .unwrap(),
        );
        item
    };
    let first = map("bay", 0.5);
    let next = map("bay", 0.6);
    let other = map("island", 0.6);
    d.slots[0].item = Some(first.clone());
    d.slots[1].item = Some(first);
    let mist = layer_command(&d, &[1], "mist");
    let title = command(&d, &[1, 2]);
    dispatch(&mut d, &mist).unwrap();
    dispatch(&mut d, &title).unwrap();
    let mut rain = layer_command(&d, &[1], "rain");
    rain.visual.weather_timed = true;
    dispatch(&mut d, &rain).unwrap();
    // Screen 2 lost the predecessor before fetching the camera frame.
    let lost = &mut d.slots[1];
    lost.present(&next, true, Instant::now());
    assert!(lost.visual.active.is_some());
    lost.observe_visual(&Poll {
        visual_seq: Some(1),
        ..Default::default()
    });
    assert!(lost.visual.active.is_none());
    let s = &mut d.slots[0];
    let before = s.visual.monitor(3, true);
    assert_eq!(before["weather"]["layers"].as_array().unwrap().len(), 2);
    // The final full-resolution repaint can have exactly the same camera.
    for _ in 0..2 {
        s.present(&next, true, Instant::now());
        assert_eq!(s.public_frame()["keepVisuals"], true);
        let after = s.visual.monitor(3, true);
        for key in ["seq", "startMs", "endMs", "cue", "weather"] {
            assert_eq!(after[key], before[key], "{key}");
        }
        assert_eq!(
            s.visual.last.as_ref().unwrap().request_id,
            title.visual.request_id
        );
    }
    s.visual.expire(before["endMs"].as_u64().unwrap() + 100);
    assert!(s.visual.active.is_none());
    assert_eq!(
        s.visual.monitor(3, true)["weather"]["layers"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    s.present(&other, true, Instant::now());
    assert!(s.public_frame().get("keepVisuals").is_none());
    assert!(!s.visual.weather.running());
}

#[test]
fn offscreen_highlights_keep_their_deadline_without_exposing_old_coordinates() {
    let mut visual = State::default();
    let mut cue = title();
    cue.kind = "highlight".into();
    let ring = |x: f64| Arc::new(json!({"kind":"focus","center":[x,0.5]}));
    visual.start(
        cue.clone(),
        "run".into(),
        playback::clock(),
        Origin::Manual,
        Some(ring(0.5)),
    );
    let before = visual.monitor(3, true);
    let mut geometry = share::scene::Geometry::default();
    visual.move_camera(&geometry);
    let hidden = visual.monitor(3, true);
    assert_eq!(hidden["hiddenFocus"], true);
    assert!(hidden.get("cue").is_none());
    geometry.highlights.insert(cue.id, ring(0.75));
    visual.move_camera(&geometry);
    let after = visual.monitor(3, true);
    assert_eq!(after["cue"]["center"], json!([0.75, 0.5]));
    for key in ["seq", "startMs", "endMs"] {
        assert_eq!(after[key], before[key]);
    }
}

#[test]
fn weather_keeps_unrelated_layers_and_receipts_when_replaced_or_stopped() {
    let mut d = layered_displays();
    let both = &[1, 2];
    let title = command(&d, both);
    dispatch(&mut d, &title).unwrap();
    for id in ["rain", "mist", "thunder"] {
        let cmd = layer_command(&d, both, id);
        dispatch(&mut d, &cmd).unwrap();
        dispatch(&mut d, &cmd).unwrap();
    }
    let old = d.slots[0].visual.wire(None);
    assert_eq!(old["cue"]["kind"], "title");
    assert_eq!(old["weather"]["seq"], 3);
    assert_eq!(old["weather"]["layers"][0]["cue"]["strength"], 25);
    assert!(!old["weather"].to_string().contains("Secret notes"));
    let now = playback::clock() + 200;
    d.slots[0].visual.weather.observe(
        &Poll {
            weather_seq: Some(3),
            weather_layers: Some(vec![2, 3]),
            ..Default::default()
        },
        now,
    );
    let mut stale_stop = layer_command(&d, both, "rain");
    stale_stop.action = Action::ClearVisual;
    let change = layer_command(&d, &[1], "storm");
    dispatch(&mut d, &change).unwrap();
    assert!(dispatch(&mut d, &stale_stop).is_err());
    let mut stop = layer_command(&d, &[1], "thunder");
    stop.action = Action::ClearVisual;
    dispatch(&mut d, &stop).unwrap();
    let first = &mut d.slots[0].visual;
    let packet = first.wire(None);
    let layers = packet["weather"]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 2);
    assert_eq!(layers[0], old["weather"]["layers"][1]);
    assert_eq!(layers[1]["cue"]["strength"], 100);
    assert_eq!(first.seq, 1);
    first.expire(now + 5000);
    let remaining = first.weather.layers(now + 5000).unwrap();
    assert_eq!(remaining.len(), 1);
    assert!(remaining[0].painted);
    assert_eq!(remaining[0].id, "mist");
    first.advance_picture();
    assert!(!first.weather.running());
    assert_eq!(d.slots[1].visual.wire(None)["weather"], old["weather"]);
}

#[test]
fn timed_weather_expires_independently_and_incompatible_group_starts_nothing() {
    let mut d = layered_displays();
    let rain = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &rain).unwrap();
    let mut strike = layer_command(&d, &[1, 2], "thunder");
    strike.visual.weather_timed = true;
    d.slots[1].visual.weather.layered = false;
    assert!(dispatch(&mut d, &strike).is_err());
    assert_eq!(d.slots[0].visual.weather.seq, 1);
    assert_eq!(d.slots[1].visual.weather.seq, 0);
    d.slots[1].visual.weather.layered = true;
    dispatch(&mut d, &strike).unwrap();
    let screen = &mut d.slots[0];
    let weather = &mut screen.visual.weather;
    let now = playback::clock() + 250;
    weather.observe(
        &Poll {
            weather_seq: Some(2),
            weather_layers: Some(vec![1, 2]),
            ..Default::default()
        },
        now,
    );
    let layers = weather.layers(now).unwrap();
    assert!(layers[0].remaining_ms.is_none());
    assert!(layers[1].remaining_ms.is_some());
    weather.expire(now + 1000);
    assert!(!weather.contains("thunder") && weather.contains("rain"));
    assert_eq!(weather.last.as_ref().unwrap().state, Outcome::Painted);
    assert_eq!(screen.visual.seq, 0);
    screen.observe_visual(&Poll {
        visual_seq: Some(0),
        visual_v2: true,
        weather_seq: Some(3),
        ..Default::default()
    });
    assert!(!screen.visual.weather.running());
}

#[test]
fn exact_group_excludes_independent_show_and_invalidates_after_split() {
    let mut displays = confirmed(Instant::now());
    let trigger = command(&displays, &[1, 2]);
    let stale = command(&displays, &[1]);
    displays.slots[1].visual.supported = false;
    assert!(dispatch(&mut displays, &trigger).is_err());
    assert!(displays.slots[0].visual.active.is_none());
    displays.slots[1].visual.supported = true;
    for targets in [&[1, 3], &[1, 1]] {
        let invalid = command(&displays, targets);
        assert!(dispatch(&mut displays, &invalid).is_err());
    }
    dispatch(&mut displays, &trigger).unwrap();
    dispatch(&mut displays, &trigger).unwrap();
    assert_eq!(displays.slots[0].visual.seq, 1);
    assert_eq!(displays.slots[1].visual.seq, 1);
    assert_eq!(displays.slots[2].visual.seq, 0);
    assert!(dispatch(&mut displays, &stale).is_err());
    let repeat = command(&displays, &[1, 2]);
    assert_eq!(displays.live_occurrence(0, 0).unwrap(), "test");
    let split = displays.live_occurrence(0, 1).unwrap();
    assert_ne!(split, "test");
    displays.slots[0].item.as_mut().unwrap().occurrence = split;
    assert!(dispatch(&mut displays, &repeat).is_err());
    assert_eq!(displays.live_occurrence(1, 2).unwrap(), "test");
}

#[test]
fn a_clear_outruns_redraw_without_extending_the_picture_lease() {
    let now = Instant::now();
    let mut d = confirmed(now);
    let mut late = command(&d, &[1]);
    late.visual.accept_by_ms = 0;
    assert!(dispatch(&mut d, &late).is_err());
    let trigger = command(&d, &[1]);
    dispatch(&mut d, &trigger).unwrap();
    let rev = d.slots[0].revision;
    let mut poll = Poll {
        ack: Some(rev),
        visual_seq: Some(0),
        ..Default::default()
    };
    let reply = d.slots[0].visual_reply("tv0", &poll, now).unwrap();
    assert_eq!(reply["state"], "visual");
    assert_eq!(reply["visual"]["cue"]["text"], "West Light");
    assert!(!reply.to_string().contains("private-cue-id"));
    assert!(!reply.to_string().contains("Secret notes"));
    d.slots[0].revealing = true;
    let blocked = command(&d, &[1]);
    assert!(dispatch(&mut d, &blocked).is_err());
    let mut clear = command(&d, &[1]);
    clear.action = Action::ClearVisual;
    dispatch(&mut d, &clear).unwrap();
    poll.visual_seq = Some(1);
    poll.visual_painted = Some(1);
    let s = &mut d.slots[0];
    s.observe_visual(&poll);
    let stop = s.visual_reply("tv0", &poll, now + POLL).unwrap();
    assert_eq!(stop["visual"]["seq"], 2);
    assert!(stop["visual"].get("cue").is_none());
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Cleared);
    assert_eq!(s.revision, rev);
    assert_eq!(s.lease, Some(now + LEASE));
    s.revealing = false;
    let restart = command(&d, &[1]);
    dispatch(&mut d, &restart).unwrap();
    dispatch(&mut d, &clear).unwrap();
    assert!(d.slots[0].visual.active.is_some());
    assert!(dispatch(&mut d, &blocked).is_err());
}

#[test]
fn automatic_effect_waits_for_paint_and_cannot_replay_on_retry() {
    let mut d = confirmed(Instant::now());
    let s = &mut d.slots[0];
    s.visual.pending = Some((title(), playback::clock() + 5000));
    let mut poll = Poll {
        ack: Some(0),
        visual_seq: Some(0),
        ..Default::default()
    };
    s.observe_visual(&poll);
    assert!(s.visual.active.is_none());
    poll.ack = s.ack;
    s.observe_visual(&poll);
    assert_eq!(s.visual.seq, 1);
    poll.visual_seq = Some(1);
    poll.visual_painted = Some(1);
    s.visual.active.as_mut().unwrap().start = 0;
    s.observe_visual(&poll);
    assert!(s.visual.painted());
    s.visual.expire(u64::MAX);
    assert!(s.visual.active.is_none());
    assert!(s.visual.painted());
    s.observe_visual(&poll);
    assert!(s.visual.active.is_none());
    s.visual
        .start(title(), "next".into(), 0, Origin::Manual, None);
    s.visual.expire(u64::MAX);
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Missed);
    s.observe_visual(&poll);
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Missed);
}

#[test]
fn status_for_eight_screens_carries_button_information_only() {
    let mut d = recipe_displays();
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    scene.version = 10;
    let original = d.slots[0]
        .item
        .as_ref()
        .unwrap()
        .picture
        .as_ref()
        .unwrap()
        .scene
        .visual_cues
        .last()
        .unwrap();
    scene.visual_cues = (0..12)
        .map(|i| {
            let mut cue = original.clone();
            cue.id = Uuid::new_v4().to_string();
            cue.name = format!("Haunted forest {i}");
            cue
        })
        .collect();
    let now = Instant::now();
    let mut buttons = vec![];
    for s in d.slots.iter_mut().take(8) {
        s.present(&item, false, now);
        s.visual.weather.configure(
            true,
            &Poll {
                recipe_level: 2,
                ..layered_poll(Some(8))
            },
        );
        let summary = json!(s.visual_summary());
        assert_eq!(summary["visualCues"].as_array().unwrap().len(), 12);
        for button in summary["visualCues"].as_array().unwrap() {
            assert_eq!(button["recipeLevel"], 2);
            assert!(button.get("recipe").is_none() && button.get("sourceId").is_none());
        }
        buttons.push(summary);
    }
    assert_eq!(buttons.len(), 8);
    let size = serde_json::to_vec(&buttons).unwrap().len();
    println!("8 screens × 12 recipe buttons: {size} bytes of visual status");
    assert!(size < 32 * 1024);
}
