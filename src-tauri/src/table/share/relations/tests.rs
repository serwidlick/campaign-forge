use super::super::*;
use super::project;
use serde_json::{Value, json};

const MIRA: &str = "11111111-2222-4333-8444-555555555555";
const TAM: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
/// Words that appear only in private rows and private pages.
const SECRETS: [&str; 6] = [
    "secretly serves",
    "secretly served by",
    "row-private",
    "Drowned Court",
    "gm only",
    "weight",
];

struct Campaign {
    state: AppState,
    folder: tempfile::TempDir,
}

fn viewer(id: Option<&str>) -> Viewer<'_> {
    Viewer {
        name: match id {
            Some(MIRA) => "Mira",
            Some(TAM) => "Tam",
            _ => "Guest",
        },
        player_id: id,
    }
}

impl Campaign {
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = folder.path().to_str().unwrap().to_owned();
        state.create_campaign(root, "Table".into(), None).unwrap();
        Self { state, folder }
    }

    fn page(&self, kind: &str, name: &str, extra: Value) -> String {
        let extra = serde_json::from_value(extra).unwrap();
        let page = self.state.create_element(kind, name, Some(extra)).unwrap();
        page.meta.id
    }

    fn save(&self, id: &str, change: impl FnOnce(&mut Element)) -> Element {
        let mut page = self.state.read_element(id).unwrap();
        change(&mut page);
        self.state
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

    fn set(&self, id: &str, key: &str, value: Value) -> Element {
        self.save(id, |page| {
            page.meta.extra.insert(key.into(), value);
        })
    }

    fn on_disk(&self, id: &str) -> Value {
        json!(self.state.read_element(id).unwrap().meta.extra["relations"])
    }

    /// The rows one viewer is sent, after checking that the page list, the
    /// page itself and its versions all say the same.
    fn seen(&self, id: &str, who: Option<&Viewer<'_>>) -> Option<Value> {
        self.state.refresh_table().unwrap();
        let all = shared_versions(&self.state, who, true).unwrap();
        let ids = shared_ids(&all);
        let listed = all.iter().find(|s| s.summary.meta.id == id)?;
        let page = shared_element(&self.state, id, who).unwrap().unwrap();
        let rows = listed.summary.meta.extra.get("relations");
        assert_eq!(page.meta.extra.get("relations"), rows);
        assert_eq!(page.version, listed.player_version(&ids));
        rows.cloned()
    }

    /// Everything a viewer is sent, as text.
    fn raw(&self, who: Option<&Viewer<'_>>) -> String {
        let list = shared_summaries(&self.state, who).unwrap();
        let mut raw = json!(list).to_string();
        for page in &list {
            let page = shared_element(&self.state, &page.meta.id, who).unwrap();
            raw += &json!(page).to_string();
        }
        raw
    }
}

fn sister(target: &str) -> Value {
    json!({ "id": "row-sister", "element": target, "label": "sister of",
        "inverse": "brother of", "shared": true, "weight": 3 })
}

fn public_sister(target: &str) -> Value {
    json!([{ "element": target, "label": "sister of", "inverse": "brother of" }])
}

#[test]
fn a_row_needs_its_own_sharing_and_both_pages() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({}));
    let ivel = c.page("character", "Ivel", json!({ "relations": [sister(&dara)] }));
    let sharing = [
        json!({}),
        json!({ "shared": true }),
        json!({ "shared": true, "audience": [MIRA] }),
        json!({ "shared": true, "audience": [TAM] }),
        json!({ "shared": true, "audience": [MIRA, TAM] }),
        json!({ "shared": true, "audience": [MIRA, null] }),
    ];
    // Who each of those reaches: a guest, Mira, Tam.
    let reaches = [
        [false, false, false],
        [true, true, true],
        [false, true, false],
        [false, false, true],
        [false, true, true],
        [false, false, false],
    ];
    let apply = |id: &str, fields: &Value| {
        c.save(id, |page| {
            page.meta.extra.remove("shared");
            page.meta.extra.remove("audience");
            page.meta
                .extra
                .extend(fields.as_object().unwrap().clone().into_iter());
        })
    };
    for row_shared in [true, false] {
        c.save(&ivel, |page| {
            page.meta.extra["relations"][0]["shared"] = json!(row_shared);
        });
        for (source, source_reaches) in sharing.iter().zip(reaches) {
            apply(&ivel, source);
            for (target, target_reaches) in sharing.iter().zip(reaches) {
                apply(&dara, target);
                for (i, id) in [None, Some(MIRA), Some(TAM)].into_iter().enumerate() {
                    let who = viewer(id);
                    let due = row_shared && source_reaches[i] && target_reaches[i];
                    let expected = due.then(|| public_sister(&dara));
                    let case = format!("{row_shared} {source} {target} {}", who.name);
                    assert_eq!(c.seen(&ivel, Some(&who)), expected, "{case}");
                    if !due {
                        let raw = c.raw(Some(&who));
                        assert!(!raw.contains("relations"), "{case}: {raw}");
                        assert!(!raw.contains("sister of"), "{case}: {raw}");
                        assert!(!raw.contains("brother of"), "{case}: {raw}");
                    }
                    if id.is_none() {
                        // The GM's preview as anyone matches a guest.
                        assert_eq!(c.seen(&ivel, None), expected, "{case}");
                    }
                }
            }
        }
    }
}

#[test]
fn malformed_and_restricted_rows_are_withheld_whole() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({ "shared": true }));
    let ivel = c.page("character", "Ivel", json!({ "shared": true }));
    let row = |change: Value| {
        let mut row = sister(&dara);
        for (key, value) in change.as_object().unwrap() {
            row[key] = value.clone();
        }
        row
    };
    let long = "a".repeat(81);
    for bad in [
        json!("sister of Dara"),
        json!(null),
        json!([sister(&dara)]),
        row(json!({ "shared": "true" })),
        row(json!({ "shared": 1 })),
        row(json!({ "audience": [MIRA] })),
        row(json!({ "audience": null })),
        row(json!({ "audience": "everyone" })),
        row(json!({ "element": 7 })),
        row(json!({ "element": "Dara" })),
        row(json!({ "element": dara.to_uppercase() })),
        // A page cannot relate to itself.
        row(json!({ "element": ivel })),
        row(json!({ "label": null })),
        row(json!({ "label": "  " })),
        row(json!({ "label": 3 })),
        row(json!({ "label": "two\nlines" })),
        row(json!({ "label": "two\u{2028}lines" })),
        row(json!({ "label": long })),
        // One bad wording holds back the good one too.
        row(json!({ "inverse": { "text": "secret" } })),
        row(json!({ "inverse": "two\nlines" })),
        row(json!({ "inverse": "\n" })),
        row(json!({ "inverse": long })),
    ] {
        c.set(&ivel, "relations", json!([bad]));
        assert_eq!(c.seen(&ivel, None), None, "{bad}");
        assert!(!c.raw(None).contains("relations"), "{bad}");
        // Its neighbour still arrives, with nothing to say one is missing.
        c.set(&ivel, "relations", json!([bad, sister(&dara)]));
        assert_eq!(c.seen(&ivel, None), Some(public_sister(&dara)), "{bad}");
        assert_eq!(c.on_disk(&ivel), json!([bad, sister(&dara)]));
    }
    for field in [json!(null), json!({}), json!("sister of"), json!([])] {
        c.set(&ivel, "relations", field);
        assert!(!c.raw(None).contains("relations"));
    }
    // Allowed: exactly 80 characters, spaces around it, and no inverse.
    let edge = "é".repeat(80);
    c.set(
        &ivel,
        "relations",
        json!([
            row(json!({ "label": format!("  {edge} "), "inverse": null, "audience": [] })),
            row(json!({ "inverse": " " }))
        ]),
    );
    assert_eq!(
        c.seen(&ivel, None),
        Some(json!([
            { "element": dara, "label": edge },
            { "element": dara, "label": "sister of" }
        ]))
    );
}

#[test]
fn an_ambiguous_or_protected_page_has_no_relations() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({ "shared": true }));
    let fields = json!({ "shared": true, "relations": [sister(&dara)] });
    let ivel = c.page("character", "Ivel", fields.clone());
    let map = c.page("map", "Harbour", fields);
    assert!(c.seen(&map, None).is_some());

    // Fog makes a map protected, whatever became of its mask.
    let mut page = c.state.read_element(&map).unwrap();
    page.meta
        .extra
        .insert("fog".into(), json!({ "version": 1 }));
    let everyone = [map, dara.clone()].into_iter().collect();
    assert_eq!(project(&page.meta, &everyone), None);

    // A sync client's second copy of either page makes its ID ambiguous.
    let path = c.state.read_element(&dara).unwrap().meta.path;
    let path = c.folder.path().join(path);
    let copy = path.with_file_name("dara-conflict.md");
    std::fs::copy(&path, &copy).unwrap();
    assert_eq!(c.seen(&ivel, None), None);
    assert!(!c.raw(None).contains("sister of"));
    std::fs::remove_file(copy).unwrap();
    assert_eq!(c.seen(&ivel, None), Some(public_sister(&dara)));

    // Kinds players never open cannot be named by a shared row either.
    for (kind, extra) in [
        ("secret", json!({ "shared": true })),
        ("lore", json!({ "shared": true, "theory": {} })),
    ] {
        let hidden = c.page(kind, "Hidden", extra);
        c.set(&ivel, "relations", json!([sister(&hidden)]));
        assert_eq!(c.seen(&ivel, None), None);
        assert!(!c.raw(None).contains(&hidden));
    }
}

#[test]
fn a_private_relation_changes_nothing_a_player_is_sent() {
    let c = Campaign::new();
    let court = c.page("faction", "Court", json!({ "shared": true }));
    let hidden = c.page("faction", "The Drowned Court", json!({}));
    let ivel = c.page(
        "character",
        "Ivel",
        json!({ "shared": true, "sheet": { "owner": MIRA } }),
    );
    let mira = viewer(Some(MIRA));
    let tam = viewer(Some(TAM));
    let viewers = [None, Some(&mira), Some(&tam)];
    let before = viewers.map(|who| c.raw(who));

    let private = json!({ "id": "row-private", "element": court,
        "label": "secretly serves", "inverse": "secretly served by", "note": "gm only" });
    let mut held = private.clone();
    held["element"] = json!(hidden);
    held["shared"] = json!(true);
    c.set(&ivel, "relations", json!([private, held]));
    c.set(&ivel, "relations", json!([held, private]));
    let handout = screen_handout(&c.state, &ivel).unwrap();
    c.set(&ivel, "relations", json!([private]));
    // A display approved from this page stays approved.
    let again = screen_handout(&c.state, &ivel).unwrap();
    assert_eq!(handout.fingerprint, again.fingerprint);
    assert!(!handout.text.contains("serves"));

    // Byte for byte: no label, count, version or edit time gives it away.
    for (who, before) in viewers.into_iter().zip(before) {
        let raw = c.raw(who);
        assert_eq!(raw, before);
        for secret in SECRETS {
            assert!(!raw.contains(secret), "{secret} in {raw}");
        }
    }
}

#[test]
fn withdrawing_either_page_or_the_row_withdraws_it_at_once() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({ "shared": true }));
    let ivel = c.page(
        "character",
        "Ivel",
        json!({ "shared": true, "relations": [sister(&dara)] }),
    );
    let version = || {
        let all = shared_versions(&c.state, None, true).unwrap();
        let ids = shared_ids(&all);
        all.iter()
            .find(|s| s.summary.meta.id == ivel)
            .map(|s| s.player_version(&ids))
    };
    let shown = version();
    assert_eq!(c.seen(&ivel, None), Some(public_sister(&dara)));

    c.set(&dara, "shared", json!(false));
    assert_eq!(c.seen(&ivel, None), None);
    assert!(!c.raw(None).contains(&dara));
    // A different player version is what makes the live table send the page.
    assert_ne!(version(), shown);
    c.set(&dara, "shared", json!(true));
    assert_eq!(version(), shown);

    c.state.delete_element(&dara).unwrap();
    assert_eq!(c.seen(&ivel, None), None);
    c.state.restore_element(&dara).unwrap();
    assert_eq!(version(), shown);

    c.save(&ivel, |page| {
        page.meta.extra["relations"][0]
            .as_object_mut()
            .unwrap()
            .remove("shared");
    });
    assert_eq!(c.seen(&ivel, None), None);
    assert_ne!(version(), shown);
}

#[test]
fn an_unshared_note_shows_its_relations_only_to_its_author() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({ "shared": true }));
    let note = c.page(
        NOTE_KIND,
        "Ledger",
        json!({ "author": MIRA, "relations": [sister(&dara)] }),
    );
    let mira = viewer(Some(MIRA));
    let tam = viewer(Some(TAM));
    assert_eq!(c.seen(&note, Some(&mira)), Some(public_sister(&dara)));
    assert!(!c.raw(Some(&tam)).contains("sister of"));
    assert!(!c.raw(None).contains("sister of"));
}

#[test]
fn a_players_saves_keep_every_row_and_answer_with_the_public_ones() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({ "shared": true }));
    let court = c.page("faction", "The Drowned Court", json!({ "shared": true }));
    let rows = json!([
        sister(&dara),
        { "id": "row-private", "element": court, "label": "secretly serves",
          "inverse": "secretly served by", "future": { "nested": [1, null] } },
        "written by another tool",
        { "element": 7, "label": "broken" }
    ]);
    let ivel = c.page(
        "character",
        "Ivel",
        json!({ "shared": true, "relations": rows, "sheet": {
            "owner": MIRA, "hp": { "max": 10, "current": 10 } } }),
    );
    let note = c.page(
        NOTE_KIND,
        "Ledger",
        json!({ "author": MIRA, "shared": true, "relations": rows }),
    );
    let mira = viewer(Some(MIRA));
    let clean = |mut saved: Element, id: &str| {
        let mut read = shared_element(&c.state, id, Some(&mira)).unwrap().unwrap();
        // Writing a page can add a line end to its text.
        for page in [&mut saved, &mut read] {
            page.body = page.body.trim().to_owned();
        }
        assert_eq!(json!(saved), json!(read));
        assert_eq!(saved.meta.extra["relations"], public_sister(&dara));
        let raw = json!(saved).to_string();
        for secret in SECRETS.iter().filter(|s| **s != "Drowned Court") {
            assert!(!raw.contains(secret), "{secret} in {raw}");
        }
        assert!(!raw.contains(&court) && !raw.contains("another tool"));
    };

    let base = shared_element(&c.state, &ivel, Some(&mira))
        .unwrap()
        .unwrap();
    // The GM edits a relation while the player has the sheet open. It is
    // not what the player's save replaces, so it is no conflict.
    c.save(&ivel, |page| {
        page.meta.extra["relations"][1]["label"] = json!("secretly serves");
        page.body.push_str("\nMore.\n");
    });
    let patch = json!({ "version": 1, "changes": [{ "path": ["hp", "current"], "value": 4 }] });
    let saved = update_sheet(&c.state, &ivel, &mira, true, patch, &base.version, true)
        .unwrap()
        .unwrap();
    assert_eq!(saved.meta.extra["sheet"]["hp"]["current"], 4);
    clean(saved, &ivel);
    assert_eq!(c.on_disk(&ivel), rows);

    let base = shared_element(&c.state, &note, Some(&mira))
        .unwrap()
        .unwrap();
    let input = NoteInput {
        name: "Second ledger".into(),
        body: "Paid twice.".into(),
        shared: None,
        base_version: Some(base.version),
    };
    let saved = update_note(&c.state, &note, &mira, true, input)
        .unwrap()
        .unwrap();
    clean(saved, &note);
    assert_eq!(c.on_disk(&note), rows);
}

#[test]
fn relations_survive_every_change_to_either_page() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({}));
    let rows = json!([
        sister(&dara),
        { "element": dara, "label": "a type from the future", "strength": 0.5, "since": null },
        "malformed", null, 4
    ]);
    let ivel = c.page("character", "Ivel", json!({ "relations": rows }));
    let kept = || assert_eq!(c.on_disk(&ivel), rows);
    kept();

    // An app that sends no fields keeps them all.
    let page = c.state.read_element(&ivel).unwrap();
    c.state
        .save_element(SaveElementInput {
            id: ivel.clone(),
            name: "Harbourmaster Ivel".into(),
            tags: vec!["harbour".into()],
            body: "A new body.".into(),
            extra: None,
            base_version: Some(page.version),
        })
        .unwrap();
    kept();
    // Renaming, reclassifying, deleting and restoring the target.
    c.save(&dara, |page| page.meta.name = "Dara the Elder".into());
    let page = c.state.read_element(&dara).unwrap();
    c.state
        .change_element_kind(&dara, "faction", &page.version)
        .unwrap();
    c.state.delete_element(&dara).unwrap();
    kept();
    c.state.restore_element(&dara).unwrap();
    assert_eq!(c.state.read_element(&dara).unwrap().meta.id, dara);
    // The same for the source.
    let page = c.state.read_element(&ivel).unwrap();
    c.state
        .change_element_kind(&ivel, "lore", &page.version)
        .unwrap();
    kept();
    c.state.delete_element(&ivel).unwrap();
    assert!(c.state.read_element(&ivel).is_err());
    c.state.restore_element(&ivel).unwrap();
    kept();
    // Removing the target for good leaves the row for the GM to deal with.
    c.state.delete_element(&dara).unwrap();
    c.state.purge_element(&dara).unwrap();
    kept();
    // Relations are no mentions: the scene editor and players read `links`.
    assert!(c.state.read_element(&ivel).unwrap().links.is_empty());
    // A page that lost its last row has no key left.
    c.save(&ivel, |page| {
        page.meta.extra.remove("relations");
    });
    let path = c.state.read_element(&ivel).unwrap().meta.path;
    let text = std::fs::read_to_string(c.folder.path().join(path)).unwrap();
    assert!(!text.contains("relations"));
}

#[test]
fn a_stale_save_is_refused_and_keeps_the_other_gms_relation() {
    let c = Campaign::new();
    let dara = c.page("character", "Dara", json!({}));
    let ivel = c.page("character", "Ivel", json!({}));
    let stale = c.state.read_element(&ivel).unwrap();
    let first = c.set(&ivel, "relations", json!([sister(&dara)]));
    let save = |base: &str| {
        c.state.save_element(SaveElementInput {
            id: ivel.clone(),
            name: "Ivel".into(),
            tags: Vec::new(),
            body: "Theirs".into(),
            extra: Some(first.meta.extra.clone()),
            base_version: Some(base.into()),
        })
    };
    // The same request again, as after a lost answer, is a conflict too.
    for _ in 0..2 {
        let refused = save(&stale.version);
        assert!(matches!(refused, Err(StorageError::Conflict(_))));
    }
    assert_eq!(c.on_disk(&ivel), json!([sister(&dara)]));
    save(&first.version).unwrap();
    assert_eq!(c.on_disk(&ivel), json!([sister(&dara)]));
}
