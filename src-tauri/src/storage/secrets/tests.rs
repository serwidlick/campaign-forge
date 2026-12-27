use super::*;
use crate::storage::SaveElementInput;
use std::path::PathBuf;

const MIRA: &str = "11111111-2222-4333-8444-555555555555";
const TAM: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

struct Fixture {
    state: AppState,
    folder: tempfile::TempDir,
    id: String,
    npc: String,
    session: String,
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
        let make = |kind: &str| state.create_element(kind, "Page", None).unwrap().meta.id;
        let (id, npc, session) = (make("secret"), make("character"), make("session"));
        Self {
            state,
            folder,
            id,
            npc,
            session,
        }
    }

    fn path(&self) -> PathBuf {
        let page = self.state.read_element(&self.id).unwrap();
        self.folder.path().join(page.meta.path)
    }

    fn text(&self) -> String {
        std::fs::read_to_string(self.path()).unwrap()
    }

    /// Replaces the record and the body, as another program would.
    fn write(&self, record: &Value, body: &str) {
        let text = self.text();
        let end = text[4..].find("---\n").unwrap() + 4;
        let yaml: String = text[4..end]
            .lines()
            .filter(|line| !line.starts_with("secret:") && !line.starts_with("  "))
            .map(|line| format!("{line}\n"))
            .collect();
        std::fs::write(
            self.path(),
            format!("---\n{yaml}secret: {record}\n---\n{body}"),
        )
        .unwrap();
        self.state.refresh_table().unwrap();
    }

    fn try_op(&self, op: Value) -> Result<Element, StorageError> {
        let input = json!({
            "campaignId": self.state.current_campaign().unwrap().id, "id": self.id, "op": op,
        });
        self.state
            .edit_secret(serde_json::from_value(input).unwrap())
    }

    fn op(&self, op: Value) -> Value {
        self.try_op(op).unwrap().meta.extra[SECRET].clone()
    }

    fn approve(&self) -> String {
        share::secrets::preview(&self.state, &self.id, &json!("party"))
            .unwrap()
            .approve
            .unwrap()
    }

    fn ready(&self) {
        self.write(
            &json!({ "version": 1, "title": "A forgery" }),
            "GM\n\n## Players know\n\nFresh ink.\n",
        );
    }
}

#[test]
fn each_change_keeps_the_text_and_everything_it_does_not_know() {
    let f = Fixture::new();
    for body in [
        "\n\n# Title\r\n\r\nNotes\r\n\r\n## Players know\r\n\r\nInk\r\n",
        "\n\n\nLeading blank lines, no line end",
    ] {
        let record = json!({
            "version": 1, "mood": "grim",
            "sources": [{ "id": "s1", "element": f.npc, "weight": 3 }],
            "learned": [{ "id": "l1", "by": "nobody", "odd": [1, null] }],
        });
        f.write(&record, body);
        let after = f.op(json!({
            "type": "putSource", "row": "s1", "note": " Ask twice ", "closed": true,
        }));
        assert_eq!(after["mood"], "grim");
        assert_eq!(after["learned"], record["learned"]);
        assert_eq!(
            after["sources"],
            json!([{ "id": "s1", "element": f.npc, "weight": 3, "note": "Ask twice", "closed": true }])
        );
        assert!(
            f.text().ends_with(&format!("---\n{body}")),
            "{:?}",
            f.text()
        );
        let after = f.op(json!({
            "type": "putSource", "row": "s1", "note": "", "closed": false,
        }));
        assert_eq!(after, record);
        // Never a null: the editor would drop it on its next save.
        f.op(json!({ "type": "learn", "row": "l2", "by": [MIRA] }));
        let row = f.state.read_element(&f.id).unwrap().meta.extra[SECRET]["learned"][1].clone();
        assert!(row.get("session").is_none() && row.get("via").is_none());
        assert!(row.get("sent").is_none());
    }
}

#[test]
fn repeating_a_request_changes_nothing() {
    let f = Fixture::new();
    f.ready();
    let approve = f.approve();
    for op in [
        json!({ "type": "setTitle", "title": "A forgery" }),
        json!({ "type": "putSource", "row": "s1", "element": f.npc, "note": "Press" }),
        json!({ "type": "learn", "row": "l1", "by": [MIRA], "session": f.session, "via": "s1" }),
        json!({ "type": "send", "rows": ["l1"], "approve": approve }),
        json!({ "type": "learn", "row": "l2", "by": [TAM], "approve": approve }),
        json!({ "type": "removeSource", "row": "s1" }),
        // Its way to find it is gone by now, and the answer is still yes.
        json!({ "type": "learn", "row": "l1", "by": [MIRA], "session": f.session, "via": "s1" }),
        json!({ "type": "unlearn", "row": "l1" }),
    ] {
        f.op(op.clone());
        let text = f.text();
        f.op(op.clone());
        assert_eq!(f.text(), text, "{op}");
    }
}

#[test]
fn two_gms_keep_each_others_entries_and_never_double_one() {
    let f = Fixture::new();
    f.ready();
    let approve = f.approve();
    std::thread::scope(|s| {
        for (row, by) in [("a", MIRA), ("b", TAM), ("c", MIRA), ("d", TAM)] {
            let (f, approve) = (&f, &approve);
            s.spawn(move || {
                f.op(json!({ "type": "learn", "row": row, "by": [by], "approve": approve }))
            });
        }
    });
    let learned = f.state.read_element(&f.id).unwrap().meta.extra[SECRET]["learned"].clone();
    let mut by: Vec<_> = (learned.as_array().unwrap().iter())
        .map(|row| row["by"].clone())
        .collect();
    by.sort_by_key(ToString::to_string);
    assert_eq!(by, [json!([MIRA]), json!([TAM])]);

    // Both at once: only the one who did not have it is added.
    f.op(json!({ "type": "unlearn", "row": learned[0]["id"] }));
    let after = f.op(json!({ "type": "learn", "row": "e", "by": [MIRA, TAM], "approve": approve }));
    assert_eq!(after["learned"].as_array().unwrap().len(), 2);
    assert_eq!(after["learned"][1]["by"], learned[0]["by"]);
    // Everyone is more than both of them.
    let after = f.op(json!({ "type": "learn", "row": "f", "by": "party", "approve": approve }));
    assert_eq!(after["learned"][2]["by"], "party");
    // The same id for other people is a mistake, not a repeat.
    assert!(
        f.try_op(json!({ "type": "learn", "row": "e", "by": "party", "approve": approve }))
            .is_err()
    );
}

#[test]
fn an_entry_is_sent_only_with_the_text_the_gm_was_just_shown() {
    let f = Fixture::new();
    f.op(json!({ "type": "learn", "row": "l1", "by": "party" }));
    let preview = share::secrets::preview(&f.state, &f.id, &json!("party")).unwrap();
    assert!(preview.approve.is_none() && preview.title.is_none());

    f.ready();
    let old = f.approve();
    let sent = |v: &Value| v["learned"][0].get("sent").cloned();
    assert_eq!(
        sent(&f.op(json!({ "type": "learn", "row": "l1", "by": [MIRA] }))),
        None
    );
    f.op(json!({ "type": "setTitle", "title": "Another title" }));
    for op in [
        json!({ "type": "learn", "row": "l2", "by": [TAM], "approve": old }),
        json!({ "type": "send", "rows": ["l1"], "approve": old }),
        json!({ "type": "send", "rows": ["l1"], "approve": "" }),
        json!({ "type": "send", "rows": ["l1", "gone"], "approve": f.approve() }),
    ] {
        let text = f.text();
        assert!(f.try_op(op.clone()).is_err(), "{op}");
        assert_eq!(f.text(), text);
    }
    // Recorded and sent in two steps is still one entry.
    let after = f.op(json!({ "type": "learn", "row": "l3", "by": [MIRA], "approve": f.approve() }));
    assert_eq!(after["learned"].as_array().unwrap().len(), 1);
    assert_eq!(sent(&after), Some(json!(true)));
}

#[test]
fn what_a_request_refers_to_must_exist() {
    let f = Fixture::new();
    let text = f.text();
    let unknown = "99999999-9999-4999-8999-999999999999";
    for op in [
        json!({ "type": "learn", "row": "l", "by": [unknown] }),
        json!({ "type": "learn", "row": "l", "by": [MIRA, "Tam"] }),
        json!({ "type": "learn", "row": "l", "by": [] }),
        json!({ "type": "learn", "row": "l", "by": "everyone" }),
        json!({ "type": "learn", "row": "l", "by": null }),
        json!({ "type": "learn", "row": "l", "by": [MIRA], "via": "nope" }),
        json!({ "type": "learn", "row": "l", "by": [MIRA], "session": f.npc }),
        json!({ "type": "learn", "row": "", "by": [MIRA] }),
        json!({ "type": "putSource", "row": "../x", "element": f.npc }),
        json!({ "type": "putSource", "row": "s", "element": "Ivel" }),
        json!({ "type": "putSource", "row": "s", "element": unknown }),
        json!({ "type": "putSource", "row": "s", "element": f.id }),
        json!({ "type": "putSource", "row": "s", "note": "no page" }),
        json!({ "type": "setTitle", "title": "two\nlines" }),
    ] {
        assert!(f.try_op(op.clone()).is_err(), "{op}");
    }
    assert_eq!(f.text(), text);
    // Another campaign's window, and a page that is not a secret.
    for (campaign, id) in [
        ("other", &f.id),
        (&*f.state.current_campaign().unwrap().id, &f.npc),
    ] {
        let input = json!({
            "campaignId": campaign, "id": id, "op": { "type": "setTitle", "title": "x" },
        });
        assert!(
            f.state
                .edit_secret(serde_json::from_value(input).unwrap())
                .is_err()
        );
    }
}

#[test]
fn a_record_from_a_newer_version_is_left_alone() {
    let f = Fixture::new();
    for record in [
        json!({ "version": 2, "title": "x" }),
        json!({ "title": "x" }),
        json!("text"),
        json!({ "version": 1, "learned": {} }),
    ] {
        f.write(&record, "Body");
        let text = f.text();
        let op = json!({ "type": "learn", "row": "l", "by": [MIRA] });
        assert!(f.try_op(op).is_err(), "{record}");
        assert_eq!(f.text(), text);
    }
}

#[test]
fn ordinary_saves_leave_the_record_and_never_share_it() {
    let f = Fixture::new();
    f.ready();
    let save = |change: &dyn Fn(&mut Extra)| {
        let page = f.state.read_element(&f.id).unwrap();
        let mut extra = page.meta.extra.clone();
        change(&mut extra);
        f.state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: "New name".into(),
                tags: vec![],
                body: page.body,
                extra: Some(extra),
                base_version: None,
            })
            .unwrap()
            .meta
            .extra
    };
    let before = f.state.read_element(&f.id).unwrap().meta.extra[SECRET].clone();
    let after = save(&|extra| {
        extra.insert(
            SECRET.into(),
            json!({ "learned": [{ "by": "party", "sent": true }] }),
        );
        extra.insert("shared".into(), json!(true));
        extra.insert("portrait".into(), json!("assets/images/a.png"));
    });
    assert_eq!(after[SECRET], before);
    assert_eq!(after["shared"], false);
    assert_eq!(after["portrait"], "assets/images/a.png");
    let after = save(&|extra| {
        extra.remove(SECRET);
    });
    assert_eq!(after[SECRET], before);

    // No page gets a record from an ordinary save or when it is made.
    let fields: Extra = serde_json::from_value(json!({ "secret": before })).unwrap();
    assert!(
        f.state
            .create_element("lore", "Trojan", Some(fields.clone()))
            .is_err()
    );
    assert!(
        f.state
            .create_element("secret", "Trojan", Some(fields.clone()))
            .is_err()
    );
    let npc = f.state.read_element(&f.npc).unwrap();
    let saved = f
        .state
        .save_element(SaveElementInput {
            id: npc.meta.id,
            name: npc.meta.name,
            tags: vec![],
            body: npc.body,
            extra: Some(fields),
            base_version: None,
        })
        .unwrap();
    assert!(!saved.meta.extra.contains_key(SECRET));

    let shared = serde_json::from_value(json!({ "shared": true })).unwrap();
    let made = f
        .state
        .create_element("Secret", "Two", Some(shared))
        .unwrap();
    assert_eq!(
        json!(made.meta.extra),
        json!({ "secret": { "version": 1 } })
    );
}

#[test]
fn a_change_of_kind_never_leaves_a_secret_shared() {
    let f = Fixture::new();
    let kind = |id: &str, to: &str| {
        let version = f.state.read_element(id).unwrap().version;
        let page = f.state.change_element_kind(id, to, &version).unwrap();
        json!(page.meta.extra)
    };
    let shared = serde_json::from_value(json!({ "shared": true })).unwrap();
    let page = f
        .state
        .create_element("lore", "Open", Some(shared))
        .unwrap();
    assert_eq!(
        kind(&page.meta.id, "secret"),
        json!({ "shared": false, "secret": { "version": 1 } })
    );
    // Nothing was recorded, so it is an ordinary page again.
    assert_eq!(kind(&page.meta.id, "lore"), json!({ "shared": false }));

    f.ready();
    let kept = kind(&f.id, "lore");
    assert_eq!(kept["secret"]["title"], "A forgery");
    assert_eq!(kept["shared"], false);
    assert_eq!(kind(&f.id, "secret")["secret"], kept["secret"]);
}

#[test]
fn a_stray_share_is_removed_by_the_next_change() {
    let f = Fixture::new();
    let text = f.text().replacen("---\n", "---\nshared: true\n", 1);
    std::fs::write(f.path(), text).unwrap();
    f.state.refresh_table().unwrap();
    let page = f
        .try_op(json!({ "type": "setTitle", "title": "" }))
        .unwrap();
    assert!(!page.meta.extra.contains_key("shared"));
}

#[test]
fn players_can_be_added_by_name_once() {
    let f = Fixture::new();
    let id = "77777777-7777-4777-8777-777777777777";
    let first = players::add(&f.state, id, " Ash ").unwrap();
    assert_eq!(first.name, "Ash");
    assert!(!first.has_joined());
    players::add(&f.state, id, "Ash").unwrap();
    assert!(players::add(&f.state, TAM, "Ash").is_ok(), "a known id");
    assert!(players::add(&f.state, "88888888-7777-4777-8777-777777777777", "ash").is_err());
    assert!(players::add(&f.state, "not-an-id", "Bo").is_err());
    assert_eq!(players::load(&f.state).len(), 3);
}
