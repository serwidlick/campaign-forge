//! While the GM drags a map, a TV that can do so slides the map it has. It
//! only gets what came into view, and the exact pixels once the map rests.
use super::*;
use image::{RgbaImage, imageops::FilterType};

/// Does what the page does with the still picture under its pieces.
pub(super) struct Tv<'a> {
    table: &'a Table,
    token: String,
    pub(super) ack: Value,
    pub(super) shown: String,
    still: u64,
    /// The last change to its effects that it heard of.
    visual: std::cell::Cell<u64>,
    picture: RgbaImage,
}

impl<'a> Tv<'a> {
    pub(super) async fn show(table: &'a Table, token: String) -> (Self, Value) {
        let (first, layout) = show_pieces(table, 1, &token).await;
        let picture = picture(&download(table, &token, &first).await);
        let tv = Self {
            table,
            token,
            ack: first["revision"].clone(),
            shown: layout["tag"].as_str().unwrap().into(),
            still: 0,
            visual: Default::default(),
            picture,
        };
        (tv, layout)
    }

    pub(super) async fn poll(&self) -> Value {
        let visual = self.visual.get();
        let (tv, ack, shown) = (&self.token, &self.ack, &self.shown);
        let reply = poll_still(self.table, tv, ack, shown, self.still, visual).await;
        // Without this the host only repeats the effects, and never gets to
        // the check of the sources that a changed map has to wait for.
        if let Some(seq) = reply["visual"]["seq"].as_u64() {
            self.visual.set(seq);
        }
        reply
    }

    /// The next change to the still picture. A regular check of the sources
    /// can come first and brings none.
    pub(super) async fn change(&self) -> Value {
        let changing = async {
            loop {
                let reply = self.poll().await;
                assert_eq!(reply["revision"], self.ack);
                if reply["pieces"]["still"].is_object() {
                    break reply["pieces"].clone();
                }
            }
        };
        tokio::time::timeout(PATIENCE, changing)
            .await
            .expect("the map did not move")
    }

    pub(super) fn apply(&mut self, pieces: &Value) {
        let still = &pieces["still"];
        assert_eq!(still["from"], self.still);
        redraw(&mut self.picture, still);
        self.still = still["to"].as_u64().unwrap();
        self.shown = pieces["tag"].as_str().unwrap().into();
    }

    /// Say what it shows, and draw the change if there is another one.
    pub(super) async fn follow(&mut self) {
        let reply = self.poll().await;
        assert_eq!(reply["revision"], self.ack);
        if reply["pieces"]["still"].is_object() {
            self.apply(&reply["pieces"]);
        }
    }

    /// Follow every change until the host has nothing more to send.
    pub(super) async fn settle(&mut self) {
        let screen = &self.table.served.screen;
        let settled = async {
            while !screen.is_settled(1) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let settling = async {
            tokio::select! {
                () = async { loop { self.follow().await } } => unreachable!(),
                () = settled => {}
            }
        };
        tokio::time::timeout(PATIENCE, settling)
            .await
            .expect("the TV never got the exact picture");
    }

    /// Download the whole picture, and compare it with what the TV made.
    pub(super) async fn compare(&mut self) {
        let again = poll(self.table, &self.token, &Value::Null, "").await;
        assert_eq!(again["revision"], self.ack);
        let bytes = download(self.table, &self.token, &again).await;
        assert_eq!(layout(&bytes)["tag"], self.shown);
        let whole = picture(&bytes);
        let furthest = furthest(&whole, &self.picture);
        assert!(furthest <= 3, "off by {furthest}");
        self.picture = whole;
        self.still = 0;
        // Its receipt confirms the picture again.
        tokio::select! {
            () = async { loop { self.poll().await; } } => unreachable!(),
            () = wait_for(self.table, 1, "showing") => {}
        }
    }
}

/// Turn a still picture into the next one, as the page does. It copies whole
/// rows and leaves the scaling to the image crate. Tests are not optimized, and
/// pixel by pixel this took so long that the host gave up on the TV.
pub(super) fn redraw(picture: &mut RgbaImage, still: &Value) {
    let width = i64::from(picture.width());
    let at = |x: i64, y: i64| usize::try_from((y * width + x) * 4).unwrap();
    let picture: &mut [u8] = picture;
    for shift in still["shift"].as_array().unwrap() {
        let [x, y, w, h, dx, dy] = numbers(shift);
        let old = picture.to_vec();
        // The columns that were inside the frame before it moved.
        let (left, right) = (x.max(x + dx), (x + w).min(x + w + dx));
        for row in y..y + h {
            picture[at(x, row)..at(x + w, row)].fill(0);
            if left < right && (y..y + h).contains(&(row - dy)) {
                let from = at(left - dx, row - dy)..at(right - dx, row - dy);
                picture[at(left, row)..at(right, row)].copy_from_slice(&old[from]);
            }
        }
    }
    for patch in still["patches"].as_array().unwrap() {
        let [x, y, w, h] = numbers(&json!(patch.as_array().unwrap()[..4]));
        let bytes = BASE64_STANDARD.decode(patch[4].as_str().unwrap()).unwrap();
        let patch = image::load_from_memory(&bytes).unwrap();
        let patch = patch.resize_exact(w as u32, h as u32, FilterType::Triangle);
        for (row, pixels) in (y..).zip(patch.into_rgba8().chunks_exact(w as usize * 4)) {
            picture[at(x, row)..at(x + w, row)].copy_from_slice(pixels);
        }
    }
}

/// The largest difference between any two pixels.
pub(super) fn furthest(a: &RgbaImage, b: &RgbaImage) -> u8 {
    let differences = a.iter().zip(b.iter()).map(|(a, b)| a.abs_diff(*b));
    differences.max().unwrap()
}

pub(super) fn picture(png: &[u8]) -> RgbaImage {
    image::load_from_memory(png).unwrap().into_rgba8()
}

fn numbers<const N: usize>(value: &Value) -> [i64; N] {
    let numbers = value.as_array().unwrap().iter();
    let numbers: Vec<_> = numbers.map(|n| n.as_i64().unwrap()).collect();
    numbers.try_into().unwrap()
}

/// A battle with a map on which every place looks different.
async fn battle(table: &Table, gm: &str) -> (crate::storage::Element, Value) {
    let (mut encounter, scene) = fight(table);
    let map = image::RgbImage::from_fn(1000, 500, |x, y| {
        let wave = |n: u32, size: f32| ((n as f32 / size).sin() * 100. + 128.) as u8;
        image::Rgb([wave(x, 23.), wave(y, 31.), wave(x + 2 * y, 47.)])
    });
    let file = table._folder.path().join("assets/maps/arena.png");
    map.save(file).unwrap();
    encounter.meta.extra.insert("round".into(), json!(1));
    let encounter = encounter_save::save(table, gm, encounter).await;
    (encounter, scene)
}

fn drag(live: &Value, center: [f64; 2], zoom: f64, moving: bool) -> Value {
    let mut scene = live["live"].clone();
    scene["items"][0]["view"] = json!({"center":center,"zoom":zoom});
    json!({
        "action":"updateLive","sceneControls":true,"proof":live["liveProof"],
        "epoch":live["epoch"],"revision":live["revision"],"scene":scene,"moving":moving
    })
}

/// Drag as the app does. It never waits for a TV that can follow: this one
/// does not answer meanwhile, and the host refuses a drag that waited in vain.
async fn dragged(table: &Table, center: [f64; 2], zoom: f64, moving: bool) -> Value {
    let live = edit(table).await;
    command(&table.served, drag(&live, center, zoom, moving))
        .await
        .unwrap()
}

#[tokio::test]
async fn a_dragged_map_slides_on_the_tv_and_ends_exact() {
    let table = plain_table().await;
    let tv = pair_display(&table.served, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (_, scene) = battle(&table, &gm.token).await;
    present(&table, &scene, 1).await;
    let (mut tv, first) = Tv::show(&table, tv).await;
    let revision = tv.ack.as_u64().unwrap();

    // A zoom changes the map all over, but nothing outside its frame.
    let after = dragged(&table, [0.6, 0.5], 2., false).await;
    assert_eq!(after["revision"], revision + 1);
    assert_eq!(after["display"], "showing");
    let zoomed = tv.change().await;
    assert_ne!(zoomed["base"], first["base"]);
    assert_eq!(zoomed["still"]["shift"], json!([]));
    let frame = 0.7 * 1920.;
    for patch in zoomed["still"]["patches"].as_array().unwrap() {
        let [x, _, w, _] = numbers(&json!(patch.as_array().unwrap()[..4]));
        assert!((x + w) as f64 <= frame);
    }
    tv.apply(&zoomed);
    tv.settle().await;
    tv.compare().await;

    // Two steps of a drag are one change, however many the TV missed.
    let tokens = |pieces: &Value| -> Vec<[i64; 2]> {
        let items = pieces["items"].as_array().unwrap().iter();
        let tokens = items.filter(|item| item[3].as_u64().is_some_and(|n| n > 0) && item[0] != 0);
        tokens
            .map(|item| numbers(&json!([item[1], item[2]])))
            .collect()
    };
    let before = tokens(&zoomed);
    dragged(&table, [0.62, 0.5], 2., true).await;
    let last = dragged(&table, [0.63, 0.51], 2., true).await;
    assert_eq!(last["revision"], revision + 3);
    let moved = tv.change().await;
    let shifts = moved["still"]["shift"].as_array().unwrap();
    assert_eq!(shifts.len(), 1);
    let [_, _, w, h, dx, dy] = numbers(&shifts[0]);
    assert!(dx < 0 && dy < 0 && -dx < w / 4 && -dy < h / 4);
    let slid: Vec<_> = before.iter().map(|[x, y]| [x + dx, y + dy]).collect();
    assert_eq!(tokens(&moved), slid);
    // Only the strips that came into view, not a picture for each step.
    let sent: i64 = moved["still"]["patches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|patch| {
            let [_, _, w, h] = numbers(&json!(patch.as_array().unwrap()[..4]));
            w * h
        })
        .sum();
    assert!(sent < w * h / 4, "{sent} of {}", w * h);
    for private in ["Scout", "Guard", "arena", "combatant"] {
        assert!(!moved.to_string().contains(private));
    }

    // A lost reply comes again under another number.
    let again = tv.change().await;
    assert_ne!(again["still"]["to"], moved["still"]["to"]);
    assert_eq!(again["still"]["shift"], moved["still"]["shift"]);
    tv.apply(&again);
    dragged(&table, [0.55, 0.45], 2., true).await;
    let back = tv.change().await;
    tv.apply(&back);
    // Letting go sends the same place again, and asks for nothing.
    dragged(&table, [0.55, 0.45], 2., false).await;
    tv.settle().await;
    tv.compare().await;

    // A turn while the map still moves arrives with it.
    dragged(&table, [0.5, 0.45], 2., true).await;
    let live = edit(&table).await;
    command(&table.served, turn(&live, &live["live"], "next"))
        .await
        .unwrap();
    let both = tv.change().await;
    assert!(!both["still"]["shift"].as_array().unwrap().is_empty());
    tv.apply(&both);
    tv.settle().await;
    tv.compare().await;

    // A screen that shows something the host does not know starts again.
    tv.still = 999;
    let whole = tv.poll().await;
    assert_eq!(whole["state"], "present");
    assert_ne!(whole["revision"], tv.ack);
    assert!(whole.get("pieces").is_none());
    table.close().await;
}

#[tokio::test]
async fn a_drag_is_checked_again_when_the_campaign_changes() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (encounter, scene) = battle(&table, &gm.token).await;
    present(&table, &scene, 1).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    dragged(&table, [0.5, 0.5], 2., true).await;
    tv.apply(&tv.change().await);

    // An unrelated page costs one more check and nothing else.
    let state = table.app.state::<AppState>();
    state.create_element("location", "Inn", None).unwrap();
    dragged(&table, [0.52, 0.5], 2., true).await;
    let moved = tv.change().await;
    assert!(!moved["still"]["shift"].as_array().unwrap().is_empty());
    tv.apply(&moved);

    // A map that was taken away cannot be dragged into view.
    let live = edit(&table).await;
    let map = encounter.meta.extra["battle"]["map"].as_str().unwrap();
    state.delete_element(map).unwrap();
    let refused = command(host, drag(&live, [0.6, 0.5], 2., true)).await;
    assert!(refused.is_err());
    let cleared = async {
        loop {
            let reply = tv.poll().await;
            // Within its last check, the place it shows can still get exact.
            assert!(reply["pieces"]["still"]["shift"][0].is_null());
            if reply["state"] == "blank" {
                break;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(8), cleared)
        .await
        .expect("the TV kept a map that was taken away");
    table.close().await;
}

#[tokio::test]
async fn a_long_drag_cannot_put_off_the_regular_check_of_a_tv() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (_, scene) = battle(&table, &gm.token).await;
    present(&table, &scene, 1).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    dragged(&table, [0.4, 0.5], 2., true).await;
    tv.apply(&tv.change().await);

    // The app does not know that this file is gone. The map is still in its
    // memory, and the drag goes on from there until a TV checks for itself.
    let file = table._folder.path().join("assets/maps/arena.png");
    std::fs::remove_file(file).unwrap();
    let started = std::time::Instant::now();
    for step in 1.. {
        assert!(started.elapsed() < Duration::from_secs(8), "never checked");
        let input = json!({"action":"editLive","sceneControls":true});
        if let Ok(live) = command(host, input).await {
            let center = [0.4 + 0.002 * f64::from(step), 0.5];
            let _ = command(host, drag(&live, center, 2., true)).await;
        }
        let reply = tv.poll().await;
        if reply["state"] == "blank" {
            assert!(reply.get("pieces").is_none());
            break;
        }
        if reply["pieces"]["still"].is_object() {
            tv.apply(&reply["pieces"]);
        }
    }
    table.close().await;
}

/// The GM's numbers move on with every turn and step of a drag, although the
/// TV keeps its picture. Commands for its effects have to follow them.
#[tokio::test]
async fn effects_start_and_stop_after_a_turn_or_a_drag() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (_, mut scene) = battle(&table, &gm.token).await;
    let cue = Uuid::new_v4().to_string();
    scene["visualCues"] = json!([{
        "id":cue,"name":"Bell","kind":"edge","icon":"star","durationMs":20_000,
        "color":"#aa5500"
    }]);
    present(&table, &scene, 1).await;
    let (mut tv, _) = Tv::show(&table, tv).await;
    let status = async || {
        let input = json!({"action":"status","target":1});
        command(host, input).await.unwrap()
    };
    let act = async |action: &str, seen: &Value| {
        let screen = &seen["screens"][0];
        let active = seen["activeVisuals"].as_array().unwrap();
        let plays: Vec<_> = active.iter().map(|play| &play["seq"]).collect();
        let input = json!({
            "action":action,"cueId":cue,"requestId":Uuid::new_v4().to_string(),
            "playbackRevision":crate::table::PLAYBACK_REVISION,
            "presentationId":screen["presentationId"],
            "acceptByMs":seen["nowMs"].as_u64().unwrap() + 5000,
            "visualTargets":[{
                "target":1,"seq":screen["visualSeq"],"plays":plays,
                "pairingRevision":screen["pairingRevision"],"revision":screen["revision"]
            }]
        });
        command(host, input).await
    };
    let mut seen = status().await;
    for step in 0..2 {
        let old = seen.clone();
        if step == 0 {
            let live = edit(&table).await;
            command(host, turn(&live, &live["live"], "next"))
                .await
                .unwrap();
            tv.shown = tv.poll().await["pieces"]["tag"].as_str().unwrap().into();
        } else {
            dragged(&table, [0.4, 0.5], 2., false).await;
            tv.apply(&tv.change().await);
        }
        seen = status().await;
        assert_ne!(seen["revision"], old["revision"]);
        assert!(act("triggerVisual", &old).await.is_err());
        act("triggerVisual", &seen).await.unwrap();
        seen = status().await;
        assert_eq!(seen["activeVisuals"].as_array().unwrap().len(), 1);
        act("clearVisual", &seen).await.unwrap();
        seen = status().await;
        assert_eq!(seen["activeVisuals"], json!([]));
        assert_eq!(tv.poll().await["revision"], tv.ack);
    }
    table.close().await;
}

#[tokio::test]
async fn blank_wins_over_a_drag() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    poll(&table, &tv, &Value::Null, "").await;
    let (_, scene) = battle(&table, &gm.token).await;
    present(&table, &scene, 1).await;
    let (tv, _) = Tv::show(&table, tv).await;
    let live = dragged(&table, [0.5, 0.5], 2., true).await;
    command(host, json!({"action":"blank"})).await.unwrap();
    let blank = tv.poll().await;
    assert_eq!(blank["state"], "blank");
    assert!(blank.get("pieces").is_none());
    let mut late = live.clone();
    late["live"] = scene;
    let late = command(host, drag(&late, [0.6, 0.5], 2., true)).await;
    assert!(late.is_err());
    table.close().await;
}

#[tokio::test]
async fn a_screen_that_cannot_slide_a_map_does_not_hold_back_the_others() {
    let table = plain_table().await;
    let host = &table.served;
    let (new, old) = two_displays(&table).await;
    poll(&table, &new, &Value::Null, "").await;
    poll_media(&table, &old, None).await;
    let gm = table.seat("Author").await;
    table.pair(&gm.token, "Author", true);
    let (_, scene) = battle(&table, &gm.token).await;
    present(&table, &scene, 0).await;
    let (new, _) = Tv::show(&table, new).await;
    let before = paint(&table, 2, &old).await;
    let input = json!({"action":"editLive","sceneControls":true,"target":0});
    let live = command(host, input).await.unwrap();
    let mut next = drag(&live, [0.5, 0.5], 2., false);
    next["target"] = json!(0);
    let mut moving = Box::pin(command(host, next));
    let both = async { tokio::join!(new.change(), next_whole(&table, &old, &before)) };
    let (_, changed) = tokio::select! {
        early = &mut moving => panic!("the older screen had not painted: {early:?}"),
        both = both => both,
    };
    assert_ne!(changed["frame"], before["frame"]);
    let picture = frame(&table, &old, &changed).await;
    picture.bytes().await.unwrap();
    let after = tokio::select! {
        after = &mut moving => after.unwrap(),
        () = keep_showing(&table, &old, &changed) => unreachable!(),
    };
    drop(moving);
    assert!(after["liveProof"].is_string());
    table.close().await;
}
