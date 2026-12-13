use super::*;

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
                    pages: 10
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
                    pages: 1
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

#[test]
fn lost_receipts_cannot_renew_forever_or_shortcut_a_later_lease() {
    let now = Instant::now();
    let later = now + Duration::from_secs(4);
    let mut screen = Session::new(now);
    screen.phase = Phase::Connected;
    screen.token = Some("tv".into());
    screen.item = Some(Presentation {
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
            "action": action, "epoch": hub.epoch, "revision": rev,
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
    let frame = hub.refresh(&state, "tv", Instant::now()).unwrap();
    assert_eq!(frame["text"], "A clue");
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
            serde_json::from_value(json!({"action":"status"})).unwrap(),
            Instant::now(),
        )
    };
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
