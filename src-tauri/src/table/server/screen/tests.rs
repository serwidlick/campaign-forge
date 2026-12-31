use super::*;

#[test]
fn shared_display_fixture_matches_public_output_before_and_after_delivery() {
    // The same fixture drives the browser, installed TV and GM mounts.
    let expected: Value = serde_json::from_str(include_str!(
        "../../../../../tests/fixtures/display-output.json"
    ))
    .unwrap();
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.phase = Phase::Connected;
    tv.token = Some("receiver".into());
    tv.revision = 3;
    tv.present(
        &Presentation {
            occurrence: "private".into(),
            card_approvals: Default::default(),
            picture: None,
            source: None,
            fingerprint: "private".into(),
            owner: None,
            title: "At the quay".into(),
            text: "Three bells at dusk.".into(),
        },
        false,
        now,
    );
    assert_eq!(tv.public_frame(), expected);
    assert!(tv.lease.is_none() && tv.sent.is_none() && tv.ack.is_none());
    assert_eq!(tv.frame("receiver", Some(4), now, now).unwrap(), expected);
    assert_eq!(tv.public_frame(), expected);
    assert_eq!(tv.lease, Some(now + LEASE));
    assert_eq!(tv.sent, Some(4));
    assert!(tv.ack.is_none());
}

#[test]
fn observing_output_never_extends_a_receiver_lease() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(folder.path().to_str().unwrap().into(), "A".into(), None)
        .unwrap();
    let hub = ScreenHub::new(&state).unwrap();
    let status = hub
        .change(|screens, now| {
            let tv = &mut screens.slots[0];
            *tv = sound_screen(now, false);
            Ok(json!(tv.summary(1)))
        })
        .unwrap();
    let watch = |input| {
        let input = serde_json::from_value(input).unwrap();
        hub.snapshot(&state, None, &input, Duration::ZERO).unwrap()
    };
    let input = json!({"epoch":hub.epoch,"target":1,"pairingRevision":status["pairingRevision"]});
    let mut message = json!({"action":"preview","target":1,"epoch":hub.epoch,"revision":status["revision"],"message":"Three bells."});
    let send = |message| {
        let cmd = serde_json::from_value(message).unwrap();
        hub.command(&state, None, cmd, Instant::now()).unwrap()
    };
    let preview = send(message.clone()).preview.unwrap();
    message["proof"] = json!(preview.proof);
    message["action"] = json!("show");
    let status = send(message);
    let issued = hub
        .change(|screens, now| {
            let tv = &mut screens.slots[0];
            tv.frame("tv", Some(status.current.revision), now, now)?;
            Ok((tv.lease, tv.last_seen, tv.sent, tv.ack))
        })
        .unwrap();
    let before = watch(input.clone());
    assert_eq!(before["output"]["text"], "Three bells.");
    hub.change(|screens, now| {
        let tv = &mut screens.slots[0];
        assert_eq!((tv.lease, tv.last_seen, tv.sent, tv.ack), issued);
        tv.lease = Some(now);
        Ok(())
    })
    .unwrap();
    let after = watch(input);
    assert_eq!(after["output"]["state"], "blank");
    assert!(after["version"].as_u64() > before["version"].as_u64());
    assert_eq!(after["expired"], true);
}

fn sound_screen(now: Instant, supported: bool) -> Session {
    let mut tv = Session::new(now);
    tv.phase = Phase::Pending;
    tv.token = Some("tv".into());
    tv.apply(Action::Allow, None, now).unwrap();
    tv.frame("tv", None, now, now).unwrap();
    let poll = serde_json::from_value(json!({
        "pages":1, "ack":tv.revision, "soundTest":{"supported":supported}
    }))
    .unwrap();
    assert!(tv.acknowledge("tv", &poll, now).unwrap());
    tv
}

#[test]
fn sound_test_checks_every_target_and_the_original_revision_before_starting() {
    let now = Instant::now();
    let mut displays = Displays::new(now);
    for (index, tv) in displays.slots.iter_mut().enumerate() {
        *tv = sound_screen(now, index != MAX_SCREENS - 1);
    }
    let group = displays.group_revision();
    let cmd = serde_json::from_value(json!({
        "action":"testSound", "target":0, "epoch":"host", "revision":group
    }))
    .unwrap();
    assert!(displays.apply("host", &cmd, 0, now).is_err());
    assert_eq!(displays.group_revision(), group);
    assert!(displays.slots.iter().all(|tv| !tv.sound_test.active()));
    assert_eq!(
        json!(displays.status("host", MAX_SCREENS))["soundTest"],
        "unsupported"
    );
    displays.slots[MAX_SCREENS - 1] = sound_screen(now, true);
    let waiting = displays.slots.each_ref().map(|tv| tv.changed.subscribe());
    displays.apply("host", &cmd, 0, now).unwrap();
    // The clip starts soon, so no screen may sit out its poll first.
    assert!(waiting.iter().all(|poll| poll.has_changed().unwrap()));
    assert!(displays.apply("host", &cmd, 0, now).is_err());
    for (index, tv) in displays.slots.iter_mut().enumerate() {
        assert_eq!(tv.summary(index + 1).display, "blank");
        assert_eq!(tv.poll_wait(now), Duration::from_millis(500));
        assert!(tv.sound_segment_delay("tv", tv.revision, 0, now).is_err());
        let delay = index as i64 * 250;
        let received = now + Duration::from_millis(delay as u64);
        tv.frame("tv", None, now, received).unwrap();
        assert_eq!(
            tv.sound_segment_delay("tv", tv.revision, 0, received),
            Ok(1500 - delay)
        );
        let later = now + Duration::from_secs(2);
        assert_eq!(
            tv.sound_segment_delay("tv", tv.revision, 1, later),
            Ok(-500)
        );
        assert!(
            tv.sound_segment_delay("tv", tv.revision - 1, 0, now)
                .is_err()
        );
        assert_eq!(tv.last_seen, now);
        assert!(tv.lease.is_none() && tv.ack.is_none());
        tv.apply(Action::Blank, None, later).unwrap();
        assert_eq!(tv.summary(index + 1).display, "clearing");
        assert_eq!(tv.lease, Some(now + LEASE));
        assert!(
            tv.sound_segment_delay("tv", tv.revision - 1, 0, later)
                .is_err()
        );
    }
}

#[test]
fn a_hidden_screen_can_confirm_blank_but_cannot_keep_or_start_a_sound_test() {
    let now = Instant::now();
    let mut tv = sound_screen(now, true);
    tv.start_sound_test(now);
    let revision = tv.revision;
    tv.frame("tv", None, now, now).unwrap();
    let mut poll: Poll = serde_json::from_value(json!({
        "pages":1, "ack":revision, "background":true,
        "soundTest":{"supported":true, "revision":revision, "status":"playing"}
    }))
    .unwrap();
    assert!(tv.acknowledge("tv", &poll, now).unwrap());
    let summary = json!(tv.summary(2));
    assert_eq!(summary["display"], "blank");
    assert_eq!(summary["background"], true);
    assert_eq!(summary["soundTest"], "interrupted");
    assert!(tv.sound_segment_delay("tv", revision, 0, now).is_err());
    assert_eq!(
        tv.check_sound_test(2, now).unwrap_err(),
        "Bring Screen 2 to the foreground to test sound."
    );

    poll.background = false;
    assert!(tv.acknowledge("tv", &poll, now).unwrap());
    assert!(json!(tv.summary(2)).get("background").is_none());
    assert!(!tv.sound_test.active());
    tv.check_sound_test(2, now).unwrap();
}

#[test]
fn sound_receipts_cannot_extend_expiry_or_restart_an_interrupted_test() {
    let now = Instant::now();
    let mut tv = sound_screen(now, true);
    tv.start_sound_test(now);
    let rev = tv.revision;
    let receipt = |revision: u64, status: &str| {
        serde_json::from_value(json!({
            "pages":1, "ack":revision, "soundTest":{"supported":true, "revision":revision, "status":status}
        })).unwrap()
    };
    let state = |tv: &Session| json!(tv.summary(1))["soundTest"].clone();
    tv.frame("tv", None, now, now).unwrap();
    tv.acknowledge("tv", &receipt(rev - 1, "failed"), now)
        .unwrap();
    assert_eq!(state(&tv), "buffering");
    tv.acknowledge("tv", &receipt(rev, "blocked"), now).unwrap();
    assert_eq!(state(&tv), "blocked");
    let after = now + Duration::from_millis(9180);
    let mut late = sound_screen(now, true);
    late.start_sound_test(now);
    late.expire(after);
    assert_eq!(state(&late), "interrupted");
    tv.expire(after);
    assert!(tv.sound_segment_delay("tv", rev, 0, after).is_err());
    assert_eq!(
        tv.frame("tv", None, after, after).unwrap()["soundTest"],
        true
    );
    tv.expire(after + POLL);
    assert!(
        tv.frame("tv", None, after, after + POLL)
            .unwrap()
            .get("soundTest")
            .is_none()
    );
    assert_eq!(state(&tv), "timedOut");
    assert_eq!(tv.poll_wait(after + POLL), POLL);
    let retry = after + POLL;
    tv.check_sound_test(1, retry).unwrap();
    tv.start_sound_test(retry);
    tv.frame("tv", None, retry, retry).unwrap();
    tv.acknowledge("tv", &receipt(tv.revision, "playing"), retry)
        .unwrap();
    assert_eq!(state(&tv), "playing");
    let mut interrupted = receipt(tv.revision, "playing");
    interrupted.ack = None;
    tv.acknowledge("tv", &interrupted, retry).unwrap();
    assert_eq!(state(&tv), "interrupted");
    assert!(
        tv.frame("tv", None, retry, retry)
            .unwrap()
            .get("soundTest")
            .is_none()
    );
    tv.acknowledge("tv", &receipt(tv.revision, "playing"), retry)
        .unwrap();
    assert_eq!(state(&tv), "interrupted");
    tv.start_sound_test(retry);
    tv.frame("tv", None, retry, retry).unwrap();
    tv.acknowledge("tv", &receipt(tv.revision, "finished"), retry)
        .unwrap();
    assert_eq!(state(&tv), "finished");
    assert!(tv.sound_segment_delay("tv", tv.revision, 0, retry).is_err());
}

#[test]
fn cancellation_prevents_late_sound_without_restart_of_an_active_test() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(folder.path().to_str().unwrap().into(), "A".into(), None)
        .unwrap();
    let hub = ScreenHub::new(&state).unwrap();
    let revision = hub
        .change(|screens, now| {
            screens.slots[0] = sound_screen(now, true);
            Ok(screens.slots[0].revision)
        })
        .unwrap();
    let send = |action: &str, revision: u64, received| {
        let cmd = serde_json::from_value(json!({
            "action":action, "epoch":hub.epoch, "target":1, "revision":revision
        }))
        .unwrap();
        hub.command(&state, None, cmd, received)
    };
    let late = send("testSound", revision, Instant::now() - SHOW_LIMIT);
    assert!(late.err().unwrap().contains("timed out"));
    send("cancelShow", revision, Instant::now()).unwrap();
    assert!(send("testSound", revision, Instant::now()).is_err());

    // Confirm the new blank revision and deliberately start a fresh test.
    hub.change(|screens, now| {
        let tv = &mut screens.slots[0];
        tv.frame("tv", None, now, now)?;
        let poll = serde_json::from_value(json!({
            "pages":1, "ack":tv.revision, "soundTest":{"supported":true}
        }))
        .unwrap();
        tv.acknowledge("tv", &poll, now)?;
        Ok(())
    })
    .unwrap();
    let test = send("testSound", revision + 1, Instant::now())
        .unwrap()
        .current
        .revision;
    let frame = || {
        hub.change(|screens, now| screens.slots[0].frame("tv", None, now, now))
            .unwrap()
    };
    assert_eq!(frame()["soundRevision"], test);
    // Cancelling an unsuccessful Show retires its revision but leaves
    // the in-flight sound segment and subsequent receipts valid.
    send("cancelShow", test, Instant::now()).unwrap();
    assert_eq!(frame()["soundRevision"], test);
    hub.change(|screens, now| {
        let tv = &mut screens.slots[0];
        assert_ne!(tv.revision, test);
        assert!(tv.sound_segment_delay("tv", test, 2, now).is_ok());
        let poll = serde_json::from_value(json!({
            "pages":1, "ack":tv.revision, "soundTest":{"supported":true,"revision":test,"status":"finished"}
        })).unwrap();
        tv.acknowledge("tv", &poll, now)?;
        assert_eq!(json!(tv.summary(1))["soundTest"], "finished");
        assert!(tv.sound_segment_delay("tv", test, 3, now).is_err());
        Ok(())
    }).unwrap();
}

#[test]
fn expired_pairings_never_authorise_a_late_approval() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.apply(Action::Open, None, now).unwrap();
    screen.expire(now + PAIR_WINDOW);
    assert!(screen.phase == Phase::Idle);
    screen.apply(Action::Open, None, now).unwrap();
    screen.phase = Phase::Pending;
    screen.token = Some("old".into());
    screen.expire(now + PAIR_WINDOW);
    assert!(screen.apply(Action::Allow, None, now).is_err());
    assert_eq!(
        screen.frame("old", None, now, now).unwrap()["state"],
        "closed"
    );
    assert!(screen.frame("unknown", None, now, now).is_err());
}

#[test]
fn explicit_leave_wakes_pending_polls_and_releases_a_closing_screen() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.phase = Phase::Pending;
    screen.token = Some("tv".into());
    screen.apply(Action::Allow, None, now).unwrap();
    screen.lease = Some(now + LEASE);
    screen.apply(Action::Disconnect, None, now).unwrap();
    let waiting = screen.changed.subscribe();
    let leave = Poll {
        leave: true,
        pages: 1,
        ..Default::default()
    };
    assert!(screen.acknowledge("unknown", &leave, now).is_err());
    assert!(!waiting.has_changed().unwrap());
    assert!(!screen.acknowledge("tv", &leave, now).unwrap());
    assert!(waiting.has_changed().unwrap());
    assert!(screen.lease.is_none());
    screen.apply(Action::Open, None, now).unwrap();
}

#[test]
fn only_the_active_display_can_confirm_a_clear_after_lease_expiry() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.phase = Phase::Pending;
    screen.token = Some("tv".into());
    screen.apply(Action::Allow, None, now).unwrap();
    screen.lease = Some(now + LEASE);
    screen.expire(now + LEASE);
    let leave = Poll {
        leave: true,
        pages: 1,
        ..Default::default()
    };
    assert!(screen.acknowledge("other", &leave, now + LEASE).is_err());
    assert!(screen.expired);
    assert!(!screen.acknowledge("tv", &leave, now + LEASE).unwrap());
    assert!(screen.phase == Phase::Idle);
    assert!(!screen.expired);
}

#[test]
fn no_clear_receipt_means_no_replacement_until_expiry() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.phase = Phase::Pending;
    screen.token = Some("one".into());
    screen.apply(Action::Allow, None, now).unwrap();
    let old = screen.revision;
    screen.lease = Some(now + LEASE);
    screen.apply(Action::Disconnect, None, now).unwrap();
    assert_eq!(screen.summary(1).display, "clearing");
    screen
        .acknowledge(
            "one",
            &Poll {
                ack: Some(old),
                pages: 1,
                ..Default::default()
            },
            now,
        )
        .unwrap();
    assert!(screen.apply(Action::Open, None, now).is_err());
    screen.expire(now + LEASE);
    assert_eq!(screen.summary(1).display, "expired");
    screen.apply(Action::Open, None, now + LEASE).unwrap();
    assert_eq!(
        screen.frame("one", None, now, now).unwrap()["state"],
        "closed"
    );
}

#[test]
fn blank_wins_over_an_in_flight_render_and_a_delayed_receipt() {
    let now = Instant::now();
    let mut screen = Session::new(now);
    screen.phase = Phase::Pending;
    screen.token = Some("tv".into());
    screen.apply(Action::Allow, None, now).unwrap();
    let approved = screen.revision;
    screen.advance();
    let old = screen.revision;
    screen.sent = Some(old);
    screen.lease = Some(now + LEASE);
    let blank: Command =
        serde_json::from_value(json!({"action":"blank","epoch":"host","revision":approved}))
            .unwrap();
    assert!(screen.check("other", &blank).is_err());
    screen.check("host", &blank).unwrap();
    screen.apply(Action::Blank, None, now).unwrap();
    assert!(
        !screen
            .acknowledge(
                "tv",
                &Poll {
                    ack: Some(old),
                    pages: 10,
                    ..Default::default()
                },
                now
            )
            .unwrap()
    );
    assert_eq!(screen.summary(1).display, "clearing");
    assert_eq!(
        screen.frame("tv", Some(old), now, now).unwrap()["state"],
        "blank"
    );
    assert!(
        screen
            .acknowledge(
                "tv",
                &Poll {
                    ack: Some(screen.revision),
                    pages: 1,
                    ..Default::default()
                },
                now
            )
            .unwrap()
    );
    assert_eq!(screen.summary(1).display, "blank");
    assert!(screen.lease.is_none());
    screen.retire("Done");
    screen.phase = Phase::Pending;
    screen.apply(Action::Allow, None, now).unwrap();
    assert!(screen.check("host", &blank).is_err());
}

#[tokio::test]
async fn blanking_another_tv_interrupts_group_confirmation_immediately() {
    let now = Instant::now();
    let mut displays = Displays::new(now);
    for screen in &mut displays.slots[..2] {
        screen.phase = Phase::Pending;
        screen.apply(Action::Allow, None, now).unwrap();
    }
    let sent = displays.status("host", 0);
    let hub = ScreenHub {
        epoch: "host".into(),
        campaign: Default::default(),
        source_edits: Mutex::new(()),
        displays: Mutex::new(displays),
        connecting: watch::channel(false).0,
    };
    let waiting = hub.confirm_update(sent, None, None, false);
    tokio::pin!(waiting);
    assert!(futures_util::poll!(&mut waiting).is_pending());

    // The first TV never replies. The second TV's Blank alone must wake
    // the group and reject this update without waiting for the timeout.
    hub.change(|displays, now| displays.slots[1].apply(Action::Blank, None, now))
        .unwrap();
    assert!(matches!(
        futures_util::poll!(&mut waiting),
        std::task::Poll::Ready(Err(error)) if error == STALE
    ));
}

/// The announcement to screens must end when nobody comes, even if the GM's
/// window no longer asks for the status.
#[test]
fn waiting_for_a_screen_ends_without_another_request() {
    let now = Instant::now();
    let hub = ScreenHub {
        epoch: "host".into(),
        campaign: Default::default(),
        source_edits: Mutex::new(()),
        displays: Mutex::new(Displays::new(now)),
        connecting: watch::channel(false).0,
    };
    let connecting = hub.connecting();
    hub.change(|displays, now| displays.slots[0].apply(Action::Open, None, now))
        .unwrap();
    hub.expire();
    assert!(*connecting.borrow());
    hub.displays.lock().unwrap().slots[0].deadline = now;
    hub.expire();
    assert!(!*connecting.borrow());
}

#[test]
fn lost_receipts_cannot_renew_forever_or_shortcut_a_later_lease() {
    let now = Instant::now();
    let later = now + Duration::from_secs(4);
    let mut screen = Session::new(now);
    screen.phase = Phase::Connected;
    screen.token = Some("tv".into());
    screen.item = Some(Presentation {
        occurrence: "message".into(),
        card_approvals: Default::default(),
        picture: None,
        source: None,
        fingerprint: "one".into(),
        owner: None,
        title: "Quick message".into(),
        text: "Hello".into(),
    });
    let rev = screen.revision;
    screen.frame("tv", Some(rev), later, later).unwrap();
    screen.frame("tv", Some(rev), now, later).unwrap();
    assert_eq!(screen.lease, Some(later + LEASE));
    screen
        .acknowledge(
            "tv",
            &Poll {
                ack: Some(rev),
                pages: 2,
                ..Default::default()
            },
            later,
        )
        .unwrap();
    assert_eq!(screen.summary(1).display, "showing");
    for offset in [0, 4, 8, 12] {
        let retry = later + Duration::from_secs(offset);
        screen
            .acknowledge(
                "tv",
                &Poll {
                    ack: None,
                    pages: 1,
                    ..Default::default()
                },
                retry,
            )
            .unwrap();
        assert_eq!(screen.summary(1).display, "sending");
        screen.frame("tv", Some(rev), retry, retry).unwrap();
    }
    screen.expire(later + LEASE);
    assert!(screen.item.is_none());
    assert_eq!(screen.summary(1).display, "clearing");
    screen.expire(later + LEASE + Duration::from_secs(12));
    assert_eq!(screen.summary(1).display, "expired");
}

pub(super) fn picture_fixture() -> Presentation {
    Presentation {
        occurrence: "test".into(),
        card_approvals: Default::default(),
        picture: Some(Arc::new(Picture {
            date_labels: HashMap::new(),
            show: Default::default(),
            can_advance_day: false,
            turn_rosters: HashMap::new(),
            review_required: false,
            active_turn: None,
            motion_frame: false,
            geometry: share::scene::Geometry::default(),
            whole_body: false,
            image: media::Image::Flat {
                png: Bytes::new(),
                thumbnail: String::new(),
                poster: None,
            },
            scene: serde_json::from_value(json!({
                "version":crate::storage::scenes::LATEST_SCENE_VERSION,"order":0,"name":"GM only","canvas":[16,9],"items":[]
            }))
            .unwrap(),
            saved: true.into(),
            digest: String::new(),
            approved_sources: String::new(),
            approved: Default::default(),
        })),
        source: None,
        fingerprint: String::new(),
        owner: None,
        title: String::new(),
        text: String::new(),
    }
}

#[test]
fn camera_watch_is_independent_of_receiver_effects() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    let map = |x: f64| {
        let mut item = picture_fixture();
        let picture = Arc::get_mut(item.picture.as_mut().unwrap()).unwrap();
        picture.scene.items.push(
            serde_json::from_value(json!({
                "id":"layer","kind":"map","sourceId":"coast","fit":"contain",
                "annotations":crate::storage::scenes::MapAnnotations::default(),
                "rect":[0,0,1,1],"view":{"center":[x,0.5],"zoom":2}
            }))
            .unwrap(),
        );
        item
    };
    tv.present(&map(0.5), false, now);
    assert_eq!(tv.watch_frame()["cameraOnly"], false);
    let item = map(0.65);
    tv.present(&item, true, now);
    assert!(tv.public_frame().get("cameraOnly").is_none());
    assert!(tv.watch_frame().get("keepVisuals").is_none());
    assert_eq!(tv.watch_frame()["cameraOnly"], true);
    tv.visual.supported = true;
    tv.present_frame(&item, false, true, now);
    assert_eq!(tv.watch_frame()["keepVisuals"], true);
    assert_eq!(tv.watch_frame()["cameraOnly"], false);
    tv.clear();
    assert!(tv.watch_frame().get("cameraOnly").is_none());
}

#[test]
fn an_unpainted_show_still_has_a_deadline_in_the_background() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.phase = Phase::Connected;
    tv.token = Some("tv".into());
    tv.present(&picture_fixture(), false, now);
    let poll = Poll {
        background: true,
        dimensions: Some([1280, 720]),
        pages: 1,
        ..Default::default()
    };
    let later = now + POLL;
    tv.acknowledge("tv", &poll, later).unwrap();
    tv.frame("tv", Some(tv.revision), later, later).unwrap();
    assert_eq!(tv.summary(1).display, "sending");
    assert_eq!(tv.render_due, Some(now + LEASE));
    assert_eq!(tv.lease, Some(later + LEASE));
    tv.expire(now + LEASE);
    assert!(tv.failed && tv.item.is_none());
}

#[test]
fn background_polls_preserve_the_last_paint_without_confirming_or_renewing_it() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.phase = Phase::Connected;
    tv.token = Some("tv".into());
    let picture = picture_fixture();
    tv.present(&picture, false, now);
    let painted = tv.revision;
    tv.frame("tv", Some(painted), now, now).unwrap();
    let mut poll = Poll {
        ack: Some(painted),
        dimensions: Some([1280, 720]),
        pages: 1,
        ..Default::default()
    };
    assert!(tv.acknowledge("tv", &poll, now).unwrap());
    assert_eq!(tv.summary(1).display, "showing");

    let hidden = now + Duration::from_secs(1);
    poll.background = true;
    poll.ack = None;
    tv.acknowledge("tv", &poll, hidden).unwrap();
    assert_eq!(tv.summary(1).display, "background");
    assert!(tv.ack.is_none() && tv.render_due.is_none());
    assert!(tv.can_redraw());
    assert_eq!(tv.lease, Some(now + LEASE));

    // Even a matching receipt for an issued redraw cannot claim an unseen paint.
    tv.present(&picture, true, hidden);
    let redraw = tv.revision;
    tv.frame("tv", Some(redraw), hidden, hidden).unwrap();
    poll.ack = Some(redraw);
    tv.acknowledge("tv", &poll, hidden + POLL).unwrap();
    assert_eq!(tv.summary(1).display, "background");
    assert!(tv.ack.is_none() && tv.render_due.is_none());
    assert_eq!(tv.last_paint.as_ref().unwrap().revision, painted);
    assert!(tv.can_redraw());
    assert_eq!(tv.lease, Some(hidden + LEASE));

    let visible = hidden + POLL + POLL;
    poll.background = false;
    poll.ack = None;
    tv.acknowledge("tv", &poll, visible).unwrap();
    assert_eq!(tv.summary(1).display, "sending");
    assert_eq!(tv.render_due, Some(visible + LEASE));
    tv.frame("tv", Some(redraw), visible, visible).unwrap();
    assert_eq!(tv.summary(1).display, "sending");
    poll.ack = Some(redraw);
    assert!(tv.acknowledge("tv", &poll, visible).unwrap());
    assert_eq!(tv.summary(1).display, "showing");
    assert_eq!(tv.last_paint.as_ref().unwrap().revision, redraw);
    assert!(tv.render_due.is_none());

    poll.background = true;
    poll.ack = None;
    tv.acknowledge("tv", &poll, visible + POLL).unwrap();
    tv.expire(visible + LEASE);
    assert!(tv.item.is_none());
    assert_eq!(tv.summary(1).display, "expired");
}

#[test]
fn a_confirmed_poster_can_be_recovered_but_never_offers_live_editing() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.phase = Phase::Connected;
    let mut picture = picture_fixture();
    Arc::get_mut(picture.picture.as_mut().unwrap())
        .unwrap()
        .scene
        .still = true;
    tv.present(&picture, false, now);
    assert!(tv.summary(1).live_eligibility.is_none());
    tv.ack = Some(tv.revision);
    let summary = json!(tv.summary(1));
    assert_eq!(summary["display"], "showing");
    assert_eq!(summary["liveEligibility"], "poster");
}

#[test]
fn a_pointer_cannot_extend_the_check_or_lease_and_expires_across_live_edits() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.phase = Phase::Connected;
    tv.token = Some("tv".into());
    let picture = picture_fixture();
    tv.present(&picture, false, now);
    assert!(!tv.source_confirmed);
    tv.sent = Some(tv.revision);
    tv.lease = Some(now + LEASE);
    tv.acknowledge(
        "tv",
        &Poll {
            ack: tv.sent,
            dimensions: Some([1280, 720]),
            ..Default::default()
        },
        now,
    )
    .unwrap();
    assert!(tv.source_confirmed);
    tv.next_check = Some(now + POLL);
    let mut request = Poll {
        ack: tv.ack,
        pointer_seq: Some(0),
        dimensions: Some([1280, 720]),
        ..Default::default()
    };
    tv.set_pointer(Some([0.25, 0.75]), now);
    assert_eq!(tv.pointer_wait(&request, now), Duration::ZERO);
    assert!(tv.pointer_reply("other", &request, now).is_none());
    assert!(tv.pointer_reply("tv", &request, now).is_some());
    assert!(tv.pointer_reply("tv", &request, now + POLL).is_none());
    assert_eq!(tv.next_check, Some(now + POLL));
    assert_eq!(tv.lease, Some(now + LEASE));
    tv.next_check = Some(now + LEASE + POLL);
    assert!(tv.pointer_reply("tv", &request, now + LEASE).is_none());
    request.pointer_seq = Some(1);
    assert!(tv.pointer_reply("tv", &request, now).is_none());
    assert_eq!(tv.pointer_wait(&request, now), Duration::from_secs(2));

    tv.present(&picture, true, now + Duration::from_secs(1));
    assert!(tv.source_confirmed);
    assert!(tv.ack.is_none());
    assert_eq!(tv.pointer.json(), json!({"seq":1,"point":[0.25,0.75]}));
    assert!(tv.pointer_reply("tv", &request, now).is_none());
    tv.expire(now + Duration::from_secs(2));
    assert_eq!(tv.pointer.json(), json!({"seq":2,"point":null}));
    tv.set_pointer(Some([0.2, 0.1]), now);
    tv.present(&picture, false, now);
    assert_eq!(tv.pointer.json(), json!({"seq":0,"point":null}));
}

#[tokio::test]
async fn a_save_during_a_check_only_replaces_the_picture_when_it_changed() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(folder.path().to_str().unwrap().into(), "A".into(), None)
        .unwrap();
    let hub = ScreenHub::new(&state).unwrap();
    let picture = picture_fixture();
    // The TV shows a picture, and a save has reserved it.
    let reserve = || {
        hub.change(|screens, now| {
            let tv = &mut screens.slots[0];
            *tv = Session::new(now);
            tv.phase = Phase::Connected;
            tv.token = Some("tv".into());
            tv.present(&picture, false, now);
            tv.frame("tv", Some(tv.revision), now, now)?;
            let painted = Poll {
                ack: tv.sent,
                dimensions: Some([1280, 720]),
                ..Default::default()
            };
            assert!(tv.acknowledge("tv", &painted, now)?);
            tv.revealing = true;
            Ok((tv.revision, tv.lease))
        })
        .unwrap()
    };
    let answer = async |pieces: Option<&str>, save: &dyn Fn(&mut Session)| {
        let (revision, lease) = reserve();
        let poll = Poll {
            ack: Some(revision),
            pieces: pieces.map(str::to_owned),
            ..Default::default()
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        let waiting = hub.stale_picture("tv", deadline, Some(&poll));
        let finish = async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            hub.change(|screens, _| {
                save(&mut screens.slots[0]);
                screens.slots[0].revealing = false;
                screens.slots[0].changed.send_replace(());
                Ok(())
            })
            .unwrap();
        };
        let (reply, ()) = tokio::join!(waiting, finish);
        let reply = reply.ok().unwrap();
        let kept = hub.change(|screens, _| Ok(screens.slots[0].lease == lease));
        assert!(kept.unwrap(), "a race renewed the lease");
        let status = reply.status();
        let body = axum::body::to_bytes(reply.into_body(), 1024).await.unwrap();
        (
            status,
            serde_json::from_slice::<Value>(&body).unwrap(),
            revision,
        )
    };
    let (status, reply, revision) = answer(Some(""), &|_| ()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply, json!({"state":"pieces","revision":revision}));
    // An older TV starts over with the picture it may still show.
    let (status, reply, revision) = answer(None, &|_| ()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reply, json!({"retryPicture":revision}));
    // So does every TV when the save made another picture.
    let redraw = |tv: &mut Session| {
        tv.present(&picture, true, Instant::now());
        tv.source_confirmed = true;
    };
    let (status, ..) = answer(Some(""), &redraw).await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[test]
fn a_slow_validation_shortens_the_wait_before_the_next_scan() {
    let start = Instant::now();
    let mut screen = Session::new(start);
    assert_eq!(screen.poll_wait(start), POLL);
    screen.next_check = Some(start + POLL);
    let scan = Duration::from_millis(3500);
    assert_eq!(scan + screen.poll_wait(start + scan), POLL);
    assert_eq!(screen.poll_wait(start + POLL + scan), Duration::ZERO);
    screen.clear();
    assert_eq!(screen.poll_wait(start + scan), POLL);
}

#[test]
fn a_late_show_cannot_commit_after_its_deadline_or_a_recovery_read() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(folder.path().to_str().unwrap().into(), "A".into(), None)
        .unwrap();
    let hub = ScreenHub::new(&state).unwrap();
    let revision = hub
        .change(|displays, now| {
            let s = &mut displays.slots[0];
            s.phase = Phase::Pending;
            s.token = Some("tv".into());
            s.apply(Action::Allow, None, now)?;
            Ok(s.revision)
        })
        .unwrap();
    let send = |action: &str, rev: u64, proof: Option<&str>, received| {
        let cmd = serde_json::from_value(json!({
            "action": action, "target":1, "epoch": hub.epoch, "revision": rev,
            "message": "A clue", "proof": proof
        }))
        .unwrap();
        hub.command(&state, None, cmd, received)
    };
    let preview = |rev| {
        send("preview", rev, None, Instant::now())
            .unwrap()
            .preview
            .unwrap()
            .proof
    };
    let proof = preview(revision);
    let late = send("show", revision, Some(&proof), Instant::now() - SHOW_LIMIT);
    assert!(late.err().unwrap().contains("timed out"));
    assert!(hub.displays.lock().unwrap().slots[0].item.is_none());
    let cancel = || send("cancelShow", revision, None, Instant::now()).unwrap();
    let recovered = cancel();
    assert_eq!(recovered.cancelled_revision, Some(revision));
    assert_eq!(recovered.current.revision, revision + 1);
    assert!(send("show", revision, Some(&proof), Instant::now()).is_err());
    assert!(hub.displays.lock().unwrap().slots[0].item.is_none());

    // A retry after a lost reply cannot invalidate a newer GM action.
    let proof = preview(recovered.current.revision);
    let fresh = send(
        "show",
        recovered.current.revision,
        Some(&proof),
        Instant::now(),
    )
    .unwrap();
    assert_eq!(cancel().current.revision, fresh.current.revision);
    assert_eq!(cancel().cancelled_revision, None);
    let (frame, png) = hub
        .refresh(
            &state,
            "tv",
            Instant::now(),
            &Poll {
                inline_frame: true,
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(frame["text"], "A clue");
    assert!(png.is_none());
    assert!(hub.displays.lock().unwrap().slots[0].next_check.is_some());
}

#[test]
fn changing_campaign_retires_the_previous_session() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(a.path().to_str().unwrap().into(), "A".into(), None)
        .unwrap();
    let hub = ScreenHub::new(&state).unwrap();
    let status = || {
        hub.command(
            &state,
            None,
            serde_json::from_value(json!({"action":"status","target":1})).unwrap(),
            Instant::now(),
        )
    };
    let missing = serde_json::from_value(json!({"action":"status"})).unwrap();
    assert!(hub.command(&state, None, missing, Instant::now()).is_err());
    assert!(status().is_ok());
    state
        .create_campaign(b.path().to_str().unwrap().into(), "B".into(), None)
        .unwrap();
    assert!(status().is_err());
    state
        .open_campaign(a.path().to_str().unwrap().into())
        .unwrap();
    assert!(status().is_err());
}

#[test]
fn table_marks_are_bounded_and_do_not_follow_live_edits() {
    use pointer::Mark;
    assert!(
        !Mark::Ink {
            path: vec![[0.5, 0.5]; 49]
        }
        .valid()
    );
    assert!(
        !Mark::Ink {
            path: vec![[1.1, 0.5]]
        }
        .valid()
    );
    assert!(!Mark::Timer { seconds: 0 }.valid());
    assert!(serde_json::from_value::<Mark>(json!({"kind":"ping","notes":"secret"})).is_err());
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.set_mark(
        Some([0.25, 0.5]),
        Some(Mark::Timer { seconds: 40 }),
        None,
        now,
    );
    assert_eq!(tv.pointer.json()["mark"]["seconds"], 40);
    assert_eq!(
        tv.pointer.cursor_only().json(),
        json!({"seq":2,"point":null})
    );
    tv.expire_pointer(now + Duration::from_secs(3));
    assert_eq!(tv.pointer.json(), json!({"seq":2,"point":null}));
}

#[test]
fn pointer_colours_are_literal_rgb_and_only_follow_visible_points() {
    let input =
        |color: Value| serde_json::from_value::<Command>(json!({"action":"pointer","color":color}));
    for color in [
        "#abc",
        "ff00aa",
        "#112233ff",
        "#eez233",
        "#abcdef\n",
        "var(--a)",
        "🐚abc",
    ] {
        assert!(input(json!(color)).is_err());
    }
    assert!(input(json!(123456)).is_err());
    let color = input(json!("#01bBF0")).unwrap().color;
    let now = Instant::now();
    let mut tv = Session::new(now);
    let point = Some([0.25, 0.5]);
    tv.set_mark(point, None, color.clone(), now);
    assert_eq!(tv.pointer.cursor_only().json()["color"], "#01bBF0");
    tv.set_mark(
        point,
        Some(pointer::Mark::Ink {
            path: vec![[0.25, 0.5]],
        }),
        color.clone(),
        now,
    );
    assert_eq!(tv.pointer.json()["color"], "#01bBF0");
    tv.set_mark(None, None, color, now);
    assert_eq!(tv.pointer.json(), json!({"seq":3,"point":null}));
}

#[test]
fn pings_expire_individually_and_a_burst_keeps_only_the_latest_twelve() {
    use pointer::Mark;
    let start = Instant::now();
    let mut tv = Session::new(start);
    let ping = |tv: &mut Session, ms, color| {
        tv.set_mark(
            Some([0.2, 0.5]),
            Some(Mark::Ping {}),
            color,
            start + Duration::from_millis(ms),
        );
    };
    ping(
        &mut tv,
        0,
        Some(pointer::Color::try_from("#ffaa22".to_owned()).unwrap()),
    );
    ping(&mut tv, 500, None);
    let both = tv.pointer.json_at(start + Duration::from_millis(1250));
    assert_eq!(
        both["pings"],
        json!([
            {"seq":1, "point":[0.2,0.5], "color":"#ffaa22", "remainingMs":750},
            {"seq":2, "point":[0.2,0.5], "remainingMs":1250}
        ])
    );
    let now = start + Duration::from_secs(2);
    tv.expire_pointer(now);
    let later = tv.pointer.json_at(now);
    assert_eq!(
        later["pings"],
        json!([{"seq":2,"point":[0.2,0.5],"remainingMs":500}])
    );
    assert!(later.get("remainingMs").is_none());
    assert!(later.get("point").is_none());
    for _ in 0..14 {
        ping(&mut tv, 2000, None);
    }
    let burst = tv.pointer.json_at(now);
    assert_eq!(burst["pings"].as_array().unwrap().len(), 12);
    assert_eq!(burst["pings"][0]["seq"], 5);
    assert_eq!(burst["pings"][11]["seq"], 16);
    assert!(tv.pointer.cursor_only().json().get("pings").is_none());
    tv.set_pointer(Some([0.5, 0.5]), now);
    ping(&mut tv, 2000, None);
    assert_eq!(
        tv.pointer.json_at(now)["pings"].as_array().unwrap().len(),
        1
    );
    tv.expire_pointer(now + Duration::from_secs(2));
    assert_eq!(tv.pointer.json(), json!({"seq":19,"point":null}));
}
