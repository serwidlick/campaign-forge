//! A TV that draws tokens itself gets turns and moves as a few numbers. It
//! keeps the picture it confirmed. Every other screen gets new pictures.
use super::*;

mod drags;
mod kinds;

const CHUNK: &[u8] = b"cfPc";

fn has_pieces(png: &[u8]) -> bool {
    png.windows(CHUNK.len()).any(|bytes| bytes == CHUNK)
}

fn layout(png: &[u8]) -> Value {
    let at = png.windows(4).position(|bytes| bytes == CHUNK).unwrap() + 4;
    let size = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
    serde_json::from_slice(&png[at + 4..at + 4 + size]).unwrap()
}

/// `shown` names the pieces on the TV, as a page that can draw them reports.
async fn poll(table: &Table, tv: &str, ack: &Value, shown: &str) -> Value {
    poll_still(table, tv, ack, shown, 0).await
}

async fn poll_still(table: &Table, tv: &str, ack: &Value, shown: &str, still: u64) -> Value {
    let body = json!({
        "pages":1,"dimensions":[1280,720],"ack":ack,"pieces":shown,"still":still,"pointerSeq":0,
        "visualSeq":0,"visualLayers":[],"countdownSeq":0
    });
    read(request(&table.http, &table.origin, "poll", tv, body).await).await
}

async fn download(table: &Table, tv: &str, item: &Value) -> Bytes {
    let body = json!({"frame":item["frame"],"revision":item["revision"],"pieces":true});
    let reply = request(&table.http, &table.origin, "frame", tv, body).await;
    assert_eq!(reply.status(), StatusCode::OK);
    assert_eq!(reply.headers()[header::CONTENT_TYPE], "image/png");
    reply.bytes().await.unwrap()
}

/// The next picture of a screen that only takes whole ones. It asks again when
/// a reply brings nothing new, as one does when the host takes long to draw.
async fn next_whole(table: &Table, tv: &str, before: &Value) -> Value {
    loop {
        let next = poll_media(table, tv, before["revision"].as_u64()).await;
        assert_eq!(next["state"], "present");
        if next["revision"] != before["revision"] {
            return next;
        }
    }
}

/// Keep telling the host that a screen shows this picture.
async fn keep_showing(table: &Table, tv: &str, item: &Value) {
    loop {
        poll_media(table, tv, item["revision"].as_u64()).await;
    }
}

/// Confirm a picture with its pieces, as a TV does after painting it.
async fn show_pieces(table: &Table, target: u8, tv: &str) -> (Value, Value) {
    let fresh = poll(table, tv, &Value::Null, "").await;
    assert_eq!(fresh["state"], "present");
    assert!(fresh.get("pieces").is_none());
    let picture = layout(&download(table, tv, &fresh).await);
    let shown = picture["tag"].as_str().unwrap();
    let confirmed = async {
        let status = || command(&table.served, json!({"action":"status","target":target}));
        while status().await.unwrap()["display"] != "showing" {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        _ = poll(table, tv, &fresh["revision"], shown) => panic!("Missing receipt"),
        _ = confirmed => {}
    }
    (fresh, picture)
}

fn fight(table: &Table) -> (crate::storage::Element, Value) {
    let (encounter, mut scene) = checks::battle_scene(table);
    scene["items"][0]["rect"] = json!([0, 0, 0.7, 1]);
    scene["items"][1] = json!({
        "id":Uuid::new_v4().to_string(),"kind":"initiative","sourceId":encounter.meta.id,
        "rect":[0.7,0,0.3,1],"fit":"contain",
        "annotations":crate::storage::scenes::MapAnnotations::default()
    });
    (encounter, scene)
}

fn turn(edit: &Value, scene: &Value, kind: &str) -> Value {
    json!({
        "action":"updateLive","sceneControls":true,"proof":edit["liveProof"],
        "epoch":edit["epoch"],"revision":edit["revision"],"scene":scene,
        "sceneStep":{"kind":kind,"id":scene["items"][0]["id"]}
    })
}

async fn edit(table: &Table) -> Value {
    let input = json!({"action":"editLive","sceneControls":true});
    command(&table.served, input).await.unwrap()
}

#[tokio::test]
async fn turns_and_moves_reach_a_confirmed_tv_without_a_new_picture() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (mut encounter, scene) = fight(&table);
    encounter.meta.extra.insert("round".into(), json!(1));
    let mut encounter = encounter_save::save(&table, &gm.token, encounter).await;
    present(&table, &scene, 1).await;
    let (first, picture) = show_pieces(&table, 1, &tv).await;
    let revision = &first["revision"];
    let known: Vec<u64> = picture["sprites"]
        .as_array()
        .unwrap()
        .iter()
        .map(|place| place[0].as_u64().unwrap())
        .collect();

    // Nobody has to wait for the TV between presses, even without a poll.
    let mut live = edit(&table).await;
    let mut presses = 0;
    let id = &encounter.meta.id;
    for current in [1, 0, 1] {
        let next = turn(&live, &live["live"], "next");
        live = tokio::time::timeout(Duration::from_secs(1), command(host, next.clone()))
            .await
            .expect("a turn waited for the TV")
            .unwrap();
        // A new revision for the GM, whose tools and approvals follow it.
        presses += 1;
        assert_eq!(live["revision"], revision.as_u64().unwrap() + presses);
        assert_eq!(live["screens"][0]["revision"], live["revision"]);
        assert_eq!(
            live["screens"][0]["lastPaint"]["revision"],
            live["revision"]
        );
        assert_eq!(live["display"], "showing");
        assert_eq!(live["turnRosters"][id]["current"], current);
        assert!(command(host, next).await.is_err(), "a press counted twice");
        // Only its own reply can continue, and it does not name the scene.
        live["live"] = scene.clone();
        live["live"] = edit(&table).await["live"].clone();
    }
    let shown = picture["tag"].as_str().unwrap();
    let skipped = poll(&table, &tv, revision, shown).await;
    assert_eq!(skipped["state"], "pieces");
    assert_eq!(&skipped["revision"], revision);
    assert_eq!(skipped.as_object().unwrap().len(), 3);
    let pieces = &skipped["pieces"];
    // Three presses are one message, and no new pixels.
    assert!(pieces.get("fresh").is_none());
    assert!(skipped.to_string().len() < 500);
    let items = pieces["items"].as_array().unwrap();
    assert_ne!(pieces["items"], picture["items"]);
    assert!(
        items
            .iter()
            .all(|i| known.contains(&i[0].as_u64().unwrap()))
    );
    for private in ["Scout", "Guard", id, "combatant"] {
        assert!(!skipped.to_string().contains(private));
    }
    // A lost reply comes again. A TV that has it waits for the next one.
    assert_eq!(poll(&table, &tv, revision, shown).await, skipped);
    let mut shown = pieces["tag"].as_str().unwrap().to_owned();

    // A move in the encounter wakes the waiting TV. Its save does not wait.
    let combatants = encounter.meta.extra.get_mut("combatants").unwrap();
    combatants[1]["pos"] = json!([40, 12]);
    let (saved, moved) = tokio::join!(
        encounter_save::save(&table, &gm.token, encounter),
        poll(&table, &tv, revision, &shown)
    );
    let mut encounter = saved;
    assert_eq!(moved["state"], "pieces");
    assert!(moved["pieces"].get("fresh").is_none());
    let place = |items: &Value, token: &Value| -> Vec<Value> {
        let items = items.as_array().unwrap().iter();
        let mine = items.filter(|item| &item[3] == token);
        mine.map(|item| json!([item[1], item[2]])).collect()
    };
    // The guard is drawn last. Its number is the same on another square.
    let guard = &pieces["items"].as_array().unwrap().last().unwrap()[3];
    let (from, to) = (
        place(&pieces["items"], guard),
        place(&moved["pieces"]["items"], guard),
    );
    assert!(!from.is_empty() && from.len() == to.len() && from != to);
    shown = moved["pieces"]["tag"].as_str().unwrap().to_owned();

    // A fallen combatant looks different, so its token comes with the move.
    let combatants = encounter.meta.extra.get_mut("combatants").unwrap();
    combatants[1]["down"] = json!(true);
    let (_, fallen) = tokio::join!(
        encounter_save::save(&table, &gm.token, encounter),
        poll(&table, &tv, revision, &shown)
    );
    let fresh = &fallen["pieces"]["fresh"];
    assert!(!fresh["sprites"].as_array().unwrap().is_empty());
    let sheet = BASE64_STANDARD.decode(fresh["sheet"].as_str().unwrap());
    image::load_from_memory(&sheet.unwrap()).unwrap();
    assert_eq!(poll(&table, &tv, revision, &shown).await, fallen);

    // A reload downloads the picture as it is now, not as it was shown.
    let again = poll(&table, &tv, &Value::Null, "").await;
    assert_eq!(again["frame"], first["frame"]);
    let reloaded = layout(&download(&table, &tv, &again).await);
    assert_eq!(reloaded["tag"], fallen["pieces"]["tag"]);
    assert_eq!(reloaded["items"], fallen["pieces"]["items"]);

    // Blank still wins, and nothing can bring the picture back.
    command(host, json!({"action":"blank"})).await.unwrap();
    let blank = poll(&table, &tv, revision, &shown).await;
    assert_eq!(blank["state"], "blank");
    assert!(blank.get("pieces").is_none());
    table.close().await;
}

#[tokio::test]
async fn a_turn_is_announced_with_its_pieces_and_a_save_takes_both_back() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (mut encounter, mut scene) = fight(&table);
    encounter.meta.extra.insert("round".into(), json!(1));
    let mut encounter = encounter_save::save(&table, &gm.token, encounter).await;
    scene["visualCues"] = json!([{
        "id":Uuid::new_v4().to_string(),"name":"Turn","cueEvent":"turn",
        "kind":"edge","icon":"star","durationMs":4000,"color":"#aa5500"
    }]);
    present(&table, &scene, 1).await;
    let (first, picture) = show_pieces(&table, 1, &tv).await;
    let (revision, shown) = (&first["revision"], picture["tag"].as_str().unwrap());

    let live = edit(&table).await;
    command(host, turn(&live, &live["live"], "next"))
        .await
        .unwrap();
    let turned = poll(&table, &tv, revision, shown).await;
    assert_eq!(turned["state"], "visual");
    assert_eq!(&turned["revision"], revision);
    assert_eq!(turned["visual"]["layers"].as_array().unwrap().len(), 1);
    assert_ne!(turned["pieces"]["tag"], shown);

    // The encounter itself still has the first turn. Saving a move there
    // returns to it, so the announcement of the second one ends as well.
    encounter.meta.extra.get_mut("combatants").unwrap()[1]["pos"] = json!([40, 12]);
    let write = encounter_save::save(&table, &gm.token, encounter);
    tokio::time::timeout(Duration::from_secs(2), write)
        .await
        .expect("a move waited for the TV");
    let back = poll(
        &table,
        &tv,
        revision,
        turned["pieces"]["tag"].as_str().unwrap(),
    )
    .await;
    assert_eq!(&back["revision"], revision);
    assert_eq!(back["visual"]["layers"], json!([]));
    assert!(back["pieces"]["items"].is_array());
    let status = edit(&table).await;
    let rosters = status["turnRosters"].as_object().unwrap();
    assert!(rosters.values().all(|roster| roster["current"] == 0));
    table.close().await;
}

#[tokio::test]
async fn a_turn_keeps_the_timer_and_ends_every_other_grant() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    let marks = async |ack: &Value, shown: &str, seq: u64| {
        let body = json!({
            "pages":1,"dimensions":[1280,720],"ack":ack,"pieces":shown,"still":0,"pointerSeq":seq,
            "visualSeq":0,"visualLayers":[],"tableMarks":true
        });
        read(request(&table.http, &table.origin, "poll", &tv, body).await).await
    };
    marks(&Value::Null, "", 0).await;
    let (mut encounter, scene) = fight(&table);
    encounter.meta.extra.insert("round".into(), json!(1));
    encounter_save::save(&table, &gm.token, encounter).await;
    present(&table, &scene, 1).await;
    let fresh = marks(&Value::Null, "", 0).await;
    let picture = layout(&download(&table, &tv, &fresh).await);
    let ack = &fresh["revision"];
    let mut shown = picture["tag"].as_str().unwrap().to_owned();
    // Any other sequence number returns at once.
    marks(ack, &shown, 999).await;

    for (tool, mark, kept) in [
        ("timer", json!({"kind":"timer","seconds":30}), true),
        ("pointer", Value::Null, false),
    ] {
        let begun = command(host, json!({"action":"beginTool","tool":tool}))
            .await
            .unwrap();
        let sample = |proof: &Value, seen: &Value, seq: u64| {
            json!({
                "action":"pointer","point":[0.5,0.0],"mark":mark,"proof":proof,
                "epoch":seen["epoch"],"revision":seen["revision"],
                "sample":{"op":"send","seq":seq,"id":format!("{:032x}", seq + u64::from(kept))}
            })
        };
        let proof = &begun["toolProof"];
        command(host, sample(proof, &begun, 1)).await.unwrap();
        let live = edit(&table).await;
        let mut next = turn(&live, &live["live"], "next");
        next["timer"] = json!({"target":begun["target"],"proof":proof});
        let after = command(host, next).await.unwrap();
        let drawn = marks(ack, &shown, 999).await;
        assert_eq!(&drawn["revision"], ack);
        shown = drawn["pieces"]["tag"].as_str().unwrap().to_owned();
        assert!(command(host, sample(proof, &after, 2)).await.is_err());
        if kept {
            assert_eq!(drawn["mark"]["seconds"], 30);
            let proof = &after["toolProof"];
            command(host, sample(proof, &after, 1)).await.unwrap();
            let release = json!({
                "action":"pointer","proof":proof,"sample":{"op":"release"}
            });
            command(host, release).await.unwrap();
        } else {
            assert_eq!(drawn["point"], Value::Null);
            assert!(after.get("toolProof").is_none());
        }
    }
    table.close().await;
}

#[tokio::test]
async fn a_screen_that_cannot_draw_pieces_still_gets_every_picture() {
    let table = plain_table().await;
    let host = &table.served;
    let (new, old) = two_displays(&table).await;
    poll(&table, &new, &Value::Null, "").await;
    poll_media(&table, &old, None).await;
    let (mut encounter, scene) = fight(&table);
    encounter.meta.extra.insert("round".into(), json!(1));
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    encounter_save::save(&table, &gm.token, encounter).await;
    present(&table, &scene, 0).await;
    let (first, _) = show_pieces(&table, 1, &new).await;
    let before = paint(&table, 2, &old).await;
    let bytes = async |item: &Value| frame(&table, &old, item).await.bytes().await.unwrap();
    let whole = bytes(&before).await;
    assert!(!has_pieces(&whole));

    let input = json!({"action":"editLive","sceneControls":true,"target":0});
    let live = command(host, input).await.unwrap();
    let mut next = turn(&live, &live["live"], "next");
    next["target"] = json!(0);
    // The group still waits for the screen that has to paint.
    let mut press = Box::pin(command(host, next));
    let changed = tokio::select! {
        early = &mut press => panic!("the older screen had not painted: {early:?}"),
        changed = next_whole(&table, &old, &before) => changed,
    };
    let turned = bytes(&changed).await;
    assert!(!has_pieces(&turned) && turned != whole);
    let after = tokio::select! {
        after = &mut press => after.unwrap(),
        () = keep_showing(&table, &old, &changed) => unreachable!(),
    };
    drop(press);
    assert!(after["liveProof"].is_string());
    let ask = || poll(&table, &new, &first["revision"], "");
    let mut quick = ask().await;
    if quick["state"] == "present" {
        // A regular check of its sources came first.
        assert_eq!(quick["revision"], first["revision"]);
        quick = ask().await;
    }
    assert_eq!(quick["state"], "pieces");
    // The same turn on both, one as numbers and one as a picture.
    let (_, approved) = review(&table, &scene, 1).await;
    assert_ne!(BASE64_STANDARD.encode(&turned), approved);
    table.close().await;
}

#[tokio::test]
async fn a_turn_is_refused_when_the_map_changed_behind_the_picture() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll(&table, &tv, &Value::Null, "").await;
    let (encounter, scene) = fight(&table);
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    let mut encounter = encounter;
    encounter.meta.extra.insert("round".into(), json!(1));
    let encounter = encounter_save::save(&table, &gm.token, encounter).await;
    present(&table, &scene, 1).await;
    let (first, picture) = show_pieces(&table, 1, &tv).await;
    let live = edit(&table).await;

    // Hiding the map in the app is a change that the watcher reports.
    let state = table.app.state::<AppState>();
    let map = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    state.delete_element(map).unwrap();
    let next = turn(&live, &live["live"], "next");
    assert!(command(host, next).await.is_err());
    // The TV checks for itself, and never keeps the withdrawn map.
    let shown = picture["tag"].as_str().unwrap();
    let ack = &first["revision"];
    let reply = tokio::time::timeout(Duration::from_secs(8), poll(&table, &tv, ack, shown));
    let reply = reply.await.unwrap();
    assert_eq!(reply["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn a_monitor_follows_the_pieces_and_an_older_app_reads_new_pictures() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll(&table, &tv, &Value::Null, "").await;
    let gm = table.seat("GM").await;
    table.pair(&gm.token, "GM", true);
    let (mut encounter, scene) = fight(&table);
    encounter.meta.extra.insert("round".into(), json!(1));
    encounter_save::save(&table, &gm.token, encounter).await;
    present(&table, &scene, 1).await;
    show_pieces(&table, 1, &tv).await;
    let live = edit(&table).await;
    let address = |pieces: bool| {
        json!({
            "playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":live["epoch"],
            "target":1,"pairingRevision":live["pairingRevision"],"pieces":pieces
        })
    };
    let watch = async |pieces: bool| {
        let input = address(pieces);
        performance::gm(&table, &gm.token, "table_watch_screen", input).await["output"].clone()
    };
    let read = async |output: &Value, pieces: bool| {
        let mut input = address(pieces);
        input["revision"] = output["revision"].clone();
        input["frame"] = output["frame"].clone();
        let url = format!("{}/api/gm/v3/screen-asset", table.origin);
        let sent = table.http.post(url).bearer_auth(&gm.token).json(&input);
        let reply = sent.send().await.unwrap();
        assert_eq!(reply.status(), StatusCode::OK);
        reply.bytes().await.unwrap()
    };
    let (new, old) = (watch(true).await, watch(false).await);
    assert!(old.get("pieces").is_none());
    let (bundle, flat) = (read(&new, true).await, read(&old, false).await);
    assert_eq!(layout(&bundle)["tag"], new["pieces"]["tag"]);
    assert!(!has_pieces(&flat));
    command(host, turn(&live, &live["live"], "next"))
        .await
        .unwrap();
    let (next, seen) = (watch(true).await, watch(false).await);
    // The same picture and other pieces, or another picture altogether.
    assert_eq!(next["frame"], new["frame"]);
    assert_ne!(next["pieces"], new["pieces"]);
    assert_ne!(seen["frame"], old["frame"]);
    assert!(read(&seen, false).await != flat);
    // Each app sees a redraw of the same Show, which it keeps on the screen.
    for (now, before) in [(&next, &new), (&seen, &old)] {
        assert!(now["revision"].as_u64() > before["revision"].as_u64());
        assert_eq!(now["keepVisuals"], true);
    }
    // A drag tells a monitor that the map under its pieces is another one.
    assert_eq!(next["pieces"]["base"], layout(&bundle)["base"]);
    let live = edit(&table).await;
    let mut scene = live["live"].clone();
    scene["items"][0]["view"] = json!({"center":[0.4,0.5],"zoom":2.0});
    let mut input = turn(&live, &scene, "next");
    input.as_object_mut().unwrap().remove("sceneStep");
    command(host, input).await.unwrap();
    let dragged = watch(true).await;
    assert_eq!(dragged["frame"], new["frame"]);
    assert_eq!(dragged["cameraOnly"], true);
    assert_ne!(dragged["pieces"]["base"], next["pieces"]["base"]);
    let bundle = read(&dragged, true).await;
    assert_eq!(layout(&bundle)["base"], dragged["pieces"]["base"]);
    table.close().await;
}
