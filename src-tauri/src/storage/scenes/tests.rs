#[cfg(desktop)]
#[path = "tests/clips.rs"]
mod clip_imports;
mod references;
mod visual;
use super::*;
use base64::prelude::*;
use std::io::Cursor;
use std::sync::Arc;
use tempfile::TempDir;
use tiny_skia::Pixmap;

fn setup() -> (TempDir, AppState, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = dir.path().join("campaign");
    state
        .create_campaign(root.to_str().unwrap().into(), "The coast".into(), None)
        .unwrap();
    (dir, state, root)
}

fn draft() -> Value {
    json!({
        "id": "", "version": LATEST_SCENE_VERSION, "name": "The Lantern Inn", "canvas": [16,9], "order": 1.5,
        "notes": "\r\n\n# Secret\n\n---\n\nA **clue** with no final newline",
        "items": [
            { "id": Uuid::new_v4().to_string(), "kind":"map", "sourceId": Uuid::new_v4().to_string(),
               "rect":[0,0,0.7,1], "fit":"contain", "annotations":MapAnnotations::default(), "view":{"center":[0.5,0.5], "zoom":1} },
            { "id": Uuid::new_v4().to_string(), "kind":"text", "text":"Welcome!",
              "rect":[0.7,0,0.3,1], "fit":"contain", "annotations":MapAnnotations::default(), "hidden": true },
        ]
    })
}

fn save_scene(state: &AppState, scene: &Value) -> Result<Value, String> {
    command(state, json!({"action":"save", "scene":scene}))
}

#[test]
fn saved_counters_clear_their_state_on_replacement_and_reject_invalid_values() {
    let (_dir, state, _root) = setup();
    for (kind, key, valid, bad) in [
        ("countdown", "durationSeconds", json!(91), json!(3601)),
        ("countdown", "countdownNumber", json!(2), json!(17)),
        (
            "progress",
            "progress",
            json!({"value":2,"total":8}),
            json!({"value":7,"total":1}),
        ),
        (
            "dice",
            "dice",
            json!({"sides":6,"values":[5,1]}),
            json!({"sides":6,"values":[7]}),
        ),
        ("initiative", "compact", json!(true), json!("yes")),
    ] {
        let mut scene = draft();
        let layer = &mut scene["items"][1];
        layer["kind"] = json!(kind);
        layer["frameLocked"] = json!(true);
        layer["text"] = Value::Null;
        layer[key] = bad;
        assert!(save_scene(&state, &scene).is_err());
        scene["items"][1][key] = valid.clone();
        let mut saved = save_scene(&state, &scene).unwrap();
        assert_eq!(saved["items"][1][key], valid);
        saved["items"][1]["kind"] = json!("text");
        saved["items"][1].as_object_mut().unwrap().remove(key);
        saved["items"][1]["text"] = json!("Replacement");
        let clean = save_scene(&state, &saved).unwrap();
        assert!(clean["items"][1].get(key).is_none());
        assert_eq!(clean["items"][1]["frameLocked"], true);
        assert_eq!(clean["notes"], scene["notes"]);
    }
}

#[test]
fn hidden_clocks_reserve_their_numbers() {
    let (_dir, state, _) = setup();
    let mut scene = draft();
    for item in scene["items"].as_array_mut().unwrap() {
        item["kind"] = json!("countdown");
        item["text"] = Value::Null;
        item["sourceId"] = Value::Null;
        item["view"] = Value::Null;
        item["countdownNumber"] = json!(2);
    }
    assert!(save_scene(&state, &scene).is_err());
    scene["items"][1]["countdownNumber"] = json!(1);
    let saved = save_scene(&state, &scene).unwrap();
    assert_eq!(library(&state)["scenes"][0]["items"], saved["items"]);
}

fn mixed_draft() -> Value {
    let mut scene = draft();
    scene["master"] = json!(0.6);
    scene["crossfadeMs"] = json!(800);
    let track = |kind: &str| {
        json!({
            "id":Uuid::new_v4().to_string(),"clipId":Uuid::new_v4().to_string(),"cutId":Uuid::new_v4().to_string(),
            "kind":kind,"lowerDuringCues":kind == "music","name":"The harbour","level":0.5,"pan":-0.4,"muted":false,
            "manual":false,"loop":true,"loopStartMs":120,"loopEndMs":500,
            "fadeInMs":100,"fadeOutMs":200,"delayMs":0,"continueOnShow":true
        })
    };
    let mut video = track("video");
    video["video"] = json!({
        "rect":[0.1,0.2,0.4,0.8],"fit":"cover","hidden":false,"locked":true,
        "rate":1.5,"posterMs":120,"end":"poster","audio":false
    });
    scene["tracks"] = json!([track("ambience"), video]);
    let group = Uuid::new_v4().to_string();
    scene["audioGroups"] = json!([{"id":group,"mode":"together","name":"Weather"}]);
    scene["tracks"][0]["groupId"] = json!(group);
    scene
}

#[test]
fn mix_survives_reordering_and_clears_removed_settings_without_losing_notes() {
    let (_dir, state, root) = setup();
    let save = |scene: &Value| command(&state, json!({"action":"save","scene":scene}));
    let first = save(&mixed_draft()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let mut entry = layout(path.clone(), None).unwrap().unwrap();
    entry.header["tracks"][0]["mood"] = "tense".into();
    entry.header["tracks"][1]["video"]["future"] = "retain".into();
    fs::write(&path, document(&entry.header, &entry.scene.notes).unwrap()).unwrap();
    assert!(save(&first).unwrap_err().starts_with("conflict:"));
    let list = || command(&state, json!({"action":"list"})).unwrap();
    let mut changed = list()["scenes"][0].clone();
    assert_eq!(changed["tracks"], first["tracks"]);
    changed["tracks"].as_array_mut().unwrap().reverse();
    for key in ["loopStartMs", "loopEndMs", "continueOnShow"] {
        changed["tracks"][1].as_object_mut().unwrap().remove(key);
    }
    let mut saved = save(&changed).unwrap();
    assert_eq!(list()["scenes"][0], saved);
    let after = layout(path.clone(), None).unwrap().unwrap();
    assert_eq!(after.header["tracks"][0]["video"]["future"], "retain");
    assert_eq!(after.header["tracks"][1]["mood"], "tense");
    assert_eq!(after.scene.notes, draft()["notes"]);
    for key in ["tracks", "master", "crossfadeMs"] {
        saved.as_object_mut().unwrap().remove(key);
    }
    let cleared = save(&saved).unwrap();
    assert_eq!(list()["scenes"][0], cleared);
    let after = layout(path, None).unwrap().unwrap();
    for key in ["tracks", "master", "crossfadeMs"] {
        assert!(after.header.get(key).is_none());
    }
}

#[test]
fn grouped_mix_preserves_custom_metadata_and_requires_complete_groups() {
    let (_dir, state, root) = setup();
    let call = |input| command(&state, input);
    let save = |scene: &Value| call(json!({"action":"save","scene":scene}));
    let mut scene = mixed_draft();
    let music = Uuid::new_v4().to_string();
    let atmosphere = Uuid::new_v4().to_string();
    scene["audioGroups"] = json!([
        {"id":music,"name":"Road","mode":"playlist","level":0.65,"repeat":true,"shuffle":true},
        {"id":atmosphere,"name":"Weather","mode":"together"}
    ]);
    scene["tracks"][0]["groupId"] = json!(atmosphere);
    for (field, invalid) in [
        ("groupId", json!(Uuid::new_v4().to_string())),
        ("groupId", Value::Null),
        ("cueEvent", json!("unknown")),
        ("loopGapMs", json!([1000, 2000])), // custom loop points
    ] {
        let mut missing = scene.clone();
        missing["tracks"][0][field] = invalid;
        assert!(save(&missing).is_err());
    }
    let mut movie = scene.clone();
    movie["tracks"][1]["groupId"] = json!(music);
    assert!(save(&movie).is_err());
    scene["tracks"][0]["loopStartMs"] = Value::Null;
    scene["tracks"][0]["loopEndMs"] = Value::Null;
    for range in [[0, 2000], [3000, 2000], [1000, 3_600_001]] {
        scene["tracks"][0]["loopGapMs"] = json!(range);
        assert!(save(&scene).is_err());
    }
    scene["tracks"][0]["loopGapMs"] = json!([2000, 5000]);
    scene["tracks"][0]["cueEvent"] = json!("turn");
    for (key, value) in [
        ("id", json!(atmosphere)),
        ("level", json!(1.5)),
        ("mode", json!("invalid")),
        ("name", json!(" ")),
    ] {
        let mut bad = scene.clone();
        bad["audioGroups"][0][key] = value;
        assert!(save(&bad).is_err());
    }
    let first = save(&scene).unwrap();
    assert_eq!(first["audioGroups"][1]["level"], 1.);
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let mut entry = layout(path.clone(), None).unwrap().unwrap();
    entry.header["audioGroups"][1]["weather"] = "showers".into();
    fs::write(&path, document(&entry.header, &entry.scene.notes).unwrap()).unwrap();
    let mut list = call(json!({"action":"list"})).unwrap();
    let mut changed = list["scenes"][0].take();
    let mut old = changed.clone();
    old["version"] = json!(3);
    old.as_object_mut().unwrap().remove("audioGroups");
    old["tracks"][0].as_object_mut().unwrap().remove("groupId");
    assert!(command(&state, json!({"action":"save","scene":old})).is_err());
    changed["audioGroups"].as_array_mut().unwrap().reverse();
    let mut saved = save(&changed).unwrap();
    let entry = layout(path.clone(), None).unwrap().unwrap();
    assert_eq!(entry.header["audioGroups"][0]["weather"], "showers");
    assert_eq!(entry.scene.tracks[0].loop_gap_ms, Some([2000, 5000]));
    assert_eq!(entry.scene.tracks[0].cue_event, Some(CueEvent::Turn));
    assert_eq!(entry.scene.notes, scene["notes"]);
    for field in ["loopGapMs", "cueEvent"] {
        saved["tracks"][0].as_object_mut().unwrap().remove(field);
    }
    let mut saved = save(&saved).unwrap();
    let entry = layout(path.clone(), None).unwrap().unwrap();
    for field in ["loopGapMs", "cueEvent"] {
        assert!(entry.header["tracks"][0].get(field).is_none());
    }
    saved["audioGroups"] = json!([]);
    assert!(save(&saved).is_err());
    saved["tracks"].as_array_mut().unwrap().remove(0);
    save(&saved).unwrap();
    let entry = layout(path, None).unwrap().unwrap();
    assert!(entry.header.get("audioGroups").is_none());
    for field in ["groupId", "loopGapMs", "cueEvent"] {
        assert!(entry.header["tracks"][0].get(field).is_none());
    }
}

#[test]
fn loop_pauses_and_lowering_during_cues_are_track_settings_for_any_recording() {
    let (_dir, state, root) = setup();
    let save = |scene: &Value| command(&state, json!({"action":"save","scene":scene}));
    let mut scene = mixed_draft();
    let group = Uuid::new_v4().to_string();
    scene["audioGroups"] = json!([{"id":group,"name":"Weather","mode":"together"}]);
    let track = &mut scene["tracks"][0];
    track["kind"] = json!("music");
    track["groupId"] = json!(group);
    track["lowerDuringCues"] = json!(true);
    let mut missing = scene.clone();
    missing["tracks"][0]
        .as_object_mut()
        .unwrap()
        .remove("lowerDuringCues");
    assert!(save(&missing).is_err());
    let track = &mut scene["tracks"][0];
    track["loopStartMs"] = Value::Null;
    track["loopEndMs"] = Value::Null;
    track["loopGapMs"] = json!([2000, 5000]);
    let mut saved = save(&scene).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let entry = layout(path.clone(), None).unwrap().unwrap();
    assert_eq!(entry.scene.tracks[0].loop_gap_ms, Some([2000, 5000]));
    assert_eq!(entry.header["tracks"][0]["lowerDuringCues"], true);
    assert!(entry.scene.tracks[0].lower_during_cues);
    saved["tracks"][0]["lowerDuringCues"] = json!(false);
    saved["tracks"][1]["lowerDuringCues"] = json!(true);
    save(&saved).unwrap();
    let entry = layout(path, None).unwrap().unwrap();
    assert_eq!(entry.header["tracks"][0]["lowerDuringCues"], false);
    assert!(!entry.scene.tracks[0].lower_during_cues);
    assert!(entry.scene.tracks[1].lower_during_cues);
}

#[test]
fn audio_playlists_round_trip_with_track_defaults_and_no_scene_wide_mode() {
    let (_dir, state, root) = setup();
    let mut scene = mixed_draft();
    for mode in [
        json!("shuffle"),
        json!("playlist"),
        json!("together"),
        Value::Null,
    ] {
        scene["audioMode"] = mode;
        assert!(save_scene(&state, &scene).is_err());
    }
    scene.as_object_mut().unwrap().remove("audioMode");
    scene["audioGroups"][0]["mode"] = json!("playlist");
    let mut saved = save_scene(&state, &scene).unwrap();
    assert_eq!(library(&state)["scenes"][0], saved);
    saved["audioGroups"][0]["repeat"] = json!(true);
    let repeating = save_scene(&state, &saved).unwrap();
    for action in ["delete", "restore"] {
        let input = json!({"action":action,"id":repeating["id"],"revision":repeating["revision"]});
        assert_eq!(command(&state, input).unwrap(), repeating);
    }
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let entry = layout(path, None).unwrap().unwrap();
    assert!(entry.header.get("audioMode").is_none());
    assert!(entry.scene.audio_groups[0].repeat);
    assert_eq!(entry.scene.notes, scene["notes"]);
    assert_eq!(json!(entry.scene.tracks), scene["tracks"]);
}

#[test]
fn multiple_video_layers_preserve_order_and_visibility() {
    let (_dir, state, _root) = setup();
    let mut scene = mixed_draft();
    let mut second = mixed_draft()["tracks"][1].take();
    second["video"]["rect"] = json!([0.6, 0., 0.4, 0.3]);
    second["video"]["audio"] = json!(true);
    scene["tracks"][1]["video"]["hidden"] = json!(true);
    scene["tracks"].as_array_mut().unwrap().push(second);
    let mut saved = save_scene(&state, &scene).unwrap();
    let library = library(&state);
    assert_eq!(library["scenes"][0]["tracks"], scene["tracks"]);
    let loaded = read_scene(&state, saved["id"].as_str().unwrap()).unwrap();
    assert_eq!(loaded.visible_videos().count(), 1);
    assert_eq!(
        loaded.visible_videos().next().unwrap().0.id,
        loaded.tracks[2].id
    );
    saved["tracks"][1]["video"]["hidden"] = json!(false);
    saved["tracks"].as_array_mut().unwrap().swap(1, 2);
    let reordered = save_scene(&state, &saved).unwrap();
    assert_eq!(
        read_scene(&state, saved["id"].as_str().unwrap())
            .unwrap()
            .tracks,
        serde_json::from_value::<Vec<Track>>(saved["tracks"].clone()).unwrap()
    );
    let mut truncated = reordered.clone();
    truncated["tracks"].as_array_mut().unwrap().pop();
    for action in ["delete", "restore"] {
        let input = json!({"action":action,"id":reordered["id"],"revision":reordered["revision"]});
        assert_eq!(command(&state, input).unwrap(), reordered);
    }
    assert_eq!(
        save_scene(&state, &truncated).unwrap()["tracks"],
        truncated["tracks"]
    );
}

#[test]
fn video_framing_round_trips_resets_and_rejects_unsafe_values() {
    let (_dir, state, _) = setup();
    let mut scene = mixed_draft();
    let video = &mut scene["tracks"][1]["video"];
    video["crop"] = json!({"x": 1., "y": 0.25, "zoom": 4.});
    video["border"] = json!("gold");
    video["frameLocked"] = json!(true);
    let mut saved = save_scene(&state, &scene).unwrap();
    assert_eq!(library(&state)["scenes"][0]["tracks"], scene["tracks"]);
    for (key, bad) in [
        ("border", json!("unknown")),
        ("fit", json!("contain")),
        ("crop", json!({"x": -0.1, "y": 0., "zoom": 1.})),
        ("crop", json!({"x": 0., "y": 0., "zoom": 9.})),
    ] {
        let mut invalid = saved.clone();
        invalid["tracks"][1]["video"][key] = bad;
        assert!(save_scene(&state, &invalid).is_err());
    }
    for key in ["border", "crop", "frameLocked"] {
        saved["tracks"][1]["video"]
            .as_object_mut()
            .unwrap()
            .remove(key);
    }
    save_scene(&state, &saved).unwrap();
    assert_eq!(library(&state)["scenes"][0]["tracks"], saved["tracks"]);
}

#[test]
fn clearing_compact_turn_order_survives_reopening_a_template() {
    let (_dir, state, _) = setup();
    let save =
        |record: Value| command(&state, json!({"action":"saveRecord","record":record})).unwrap();
    let slot = json!({
        "kind":"initiative", "id":Uuid::new_v4().to_string(), "rect":[0.,0.,1.,1.],
        "fit":"cover", "transparent":false, "annotations":MapAnnotations::default(),
        "compact":true
    });
    let mut template = save(json!({
        "name":"Encounter", "version":TEMPLATE_VERSION,
        "data":{"kind":"template","canvas":[16,9],"slots":[slot]}
    }));
    assert_eq!(
        library(&state)["records"][0]["data"]["slots"][0]["compact"],
        true
    );
    template["data"]["slots"][0]["compact"] = json!(false);
    let saved = save(template);
    assert!(saved["data"]["slots"][0].get("compact").is_none());
    assert_eq!(library(&state)["records"][0], saved);
}

#[test]
fn video_template_slots_use_their_own_limit_and_never_store_clip_references() {
    let (_dir, state, _) = setup();
    let slot = || {
        json!({
            "kind": "video", "id": Uuid::new_v4().to_string(), "rect": [0.,0.,1.,1.],
            "fit": "cover", "transparent": false, "annotations": MapAnnotations::default(),
            "style": {"align":"center", "placement":"middle", "border":"gold"},
            "clipId": "SECRET", "cutId": "SECRET", "posterMs": 100
        })
    };
    let mut slots: Vec<_> = (0..16).map(|_| slot()).collect();
    let mut text = slot();
    text["kind"] = json!("text");
    slots.push(text);
    let save = |slots: &[Value]| {
        command(
            &state,
            json!({
                "action":"saveRecord", "record": {"name":"Film", "version":TEMPLATE_VERSION,
                    "data":{"kind":"template","canvas":[16,9],"slots":slots}}
            }),
        )
    };
    let saved = save(&slots).unwrap();
    assert_eq!(saved["data"]["slots"].as_array().unwrap().len(), 17);
    assert!(!saved.to_string().contains("SECRET"));
    assert!(saved["data"]["slots"][0].get("posterMs").is_none());
    slots.push(slot());
    assert!(save(&slots).is_err());
    slots.pop();
    slots[0]["rect"] = json!([1., 0., 1., 1.]);
    assert!(save(&slots).is_err());
}

#[test]
fn every_video_obeys_the_frame_and_shared_mix_limits() {
    let mut scene: Scene = serde_json::from_value(mixed_draft()).unwrap();
    let mut video = scene.tracks[1].clone();
    while scene.tracks.len() < 16 {
        video.id = Uuid::new_v4().to_string();
        scene.tracks.push(video.clone());
    }
    validate(&scene).unwrap();
    video.id = Uuid::new_v4().to_string();
    scene.tracks.push(video);
    assert!(validate(&scene).is_err());
    scene.tracks.pop();
    scene.tracks[15].video.as_mut().unwrap().rect = [0.9, 0., 0.3, 1.];
    assert!(validate(&scene).is_err());
}

#[test]
fn missing_and_mismatched_revisions_cannot_list_save_delete_or_restore() {
    let (_dir, state, _) = setup();
    let saved = save_scene(&state, &mixed_draft()).unwrap();
    for action in ["list", "save", "delete", "restore"] {
        let input =
            json!({"action":action,"scene":saved,"id":saved["id"],"revision":saved["revision"]});
        for revision in [None, Some(0), Some(crate::table::PLAYBACK_REVISION + 1)] {
            let mut stale = input.clone();
            if let Some(v) = revision {
                stale["playbackRevision"] = json!(v);
            }
            assert!(
                command_with_guard(&state, stale, false, || Ok(()))
                    .unwrap_err()
                    .contains("Update")
            );
        }
        if matches!(action, "delete" | "restore") {
            assert_eq!(command(&state, input).unwrap(), saved);
        }
    }
    assert_eq!(library(&state)["scenes"][0], saved);
}

#[cfg(desktop)]
#[test]
fn clip_deletion_checks_active_and_trashed_scenes_by_cut_and_clip_id() {
    let (_dir, state, root) = setup();
    let scene = command(&state, json!({"action":"save","scene":mixed_draft()})).unwrap();
    let clip = scene["tracks"][0]["clipId"].as_str().unwrap();
    let cut = scene["tracks"][0]["cutId"].as_str().unwrap();
    let other = Uuid::new_v4().to_string();
    let check = || {
        assert!(check_clip_references(&root, clip, None).is_err());
        assert!(check_clip_references(&root, clip, Some(cut)).is_err());
        assert!(check_clip_references(&root, clip, Some(&other)).is_ok());
        assert!(check_clip_references(&root, &other, Some(cut)).is_ok());
    };
    check();
    let move_scene = |action: &str| {
        command(
            &state,
            json!({"action":action,"id":scene["id"],"revision":scene["revision"]}),
        )
        .unwrap()
    };
    move_scene("delete");
    check();
    assert!(
        check_clip_references(&root, clip, Some(cut))
            .unwrap_err()
            .contains("Recently deleted")
    );
    let mut restored = move_scene("restore");
    restored["tracks"].as_array_mut().unwrap().remove(0);
    command(&state, json!({"action":"save","scene":restored})).unwrap();
    assert!(check_clip_references(&root, clip, None).is_ok());
}

fn picture(color: u8) -> Vec<u8> {
    let mut out = Cursor::new(vec![]);
    image::RgbImage::from_pixel(2, 3, image::Rgb([color, 22, 33]))
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn import(state: &AppState, bytes: &[u8]) -> Value {
    command(
        state,
        json!({"action":"import", "name":"Clue", "data":BASE64_STANDARD.encode(bytes)}),
    )
    .unwrap()
}

fn approve(state: &AppState, media: &Value, approved: bool) -> Result<Value, String> {
    command(
        state,
        json!({"action":"approve", "id":media["id"], "revision":media["revision"], "approved":approved}),
    )
}

// Keep the owner and digest fixed to exercise invalidation independently of
// callers' per-request source verification.
fn decoded(state: &AppState) -> Arc<Pixmap> {
    state
        .scene_pixels
        .get(state.version(), [1; 32], [2; 32], || {
            Ok(Pixmap::new(2, 2).unwrap())
        })
        .unwrap()
}

#[test]
fn map_annotations_require_complete_selections() {
    let (_dir, state, _) = setup();
    let mut scene = save_scene(&state, &draft()).unwrap();
    assert_eq!(
        scene["items"][0]["annotations"],
        json!(MapAnnotations::default())
    );
    for settings in [
        json!(MapAnnotations::all(true)),
        json!({"pins":false,"routes":true,"territories":true}),
        json!(MapAnnotations::default()),
    ] {
        scene["items"][0]["annotations"] = settings.clone();
        scene = save_scene(&state, &scene).unwrap();
        let saved = library(&state);
        assert_eq!(saved["scenes"][0]["items"][0]["annotations"], settings);
    }
    scene["items"][0]
        .as_object_mut()
        .unwrap()
        .remove("annotations");
    assert!(save_scene(&state, &scene).is_err());
    for invalid in [
        json!(true),
        json!(false),
        json!(null),
        json!([true, false, true]),
        json!({"pins":true,"routes":false}),
        json!({"pins":true,"routes":"false","territories":false}),
        json!({"pins":true,"routes":false,"territories":false,"extra":true}),
    ] {
        scene["items"][0]["annotations"] = invalid;
        assert!(save_scene(&state, &scene).is_err());
    }
}

#[test]
fn layout_reads_skip_the_media_directory_and_clip_changes_force_a_full_read() {
    let (_dir, state, root) = setup();
    let saved = save_scene(&state, &draft()).unwrap();
    // A full catalog scan would reject this directory before returning a list.
    fs::write(root.join(RECORDS), "not a directory").unwrap();
    assert!(command(&state, json!({"action":"list"})).is_err());
    let layouts = command(
        &state,
        json!({
            "action":"list","layoutsOnly":true
        }),
    )
    .unwrap();
    assert_eq!(layouts["scenes"], json!([saved]));
    assert!(layouts.get("media").is_none());
    assert!(layouts.get("clips").is_none());
    assert_eq!(layouts["trash"], json!([]));
    assert_eq!(layouts["records"], json!([]));

    let layout = root.join(SCENES).join("other.md");
    let audio = root.join(ORIGINALS).join("audio.mp3");
    for paths in [[layout.clone(), audio.clone()], [audio, layout]] {
        let changes = state.apply_disk_changes(&paths).unwrap();
        assert!(changes.scene_files_only);
        assert!(!changes.scene_layouts_only);
    }
}

#[test]
fn scene_edits_only_invalidate_other_thumbnails_if_sources_also_changed() {
    let (_dir, state, root) = setup();
    let before = state.version();
    let pixels = decoded(&state);
    let (_, local) = command_with_guard(
        &state,
        json!({"action":"save", "scene":draft(),"playbackRevision":crate::table::PLAYBACK_REVISION}),
        true,
        || Ok(()),
    )
    .unwrap();
    assert!(local.scene_files_only && local.scenes_changed && local.scene_layouts_only);
    assert_eq!(state.changes_since(before), local);
    assert!(Arc::ptr_eq(&pixels, &decoded(&state)));
    let layout = files(&root, SCENES).unwrap().pop().unwrap();
    let after_save = state.version();
    let temporary = root.join(SCENES).join(".scene-write-123.tmp");
    assert!(
        state
            .apply_disk_changes(&[temporary, layout.clone()])
            .unwrap()
            .is_empty()
    );
    assert_eq!(state.version(), after_save);
    assert!(Arc::ptr_eq(&pixels, &decoded(&state)));

    let saved = state.version();
    import(&state, &picture(11));
    assert!(!Arc::ptr_eq(&pixels, &decoded(&state)));
    let media = state.changes_since(saved);
    assert!(media.scenes_changed && !media.scene_files_only);
    assert_eq!(state.changes_since(before), media);
    for path in [
        root.join(RECORDS).join("record.md"),
        root.join(ORIGINALS).join("picture.png"),
        root.join("assets/portrait.png"),
    ] {
        for batch in [[layout.clone(), path.clone()], [path, layout.clone()]] {
            let before_batch = decoded(&state);
            assert_eq!(state.apply_disk_changes(&batch).unwrap(), media);
            assert!(!Arc::ptr_eq(&before_batch, &decoded(&state)));
        }
    }
    assert_eq!(state.changes_since(saved), media);

    let mut older: DiskChanges = serde_json::from_value(json!({"scenesChanged":true})).unwrap();
    older.merge(&local);
    assert_eq!(older, media);
    assert!(!DiskChanges::everything().scene_files_only);
}

#[test]
fn layout_scan_recovers_a_restore_already_coalesced_by_the_watcher() {
    let (_dir, state, root) = setup();
    let saved = save_scene(&state, &draft()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let original = fs::read(&path).unwrap();
    let other = save_scene(&state, &draft()).unwrap();
    let unchanged = find(&root, other["id"].as_str().unwrap())
        .unwrap()
        .unwrap()
        .path;

    // Interleave the watcher and the list at the end of the unlocked scan.
    // No second watcher event is coming for the restored file.
    fs::remove_file(&path).unwrap();
    let first = LayoutScan::read(&state, &root).unwrap();
    let second = LayoutScan::read(&state, &root).unwrap();
    assert!(!first.entries.contains_key(&path));
    fs::write(&path, original).unwrap();
    assert!(
        state
            .apply_disk_changes(std::slice::from_ref(&path))
            .unwrap()
            .is_empty()
    );
    for scan in [first, second] {
        let current = scan.finish(&state, &root).unwrap();
        assert_eq!(json!(current[&path].as_ref().unwrap()), saved);
        assert_eq!(json!(current[&unchanged].as_ref().unwrap()), other);
    }
    assert!(state.apply_disk_changes(&[unchanged]).unwrap().is_empty());
}

#[test]
fn restoring_identical_scene_bytes_after_a_list_observed_a_gap_notifies_the_editor() {
    let (_dir, state, root) = setup();
    save_scene(&state, &draft()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let original = fs::read(&path).unwrap();
    fs::remove_file(&path).unwrap();
    assert_eq!(library(&state)["scenes"], json!([]));
    fs::write(&path, original).unwrap();
    assert_eq!(
        state.apply_disk_changes(&[path]).unwrap(),
        DiskChanges::scene_layouts()
    );
}

#[test]
fn layout_watcher_checks_the_saved_path_and_forgets_external_changes() {
    let (_dir, state, root) = setup();
    let mut scene = save_scene(&state, &draft()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let watch = || {
        state
            .apply_disk_changes(std::slice::from_ref(&path))
            .unwrap()
    };
    let changed = DiskChanges::scene_layouts();
    let original = fs::read(&path).unwrap();
    let copy = root.join(SCENES).join("copy.md");
    fs::copy(&path, &copy).unwrap();
    assert_eq!(
        state
            .apply_disk_changes(&[path.clone(), copy.clone()])
            .unwrap(),
        changed
    );
    fs::remove_file(copy).unwrap();

    scene["notes"] = "New draft".into();
    let saved = save_scene(&state, &scene).unwrap();
    let current = fs::read(&path).unwrap();
    assert!(watch().is_empty());
    fs::write(&path, &original).unwrap();
    assert_eq!(watch(), changed);
    fs::write(&path, &current).unwrap();
    assert_eq!(watch(), changed);

    save_scene(&state, &saved).unwrap();
    fs::remove_file(&path).unwrap();
    assert_eq!(watch(), changed);
    fs::write(&path, &current).unwrap();
    assert_eq!(watch(), changed);

    save_scene(&state, &saved).unwrap();
    command(
        &state,
        json!({"action":"delete","id":saved["id"],"revision":saved["revision"]}),
    )
    .unwrap();
    fs::write(&path, &current).unwrap();
    assert_eq!(watch(), changed);
}

#[cfg(unix)]
#[test]
fn a_linked_layout_directory_cannot_hide_a_watcher_change() {
    let (_dir, state, root) = setup();
    save_scene(&state, &draft()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let moved = root.join("moved");
    fs::rename(root.join(SCENES), &moved).unwrap();
    std::os::unix::fs::symlink(moved, root.join(SCENES)).unwrap();
    assert_eq!(
        state.apply_disk_changes(&[path]).unwrap(),
        DiskChanges::scene_layouts()
    );
}

#[test]
fn playlist_edits_keep_pixels_but_revocation_and_campaign_switch_evict_them() {
    let (dir, state, root) = setup();
    let approved = approve(&state, &import(&state, &picture(11)), true).unwrap();
    let pixels = decoded(&state);
    let playlist = json!({"name":"Queue","version":1,"data":{"kind":"playlist","cues":[]}});
    command(&state, json!({"action":"saveRecord","record":playlist})).unwrap();
    let path = files(&root, "scenes/playlists").unwrap().pop().unwrap();
    state.apply_disk_changes(&[path]).unwrap();
    assert!(Arc::ptr_eq(&pixels, &decoded(&state)));

    approve(&state, &approved, false).unwrap();
    let revoked = decoded(&state);
    assert!(!Arc::ptr_eq(&pixels, &revoked));
    let other = dir.path().join("other");
    state
        .create_campaign(other.to_str().unwrap().into(), "Other".into(), None)
        .unwrap();
    assert!(!Arc::ptr_eq(&revoked, &decoded(&state)));
}

#[test]
fn mixed_and_unclassified_change_notes_evict_decodes() {
    let state = AppState::default();
    for mut note in [
        DiskChanges::element("map", "updated"),
        DiskChanges::list(),
        DiskChanges::campaign(),
        serde_json::from_value(json!({"scenesChanged":true})).unwrap(),
        serde_json::from_value(json!({"versions":{"map":"updated"}})).unwrap(),
    ] {
        note.merge(&DiskChanges::scene_files());
        let prior = decoded(&state);
        state.bump_with(note);
        assert!(!Arc::ptr_eq(&prior, &decoded(&state)));
    }
    let prior = decoded(&state);
    state.bump();
    assert!(!Arc::ptr_eq(&prior, &decoded(&state)));
}

#[test]
fn layer_backgrounds_default_to_solid_and_round_trip_independently() {
    let (_dir, state, _) = setup();
    let mut scene = draft();
    scene["items"][1]["transparent"] = true.into();
    let mut saved = save_scene(&state, &scene).unwrap();
    let id = saved["id"].as_str().unwrap().to_owned();
    let loaded = read_scene(&state, &id).unwrap();
    assert!(!loaded.items[0].transparent);
    assert!(loaded.items[1].transparent);

    saved["items"][1]["transparent"] = false.into();
    save_scene(&state, &saved).unwrap();
    assert!(!read_scene(&state, &id).unwrap().items[1].transparent);
}

#[test]
fn renames_reorders_and_conflicts_preserve_unknown_fields_and_notes() {
    let (_dir, state, root) = setup();
    let first = save_scene(&state, &draft()).unwrap();
    let id = first["id"].as_str().unwrap();
    let file = files(&root, SCENES).unwrap().pop().unwrap();
    let mut doc = layout(file.clone(), None).unwrap().unwrap();
    doc.header["future"] = "custom".into();
    doc.header["items"][0]["label"] = "new key".into();
    doc.header["items"][0]["view"]["layer"] = "secret".into();
    fs::write(&file, document(&doc.header, &doc.scene.notes).unwrap()).unwrap();
    let changes = state
        .apply_disk_changes(std::slice::from_ref(&file))
        .unwrap();
    assert!(changes.scenes_changed && !changes.list_changed && changes.element_ids.is_empty());
    assert!(
        save_scene(&state, &first)
            .unwrap_err()
            .starts_with("conflict:")
    );
    assert!(
        command(
            &state,
            json!({"action":"delete", "id":id, "revision":first["revision"]})
        )
        .is_err()
    );
    let mut edited = serde_json::to_value(read_scene(&state, id).unwrap()).unwrap();
    edited["name"] = "The Cellar".into();
    edited["items"].as_array_mut().unwrap().reverse();
    let second = save_scene(&state, &edited).unwrap();
    assert_eq!(first["id"], second["id"]);
    let stored = layout(file, None).unwrap().unwrap();
    assert_eq!(stored.scene.notes, draft()["notes"]);
    assert_eq!(stored.header["future"], "custom");
    assert_eq!(stored.header["items"][1]["label"], "new key");
    assert_eq!(stored.header["items"][1]["view"]["layer"], "secret");
    assert!(stored.header.get("revision").is_none() && stored.header.get("notes").is_none());
    assert!(state.table_entries().unwrap().is_empty());
    command(
        &state,
        json!({"action":"delete", "id":id, "revision":second["revision"]}),
    )
    .unwrap();
    assert!(save_scene(&state, &second).is_err());
    assert!(read_scene(&state, id).is_err());
}

#[test]
fn refuses_invalid_layouts_and_duplicate_ids() {
    let (_dir, state, root) = setup();
    for (field, value) in [
        ("version", json!(3)),
        ("canvas", json!([0, 1])),
        ("id", json!("../bad")),
    ] {
        let mut invalid = draft();
        invalid[field] = value;
        assert!(save_scene(&state, &invalid).is_err());
    }
    let mut invalid = draft();
    invalid["items"][1]["id"] = invalid["items"][0]["id"].clone();
    assert!(save_scene(&state, &invalid).is_err());
    for rect in [
        json!([0, 0, 0, 1]),
        json!([0.5, 0, 0.51, 1]),
        json!([-0.1, 0, 1, 1]),
    ] {
        let mut invalid = draft();
        invalid["items"][0]["rect"] = rect;
        assert!(save_scene(&state, &invalid).is_err());
    }
    let mut scene = draft();
    scene["id"] = Uuid::new_v4().to_string().into();
    let saved = save_scene(&state, &scene).unwrap();
    assert!(save_scene(&state, &scene).is_err());
    let file = files(&root, SCENES).unwrap().pop().unwrap();
    fs::copy(&file, file.with_file_name("copy.md")).unwrap();
    assert!(save_scene(&state, &saved).is_err());
    assert!(read_scene(&state, saved["id"].as_str().unwrap()).is_err());
}

#[test]
fn unsupported_or_broken_siblings_do_not_replace_or_retire_a_valid_scene() {
    let (_dir, state, root) = setup();
    let current = save_scene(&state, &draft()).unwrap();
    let id = current["id"].as_str().unwrap();
    let next_id = Uuid::new_v4().to_string();
    let newer = root.join("scenes/future.md");
    let future = format!("---\nversion: 99\nid: {next_id}\n---\nPrivate text");
    fs::write(&newer, &future).unwrap();
    fs::write(root.join("scenes/unreadable.md"), "unfinished").unwrap();
    fs::write(root.join("scenes/binary.md"), [0xff, 0xfe]).unwrap();
    fs::write(root.join("scenes/huge.md"), vec![b'a'; MAX_DOCUMENT + 1]).unwrap();
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["warnings"].as_array().unwrap().len(), 4);
    assert_eq!(list["scenes"][0], current);
    assert!(read_scene(&state, id).is_ok());
    let mut conflict = draft();
    conflict["id"] = next_id.into();
    assert!(save_scene(&state, &conflict).is_err());
    assert_eq!(fs::read_to_string(newer).unwrap(), future);
    assert!(
        command(
            &state,
            json!({"action":"save", "campaignId":"other", "scene":draft()})
        )
        .is_err()
    );
    assert!(save_scene(&state, &current).is_ok());
}

#[test]
fn batched_saved_scenes_match_individual_reads_even_with_damaged_siblings() {
    let (_dir, state, root) = setup();
    let save = || {
        save_scene(&state, &draft()).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let first = save();
    let second = save();
    let duplicate = save();
    let damaged = save();
    let unrelated = save();
    let missing = Uuid::new_v4().to_string();
    let ids = [&first, &second, &first, &duplicate, &damaged, &missing];
    let batch = || read_saved_scenes(&state, ids.iter().map(|id| id.as_str()));
    let dir = root.join(SCENES);
    let original = find(&root, &duplicate).unwrap().unwrap().path;
    fs::copy(&original, dir.join("duplicate.md")).unwrap();
    for id in [&damaged, &unrelated] {
        let mut data = format!("---\nid: {id}\n---\n").into_bytes();
        data.push(0xff);
        fs::write(dir.join(format!("broken-{id}.md")), data).unwrap();
    }
    fs::write(dir.join("unfinished.md"), "no header").unwrap();
    let saved = batch().unwrap();
    assert_eq!(saved.len(), 2);
    for id in ids {
        assert_eq!(saved.get(id), read_scene(&state, id).ok().as_ref());
    }

    // An unreadable path has no trustworthy ID to isolate the failure to.
    fs::create_dir(dir.join("unknown.md")).unwrap();
    assert!(read_scene(&state, &first).is_err());
    assert!(batch().is_err());
}

#[test]
fn damaged_notes_still_reserve_the_scene_id() {
    let (_dir, state, root) = setup();
    let saved = save_scene(&state, &draft()).unwrap();
    let id = saved["id"].as_str().unwrap();
    let copy = root.join("scenes/duplicate.md");
    for body in [vec![0xff], vec![b'a'; MAX_DOCUMENT + 1]] {
        let mut data = format!("---\nid: {id}\n---\n").into_bytes();
        data.extend(body);
        fs::write(&copy, &data).unwrap();
        assert!(read_scene(&state, id).is_err());
        assert!(save_scene(&state, &saved).is_err());
        assert_eq!(fs::read(&copy).unwrap(), data);
    }
}

#[test]
fn deleting_pictures_rechecks_confirmed_scene_revisions() {
    let (_dir, state, root) = setup();
    let image = picture(2);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let id = media["id"].as_str().unwrap();
    let remove = |references: Value| {
        command(
            &state,
            json!({
                "action":"remove", "id":id, "revision":media["revision"], "trashReferences":[],"references":references
            }),
        )
    };
    let mut scene = draft();
    scene["items"][1]["kind"] = "image".into();
    scene["items"][1]["sourceId"] = id.into();
    let mut saved = save_scene(&state, &scene).unwrap();
    assert!(remove(json!([])).unwrap_err().contains("Review"));
    let old = json!([[saved["id"], saved["revision"]]]);
    saved["name"] = "Second GM's edit".into();
    let updated = save_scene(&state, &saved).unwrap();
    assert!(remove(old).unwrap_err().contains("Review"));
    let confirmed = json!([[updated["id"], updated["revision"]]]);
    let unreadable = root.join("scenes/incomplete.md");
    fs::write(&unreadable, [0xff]).unwrap();
    assert!(
        remove(confirmed.clone())
            .unwrap_err()
            .contains("incomplete.md")
    );
    assert_eq!(read_media(&state, id).unwrap(), image);
    fs::remove_file(unreadable).unwrap();
    save_scene(&state, &draft()).unwrap(); // An unrelated save should not invalidate confirmation.
    remove(confirmed).unwrap();
    assert!(read_media(&state, id).is_err());
}

#[test]
fn picture_deletion_requires_current_confirmation_for_recoverable_scenes() {
    let (_dir, state, root) = setup();
    let image = picture(13);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let id = media["id"].as_str().unwrap();
    let mut scene = draft();
    scene["items"][1]["kind"] = "image".into();
    scene["items"][1]["sourceId"] = id.into();
    let active = save_scene(&state, &scene).unwrap();
    let deleted = save_scene(&state, &scene).unwrap();
    let move_scene = |action: &str| {
        command(
            &state,
            json!({"action":action,"id":deleted["id"],"revision":deleted["revision"]}),
        )
        .unwrap()
    };
    move_scene("delete");
    let mut request = json!({
        "action":"remove", "id":id, "revision":media["revision"],
        "references":[[active["id"],active["revision"]]]
    });
    // The client must acknowledge both sets, even if one is empty.
    assert!(
        command(&state, request.clone())
            .unwrap_err()
            .contains("trashReferences")
    );
    request["trashReferences"] = json!([]);
    assert!(
        command(&state, request.clone())
            .unwrap_err()
            .contains("Recently deleted")
    );
    request["trashReferences"] = json!([[deleted["id"], deleted["revision"]]]);
    let damaged = root.join(trash::TRASH).join("broken.md");
    fs::write(&damaged, [0xff]).unwrap();
    assert!(
        command(&state, request.clone())
            .unwrap_err()
            .contains("broken.md")
    );
    fs::remove_file(damaged).unwrap();
    assert_eq!(move_scene("restore"), deleted);
    assert!(command(&state, request.clone()).is_err());
    assert_eq!(read_media(&state, id).unwrap(), image);
    move_scene("delete");
    command(&state, request).unwrap();
    assert!(read_media(&state, id).is_err());
    // The GM can still restore the full layout, including the missing source.
    assert_eq!(move_scene("restore"), deleted);
}

#[test]
fn cloud_files_allowlist_excludes_junctions_symlinks_and_unknown_tags() {
    for variant in 0..16 {
        assert!(cloud_tag(0x9000_001a | (variant << 12)));
    }
    for tag in [0xa000_0003, 0xa000_000c, 0xb000_001a, 0x9000_001b, 0] {
        assert!(!cloud_tag(tag));
    }
}

#[cfg(windows)]
#[test]
fn ordinary_files_have_no_cloud_tag() {
    let (_dir, _state, root) = setup();
    assert!(!cloud_placeholder(&root).unwrap());
    assert!(!cloud_placeholder(&root.join("campaign.json")).unwrap());
}

#[test]
fn nested_private_files_only_block_matching_bytes() {
    let (_dir, state, root) = setup();
    let image = picture(3);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let id = media["id"].as_str().unwrap();
    let archive = root.join(ORIGINALS).join("archive/2026");
    fs::create_dir_all(&archive).unwrap();
    let copy = archive.join(format!("{id}.png"));
    fs::write(&copy, picture(4)).unwrap();
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    assert!(!matches_screen_media(&state, b"public PDF", None).unwrap());
    assert!(matches_screen_media(&state, &picture(4), None).unwrap());
    fs::write(copy, &image).unwrap();
    assert!(matches_screen_media(&state, &image, Some(id)).unwrap());
}

#[test]
fn picture_approval_preserves_user_clip_fields_and_notes() {
    let (_dir, state, root) = setup();
    let picture = import(&state, &picture(37));
    let id = picture["id"].as_str().unwrap();
    let path = root.join(RECORDS).join(format!("{id}.md"));
    let record = fs::read_to_string(&path).unwrap();
    let content = record.replacen("---\n", "---\nclip: a private annotation\n", 1);
    fs::write(&path, format!("{content}# Notes\nMy original text.")).unwrap();
    let list = library(&state);
    assert_eq!(list["clips"], json!([]));
    approve(&state, &list["media"][0], true).unwrap();
    let updated = fs::read_to_string(path).unwrap();
    assert!(updated.contains("clip: a private annotation"));
    assert!(updated.ends_with("# Notes\nMy original text."));
}

#[test]
fn approval_binds_the_inspected_original_and_fails_closed_for_aliases() {
    let (_dir, state, root) = setup();
    let image = picture(0);
    let imported = import(&state, &image);
    let id = imported["id"].as_str().unwrap();
    let rel = format!("assets/screen/{id}.png");
    assert!(read_media(&state, id).is_err());
    assert!(read_source(&state, &rel).is_err());
    assert!(read_source(&state, "assets/../campaign.json").is_err());
    assert!(read_source(&state, "assets/SCREEN/foo.png").is_err());
    assert!(read_player_asset(&state, &rel).is_err());
    assert!(read_player_asset(&state, "assets/../campaign.json").is_err());
    assert!(read_media(&state, "../campaign").is_err());
    let alias = "assets/alias.png";
    // Windows sandboxes may disallow creating hard links even inside a
    // temp directory. Independent copies must be blocked by the same check.
    #[cfg(not(unix))]
    fs::copy(root.join(&rel), root.join(alias)).unwrap();
    #[cfg(unix)]
    fs::hard_link(root.join(&rel), root.join(alias)).unwrap();
    assert_eq!(read_player_asset(&state, alias).unwrap(), image);
    assert_eq!(
        asset_digest(&state, alias, &[image.len()]).unwrap(),
        Some(Sha256::digest(&image).into())
    );
    assert_eq!(
        asset_digest(&state, alias, &[image.len() + 1]).unwrap(),
        None
    );
    assert!(matches_screen_media(&state, &read_source(&state, alias).unwrap(), None).unwrap());
    let inspect = command(&state, json!({"action":"inspect", "id":id})).unwrap();
    assert_eq!(inspect["revision"], imported["revision"]);
    assert_eq!(inspect["data"], BASE64_STANDARD.encode(&image));
    let accepted = approve(&state, &imported, true).unwrap();
    assert_eq!(read_media(&state, id).unwrap(), image);
    assert!(matches_screen_media(&state, &image, None).unwrap());
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    let other = import(&state, &image);
    assert!(matches_screen_media(&state, &image, Some(id)).unwrap());
    let other = approve(&state, &other, true).unwrap();
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    command(
        &state,
        json!({"action":"remove","id":other["id"], "revision":other["revision"], "references":[], "trashReferences":[]}),
    )
    .unwrap();
    assert!(read_media(&state, other["id"].as_str().unwrap()).is_err());

    fs::write(root.join(&rel), picture(1)).unwrap();
    assert!(read_media(&state, id).is_err());
    assert!(approve(&state, &accepted, true).is_err());
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["media"][0]["approved"], false);
    let renewed = approve(&state, &list["media"][0], true).unwrap();
    assert_eq!(read_media(&state, id).unwrap(), picture(1));
    approve(&state, &renewed, false).unwrap();
    assert!(read_media(&state, id).is_err());
}

#[test]
fn decoder_rejects_non_images_oversized_and_animated_files() {
    assert!(decode(b"https://example.com/file.png").is_err());
    assert!(decode(&vec![0; 16 * 1024 * 1024 + 1]).is_err());
    let mut large = Cursor::new(vec![]);
    image::RgbImage::new(8193, 1)
        .write_to(&mut large, image::ImageFormat::Png)
        .unwrap();
    assert!(decode(large.get_ref()).is_err());
    let mut animated = picture(0);
    // One-frame APNG animation control chunk, including its CRC.
    animated.splice(
        33..33,
        [
            0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 1, 0, 0, 0, 0, 180, 45, 233, 160,
        ],
    );
    assert!(decode(&animated).unwrap_err().contains("Animated"));
}

#[test]
fn orientation_is_applied_before_render_but_the_original_jpeg_stays_intact() {
    let (_dir, state, _) = setup();
    let mut out = Cursor::new(vec![]);
    image::RgbImage::new(2, 3)
        .write_to(&mut out, image::ImageFormat::Jpeg)
        .unwrap();
    let mut jpeg = out.into_inner();
    // APP1 with a little-endian TIFF containing Orientation=6 (quarter turn).
    let exif =
        b"\xff\xe1\0\x22Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    jpeg.splice(2..2, exif.iter().copied());
    let oriented = decode(&jpeg).unwrap();
    assert_eq!((oriented.width(), oriented.height()), (3, 2));
    let media = approve(&state, &import(&state, &jpeg), true).unwrap();
    let id = media["id"].as_str().unwrap();
    assert_eq!(read_media(&state, id).unwrap(), jpeg);
    let inspect = command(&state, json!({"action":"inspect","id":id})).unwrap();
    assert_eq!(inspect["mime"], "image/jpeg");
}

#[cfg(desktop)]
#[test]
fn restored_backup_reopens_private_scene_with_its_approved_original() {
    let (dir, state, _root) = setup();
    let image = picture(1);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let mut scene = draft();
    scene["items"][0]["kind"] = "image".into();
    scene["items"][0]["sourceId"] = media["id"].clone();
    let saved = save_scene(&state, &scene).unwrap();
    let backup = dir.path().join("backup.zip");
    state
        .backup_campaign(&state.current_campaign().unwrap(), &backup)
        .unwrap();
    let restored = dir.path().join("restored");
    zip::ZipArchive::new(File::open(backup).unwrap())
        .unwrap()
        .extract(&restored)
        .unwrap();
    state
        .open_campaign(restored.to_str().unwrap().into())
        .unwrap();
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["scenes"][0], saved);
    assert_eq!(list["media"][0], media);
    assert_eq!(
        read_media(&state, media["id"].as_str().unwrap()).unwrap(),
        image
    );
    assert!(state.table_entries().unwrap().is_empty());
}

#[cfg(unix)]
#[test]
fn symlinks_are_rejected_for_reads_and_writes() {
    let (dir, state, root) = setup();
    let outside = dir.path().join("other");
    fs::create_dir_all(&outside).unwrap();
    for folder in [SCENES, RECORDS, "assets"] {
        std::os::unix::fs::symlink(&outside, root.join(folder)).unwrap();
    }
    assert!(save_scene(&state, &draft()).is_err());
    assert!(
        command(
            &state,
            json!({"action":"import","name":"Clue","data":BASE64_STANDARD.encode(picture(1))})
        )
        .is_err()
    );
    assert!(read_source(&state, "assets/maps/foo.png").is_err());
    assert!(read_player_asset(&state, "assets/maps/foo.png").is_err());
    assert_eq!(outside.read_dir().unwrap().count(), 0);
}

fn library(state: &AppState) -> Value {
    command(state, json!({"action":"list"})).unwrap()
}

#[test]
fn trash_moves_exact_bytes_and_restore_refuses_collisions_and_conflicts() {
    let (_dir, state, root) = setup();
    let saved = save_scene(&state, &draft()).unwrap();
    let id = saved["id"].as_str().unwrap();
    let path = find(&root, id).unwrap().unwrap().path;
    let raw = fs::read_to_string(&path)
        .unwrap()
        .replacen("---\n", "---\nprivate: preserve\n", 1);
    fs::write(&path, &raw).unwrap();
    let delete = |r: &Value| command(&state, json!({"action":"delete","id":id,"revision":r}));
    assert!(delete(&saved["revision"]).is_err());
    let refreshed = library(&state)["scenes"][0].clone();
    let trash = delete(&refreshed["revision"]).unwrap();
    assert_eq!(trash, refreshed);
    assert!(!path.exists());
    assert!(library(&state)["scenes"].as_array().unwrap().is_empty());
    let trashed = root.join("scenes/.trash").join(path.file_name().unwrap());
    assert_eq!(fs::read(&trashed).unwrap(), raw.as_bytes());
    let restore = |r: &Value| command(&state, json!({"action":"restore","id":id,"revision":r}));
    assert!(restore(&saved["revision"]).is_err());
    fs::write(&path, &raw).unwrap();
    assert!(restore(&trash["revision"]).is_err());
    assert_eq!(fs::read(&trashed).unwrap(), raw.as_bytes());
    fs::remove_file(&path).unwrap();
    assert_eq!(restore(&trash["revision"]).unwrap(), refreshed);
    assert_eq!(fs::read(&path).unwrap(), raw.as_bytes());
    assert!(library(&state)["trash"].as_array().unwrap().is_empty());
    assert!(state.table_entries().unwrap().is_empty());
}

#[test]
fn frame_lock_round_trips_and_cannot_be_downgraded() {
    let (_dir, state, root) = setup();
    let original = save_scene(&state, &draft()).unwrap();
    let mut scene = original.clone();
    scene["items"][0]["frameLocked"] = json!(true);
    let save = |s: &Value| command(&state, json!({"action":"save","scene":s}));
    let current = save(&scene).unwrap();
    assert!(current["items"][0]["frameLocked"].as_bool().unwrap());
    let path = find(&root, current["id"].as_str().unwrap())
        .unwrap()
        .unwrap()
        .path;
    let raw = fs::read(&path).unwrap();
    assert_eq!(library(&state)["scenes"][0], current);
    let mut old = current.clone();
    old["version"] = json!(1);
    old["items"][0]["frameLocked"] = json!(false);
    assert!(save(&old).is_err());
    assert!(
        command(
            &state,
            json!({"action":"delete","playbackRevision":0,"id":old["id"],"revision":old["revision"]})
        )
        .is_err()
    );
    assert_eq!(fs::read(&path).unwrap(), raw);
    let mut clear = current;
    clear["items"][0]["frameLocked"] = json!(false);
    let updated = save(&clear).unwrap();
    assert_eq!(library(&state)["scenes"][0], updated);
}

#[test]
fn companions_round_trip_private_notes_and_ids_through_backup_and_rename() {
    let (dir, state, root) = setup();
    let settings = json!({"pins":true,"routes":false,"territories":true});
    let mut layout = draft();
    layout["items"][0]["annotations"] = settings.clone();
    let scene = save_scene(&state, &layout).unwrap();
    let save = |record: &Value| command(&state, json!({"action":"saveRecord","record":record}));
    let slot = json!({"kind":"map","id":Uuid::new_v4().to_string(),"rect":[0,0,1,1],"fit":"cover","transparent":true,"annotations":settings,"sourceId":"SECRET","text":"GUARD"});
    let template=save(&json!({"name":"Frames","version":TEMPLATE_VERSION,"data":{"kind":"template","canvas":[16,9],"slots":[slot]}})).unwrap();
    assert_eq!(template["data"]["slots"][0]["annotations"], settings);
    assert!(template["data"]["slots"][0].get("sourceId").is_none());
    assert!(!template.to_string().contains("GUARD"));
    let cue = || json!({"id":Uuid::new_v4().to_string(),"sceneId":scene["id"],"note":"Secret order","sessionId":"weekend","beatId":"beat-id"});
    let playlist =
        save(&json!({"name":"Queue","version":1,"data":{"kind":"playlist","cues":[cue(),cue()]}}))
            .unwrap();
    let path = files(&root, "scenes/playlists").unwrap().pop().unwrap();
    let renamed = path.with_file_name("renamed.md");
    fs::rename(path, &renamed).unwrap();
    let raw = fs::read_to_string(&renamed)
        .unwrap()
        .replacen("---\n", "---\nfuture: keep\n", 1)
        + "\r\n## GM only\n";
    fs::write(&renamed, raw).unwrap();
    assert!(
        state
            .apply_disk_changes(std::slice::from_ref(&renamed))
            .unwrap()
            .scenes_changed
    );
    assert!(save(&playlist).is_err());
    let mut queue = library(&state)["records"][1].clone();
    assert_eq!(queue["id"], playlist["id"]);
    queue["data"]["cues"].as_array_mut().unwrap().reverse();
    let queue = save(&queue).unwrap();
    assert_eq!(queue["data"]["cues"][0], playlist["data"]["cues"][1]);
    let saved = fs::read_to_string(&renamed).unwrap();
    assert!(saved.contains("future: keep") && saved.ends_with("\r\n## GM only\n"));
    let mut invalid = queue.clone();
    invalid["data"]["cues"][1]["id"] = invalid["data"]["cues"][0]["id"].clone();
    assert!(save(&invalid).is_err());
    assert!(
        command(
            &state,
            json!({"action":"saveRecord","record":queue,"playbackRevision":0})
        )
        .is_err()
    );
    command(
        &state,
        json!({"action":"delete","id":scene["id"],"revision":scene["revision"]}),
    )
    .unwrap();
    let before = library(&state);
    assert!(before["scenes"].as_array().unwrap().is_empty());
    assert_eq!(before["trash"][0], scene);
    assert_eq!(before["records"][0], template);
    assert_eq!(before["records"][1], queue);
    assert!(state.table_entries().unwrap().is_empty());
    let path = dir.path().join("backup.zip");
    state
        .backup_campaign(&state.current_campaign().unwrap(), &path)
        .unwrap();
    let restored = dir.path().join("restored");
    zip::ZipArchive::new(File::open(path).unwrap())
        .unwrap()
        .extract(&restored)
        .unwrap();
    state
        .open_campaign(restored.to_str().unwrap().into())
        .unwrap();
    assert_eq!(library(&state), before);
    assert!(state.table_entries().unwrap().is_empty());
}

#[test]
fn a_beat_link_requires_saved_ids_and_preserves_the_session() {
    let (_dir, state, root) = setup();
    let campaign = state.current_campaign().unwrap();
    let fields = json!({"shared":true,"unknown":{"data":null},"beats":[
        {"title":"Cross","extra":42},{"id":"stable","title":"Dock","notes":"Secret"},
        {"id":null,"title":"Cross"},{"id":"same"},{"id":"same"}
    ]});
    let page = state
        .create_element(
            "session",
            "Session",
            Some(serde_json::from_value(fields.clone()).unwrap()),
        )
        .unwrap();
    let id = &page.meta.id;
    let path = root.join(&page.meta.path);
    let raw = fs::read_to_string(&path).unwrap();
    fs::write(
        &path,
        raw.replace("# Session\n", "\n\r\n# Private\n---\n**clue**"),
    )
    .unwrap();
    let before = state.read_element(id).unwrap();
    assert!(save_beat_ids(&state, &campaign, id, &page.version).is_err());
    let saved = save_beat_ids(&state, &campaign, id, &before.version).unwrap();
    let beats = &saved.meta.extra["beats"];
    assert!(beats[0]["id"].as_str().is_some_and(|s| s.len() == 8));
    assert_ne!(beats[0]["id"], beats[2]["id"]);
    assert_eq!(beats[0]["extra"], 42);
    assert_eq!(beats[1], fields["beats"][1]);
    assert_eq!(beats[3]["id"], "same");
    assert_eq!(beats[4]["id"], "same");
    assert_eq!(saved.meta.extra["unknown"], fields["unknown"]);
    assert_eq!(saved.body, before.body);
    let again = save_beat_ids(&state, &campaign, id, &saved.version).unwrap();
    assert_eq!(again.version, saved.version);
    let public = crate::table::share::shared_element(&state, id, None)
        .unwrap()
        .unwrap();
    assert!(!public.meta.extra.contains_key("beats"));
}
