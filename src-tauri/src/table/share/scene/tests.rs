mod checks;
mod counters;
mod stage;
mod visuals;
use std::fs;

use image::{ImageEncoder, Rgba, RgbaImage, codecs::png::PngEncoder};
use serde_json::{Value, json};
use uuid::Uuid;

use super::*;
use crate::storage::{Element, SaveElementInput, scenes::View};

fn campaign() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    state
        .create_campaign(dir.path().to_str().unwrap().into(), "Table".into(), None)
        .unwrap();
    fs::create_dir_all(dir.path().join("assets/maps")).unwrap();
    (dir, state)
}

fn page(state: &AppState, kind: &str, extra: Value) -> Element {
    state
        .create_element(kind, "Inn", Some(serde_json::from_value(extra).unwrap()))
        .unwrap()
}

#[test]
fn scene_revision_matches_the_saved_body_without_ignoring_markdown_changes() {
    let (_dir, state) = campaign();
    let mut page = page(&state, "encounter", json!({"shared":true}));
    for body in [
        "GM notes",
        "\n\nGM notes\n",
        "\r\n\n\r## Players know\nGM only",
        "Two spaces  \r\nnext line\n\n",
    ] {
        let saved = state
            .save_element(SaveElementInput {
                id: page.meta.id,
                name: page.meta.name,
                tags: page.meta.tags,
                body: body.into(),
                extra: None,
                base_version: Some(page.version),
            })
            .unwrap();
        page = state.read_element(&saved.meta.id).unwrap();
        assert_eq!(
            scene_revision(&saved).unwrap(),
            scene_revision(&page).unwrap()
        );
    }
    assert_eq!(page.body, "\nTwo spaces  \r\nnext line\n\n");
    let before = scene_revision(&page).unwrap();
    page.body.pop();
    assert_ne!(scene_revision(&page).unwrap(), before);
    page.body = "\r## Players know\nGM only".into();
    let private = scene_revision(&page).unwrap();
    page.body.remove(0);
    assert_ne!(scene_revision(&page).unwrap(), private);
}

fn item(kind: &str, id: &str) -> SceneItem {
    SceneItem {
        id: Uuid::new_v4().to_string(),
        kind: kind.into(),
        source_id: Some(id.into()),
        text: None,
        rect: [0., 0., 1., 1.],
        fit: "contain".into(),
        view: None,
        transparent: false,
        hidden: false,
        locked: false,
        frame_locked: false,
        compact: false,
        progress: None,
        dice: None,
        duration_seconds: None,
        countdown_number: None,
        style: None,
        annotations: MapAnnotations::all(false),
    }
}

fn layout(items: Vec<SceneItem>) -> Scene {
    Scene {
        id: String::new(),
        name: "Secret scene".into(),
        still: false,
        tracks: vec![],
        visual_cues: vec![],
        visual_cue_groups: vec![],
        audio_groups: vec![],
        master: None,
        crossfade_ms: None,
        version: scenes::LATEST_SCENE_VERSION,
        order: 1.,
        canvas: [16, 9],
        items,
        notes: "GM notes only".into(),
        revision: None,
    }
}

fn bytes() -> Vec<u8> {
    let mut bytes = Vec::new();
    let source = RgbaImage::from_fn(100, 50, |x, _| {
        Rgba(if x < 50 {
            [255, 0, 0, 255]
        } else {
            [0, 0, 255, 255]
        })
    });
    PngEncoder::new(&mut bytes)
        .write_image(source.as_raw(), 100, 50, image::ExtendedColorType::Rgba8)
        .unwrap();
    bytes
}

#[test]
#[cfg(desktop)]
fn first_frames_and_thumbnails_show_only_visible_video_layers_in_order() {
    let (_dir, state) = campaign();
    let red = scenes::clips::test_video_clip(&state, [255, 0, 0]);
    let blue = scenes::clips::test_video_clip(&state, [0, 0, 255]);
    let video = |id: &str, cut: &str, x: f64, hidden| {
        serde_json::from_value::<scenes::Track>(json!({
            "id": Uuid::new_v4().to_string(), "clipId": id, "cutId": cut,
            "name":"Film", "kind":"video", "lowerDuringCues":false, "level":1, "pan":0, "muted":false, "manual":false,
            "loop":false, "fadeInMs":0, "fadeOutMs":0, "delayMs":0,
            "video":{"rect":[x,0,0.75,1],"fit":"cover","hidden":hidden,"locked":false,
                "rate":1,"posterMs":0,"end":"hold","audio":false}
        }))
        .unwrap()
    };
    let mut scene = layout(vec![]);
    scene.tracks = vec![
        video(
            &Uuid::new_v4().to_string(),
            &Uuid::new_v4().to_string(),
            0.,
            true,
        ),
        video(&red.0, &red.1, 0., false),
        video(&blue.0, &blue.1, 0.25, false),
    ];
    let assert_colors = |bytes: &[u8], top: usize| {
        let image = image::load_from_memory(bytes).unwrap().to_rgb8();
        let y = image.height() / 2;
        assert!(image.get_pixel(image.width() / 8, y)[0] > 240);
        assert!(image.get_pixel(image.width() / 2, y)[top] > 240);
        assert!(image.get_pixel(image.width() * 7 / 8, y)[2] > 240);
    };
    let small = thumbnail(&state, scene.clone(), false).unwrap();
    assert_colors(&small, 2);
    // Now playing asks for the same public frame at half size, not an eighth.
    let large = thumbnail(&state, scene.clone(), true).unwrap();
    assert_colors(&large, 2);
    let width = |bytes: &[u8]| image::load_from_memory(bytes).unwrap().width();
    assert_eq!(width(&large), width(&small) * 4);
    let live = render(&state, &scene).unwrap();
    let stage = live.stage.as_ref().unwrap();
    assert_colors(&stage.thumbnail(&stage.ops(&live.show)), 2);
    let overlay = image::load_from_memory(&live.png()).unwrap().to_rgba8();
    assert!(overlay.pixels().all(|p| p[3] == 0));
    scene.still = true;
    assert_colors(&render(&state, &scene).unwrap().png(), 2);
    scene.tracks.swap(1, 2);
    let reversed = render(&state, &scene).unwrap();
    assert_colors(&reversed.png(), 0);
    let mut framed = json!(scene.tracks[2]);
    framed["video"]["border"] = json!("gold");
    framed["video"]["crop"] = json!({"x": 1., "y": 0., "zoom": 1.5});
    let mut styled = scene.clone();
    styled.tracks[2] = serde_json::from_value(framed).unwrap();
    let proof = render(&state, &styled).unwrap();
    assert_ne!(proof.fingerprint, reversed.fingerprint);
    let pixels = image::load_from_memory(&proof.png()).unwrap().to_rgb8();
    assert_eq!(pixels.get_pixel(1, 1).0, [232, 183, 93]);
    assert!(pixels.get_pixel(9, 9)[0] > 240);
    let campaign = state.current_campaign().unwrap().id;
    scenes::clips::approve(&state, &campaign, &red.0, &red.1, &red.2, false).unwrap();
    assert!(check_render(&state, &scene, &reversed.fingerprint, None).is_err());
    assert!(thumbnail(&state, scene.clone(), false).is_err());
    assert!(thumbnail(&state, scene, true).is_err());
}

#[test]
fn private_media_and_ambiguous_or_changed_pages_withdraw_a_frame_without_watcher_events() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    let source = dir.path().join(path);
    fs::write(&source, bytes()).unwrap();
    let map = page(&state, "map", json!({"image":path, "shared":true}));
    let scene = layout(vec![item("map", &map.meta.id)]);
    let original = fingerprint(&state, &scene).unwrap();
    let projected = layer(&state, &scene.items[0]).unwrap();
    assert_eq!(projected["mime"], "image/png");
    assert_eq!(projected["data"], BASE64_STANDARD.encode(bytes()));
    assert_eq!(
        (projected["width"].as_u64(), projected["height"].as_u64()),
        (Some(100), Some(50))
    );
    fs::write(&source, b"changed").unwrap();
    // A warmed image decoder must never make stale content eligible.
    assert!(layer(&state, &scene.items[0]).is_err());
    assert_ne!(fingerprint(&state, &scene).unwrap(), original);
    assert!(render(&state, &scene).is_err());
    fs::write(&source, bytes()).unwrap();
    let doc = dir.path().join(&map.meta.path);
    let text = fs::read_to_string(&doc).unwrap();
    for extra in ["audience: [mira]", "audience: [null]", "audience: []"] {
        fs::write(
            &doc,
            text.replace("shared: true", &format!("shared: false\n{extra}")),
        )
        .unwrap();
        assert_eq!(fingerprint(&state, &scene).unwrap(), original);
        assert_eq!(layer(&state, &scene.items[0]).unwrap(), projected);
        assert!(check_player_asset(&state, None, &bytes()).is_err());
    }
    fs::write(
        &doc,
        text.replace("shared: true", "shared: true\nfog: null"),
    )
    .unwrap();
    assert!(fingerprint(&state, &scene).is_err());
    assert!(layer(&state, &scene.items[0]).is_err());
    fs::write(&doc, &text).unwrap();
    let conflict = doc.with_file_name("other.md");
    fs::write(
        &conflict,
        text.replace(&map.meta.id, &map.meta.id.to_ascii_uppercase()),
    )
    .unwrap();
    assert_eq!(
        fingerprint(&state, &scene).unwrap_err(),
        format!("Item 1. {DUPLICATE}")
    );
    assert!(layer(&state, &scene.items[0]).is_err());
}

#[test]
fn a_live_swap_checks_the_source_it_removes_and_the_source_it_adds() {
    let (dir, state) = campaign();
    let map = |path: &str| {
        fs::write(dir.path().join(path), bytes()).unwrap();
        let source = page(&state, "map", json!({"image":path,"shared":true}));
        layout(vec![item("map", &source.meta.id)])
    };
    let old = map("assets/maps/town.png");
    let next = map("assets/maps/inn.png");
    let approved = fingerprint(&state, &old).unwrap();
    let rendered = fingerprint(&state, &next).unwrap();
    let swap = || check_render(&state, &next, &rendered, Some((&old, &approved)));
    swap().unwrap();

    let replace = |file: &str| {
        image::RgbImage::new(20, 30)
            .save(dir.path().join(file))
            .unwrap()
    };
    replace("assets/maps/town.png");
    assert!(swap().unwrap_err().contains("Preview"));
    fs::write(dir.path().join("assets/maps/town.png"), bytes()).unwrap();
    swap().unwrap();
    replace("assets/maps/inn.png");
    assert!(swap().unwrap_err().contains("Preview"));
}

#[test]
fn only_removing_or_hiding_the_last_live_layer_replaces_the_picture_with_matte() {
    let (_dir, state) = campaign();
    let mut hidden = item("map", "secret");
    hidden.hidden = true;
    let mut caption = item("text", "");
    caption.text = Some("  \n ".into());
    let blank = layout(vec![caption.clone()]);
    assert!(render(&state, &blank).is_err());
    assert!(matches!(
        render_at(&state, &blank, false, TurnOrder::RequireNames),
        Err(RenderError::Rejected(_))
    ));
    assert!(fingerprint(&state, &blank).is_err());
    caption.hidden = true;
    for items in [vec![], vec![hidden], vec![caption]] {
        let mut scene = layout(items);
        scene.canvas = [1, 8];
        assert!(render(&state, &scene).is_err());
        let frame = render_live(&state, &scene).unwrap();
        assert_eq!(frame.fingerprint, fingerprint(&state, &scene).unwrap());
        let rgb = scenes::decode(&frame.png()).unwrap().into_rgb8();
        assert!(rgb.pixels().all(|p| p.0 == [16, 18, 24]));
    }
}

#[test]
fn unrelated_frontmatter_does_not_withdraw_a_picture_or_block_player_downloads() {
    let (dir, state) = campaign();
    let source = "assets/maps/inn.png";
    let data = bytes();
    fs::write(dir.path().join(source), &data).unwrap();
    let map = page(&state, "map", json!({"image":source, "shared":true}));
    let scene = layout(vec![item("map", &map.meta.id)]);
    let original = fingerprint(&state, &scene).unwrap();

    page(
        &state,
        "note",
        json!({
            "file": "notes.txt",
            "image": "https://example.org/assets/cover.png",
            "portrait": "illustration"
        }),
    );
    assert_eq!(fingerprint(&state, &scene).unwrap(), original);
    assert!(check_player_asset(&state, None, &data).is_ok());
    assert!(check_player_asset(&state, None, b"%PDF-1.7").is_ok());

    // An ambiguous spelling of a real asset must still fail closed.
    page(&state, "note", json!({"file": r"assets\maps\inn.png"}));
    assert!(fingerprint(&state, &scene).is_err());
    assert!(check_player_asset(&state, None, &data).is_err());
}

#[test]
fn a_reused_portrait_stays_on_the_tv_while_player_downloads_check_every_page() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    let data = bytes();
    fs::write(dir.path().join(path), &data).unwrap();
    let portrait = page(&state, "character", json!({"shared":true, "portrait":path}));
    let scene = layout(vec![item("portrait", &portrait.meta.id)]);
    let original = fingerprint(&state, &scene).unwrap();
    assert!(layer(&state, &scene.items[0]).is_ok());
    let mut other = page(
        &state,
        "character",
        json!({"shared":true, "portrait":path, "audience":["mira"]}),
    );
    let mira = Viewer {
        name: "Mira",
        player_id: Some("mira"),
    };
    assert!(check_player_asset(&state, Some(&mira), &data).is_ok());
    assert_eq!(
        check_player_asset(&state, None, &data).unwrap_err(),
        CONFLICT
    );
    assert_eq!(fingerprint(&state, &scene).unwrap(), original);
    assert!(layer(&state, &scene.items[0]).is_ok());
    let restricted = layout(vec![item("portrait", &other.meta.id)]);
    let reviewed = render(&state, &restricted).unwrap();
    let doc = dir.path().join(&portrait.meta.path);
    let text = fs::read_to_string(&doc).unwrap();
    fs::write(&doc, text.replace("shared: true", "shared: false")).unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap(), original);
    check_render(&state, &restricted, &reviewed.fingerprint, None).unwrap();
    assert_eq!(
        check_player_asset(&state, Some(&mira), &data).unwrap_err(),
        CONFLICT
    );
    fs::write(&doc, text).unwrap();

    // Giving both references the same permission restores player downloads.
    other.meta.extra.remove("audience");
    state
        .save_element(SaveElementInput {
            id: other.meta.id,
            name: other.meta.name,
            tags: vec![],
            extra: Some(other.meta.extra),
            body: String::new(),
            base_version: Some(other.version),
        })
        .unwrap();
    assert!(check_player_asset(&state, None, &data).is_ok());
    assert_eq!(fingerprint(&state, &scene).unwrap(), original);
}

#[test]
fn private_maps_can_reuse_the_selected_file_but_cannot_bypass_other_protections() {
    let (dir, state) = campaign();
    let path = "assets/maps/reused.png";
    let data = bytes();
    fs::write(dir.path().join(path), &data).unwrap();
    let map = page(&state, "map", json!({"image":path}));
    let scene = layout(vec![item("map", &map.meta.id)]);
    let before = fingerprint(&state, &scene).unwrap();
    let other = page(&state, "map", json!({"image":path,"shared":false}));
    assert_eq!(render(&state, &scene).unwrap().fingerprint, before);
    assert!(check_player_asset(&state, None, &data).is_err());
    let doc = dir.path().join(other.meta.path);
    let original = fs::read_to_string(&doc).unwrap();
    for replacement in [
        "fog: null",
        "type: location",
        "file: assets/maps/reused.png",
    ] {
        let changed = if replacement.starts_with("type:") {
            original.replace("type: map", replacement)
        } else {
            original.replace("shared: false", replacement)
        };
        fs::write(&doc, changed).unwrap();
        assert_eq!(
            fingerprint(&state, &scene).unwrap_err(),
            format!("Item 1. {CONFLICT}")
        );
    }
    fs::write(&doc, &original).unwrap();
    fs::write(doc.with_file_name("duplicate.md"), original).unwrap();
    assert_eq!(
        fingerprint(&state, &scene).unwrap_err(),
        format!("Item 1. {CONFLICT}")
    );
}

#[test]
fn private_reclassified_and_fog_aliases_cannot_be_shared_as_portraits_or_imports() {
    let (dir, state) = campaign();
    let source = "assets/maps/public.png";
    let copy = "assets/maps/copy.png";
    let data = bytes();
    fs::write(dir.path().join(source), &data).unwrap();
    let portrait = page(
        &state,
        "character",
        json!({"portrait":source, "shared":true}),
    );
    let scene = layout(vec![item("portrait", &portrait.meta.id)]);
    assert!(fingerprint(&state, &scene).is_ok());
    assert!(check_player_asset(&state, None, &data).is_ok());

    let hidden = page(&state, "location", json!({"image":copy, "shared":true}));
    fs::write(dir.path().join(copy), &data).unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap_err(), CONFLICT);
    assert!(check_player_asset(&state, None, &data).is_err());
    let file = dir.path().join(hidden.meta.path);
    let text = fs::read_to_string(&file).unwrap();
    for replacement in [
        "shared: false",
        "shared: true\nfog: {published: true}",
        "shared: true\nfog: null",
        "shared: true\naudience: [null]",
    ] {
        fs::write(
            &file,
            text.replace("type: location", "type: map")
                .replace("shared: true", replacement),
        )
        .unwrap();
        assert_eq!(fingerprint(&state, &scene).unwrap_err(), CONFLICT);
        assert_eq!(
            check_player_asset(&state, None, &data).unwrap_err(),
            CONFLICT
        );
    }

    let picture = scenes::command(
        &state,
        json!({"action":"import","name":"Clue","data":BASE64_STANDARD.encode(&data)}),
    )
    .unwrap();
    let imported = layout(vec![item("image", picture["id"].as_str().unwrap())]);
    assert!(fingerprint(&state, &imported).is_err());
    assert!(layer(&state, &imported.items[0]).is_err());
    scenes::command(&state, json!({"action":"approve","id":picture["id"],"revision":picture["revision"],"approved":true})).unwrap();
    assert_eq!(fingerprint(&state, &imported).unwrap_err(), CONFLICT);
    fs::write(&file, text.replace("type: location", "type: map")).unwrap();
    assert!(fingerprint(&state, &imported).is_ok());
    assert!(layer(&state, &imported.items[0]).is_ok());
    assert!(check_player_asset(&state, None, &data).is_err());
    let original = dir.path().join(format!(
        "assets/screen/{}.png",
        picture["id"].as_str().unwrap()
    ));
    fs::write(original, b"changed").unwrap();
    assert!(fingerprint(&state, &imported).is_err());
    assert!(layer(&state, &imported.items[0]).is_err());
}

fn rendered_tile(
    frame: &SceneItem,
    width: u32,
    height: u32,
    source: image::DynamicImage,
) -> tiny_skia::Pixmap {
    let mut tile = raster::tile(&tiny_skia::Pixmap::new(width, height).unwrap(), frame).unwrap();
    tile.picture(
        frame,
        &raster::premultiply(source).unwrap(),
        Annotations::default(),
    )
    .unwrap();
    tile.image
}

#[test]
fn pan_zoom_and_fill_clip_before_sampling_and_zero_alpha_contributes_no_colour() {
    let mut frame = item("map", "");
    let source = || scenes::decode(&bytes()).unwrap();
    let fit = rendered_tile(&frame, 160, 160, source());
    assert_eq!(fit.pixel(80, 20).unwrap().red(), 16);
    frame.fit = "cover".into();
    let fill = rendered_tile(&frame, 160, 160, source());
    assert_eq!(fill.pixel(16, 20).unwrap().red(), 255);
    frame.fit = "contain".into();
    for (cx, red) in [(0.25, 255), (0.75, 0)] {
        frame.view = Some(View {
            center: [cx, 0.5],
            zoom: 2.0,
        });
        let zoomed = rendered_tile(&frame, 160, 160, source());
        assert!(zoomed.pixels().iter().all(|p| p.red() == red));
        // A portrait crop borrows a contiguous row range of the source.
        frame.view.as_mut().unwrap().center = [0.5, cx];
        let vertical = rendered_tile(&frame, 160, 160, source().rotate90());
        assert!(vertical.pixels().iter().all(|p| p.red() == red));
    }
    let transparent = RgbaImage::from_fn(2, 1, |x, _| {
        Rgba(if x == 0 {
            [255, 0, 0, 0]
        } else {
            [0, 0, 255, 255]
        })
    });
    frame.view = None;
    let preview = rendered_tile(&frame, 80, 40, transparent.into());
    assert!(
        preview
            .pixels()
            .iter()
            .all(|p| p.red() <= 16 && p.alpha() == 255)
    );
}

#[test]
fn transparent_picture_blends_alpha_and_keeps_letterboxing_over_the_correct_region() {
    let mut canvas = rendered_tile(&item("map", ""), 10, 5, scenes::decode(&bytes()).unwrap());
    let mut frame = item("image", "");
    frame.transparent = true;
    frame.rect = [0.5, 0.2, 0.3, 0.6];
    let overlay = RgbaImage::from_fn(3, 1, |x, _| Rgba([0, 255, 0, [0, 128, 255][x as usize]]));
    let source = raster::premultiply(overlay.into()).unwrap();
    let mut tile = raster::tile(&canvas, &frame).unwrap();
    tile.picture(&frame, &source, Annotations::default())
        .unwrap();
    tile.composite(&mut canvas);

    let pixel = |x, y| canvas.pixel(x, y).unwrap();
    assert_eq!(pixel(6, 1).blue(), 255);
    assert_eq!(pixel(5, 2).blue(), 255);
    assert_eq!(pixel(6, 2).green(), 128);
    assert_eq!(pixel(6, 2).blue(), 127);
    assert_eq!(pixel(7, 2).green(), 255);
    assert!(canvas.pixels().iter().all(|p| p.alpha() == 255));
}

#[test]
fn scene_pins_use_only_bundled_glyphs_and_public_map_links() {
    let (dir, state) = campaign();
    let path = "assets/maps/markers.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let target = page(&state, "map", json!({"shared":true}));
    let map = page(
        &state,
        "map",
        json!({"shared":true, "image":path, "pins":[
            {"shared":false,"x":5,"y":25,"icon":"danger"},
            {"shared":true,"x":20,"y":25,"color":"#00ff00","icon":"castle"},
            {"shared":true,"x":40,"y":25,"color":"#00ff00","icon":"castle","element":target.meta.id},
            {"shared":true,"x":60,"y":25,"color":"#00ff00","icon":"<svg>private</svg>","linksMap":true},
            {"shared":true,"x":80,"y":25,"color":"#00ff00"}
        ]}),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    scene.items[0].annotations = MapAnnotations::all(true);
    let editor = layer(&state, &scene.items[0]).unwrap();
    let pins = &editor["annotations"]["pins"];
    assert_eq!(pins.as_array().unwrap().len(), 4);
    assert_eq!(pins[0]["icon"], "castle");
    assert!(pins[0].get("linksMap").is_none());
    assert_eq!(pins[1]["linksMap"], true);
    assert!(pins[2].get("icon").is_none());
    assert!(pins[2].get("linksMap").is_none());
    assert!(!editor.to_string().contains("private"));

    let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
    resolve(&state, &scene, &mut canvas).unwrap();
    let green = |x, y| canvas.pixel(x, y).unwrap().green();
    // Dark strokes inside the coloured disc, with a wider corner on a map link.
    assert!((90..110).any(|y| (70..90).any(|x| green(x, y) < 40)));
    assert!(green(80 + 18, 100 + 16) < 128);
    assert_eq!(green(160 + 18, 100 + 16), 255);
    // Sample the centre, border, halo and bare map away from antialiased edges.
    // Missing and unrecognised ids both draw the original plain dot.
    for x in [240, 320] {
        assert_eq!(green(x, 100), 255);
        assert_eq!(green(x + 12, 100), 15);
        assert_eq!(green(x + 16, 100), 115);
        assert_eq!(green(x + 20, 100), 0);
    }
}

#[test]
fn only_permitted_annotations_are_projected_and_link_revocation_changes_the_proof() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let private = page(&state, "location", json!({}));
    let target = page(&state, "location", json!({"shared":true}));
    let map = page(
        &state,
        "map",
        json!({
            "shared":true, "image":path,
            "pins":[
                {"shared":false, "x":10, "y":25},
                {"shared":true, "x":20, "y":25, "audience":["mira"]},
                {"shared":true, "x":30, "y":25, "element":private.meta.id},
                {"shared":true, "x":40, "y":25, "element":target.meta.id, "color":"#00ff00", "notes":"hidden", "label":"Inn"}
            ],
            "routes":[
                {"shared":true, "points":[{"x":60,"y":10},{"x":80,"y":10}],"color":"#ffff00"},
                {"points":[{"x":60,"y":20},{"x":80,"y":20}]}
            ],
            "territories":[{"shared":true,"points":[{"x":60,"y":30},{"x":80,"y":30},{"x":70,"y":45}],"color":"#ff00ff"}]
        }),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    let off = fingerprint(&state, &scene).unwrap();
    scene.items[0].annotations = MapAnnotations::all(true);
    let editor = layer(&state, &scene.items[0]).unwrap();
    let overlay = &editor["annotations"];
    assert_eq!(
        overlay["pins"],
        json!([{"x":40.0,"y":25.0,"color":"#00ff00","label":"Inn"}])
    );
    assert_eq!(overlay["routes"].as_array().unwrap().len(), 1);
    assert_eq!(overlay["territories"].as_array().unwrap().len(), 1);
    let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
    let (on, _, _) = resolve(&state, &scene, &mut canvas).unwrap();
    assert_ne!(off, on);
    for x in [40, 80, 120] {
        assert_eq!(canvas.pixel(x, 100).unwrap().green(), 0);
    }
    assert_eq!(canvas.pixel(160, 100).unwrap().green(), 255);
    assert_eq!(canvas.pixel(280, 40).unwrap().green(), 204);
    assert_eq!(canvas.pixel(280, 80).unwrap().green(), 0);
    assert!(canvas.pixel(280, 140).unwrap().red() > 0);
    let path = dir.path().join(target.meta.path);
    let text = fs::read_to_string(&path).unwrap();
    fs::write(path, text.replace("shared: true", "shared: false")).unwrap();
    assert_ne!(fingerprint(&state, &scene).unwrap(), on);
    assert_eq!(
        layer(&state, &scene.items[0]).unwrap()["annotations"]["pins"],
        json!([])
    );
    scene.items[0].annotations = MapAnnotations::all(false);
    assert_eq!(fingerprint(&state, &scene).unwrap(), off);
}

#[test]
fn linked_route_and_turn_edits_only_affect_scenes_when_the_public_projection_changes() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    for (kind, mut fields, field, value) in [
        (
            "map",
            json!({"shared":true,"routes":[
                {"shared":false,"points":[{"x":1,"y":2},{"x":3,"y":4}]}
            ]}),
            "/routes/0/shared",
            json!(true),
        ),
        (
            "encounter",
            json!({"shared":true,"status":"running","turn":0,"combatants":[
                {"showOnScreen":true,"screenName":"Scout"},{"showOnScreen":true,"screenName":"Guard"}
            ]}),
            "/turn",
            json!(1),
        ),
    ] {
        let target = page(&state, kind, fields.clone());
        let map = page(
            &state,
            "map",
            json!({
                "shared":true,"image":path,
                "pins":[{"x":20,"y":10,"shared":true,"element":target.meta.id}]
            }),
        );
        let mut pins = layout(vec![item("map", &map.meta.id)]);
        pins.items[0].annotations = MapAnnotations::all(true);
        let encounter = page(
            &state,
            "encounter",
            json!({
                "shared":true,"combatants":[
                    {"showOnScreen":true,"screenName":"Scout","element":target.meta.id},{"showOnScreen":true,"screenName":"Guard"}
                ]
            }),
        );
        let turns = layout(vec![item("initiative", &encounter.meta.id)]);
        let note = page(&state, "note", json!({"shared":true}));
        let note = state
            .save_element(SaveElementInput {
                id: note.meta.id,
                name: note.meta.name,
                tags: note.meta.tags,
                body: format!("Check [the watch](cf://element/{})", target.meta.id),
                extra: None,
                base_version: Some(note.version),
            })
            .unwrap();
        let card = layout(vec![item("handout", &note.meta.id)]);
        let card_proof = fingerprint(&state, &card).unwrap();
        let map_proof = fingerprint(&state, &pins).unwrap();
        let turn_proof = fingerprint(&state, &turns).unwrap();
        let save = |target: Element, name: &str, fields: &Value| {
            state
                .save_element(SaveElementInput {
                    id: target.meta.id,
                    name: name.into(),
                    tags: target.meta.tags,
                    body: target.body,
                    extra: Some(serde_json::from_value(fields.clone()).unwrap()),
                    base_version: Some(target.version),
                })
                .unwrap()
        };

        *fields.pointer_mut(field).unwrap() = value;
        let target = save(target, "Inn", &fields);
        check_render(&state, &card, &card_proof, None).unwrap();
        check_render(&state, &pins, &map_proof, None).unwrap();
        check_render(&state, &turns, &turn_proof, None).unwrap();

        // The pin inherits the linked name, but the combatant has its own alias.
        let target = save(target, "Tavern", &fields);
        let renamed = fingerprint(&state, &pins).unwrap();
        assert_ne!(renamed, map_proof);
        let overlay = || layer(&state, &pins.items[0]).unwrap()["annotations"]["pins"].clone();
        assert_eq!(overlay()[0]["label"], "Tavern");
        check_render(&state, &turns, &turn_proof, None).unwrap();

        fields["shared"] = json!(false);
        save(target, "Tavern", &fields);
        assert!(check_render(&state, &card, &card_proof, None).is_err());
        assert!(check_render(&state, &pins, &renamed, None).is_err());
        // The approved combatant label belongs to the encounter. It never
        // draws the linked page's title or follows its player audience.
        check_render(&state, &turns, &turn_proof, None).unwrap();
        assert_eq!(overlay(), json!([]));
        assert_eq!(
            layer(&state, &turns.items[0]).unwrap()["board"]["names"],
            json!(["Scout", "Guard"])
        );
    }
}

#[test]
fn repeated_map_layers_share_checked_pixels_only_within_one_resolution() {
    let (dir, state) = campaign();
    let file = dir.path().join("assets/maps/inn.png");
    fs::write(&file, bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({"shared":true,"image":"assets/maps/inn.png",
            "pins":[{"shared":true,"x":30,"y":45,"label":"Inn"}]}),
    );
    let id = map.meta.id.as_str();
    let sources = Sources::read(&state, None, &HashSet::from([id])).unwrap();
    let layer = |annotations, reads: &mut FrameReads| {
        let mut layer = item("map", id);
        layer.annotations = MapAnnotations::all(annotations);
        sources
            .picture(&state, &layer, &mut Sha256::new(), reads)
            .unwrap()
    };
    let mut reads = FrameReads::default();
    let plain = layer(false, &mut reads);
    let annotated = layer(true, &mut reads);
    assert!(Arc::ptr_eq(&plain.bytes, &annotated.bytes));
    assert_eq!(plain.digest, annotated.digest);
    assert!(plain.annotations.unwrap().is_empty());
    assert_eq!(annotated.annotations.unwrap().pins.len(), 1);

    // A file edit can race the watcher. Even at the same epoch the next
    // resolution must use the current file.
    RgbaImage::from_pixel(100, 50, Rgba([20, 40, 60, 255]))
        .save(&file)
        .unwrap();
    let changed = layer(false, &mut FrameReads::default());
    assert_ne!(plain.digest, changed.digest);
}

#[test]
fn map_detail_choices_match_editor_pixels_and_live_dependencies() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let target = page(&state, "location", json!({"shared":true}));
    let map = page(
        &state,
        "map",
        json!({
            "shared":true, "image":path,
            "pins":[{"shared":true,"x":20,"y":25,"element":target.meta.id,"color":"#00ff00"}],
            "routes":[{"shared":true,"points":[{"x":60,"y":10},{"x":80,"y":10}],"color":"#ffff00"}],
            "territories":[{"shared":true,"points":[{"x":60,"y":30},{"x":80,"y":30},{"x":70,"y":45}],"color":"#ff00ff"}]
        }),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    let mut proof = fingerprint(&state, &scene).unwrap();
    // Alternate categories on the same live layer, including swaps where
    // both the old and new scene have some annotations enabled.
    for flags in 1..=7 {
        let previous = scene.clone();
        let pins = flags & 1 != 0;
        let routes = flags & 2 != 0;
        let territories = flags & 4 != 0;
        scene.items[0].annotations = MapAnnotations {
            pins,
            routes,
            territories,
        };
        let editor = layer(&state, &scene.items[0]).unwrap();
        for (key, enabled) in [
            ("pins", pins),
            ("routes", routes),
            ("territories", territories),
        ] {
            assert_eq!(
                editor["annotations"][key].as_array().unwrap().len(),
                usize::from(enabled)
            );
        }
        assert_eq!(editor.get("navigation").is_some(), pins);
        let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
        let (next, _, _) = resolve(&state, &scene, &mut canvas).unwrap();
        assert_eq!(canvas.pixel(80, 100).unwrap().green() > 0, pins);
        assert_eq!(canvas.pixel(280, 40).unwrap().green() > 0, routes);
        assert_eq!(canvas.pixel(280, 140).unwrap().red() > 0, territories);
        assert_ne!(proof, next);
        check_render(&state, &scene, &next, Some((&previous, &proof))).unwrap();
        proof = next;
    }
    // The disabled pin's linked page no longer contributes to this proof.
    scene.items[0].annotations = MapAnnotations {
        pins: false,
        routes: true,
        territories: true,
    };
    let before = fingerprint(&state, &scene).unwrap();
    let file = dir.path().join(target.meta.path);
    let text = fs::read_to_string(&file).unwrap();
    fs::write(file, text.replace("shared: true", "shared: false")).unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap(), before);
}

#[test]
fn pin_shape_tracks_the_public_link_kind_even_without_a_caption() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let target = state
        .create_element(
            "map",
            &"x".repeat(text::MAX_CAPTION_BYTES + 1),
            Some(Extra::from_iter([("shared".into(), json!(true))])),
        )
        .unwrap()
        .meta;
    let file = dir.path().join(&target.path);
    let text = fs::read_to_string(&file).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "shared":true, "image":path,
            "pins":[
                {"shared":true,"x":20,"y":10,"element":target.id},
                {"shared":true,"x":40,"y":10,"linksMap":true}
            ]
        }),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    scene.items[0].annotations = MapAnnotations::all(true);
    let pins = || layer(&state, &scene.items[0]).unwrap()["annotations"]["pins"].clone();
    let proof = fingerprint(&state, &scene).unwrap();
    assert_eq!(
        pins(),
        json!([
            {"x":20.0,"y":10.0,"color":"#e69a57","linksMap":true},
            {"x":40.0,"y":10.0,"color":"#e69a57"}
        ])
    );

    fs::write(&file, text.replace("type: map", "type: location")).unwrap();
    assert_eq!(pins()[0], json!({"x":20.0,"y":10.0,"color":"#e69a57"}));
    assert_ne!(proof, fingerprint(&state, &scene).unwrap());
    fs::write(
        &file,
        text.replace("shared: true", "shared: true\nfog: null"),
    )
    .unwrap();
    assert_eq!(pins(), json!([{"x":40.0,"y":10.0,"color":"#e69a57"}]));
    assert_ne!(proof, fingerprint(&state, &scene).unwrap());
}

#[test]
fn scene_paths_crossing_the_map_border_keep_their_visible_sections() {
    let (dir, state) = campaign();
    let path = "assets/maps/coast.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,"width":100,"height":50,
            "routes":[
              {"shared":true,"name":"Coast road","color":"#00ff00","points":[
                {"x":-1,"y":5},{"x":110,"y":5},{"x":110,"y":40},{"x":10,"y":40}
              ]},
              {"shared":true,"name":"Off map","points":[{"x":-5,"y":4},{"x":-1,"y":30}]}
            ],
            "territories":[{"shared":true,"color":"#00ff00","points":[
              {"x":-8,"y":15},{"x":40,"y":15},{"x":40,"y":30},{"x":-8,"y":30}
            ]}]
        }),
    );
    let mut frame = item("map", &map.meta.id);
    frame.annotations = MapAnnotations::all(true);
    let editor = layer(&state, &frame).unwrap();
    assert_eq!(editor["annotations"]["routes"].as_array().unwrap().len(), 1);
    assert_eq!(editor["navigation"]["route:0"]["label"], "Coast road");
    assert_eq!(
        editor["annotations"]["territories"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    // A 2:1 map centred in a square. No colour in the margins, false
    // connection between the two road sections or new border on the left.
    let mut canvas = tiny_skia::Pixmap::new(400, 400).unwrap();
    let scene = layout(vec![frame]);
    resolve(&state, &scene, &mut canvas).unwrap();
    let green = |x, y| canvas.pixel(x, y).unwrap().green();
    assert_eq!(green(200, 120), 204);
    assert_eq!(green(200, 260), 204);
    assert_eq!(green(399, 190), 0);
    assert_eq!(green(80, 190), 51);
    assert_eq!(green(0, 190), 51);
    assert!(green(159, 190) > 204); // Stroke over the green fill.
    assert_eq!(green(160, 190), 204);
    assert_eq!(editor["hiddenMarks"], json!({"outside":{"route":1}}));
    let strokes = &editor["annotations"]["routes"][0]["strokes"];
    assert_eq!(
        strokes,
        &json!([
          [{"x":0.0,"y":5.0},{"x":100.0,"y":5.0}],
          [{"x":100.0,"y":40.0},{"x":10.0,"y":40.0}]
        ])
    );
}

#[test]
fn gm_navigation_uses_the_final_visible_geometry_indexes_and_never_marks_private_links() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let town = page(&state, "location", json!({"shared":true}));
    let region = page(&state, "faction", json!({"shared":true}));
    let hidden = page(
        &state,
        "location",
        json!({"shared":true,"audience":["mira"]}),
    );
    let points = json!([{"x":10,"y":10},{"x":40,"y":10},{"x":20,"y":30}]);
    let crossing = json!([{"x":10,"y":10},{"x":110,"y":15},{"x":25,"y":30}]);
    let invalid = json!([{"x":10,"y":10},{"x":30,"y":null}]);
    let flat = json!([{"x":5,"y":5},{"x":5,"y":5},{"x":5,"y":5}]);
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,
            "pins":[
                {"shared":false,"x":7,"y":10,"element":town.meta.id},
                {"shared":true,"x":8,"y":10,"element":hidden.meta.id},
                {"shared":true,"x":-1,"y":10,"element":region.meta.id},
                {"shared":true,"x":20,"y":10},
                {"shared":true,"x":20,"y":10,"element":town.meta.id,"notes":"secret"}
            ],
            "territories":[
                {"shared":true,"points":points,"element":hidden.meta.id},
                {"shared":true,"points":invalid,"element":town.meta.id},
                {"shared":true,"points":crossing,"element":town.meta.id},
                {"shared":true,"points":points,"element":region.meta.id},
                {"shared":true,"points":flat,"element":town.meta.id}
            ],
            "routes":[
                {"shared":true,"points":invalid,"name":"Invalid"},
                {"shared":true,"points":crossing,"name":"Pass"},
                {"shared":true,"points":points,"name":"file:secret"},
                {"shared":true,"points":points,"name":"Restricted","audience":["mira"]},
                {"shared":true,"points":points,"name":"Road","element":town.meta.id},
                {"shared":true,"points":points,"name":"Secret","element":hidden.meta.id},
                {"shared":true,"points":flat,"name":"Empty"}
            ]
        }),
    );
    let mut frame = item("map", &map.meta.id);
    assert!(layer(&state, &frame).unwrap().get("navigation").is_none());
    frame.annotations = MapAnnotations::all(true);
    let editor = layer(&state, &frame).unwrap();
    assert_eq!(
        editor["navigation"],
        json!({
            "pin:1":{"elementId":town.meta.id},
            "territory:0":{"elementId":town.meta.id},
            "territory:1":{"elementId":region.meta.id},
            "route:0":{"label":"Pass"},
            "route:2":{"label":"Road"}
        })
    );
    assert_eq!(
        editor["hiddenMarks"],
        json!({
            "unshared":{"pin":1},
            "restricted":{"route":1},
            "outside":{"pin":1},
            "invalid":{"territory":2, "route":2},
            "link":{"pin":1,"territory":1,"route":1}
        })
    );
    let geometry = editor["annotations"].to_string();
    for value in [&town.meta.id, &region.meta.id, &hidden.meta.id] {
        assert!(!geometry.contains(value));
    }
    for value in ["secret", "Restricted", "Road", "Secret"] {
        assert!(!geometry.contains(value));
    }
    let file = dir.path().join(town.meta.path);
    let text = fs::read_to_string(&file).unwrap();
    fs::write(file, text.replace("shared: true", "shared: false")).unwrap();
    assert_eq!(
        layer(&state, &frame).unwrap()["navigation"],
        json!({"territory:0":{"elementId":region.meta.id},"route:0":{"label":"Pass"}})
    );
}

#[test]
fn a_malformed_public_page_id_is_never_a_navigation_target() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let target = page(&state, "location", json!({"shared":true}));
    let file = dir.path().join(target.meta.path);
    let text = fs::read_to_string(&file).unwrap();
    fs::write(file, text.replace(&target.meta.id, "assets/secret")).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,
            "pins":[{"shared":true,"x":20,"y":10,"element":"assets/secret"}]
        }),
    );
    let mut frame = item("map", &map.meta.id);
    frame.annotations = MapAnnotations::all(true);
    let editor = layer(&state, &frame).unwrap();
    assert!(editor.get("navigation").is_none());
    assert!(!editor.to_string().contains("assets/secret"));
}

#[test]
fn map_captions_use_public_link_names_and_keep_explicit_labels() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let place = page(&state, "location", json!({"shared":true}));
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,
            "pins":[
                {"shared":true,"x":25,"y":10,"element":place.meta.id,"label":"  "},
                {"shared":true,"x":75,"y":10,"element":place.meta.id,"label":"Gate"}
            ],
            "territories":[
                {"shared":true,"element":place.meta.id,"notes":"secret","points":[
                    {"x":0,"y":20},{"x":10,"y":20},{"x":50,"y":20},{"x":50,"y":50},{"x":0,"y":50}
                ]},
                {"shared":true,"element":place.meta.id,"name":"Town","points":[
                    {"x":50,"y":20},{"x":50,"y":50},{"x":100,"y":50},{"x":100,"y":20}
                ]}
            ]
        }),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    scene.items[0].annotations = MapAnnotations::all(true);
    let overlay = || layer(&state, &scene.items[0]).unwrap()["annotations"].clone();
    let projected = overlay();
    assert_eq!(projected["pins"][0]["label"], "Inn");
    assert_eq!(projected["pins"][1]["label"], "Gate");
    let areas = &projected["territories"];
    assert_eq!(areas[0]["label"], "Inn");
    assert_eq!(areas[0]["caption"], "INN");
    assert_eq!(areas[0]["x"], 25.0);
    assert_eq!(areas[0]["y"], 35.0);
    assert_eq!(areas[1]["label"], "Town");
    assert_eq!(areas[1]["x"], 75.0);
    assert!(!projected.to_string().contains(&place.meta.id));
    assert!(!projected.to_string().contains("secret"));

    let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
    let proof = resolve(&state, &scene, &mut canvas).unwrap().0;
    assert_eq!(proof, fingerprint(&state, &scene).unwrap());
    // These pins are too close to the top, so both captions fall below.
    // Territory names stay centred on their areas.
    for x in [100, 300] {
        for y in [90, 140] {
            assert!((y - 15..y + 15).any(|row| {
                (x - 25..x + 25).any(|col| {
                    let p = canvas.pixel(col, row).unwrap();
                    p.green() > 200 && p.red() > 200 && p.blue() > 200
                })
            }));
        }
    }
    state
        .save_element(SaveElementInput {
            id: place.meta.id,
            name: "Tavern".into(),
            tags: vec![],
            extra: Some(place.meta.extra),
            body: String::new(),
            base_version: Some(place.version),
        })
        .unwrap();
    assert_ne!(proof, fingerprint(&state, &scene).unwrap());
    let renamed = overlay();
    assert_eq!(renamed["pins"][0]["label"], "Tavern");
    assert_eq!(renamed["pins"][1]["label"], "Gate");
    assert_eq!(renamed["territories"][0]["label"], "Tavern");
    assert_eq!(renamed["territories"][0]["caption"], "TAVERN");
    assert_eq!(renamed["territories"][1]["label"], "Town");
}

#[test]
fn territory_caption_has_an_outline_without_a_box_and_pin_caption_clears_the_icon() {
    let mut tile = tiny_skia::Pixmap::new(200, 160).unwrap();
    tile.fill(tiny_skia::Color::WHITE);
    text::territory_caption(&mut tile, "North", 100.0, 80.0);
    let mut upper = tiny_skia::Pixmap::new(200, 160).unwrap();
    upper.fill(tiny_skia::Color::WHITE);
    text::territory_caption(&mut upper, "NORTH", 100.0, 80.0);
    assert_eq!(tile.data(), upper.data());
    // The halo remains readable over white, and the top of the 32px
    // caption frame is still bare map instead of an opaque rectangle.
    assert!(tile.pixels().iter().any(|pixel| pixel.red() < 100));
    assert!((70..130).all(|x| tile.pixel(x, 65).unwrap().red() == 255));

    tile.fill(tiny_skia::Color::WHITE);
    text::pin_caption(&mut tile, "Gate", 100.0, 80.0, 24.0);
    // Only 40px remain on either side. Fall back to the compact box
    // above the pin, leaving space for its 12px pointer.
    assert!(tile.pixel(100, 14).unwrap().red() < 100);
    assert!(tile.pixel(100, 45).unwrap().red() < 100);
    assert!((52..160).all(|y| tile.pixel(100, y).unwrap().red() == 255));
}

#[test]
fn scene_pin_caption_remains_legible_when_the_screen_scales_down() {
    let mut tile = tiny_skia::Pixmap::new(384, 216).unwrap();
    tile.fill(tiny_skia::Color::from_rgba8(180, 128, 64, 255));
    text::pin_caption(&mut tile, "West Light", 192., 150., 24.);
    // The full-size box runs from y=58 to 110. Test inside its dark
    // background, then downsample at the scale of a 720px-wide screen.
    assert!(tile.pixel(192, 63).unwrap().red() < 80);
    let image = image::RgbaImage::from_raw(384, 216, tile.take()).unwrap();
    let small = image::imageops::resize(&image, 144, 81, image::imageops::FilterType::Triangle);
    let bright_rows = (22..41)
        .filter(|&y| (45..99).any(|x| small.get_pixel(x, y)[2] >= 145))
        .count();
    assert!(bright_rows >= 8, "only {bright_rows} rows of legible text");
    assert!(small.pixels().any(|p| p[2] >= 195));
}

#[test]
fn map_captions_reject_unsafe_text_and_never_expose_restricted_links() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let place = page(&state, "location", json!({"shared":true}));
    let hidden = page(
        &state,
        "location",
        json!({"shared":true,"audience":["mira"]}),
    );
    let points = json!([{"x":5,"y":5},{"x":40,"y":5},{"x":20,"y":40}]);
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,
            "pins":[
                {"shared":true,"x":5,"y":5,"label":"file:secret","element":place.meta.id},
                {"shared":true,"x":7,"y":7,"element":hidden.meta.id}
            ],
            "territories":[
                {"shared":true,"points":points,"name":"Hidden","element":hidden.meta.id},
                {"shared":true,"points":points,"name":"x".repeat(129),"element":place.meta.id},
                {"shared":true,"points":points,"name":"<script>"}
            ]
        }),
    );
    let mut frame = item("map", &map.meta.id);
    frame.annotations = MapAnnotations::all(true);
    let overlay = &layer(&state, &frame).unwrap()["annotations"];
    assert_eq!(overlay["pins"].as_array().unwrap().len(), 1);
    assert_eq!(overlay["territories"].as_array().unwrap().len(), 2);
    for field in ["label", "Hidden", "secret", "script", "Inn"] {
        assert!(!overlay.to_string().contains(field));
    }
}

#[test]
fn excessive_annotations_only_block_a_map_when_the_overlay_is_enabled() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let many = vec![json!({"x":10,"y":25,"shared":true}); 257];
    let map = page(
        &state,
        "map",
        json!({"shared":true,"image":path,"pins":many}),
    );
    let mut scene = layout(vec![item("map", &map.meta.id)]);
    scene.items[0].annotations = MapAnnotations::all(true);
    let projected = layer(&state, &scene.items[0]).unwrap();
    assert!(projected["annotationError"].is_string());
    assert!(projected["annotations"].is_null());
    assert_eq!(projected["data"], BASE64_STANDARD.encode(bytes()));
    assert!(fingerprint(&state, &scene).is_err());
    let mut tile = tiny_skia::Pixmap::new(200, 100).unwrap();
    assert!(resolve(&state, &scene, &mut tile).is_err());
    scene.items[0].annotations = MapAnnotations {
        pins: false,
        routes: true,
        territories: true,
    };
    assert!(resolve(&state, &scene, &mut tile).is_ok());
    scene.items[0].annotations = MapAnnotations::all(false);
    let (proof, _, _) = resolve(&state, &scene, &mut tile).unwrap();
    assert_eq!(proof, fingerprint(&state, &scene).unwrap());
}

#[test]
fn host_png_is_opaque_with_no_private_layers_or_original_metadata() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    let mut data = bytes();
    data.extend_from_slice(b"GM-BYTES");
    fs::write(dir.path().join(path), &data).unwrap();
    let map = page(&state, "map", json!({"shared": true, "image":path}));
    let mut hidden = item("portrait", "missing-private-source");
    hidden.hidden = true;
    let mut scene = layout(vec![item("map", &map.meta.id), hidden]);
    scene.canvas = [1, 8];
    let result = render(&state, &scene).unwrap();
    assert_eq!(result.fingerprint, fingerprint(&state, &scene).unwrap());
    assert!(!result.whole_body);
    for secret in ["GM-BYTES", "GM notes only", "Secret scene", &map.meta.id] {
        assert!(
            !result
                .png
                .windows(secret.len())
                .any(|s| s == secret.as_bytes())
        );
    }
    let output = scenes::decode(&result.png()).unwrap();
    assert!(!output.color().has_alpha());
    assert_eq!((output.width(), output.height()), (240, 1920));
    assert_eq!(output.to_rgb8().get_pixel(40, 960).0, [255, 0, 0]);
    scene.items[1].hidden = false;
    assert!(fingerprint(&state, &scene).is_err());
}

#[test]
fn scene_handout_reuses_public_projection_and_warns_on_overflow_and_whole_body() {
    let (_dir, state) = campaign();
    let private = page(&state, "location", json!({}));
    let clue = page(&state, "note", json!({"shared":false}));
    let update = |e: Element, body: String| {
        state
            .save_element(SaveElementInput {
                id: e.meta.id,
                name: e.meta.name,
                tags: vec![],
                extra: Some(e.meta.extra),
                base_version: Some(e.version),
                body,
            })
            .unwrap()
    };
    let clue = update(
        clue,
        format!(
            "GM plans\n\n## Players know\n[secret](cf://element/{})\n\n## GM\nHidden.",
            private.meta.id
        ),
    );
    let scene = layout(vec![item("handout", &clue.meta.id)]);
    assert_eq!(
        layer(&state, &scene.items[0]).unwrap(),
        json!({"text":"Inn\n\n(hidden)","wholeBody":false})
    );
    let mut tile = tiny_skia::Pixmap::new(640, 360).unwrap();
    let (proof, whole_body, _) = resolve(&state, &scene, &mut tile).unwrap();
    assert!(!whole_body);
    let mut literal = item("text", "");
    literal.text = Some("Inn\n\n(hidden)".into());
    let mut expected = tiny_skia::Pixmap::new(640, 360).unwrap();
    resolve(&state, &layout(vec![literal]), &mut expected).unwrap();
    // Preserve the exact public body below the title. Only the heading
    // gains the board's accent and stronger weight.
    let body = (640 * 180 * 4) as usize;
    assert!(tile.data()[..body] != expected.data()[..body]);
    assert!(tile.data()[body..] == expected.data()[body..]);
    let clue = update(clue, "Short clue".into());
    assert_eq!(
        layer(&state, &scene.items[0]).unwrap(),
        json!({"text":"Inn\n\nShort clue","wholeBody":true})
    );
    let (changed, whole_body, _) = resolve(&state, &scene, &mut tile).unwrap();
    assert_ne!(proof, changed);
    assert!(whole_body);
    update(clue, "Long clue. ".repeat(1000));
    assert!(
        resolve(&state, &scene, &mut tile)
            .unwrap_err()
            .contains("does not fit")
    );
}

#[test]
fn transparent_text_preserves_only_visible_layers_and_invalidates_the_proof() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(&state, "map", json!({"image":path, "shared":true}));
    let mut hidden = item("portrait", "private");
    hidden.hidden = true;
    let mut label = item("text", "");
    label.text = Some("Inn".into());
    let mut scene = layout(vec![item("map", &map.meta.id), hidden, label]);
    let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
    let (solid, _, _) = resolve(&state, &scene, &mut canvas).unwrap();
    assert_eq!(canvas.pixel(10, 10).unwrap().red(), 16);
    scene.items[2].transparent = true;
    let (clear, _, _) = resolve(&state, &scene, &mut canvas).unwrap();
    assert_ne!(clear, solid);
    assert_eq!(clear, fingerprint(&state, &scene).unwrap());
    assert_eq!(canvas.pixel(10, 10).unwrap().red(), 255);
    assert!(canvas.pixels().iter().any(|p| p.green() > 200));
    scene.items[1].hidden = false;
    assert!(resolve(&state, &scene, &mut canvas).is_err());
}

#[test]
fn motion_only_identifies_one_unobscured_public_tile_over_a_stationary_background() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(&state, "map", json!({"image":path, "shared":true}));
    let background = item("map", &map.meta.id);
    let mut label = item("text", "");
    label.text = Some("Inn".into());
    label.rect = [0., 0., 0.25, 0.5];
    let mut scene = layout(vec![background, label]);
    let render = |scene: &Scene| {
        let mut canvas = tiny_skia::Pixmap::new(640, 360).unwrap();
        resolve(&state, scene, &mut canvas).unwrap().2
    };
    let before = render(&scene);
    assert!(movement(&before, &before).is_none());
    scene.items[1].rect[0] = 0.75;
    let after = render(&scene);
    assert_eq!(
        movement(&before, &after),
        Some(json!({"from":[0,0,160,180],"to":[480,0,160,180]}))
    );

    // No content, IDs, layer metadata or hidden states accompany the move.
    let mut changed = scene.clone();
    changed.items[1].transparent = true;
    let overlay = render(&changed);
    assert!(movement(&before, &overlay).is_none());
    changed.items[1].rect[0] = 0.;
    assert!(movement(&render(&changed), &overlay).is_none());
    changed = scene.clone();
    changed.items[1].text = Some("New".into());
    assert!(movement(&before, &render(&changed)).is_none());
    changed = scene.clone();
    changed.items[1].hidden = true;
    let hidden = render(&changed);
    assert!(movement(&before, &hidden).is_none());
    assert!(movement(&hidden, &after).is_none());
    changed = scene.clone();
    changed.items[1].id = Uuid::new_v4().to_string();
    assert!(movement(&before, &render(&changed)).is_none());
    changed = scene.clone();
    changed.items.swap(0, 1);
    assert!(movement(&before, &render(&changed)).is_none());
    changed = scene.clone();
    changed.items[0].rect[2] = 0.75;
    assert!(movement(&before, &render(&changed)).is_none());

    // Foreground coverage disqualifies the full swept area, including
    // midway points that touch neither endpoint. Touching edges are fine.
    let mut front = item("text", "");
    front.text = Some("B".into());
    front.rect = [0.3, 0., 0.25, 0.5];
    scene.items.push(front);
    let test = |mut scene: Scene| {
        let end = render(&scene);
        scene.items[1].rect[0] = 0.;
        movement(&render(&scene), &end)
    };
    assert!(test(scene.clone()).is_none());
    scene.items[2].rect[0] = 0.75;
    assert!(test(scene.clone()).is_none());
    scene.items[2].rect[1] = 0.5;
    assert!(test(scene.clone()).is_some());

    // The same map ID and path can point at changed bytes on disk.
    scene.items.pop();
    let mut file = bytes();
    file.extend_from_slice(b"changed");
    fs::write(dir.path().join(path), file).unwrap();
    assert!(movement(&before, &render(&scene)).is_none());
}

#[test]
fn text_drags_tolerate_rounded_edges_but_never_resize_or_reflow() {
    let (_dir, state) = campaign();
    let clue = page(&state, "note", json!({"shared":true}));
    let clue = state
        .save_element(SaveElementInput {
            id: clue.meta.id,
            name: clue.meta.name,
            tags: vec![],
            extra: Some(clue.meta.extra),
            base_version: Some(clue.version),
            body: "Clue".into(),
        })
        .unwrap();
    let mut text = item("text", "");
    text.text = Some("Inn".into());
    let render = |scene: &Scene| {
        let mut canvas = tiny_skia::Pixmap::new(640, 360).unwrap();
        resolve(&state, scene, &mut canvas).unwrap().2
    };
    for label in [text.clone(), item("handout", &clue.meta.id)] {
        let mut scene = layout(vec![label]);
        scene.items[0].rect = [0., 0., 320.4 / 640., 330.4 / 360.];
        let start = render(&scene);
        scene.items[0].rect[0] = 10.3 / 640.;
        scene.items[0].rect[1] = 10.3 / 360.;
        assert_eq!(
            movement(&start, &render(&scene)),
            Some(json!({"from":[0,0,320,330],"to":[10,10,321,331]}))
        );
        scene.items[0].rect[2] = 321. / 640.;
        assert!(movement(&start, &render(&scene)).is_none());
    }

    // At 114 pixels the largest font fits. At 113 it does not.
    let mut scene = layout(vec![text]);
    scene.items[0].rect = [0., 0., 1., 113.4 / 360.];
    let start = render(&scene);
    scene.items[0].rect[1] = 10.3 / 360.;
    assert!(movement(&start, &render(&scene)).is_none());
}

#[test]
fn motion_uses_tile_local_map_offsets_and_absolute_pixel_bounds() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({"image":path,"shared":true,
        "pins":[{"x":25,"y":25,"shared":true,"label":"Inn"}]}),
    );
    let mut frame = item("map", &map.meta.id);
    frame.rect = [0.25, 0.5, 0.5, 0.5];
    let draw = |frame: &SceneItem| {
        let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
        resolve(&state, &layout(vec![frame.clone()]), &mut canvas)
            .unwrap()
            .2
    };
    let original = draw(&frame);
    let mut resized = frame.clone();
    resized.rect = [0.25, 0.5, 0.25, 0.25];
    assert_eq!(
        movement(&original, &draw(&resized)),
        Some(json!({"from":[100,100,200,100],"to":[100,100,100,50]}))
    );
    frame.view = Some(View {
        center: [0.5, 0.5],
        zoom: 2.,
    });
    let zoomed = draw(&frame);
    assert_eq!(
        movement(&original, &zoomed),
        Some(json!({"from":[100,100,200,100],"to":[100,100,200,100],"pan":[-100.,-50.,2.]}))
    );
    frame.view = Some(View {
        center: [0.625, 0.25],
        zoom: 2.,
    });
    let panned = draw(&frame);
    assert_eq!(
        movement(&zoomed, &panned),
        Some(json!({"from":[100,100,200,100],"to":[100,100,200,100],"pan":[-50.,50.,1.]}))
    );
    assert!(movement(&draw(&resized), &panned).is_none());
    frame.annotations = MapAnnotations::all(true);
    let annotated = draw(&frame);
    assert!(movement(&original, &annotated).is_none());
    frame.view = None;
    assert!(movement(&annotated, &draw(&frame)).is_none());
}

#[test]
fn map_pan_interpolates_when_no_annotations_are_public() {
    let (dir, state) = campaign();
    let path = "assets/maps/inn.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    for pins in [json!([]), json!([{"x":25,"y":25,"shared":false}])] {
        let map = page(
            &state,
            "map",
            json!({"image":path,"shared":true,"pins":pins}),
        );
        let mut frame = item("map", &map.meta.id);
        frame.annotations = MapAnnotations::all(true);
        frame.transparent = true;
        let mut hidden = item("text", "");
        hidden.text = Some("Inn".into());
        hidden.hidden = true;
        let mut scene = layout(vec![hidden, frame]);
        let mut canvas = tiny_skia::Pixmap::new(400, 200).unwrap();
        let start = resolve(&state, &scene, &mut canvas).unwrap().2;
        scene.items[1].view = Some(View {
            center: [0.625, 0.5],
            zoom: 1.0,
        });
        let end = resolve(&state, &scene, &mut canvas).unwrap().2;
        assert_eq!(
            movement(&start, &end).unwrap()["pan"],
            json!([-50., 0., 1.])
        );
        // A visible layer behind this map must stay still during a pan.
        scene.items[0].hidden = false;
        let end = resolve(&state, &scene, &mut canvas).unwrap().2;
        scene.items[1].view = None;
        let start = resolve(&state, &scene, &mut canvas).unwrap().2;
        assert!(movement(&start, &end).is_none());
    }
}

#[test]
fn full_hd_map_and_caption_do_not_include_a_private_marker_or_its_label() {
    let (dir, state) = campaign();
    let source = image::RgbImage::from_fn(1920, 1080, |x, y| {
        image::Rgb([(x * 11) as u8, (y * 13) as u8, 0])
    });
    let path = "assets/maps/full.png";
    source.save(dir.path().join(path)).unwrap();
    let hidden = page(
        &state,
        "location",
        json!({"shared": true, "audience":["mira"]}),
    );
    let map = page(
        &state,
        "map",
        json!({"shared":true, "image":path, "pins":[
            {"x":100,"y":50,"label":"Private","shared":false},
            {"x":200,"y":100,"label":"Hidden","shared":true,"element":hidden.meta.id},
            {"x":450,"y":100,"label":"Shared","shared":true,"color":"#ffffff"}
        ]}),
    );
    let mut map_item = item("map", &map.meta.id);
    map_item.annotations = MapAnnotations::all(true);
    let mut caption = item("text", "");
    caption.text = Some("At the inn".into());
    caption.rect = [0.25, 0.8, 0.5, 0.2];
    let scene = layout(vec![map_item, caption]);
    let started = std::time::Instant::now();
    let rendered = render(&state, &scene).unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap(), rendered.fingerprint);
    eprintln!(
        "Full HD map and caption, render and recheck: {:?}",
        started.elapsed()
    );
    let mut next = scene.clone();
    next.items[1].text = Some("At the inn!".into());
    let started = std::time::Instant::now();
    let update = render_live(&state, &next).unwrap();
    let pixels = started.elapsed();
    assert_eq!(update.fingerprint, fingerprint(&state, &next).unwrap());
    eprintln!(
        "Full HD caption edit with reused map pixels: render {pixels:?}, including recheck {:?}",
        started.elapsed()
    );
    assert!(rendered.png() != update.png());
    let output = scenes::decode(&rendered.png()).unwrap().into_rgb8();
    assert_eq!(output.dimensions(), (1920, 1080));
    for y in 0..200 {
        for x in 0..330 {
            assert_eq!(output.get_pixel(x, y), source.get_pixel(x, y));
        }
    }
    assert_eq!(output.get_pixel(450, 100).0, [255, 255, 255]);
    // A pin with room above it uses the same label placement as the map editor.
    assert!(output.get_pixel(450, 58)[2] != 0);
    assert_eq!(output.get_pixel(450, 130), source.get_pixel(450, 130));
    assert_eq!(output.get_pixel(480, 864).0, [16, 18, 24]);
    assert_ne!(output.get_pixel(479, 864).0, [16, 18, 24]);
}

#[test]
fn turn_order_uses_the_combatant_name_only_with_explicit_consent() {
    let (_dir, state) = campaign();
    let private = page(&state, "character", json!({}));
    let limited = page(
        &state,
        "character",
        json!({"shared":true,"audience":["mira"]}),
    );
    let render_order = |rows: Value| {
        let encounter = page(
            &state,
            "encounter",
            json!({
                "shared":false, "status":"running", "turn":1, "combatants":rows
            }),
        );
        layer(&state, &item("initiative", &encounter.meta.id))
    };
    let order = render_order(json!([
        {"name":"Not approved"},
        {"name":"  Tavi  ","showOnScreen":true,"element":limited.meta.id},
        {"name":"Private name","showOnScreen":true,"screenName":"  Masked rider  ","element":private.meta.id},
        {"name":"One-off","showOnScreen":true,"screenName":" "},
        {"name":"Legacy","screenName":"Guide"},
        {"name":"Old empty","screenName":" "},
        {"name":"Disabled","showOnScreen":false,"screenName":"Old alias"},
        {"name":"Restricted","showOnScreen":true,"audience":["a"]},
        {"name":"Concealed","showOnScreen":true,"hidden":true},
        {"name":"Unshared","showOnScreen":true,"shared":false},
        {"name":"Private link","showOnScreen":false,"element":private.meta.id},
        {"name":"Unknown link","showOnScreen":true,"element":"missing"},
        {"name":"Invalid","showOnScreen":"true","screenName":"Bad flag"},
        {"name":"Bad alias","showOnScreen":true,"screenName":false}
    ]))
    .unwrap();
    assert_eq!(order["board"]["current"], 0);
    assert_eq!(
        order["board"]["names"],
        json!(["Tavi", "Masked rider", "One-off"])
    );

    assert!(
        render_order(json!([{"name":"Off"}]))
            .unwrap_err()
            .contains("Show on screen")
    );
    assert!(
        render_order(json!([{"name":"Lost","showOnScreen":true,"element":"missing"}]))
            .unwrap_err()
            .contains("linked pages")
    );
    for name in ["".to_string(), "a".repeat(65)] {
        assert!(
            render_order(json!([{"name":name,"showOnScreen":true}]))
                .unwrap_err()
                .contains("display name")
        );
    }
    assert!(
        render_order(json!(vec![json!({"showOnScreen":true, "name":"A"}); 25]))
            .unwrap_err()
            .contains("24")
    );
}

#[test]
fn turn_order_only_shows_approved_screen_labels_and_clears_when_participants_change() {
    let (_dir, state) = campaign();
    let hidden = page(&state, "character", json!({}));
    let mut extra = json!({"shared":true,"status":"running","turn":1,"combatants":[
        {"showOnScreen":true,"screenName":"Secret","element":hidden.meta.id,"shared":false},
        {"showOnScreen":true,"screenName":"Mira","name":"True name","hp":42,"conditions":["Invisible"],"notes":"Host only"},
        {"showOnScreen":true,"screenName":"Fisher","element":null},
        {"showOnScreen":true,"screenName":"Hidden","hidden":true},
        {"showOnScreen":true,"screenName":"Limited","audience":["abc"]},
        {"name":"Unapproved"}
    ]});
    let encounter = page(&state, "encounter", extra.clone());
    let board = item("initiative", &encounter.meta.id);
    let result = layer(&state, &board).unwrap();
    assert!(result.get("text").is_none());
    assert_eq!(result["board"]["current"], 0);
    assert_eq!(result["board"]["names"], json!(["Mira", "Fisher"]));
    assert!(result["board"]["cellWidth"].as_f64().unwrap() > 0.);
    assert_eq!(result["board"].as_object().unwrap().len(), 3);
    assert_eq!(result.as_object().unwrap().len(), 1);
    let mut scene = layout(vec![board]);
    scene.version = 1;
    assert!(render(&state, &scene).is_err());
    scene.version = scenes::LATEST_SCENE_VERSION;
    let original = render(&state, &scene).unwrap();
    extra["combatants"][1]["showOnScreen"] = json!(false);
    state
        .save_element(SaveElementInput {
            id: encounter.meta.id,
            name: "Fourth watch".into(),
            tags: vec![],
            body: String::new(),
            extra: Some(serde_json::from_value(extra).unwrap()),
            base_version: Some(encounter.version),
        })
        .unwrap();
    assert!(check_render(&state, &scene, &original.fingerprint, None).is_err());
    let updated = layer(&state, &scene.items[0]).unwrap();
    assert_eq!(updated["board"]["names"], json!(["Fisher"]));
    assert_eq!(updated["board"]["current"], Value::Null);
}

#[test]
fn turn_board_tracks_public_positions_without_parsing_aliases_or_clipping_large_lists() {
    let (_dir, state) = campaign();
    let encounter = page(
        &state,
        "encounter",
        json!({
            "shared":true,"status":"running","turn":2,"combatants":[
                {"showOnScreen":true,"screenName":"Now · Scout"}, {"name":"Hidden"}, {"showOnScreen":true,"screenName":"Scout"}
            ]
        }),
    );
    let board = item("initiative", &encounter.meta.id);
    let data = layer(&state, &board).unwrap();
    assert_eq!(data["board"]["names"], json!(["Now · Scout", "Scout"]));
    assert_eq!(data["board"]["current"], 1);
    let mut scene = layout(vec![board]);
    let mut tile = tiny_skia::Pixmap::new(480, 720).unwrap();
    resolve(&state, &scene, &mut tile).unwrap();
    let gold = |y| tile.pixel(48, y).unwrap().red() > 240;
    // The fine gold rule in the title also crosses this column.
    assert!((0..360).filter(|&y| gold(y)).count() < 5);
    assert!((360..720).filter(|&y| gold(y)).count() > 40);

    let crowded = page(
        &state,
        "encounter",
        json!({
            "shared":true,"combatants":vec![json!({"showOnScreen":true,"screenName":"W".repeat(64)});24]
        }),
    );
    scene.items[0].source_id = Some(crowded.meta.id);
    // Even a sudden expansion during a live edit must not drop the scene.
    render_show(
        &state,
        &scene,
        false,
        TurnOrder::OnScreen,
        ShowState::default(),
        None,
        None,
    )
    .unwrap();
}

#[test]
fn portrait_focus_stays_in_bounds_after_a_resize_while_maps_pan_freely() {
    let canvas = tiny_skia::Pixmap::new(108, 192).unwrap();
    let source = canvas.clone();
    for kind in ["image", "portrait", "map"] {
        let mut frame = item(kind, "example");
        frame.fit = "cover".into();
        frame.view = Some(View {
            center: [0.5, 0.2],
            zoom: 1.,
        });
        let mut tile = raster::tile(&canvas, &frame).unwrap();
        let [_, y, _] = tile
            .picture(&frame, &source, Annotations::default())
            .unwrap();
        // 57.6, on a whole pixel. A TV can then slide the map.
        let expected = if kind == "map" { 58. } else { 0. };
        assert!((y - expected).abs() < 1e-6);
    }
}

#[test]
fn transparent_captions_are_visible_over_video_without_opaque_margins() {
    let mut overlay = tiny_skia::Pixmap::new(480, 180).unwrap();
    text::draw(&mut overlay, "A clue", None, false).unwrap();
    assert!(overlay.pixels().iter().any(|px| px.alpha() > 200));
    assert_eq!(overlay.pixel(0, 0).unwrap().alpha(), 0);
    assert!(overlay.pixels().iter().all(|px| px.red() <= px.alpha()));
    let png = raster::encode_overlay(overlay).unwrap();
    let public = image::load_from_memory(&png).unwrap().into_rgba8();
    assert!(public.pixels().any(|p| p[3] > 200 && p[0] > 240));
}

#[test]
fn camera_bookmarks_bind_artwork_not_just_the_map_id_or_dimensions() {
    let (dir, state) = campaign();
    let file = dir.path().join("assets/maps/house.png");
    fs::write(&file, bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({"shared":true,"image":"assets/maps/house.png"}),
    );
    let layer = item("map", &map.meta.id);
    let original = camera_revision(&state, &layer).unwrap();
    assert_eq!(original.as_object().unwrap().len(), 1);
    RgbaImage::from_pixel(100, 50, Rgba([20, 40, 60, 255]))
        .save(&file)
        .unwrap();
    assert_ne!(original, camera_revision(&state, &layer).unwrap());
    fs::remove_file(file).unwrap();
    assert!(camera_revision(&state, &layer).is_err());
}

#[test]
fn styled_frames_keep_borders_and_align_text_on_public_pixels() {
    let (_dir, state) = campaign();
    let mut caption = item("text", "");
    caption.text = Some("Hi".into());
    caption.style = Some(scenes::FrameStyle {
        border: "gold".into(),
        align: "right".into(),
        placement: "bottom".into(),
    });
    let mut scene = layout(vec![caption]);
    let mut canvas = tiny_skia::Pixmap::new(800, 450).unwrap();
    let (old, _, geometry) = resolve(&state, &scene, &mut canvas).unwrap();
    assert_eq!(canvas.pixel(1, 1).unwrap().red(), 232);
    let print =
        |image: &tiny_skia::Pixmap| image.pixels().iter().position(|p| p.green() > 200).unwrap();
    let index = print(&canvas);
    assert!(index % 800 > 600 && index / 800 > 300);
    let style = scene.items[0].style.as_mut().unwrap();
    style.align = "left".into();
    style.placement = "top".into();
    style.border = "none".into();
    let (new, _, moved) = resolve(&state, &scene, &mut canvas).unwrap();
    assert_ne!(new, old);
    assert!(print(&canvas) / 800 < 150 && print(&canvas) % 800 < 200);
    assert!(movement(&geometry, &moved).is_none());
}

#[test]
fn encounter_layers_reject_ambiguous_combatants_and_the_board_refuses_published_fog() {
    let (dir, state) = campaign();
    let path = "assets/maps/courtyard.png";
    let art = bytes();
    fs::write(dir.path().join(path), &art).unwrap();
    let map = page(
        &state,
        "map",
        json!({"shared":false,"image":path,"width":100,"height":50,"grid":{"size":25}}),
    );
    let pc = page(&state, "character", json!({"role":"pc"}));
    let encounter = page(
        &state,
        "encounter",
        json!({
            "battle":{"map":map.meta.id},
            "combatants":[{"name":"Scout","element":pc.meta.id,"showOnScreen":true,"pos":[0,0]}]
        }),
    );
    let battle = item("battle", &encounter.meta.id);
    let roster = item("initiative", &encounter.meta.id);
    let doc = dir.path().join(map.meta.path);
    let original = fs::read_to_string(&doc).unwrap();
    let mask = json!({
        "version":1,"published":true,"imageDigest":format!("{:x}", Sha256::digest(&art)),"revealed":[]
    });
    fs::write(
        &doc,
        original.replace("shared: false", &format!("shared: false\nfog: {mask}")),
    )
    .unwrap();
    assert!(layer(&state, &item("map", &map.meta.id)).is_ok());
    assert!(layer(&state, &battle).unwrap_err().contains("fog of war"));
    fs::write(&doc, original).unwrap();
    let character = dir.path().join(pc.meta.path);
    fs::copy(&character, character.with_file_name("copy.md")).unwrap();
    for item in [battle, roster] {
        assert!(layer(&state, &item).unwrap_err().contains(DUPLICATE));
    }
}

#[test]
fn a_battle_layer_draws_eligible_tokens_independently_of_page_sharing_and_follows_moves() {
    let (dir, state) = campaign();
    let path = "assets/maps/cellar.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({"shared":true,"image":path,"width":100,"height":50,"grid":{"size":25}}),
    );
    let secret = page(&state, "creature", json!({}));
    let fight = |moved: [i64; 2]| {
        json!({
            "shared":true,"audience":["mira"],"status":"running","turn":0,"battle":{"map":map.meta.id},
            "combatants":[
                {"id":"a","name":"Ayla","showOnScreen":true,"initiative":15,"pos":[0,0]},
                {"id":"b","name":"Bram","initiative":9,"pos":moved},
                {"id":"h","name":"Lurker","hidden":true,"pos":[1,1]},
                {"id":"p","name":"Spy","element":secret.meta.id,"pos":[2,0]},
                {"id":"r","name":"Restricted","element":secret.meta.id,"pos":[2,1],"audience":["mira"]},
                {"id":"m","name":"Missing","element":"missing","pos":[3,0]},
                {"id":"o","name":"Off the map","pos":[9,9]}
            ]
        })
    };
    let encounter = page(&state, "encounter", fight([3, 1]));
    let board = item("battle", &encounter.meta.id);
    let scene = layout(vec![board.clone()]);

    let rendered = render(&state, &scene).unwrap();
    let picture = image::load_from_memory(&rendered.png()).unwrap().to_rgba8();
    let (w, h) = (picture.width() as f64, picture.height() as f64);
    let scale = (w / 100.).min(h / 50.);
    let (left, top) = ((w - 100. * scale) / 2., (h - 50. * scale) / 2.);
    let at = |col: f64, row: f64| {
        let pixel = picture.get_pixel(
            (left + (col + 0.5) * 25. * scale) as u32,
            (top + (row + 0.5) * 25. * scale) as u32,
        );
        [pixel[0], pixel[1], pixel[2]]
    };
    let (red, blue, ink) = ([255, 0, 0], [0, 0, 255], [14, 15, 19]);
    assert_eq!(at(3., 1.), ink, "a public combatant has a token");
    assert_eq!(at(1., 1.), red, "a hidden combatant has none");
    assert_eq!(at(2., 0.), ink, "a private page can have a token");
    assert_eq!(at(2., 1.), blue, "a restricted row has no token");
    assert_eq!(at(3., 0.), blue, "a missing link has no token");
    assert_eq!(at(1., 0.), red, "an empty square shows the map");
    // Only the combatant ticked Show on screen gets a letter in its token.
    assert_ne!(at(0., 0.), red);
    let lettered = |col: f64| {
        (-8..=8).any(|dx| {
            (-8..=8).any(|dy| {
                let pixel = picture.get_pixel(
                    (left + (col + 0.5) * 25. * scale + f64::from(dx) * scale * 0.6) as u32,
                    (top + 12.5 * scale + f64::from(dy) * scale * 0.6) as u32,
                );
                pixel[0] > 200 && pixel[1] > 200 && pixel[2] > 200
            })
        })
    };
    assert!(lettered(0.), "Ayla's token carries her initial");
    assert!(!lettered(2.), "an unchecked token has no letter");

    // The editor is shown the same board, drawn by the host over the map.
    let preview = layer(&state, &board).unwrap();
    assert_eq!(
        (&preview["width"], &preview["height"]),
        (&json!(100), &json!(50))
    );
    assert_eq!(preview["mime"], "image/png");

    // A move changes the proof, so a screen never keeps a stale board.
    let before = fingerprint(&state, &scene).unwrap();
    assert_eq!(before, rendered.fingerprint);
    let saved = state
        .save_element(SaveElementInput {
            id: encounter.meta.id.clone(),
            name: encounter.meta.name.clone(),
            tags: encounter.meta.tags.clone(),
            body: encounter.body.clone(),
            extra: Some(serde_json::from_value(fight([1, 0])).unwrap()),
            base_version: Some(encounter.version.clone()),
        })
        .unwrap();
    assert_ne!(fingerprint(&state, &scene).unwrap(), before);
    assert!(prior_to_source_edit(
        &state,
        &scene,
        &encounter,
        &saved.version,
        &before
    ));
    let moved = image::load_from_memory(&render(&state, &scene).unwrap().into_png())
        .unwrap()
        .to_rgba8();
    let centre = moved.get_pixel(
        (left + 1.5 * 25. * scale) as u32,
        (top + 0.5 * 25. * scale) as u32,
    );
    assert_eq!([centre[0], centre[1], centre[2]], ink);

    // Player sharing does not affect the chosen map. Removing the map
    // still invalidates its proof and prevents another presentation.
    let after_move = fingerprint(&state, &scene).unwrap();
    let mut private = map.meta.extra.clone();
    private.insert("shared".into(), json!(false));
    state
        .save_element(SaveElementInput {
            id: map.meta.id.clone(),
            name: map.meta.name.clone(),
            tags: map.meta.tags.clone(),
            body: map.body.clone(),
            extra: Some(private),
            base_version: Some(map.version.clone()),
        })
        .unwrap();
    assert_eq!(fingerprint(&state, &scene).unwrap(), after_move);
    state.delete_element(&map.meta.id).unwrap();
    assert!(render(&state, &scene).is_err());
    assert!(fingerprint(&state, &scene).is_err());
}

/// A one-colour picture, told apart from the map and the token's own colours.
fn flat(dir: &tempfile::TempDir, path: &str, color: [u8; 3]) {
    let file = dir.path().join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(40, 60, image::Rgb(color))
        .save(file)
        .unwrap();
}

#[test]
fn a_token_shows_a_portrait_and_a_name_only_for_a_ticked_combatant_under_its_own_name() {
    let (dir, state) = campaign();
    let path = "assets/maps/hall.png";
    let file = dir.path().join(path);
    image::RgbImage::from_pixel(400, 200, image::Rgb([90, 90, 90]))
        .save(&file)
        .unwrap();
    let face = "assets/images/face.png";
    let green = [0, 200, 0];
    flat(&dir, face, green);
    let map = page(
        &state,
        "map",
        json!({"image":path,"width":400,"height":200,"grid":{"size":50}}),
    );
    let named = |name: &str, extra: Value| {
        state
            .create_element(
                "creature",
                name,
                Some(serde_json::from_value(extra).unwrap()),
            )
            .unwrap()
    };
    // Every page is private. The GM's tick is what puts them on the screen.
    let kit = named("Kit Vale", json!({"shared":false,"portrait":face}));
    let bare = named("Nell Pike", json!({"shared":false}));
    let link = |id: &str, name: &str, col: i64, row: i64, extra: Value| {
        let mut out = json!({"id":format!("{col}-{row}"),"name":name,"element":id,"pos":[col,row]});
        for (key, value) in extra.as_object().unwrap() {
            out[key] = value.clone();
        }
        out
    };
    let shown = json!({"showOnScreen":true});
    let id = &kit.meta.id;
    let encounter = page(
        &state,
        "encounter",
        json!({"battle":{"map":map.meta.id},"combatants":[
            link(id, "Kit Vale", 0, 0, shown.clone()),
            link(id, "Kit Vale 2", 2, 0, json!({"showOnScreen":true,"screenName":"Kit"})),
            link(id, "Kit Vale 3", 4, 0, json!({"showOnScreen":true,"screenName":"Hooded figure"})),
            link(id, "Kit Vale 4", 6, 0, json!({})),
            link(&bare.meta.id, "Nell Pike", 0, 2, shown.clone()),
            link(id, "Kit Vale 5", 2, 2, json!({"showOnScreen":true,"hidden":true})),
            link(id, "Kit Vale 6", 4, 2, json!({"showOnScreen":true,"down":true})),
        ]}),
    );
    let board = item("battle", &encounter.meta.id);
    let editor = || {
        let preview = layer(&state, &board).unwrap();
        let png = BASE64_STANDARD
            .decode(preview["data"].as_str().unwrap())
            .unwrap();
        image::load_from_memory(&png).unwrap().to_rgb8()
    };
    let picture = editor();
    // Above the middle, clear of the tag and of a letter.
    let at = |picture: &image::RgbImage, col: u32, row: u32| {
        picture.get_pixel(col * 50 + 25, row * 50 + 13).0
    };
    let white = |picture: &image::RgbImage, col: u32, row: u32| {
        (0..100).any(|dx| {
            (40..54).any(|dy| {
                let (x, y) = ((col * 50 + dx).saturating_sub(25), row * 50 + dy);
                x < 400 && y < 200 && picture.get_pixel(x, y).0.iter().all(|c| *c > 200)
            })
        })
    };
    let ink = [14, 15, 19];
    assert_eq!(at(&picture, 0, 0), green, "a private page's portrait");
    assert_eq!(at(&picture, 2, 0), green, "a shortened name keeps it");
    assert_eq!(at(&picture, 4, 0), ink, "a disguise does not");
    assert_eq!(at(&picture, 6, 0), ink, "nor a combatant without a tick");
    assert_eq!(at(&picture, 0, 2), ink, "a page without a portrait");
    assert_eq!(
        at(&picture, 2, 2),
        [90, 90, 90],
        "a hidden one has no token"
    );
    let faded = at(&picture, 4, 2);
    assert!(
        faded != green && faded[1] > faded[0] + 40,
        "a downed one is faded: {faded:?}"
    );
    for (col, row, tagged) in [(0, 0, true), (4, 0, true), (6, 0, false), (0, 2, true)] {
        assert_eq!(
            white(&picture, col, row),
            tagged,
            "a name under {col},{row}"
        );
    }

    // The screen and its thumbnail come from the same drawing.
    let scene = layout(vec![board.clone()]);
    let rendered = render(&state, &scene).unwrap();
    let screen = image::load_from_memory(&rendered.png()).unwrap().to_rgb8();
    let scale = f64::from(screen.width()) / 400.0;
    let top = (f64::from(screen.height()) - 200.0 * scale) / 2.0;
    let pixel = screen.get_pixel((25.0 * scale) as u32, (top + 13.0 * scale) as u32);
    assert_eq!(pixel.0, green);
    assert_eq!(rendered.fingerprint, fingerprint(&state, &scene).unwrap());

    // A changed file changes the proof. A file that cannot be shown puts the
    // letter back and leaves the board up.
    flat(&dir, face, [0, 0, 200]);
    assert_ne!(fingerprint(&state, &scene).unwrap(), rendered.fingerprint);
    assert_eq!(at(&editor(), 0, 0), [0, 0, 200]);
    fs::write(dir.path().join(face), b"not a picture").unwrap();
    assert_eq!(at(&editor(), 0, 0), ink);
    fs::remove_file(dir.path().join(face)).unwrap();
    assert_eq!(at(&editor(), 0, 0), ink);
    render(&state, &scene).unwrap();
}

#[test]
fn a_token_never_shows_a_picture_that_belongs_to_something_protected() {
    let (dir, state) = campaign();
    let path = "assets/maps/hall.png";
    let file = dir.path().join(path);
    image::RgbImage::from_pixel(100, 100, image::Rgb([90, 90, 90]))
        .save(&file)
        .unwrap();
    let green = [0, 200, 0];
    flat(&dir, "assets/images/face.png", green);
    let map = page(
        &state,
        "map",
        json!({"image":path,"width":100,"height":100,"grid":{"size":100}}),
    );
    let hero = page(
        &state,
        "character",
        json!({"portrait":"assets/images/face.png"}),
    );
    let encounter = page(
        &state,
        "encounter",
        json!({"battle":{"map":map.meta.id},"combatants":[
            {"id":"a","name":hero.meta.name,"element":hero.meta.id,"pos":[0,0],"showOnScreen":true}
        ]}),
    );
    let board = item("battle", &encounter.meta.id);
    let portrait = || {
        let preview = layer(&state, &board).unwrap();
        let png = BASE64_STANDARD
            .decode(preview["data"].as_str().unwrap())
            .unwrap();
        let picture = image::load_from_memory(&png).unwrap().to_rgb8();
        picture.get_pixel(50, 26).0 == green
    };
    assert!(portrait());

    // Another page can use the very same portrait, private or not.
    let twin = page(
        &state,
        "creature",
        json!({"shared":false,"portrait":"assets/images/face.png"}),
    );
    assert!(portrait());
    state.delete_element(&twin.meta.id).unwrap();

    // The same picture as a private page's own copy, as a private map, or as
    // artwork waiting for approval belongs to something not chosen here.
    let copy = dir.path().join("assets/images/copy.png");
    fs::copy(dir.path().join("assets/images/face.png"), &copy).unwrap();
    for (kind, key) in [("creature", "portrait"), ("map", "image")] {
        let other = page(
            &state,
            kind,
            json!({"shared":false,key:"assets/images/copy.png"}),
        );
        assert!(!portrait(), "{kind} {key}");
        state.delete_element(&other.meta.id).unwrap();
        assert!(portrait());
    }
    let same = page(
        &state,
        "map",
        json!({"shared":false,"image":"assets/images/face.png"}),
    );
    assert!(!portrait(), "a map is not a portrait, even in one file");
    state.delete_element(&same.meta.id).unwrap();
    let imports = dir.path().join("assets/screen");
    fs::create_dir_all(imports.join("older")).unwrap();
    fs::write(imports.join("other.png"), b"another picture").unwrap();
    assert!(portrait(), "an import with other bytes");
    for name in ["waiting.png", "older/waiting.png"] {
        let media = imports.join(name);
        fs::copy(&copy, &media).unwrap();
        assert!(!portrait(), "an import that is not approved: {name}");
        fs::remove_file(&media).unwrap();
        assert!(portrait());
    }
}

#[test]
fn a_battle_layer_draws_the_public_shapes_on_its_map_and_never_a_hidden_one() {
    let (dir, state) = campaign();
    let path = "assets/maps/cellar.png";
    fs::write(dir.path().join(path), bytes()).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "image":path,"width":100,"height":50,"grid":{"size":25},
            "drawings":[
                {"id":"w","kind":"wall","points":"5,37 45,37","color":"#00ff00","width":6},
                {"id":"s","kind":"wall","points":"55,12 95,12","color":"#00ff00","width":6,"hidden":true},
                {"id":"r","kind":"rect","points":"55,30 95,45","color":"#00ff00","width":2,"fill":true}
            ]
        }),
    );
    let encounter = page(
        &state,
        "encounter",
        json!({"battle":{"map":map.meta.id},"combatants":[]}),
    );
    let board = item("battle", &encounter.meta.id);
    let preview = layer(&state, &board).unwrap();
    let png = BASE64_STANDARD
        .decode(preview["data"].as_str().unwrap())
        .unwrap();
    let picture = image::load_from_memory(&png).unwrap().to_rgba8();
    let at = |x, y| {
        let pixel = picture.get_pixel(x, y);
        [pixel[0], pixel[1], pixel[2]]
    };
    let green = [0, 255, 0];
    assert_eq!(at(20, 37), green, "a wall is drawn at its full width");
    assert_eq!(at(20, 35), green);
    assert_ne!(at(20, 31), green, "and no wider");
    assert_ne!(at(70, 12), green, "a hidden wall is not drawn");
    assert_eq!(at(55, 37), green, "a room has its outline");
    let inside = at(70, 37);
    assert!(
        inside != green && inside[1] > at(70, 20)[1],
        "and a see-through fill: {inside:?}"
    );

    // Drawing on the map changes the proof, so a screen never keeps an old one.
    let scene = layout(vec![board]);
    let before = fingerprint(&state, &scene).unwrap();
    let mut saved = state.read_element(&map.meta.id).unwrap();
    saved.meta.extra["drawings"][0]["points"] = json!("5,37 45,40");
    state
        .save_element(crate::storage::SaveElementInput {
            id: saved.meta.id,
            name: saved.meta.name,
            tags: saved.meta.tags,
            body: saved.body,
            extra: Some(saved.meta.extra),
            base_version: Some(saved.version),
        })
        .unwrap();
    assert_ne!(fingerprint(&state, &scene).unwrap(), before);
}

#[test]
fn a_plain_map_layer_draws_the_public_shapes_under_its_details_and_its_fog() {
    let (dir, state) = campaign();
    let path = "assets/maps/cellar.png";
    let art = bytes();
    fs::write(dir.path().join(path), &art).unwrap();
    let map = page(
        &state,
        "map",
        json!({
            "shared":true,"image":path,"width":100,"height":50,
            "pins":[{"shared":true,"x":20,"y":37,"color":"#ffffff"}],
            "drawings":[
                {"id":"w","kind":"wall","points":"5,37 95,37","color":"#00ff00","width":6},
                {"id":"s","kind":"wall","points":"5,12 95,12","color":"#00ff00","width":6,"hidden":true}
            ]
        }),
    );
    let mut plain = item("map", &map.meta.id);
    plain.annotations = MapAnnotations::all(false);
    let green = [0, 255, 0];
    let shown = |item: &SceneItem| {
        let png = render(&state, &layout(vec![item.clone()]))
            .unwrap()
            .into_png();
        let screen = scenes::decode(&png).unwrap().into_rgb8();
        let preview = layer(&state, item).unwrap();
        let data = BASE64_STANDARD.decode(preview["data"].as_str().unwrap());
        let editor = image::load_from_memory(&data.unwrap()).unwrap().to_rgb8();
        assert_eq!(editor.dimensions(), (100, 50));
        let (w, h) = screen.dimensions();
        let scale = w as f32 / 100.0;
        let top = (h as f32 - 50.0 * scale) / 2.0;
        move |x: u32, y: u32| {
            let at = |v: u32| (v as f32 + 0.5) * scale;
            let on_screen = screen.get_pixel(at(x) as u32, (top + at(y)) as u32).0;
            (on_screen, editor.get_pixel(x, y).0)
        }
    };
    let at = shown(&plain);
    assert_eq!(at(60, 37), (green, green), "a wall is part of the picture");
    assert_eq!(
        at(60, 12),
        ([0, 0, 255], [0, 0, 255]),
        "a hidden one is not"
    );
    let mut pinned = plain.clone();
    pinned.annotations = MapAnnotations::all(true);
    assert_ne!(shown(&pinned)(20, 37).0, green, "a pin lies over a wall");

    // A layer that shows a part of the map shows that part of the wall.
    let mut close = plain.clone();
    close.view = Some(serde_json::from_value(json!({"center":[0.6, 0.74],"zoom":4.0})).unwrap());
    let png = render(&state, &layout(vec![close])).unwrap().into_png();
    let screen = scenes::decode(&png).unwrap().into_rgb8();
    let (w, h) = screen.dimensions();
    assert_eq!(screen.get_pixel(w / 2, h / 2).0, green);

    // Fog covers a wall like the artwork below it.
    let doc = dir.path().join(map.meta.path);
    let original = fs::read_to_string(&doc).unwrap();
    let mask = json!({
        "version":1,"published":true,"imageDigest":format!("{:x}", Sha256::digest(&art)),
        "revealed":[{"outer":[[50, 0], [100, 0], [100, 50], [50, 50]],"holes":[]}]
    });
    let fogged = original.replacen(
        "\nshared: true",
        &format!("\nshared: false\nfog: {mask}"),
        1,
    );
    fs::write(&doc, fogged).unwrap();
    assert!(fs::read_to_string(&doc).unwrap().contains("fog:"));
    let at = shown(&plain);
    assert_eq!(at(80, 37), (green, green));
    assert_eq!(at(20, 37), ([16, 18, 24], [16, 18, 24]));
}
