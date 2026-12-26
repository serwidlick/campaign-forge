use super::*;
use crate::storage::import::{DIR, FAULT, Fault, Interrupted, staging};
use crate::storage::{Element, SaveElementInput};
use serde_json::json;

const PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89,
];

type Files = std::collections::BTreeMap<String, (Vec<u8>, Option<SystemTime>)>;

struct Table {
    temp: tempfile::TempDir,
    state: AppState,
    id: String,
}

/// A campaign and a vault side by side.
fn table(files: &[(&str, &str)]) -> Table {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let campaign = temp.path().join("campaign");
    let id = state
        .create_campaign(campaign.display().to_string(), "Saltmarsh".into(), None)
        .unwrap()
        .id;
    let table = Table { temp, state, id };
    fs::create_dir(table.vault()).unwrap();
    for (key, text) in files {
        table.put(key, text.as_bytes());
    }
    table
}

fn contents(root: &Path) -> Files {
    WalkDir::new(root)
        .into_iter()
        .map(Result::unwrap)
        .filter(|e| e.file_type().is_file())
        .map(|e| {
            let key = e.path().strip_prefix(root).unwrap();
            (
                key.to_string_lossy().replace('\\', "/"),
                (
                    fs::read(e.path()).unwrap(),
                    e.metadata().unwrap().modified().ok(),
                ),
            )
        })
        .collect()
}

/// File contents alone: undoing a write restores the bytes, not the time.
fn bytes(root: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    contents(root)
        .into_iter()
        .map(|(key, (bytes, _))| (key, bytes))
        .collect()
}

struct Open {
    vault: Vault,
    review: Review,
    view: VaultReview,
}

impl Table {
    fn vault(&self) -> PathBuf {
        self.temp.path().join("Saltmarsh vault")
    }

    fn root(&self) -> PathBuf {
        self.temp.path().join("campaign")
    }

    fn put(&self, key: &str, bytes: &[u8]) {
        let path = self.vault().join(key);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn scan(&self) -> Result<Vault, String> {
        Vault::open(&self.vault(), &self.root(), &mut |_| Ok(()))
    }

    fn open(&self) -> Open {
        let vault = self.scan().unwrap();
        let earlier = summary(&self.state, &vault).unwrap().earlier;
        let (review, view) = review(
            &self.state,
            &vault,
            earlier.first().map(|e| e.id.as_str()),
            &mut |_| Ok(()),
        )
        .unwrap();
        Open {
            vault,
            review,
            view,
        }
    }

    fn write(&self, open: &Open, choices: &Choices) -> Result<ImportReport, String> {
        import(
            &self.state,
            &self.id,
            &open.vault,
            &open.review,
            choices,
            &mut |_| Ok(()),
        )
    }

    fn import(&self) -> ImportReport {
        let open = self.open();
        self.write(&open, &open.defaults()).unwrap()
    }

    fn page(&self, name: &str) -> Element {
        let found = self.state.list_elements().unwrap();
        let mut found = found.iter().filter(|e| e.meta.name == name);
        let id = &found.next().unwrap_or_else(|| panic!("no {name}")).meta.id;
        assert!(found.next().is_none(), "two pages called {name}");
        self.state.read_element(id).unwrap()
    }

    fn edit(&self, name: &str, change: impl FnOnce(&mut SaveElementInput)) -> Element {
        let page = self.page(name);
        let mut input = SaveElementInput {
            id: page.meta.id.clone(),
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: None,
        };
        change(&mut input);
        self.state.save_element(input).unwrap()
    }

    fn count(&self) -> usize {
        self.state.list_elements().unwrap().len()
    }

    fn reopen(&self) {
        self.state
            .open_campaign(self.root().display().to_string())
            .unwrap();
    }

    fn interrupted(&self) -> Vec<Interrupted> {
        self.state.import_history().unwrap().interrupted
    }
}

impl Open {
    fn note(&self, key: &str) -> &ReviewNote {
        self.view.notes.iter().find(|n| n.key == key).unwrap()
    }

    /// What the window offers before the GM changes anything.
    fn defaults(&self) -> Choices {
        Choices {
            notes: self
                .view
                .notes
                .iter()
                .map(|n| NoteChoice {
                    key: n.key.clone(),
                    kind: n.kind.clone(),
                    action: match n.state {
                        State::New => Action::Import,
                        State::Renamed => Action::Relink,
                        State::Changed => Action::Update,
                        _ => Action::Skip,
                    },
                })
                .collect(),
            links: Vec::new(),
            first_picture_is_portrait: false,
        }
    }

    fn with(&self, key: &str, action: Action) -> Choices {
        let mut choices = self.defaults();
        choices
            .notes
            .iter_mut()
            .find(|n| n.key == key)
            .unwrap()
            .action = action;
        choices
    }
}

fn link(page: &Element) -> String {
    format!("(cf://element/{})", page.meta.id)
}

#[test]
fn a_vault_becomes_linked_private_pages_and_is_left_untouched() {
    let ivel = "---\r\naliases: [The harbourmaster]\r\ntags: npc/dock\r\nstatus: alive # for now\r\n---\r\n# Ivel\r\n\r\nRuns [[Places/The Quay|the quay]].\r\n![[ivel.png|300]] #harbour\r\n\r\n\r\n";
    let table = table(&[
        ("NPCs/Ivel.md", ivel),
        (
            "Places/The Quay.md",
            "\n\n[[The harbourmaster]], [[Дара]], [[Nobody]] and [rules](../Rules/Handbook.pdf#page=3)",
        ),
        (
            "Дара.md",
            "Owes [[Ivel#Debts]]. [Quay](Places/The%20Quay.md)",
        ),
        (".obsidian/plugin.md", "[[Ivel]]"),
        (".trash/Old.md", "gone"),
        ("Board.canvas", "{}"),
    ]);
    table.put("art/ivel.png", PNG);
    table.put("art/unused.png", PNG);
    table.put("Rules/Handbook.pdf", b"%PDF-1.7 test");
    let before = contents(&table.vault());

    let open = table.open();
    assert_eq!(open.view.notes.len(), 3);
    assert_eq!(open.note("NPCs/Ivel.md").kind, "character");
    assert_eq!(open.note("Places/The Quay.md").kind, "location");
    assert_eq!(open.note("Дара.md").kind, "note");
    assert_eq!(open.note("Дара.md").reason, None);
    assert_eq!(open.note("Places/The Quay.md").missing, ["[[Nobody]]"]);
    assert_eq!(open.note("NPCs/Ivel.md").files, ["art/ivel.png"]);
    let mut choices = open.defaults();
    choices.first_picture_is_portrait = true;
    let shown = preview(
        &table.state,
        &open.vault,
        &open.review,
        "NPCs/Ivel.md",
        &choices,
    )
    .unwrap();
    assert_eq!(shown.original, ivel);
    let report = table.write(&open, &choices).unwrap();

    assert_eq!(contents(&table.vault()), before);
    assert_eq!(report.created.len(), 4);
    let (ivel, quay, dara, book) = (
        table.page("Ivel"),
        table.page("The Quay"),
        table.page("Дара"),
        table.page("Handbook"),
    );
    assert_eq!(ivel.body, shown.converted);
    assert_eq!(
        ivel.body,
        format!(
            "# Ivel\r\n\r\nRuns [the quay]{}.\r\n![ivel.png|300](assets/images/ivel.png) #harbour\r\n\r\n\r\n",
            link(&quay)
        )
    );
    assert_eq!(
        quay.body,
        format!(
            "\n\n[The harbourmaster]{}, [Дара]{}, [[Nobody]] and [rules]{}",
            link(&ivel),
            link(&dara),
            link(&book)
        )
    );
    assert_eq!(
        dara.body,
        format!("Owes [Ivel › Debts]{}. [Quay]{}", link(&ivel), link(&quay))
    );
    assert_eq!(ivel.meta.tags, ["npc/dock", "harbour"]);
    assert_eq!(
        json!(ivel.meta.extra),
        json!({"shared": false, "role": "npc", "portrait": "assets/images/ivel.png"})
    );
    assert_eq!(json!(quay.meta.extra), json!({"shared": false}));
    assert_eq!(
        json!(book.meta.extra),
        json!({"shared": false, "file": "assets/docs/handbook.pdf", "fileName": "Handbook", "fileBytes": 13})
    );
    assert_eq!(
        table.state.read_asset("assets/images/ivel.png").unwrap(),
        PNG
    );
    assert!(!table.root().join("assets/images/unused.png").exists());

    // The record holds what the pages must not.
    let kept = table
        .state
        .imported_properties(&ivel.meta.id)
        .unwrap()
        .unwrap();
    assert_eq!(kept.key, "NPCs/Ivel.md");
    assert!(kept.properties.contains("status: alive # for now"));
    assert!(
        table
            .state
            .imported_properties(&quay.meta.id)
            .unwrap()
            .is_none()
    );
    let saved = fs::read_to_string(table.root().join(DIR).join(format!("{}.json", report.id)));
    let saved = saved.unwrap();
    assert!(saved.contains("[[Ivel#Debts]]"));
    assert!(!saved.contains(&*table.temp.path().file_name().unwrap().to_string_lossy()));
    assert!(report.skipped.iter().any(|s| s.key == "Board.canvas"));
    assert_eq!(report.unconverted.len(), 1);
    assert!(staging(&table.root()).is_empty());

    // The index matches what a fresh scan of the folder finds, and the
    // watcher has nothing to add.
    let quay_path = table.root().join(&quay.meta.path);
    assert!(
        table
            .state
            .apply_disk_changes(&[quay_path])
            .unwrap()
            .is_empty()
    );
    table.reopen();
    assert_eq!(table.count(), 4);
}

#[test]
fn nothing_a_note_says_reaches_players_through_its_page() {
    let yaml = "shared: true\naudience: [zq-player]\nauthor: zq-author\nid: zq-id\ntype: zq-type\npath: zq-path\nzq-key: zq-value\nsecret: zq-secret\nportrait: zq-portrait\nfog: {published: true}\nplayerUpdatedAt: zq-time\n";
    let table = table(&[
        ("Dara.md", &format!("---\n{yaml}---\nDara is here.")),
        (
            "Fence.md",
            "---\nbroken: [\n---\n---\nshared: true\nauthor: zq-author\n---\nText",
        ),
        ("Bomb.md", &{
            let mut bomb = String::from("---\na0: &a0 [x,x,x,x,x,x,x,x,x]\n");
            for i in 1..30 {
                let from = format!("*a{}", i - 1);
                bomb += &format!("a{i}: &a{i} [{}]\n", vec![from; 9].join(","));
            }
            bomb + "---\nBoom"
        }),
        (
            "Deep.md",
            &format!("---\ntags: {}\n---\nDeep", "[".repeat(40_000)),
        ),
        (
            "Long.md",
            &format!("---\ntags: [a]\nx: {}\n---\nLong", "y".repeat(70_000)),
        ),
    ]);
    let open = table.open();
    for key in ["Fence.md", "Bomb.md", "Deep.md", "Long.md"] {
        assert!(
            open.note(key)
                .warnings
                .iter()
                .any(|w| w.contains("could not be read")),
            "{key}"
        );
    }
    table.import();
    let viewer = share::Viewer {
        name: "zq-author",
        player_id: Some("zq-player"),
    };
    let seen = |viewer| share::shared_summaries(&table.state, viewer).unwrap();
    assert!(seen(Some(&viewer)).is_empty());
    assert!(seen(None).is_empty());
    for page in table.state.list_elements().unwrap() {
        assert_eq!(json!(page.meta.extra), json!({"shared": false}));
        assert!(page.meta.path.starts_with("elements/note/"));
        assert!(crate::storage::looks_like_uuid(&page.meta.id));
    }

    // Shared later by the GM, only the body and name go out.
    let page = table.edit("Dara", |input| {
        input
            .extra
            .as_mut()
            .unwrap()
            .insert("shared".into(), true.into());
    });
    let sent = serde_json::to_string(&seen(Some(&viewer))).unwrap()
        + &serde_json::to_string(
            &share::shared_element(&table.state, &page.meta.id, Some(&viewer)).unwrap(),
        )
        .unwrap();
    assert!(sent.contains("Dara is here."));
    assert!(!sent.contains("zq-"), "{sent}");
    let kept = table.state.imported_properties(&page.meta.id).unwrap();
    assert_eq!(kept.unwrap().properties, yaml);
}

#[test]
fn a_vault_cannot_reach_outside_itself() {
    let table = table(&[
        (
            "Notes/A.md",
            "[[../../secret]] ![x](../../secret.png) ![[/../secret.png]] [y](..%2F..%2Fsecret.md) ![z](file:///secret.png) ![[C:\\secret.png]] [[fake.png]] [[Linked/secret]]",
        ),
        ("fake.png", "<script>"),
        ("con.md", "device"),
        ("....md", "dots"),
    ]);
    let outside = table.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("secret.md"), "TOP SECRET").unwrap();
    fs::write(table.temp.path().join("secret.md"), "TOP SECRET").unwrap();
    fs::write(table.temp.path().join("secret.png"), PNG).unwrap();
    let linked = table.vault().join("Linked");
    #[cfg(windows)]
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .args([&linked, &outside])
        .output()
        .is_ok_and(|o| o.status.success());
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&outside, &linked).is_ok()
        && std::os::unix::fs::symlink(outside.join("secret.md"), table.vault().join("Direct.md"))
            .is_ok();
    assert!(made);
    table.put("Binary.md", &[0xff, 0xfe, 0x00]);
    table.put("Huge.md", &vec![b'x'; MAX_NOTE_BYTES as usize + 1]);

    let report = table.import();
    let page = table.page("A");
    let original = fs::read_to_string(table.vault().join("Notes/A.md")).unwrap();
    assert_eq!(page.body, original);
    for key in ["Linked", "Binary.md", "Huge.md", "fake.png"] {
        assert!(report.skipped.iter().any(|s| s.key == key), "{key}");
    }
    assert_eq!(table.page("con").meta.path, "elements/note/con-page.md");
    for (key, (bytes, _)) in contents(&table.root()) {
        assert!(
            !String::from_utf8_lossy(&bytes).contains("TOP SECRET"),
            "{key}"
        );
    }
    assert!(!table.root().join("assets").exists());

    let overlaps = |folder: &Path| Vault::open(folder, &table.root(), &mut |_| Ok(())).is_err();
    assert!(overlaps(table.temp.path()));
    assert!(overlaps(&table.root()));
    assert!(overlaps(&table.root().join("elements")));
}

#[test]
fn links_match_by_path_then_name_then_alias_and_ask_when_unsure() {
    let table = table(&[
        ("Inn.md", "root"),
        ("North/Inn.md", "north [[Inn]] [[./Inn]]"),
        ("South/Bar.md", "[[Bar]] [[the twin]] [[Cellar]]"),
        ("South/Deep/Cellar.md", ""),
        ("North/Cellar.md", ""),
        ("West/Bar.md", "---\nalias: the twin\n---"),
        ("East/ivel.md", "---\naliases: the twin\n---"),
        (
            "Far/World/East/Note.md",
            "[[Deep/Cellar]] [[IVEL]] [[Cafe\u{301}]]",
        ),
        ("Caf\u{e9}.md", ""),
    ]);
    let open = table.open();
    let targets = |key: &str| {
        open.note(key)
            .ambiguous
            .iter()
            .map(|a| a.target.clone())
            .collect::<Vec<_>>()
    };
    assert!(targets("North/Inn.md").is_empty());
    assert_eq!(targets("South/Bar.md"), ["the twin", "Cellar"]);
    assert_eq!(
        open.note("South/Bar.md").ambiguous[1].nearest.as_deref(),
        Some("South/Deep/Cellar.md")
    );
    assert!(targets("Far/World/East/Note.md").is_empty());
    assert!(open.note("Far/World/East/Note.md").missing.is_empty());

    let mut choices = open.defaults();
    let error = table.write(&open, &choices).unwrap_err();
    assert!(
        error.contains("South/Bar.md still needs a choice"),
        "{error}"
    );
    assert_eq!(table.count(), 0);
    let choose = |target: &str, key: Option<&str>| LinkChoice {
        note: "South/Bar.md".into(),
        target: target.into(),
        key: key.map(str::to_owned),
    };
    choices.links = vec![
        choose("the twin", None),
        choose("Cellar", Some("North/Cellar.md")),
    ];
    table.write(&open, &choices).unwrap();
    let pages = table.state.list_elements().unwrap();
    let at = |path: &str| {
        let id = &pages.iter().find(|p| p.meta.path == path).unwrap().meta.id;
        table.state.read_element(id).unwrap()
    };
    // Names are numbered in vault order: the root first, then by folder.
    let (root, north) = (at("elements/note/inn.md"), at("elements/note/inn-2.md"));
    assert_eq!(root.body, "root");
    assert_eq!(
        north.body,
        format!("north [Inn]{} [Inn]{}", link(&root), link(&north))
    );
    let bar = pages
        .iter()
        .map(|p| table.state.read_element(&p.meta.id).unwrap())
        .find(|p| p.body.contains("Cellar]("))
        .unwrap();
    assert!(bar.body.contains("[[the twin]]"));

    // The recorded choice stands when the vault is imported again.
    let again = table.open();
    assert_eq!(again.note("South/Bar.md").state, State::Unchanged);
    assert_eq!(
        again.note("South/Bar.md").ambiguous[1].chosen.as_deref(),
        Some("North/Cellar.md")
    );
}

#[test]
fn choices_outside_the_review_are_refused() {
    let table = table(&[("A.md", "a [[B]]"), ("B.md", "b")]);
    table.state.create_element("note", "a", None).unwrap();
    let open = table.open();
    let error = table.write(&open, &open.defaults()).unwrap_err();
    assert!(error.contains("already has a page called A"), "{error}");
    let mut bad = open.with("A.md", Action::Update);
    assert!(table.write(&open, &bad).is_err());
    bad = open.with("A.md", Action::Skip);
    bad.notes[0].kind = "map".into();
    assert!(table.write(&open, &bad).is_err());
    bad = open.with("A.md", Action::Skip);
    bad.notes[0].key = "../A.md".into();
    assert!(table.write(&open, &bad).is_err());
    assert_eq!(table.count(), 1);
    table
        .write(&open, &open.with("A.md", Action::Separate))
        .unwrap();
    assert_eq!(table.count(), 3);
}

#[test]
fn a_failure_or_crash_at_any_move_leaves_all_or_nothing() {
    for (fault, crash) in [(Fault::Error, false), (Fault::Crash, true)] {
        for at in 0.. {
            let table = table(&[
                ("Old.md", "one"),
                ("Same.md", "same"),
                ("Shop.md", "![[a.png]]"),
            ]);
            table.put("a.png", PNG);
            table.import();
            table.put("Old.md", b"two [[New]] ![[b.png]] [[c.pdf]]");
            table.put("New.md", b"new");
            table.put("b.png", PNG);
            table.put("c.pdf", b"%PDF-1");
            let before = bytes(&table.root());
            let open = table.open();
            FAULT.set(Some((at, fault)));
            let result = table.write(&open, &open.defaults());
            FAULT.set(None);
            if result.is_ok() {
                // b.png, c.pdf, its Document, New, Old and the record.
                assert_eq!(at, if crash { 7 } else { 6 });
                break;
            }
            if crash {
                table.reopen();
                assert_eq!(table.page("Old").body, {
                    let (new, book) = (table.page("New"), table.page("c"));
                    format!(
                        "two [New]{} ![b.png](assets/images/b.png) [c.pdf]{}",
                        link(&new),
                        link(&book)
                    )
                });
                assert_eq!(table.count(), 5);
                assert_eq!(table.open().note("New.md").state, State::Unchanged);
            } else {
                assert!(bytes(&table.root()) == before, "move {at}");
                assert_eq!(table.page("Old").body, "one");
                assert_eq!(table.count(), 3);
            }
            assert!(staging(&table.root()).is_empty());
            assert!(table.interrupted().is_empty());
        }
    }
}

#[test]
fn an_interrupted_update_finishes_in_a_page_with_its_own_file_name() {
    for name in [
        "The Old Mill (ruined).md",
        "Größe & Maß.md",
        "v1.2 notes.md",
    ] {
        for at in 0..3 {
            let table = table(&[("Mill.md", "one"), ("Other.md", "same")]);
            table.import();
            let dir = table.root().join("elements/note");
            fs::rename(dir.join("mill.md"), dir.join(name)).unwrap();
            table.reopen();
            table.put("Mill.md", b"two");
            let open = table.open();
            FAULT.set(Some((at, Fault::Crash)));
            table.write(&open, &open.defaults()).unwrap_err();
            FAULT.set(None);
            table.reopen();
            assert_eq!(table.page("Mill").body, "two", "{name}, move {at}");
            assert!(table.page("Mill").meta.path.ends_with(name));
            assert_eq!(table.count(), 2);
            assert!(table.interrupted().is_empty());
            assert!(staging(&table.root()).is_empty());
        }
    }
}

#[test]
fn recovery_never_touches_files_that_changed_or_paths_it_does_not_own() {
    let table = table(&[("A.md", "a"), ("B.md", "b")]);
    let open = table.open();
    FAULT.set(Some((1, Fault::Crash)));
    table.write(&open, &open.defaults()).unwrap_err();
    FAULT.set(None);
    let first = table.root().join("elements/note/a.md");
    fs::write(&first, "edited elsewhere").unwrap();
    let before = contents(&table.root());
    table.reopen();
    assert_eq!(contents(&table.root()), before);
    let left = table.interrupted();
    assert_eq!(left.len(), 1);
    assert!(left[0].files.contains(&"elements/note/a.md".to_owned()));

    // A hand-made list cannot send a file elsewhere.
    let dir = staging(&table.root()).remove(0);
    for to in [
        "../escape.md",
        "campaign.json",
        "elements/note/../../x.md",
        "assets/screen/x.png",
        "C:/x.md",
        "elements/note/x.exe",
    ] {
        fs::write(dir.join("0.new"), "x").unwrap();
        let list = json!({"version":1,"moves":[{"from":"0.new","to":to,"sha256":sha256(b"x")}]});
        fs::write(dir.join("commit.json"), list.to_string()).unwrap();
        table.reopen();
        assert_eq!(table.interrupted()[0].files, ["commit.json"], "{to}");
    }
    // Nor does saying it replaces something open more than a page's own name.
    for to in [
        "../escape.md",
        "campaign.json",
        "elements/../campaign.md",
        "elements/.. /x.md",
        "elements/note/..\\..\\x.md",
        "elements/note/deep/x.md",
        "elements/note/x.exe",
        "scenes/../x.md",
        "stash/party.md",
    ] {
        let list = json!({"version":1,"moves":[{
            "from":"0.new","to":to,"sha256":sha256(b"x"),
            "previous":{"file":"0.old","sha256":sha256(b"y")},
        }]});
        fs::write(dir.join("commit.json"), list.to_string()).unwrap();
        table.reopen();
        assert_eq!(table.interrupted()[0].files, ["commit.json"], "{to}");
    }
    assert!(!table.temp.path().join("escape.md").exists());

    // Staging without a list is only leftovers.
    fs::remove_file(dir.join("commit.json")).unwrap();
    table.reopen();
    assert!(!dir.exists());
}

#[test]
fn stopping_or_changing_anything_before_the_commit_writes_nothing() {
    let fresh = || {
        let table = table(&[("A.md", "a ![[a.png]]"), ("B.md", "b [[A]]")]);
        table.put("a.png", PNG);
        table
    };
    // Cancel at each step of the scan and of the import.
    for stop in 0.. {
        let table = fresh();
        let before = contents(&table.root());
        let vault = contents(&table.vault());
        let left = std::cell::Cell::new(stop);
        let mut report = |_| {
            if left.get() == 0 {
                return Err("Import cancelled.".to_owned());
            }
            left.set(left.get() - 1);
            Ok(())
        };
        let done = Vault::open(&table.vault(), &table.root(), &mut report).and_then(|vault| {
            let (review, view) = review(&table.state, &vault, None, &mut report)?;
            let open = Open {
                vault,
                review,
                view,
            };
            import(
                &table.state,
                &table.id,
                &open.vault,
                &open.review,
                &open.defaults(),
                &mut report,
            )
        });
        assert_eq!(contents(&table.vault()), vault);
        if done.is_ok() {
            assert_eq!(stop, 6);
            break;
        }
        assert_eq!(contents(&table.root()), before, "step {stop}");
    }

    let table = fresh();
    let before = contents(&table.root());
    let open = table.open();
    table.put("A.md", b"edited after review");
    let error = table.write(&open, &open.defaults()).unwrap_err();
    assert!(error.starts_with("A.md changed"), "{error}");
    let open = table.open();
    table.put("B.md", b"b ![[a.png]]");
    let open = Open {
        view: table.open().view,
        ..open
    };
    assert!(table.write(&open, &open.defaults()).is_err());
    let open = table.open();
    table.put("a.png", b"now something else");
    assert!(
        table
            .write(&open, &open.defaults())
            .unwrap_err()
            .starts_with("a.png changed")
    );
    assert_eq!(contents(&table.root()), before);

    // Another campaign opened meanwhile, even one using the same folder.
    let table = fresh();
    let open = table.open();
    let other = table.temp.path().join("other");
    table
        .state
        .create_campaign(other.display().to_string(), "Other".into(), None)
        .unwrap();
    let files = (contents(&table.root()), contents(&other));
    assert!(table.write(&open, &open.defaults()).is_err());
    assert_eq!((contents(&table.root()), contents(&other)), files);

    // A target taken, or a page edited, between staging and the commit.
    let table = fresh();
    table.import();
    table.put("A.md", b"a2");
    table.put("C.md", b"c");
    for take in [true, false] {
        let open = table.open();
        let mut before = None;
        let mut meddle = |p: Progress| {
            if p.phase == Phase::Saving {
                if take {
                    let path = table.root().join("elements/note/c.md");
                    fs::write(path, "someone else's file").unwrap();
                } else {
                    table.edit("A", |input| input.body = "typed here".into());
                }
                before = Some(contents(&table.root().join("elements")));
            }
            Ok(())
        };
        let result = import(
            &table.state,
            &table.id,
            &open.vault,
            &open.review,
            &open.defaults(),
            &mut meddle,
        );
        assert_eq!(result.unwrap_err(), CHANGED);
        assert_eq!(Some(contents(&table.root().join("elements"))), before);
        assert!(staging(&table.root()).is_empty());
    }
}

#[test]
fn importing_again_follows_the_comparison_table() {
    let table = table(&[
        ("Same.md", "same [[Changed]]"),
        ("Changed.md", "---\ntags: [old, kept]\nmood: calm\n---\none"),
        ("Edited.md", "one"),
        ("Tagged.md", "---\ntags: a\n---\none"),
        ("Deleted.md", "one"),
        ("Gone.md", "one [[Same]]"),
        ("Mood.md", "---\nmood: calm\n---\none"),
        ("Public.md", "one"),
    ]);
    table.import();
    let id = |name: &str| table.page(name).meta.id;
    let changed = id("Changed");
    let edited = id("Edited");
    table.edit("Changed", |input| {
        input.name = "Renamed here".into();
        input.tags = vec!["old".into(), "kept".into(), "mine".into()];
    });
    table.edit("Edited", |input| input.body = "my words".into());
    table.edit("Tagged", |input| input.body = "my words".into());
    table.state.delete_element(&id("Deleted")).unwrap();
    table.edit("Public", |input| {
        input
            .extra
            .as_mut()
            .unwrap()
            .insert("shared".into(), true.into());
    });
    table.put(
        "Changed.md",
        b"---\ntags: [new, Kept]\nmood: grim\n---\ntwo [[New]]",
    );
    table.put("Edited.md", b"two");
    table.put("Tagged.md", b"---\ntags: b\n---\none");
    table.put("Deleted.md", b"two");
    table.put("Mood.md", b"---\nmood: grim\n---\none");
    table.put("Public.md", b"the traitor is Dara");
    table.put("New.md", b"hello [[Deleted]] [[Gone]]");
    fs::remove_file(table.vault().join("Gone.md")).unwrap();

    let open = table.open();
    for (key, state, changes) in [
        ("Same.md", State::Unchanged, false),
        ("Changed.md", State::Changed, true),
        ("Edited.md", State::Edited, true),
        ("Tagged.md", State::Changed, true),
        ("Deleted.md", State::Deleted, false),
        ("Mood.md", State::Changed, false),
        ("Public.md", State::Changed, true),
        ("New.md", State::New, false),
    ] {
        let note = open.note(key);
        assert_eq!((note.state, note.page_changes), (state, changes), "{key}");
        assert_eq!(note.shared, key == "Public.md", "{key}");
    }
    assert_eq!(open.view.missing, ["Gone.md"]);
    let same = table.page("Same");
    let mood = table.page("Mood");
    let report = table
        .write(&open, &open.with("Public.md", Action::Skip))
        .unwrap();

    let page = table.state.read_element(&changed).unwrap();
    assert_eq!(page.meta.name, "Renamed here");
    assert_eq!(page.meta.tags, ["kept", "mine", "new"]);
    assert_eq!(page.body, format!("two [New]{}", link(&table.page("New"))));
    assert_eq!(table.page("Edited").body.trim(), "my words");
    assert_eq!(table.page("Tagged").body.trim(), "my words");
    assert_eq!(table.page("Tagged").meta.tags, ["b"]);
    assert_eq!(table.page("Public").body.trim(), "one");
    assert_eq!(table.page("Same").version, same.version);
    assert_eq!(table.page("Mood").version, mood.version);
    assert!(table.page("Gone").body.contains("[Same]"));
    let kept = table.state.imported_properties(&mood.meta.id).unwrap();
    assert_eq!(kept.unwrap().properties, "mood: grim\n");
    // A page deleted here is not linked to or made again.
    assert_eq!(table.page("New").body, "hello [[Deleted]] [[Gone]]");
    assert_eq!(report.missing, ["Gone.md"]);
    assert_eq!(report.updated.len(), 2);
    assert_eq!(table.state.import_history().unwrap().imports.len(), 1);

    // The skipped ones are offered again. Replace and Separate page work.
    let open = table.open();
    assert_eq!(open.note("Changed.md").state, State::Unchanged);
    assert_eq!(open.note("Public.md").state, State::Changed);
    assert_eq!(open.note("Edited.md").state, State::Edited);
    let mut choices = open.with("Edited.md", Action::Replace);
    for note in &mut choices.notes {
        if note.key == "Deleted.md" {
            note.action = Action::Separate;
        }
    }
    table.write(&open, &choices).unwrap();
    assert_eq!(table.state.read_element(&edited).unwrap().body, "two");
    assert_eq!(table.page("Deleted").body, "two");

    // A separate copy is the one that follows the vault from then on.
    table.edit("Edited", |input| input.body = "my words again".into());
    table.put("Edited.md", b"three");
    let open = table.open();
    table
        .write(&open, &open.with("Edited.md", Action::Separate))
        .unwrap();
    let open = table.open();
    assert_eq!(open.note("Edited.md").state, State::Unchanged);
    assert_ne!(
        open.note("Edited.md").page_id.as_deref(),
        Some(edited.as_str())
    );
    assert_eq!(
        table.state.read_element(&edited).unwrap().body.trim(),
        "my words again"
    );
}

#[test]
fn a_renamed_note_keeps_its_page_and_the_links_to_it() {
    let table = table(&[
        ("People/Ivel.md", "about her"),
        ("Quay.md", "[[Ivel]]"),
        ("Empty 1.md", ""),
        ("Empty 2.md", ""),
    ]);
    table.import();
    let page = table.page("Ivel");
    fs::remove_file(table.vault().join("People/Ivel.md")).unwrap();
    table.put("NPCs/Ivel Saltmarsh.md", b"about her");
    table.put("Quay.md", b"[[Ivel Saltmarsh]] rules");
    fs::rename(
        table.vault().join("Empty 1.md"),
        table.vault().join("Empty 3.md"),
    )
    .unwrap();
    fs::rename(
        table.vault().join("Empty 2.md"),
        table.vault().join("Empty 4.md"),
    )
    .unwrap();

    let open = table.open();
    let note = open.note("NPCs/Ivel Saltmarsh.md");
    assert_eq!(note.state, State::Renamed);
    assert_eq!(note.renamed_from.as_deref(), Some("People/Ivel.md"));
    // Identical notes cannot be told apart, so none is guessed at.
    assert_eq!(open.note("Empty 3.md").state, State::New);
    assert_eq!(open.view.missing, ["Empty 1.md", "Empty 2.md"]);
    table.write(&open, &open.defaults()).unwrap();
    assert_eq!(table.page("Ivel").version, page.version);
    assert_eq!(
        table.page("Quay").body,
        format!("[Ivel Saltmarsh]{} rules", link(&page))
    );
    let open = table.open();
    assert_eq!(open.note("NPCs/Ivel Saltmarsh.md").state, State::Unchanged);
    assert_eq!(open.note("Quay.md").state, State::Unchanged);

    // The GM can say it is a different note instead.
    fs::rename(
        table.vault().join("NPCs/Ivel Saltmarsh.md"),
        table.vault().join("Twin.md"),
    )
    .unwrap();
    let open = table.open();
    table
        .write(&open, &open.with("Twin.md", Action::Import))
        .unwrap();
    assert_ne!(table.page("Twin").meta.id, page.meta.id);
}

#[test]
fn pictures_and_pdfs_are_copied_once_and_again_only_when_changed() {
    let table = table(&[("A.md", "![[a.png]] [[b.pdf]]"), ("B.md", "![[a.png]]")]);
    table.put("a.png", PNG);
    table.put("b.pdf", b"%PDF-1");
    table.import();
    table.put("B.md", b"more ![[a.png]]");
    assert!(table.open().note("B.md").files.is_empty());
    table.import();
    let images = || {
        fs::read_dir(table.root().join("assets/images"))
            .unwrap()
            .count()
    };
    assert_eq!(images(), 1);
    assert_eq!(table.page("B").body, "more ![a.png](assets/images/a.png)");

    let mut other = PNG.to_vec();
    other.push(0);
    table.put("a.png", &other);
    table.put("b.pdf", b"%PDF-2");
    let open = table.open();
    assert_eq!(open.note("A.md").state, State::Changed);
    assert_eq!(open.note("A.md").files, ["a.png"]);
    let report = table.write(&open, &open.defaults()).unwrap();
    assert_eq!(images(), 2);
    assert!(
        table
            .page("A")
            .body
            .starts_with("![a.png](assets/images/a-2.png)")
    );
    assert!(report.skipped.iter().any(|s| s.key == "b.pdf"));
    assert_eq!(table.count(), 3);
    assert_eq!(table.open().note("A.md").state, State::Unchanged);
}

#[test]
fn backups_keep_import_records_and_leave_out_staging() {
    let table = table(&[("A.md", "a"), ("B.md", "b")]);
    let report = table.import();
    let stage = format!("{DIR}/.staging-{}", new_id());
    fs::create_dir_all(table.root().join(&stage)).unwrap();
    fs::write(table.root().join(&stage).join("0.new"), "partial").unwrap();
    let campaign = table.state.current_campaign().unwrap();
    let path = table.temp.path().join("backup.zip");
    table.state.backup_campaign(&campaign, &path).unwrap();
    let zip = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    let names: Vec<_> = zip
        .file_names()
        .map(|n| n.unwrap().replace('\\', "/"))
        .collect();
    assert!(names.contains(&format!("{DIR}/{}.json", report.id)));
    assert!(!names.iter().any(|n| n.contains(".staging-")));
}

/// Run by hand: `cargo test --lib --release five_thousand -- --ignored`.
#[test]
#[ignore = "slow: writes 5,000 notes"]
fn five_thousand_notes() {
    let table = table(&[]);
    for i in 0..5000 {
        let text = format!(
            "---\ntags: [t{i}]\n---\n# Note {i}\n[[Note {}]] {}",
            (i * 7) % 5000,
            "words ".repeat(300)
        );
        table.put(&format!("Folder {}/Note {i}.md", i % 50), text.as_bytes());
    }
    let clock = std::time::Instant::now();
    let open = table.open();
    println!("scan and review: {:?}", clock.elapsed());
    table.write(&open, &open.defaults()).unwrap();
    println!("import: {:?}", clock.elapsed());
    assert_eq!(table.open().view.notes.len(), 5000);
    println!("scan and compare again: {:?}", clock.elapsed());
    assert_eq!(table.count(), 5000);
}
