use super::*;
use crate::table::share::scene::visual::{
    project_visual_verified, visual_approval, visual_approvals,
};

fn with_cues() -> Value {
    let mut scene = draft();
    scene["version"] = json!(5);
    scene["visualCues"] = json!([
        {"id":Uuid::new_v4().to_string(),"kind":"title","name":"Secret label","color":"#eeeeee",
         "text":"Port\nBeacon","placement":"bottom","durationMs":1000,"cueEvent":"show"},
        {"id":Uuid::new_v4().to_string(),"kind":"focus","name":"Cliff","color":"#22BD2A",
         "center":[0.1,0.6],"radius":0.15,"durationMs":30000},
        {"id":Uuid::new_v4().to_string(),"kind":"edge","name":"Alarm","color":"#ff4444",
         "icon":"bell","durationMs":2000,"trackId":Uuid::new_v4().to_string()}
    ]);
    scene
}

fn edit_scene(state: &AppState, mut input: Value, modern: bool) -> Result<Value, String> {
    input["sceneVersion"] = json!(if modern { 5 } else { 4 });
    input["audioGroups"] = json!(true);
    input["audioPlaylist"] = json!(true);
    input["multiVideo"] = json!(true);
    input["mapAnnotationsV1"] = json!(true);
    input["playbackRevision"] = json!(u32::from(modern));
    command(state, input)
}

#[test]
fn ordered_cues_preserve_extensions_by_id_without_reinstating_cleared_fields() {
    let (_dir, state, root) = setup();
    let save = |scene: &Value| edit_scene(&state, json!({"action":"save","scene":scene}), true);
    let first = save(&with_cues()).unwrap();
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let mut layout_before = layout(path.clone(), None).unwrap().unwrap();
    layout_before.header["visualCues"][0]["future"] =
        yaml::to_value(json!({"font":"ink"})).unwrap();
    fs::write(
        &path,
        document(&layout_before.header, &layout_before.scene.notes).unwrap(),
    )
    .unwrap();
    assert!(save(&first).unwrap_err().starts_with("conflict:"));
    let mut list = edit_scene(&state, json!({"action":"list"}), true).unwrap();
    assert_eq!(list["playbackRevision"], 1);
    let mut scene = list["scenes"][0].take();
    scene["visualCues"].as_array_mut().unwrap().reverse();
    scene["visualCues"][0]
        .as_object_mut()
        .unwrap()
        .remove("trackId");
    scene["visualCues"][2]
        .as_object_mut()
        .unwrap()
        .remove("cueEvent");
    let mut updated = save(&scene).unwrap();
    let after = layout(path.clone(), None).unwrap().unwrap();
    assert_eq!(after.scene.notes, first["notes"]);
    assert_eq!(after.header["visualCues"][2]["future"]["font"], "ink");
    assert!(after.header["visualCues"][0].get("trackId").is_none());
    assert!(after.header["visualCues"][2].get("cueEvent").is_none());
    updated["visualCues"] = json!([]);
    let cleared = save(&updated).unwrap();
    assert_eq!(cleared["version"], 5);
    assert!(
        layout(path, None)
            .unwrap()
            .unwrap()
            .header
            .get("visualCues")
            .is_none()
    );
}

#[test]
fn v4_editor_cannot_downgrade_delete_or_restore_a_cue_scene() {
    let (_dir, state, _) = setup();
    let call = |msg, modern| edit_scene(&state, msg, modern);
    let scene = call(json!({"action":"save","scene":with_cues()}), true).unwrap();
    assert_eq!(
        call(json!({"action":"list"}), false).unwrap()["scenes"],
        json!([])
    );
    let mut old = scene.clone();
    old["version"] = json!(4);
    old.as_object_mut().unwrap().remove("visualCues");
    for modern in [false, true] {
        assert!(call(json!({"action":"save","scene":old}), modern).is_err());
    }
    for action in ["delete", "restore"] {
        let msg = json!({"action":action,"id":scene["id"],"revision":scene["revision"]});
        assert!(call(msg.clone(), false).is_err());
        assert_eq!(call(msg, true).unwrap(), scene);
    }
    let no_cap = command(
        &state,
        json!({"action":"list","sceneVersion":5,"audioGroups":true}),
    )
    .unwrap();
    assert_eq!(no_cap["sceneVersion"], 4);
    assert_eq!(no_cap["scenes"], json!([]));
}

#[test]
fn invalid_effects_and_ambiguous_triggers_are_refused() {
    let (_dir, state, _) = setup();
    let scene = with_cues();
    for (index, key, value) in [
        (0, "text", json!(" ")),
        (0, "text", json!("A\nB\nC")),
        (0, "text", json!("🌊".repeat(101))),
        (0, "text", json!("A\rB")),
        (0, "placement", json!("left")),
        (0, "color", json!("#ff123x")),
        (0, "durationMs", json!(999)),
        (1, "durationMs", json!(30001)),
        (1, "center", json!([1.1, 0.5])),
        (1, "radius", json!(-0.1)),
        (1, "cueEvent", json!("show")),
        (2, "cueEvent", json!("turn")),
        (2, "icon", json!("custom")),
        (2, "text", json!("private")),
        (2, "kind", json!("image")),
        (2, "id", scene["visualCues"][0]["id"].clone()),
    ] {
        let mut bad = scene.clone();
        bad["visualCues"][index][key] = value;
        assert!(
            edit_scene(&state, json!({"action":"save","scene":bad}), true).is_err(),
            "{key}"
        );
    }
    let mut bad = scene.clone();
    bad["version"] = json!(4);
    assert!(edit_scene(&state, json!({"action":"save","scene":bad}), true).is_err());
    let mut full = scene.clone();
    for _ in 0..10 {
        let mut other = scene["visualCues"][1].clone();
        other["id"] = json!(Uuid::new_v4().to_string());
        full["visualCues"].as_array_mut().unwrap().push(other);
    }
    assert!(edit_scene(&state, json!({"action":"save","scene":full}), true).is_err());
}

fn rich(state: &AppState, mut input: Value) -> Result<Value, String> {
    input["sceneVersion"] = json!(6);
    input["audioGroups"] = json!(true);
    input["playbackRevision"] = json!(1);

    command(state, input)
}

fn enhanced(image: &str) -> Value {
    let mut scene = draft();
    scene["version"] = json!(6);
    let cue = |kind: &str| {
        json!({
            "id":Uuid::new_v4().to_string(), "name":"GM label", "color":"#44bb22",
            "kind":kind, "durationMs":3000
        })
    };
    let mut card = cue("image");
    card["sourceId"] = json!(image);
    card["placement"] = json!("left");
    let mut map = cue("highlight");
    map["sourceId"] = scene["items"][0]["sourceId"].clone();
    map["layerId"] = scene["items"][0]["id"].clone();
    map["featureId"] = json!("9db30e91");
    map["radius"] = json!(0.2);
    scene["visualCues"] = json!([card, map, cue("rain"), cue("mist")]);
    scene
}

#[test]
fn rich_visuals_require_editor_support_and_only_keep_current_preset_fields() {
    let (_dir, state, _) = setup();
    let save = |scene: &Value| rich(&state, json!({"action":"save","scene":scene}));
    let scene = enhanced(&Uuid::new_v4().to_string());
    for (index, field, value) in [
        (0, "sourceId", json!("secret.png")),
        (0, "placement", json!("bottom")),
        (0, "cueEvent", json!("show")),
        (1, "cueEvent", json!("turn")),
        (1, "sourceId", Value::Null),
        (1, "layerId", json!("a")),
        (1, "featureId", json!(" ")),
        (1, "radius", json!(0.99)),
        (2, "sourceId", json!("mist")),
        (3, "text", json!("hidden text")),
    ] {
        let mut invalid = scene.clone();
        invalid["visualCues"][index][field] = value;
        assert!(save(&invalid).is_err(), "{index} {field}");
    }
    let mut invalid = scene.clone();
    invalid["version"] = json!(5);
    assert!(save(&invalid).is_err());
    let mut saved = save(&scene).unwrap();
    let mut old = json!({"action":"list","sceneVersion":5,"audioGroups":true,"playbackRevision":1});
    let v5 = command(&state, old.clone()).unwrap();
    assert_eq!(v5["sceneVersion"], 5);
    assert_eq!(v5["scenes"], json!([]));
    old["sceneVersion"] = json!(6);
    let v6 = command(&state, old).unwrap();
    assert_eq!(v6["playbackRevision"], 1);
    assert_eq!(v6["scenes"][0], saved);
    assert!(edit_scene(&state, json!({"action":"save","scene":saved}), true).is_err());
    for action in ["delete", "restore"] {
        let input = json!({"action":action, "id":saved["id"], "revision":saved["revision"]});
        assert!(edit_scene(&state, input.clone(), true).is_err());
        assert_eq!(rich(&state, input).unwrap(), saved);
    }
    let cue = &mut saved["visualCues"][1];
    *cue = json!({"id":cue["id"], "kind":"rain", "cueEvent":"show", "name":"Rain",
                  "color":"#0000ff","durationMs":3000});
    let once = save(&saved).unwrap();
    let listed = rich(&state, json!({"action":"list"})).unwrap();
    assert_eq!(listed["scenes"][0], once);
    let mut empty = once;
    empty["visualCues"] = json!([]);
    assert_eq!(save(&empty).unwrap()["version"], 6);
}

#[test]
fn waves_round_trip_only_for_editors_with_v8_support() {
    let (_dir, state, _) = setup();
    let edit = |mut input: Value, waves: bool| {
        input["sceneVersion"] = json!(if waves { 8 } else { 7 });
        input["audioGroups"] = json!(true);
        input["playbackRevision"] = json!(1);

        command(&state, input)
    };
    let mut scene = draft();
    scene["version"] = json!(8);
    scene["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(), "name":"Surf", "color":"#65b5dd",
        "kind":"waves", "durationMs":4000, "strength":42
    }]);
    let save = json!({"action":"save","scene":scene});
    assert!(edit(save.clone(), false).is_err());
    let saved = edit(save, true).unwrap();
    let old = edit(json!({"action":"list"}), false).unwrap();
    assert_eq!(old["sceneVersion"], 7);
    assert_eq!(old["scenes"], json!([]));
    let list = edit(json!({"action":"list"}), true).unwrap();
    assert_eq!(list["playbackRevision"], 1);
    assert_eq!(list["scenes"][0]["visualCues"], saved["visualCues"]);
}

#[test]
fn weather_strength_and_thunder_need_v7_and_round_trip_without_private_fields_on_screen() {
    let (_dir, state, _) = setup();
    let edit = |mut input: Value| {
        input["sceneVersion"] = json!(7);
        input["audioGroups"] = json!(true);
        input["playbackRevision"] = json!(1);

        command(&state, input)
    };
    let save = |scene: &Value| edit(json!({"action":"save","scene":scene}));
    let mut scene = draft();
    scene["version"] = json!(6);
    let cue = |kind: &str| {
        json!({
            "id":Uuid::new_v4().to_string(), "name":"Private label", "color":"#123456",
            "kind":kind, "durationMs":4000
        })
    };
    scene["visualCues"] = json!([cue("rain"), cue("mist")]);
    let original = save(&scene).unwrap();
    assert_eq!(original["version"], 6);
    assert!(original["visualCues"][0].get("strength").is_none());
    scene = original;
    scene["visualCues"][0]["strength"] = json!(1);
    assert!(save(&scene).is_err());
    scene["visualCues"][0]
        .as_object_mut()
        .unwrap()
        .remove("strength");
    scene["visualCues"]
        .as_array_mut()
        .unwrap()
        .push(cue("thunder"));
    assert!(save(&scene).is_err());
    scene["visualCues"][0]["strength"] = json!(1);
    scene["visualCues"][1]["strength"] = json!(100);
    scene["visualCues"][2]["strength"] = json!(73);
    scene["visualCues"][2]["flash"] = json!(false);
    scene["visualCues"][2]["trackId"] = json!(Uuid::new_v4().to_string());
    scene["version"] = json!(7);
    for strength in [json!(0), json!(101), json!(50.1), json!(-1)] {
        let mut bad = scene.clone();
        bad["visualCues"][0]["strength"] = strength;
        assert!(save(&bad).is_err());
    }
    let mut bad = scene.clone();
    bad["visualCues"][0]["flash"] = json!(true);
    assert!(save(&bad).is_err());
    bad["visualCues"][0]
        .as_object_mut()
        .unwrap()
        .remove("flash");
    bad["visualCues"][0]["kind"] = json!("edge");
    bad["visualCues"][0]["icon"] = json!("bell");
    assert!(save(&bad).is_err());
    assert!(rich(&state, json!({"action":"save","scene":scene})).is_err());
    let saved = save(&scene).unwrap();
    let old = rich(&state, json!({"action":"list"})).unwrap();
    assert_eq!(old["sceneVersion"], 6);
    assert_eq!(old["scenes"], json!([]));
    let latest = edit(json!({"action":"list"})).unwrap();
    assert_eq!(latest["sceneVersion"], 7);
    assert_eq!(latest["scenes"][0], saved);
    let layout: Scene = serde_json::from_value(saved.clone()).unwrap();
    let effect = project_visual_verified(&state, &layout, &layout.visual_cues[2], None).unwrap();
    assert_eq!(
        effect,
        json!({"kind":"thunder","color":"#123456","durationMs":4000,"strength":73,"flash":false})
    );
    let mut changed = saved;
    let rain = &mut changed["visualCues"][0];
    rain["kind"] = json!("edge");
    rain["icon"] = json!("star");
    rain.as_object_mut().unwrap().remove("strength");
    // Enabling the default flash again removes the explicit opt-out.
    changed["visualCues"][2]
        .as_object_mut()
        .unwrap()
        .remove("flash");
    save(&changed).unwrap();
    let listed = edit(json!({"action":"list"})).unwrap();
    assert!(listed["scenes"][0]["visualCues"][2].get("flash").is_none());
    assert!(
        listed["scenes"][0]["visualCues"][0]
            .get("strength")
            .is_none()
    );
}

#[test]
fn picture_cards_recheck_active_and_recoverable_references_and_revoke_without_hiding_the_scene() {
    let (_dir, state, _) = setup();
    let image = approve(&state, &import(&state, &picture(52)), true).unwrap();
    let draft = enhanced(image["id"].as_str().unwrap());
    let saved = rich(&state, json!({"action":"save","scene":draft})).unwrap();
    let scene: Scene = serde_json::from_value(saved.clone()).unwrap();
    let cue = &scene.visual_cues[0];
    let proof = visual_approval(&state, &scene, cue).unwrap();
    assert_eq!(visual_approvals(&state, &scene).len(), 1);
    assert!(project_visual_verified(&state, &scene, cue, Some(&proof)).is_ok());
    let record = approve(&state, &image, false).unwrap();
    assert!(visual_approvals(&state, &scene).is_empty());
    assert!(project_visual_verified(&state, &scene, cue, Some(&proof)).is_err());
    assert_eq!(
        rich(&state, json!({"action":"list"})).unwrap()["scenes"][0],
        saved
    );
    let mut remove =
        json!({"action":"remove","id":image["id"],"revision":record["revision"],"references":[]});
    assert!(command(&state, remove.clone()).is_err());
    rich(
        &state,
        json!({"action":"delete","id":saved["id"],"revision":saved["revision"]}),
    )
    .unwrap();
    assert!(command(&state, remove.clone()).is_err());
    remove["trashReferences"] = json!([[saved["id"], saved["revision"]]]);
    command(&state, remove).unwrap();
}

fn recipe_call(state: &AppState, mut input: Value, level: usize) -> Result<Value, String> {
    input["campaignId"] = json!(state.current_campaign().unwrap().id);
    input["sceneVersion"] = json!(8 + level);
    input["audioGroups"] = json!(true);
    input["playbackRevision"] = json!(1);
    input["effectLibrary"] = json!(true);
    command(state, input)
}

fn recipe_draft(level: usize) -> Value {
    let fixture: Value =
        serde_json::from_str(include_str!("../../../../../tests/effect-recipes.json")).unwrap();
    let mut scene = draft();
    scene["version"] = json!(8 + level);
    let mut cue = json!({"id":Uuid::new_v4().to_string(),"kind":"atmosphere","name":"GM eyes only",
        "color":"#dba901","durationMs":5000,"recipe":fixture["valid"][level-1]});
    if level == 3 {
        cue["sourceId"] = json!(Uuid::new_v4().to_string());
    }
    scene["visualCues"] = json!([cue]);
    scene
}

fn grouped() -> Value {
    let mut scene = with_cues();
    scene["version"] = json!(12);
    let group = Uuid::new_v4().to_string();
    scene["visualCueGroups"] = json!([
        {"id":group,"name":"Landing","mode":"together"},
        {"id":Uuid::new_v4().to_string(),"name":"Elsewhere","mode":"individual"}
    ]);
    for cue in scene["visualCues"].as_array_mut().unwrap() {
        cue["groupId"] = json!(group);
    }
    scene
}

fn group_call(state: &AppState, mut input: Value) -> Result<Value, String> {
    input["sceneVersion"] = json!(12);
    input["audioGroups"] = json!(true);
    input["playbackRevision"] = json!(1);
    command(state, input)
}

#[test]
fn cue_groups_require_one_valid_membership_and_allow_empty_groups() {
    let (_dir, state, _) = setup();
    let scene = grouped();
    let save = |scene| group_call(&state, json!({"action":"save","scene":scene}));
    let mut cases = vec![];
    for (key, value) in [
        ("id", scene["visualCueGroups"][0]["id"].clone()),
        ("id", scene["visualCues"][0]["id"].clone()),
        ("id", scene["items"][0]["id"].clone()),
        ("id", json!("not a UUID")),
        ("name", json!("  LANDING  ")),
        ("name", json!(" ")),
        ("mode", json!("playlist")),
    ] {
        let mut bad = scene.clone();
        bad["visualCueGroups"][1][key] = value;
        cases.push(bad);
    }
    let mut old = scene.clone();
    old["version"] = json!(11);
    cases.push(old);
    let mut none = scene.clone();
    none["visualCueGroups"] = json!([]);
    cases.push(none);
    for missing in [Value::Null, json!(Uuid::new_v4().to_string())] {
        let mut bad = scene.clone();
        bad["visualCues"][1]["groupId"] = missing;
        cases.push(bad);
    }
    for bad in cases {
        assert!(save(bad).is_err());
    }
    let mut empty = scene;
    empty["visualCues"] = json!([]);
    for index in 2..=12 {
        empty["visualCueGroups"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":Uuid::new_v4().to_string(),"name":format!("Group {index}"),"mode":"individual"
            }));
    }
    assert!(save(empty.clone()).is_err());
    empty["visualCueGroups"].as_array_mut().unwrap().pop();
    assert_eq!(
        save(empty).unwrap()["visualCueGroups"]
            .as_array()
            .unwrap()
            .len(),
        12
    );
}

#[test]
fn cue_groups_require_the_playback_revision_and_preserve_extensions_by_id() {
    let (_dir, state, root) = setup();
    let call = |msg| group_call(&state, msg);
    let old = |msg| recipe_call(&state, msg, 3);
    let save = |scene| call(json!({"action":"save","scene":scene}));
    let original = grouped();
    let first = save(original.clone()).unwrap();
    assert_eq!(old(json!({"action":"list"})).unwrap()["scenes"], json!([]));
    for (stack, version, expected) in [
        (false, 12, 4),
        (true, 11, 11),
        (true, 10, 10),
        (true, 12, 12),
    ] {
        let input = json!({"action":"list","sceneVersion":version,"audioGroups":true,"playbackRevision":u32::from(stack)});
        let list = command(&state, input).unwrap();
        assert_eq!(list["sceneVersion"], expected);
        assert_eq!(list["playbackRevision"], crate::table::PLAYBACK_REVISION);
        assert_eq!(list["scenes"].as_array().unwrap().is_empty(), expected < 12);
    }
    let mut legacy = with_cues();
    legacy["id"] = first["id"].clone();
    legacy["revision"] = first["revision"].clone();
    assert!(old(json!({"action":"save","scene":legacy})).is_err());
    for action in ["delete", "restore"] {
        let msg = json!({"action":action,"id":first["id"],"revision":first["revision"]});
        assert!(old(msg.clone()).is_err());
        assert_eq!(call(msg).unwrap(), first);
    }
    let path = files(&root, SCENES).unwrap().pop().unwrap();
    let mut entry = layout(path.clone(), None).unwrap().unwrap();
    entry.header["visualCueGroups"][0]["future"] = "retained".into();
    fs::write(&path, document(&entry.header, &entry.scene.notes).unwrap()).unwrap();
    let mut changed = call(json!({"action":"list"})).unwrap()["scenes"][0].take();
    changed["visualCueGroups"].as_array_mut().unwrap().reverse();
    changed["visualCueGroups"][1]["name"] = json!("Arrival");
    changed["visualCues"].as_array_mut().unwrap().reverse();
    changed["visualCues"][0]["groupId"] = changed["visualCueGroups"][0]["id"].clone();
    let mut current = save(changed).unwrap();
    assert_eq!(
        call(json!({"action":"list"})).unwrap()["scenes"][0],
        current
    );
    let entry = layout(path.clone(), None).unwrap().unwrap();
    assert_eq!(entry.header["visualCueGroups"][1]["future"], "retained");
    assert_eq!(entry.scene.notes, original["notes"]);
    current["visualCueGroups"] = json!([]);
    for cue in current["visualCues"].as_array_mut().unwrap() {
        cue.as_object_mut().unwrap().remove("groupId");
    }
    let cleared = save(current).unwrap();
    assert_eq!(
        call(json!({"action":"list"})).unwrap()["scenes"][0],
        cleared
    );
    let entry = layout(path, None).unwrap().unwrap();
    assert!(entry.header.get("visualCueGroups").is_none());
    assert!(entry.header["visualCues"][0].get("groupId").is_none());
}

#[test]
fn every_recipe_level_requires_the_corresponding_editor_even_in_trash() {
    for level in 1..=3 {
        let (_dir, state, root) = setup();
        let scene = recipe_draft(level);
        let edit = |input, version| recipe_call(&state, input, version);
        let save = json!({"action":"save","scene":scene});
        assert!(edit(save.clone(), level - 1).is_err());
        let mut low = save.clone();
        low["scene"]["version"] = json!(7 + level);
        assert!(edit(low, 3).is_err());
        let mut auto = save.clone();
        auto["scene"]["visualCues"][0]["cueEvent"] = json!("show");
        assert!(edit(auto, 3).is_err());
        let saved = edit(save, level).unwrap();
        let path = files(&root, SCENES).unwrap().pop().unwrap();
        let original = fs::read(&path).unwrap();
        let old = edit(json!({"action":"list"}), level - 1).unwrap();
        assert_eq!(old["scenes"], json!([]));
        assert_eq!(old["sceneVersion"], 7 + level);
        assert_eq!(
            edit(json!({"action":"list"}), level).unwrap()["scenes"][0],
            saved
        );
        let mut down = saved.clone();
        down["version"] = json!(7 + level);
        down["visualCues"] = json!([]);
        assert!(edit(json!({"action":"save","scene":down}), 3).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        for action in ["delete", "restore"] {
            let msg = json!({"action":action,"id":saved["id"],"revision":saved["revision"]});
            assert!(edit(msg.clone(), level - 1).is_err());
            assert_eq!(edit(msg, level).unwrap(), saved);
        }
        assert_eq!(fs::read(&path).unwrap(), original);
    }
}

#[test]
fn artwork_requires_approved_transparent_png_and_is_bound_to_a_public_rendition() {
    use crate::table::share::scene::visual::simple_visual;
    let (_dir, state, _) = setup();
    let mut file = Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(900, 450, image::Rgba([0, 187, 55, 126]))
        .write_to(&mut file, image::ImageFormat::Png)
        .unwrap();
    let mut bytes = file.into_inner();
    bytes.extend_from_slice(b"private artist attribution");
    let record = approve(&state, &import(&state, &bytes), true).unwrap();
    let mut value = recipe_draft(3);
    value["visualCues"][0]["sourceId"] = record["id"].clone();
    let scene: Scene = serde_json::from_value(value.clone()).unwrap();
    let cue = &scene.visual_cues[0];
    assert!(simple_visual(cue).is_none());
    let proof = visual_approval(&state, &scene, cue).unwrap();
    let public = project_visual_verified(&state, &scene, cue, Some(&proof)).unwrap();
    assert_eq!(public["recipe"]["layers"].as_array().unwrap().len(), 2);
    assert_eq!(public["recipe"]["layers"][1]["renderer"], "artwork");
    for private in [
        "GM eyes",
        "hidden",
        "mist",
        "sourceId",
        record["id"].as_str().unwrap(),
    ] {
        assert!(!public.to_string().contains(private));
    }
    let image = BASE64_STANDARD
        .decode(public["data"].as_str().unwrap())
        .unwrap();
    assert!(!image.windows(7).any(|v| v == b"private"));
    let read = image::load_from_memory(&image).unwrap().to_rgba8();
    assert_eq!((read.width(), read.height()), (512, 256));
    assert_eq!(read.get_pixel(0, 0)[3], 126);
    let opaque = approve(&state, &import(&state, &picture(88)), true).unwrap();
    value["visualCues"][0]["sourceId"] = opaque["id"].clone();
    let other: Scene = serde_json::from_value(value).unwrap();
    let opaque_proof = visual_approval(&state, &other, &other.visual_cues[0]).unwrap();
    let failed =
        project_visual_verified(&state, &other, &other.visual_cues[0], Some(&opaque_proof))
            .unwrap_err();
    assert!(failed.contains("transparent PNG"), "{failed}");
    let effect = json!({"version":1,"name":"Aurora","artworkId":record["id"],"archived":true,
        "data":{"kind":"atmosphere","color":cue.color,"recipe":cue.recipe}});
    let saved = recipe_call(
        &state,
        json!({"action":"effects","request":{"action":"save","effect":effect}}),
        3,
    )
    .unwrap();
    assert!(
        recipe_call(
            &state,
            json!({"action":"effects","request":{"action":"previewExport","selection":[
        {"id":saved["effect"]["id"],"revision":saved["revision"]}]}}),
            3
        )
        .is_err()
    );
    let revoked = approve(&state, &record, false).unwrap();
    assert!(project_visual_verified(&state, &scene, cue, Some(&proof)).is_err());
    assert!(visual_approvals(&state, &scene).is_empty());
    assert!(
        command(
            &state,
            json!({"action":"remove","id":record["id"],"revision":revoked["revision"],
        "references":[]})
        )
        .unwrap_err()
        .contains("Aurora")
    );
    // Restore the saved style and replace its artwork. The old key must
    // disappear from disk as well as from the response to the editor.
    let mut updated = saved["effect"].clone();
    updated["archived"] = json!(false);
    updated.as_object_mut().unwrap().remove("artworkId");
    updated["data"]["recipe"] = recipe_draft(1)["visualCues"][0]["recipe"].clone();
    let unlinked = recipe_call(
        &state,
        json!({"action":"effects","request":{"action":"save","effect":updated,
            "revision":saved["revision"]}}),
        3,
    )
    .unwrap();
    assert_eq!(unlinked["effect"]["id"], saved["effect"]["id"]);
    assert!(unlinked["effect"].get("artworkId").is_none());
    command(
        &state,
        json!({"action":"remove","id":record["id"],"revision":revoked["revision"],
            "references":[]}),
    )
    .unwrap();
}
