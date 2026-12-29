use super::*;

fn target(person: &str, character: &str) -> Target {
    Target {
        id: format!("t-{character}"),
        row: Some(format!("row-{character}")),
        had: None,
        person: person.into(),
        person_name: person.into(),
        character: Some(character.into()),
        path: None,
        name: character.into(),
        modifier: 0,
        ready: true,
        gone: false,
        used: false,
        result: None,
        shown: None,
        seen: Vec::new(),
    }
}

fn request(id: &str, dice: &str, targets: Vec<Target>) -> Request {
    Request {
        id: id.into(),
        encounter: None,
        label: "Perception".into(),
        dice: dice.into(),
        sees: Sees::Player,
        needed: None,
        targets,
    }
}

fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

const PLAIN: Reply = Reply::Roll {
    modifier: 3,
    mode: Mode::Normal,
};

/// Answers with the die at 1: a draw of 0 is a 1.
fn send(hub: &RollHub, person: &str, at: (&str, &str), id: &str, reply: Reply) -> Option<String> {
    hub.answer(person, at, id.into(), reply, Instant::now(), &mut || 0)
        .error
}

fn total(hub: &RollHub, at: (&str, &str)) -> Option<i32> {
    hub.target(at.0, at.1)?.result.map(|r| r.total)
}

const AYLA: (&str, &str) = ("r", "t-Ayla");

fn asked(dice: &str) -> RollHub {
    let hub = RollHub::default();
    let targets = vec![target("ana", "Ayla"), target("bo", "Borin")];
    hub.ask(request("r", dice, targets)).unwrap();
    hub
}

#[test]
fn a_submission_counts_once_and_a_roll_is_final() {
    let hub = asked("d20");
    let id = uuid();
    assert_eq!(send(&hub, "ana", AYLA, &id, PLAIN), None);
    assert_eq!(total(&hub, AYLA), Some(4));
    let rx = hub.subscribe();
    let again = hub.answer("ana", AYLA, id, PLAIN, Instant::now(), &mut || 7);
    assert_eq!(again.error, None, "a device that missed the reply is told");
    assert_eq!(total(&hub, AYLA), Some(4));
    for reply in [PLAIN, Reply::Typed { total: 20 }] {
        assert!(send(&hub, "ana", AYLA, &uuid(), reply).is_some());
    }
    assert_eq!(total(&hub, AYLA), Some(4));
    assert!(!rx.has_changed().unwrap(), "none of that woke anyone");
}

#[test]
fn only_the_person_asked_can_answer() {
    let hub = asked("d20");
    let refused = send(&hub, "bo", AYLA, &uuid(), PLAIN);
    assert_eq!(refused, send(&hub, "bo", ("r", "none"), &uuid(), PLAIN));
    assert_eq!(
        refused,
        send(&hub, "ana", ("none", "t-Ayla"), &uuid(), PLAIN)
    );
    assert!(refused.is_some());
    assert!(send(&hub, "ana", AYLA, "not a uuid", PLAIN).is_some());
    assert_eq!(total(&hub, AYLA), None);
}

#[test]
fn a_typed_total_can_be_corrected_until_it_is_used() {
    let hub = asked("d20");
    let typed = |n| Reply::Typed { total: n };
    let first = uuid();
    assert_eq!(send(&hub, "ana", AYLA, &first, typed(71)), None);
    let shown = hub.target("r", "t-Ayla").unwrap().shown;
    assert_eq!(send(&hub, "ana", AYLA, &uuid(), typed(17)), None);
    // The first, arriving again, doesn't undo the correction.
    assert_eq!(send(&hub, "ana", AYLA, &first, typed(71)), None);
    assert_eq!(total(&hub, AYLA), Some(17));
    assert_eq!(hub.target("r", "t-Ayla").unwrap().shown, shown);
    assert!(send(&hub, "ana", AYLA, &uuid(), PLAIN).is_some());

    let used = |total| {
        hub.use_rolls(
            "r",
            &[UsedRoll {
                target: "t-Ayla".into(),
                total,
            }],
        )
    };
    used(71);
    assert!(!hub.target("r", "t-Ayla").unwrap().used, "it had changed");
    used(17);
    assert!(send(&hub, "ana", AYLA, &uuid(), typed(18)).is_some());
    assert_eq!(total(&hub, AYLA), Some(17));
}

#[test]
fn totals_and_modifiers_have_sensible_limits() {
    for (dice, reply, allowed) in [
        ("d20", Reply::Typed { total: 1019 }, true),
        ("d20", Reply::Typed { total: 1020 }, false),
        ("d20", Reply::Typed { total: -998 }, true),
        ("d20", Reply::Typed { total: -999 }, false),
        ("20d1000", Reply::Typed { total: 20_999 }, true),
        ("d20", Reply::Typed { total: i64::MIN }, false),
        (
            "d20",
            Reply::Roll {
                modifier: 1000,
                mode: Mode::Normal,
            },
            false,
        ),
        (
            "d20",
            Reply::Roll {
                modifier: i64::MAX,
                mode: Mode::Normal,
            },
            false,
        ),
        (
            "2d20",
            Reply::Roll {
                modifier: 0,
                mode: Mode::Advantage,
            },
            false,
        ),
    ] {
        let hub = asked(dice);
        let error = send(&hub, "ana", AYLA, &uuid(), reply);
        assert_eq!(error.is_none(), allowed, "{dice} {reply:?}: {error:?}");
    }
}

#[test]
fn advantage_keeps_the_higher_die_and_disadvantage_the_lower() {
    let throw = |mode, draws: [u32; 2]| {
        let mut draws = draws.into_iter();
        roll(Dice::parse("d20").unwrap(), -2, mode, &mut || {
            draws.next().unwrap()
        })
        .unwrap()
    };
    for draws in [[4, 16], [16, 4]] {
        let high = throw(Mode::Advantage, draws);
        assert_eq!((high.kept, high.total), (Some(17), 15));
        assert_eq!(high.rolls, draws.map(|d| d + 1));
        let low = throw(Mode::Disadvantage, draws);
        assert_eq!((low.kept, low.total), (Some(5), 3));
    }
    let mut draws = [2, 4, 0].into_iter();
    let several = roll(Dice::parse("3d6").unwrap(), 1, Mode::Normal, &mut || {
        draws.next().unwrap()
    });
    let several = several.unwrap();
    assert_eq!((several.rolls, several.kept), (vec![3, 5, 1], None));
    assert_eq!(several.total, 10);
}

#[test]
fn a_hidden_roll_cannot_be_typed() {
    let hub = RollHub::default();
    let mut hidden = request("r", "d20", vec![target("ana", "Ayla")]);
    hidden.sees = Sees::Hidden;
    hub.ask(hidden).unwrap();
    assert!(send(&hub, "ana", AYLA, &uuid(), Reply::Typed { total: 20 }).is_some());
    assert_eq!(send(&hub, "ana", AYLA, &uuid(), PLAIN), None);
}

#[test]
fn asking_again_refuses_late_answers_to_the_first() {
    let hub = asked("d20");
    let who = Candidate {
        character: Some("Ayla".into()),
        name: "Ayla".into(),
        person: "ana".into(),
        person_name: "Ana".into(),
        ready: true,
    };
    let first = uuid();
    assert_eq!(send(&hub, "ana", AYLA, &first, PLAIN), None);
    hub.again("r", "t-Ayla", &who).unwrap();
    assert!(send(&hub, "ana", AYLA, &first, PLAIN).is_some());
    let fresh = hub.requests()[0].targets[0].clone();
    assert_ne!(fresh.id, "t-Ayla");
    assert_eq!(fresh.result, None);
    assert_eq!(send(&hub, "ana", ("r", &fresh.id), &uuid(), PLAIN), None);
    assert!(hub.again("r", "t-Ayla", &who).is_err());
}

#[test]
fn a_character_that_changed_hands_keeps_its_result_and_takes_no_more() {
    let hub = asked("d20");
    assert_eq!(
        send(&hub, "ana", AYLA, &uuid(), Reply::Typed { total: 9 }),
        None
    );
    hub.reconcile(|t| (t.person != "ana").then_some(false));
    assert!(send(&hub, "ana", AYLA, &uuid(), Reply::Typed { total: 19 }).is_some());
    assert_eq!(total(&hub, AYLA), Some(9));
    let borin = hub.target("r", "t-Borin").unwrap();
    assert!(!borin.gone && !borin.ready);
    let rx = hub.subscribe();
    hub.reconcile(|t| (t.person != "ana").then_some(false));
    assert!(!rx.has_changed().unwrap(), "no news, nobody woken");
}

#[test]
fn initiative_is_done_once_used_and_asking_twice_replaces() {
    let hub = RollHub::default();
    let ask = |id: &str, who: &[&str]| {
        let mut r = request(id, "d20", who.iter().map(|c| target("ana", c)).collect());
        r.encounter = Some("ambush".into());
        hub.ask(r).unwrap();
    };
    ask("one", &["Ayla", "Borin"]);
    ask("two", &["Ayla"]);
    let rows = |id: &str| {
        let requests = hub.requests();
        let found = requests.iter().find(|r| r.id == id);
        found.map(|r| r.targets.iter().map(|t| t.name.clone()).collect::<Vec<_>>())
    };
    assert_eq!(rows("one").unwrap(), ["Borin"]);
    ask("three", &["Borin"]);
    assert_eq!(rows("one"), None);
    assert_eq!(send(&hub, "ana", ("two", "t-Ayla"), &uuid(), PLAIN), None);
    hub.use_rolls(
        "two",
        &[UsedRoll {
            target: "t-Ayla".into(),
            total: 4,
        }],
    );
    assert_eq!(rows("two"), None);
    assert!(rows("three").is_some());
}

#[test]
fn open_requests_and_answers_are_bounded() {
    let hub = asked("d20");
    for n in 1..MAX_OPEN {
        hub.ask(request(&n.to_string(), "d20", vec![target("bo", "Cora")]))
            .unwrap();
    }
    let one_more = || hub.ask(request("x", "d20", vec![target("bo", "Dain")]));
    assert!(one_more().is_err());
    hub.close("1");
    one_more().unwrap();

    // Refused, asking for a row again leaves the answer it has.
    hub.close("x");
    let initiative = |id: &str, who: &[&str]| {
        let mut r = request(id, "d20", who.iter().map(|c| target("cy", c)).collect());
        r.encounter = Some("ambush".into());
        r
    };
    hub.ask(initiative("fight", &["Eli", "Fay"])).unwrap();
    assert_eq!(send(&hub, "cy", ("fight", "t-Eli"), &uuid(), PLAIN), None);
    assert!(hub.ask(initiative("more", &["Eli"])).is_err());
    assert_eq!(total(&hub, ("fight", "t-Eli")), Some(4));
    // Replacing the whole request leaves no more open than before.
    hub.ask(initiative("more", &["Eli", "Fay"])).unwrap();
    assert!(hub.target("fight", "t-Eli").is_none());

    let errors = (0..40)
        .filter(|n| send(&hub, "ana", AYLA, &uuid(), Reply::Typed { total: *n }).is_some())
        .count();
    assert_eq!(errors, 20);
    assert_eq!(send(&hub, "bo", ("r", "t-Borin"), &uuid(), PLAIN), None);
}

#[test]
fn labels_are_one_short_line_of_plain_text() {
    assert_eq!(clean_label("  Perception "), Some("Perception".into()));
    assert_eq!(clean_label("<b>x</b>"), Some("<b>x</b>".into()));
    assert!(clean_label(&"é".repeat(60)).is_some());
    for bad in ["", "  ", "a\nb", &"x".repeat(61)] {
        assert_eq!(clean_label(bad), None, "{bad:?}");
    }
}

#[test]
fn every_module_of_the_card_is_served() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/rolls");
    let mut on_disk: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    on_disk.sort();
    let served: Vec<&str> = MODULES.iter().map(|(name, _)| *name).collect();
    assert_eq!(served, on_disk);
}
