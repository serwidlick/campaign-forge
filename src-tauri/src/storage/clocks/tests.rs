use super::*;
use std::fs;
use std::path::Path;

const CLOCK: &str = "4c1f09ae-2d7b-4e60-9a35-1f8c6b7d2e10";
const FACTION: &str = "7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d";
const EVENT: &str = "9a1b0c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const OTHER: &str = "1a1b0c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const BODY: &str = "## What happened\n\nThey bought a sergeant.\n\n## Players know\n";

struct World {
    folder: tempfile::TempDir,
    state: AppState,
    id: String,
}

fn date(month: u64, day: u64) -> Value {
    json!({"year": 1492, "month": month, "day": day})
}

fn clock(value: u64) -> Value {
    json!({
        "id": CLOCK, "owner": {"type": "faction", "id": FACTION},
        "name": "Buy the harbour watch", "size": 6, "value": value, "every": 7,
        "through": date(1, 1), "outcome": "The watch is theirs",
        "colour": "green", "future": {"a": [1, 2]},
    })
}

fn calendar() -> Value {
    json!({
        "months": [{"name": "Thaw", "days": 20}, {"name": "High Sun", "days": 45}],
        "today": date(2, 3), "moons": 2,
    })
}

fn world_with(extra: Value) -> World {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let id = state
        .create_campaign(folder.path().to_str().unwrap().into(), "Test".into(), None)
        .unwrap()
        .id;
    state
        .update_campaign(None, None, Some(serde_json::from_value(extra).unwrap()))
        .unwrap();
    World { folder, state, id }
}

fn world() -> World {
    world_with(json!({
        "calendar": calendar(),
        "clocks": ["not a clock", clock(3), {"id": "x", "owner": {"type": "quest", "id": "q"}}],
        "worldReview": {"through": date(1, 1), "later": true},
        "custom": {"kept": 1},
    }))
}

fn approval(world: &World, event: &str) -> Value {
    json!({
        "campaignId": world.id, "clock": CLOCK, "expected": clock(3), "calendar": calendar(),
        "value": 4, "through": date(1, 15),
        "event": {"event": event, "name": "A sergeant is bought", "when": date(1, 8), "body": BODY},
    })
}

fn skip(world: &World) -> Value {
    let mut skip = approval(world, EVENT);
    skip["value"] = json!(3);
    skip.as_object_mut().unwrap().remove("event");
    skip
}

fn events(root: &Path) -> Vec<String> {
    let Ok(files) = fs::read_dir(root.join("elements/event")) else {
        return vec![];
    };
    files
        .map(|f| fs::read_to_string(f.unwrap().path()).unwrap())
        .collect()
}

impl World {
    fn root(&self) -> &Path {
        self.folder.path()
    }

    fn run(&self, input: &Value) -> Result<ClockOutcome, StorageError> {
        self.state
            .resolve_clock(serde_json::from_value(input.clone()).unwrap())
    }

    fn disk(&self) -> Value {
        serde_json::from_str(&fs::read_to_string(self.root().join("campaign.json")).unwrap())
            .unwrap()
    }

    fn write(&self, meta: &Value) {
        fs::write(self.root().join("campaign.json"), meta.to_string()).unwrap();
    }

    /// The app stops right after the tick is saved, before the event's file.
    fn stop_after_the_tick(&self) {
        let blocked = self.root().join("elements/event");
        fs::write(&blocked, "in the way").unwrap();
        let outcome = self.run(&approval(self, EVENT)).unwrap();
        assert!(outcome.pending.is_some() && outcome.event.is_none());
        assert_eq!(outcome.campaign.extra["clocks"][1]["value"], 4);
        fs::remove_file(blocked).unwrap();
    }

    fn reopen(&self) {
        self.state
            .open_campaign(self.root().to_str().unwrap().into())
            .unwrap();
    }

    fn assert_applied_once(&self) {
        let disk = self.disk();
        assert_eq!(disk["clocks"][1]["value"], 4);
        assert_eq!(disk["clocks"][1]["through"], date(1, 15));
        assert!(disk["worldReview"].get("recording").is_none());
        assert_eq!(disk["worldReview"]["seen"], json!([{"event": EVENT}]));
        assert_eq!(events(self.root()).len(), 1);
    }
}

#[test]
fn an_event_with_a_very_long_name_is_written_and_holds_nothing_up() {
    let world = world();
    let name = "The harbour watch changes sides ".repeat(9);
    let mut long = approval(&world, EVENT);
    long["event"]["name"] = json!(name);
    let outcome = world.run(&long).unwrap();
    assert_eq!(outcome.pending, None);
    assert_eq!(outcome.event.unwrap().meta.name, name.trim());
    world.assert_applied_once();

    // The next event has the same start, and still gets a file of its own.
    let mut next = approval(&world, OTHER);
    next["expected"] = world.disk()["clocks"][1].clone();
    next["value"] = json!(5);
    next["through"] = date(2, 2);
    next["event"]["name"] = json!(format!("{name} again"));
    assert_eq!(world.run(&next).unwrap().pending, None);
    assert_eq!(events(world.root()).len(), 2);
}

#[test]
fn an_approval_ticks_once_writes_a_private_event_and_keeps_unknown_keys() {
    let world = world();
    let before = world.disk();
    let version = world.state.version();
    let outcome = world.run(&approval(&world, EVENT)).unwrap();
    assert!(!outcome.repeated && outcome.pending.is_none());
    world.assert_applied_once();

    let page = outcome.event.unwrap();
    assert_eq!(
        (page.meta.id.as_str(), page.meta.kind.as_str()),
        (EVENT, "event")
    );
    assert_eq!(
        page.meta.extra.len(),
        1,
        "only a date: {:?}",
        page.meta.extra
    );
    assert_eq!(page.meta.extra["when"], date(1, 8));
    assert_eq!(
        world.state.read_element(EVENT).unwrap().version,
        page.version
    );
    let (public, section) = crate::table::share::player_body(&page.body);
    assert!(section && public.is_empty(), "sharing it reveals no text");

    let mut expected = before.clone();
    expected["clocks"][1]["value"] = json!(4);
    expected["clocks"][1]["through"] = date(1, 15);
    expected["worldReview"]["seen"] = json!([{"event": EVENT}]);
    let mut after = world.disk();
    after["updatedAt"] = before["updatedAt"].clone();
    expected["updatedAt"] = before["updatedAt"].clone();
    assert_eq!(after, expected);

    // One announcement covers the settings and the page.
    assert_eq!(world.state.version(), version + 1);
    let note = world.state.changes_since(version);
    assert!(note.campaign_changed && note.list_changed);
    assert_eq!(note.element_ids, [EVENT]);
}

#[test]
fn a_retry_after_a_lost_reply_applies_nothing_twice() {
    let world = world();
    world.run(&approval(&world, EVENT)).unwrap();
    // The GM also reworded it, thinking the first try had failed.
    let mut again = approval(&world, EVENT);
    again["event"]["name"] = json!("Another name");
    let outcome = world.run(&again).unwrap();
    assert!(outcome.repeated);
    assert_eq!(outcome.event.unwrap().meta.name, "A sergeant is bought");
    world.assert_applied_once();

    // Still so once the event is deleted, and once it is gone for good.
    world.state.delete_element(EVENT).unwrap();
    assert!(world.run(&again).unwrap().repeated);
    world.state.purge_element(EVENT).unwrap();
    assert!(world.run(&again).unwrap().repeated);
    assert_eq!(world.disk()["clocks"][1]["value"], 4);
    assert!(events(world.root()).is_empty());
}

#[test]
fn a_skip_counts_the_days_creates_nothing_and_can_be_repeated() {
    let world = world();
    let outcome = world.run(&skip(&world)).unwrap();
    assert!(!outcome.repeated && outcome.event.is_none());
    let disk = world.disk();
    assert_eq!(disk["clocks"][1]["value"], 3);
    assert_eq!(disk["clocks"][1]["through"], date(1, 15));
    assert_eq!(
        disk["worldReview"],
        json!({"through": date(1, 1), "later": true})
    );
    assert!(events(world.root()).is_empty());
    let version = world.state.version();
    assert!(world.run(&skip(&world)).unwrap().repeated);
    assert_eq!(world.state.version(), version);
}

#[test]
fn stopping_before_the_event_file_leaves_it_to_finish() {
    // By finishing it, by retrying the approval, or after a restart.
    for way in 0..3 {
        let world = world();
        world.stop_after_the_tick();
        assert_eq!(world.disk()["worldReview"]["recording"]["event"], EVENT);
        // Another approval waits, so the event it owes is never overwritten.
        let mut other = approval(&world, OTHER);
        other["expected"] = world.disk()["clocks"][1].clone();
        other["value"] = json!(5);
        assert!(matches!(
            world.run(&other),
            Err(StorageError::InvalidInput(_))
        ));
        match way {
            0 => assert!(world.state.finish_recording(&world.id, EVENT).is_ok()),
            1 => assert!(world.run(&approval(&world, EVENT)).unwrap().repeated),
            _ => {
                world.reopen();
                assert!(world.state.finish_recording(&world.id, EVENT).is_ok());
            }
        }
        world.assert_applied_once();
        // Finishing is safe to repeat as well.
        assert!(
            world
                .state
                .finish_recording(&world.id, EVENT)
                .unwrap()
                .repeated
        );
        world.assert_applied_once();
    }
}

#[test]
fn stopping_after_the_event_file_never_writes_a_second_or_touches_edits() {
    for deleted in [false, true] {
        let world = world();
        world.stop_after_the_tick();
        let waiting = world.disk();
        world.state.finish_recording(&world.id, EVENT).unwrap();
        // Put back what the disk held between the two last writes.
        world.write(&waiting);
        let path = world
            .root()
            .join(&world.state.read_element(EVENT).unwrap().meta.path);
        let edited = fs::read_to_string(&path)
            .unwrap()
            .replace("sergeant.", "captain.");
        fs::write(&path, &edited).unwrap();
        if deleted {
            world.state.delete_element(EVENT).unwrap();
        }
        world.reopen();
        let outcome = world.state.finish_recording(&world.id, EVENT).unwrap();
        assert!(outcome.pending.is_none());
        assert_eq!(outcome.event.is_some(), !deleted);
        assert!(world.disk()["worldReview"].get("recording").is_none());
        assert_eq!(world.disk()["clocks"][1]["value"], 4);
        assert_eq!(
            events(world.root()),
            if deleted { vec![] } else { vec![edited] }
        );
    }
}

#[test]
fn two_gms_cannot_both_tick_the_same_clock() {
    let world = world();
    let (first, second) = (approval(&world, EVENT), approval(&world, OTHER));
    let results: Vec<_> = std::thread::scope(|s| {
        [&first, &second]
            .map(|input| s.spawn(|| world.run(input)))
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect()
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(
        results
            .iter()
            .any(|r| matches!(r, Err(StorageError::Conflict(_))))
    );
    assert_eq!(world.disk()["clocks"][1]["value"], 4);
    assert_eq!(events(world.root()).len(), 1);
    // The other GM's skip of the row they still see does not go through either.
    assert!(matches!(
        world.run(&skip(&world)),
        Err(StorageError::Conflict(_))
    ));
}

#[test]
fn outside_edits_are_kept_and_make_the_gm_look_again() {
    // The clock was changed by hand, before the watcher noticed.
    let world = world();
    let mut disk = world.disk();
    disk["clocks"][1]["value"] = json!(5);
    disk["added"] = json!("by hand");
    world.write(&disk);
    assert!(matches!(
        world.run(&approval(&world, EVENT)),
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(world.disk(), disk);
    // So was the date.
    disk["clocks"][1]["value"] = json!(3);
    disk["calendar"]["today"] = date(1, 5);
    world.write(&disk);
    assert!(matches!(
        world.run(&approval(&world, EVENT)),
        Err(StorageError::Conflict(_))
    ));
    // A setting that has nothing to do with the clock survives the approval.
    disk["calendar"] = calendar();
    world.write(&disk);
    world.run(&approval(&world, EVENT)).unwrap();
    assert_eq!(world.disk()["added"], "by hand");
    assert_eq!(world.disk()["clocks"][0], "not a clock");
    assert_eq!(world.disk()["clocks"][2]["owner"]["type"], "quest");

    // A half-written file stops everything and is left alone.
    let root = world.root().join("campaign.json");
    fs::write(&root, "{\"id\":").unwrap();
    assert!(world.run(&approval(&world, OTHER)).is_err());
    assert_eq!(fs::read_to_string(&root).unwrap(), "{\"id\":");
}

#[test]
fn damaged_settings_are_refused_and_left_as_they_are() {
    for (key, value) in [
        ("worldReview", json!("broken")),
        ("worldReview", json!({"seen": "broken"})),
        ("clocks", json!({"broken": true})),
        ("clocks", json!([clock(3), clock(3)])),
        ("clocks", json!([])),
    ] {
        let world = world();
        let mut disk = world.disk();
        disk[key] = value;
        world.write(&disk);
        assert!(world.run(&approval(&world, EVENT)).is_err());
        assert_eq!(world.disk(), disk);
        assert!(events(world.root()).is_empty());
    }
    // A waiting event that was damaged is reported, never dropped.
    let world = world();
    world.stop_after_the_tick();
    let mut disk = world.disk();
    disk["worldReview"]["recording"]["name"] = json!("");
    world.write(&disk);
    let outcome = world.state.finish_recording(&world.id, EVENT).unwrap();
    assert!(outcome.pending.is_some());
    assert_eq!(world.disk(), disk);
}

#[test]
fn decisions_that_break_the_rules_change_nothing() {
    let world = world();
    let disk = world.disk();
    let mut wrong: Vec<(&str, Value)> = vec![];
    let mut with = |what, edit: &dyn Fn(&mut Value)| {
        let mut input = approval(&world, EVENT);
        edit(&mut input);
        wrong.push((what, input));
    };
    with("too many segments", &|i| i["value"] = json!(7));
    with("fewer segments", &|i| i["value"] = json!(2));
    with("a tick without its event", &|i| {
        i["event"] = Value::Null;
    });
    with("an event without a tick", &|i| i["value"] = json!(3));
    with("counted past today", &|i| i["through"] = date(2, 4));
    with("a day the month lacks", &|i| i["through"] = date(1, 21));
    with("a month there is not", &|i| i["event"]["when"] = date(3, 1));
    with("completed but not full", &|i| i["completed"] = date(1, 8));
    with("no name", &|i| i["event"]["name"] = json!("  "));
    with("a path for an id", &|i| {
        i["event"]["event"] = json!("../../x")
    });
    with("text that would be shared whole", &|i| {
        i["event"]["body"] = json!("## What happened\n\nA secret.\n");
    });
    with("another campaign", &|i| i["campaignId"] = json!("x"));
    with("another clock", &|i| i["clock"] = json!("x"));
    for (what, input) in wrong {
        assert!(world.run(&input).is_err(), "{what}");
        assert_eq!(world.disk(), disk, "{what}");
        assert!(events(world.root()).is_empty(), "{what}");
    }
}

#[test]
fn filling_a_clock_records_its_date_and_event_once() {
    let world = world();
    let mut input = approval(&world, EVENT);
    input["value"] = json!(6);
    input["completed"] = date(2, 2);
    input["event"]["when"] = date(2, 2);
    input["through"] = date(2, 2);
    world.run(&input).unwrap();
    let full = world.disk()["clocks"][1].clone();
    assert_eq!(
        (&full["value"], &full["completed"]),
        (&json!(6), &date(2, 2))
    );
    assert_eq!(full["event"], EVENT);
    // Its filling is already on the timeline.
    let mut again = approval(&world, OTHER);
    again["expected"] = full;
    again["value"] = json!(6);
    again["through"] = Value::Null;
    assert!(world.run(&again).is_err());

    // A clock filled by hand can still be recorded, once, without a date.
    let mut by_hand = clock(6);
    by_hand.as_object_mut().unwrap().remove("every");
    by_hand.as_object_mut().unwrap().remove("through");
    let world = world_with(json!({"clocks": [by_hand]}));
    let input = json!({
        "campaignId": world.id, "clock": CLOCK, "expected": by_hand, "calendar": null,
        "value": 6, "event": {"event": EVENT, "name": "Done", "body": BODY},
    });
    let page = world.run(&input).unwrap().event.unwrap();
    assert!(!page.meta.extra.contains_key("when"));
    assert_eq!(world.disk()["clocks"][0]["event"], EVENT);
    let mut again = input;
    again["event"]["event"] = json!(OTHER);
    assert!(matches!(world.run(&again), Err(StorageError::Conflict(_))));
    assert_eq!(events(world.root()).len(), 1);
}

#[test]
fn a_clock_never_touches_its_faction_page() {
    let world = world();
    let faction = world
        .state
        .create_element("faction", "Smugglers", None)
        .unwrap();
    let path = world.root().join(&faction.meta.path);
    let bytes = fs::read(&path).unwrap();
    world.run(&approval(&world, EVENT)).unwrap();
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

#[test]
fn clocks_outlive_their_faction_and_an_older_app_editing_settings() {
    let world = world();
    let faction = world
        .state
        .create_element("faction", "Smugglers", None)
        .unwrap();
    let clocks = world.disk()["clocks"].clone();
    world.state.delete_element(&faction.meta.id).unwrap();
    world.reopen();
    world.state.restore_element(&faction.meta.id).unwrap();
    assert_eq!(world.disk()["clocks"], clocks);
    world.state.delete_element(&faction.meta.id).unwrap();
    world.state.purge_element(&faction.meta.id).unwrap();
    // The settings patch every release since 0.6.0 sends names its own keys.
    let patch = json!({"campaignId": world.id, "expected": {"travel": null}, "extra": {"travel": {"hoursPerDay": 6}}});
    world
        .state
        .patch_campaign(serde_json::from_value(patch).unwrap())
        .unwrap();
    assert_eq!(world.disk()["clocks"], clocks);
    assert_eq!(world.disk()["worldReview"]["later"], true);
}
