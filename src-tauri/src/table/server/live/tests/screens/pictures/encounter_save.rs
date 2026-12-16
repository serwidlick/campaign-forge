use super::*;
use crate::storage::{Element, SaveElementInput};

async fn save(table: &Table, token: &str, encounter: Element) -> Element {
    let input = SaveElementInput {
        id: encounter.meta.id,
        name: encounter.meta.name,
        tags: encounter.meta.tags,
        body: encounter.body,
        extra: Some(encounter.meta.extra),
        base_version: Some(encounter.version),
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
                        {"name":"Mira","showOnScreen":true,"hp":17},
                        {"name":"Secret name","screenName":"Guide","showOnScreen":true},
                        {"name":"Ambush","showOnScreen":false}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let mut scene = sample();
    scene["version"] = json!(2);
    scene["items"][0]["rect"] = json!([0, 0, 0.5, 1]);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.5,0.0,0.5,1.0],"fit":"contain"
    });
    let preview = || {
        command(
            host,
            json!({"action":"preview","scene":scene,"sceneVersion":2}),
        )
    };
    let first = preview().await.unwrap();
    command(
        host,
        json!({
            "action":"show","scene":scene,"sceneVersion":2,"epoch":first["epoch"],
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
    let live = command(host, json!({"action":"readLive","sceneVersion":2}))
        .await
        .unwrap();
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
    let expected = command(
        host,
        json!({"action":"preview","scene":heading,"sceneVersion":2}),
    )
    .await
    .unwrap();
    let bytes = frame(&table, &token, &empty).await.bytes().await.unwrap();
    assert!(BASE64_STANDARD.encode(bytes) == expected["preview"]["data"].as_str().unwrap());

    encounter.meta.extra.get_mut("combatants").unwrap()[0]["showOnScreen"] = json!(true);
    let (mut encounter, latest) =
        save_and_paint(&table, &gm.token, &token, encounter, &empty).await;

    // Withdrawing the source is never permission to keep serving its pixels.
    encounter.meta.extra.insert("shared".into(), json!(false));
    save(&table, &gm.token, encounter).await;
    assert!(!frame(&table, &token, &latest).await.status().is_success());
    table.close().await;
}
