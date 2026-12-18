use super::*;

#[test]
fn caption_checks_share_alignment_wrap_and_glyph_rules_and_skip_hidden_content() {
    let (_dir, state) = campaign();
    let mut caption = item("text", "");
    caption.text = Some("One\nTwo\nThree".into());
    let mut hidden = item("handout", "private");
    hidden.hidden = true;
    let mut scene = layout(vec![caption, hidden]);
    let result = check_scene(&state, &scene).unwrap();
    assert_eq!(result["issues"], json!([]));
    assert_eq!(
        result["layouts"],
        json!([{"itemId":scene.items[0].id,"align":"center"}])
    );
    scene.items[0].text = Some("One\nTwo\nThree\nFour".into());
    let result = check_scene(&state, &scene).unwrap();
    assert_eq!(result["layouts"][0]["align"], "left");
    scene.items[0].style = Some(
        serde_json::from_value(json!({
            "align":"right","border":"white","placement":"middle"
        }))
        .unwrap(),
    );
    assert_eq!(
        check_scene(&state, &scene).unwrap()["layouts"][0]["align"],
        "right"
    );
    for text in [
        "",
        "  \t\n",
        "1/",
        "https://example.invalid",
        "\u{1FABC}",
        &"W".repeat(256),
    ] {
        scene.items[0].text = Some(text.into());
        let result = check_scene(&state, &scene).unwrap();
        assert_eq!(result["issues"][0]["code"], "text");
        assert_eq!(result["issues"][0]["itemId"], scene.items[0].id);
        assert!(matches!(
            render_at(&state, &scene, false, TurnOrder::RequireNames),
            Err(RenderError::Rejected(_))
        ));
    }
    scene.items[0].text = Some("1/2".into());
    assert_eq!(check_scene(&state, &scene).unwrap()["issues"], json!([]));
    scene.items[0].rect = [0., 0., 0.01, 1.];
    assert_eq!(
        check_scene(&state, &scene).unwrap()["issues"][0]["code"],
        "text"
    );
    scene.canvas = [0, 1];
    assert!(check_scene(&state, &scene).is_err());
}

#[test]
fn handout_alignment_counts_the_heading_and_a_border_preserves_the_interior() {
    let (_dir, state) = campaign();
    // Title, blank line and one public line fit the centred three-line
    // style. The second public line moves both the title and body left.
    for (body, expected) in [("Dawn", "center"), ("Dawn\nDusk", "left")] {
        let page = page(&state, "note", json!({"shared":true}));
        let page = state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                extra: Some(page.meta.extra),
                base_version: Some(page.version),
                body: format!("Private notes\n\n## Players know\n{body}\n\n## GM\nSecret"),
            })
            .unwrap();
        let mut scene = layout(vec![item("handout", &page.meta.id)]);
        let check = check_scene(&state, &scene).unwrap();
        assert_eq!(check["issues"], json!([]));
        assert_eq!(check["layouts"][0]["align"], expected);
        assert_eq!(check["layouts"][0]["wholeBody"], false);

        let mut automatic = raster::canvas(scene.canvas).unwrap();
        resolve(&state, &scene, Some(&mut automatic)).unwrap();
        scene.items[0].style = Some(
            serde_json::from_value(json!({
                "align":check["layouts"][0]["align"],"border":"gold","placement":"middle"
            }))
            .unwrap(),
        );
        let mut bordered = raster::canvas(scene.canvas).unwrap();
        resolve(&state, &scene, Some(&mut bordered)).unwrap();
        assert_ne!(automatic.pixel(0, 0), bordered.pixel(0, 0));
        let width = automatic.width() as usize;
        let height = automatic.height() as usize;
        for y in 5..height - 5 {
            let interior = y * width + 5..(y + 1) * width - 5;
            assert!(
                automatic.pixels()[interior.clone()] == bordered.pixels()[interior],
                "adding a border moved a {expected} handout at row {y}"
            );
        }
    }
}

#[test]
fn battle_checks_use_the_full_raster_during_motion_preview_and_renewal() {
    let (dir, state) = campaign();
    let path = "assets/maps/arena.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,"width":100,"height":50,"grid":{"size":8}
        }),
    );
    let encounter = page(
        &state,
        "encounter",
        json!({
            "shared":true, "battle":{"map":map.meta.id},
            "combatants":[{"pos":[1,1],"name":"Guide","showOnScreen":true}]
        }),
    );
    let mut scene = layout(vec![item("battle", &encounter.meta.id)]);
    assert_eq!(
        layer(&state, &scene.items[0]).unwrap()["cellSize"],
        json!(8.0)
    );
    // At the exact edge a 25 px tile has 2 px cells. A half-resolution
    // sample must neither reject it nor decide final-frame eligibility.
    for width in [24, 25, 26] {
        scene.items[0].rect = [0., 0., f64::from(width) / 1920., 1.];
        let check = check_scene(&state, &scene).unwrap();
        let cell = check["layouts"][0]["cellPx"].as_f64().unwrap();
        assert!((cell - f64::from(width) * 0.08).abs() < 0.0001);
        let valid = width >= 25;
        assert_eq!(check["issues"] == json!([]), valid);
        if !valid {
            assert_eq!(check["issues"][0]["code"], "grid");
        }
        assert_eq!(fingerprint(&state, &scene).is_ok(), valid);
        for moving in [false, true] {
            assert_eq!(
                render_at(&state, &scene, moving, TurnOrder::RequireNames).is_ok(),
                valid
            );
        }
    }
    scene.items[0].rect = [0., 0., 0.34, 1.];
    let size = raster::frame_size(scene.canvas, &scene.items[0]);
    assert_eq!(size, [653, 1080]);
    let cell = raster::fit_scale(&scene.items[0], [3200., 1800.], size) * 8.;
    assert!((cell - 1.6325).abs() < 0.0001);
    scene.items[0].view = Some(View {
        center: [0.5, 0.5],
        zoom: 2.,
    });
    assert!(
        battle::check_size((raster::fit_scale(&scene.items[0], [3200., 1800.], size) * 8.) as f32)
            .is_ok()
    );
}

#[test]
fn turn_board_warns_about_an_omitted_active_name_then_restores_it_after_a_save() {
    let (_dir, state) = campaign();
    let restricted = page(&state, "character", json!({}));
    let mut names: Vec<_> = (0..25)
        .map(|i| {
            json!({
                "id":format!("row-{i}"), "name":format!("Guard {i}"),"showOnScreen":true
            })
        })
        .collect();
    names[24]["showOnScreen"] = json!(false);
    names.insert(
        0,
        json!({"id":"hidden","name":"Private","showOnScreen":true,"hidden":true,"element":restricted.meta.id}),
    );
    let mut encounter = page(
        &state,
        "encounter",
        json!({
            "shared":true,"status":"running","turn":25,"combatants":names
        }),
    );
    let scene = layout(vec![item("initiative", &encounter.meta.id)]);
    assert_eq!(check_scene(&state, &scene).unwrap()["issues"], json!([]));
    let change = |mut encounter: Element, i: usize, visible: bool| {
        encounter.meta.extra.get_mut("combatants").unwrap()[i]["showOnScreen"] = json!(visible);
        state
            .save_element(SaveElementInput {
                id: encounter.meta.id,
                name: encounter.meta.name,
                tags: encounter.meta.tags,
                body: encounter.body,
                extra: Some(encounter.meta.extra),
                base_version: Some(encounter.version),
            })
            .unwrap()
    };
    encounter = change(encounter, 25, true);
    let result = check_scene(&state, &scene).unwrap();
    assert_eq!(result["issues"][0]["code"], "roster");
    assert!(
        result["issues"][0]["message"]
            .as_str()
            .unwrap()
            .contains("24")
    );
    assert!(render(&state, &scene).is_err());
    let redraw = || render_at(&state, &scene, false, TurnOrder::OnScreen).unwrap();
    assert_eq!(redraw().active_turn, None);
    change(encounter, 1, false);
    assert_eq!(check_scene(&state, &scene).unwrap()["issues"], json!([]));
    assert_eq!(redraw().active_turn, Some(23));
}
