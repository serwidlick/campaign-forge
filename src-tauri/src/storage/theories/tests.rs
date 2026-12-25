use super::*;
use crate::storage::plugins::Audience;

const PAGE: &str = "11111111-2222-4333-8444-555555555555";
const PRIVATE: &str = "99999999-2222-4333-8444-555555555555";

struct Fixture {
    state: AppState,
    folder: tempfile::TempDir,
}

fn pages(ids: &[&str]) -> HashSet<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn everyone() -> HashSet<String> {
    pages(&[PAGE])
}

fn mira() -> HashSet<String> {
    pages(&[PAGE, PRIVATE])
}

impl Fixture {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "T".into(), None)
            .unwrap();
        let fixture = Self { state, folder };
        fixture.audience(Audience::Everyone);
        fixture
    }

    fn started() -> Self {
        let fixture = Self::new();
        fixture.state.start_theories().unwrap().unwrap();
        fixture
    }

    fn audience(&self, audience: Audience) {
        let id = self.state.current_campaign().unwrap().id;
        self.state
            .set_plugin_audience(&id, THEORIES, audience)
            .unwrap();
    }

    fn board(&self) -> Board {
        self.state.party_theories().unwrap().unwrap().unwrap()
    }

    fn file(&self) -> std::path::PathBuf {
        let page = self.state.read_element(&self.board().id).unwrap();
        self.folder.path().join(page.meta.path)
    }

    /// The board as it is in the file, whatever the app has in memory.
    fn on_disk(&self) -> Value {
        let page = self.state.read_element(&self.board().id).unwrap();
        page.meta.extra[KIND].clone()
    }

    fn write(&self, theory: Value, body: &str) {
        let page = self.state.read_element(&self.board().id).unwrap();
        let mut meta = page.meta.clone();
        meta.path.clear();
        meta.extra.insert(KIND.into(), theory);
        let yaml = serde_yaml_ng::to_string(&meta).unwrap();
        std::fs::write(self.file(), format!("---\n{yaml}---\n{body}")).unwrap();
        self.state.refresh_table().unwrap();
    }

    fn edit(&self, by: &str, edit: Value, pages: &HashSet<String>) -> Result<String, Refusal> {
        self.state
            .edit_theories(
                &self.board().id,
                by,
                serde_json::from_value(edit).unwrap(),
                pages,
            )
            .unwrap()
    }

    fn write_card(&self, sent: &str, text: &str) -> String {
        self.edit(
            "Tam",
            json!({"op":"addCard","id":sent,"text":text,"x":1,"y":2}),
            &everyone(),
        )
        .unwrap()
    }

    fn seen(&self, pages: &HashSet<String>) -> Rows {
        self.board().rows.seen_by(pages)
    }
}

#[test]
fn starting_twice_makes_one_file() {
    let f = Fixture::new();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| f.state.start_theories().unwrap().unwrap());
        }
    });
    let files = std::fs::read_dir(f.folder.path().join("elements/theory"))
        .unwrap()
        .count();
    assert_eq!(files, 1);
    assert!(f.file().ends_with("elements/theory/what-is-going-on.md"));
    let page = f.state.read_element(&f.board().id).unwrap();
    assert_eq!(page.meta.name, NAME);
    assert!(!page.meta.extra.contains_key("shared"));
    assert_eq!(
        page.meta.extra[KIND],
        json!({"version":1,"for":"party","cards":[],"threads":[]})
    );
}

#[test]
fn interleaved_edits_from_two_people_all_land_once() {
    let f = Fixture::started();
    std::thread::scope(|scope| {
        for by in ["Mira", "Tam", "Jules"] {
            let f = &f;
            scope.spawn(move || {
                for n in 0..10 {
                    let add = json!({"op":"addCard","id":format!("{by}-{n}"),"text":format!("{by} {n}"),"x":n,"y":n});
                    // The first answer is lost each time.
                    let first = f.edit(by, add.clone(), &everyone()).unwrap();
                    assert_eq!(f.edit(by, add, &everyone()).unwrap(), first);
                    f.edit(by, json!({"op":"moveCard","id":first,"x":100,"y":200}), &everyone())
                        .unwrap();
                }
            });
        }
    });
    let cards = f.board().rows.cards;
    assert_eq!(cards.len(), 30);
    assert!(cards.iter().all(|card| (card.x, card.y) == (100, 200)));
    let texts: HashSet<_> = cards
        .iter()
        .map(|card| format!("{:?}", card.content))
        .collect();
    assert_eq!(texts.len(), 30);
}

#[test]
fn a_repeat_after_a_host_restart_does_not_double_a_card() {
    let f = Fixture::started();
    let add = json!({"op":"addCard","id":"a","text":"The mayor","x":1,"y":2});
    let id = f.edit("Tam", add.clone(), &everyone()).unwrap();
    let restarted = AppState::default();
    restarted
        .open_campaign(f.folder.path().to_str().unwrap().into())
        .unwrap();
    let board = restarted.party_theories().unwrap().unwrap().unwrap();
    let again = restarted
        .edit_theories(
            &board.id,
            "p-tam",
            serde_json::from_value(add).unwrap(),
            &everyone(),
        )
        .unwrap();
    assert_eq!(again, Ok(id));
    let board = restarted.party_theories().unwrap().unwrap().unwrap();
    assert_eq!(board.rows.cards.len(), 1);
}

#[test]
fn a_late_repeat_does_not_bring_a_removed_card_back() {
    let f = Fixture::started();
    let id = f.write_card("a", "The mayor");
    f.edit("Mira", json!({"op":"removeCard","id":id}), &everyone())
        .unwrap();
    assert_eq!(f.write_card("a", "The mayor"), id);
    assert!(f.board().rows.cards.is_empty());
    // A new card is a new ID, and Undo still works.
    f.edit("Mira", json!({"op":"restore","id":id}), &everyone())
        .unwrap();
    assert_eq!(f.board().rows.cards.len(), 1);
    assert_eq!(f.board().rows.cards[0].by, "Tam");
}

#[test]
fn threads_go_with_their_card_and_come_back_with_undo() {
    let f = Fixture::started();
    let (a, b, c) = (
        f.write_card("a", "A"),
        f.write_card("b", "B"),
        f.write_card("c", "C"),
    );
    for (id, from, to) in [("t1", &a, &b), ("t2", &c, &a), ("t3", &b, &c)] {
        f.edit(
            "Tam",
            json!({"op":"addThread","id":id,"from":from,"to":to,"label":id}),
            &everyone(),
        )
        .unwrap();
    }
    let before = f.on_disk();
    f.edit("Mira", json!({"op":"removeCard","id":a}), &everyone())
        .unwrap();
    assert_eq!(f.board().rows.threads.len(), 1);
    assert_eq!(f.on_disk()["threads"].as_array().unwrap().len(), 1);
    // Twice: the first answer was lost.
    for _ in 0..2 {
        f.edit("Mira", json!({"op":"restore","id":a}), &everyone())
            .unwrap();
    }
    let sorted = |theory: &Value, key: &str| {
        let mut rows: Vec<_> = list(theory, key).iter().map(Value::to_string).collect();
        rows.sort();
        rows
    };
    for key in ["cards", "threads"] {
        assert_eq!(sorted(&f.on_disk(), key), sorted(&before, key));
    }
    // One thread alone.
    let thread = f.board().rows.threads[0].clone();
    f.edit(
        "Mira",
        json!({"op":"removeThread","id":thread.id}),
        &everyone(),
    )
    .unwrap();
    f.edit("Mira", json!({"op":"restore","id":thread.id}), &everyone())
        .unwrap();
    assert_eq!(f.board().rows.threads.len(), 3);
    assert_eq!(
        f.edit("Mira", json!({"op":"restore","id":"never"}), &everyone()),
        Err(Refusal::Gone)
    );
}

#[test]
fn a_hidden_row_answers_like_one_that_never_was() {
    let f = Fixture::started();
    let open = f.write_card("open", "Open");
    let other = f.write_card("other", "Other");
    let pin = f
        .edit(
            "p-mira",
            json!({"op":"addCard","id":"pin","element":PRIVATE,"x":5,"y":5}),
            &mira(),
        )
        .unwrap();
    let thread = f
        .edit(
            "p-mira",
            json!({"op":"addThread","id":"th","from":open,"to":pin,"label":"KILLER"}),
            &mira(),
        )
        .unwrap();
    let before = f.on_disk();
    for guess in [pin.as_str(), thread.as_str(), "made-up"] {
        for edit in [
            json!({"op":"moveCard","id":guess,"x":1,"y":1}),
            json!({"op":"moveCard","id":guess,"x":99_999,"y":1}),
            json!({"op":"editCard","id":guess,"text":"x"}),
            json!({"op":"editCard","id":guess,"text":""}),
            json!({"op":"removeCard","id":guess}),
            json!({"op":"addThread","id":"n","from":guess,"to":open}),
            json!({"op":"addThread","id":"n","from":open,"to":guess}),
            json!({"op":"editThread","id":guess,"label":"x"}),
            json!({"op":"editThread","id":guess,"label":"x".repeat(100)}),
            json!({"op":"removeThread","id":guess}),
            json!({"op":"restore","id":guess}),
        ] {
            assert_eq!(
                f.edit("Tam", edit.clone(), &everyone()),
                Err(Refusal::Gone),
                "{edit}"
            );
        }
    }
    let add = |page: &str| json!({"op":"addCard","id":"p","element":page,"x":1,"y":1});
    assert_eq!(
        f.edit("Tam", add(PRIVATE), &everyone()),
        Err(Refusal::NoPage)
    );
    assert_eq!(
        f.edit("Tam", add("made-up"), &everyone()),
        Err(Refusal::NoPage)
    );
    assert_eq!(f.on_disk(), before);

    // Adding a row under an ID a hidden one has, or was made from.
    for sent in [pin.as_str(), "pin", "made-up"] {
        let id = f.write_card(sent, sent);
        assert!(id != pin && id != sent);
        assert_eq!(id.len(), pin.len());
        // And repeating that is still the same card.
        assert_eq!(f.write_card(sent, sent), id);
    }
    for sent in [thread.as_str(), "th", "made-up"] {
        let add = json!({"op":"addThread","id":sent,"from":open,"to":other,"label":"mine"});
        let id = f.edit("Tam", add.clone(), &everyone()).unwrap();
        assert!(id != thread && id != sent);
        assert_eq!(f.edit("Tam", add, &everyone()), Ok(id.clone()));
        f.edit("Tam", json!({"op":"removeThread","id":id}), &everyone())
            .unwrap();
    }
    let all = f.board().rows;
    assert!(all.cards.iter().any(|card| card.id == pin));
    assert!(all.threads.iter().any(|t| t.label == "KILLER"));
    assert_eq!(f.seen(&everyone()).cards.len(), 5);
    assert!(f.seen(&everyone()).threads.is_empty());

    // Removing the open card takes the hidden thread along; Undo by someone
    // who never saw it puts it back.
    f.edit("Tam", json!({"op":"removeCard","id":open}), &everyone())
        .unwrap();
    assert!(!f.on_disk().to_string().contains("KILLER"));
    f.edit("Tam", json!({"op":"restore","id":open}), &everyone())
        .unwrap();
    assert_eq!(f.seen(&mira()).threads.len(), 1);
}

#[test]
fn a_removed_pin_is_not_restored_by_someone_who_cannot_open_it() {
    let f = Fixture::started();
    let add = json!({"op":"addCard","id":"pin","element":PRIVATE,"x":5,"y":5});
    let pin = f.edit("p-mira", add.clone(), &mira()).unwrap();
    f.edit("p-mira", json!({"op":"removeCard","id":pin}), &mira())
        .unwrap();
    let restore = json!({"op":"restore","id":pin});
    assert_eq!(
        f.edit("Tam", restore.clone(), &everyone()),
        Err(Refusal::Gone)
    );
    assert_eq!(f.edit("p-mira", restore, &mira()), Ok(pin));
}

#[test]
fn limits_count_only_what_the_player_can_see() {
    let f = Fixture::started();
    let text = |n: usize| json!({"id":format!("c{n}"),"text":"x","x":0,"y":0,"by":"Tam"});
    let pin = |n: usize| json!({"id":format!("h{n}"),"element":format!("hidden-{n}"),"x":0,"y":0,"by":"m"});
    let mut cards: Vec<Value> = (0..150).map(pin).collect();
    cards.extend((0..MAX_CARDS - 1).map(text));
    f.write(
        json!({"version":1,"for":"party","cards":cards,"threads":[]}),
        "",
    );
    f.write_card("last", "fits");
    let add = json!({"op":"addCard","id":"over","text":"x","x":0,"y":0});
    assert_eq!(f.edit("Tam", add, &everyone()), Err(Refusal::Full));
    let cards: Vec<Value> = (0..60).map(text).collect();
    let mut threads = Vec::new();
    'fill: for a in 0..60 {
        for b in a + 1..60 {
            if threads.len() == MAX_THREADS {
                break 'fill;
            }
            threads.push(
                json!({"id":format!("t{a}-{b}"),"from":format!("c{a}"),"to":format!("c{b}")}),
            );
        }
    }
    f.write(
        json!({"version":1,"for":"party","cards":cards,"threads":threads}),
        "",
    );
    let add = json!({"op":"addThread","id":"over","from":"c58","to":"c59"});
    assert_eq!(f.edit("Tam", add, &everyone()), Err(Refusal::Full));
}

#[test]
fn what_this_version_does_not_understand_survives_edits() {
    let f = Fixture::started();
    let theory = json!({
        "version": 1, "for": "party", "mood": {"a": [1, 2]},
        "cards": [
            "not a card",
            {"id":"a","text":"A","x":1,"y":1,"by":"Tam","colour":"red"},
            {"id":"a","text":"Same ID","x":1,"y":1},
            {"id":"both","text":"A","element":"b","x":1,"y":1},
            {"id":"far","text":"A","x":10_001,"y":1},
            {"id":"half","text":"A","x":1.5,"y":1},
            {"id":"none","x":1,"y":1},
            {"id":"bad id","text":"A","x":1,"y":1},
            {"id":"long","text":"x".repeat(281),"x":1,"y":1},
            {"id":"b","text":"B","x":2,"y":2,"by":"Tam"},
            null
        ],
        "threads": [
            {"id":"t","from":"a","to":"b","label":"L","by":"Tam","style":"dotted"},
            {"id":"dangling","from":"a","to":"gone","label":"L"},
            {"id":"self","from":"a","to":"a"},
            7
        ]
    });
    let body = "Written by hand.\r\n\n  Two spaces at the end.  \n\n";
    f.write(theory.clone(), body);
    let rows = f.board().rows;
    assert_eq!(
        rows.cards.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["a", "b"]
    );
    assert_eq!(
        rows.threads
            .iter()
            .map(|t| t.id.as_str())
            .collect::<Vec<_>>(),
        ["t"]
    );
    f.edit(
        "Tam",
        json!({"op":"moveCard","id":"a","x":7,"y":8}),
        &everyone(),
    )
    .unwrap();
    f.edit(
        "Tam",
        json!({"op":"editThread","id":"t","label":"New"}),
        &everyone(),
    )
    .unwrap();
    let mut expected = theory;
    expected["cards"][1]["x"] = json!(7);
    expected["cards"][1]["y"] = json!(8);
    expected["threads"][0]["label"] = json!("New");
    assert_eq!(f.on_disk(), expected);
    let text = std::fs::read_to_string(f.file()).unwrap();
    assert!(text.ends_with(&format!("---\n{body}")), "{text:?}");
}

#[test]
fn a_newer_board_can_be_read_but_not_changed() {
    let f = Fixture::started();
    let cards = json!([{"id":"a","text":"A","x":1,"y":1}]);
    for theory in [
        json!({"version":2,"for":"party","cards":cards}),
        json!({"for":"party","cards":cards}),
        json!({"version":"1","for":"party","cards":cards}),
        json!({"version":1,"for":"party","cards":cards,"threads":{"odd":true}}),
    ] {
        f.write(theory.clone(), "");
        let board = f.board();
        assert!(board.read_only);
        assert_eq!(board.rows.cards.len(), 1);
        for edit in [
            json!({"op":"moveCard","id":"a","x":2,"y":2}),
            json!({"op":"moveCard","id":"made-up","x":2,"y":2}),
        ] {
            assert_eq!(f.edit("Tam", edit, &everyone()), Err(Refusal::ReadOnly));
        }
        assert_eq!(f.on_disk(), theory);
        f.state.start_theories().unwrap().unwrap();
        assert_eq!(f.board().id, board.id);
    }
}

#[test]
fn a_board_for_anyone_else_is_nobodys() {
    for audience in [json!("mira"), json!(["party"]), json!(null), json!("Party")] {
        let f = Fixture::started();
        let id = f.board().id;
        f.write(json!({"version":1,"for":audience,"cards":[]}), "");
        assert_eq!(f.state.party_theories().unwrap(), Ok(None));
        let edit = Edit::MoveCard {
            id: "a".into(),
            x: 1,
            y: 1,
        };
        assert_eq!(
            f.state
                .edit_theories(&id, "Tam", edit, &everyone())
                .unwrap(),
            Err(Refusal::Gone)
        );
    }
}

#[test]
fn nothing_is_read_or_written_while_the_plugin_is_off_for_players() {
    let f = Fixture::started();
    let board = f.board().id;
    let before = std::fs::read(f.file()).unwrap();
    let path = f.file();
    for audience in [Audience::Off, Audience::Gm] {
        f.audience(audience);
        assert_eq!(f.state.party_theories().unwrap(), Err(Refusal::Off));
        assert_eq!(f.state.start_theories().unwrap(), Err(Refusal::Off));
        let edit = Edit::AddCard {
            id: "a".into(),
            element: None,
            text: Some("A".into()),
            x: 1,
            y: 1,
        };
        assert_eq!(
            f.state
                .edit_theories(&board, "Tam", edit, &everyone())
                .unwrap(),
            Err(Refusal::Off)
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
    f.audience(Audience::Players);
    assert_eq!(f.board().id, board);
}

#[test]
fn only_the_partys_board_can_be_edited_by_id() {
    let f = Fixture::started();
    let page = f.state.create_element("note", "Mine", None).unwrap();
    for id in [page.meta.id.as_str(), "made-up", "../campaign"] {
        let edit = Edit::AddCard {
            id: "a".into(),
            element: None,
            text: Some("A".into()),
            x: 1,
            y: 1,
        };
        assert_eq!(
            f.state.edit_theories(id, "Tam", edit, &everyone()).unwrap(),
            Err(Refusal::Gone)
        );
    }
    assert_eq!(
        f.state.read_element(&page.meta.id).unwrap().version,
        page.version
    );
}

#[test]
fn text_is_kept_as_plain_characters_within_its_limits() {
    let f = Fixture::started();
    let text = "<b>x</b> [a](cf://element/1)\n`ünï`";
    let id = f.write_card("a", &format!("  {text} "));
    assert_eq!(f.board().rows.cards[0].content, Content::Text(text.into()));
    for bad in ["", "  \n ", "bell\u{7}", &"é".repeat(281)] {
        for edit in [
            json!({"op":"addCard","id":"n","text":bad,"x":1,"y":1}),
            json!({"op":"editCard","id":id,"text":bad}),
        ] {
            assert_eq!(f.edit("Tam", edit, &everyone()), Err(Refusal::Invalid));
        }
    }
    f.edit(
        "Tam",
        json!({"op":"editCard","id":id,"text":"é".repeat(280)}),
        &everyone(),
    )
    .unwrap();
    let other = f.write_card("b", "B");
    for (label, ok) in [
        ("x".repeat(80), true),
        ("x".repeat(81), false),
        ("a\nb".into(), false),
    ] {
        let add =
            json!({"op":"addThread","id":format!("t{ok}"),"from":id,"to":other,"label":label});
        assert_eq!(f.edit("Tam", add, &everyone()).is_ok(), ok);
    }
    assert!(
        serde_json::from_value::<Edit>(json!({"op":"moveCard","id":"a","x":-1,"y":0})).is_err()
    );
    assert!(
        serde_json::from_value::<Edit>(json!({"op":"moveCard","id":"a","x":1,"y":0,"by":"Mira"}))
            .is_err()
    );
}

#[test]
fn a_page_is_pinned_once_and_two_cards_connected_once() {
    let f = Fixture::started();
    let pin = |id: &str| json!({"op":"addCard","id":id,"element":PAGE,"x":1,"y":1});
    let a = f.edit("Tam", pin("a"), &everyone()).unwrap();
    assert_eq!(
        f.edit("Mira", pin("b"), &everyone()),
        Err(Refusal::AlreadyPinned)
    );
    let b = f.write_card("c", "C");
    let join =
        |id: &str, from: &str, to: &str| json!({"op":"addThread","id":id,"from":from,"to":to});
    f.edit("Tam", join("t", &a, &b), &everyone()).unwrap();
    assert_eq!(
        f.edit("Tam", join("u", &b, &a), &everyone()),
        Err(Refusal::AlreadyConnected)
    );
    f.edit("Tam", json!({"op":"removeCard","id":a}), &everyone())
        .unwrap();
    f.edit("Mira", pin("d"), &everyone()).unwrap();
    assert_eq!(
        f.edit("Tam", json!({"op":"restore","id":a}), &everyone()),
        Err(Refusal::AlreadyPinned)
    );
}

#[test]
fn an_edit_applies_to_the_file_as_it_is_now() {
    let f = Fixture::started();
    f.write_card("a", "A");
    // Another program adds a card; the app has not noticed yet.
    let text = std::fs::read_to_string(f.file()).unwrap();
    std::fs::write(
        f.file(),
        text.replacen(
            "  cards:\n",
            "  cards:\n  - {id: hand, text: By hand, x: 3, y: 3}\n",
            1,
        ),
    )
    .unwrap();
    f.write_card("b", "B");
    assert_eq!(f.on_disk()["cards"].as_array().unwrap().len(), 3);
}

#[test]
fn a_copy_of_the_file_makes_the_board_read_only() {
    let f = Fixture::started();
    f.write_card("a", "A");
    let copy = f.file().with_file_name("copy.md");
    std::fs::copy(f.file(), copy).unwrap();
    f.state.refresh_table().unwrap();
    assert!(f.board().read_only);
    let add = json!({"op":"addCard","id":"b","text":"B","x":0,"y":0});
    assert_eq!(f.edit("Tam", add, &everyone()), Err(Refusal::ReadOnly));
}
