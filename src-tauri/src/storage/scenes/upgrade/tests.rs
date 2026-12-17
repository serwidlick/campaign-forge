use super::*;

const NOTES: &str = "\r\n\r\n# Private GM note\n---\n🗝  \r\nNo final newline";

fn id(number: u128) -> String {
    Uuid::from_u128(number).to_string()
}

fn raw(header: &Value) -> Vec<u8> {
    document(header, NOTES).unwrap().into_bytes()
}

fn scene(version: u32) -> Value {
    json!({
        "version":version, "name":"Coast", "id":id(1), "canvas":[16,9], "order":1,
        "items":[{"id":id(2),"kind":"map","sourceId":"island","fit":"cover",
            "rect":[0,0,1,1],"custom":{"key":"keep"}}],
        "extra":{"future":[1,2,3]}
    })
}

fn track(number: u128, kind: &str) -> Value {
    json!({
        "id":id(number),"clipId":id(500+number),"cutId":id(700+number),
        "kind":kind,"name":"Surf","level":0.5,"pan":-0.1,"muted":false,
        "manual":false,"loop":true,"loopStartMs":120,"loopEndMs":500,
        "fadeInMs":100,"fadeOutMs":200,"delayMs":345,"continueOnShow":true,
        "extra":"private"
    })
}

fn cue(number: u128, kind: &str) -> Value {
    json!({"id":id(number),"name":"Weather","color":"#456789","kind":kind,
           "durationMs":5000,"trackId":id(4)})
}

fn convert(kind: Kind, header: &Value) -> Value {
    let input = raw(header);
    assert!(read_current(kind, &input).is_err());
    let first = inspect(kind, &input).unwrap();
    assert_eq!(first.id, id(1));
    assert_eq!(inspect(kind, &input).unwrap().converted, first.converted);
    let output = first.converted.unwrap();
    read_current(kind, &output).unwrap();
    assert!(inspect(kind, &output).unwrap().converted.is_none());
    let (header, body) = parse(&output).unwrap();
    assert_eq!(body.as_bytes(), NOTES.as_bytes());
    assert_eq!(header["version"], kind.version());
    serde_json::to_value(header).unwrap()
}

#[test]
fn only_offline_conversion_reads_prior_scenes_and_preserves_their_content() {
    let recipes: Value =
        serde_json::from_str(include_str!("../../../../../tests/effect-recipes.json")).unwrap();
    for version in 1..=12 {
        let mut source = scene(version);
        if version >= 2 {
            source["items"][0]["frameLocked"] = json!(true);
            source["items"][0]["annotations"] =
                json!({"pins":true,"routes":false,"territories":true});
            source["items"].as_array_mut().unwrap().push(json!({
                "id":id(3),"kind":"battle","sourceId":"encounter-a","fit":"contain",
                "rect":[0,0,1,1],"annotations":false
            }));
        }
        if version >= 3 {
            source["tracks"] = json!([track(4, "effect")]);
            source["tracks"][0]["loop"] = json!(false);
        }
        if version >= 4 {
            source["audioGroups"] = json!([{"id":id(5),"name":"SFX","mode":"cues",
                "level":0.2,"duckMusic":true,"continueOnShow":true,"extra":"secret"}]);
            source["tracks"][0]["groupId"] = json!(id(5));
            source["tracks"][0]["loop"] = json!(true); // Dormant in Cues.
            source["tracks"][0]["delayMs"] = json!(0);
        }
        let mut visual = match version {
            1..=4 => Value::Null,
            5 => {
                let mut v = cue(6, "edge");
                v["icon"] = json!("bell");
                v
            }
            6 => cue(6, "rain"),
            7 => {
                let mut v = cue(6, "thunder");
                v["strength"] = json!(42);
                v
            }
            8 => cue(6, "waves"),
            _ => {
                let mut v = cue(6, "atmosphere");
                v["recipe"] = recipes["valid"][(version - 9).min(2) as usize].clone();
                v["recipe"]["metadata"] = json!({"keep":true});
                v["recipe"]["layers"][0]["x-private"] = json!("GM");
                if version >= 11 {
                    v["sourceId"] = json!(id(50));
                }
                v
            }
        };
        if version == 12 {
            source["visualCueGroups"] = json!([{"id":id(7),"name":"Storm","mode":"together"}]);
            visual["groupId"] = json!(id(7));
        }
        if version >= 5 {
            source["visualCues"] = json!([visual]);
            if version >= 9 {
                // Drawing IDs belong to a single recipe, including copied cues.
                let mut copy = visual;
                copy["id"] = json!(id(8));
                source["visualCues"].as_array_mut().unwrap().push(copy);
            }
        }
        let result = convert(Kind::Scene, &source);
        let mut expected = source;
        expected["version"] = json!(SCENE_VERSION);
        if version == 1 {
            expected["items"][0]["annotations"] = json!(MapAnnotations::default());
        } else {
            expected["items"][1]["annotations"] = json!(MapAnnotations::default());
        }
        if version == 3 {
            assert_eq!(result["audioGroups"][0]["mode"], "cues");
            expected["audioGroups"] = result["audioGroups"].clone();
            expected["tracks"][0]["groupId"] = result["audioGroups"][0]["id"].clone();
        }
        if version >= 3 {
            expected["tracks"][0]["lowerDuringCues"] = json!(false);
        }
        assert_eq!(result, expected, "version {version}");
    }
}

#[test]
fn v2_templates_keep_all_layout_fields_in_an_offline_copy() {
    let mut item = scene(13)["items"][0].take();
    item["transparent"] = json!(true);
    item["annotations"] = json!(MapAnnotations::default());
    item.as_object_mut().unwrap().remove("sourceId");
    let template = json!({"id":id(1),"version":2,"name":"Harbour","data":{"kind":"template","canvas":[9,16],"slots":[item]}});
    let updated = convert(Kind::Template, &template);
    assert_eq!(updated["data"], template["data"]);
}

#[test]
fn offline_conversion_fills_missing_cue_levels_and_preserves_explicit_choices() {
    let mut source = scene(3);
    source["tracks"] = json!([
        track(3, "music"),
        track(4, "ambience"),
        track(5, "music"),
        track(6, "effect")
    ]);
    source["tracks"][2]["lowerDuringCues"] = json!(false);
    source["tracks"][3]["lowerDuringCues"] = json!(true);
    let current = convert(Kind::Scene, &source);
    for (i, expected) in [true, false, false, true].into_iter().enumerate() {
        assert_eq!(current["tracks"][i]["lowerDuringCues"], expected);
    }
    // A pre-release v13 file may already use groups and explicit repeats.
    let mut early = current.clone();
    early["version"] = json!(13);
    for i in [0, 1] {
        early["tracks"][i]
            .as_object_mut()
            .unwrap()
            .remove("lowerDuringCues");
    }
    assert_eq!(convert(Kind::Scene, &early), current);
    for bad in [Value::Null, json!("false"), json!(1)] {
        early["tracks"][1]["lowerDuringCues"] = bad;
        assert!(inspect(Kind::Scene, &raw(&early)).is_err());
    }
}

#[test]
fn offline_upgrade_rejects_cues_that_postdate_their_source_file() {
    let mut rain = cue(6, "rain");
    rain["strength"] = json!(50);
    for (version, visual) in [
        (5, cue(6, "mist")),
        (6, rain),
        (6, cue(6, "thunder")),
        (7, cue(6, "waves")),
        (12, cue(6, "future")),
    ] {
        let mut source = scene(version);
        source["visualCues"] = json!([visual]);
        assert!(
            matches!(inspect(Kind::Scene, &raw(&source)), Err(reason) if reason.contains("Visual cues do not match"))
        );
    }
}

#[test]
fn ungrouped_soundtrack_manual_loops_and_video_follow_effective_playback() {
    for (saved, mode, repeat) in [
        ("together", "together", false),
        ("playlist", "playlist", false),
        ("repeatPlaylist", "playlist", true),
    ] {
        let mut source = scene(3);
        source["audioMode"] = json!(saved);
        source["tracks"] = json!([
            track(3, "dialogue"),
            track(4, "effect"),
            track(5, "music"),
            track(6, "ambience"),
            track(7, "music"),
            track(8, "effect"),
            track(9, "video"),
            track(10, "video")
        ]);
        source["tracks"][2]["muted"] = json!(true);
        source["tracks"][4]["manual"] = json!(true);
        source["tracks"][5]["overlap"] = json!(true);
        for i in [6, 7] {
            source["tracks"][i]["video"] = json!({"hidden":i==6,"locked":true,"audio":i==7,
                "rect":[0,0,1,1],"fit":"contain","rate":1.5,"end":"hold","posterMs":320});
        }
        let result = convert(Kind::Scene, &source);
        let groups = &result["audioGroups"];
        assert_eq!(groups.as_array().unwrap().len(), 2);
        assert_eq!(groups[0]["mode"], mode);
        assert_eq!(groups[0]["repeat"], repeat);
        assert_eq!(groups[1]["mode"], "cues");
        assert_eq!(groups[1]["repeat"], false);
        assert!(result.get("audioMode").is_none());
        let mut expected = source["tracks"].clone();
        for (i, row) in expected.as_array_mut().unwrap().iter_mut().enumerate() {
            row["lowerDuringCues"] = json!(matches!(i, 2 | 4));
        }
        for i in [0, 2, 3] {
            expected[i]["groupId"] = groups[0]["id"].clone();
        }
        for i in [1, 4, 5] {
            expected[i]["groupId"] = groups[1]["id"].clone();
        }
        for i in [1, 4] {
            expected[i]["repeatUntilStopped"] = json!(true);
        }
        assert_eq!(result["tracks"], expected);
        // Force the first deterministic group ID to collide with a real layer.
        source["items"][0]["id"] = groups[0]["id"].clone();
        let retry = convert(Kind::Scene, &source);
        assert_ne!(retry["audioGroups"][0]["id"], groups[0]["id"]);
        assert_eq!(retry["items"][0]["id"], groups[0]["id"]);
    }
}

#[test]
fn visibility_expands_only_unambiguous_values_in_scenes_and_templates() {
    for (input, expected) in [
        (None, json!(MapAnnotations::default())),
        (Some(json!(false)), json!(MapAnnotations::default())),
        (Some(json!(true)), json!(MapAnnotations::all(true))),
        (
            Some(json!({"pins":true,"routes":true,"territories":false})),
            json!({"pins":true,"routes":true,"territories":false}),
        ),
    ] {
        let mut layout = scene(1);
        let item = &mut layout["items"][0];
        item["transparent"] = json!(false);
        if let Some(value) = input {
            item["annotations"] = value;
        }
        let template = json!({"id":id(1),"version":1,"name":"Private","data":{"kind":"template","canvas":[16,9],"slots":[item]}});
        let updated = convert(Kind::Template, &template);
        let converted = convert(Kind::Scene, &layout);
        assert_eq!(updated["data"]["slots"], converted["items"]);
        assert_eq!(converted["items"][0]["annotations"], expected);
        for invalid in [
            Value::Null,
            json!("on"),
            json!([true, false, true]),
            json!({"pins":true}),
            json!({"pins":true,"routes":false,"territories":true,"unknown":true}),
        ] {
            let mut bad = template.clone();
            bad["data"]["slots"][0]["annotations"] = invalid.clone();
            assert!(inspect(Kind::Template, &raw(&bad)).is_err());
            layout["items"][0]["annotations"] = invalid;
            assert!(inspect(Kind::Scene, &raw(&layout)).is_err());
        }
    }
}

#[test]
fn no_ambiguous_groups_or_unsupported_versions_are_repaired_silently() {
    let mut old = scene(3);
    old["tracks"] = json!([track(3, "effect")]);
    for (key, value) in [
        ("repeatUntilStopped", json!(true)),
        ("groupId", json!(id(12))),
        ("cueEvent", json!("show")),
        ("id", json!(id(2))),
    ] {
        let mut bad = old.clone();
        bad["tracks"][0][key] = value;
        assert!(inspect(Kind::Scene, &raw(&bad)).is_err());
    }
    for version in [0, 1, 2, SCENE_VERSION, SCENE_VERSION + 1] {
        let mut bad = old.clone();
        bad["version"] = json!(version);
        assert!(inspect(Kind::Scene, &raw(&bad)).is_err());
    }
    let current = convert(Kind::Scene, &old);
    for (key, value) in [
        ("cueEvent", json!("show")),
        ("overlap", json!(true)),
        ("groupId", Value::Null),
    ] {
        let mut bad = current.clone();
        bad["tracks"][0][key] = value;
        assert!(read_current(Kind::Scene, &raw(&bad)).is_err());
    }
    let mut bad = current.clone();
    bad["audioGroups"][0]["mode"] = json!("together");
    assert!(read_current(Kind::Scene, &raw(&bad)).is_err());
    for mode in [json!("together"), Value::Null] {
        let mut bad = current.clone();
        bad["audioMode"] = mode;
        assert!(inspect(Kind::Scene, &raw(&bad)).is_err());
    }
    let mut bad = current;
    bad["items"][0]["annotations"] = json!(false);
    assert!(inspect(Kind::Scene, &raw(&bad)).is_err());
}

#[test]
fn conversion_enforces_all_collection_limits() {
    let mut source = scene(12);
    let tracks: Vec<_> = (10..26)
        .map(|n| {
            let mut row = track(n, "music");
            row["lowerDuringCues"] = json!(true);
            row["groupId"] = json!(id(100 + n));
            row
        })
        .collect();
    let groups: Vec<_> = (10..26).map(|n| json!({"id":id(100+n),"name":"Music","mode":"playlist","repeat":true,"shuffle":true})).collect();
    let cues: Vec<_> = (40..52)
        .map(|n| {
            let mut row = cue(n, "waves");
            row["groupId"] = json!(id(200 + n));
            row
        })
        .collect();
    let visuals: Vec<_> = (40..52)
        .map(|n| json!({"id":id(200+n),"name":format!("Water {n}"),"mode":"individual"}))
        .collect();
    source["tracks"] = json!(tracks);
    source["audioGroups"] = json!(groups);
    source["visualCues"] = json!(cues);
    source["visualCueGroups"] = json!(visuals);
    let result = convert(Kind::Scene, &source);
    for key in ["tracks", "audioGroups", "visualCues", "visualCueGroups"] {
        assert_eq!(result[key], source[key]);
        let mut extra = source[key][0].clone();
        extra["id"] = json!(id(9999));
        extra["name"] = json!("Extra");
        let mut bad = source.clone();
        bad[key].as_array_mut().unwrap().push(extra);
        assert!(inspect(Kind::Scene, &raw(&bad)).is_err(), "{key}");
    }
}

#[test]
fn first_edit_and_restore_preserve_converted_manual_repeat_and_its_explicit_removal() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(dir.path().display().to_string(), "Island".into(), None)
        .unwrap();
    let mut source = scene(3);
    source["tracks"] = json!([track(4, "effect")]);
    let converted = inspect(Kind::Scene, &raw(&source))
        .unwrap()
        .converted
        .unwrap();
    let path = folder(dir.path(), SCENES, true).unwrap().join("storm.md");
    // A synced legacy file that arrives after preflight must not be rewritten.
    fs::write(&path, raw(&source)).unwrap();
    assert!(read_scene(&state, &id(1)).unwrap_err().contains("upgrade"));
    let draft = parse(&converted).unwrap().0;
    assert!(command(&state, json!({"action":"save","scene":draft})).is_err());
    assert_eq!(fs::read(&path).unwrap(), raw(&source));
    fs::write(&path, converted).unwrap();
    let mut loaded = read_scene(&state, &id(1)).unwrap();
    assert!(loaded.tracks[0].repeat_until_stopped);
    loaded.name = "Renamed".into();
    let saved = command(&state, json!({"action":"save","scene":loaded})).unwrap();
    for action in ["delete", "restore"] {
        let moved = command(
            &state,
            json!({"action":action,"id":id(1),"revision":saved["revision"]}),
        )
        .unwrap();
        assert_eq!(moved, saved);
    }
    let mut restored = read_scene(&state, &id(1)).unwrap();
    assert_eq!(restored.audio_groups, loaded.audio_groups);
    assert_eq!(restored.tracks, loaded.tracks);
    restored.tracks[0].repeat_until_stopped = false;
    command(&state, json!({"action":"save","scene":restored})).unwrap();
    let bytes = fs::read(&path).unwrap();
    let (updated, notes) = parse(&bytes).unwrap();
    assert_eq!(notes, NOTES);
    assert_eq!(updated["tracks"][0]["extra"], "private");
    assert!(updated["tracks"][0].get("repeatUntilStopped").is_none());
    assert!(!read_scene(&state, &id(1)).unwrap().tracks[0].repeat_until_stopped);
}

#[cfg(desktop)]
fn put(root: &Path, file: &str, data: &Value) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, raw(data)).unwrap();
}

#[cfg(desktop)]
#[test]
fn reference_check_reads_current_staged_files_without_granting_or_relinking() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut source = scene(12);
    let sounds = json!(clips::built_in_sounds());
    source["tracks"] = json!([track(4, "effect")]);
    source["tracks"][0]["clipId"] = sounds[0]["id"].clone();
    source["tracks"][0]["cutId"] = sounds[0]["cuts"][0]["id"].clone();
    source["tracks"][0]["loop"] = json!(false);
    source["tracks"][0]["delayMs"] = json!(0);
    source["visualCues"] = json!([cue(6, "rain")]);
    let scene = convert(Kind::Scene, &source);
    put(root, "scenes/active.md", &scene);
    let page = json!({"id":"session","type":"session","name":"island","createdAt":"now","updatedAt":"now",
        "beats":[{"id":"arrival","title":"missing-beat"}]});
    put(root, "elements/session/day.md", &page);
    let playlist = json!({"id":id(10),"name":"Queue","version":1,"data":{"kind":"playlist","cues":[
        {"id":id(11),"note":"","sceneId":id(1),"sessionId":"session","beatId":"arrival"},
        {"id":id(12),"note":"","sceneId":id(1),"sessionId":"session","beatId":"missing-beat"},
        {"id":id(13),"note":"","sceneId":id(50),"sessionId":"missing-session"}
    ]}});
    put(root, "scenes/playlists/queue.md", &playlist);
    put(
        root,
        "scenes/collections/starred.md",
        &json!({"id":id(14),"name":"Stars","version":1,
        "data":{"kind":"collection","favourites":true,"scenes":[id(1),id(50)]}}),
    );
    put(
        root,
        "scenes/bookmarks/map.md",
        &json!({"id":id(15),"name":"View","version":1,
        "data":{"kind":"bookmark","mapId":"island","imageDigest":"a".repeat(64),"view":{"center":[0.5,0.5],"zoom":2}}}),
    );
    let recipes: Value =
        serde_json::from_str(include_str!("../../../../../tests/effect-recipes.json")).unwrap();
    put(
        root,
        "scenes/effects/archive.md",
        &json!({"id":id(16),"name":"Ash","version":1,"archived":true,
        "artworkId":id(80),"data":{"kind":"atmosphere","recipe":recipes["valid"][2],"color":"#aabbcc"}}),
    );
    let pack = format!("scenes/effects/packs/{}/mist.md", id(90));
    put(
        root,
        &pack,
        &json!({"id":id(17),"name":"Mist","version":1,"data":{"kind":"mist","color":"#ccddee"}}),
    );
    put(
        root,
        "scenes/effects/favourites.md",
        &json!({"version":1,"ids":["rain",id(16),id(17),id(18)]}),
    );
    let warnings = check_references(root).unwrap();
    assert_eq!(warnings.len(), 8, "{warnings:?}");
    for message in [
        "missing map source island",
        "missing beat session/missing-beat",
        "missing session missing-session",
        "Playlist ",
        "Collection ",
        "Bookmark ",
        "missing artwork",
        "missing effect",
    ] {
        assert!(
            warnings.iter().any(|line| line.contains(message)),
            "{message}: {warnings:?}"
        );
    }
    assert_eq!(
        fs::read(root.join("elements/session/day.md")).unwrap(),
        raw(&page)
    );
    assert_eq!(
        fs::read(root.join("scenes/playlists/queue.md")).unwrap(),
        raw(&playlist)
    );
    assert_eq!(
        fs::read(root.join("scenes/active.md")).unwrap(),
        raw(&scene)
    );
    assert!(!root.join("campaign.json").exists());
    assert!(!root.join(RECORDS).exists());
    assert_eq!(check_references(root).unwrap(), warnings);
    // A duplicated effect ID across a pack and personal effects is ambiguous.
    fs::copy(root.join(pack), root.join("scenes/effects/duplicate.md")).unwrap();
    assert!(
        check_references(root)
            .unwrap_err()
            .contains("Multiple effect files")
    );
}

#[cfg(desktop)]
#[test]
fn reference_check_rejects_unreadable_records_and_duplicate_link_targets() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let file = "scenes/playlists/night.md";
    let mut record = json!({"id":id(1),"name":"Night","version":99,"data":{"kind":"playlist","cues":[
        {"id":id(2),"note":"","sceneId":id(3),"sessionId":"session","beatId":"a"}]}});
    put(root, file, &record);
    assert!(check_references(root).unwrap_err().contains("night.md"));
    record["version"] = json!(1);
    put(root, file, &record);
    put(
        root,
        "elements/session/day.md",
        &json!({"id":"session","type":"session","name":"Day","createdAt":"now","updatedAt":"now",
        "beats":[{"id":"a"},{"id":"a"}]}),
    );
    assert!(
        check_references(root)
            .unwrap_err()
            .contains("Duplicate reference ID")
    );
}
