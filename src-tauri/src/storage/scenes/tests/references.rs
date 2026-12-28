use super::*;

const NOTED: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

fn pages(state: &AppState) -> Value {
    command(state, json!({"action":"pageReferences"})).unwrap()
}

#[test]
fn saved_scenes_name_the_pages_they_use_and_nothing_else() {
    let (_dir, state, root) = setup();
    assert_eq!(pages(&state), json!({"pages":[], "unreadable":0}));

    let id = || Uuid::new_v4().to_string();
    let layer = |kind: &str, source: &str| {
        json!({"id":id(), "kind":kind, "sourceId":source, "rect":[0,0,1,1],
            "fit":"contain", "annotations":MapAnnotations::default(), "hidden":true})
    };
    let (map, handout, portrait, picture) = (id(), id(), id(), id());
    let mut scene = draft();
    scene["items"] = json!([
        layer("map", &map.to_uppercase()),
        layer("handout", &handout),
        layer("image", &picture),
        layer("text", ""),
    ]);
    scene["visualCues"] = json!([{
        "id":id(), "name":"Enter", "kind":"portrait", "color":"#123456",
        "durationMs":4000, "placement":"left", "sourceId":portrait
    }]);
    scene["notes"] = json!(format!("Ask [her](cf://element/{NOTED})."));
    let saved = save_scene(&state, &scene).unwrap();
    let mut expected = vec![map, handout, portrait, NOTED.to_owned()];
    expected.sort_unstable();
    let before = state.version();
    assert_eq!(pages(&state), json!({"pages":expected, "unreadable":0}));
    assert_eq!(state.version(), before, "reading changes nothing");

    // A damaged scene is counted, and the others are still read.
    fs::write(root.join(SCENES).join("broken.md"), "---\nid: [\n---\n").unwrap();
    assert_eq!(pages(&state), json!({"pages":expected, "unreadable":1}));

    // A deleted scene uses nothing until it is restored.
    command(
        &state,
        json!({"action":"delete", "id":saved["id"], "revision":saved["revision"]}),
    )
    .unwrap();
    assert_eq!(pages(&state)["pages"], json!([]));
}
