use super::*;

fn run(state: &AppState, command: Value) -> Result<Element, StorageError> {
    state.commit_character(serde_json::from_value(command).unwrap())
}

fn campaign() -> (tempfile::TempDir, AppState, CampaignMeta) {
    let root = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let meta = state
        .create_campaign(
            root.path().to_string_lossy().into_owned(),
            "Test".into(),
            None,
        )
        .unwrap();
    (root, state, meta)
}

#[test]
fn create_is_private_atomic_and_retryable_by_id_only() {
    let (folder, state, meta) = campaign();
    let id = model::new_id();
    let command = json!({
        "campaignId":meta.id,"campaignPath":meta.path,"id":id,
        "name":"Ash Rowan","body":"# Ash Rowan\n\n## GM notes\nA secret",
        "patch":{"version":1,"changes":[
            {"path":["hp","current"],"value":null},
            {"path":["spellcasting","slots","1","max"],"value":3},
            {"path":["spellcasting","slots","1","used"],"value":2},
            {"path":["inventory"],"value":[{"id":"ff000001","name":"Mess Kit","qty":2}]}
        ]}
    });
    for attempted in [
        json!({"path":["owner"],"value":"Mira"}),
        json!({"path":["shared"],"value":true}),
        json!({"path":["role"],"value":"npc"}),
        json!({"path":["spellcasting","slots","1","used"],"value":4}),
    ] {
        let mut bad = command.clone();
        bad["patch"]["changes"][2] = attempted;
        assert!(run(&state, bad).is_err());
        assert!(state.list_elements().unwrap().is_empty());
    }
    let first = run(&state, command.clone()).unwrap();
    assert_eq!(first.meta.id, id);
    assert_eq!(first.meta.extra["shared"], false);
    assert_eq!(first.meta.extra["role"], "pc");
    let sheet = &first.meta.extra["sheet"];
    assert_eq!(sheet["owner"], "");
    assert_eq!(sheet["hp"], json!({"current":null}));
    assert_eq!(sheet["inventory"][0]["qty"], 2);
    assert!(first.body.contains("A secret"));
    let path = folder.path().join(first.meta.path);
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(run(&state, command.clone()).unwrap().version, first.version);
    let mut collision = command;
    collision["name"] = json!("Another character");
    assert!(matches!(
        run(&state, collision),
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(state.list_elements().unwrap().len(), 1);
    assert_eq!(std::fs::read(path).unwrap(), bytes);
}

#[test]
fn edit_checks_campaign_target_and_version_preserving_markdown_and_nested_yaml() {
    let (folder, state, meta) = campaign();
    let page = state.create_element("character","Ash",Some(serde_json::from_value(json!({
        "shared":true,"audience":["mira-id"],"custom":{"outside":"kept"},
        "sheet":{
            "owner":"Mira","role":"pc","level":3,
            "hp":{"max":24,"custom":[true,"kept"]},
            "spellcasting":{"slots":{"2":{"used":0,"max":0},"1":{"max":3,"used":1,"secret":42}}},
            "inventory":[{"name":"Kit","qty":2,"custom":"a"},{"name":"Kit","qty":1,"custom":"b"}]
        }
    })).unwrap())).unwrap();
    let path = folder.path().join(&page.meta.path);
    let text = std::fs::read_to_string(&path).unwrap();
    let body = "\n\r\n\n# Ash\r\n\r\n## GM notes\nmissing final newline";
    std::fs::write(
        &path,
        format!("---\n{}---\n{body}", frontmatter::split(&text).unwrap().0),
    )
    .unwrap();
    let base = state.read_element(&page.meta.id).unwrap();
    let command = json!({
        "campaignId":meta.id,"campaignPath":meta.path,"id":base.meta.id,"baseVersion":base.version,
        "role":"pc","patch":{"version":1,"changes":[
            {"path":["level"],"value":4},
            {"path":["owner"],"value":"mira-id"},
            {"path":["hp","current"],"value":0},
            {"path":["spellcasting","slots","1","used"],"value":2},
            {"path":["spellcasting","slots","2"],"remove":true},
            {"path":["inventory"],"value":[
                {"id":"abcdef02","_fromIndex":1,"qty":3},
                {"id":"abcdef01","_fromIndex":0}
            ]}
        ]}
    });
    for key in ["campaignId", "campaignPath", "id", "baseVersion"] {
        let mut bad = command.clone();
        bad[key] = json!("wrong");
        assert!(matches!(run(&state, bad), Err(StorageError::Conflict(_))));
    }
    let copy = path.with_file_name("copy.md");
    std::fs::copy(&path, &copy).unwrap();
    assert!(run(&state, command.clone()).is_err());
    std::fs::remove_file(copy).unwrap();
    let saved = run(&state, command.clone()).unwrap();
    assert!(matches!(
        run(&state, command.clone()),
        Err(StorageError::Conflict(_))
    ));
    assert_eq!(saved.body, body);
    assert!(std::fs::read_to_string(&path).unwrap().ends_with(body));
    assert!(
        state
            .apply_disk_changes(std::slice::from_ref(&path))
            .unwrap()
            .is_empty()
    );
    let fields = &saved.meta.extra;
    assert_eq!(fields["audience"], json!(["mira-id"]));
    assert_eq!(fields["custom"], json!({"outside":"kept"}));
    let sheet = &fields["sheet"];
    assert_eq!(sheet["level"], 4);
    assert_eq!(sheet["role"], "pc");
    assert_eq!(sheet["owner"], "mira-id");
    assert_eq!(
        sheet["hp"],
        json!({"max":24,"current":0,"custom":[true,"kept"]})
    );
    assert_eq!(
        sheet["spellcasting"]["slots"],
        json!({"1":{"max":3,"used":2,"secret":42}})
    );
    assert_eq!(
        sheet["inventory"],
        json!([
            {"id":"abcdef02","name":"Kit","qty":3,"custom":"b"},
            {"id":"abcdef01","name":"Kit","qty":2,"custom":"a"}
        ])
    );
    let mut retry = command;
    retry["baseVersion"] = json!(saved.version);
    assert_eq!(run(&state, retry.clone()).unwrap().version, saved.version);
    retry["patch"]["changes"][5]["value"] = json!([{"id":"abcdef01","_fromIndex":0}]);
    let single = run(&state, retry).unwrap();
    assert_eq!(
        single.meta.extra["sheet"]["inventory"],
        json!([sheet["inventory"][1]])
    );
}

#[test]
fn versioned_patch_validates_row_identity_and_composed_changes() {
    let fields: Extra = serde_json::from_value(json!({
        "sheet":{
            "inventory":[{"id":"aaaaaaaa","qty":1},{"qty":2}],
            "spellcasting":{"pact":{"max":2,"used":2,"level":1}}
        }
    }))
    .unwrap();
    for change in [
        json!({"path":["inventory"],"value":[{"id":"aaaaaaaa"},{"id":"aaaaaaaa"}]}),
        json!({"path":["inventory"],"value":[{"id":"aaaaaaaa","qty":-1}]}),
        json!({"path":["inventory"],"value":[{"id":"bbbbbbbb","_fromIndex":0}]}),
        json!({"path":["inventory"],"value":[{"id":"bbbbbbbb","_fromIndex":1},{"id":"cccccccc","_fromIndex":1}]}),
        json!({"path":["inventory"],"value":[{"id":"aaaaaaaa","unknown":true}]}),
        json!({"path":["spellcasting","pact","max"],"value":1}),
        json!({"path":["status","deathSaves","successes"],"value":4}),
        json!({"path":["hp","current"],"value":-1}),
        json!({"path":["level"],"remove":false}),
        json!({"path":["spellcasting","slots","unknown"],"remove":true}),
        json!({"path":["spellcasting","slots","1","unknown"],"remove":true}),
        json!({"path":["level"],"remove":true,"value":5}),
        json!({"path":["classes"],"value":[{"name":"test","level":21}]}),
        json!({"path":["currency","gp"],"value":1.5}),
    ] {
        let data = json!({"version":1,"changes":[change]});
        assert!(
            patch::apply(&mut fields.clone(), data, patch::Mode::Owner).is_err(),
            "{change}"
        );
    }
    let mut valid = fields;
    let edits = json!({"version":1,"changes":[
        {"path":["spellcasting","pact","max"],"value":1},
        {"path":["spellcasting","pact","used"],"value":1}
    ]});
    patch::apply(&mut valid, edits, patch::Mode::Owner).unwrap();
    assert_eq!(
        valid["sheet"]["spellcasting"]["pact"],
        json!({"level":1,"max":1,"used":1})
    );
}

#[test]
fn legacy_replacements_must_not_invent_a_class_split_or_drop_nested_fields() {
    let mut fields: Extra = serde_json::from_value(json!({
        "sheet":{
            "owner":"Mira","class":"Druid","level":3,"role":"pc",
            "classes":[{"name":"Druid","level":2,"custom":true},{"name":"Barbarian","level":1}],
            "inventory":[
                {"id":"11111111","name":"Mess Kit","qty":2,"custom":"first"},
                {"id":"22222222","name":"Mess Kit","qty":1,"custom":"second"}
            ],
            "spellcasting":{"slots":{"1":{"max":4,"used":4},"2":{"max":2,"used":1}}},
            "actions":[{"id":"33333333","resolution":"save"}]
        }
    }))
    .unwrap();
    for ambiguous in [
        json!({"level":4}),
        json!({"inventory":[{"id":"11111111","qty":3}]}),
        json!({"spellcasting":{"slots":{"1":{"max":3,"used":3}}}}),
        json!({"version":1,"changes":[{"path":["level"],"value":5}]}),
    ] {
        let failure =
            patch::apply(&mut fields.clone(), ambiguous, patch::Mode::Legacy).unwrap_err();
        assert!(failure.to_string().contains("Refresh"));
    }
    let changes = json!({"inventory":[{"id":"22222222","qty":3},{"id":"11111111"}]});
    patch::apply(&mut fields, changes, patch::Mode::Legacy).unwrap();
    let sheet = &fields["sheet"];
    assert_eq!(
        sheet["inventory"][0],
        json!({"id":"22222222","name":"Mess Kit","qty":3,"custom":"second"})
    );
    assert_eq!(sheet["inventory"][1]["qty"], 2);
    assert_eq!(sheet["role"], "pc");
    assert_eq!(sheet["actions"][0]["resolution"], "save");
    assert_eq!(sheet["spellcasting"]["slots"]["2"]["used"], 1);
    let edits = json!({"version":1,"changes":[
        {"path":["classes"],"value":[{"name":"Wizard","level":1},{"name":"Druid","level":2}]}
    ]});
    patch::apply(&mut fields, edits, patch::Mode::Owner).unwrap();
    let classes = &fields["sheet"]["classes"];
    assert_eq!(classes[1]["custom"], true);
    assert!(classes[0].get("custom").is_none());
}

#[test]
fn old_desktop_hp_save_preserves_unknown_preparation() {
    let sheet: Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/phone-character.json"
    ))
    .unwrap();
    let mut fields: Extra = serde_json::from_value(json!({"sheet":sheet})).unwrap();
    // Model a legacy full-sheet PUT, including the old reader's default.
    let mut old = sheet.clone();
    for key in ["actions", "resources", "proficiencies", "abilitiesFinal"] {
        old.as_object_mut().unwrap().remove(key);
    }
    old["hp"]["current"] = json!(7);
    let spells = old["spellcasting"]["spells"].as_array_mut().unwrap();
    let unknown = spells
        .iter_mut()
        .find(|s| s["name"] == "Find Familiar")
        .unwrap();
    assert!(unknown["prepared"].is_null());
    unknown["prepared"] = json!(true);
    patch::apply(&mut fields, old, patch::Mode::Legacy).unwrap();
    assert_eq!(fields["sheet"]["hp"]["current"], 7);
    assert_eq!(fields["sheet"]["spellcasting"], sheet["spellcasting"]);
    let mut updated = sheet["spellcasting"]["spells"].clone();
    updated
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["name"] == "Find Familiar")
        .unwrap()["prepared"] = json!(true);
    let patch = json!({"version":1,"changes":[{"path":["spellcasting","spells"],"value":updated}]});
    patch::apply(&mut fields, patch, patch::Mode::Owner).unwrap();
    assert_eq!(fields["sheet"]["spellcasting"]["spells"], updated);
}

#[test]
fn adopt_blank_ids_and_validate_only_changed_resource_counts() {
    let mut fields: Extra = serde_json::from_value(json!({"sheet":{"resources":[
        {"id":"  ","name":"Legacy","max":1,"used":2,"custom":"keep"},
        {"id":"bbbbbbbb","name":"Rage","max":2,"used":0}
    ]}}))
    .unwrap();
    let mut edit = json!({"version":1,"changes":[{"path":["resources"],"value":[
        {"id":"aaaaaaaa","_fromIndex":0},{"id":"bbbbbbbb","used":1}
    ]}]});
    patch::apply(&mut fields, edit.clone(), patch::Mode::Owner).unwrap();
    let rows = &fields["sheet"]["resources"];
    assert_eq!(
        rows[0],
        json!({"id":"aaaaaaaa","name":"Legacy","max":1,"used":2,"custom":"keep"})
    );
    assert_eq!(rows[1]["used"], 1);
    edit["changes"][0]["value"][0]["used"] = json!(3);
    assert!(patch::apply(&mut fields.clone(), edit.clone(), patch::Mode::Owner).is_err());
    edit["changes"][0]["value"][0]["used"] = json!(1);
    patch::apply(&mut fields, edit, patch::Mode::Owner).unwrap();
    assert_eq!(fields["sheet"]["resources"][0]["used"], 1);
}

#[test]
fn a_players_sheet_save_reads_the_campaign_once() {
    use crate::table::share::{shared_element, update_sheet};
    let (dir, state, _) = campaign();
    let extra = json!({"shared": true, "sheet": {"owner": "Mira", "level": 1}});
    let page = state
        .create_element("character", "Ash", serde_json::from_value(extra).unwrap())
        .unwrap();
    let id = &page.meta.id;
    let mira = Viewer {
        name: "Mira",
        player_id: None,
    };
    let read = || shared_element(&state, id, Some(&mira)).unwrap().unwrap();
    let save = |level: u32, base: &str| {
        let sheet = json!({"owner": "Mira", "level": level});
        update_sheet(&state, id, &mira, true, sheet, base, false)
    };
    let base = read().version;
    let before = elements::VISITS.get();
    let saved = save(2, &base).unwrap().unwrap();
    assert_eq!(elements::VISITS.get() - before, 1);
    assert_eq!(saved.version, read().version);
    assert_eq!(saved.meta.extra["sheet"]["level"], 2);

    // A sync client's copy of the page still stops the save.
    let path = dir.path().join(&page.meta.path);
    let copy = path.with_file_name("ash (conflicted copy).md");
    std::fs::copy(&path, &copy).unwrap();
    assert!(!matches!(save(3, &saved.version), Ok(Some(_))));
    let level = |path| std::fs::read_to_string(path).unwrap().contains("level: 2");
    assert!(level(&path) && level(&copy));
}
