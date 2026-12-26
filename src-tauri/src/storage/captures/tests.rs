use super::*;
use crate::storage::{CampaignMeta, Element, Extra, SaveElementInput};
use serde_json::json;

struct Game {
    state: AppState,
    folder: tempfile::TempDir,
    id: String,
}

fn game() -> Game {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = folder.path().to_str().unwrap().to_owned();
    let CampaignMeta { id, .. } = state.create_campaign(root, "Test".into(), None).unwrap();
    Game { state, folder, id }
}

fn line(id: &str, clock: &str, text: &str) -> NewCapture {
    NewCapture {
        id: id.into(),
        time: format!("2026-12-24T{clock}+01:00"),
        text: text.into(),
    }
}

impl Game {
    fn day(&self) -> PathBuf {
        self.folder.path().join("captures/2026-12-24.md")
    }
    fn write(&self, name: &str, text: &str) {
        let dir = self.folder.path().join(CAPTURES_DIR);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), text).unwrap();
    }
    fn add(&self, id: &str, clock: &str, text: &str) -> Capture {
        self.state
            .append_capture(&self.id, &line(id, clock, text))
            .unwrap()
    }
    fn lines(&self) -> Vec<Capture> {
        self.state.list_captures(&self.id).unwrap().lines
    }
    fn refs(&self, ids: &[&str]) -> Vec<CaptureRef> {
        let lines = self.lines();
        ids.iter()
            .map(|id| {
                let l = lines.iter().find(|l| l.id == *id).unwrap();
                CaptureRef {
                    date: l.date.clone(),
                    id: l.id.clone(),
                    text: l.text.clone(),
                }
            })
            .collect()
    }
    fn settle(&self, ids: &[&str], outcome: Settle) -> Result<CaptureList, StorageError> {
        self.state
            .settle_capture(&self.id, &self.refs(ids), outcome)
    }
    fn page(&self, kind: &str, extra: serde_json::Value, body: &str) -> Element {
        let extra: Extra = serde_json::from_value(extra).unwrap();
        let page = self
            .state
            .create_element(kind, "Harbour [old]", Some(extra))
            .unwrap();
        self.save(&page, body)
    }
    fn save(&self, page: &Element, body: &str) -> Element {
        self.state
            .save_element(SaveElementInput {
                id: page.meta.id.clone(),
                name: page.meta.name.clone(),
                tags: Vec::new(),
                body: body.into(),
                extra: None,
                base_version: Some(page.version.clone()),
            })
            .unwrap()
    }
    fn prepare(&self, page: &Element, ids: &[&str]) -> Result<PreparedSort, StorageError> {
        self.state
            .prepare_capture_sort(&self.id, &page.meta.id, &self.refs(ids), None)
    }
}

fn texts(lines: &[Capture]) -> Vec<&str> {
    lines.iter().map(|l| l.text.as_str()).collect()
}

#[test]
fn a_line_is_written_as_documented_and_read_back() {
    let game = game();
    assert!(game.lines().is_empty());
    assert!(!game.folder.path().join(CAPTURES_DIR).exists());
    let saved = game.add("3f2a91bc", "20:14:32", "  Ivel's sister\r\nis Maren\tnow ");
    assert_eq!(saved.text, "Ivel's sister is Maren now");
    let text = fs::read_to_string(game.day()).unwrap();
    assert!(text.starts_with("---\nid: "));
    assert!(text.ends_with(
        "\ntype: captures\ndate: 2026-12-24\n---\n\n- [ ] 20:14:32+01:00 Ivel's sister is Maren now ^3f2a91bc\n"
    ));
    assert_eq!(game.lines(), [saved]);
    let left: Vec<_> = fs::read_dir(game.day().parent().unwrap())
        .unwrap()
        .collect();
    assert_eq!(left.len(), 1, "no temporary file is left behind");
}

#[test]
fn the_same_line_sent_again_is_one_line_whatever_happened_since() {
    let game = game();
    let input = line("3f2a91bc", "20:14:32", "one");
    let first = game.state.append_capture(&game.id, &input).unwrap();
    let before = fs::read_to_string(game.day()).unwrap();
    assert_eq!(game.state.append_capture(&game.id, &input).unwrap(), first);
    assert_eq!(fs::read_to_string(game.day()).unwrap(), before);

    // Edited and settled before the retry arrives.
    let refs = game.refs(&["3f2a91bc"]);
    game.state.edit_capture(&game.id, &refs[0], "two").unwrap();
    game.settle(&["3f2a91bc"], Settle::Discarded).unwrap();
    let again = game.state.append_capture(&game.id, &input).unwrap();
    assert!(again.settled && again.text == "two");

    // Or moved to a conflict copy by a sync client.
    fs::rename(game.day(), game.day().with_file_name("2026-12-24 (1).md")).unwrap();
    game.state.append_capture(&game.id, &input).unwrap();
    assert!(!game.day().exists());
    assert_eq!(game.lines().len(), 1);

    // Another line that drew the same ID is refused, never swallowed.
    let other = line("3f2a91bc", "21:00:00", "something else");
    let refused = game.state.append_capture(&game.id, &other).unwrap_err();
    assert!(refused.to_string().contains(ID_TAKEN));
}

#[test]
fn two_gms_writing_at_once_both_keep_every_line() {
    let game = game();
    std::thread::scope(|scope| {
        for gm in 0..4 {
            let game = &game;
            scope.spawn(move || {
                for n in 0..15 {
                    game.add(&format!("{gm}{n:07x}"), "20:00:00", &format!("{gm}-{n}"));
                }
            });
        }
    });
    let lines = game.lines();
    assert_eq!(lines.len(), 60);
    assert!(lines.iter().all(|l| l.copies == 1));
}

#[test]
fn everything_else_in_the_file_is_kept_byte_for_byte() {
    let game = game();
    let hand = "---\r\nid: x\r\nmood: [grim]\r\n# comment\r\ndate: 2026-12-24\r\n---\r\n\
        A note by hand\r\n\r\n- [ ] 20:00:00+01:00 text ending in ^abcd1234 ^00000001\r\n\
        - [ ] not a capture\r\n- [ ] 25:00:00+01:00 bad time ^00000002\r\n\
        - [x] 20:01:00Z 🜁 naïve\u{a0}é ^00000003\r\n    * mine\r\n\
        - [ ] 20:02:00+01:00 upper ^ABCDEF01";
    game.write("2026-12-24.md", hand);
    let list = game.state.list_captures(&game.id).unwrap();
    assert_eq!(
        texts(&list.lines),
        ["text ending in ^abcd1234", "🜁 naïve\u{a0}é"],
        "20:01 in UTC is an hour after 20:00 in +01:00"
    );
    assert_eq!(list.unrecognised, 5);
    // A last line with no line ending is not run into the next one.
    game.add("00000004", "20:05:00", "new");
    let added = "\r\n- [ ] 20:05:00+01:00 new ^00000004\r\n";
    assert_eq!(
        fs::read_to_string(game.day()).unwrap(),
        format!("{hand}{added}")
    );
    game.settle(&["00000001"], Settle::Discarded).unwrap();
    let settled = hand.replace(
        "- [ ] 20:00:00+01:00 text ending in ^abcd1234 ^00000001\r\n",
        "- [x] 20:00:00+01:00 text ending in ^abcd1234 ^00000001\r\n  - Discarded\r\n",
    );
    assert_eq!(
        fs::read_to_string(game.day()).unwrap(),
        format!("{settled}{added}")
    );
    game.settle(&["00000001"], Settle::Waiting).unwrap();
    assert_eq!(
        fs::read_to_string(game.day()).unwrap(),
        format!("{hand}{added}")
    );
}

#[test]
fn a_file_without_frontmatter_or_text_still_takes_lines() {
    let game = game();
    game.write("2026-12-24.md", "my own heading\n");
    game.add("00000001", "20:00:00", "a");
    assert_eq!(
        fs::read_to_string(game.day()).unwrap(),
        "my own heading\n\n- [ ] 20:00:00+01:00 a ^00000001\n"
    );
    assert_eq!(game.lines()[0].date, "2026-12-24");
    // A placeholder a sync client has not filled in.
    game.write("2026-12-24.md", "");
    game.add("00000002", "20:00:00", "b");
    assert!(fs::read_to_string(game.day()).unwrap().starts_with("---\n"));
}

#[test]
fn a_file_changed_underneath_a_write_is_not_overwritten() {
    let game = game();
    game.add("00000001", "20:00:00", "a");
    let before = fs::read_to_string(game.day()).unwrap();
    let outside = format!("{before}- [ ] 20:01:00+01:00 from the laptop ^00000002\n");
    fs::write(game.day(), &outside).unwrap();
    assert!(!replace(&game.day(), Some(&before), "lost").unwrap());
    assert!(!replace(&game.day(), None, "lost").unwrap());
    assert_eq!(fs::read_to_string(game.day()).unwrap(), outside);
    game.add("00000003", "20:02:00", "c");
    assert_eq!(texts(&game.lines()), ["a", "from the laptop", "c"]);
}

#[test]
fn a_failed_write_says_so_and_changes_nothing() {
    let game = game();
    // The folder cannot be made.
    fs::write(game.folder.path().join(CAPTURES_DIR), "in the way").unwrap();
    let failed = game
        .state
        .append_capture(&game.id, &line("00000001", "20:00:00", "hush"));
    assert!(!failed.unwrap_err().to_string().contains("hush"));
    fs::remove_file(game.folder.path().join(CAPTURES_DIR)).unwrap();
    // The day's file is not text: refused rather than replaced.
    game.write("2026-12-25.md", "");
    fs::write(game.day(), [0xff, 0xfe, 0x00]).unwrap();
    assert!(
        game.state
            .append_capture(&game.id, &line("00000001", "20:00:00", "hush"))
            .is_err()
    );
    assert_eq!(fs::read(game.day()).unwrap(), [0xff, 0xfe, 0x00]);
    let list = game.state.list_captures(&game.id).unwrap();
    assert_eq!(list.unreadable, ["2026-12-24.md"]);
}

#[test]
fn bad_input_and_another_campaign_are_refused() {
    let game = game();
    for (id, time, text) in [
        ("../../ab", "2026-12-24T20:00:00Z", "x"),
        ("ABCDEF01", "2026-12-24T20:00:00Z", "x"),
        ("00000001", "yesterday", "x"),
        ("00000001", "2026-12-24T20:00:00Z", " \n "),
        ("00000001", "2026-12-24T20:00:00Z", &"é".repeat(2001)),
    ] {
        let input = NewCapture {
            id: id.into(),
            time: time.into(),
            text: text.into(),
        };
        assert!(game.state.append_capture(&game.id, &input).is_err());
    }
    let good = line("00000001", "20:00:00", &"é".repeat(2000));
    let other = game.state.append_capture("another", &good).unwrap_err();
    assert!(other.to_string().contains(OTHER_CAMPAIGN));
    assert!(game.state.list_captures("another").is_err());
    assert!(!game.folder.path().join(CAPTURES_DIR).exists());
    game.state.append_capture(&game.id, &good).unwrap();
}

#[test]
fn a_conflict_copy_shows_once_and_is_settled_with_the_original() {
    let game = game();
    game.add("00000001", "20:00:00", "a");
    let text = fs::read_to_string(game.day()).unwrap();
    game.write(
        "2026-12-24-LAPTOP.md",
        &text.replace(" a ^", " a, edited ^"),
    );
    game.write("other.md", "- [ ] 09:00:00Z stray ^00000001\n");
    let lines = game.lines();
    assert_eq!(lines.len(), 2);
    assert_eq!((lines[0].copies, lines[0].text.as_str()), (2, "a"));
    assert_eq!(lines[0].other_texts, ["a, edited"]);
    assert_eq!(lines[1].date, "other");
    game.settle(&["00000001"], Settle::Discarded).unwrap();
    let lines = game.lines();
    assert!(lines[0].settled && !lines[1].settled);
    // Settled in one copy only: still offered, with what the other says.
    game.write("2026-12-24-LAPTOP.md", &text);
    let lines = game.lines();
    assert!(!lines[0].settled);
    assert_eq!(lines[0].outcome, Some(Outcome::Discarded));
}

#[test]
fn a_line_that_changed_elsewhere_is_not_settled_or_edited() {
    let game = game();
    game.add("00000001", "20:00:00", "a");
    let stale = game.refs(&["00000001"]);
    game.state.edit_capture(&game.id, &stale[0], "b").unwrap();
    // The reply was lost: the same edit again is not an error.
    game.state.edit_capture(&game.id, &stale[0], "b").unwrap();
    assert!(game.state.edit_capture(&game.id, &stale[0], "c").is_err());
    let discard = game
        .state
        .settle_capture(&game.id, &stale, Settle::Discarded);
    assert!(discard.is_err());
    assert_eq!(texts(&game.lines()), ["b"]);

    let one = game.page("location", json!({}), "");
    let two = game.page("location", json!({}), "");
    let to = |page: &Element| Settle::Sorted {
        id: page.meta.id.clone(),
    };
    game.settle(&["00000001"], to(&one)).unwrap();
    game.settle(&["00000001"], to(&one)).unwrap();
    // A second GM sorted it somewhere else meanwhile.
    assert!(game.settle(&["00000001"], to(&two)).is_err());
    let found = &game.lines()[0];
    assert_eq!(
        found.outcome,
        Some(Outcome::Sorted {
            id: one.meta.id.clone(),
            name: "Harbour [old]".into()
        })
    );
    let text = fs::read_to_string(game.day()).unwrap();
    assert!(text.contains(&format!(
        "\n  - Sorted to [Harbour \\[old\\]](cf://element/{})\n",
        one.meta.id
    )));
}

#[test]
fn the_watcher_tells_outside_edits_from_our_own_and_players_hear_of_neither() {
    let game = game();
    let version = game.state.version();
    let mut heard = game.state.capture_changes();
    heard.borrow_and_update();
    game.add("00000001", "20:00:00", "a");
    assert!(heard.has_changed().unwrap());
    heard.borrow_and_update();
    let temp = game.day().with_file_name(".capture-x.tmp");
    let own = game.state.apply_disk_changes(&[game.day(), temp]).unwrap();
    assert!(own.is_empty() && !heard.has_changed().unwrap());
    let text = fs::read_to_string(game.day()).unwrap();
    fs::write(game.day(), text + "by hand\n").unwrap();
    let outside = game.state.apply_disk_changes(&[game.day()]).unwrap();
    assert_eq!(outside, crate::storage::DiskChanges::captures());
    assert!(heard.has_changed().unwrap());
    fs::remove_file(game.day()).unwrap();
    assert!(
        game.state
            .apply_disk_changes(&[game.day()])
            .unwrap()
            .captures_changed
    );
    // The counter players are sent has not moved, nor its log.
    assert_eq!(game.state.version(), version);
    assert!(game.state.list_elements().unwrap().is_empty());
    assert!(game.state.search_elements("a", 9).unwrap().is_empty());
}

#[test]
fn preparing_a_sort_writes_nothing_and_never_doubles_a_line() {
    let game = game();
    game.add("00000001", "20:14:32", "Maren runs the <ropewalk>");
    game.add("00000002", "20:15:00", "second");
    let page = game.page("location", json!({}), "Old\n\n## Players know\n\nDocks");
    let file = game.folder.path().join(&page.meta.path);
    let on_disk = fs::read_to_string(&file).unwrap();
    let ready = game.prepare(&page, &["00000001", "00000002"]).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), on_disk);
    let body = ready.body.unwrap();
    assert_eq!(
        body.trim(),
        "Old\n\n## Captured\n\n- 20:14 Maren runs the \\<ropewalk>\n- 20:15 second\n\n## Players know\n\nDocks"
    );
    assert_eq!((ready.added, ready.readers), (2, None));

    // The page was saved and the app stopped before the mark.
    let keys = |page: &Element| page.meta.extra.keys().cloned().collect::<Vec<_>>();
    let saved = game.save(&page, &body);
    assert_eq!(keys(&saved), keys(&page));
    assert!(game.lines().iter().all(|l| !l.settled));
    let again = game.prepare(&saved, &["00000001", "00000002"]).unwrap();
    assert_eq!(again.added, 0);
    assert_eq!(again.body.unwrap().trim(), body.trim());

    game.settle(&["00000001"], Settle::Discarded).unwrap();
    assert!(game.prepare(&saved, &["00000001"]).is_err());
    game.state.delete_element(&page.meta.id).unwrap();
    assert!(game.prepare(&saved, &["00000002"]).is_err());
}

#[test]
fn lines_with_the_same_words_and_minute_each_reach_the_page() {
    let game = game();
    game.add("00000001", "20:14:05", "A bell rings");
    game.add("00000002", "20:14:40", "A bell rings");
    let page = game.page("location", json!({}), "Old");
    let on_page = |body: &str| body.matches("- 20:14 A bell rings").count();
    let to_page = || Settle::Sorted {
        id: page.meta.id.clone(),
    };
    let both = game.prepare(&page, &["00000001", "00000002"]).unwrap();
    assert_eq!((both.added, on_page(&both.body.unwrap())), (2, 2));

    // One by one, with the app stopping before each mark.
    let one = game.prepare(&page, &["00000001"]).unwrap();
    let saved = game.save(&page, &one.body.unwrap());
    assert_eq!(game.prepare(&saved, &["00000001"]).unwrap().added, 0);
    game.settle(&["00000001"], to_page()).unwrap();
    let two = game.prepare(&saved, &["00000002"]).unwrap();
    let body = two.body.unwrap();
    assert_eq!((two.added, on_page(&body)), (1, 2));
    let saved = game.save(&saved, &body);
    assert_eq!(game.prepare(&saved, &["00000002"]).unwrap().added, 0);
    game.settle(&["00000002"], to_page()).unwrap();

    // The page keeps the text of a line that is put back.
    game.settle(&["00000001"], Settle::Waiting).unwrap();
    assert_eq!(game.prepare(&saved, &["00000001"]).unwrap().added, 0);

    // Naming a line twice is still one line.
    let empty = game.page("location", json!({}), "");
    let twice = game.prepare(&empty, &["00000001", "00000001"]).unwrap();
    assert_eq!(twice.added, 1);
}

#[test]
fn whoever_reads_the_whole_page_is_named_before_the_text_is_given() {
    let game = game();
    game.add("00000001", "20:14:32", "secret");
    let players = json!([{ "id": "p1", "name": "Mira" }, { "id": "p2", "name": "Bo" }]);
    game.state
        .update_campaign(
            None,
            None,
            Some(serde_json::from_value(json!({ "players": players })).unwrap()),
        )
        .unwrap();
    let cases = [
        ("lore", json!({}), "Open", None),
        ("lore", json!({"shared": true}), "Open", Some(vec![])),
        (
            "lore",
            json!({"shared": true}),
            "Open\n\n## Players know\n",
            None,
        ),
        (
            "lore",
            json!({"shared": true, "audience": ["p2"]}),
            "Open",
            Some(vec!["Bo"]),
        ),
        (
            "lore",
            json!({"shared": true, "audience": null}),
            "Open",
            Some(vec![]),
        ),
        // A player reads the whole of their own note, shared or not.
        (
            "note",
            json!({"author": "p1"}),
            "Mine\n\n## Players know\n",
            Some(vec!["Mira"]),
        ),
        ("note", json!({}), "The GM's", None),
    ];
    for (kind, extra, body, expected) in cases {
        let page = game.page(kind, extra.clone(), body);
        let asked = game.prepare(&page, &["00000001"]).unwrap();
        let expected = expected.map(|players| Readers {
            everyone: players.is_empty(),
            players: players.into_iter().map(str::to_owned).collect(),
        });
        assert_eq!(asked.readers, expected, "{kind} {extra}");
        assert_eq!(asked.body.is_none(), expected.is_some());
        let agreed = |readers: &Readers| {
            game.state
                .prepare_capture_sort(
                    &game.id,
                    &page.meta.id,
                    &game.refs(&["00000001"]),
                    Some(readers),
                )
                .unwrap()
                .body
        };
        if let Some(readers) = &expected {
            assert!(agreed(readers).unwrap().contains("- 20:14 secret"));
            let mut fewer = readers.clone();
            fewer.players.push("Someone else".into());
            assert!(agreed(&fewer).is_none(), "agreed to other readers");
        }
    }
}
