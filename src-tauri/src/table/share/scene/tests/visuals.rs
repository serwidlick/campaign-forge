use super::super::visual::*;
use super::*;
use scenes::VisualCue;

fn effect(kind: &str, settings: Value) -> VisualCue {
    let mut value = json!({"id":Uuid::new_v4().to_string(), "kind":kind,
        "name":"Private plan", "durationMs":4000, "color":"#686baa"});
    value
        .as_object_mut()
        .unwrap()
        .extend(settings.as_object().unwrap().clone());
    serde_json::from_value(value).unwrap()
}

#[test]
fn portrait_cards_bind_the_reviewed_public_pixels_and_omit_all_source_metadata() {
    let (dir, state) = campaign();
    let path = "assets/maps/portrait.png";
    let file = dir.path().join(path);
    RgbaImage::from_pixel(720, 1440, Rgba([250, 0, 90, 0]))
        .save(&file)
        .unwrap();
    let person = page(&state, "character", json!({"shared":true,"portrait":path}));
    let cue = effect(
        "portrait",
        json!({"sourceId":person.meta.id,"placement":"middle"}),
    );
    let mut scene = layout(vec![item("text", "")]);
    scene.visual_cues = vec![cue.clone()];
    let approved = visual_approvals(&state, &scene);
    let proof = &approved[&cue.id];
    assert_eq!(&visual_approval(&state, &scene, &cue).unwrap(), proof);
    assert!(simple_visual(&cue).is_none());
    assert!(project_visual_verified(&state, &scene, &cue, None).is_err());
    let render = || project_visual_verified(&state, &scene, &cue, Some(proof));
    let mut projected = render().unwrap();
    assert_eq!(project_visual(&state, &scene, &cue).unwrap(), projected);
    let data = projected.as_object_mut().unwrap().remove("data").unwrap();
    assert_eq!(
        projected,
        json!({"kind":"portrait","durationMs":4000,
        "color":"#686baa","placement":"middle"})
    );
    let png = BASE64_STANDARD.decode(data.as_str().unwrap()).unwrap();
    let image = scenes::decode(&png).unwrap().to_rgb8();
    assert_eq!(image.dimensions(), (256, 512));
    assert!(image.pixels().all(|p| p.0 == [16, 18, 24]));

    // A replaced file is still public but the earlier Show did not approve it.
    fs::write(&file, bytes()).unwrap();
    assert!(render().is_err());
    let replacement = visual_approval(&state, &scene, &cue).unwrap();
    assert_ne!(&replacement, proof);
    let doc = dir.path().join(&person.meta.path);
    let text = fs::read_to_string(&doc).unwrap();
    fs::write(&doc, text.replace("shared: true", "shared: false")).unwrap();
    assert_eq!(visual_approval(&state, &scene, &cue).unwrap(), replacement);
    assert!(project_visual(&state, &scene, &cue).is_ok());
    assert!(render().is_err());
    assert!(check_player_asset(&state, None, &bytes()).is_err());
    fs::write(&doc, text).unwrap();
    let alias = "assets/maps/private.png";
    fs::write(dir.path().join(alias), bytes()).unwrap();
    page(&state, "map", json!({"image":alias,"shared":false}));
    assert!(visual_approvals(&state, &scene).is_empty());
    assert!(project_visual(&state, &scene, &cue).is_err());
}

#[test]
fn highlights_use_only_unambiguous_visible_features_and_follow_the_layer_camera() {
    let (dir, state) = campaign();
    let path = "assets/maps/isle.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let page = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,"width":100,"height":50,
            "pins":[
                {"id":"west","x":25,"y":25,"shared":true,"label":"Lighthouse"},
                {"id":"hidden","x":27,"y":25,"shared":false},
                {"id":"repeat","x":29,"y":25,"shared":true},
                {"id":"restricted","x":30,"y":25,"shared":true,"audience":["mira"]},
                {"id":"broken","x":32,"y":25,"shared":true,"element":"missing"},
                {"id":"east","x":80,"y":25,"shared":true},
                {"id":"outside","x":125,"y":25,"shared":true},
                {"x":30,"y":25,"shared":true}
            ],
            "routes":[
                {"id":"repeat","shared":false},
                {"id":"road","name":"Road","shared":true,"points":[{"x":10,"y":25},{"x":40,"y":25}]}
            ],
            "territories":[
                {"id":"port","name":"Port","shared":true,"points":[{"x":20,"y":20},{"x":30,"y":20},
                    {"x":30,"y":30},{"x":20,"y":30}]}
            ]
        }),
    );
    let mut map = item("map", &page.meta.id);
    map.annotations = MapAnnotations::all(true);
    let mut scene = layout(vec![map.clone()]);
    let features = |s: &Scene| visual_features(&state, s, &map.id).unwrap();
    let cue = |feature: &str| {
        effect(
            "highlight",
            json!({
                "layerId":map.id, "sourceId":page.meta.id,"featureId":feature,"radius":0.1
            }),
        )
    };
    let project = |s: &Scene, id: &str| project_visual(&state, s, &cue(id));
    assert_eq!(features(&scene).as_array().unwrap().len(), 4);
    for id in [
        "repeat",
        "outside",
        "hidden",
        "broken",
        "restricted",
        "missing",
    ] {
        assert!(project(&scene, id).is_err(), "{id}");
    }
    // A published fog mask replaces raw sharing of the original image.
    let mut extra = page.meta.extra.clone();
    extra.insert("shared".into(), json!(false));
    let fog = json!({"version":1,"published":true,"imageDigest":format!("{:x}",Sha256::digest(bytes())),
        "revealed":[{"outer":[[0,0],[50,0],[50,50],[0,50]]}]});
    extra.insert("fog".into(), fog);
    state
        .save_fog(&page, extra, state.version(), None, false)
        .unwrap();
    assert!(project(&scene, "east").is_err());
    assert_eq!(
        features(&scene),
        json!([
            {"id":"west","label":"Lighthouse","kind":"pin"},
            {"id":"road","label":"Road","kind":"route"},
            {"id":"port","label":"Port","kind":"territory"}
        ])
    );
    for id in ["west", "road", "port"] {
        assert_eq!(
            project(&scene, id).unwrap(),
            json!({"kind":"focus","durationMs":4000,
            "color":"#686baa","center":[0.25,0.5],"radius":0.1})
        );
    }
    // Countdown faces always sit above the map, even if added before it.
    let mut clock = item("countdown", "");
    clock.source_id = None;
    clock.rect = [0.15, 0.4, 0.25, 0.25];
    scene.items.insert(0, clock);
    assert!(project(&scene, "west").is_err());
    scene.items[0].hidden = true;
    assert!(project(&scene, "west").is_ok());
    scene.items.remove(0);
    // Frame placement, free camera movement and zoom all affect the anchor.
    scene.items[0].rect = [0.5, 0., 0.5, 0.5];
    scene.items[0].view = Some(View {
        center: [0.25, 0.5],
        zoom: 2.,
    });
    assert_eq!(
        project(&scene, "west").unwrap()["center"],
        json!([0.75, 0.25])
    );
    let west = cue("west");
    scene.visual_cues = vec![west.clone()];
    let visible = render_live(&state, &scene).unwrap();
    assert_eq!(
        *visible.geometry.highlights[&west.id],
        project(&scene, "west").unwrap()
    );
    scene.items[0].view.as_mut().unwrap().center = [0.9, 0.5];
    assert!(project(&scene, "west").is_err());
    assert!(
        render_live(&state, &scene)
            .unwrap()
            .geometry
            .highlights
            .is_empty()
    );
    scene.items[0].view = None;
    scene.items[0].annotations = MapAnnotations {
        pins: false,
        routes: true,
        territories: false,
    };
    assert_eq!(
        features(&scene),
        json!([{"id":"road","kind":"route","label":"Road"}])
    );
    scene.items.push(item("text", ""));
    assert!(project(&scene, "road").is_err());
    scene.items[1].hidden = true;
    assert!(project(&scene, "road").is_ok());
    scene.items[0].hidden = true;
    assert!(project(&scene, "road").is_err());
    scene.items[0].hidden = false;
    scene.items[0].source_id = Some(Uuid::new_v4().to_string());
    assert!(project(&scene, "road").is_err());
}
