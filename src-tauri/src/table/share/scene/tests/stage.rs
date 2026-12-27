//! A TV that keeps sprites must show what a flattened picture shows, and
//! never hold anything that a flattened picture leaves out.
use super::*;

/// What a TV does with the picture it downloads, written independently of
/// the host's own drawing.
struct Tv {
    still: RgbaImage,
    sprites: HashMap<u64, RgbaImage>,
    items: Vec<Vec<i64>>,
}

impl Tv {
    fn open(png: &[u8]) -> Self {
        let mut at = 8;
        let data = loop {
            let length = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
            let body = &png[at + 8..at + 8 + length];
            if &png[at + 4..at + 8] == b"cfPc" {
                break body;
            }
            at += length + 12;
        };
        let size = u32::from_be_bytes(data[..4].try_into().unwrap()) as usize;
        let layout: Value = serde_json::from_slice(&data[4..4 + size]).unwrap();
        let sheet = image::load_from_memory(&data[4 + size..])
            .unwrap()
            .to_rgba8();
        let sprites = layout["sprites"].as_array().unwrap().iter().map(|place| {
            let n = |i: usize| place[i].as_u64().unwrap();
            let [x, y, w, h] = [1, 2, 3, 4].map(|i| n(i) as u32);
            let part = image::imageops::crop_imm(&sheet, x, y, w, h).to_image();
            (n(0), part)
        });
        Self {
            // Every other PNG reader skips the chunk, and checks its CRC.
            still: image::load_from_memory(png).unwrap().to_rgba8(),
            sprites: sprites.collect(),
            items: serde_json::from_value(layout["items"].clone()).unwrap(),
        }
    }

    fn draw(&self) -> RgbaImage {
        let mut picture = self.still.clone();
        for item in &self.items {
            let (x, y) = (item[1], item[2]);
            if item[0] == 0 {
                let [x, y, w, h] = [x, y, item[3], item[4]].map(|n| n as u32);
                let part = image::imageops::crop_imm(&self.still, x, y, w, h).to_image();
                image::imageops::replace(&mut picture, &part, x.into(), y.into());
            } else {
                image::imageops::overlay(&mut picture, &self.sprites[&(item[0] as u64)], x, y);
            }
        }
        picture
    }
}

fn same(a: &RgbaImage, b: &RgbaImage) {
    assert_eq!(a.dimensions(), b.dimensions());
    let furthest = a.iter().zip(b.iter()).map(|(a, b)| a.abs_diff(*b)).max();
    assert!(furthest <= Some(3), "a pixel is {furthest:?} off");
}

fn flat(stage: &Stage, show: &ShowState) -> RgbaImage {
    image::load_from_memory(&stage.flat_png(&stage.ops(show)))
        .unwrap()
        .to_rgba8()
}

fn show(state: &AppState, scene: &Scene, previous: Option<&Rendered>) -> Rendered {
    let previous = previous.map(|old| Previous {
        stage: old.stage.as_ref().unwrap(),
        geometry: Some(&old.geometry),
    });
    let (order, shown) = (TurnOrder::OnScreen, ShowState::default());
    render_show(state, scene, false, order, shown, None, previous).unwrap()
}

fn step(state: &AppState, scene: &Scene, from: &ShowState, step: &Step) -> Rendered {
    let order = TurnOrder::OnScreen;
    render_show(state, scene, false, order, from.clone(), Some(step), None).unwrap()
}

fn fight(state: &AppState, dir: &tempfile::TempDir) -> (Element, Element) {
    let path = "assets/maps/cellar.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        state,
        "map",
        json!({"shared":true,"image":path,"width":100,"height":50,"grid":{"size":10}}),
    );
    let encounter = page(
        state,
        "encounter",
        json!({
            "shared":true,"status":"running","round":1,"turn":0,"battle":{"map":map.meta.id},
            "combatants":[
                {"id":"a","name":"Ayla","showOnScreen":true,"initiative":15,"pos":[1,1]},
                {"id":"b","name":"Bram","showOnScreen":true,"initiative":12,"pos":[2,1]},
                {"id":"h","name":"Lurker","hidden":true,"initiative":11,"pos":[6,3]},
                {"id":"d","name":"Dorn","showOnScreen":true,"initiative":9,"down":true,"pos":[4,3]},
                {"id":"c","name":"Cira","showOnScreen":true,"initiative":7,"pos":[4,2]},
                {"id":"t","name":"Tied","showOnScreen":true,"initiative":7,"pos":[5,2]}
            ]
        }),
    );
    (map, encounter)
}

fn words(text: &str, rect: [f64; 4], transparent: bool) -> SceneItem {
    let mut layer = item("text", "");
    layer.source_id = None;
    layer.text = Some(text.into());
    layer.rect = rect;
    layer.transparent = transparent;
    layer
}

#[test]
fn every_turn_from_pieces_matches_a_new_picture() {
    let (dir, state) = campaign();
    let (_, encounter) = fight(&state, &dir);
    let id = &encounter.meta.id;
    let mut order = item("initiative", id);
    order.rect = [0.7, 0., 0.3, 0.6];
    let mut scene = layout(vec![
        item("battle", id),
        words("The cellar", [0.1, 0.2, 0.5, 0.2], true),
        order,
        // Over the caption but not over the turn order.
        words("Quiet!", [0.4, 0.3, 0.2, 0.2], false),
    ]);
    for compact in [false, true] {
        scene.items[2].compact = compact;
        for transparent in [false, true] {
            scene.items[2].transparent = transparent;
            let mut current = show(&state, &scene, None);
            let next: Step =
                serde_json::from_value(json!({"kind":"next","id":scene.items[0].id})).unwrap();
            // Round to the first turn again, past a hidden and a down row.
            for _ in 0..6 {
                let stage = current.stage.as_ref().unwrap();
                let turned = current.show.stepped(&scene, stage, &next).unwrap();
                let expected = step(&state, &scene, &current.show, &next);
                assert!(turned == expected.show);
                let whole = expected.stage.as_ref().unwrap();
                assert!(stage.same_base(whole));
                let ops = stage.ops(&turned);
                assert_eq!(stage.identity(&ops), whole.identity(&whole.ops(&turned)));
                let picture = flat(whole, &turned);
                assert!(flat(stage, &turned) == picture);
                let tv = Tv::open(&stage.bundle(&ops, "tag").unwrap());
                same(&tv.draw(), &picture);
                // The GM's own list follows without reading the encounter.
                let mut rosters = current.turn_rosters.clone();
                for (id, roster) in &mut rosters {
                    turned.step_roster(id, stage.encounter(id).unwrap(), roster);
                }
                assert_eq!(json!(rosters), json!(expected.turn_rosters));
                current = expected;
            }
        }
    }
}

#[test]
fn a_fight_too_long_to_prepare_still_shows_the_live_turn() {
    let (dir, state) = campaign();
    let (_, encounter) = fight(&state, &dir);
    let mut page = state.read_element(&encounter.meta.id).unwrap();
    let rows = page.meta.extra.get_mut("combatants").unwrap();
    let rows = rows.as_array_mut().unwrap();
    for n in 0..80 {
        rows.push(json!({"id":format!("more {n}"),"name":"More","initiative":1}));
    }
    let save = |page: Element| {
        let input = SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        };
        state.save_element(input).unwrap()
    };
    let mut page = save(page);
    let id = &encounter.meta.id;
    let mut order = item("initiative", id);
    order.rect = [0.7, 0., 0.3, 0.6];
    let scene = layout(vec![item("battle", id), order]);
    let next: Step = serde_json::from_value(json!({"kind":"next","id":scene.items[0].id})).unwrap();
    let first = show(&state, &scene, None);
    let stage = first.stage.as_ref().unwrap();
    assert!(first.show.stepped(&scene, stage, &next).is_none());
    // Bram's turn on this Show only, on the map that is already drawn.
    let previous = Previous {
        stage,
        geometry: Some(&first.geometry),
    };
    let (order, from) = (TurnOrder::OnScreen, first.show.clone());
    let live = render_show(
        &state,
        &scene,
        false,
        order,
        from,
        Some(&next),
        Some(previous),
    )
    .unwrap();
    let turned = live.stage.as_ref().unwrap();
    assert!(turned.same_base(stage));
    page.meta.extra.insert("turn".into(), json!(1));
    save(page);
    let saved = show(&state, &scene, None);
    let expected = flat(saved.stage.as_ref().unwrap(), &saved.show);
    assert!(flat(turned, &live.show) == expected);
    assert!(flat(stage, &first.show) != expected);
}

#[test]
fn a_token_larger_than_its_frame_only_keeps_what_shows() {
    let (dir, state) = campaign();
    let (map, encounter) = fight(&state, &dir);
    state
        .save_element(SaveElementInput {
            id: map.meta.id,
            name: map.meta.name,
            tags: map.meta.tags,
            body: map.body,
            extra: Some(
                serde_json::from_value(json!({
                    "shared":true,"image":map.meta.extra["image"],"width":100,"height":50,
                    "grid":{"size":50}
                }))
                .unwrap(),
            ),
            base_version: Some(map.version),
        })
        .unwrap();
    let mut page = state.read_element(&encounter.meta.id).unwrap();
    page.meta.extra.get_mut("combatants").unwrap()[0]["pos"] = json!([1, 0]);
    state
        .save_element(SaveElementInput {
            id: page.meta.id,
            name: page.meta.name,
            tags: page.meta.tags,
            body: page.body,
            extra: Some(page.meta.extra),
            base_version: Some(page.version),
        })
        .unwrap();
    let mut battle = item("battle", &encounter.meta.id);
    battle.view = Some(View {
        center: [0.75, 0.5],
        zoom: 8.,
    });
    let frame = show(&state, &layout(vec![battle]), None);
    let stage = frame.stage.as_ref().unwrap();
    let picture = flat(stage, &frame.show);
    let ops = stage.ops(&frame.show);
    let tv = Tv::open(&stage.bundle(&ops, "tag").unwrap());
    // Every pixel of Ayla's token at this zoom would be 90 million bytes.
    assert!(!tv.sprites.is_empty());
    for sprite in tv.sprites.values() {
        assert!(sprite.width() <= picture.width() && sprite.height() <= picture.height());
    }
    same(&tv.draw(), &picture);
}

#[test]
fn a_moved_token_uses_the_same_map_and_keeps_its_number() {
    let (dir, state) = campaign();
    let (map, encounter) = fight(&state, &dir);
    let mut order = item("initiative", &encounter.meta.id);
    order.rect = [0.7, 0., 0.3, 0.6];
    let scene = layout(vec![item("battle", &encounter.meta.id), order]);
    let first = show(&state, &scene, None);
    let numbers = |frame: &Rendered| -> Vec<u32> {
        let mut tokens = Vec::new();
        for op in frame.stage.as_ref().unwrap().ops(&frame.show) {
            if let Op::Draw { token, .. } = op
                && token > 0
                && !tokens.contains(&token)
            {
                tokens.push(token);
            }
        }
        tokens
    };
    // In the order of the fight. Nothing says that a sixth one is hidden.
    let tokens = numbers(&first);
    assert_eq!(tokens.len(), 5);
    let (ayla, bram) = (tokens[0], tokens[1]);
    assert_ne!(numbers(&show(&state, &scene, None)), tokens);

    let save = |page: &Element, change: &dyn Fn(&mut Value)| {
        let page = state.read_element(&page.meta.id).unwrap();
        let mut extra = json!(page.meta.extra);
        change(&mut extra);
        state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: page.body,
                extra: Some(serde_json::from_value(extra).unwrap()),
                base_version: Some(page.version),
            })
            .unwrap()
    };
    save(&encounter, &|data| {
        data["combatants"][0]["pos"] = json!([3, 0]);
    });
    let moved = show(&state, &scene, Some(&first));
    let fresh = show(&state, &scene, None);
    let stages = [&first, &moved, &fresh].map(|frame| frame.stage.as_ref().unwrap());
    assert!(Arc::ptr_eq(&stages[0].base, &stages[1].base), "map redrawn");
    assert!(flat(stages[1], &moved.show) == flat(stages[2], &fresh.show));
    assert!(flat(stages[1], &moved.show) != flat(stages[0], &first.show));
    assert_eq!(moved.fingerprint, fresh.fingerprint);
    assert_eq!(moved.geometry.reviewed, fresh.geometry.reviewed);
    assert_eq!(numbers(&moved), numbers(&first));
    let body = |frame: &Rendered, number: u32| {
        let stage = frame.stage.as_ref().unwrap();
        let places = stage
            .ops(&frame.show)
            .into_iter()
            .filter_map(|op| match op {
                Op::Draw {
                    sprite,
                    rect,
                    token,
                } if token == number => Some((sprite, rect[..2].to_vec())),
                _ => None,
            });
        places.collect::<Vec<_>>()
    };
    // Ayla is the same token on another square. Bram never moved.
    let (before, after) = (body(&first, ayla), body(&moved, ayla));
    assert!(
        before
            .iter()
            .any(|(sprite, at)| after.iter().any(|(s, a)| s == sprite && a != at))
    );
    assert_eq!(body(&first, bram).last(), body(&moved, bram).last());

    // Another order of the rows is another list, but the same tokens.
    save(&encounter, &|data| {
        data["combatants"].as_array_mut().unwrap().swap(0, 1)
    });
    let sorted = show(&state, &scene, Some(&moved));
    assert!(!sorted.stage.as_ref().unwrap().same_base(stages[1]));
    for token in [ayla, bram] {
        assert_eq!(body(&sorted, token).last(), body(&moved, token).last());
    }

    // A new name changes the still turn order, a new grid the map.
    save(&encounter, &|data| {
        data["combatants"][3]["name"] = json!("Dorn the Loud")
    });
    let renamed = show(&state, &scene, Some(&moved));
    assert!(!renamed.stage.as_ref().unwrap().same_base(stages[1]));
    save(&map, &|data| data["grid"]["size"] = json!(12));
    let gridded = show(&state, &scene, Some(&renamed));
    let gridded = gridded.stage.as_ref().unwrap();
    assert!(!gridded.same_base(renamed.stage.as_ref().unwrap()));
}

#[test]
fn a_tv_never_holds_what_its_picture_does_not_show() {
    let (dir, state) = campaign();
    let (_, encounter) = fight(&state, &dir);
    let id = &encounter.meta.id;
    let sheet = |scene: &Scene| {
        let frame = show(&state, scene, None);
        let stage = frame.stage.unwrap();
        Tv::open(&stage.bundle(&stage.ops(&frame.show), "tag").unwrap())
    };
    let open = sheet(&layout(vec![item("battle", id)]));
    // Three pieces for each of five tokens. One of the tied pair is next to
    // the other, and only Ayla acts, but every ring looks the same or is
    // Dorn's fainter one.
    assert_eq!(open.items.len(), 11);
    assert_eq!(open.sprites.len(), 5 + 5 + 2);

    // The solid caption covers Ayla, and half of Bram.
    let half = 25. / 100.;
    let scene = layout(vec![
        item("battle", id),
        words("Later", [0., 0., half, 0.6], false),
    ]);
    let tv = sheet(&scene);
    assert_eq!(tv.items.len(), 11 - 3 + 1);
    let edge = (half * f64::from(tv.still.width())).round() as i64;
    for item in tv.items.iter().filter(|item| item[0] != 0) {
        let sprite = &tv.sprites[&(item[0] as u64)];
        let hidden = (edge - item[1]).clamp(0, sprite.width().into()) as u32;
        assert!(hidden < sprite.width());
        // Nothing of a sprite is left behind the caption.
        let above = (0.6 * f64::from(tv.still.height())) as i64;
        for (x, y, pixel) in sprite.enumerate_pixels() {
            if x < hidden && item[2] + i64::from(y) < above {
                assert_eq!(pixel.0, [0; 4]);
            }
        }
    }

    // A compact turn order shows two names. The others stay on the host.
    let mut order = item("initiative", id);
    order.compact = true;
    let compact = show(&state, &layout(vec![order]), None);
    let stage = compact.stage.unwrap();
    let ops = stage.ops(&compact.show);
    assert_eq!(ops.len(), 1);
    assert_eq!(stage.held(&ops).len(), 1);
}

#[test]
fn solid_layers_hide_the_pieces_below_them_while_they_move() {
    let (dir, state) = campaign();
    let (_, encounter) = fight(&state, &dir);
    let id = &encounter.meta.id;
    let blue = "assets/maps/blue.png";
    RgbaImage::from_pixel(8, 8, Rgba([0, 0, 255, 255]))
        .save(dir.path().join(blue))
        .unwrap();
    let art = page(
        &state,
        "character",
        json!({"shared":true,"role":"npc","portrait":blue}),
    );
    let mut cover = item("portrait", &art.meta.id);
    cover.rect = [0., 0., 0.5, 1.];
    cover.fit = "cover".into();
    let scene = layout(vec![
        item("battle", id),
        words("Under the picture", [0.1, 0.1, 0.6, 0.5], true),
        cover,
    ]);
    let frame = show(&state, &scene, None);
    let stage = frame.stage.as_ref().unwrap();
    let ops = stage.ops(&frame.show);
    let picture = flat(stage, &frame.show);
    let half = picture.width() / 2;
    assert!(
        picture
            .enumerate_pixels()
            .all(|(x, _, pixel)| x >= half || pixel.0 == [0, 0, 255, 255])
    );
    // The TV draws it again last, so a token never slides over it.
    assert_eq!(
        ops.last(),
        Some(&Op::Restore([0, 0, half as i32, picture.height() as i32]))
    );
    same(
        &Tv::open(&stage.bundle(&ops, "tag").unwrap()).draw(),
        &picture,
    );
}
