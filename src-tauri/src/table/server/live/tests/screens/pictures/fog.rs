use super::*;
use crate::storage::{Element, SaveElementInput};
use std::fs;

const FILE: &str = "assets/maps/fort.png";
fn map(table: &Table, shared: bool) -> Element {
    let file = table._folder.path().join(FILE);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    image::RgbImage::from_fn(100, 50, |x, _| {
        image::Rgb(if x < 50 { [255, 0, 0] } else { [0, 0, 255] })
    })
    .save(&file)
    .unwrap();
    let state = table.app.state::<AppState>();
    let map=state.create_element("map","Fort",Some(serde_json::from_value(json!({
        "image":FILE,"width":100,"height":50,"shared":shared,"unknown":"secret field",
        "pins":[
            {"x":10,"y":10,"label":"Gate","shared":true,"portrait":FILE},
            {"x":90,"y":10,"label":"Secret","shared":true},
            {"x":20,"y":10,"label":"Private route","element":"private","shared":true},
            {"x":8,"y":20,"label":"Hidden","shared":false}
        ],
        "routes":[
            {"shared":true,"name":"Crosses hole","points":[{"x":10,"y":25},{"x":40,"y":25}]},
            {"shared":true,"name":"Crosses edge","points":[{"x":-1,"y":5},{"x":40,"y":5}]},
            {"shared":true,"name":"Corrupt","points":[{"x":5,"y":4},{"x":"?","y":4},{"x":40,"y":4}]},
            {"shared":true,"name":"West road","color":"#7dd3fc","points":[{"x":5,"y":7},{"x":35,"y":8}]}
        ],
        "territories":[
            {"shared":true,"name":"Vault","points":[{"x":5,"y":5},{"x":45,"y":5},{"x":45,"y":45},{"x":5,"y":45}]},
            {"shared":true,"name":"Forest","color":"#6fcf8a","points":[{"x":4,"y":31},{"x":19,"y":31},{"x":8,"y":40}]}
        ]
    })).unwrap())).unwrap();
    state
        .save_element(SaveElementInput {
            id: map.meta.id,
            name: "Fort".into(),
            tags: vec![],
            body: "## Players know\nWelcome\n## Secret\nTrap".into(),
            extra: None,
            base_version: Some(map.version),
        })
        .unwrap()
}

fn left() -> Value {
    json!([{"outer":[[0,0],[50,0],[50,50],[0,50]],"holes":[[[20,20],[30,20],[30,30],[20,30]]]}])
}

async fn gm(table: &Table, input: Value) -> Result<Value, String> {
    screen::library(
        table.served.app.clone(),
        Some(table.served.screen.clone()),
        None,
        input,
    )
    .await
}

async fn begin(table: &Table, page: &Element) -> Value {
    gm(
        table,
        json!({"action":"fog","operation":"begin","id":page.meta.id,"baseVersion":page.version}),
    )
    .await
    .unwrap()
}

fn draft(page: &Element, edit: &Value, revealed: Value) -> Value {
    json!({"action":"fog","operation":"apply","id":page.meta.id,"baseVersion":page.version,"imageDigest":edit["imageDigest"],"token":edit["token"],"revealed":revealed})
}

async fn apply(table: &Table, page: &Element, revealed: Value) -> Element {
    let session = begin(table, page).await;
    let result = gm(table, draft(page, &session, revealed)).await.unwrap();
    serde_json::from_value(result["element"].clone()).unwrap()
}

async fn fetch(table: &Table, token: &str, url: &str) -> reqwest::Response {
    table
        .http
        .get(format!("{}/api/{url}", table.origin))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
}

fn pixels(bytes: &[u8]) {
    let image = image::load_from_memory(bytes).unwrap().to_rgb8();
    assert_eq!(image.get_pixel(10, 10).0, [255, 0, 0]);
    assert_eq!(image.get_pixel(25, 25).0, [16, 18, 24]);
    assert_eq!(image.get_pixel(90, 20).0, [16, 18, 24]);
    assert!(image.pixels().all(|p| p[2] < 80));
}

/// Optional cross-process check of the actual /screen page and GM API.
/// An in-memory, paired fixture seat is passed to Node over stdin. It is
/// never given to a display, saved in the campaign or logged.
#[tokio::test]
#[ignore = "requires node, playwright-core and a local Chromium browser"]
async fn browser_display_walkthrough() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let table = plain_table().await;
    let seat = table.seat("Fixture GM").await;
    table.pair(&seat.token, "Fixture GM", true);
    let page = apply(&table, &map(&table, true), left()).await;
    let mut scene = sample();
    scene["items"][0] = json!({"id":Uuid::new_v4().to_string(),"kind":"map","sourceId":page.meta.id,
        "annotations":false,"rect":[0,0,1,1],"fit":"contain"});
    let fixture = json!({
        "origin":table.origin, "token":seat.token, "code":table.served.code,
        "id":page.meta.id, "baseVersion":page.version, "scene":scene
    });
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/displays.mjs")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(fixture.to_string().as_bytes())
            .unwrap();
        process.wait().unwrap()
    })
    .await
    .unwrap();
    table.close().await;
    assert!(status.success(), "Browser display walkthrough failed");
}

#[tokio::test]
async fn fog_thumbnail_only_renders_saved_public_pixels_while_the_host_is_idle() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let page = apply(&table, &map(&table, true), left()).await;
    let mut scene = sample();
    scene["items"][0] = json!({
        "id":Uuid::new_v4().to_string(), "kind":"map", "sourceId":page.meta.id,
        "rect":[0,0,1,1], "fit":"contain", "annotations":false
    });
    let saved = gm(&table, json!({"action":"save","scene":scene}))
        .await
        .unwrap();
    let request = json!({"action":"thumbnail","id":saved["id"],"revision":saved["revision"]});
    for semaphore in [&state.scene_renders, &state.scene_thumbnails] {
        let _other = semaphore.try_acquire().unwrap();
        assert_eq!(
            gm(&table, request.clone()).await.unwrap_err(),
            "Thumbnail deferred."
        );
        assert!(state.scene_renders.try_acquire().is_ok());
    }
    let reply = gm(&table, request.clone()).await.unwrap();
    let bytes = BASE64_STANDARD
        .decode(reply["data"].as_str().unwrap())
        .unwrap();
    let pixels = image::load_from_memory(&bytes).unwrap().to_rgb8();
    assert!(pixels.pixels().any(|p| p[0] > 200));
    assert!(pixels.pixels().all(|p| p[2] < 80));
    assert_eq!(state.scene_renders.available_permits(), 2);
    let mut stale = request.clone();
    stale["revision"] = json!("stale");
    assert!(gm(&table, stale).await.is_err());
    // Replacing the image alone must prevent reuse of the checked original.
    image::RgbImage::from_pixel(100, 50, image::Rgb([0u8, 0, 255]))
        .save(table._folder.path().join(FILE))
        .unwrap();
    assert!(gm(&table, request).await.is_err());
    table.close().await;
}

#[tokio::test]
async fn invalid_artwork_with_matching_frontmatter_cannot_publish_map_labels() {
    use sha2::{Digest, Sha256};
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let saved = apply(&table, &map(&table, true), left()).await;
    let id = &saved.meta.id;
    let path = table._folder.path().join(&saved.meta.path);
    let original = fs::read_to_string(&path).unwrap();
    assert!(share::shared_element(&state, id, None).unwrap().is_some());
    // An externally edited width still contains the revealed polygon.
    // A metadata-only check would disclose the pin and its label.
    let resized = original.replace("width: 100", "width: 200");
    assert_ne!(resized, original);
    fs::write(&path, resized).unwrap();
    assert!(share::shared_element(&state, id, None).unwrap().is_none());
    let bad = b"not a map image";
    let hash = format!("{:x}", Sha256::digest(bad));
    let declared = saved.meta.extra["fog"]["imageDigest"].as_str().unwrap();
    fs::write(table._folder.path().join(FILE), bad).unwrap();
    fs::write(&path, original.replace(declared, &hash)).unwrap();
    assert!(share::shared_summaries(&state, None).unwrap().is_empty());
    table.close().await;
}

#[tokio::test]
async fn fog_projects_only_verified_pixels_links_and_labels_to_capable_clients() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let original = map(&table, true);
    let map = state.read_element(&original.meta.id).unwrap();
    let id = &map.meta.id;
    let old = table.seat("Legacy").await;
    let capable:JoinResponse=table.http.post(format!("{}/api/join",table.origin))
        .json(&json!({"name":"Viewer","code":table.served.code,"liveProtocol":LIVE_PROTOCOL,"mapFogV1":true}))
        .send().await.unwrap().json().await.unwrap();
    assert!(capable.info.map_fog_v1);
    let seat = &capable.token;
    let session = begin(&table, &map).await;
    let mut request = draft(&map, &session, left());
    request["operation"] = json!("preview");
    let preview = gm(&table, request.clone()).await.unwrap();
    pixels(
        &BASE64_STANDARD
            .decode(preview["data"].as_str().unwrap())
            .unwrap(),
    );
    assert_eq!(preview["annotations"]["pins"].as_array().unwrap().len(), 1);
    assert_eq!(state.read_element(id).unwrap().version, map.version);
    request["operation"] = json!("apply");
    let result = gm(&table, request).await.unwrap();
    let saved: Element = serde_json::from_value(result["element"].clone()).unwrap();
    assert_eq!(saved.meta.extra["shared"], false);
    assert_eq!(saved.meta.extra["fog"]["published"], true);
    assert_eq!(saved.meta.extra["unknown"], "secret field");
    assert_eq!(map.body, saved.body);
    let old_list: Vec<Value> = fetch(&table, &old.token, "elements")
        .await
        .json()
        .await
        .unwrap();
    assert!(old_list.is_empty());
    let element = format!("elements/{id}");
    assert_eq!(fetch(&table, &old.token, &element).await.status(), 404);
    let public: Value = fetch(&table, seat, &element).await.json().await.unwrap();
    let text = public.to_string();
    for hidden in [
        "imageDigest",
        "revealed\":",
        "secret field",
        "Trap",
        "Secret",
        "Private route",
        "Crosses hole",
        "Crosses edge",
        "Corrupt",
        "hiddenMarks",
        "Vault",
        "portrait",
        "assets/maps/",
        "Hidden",
    ] {
        assert!(!text.contains(hidden), "{text}");
    }
    assert_eq!(public["pins"][0]["label"], "Gate");
    assert!(text.contains("Welcome"));
    let image = public["image"].as_str().unwrap();
    assert!(image.starts_with(share::fog::PREFIX));
    let asset = format!("assets/{image}");
    assert_eq!(fetch(&table, &old.token, &asset).await.status(), 404);
    assert_eq!(
        fetch(&table, seat, &format!("assets/{FILE}"))
            .await
            .status(),
        404
    );
    let response = fetch(&table, seat, &asset).await;
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    pixels(&response.bytes().await.unwrap());
    pixels(&preview_asset(&state, image, None).map_err(|e| e.1).unwrap());
    let item = json!({"id":Uuid::new_v4().to_string(),"kind":"map","sourceId":id,"annotations":true,"rect":[0,0,1,1],"fit":"contain"});
    let readiness = gm(&table, json!({"action":"checkLayer","item":item}))
        .await
        .unwrap();
    assert_eq!(readiness, json!({"wholeBody":false}));
    let layer = gm(&table, json!({"action":"layer","item":item}))
        .await
        .unwrap();
    pixels(
        &BASE64_STANDARD
            .decode(layer["data"].as_str().unwrap())
            .unwrap(),
    );
    assert!(!layer["annotations"].to_string().contains("Secret"));
    assert_eq!(
        layer["hiddenMarks"],
        json!({
            "unshared":{"pin":1}, "link":{"pin":1},
            "fog":{"pin":1,"route":2,"territory":1}, "invalid":{"route":1}
        })
    );
    assert!(preview.get("hiddenMarks").is_none());
    // Both protected map views and the scene inspector must agree. A road
    // crossing a masked edge is never made public by scene clipping.
    for group in ["routes", "territories"] {
        assert_eq!(public[group], preview["annotations"][group]);
        assert_eq!(public[group].as_array().unwrap().len(), 1);
        let projected = layer["annotations"][group].as_array().unwrap();
        assert_eq!(projected.len(), 1);
        assert_eq!(projected[0]["color"], public[group][0]["color"]);
        let actual = projected[0]["points"].as_array().unwrap();
        let expected = public[group][0]["points"].as_array().unwrap();
        assert_eq!(actual.len(), expected.len());
        for (a, b) in actual.iter().zip(expected) {
            assert_eq!(a["x"].as_f64(), b["x"].as_f64());
            assert_eq!(a["y"].as_f64(), b["y"].as_f64());
        }
    }
    assert_eq!(layer["navigation"]["route:0"]["label"], "West road");
    assert_eq!(layer["annotations"]["territories"][0]["label"], "Forest");
    let on_disk = table._folder.path().join(FILE);
    let source = fs::read(&on_disk).unwrap();
    let epoch = state.version();
    fs::write(&on_disk, b"new art").unwrap();
    state.refresh_table().unwrap();
    assert!(state.version() > epoch);
    assert!(
        gm(&table, json!({"action":"checkLayer","item":item}))
            .await
            .is_err()
    );
    assert_eq!(fetch(&table, seat, &asset).await.status(), 404);
    assert_eq!(fetch(&table, seat, &element).await.status(), 404);
    fs::write(&on_disk, source).unwrap();
    let restored = AppState::default();
    restored
        .open_campaign(table._folder.path().to_string_lossy().into_owned())
        .unwrap();
    pixels(
        &preview_asset(&restored, image, None)
            .map_err(|e| e.1)
            .unwrap(),
    );
    let covered = apply(&table, &saved, json!([])).await;
    assert_eq!(fetch(&table, seat, &asset).await.status(), 404);
    let result=gm(&table,json!({"action":"fog","operation":"audience","id":id,"baseVersion":covered.version,"audience":["p1"]})).await.unwrap();
    assert_eq!(fetch(&table, seat, &element).await.status(), 404);
    let viewer = share::Viewer {
        name: "Ria",
        player_id: Some("p1"),
    };
    assert!(
        share::shared_element(&state, id, Some(&viewer))
            .unwrap()
            .is_some()
    );
    assert!(share::shared_element(&state, id, None).unwrap().is_none());
    assert_eq!(result["element"]["shared"], false);
    table.close().await;
}

#[tokio::test]
async fn fog_draft_survives_errors_and_blocks_conflicting_writes_and_aliases() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let page = map(&table, false);
    let id = &page.meta.id;
    let session = begin(&table, &page).await;
    let bad = draft(
        &page,
        &session,
        json!([{"outer":[[10,10],[0,0],[10,0],[0,10]]}]),
    );
    assert!(gm(&table, bad).await.is_err());
    let mut fields = page.meta.extra.clone();
    fields.insert("shared".into(), json!(true));
    let save = |base: &Element, extra| {
        state.save_element(SaveElementInput {
            id: id.clone(),
            name: "Fort".into(),
            body: base.body.clone(),
            tags: vec![],
            extra: Some(extra),
            base_version: Some(base.version.clone()),
        })
    };
    assert!(save(&page, fields.clone()).is_err());
    let next = |operation: &str| json!({"action":"fog","operation":operation,"id":id,"baseVersion":page.version});
    assert!(gm(&table, next("begin")).await.is_err());
    assert!(gm(&table, next("publish")).await.is_err());
    let alias = "assets/maps/copy.png";
    fs::copy(
        table._folder.path().join(FILE),
        table._folder.path().join(alias),
    )
    .unwrap();
    let portrait = state
        .create_element(
            "character",
            "Alias",
            Some(serde_json::from_value(json!({"shared":true,"portrait":alias})).unwrap()),
        )
        .unwrap();
    assert!(
        gm(&table, draft(&page, &session, left()))
            .await
            .unwrap_err()
            .contains("Another shared")
    );
    state.delete_element(&portrait.meta.id).unwrap();
    let result = gm(&table, draft(&page, &session, left())).await.unwrap();
    let private: Element = serde_json::from_value(result["element"].clone()).unwrap();
    assert_eq!(private.meta.extra["fog"]["published"], false);
    assert!(save(&private, fields).is_err());
    let result=gm(&table,json!({"action":"fog","operation":"publish","id":id,"baseVersion":private.version,"audience":[]})).await.unwrap();
    let revision = result["element"]["version"].as_str().unwrap();
    assert!(state.restore_element(&portrait.meta.id).is_err());
    assert!(
        state
            .create_element(
                "document",
                "Alias",
                Some(serde_json::from_value(json!({"shared":true,"file":alias})).unwrap())
            )
            .is_err()
    );
    let external = state.create_element("document", "Copy", None).unwrap();
    let file = table._folder.path().join(&external.meta.path);
    let doc = fs::read_to_string(&file).unwrap();
    fs::write(
        file,
        doc.replacen(
            "---\n",
            &format!("---\nshared: true\nfile: {alias}\nportrait: {alias}\n"),
            1,
        ),
    )
    .unwrap();
    assert!(
        !share::shared_asset_paths(&state, None)
            .unwrap()
            .contains(alias)
    );
    assert_eq!(preview_asset(&state, alias, None).unwrap_err().0, 404);
    fs::remove_file(table._folder.path().join(FILE)).unwrap();
    assert!(
        !share::shared_asset_paths(&state, None)
            .unwrap()
            .contains(alias)
    );
    let other = state.change_element_kind(id, "location", revision).unwrap();
    assert_eq!(other.meta.extra["fog"]["published"], false);
    assert!(share::shared_element(&state, id, None).unwrap().is_none());
    let map = state
        .change_element_kind(id, "map", &other.version)
        .unwrap();
    assert_eq!(map.meta.extra["fog"]["published"], false);
    table.close().await;
}

#[tokio::test]
async fn only_apply_refreshes_the_confirmed_framing_and_concurrent_blank_wins() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let page = map(&table, true);
    let host = &table.served;
    let a = pair_display(host, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    for (target, token, x) in [(1, &a, 0.25), (2, &b, 0.75)] {
        poll_media(&table, token, None).await;
        let mut scene = sample();
        scene["items"][0] = json!({"id":Uuid::new_v4().to_string(),"kind":"map","sourceId":page.meta.id,"rect":[0,0,1,1],"fit":"contain","view":{"center":[x,0.5],"zoom":2}});
        let (show, _) = review(&table, &scene, target).await;
        command(host, show).await.unwrap();
        paint(&table, target.into(), token).await;
    }
    let edit = begin(&table, &page).await;
    let result = gm(&table, draft(&page, &edit, left())).await.unwrap();
    assert_eq!(result["updated"], 2);
    for (target, token, x) in [(1, &a, 0.25), (2, &b, 0.75)] {
        let receipt = paint(&table, target, token).await;
        let bytes = frame(&table, token, &receipt).await.bytes().await.unwrap();
        let output = image::load_from_memory(&bytes).unwrap().to_rgb8();
        assert!(!output.pixels().any(|p| p[2] > 100));
        assert_eq!(output.pixels().any(|p| p[0] > 200), target == 1);
        let copy = command(host, json!({"action":"readLive","target":target}))
            .await
            .unwrap();
        assert_eq!(copy["live"]["items"][0]["view"]["center"][0], x);
    }
    let saved = state.read_element(&page.meta.id).unwrap();
    let draft = draft(&saved, &begin(&table, &saved).await, json!([]));
    let mut changes = state.changes();
    let interrupt = async {
        tokio::time::timeout(Duration::from_secs(6), changes.changed())
            .await
            .unwrap()
            .unwrap();
        command(host, json!({"action":"blank","target":1}))
            .await
            .unwrap();
    };
    let (commit, ()) = tokio::join!(gm(&table, draft), interrupt);
    commit.unwrap();
    assert_eq!(poll_media(&table, &a, None).await["state"], "blank");
    paint(&table, 2, &b).await;
    // A private edit to the source is not an authorised reveal.
    let latest = state.read_element(&page.meta.id).unwrap();
    state
        .save_element(SaveElementInput {
            id: latest.meta.id,
            name: "Renamed".into(),
            body: latest.body,
            tags: vec![],
            extra: None,
            base_version: Some(latest.version),
        })
        .unwrap();
    assert_eq!(poll_media(&table, &b, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn fog_replacement_and_disable_never_expose_the_original() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let original = map(&table, true);
    let first = apply(&table, &original, left()).await;
    let edit = begin(&table, &first).await;
    let path = table._folder.path().join(FILE);
    image::RgbImage::from_pixel(100, 50, image::Rgb([30u8, 70, 90]))
        .save(&path)
        .unwrap();
    assert!(gm(&table, draft(&first, &edit, left())).await.is_err());
    let mut discard = draft(&first, &edit, left());
    discard["operation"] = json!("discard");
    gm(&table, discard).await.unwrap();
    assert!(share::shared_summaries(&state, None).unwrap().is_empty());
    let changed = begin(&table, &first).await;
    assert_eq!(changed["needsReset"], true);
    assert_eq!(changed["revealed"], json!([]));
    let mut reset = draft(&first, &changed, left());
    reset["operation"] = json!("reset");
    let result = gm(&table, reset).await.unwrap();
    assert_eq!(result["element"]["fog"]["revealed"], json!([]));
    assert_eq!(
        result["element"]["fog"]["imageDigest"],
        changed["imageDigest"]
    );
    let current = state.read_element(&first.meta.id).unwrap();
    let edit = begin(&table, &current).await;
    let mut disable = draft(&current, &edit, json!([]));
    disable["operation"] = json!("disable");
    let result = gm(&table, disable).await.unwrap();
    assert!(result["element"].get("fog").is_none());
    assert_eq!(result["element"]["shared"], false);
    assert!(share::shared_summaries(&state, None).unwrap().is_empty());
    table.close().await;
}
