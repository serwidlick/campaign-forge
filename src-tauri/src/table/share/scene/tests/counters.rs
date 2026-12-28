use super::*;

fn local(kind: &str) -> SceneItem {
    let mut layer = item(kind, "");
    layer.source_id = None;
    layer
}

#[test]
fn counters_bind_public_output_and_an_edit_reuses_only_external_dependencies() {
    let (_dir, state) = campaign();
    for (kind, key, payload, expected) in [
        (
            "progress",
            "progress",
            json!({"value":3,"total":8}),
            "Progress\n3 / 8",
        ),
        (
            "dice",
            "dice",
            json!({"sides":20,"values":[11,17]}),
            "2d20\n28",
        ),
    ] {
        let mut original = layout(vec![local(kind)]);
        original.items[0].frame_locked = true;
        let old = render(&state, &original).unwrap();
        let mut edited = serde_json::to_value(&original).unwrap();
        edited["items"][0][key] = payload;
        let edited: Scene = serde_json::from_value(edited).unwrap();
        let next = render(&state, &edited).unwrap();
        assert_ne!(old.png(), next.png());
        assert_ne!(old.fingerprint, next.fingerprint);
        assert_eq!(
            check_scene(&state, &edited).unwrap()["layouts"][0]["displayText"],
            expected
        );
        check_render(
            &state,
            &edited,
            &next.fingerprint,
            Some((&original, &old.fingerprint)),
        )
        .unwrap();
    }
    let mut bad = local("progress");
    bad.text = Some("https://example.invalid".into());
    assert!(render(&state, &layout(vec![bad])).is_err());
}

#[test]
fn date_uses_the_selected_event_independently_of_player_access() {
    let (_dir, state) = campaign();
    let mut scene = layout(vec![local("date")]);
    assert!(render(&state, &scene).is_err());
    let calendar = |era: &str| {
        let meta = json!({"calendar":{
            "months":[{"name":"North","days":15},{"name":"South","days":10}],
            "eras":[{"startYear":-1,"name":"Before"},{"startYear":4,"name":"Crown","abbreviation":era}],
            "today":{"year":5,"month":2,"day":9}
        }});
        state
            .update_campaign(None, None, Some(serde_json::from_value(meta).unwrap()))
            .unwrap();
    };
    calendar("CR");
    let old = render(&state, &scene).unwrap();
    assert_eq!(
        check_scene(&state, &scene).unwrap()["layouts"][0]["displayText"],
        "9 South 2 CR"
    );
    calendar("DR");
    assert_ne!(old.fingerprint, fingerprint(&state, &scene).unwrap());
    let event = page(
        &state,
        "event",
        json!({"shared":true,"when":{"year":6,"month":1,"day":2},"notes":"Hidden plan"}),
    );
    scene.items[0].source_id = Some(event.meta.id.clone());
    let report = check_scene(&state, &scene).unwrap();
    assert_eq!(report["layouts"][0]["displayText"], "Inn\nIn 3 days");
    assert!(!report.to_string().contains("Hidden plan"));
    let before = render(&state, &scene).unwrap();
    let mut extra = event.meta.extra;
    extra.insert("audience".into(), json!(["alice"]));
    state
        .save_element(SaveElementInput {
            id: event.meta.id,
            name: event.meta.name,
            tags: event.meta.tags,
            body: event.body,
            extra: Some(extra),
            base_version: Some(event.version),
        })
        .unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap(), before.fingerprint);
    assert!(render(&state, &scene).unwrap().png() == before.png());
    scene.items[0].source_id = Some("deleted".into());
    assert!(render(&state, &scene).is_err());
}

#[test]
fn compact_turn_order_wraps_only_visible_rows_without_changing_the_cue_index() {
    let (_dir, state) = campaign();
    for (turn, alone, expected) in [
        (3, false, json!(["Reed", "Fern"])),
        (1, false, json!([])),
        (3, true, json!(["Reed"])),
    ] {
        let encounter = page(
            &state,
            "encounter",
            json!({"shared":true,"status":"running","turn":turn,"combatants":[
                {"name":"Bo","showOnScreen":true,"down":true},
                {"name":"Secret","showOnScreen":false},
                {"name":"Fern","showOnScreen":true,"down":alone},
                {"name":"Reed","showOnScreen":true}
            ]}),
        );
        let mut board = item("initiative", &encounter.meta.id);
        board.compact = true;
        let projection = layer(&state, &board).unwrap();
        assert_eq!(projection["board"]["names"], expected);
        let rendered = render(&state, &layout(vec![board])).unwrap();
        assert_eq!(rendered.active_turn, if turn == 3 { Some(2) } else { None });
    }
}

#[test]
fn automatic_alignment_survives_border_and_text_changes() {
    let (_dir, state) = campaign();
    let mut layer = local("text");
    layer.style = Some(
        serde_json::from_value(json!({"align":"auto","border":"gold","placement":"top"})).unwrap(),
    );
    for (message, expected) in [("a\nb\nc\nd", "left"), ("a", "center")] {
        layer.text = Some(message.into());
        let scene = layout(vec![layer.clone()]);
        assert_eq!(
            check_scene(&state, &scene).unwrap()["layouts"][0]["align"],
            expected
        );
        let mut explicit = scene.clone();
        explicit.items[0].style.as_mut().unwrap().align = expected.into();
        assert_eq!(
            render(&state, &scene).unwrap().png(),
            render(&state, &explicit).unwrap().png()
        );
    }
}
