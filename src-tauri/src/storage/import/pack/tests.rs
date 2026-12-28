use super::*;
use crate::storage::import::clean::tests::{GPS, book, noted_png, photo, sample};
use crate::storage::import::{DIR, FAULT, Fault, staging};
use crate::storage::pack_export::{self, Details, ExportReview, Group, Row, Selection};
use crate::storage::{SaveElementInput, StorageError};
use crate::table::share;
use serde_json::{Value, json};
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;

struct Table {
    temp: tempfile::TempDir,
    state: AppState,
    id: String,
}

use crate::storage::scenes::{Scene, clips, pack as scenes};

fn quiet(_: Progress) -> Result<(), String> {
    Ok(())
}

fn table() -> Table {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let path = temp.path().join("campaign").display().to_string();
    let id = state.create_campaign(path, "Home".into(), None).unwrap().id;
    Table { temp, state, id }
}

fn contents(root: &Path) -> BTreeMap<String, Vec<u8>> {
    walkdir::WalkDir::new(root)
        .into_iter()
        .map(Result::unwrap)
        .filter(|e| e.file_type().is_file())
        .map(|e| {
            let key = e.path().strip_prefix(root).unwrap().to_string_lossy();
            (key.replace('\\', "/"), fs::read(e.path()).unwrap())
        })
        .collect()
}

fn link(id: &str) -> String {
    format!("cf://element/{id}")
}

fn uuid(n: u32) -> String {
    format!("{n:08x}-1111-4222-8333-444455556666")
}

impl Table {
    fn root(&self) -> PathBuf {
        self.temp.path().join("campaign")
    }

    fn page(&self, kind: &str, name: &str, extra: Value, body: &str) -> String {
        let Value::Object(extra) = extra else {
            panic!()
        };
        let page = self
            .state
            .create_element(kind, name, Some(extra.clone()))
            .unwrap();
        self.edit(&page.meta.id, |input| {
            input.body = body.into();
            input.extra = Some(extra);
        });
        page.meta.id
    }

    fn edit(&self, id: &str, change: impl FnOnce(&mut SaveElementInput)) {
        let page = self.state.read_element(id).unwrap();
        let mut input = SaveElementInput {
            id: id.into(),
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: None,
        };
        change(&mut input);
        self.state.save_element(input).unwrap();
    }

    fn put(&self, path: &str, bytes: &[u8]) {
        let path = self.root().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    fn reopen(&self) {
        self.state
            .open_campaign(self.root().display().to_string())
            .unwrap();
    }

    fn rows(&self, selection: &Selection) -> Vec<Row> {
        pack_export::contents(&self.state, selection).unwrap()
    }

    fn save(
        &self,
        selection: Selection,
        pack: Option<&str>,
        file: &str,
    ) -> (PathBuf, ExportReview) {
        let details = Details {
            title: "The Dock".into(),
            ..Default::default()
        };
        let (export, review) =
            pack_export::review(&self.state, selection, details, pack, &mut quiet).unwrap();
        let path = self.temp.path().join(file);
        pack_export::save(&self.state, &export, &path, true, &mut quiet).unwrap();
        (path, review)
    }

    fn import(&self, file: &Path, choices: PackChoices) -> Result<PackReport, String> {
        let pack = Pack::open(file, &mut quiet)?;
        let (comparison, _) = review(&self.state, &pack)?;
        import(
            &self.state,
            &self.id,
            &pack,
            &comparison,
            &choices,
            &mut quiet,
        )
    }

    fn named(&self, name: &str) -> Element {
        let all = self.state.list_elements().unwrap();
        let mut found = all.iter().filter(|e| e.meta.name == name);
        let page = found.next().unwrap_or_else(|| panic!("no page {name}"));
        assert!(found.next().is_none(), "two pages called {name}");
        self.state.read_element(&page.meta.id).unwrap()
    }
}

fn roots(ids: &[&str]) -> Selection {
    Selection {
        roots: ids.iter().map(|id| (*id).to_owned()).collect(),
        ..Default::default()
    }
}

/// An arc with everything the first phase packs, and the arc's ID.
fn adventure(table: &Table) -> String {
    table.put("assets/maps/old-dock-name.png", &noted_png());
    table.put("assets/images/dara-party-secret.jpg", &photo());
    table.put("assets/docs/dj-private-scan.pdf", &book());
    table.put("assets/docs/dj-private-scan.txt", b"The tide table.");
    let dara = table.page(
        "character",
        "Dara",
        json!({"role": "npc", "portrait": "assets/images/dara-party-secret.jpg",
            "sheet": {"hp": {"max": 9, "current": 2}, "inventory": [{"id": "a", "name": "Rope", "qty": 1}]}}),
        "Smuggler.\n\n## Players know\n\nSells fish.\n",
    );
    let eel = table.page(
        "creature",
        "Eel",
        json!({"statblock": {"hp": 5, "abilities": {"dex": 14},
            "actions": [{"id": "b", "name": "Bite", "text": "1d4"}]}}),
        "",
    );
    let inn = table.page("location", "Inn", json!({}), "Warm.");
    let tides = table.page(
        "document",
        "Tides",
        json!({"file": "assets/docs/dj-private-scan.pdf", "fileName": "DJ private scan", "fileBytes": 7}),
        "",
    );
    let map = table.page(
        "map",
        "Dock",
        json!({
            "image": "assets/maps/old-dock-name.png", "width": 3, "height": 2,
            "pins": [{"id": "p", "x": 1, "y": 1.5, "label": "Inn", "element": inn, "shared": true}],
            "territories": [{"id": "t", "name": "Quay", "element": eel, "points": [{"x": 0, "y": 0}]}],
        }),
        "",
    );
    let fight = table.page(
        "encounter",
        "Dock ambush",
        json!({
            "status": "running", "round": 3, "turn": 1, "battle": {"map": map},
            "combatants": [
                {"id": "1", "element": eel, "name": "Eel", "hp": 1, "hpMax": 5, "initiative": 12,
                 "conditions": ["Prone"], "pos": [2, 3], "notes": format!("Fears [Dara]({})", link(&dara))},
                {"id": "2", "element": null, "name": "Guard", "hp": 4, "hpMax": 4, "conditions": []},
            ],
        }),
        "",
    );
    let arc = table.page(
        "arc",
        "Smugglers",
        json!({"status": "complete"}),
        &format!(
            "Find [Dara]({}) with the [tide table]({}).",
            link(&dara),
            link(&tides)
        ),
    );
    table.page(
        "session",
        "Night one",
        json!({
            "arc": arc, "number": 1, "date": "2026-11-03", "status": "played",
            "beats": [{"id": "x", "title": "Fight", "notes": format!("At the [inn]({})", link(&inn)),
                "role": "encounter", "done": true, "encounterId": fight}],
        }),
        "![quay](assets/images/dara-party-secret.jpg)",
    );
    arc
}

#[test]
fn contents_say_what_goes_in_and_why() {
    let table = table();
    let arc = adventure(&table);
    let hero = table.page("character", "Hero", json!({"role": "pc"}), "");
    let secret = table.page("location", "Cave", json!({"theory": "x"}), "");
    let far = table.page("location", "Far away", json!({}), "");
    let inn = table.named("Inn").meta.id;
    table.edit(&inn, |page| page.body = format!("[far]({})", link(&far)));
    table.edit(&arc, |page| {
        page.body += &format!(" [Hero]({}) [Cave]({})", link(&hero), link(&secret));
    });
    let journal = json!({"scope": {"type": "arc", "id": arc}});
    table.page("journal", "Diary", journal, "");

    let rows = table.rows(&roots(&[&arc]));
    let row = |name: &str| rows.iter().find(|r| r.name == name).unwrap();
    for (name, why) in [
        ("Smugglers", "You chose this page"),
        ("Night one", "Session in Smugglers"),
        ("Dock ambush", "Encounter in Night one"),
        ("Eel", "Combatant in Dock ambush"),
        ("Dock", "Battle map of Dock ambush"),
        ("Dara", "Linked from Smugglers"),
        ("Inn", "Linked from Night one"),
    ] {
        assert_eq!(
            (row(name).group, row(name).included),
            (Group::Needed, true),
            "{name}"
        );
        assert_eq!(row(name).why, why);
    }
    // Links from pages that aren't play are offered. A hero always is.
    assert_eq!(
        (row("Far away").group, row("Far away").included),
        (Group::Linked, false)
    );
    assert_eq!(
        (row("Hero").group, row("Hero").included),
        (Group::Linked, false)
    );
    assert!(row("Hero").player_character);
    for name in ["Cave", "Diary"] {
        assert_eq!((row(name).group, row(name).included), (Group::Left, false));
        assert!(row(name).why.contains("stay in the campaign"));
    }
    let mut selection = roots(&[&arc, &hero, &secret]);
    let ticked =
        |s: &Selection, name: &str| table.rows(s).iter().any(|r| r.name == name && r.included);
    assert!(
        !ticked(&selection, "Hero"),
        "a hero needs a tick of its own"
    );
    selection.include = vec![hero, secret];
    assert!(ticked(&selection, "Hero") && !ticked(&selection, "Cave"));
    selection.exclude = vec![table.named("Dock ambush").meta.id];
    assert!(!ticked(&selection, "Dock ambush") && !ticked(&selection, "Dock"));
}

#[test]
fn an_adventure_goes_from_one_campaign_to_another() {
    let from = table();
    let arc = adventure(&from);
    let before = contents(&from.root());
    let (file, review) = from.save(roots(&[&arc]), None, "dock.adventure.zip");
    assert_eq!(review.view.pages.len(), 8);
    assert_eq!(review.file_name, "the-dock.adventure.zip");
    // Exporting changes nothing but its own record.
    let mut after = contents(&from.root());
    after.retain(|name, _| !name.starts_with("adventure-packs/"));
    assert!(before == after);

    // Into an empty campaign, a busy one, and the one it came from.
    let busy = table();
    adventure(&busy);
    for to in [table(), busy, from] {
        let before = contents(&to.root());
        let old: HashSet<String> = to
            .state
            .list_elements()
            .unwrap()
            .into_iter()
            .map(|e| e.meta.id)
            .collect();
        let report = to.import(&file, PackChoices::default()).unwrap();
        let after = contents(&to.root());
        for (name, bytes) in &before {
            assert!(after[name] == *bytes, "{name} changed");
        }
        assert_eq!(report.report.created.len(), 8);
        let pages: Vec<Element> = report
            .report
            .created
            .iter()
            .map(|id| to.state.read_element(id).unwrap())
            .collect();
        let new: HashSet<&str> = pages.iter().map(|p| &*p.meta.id).collect();
        let page = |name: &str| pages.iter().find(|p| p.meta.name == name).unwrap();
        for page in &pages {
            assert!(!old.contains(&page.meta.id));
            assert_eq!(page.meta.extra["shared"], json!(false));
            assert!(page.links.iter().all(|id| new.contains(&**id)));
            let kind = fields::kind(&page.meta.kind).unwrap();
            for (at, id) in fields::references(kind, &page.meta.extra) {
                assert!(new.contains(&*id), "{at}");
            }
        }
        let id = |name: &str| json!(page(name).meta.id);
        let extra = |name: &str| &page(name).meta.extra;
        assert_eq!(report.root, Some(page("Smugglers").meta.id.clone()));
        assert_eq!(extra("Smugglers")["status"], "active");
        let session = extra("Night one");
        assert_eq!(session["arc"], id("Smugglers"));
        assert_eq!(session["status"], "planned");
        assert!(!session.contains_key("date"));
        assert_eq!(session["beats"][0]["encounterId"], id("Dock ambush"));
        assert_eq!(session["beats"][0]["done"], false);
        assert_eq!(
            session["beats"][0]["notes"],
            json!(format!("At the [inn]({})", link(&page("Inn").meta.id)))
        );
        let fight = extra("Dock ambush");
        assert_eq!(fight["battle"]["map"], id("Dock"));
        assert_eq!(
            (&fight["round"], &fight["status"]),
            (&json!(0), &json!("planned"))
        );
        let eel = &fight["combatants"][0];
        assert_eq!(eel["element"], id("Eel"));
        assert_eq!(
            (&eel["hp"], &eel["showOnScreen"]),
            (&json!(5), &json!(false))
        );
        assert!(eel.get("pos").is_none() && eel.get("initiative").is_none());
        let map = extra("Dock");
        assert_eq!(map["pins"][0]["element"], id("Inn"));
        assert_eq!(map["pins"][0]["y"], 1.5);
        assert_eq!(map["pins"][0]["shared"], false);
        assert_eq!(map["territories"][0]["element"], id("Eel"));
        assert_eq!(extra("Dara")["sheet"]["hp"]["current"], 9);
        assert_eq!(extra("Eel")["statblock"]["actions"][0]["name"], "Bite");
        let picture = map["image"].as_str().unwrap();
        assert!(clean::picture(&after[picture]).is_ok());
        let portrait = extra("Dara")["portrait"].as_str().unwrap();
        assert!(page("Night one").body.contains("![quay](assets/images/"));
        assert!(after.contains_key(portrait));
        let book = extra("Tides")["file"].as_str().unwrap();
        assert!(after[book].starts_with(b"%PDF-"));
        assert_eq!(after[&sidecar(book)], b"The tide table.");
        assert!(staging(&to.root()).is_empty());

        // The same release again is only imported as a copy.
        let pack = Pack::open(&file, &mut quiet).unwrap();
        let (_, again) = super::review(&to.state, &pack).unwrap();
        assert_eq!(again.earlier.unwrap().state, Earlier::Same);
    }
}

const NEVER: &str = "ZZPRIVATE";

impl Table {
    fn picture(&self, n: u32, name: &str, bytes: &[u8]) -> String {
        let id = uuid(n);
        let ext = if bytes.starts_with(b"\x89PNG") {
            "png"
        } else {
            "jpg"
        };
        self.put(&format!("assets/screen/{id}.{ext}"), bytes);
        let head = json!({"version": 1, "id": id, "name": name, "extension": ext,
            "approvedSha256": sha256(bytes), "from": format!("{NEVER}-camera")});
        self.markdown(
            &format!("screen-media/{id}.md"),
            &head,
            "ZZPRIVATE-media-body",
        );
        id
    }

    fn markdown(&self, path: &str, head: &Value, body: &str) {
        let yaml = serde_yaml_ng::to_string(head).unwrap();
        self.put(path, format!("---\n{yaml}---\n{body}").as_bytes());
    }

    fn scenes(&self) -> Vec<Scene> {
        let all = scenes::saved(&self.root());
        all.into_iter().map(|s| s.scene).collect()
    }
}

fn layer(n: u32, kind: &str, source: Option<&str>) -> Value {
    json!({"id": uuid(n), "kind": kind, "sourceId": source, "text": null,
        "rect": [0.0, 0.0, 1.0, 1.0], "fit": "contain", "view": null,
        "annotations": {"pins": false, "routes": false, "territories": false}})
}

/// A scene with a map, a picture, dice, cues and a sound.
fn quay(table: &Table) -> Value {
    let map = table.named("Dock").meta.id;
    let sunset = table.picture(0x51, "Sunset", &photo());
    let title = |n: u32, name: &str| {
        json!({"id": uuid(n), "name": name, "kind": "title", "color": "#ffffff",
            "durationMs": 3000, "text": "The quay", "placement": "middle"})
    };
    let mut dice = layer(0x63, "dice", None);
    dice["dice"] = json!({"sides": 20, "values": [7]});
    let mut clock = layer(0x64, "progress", None);
    clock["progress"] = json!({"value": 3, "total": 6});
    let mut opening = title(0x71, "Opening");
    opening["trackId"] = uuid(0x81).into();
    json!({
        "id": uuid(0x50), "name": "Quay at dusk", "version": 14, "order": 4.0,
        "canvas": [16, 9],
        "items": [layer(0x61, "map", Some(&map)), layer(0x62, "image", Some(&sunset)), dice, clock],
        "visualCues": [
            opening,
            {"id": uuid(0x72), "name": "Card", "kind": "image", "color": "#ffffff",
             "durationMs": 3000, "placement": "middle", "sourceId": sunset},
            {"id": uuid(0x73), "name": "Pin", "kind": "highlight", "color": "#ffffff",
             "durationMs": 3000, "radius": 0.1, "sourceId": map, "layerId": uuid(0x61), "featureId": "p"},
        ],
        "tracks": [{"id": uuid(0x81), "groupId": uuid(0x82), "clipId": uuid(0x83),
            "cutId": uuid(0x84), "name": "Gulls", "kind": "ambience", "level": 1.0, "pan": 0.0,
            "muted": false, "manual": true, "loop": false, "fadeInMs": 0, "fadeOutMs": 0,
            "delayMs": 0, "lowerDuringCues": false}],
        "audioGroups": [{"id": uuid(0x82), "name": "Harbour", "mode": "cues"}],
    })
}

const FILM: &[u8] = include_bytes!("tests/film.mp4");
const SOUND: &[u8] = include_bytes!("tests/sound.mp4");

/// Adds a film and a sound to a scene. Their originals hold far more than
/// the parts that were cut for the table.
fn recordings(table: &Table, scene: &mut Value) -> [(String, String); 2] {
    let original = |n: &str| format!("{NEVER}-original-{n}").into_bytes();
    let make = |name: &str, media| {
        let name = format!("{NEVER}-{name}");
        clips::test_finished_clip(&table.state, &name, &original(&name), media, 1200)
    };
    let film = make("holiday.mp4", [Some(FILM), Some(SOUND)]);
    let sound = make("harbour.mp3", [None, Some(SOUND)]);
    let track = scene["tracks"][0].clone();
    for (n, (name, (clip, cut))) in [("Storm", &film), ("Waves", &sound)]
        .into_iter()
        .enumerate()
    {
        let mut track = track.clone();
        track["id"] = uuid(0xa0 + n as u32).into();
        track["name"] = name.into();
        track["clipId"] = clip.clone().into();
        track["cutId"] = cut.clone().into();
        scene["tracks"].as_array_mut().unwrap().push(track);
    }
    [film, sound]
}

fn playlist(table: &Table, session: &str, scene: &str) {
    let head = json!({"id": uuid(0x90), "name": format!("{NEVER}-playlist"), "version": 1,
        "data": {"kind": "playlist", "cues": [{"id": uuid(0x91), "sceneId": scene,
            "sessionId": session, "beatId": null, "note": format!("{NEVER}-cue-note")}]}});
    table.markdown("scenes/playlists/list.md", &head, "");
}

#[test]
fn a_scene_goes_with_its_pictures_and_nothing_is_approved() {
    let from = table();
    let arc = adventure(&from);
    let mut scene = quay(&from);
    let dara = from.named("Dara").meta.id;
    from.markdown(
        "scenes/quay.md",
        &scene,
        &format!("Ask [Dara]({}).", link(&dara)),
    );
    playlist(&from, &from.named("Night one").meta.id, &uuid(0x50));
    let mut selection = roots(&[&arc]);
    let find = |rows: Vec<Row>, name: &str| rows.into_iter().find(|r| r.name == name);
    let row = find(from.rows(&selection), "Quay at dusk").unwrap();
    assert_eq!(
        (&*row.kind, row.group, row.included, &*row.why),
        ("scene", Group::Linked, false, "Scene for Night one")
    );
    assert!(find(from.rows(&selection), "Sunset").is_none());
    selection.include = vec![uuid(0x50)];
    let picture = find(from.rows(&selection), "Sunset").unwrap();
    assert!(picture.kind == "picture" && picture.included);

    let (file, review) = from.save(selection.clone(), None, "scene.zip");
    let changes = format!("{:?}", review.changes);
    assert!(changes.contains("Gulls"), "{changes}");
    let shown = review.view.files.iter().find(|f| f.name.is_some()).unwrap();
    assert_eq!(shown.name.as_deref(), Some("Sunset"));

    let to = table();
    let mut other = scene.clone();
    other["items"] = json!([]);
    other["visualCues"] = json!([]);
    to.markdown("scenes/mine.md", &other, "");
    let report = to.import(&file, PackChoices::default()).unwrap();
    assert_eq!((report.scenes, report.report.created.len()), (1, 8));
    let all = to.scenes();
    assert_eq!(all.len(), 2);
    let new = &all[1];
    assert!(new.id != uuid(0x50) && new.order > all[0].order);
    assert_eq!(
        new.notes,
        format!("Ask [Dara]({}).", link(&to.named("Dara").meta.id))
    );
    assert_eq!(new.items[0].source_id, Some(to.named("Dock").meta.id));
    assert_eq!(new.visual_cues[2].source_id, new.items[0].source_id);
    assert_eq!(new.visual_cues[2].feature_id.as_deref(), Some("p"));
    assert!(new.tracks.is_empty() && new.audio_groups.is_empty());
    assert!(new.visual_cues[0].track_id.is_none() && new.items[2].dice.is_none());
    assert_eq!(new.items[3].progress.as_ref().unwrap().value, 0);
    let id = new.items[1].source_id.clone().unwrap();
    assert_eq!(new.visual_cues[1].source_id.as_ref(), Some(&id));
    let (name, bytes) = scenes::picture(&to.root(), &id).unwrap();
    assert_eq!(name, "Sunset");
    assert!(!bytes.windows(GPS.len()).any(|w| w == GPS));
    assert!(crate::storage::scenes::read_media(&to.state, &id).is_err());

    // Without the picture its layer stays empty and its cue goes.
    selection.exclude = vec![uuid(0x51)];
    let (_, review) = from.save(selection.clone(), None, "bare.zip");
    assert!(review.view.files.iter().all(|f| f.name.is_none()));
    let changes = format!("{:?}", review.changes);
    assert!(changes.contains("Emptied a layer") && changes.contains("“Card”"));

    // The next release: one scene changed there, then changed here too.
    selection.exclude.clear();
    scene["name"] = "Quay at night".into();
    from.markdown("scenes/quay.md", &scene, "");
    let (next, _) = from.save(selection, Some(&review_id(&file)), "next.zip");
    let state = |to: &Table| {
        let pack = Pack::open(&next, &mut quiet).unwrap();
        let (_, found) = super::review(&to.state, &pack).unwrap();
        found.states[&pack.scenes[0].scene.id]
    };
    assert_eq!(state(&to), PageState::Changed);
    let path = to.root().join(&scenes::saved(&to.root())[1].path);
    let text = fs::read_to_string(&path).unwrap();
    fs::write(&path, text.replace("Quay at dusk", "Mine now")).unwrap();
    assert_eq!(state(&to), PageState::Edited);
    to.import(&next, PackChoices::default()).unwrap();
    assert_eq!(to.scenes()[1].name, "Mine now");
    fs::write(&path, text).unwrap();
    // Imported already: the same release only comes in as a copy.
    let copy = PackChoices {
        copy: true,
        ..Default::default()
    };
    to.import(&next, copy).unwrap();
    assert_eq!(to.scenes().len(), 3);
    assert_eq!(to.scenes()[2].name, "Quay at night");
}

#[test]
fn recordings_travel_as_finished_copies_without_their_originals() {
    let from = table();
    adventure(&from);
    let mut scene = quay(&from);
    let made = recordings(&from, &mut scene);
    from.markdown("scenes/quay.md", &scene, "");
    let mut selection = roots(&[&uuid(0x50)]);
    let rows = from.rows(&selection);
    let row = |name: &str| rows.iter().find(|r| r.name == name).unwrap();
    // Offered, never by default. A copy that is gone can't be ticked.
    assert!(row("Storm").group == Group::Linked && !row("Storm").included);
    assert!(row("Gulls").group == Group::Left);
    assert!(row("Gulls").why.contains("missing"));
    let (_, review) = from.save(selection.clone(), None, "none.zip");
    assert!(review.view.files.iter().all(|f| !f.path.contains(".mp4")));

    selection.include = made.iter().map(|(_, cut)| cut.clone()).collect();
    let (file, review) = from.save(selection.clone(), None, "one.zip");
    let count = |ext: &str| {
        let files = review.view.files.iter();
        files.filter(|f| f.path.ends_with(ext)).count()
    };
    assert_eq!((count(".mp4"), count(".m4a")), (1, 2));
    let raw = fs::read(&file).unwrap();
    let all = String::from_utf8_lossy(&raw);
    assert!(raw.windows(FILM.len()).any(|w| w == FILM));
    for private in [NEVER, "holiday", "harbour", "20000", "21200", "60000"] {
        assert!(!all.contains(private), "found {private}");
    }

    let to = table();
    to.import(&file, PackChoices::default()).unwrap();
    let scene = to.scenes().remove(0);
    let names: Vec<_> = scene.tracks.iter().map(|t| &*t.name).collect();
    assert_eq!(names, ["Storm", "Waves"]);
    for (n, track) in scene.tracks.iter().enumerate() {
        let (clip, cut) = (&track.clip_id, &track.cut_id);
        assert!(made.iter().all(|(a, b)| a != clip && b != cut));
        // It works, but no screen may play it until this GM allows it.
        let film = n == 0;
        assert!(clips::resolve(&to.state, clip, cut, film).is_err());
        let ask = json!({"action": "list", "campaignId": to.id});
        let list = crate::storage::scenes::command(&to.state, ask).unwrap();
        assert!(list["mediaWarnings"].is_null(), "{list}");
        let all = list["clips"].as_array().unwrap();
        let item = all.iter().find(|c| c["id"] == **clip).unwrap();
        assert_eq!(item["status"], "ready", "{item}");
        assert_eq!(item["standalone"], true);
        assert_eq!(item["extension"], if film { "mp4" } else { "m4a" });
        assert_eq!(item["cuts"][0]["status"], "ready", "{item}");
        assert_eq!(item["cuts"][0]["approved"], false);
        let current = item["revision"].as_str().unwrap();
        let again = clips::prepare(&to.state, &to.id, clip, current, 0, 1000, None);
        assert!(again.unwrap_err().contains("adventure pack"));
        standalone::shareable(&to.state, &to.root(), clip, cut).unwrap();
        let found = standalone::recording(&to.state, &to.root(), clip, cut).unwrap();
        assert_eq!((found.video.is_some(), found.duration_ms), (film, 1200));
        assert_eq!(fs::read(found.audio.unwrap().path).unwrap(), SOUND);
        let revision = item["cuts"][0]["revision"].as_str().unwrap();
        clips::approve(&to.state, &to.id, clip, cut, revision, true).unwrap();
        assert!(clips::resolve(&to.state, clip, cut, film).is_ok());
    }

    // The same recordings in a later release are not copied again.
    let count = |to: &Table| {
        let all = contents(&to.root());
        all.keys().filter(|n| n.ends_with(".mp4")).count()
    };
    let before = count(&to);
    let mut text = fs::read_to_string(from.root().join("scenes/quay.md")).unwrap();
    text = text.replace("Quay at dusk", "Quay at night");
    fs::write(from.root().join("scenes/quay.md"), text).unwrap();
    let (next, _) = from.save(selection, Some(&review_id(&file)), "two.zip");
    to.import(&next, PackChoices::default()).unwrap();
    let after = to.scenes().remove(0);
    assert_eq!((&*after.name, count(&to)), ("Quay at night", before));
    assert_eq!(after.tracks[0].clip_id, scene.tracks[0].clip_id);

    // An imported copy can travel on.
    let ids: Vec<_> = after.tracks.iter().map(|t| t.cut_id.clone()).collect();
    let mut onward = roots(&[&after.id]);
    onward.include = ids;
    let (third, _) = to.save(onward, None, "three.zip");
    let last = table();
    last.import(&third, PackChoices::default()).unwrap();
    assert_eq!(last.scenes()[0].tracks.len(), 2);
}

/// Changes to a real copy that would hide something in it.
#[test]
fn a_film_with_anything_extra_is_refused() {
    let check = |bytes: &[u8], video| {
        let open = || Box::new(std::io::Cursor::new(bytes.to_vec())) as Box<dyn Read>;
        standalone::check(open, bytes.len() as u64, video, 1200)
    };
    check(FILM, true).unwrap();
    check(SOUND, false).unwrap();
    assert!(check(FILM, false).is_err() && check(SOUND, true).is_err());
    let at = |bytes: &[u8], name: &[u8; 4]| bytes.windows(4).position(|w| w == name).unwrap() - 4;
    // Grow the box called `name`, and its parents, by `more`.
    let grow = |path: &[&[u8; 4]], end: bool, more: &[u8]| {
        let mut bytes = FILM.to_vec();
        for name in path {
            let at = at(&bytes, name);
            let size = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
            let new = size + more.len() as u32;
            bytes[at..at + 4].copy_from_slice(&new.to_be_bytes());
        }
        let last = at(&bytes, path[path.len() - 1]);
        let size = u32::from_be_bytes(bytes[last..last + 4].try_into().unwrap()) as usize;
        let to = if end {
            last + size - more.len()
        } else {
            last + 8
        };
        bytes.splice(to..to, more.iter().copied());
        bytes
    };
    let note = b"\0\0\0\x0cfreeSECR";
    let cases: [(&str, Vec<u8>); 10] = [
        ("after the end", [FILM, note].concat()),
        ("before the header", [note, FILM].concat()),
        ("in the header", grow(&[b"moov"], true, note)),
        ("in a track", grow(&[b"moov", b"trak"], true, note)),
        ("in the tags", grow(&[b"moov", b"udta"], true, note)),
        ("beside the samples", grow(&[b"mdat"], true, b"SECRET")),
        ("before the samples", grow(&[b"mdat"], false, b"SECRET")),
        ("in a fragment", grow(&[b"moof"], true, note)),
        ("cut short", FILM[..FILM.len() - 5].to_vec()),
        (
            "as an ordinary film",
            b"\0\0\0\x10ftypisom\0\0\0\0".to_vec(),
        ),
    ];
    for (name, bytes) in cases {
        assert!(check(&bytes, true).is_err(), "accepted {name}");
    }
    // A handler name, and a message between the pictures.
    for (from, to) in [
        (&b"VideoHandler"[..], &b"SecretSecret"[..]),
        (b"Lavc", b"Priv"),
    ] {
        let mut bytes = FILM.to_vec();
        let at = bytes.windows(from.len()).position(|w| w == from).unwrap();
        bytes[at..at + to.len()].copy_from_slice(to);
        assert!(check(&bytes, true).is_err());
    }
    let mut bytes = FILM.to_vec();
    let unit = at(FILM, b"mdat") + 12;
    bytes[unit] = 6;
    assert!(check(&bytes, true).is_err());
    assert!(check(FILM, true).is_ok());
    // A longer film than its record says.
    let open = || Box::new(FILM) as Box<dyn Read>;
    assert!(standalone::check(open, FILM.len() as u64, true, 900).is_err());
}

#[test]
#[ignore = "requires local FFmpeg with libx264 and AAC encoders"]
fn a_copy_prepared_by_the_app_goes_into_a_pack() {
    let from = table();
    adventure(&from);
    let source = from.temp.path().join("holiday.mp4");
    let made = clips::test_ffmpeg()
        .unwrap()
        .args("-f lavfi -i testsrc=size=160x90:rate=30:duration=8 -f lavfi -i sine=duration=8 -metadata title=ZZPRIVATE -pix_fmt yuv420p -c:v libx264 -c:a aac".split(' '))
        .arg(&source)
        .status()
        .unwrap();
    assert!(made.success());
    let clip = clips::import(&from.state, &from.id, &source, None, |_| Ok(())).unwrap();
    let text = |v: &Value, key: &str| v[key].as_str().unwrap().to_owned();
    let id = text(&clip, "id");
    let ask = json!({"action": "list", "campaignId": from.id});
    let list = crate::storage::scenes::command(&from.state, ask).unwrap();
    let revision = text(&list["clips"][0], "revision");
    let cut = clips::prepare(&from.state, &from.id, &id, &revision, 2500, 5000, Some(0)).unwrap();
    let mut scene = quay(&from);
    scene["tracks"][0]["clipId"] = id.into();
    scene["tracks"][0]["cutId"] = cut["id"].clone();
    from.markdown("scenes/quay.md", &scene, "");
    let mut selection = roots(&[&uuid(0x50)]);
    selection.include = vec![text(&cut, "id")];
    let (file, _) = from.save(selection, None, "real.zip");
    let raw = fs::read(&file).unwrap();
    assert!(!raw.windows(NEVER.len()).any(|w| w == NEVER.as_bytes()));
    let to = table();
    to.import(&file, PackChoices::default()).unwrap();
    assert_eq!(to.scenes()[0].tracks.len(), 1);
}

#[test]
fn a_scene_from_a_newer_app_does_not_stop_the_rest() {
    let (mut files, manifest) = good();
    swap(
        text(&mut files, "scenes/"),
        "version: 14",
        "version: 15\nholograms: [1]",
    );
    let table = table();
    let file = table.temp.path().join("newer.zip");
    fs::write(&file, packed(&files, &manifest)).unwrap();
    let pack = Pack::open(&file, &mut quiet).unwrap();
    let view = pack.view();
    let scene = view.pages.iter().find(|p| p.kind == "scene").unwrap();
    assert!(scene.unsupported && scene.name == "Quay at dusk");
    let report = table.import(&file, PackChoices::default()).unwrap();
    assert_eq!((report.scenes, report.report.created.len()), (0, 8));
    assert!(report.report.skipped[0].reason.contains("Update the app"));
    assert!(table.scenes().is_empty() && !table.root().join("screen-media").exists());
}

fn review_id(file: &Path) -> String {
    let pack = Pack::open(file, &mut quiet).unwrap();
    pack.manifest.pack_id
}

/// Private data in every place a campaign keeps some.
fn secrets(table: &Table) -> String {
    let arc = adventure(table);
    let mark = |n: &str| format!("{NEVER}-{n}");
    let root = table.root();
    let campaign = root.join("campaign.json");
    let mut meta: Value = serde_json::from_slice(&fs::read(&campaign).unwrap()).unwrap();
    meta["name"] = mark("campaign").into();
    meta["system"] = mark("system").into();
    meta["players"] = json!([{"id": uuid(0xabcdef), "name": mark("player")}]);
    meta["devices"] = json!([{"fingerprint": mark("device")}]);
    meta["unknown"] = mark("campaign-field").into();
    fs::write(&campaign, meta.to_string()).unwrap();
    table.put("conversations/a.json", mark("chat").as_bytes());
    table.put("captures/a.json", mark("capture").as_bytes());
    table.put("imports/a.json", mark("import").as_bytes());
    table.put(".trash/note/a.md", mark("trash").as_bytes());
    table.put(".git/config", mark("git").as_bytes());
    table.reopen();

    let hero = table.page(
        "character",
        &mark("hero"),
        json!({"role": "pc", "sheet": {"owner": mark("owner"), "hp": {"max": 3}}}),
        &mark("hero-body"),
    );
    let note = table.page(
        "note",
        &mark("note"),
        json!({"author": mark("author")}),
        &mark("note-body"),
    );
    let left = table.page("location", &mark("left-out"), json!({}), &mark("left-body"));
    let journal = json!({"scope": {"type": "arc", "id": arc}});
    table.page("journal", &mark("journal"), journal, &mark("journal-body"));
    let hidden = json!({"id": "h", "kind": "wall", "points": "0,0 1,1", "color": mark("drawing"), "hidden": true});

    // The app refuses some of these, so write them as another program would.
    let private = |name: &str, change: &dyn Fn(&mut Value)| {
        let page = table.named(name);
        let path = root.join(&page.meta.path);
        let text = fs::read_to_string(&path).unwrap();
        let (yaml, body) = frontmatter::split(&text).unwrap();
        let mut head: Value = serde_yaml_ng::from_str(yaml).unwrap();
        for key in [
            "audience",
            "relations",
            "status",
            "author",
            "unknownKey",
            "tokens",
        ] {
            if key != "status" || page.meta.kind == "quest" {
                head[key] = json!([mark(key)]);
            }
        }
        head["playerUpdatedAt"] = mark("time").into();
        head["createdAt"] = "1999-01-02T03:04:05Z".into();
        change(&mut head);
        let yaml = serde_yaml_ng::to_string(&head).unwrap();
        fs::write(path, format!("---\n{yaml}---\n{body}")).unwrap();
    };
    private("Dara", &|head| {
        head["sheet"]["mystery"] = mark("sheet-field").into();
        head["sheet"]["inventory"][0]["from"] = mark("item-field").into();
    });
    private("Inn", &|_| {});
    private("Dock", &|head| {
        head["drawings"] = json!([hidden]);
        head["pins"][0]["audience"] = json!([mark("pin-audience")]);
        head["pins"][0]["element"] = left.clone().into();
        head["pins"][0]["unknown"] = mark("pin-field").into();
    });
    private("Dock ambush", &|head| {
        head["combatants"][0]["audience"] = json!([mark("row-audience")]);
        head["combatants"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": "3", "element": hero, "name": mark("hero-row"), "hp": 3}));
    });
    private("Smugglers", &|_| {});
    // Everything around a scene, and in it, that has no place in a pack.
    let mut scene = quay(table);
    scene["unknownKey"] = mark("scene-field").into();
    scene["items"][0]["unknownKey"] = mark("layer-field").into();
    scene["items"].as_array_mut().unwrap().extend([
        layer(0x65, "handout", Some(&note)),
        layer(0x66, "portrait", Some(&hero)),
        layer(
            0x67,
            "image",
            Some(&table.picture(0x52, &mark("unticked"), &photo())),
        ),
    ]);
    scene["visualCues"][0]["unknownKey"] = mark("cue-field").into();
    recordings(table, &mut scene);
    table.markdown("scenes/quay.md", &scene, "");
    let mut other = quay(table);
    other["id"] = uuid(0x59).into();
    other["name"] = mark("other-scene").into();
    table.markdown("scenes/other.md", &other, "");
    playlist(table, &table.named("Night one").meta.id, &uuid(0x50));
    table.reopen();
    table.edit(&arc, |page| {
        page.body += &format!(
            "\n[a friend]({}) [words]({}) `{}` C:\\Users\\{NEVER} Sam\\x.txt\n\n<img src=\"file:///home/{NEVER}/x\">",
            link(&left),
            link(&note),
            link(&hero),
        );
    });
    arc
}

#[test]
fn an_export_holds_none_of_the_campaigns_private_data() {
    let table = table();
    let arc = secrets(&table);
    let ids: Vec<String> = table
        .state
        .list_elements()
        .unwrap()
        .into_iter()
        .map(|e| e.meta.id)
        .collect();
    let mut selection = roots(&[&arc]);
    selection.exclude = vec![table.named("ZZPRIVATE-left-out").meta.id, uuid(0x52)];
    selection.include = vec![uuid(0x50)];
    let ids: Vec<String> = ids
        .into_iter()
        .chain([0x50, 0x51, 0x52, 0x59, 0x83, 0x84, 0x90].map(uuid))
        .collect();
    for keep in [false, true] {
        selection.keep_progress = keep;
        let (file, review) = table.save(selection.clone(), None, &format!("{keep}.zip"));
        // Nothing in a pack is compressed, so its bytes are all there is.
        let raw = fs::read(&file).unwrap();
        let all = String::from_utf8_lossy(&raw);
        assert!(all.contains("Smuggler."), "the search can see page text");
        for private in [
            NEVER,
            "GPS",
            "Users",
            "1999-01-02",
            "relations",
            "audience",
            "unknownKey",
            "party-secret",
            "private-scan",
            "DJ private scan",
            "old-dock-name",
            "shared",
            "playerUpdatedAt",
            "revision",
            "Gulls",
            &sha256(&photo()),
            &table.id,
        ] {
            if let Some(at) = raw
                .windows(private.len())
                .position(|w| w == private.as_bytes())
            {
                let near = &raw[at.saturating_sub(200)..raw.len().min(at + 100)];
                panic!("found {private}: {}", String::from_utf8_lossy(near));
            }
        }
        for id in &ids {
            assert!(!all.contains(&**id), "found a campaign ID");
        }
        assert!(!raw.windows(GPS.len()).any(|w| w == GPS));
        let changes = format!("{:?}", review.changes);
        for told in [
            "unknownKey",
            "“a friend”",
            "file path",
            "hidden from players",
            "player characters",
        ] {
            assert!(changes.contains(told), "{told} is not reported: {changes}");
        }
        assert!(all.contains("a friend"), "the words stay");
    }

    // Ticking the hero is a decision, and even then not whose it is.
    let hero = table.named("ZZPRIVATE-hero").meta.id;
    selection.include = vec![hero];
    let (file, _) = table.save(selection, None, "hero.zip");
    let all = String::from_utf8_lossy(&fs::read(file).unwrap()).into_owned();
    assert!(all.contains("ZZPRIVATE-hero-body") && !all.contains("ZZPRIVATE-owner"));
}

#[test]
fn a_review_names_people_and_a_changed_campaign_needs_another() {
    let table = table();
    let arc = adventure(&table);
    let campaign = table.root().join("campaign.json");
    let mut meta: Value = serde_json::from_slice(&fs::read(&campaign).unwrap()).unwrap();
    meta["players"] = json!([{"id": "1", "name": "Priya"}]);
    fs::write(&campaign, meta.to_string()).unwrap();
    table.reopen();
    table.edit(&arc, |page| page.body += " Ask PRIYA. ");
    let details = Details {
        title: "Dock".into(),
        ..Default::default()
    };
    let (export, view) = pack_export::review(
        &table.state,
        roots(&[&arc]),
        details.clone(),
        None,
        &mut quiet,
    )
    .unwrap();
    assert_eq!(view.names, ["elements/arc/smugglers.md"]);
    let page = String::from_utf8(export.file(&view.names[0]).unwrap()).unwrap();
    assert!(page.contains("Ask PRIYA"));

    let to = table.temp.path().join("dock.zip");
    let save = |to: &Path, rights| pack_export::save(&table.state, &export, to, rights, &mut quiet);
    assert!(save(&to, false).unwrap_err().contains("right to share"));
    assert!(
        save(&table.root().join("dock.zip"), true)
            .unwrap_err()
            .contains("outside")
    );
    assert!(save(&table.temp.path().join("dock.exe"), true).is_err());
    fs::write(&to, "mine").unwrap();
    assert!(save(&to, true).is_err());
    assert_eq!(fs::read(&to).unwrap(), b"mine");
    fs::remove_file(&to).unwrap();

    table.edit(&table.named("Inn").meta.id, |page| {
        page.body = "Cold.".into()
    });
    assert!(
        save(&to, true)
            .unwrap_err()
            .contains("Review the pack again")
    );
    assert!(!to.exists() && pack_export::past(&table.state).unwrap().is_empty());
    let left: Vec<_> = fs::read_dir(table.temp.path()).unwrap().collect();
    assert_eq!(left.len(), 1, "temporary files stay behind");

    // A cancelled review or save leaves nothing either.
    let mut stop = |_: Progress| Err("Import cancelled.".to_owned());
    assert!(pack_export::save(&table.state, &export, &to, true, &mut stop).is_err());
    assert_eq!(fs::read_dir(table.temp.path()).unwrap().count(), 1);
    let untitled = pack_export::review(
        &table.state,
        roots(&[&arc]),
        Details::default(),
        None,
        &mut quiet,
    );
    assert!(untitled.is_err());
}

/// The adventure with its scene ticked.
fn staged(table: &Table) -> Selection {
    let mut selection = roots(&[&adventure(table)]);
    let mut scene = quay(table);
    let made = recordings(table, &mut scene);
    table.markdown("scenes/quay.md", &scene, "At dusk.");
    selection.roots.push(uuid(0x50));
    selection.include.extend(made.map(|(_, cut)| cut));
    selection
}

type Files = Vec<(String, Vec<u8>)>;

/// The files of a good small pack, without its manifest.
fn good() -> (Files, Value) {
    let table = table();
    let (file, _) = table.save(staged(&table), None, "good.zip");
    let pack = Pack::open(&file, &mut quiet).unwrap();
    let mut files: Files = pack
        .archive
        .entries()
        .filter(|(name, _)| *name != MANIFEST)
        .map(|(name, _)| (name.to_owned(), pack.file(name).unwrap()))
        .collect();
    // Pictures first, so that a test finds them by folder.
    files.sort_by_key(|(name, _)| pack.recordings.contains_key(stem_of(name)));
    let mut manifest = serde_json::to_value(&pack.manifest).unwrap();
    manifest["files"] = json!([]);
    (files, manifest)
}

fn zip_of(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, bytes) in files {
        zip.start_file(name.clone(), options).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// A pack whose manifest is right about whatever files it has.
fn packed(files: &Files, manifest: &Value) -> Vec<u8> {
    let mut manifest = manifest.clone();
    if manifest["files"] == json!([]) {
        manifest["files"] = files
            .iter()
            .map(|(name, bytes)| json!({"path": name, "bytes": bytes.len(), "sha256": sha256(bytes)}))
            .collect();
    }
    let mut all = files.clone();
    all.push((MANIFEST.into(), manifest.to_string().into_bytes()));
    zip_of(&all)
}

fn open(bytes: &[u8]) -> Result<Pack, String> {
    let temp = tempfile::NamedTempFile::new().unwrap();
    fs::write(temp.path(), bytes).unwrap();
    Pack::open(temp.path(), &mut quiet)
}

fn refused(bytes: &[u8], why: &str) {
    let error = open(bytes)
        .err()
        .unwrap_or_else(|| panic!("accepted: {why}"));
    assert!(error.contains(why), "{error} is not {why}");
}

fn text<'a>(files: &'a mut Files, name: &str) -> &'a mut Vec<u8> {
    &mut files.iter_mut().find(|(n, _)| n.contains(name)).unwrap().1
}

/// The record of the film.
fn film(files: &mut Files) -> &mut Vec<u8> {
    let found = files.iter_mut().find(|(name, bytes)| {
        name.starts_with("screen-media/") && bytes.windows(11).any(|w| w == b"video: true")
    });
    &mut found.unwrap().1
}

fn swap(bytes: &mut Vec<u8>, from: &str, to: &str) {
    let now = String::from_utf8(bytes.clone()).unwrap();
    assert!(now.contains(from), "{from} is not in {now}");
    *bytes = now.replace(from, to).into_bytes();
}

#[test]
fn a_pack_with_anything_wrong_is_refused_and_the_file_is_named() {
    let (files, manifest) = good();
    assert!(open(&packed(&files, &manifest)).is_ok());

    for name in [
        "../escape.md",
        "/absolute.md",
        "C:/x.md",
        "elements/location/../../x.md",
        "elements\\location\\x.md",
        "elements/location/con.md",
        "elements/location/INN.md",
        "campaign.json",
        "imports/x.json",
        "assets/images/x.svg",
        "readme.html",
    ] {
        let mut more = files.clone();
        more.push((name.into(), b"x".to_vec()));
        refused(&packed(&more, &manifest), "doesn't accept");
    }

    type Edit = fn(&mut Files);
    let inn = "elements/location/inn.md";
    let edits: [(Edit, &str); 37] = [
        (
            |f| *text(f, ".mp4") = SOUND.to_vec(),
            "mp4: It is not a playback copy",
        ),
        (
            |f| text(f, ".mp4").extend(b"\0\0\0\x0cfreeSECR"),
            "mp4: It is not a playback copy",
        ),
        (
            |f| text(f, ".m4a").truncate(900),
            "m4a: It is not a playback copy",
        ),
        (
            |f| f.retain(|(n, _)| !n.ends_with(".m4a")),
            "m4a is missing from the pack",
        ),
        (
            |f| swap(film(f), "durationMs: 1200", "durationMs: 500"),
            "Its length doesn't match",
        ),
        (
            |f| swap(film(f), "audio: true", "audio: false"),
            "Nothing in the pack uses this file",
        ),
        (|f| swap(film(f), "cutId: ", "cutId: ../"), "screen-media/"),
        (
            |f| swap(text(f, "scenes/"), "name: Quay at dusk", "name: ''"),
            "quay-at-dusk.md: Use a name",
        ),
        (
            |f| swap(text(f, "scenes/"), "version: 14", "version: 13"),
            "quay-at-dusk.md: Unsupported scene version",
        ),
        (
            |f| swap(text(f, "scenes/"), "order: 0.0", "order: .inf"),
            "quay-at-dusk.md: ",
        ),
        (
            |f| swap(text(f, "scenes/"), "canvas:", "canvas: !run a\ny:"),
            "quay-at-dusk.md: Its frontmatter",
        ),
        (
            |f| text(f, "scenes/").extend(format!("[x]({})", link(&uuid(7))).bytes()),
            "is not in the pack",
        ),
        (
            |f| {
                let copy = text(f, "scenes/").clone();
                f.push(("scenes/two.md".into(), copy));
            },
            "Another page or scene has the same ID",
        ),
        (
            |f| f.retain(|(n, _)| !n.starts_with("screen-media/")),
            "refers to a picture",
        ),
        (
            |f| f.retain(|(n, _)| !n.starts_with("assets/screen/")),
            "jpg is missing from the pack",
        ),
        (
            |f| {
                let (name, bytes) = f.iter().find(|(n, _)| n.contains("screen-media/")).unwrap();
                let old = stem_of(name).to_owned();
                let mut bytes = bytes.clone();
                swap(&mut bytes, &old, &uuid(5));
                f.push((format!("screen-media/{}.md", uuid(5)), bytes));
            },
            "is missing from the pack",
        ),
        (
            |f| swap(text(f, "screen-media/"), "extension: jpg", "extension: mp3"),
            "can't read this kind",
        ),
        (
            |f| *text(f, "assets/screen/") = sample(image::ImageFormat::Png),
            "Its contents don't match",
        ),
        (
            |f| text(f, "inn.md").clear(),
            "inn.md: Its frontmatter is missing",
        ),
        (
            |f| *text(f, "inn.md") = b"---\n\xff\n---\n".to_vec(),
            "inn.md: It is not a text file",
        ),
        (
            |f| swap(text(f, "inn.md"), "type: location", "type: note"),
            "inn.md: Packs can't hold",
        ),
        (
            |f| swap(text(f, "inn.md"), "type: location", "type: secret"),
            "inn.md: Packs can't hold",
        ),
        (
            |f| swap(text(f, "inn.md"), "type: location", "type: lore"),
            "inn.md: Packs can't hold",
        ),
        (
            |f| swap(text(f, "inn.md"), "name: Inn", "name: ''"),
            "inn.md: It has no name",
        ),
        (
            |f| swap(text(f, "inn.md"), "name: Inn", "name: Inn\nname: Two"),
            "the same name twice",
        ),
        (
            |f| swap(text(f, "inn.md"), "name: Inn", "name: Inn\nx: !run a"),
            "inn.md: Its frontmatter",
        ),
        (
            |f| {
                let deep = format!("name: Inn\nx: {}{}", "[".repeat(90), "]".repeat(90));
                swap(text(f, "inn.md"), "name: Inn", &deep);
            },
            "nested too deeply",
        ),
        (
            |f| text(f, "inn.md").resize(MAX_TEXT as usize + 1, b' '),
            "inn.md is larger",
        ),
        (
            |f| {
                let copy = text(f, "inn.md").clone();
                f.push(("elements/location/inn-2.md".into(), copy));
            },
            "Another page has the same ID",
        ),
        (
            |f| text(f, "inn.md").extend(format!("[x]({})", link(&uuid(7))).bytes()),
            "is not in the pack",
        ),
        (
            |f| f.retain(|(n, _)| !n.contains("eel.md")),
            "refers to a page",
        ),
        (
            |f| f.retain(|(n, _)| !n.contains("maps/")),
            "refers to a file assets/maps/dock.png",
        ),
        (
            |f| {
                f.push((
                    "assets/images/extra.png".into(),
                    sample(image::ImageFormat::Png),
                ))
            },
            "Nothing in the pack uses",
        ),
        (
            |f| *text(f, "maps/dock.png") = b"%PDF-1.4 %%EOF".to_vec(),
            "dock.png: Not a PNG",
        ),
        (
            |f| *text(f, "maps/dock.png") = photo(),
            "dock.png: Its contents don't match",
        ),
        (
            |f| {
                let huge = text(f, "maps/dock.png");
                huge[16..20].copy_from_slice(&90_000u32.to_be_bytes());
            },
            "90000",
        ),
        (
            |f| *text(f, "docs/tides.pdf") = sample(image::ImageFormat::Png),
            "tides.pdf: It is not a complete PDF",
        ),
    ];
    for (edit, why) in edits {
        let mut files = files.clone();
        edit(&mut files);
        refused(&packed(&files, &manifest), why);
    }

    let with = |key: &str, value: Value| {
        let mut manifest = manifest.clone();
        manifest[key] = value;
        packed(&files, &manifest)
    };
    refused(&with("version", 2.into()), "Update the app");
    refused(&with("format", "other".into()), "not an adventure pack");
    refused(&with("title", " ".into()), "title");
    refused(&with("title", "a\nb".into()), "title");
    refused(&with("packId", "../x".into()), "not valid");
    refused(&with("root", uuid(9).into()), "first page is missing");
    let first = &files[0];
    let entry = |sha: &str, len: usize| json!({"path": first.0, "bytes": len, "sha256": sha});
    refused(
        &with("files", json!([entry("x", first.1.len())])),
        "not in the pack's own list",
    );
    let mut listed: Vec<Value> = files
        .iter()
        .map(|(n, b)| json!({"path": n, "bytes": b.len(), "sha256": sha256(b)}))
        .collect();
    listed[0] = entry("00", first.1.len());
    refused(&with("files", json!(listed)), "is damaged or was changed");
    listed[0] = entry(&sha256(&first.1), 1);
    refused(&with("files", json!(listed)), "is damaged or was changed");
    listed[0] = json!({"path": inn.replace("inn", "gone"), "bytes": 1, "sha256": "x"});
    refused(&with("files", json!(listed)), "is missing from the pack");
    listed[0] = listed[1].clone();
    refused(&with("files", json!(listed)), "twice");
}

#[test]
fn a_zip_that_hides_anything_is_refused() {
    let (files, manifest) = good();
    let bytes = packed(&files, &manifest);
    let damaged = "not a complete adventure pack";
    for cut in [0, 10, bytes.len() / 2, bytes.len() - 1] {
        assert!(open(&bytes[..cut]).is_err());
    }
    let mut extra = bytes.clone();
    extra.push(0);
    refused(&extra, damaged);
    let mut front = b"MZ".to_vec();
    front.extend(&bytes);
    refused(&front, damaged);

    // A flipped bit anywhere is caught by the headers or a checksum.
    for at in (0..bytes.len()).step_by(bytes.len() / 60) {
        let mut one = bytes.clone();
        one[at] ^= 1;
        let harmless = open(&one).is_ok();
        // The ZIP's own dates and version numbers are never read.
        assert!(
            !harmless
                || one[at.saturating_sub(42)..at]
                    .windows(2)
                    .any(|w| w == b"PK"),
            "{at}"
        );
    }

    let find = |all: &[u8], mark: &[u8]| all.windows(mark.len()).position(|w| w == mark).unwrap();
    let central = find(&bytes, b"PK\x01\x02");
    let change = |at: usize, to: &[u8], why: &str| {
        let mut one = bytes.clone();
        one[at..at + to.len()].copy_from_slice(to);
        refused(&one, why);
    };
    change(central + 8, &[1, 0], damaged); // encrypted
    change(central + 10, &[8, 0], damaged); // compressed
    change(central + 24, &[0xff; 4], damaged); // a size it doesn't have
    change(central + 38, &[0, 0, 0xff, 0xa1], damaged); // a symbolic link
    change(central + 42, &[9, 0, 0, 0], damaged); // overlaps another entry
    change(30, b"x", damaged); // two names for one file

    // Two entries with one name.
    let mut twice = files.clone();
    let (a, b) = ("elements/location/inn.md", "elements/location/inm.md");
    let copy = text(&mut twice, a).clone();
    twice.push((b.into(), copy));
    let mut twice = packed(&twice, &manifest);
    while let Some(at) = twice.windows(b.len()).position(|w| w == b.as_bytes()) {
        twice[at..at + b.len()].copy_from_slice(a.as_bytes());
    }
    refused(&twice, "twice");

    // A real bomb: a small compressed file.
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for n in 0..=archive::MAX_FILES + 1 {
        zip.start_file(format!("elements/lore/{n}.md"), options)
            .unwrap();
    }
    refused(
        &zip.finish().unwrap().into_inner(),
        "larger than this app accepts",
    );
}

#[test]
fn players_get_nothing_from_a_pack_that_shares_itself() {
    let (mut files, manifest) = good();
    let table = table();
    let campaign = table.root().join("campaign.json");
    let mut meta: Value = serde_json::from_slice(&fs::read(&campaign).unwrap()).unwrap();
    meta["players"] = json!([{"id": "p1", "name": "Priya"}]);
    fs::write(&campaign, meta.to_string()).unwrap();
    table.reopen();
    for (name, bytes) in &mut files {
        if name.ends_with(".md") {
            swap(
                bytes,
                "\n---\n",
                "\nshared: true\naudience: [p1]\nauthor: Priya\nrelations: [x]\nunknown: y\nfog: {version: 1, published: true}\n---\n",
            );
        }
    }
    let ambush = text(&mut files, "dock-ambush.md");
    swap(
        ambush,
        "  id: '1'",
        "  id: '1'\n  showOnScreen: true\n  shared: true\n  audience: [p1]",
    );
    swap(
        text(&mut files, "map/dock.md"),
        "  id: p",
        "  id: p\n  shared: true",
    );
    let inn = text(&mut files, "inn.md");
    inn.extend(
        b"\n<script>alert(1)</script>\n\n![t](https://track.example/p.png) [run](javascript:x)\n",
    );
    let file = table.temp.path().join("hostile.zip");
    fs::write(&file, packed(&files, &manifest)).unwrap();
    let report = table.import(&file, PackChoices::default()).unwrap();
    let viewer = share::Viewer {
        name: "Priya",
        player_id: Some("p1"),
    };
    for viewer in [None, Some(&viewer)] {
        assert!(
            share::shared_summaries(&table.state, viewer)
                .unwrap()
                .is_empty()
        );
        assert!(
            share::shared_asset_paths(&table.state, viewer)
                .unwrap()
                .is_empty()
        );
        for id in &report.report.created {
            assert!(!matches!(
                share::shared_element(&table.state, id, viewer),
                Ok(Some(_))
            ));
        }
    }
    for id in &report.report.created {
        let page = table.state.read_element(id).unwrap();
        let text = fs::read_to_string(table.root().join(&page.meta.path)).unwrap();
        for key in [
            "audience",
            "author",
            "relations",
            "unknown",
            "fog",
            ": true",
        ] {
            assert!(!text.contains(key), "{key} in {text}");
        }
    }
    let inn = table.named("Inn");
    assert!(inn.body.contains("[t](https://track.example/p.png) run"));
    assert!(!inn.body.contains("!["), "a picture would be fetched");
    let told = format!("{:?}", report.report.unconverted);
    for what in [
        "became a link",
        "HTML",
        "Players know",
        "unknown data: audience",
    ] {
        assert!(told.contains(what), "{what} is not in {told}");
    }
}

#[test]
fn a_random_table_travels_with_the_session_that_rolls_on_it() {
    let (home, away) = (table(), table());
    let guard = home.page("creature", "Dock guard", json!({}), "Bored.");
    let spy = home.page("character", "Spy", json!({"role": "npc"}), "Hidden.");
    let rumours = home.page(
        "random-table",
        "Dockside rumours",
        json!({"shared": true, "invented": "x"}),
        &format!(
            "| Weight | Rumour |\n| --- | --- |\n| 3 | [A guard]({}) wants `2d6` gold |\n| 1 | [A spy \\| or two]({}) |\n",
            link(&guard),
            link(&spy)
        ),
    );
    let session = home.page(
        "session",
        "Arrival",
        json!({"status": "planned", "beats": []}),
        &format!("Roll on [Rumours]({}).", link(&rumours)),
    );
    let mut wanted = roots(&[&session]);
    wanted.include = vec![guard];
    let (file, _) = home.save(wanted, None, "table.zip");
    away.import(&file, PackChoices::default()).unwrap();
    let pages = away.state.list_elements().unwrap();
    let named = |name: &str| pages.iter().find(|p| p.meta.name == name).unwrap();
    let found = away
        .state
        .read_element(&named("Dockside rumours").meta.id)
        .unwrap();
    assert_eq!(found.meta.kind, "random-table");
    assert_eq!(json!(found.meta.extra), json!({"shared": false}));
    assert_eq!(
        found.body.trim(),
        format!(
            "| Weight | Rumour |\n| --- | --- |\n| 3 | [A guard]({}) wants `2d6` gold |\n| 1 | A spy \\| or two |",
            link(&named("Dock guard").meta.id)
        )
    );
}

#[test]
fn pages_whose_long_names_start_alike_all_travel() {
    let from = table();
    let long = "The very long tale of the harbour ".repeat(5);
    let names: Vec<String> = (1..=11).map(|n| format!("{long}{n}")).collect();
    let ids: Vec<String> = names
        .iter()
        .map(|name| from.page("location", name, json!({}), ""))
        .collect();
    let picked: Vec<&str> = ids.iter().map(String::as_str).collect();
    let (file, _) = from.save(roots(&picked), None, "long.zip");
    let to = table();
    let report = to.import(&file, PackChoices::default()).unwrap();
    assert_eq!(report.report.created.len(), 11);
    for name in &names {
        to.named(name);
    }
}

#[test]
fn a_page_left_out_on_import_becomes_words() {
    let from = table();
    let arc = adventure(&from);
    let (file, _) = from.save(roots(&[&arc]), None, "dock.zip");
    let to = table();
    let pack = Pack::open(&file, &mut quiet).unwrap();
    let (comparison, view) = review(&to.state, &pack).unwrap();
    let id = |name: &str| {
        view.view
            .pages
            .iter()
            .find(|p| p.name == name)
            .unwrap()
            .id
            .clone()
    };
    let choices = PackChoices {
        skip: vec![id("Dara"), id("Eel"), id("Dock")],
        ..Default::default()
    };
    let shown = preview(&pack, &comparison, &id("Smugglers"), &choices).unwrap();
    assert!(shown.contains("Find Dara with the [tide table]"));
    let report = import(&to.state, &to.id, &pack, &comparison, &choices, &mut quiet).unwrap();
    assert_eq!(report.report.created.len(), 5);
    let page = to.named("Smugglers");
    assert!(shown.ends_with(&page.body) && shown.contains(&page.links[0]));
    let fight = to.named("Dock ambush").meta.extra;
    assert!(!fight["battle"].as_object().unwrap().contains_key("map"));
    let eel = &fight["combatants"][0];
    assert_eq!(
        (&eel["name"], &eel["hpMax"], eel.get("element")),
        (&json!("Eel"), &json!(5), None)
    );
    // Its map picture is not copied for nothing.
    assert!(
        !contents(&to.root())
            .keys()
            .any(|n| n.starts_with("assets/maps/"))
    );
    assert!(
        to.import(
            &file,
            PackChoices {
                skip: view.view.pages.iter().map(|p| p.id.clone()).collect(),
                ..Default::default()
            }
        )
        .is_err()
    );
}

#[test]
fn an_import_that_stops_is_undone_or_finished() {
    let from = table();
    let (file, _) = from.save(staged(&from), None, "dock.zip");
    for crash in [false, true] {
        for at in 0.. {
            let to = table();
            let before = contents(&to.root());
            FAULT.set(Some((at, if crash { Fault::Crash } else { Fault::Error })));
            let result = to.import(&file, PackChoices::default());
            FAULT.set(None);
            if result.is_ok() {
                assert!(at > 10);
                break;
            }
            if crash {
                to.reopen();
                assert_eq!(to.state.list_elements().unwrap().len(), 8, "move {at}");
                assert_eq!(to.state.import_history().unwrap().imports.len(), 1);
                let scene = to.scenes().remove(0);
                let picture = scene.items[1].source_id.clone().unwrap();
                assert!(scenes::picture(&to.root(), &picture).is_ok());
                for track in &scene.tracks {
                    let (clip, cut) = (&track.clip_id, &track.cut_id);
                    standalone::recording(&to.state, &to.root(), clip, cut).unwrap();
                }
            } else {
                assert!(contents(&to.root()) == before, "move {at}");
            }
            assert!(staging(&to.root()).is_empty());
        }
    }
    let to = table();
    let pack = Pack::open(&file, &mut quiet).unwrap();
    let (comparison, _) = review(&to.state, &pack).unwrap();
    let before = contents(&to.root());
    let mut stop = |now: Progress| {
        if now.phase == Phase::Saving {
            return Err("Import cancelled.".to_owned());
        }
        Ok(())
    };
    let choices = PackChoices::default();
    assert!(import(&to.state, &to.id, &pack, &comparison, &choices, &mut stop).is_err());
    assert!(import(&to.state, "other", &pack, &comparison, &choices, &mut quiet).is_err());
    assert!(contents(&to.root()) == before);
    assert!(fs::read_dir(to.root().join(DIR)).unwrap().next().is_none());
}

#[test]
fn a_later_release_updates_only_what_the_gm_left_alone() {
    let from = table();
    let arc = adventure(&from);
    let (first, review_one) = from.save(roots(&[&arc]), None, "one.zip");
    let to = table();
    to.import(&first, PackChoices::default()).unwrap();
    let ids: BTreeMap<String, String> = to
        .state
        .list_elements()
        .unwrap()
        .into_iter()
        .map(|e| (e.meta.name, e.meta.id))
        .collect();

    // The author changes four pages, adds one and drops one.
    let new = from.page("item", "Lantern", json!({}), "Green light.");
    let tides = from.named("Tides").meta.id;
    from.edit(&arc, |p| {
        p.body = format!(
            "Second telling. [Dara]({}) [lamp]({})",
            link(&from.named("Dara").meta.id),
            link(&new)
        );
    });
    for name in ["Inn", "Eel", "Dara", "Dock ambush"] {
        from.edit(&from.named(name).meta.id, |p| {
            p.body = format!("{name}, second telling.")
        });
    }
    from.put(
        "assets/maps/old-dock-name.png",
        &sample(image::ImageFormat::Png),
    );
    let pack_id = review_one.view.pack_id.clone();
    let past = pack_export::past(&from.state).unwrap();
    assert_eq!(
        (past.len(), past[0].release, &past[0].pack_id),
        (1, 1, &pack_id)
    );
    let mut selection = past[0].selection.clone();
    selection.exclude.push(tides);
    let (second, review_two) = from.save(selection, Some(&pack_id), "two.zip");
    assert_eq!(
        (review_two.view.release, &review_two.view.pack_id),
        (2, &pack_id)
    );

    // Meanwhile the GM shares the Inn, edits the Eel and deletes Dara.
    to.edit(&ids["Inn"], |p| {
        p.extra
            .as_mut()
            .unwrap()
            .insert("shared".into(), true.into());
    });
    to.edit(&ids["Eel"], |p| p.body = "Mine.".into());
    to.state.delete_element(&ids["Dara"]).unwrap();
    let mine = to.named("Inn");

    let pack = Pack::open(&second, &mut quiet).unwrap();
    let (comparison, view) = review(&to.state, &pack).unwrap();
    assert_eq!(view.earlier.as_ref().unwrap().state, Earlier::Update);
    assert_eq!(view.gone, ["Tides"]);
    let state = |name: &str| {
        let page = view.view.pages.iter().find(|p| p.name == name).unwrap();
        view.states[&page.id]
    };
    assert_eq!(state("Lantern"), PageState::New);
    assert_eq!(state("Smugglers"), PageState::Changed);
    assert_eq!(state("Dock ambush"), PageState::Changed);
    assert_eq!(state("Night one"), PageState::Unchanged);
    assert_eq!(state("Inn"), PageState::Edited);
    assert_eq!(state("Eel"), PageState::Edited);
    assert_eq!(state("Dara"), PageState::Deleted);
    let report = import(
        &to.state,
        &to.id,
        &pack,
        &comparison,
        &PackChoices::default(),
        &mut quiet,
    )
    .unwrap();
    assert_eq!(
        (report.report.created.len(), report.report.updated.len()),
        (1, 2 + usize::from(state("Dock") == PageState::Changed))
    );
    assert_eq!(report.report.missing, ["Tides"]);
    let page = to.named("Smugglers");
    assert_eq!(page.meta.id, ids["Smugglers"]);
    assert!(
        page.body.trim().starts_with("Second telling. Dara [lamp]("),
        "{}",
        page.body
    );
    assert_eq!(page.links, [to.named("Lantern").meta.id]);
    assert_eq!(to.named("Inn").version, mine.version);
    assert_eq!(to.named("Eel").body.trim(), "Mine.");
    assert!(matches!(
        to.state.read_element(&ids["Dara"]),
        Err(StorageError::ElementNotFound(_))
    ));

    // Asked to, it replaces an edited page, which is private again.
    let from_three = from.named("Inn").meta.id;
    from.edit(&from_three, |p| p.body = "Third telling.".into());
    let selection = pack_export::past(&from.state).unwrap()[0].selection.clone();
    let (third, _) = from.save(selection, Some(&pack_id), "three.zip");
    let pack = Pack::open(&third, &mut quiet).unwrap();
    let (comparison, view) = review(&to.state, &pack).unwrap();
    let inn = view
        .view
        .pages
        .iter()
        .find(|p| p.name == "Inn")
        .unwrap()
        .id
        .clone();
    assert_eq!(view.states[&inn], PageState::Edited);
    let choices = PackChoices {
        replace: vec![inn],
        ..Default::default()
    };
    import(&to.state, &to.id, &pack, &comparison, &choices, &mut quiet).unwrap();
    let inn = to.named("Inn");
    assert_eq!(
        (&*inn.meta.id, inn.body.trim()),
        (&*ids["Inn"], "Third telling.")
    );
    assert_eq!(inn.meta.extra["shared"], false);

    // The first release is now an older one, and a copy stands on its own.
    let pack = Pack::open(&first, &mut quiet).unwrap();
    let (_, view) = review(&to.state, &pack).unwrap();
    assert_eq!(view.earlier.unwrap().state, Earlier::Older);
    assert_eq!(to.state.import_history().unwrap().imports.len(), 1);
    let copy = PackChoices {
        copy: true,
        ..Default::default()
    };
    assert_eq!(to.import(&first, copy).unwrap().report.created.len(), 8);
    assert_eq!(to.state.import_history().unwrap().imports.len(), 2);
}
