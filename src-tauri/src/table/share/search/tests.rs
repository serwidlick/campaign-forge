use super::*;
use crate::storage::{Element, SaveElementInput};
use crate::table::players::PlayerDevice;
use serde_json::{Value, json};

const A: &str = "11111111-2222-3333-4444-555555555555";
const B: &str = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const MIRA: Viewer<'static> = Viewer {
    name: "Mira",
    player_id: Some(A),
};
/// Occurs nowhere, so its answer is what private words must get as well.
const NOWHERE: &str = "zyxwvut";

fn campaign() -> (tempfile::TempDir, AppState) {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = folder.path().to_str().unwrap().to_owned();
    state.create_campaign(root, "Table".into(), None).unwrap();
    (folder, state)
}

fn page(state: &AppState, kind: &str, name: &str, extra: Value, body: &str) -> Element {
    let extra = serde_json::from_value(extra).unwrap();
    let made = state.create_element(kind, name, Some(extra)).unwrap();
    save(state, &made.meta.id, |page| page.body = body.into())
}

fn save(state: &AppState, id: &str, change: impl FnOnce(&mut Element)) -> Element {
    let mut page = state.read_element(id).unwrap();
    change(&mut page);
    state
        .save_element(SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        })
        .unwrap()
}

/// The whole answer as it goes over the wire, or the error.
fn answer(state: &AppState, query: &str, viewer: Option<&Viewer<'_>>) -> String {
    match shared_search(state, query, viewer, true) {
        Ok(found) => serde_json::to_string(&found).unwrap(),
        Err(e) => format!("error: {e}"),
    }
}

fn names(state: &AppState, query: &str, viewer: Option<&Viewer<'_>>) -> Vec<String> {
    let found = shared_search(state, query, viewer, true).unwrap();
    found.into_iter().map(|hit| hit.name).collect()
}

#[test]
fn private_words_get_the_same_answer_as_words_that_occur_nowhere() {
    let (folder, state) = campaign();
    let shared = json!({"shared": true});
    let hidden = page(&state, "character", "Vexmarker", json!({}), "Vexbody");
    let hidden = &hidden.meta.id;
    page(
        &state,
        "location",
        "Tarn",
        json!({"shared": true, "audience": [B]}),
        "Otheraudience",
    );
    page(
        &state,
        "location",
        "Broken",
        json!({"shared": true, "audience": [A, null]}),
        "Brokenaudience",
    );
    page(&state, "secret", "Heir", shared.clone(), "Secretkind");
    page(
        &state,
        "lore",
        "Rumour",
        json!({"shared": true, "theory": "Theorykey"}),
        "Theorybody",
    );
    let note = json!({"author": B, "authorName": "Tam", "shared": false});
    page(&state, "note", "Tam's note", note, "Strangernote");
    // A map under fog, with details nobody has discovered.
    page(
        &state,
        "map",
        "Coast",
        json!({
            "shared": true,
            "image": "assets/pathword.png",
            "pins": [
                {"x": 1, "y": 1, "label": "Privatepin"},
                {"x": 2, "y": 2, "label": "Sharedpin", "shared": true},
            ],
            "drawings": [{"kind": "wall", "points": "0,0 9,9", "width": 2, "label": "Drawnword"}],
        }),
        "The coast.",
    );
    // Fog is set up in the map editor, so this page is written by hand.
    let fogged =
        json!({"shared": false, "pins": [{"x": 5, "y": 5, "label": "Coveredpin", "shared": true}]});
    let fogged = page(&state, "map", "Foggedname", fogged, "Foggedbody");
    let file = folder.path().join(&fogged.meta.path);
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("shared: false"));
    let fog = "shared: true\nfog: {version: 1, published: false, revealed: []}";
    std::fs::write(&file, text.replacen("shared: false", fog, 1)).unwrap();
    let guild = page(
        &state,
        "faction",
        "Salt Guild",
        json!({
            "shared": true, "gmNote": "Unknownkey", "status": "Statusword",
            "relations": [{"note": "Relationword"}], "beats": [{"text": "Beatword"}],
        }),
        &format!(
            "Beforeword\n\n## Players know\n\nIvo sold the lamp oil to \
             [Hiddenlabel](cf://element/{hidden} \"Titleword\") twice. \
             <!-- Commentword --> See [the docs](https://example.com/targetword).\n\n\
             ## GM\n\nAfterword"
        ),
    );
    state
        .save_element(SaveElementInput {
            id: guild.meta.id.clone(),
            name: guild.meta.name.clone(),
            tags: vec!["Tagword".into()],
            body: guild.body.clone(),
            extra: Some(guild.meta.extra.clone()),
            base_version: Some(guild.version.clone()),
        })
        .unwrap();

    for viewer in [None, Some(&MIRA)] {
        // The public sentence is found, with the redaction in its excerpt.
        let found = shared_search(&state, "LAMP  oil", viewer, true).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, guild.meta.id);
        assert_eq!(
            (found[0].kind.as_str(), found[0].name.as_str()),
            ("faction", "Salt Guild")
        );
        assert_eq!(
            found[0].excerpt,
            "Ivo sold the lamp oil to (hidden) twice. See the docs."
        );
        let nothing = answer(&state, NOWHERE, viewer);
        assert_eq!(nothing, "[]");
        for private in [
            "Vexmarker",
            "Vexbody",
            "Otheraudience",
            "Brokenaudience",
            "Secretkind",
            "Theorykey",
            "Theorybody",
            "Strangernote",
            "pathword",
            "Privatepin",
            "Sharedpin",
            "Drawnword",
            "Foggedname",
            "Foggedbody",
            "Coveredpin",
            "Unknownkey",
            "gmNote",
            "Statusword",
            "Relationword",
            "Beatword",
            "Beforeword",
            "Afterword",
            "Players know",
            "Hiddenlabel",
            "Titleword",
            "Commentword",
            "targetword",
            "Tagword",
            "audience",
            &hidden[..8],
            // The marker, and a phrase that runs across it.
            "(hidden)",
            "hidden",
            "oil to twice",
        ] {
            assert_eq!(answer(&state, private, viewer), nothing, "{private}");
        }
        // A private word next to a public one finds no more than nonsense.
        assert_eq!(
            answer(&state, "oil to Hiddenlabel", viewer),
            answer(&state, "oil to zyxwvut", viewer)
        );
    }
}

#[test]
fn private_pages_and_edits_change_nothing_about_an_answer() {
    let (_folder, state) = campaign();
    let shared = json!({"shared": true});
    let public = "## Players know\n\nThe bell rings.";
    for name in ["Bog", "Ash", "Cave"] {
        page(&state, "location", name, shared.clone(), public);
    }
    let before = answer(&state, "bell", Some(&MIRA));
    assert_eq!(names(&state, "bell", Some(&MIRA)), ["Ash", "Bog", "Cave"]);
    // More pages with the word, and the word many times in private text.
    page(&state, "location", "Aaa", json!({}), "bell");
    let other = json!({"shared": true, "audience": [B]});
    page(&state, "location", "Abb", other, "bell");
    let ash = state.list_elements().unwrap();
    let ash = ash.iter().find(|e| e.meta.name == "Ash").unwrap();
    save(&state, &ash.meta.id, |page| {
        page.body = format!("{} {public}\n\n## GM\n\nbell", "bell ".repeat(200) + "\n\n");
    });
    assert_eq!(answer(&state, "bell", Some(&MIRA)), before);
}

#[test]
fn an_answer_follows_what_the_player_may_open() {
    let (_folder, state) = campaign();
    let inn = page(&state, "location", "Inn", json!({}), "Rooms upstairs.");
    let link = format!("Sleeps at [the Gull](cf://element/{}).", inn.meta.id);
    let dara = page(&state, "character", "Dara", json!({"shared": true}), &link);
    assert!(names(&state, "Gull", None).is_empty());
    assert_eq!(names(&state, "sleeps", None), ["Dara"]);
    // Sharing the inn shows its name on Dara's page too.
    save(&state, &inn.meta.id, |page| {
        page.meta.extra.insert("shared".into(), json!(true));
    });
    assert_eq!(names(&state, "gull", None), ["Dara"]);
    assert_eq!(names(&state, "upstairs", None), ["Inn"]);
    // Its ID is no more to be found than a hidden one.
    assert!(names(&state, &inn.meta.id[..13], None).is_empty());
    save(&state, &dara.meta.id, |page| {
        page.meta.extra.insert("shared".into(), json!(false));
    });
    assert!(names(&state, "sleeps", None).is_empty());
}

#[test]
fn authors_search_their_own_notes_whole() {
    let (_folder, state) = campaign();
    let mine = json!({"author": A, "authorName": "Mira", "shared": false});
    let body = format!("Private hunch\n\n## Players know\n\nAbout [Vex](cf://element/{B}).");
    let note = page(&state, "note", "Hunches", mine, &body);
    let tam = Viewer {
        name: "Tam",
        player_id: Some(B),
    };
    assert_eq!(names(&state, "hunch", Some(&MIRA)), ["Hunches"]);
    assert_eq!(names(&state, "vex", Some(&MIRA)), ["Hunches"]);
    for viewer in [None, Some(&tam)] {
        assert!(names(&state, "hunch", viewer).is_empty());
    }
    // Shared, others find the public part only.
    save(&state, &note.meta.id, |page| {
        page.meta.extra.insert("shared".into(), json!(true));
    });
    assert_eq!(names(&state, "about", Some(&tam)), ["Hunches"]);
    for private in ["hunch", "vex"] {
        assert!(names(&state, private, Some(&tam)).is_empty());
    }
}

#[test]
fn queries_and_answers_are_limited() {
    let (_folder, state) = campaign();
    for i in 0..=MAX_MATCHES {
        let name = format!("Page {i:03}");
        page(&state, "lore", &name, json!({"shared": true}), "éa bell");
    }
    let found = names(&state, "bell", None);
    assert_eq!(found.len(), MAX_MATCHES);
    assert_eq!(found[0], "Page 000");
    let bad = |query: &str| {
        let error = shared_search(&state, query, None, true).unwrap_err();
        assert!(matches!(error, StorageError::InvalidInput(_)));
        // The words are not repeated, in case the error is kept somewhere.
        assert!(!error.to_string().contains("bell"));
    };
    for query in ["", " b ", "\0\0b", &"bell".repeat(26), "cf://element/bell"] {
        bad(query);
    }
    assert!(names(&state, &"é".repeat(MAX_QUERY), None).is_empty());
    assert_eq!(names(&state, "ÉA", None).len(), MAX_MATCHES);
}

#[test]
fn excerpts_stay_around_the_match_whatever_the_letters() {
    // This capital is one letter of two bytes, and three in lower case.
    let text = format!("{}the lamp oil {}", "İ ".repeat(300), "x ".repeat(300));
    let at = text.to_lowercase().find("lamp").unwrap();
    let excerpt = excerpt_around(&text, unlowered(&text, at), 4);
    assert!(excerpt.contains("lamp oil"), "{excerpt}");
    assert!(excerpt.starts_with('…') && excerpt.ends_with('…'));
    assert_eq!(
        plain("# A *b*c\n\n| d | e |\n|---|---|\n| f | `g` |\n\n- h\n- i <b>j</b>\n"),
        "A bc d e f g h i j"
    );
}

#[test]
fn the_preview_answers_as_that_player_or_as_anyone() {
    let (_folder, state) = campaign();
    let device = PlayerDevice {
        fingerprint: "f".into(),
        public_key: "k".into(),
        label: "l".into(),
        added_at: String::new(),
        player_app: false,
    };
    let tam = players::bind_device(&state, None, "Tam", device).unwrap();
    let only = json!({"shared": true, "audience": [tam.id]});
    page(&state, "lore", "Letter", only, "Burn this.");
    let found = |player| preview_search(&state, "burn", player).unwrap().len();
    assert_eq!(found(Some(tam.id.as_str())), 1);
    assert_eq!(found(None), 0);
    assert_eq!(found(Some(B)), 0);
}

/// Prints how long a search takes in a large campaign. Run by hand, with
/// `--ignored --nocapture`.
#[test]
#[ignore = "a measurement, not a check"]
fn how_long_a_thousand_pages_take() {
    let (_folder, state) = campaign();
    let text = "The guild sold lamp oil to **anyone** who asked. ".repeat(60);
    for i in 0..1000 {
        page(
            &state,
            "lore",
            &format!("Page {i}"),
            json!({"shared": i % 2 == 0}),
            &text,
        );
    }
    for query in ["lamp oil", NOWHERE, "bell"] {
        let start = std::time::Instant::now();
        let found = shared_search(&state, query, None, true).unwrap().len();
        println!("{query}: {found} in {:?}", start.elapsed());
    }
}

#[test]
fn a_random_table_is_searched_as_players_receive_it() {
    let (_folder, state) = campaign();
    let table =
        |extra: Value, name: &str, body: &str| page(&state, "random-table", name, extra, body);
    let rows = "| d6 | Rumour |\n| --- | --- |\n| 1-6 | Smugglers land crates |\n";
    table(json!({}), "Private", rows);
    table(json!({"shared": true}), "Open", rows);
    let sections = format!("{rows}\n## Players know\n\nPeople gossip here.\n");
    table(json!({"shared": true}), "Partly", &sections);
    for viewer in [None, Some(&MIRA)] {
        assert_eq!(names(&state, "smugglers", viewer), ["Open"]);
        assert_eq!(names(&state, "gossip", viewer), ["Partly"]);
    }
}
