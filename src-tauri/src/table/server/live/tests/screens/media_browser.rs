//! Run the actual screen page against a temporary campaign with two
//! independent display sessions. Use a generated movie and the bundled audio.
use super::*;
use crate::storage::scenes::{self, clips};
use std::io::Write;
use std::process::{Command, Stdio};
use uuid::Uuid;

fn movie_scene(table: &Table) -> Value {
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("private-original.mp4");
    let result = clips::test_ffmpeg()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=30:duration=26",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=26",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ])
        .arg(&source)
        .status()
        .unwrap();
    assert!(result.success());
    let file = clips::import(&state, &campaign, &source, None, |_| Ok(())).unwrap();
    let id = file["id"].as_str().unwrap();
    let library = scenes::command(&state, json!({"action":"list","sceneVersion":3})).unwrap();
    let rev = library["clips"][0]["revision"].as_str().unwrap();
    let cut = clips::prepare(&state, &campaign, id, rev, 1000, 25000, Some(0)).unwrap();
    let cut_id = cut["id"].as_str().unwrap();
    assert_eq!(cut["approved"], true);

    // Two solid halves let Chromium prove that a live pan actually painted.
    let image = "assets/maps/bay.png";
    let path = table._folder.path().join(image);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_fn(160, 90, |x, _| {
        image::Rgb(if x < 80 { [255, 0, 0] } else { [0, 0, 255] })
    })
    .save(path)
    .unwrap();
    let map = state
        .create_element(
            "map",
            "Bay",
            Some(
                serde_json::from_value(json!({
                    "image":image,"width":160,"height":90,"shared":true
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let scene = json!({
        "name":"Bay","version":3,"canvas":[16,9],"order":1,"notes":"GM notes",
        "items":[{"id":Uuid::new_v4().to_string(),"kind":"map","sourceId":map.meta.id,
            "rect":[0,0,1,1],"fit":"contain","view":{"zoom":2,"center":[0.25,0.5]}}],
        "tracks":[{"id":Uuid::new_v4().to_string(),"clipId":id,"cutId":cut_id,"name":"GM cue","kind":"video",
            "level":0.2,"pan":0.0,"muted":false,"manual":false,"loop":false,"fadeInMs":0,"fadeOutMs":0,"delayMs":0,
            "video":{"rect":[0,0,0.4,0.4],"fit":"contain","hidden":false,"locked":false,"rate":1,
                "posterMs":0,"end":"hold","audio":true}}]
    });
    scenes::command(
        &state,
        json!({"action":"save","sceneVersion":3,"scene":scene}),
    )
    .unwrap()
}

#[tokio::test]
#[ignore = "requires local FFmpeg, node, playwright-core and Chromium with H.264/AAC support"]
async fn browser_media_walkthrough() {
    let table = plain_table().await;
    let scene = movie_scene(&table);
    let encounter = table
        .app
        .state::<AppState>()
        .create_element(
            "encounter",
            "Harbour watch",
            Some(
                serde_json::from_value(json!({
                    "shared":true,"status":"running","round":1,"turn":0,
                    "combatants":[
                        {"id":"mira","name":"Mira","showOnScreen":true},
                        {"id":"guide","name":"Guide","showOnScreen":true},
                        {"id":"warden","name":"Warden","showOnScreen":true}
                    ]
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let seat = table.seat("Fixture GM").await;
    table.pair(&seat.token, "Fixture GM", true);
    let library = scenes::command(
        &table.app.state::<AppState>(),
        json!({"action":"list","sceneVersion":3}),
    )
    .unwrap();
    let fixture = json!({
        "builtInSounds":library["builtInSounds"],
        "scene":scene,"origin":table.origin,"token":seat.token,"code":table.served.code,
        "encounter":{
            "id":encounter.meta.id,"name":encounter.meta.name,"tags":encounter.meta.tags,
            "body":encounter.body,"extra":encounter.meta.extra,"baseVersion":encounter.version
        }
    });
    let status = tokio::task::spawn_blocking(move || {
        let mut process = Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .arg("../tests/browser/media-displays.mjs")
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
    assert!(status.success(), "Browser media walkthrough failed");
}
