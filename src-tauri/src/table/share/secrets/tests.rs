use super::super::{
    NoteInput, create_note, screen_handout, shared_asset_paths, shared_element, shared_summaries,
    update_note,
};
use super::*;
use crate::storage::secrets::SecretEdit;
use crate::storage::{ElementMeta, SaveElementInput};

const MIRA: &str = "11111111-2222-4333-8444-555555555555";
const TAM: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PUBLIC: &str = "Fresh ink on old pages.";

/// Words that stand in private places. None may ever be sent.
const PRIVATE: [&str; 9] = [
    "Slugword",
    "Titleword",
    "Tagword",
    "Notesword",
    "Sourceword",
    "Fieldword",
    "Rowword",
    "Sessionword",
    "Portraitword",
];

struct Fixture {
    state: AppState,
    folder: tempfile::TempDir,
    id: String,
    session: String,
    npc: String,
}

fn viewers() -> [(&'static str, Option<Viewer<'static>>); 4] {
    let seat = |name, player_id| Some(Viewer { name, player_id });
    [
        ("mira", seat("Mira", Some(MIRA))),
        ("tam", seat("Tam", Some(TAM))),
        // Sat down under a paired player's name, or even her id.
        ("guest", seat(MIRA, None)),
        ("anyone", None),
    ]
}

impl Fixture {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        state
            .create_campaign(folder.path().to_str().unwrap().into(), "T".into(), None)
            .unwrap();
        for (id, name) in [(MIRA, "Mira"), (TAM, "Tam")] {
            players::add(&state, id, name).unwrap();
        }
        let make = |kind: &str, name: &str| state.create_element(kind, name, None).unwrap();
        let f = Self {
            id: make("secret", "Slugword").meta.id,
            session: make("session", "Sessionword").meta.id,
            npc: make("character", "Ivel").meta.id,
            state,
            folder,
        };
        f.save(&f.id, |meta, body| {
            meta.name = "Titleword".into();
            meta.tags = vec!["Tagword".into()];
            meta.extra.insert("custom".into(), json!("Fieldword"));
            meta.extra
                .insert("portrait".into(), json!("assets/images/Portraitword.png"));
            *body = format!("Notesword\n\n## Players know\n\n{PUBLIC}\n\n## After\n\nNotesword\n");
        });
        f.op(json!({ "type": "setTitle", "title": "A forgery" }));
        f.op(json!({ "type": "putSource", "row": "s1", "element": f.npc, "note": "Sourceword" }));
        f
    }

    fn save(&self, id: &str, change: impl FnOnce(&mut ElementMeta, &mut String)) {
        let mut page = self.state.read_element(id).unwrap();
        change(&mut page.meta, &mut page.body);
        self.state
            .save_element(SaveElementInput {
                id: id.into(),
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
            })
            .unwrap();
    }

    fn op(&self, op: Value) -> Element {
        let input: SecretEdit = serde_json::from_value(json!({
            "campaignId": self.state.current_campaign().unwrap().id, "id": self.id, "op": op,
        }))
        .unwrap();
        self.state.edit_secret(input).unwrap()
    }

    fn send(&self, row: &str, by: Value) {
        let approve = preview(&self.state, &self.id, &by).unwrap().approve;
        assert!(approve.is_some());
        self.op(json!({
            "type": "learn", "row": row, "by": by, "session": self.session, "via": "s1",
            "approve": approve,
        }));
    }

    /// Changes the file itself, as another program would.
    fn hand(&self, change: impl FnOnce(String) -> String) {
        let path = self.state.read_element(&self.id).unwrap().meta.path;
        let path = self.folder.path().join(path);
        let text = std::fs::read_to_string(&path).unwrap();
        let next = change(text.clone());
        assert_ne!(text, next, "the change did not apply");
        std::fs::write(path, next).unwrap();
        self.state.refresh_table().unwrap();
    }

    /// Everything a viewer can fetch, as it goes over the wire.
    fn wire(&self, viewer: Option<&Viewer<'_>>) -> String {
        let list = shared_summaries(&self.state, viewer).unwrap();
        let mut out = json!(list).to_string();
        for page in self.state.table_entries().unwrap() {
            let id = &page.summary.meta.id;
            let one = shared_element(&self.state, id, viewer).unwrap();
            assert_eq!(one.is_some(), list.iter().any(|e| e.meta.id == *id));
            out += &json!(one).to_string();
        }
        out + &json!(shared_asset_paths(&self.state, viewer).unwrap()).to_string()
    }

    /// Exactly these viewers have the clue, and nobody has anything private.
    fn only(&self, expected: &[&str]) {
        for (who, viewer) in viewers() {
            let raw = self.wire(viewer.as_ref());
            let has = expected.contains(&who);
            assert_eq!(raw.contains(PUBLIC), has, "{who}: {raw}");
            assert_eq!(raw.contains(&self.id), has, "{who}: {raw}");
            assert_eq!(raw.contains("A forgery"), has, "{who}: {raw}");
            for private in PRIVATE
                .iter()
                .chain(&[self.npc.as_str(), "learned\"", "sources"])
            {
                assert!(!raw.contains(private), "{who} got {private}: {raw}");
            }
        }
    }
}

#[test]
fn a_secret_reaches_only_those_it_was_sent_to_and_only_as_written_for_them() {
    let f = Fixture::new();
    f.only(&[]);
    // A record of who learned it shows nobody anything.
    f.op(json!({ "type": "learn", "row": "l0", "by": "party" }));
    f.only(&[]);
    f.op(json!({ "type": "unlearn", "row": "l0" }));

    f.send("l1", json!([MIRA]));
    f.only(&["mira"]);
    let mira = viewers()[0].1;
    let page = shared_element(&f.state, &f.id, mira.as_ref())
        .unwrap()
        .unwrap();
    let learned = f.state.read_element(&f.id).unwrap().meta.extra[SECRET]["learned"][0].clone();
    let mut raw = json!(page);
    let version = raw.as_object_mut().unwrap().remove("version").unwrap();
    assert_eq!(
        raw,
        json!({
            "id": f.id, "type": "secret", "name": "A forgery", "tags": [], "links": [],
            "createdAt": learned["at"], "updatedAt": learned["at"], "body": PUBLIC,
        })
    );
    // Neither the session it was in nor a private edit shows.
    f.save(&f.id, |meta, body| {
        meta.name = "Titleword two".into();
        *body = body.replacen("Notesword", "Notesword again", 1);
    });
    f.op(json!({ "type": "putSource", "row": "s1", "closed": true }));
    let same = shared_element(&f.state, &f.id, mira.as_ref())
        .unwrap()
        .unwrap();
    assert_eq!(json!(same.version), version);

    f.send("l2", json!("party"));
    f.only(&["mira", "tam", "guest", "anyone"]);
    // She had it first, and keeps the time she learned it.
    f.op(json!({ "type": "unlearn", "row": "l1" }));
    f.only(&["mira", "tam", "guest", "anyone"]);
    f.op(json!({ "type": "unlearn", "row": "l2" }));
    f.only(&[]);
}

#[test]
fn the_first_entry_counts_and_its_session_shows_once_shared() {
    let f = Fixture::new();
    f.send("l1", json!([MIRA]));
    f.send("l2", json!("party"));
    f.hand(|text| {
        // Later in the file, but earlier in time.
        let at = text.rfind("at: ").unwrap();
        format!(
            "{}at: 2020-01-01T00:00:00Z{}",
            &text[..at],
            &text[at + 24..]
        )
    });
    let mira = viewers()[0].1;
    let read = || {
        shared_element(&f.state, &f.id, mira.as_ref())
            .unwrap()
            .unwrap()
    };
    assert_eq!(read().meta.updated_at, "2020-01-01T00:00:00Z");
    assert!(!read().meta.extra.contains_key("learnedIn"));
    let before = read().version;
    f.save(&f.session, |meta, _| {
        meta.extra.insert("shared".into(), json!(true));
        meta.extra.insert("audience".into(), json!([MIRA]));
    });
    assert_eq!(read().meta.extra["learnedIn"], json!(f.session));
    assert_ne!(read().version, before);
    // Tam cannot open that session, so is not told of it.
    let tam = viewers()[1].1;
    assert!(!f.wire(tam.as_ref()).contains(&f.session));
}

#[test]
fn anything_unclear_in_the_file_shows_nobody_anything() {
    let cases: &[(&str, &dyn Fn(String) -> String)] = &[
        ("no one", &|t| t.replace("by: party", "by: []")),
        ("a name", &|t| t.replace("by: party", "by: Mira")),
        ("missing", &|t| t.replace("by: party", "for: party")),
        ("null", &|t| t.replace("by: party", "by: null")),
        ("a bad id", &|t| {
            t.replace("by: party", &format!("by: [{MIRA}, 3]"))
        }),
        ("an empty id", &|t| {
            t.replace("by: party", &format!("by: [{MIRA}, '']"))
        }),
        ("not sent", &|t| t.replace("sent: true", "sent: 'true'")),
        ("no time", &|t| t.replace("at: ", "at: x")),
        ("no title", &|t| t.replace("title: A forgery", "title: ' '")),
        ("a newer version", &|t| {
            t.replace("  version: 1", "  version: 2")
        }),
        ("two headings", &|t| {
            t.replace("## After", "## What players know")
        }),
        ("a heading in code", &|t| {
            t.replace("## Players know", "```\n## Players know")
                .replace("## After", "```\n\n## After")
        }),
        ("no heading", &|t| t.replace("## Players know", "## Public")),
        ("no text", &|t| t.replace(PUBLIC, "")),
        ("another kind", &|t| {
            t.replace("type: secret", "type: lore\nshared: true")
        }),
    ];
    for (what, change) in cases {
        let f = Fixture::new();
        f.send("l1", json!("party"));
        f.only(&["mira", "tam", "guest", "anyone"]);
        f.hand(change);
        println!("{what}");
        f.only(&[]);
        assert!(screen_handout(&f.state, &f.id).is_err(), "{what}");
    }
    // Sharing it by hand adds nothing.
    let f = Fixture::new();
    f.hand(|t| t.replacen("---\n", "---\nshared: true\n", 1));
    f.only(&[]);
    // A second file with its id: neither can be trusted.
    f.send_as_copy();
    f.only(&[]);
}

impl Fixture {
    fn send_as_copy(&self) {
        self.send("l1", json!("party"));
        let path = self.state.read_element(&self.id).unwrap().meta.path;
        let path = self.folder.path().join(path);
        std::fs::copy(&path, path.with_file_name("slugword-conflict.md")).unwrap();
        self.state.refresh_table().unwrap();
    }
}

#[test]
fn a_change_of_kind_or_a_deletion_takes_it_back() {
    let f = Fixture::new();
    f.send("l1", json!("party"));
    let version = f.state.read_element(&f.id).unwrap().version;
    f.state
        .change_element_kind(&f.id, "lore", &version)
        .unwrap();
    f.only(&[]);
    f.save(&f.id, |meta, _| {
        meta.extra.insert("shared".into(), json!(true));
    });
    f.only(&[]);
    let version = f.state.read_element(&f.id).unwrap().version;
    f.state
        .change_element_kind(&f.id, "secret", &version)
        .unwrap();
    f.only(&["mira", "tam", "guest", "anyone"]);
    f.state.delete_element(&f.id).unwrap();
    for (_, viewer) in viewers() {
        let raw = json!(shared_summaries(&f.state, viewer.as_ref()).unwrap()).to_string();
        assert!(!raw.contains(&f.id));
    }
}

#[test]
fn no_other_page_points_at_a_secret_even_one_they_have() {
    let f = Fixture::new();
    f.send("l1", json!("party"));
    let mention = format!("Ask [Titleword](cf://element/{}).", f.id);
    let make = |kind: &str, extra: Value, body: &str| {
        let extra = serde_json::from_value(extra).unwrap();
        let page = f.state.create_element(kind, "Open", Some(extra)).unwrap();
        f.save(&page.meta.id, |_, text| *text = body.into());
        page.meta.id
    };
    let ids = [
        make("lore", json!({ "shared": true }), &mention),
        make(
            "map",
            json!({ "shared": true, "image": "assets/maps/a.png", "width": 9, "height": 9,
                "pins": [{ "id": "p", "x": 1, "y": 1, "label": "", "element": f.id, "shared": true }],
                "territories": [{ "id": "t", "name": "Bay", "element": f.id, "shared": true,
                    "points": [[0, 0], [1, 0], [1, 1]] }] }),
            "",
        ),
        make(
            "encounter",
            json!({ "shared": true, "combatants": [{ "id": "c", "name": "Clerk", "element": f.id }] }),
            "",
        ),
        make(
            "journal",
            json!({ "shared": true, "scope": { "type": "session", "id": f.id } }),
            "",
        ),
        make("session", json!({ "shared": true, "arc": f.id }), ""),
        make(
            "quest",
            json!({ "shared": true, "relations": [{ "id": "r", "element": f.id }] }),
            "",
        ),
    ];
    for (who, viewer) in viewers() {
        let list = shared_summaries(&f.state, viewer.as_ref()).unwrap();
        assert_eq!(list.len(), ids.len() + 1);
        for page in list.iter().filter(|e| e.meta.id != f.id) {
            assert!(!json!(page).to_string().contains(&f.id), "{who} {page:?}");
        }
        for id in &ids {
            let page = shared_element(&f.state, id, viewer.as_ref()).unwrap();
            let raw = json!(page.unwrap()).to_string();
            assert!(!raw.contains(&f.id) && !raw.contains("Titleword"), "{raw}");
        }
    }
    // The other way round, a clue may point at pages they can open.
    f.save(&f.id, |_, body| {
        *body = body.replace(
            PUBLIC,
            &format!(
                "{PUBLIC} [Open](cf://element/{}) [Ivel](cf://element/{})",
                ids[0], f.npc
            ),
        );
    });
    let page = shared_element(&f.state, &f.id, None).unwrap().unwrap();
    assert_eq!(page.links, [ids[0].clone()]);
    assert!(page.body.ends_with("(hidden)"), "{}", page.body);

    // A screen refuses it, and hides its name on other pages.
    assert!(screen_handout(&f.state, &f.id).is_err());
    let text = screen_handout(&f.state, &ids[0]).unwrap().text;
    assert!(!text.contains("Titleword"), "{text}");
}

#[test]
fn a_players_own_requests_treat_it_as_missing() {
    let f = Fixture::new();
    let tam = viewers()[1].1.unwrap();
    f.send("l1", json!([MIRA]));
    let write = |id: &str, viewer: &Viewer<'_>| {
        update_note(&f.state, id, viewer, true, NoteInput::default()).unwrap()
    };
    let mira = viewers()[0].1.unwrap();
    let missing = "99999999-9999-4999-8999-999999999999";
    for viewer in [&mira, &tam] {
        assert!(write(&f.id, viewer).is_none());
        assert!(write(missing, viewer).is_none());
        assert!(!super::super::delete_note(&f.state, &f.id, viewer).unwrap());
    }
    // Guessing an id in a note of their own tells them nothing.
    let input = NoteInput {
        body: format!("[x](cf://element/{})", f.id),
        ..Default::default()
    };
    let note = create_note(&f.state, &tam, true, input).unwrap();
    assert!(note.links.is_empty());
}

#[test]
fn the_preview_is_what_each_of_them_receives() {
    let f = Fixture::new();
    f.save(&f.npc, |meta, _| {
        meta.extra.insert("shared".into(), json!(true));
        meta.extra.insert("audience".into(), json!([MIRA]));
    });
    let text = format!("{PUBLIC} [Ivel](cf://element/{})", f.npc);
    f.save(&f.id, |_, body| *body = body.replace(PUBLIC, &text));
    let shown = preview(&f.state, &f.id, &json!("party")).unwrap();
    assert_eq!(shown.title.as_deref(), Some("A forgery"));
    let to: Vec<_> = shown.copies.iter().map(|c| c.to.clone()).collect();
    assert_eq!(
        to,
        [vec!["party".to_owned(), TAM.into()], vec![MIRA.into()]]
    );
    f.send("l1", json!("party"));
    for (who, viewer) in viewers() {
        let got = shared_element(&f.state, &f.id, viewer.as_ref())
            .unwrap()
            .unwrap();
        let key = if who == "mira" { MIRA } else { "party" };
        let copy = shown.copies.iter().find(|c| c.to.iter().any(|t| t == key));
        assert_eq!(got.body, copy.unwrap().body, "{who}");
    }
    assert!(preview(&f.state, &f.id, &json!([])).is_err());
}

#[test]
fn the_preview_leaves_out_gms_but_not_someone_with_only_the_phone_app() {
    let f = Fixture::new();
    let device = |fingerprint: &str, player_app| players::PlayerDevice {
        fingerprint: fingerprint.into(),
        public_key: String::new(),
        label: String::new(),
        added_at: String::new(),
        player_app,
    };
    let mut registry = players::load(&f.state);
    for player in &mut registry {
        player.gm = true;
        player.devices = vec![device(&player.id, player.id == MIRA)];
    }
    players::save(&f.state, &registry).unwrap();
    let to = || {
        let shown = preview(&f.state, &f.id, &json!("party")).unwrap();
        shown
            .copies
            .into_iter()
            .flat_map(|c| c.to)
            .collect::<Vec<_>>()
    };
    assert_eq!(to(), ["party", MIRA]);
    // Her laptop makes her a GM again.
    registry[0].devices.push(device("laptop", false));
    players::save(&f.state, &registry).unwrap();
    assert_eq!(to(), ["party"]);
}

#[test]
fn the_table_keeps_no_private_text_of_a_secret() {
    let f = Fixture::new();
    let kept = || {
        let entries = f.state.table_entries().unwrap();
        let entry = entries.into_iter().find(|e| e.summary.meta.id == f.id);
        entry.unwrap()
    };
    assert!(kept().body.is_empty());
    f.send("l1", json!([MIRA]));
    assert_eq!(&*kept().body, PUBLIC);
    assert!(kept().player_links.is_empty());
}

#[test]
fn search_finds_a_learned_clue_by_its_public_text_and_nothing_else_of_it() {
    use super::super::search::shared_search;
    let f = Fixture::new();
    let hits = |query: &str| {
        viewers().map(|(_, viewer)| {
            let found = shared_search(&f.state, query, viewer.as_ref(), true).unwrap();
            json!(found)
        })
    };
    let nothing = || [json!([]), json!([]), json!([]), json!([])];
    assert_eq!(hits("fresh ink"), nothing());
    f.send("r1", json!([MIRA]));
    let clue = json!([{
        "id": f.id, "type": "secret", "name": "A forgery", "excerpt": PUBLIC,
    }]);
    assert_eq!(hits("fresh ink"), [clue, json!([]), json!([]), json!([])]);
    for private in PRIVATE.iter().chain(&["Ivel", "players know"]) {
        assert_eq!(hits(private), nothing(), "{private}");
    }
    f.op(json!({ "type": "unlearn", "row": "r1" }));
    assert_eq!(hits("fresh ink"), nothing());
}

#[test]
fn a_shared_relation_never_leads_to_or_from_a_secret() {
    use super::super::{shared_ids, shared_versions};
    let f = Fixture::new();
    let mira = Viewer {
        name: "Mira",
        player_id: Some(MIRA),
    };
    f.save(&f.npc, |meta, _| {
        meta.extra.insert("shared".into(), json!(true));
    });
    f.send("r1", json!([MIRA]));
    let before = f.wire(Some(&mira));
    let relation = |element: &str| json!([{ "id": "x", "element": element, "label": "Rowword", "shared": true }]);
    f.save(&f.npc, |meta, _| {
        meta.extra.insert("relations".into(), relation(&f.id));
    });
    f.save(&f.id, |meta, _| {
        meta.extra.insert("relations".into(), relation(&f.npc));
    });
    // Neither the pages nor their versions move, so nothing is marked.
    assert_eq!(f.wire(Some(&mira)), before);
    let all = shared_versions(&f.state, Some(&mira), true).unwrap();
    let linkable = shared_ids(&all);
    for page in &all {
        let id = &page.summary.meta.id;
        let opened = shared_element(&f.state, id, Some(&mira)).unwrap().unwrap();
        assert_eq!(opened.version, page.player_version(&linkable));
    }
}
