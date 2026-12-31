use super::*;
mod joining;
#[cfg(desktop)]
mod media_browser;
mod pictures;
#[cfg(desktop)]
mod playback;
mod relations;

// All normal fixture calls use a current client. Keep explicitly supplied
// stale revisions intact when testing rejection.
fn playback_input(mut input: Value) -> Value {
    if input.get("target").is_none() {
        input["target"] = json!(1);
    }
    if input.get("playbackRevision").is_none() {
        input["playbackRevision"] = json!(crate::table::PLAYBACK_REVISION);
    }
    input
}

async fn command(s: &Served<tauri::test::MockRuntime>, mut input: Value) -> Result<Value, String> {
    let send = |command| {
        screen::control(
            s.app.clone(),
            s.screen.clone(),
            None,
            serde_json::from_value(playback_input(command)).unwrap(),
        )
    };
    // Target revisions are independent. Preserve explicitly supplied versions
    // so a delayed command can be exercised with its original approval.
    if input["action"] != "status" && input.get("revision").is_none() {
        let mut query = json!({"action":"status"});
        if let Some(target) = input.get("target") {
            query["target"] = target.clone();
        }
        let status = json!(send(query).await?);
        // Live playback commands name the Show, including any silent TVs.
        // Keep explicitly supplied IDs intact for stale-command tests.
        if input["action"] == "playback" && input.get("presentationId").is_none() {
            let recipient = if input["target"] == 0 {
                status["screens"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|s| s["playback"]["id"] == input["playback"]["id"])
                    .unwrap_or(&status)
            } else {
                &status
            };
            input["presentationId"] = recipient["presentationId"].clone();
        }
        input["epoch"] = status["epoch"].clone();
        input["revision"] = status["revision"].clone();
    }
    send(input).await.map(|v| json!(v))
}

async fn request(
    http: &reqwest::Client,
    origin: &str,
    path: &str,
    token: &str,
    body: Value,
) -> reqwest::Response {
    http.post(format!("{origin}/api/screen/v3/{path}"))
        .header(header::ORIGIN, origin)
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .unwrap()
}

/// Ends a test that hangs. It says nothing about how fast the host is: a busy
/// machine can take many seconds for what is usually done at once.
const PATIENCE: Duration = Duration::from_secs(60);

/// Ask what to show, as a TV does. On a busy host a newer picture can overtake
/// the reply. The TV then takes back its receipt and asks again.
async fn ask(table: &Table, token: &str, mut body: Value) -> Value {
    let asking = async {
        loop {
            let reply = request(&table.http, &table.origin, "poll", token, body.clone()).await;
            if reply.status() != StatusCode::CONFLICT {
                break read(reply).await;
            }
            body["ack"] = Value::Null;
        }
    };
    tokio::time::timeout(PATIENCE, asking)
        .await
        .expect("the TV never got an answer")
}

/// Send a cue as a GM does. The host only takes one that is a few seconds old
/// at most, so press again when it was too busy. `press` reads its clock anew.
async fn until_in_time(press: impl AsyncFn() -> Result<Value, String>) -> Result<Value, String> {
    for _ in 0..10 {
        match press().await {
            Err(error) if error.starts_with("The visual request expired.") => {}
            reply => return reply,
        }
    }
    press().await
}

async fn read(response: reqwest::Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    response.json().await.unwrap()
}

pub(super) async fn pair_display(
    s: &Served<tauri::test::MockRuntime>,
    http: &reqwest::Client,
    origin: &str,
) -> String {
    for path in ["/screen", "/screen/"] {
        let response = http.get(format!("{origin}{path}")).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let csp = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(csp.contains("script-src 'sha256-") && !csp.contains("unsafe-inline"));
        assert!(csp.contains("media-src blob:"));
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let html = response.text().await.unwrap();
        assert!(html.contains("function createDisplay("));
        assert!(html.contains("function createDisplayMarks("));
        assert!(html.contains("function createPlayback("));
        assert!(
            !html
                .lines()
                .any(|line| line.trim_start().starts_with("import ")),
            "The LAN display has an unresolved module import"
        );
        assert!(html.contains("function createSoundTest("));
        assert!(html.contains("function createVisualCues("));
        assert!(!html.contains("./screen-cues.js"));
        assert!(html.contains("async function openPieces("));
        assert!(!html.contains("./screen-pieces.js"));
        assert!(html.contains("const screenEffects ="));
        assert!(!html.contains("./screen-effects.js"));
        assert!(html.contains("function particleField("));
        assert!(!html.contains("./screen-particles.js"));
        assert_eq!(html.matches("function mistTexture(").count(), 1);
        assert!(html.contains("const weatherDrawings ="));
        assert!(!html.contains("./screen-weather.js"));
        assert!(html.contains("function createWeatherCanvas("));
        assert!(!html.contains("./screen-shaders.js"));
        assert!(html.contains("const visualCatalogue ="));
        assert!(!html.contains("../visual-presets.json"));
        assert!(!html.contains("./screen-sound.js"));
        assert!(html.contains("function fadeGain("));
        assert!(!html.contains("./playback-gain.js"));
        assert!(html.contains("const videoProfiles ="));
        assert!(!html.contains("./video-profiles.js"));
    }
    let pair = |code: &str| request(http, origin, "pair", "", json!({"code":code}));
    assert_eq!(pair(&s.code).await.status(), StatusCode::FORBIDDEN);
    command(s, json!({"action":"open"})).await.unwrap();
    assert_eq!(pair("000000").await.status(), StatusCode::FORBIDDEN);
    let paired = read(pair(&s.code).await).await;
    let token = paired["token"].as_str().unwrap();
    let pending = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(pending["phase"], "pending");
    assert_eq!(pending["phrase"], paired["phrase"]);
    assert_eq!(pair(&s.code).await.status(), StatusCode::FORBIDDEN);
    let frame = read(request(http, origin, "poll", token, json!({"pages":1})).await).await;
    assert_eq!(frame["state"], "pending");
    assert!(frame.get("text").is_none());
    assert!(s.players.lock().unwrap().is_empty());
    assert!(authorize(s, token, false).is_err());
    command(s, json!({"action":"allow"})).await.unwrap();
    let frame = read(request(http, origin, "poll", token, json!({"pages":1})).await).await;
    assert_eq!(frame["state"], "blank");
    token.to_owned()
}

#[tokio::test]
async fn installed_screen_pairs_without_a_seat_and_confirms_the_approved_png() {
    use crate::table::receiver::{Action, Receiver};

    fn json_body(bytes: Vec<u8>) -> Value {
        assert_eq!(&bytes[..7], &[0, 200, 0, 0, 0, 0, 0]);
        serde_json::from_slice(&bytes[7..]).unwrap()
    }

    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    let address = format!("{}/screen", table.origin);
    let tv = Receiver::default();
    let pair = || tv.request(&address, &[], Action::Pair, json!({"code":s.code}), None);
    let closed = pair().await.unwrap();
    assert_eq!(u16::from_be_bytes([closed[0], closed[1]]), 403);
    command(s, json!({"action":"open"})).await.unwrap();
    let paired = json_body(pair().await.unwrap());
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(paired["phrase"], status["phrase"]);
    let token = paired["token"].as_str().unwrap();
    assert!(s.players.lock().unwrap().is_empty());
    assert!(authorize(s, token, false).is_err());
    let post = |action, body| tv.request(&address, &[], action, body, Some(token));
    let poll = || {
        post(
            Action::Poll,
            json!({"pages":1,"dimensions":[1280,720],"inlineFrame":true}),
        )
    };
    assert_eq!(json_body(poll().await.unwrap())["state"], "pending");
    command(s, json!({"action":"allow"})).await.unwrap();
    assert_eq!(json_body(poll().await.unwrap())["state"], "blank");

    let scene = json!({
        "name":"Private draft","version":crate::storage::scenes::LATEST_SCENE_VERSION,"canvas":[16,9],"order":1,"notes":"secret",
        "items":[{"id":uuid::Uuid::new_v4().to_string(),"kind":"text","text":"Dawn","rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()}]
    });
    let preview = command(s, json!({"action":"preview","scene":scene}))
        .await
        .unwrap();
    command(
        s,
        json!({"action":"show","scene":scene,"proof":preview["preview"]["proof"]}),
    )
    .await
    .unwrap();
    let picture = poll().await.unwrap();
    assert_eq!(&picture[..3], &[0, 200, 1]);
    let offset = 7 + u32::from_be_bytes(picture[3..7].try_into().unwrap()) as usize;
    let frame: Value = serde_json::from_slice(&picture[7..offset]).unwrap();
    assert_eq!(frame["state"], "present");
    assert_eq!(&picture[offset..offset + 8], b"\x89PNG\r\n\x1a\n");
    let confirm = || {
        post(
            Action::Frame,
            json!({"frame":frame["frame"],"revision":frame["revision"],"confirm":true}),
        )
    };
    assert_eq!(json_body(confirm().await.unwrap()), json!({"valid":true}));
    command(s, json!({"action":"blank"})).await.unwrap();
    let stale = confirm().await.unwrap();
    assert_eq!(u16::from_be_bytes([stale[0], stale[1]]), 409);
    table.close().await;
}

async fn pending_display(table: &Table, target: u8) -> String {
    let s = &table.served;
    command(s, json!({"action":"open","target":target}))
        .await
        .unwrap();
    let paired = read(
        request(
            &table.http,
            &table.origin,
            "pair",
            "",
            json!({"code":s.code}),
        )
        .await,
    )
    .await;
    let pending = command(s, json!({"action":"status","target":target}))
        .await
        .unwrap();
    assert_eq!(pending["target"], target);
    assert_eq!(pending["phase"], "pending");
    assert_eq!(pending["phrase"], paired["phrase"]);
    paired["token"].as_str().unwrap().to_owned()
}

// The first TV is paired outright; the second is paired and then allowed.
async fn two_displays(table: &Table) -> (String, String) {
    let s = &table.served;
    let first = pair_display(s, &table.http, &table.origin).await;
    let second = pending_display(table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    (first, second)
}

async fn tv_frame(table: &Table, token: &str) -> Value {
    ask(table, token, json!({"pages":1})).await
}

async fn prepare_show(table: &Table, target: u8, message: &str) -> Value {
    let status = command(
        &table.served,
        json!({"action":"preview","target":target,"message":message}),
    )
    .await
    .unwrap();
    assert_eq!(status["target"], target);
    assert_eq!(status["preview"]["text"], message);
    json!({
        "action":"show", "target":target, "message":message, "proof":status["preview"]["proof"],
        "epoch":status["epoch"], "revision":status["revision"]
    })
}

#[tokio::test]
async fn leaving_releases_only_the_authenticated_tv_even_after_slot_reuse() {
    let table = plain_table().await;
    let s = &table.served;
    let first = pair_display(s, &table.http, &table.origin).await;
    let leave = |token| {
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"leave":true,"target":1}),
        )
    };
    let pending = pending_display(&table, 2).await;
    let retired = read(leave(&pending).await).await;
    assert_eq!(retired["state"], "closed");
    let second = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    assert_eq!(read(leave(&pending).await).await, retired);
    assert_eq!(tv_frame(&table, &second).await["state"], "blank");
    assert_eq!(read(leave(&second).await).await["state"], "closed");
    let status = command(s, json!({"action":"status","target":2}))
        .await
        .unwrap();
    assert_eq!(status["phase"], "idle");
    assert_eq!(status["screens"].as_array().unwrap().len(), 1);
    assert_eq!(tv_frame(&table, &first).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn pairing_and_controlling_another_tv_leaves_the_first_tv_alone() {
    let table = plain_table().await;
    let s = &table.served;
    let first = pair_display(s, &table.http, &table.origin).await;
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(status["target"], 1);
    command(s, prepare_show(&table, 1, "River").await)
        .await
        .unwrap();
    let river = tv_frame(&table, &first).await;
    assert_eq!(river["text"], "River");

    let second = pending_display(&table, 2).await;
    assert_ne!(first, second);
    assert!(
        command(s, json!({"action":"open","target":3}))
            .await
            .is_err()
    );
    assert_eq!(tv_frame(&table, &second).await["state"], "pending");
    let status = command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    assert_eq!(status["screens"].as_array().unwrap().len(), 2);
    assert!(!status.to_string().contains(&first));
    assert!(!status.to_string().contains(&second));
    assert_eq!(tv_frame(&table, &second).await["state"], "blank");
    command(s, prepare_show(&table, 2, "Wharf").await)
        .await
        .unwrap();
    assert_eq!(tv_frame(&table, &second).await["text"], "Wharf");
    let group = command(s, json!({"action":"status","target":0}))
        .await
        .unwrap();
    // Both titles are "Quick message", but the contents differ.
    assert_eq!(group["title"], "Different items");
    // A display cannot adopt another TV's identity by supplying a GM target.
    let spoof = request(
        &table.http,
        &table.origin,
        "poll",
        &first,
        json!({"pages":1,"target":2}),
    )
    .await;
    assert_eq!(read(spoof).await, river);

    command(s, json!({"action":"blank","target":2}))
        .await
        .unwrap();
    assert_eq!(tv_frame(&table, &second).await["state"], "blank");
    let delayed = prepare_show(&table, 2, "Old approval").await;
    command(s, json!({"action":"disconnect","target":2}))
        .await
        .unwrap();
    let closed = tv_frame(&table, &second).await;
    assert_eq!(closed["state"], "closed");
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            &second,
            json!({"ack":closed["revision"],"pages":1}),
        )
        .await,
    )
    .await;
    let retired = tv_frame(&table, &second).await;
    let replacement = pending_display(&table, 2).await;
    assert_ne!(replacement, second);
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    assert!(command(s, delayed).await.is_err());
    assert_eq!(tv_frame(&table, &replacement).await["state"], "blank");
    assert_eq!(retired["state"], "closed");
    assert_eq!(tv_frame(&table, &second).await, retired);
    assert_eq!(tv_frame(&table, &first).await, river);
    table.close().await;
}

#[tokio::test]
async fn all_screens_approval_is_bound_to_the_reviewed_set_of_approved_tvs() {
    let table = plain_table().await;
    let s = &table.served;
    let first = pair_display(s, &table.http, &table.origin).await;
    // The group and the first TV can have identical revisions. A preview
    // for one target still cannot be used for the other.
    let mut retargeted = prepare_show(&table, 0, "Group only").await;
    retargeted["target"] = json!(1);
    assert!(command(s, retargeted).await.is_err());
    let second = pending_display(&table, 2).await;
    let approved = prepare_show(&table, 0, "Before approval").await;
    command(s, approved).await.unwrap();
    assert_eq!(tv_frame(&table, &first).await["text"], "Before approval");
    let pending = tv_frame(&table, &second).await;
    assert_eq!(pending["state"], "pending");
    assert!(pending.get("text").is_none());

    let delayed = prepare_show(&table, 0, "Old audience").await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    assert!(command(s, delayed.clone()).await.is_err());
    let old_blank = json!({
        "action":"blank","target":0,
        "epoch":delayed["epoch"],"revision":delayed["revision"]
    });
    assert!(command(s, old_blank).await.is_err());
    // Refreshing only the group revision cannot extend the old proof.
    let replay =
        json!({"action":"show","target":0,"message":delayed["message"],"proof":delayed["proof"]});
    assert!(command(s, replay).await.is_err());
    assert_eq!(tv_frame(&table, &first).await["text"], "Before approval");
    assert_eq!(tv_frame(&table, &second).await["state"], "blank");
    assert!(
        command(s, json!({"action":"disconnect","target":0}))
            .await
            .is_err()
    );
    table.close().await;
}

#[tokio::test]
async fn sound_test_wakes_blank_polls_and_only_serves_the_current_test() {
    let table = plain_table().await;
    let s = &table.served;
    let (first, second) = two_displays(&table).await;
    let poll = |token, ack: Value| {
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"ack":ack,"soundTest":{"supported":true}}),
        )
    };
    let a = read(poll(&first, Value::Null).await).await;
    let b = read(poll(&second, Value::Null).await).await;
    let test = || command(s, json!({"action":"testSound","target":0}));
    // Advertising support is not a confirmed blank.
    assert!(test().await.is_err());
    let start = async {
        loop {
            let status = command(s, json!({"action":"status","target":0}))
                .await
                .unwrap();
            if status["display"] == "blank" {
                break test().await.unwrap();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let (a, b, started) = tokio::time::timeout(PATIENCE, async {
        tokio::join!(
            poll(&first, a["revision"].clone()),
            poll(&second, b["revision"].clone()),
            start
        )
    })
    .await
    .expect("the screens never got the sound test");
    assert_eq!(started["display"], "blank");
    let a = read(a).await;
    let b = read(b).await;
    for (i, frame) in [&a, &b].into_iter().enumerate() {
        assert_eq!(frame["state"], "blank");
        assert_eq!(frame["soundTest"], true);
        assert_eq!(frame["revision"], started["screens"][i]["revision"]);
        assert_eq!(started["screens"][i]["soundTest"], "buffering");
    }
    let segment = |token, frame: &Value, index: u8| {
        request(
            &table.http,
            &table.origin,
            "segment",
            token,
            json!({"revision":frame["revision"],"index":index}),
        )
    };
    let clip = segment(&first, &a, 7).await;
    assert_eq!(clip.status(), StatusCode::OK);
    assert_eq!(clip.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(clip.headers()[header::CONTENT_TYPE], "audio/mpeg");
    let delay: i64 = clip.headers()["x-screen-start"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((-7680..=1500).contains(&delay));
    assert_eq!(
        &clip.bytes().await.unwrap()[..],
        include_bytes!("../../../../../web/click.mp3")
    );
    assert_eq!(segment(&first, &a, 8).await.status(), StatusCode::CONFLICT);
    assert!(!segment("not-a-display", &a, 0).await.status().is_success());
    let denied = table
        .http
        .post(format!("{}/api/screen/v3/segment", table.origin))
        .header(header::ORIGIN, "http://elsewhere.local")
        .bearer_auth(&first)
        .json(&json!({"revision":a["revision"],"index":0}))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);

    command(s, json!({"action":"blank"})).await.unwrap();
    assert_eq!(segment(&first, &a, 0).await.status(), StatusCode::CONFLICT);
    assert_eq!(segment(&second, &b, 0).await.status(), StatusCode::OK);
    command(s, prepare_show(&table, 2, "Wharf").await)
        .await
        .unwrap();
    assert_eq!(segment(&second, &b, 0).await.status(), StatusCode::CONFLICT);
    assert_eq!(tv_frame(&table, &second).await["text"], "Wharf");
    assert!(test().await.is_err());

    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            &first,
            json!({"pages":1,"leave":true}),
        )
        .await,
    )
    .await;
    let replacement = pending_display(&table, 1).await;
    command(s, json!({"action":"allow"})).await.unwrap();
    assert!(!segment(&first, &a, 0).await.status().is_success());
    assert!(!segment(&replacement, &a, 0).await.status().is_success());
    assert!(
        tv_frame(&table, &replacement)
            .await
            .get("soundTest")
            .is_none()
    );
    table.close().await;
}

#[tokio::test]
async fn all_screens_waits_for_individual_receipts_and_blanks_every_tv() {
    let table = plain_table().await;
    let s = &table.served;
    let (first, second) = two_displays(&table).await;
    let shown = command(s, prepare_show(&table, 0, "Together").await)
        .await
        .unwrap();
    assert_eq!(shown["display"], "sending");
    let a = tv_frame(&table, &first).await;
    let b = tv_frame(&table, &second).await;
    assert_eq!(a["text"], "Together");
    assert_eq!(b["text"], "Together");
    let wait_for_receipt = |target: u8| async move {
        tokio::time::timeout(PATIENCE, async {
            loop {
                let status = command(s, json!({"action":"status","target":target}))
                    .await
                    .unwrap();
                if status["display"] == "showing" {
                    break status;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("TV did not acknowledge")
    };
    let first_receipt = request(
        &table.http,
        &table.origin,
        "poll",
        &first,
        json!({"ack":a["revision"],"pages":2}),
    );
    let second_receipt = async {
        assert_eq!(wait_for_receipt(1).await["pages"], 2);
        let group = command(s, json!({"action":"status","target":0}))
            .await
            .unwrap();
        assert_ne!(group["display"], "showing");
        request(
            &table.http,
            &table.origin,
            "poll",
            &second,
            json!({"ack":b["revision"],"pages":4}),
        )
        .await
    };
    let clear = async {
        let group = wait_for_receipt(0).await;
        let screens = group["screens"].as_array().unwrap();
        for (target, pages) in [(1, 2), (2, 4)] {
            let item = screens.iter().find(|v| v["target"] == target).unwrap();
            assert_eq!(item["pages"], pages);
            assert_eq!(item["display"], "showing");
        }
        assert!(
            command(s, json!({"action":"page","target":0,"page":2}))
                .await
                .is_err()
        );
        command(s, json!({"action":"blank","target":0}))
            .await
            .unwrap();
    };
    let (first_response, second_response, ()) = tokio::join!(first_receipt, second_receipt, clear);
    assert_eq!(read(first_response).await["state"], "blank");
    assert_eq!(read(second_response).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn playback_revision_is_checked_before_pairing_or_controlling_any_screen() {
    let table = plain_table().await;
    let host = &table.served;
    let preflight = request(&table.http, &table.origin, "preflight", "", json!({})).await;
    assert_eq!(
        read(preflight).await,
        json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"joinable":false})
    );
    command(host, json!({"action":"open"})).await.unwrap();
    let before = command(host, json!({"action":"status"})).await.unwrap();
    let refused = command(host, json!({"action":"cancel","playbackRevision":0})).await;
    assert!(refused.is_err_and(|msg| msg.contains("Update")));
    for endpoint in ["pair", "v0/pair", "frame", "segment", "media"] {
        let response = table
            .http
            .post(format!("{}/api/screen/{endpoint}", table.origin))
            .header(header::ORIGIN, &table.origin)
            .json(&json!({"code":host.code}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT, "{endpoint}");
        assert!(response.text().await.unwrap().contains("Update"));
    }
    let old_tab = table
        .http
        .post(format!("{}/api/screen/poll", table.origin))
        .header(header::ORIGIN, &table.origin)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(
        read(old_tab).await,
        json!({
            "state":"closed","revision":null,"reason":crate::table::PLAYBACK_UPDATE
        })
    );
    assert!(host.failures.lock().unwrap().is_empty());
    let after = command(host, json!({"action":"status"})).await.unwrap();
    assert_eq!(before["phase"], after["phase"]);
    assert_eq!(before["revision"], after["revision"]);
    let allowed = request(
        &table.http,
        &table.origin,
        "pair",
        "",
        json!({"code":host.code}),
    )
    .await;
    assert_eq!(allowed.status(), StatusCode::OK);
    table.close().await;
}

#[tokio::test]
async fn broadcasts_still_need_a_code_and_mismatched_origins_are_refused() {
    let table = plain_table().await;
    let s = &table.served;
    s.easy.set(true);
    command(s, json!({"action":"open"})).await.unwrap();
    let response = table
        .http
        .post(format!("{}/api/screen/v3/pair", table.origin))
        .header(header::ORIGIN, "http://elsewhere.local")
        .json(&json!({"code":s.code}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    for _ in 0..CODE_ATTEMPTS {
        let response = request(&table.http, &table.origin, "pair", "", json!({"code":""})).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    assert_eq!(
        request(
            &table.http,
            &table.origin,
            "pair",
            "",
            json!({"code":s.code})
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    s.failures.lock().unwrap().clear();
    let pair = read(
        request(
            &table.http,
            &table.origin,
            "pair",
            "",
            json!({"code":s.code}),
        )
        .await,
    )
    .await;
    command(s, json!({"action":"deny"})).await.unwrap();
    let frame = read(
        request(
            &table.http,
            &table.origin,
            "poll",
            pair["token"].as_str().unwrap(),
            json!({"pages":1}),
        )
        .await,
    )
    .await;
    assert_eq!(frame["state"], "closed");
    table.close().await;
}

#[tokio::test]
async fn screen_only_receives_the_reviewed_text_and_rechecks_the_file() {
    use crate::storage::SaveElementInput;
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    let poll = || {
        request(
            &table.http,
            &table.origin,
            "poll",
            &token,
            json!({"pages":1}),
        )
    };
    let campaign = table.app.state::<AppState>();
    let page = campaign.create_element("location", "Ferry", None).unwrap();
    let id = page.meta.id;
    let preview = || command(s, json!({"action":"preview","id":id}));
    assert_eq!(preview().await.unwrap()["preview"]["title"], "Ferry");
    let write = |base: String, shared: bool, body: &str| {
        campaign
            .save_element(SaveElementInput {
                id: id.clone(),
                name: "Ferry".into(),
                tags: vec![],
                body: body.into(),
                extra: Some(serde_json::from_value(json!({"shared":shared})).unwrap()),
                base_version: Some(base),
            })
            .unwrap()
            .version
    };
    let version = write(
        page.version,
        true,
        "GM secret\n## Players know\nMeet at dawn.",
    );
    let old = preview().await.unwrap();
    assert_eq!(read(poll().await).await["state"], "blank");
    let version = write(
        version,
        false,
        "GM secret\n## Players know\nMeet at dusk.\n  ## GM\nSecret",
    );
    let show = |p: Value| {
        command(
            s,
            json!({"action":"show","id":id,"proof":p["preview"]["proof"]}),
        )
    };
    assert!(show(old).await.is_err());
    let approved = preview().await.unwrap();
    assert_eq!(approved["preview"]["text"], "Meet at dusk.");
    let sent = show(approved).await.unwrap();
    assert_eq!(sent["display"], "sending");
    let frame = read(poll().await).await;
    assert_eq!(
        frame,
        json!({"state":"present","title":"Ferry","message":false,"text":"Meet at dusk.","page":1,"revision":sent["revision"]})
    );
    assert!(s.spotlight.borrow().element.is_none());
    assert!(
        share::shared_element(&campaign, &id, None)
            .unwrap()
            .is_none()
    );
    let version = write(
        version,
        true,
        "GM secret\n## Players know\nMeet at dusk.\n  ## GM\nSecret",
    );
    assert_eq!(read(poll().await).await, frame);
    write(version, false, "The secret.");
    assert_eq!(read(poll().await).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn a_text_only_screen_can_preview_a_plain_clue_with_the_same_checks_as_scene_text() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    let preview = |message: &str| command(s, json!({"action":"preview", "message":message}));
    for invalid in [
        "  ",
        "<b>Gate</b>",
        "file:secret",
        "assets/maps/shore.png",
        "https://example.com",
    ] {
        assert!(preview(invalid).await.is_err(), "{invalid}");
    }
    assert!(preview(&"🌙".repeat(2001)).await.is_err());
    assert!(preview(&"🌙".repeat(2000)).await.is_ok());
    let text = "Meet at the gate.\nBring 1/2 of the fee.";
    let approval = preview(text).await.unwrap();
    assert_eq!(approval["preview"]["text"], text);
    command(
        s,
        json!({"action":"show", "message":text,"proof":approval["preview"]["proof"]}),
    )
    .await
    .unwrap();
    let frame = read(
        request(
            &table.http,
            &table.origin,
            "poll",
            &token,
            json!({"pages":1}),
        )
        .await,
    )
    .await;
    assert_eq!(frame["text"], text);
    assert_eq!(frame["message"], true);
    assert!(frame.get("frame").is_none());
    table.close().await;
}

#[tokio::test]
async fn display_acknowledgements_enable_paging_and_blank_wakes_a_waiting_tv() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    let preview = command(s, json!({"action":"preview","message":"A clue"}))
        .await
        .unwrap();
    let show = |text: &str| {
        command(
            s,
            json!({"action":"show","message":text,"proof":preview["preview"]["proof"]}),
        )
    };
    assert!(show("Changed").await.is_err());
    show("A clue").await.unwrap();
    let poll = |ack: Value| {
        request(
            &table.http,
            &table.origin,
            "poll",
            &token,
            json!({"ack":ack,"pages":3}),
        )
    };
    let first = read(poll(Value::Null).await).await;
    assert_eq!(first["text"], "A clue");
    let next = async {
        for _ in 0..100 {
            let status = command(s, json!({"action":"status"})).await.unwrap();
            if status["display"] == "showing" {
                assert_eq!(status["pages"], 3);
                return command(s, json!({"action":"page","page":2})).await.unwrap();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("display never acknowledged");
    };
    let (res, _) = tokio::join!(poll(first["revision"].clone()), next);
    let second = read(res).await;
    assert_eq!(second["page"], 2);
    let (res, blank) = tokio::join!(
        poll(second["revision"].clone()),
        command(s, json!({"action":"blank"}))
    );
    assert_eq!(blank.unwrap()["display"], "clearing");
    assert_eq!(read(res).await["state"], "blank");
    command(s, json!({"action":"disconnect"})).await.unwrap();
    let closed = read(poll(Value::Null).await).await;
    assert_eq!(closed["state"], "closed");
    assert!(command(s, json!({"action":"open"})).await.is_err());
    read(poll(closed["revision"].clone()).await).await;
    command(s, json!({"action":"open"})).await.unwrap();
    assert!(
        table
            .app
            .state::<AppState>()
            .list_elements()
            .unwrap()
            .is_empty()
    );
    table.close().await;
}

#[tokio::test]
async fn presentation_follows_the_remote_gm_role_and_seat() {
    exercise_remote_gm_revocation(false).await;
}

#[tokio::test]
async fn remote_gm_loses_control_and_display_after_a_missed_watcher_event() {
    exercise_remote_gm_revocation(true).await;
}

async fn exercise_remote_gm_revocation(missed_event: bool) {
    let table = plain_table_with_code("001234").await;
    let s = &table.served;
    let tv = pair_display(s, &table.http, &table.origin).await;
    let joined = table.seat("Mira").await;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", joined.token).parse().unwrap(),
    );
    assert!(authed(s, &headers).ok().unwrap().require_gm().is_err());
    table.pair(&joined.token, "Mira", true);
    let remote = |input: Value| {
        let who = authed(s, &headers).ok().unwrap();
        screen::remote(
            s.clone(),
            &headers,
            who,
            json!({"input":playback_input(input)}),
        )
    };
    let library = |input: Value| {
        let who = authed(s, &headers).ok().unwrap();
        screen::remote_library(
            s.clone(),
            &headers,
            who,
            json!({"input":playback_input(input)}),
        )
    };
    let draft = json!({"name":"GM notes","version":crate::storage::scenes::LATEST_SCENE_VERSION,"canvas":[9,16],"order":1,"notes":"secret","items":[]});
    let saved = library(json!({"action":"save","scene":draft}))
        .await
        .ok()
        .unwrap()
        .0;
    assert_eq!(
        library(json!({"action":"list"})).await.ok().unwrap().0["scenes"][0],
        saved
    );
    let status = command(s, json!({"action":"status"})).await.unwrap();
    let mut input = json!({"action":"preview","epoch":status["epoch"],"revision":status["revision"],"message":"Wharf"});
    let preview = remote(input.clone()).await.ok().unwrap().0;
    input["proof"] = preview["preview"]["proof"].clone();
    input["action"] = json!("show");
    // Approval cannot be replayed by the host or another GM.
    assert!(command(s, input.clone()).await.is_err());
    let shown = remote(input).await.ok().unwrap().0;
    assert_eq!(shown["display"], "sending");
    let poll = || request(&table.http, &table.origin, "poll", &tv, json!({"pages":1}));
    assert_eq!(read(poll().await).await["text"], "Wharf");
    let state = table.app.state::<AppState>();
    let mut registry = players::load(&state);
    registry[0].gm = false;
    if missed_event {
        // Change only the file. The live seat and cached registry still say GM.
        let path = table._folder.path().join("campaign.json");
        let mut meta: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let mut next = json!({"action":"preview","epoch":shown["epoch"],"revision":shown["revision"],"message":"Pier"});
        let preview = remote(next.clone()).await.ok().unwrap().0;
        next["action"] = json!("show");
        next["proof"] = preview["preview"]["proof"].clone();
        meta["players"][0]["devices"] = json!([]);
        std::fs::write(&path, serde_json::to_vec(&meta).unwrap()).unwrap();
        assert!(remote(next).await.is_err());

        // Even with its device restored, a demoted GM cannot renew the item.
        meta["players"] = json!(registry);
        std::fs::write(path, serde_json::to_vec(&meta).unwrap()).unwrap();
        assert!(players::load(&state)[0].gm);
    } else {
        players::save(&state, &registry).unwrap();
    }
    assert!(remote(json!({"action":"status"})).await.is_err());
    assert!(library(json!({"action":"list"})).await.is_err());
    assert!(
        library(json!({"action":"delete","id":saved["id"],"revision":saved["revision"]}))
            .await
            .is_err()
    );
    assert!(crate::storage::scenes::read_scene(&state, saved["id"].as_str().unwrap()).is_ok());
    assert_eq!(read(poll().await).await["state"], "blank");
    table.close().await;
}
