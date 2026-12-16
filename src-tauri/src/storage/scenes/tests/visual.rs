use super::*;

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
    input["visualCuesV1"] = json!(modern);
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
    assert_eq!(list["visualCuesV1"], true);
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
