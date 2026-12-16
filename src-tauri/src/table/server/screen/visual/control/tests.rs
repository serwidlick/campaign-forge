use super::*;
use crate::table::server::screen::tests::picture_fixture;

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
        d.commit_visual(plan, &cmd.visual, None, None)?;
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
        u64::MAX,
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
    s.visual.start(title(), "next".into(), 0, true, None);
    s.visual.expire(u64::MAX);
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Missed);
    s.observe_visual(&poll);
    assert_eq!(s.visual.last.as_ref().unwrap().state, Outcome::Missed);
}
