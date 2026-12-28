use super::*;
use crate::table::server::screen::tests::picture_fixture;

#[test]
fn captured_stop_ignores_other_starts_expiry_and_later_replays() {
    let mut d = layered_displays();
    let play = layer_command(&d, &[1, 2], "rain");
    dispatch(&mut d, &play).unwrap();
    let mut stop = layer_command(&d, &[1, 2], "rain");
    stop.action = Action::ClearVisual;
    stop.visual.hold_weather = false;
    let later = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &later).unwrap();
    let thunder = layer_command(&d, &[1, 2], "thunder");
    dispatch(&mut d, &thunder).unwrap();
    dispatch(&mut d, &stop).unwrap();
    assert!(d.slots[0].visual.contains("rain"));
    assert!(!d.slots[1].visual.contains("rain"));
    assert!(d.slots[..2].iter().all(|s| s.visual.contains("thunder")));
    let mut clear = layer_command(&d, &[1, 2], "thunder");
    clear.action = Action::ClearVisual;
    clear.visual.hold_weather = false;
    d.slots[0].visual.expire(u64::MAX);
    dispatch(&mut d, &clear).unwrap();
    assert!(d.slots[..2].iter().all(|s| s.visual.active.is_empty()));
}

#[test]
fn receipt_for_an_older_snapshot_only_applies_to_its_surviving_plays() {
    let mut d = layered_displays();
    let rain = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &rain).unwrap();
    let label = command(&d, &[1]);
    dispatch(&mut d, &label).unwrap();
    let later = layer_command(&d, &[1], "mist");
    dispatch(&mut d, &later).unwrap();
    let s = &mut d.slots[0];
    let start = s.visual.active[2].start;
    s.visual.observe(
        &Poll {
            visual_seq: Some(1),
            visual_layers: Some(vec![1, 3]),
            visual_failed: vec![2],
            ..Default::default()
        },
        start,
    );
    assert!(s.visual.active[0].painted);
    assert!(!s.visual.active[2].painted);
    s.visual.expire(start + 1001);
    let status = json!(s.visual_summary());
    assert_eq!(status["visualFailures"][0]["id"], "private-cue-id");
    assert_eq!(status["visualReceipts"][0]["seq"], 2);
    assert_eq!(status["visualReceipts"][0]["state"], "missed");
    assert_eq!(status["activeVisuals"][1]["seq"], 3);
    let replay = command(&d, &[1]);
    dispatch(&mut d, &replay).unwrap();
    let s = &mut d.slots[0];
    s.visual.observe(
        &Poll {
            visual_seq: Some(2),
            visual_layers: Some(vec![]),
            visual_failed: vec![2],
            ..Default::default()
        },
        start + 1200,
    );
    assert_eq!(
        s.visual.active.last().unwrap().request_id,
        replay.visual.request_id
    );
    assert!(s.visual.failures.is_empty());
}

#[test]
fn show_and_turn_survive_renewal_and_only_a_same_row_manual_play_has_priority() {
    let mut d = layered_displays();
    let s = &mut d.slots[0];
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    *scene = s
        .item
        .as_ref()
        .unwrap()
        .picture
        .as_ref()
        .unwrap()
        .scene
        .clone();
    let cues = &mut scene.visual_cues;
    cues[1].cue_event = Some(CueEvent::Show);
    cues[3].cue_event = Some(CueEvent::Turn);
    s.item = Some(item.clone());
    s.queue_visual(CueEvent::Show);
    let start = playback::clock();
    s.visual
        .start(title(), "title".into(), start, Origin::Manual, None, false);
    s.present_frame(&item, false, true, Instant::now());
    s.queue_visual(CueEvent::Turn);
    s.sent = Some(s.revision);
    s.observe_visual(&Poll {
        ack: s.sent,
        visual_seq: Some(0),
        visual_layers: Some(vec![]),
        ..Default::default()
    });
    assert_eq!(s.visual.active.len(), 3);
    assert!(
        s.visual.contains("private-cue-id")
            && s.visual.contains("rain")
            && s.visual.contains("mist")
    );
    let rain = s
        .visual
        .active
        .iter()
        .find(|a| a.cue.id == "rain")
        .unwrap()
        .cue
        .clone();
    s.visual
        .start(rain, "manual".into(), start, Origin::Manual, None, true);
    s.queue_visual(CueEvent::Show);
    assert!(s.visual.pending.is_empty());
    s.queue_visual(CueEvent::Turn);
    s.visual.advance_picture();
    assert!(s.visual.pending.is_empty());
}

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
        json!({"target":target,"revision":s.revision,"pairingRevision":s.approved_at,"seq":s.visual.seq,"plays":s.visual.active.iter().map(|a| a.seq).collect::<Vec<_>>()})
    }).collect::<Vec<_>>();
    serde_json::from_value(json!({"epoch":"host","playbackRevision":3,"action":"triggerVisual","presentationId":"test",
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
    let mut invalid = command(&d, &[1]);
    invalid.visual.hold_weather = true;
    assert!(dispatch(&mut d, &invalid).is_err());
    let start = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &start).unwrap();
    let title = command(&d, &[1]);
    dispatch(&mut d, &title).unwrap();
    let mut stop = command(&d, &[1]);
    stop.visual.cue_id = None;
    stop.visual.weather = true;
    stop.action = Action::ClearVisual;
    let s = &mut d.slots[0];
    let packet = s.visual.wire();
    assert_eq!(packet["layers"][0]["cue"]["kind"], "rain");
    assert_eq!(packet["layers"][1]["cue"]["kind"], "title");
    s.visual.observe(
        &Poll {
            visual_seq: Some(2),
            visual_layers: Some(vec![1]),
            ..Default::default()
        },
        playback::clock() + 100,
    );
    assert!(s.visual.active[0].painted);
    assert!(!s.visual.active[1].painted);
    dispatch(&mut d, &stop).unwrap();
    let s = &d.slots[0];
    assert_eq!(s.visual.active.len(), 1);
    assert_eq!(s.visual.seq, 3);
    assert_eq!(s.visual.wire()["layers"][0]["cue"]["kind"], "title");
    let restart = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &restart).unwrap();
    dispatch(&mut d, &stop).unwrap();
    assert!(d.slots[0].visual.contains("rain"));
    d.slots[0].visual.expire(u64::MAX);
    assert!(
        d.slots[0].visual.active.is_empty(),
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
    d.slots[1].visual.supported = false;
    let trigger = command(&d, &[1, 2]);
    assert!(dispatch(&mut d, &trigger).is_err());
    assert!(d.slots[0].visual.active.is_empty());
    d.slots[1].visual.supported = true;
    dispatch(&mut d, &trigger).unwrap();
    let packet = d.slots[0].visual.wire();
    assert_eq!(packet["layers"][0]["cue"]["kind"], "rain");
    assert!(packet["layers"][0]["cue"].get("name").is_none());
    d.slots[0].observe_visual(&Poll {
        visual_seq: Some(1),
        ..Default::default()
    });
    assert!(d.slots[0].visual.active.is_empty());
    assert!(!d.slots[1].visual.active.is_empty());
}

fn layered_displays() -> Displays {
    let mut d = confirmed(Instant::now());
    let mut item = picture_fixture();
    let scene = &mut Arc::get_mut(item.picture.as_mut().unwrap()).unwrap().scene;
    scene.version = crate::storage::scenes::LATEST_SCENE_VERSION;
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
    }
    d
}

impl State {
    fn contains(&self, id: &str) -> bool {
        self.active.iter().any(|a| a.cue.id == id)
    }
}

fn layer_command(d: &Displays, targets: &[usize], id: &str) -> Command {
    let mut cmd = command(d, targets);
    cmd.visual.hold_weather = true;
    cmd.visual.cue_id = Some(id.into());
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
    display.supported = false;
    assert!(!display.supports(&cue));
    cue.strength = None;
    assert!(!display.supports(&cue));
    cue.kind = "thunder".into();
    assert!(!display.supports(&cue));
    display.supported = true;
    assert!(display.supports(&cue));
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
        picture.scene.version = crate::storage::scenes::LATEST_SCENE_VERSION;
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
    }
    d
}

#[test]
fn atmosphere_requires_updated_editor_and_each_display() {
    let mut d = recipe_displays();
    let mut trigger = layer_command(&d, &[1, 2], "forest");
    trigger.editor.playback_revision = None;
    assert!(dispatch(&mut d, &trigger).is_err());
    trigger.editor.playback_revision = Some(crate::table::PLAYBACK_REVISION);
    d.slots[1].observe_visual(&Poll {
        visual_seq: Some(0),
        ..Default::default()
    });
    assert!(dispatch(&mut d, &trigger).unwrap_err().contains("Screen 2"));
    assert!(d.slots[0].visual.active.is_empty());
    let ack = d.slots[1].ack;
    d.slots[1].observe_visual(&Poll {
        visual_seq: Some(0),
        visual_layers: Some(vec![]),
        ack,
        ..Default::default()
    });
    dispatch(&mut d, &trigger).unwrap();
    let rain = layer_command(&d, &[1, 2], "rain");
    dispatch(&mut d, &rain).unwrap();
    for s in &mut d.slots[..2] {
        let live = s.visual.wire();
        assert_eq!(live["layers"].as_array().unwrap().len(), 2);
        assert!(!live.to_string().contains("Secret"));
        assert_eq!(s.visual.monitor(&[])["layers"], live["layers"]);
        assert!(!json!(s.visual_summary()).to_string().contains("density"));
        s.observe_visual(&Poll {
            visual_seq: Some(2),
            ack: s.ack,
            ..Default::default()
        });
        assert!(s.visual.active.is_empty());
        assert!(s.visual_summary().active_visuals.is_none());
    }
}

#[test]
fn late_failure_after_paint_retires_only_the_matching_display_layer() {
    let mut d = recipe_displays();
    for id in ["ash", "rain"] {
        let cmd = layer_command(&d, &[1, 2], id);
        dispatch(&mut d, &cmd).unwrap();
    }
    let s = &mut d.slots[0];
    let mut receipt = Poll {
        visual_seq: Some(2),
        visual_layers: Some(vec![1, 2]),
        ack: s.ack,
        ..Default::default()
    };
    s.visual.observe(&receipt, playback::clock() + 200);
    assert!(!s.visual.waiting());
    receipt.visual_failed = vec![1];
    receipt.ack = Some(s.revision + 1);
    s.observe_visual(&receipt);
    assert!(s.visual.contains("ash"));
    receipt.ack = s.ack;
    s.observe_visual(&receipt);
    s.observe_visual(&receipt);
    assert_eq!(s.visual.seq, 3);
    assert!(!s.visual.contains("ash") && s.visual.contains("rain"));
    assert_eq!(json!(s.visual_summary())["visualFailures"][0]["id"], "ash");
    assert!(d.slots[1].visual.contains("ash"));
    let again = layer_command(&d, &[1], "ash");
    dispatch(&mut d, &again).unwrap();
    receipt.visual_seq = Some(4);
    d.slots[0].observe_visual(&receipt);
    assert!(d.slots[0].visual.contains("ash"));
    assert!(d.slots[0].visual.failures.is_empty());
}

#[test]
fn waves_require_support_across_the_whole_audience() {
    let mut d = layered_displays();
    let waves = layer_command(&d, &[1, 2], "waves");
    d.slots[1].visual.supported = false;
    assert!(dispatch(&mut d, &waves).is_err());
    assert!(d.slots[0].visual.active.is_empty());
    assert!(d.slots[1].visual_summary().active_visuals.is_none());
    d.slots[1].visual.supported = true;
    dispatch(&mut d, &waves).unwrap();
    let rain = layer_command(&d, &[1, 2], "rain");
    dispatch(&mut d, &rain).unwrap();
    for screen in &d.slots[..2] {
        let status = screen.visual_summary();
        assert!(status.visual_cues.iter().any(|c| c.cue.kind == "waves"));
        assert_eq!(status.active_visuals.unwrap().len(), 2);
    }
}

#[test]
fn older_gm_cannot_start_or_clear_any_member_of_a_stack() {
    let mut d = layered_displays();
    for id in ["rain", "mist"] {
        let cmd = layer_command(&d, &[1], id);
        dispatch(&mut d, &cmd).unwrap();
    }
    let mut old = command(&d, &[1]);
    old.editor.playback_revision = None;
    assert!(dispatch(&mut d, &old).is_err());
    old.visual.cue_id = None;
    old.action = Action::ClearVisual;
    assert!(dispatch(&mut d, &old).is_err());
    assert_eq!(d.slots[0].visual.active.len(), 2);
}

#[test]
fn a_tracker_update_keeps_weather_and_clock_deadlines_without_camera_prediction() {
    let mut d = layered_displays();
    let mut first = picture_fixture();
    let picture = Arc::get_mut(first.picture.as_mut().unwrap()).unwrap();
    picture.scene.visual_cues = d.slots[0]
        .item
        .as_ref()
        .unwrap()
        .picture
        .as_ref()
        .unwrap()
        .scene
        .visual_cues
        .clone();
    for kind in ["progress", "countdown"] {
        picture.scene.items.push(
            serde_json::from_value(json!({
                "id":kind, "kind":kind, "fit":"contain", "rect":[0,0,1,1],
                "annotations":crate::storage::scenes::MapAnnotations::default(),
            }))
            .unwrap(),
        );
    }
    let mut next = picture_fixture();
    let changed = Arc::get_mut(next.picture.as_mut().unwrap()).unwrap();
    changed.scene = picture.scene.clone();
    changed.scene.items[0].progress = Some(scenes::Progress { value: 1, total: 6 });
    for slot in &mut d.slots[..2] {
        slot.item = Some(first.clone());
        slot.countdowns.present(&first, true);
    }
    let mist = layer_command(&d, &[1], "mist");
    dispatch(&mut d, &mist).unwrap();
    let slot = &mut d.slots[0];
    let layers = slot.visual.monitor(&[])["layers"].clone();
    let clocks = slot.countdowns.clocks.clone();
    slot.present_frame(&next, true, true, Instant::now());
    assert_eq!(slot.public_frame()["keepVisuals"], true);
    assert_eq!(slot.watch_frame()["cameraOnly"], false);
    assert_eq!(slot.visual.monitor(&[])["layers"], layers);
    assert_eq!(slot.countdowns.clocks, clocks);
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
                "annotations":crate::storage::scenes::MapAnnotations::default(),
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
    dispatch(&mut d, &mist).unwrap();
    let title = command(&d, &[1, 2]);
    dispatch(&mut d, &title).unwrap();
    let mut rain = layer_command(&d, &[1], "rain");
    rain.visual.hold_weather = false;
    dispatch(&mut d, &rain).unwrap();
    // Screen 2 lost the predecessor before fetching the camera frame.
    let lost = &mut d.slots[1];
    lost.present(&next, true, Instant::now());
    assert!(!lost.visual.active.is_empty());
    lost.observe_visual(&Poll {
        visual_layers: Some(vec![]),
        visual_seq: Some(1),
        ..Default::default()
    });
    assert!(lost.visual.active.is_empty());
    let s = &mut d.slots[0];
    let before = s.visual.monitor(&[]);
    assert_eq!(before["layers"].as_array().unwrap().len(), 3);
    // The final full-resolution repaint can have exactly the same camera.
    for _ in 0..2 {
        s.present(&next, true, Instant::now());
        assert_eq!(s.public_frame()["keepVisuals"], true);
        assert!(s.visual_summary().keep_visuals);
        let after = s.visual.monitor(&[]);
        for key in ["seq", "layers"] {
            assert_eq!(after[key], before[key], "{key}");
        }
        assert_eq!(
            s.visual.last.as_ref().unwrap().request_id,
            rain.visual.request_id
        );
    }
    let pending = s.visual.check();
    let poll = Poll {
        visual_layers: Some(vec![1, 2, 3]),
        visual_seq: Some(s.visual.seq),
        ..Default::default()
    };
    s.visual
        .expire(before["layers"][2]["endMs"].as_u64().unwrap() + 100);
    assert!(s.visual.contains("mist"));
    let mut frame = s.public_frame();
    assert_eq!(
        s.attach_visual(&mut frame, &poll, &pending, &[], Instant::now()),
        Err(STALE.into())
    );
    let fresh = s.visual.check();
    s.attach_visual(&mut frame, &poll, &fresh, &[], Instant::now())
        .unwrap();
    assert_eq!(frame["keepVisuals"], true);
    assert_eq!(frame["visual"]["layers"], json!([before["layers"][0]]));
    assert_eq!(frame["visual"]["layers"], s.visual.monitor(&[])["layers"]);
    s.present(&other, true, Instant::now());
    assert!(s.public_frame().get("keepVisuals").is_none());
    assert!(!s.visual_summary().keep_visuals);
    assert!(s.visual.active.is_empty());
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
        Some(Projection::new(&cue, (*ring(0.5)).clone()).unwrap()),
        false,
    );
    let before = visual.monitor(&[])["layers"][0].clone();
    assert!(visual.highlights());
    let mut geometry = share::scene::Geometry::default();
    visual.move_camera(&geometry);
    let hidden = visual.monitor(&[])["layers"][0].clone();
    assert_eq!(hidden["hiddenFocus"], true);
    assert!(hidden.get("cue").is_none());
    geometry.highlights.insert(cue.id, ring(0.75));
    visual.move_camera(&geometry);
    let after = visual.monitor(&[])["layers"][0].clone();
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
    let old = d.slots[0].visual.wire();
    assert_eq!(old["layers"][0]["cue"]["kind"], "title");
    assert_eq!(old["seq"], 4);
    assert_eq!(old["layers"][1]["cue"]["strength"], 25);
    assert!(!old.to_string().contains("Secret notes"));
    let now = playback::clock() + 200;
    d.slots[0].visual.observe(
        &Poll {
            visual_seq: Some(4),
            visual_layers: Some(vec![3, 4]),
            ..Default::default()
        },
        now,
    );
    let change = layer_command(&d, &[1], "storm");
    dispatch(&mut d, &change).unwrap();

    let mut stop = layer_command(&d, &[1], "thunder");
    stop.action = Action::ClearVisual;
    stop.visual.hold_weather = false;
    dispatch(&mut d, &stop).unwrap();
    let first = &mut d.slots[0].visual;
    let packet = first.wire();
    let layers = packet["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 4);
    for i in 0..3 {
        assert_eq!(layers[i], old["layers"][i]);
    }
    assert_eq!(layers[3]["cue"]["strength"], 100);
    assert_eq!(first.seq, 6);
    first.expire(now + 5000);
    assert_eq!(first.active.len(), 1);
    assert_eq!(first.active[0].cue.id, "mist");
    assert!(first.active[0].painted);
    first.advance_picture();
    assert!(first.active.is_empty());
    assert_eq!(d.slots[1].visual.wire()["layers"], old["layers"]);
}

#[test]
fn timed_weather_expires_independently_and_incompatible_group_starts_nothing() {
    let mut d = layered_displays();
    let rain = layer_command(&d, &[1], "rain");
    dispatch(&mut d, &rain).unwrap();
    let mut strike = layer_command(&d, &[1, 2], "thunder");
    strike.visual.hold_weather = false;
    d.slots[1].visual.supported = false;
    assert!(dispatch(&mut d, &strike).is_err());
    assert_eq!(d.slots[0].visual.seq, 1);
    assert_eq!(d.slots[1].visual.seq, 0);
    d.slots[1].visual.supported = true;
    dispatch(&mut d, &strike).unwrap();
    let screen = &mut d.slots[0];
    let weather = &mut screen.visual;
    let now = playback::clock() + 250;
    weather.observe(
        &Poll {
            visual_seq: Some(2),
            visual_layers: Some(vec![1, 2]),
            ..Default::default()
        },
        now,
    );
    let layers: Vec<_> = weather.active.iter().map(|a| a.summary(now)).collect();
    assert!(layers[0].remaining_ms.is_none());
    assert!(layers[1].remaining_ms.is_some());
    weather.expire(now + 1000);
    assert!(!weather.contains("thunder") && weather.contains("rain"));
    assert_eq!(weather.last.as_ref().unwrap().state, Outcome::Painted);
    assert_eq!(screen.visual.seq, 3);
    screen.observe_visual(&Poll {
        visual_seq: Some(3),
        ..Default::default()
    });
    assert!(screen.visual.active.is_empty());
}

#[test]
fn exact_group_excludes_independent_show_and_invalidates_after_split() {
    let mut displays = confirmed(Instant::now());
    let trigger = command(&displays, &[1, 2]);
    let stale = command(&displays, &[1]);
    displays.slots[1].visual.supported = false;
    assert!(dispatch(&mut displays, &trigger).is_err());
    assert!(displays.slots[0].visual.active.is_empty());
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
        visual_layers: Some(vec![]),
        ..Default::default()
    };
    let reply = d.slots[0].visual_reply("tv0", &poll, now).unwrap();
    assert_eq!(reply["state"], "visual");
    assert_eq!(reply["visual"]["layers"][0]["cue"]["text"], "West Light");
    assert!(!reply.to_string().contains("private-cue-id"));
    assert!(!reply.to_string().contains("Secret notes"));
    d.slots[0].revealing = true;
    let blocked = command(&d, &[1]);
    assert!(dispatch(&mut d, &blocked).is_err());
    let mut clear = command(&d, &[1]);
    clear.action = Action::ClearVisual;
    dispatch(&mut d, &clear).unwrap();
    poll.visual_seq = Some(1);
    poll.visual_layers = Some(vec![1]);
    let s = &mut d.slots[0];
    s.observe_visual(&poll);
    let stop = s.visual_reply("tv0", &poll, now + POLL).unwrap();
    assert_eq!(stop["visual"]["seq"], 2);
    assert_eq!(stop["visual"]["layers"], json!([]));
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Cleared);
    assert_eq!(s.revision, rev);
    assert_eq!(s.lease, Some(now + LEASE));
    s.revealing = false;
    let restart = command(&d, &[1]);
    dispatch(&mut d, &restart).unwrap();
    dispatch(&mut d, &clear).unwrap();
    assert!(!d.slots[0].visual.active.is_empty());
    assert!(dispatch(&mut d, &blocked).is_err());
}

#[test]
fn automatic_effect_waits_for_paint_and_cannot_replay_on_retry() {
    let mut d = confirmed(Instant::now());
    let s = &mut d.slots[0];
    s.visual.pending.push((title(), playback::clock() + 5000));
    let mut poll = Poll {
        ack: Some(0),
        visual_seq: Some(0),
        visual_layers: Some(vec![]),
        ..Default::default()
    };
    s.observe_visual(&poll);
    assert!(s.visual.active.is_empty());
    poll.ack = s.ack;
    s.observe_visual(&poll);
    assert_eq!(s.visual.seq, 1);
    poll.visual_seq = Some(1);
    poll.visual_layers = Some(vec![1]);
    s.visual.active[0].start = 0;
    s.observe_visual(&poll);
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Painted);
    s.visual.expire(u64::MAX);
    assert!(s.visual.active.is_empty());
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Painted);
    s.observe_visual(&poll);
    assert!(s.visual.active.is_empty());
    s.visual
        .start(title(), "next".into(), 0, Origin::Manual, None, false);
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
    scene.version = crate::storage::scenes::LATEST_SCENE_VERSION;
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
        s.visual.supported = true;
        let summary = json!(s.visual_summary());
        assert_eq!(summary["visualCues"].as_array().unwrap().len(), 12);
        for button in summary["visualCues"].as_array().unwrap() {
            assert!(button.get("recipeLevel").is_none());
            assert!(button.get("recipe").is_none() && button.get("sourceId").is_none());
        }
        buttons.push(summary);
    }
    assert_eq!(buttons.len(), 8);
    let size = serde_json::to_vec(&buttons).unwrap().len();
    println!("8 screens × 12 recipe buttons: {size} bytes of visual status");
    assert!(size < 32 * 1024);
}
