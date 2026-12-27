use super::*;
use crate::storage::{Element, SaveElementInput};

pub(super) async fn save(table: &Table, token: &str, page: Element) -> Element {
    let input = SaveElementInput {
        id: page.meta.id,
        name: page.meta.name,
        tags: page.meta.tags,
        body: page.body,
        extra: Some(page.meta.extra),
        base_version: Some(page.version),
    };
    serde_json::from_value(performance::gm(table, token, "save_element", json!(input)).await)
        .unwrap()
}

// The next queued turn can start as soon as the save reply arrives. A
// download alone must not release that reply before the paint receipt.
async fn save_and_paint(
    table: &Table,
    gm: &str,
    tv: &str,
    encounter: Element,
    previous: &Value,
) -> (Element, Value) {
    let write = save(table, gm, encounter);
    tokio::pin!(write);
    let next = tokio::select! {
        _ = &mut write => panic!("Save returned before the receiver got the turn"),
        next = poll_media(table, tv, previous["revision"].as_u64()) => next,
    };
    assert_ne!(next["revision"], previous["revision"]);
    assert!(frame(table, tv, &next).await.status().is_success());
    assert!(futures_util::poll!(&mut write).is_pending());
    let saved = tokio::select! {
        saved = &mut write => saved,
        _ = poll_media(table, tv, next["revision"].as_u64()) => panic!("Missing receipt"),
    };
    (saved, next)
}

#[tokio::test]
async fn encounter_saves_keep_the_confirmed_scene_and_refresh_only_public_turns() {
    let table = plain_table().await;
    let host = &table.served;
    let token = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    poll_media(&table, &token, None).await;
    let mut encounter = table
        .app
        .state::<AppState>()
        .create_element(
            "encounter",
            "Fourth watch",
            Some(
                serde_json::from_value(json!({
                    "shared":true, "status":"running", "round":1, "turn":0,
                    "combatants":[
                        {"id":"mira","name":"Mira","showOnScreen":true,"hp":17},
                        {"id":"guide","name":"Secret name","screenName":"Guide","showOnScreen":true},
                        {"id":"ambush","name":"Ambush","showOnScreen":false}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut scene = sample();
    scene["items"][0]["rect"] = json!([0, 0, 0.5, 1]);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.5,0.0,0.5,1.0],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    let preview = || command(host, json!({"action":"preview","scene":scene}));
    let first = preview().await.unwrap();
    command(
        host,
        json!({
            "action":"show","scene":scene,"epoch":first["epoch"],
            "revision":first["revision"],"proof":first["preview"]["proof"]
        }),
    )
    .await
    .unwrap();
    let original = paint(&table, 1, &token).await;

    // Private combat state changes the file revision but not the pixels.
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["hp"] = json!(11);
    let mut encounter = save(&table, &gm.token, encounter).await;
    assert_eq!(poll_media(&table, &token, None).await, original);

    // The next turn arrives before the receiver has confirmed the first.
    encounter.meta.extra.insert("turn".into(), json!(1));
    let mut encounter = save(&table, &gm.token, encounter).await;
    let pending = poll_media(&table, &token, original["revision"].as_u64()).await;
    assert_eq!(pending["state"], "present");
    assert_ne!(pending["revision"], original["revision"]);
    encounter.meta.extra.insert("turn".into(), json!(2));
    let mut encounter = save(&table, &gm.token, encounter).await;
    let latest = paint(&table, 1, &token).await;
    assert_ne!(latest["revision"], pending["revision"]);

    // A non-public turn removes the current marker but keeps the public
    // names, the original caption and the two frames in their exact places.
    let live = command(host, json!({"action":"readLive"})).await.unwrap();
    assert_eq!(live["failed"], false);
    assert_eq!(live["live"]["items"][0]["text"], "Meet at dawn");
    assert_eq!(live["live"]["items"][1]["rect"], scene["items"][1]["rect"]);
    let expected = preview().await.unwrap();
    assert!(expected["preview"]["data"] != first["preview"]["data"]);
    let bytes = frame(&table, &token, &latest).await.bytes().await.unwrap();
    assert!(BASE64_STANDARD.encode(bytes) == expected["preview"]["data"].as_str().unwrap());

    // The GM can temporarily hide the entire list while editing. New shows
    // still require a valid name. The live copy keeps its other layers.
    let rows = encounter.meta.extra.get_mut("combatants").unwrap();
    rows[0]["showOnScreen"] = json!(false);
    rows[1]["showOnScreen"] = json!(false);
    let (mut encounter, empty) =
        save_and_paint(&table, &gm.token, &token, encounter, &latest).await;
    assert!(preview().await.is_err());
    let mut heading = scene.clone();
    heading["items"][1]["kind"] = json!("text");
    heading["items"][1]
        .as_object_mut()
        .unwrap()
        .remove("sourceId");
    heading["items"][1]["text"] = json!("Turn order");
    let expected = command(host, json!({"action":"preview","scene":heading}))
        .await
        .unwrap();
    let bytes = frame(&table, &token, &empty).await.bytes().await.unwrap();
    assert!(BASE64_STANDARD.encode(bytes) == expected["preview"]["data"].as_str().unwrap());

    encounter.meta.extra.get_mut("combatants").unwrap()[0]["showOnScreen"] = json!(true);
    let (encounter, latest) = save_and_paint(&table, &gm.token, &token, encounter, &empty).await;

    // Deleting the source still withdraws the last approved frame.
    table
        .app
        .state::<AppState>()
        .delete_element(&encounter.meta.id)
        .unwrap();
    assert!(!frame(&table, &token, &latest).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn changing_player_character_sharing_keeps_the_live_battle_and_turn_order() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    poll_media(&table, &tv, None).await;

    let state = table.app.state::<AppState>();
    let mut character = state
        .create_element(
            "character",
            "Private character title",
            Some(serde_json::from_value(json!({"role":"pc","shared":true})).unwrap()),
        )
        .unwrap();
    let (mut encounter, mut scene) = checks::battle_scene(&table);
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["element"] = json!(character.meta.id);
    let mut encounter = save(&table, &gm.token, encounter).await;
    scene["items"][0]["rect"][2] = json!(0.7);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.7,0,0.3,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    let (show, approved) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let original = paint(&table, 1, &tv).await;

    // The character is taking its turn. Changing access to the page must
    // neither recolour its token nor remove the approved encounter label.
    for (shared, restricted) in [(false, false), (true, true), (true, false)] {
        character.meta.extra.insert("shared".into(), json!(shared));
        if restricted {
            character
                .meta
                .extra
                .insert("audience".into(), json!(["mira"]));
        } else {
            character.meta.extra.remove("audience");
        }
        character = save(&table, &gm.token, character).await;
        assert_eq!(
            crate::table::share::shared_element(&state, &character.meta.id, None)
                .unwrap()
                .is_some(),
            shared && !restricted,
        );
        assert_eq!(poll_media(&table, &tv, None).await, original);
        let pixels = frame(&table, &tv, &original).await.bytes().await.unwrap();
        assert!(BASE64_STANDARD.encode(pixels) == approved);
    }

    // The GM can change the audience of the encounter and map, then
    // advance the turn without having to present the scene again.
    let mut map = state
        .read_element(encounter.meta.extra["battle"]["map"].as_str().unwrap())
        .unwrap();
    map.meta.extra.insert("shared".into(), json!(false));
    save(&table, &gm.token, map).await;
    assert_eq!(poll_media(&table, &tv, None).await, original);
    encounter
        .meta
        .extra
        .insert("audience".into(), json!(["mira"]));
    let mut encounter = save(&table, &gm.token, encounter).await;
    assert_eq!(poll_media(&table, &tv, None).await, original);

    encounter.meta.extra.insert("turn".into(), json!(1));
    let (_, next) = save_and_paint(&table, &gm.token, &tv, encounter, &original).await;
    let (_, expected) = review(&table, &scene, 1).await;
    assert!(expected != approved);
    let pixels = frame(&table, &tv, &next).await.bytes().await.unwrap();
    assert!(BASE64_STANDARD.encode(pixels) == expected);
    table.close().await;
}

#[tokio::test]
async fn a_new_portrait_redraws_the_live_battle_and_other_edits_to_the_page_leave_it_alone() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    poll_media(&table, &tv, None).await;

    let file = |name: &str, color: [u8; 3]| {
        let path = format!("assets/images/{name}.png");
        let full = table._folder.path().join(&path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        image::RgbImage::from_pixel(64, 64, image::Rgb(color))
            .save(full)
            .unwrap();
        json!(path)
    };
    let mut scout = table
        .app
        .state::<AppState>()
        .create_element("character", "Scout", None)
        .unwrap();
    let (mut encounter, scene) = checks::battle_scene(&table);
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["element"] = json!(scout.meta.id);
    save(&table, &gm.token, encounter).await;
    let (show, letter) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let mut live = paint(&table, 1, &tv).await;

    // A sheet is edited all through a fight. The TV keeps the same frame.
    scout
        .meta
        .extra
        .insert("sheet".into(), json!({"hp":{"current":3,"max":9}}));
    scout.body = "Lost a boot in the marsh.".into();
    let mut scout = save(&table, &gm.token, scout).await;
    assert_eq!(poll_media(&table, &tv, None).await, live);

    // The first portrait, another one, none at all, then back under a name
    // that is no longer the one on the screen.
    let mut pictures = vec![letter.clone()];
    for (portrait, name, expect_letter) in [
        (Some(file("red", [220, 30, 30])), "Scout", false),
        (Some(file("green", [30, 220, 30])), "Scout", false),
        (None, "Scout", true),
        (Some(file("red", [220, 30, 30])), "Scout", false),
        (Some(file("red", [220, 30, 30])), "The Traitor", true),
    ] {
        match portrait {
            Some(path) => scout.meta.extra.insert("portrait".into(), path),
            None => scout.meta.extra.remove("portrait"),
        };
        scout.meta.name = name.into();
        scout = save(&table, &gm.token, scout).await;
        let next = poll_media(&table, &tv, live["revision"].as_u64()).await;
        assert_ne!(next["revision"], live["revision"], "{name}");
        let pixels = frame(&table, &tv, &next).await.bytes().await.unwrap();
        let shown = BASE64_STANDARD.encode(pixels);
        let (_, reviewed) = review(&table, &scene, 1).await;
        assert!(shown == reviewed, "the TV and a new preview agree");
        assert_eq!(shown == letter, expect_letter, "{name}");
        pictures.push(shown);
        // Confirm the paint, as a TV does before its next poll.
        tokio::select! {
            _ = poll_media(&table, &tv, next["revision"].as_u64()) => panic!("Missing receipt"),
            _ = tokio::time::sleep(Duration::from_millis(50)) => {}
        }
        live = next;
    }
    assert!(pictures[1] != pictures[2]);
    assert!(pictures[1] == pictures[4]);
    table.close().await;
}

#[tokio::test]
async fn sharing_a_turn_source_updates_its_map_pin_without_dropping_either_display() {
    let table = plain_table().await;
    let host = &table.served;
    let (first, second) = two_displays(&table).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    let state = table.app.state::<AppState>();
    let (mut encounter, mut scene) = checks::battle_scene(&table);
    let id = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    let mut map = state.read_element(id).unwrap();
    map.meta.extra.insert(
        "pins".into(),
        json!([
            {"shared":true, "element":encounter.meta.id, "x":250, "y":100, "label":"Gate"}
        ]),
    );
    save(&table, &gm.token, map).await;
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.7,0,0.3,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    scene["items"][0]["rect"][2] = json!(0.7);
    poll_media(&table, &second, None).await;
    present(&table, &scene, 2).await;
    let board = paint(&table, 2, &second).await;

    // Screen 1 also uses the encounter indirectly as a pin destination.
    scene["items"][0]["kind"] = json!("map");
    scene["items"][0]["sourceId"] = json!(id);
    scene["items"][0]["annotations"]["pins"] = json!(true);
    poll_media(&table, &first, None).await;
    let (show, visible) = review(&table, &scene, 1).await;
    command(host, show).await.unwrap();
    let mut current = paint(&table, 1, &first).await;
    for shared in [false, true] {
        encounter.meta.extra.insert("shared".into(), json!(shared));
        (encounter, current) = save_and_paint(&table, &gm.token, &first, encounter, &current).await;
        let (_, expected) = review(&table, &scene, 1).await;
        assert_eq!(visible == expected, shared);
        let bytes = frame(&table, &first, &current).await.bytes().await.unwrap();
        assert!(BASE64_STANDARD.encode(bytes) == expected);
        assert_eq!(poll_media(&table, &second, None).await, board);
    }
    table.close().await;
}

#[tokio::test]
async fn a_map_edit_cannot_approve_a_changed_grid_on_the_same_battle_display() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Map editor").await;
    table.pair(&gm.token, "Map editor", true);
    poll_media(&table, &tv, None).await;
    let state = table.app.state::<AppState>();
    let (encounter, mut scene) = checks::battle_scene(&table);
    let id = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    let mut map = state.read_element(id).unwrap();
    scene["items"][0]["rect"][2] = json!(0.5);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"map","sourceId":id,
        "rect":[0.5,0,0.5,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    present(&table, &scene, 1).await;
    let original = paint(&table, 1, &tv).await;
    map.meta.extra.insert("shared".into(), json!(false));
    let mut map = save(&table, &gm.token, map).await;
    assert_eq!(poll_media(&table, &tv, None).await, original);
    map.meta.extra.insert("grid".into(), json!({"size":10}));
    save(&table, &gm.token, map).await;
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn event_notes_keep_the_date_while_a_pin_update_cannot_approve_a_new_countdown() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Event editor").await;
    table.pair(&gm.token, "Event editor", true);
    poll_media(&table, &tv, None).await;
    let state = table.app.state::<AppState>();
    state
        .update_campaign(
            None,
            None,
            Some(
                serde_json::from_value(json!({"calendar":{
                    "months":[{"name":"North","days":15}],"today":{"year":1,"month":1,"day":1}
                }}))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut event = state
        .create_element(
            "event",
            "Market",
            Some(
                serde_json::from_value(json!({
                    "shared":true,"when":{"year":1,"month":1,"day":3}
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let (encounter, mut scene) = checks::battle_scene(&table);
    let id = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    let mut map = state.read_element(id).unwrap();
    map.meta.extra.insert(
        "pins".into(),
        json!([
            {"x":250,"y":100,"shared":true,"element":event.meta.id}
        ]),
    );
    save(&table, &gm.token, map).await;
    scene["items"][0]["kind"] = json!("map");
    scene["items"][0]["sourceId"] = json!(id);
    scene["items"][0]["annotations"]["pins"] = json!(true);
    scene["items"][0]["rect"][2] = json!(0.5);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"date","sourceId":event.meta.id,
        "rect":[0.5,0,0.5,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    present(&table, &scene, 1).await;
    let original = paint(&table, 1, &tv).await;
    event.body = "GM notes".into();
    let mut event = save(&table, &gm.token, event).await;
    assert_eq!(poll_media(&table, &tv, None).await, original);
    event
        .meta
        .extra
        .insert("when".into(), json!({"year":1,"month":1,"day":8}));
    event.meta.extra.insert("shared".into(), json!(false));
    save(&table, &gm.token, event).await;
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn sharing_an_encounter_during_a_turn_edit_cannot_approve_a_hidden_handout_label() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    poll_media(&table, &tv, None).await;

    let state = table.app.state::<AppState>();
    let (mut encounter, mut scene) = checks::battle_scene(&table);
    encounter.meta.extra.insert("shared".into(), json!(false));
    let mut encounter = save(&table, &gm.token, encounter).await;
    let mut note = state.create_element("note", "Clue", None).unwrap();
    note.body = format!("Meet [the assassin](cf://element/{})", encounter.meta.id);
    let note = save(&table, &gm.token, note).await;
    let handout = || share::screen_handout(&state, &note.meta.id).unwrap();
    assert_eq!(handout().text, "Meet (hidden)");
    scene["items"][0]["rect"][2] = json!(0.5);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"handout","sourceId":note.meta.id,
        "rect":[0.5,0,0.5,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    present(&table, &scene, 1).await;
    let original = paint(&table, 1, &tv).await;

    // The GM approved the hidden label. A turn change cannot grant a
    // new handout review when sharing is toggled in the same save.
    encounter.meta.extra.insert("shared".into(), json!(true));
    encounter.meta.extra.insert("turn".into(), json!(1));
    save(&table, &gm.token, encounter).await;
    assert_eq!(handout().text, "Meet the assassin");
    assert_eq!(poll_media(&table, &tv, None).await["state"], "blank");
    assert!(!frame(&table, &tv, &original).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn the_65th_public_token_preserves_the_save_and_withdraws_only_the_affected_board() {
    let table = plain_table().await;
    let host = &table.served;
    let (token, other) = two_displays(&table).await;
    poll_media(&table, &token, None).await;
    poll_media(&table, &other, None).await;
    let gm = table.seat("Encounter editor").await;
    table.pair(&gm.token, "Encounter editor", true);
    let state = table.app.state::<AppState>();
    let path = "assets/maps/field.png";
    let file = table._folder.path().join(path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::new(100, 100).save(file).unwrap();
    let map = state
        .create_element(
            "map",
            "Field",
            Some(
                serde_json::from_value(json!({
                    "shared":true,"image":path,"width":100,"height":100,"grid":{"size":10}
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let restricted = state.create_element("creature", "Secret", None).unwrap();
    let mut rows: Vec<_> = (0..65)
        .map(|i| {
            json!({
                "id":format!("row-{i}"),"name":format!("Guard {i}"),"pos":[i%10,i/10]
            })
        })
        .collect();
    rows[64]["hidden"] = json!(true);
    rows.push(json!({"id":"outside","name":"Outside","pos":[55,52]}));
    rows.push(json!({"id":"private","name":"Secret","pos":[9,9],"element":restricted.meta.id,"shared":false}));
    let mut encounter = state.create_element("encounter", "Fight", Some(serde_json::from_value(json!({
        "shared":true,"status":"running","turn":0,"battle":{"map":map.meta.id},"combatants":rows
    })).unwrap())).unwrap();
    let mut scene = sample();
    scene["items"][0] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"battle","sourceId":encounter.meta.id,
        "rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    present(&table, &scene, 1).await;
    let first = paint(&table, 1, &token).await;
    let (other_show, _) = review(&table, &sample(), 2).await;
    command(host, other_show).await.unwrap();
    let unchanged = paint(&table, 2, &other).await;
    encounter.meta.extra.get_mut("combatants").unwrap()[64]["hidden"] = json!(false);
    encounter = save(&table, &gm.token, encounter).await;
    assert_eq!(encounter.meta.extra["combatants"][64]["hidden"], false);
    assert!(!frame(&table, &token, &first).await.status().is_success());
    assert_eq!(poll_media(&table, &token, None).await["state"], "blank");
    assert_eq!(poll_media(&table, &other, None).await, unchanged);
    let check = crate::table::share::scene::check_scene(
        &state,
        &serde_json::from_value(scene.clone()).unwrap(),
    )
    .unwrap();
    assert_eq!(check["issues"][0]["code"], "tokens");
    assert!(
        command(host, json!({"action":"preview","scene":scene}))
            .await
            .unwrap_err()
            .contains("64")
    );
    encounter.meta.extra.get_mut("combatants").unwrap()[64]["hidden"] = json!(true);
    save(&table, &gm.token, encounter).await;
    assert_eq!(poll_media(&table, &token, None).await["state"], "blank");
    let (fresh, _) = review(&table, &scene, 1).await;
    command(host, fresh).await.unwrap();
    paint(&table, 1, &token).await;
    table.close().await;
}
