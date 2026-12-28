//! Whatever changes on a running Show, a TV that can do so changes the picture
//! it has. See "Changing a picture that a TV shows" in docs/architecture.md.
use super::drags::{Tv, furthest, picture, redraw};
use super::*;
use crate::storage::scenes;

/// The digits of a clock run above the picture and its matte is part of it, so
/// both have to change in the same paint. A new kind needs a reason like that.
const WHOLE_PICTURE: [&str; 1] = ["countdown"];

/// One layer of every kind, next to each other on top of a battle.
fn everything(table: &Table) -> (crate::storage::Element, Value) {
    let state = table.app.state::<AppState>();
    let (mut encounter, mut scene) = checks::battle_scene(table);
    let page = |kind, name, fields| {
        let fields = Some(serde_json::from_value(fields).unwrap());
        state.create_element(kind, name, fields).unwrap().meta.id
    };
    let scout = page("character", "Scout", json!({"shared":true}));
    encounter.meta.extra.get_mut("combatants").unwrap()[0]["element"] = json!(scout);
    let picture = "assets/maps/arena.png";
    let calendar =
        json!({"today":{"day":2,"month":1,"year":57},"months":[{"name":"Frost","days":30}]});
    let calendar = serde_json::from_value(json!({"calendar":calendar})).unwrap();
    state.update_campaign(None, None, Some(calendar)).unwrap();
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(10, 10)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let import =
        json!({"action":"import","name":"bar.png","data":BASE64_STANDARD.encode(png.get_ref())});
    let imported = scenes::command(&state, import).unwrap();
    let approve = json!({"action":"approve","id":imported["id"],"approved":true,"revision":imported["revision"]});
    scenes::command(&state, approve).unwrap();
    let items = scenes::LAYER_KINDS.iter().enumerate().map(|(n, kind)| {
        let (column, row) = ((n % 4) as f64, (n / 4) as f64);
        let mut layer = json!({
            "id":Uuid::new_v4().to_string(),"kind":kind,"fit":"contain",
            "rect":[column * 0.25,row * 0.3,0.24,0.28],
            "annotations":scenes::MapAnnotations::default()
        });
        let (field, value) = match *kind {
            "map" => (
                "sourceId",
                json!(page(
                    "map",
                    "Cellar",
                    json!({"shared":true,"image":picture,"width":1000,"height":500})
                )),
            ),
            "portrait" => (
                "sourceId",
                json!(page(
                    "character",
                    "Mira",
                    json!({"shared":true,"portrait":picture})
                )),
            ),
            "image" => ("sourceId", imported["id"].clone()),
            "text" => ("text", json!("Meet at dawn")),
            "handout" => {
                let clue = page("note", "Clue", json!({"shared":true}));
                let clue = state.read_element(&clue).unwrap();
                state
                    .save_element(crate::storage::SaveElementInput {
                        id: clue.meta.id.clone(),
                        name: clue.meta.name,
                        tags: vec![],
                        body: "## Players know\n\nA torn letter".into(),
                        extra: None,
                        base_version: Some(clue.version),
                    })
                    .unwrap();
                ("sourceId", json!(clue.meta.id))
            }
            "initiative" => ("sourceId", json!(encounter.meta.id)),
            // It lies under all the others, and is large enough to play on.
            "battle" => return scene["items"][0].clone(),
            "progress" => ("progress", json!({"value":1,"total":6})),
            "countdown" => ("durationSeconds", json!(60)),
            "dice" => ("dice", json!({"sides":6,"values":[1,4]})),
            "date" => ("compact", json!(false)),
            kind => panic!("Change a {kind} layer here too. See docs/architecture.md."),
        };
        layer[field] = value;
        layer
    });
    let mut items: Vec<Value> = items.collect();
    items.sort_by_key(|item| item["kind"] != "battle");
    scene["items"] = json!(items);
    (encounter, scene)
}

fn edited(live: &Value, change: impl Fn(&mut Value)) -> Value {
    let mut scene = live["live"].clone();
    change(&mut scene);
    json!({
        "action":"updateLive","proof":live["liveProof"],"epoch":live["epoch"],
        "revision":live["revision"],"scene":scene
    })
}

/// A battle in the middle of a round, on a TV that can change its picture.
/// Returns the names of the TV and the GM as well.
async fn showing(table: &Table) -> (String, String, Value) {
    let tv = pair_display(&table.served, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(table, &tv, &Value::Null, "").await;
    let (mut encounter, scene) = everything(table);
    encounter.meta.extra.insert("round".into(), json!(1));
    encounter_save::save(table, &gm.token, encounter).await;
    present(table, &scene, 1).await;
    (tv, gm.token, scene)
}

/// What a GM's app does to show a TV's picture.
struct Monitor<'a> {
    table: &'a Table,
    gm: String,
    live: Value,
    base: Value,
    picture: image::RgbaImage,
}

impl<'a> Monitor<'a> {
    async fn show(table: &'a Table) -> Self {
        let gm = table.seat("Watcher").await;
        table.pair(&gm.token, "Watcher", true);
        let mut monitor = Self {
            table,
            gm: gm.token,
            live: edit(table).await,
            base: Value::Null,
            picture: Default::default(),
        };
        monitor.follow().await;
        monitor
    }

    async fn read(&self, from: Option<&str>) -> Bytes {
        let mut input = json!({
            "playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":self.live["epoch"],
            "target":1,"pairingRevision":self.live["pairingRevision"],"pieces":true
        });
        let watch = performance::gm(self.table, &self.gm, "table_watch_screen", input.clone());
        let output = watch.await["output"].clone();
        for field in ["revision", "frame"] {
            input[field] = output[field].clone();
        }
        if let Some(from) = from {
            input["from"] = json!(from);
        }
        let url = format!("{}/api/gm/v3/screen-asset", self.table.origin);
        let sent = self.table.http.post(url).bearer_auth(&self.gm).json(&input);
        let reply = sent.send().await.unwrap();
        assert_eq!(reply.status(), StatusCode::OK);
        reply.bytes().await.unwrap()
    }

    /// Follow the TV. False when that took a whole new picture.
    async fn follow(&mut self) -> bool {
        let bytes = self.read(self.base.as_str()).await;
        let change = serde_json::from_slice::<Value>(&bytes);
        let next = change.as_ref().ok().cloned();
        let next = next.unwrap_or_else(|| layout(&bytes));
        self.base = next["base"].clone();
        match &change {
            Ok(change) => redraw(&mut self.picture, &change["still"]),
            Err(_) => self.picture = picture(&bytes),
        }
        change.is_ok()
    }
}

#[tokio::test]
async fn every_kind_of_layer_changes_on_the_tv_without_a_new_picture() {
    let table = plain_table().await;
    let host = &table.served;
    let (tv, _, scene) = showing(&table).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    let mut monitor = Monitor::show(&table).await;
    let items = scene["items"].as_array().unwrap();
    assert_eq!(items.len(), scenes::LAYER_KINDS.len());
    let edits: [(&str, fn(&mut Value)); 3] = [
        ("moved", |layer| layer["rect"][3] = json!(0.2)),
        ("hidden", |layer| layer["hidden"] = json!(true)),
        ("revealed", |layer| layer["hidden"] = json!(false)),
    ];
    for (n, layer) in items.iter().enumerate() {
        let kind = layer["kind"].as_str().unwrap();
        if WHOLE_PICTURE.contains(&kind) {
            continue;
        }
        for (what, edit) in edits {
            // A board needs its size to stay readable.
            if kind == "battle" && what == "moved" {
                continue;
            }
            let live = command(host, json!({"action":"editLive"})).await.unwrap();
            let next = edited(&live, |scene| edit(&mut scene["items"][n]));
            let sent = command(host, next);
            tokio::pin!(sent);
            let change = tokio::select! {
                reply = &mut sent => panic!("{what} {kind}: did not wait for the TV: {reply:?}"),
                change = tv.change() => change,
            };
            tv.apply(&change);
            // The next request says that the TV shows it. Then the GM goes on.
            tokio::select! {
                reply = tokio::time::timeout(Duration::from_secs(2), &mut sent) => {
                    reply.unwrap().unwrap_or_else(|error| panic!("{what} {kind}: {error}"));
                }
                () = async { loop { tv.settle().await } } => unreachable!(),
            }
            // A layer that covers the TV is quicker to send as a whole.
            assert!(
                monitor.follow().await || kind == "battle",
                "a {what} {kind} needed a new picture on the GM's monitor"
            );
        }
    }
    tv.settle().await;
    tv.compare().await;
    let whole = picture(&monitor.read(None).await);
    assert_eq!(furthest(&whole, &monitor.picture), 0);
    table.close().await;
}

/// The index of the layer of this kind.
fn at(scene: &Value, kind: &str) -> usize {
    let items = scene["items"].as_array().unwrap();
    items.iter().position(|item| item["kind"] == kind).unwrap()
}

#[tokio::test]
async fn counters_dice_days_and_saves_do_not_need_a_new_picture_either() {
    let table = plain_table().await;
    let host = &table.served;
    let (tv, gm, scene) = showing(&table).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    let (counter, dice, date) = (
        at(&scene, "progress"),
        at(&scene, "dice"),
        at(&scene, "date"),
    );

    // The GM presses on without waiting for the TV. It gets the last value.
    for value in 2..=4 {
        let live = edit(&table).await;
        let mut next = edited(&live, |scene| {
            scene["items"][counter]["progress"]["value"] = json!(value);
        });
        next["sceneControls"] = json!(true);
        let sent = tokio::time::timeout(Duration::from_secs(2), command(host, next)).await;
        sent.expect("a counter waited for the TV").unwrap();
    }
    tv.apply(&tv.change().await);
    let live = edit(&table).await;
    let mut next = edited(&live, |scene| {
        scene["items"][dice]["dice"]["values"] = json!([6, 6]);
    });
    next["sceneControls"] = json!(true);
    command(host, next).await.unwrap();
    tv.apply(&tv.change().await);
    let live = edit(&table).await;
    let mut day = turn(&live, &live["live"], "day");
    day["sceneStep"]["id"] = scene["items"][date]["id"].clone();
    let status = command(host, day).await.unwrap();
    let id = scene["items"][date]["id"].as_str().unwrap();
    assert_eq!(status["dateLabels"][id], "3 Frost 57");
    tv.apply(&tv.change().await);
    tv.settle().await;
    tv.compare().await;

    // Someone gives a character on the battle map another portrait.
    let state = table.app.state::<AppState>();
    let battle = scene["items"][at(&scene, "battle")]["sourceId"].as_str();
    let battle = state.read_element(battle.unwrap()).unwrap();
    let scout = battle.meta.extra["combatants"][0]["element"].as_str();
    let mut scout = state.read_element(scout.unwrap()).unwrap();
    let file = table._folder.path().join("assets/maps/red.png");
    let red = image::RgbImage::from_pixel(64, 64, image::Rgb([220, 30, 30]));
    red.save(file).unwrap();
    let red = json!("assets/maps/red.png");
    scout.meta.extra.insert("portrait".into(), red);
    encounter_save::save(&table, &gm, scout).await;
    let reply = tv.poll().await;
    assert_eq!(reply["revision"], tv.ack);
    let sheet = reply["pieces"]["fresh"]["sheet"].as_str();
    assert!(sheet.is_some_and(|sheet| !sheet.is_empty()));
    tv.shown = reply["pieces"]["tag"].as_str().unwrap().into();
    tv.settle().await;
    tv.compare().await;
    table.close().await;
}

#[tokio::test]
async fn the_next_day_does_not_wait_for_a_tv_without_a_map() {
    let table = plain_table().await;
    let (tv, _, mut scene) = showing(&table).await;
    let date = scene["items"][at(&scene, "date")].clone();
    scene["items"] = json!([date]);
    command(&table.served, json!({"action":"blank"}))
        .await
        .unwrap();
    poll(&table, &tv, &Value::Null, "").await;
    present(&table, &scene, 1).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    let live = edit(&table).await;
    let day = command(&table.served, turn(&live, &live["live"], "day"));
    let day = tokio::time::timeout(Duration::from_secs(2), day).await;
    day.expect("the next day waited for the TV").unwrap();
    tv.apply(&tv.change().await);
    tv.settle().await;
    tv.compare().await;
    table.close().await;
}

#[tokio::test]
async fn a_tv_that_never_applies_a_change_gets_the_whole_picture() {
    let table = plain_table().await;
    let (tv, _, scene) = showing(&table).await;
    let (tv, _) = Tv::show(&table, tv).await;
    let counter = at(&scene, "progress");
    let live = edit(&table).await;
    let mut next = edited(&live, |scene| {
        scene["items"][counter]["progress"]["value"] = json!(5);
    });
    next["sceneControls"] = json!(true);
    command(&table.served, next).await.unwrap();
    // It asks again each time, and never says that it shows the change.
    let mut changes = 0;
    let whole = loop {
        let reply = tv.poll().await;
        if reply["revision"] != tv.ack {
            break reply;
        }
        changes += usize::from(reply["pieces"]["still"].is_object());
        assert!(changes < 10, "the TV never got the picture");
    };
    assert_eq!(whole["state"], "present");
    assert!(whole.get("pieces").is_none());
    assert_eq!(changes, 3);
    table.close().await;
}
