use super::*;

fn setup() -> (tempfile::TempDir, AppState, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = dir.path().join("campaign");
    state
        .create_campaign(root.to_str().unwrap().into(), "The coast".into(), None)
        .unwrap();
    (dir, state, root)
}

fn request(state: &AppState, payload: Value) -> Value {
    json!({"action":"effects","campaignId":state.current_campaign().unwrap().id,"effectLibrary":true,
        "sceneVersion":11,"audioGroups":true,"visualCuesV1":true,"visualCuesV2":true,
        "visualCuesV3":true,"visualCuesV4":true,"recipeLevel":3,"request":payload})
}

fn call(state: &AppState, payload: Value) -> Result<Value, String> {
    super::super::command(state, request(state, payload))
}

fn recipes() -> Value {
    serde_json::from_str(include_str!("../../../../../tests/effect-recipes.json")).unwrap()
}

#[test]
fn common_recipe_contract() {
    let fixtures = recipes();
    for value in fixtures["valid"].as_array().unwrap() {
        let recipe: visual::EffectRecipe = serde_json::from_value(value.clone()).unwrap();
        let from_yaml: visual::EffectRecipe =
            yaml::from_str(&yaml::to_string(&recipe).unwrap()).unwrap();
        assert_eq!(recipe, from_yaml);
        recipe.validate().unwrap();
        let public = recipe.project().unwrap();
        for layer in public["layers"].as_array().unwrap() {
            assert!(layer.get("id").is_none() && layer.get("hidden").is_none());
        }
        if recipe.version == 3 {
            assert_eq!(public["layers"].as_array().unwrap().len(), 2);
            assert_eq!(
                recipe.swatches("#abcdef"),
                vec![("glow", "#abcdef"), ("artwork", "#abcdef")]
            );
        }
    }
    for value in fixtures["invalid"].as_array().unwrap() {
        let parsed = serde_json::from_value::<visual::EffectRecipe>(value.clone())
            .map_err(error)
            .and_then(|r| r.validate());
        assert!(parsed.is_err(), "accepted {value}");
    }
}

fn effect() -> Value {
    json!({"version":1,"name":"Lantern ash","tags":["night","fire"],
       "data":{"kind":"atmosphere","color":"#ffb34f","strength":55,"recipe":recipes()["valid"][1]}})
}

#[test]
fn edits_preserve_private_extensions_by_id_and_conflict_on_external_changes() {
    let (_dir, state, root) = setup();
    let save =
        |e: &Value, r: &Value| call(&state, json!({"action":"save","effect":e,"revision":r}));
    let list = || call(&state, json!({"action":"list"})).unwrap();
    let first = save(&effect(), &Value::Null).unwrap();
    let id = &first["effect"]["id"];
    let path = files(&root, DIR).unwrap().pop().unwrap();
    assert_eq!(
        path.file_stem().unwrap().to_str().unwrap(),
        id.as_str().unwrap()
    );
    let moved = path.with_file_name("renamed.md");
    let mut header = yaml::to_value(&first["effect"]).unwrap();
    header["extra"] = "secret".into();
    header["data"]["recipe"]["layers"][0]["x-notes"] = "for the GM".into();
    fs::rename(&path, &moved).unwrap();
    fs::write(&moved, document(&header, "\nGM notes\n").unwrap()).unwrap();
    assert_eq!(
        save(&first["effect"], &first["revision"]).unwrap_err(),
        CONFLICT
    );
    let gallery = list();
    assert_eq!(gallery["effects"].as_array().unwrap().len(), 1);
    assert!(gallery["effects"][0].get("data").is_none());
    assert_eq!(
        gallery["effects"][0]["swatches"],
        json!([
            ["mist", "#78bc90"],
            ["glow", "#ffb34f"],
            ["vignette", "#061b30"]
        ])
    );
    let read = json!({"action":"read","id":id,"revision":gallery["effects"][0]["revision"]});
    let mut result = call(&state, read.clone()).unwrap();
    result["effect"]["data"]["recipe"]["layers"]
        .as_array_mut()
        .unwrap()
        .reverse();
    result["effect"]["archived"] = json!(true);
    save(&result["effect"], &result["revision"]).unwrap();
    assert!(call(&state, read).is_err());
    let bytes = fs::read(&moved).unwrap();
    let (updated, body) = front(&bytes).unwrap();
    assert_eq!(updated["extra"], "secret");
    assert_eq!(
        updated["data"]["recipe"]["layers"][2]["x-notes"],
        "for the GM"
    );
    assert_eq!(body, "\nGM notes\n");
    fs::copy(&moved, &path).unwrap();
    let ambiguous = list();
    assert_eq!(ambiguous["effects"], json!([]));
    assert_eq!(ambiguous["warnings"].as_array().unwrap().len(), 1);
}

#[test]
fn only_capable_gms_can_save_and_effect_writes_do_not_invalidate_layouts() {
    let (_dir, state, root) = setup();
    let mut input = request(&state, json!({"action":"save","effect":effect()}));
    let send = |v: Value| super::super::command_with_guard(&state, v, false, || Ok(()));
    input["recipeLevel"] = json!(1);
    assert!(send(input.clone()).is_err());
    input["recipeLevel"] = json!(2);
    input["effectLibrary"] = json!(false);
    assert!(send(input.clone()).is_err());
    input["effectLibrary"] = json!(true);
    assert!(
        super::super::command_with_guard(&state, input.clone(), false, || Err::<(), String>(
            "Seat changed".into()
        ))
        .is_err()
    );
    assert!(files(&root, DIR).unwrap().is_empty());
    let (_, mut hint) = send(input).unwrap();
    assert_eq!(hint, DiskChanges::effects());
    hint.merge(&DiskChanges::scene_layouts());
    assert!(hint.effects_changed && hint.scene_layouts_only && hint.scenes_changed);
    let mut guard = state.lock().unwrap();
    let open = guard.as_mut().unwrap();
    let file = files(&root, DIR).unwrap().pop().unwrap();
    assert!(file_changes(open, &file).unwrap().is_empty());
    fs::write(&file, "changed").unwrap();
    assert_eq!(file_changes(open, &file), Some(DiskChanges::effects()));
}

#[test]
fn favourites_are_separate_and_use_compare_and_swap() {
    let (_dir, state, _) = setup();
    let star = |id: &str, revision: Value| {
        call(
            &state,
            json!({"action":"favourite","id":id,"revision":revision,"enabled":true}),
        )
    };
    let first = star("rain", Value::Null).unwrap();
    assert_eq!(star("snowfall", Value::Null).unwrap_err(), CONFLICT);
    star("snowfall", first["revision"].clone()).unwrap();
    let index = call(&state, json!({"action":"list"})).unwrap();
    assert_eq!(index["favourites"], json!(["rain", "snowfall"]));
    assert_eq!(index["effects"], json!([]));
    assert_eq!(index["warnings"], json!([]));
}

#[test]
fn packs_are_bounded_host_only_and_never_copy_private_data_or_ids() {
    let (_dir, state, root) = setup();
    let first = call(&state, json!({"action":"save","effect":effect()})).unwrap();
    let path = files(&root, DIR).unwrap().pop().unwrap();
    let mut text = fs::read_to_string(&path).unwrap();
    text.push_str("secret://gm-notes");
    fs::write(path, &text).unwrap();
    let index = call(&state, json!({"action":"list"})).unwrap();
    let id = &first["effect"]["id"];
    let pack = call(&state,json!({"action":"previewExport","selection":[{"id":id,"revision":index["effects"][0]["revision"]}]})).unwrap();
    let exported = pack.to_string();
    assert!(
        !exported.contains("secret")
            && !exported.contains(id.as_str().unwrap())
            && !exported.contains("\"id\"")
    );
    let import = |value: &Value| call(&state, json!({"action":"importPack","pack":value}));
    let mut wrong = pack.clone();
    let mut item = wrong["effects"][0].clone();
    item["data"]["text"] = json!("Private");
    wrong["effects"].as_array_mut().unwrap().push(item);
    assert!(import(&wrong).is_err());
    assert!(import(&json!({"version":1,"effects":vec![&pack["effects"][0];65]})).is_err());
    assert!(
        super::super::command_with_guard(
            &state,
            request(&state, json!({"action":"importPack","pack":pack})),
            false,
            || Ok(())
        )
        .is_err()
    );
    assert_eq!(
        call(&state, json!({"action":"list"})).unwrap()["effects"],
        index["effects"]
    );
    let imported = import(&pack).unwrap();
    assert_ne!(imported, import(&pack).unwrap());
    assert_eq!(
        call(&state, json!({"action":"list"})).unwrap()["effects"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn large_library_only_sends_summaries_on_demand_and_rechecks_the_selected_file() {
    let (_dir, state, root) = setup();
    let dir = folder(&root, DIR, true).unwrap();
    let mut sample = effect();
    let mut last = PathBuf::new();
    let notes = "\nprivate GM notes\n".repeat(50);
    for n in 0..500 {
        let id = Uuid::new_v4().to_string();
        last = dir.join(format!("{id}.md"));
        sample["id"] = json!(id);
        sample["name"] = json!(format!("Lantern ash {n}"));
        let header = yaml::to_value(&sample).unwrap();
        fs::write(&last, document(&header, &notes).unwrap()).unwrap();
    }
    // A damaged effect must not appear as a scene problem or stop browsing.
    fs::write(dir.join("broken.md"), "unfinished").unwrap();
    let mut ordinary = request(&state, Value::Null);
    ordinary["action"] = json!("list");
    let layouts = super::super::command(&state, ordinary).unwrap();
    assert_eq!(layouts["warnings"], json!([]));
    assert!(layouts.get("effects").is_none());
    assert!(!layouts.to_string().contains("Lantern ash"));

    let start = std::time::Instant::now();
    let gallery = call(&state, json!({"action":"list"})).unwrap();
    let elapsed = start.elapsed();
    let summaries = gallery["effects"].as_array().unwrap();
    assert_eq!(summaries.len(), 500);
    assert_eq!(gallery["warnings"].as_array().unwrap().len(), 1);
    assert!(summaries.iter().all(|s| s.get("data").is_none()));
    let payload = gallery.to_string();
    for private in [
        "private GM notes",
        "layers",
        "bb5d1a68-a35d-4461-b31d-57cd0835cd6b",
        "density",
        "speed",
        "drift",
    ] {
        assert!(!payload.contains(private));
    }
    let chosen = summaries.iter().find(|s| s["id"] == sample["id"]).unwrap();
    let proof = json!({"id":chosen["id"],"revision":chosen["revision"]});
    let start = std::time::Instant::now();
    let selected = call(
        &state,
        json!({"action":"read", "id":proof["id"], "revision":proof["revision"]}),
    )
    .unwrap();
    eprintln!(
        "500 effects: summaries in {elapsed:?}, {} bytes, single read in {:?}",
        payload.len(),
        start.elapsed()
    );
    assert_eq!(selected["effect"]["name"], "Lantern ash 499");
    assert_eq!(
        selected["effect"]["data"]["recipe"],
        sample["data"]["recipe"]
    );
    let check = json!({"action":"check","scenes":[],"effect":proof});
    assert_eq!(call(&state, check.clone()).unwrap()["current"], true);
    fs::write(
        last,
        document(&yaml::to_value(&sample).unwrap(), "edited").unwrap(),
    )
    .unwrap();
    assert_eq!(call(&state, check).unwrap_err(), CONFLICT);
}
