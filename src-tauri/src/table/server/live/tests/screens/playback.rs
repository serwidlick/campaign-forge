//! Real loopback polls and transfers. The normal suite uses a tiny indexed
//! fixture. The opt-in FFmpeg case compares every init and media byte to
//! the GM's preview, excluding only its virtual desktop seek table.
use super::*;
use crate::storage::scenes::{self, clips};
use base64::prelude::*;
use uuid::Uuid;

mod groups;
mod playlist;
mod visuals;

fn save_mix(state: &AppState, id: &str, cut: &str) -> Value {
    let group = Uuid::new_v4().to_string();
    let scene = json!({
        "id":"","name":"Inn","version":14,"canvas":[16,9],"order":1,"notes":"GM notes",
        "items":[{"id":Uuid::new_v4().to_string(),"kind":"text","text":"Open","rect":[0,0,1,1],"fit":"contain","annotations":scenes::MapAnnotations::default()}],
        "audioGroups":[{"id":group,"name":"Music","mode":"together"}],
        "tracks":[{"id":Uuid::new_v4().to_string(),"groupId":group,"clipId":id,"cutId":cut,"name":"GM cue","kind":"music","lowerDuringCues":true,
            "level":0.7,"pan":0.0,"muted":false,"manual":false,"loop":true,"fadeInMs":0,"fadeOutMs":0,"delayMs":0}]
    });
    scenes::command(state, json!({"action":"save","scene":scene})).unwrap()
}

async fn poll(table: &Table, token: &str, current: Value, pending: Value) -> Value {
    poll_after_paint(table, token, current, pending, Value::Null).await
}

async fn poll_after_paint(
    table: &Table,
    token: &str,
    current: Value,
    pending: Value,
    ack: Value,
) -> Value {
    let input = json!({"pages":1,"dimensions":[1280,720],"ack":ack,
        "playback":{"audio":true,"video":true,"reducedMotion":false,"current":current,"pending":pending}});
    read(request(&table.http, &table.origin, "poll", token, input).await).await
}

fn report(p: &Value, status: &str) -> Value {
    json!({"id":p["id"],"seq":p["seq"],"status":status})
}

async fn connect(table: &Table, target: u8) -> String {
    let token = pending_display(table, target).await;
    command(&table.served, json!({"action":"allow","target":target}))
        .await
        .unwrap();
    assert_eq!(
        poll(table, &token, Value::Null, Value::Null).await["state"],
        "blank"
    );
    token
}

async fn review(table: &Table, scene: &Value, target: u8, audio: u8) -> Value {
    let mut input =
        json!({"action":"preview","scene":scene,"target":target,"routing":{"audioTarget":audio}});
    let preview = command(&table.served, input.clone()).await.unwrap();
    input["action"] = json!("show");
    input["epoch"] = preview["epoch"].clone();
    input["revision"] = preview["revision"].clone();
    input["proof"] = preview["preview"]["proof"].clone();
    input
}

async fn fetch(table: &Table, token: &str, p: &Value, index: usize) -> reqwest::Response {
    let body = json!({"playbackId":p["id"],"trackId":p["tracks"][0]["id"],"index":index});
    request(&table.http, &table.origin, "media", token, body).await
}

async fn begin(table: &Table, token: &str, scene: &Value, target: u8) -> Value {
    command(&table.served, review(table, scene, target, target).await)
        .await
        .unwrap();
    let waiting = poll(table, token, Value::Null, Value::Null).await;
    let p = &waiting["playback"]["pending"];
    assert_eq!(waiting["state"], "blank");
    assert!(p["id"].is_string());
    let frame = poll(table, token, Value::Null, report(p, "ready")).await;
    assert_eq!(frame["state"], "present");
    assert_eq!(frame["playback"]["current"]["id"], p["id"]);
    frame["playback"]["current"].clone()
}

fn video_track(clip: &(String, String, String), x: f64, rate: f64) -> Value {
    json!({
        "id":Uuid::new_v4().to_string(),"clipId":clip.0,"cutId":clip.1,
        "kind":"video","name":"Private cue","lowerDuringCues":false,"level":0.5,"pan":0,"muted":false,
        "manual":false,"loop":true,"fadeInMs":0,"fadeOutMs":0,"delayMs":0,
        "video":{"rect":[x,0,0.5,1],"fit":"cover","hidden":false,"locked":false,
            "rate":rate,"posterMs":0,"end":"hold","audio":true}
    })
}

async fn poll_capabilities(
    table: &Table,
    tv: &str,
    audio: bool,
    video: bool,
    current: Value,
    pending: Value,
) -> Value {
    let input = json!({"pages":1,"dimensions":[1280,720],
        "playback":{"audio":audio,"video":video,"current":current, "pending":pending}});
    read(request(&table.http, &table.origin, "poll", tv, input).await).await
}

#[tokio::test]
async fn now_playing_keeps_the_video_poster_separate_from_interactive_layers() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let track = video_track(&clips::test_video_clip(&state, [255, 0, 0]), 0., 1.);
    let scene = json!({
        "name":"Vista","version":14,"canvas":[16,9],"order":1,
        "items":[{"id":Uuid::new_v4().to_string(),"kind":"text","text":"Open","rect":[0,0,1,1],"fit":"contain","annotations":scenes::MapAnnotations::default()}],
        "tracks":[track]
    });
    let tv = connect(&table, 1).await;
    for still in [true, false] {
        let mut input = json!({"action":"preview","scene":scene,
            "target":1,"routing":{"poster":still}});
        let preview = command(host, input.clone()).await.unwrap();
        input["action"] = json!("show");
        input["proof"] = preview["preview"]["proof"].clone();
        command(host, input).await.unwrap();
        let mut sent = poll(&table, &tv, Value::Null, Value::Null).await;
        if !still {
            let ready = report(&sent["playback"]["pending"], "ready");
            sent = poll(&table, &tv, Value::Null, ready).await;
        }
        let current = if still {
            Value::Null
        } else {
            report(&sent["playback"]["current"], "playing")
        };
        poll_after_paint(&table, &tv, current, Value::Null, sent["revision"].clone()).await;
        let snapshot = command(
            host,
            json!({"action":"readLive","target":1,"includeFrame":true}),
        )
        .await
        .unwrap();
        assert!(snapshot.get("liveFrame").is_none());
        let read = |asset: Value| {
            let mut input = json!({"playbackRevision":3,"epoch":snapshot["epoch"],"target":1,
                "pairingRevision":snapshot["pairingRevision"],"revision":sent["revision"]});
            input
                .as_object_mut()
                .unwrap()
                .extend(asset.as_object().unwrap().clone());
            screen::read_asset(host.app.clone(), host.screen.clone(), None, input)
        };
        let png = read(json!({"frame":sent["frame"]})).await.unwrap();
        assert_eq!(BASE64_STANDARD.encode(&png), preview["preview"]["data"]);
        if !still {
            let png = read(json!({"poster":true})).await.unwrap();
            let background = image::load_from_memory(&png).unwrap().to_rgb8();
            // The opaque text layer covers the red video on the TV but
            // must not appear twice on the GM's interactive canvas.
            let pixel = background.get_pixel(background.width() / 4, background.height() / 2);
            assert!(pixel[0] > 240 && pixel[1] < 15 && pixel[2] < 15);
        }
    }
    table.close().await;
}

#[tokio::test]
async fn watch_screen_uses_only_current_video_fragments_without_audio_or_preload() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let track = video_track(&clips::test_video_clip(&state, [52, 26, 243]), 0., 1.);
    let scene = json!({
        "name":"Vista","version":14,"canvas":[16,9],"order":1,
        "items":[], "tracks":[track]
    });
    let tv = connect(&table, 1).await;
    let status = command(host, review(&table, &scene, 1, 1).await)
        .await
        .unwrap();
    let address = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":status["epoch"],"target":1,"pairingRevision":status["pairingRevision"]});
    let observe = |input: Value| {
        screen::watch_screen(
            host.app.clone(),
            host.screen.clone(),
            None,
            serde_json::from_value(input).unwrap(),
        )
    };
    let waiting = poll(&table, &tv, Value::Null, Value::Null).await;
    let pending = &waiting["playback"]["pending"];
    let proposal = observe(address.clone()).await.unwrap();
    assert_eq!(proposal["pending"], true);
    assert_eq!(proposal["output"]["state"], "blank");
    assert!(proposal["output"].get("playback").is_none());
    let fetch_monitor = |revision: &Value, track: &Value, index: usize| {
        let mut request = address.clone();
        request["revision"] = revision.clone();
        request["segment"] = json!({"playbackId":pending["id"],"trackId":track,"index":index});
        screen::read_asset(host.app.clone(), host.screen.clone(), None, request)
    };
    assert!(
        fetch_monitor(&waiting["revision"], &track["id"], 0)
            .await
            .is_err()
    );
    let frame = poll(&table, &tv, Value::Null, report(pending, "ready")).await;
    let program = &frame["playback"]["current"];
    assert_eq!(program["tracks"].as_array().unwrap().len(), 2);
    let watched = observe(address.clone()).await.unwrap();
    let active = &watched["output"]["playback"]["current"];
    assert_eq!(active["startMs"], program["startMs"]);
    assert_eq!(active["tracks"], json!([program["tracks"][0]]));
    assert_eq!(active["volume"], 0.0);
    assert!(!watched["output"].to_string().contains("Private cue"));
    let mut known = address.clone();
    known["playbackId"] = active["id"].clone();
    let next = observe(known).await.unwrap();
    assert!(
        next["output"]["playback"]["current"]["tracks"][0]
            .get("times")
            .is_none()
    );
    for i in [0, 1] {
        let media = fetch_monitor(&frame["revision"], &track["id"], i)
            .await
            .unwrap();
        let tv_bytes = fetch(&table, &tv, program, i).await.bytes().await.unwrap();
        assert_eq!(media, tv_bytes);
    }
    assert!(
        fetch_monitor(&frame["revision"], &program["tracks"][1]["id"], 0)
            .await
            .is_err()
    );
    assert!(
        fetch_monitor(&waiting["revision"], &track["id"], 0)
            .await
            .is_err()
    );
    // The TV's confirmed picture changes independently of the video
    // program. An in-flight visual fragment remains valid across redraws.
    let painted = |ack| poll_after_paint(&table, &tv, report(program, "playing"), Value::Null, ack);
    painted(frame["revision"].clone()).await;
    let live = command(host, json!({"action":"editLive"})).await.unwrap();
    // The initial observation validates video approval. Cursor-only
    // snapshots do not rescan the prepared files, even with a real deck.
    let grant = command(
        host,
        json!({"action":"beginTool","tool":"pointer","sceneVersion":3}),
    )
    .await
    .unwrap();
    let confirmed = observe(address.clone()).await.unwrap();
    let scans = clips::Checks::stream_checks(&state);
    command(
        host,
        json!({"action":"pointer","proof":grant["toolProof"],"point":[0.25,0.75],
        "sample":{"op":"send","seq":1,"id":format!("{:032x}",1)}}),
    )
    .await
    .unwrap();
    let mut follow = address.clone();
    follow["version"] = confirmed["version"].clone();
    follow["playbackId"] = active["id"].clone();
    let mark = observe(follow).await.unwrap();
    assert_eq!(mark["output"]["pointer"]["point"], json!([0.25, 0.75]));
    assert_eq!(mark["output"]["playback"]["current"]["id"], active["id"]);
    assert_eq!(clips::Checks::stream_checks(&state), scans);
    // A new observer and a binary read must each perform fresh checks.
    observe(address.clone()).await.unwrap();
    let fresh = clips::Checks::stream_checks(&state);
    assert!(fresh > scans);
    fetch_monitor(&frame["revision"], &track["id"], 1)
        .await
        .unwrap();
    assert!(clips::Checks::stream_checks(&state) > fresh);
    let mut draft = live["live"].clone();
    draft["items"] = json!([{"id":Uuid::new_v4().to_string(),"kind":"text","text":"Hello","rect":[0,0,1,1],"fit":"contain","annotations":scenes::MapAnnotations::default()}]);
    let move_picture = command(
        host,
        json!({"action":"updateLive","scene":draft,"proof":live["liveProof"]}),
    );
    let receipt = async {
        loop {
            let changed = painted(frame["revision"].clone()).await;
            if changed["revision"] != frame["revision"] {
                painted(changed["revision"].clone()).await;
                break;
            }
        }
    };
    let (moved, _) = tokio::time::timeout(Duration::from_secs(6), async {
        tokio::join!(move_picture, receipt)
    })
    .await
    .unwrap();
    assert_ne!(moved.unwrap()["revision"], frame["revision"]);
    assert!(
        fetch_monitor(&frame["revision"], &track["id"], 1)
            .await
            .is_ok()
    );
    command(host, json!({"action":"blank"})).await.unwrap();
    assert!(
        fetch_monitor(&frame["revision"], &track["id"], 0)
            .await
            .is_err()
    );
    table.close().await;
}

#[tokio::test]
async fn multiple_videos_need_a_capable_receiver_and_route_their_soundtracks_independently() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let first = clips::test_video_clip(&state, [255, 0, 0]);
    let second = clips::test_video_clip(&state, [0, 0, 255]);
    let left = video_track(&first, 0., 0.5);
    let mut right = video_track(&second, 0.5, 2.);
    right["video"]["border"] = json!("white");
    right["video"]["frameLocked"] = json!(true);
    right["video"]["crop"] = json!({"x": 0., "y": 1., "zoom": 2.});
    let left_id = left["id"].as_str().unwrap();
    let right_id = right["id"].as_str().unwrap();
    let scene = json!({
        "name":"Two films","version":14,"canvas":[16,9],"order":1,"items":[],
        "tracks":[left, right]
    });
    let tv = connect(&table, 1).await;
    let mut input = json!({"action":"preview","scene":scene,"target":1});
    poll_capabilities(&table, &tv, true, false, Value::Null, Value::Null).await;
    assert!(
        command(host, input.clone())
            .await
            .unwrap_err()
            .contains("still poster")
    );
    input["routing"] = json!({"poster":true});
    assert!(command(host, input.clone()).await.is_ok());
    poll(&table, &tv, Value::Null, Value::Null).await;
    input["scene"]["tracks"][0]["video"]["hidden"] = json!(true);
    input["routing"] = json!({});
    assert!(command(host, input.clone()).await.is_ok());
    input["scene"]["tracks"][0]["video"]["hidden"] = json!(false);
    input["routing"] = json!({"tracks":{(left_id):[], (right_id):[1]}});
    // A hidden first copy still counts toward the GM's layer numbers.
    let mut hidden = video_track(&first, 0., 1.);
    hidden["video"]["hidden"] = json!(true);
    input["scene"]["tracks"]
        .as_array_mut()
        .unwrap()
        .insert(0, hidden);

    let capable = |current, pending| poll(&table, &tv, current, pending);
    capable(Value::Null, Value::Null).await;
    let preview = command(host, input.clone()).await.unwrap();
    input["action"] = json!("show");
    input["proof"] = preview["preview"]["proof"].clone();
    command(host, input).await.unwrap();
    let proposal = capable(Value::Null, Value::Null).await;
    let pending = &proposal["playback"]["pending"];
    let tracks = &pending["tracks"];
    assert_eq!(tracks.as_array().unwrap().len(), 3);
    assert_eq!(tracks[0]["id"], left_id);
    assert_eq!(tracks[0]["rate"], 0.5);
    assert_eq!(tracks[1]["id"], right_id);
    assert_eq!(tracks[1]["video"]["rect"], json!([0.5, 0., 0.5, 1.]));
    assert_eq!(tracks[1]["video"]["border"], "white");
    assert_eq!(tracks[1]["video"]["crop"], right["video"]["crop"]);
    assert!(tracks[1]["video"].get("frameLocked").is_none());
    assert_eq!(tracks[2]["id"], format!("{right_id}-audio"));
    assert_eq!(tracks[2]["rate"], 2.);
    let wire = proposal.to_string();
    assert!(!wire.contains("videoNumber"));
    for secret in ["Private cue", &first.0, &first.1, &second.0, &second.1] {
        assert!(!wire.contains(secret));
    }
    // Three routed channels, two distinct cuts. The right movie's audio
    // and video share both a revision and one full set of disk checks.
    let before = clips::Checks::stream_checks(&state);
    let active = capable(Value::Null, report(pending, "ready")).await;
    assert_eq!(clips::Checks::stream_checks(&state) - before, 2);
    let current = &active["playback"]["current"];
    assert_eq!(current["id"], pending["id"]);
    assert!(fetch(&table, &tv, current, 1).await.status().is_success());

    // Both movies are present, but only the right one has audio on this TV.
    // A solo on the silent movie must never silence the routed soundtrack.
    let adjust = |op: &str, track: &str, seq: &Value| {
        json!({"action":"playback","target":1,"playback":{"id":current["id"],"seq":seq,
            "op":op,"trackId":track,"muted":true,"value":0.25}})
    };
    for op in ["solo", "level"] {
        assert!(
            command(host, adjust(op, left_id, &current["seq"]))
                .await
                .is_err()
        );
    }
    let level = command(host, adjust("level", right_id, &current["seq"]))
        .await
        .unwrap();
    let mix = &level["playback"];
    assert_eq!(mix["tracks"][0]["id"], left_id);
    assert_eq!(mix["tracks"][0]["videoNumber"], 2);
    assert_eq!(mix["tracks"][1]["videoNumber"], 3);
    assert_eq!(mix["tracks"][0]["hasAudio"], false);
    assert_eq!(mix["tracks"][1]["hasAudio"], true);
    assert_eq!(mix["tracks"][1]["level"], 0.25);
    assert!(mix.get("videoPreview").is_none());
    for (i, revision) in [&first.2, &second.2].into_iter().enumerate() {
        assert!(mix["tracks"][i].get("videoTiming").is_none());
        let track = &current["tracks"][i];
        assert_eq!(track["triggerMs"], Value::Null);
        assert_eq!(track["offsetMs"], 0);
        let last = track["lastSampleMs"].as_u64().unwrap();
        assert!(last < track["mediaEndMs"].as_u64().unwrap());
        assert!(!active.to_string().contains(revision.as_str()));
    }
    assert!(current.get("videoPreview").is_none());
    assert!(current["tracks"][0].get("videoTiming").is_none());
    let solo = command(host, adjust("solo", right_id, &mix["seq"]))
        .await
        .unwrap();
    assert_eq!(solo["playback"]["tracks"][1]["solo"], true);
    let adjusted = capable(report(current, "playing"), Value::Null).await;
    let current = &adjusted["playback"]["current"];
    assert_eq!(current["tracks"][2]["muted"], false);
    assert_eq!(current["tracks"][2]["level"], 0.25);

    // A receiver that loses its decoder may no longer fetch this program.
    let interrupted = poll_capabilities(
        &table,
        &tv,
        true,
        false,
        report(current, "playing"),
        Value::Null,
    )
    .await;
    assert!(interrupted["playback"]["current"].is_null());
    assert!(!fetch(&table, &tv, current, 1).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn gm_monitor_follows_a_manual_video_trigger_and_seek_without_a_speaker() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let mut track = video_track(&clips::test_video_clip(&state, [45, 56, 67]), 0., 1.);
    track["manual"] = json!(true);
    track["video"]["audio"] = json!(false);
    let scene = json!({
        "name":"Reveal","version":14,"canvas":[16,9],"order":1,"items":[],"tracks":[track]
    });
    let tv = connect(&table, 1).await;
    let mut current = begin(&table, &tv, &scene, 1).await;
    for op in ["trigger", "pause", "seek"] {
        let input = json!({"action":"playback","target":1,"playback":{
            "op":op,"id":current["id"],"seq":current["seq"],"trackId":track["id"],"value":100
        }});
        let result = command(&table.served, input).await.unwrap();
        let mix = &result["playback"];
        let frame = poll(&table, &tv, report(&current, "playing"), Value::Null).await;
        current = frame["playback"]["current"].clone();
        let address = json!({"playbackRevision":crate::table::PLAYBACK_REVISION,"epoch":result["epoch"],"target":1,"pairingRevision":result["pairingRevision"]});
        let watched = screen::watch_screen(
            table.served.app.clone(),
            table.served.screen.clone(),
            None,
            serde_json::from_value(address).unwrap(),
        )
        .await
        .unwrap();
        let monitor = &watched["output"]["playback"]["current"];
        assert_eq!(monitor["startMs"], current["startMs"]);
        assert_eq!(monitor["positionMs"], current["positionMs"]);
        assert_eq!(monitor["paused"], current["paused"]);
        assert_eq!(mix["paused"], current["paused"]);
        let trigger = &monitor["tracks"][0]["triggerMs"];
        assert_eq!(trigger, &current["tracks"][0]["triggerMs"]);
        assert_eq!(trigger.is_u64(), op != "seek");
        for key in ["lastSampleMs", "mediaEndMs", "offsetMs"] {
            assert!(monitor["tracks"][0][key].is_u64());
            assert_eq!(monitor["tracks"][0][key], current["tracks"][0][key]);
        }
    }
    table.close().await;
}

#[tokio::test]
async fn overlapping_effects_cannot_overflow_a_full_video_deck() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let clip = clips::test_video_clip(&state, [255, 0, 0]);
    let mut scene = save_mix(&state, &clip.0, &clip.1);
    scene["audioGroups"][0]["mode"] = json!("cues");
    let tracks = scene["tracks"].as_array_mut().unwrap();
    let effect = tracks[0]["id"].clone();
    tracks[0]["kind"] = json!("effect");
    tracks[0]["overlap"] = json!(true);
    tracks[0]["loop"] = json!(false);
    // Keep the first cue in flight without relying on test machine speed.
    tracks[0]["delayMs"] = json!(60_000);
    tracks.extend((0..15).map(|_| video_track(&clip, 0., 1.)));

    let tv = connect(&table, 1).await;
    let poll = |current, pending| poll(&table, &tv, current, pending);
    poll(Value::Null, Value::Null).await;
    let mut input = json!({"action":"preview","scene":scene,"target":1});
    let preview = command(host, input.clone()).await.unwrap();
    input["action"] = json!("show");
    input["proof"] = preview["preview"]["proof"].clone();
    command(host, input).await.unwrap();
    let proposal = poll(Value::Null, Value::Null).await;
    let pending = &proposal["playback"]["pending"];
    let active = poll(Value::Null, report(pending, "ready")).await;
    let current = &active["playback"]["current"];
    assert_eq!(current["tracks"].as_array().unwrap().len(), 31);
    let trigger = |p: &Value| {
        json!({"action":"playback","target":1,"playback":{
            "op":"trigger","id":p["id"],"seq":p["seq"],"trackId":effect
        }})
    };
    let first = command(host, trigger(current)).await.unwrap();
    let playing = &first["playback"];
    assert!(
        command(host, trigger(playing))
            .await
            .unwrap_err()
            .contains("Wait for an effect")
    );
    let after = poll(report(current, "playing"), Value::Null).await;
    let kept = &after["playback"]["current"];
    assert_eq!(kept["id"], current["id"]);
    assert_eq!(kept["seq"], playing["seq"]);
    assert_eq!(kept["tracks"].as_array().unwrap().len(), 32);
    table.close().await;
}

#[tokio::test]
async fn eight_screens_wait_for_the_slowest_then_share_a_start_and_stop_without_blanking() {
    let table = plain_table().await;
    let s = &table.served;
    let state = table.app.state::<AppState>();
    let checks = || clips::Checks::stream_checks(&state);
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let mut screens = vec![];
    for target in 1..=8 {
        screens.push(connect(&table, target).await);
    }
    command(s, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    let first = poll(&table, &screens[0], Value::Null, Value::Null).await;
    let p = &first["playback"]["pending"];
    assert!(p["id"].is_string());
    assert_eq!(p["tracks"][0]["times"], json!([0]));
    let raw = first.to_string();
    for private in [&id[..], &cut[..], "GM notes", "GM cue", "pulse.mp3"] {
        assert!(!raw.contains(private));
    }
    // A separate poll must still perform a fresh check on every receiver.
    let before = checks();
    for token in &screens[..7] {
        let frame = poll(&table, token, Value::Null, report(p, "ready")).await;
        assert_eq!(frame["state"], "blank");
        assert!(frame["playback"]["current"].is_null());
        assert_eq!(frame["playback"]["pending"]["id"], p["id"]);
    }
    let stalled = poll(&table, &screens[7], Value::Null, report(p, "buffering")).await;
    assert_eq!(checks() - before, screens.len());
    assert_eq!(stalled["state"], "blank");
    let before = checks();
    let response = fetch(&table, &screens[7], p, 1).await;
    assert_eq!(checks() - before, 2, "before and after the fragment read");
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().contains_key("x-screen-time"));
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/octet-stream"
    );
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(response.bytes().await.unwrap().ends_with(b"segment"));
    assert!(!fetch(&table, &screens[7], p, 2).await.status().is_success());
    // Committing all eight destinations is one validation pass.
    let before = checks();
    let ready = poll(&table, &screens[7], Value::Null, report(p, "ready")).await;
    assert_eq!(checks() - before, 1);
    let active = &ready["playback"]["current"];
    assert_eq!(active["id"], p["id"]);
    assert!(active["startMs"].as_u64().unwrap() > 0);
    let mut revisions = vec![];
    for token in &screens[..7] {
        let frame = poll(&table, token, Value::Null, report(p, "ready")).await;
        assert_eq!(frame["state"], "present");
        assert_eq!(&frame["playback"]["current"], active);
        revisions.push(frame["revision"].clone());
    }
    revisions.push(ready["revision"].clone());
    let before = checks();
    command(
        s,
        json!({
            "action":"playback","target":0,
            "playback":{"op":"level","id":active["id"],"seq":active["seq"],
                        "sequences":(1..=8).map(|i| (i.to_string(),active["seq"].clone())).collect::<serde_json::Map<_,_>>(),
                        "trackId":active["tracks"][0]["id"],"value":0.5}
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        checks() - before,
        1,
        "one fresh check for a group mixer change"
    );
    command(s, json!({"action":"stopAudio","target":0}))
        .await
        .unwrap();
    let replies =
        futures_util::future::join_all(screens.iter().zip(revisions).map(|(token, revision)| {
            poll_after_paint(
                &table,
                token,
                report(active, "playing"),
                Value::Null,
                revision,
            )
        }))
        .await;
    for (token, frame) in screens.iter().zip(replies) {
        assert_eq!(frame["state"], "present");
        assert_eq!(frame["playback"]["current"]["stopped"], true);
        assert_eq!(frame["playback"]["current"]["tracks"], json!([]));
        assert!(!fetch(&table, token, active, 1).await.status().is_success());
    }
    table.close().await;
}

#[tokio::test]
async fn losing_a_ready_buffer_cancels_the_group_even_if_the_last_tv_then_reports_ready() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    command(&table.served, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    let first = poll(&table, &a, Value::Null, Value::Null).await;
    let p = &first["playback"]["pending"];
    assert_eq!(p["tracks"][0]["times"], json!([0]));
    for _ in 0..3 {
        let held = poll(&table, &a, Value::Null, report(p, "ready")).await;
        let pending = &held["playback"]["pending"];
        assert_eq!(pending["id"], p["id"]);
        assert_eq!(pending["seq"], p["seq"]);
        assert!(pending["tracks"][0].get("times").is_none());
    }
    let other = poll(&table, &b, Value::Null, Value::Null).await;
    assert_eq!(&other["playback"]["pending"], p);
    // Same pairing, new page. No receipt means the old Ready is invalid.
    let reload = poll(&table, &a, Value::Null, Value::Null).await;
    let late = poll(&table, &b, Value::Null, report(p, "ready")).await;
    for frame in [reload, late] {
        assert_eq!(frame["state"], "blank");
        assert!(frame["playback"]["current"].is_null());
        assert!(frame["playback"]["pending"].is_null());
    }
    for token in [&a, &b] {
        assert!(!fetch(&table, token, p, 1).await.status().is_success());
    }
    table.close().await;
}

#[tokio::test]
async fn blocked_group_preserves_both_displays_and_routing_cannot_expand_after_review() {
    let table = plain_table().await;
    let s = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, rev) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    command(s, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    let proposal = poll(&table, &a, Value::Null, Value::Null).await;
    let p = &proposal["playback"]["pending"];
    poll(&table, &a, Value::Null, report(p, "ready")).await;
    let blocked = poll(&table, &b, Value::Null, report(p, "blocked")).await;
    assert_eq!(blocked["state"], "blank");
    assert!(!fetch(&table, &a, p, 0).await.status().is_success());
    let approved = review(&table, &scene, 0, 1).await;
    let mut changed = approved.clone();
    changed["routing"]["audioTarget"] = json!(0);
    assert!(command(s, changed).await.is_err());
    command(s, approved).await.unwrap();
    let waiting = poll(&table, &a, Value::Null, Value::Null).await;
    let next = &waiting["playback"]["pending"];
    assert!(next["id"].is_string());
    assert_ne!(next["id"], p["id"]);
    assert!(!fetch(&table, &b, next, 0).await.status().is_success());
    let active = poll(&table, &a, Value::Null, report(next, "ready")).await;
    let current = &active["playback"]["current"];
    assert_eq!(current["id"], next["id"]);
    let silent = poll(&table, &b, Value::Null, Value::Null).await;
    assert_eq!(silent["state"], "present");
    assert!(silent["playback"]["current"].is_null());
    assert!(!fetch(&table, &b, current, 0).await.status().is_success());
    clips::approve(
        &state,
        &state.current_campaign().unwrap().id,
        &id,
        &cut,
        &rev,
        false,
    )
    .unwrap();
    assert!(!fetch(&table, &a, current, 0).await.status().is_success());
    let after = poll(&table, &a, report(current, "playing"), Value::Null).await;
    assert!(after["playback"]["current"].is_null());
    table.close().await;
}

#[tokio::test]
async fn separate_shows_of_the_same_scene_never_share_transport_or_seek_sequence() {
    let table = plain_table().await;
    let s = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let a = connect(&table, 1).await;
    let b = connect(&table, 2).await;
    let first = begin(&table, &a, &scene, 1).await;
    let second = begin(&table, &b, &scene, 2).await;
    assert_ne!(first["id"], second["id"]);
    assert!(!fetch(&table, &a, &second, 0).await.status().is_success());
    let seek = json!({"action":"playback","target":1,"playback":{"op":"seek","id":first["id"],"seq":first["seq"],"value":100}});
    let audio = command(s, seek.clone()).await.unwrap();
    assert!(audio["playback"].get("videoPreview").is_none());
    assert!(audio["playback"]["tracks"][0].get("videoTiming").is_none());
    assert!(command(s, seek).await.is_err());
    let moved = poll(&table, &a, report(&first, "playing"), Value::Null).await;
    assert_eq!(moved["playback"]["current"]["positionMs"], 100);
    assert_eq!(
        moved["playback"]["current"]["tracks"][0]["times"],
        json!([0])
    );
    let mut compact = second.clone();
    compact["tracks"][0]
        .as_object_mut()
        .unwrap()
        .remove("times");
    for _ in 0..3 {
        let other = poll(&table, &b, report(&second, "playing"), Value::Null).await;
        assert_eq!(other["playback"]["current"], compact);
    }
    let orphan = poll(&table, &b, Value::Null, Value::Null).await;
    assert!(orphan["playback"]["current"].is_null());
    assert!(!fetch(&table, &b, &second, 1).await.status().is_success());
    assert!(fetch(&table, &a, &first, 1).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn regrouping_music_continues_only_a_shared_position() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    scene["tracks"][0]["continueOnShow"] = json!(true);
    let screens = [connect(&table, 1).await, connect(&table, 2).await];
    let mut active = [
        begin(&table, &screens[0], &scene, 1).await,
        begin(&table, &screens[1], &scene, 2).await,
    ];
    for (positions, expected) in [([100, 300], 0), ([200, 200], 200)] {
        // Freeze each independent timeline before seeking so the result
        // doesn't depend on how long a particular CI host takes to render.
        for (i, program) in active.iter_mut().enumerate() {
            for op in ["pause", "seek"] {
                let reply = command(host, json!({"action":"playback","target":i+1,
                    "playback":{"op":op,"id":program["id"],"seq":program["seq"],"value":positions[i]}}))
                    .await.unwrap();
                *program = reply["playback"].clone();
            }
        }
        let pending = command(host, review(&table, &scene, 0, 0).await)
            .await
            .unwrap();
        for screen in pending["screens"].as_array().unwrap() {
            assert_eq!(screen["pendingPlayback"]["sceneId"], scene["id"]);
        }
        let first = poll(
            &table,
            &screens[0],
            report(&active[0], "paused"),
            Value::Null,
        )
        .await;
        let next = &first["playback"]["pending"];
        let ready = |i: usize| {
            poll(
                &table,
                &screens[i],
                report(&active[i], "paused"),
                report(next, "ready"),
            )
        };
        ready(0).await;
        let b = ready(1).await;
        let a = ready(0).await;
        active = [a, b].map(|frame| frame["playback"]["current"].clone());
        for program in &active {
            assert_eq!(program["id"], next["id"]);
            assert_eq!(program["tracks"][0]["offsetMs"], expected);
        }
    }
    table.close().await;
}

#[tokio::test]
async fn audio_survives_an_unrelated_video_probe_but_stops_when_support_is_lost() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let tv = connect(&table, 1).await;
    let active = begin(&table, &tv, &scene, 1).await;
    for audio in [true, false] {
        let input = json!({"pages":1,"dimensions":[1280,720],
            "playback":{"audio":audio,"video":false,"avcMain31":true,
            "current":report(&active, "playing")}});
        let frame = read(request(&table.http, &table.origin, "poll", &tv, input).await).await;
        assert_eq!(frame["playback"]["current"].is_object(), audio);
        assert_eq!(
            fetch(&table, &tv, &active, 1).await.status().is_success(),
            audio
        );
    }
    let status = command(&table.served, json!({"action":"status","target":1}))
        .await
        .unwrap();
    assert_eq!(status["playback"]["interrupted"], true);
    let retry = poll(&table, &tv, report(&active, "playing"), Value::Null).await;
    assert!(retry["playback"]["current"].is_null());
    table.close().await;
}

#[tokio::test]
async fn interrupted_while_adjusting_a_speaker_requires_a_deliberate_retry() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    scene["tracks"][0]["delayMs"] = json!(30000);
    let tv = connect(&table, 1).await;
    let active = begin(&table, &tv, &scene, 1).await;
    for setting in [
        json!({"op":"calibrate","value":0.25}),
        json!({"op":"calibrate","muted":true}),
        json!({"op":"calibrate","delayMs":25}),
    ] {
        command(
            host,
            json!({"action":"playback","target":1,"playback":setting}),
        )
        .await
        .unwrap();
    }
    let after = poll(&table, &tv, report(&active, "interrupted"), Value::Null).await;
    assert!(after["playback"]["current"].is_null());
    let status = command(host, json!({"action":"status","target":1}))
        .await
        .unwrap();
    assert_eq!(
        status["calibration"],
        json!({"volume":0.25,"muted":true,"delayMs":25})
    );
    let p = &status["playback"];
    assert_eq!(p["interrupted"], true);
    assert!(p["seekMaxMs"].as_u64().unwrap() > 30000);
    let mut ctl = json!({"action":"playback","target":1,"playback":{"op":"play","id":p["id"],"seq":p["seq"]}});
    assert!(command(host, ctl.clone()).await.is_err());
    ctl["playback"]["op"] = json!("retry");
    command(host, ctl).await.unwrap();
    let resumed = poll(&table, &tv, Value::Null, Value::Null).await;
    assert_eq!(resumed["playback"]["current"]["id"], p["id"]);
    assert_eq!(resumed["playback"]["current"]["volume"], 0.0);
    table.close().await;
}

#[tokio::test]
async fn a_crossfade_cannot_restore_sound_after_an_emergency_stop() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &id, &cut);
    let tv = connect(&table, 1).await;
    let first = begin(&table, &tv, &scene, 1).await;
    let painted = poll(&table, &tv, report(&first, "playing"), Value::Null).await;
    scene["crossfadeMs"] = json!(30000);
    scene["tracks"][0]["continueOnShow"] = json!(true);
    command(host, review(&table, &scene, 1, 1).await)
        .await
        .unwrap();
    let waiting = poll_after_paint(
        &table,
        &tv,
        report(&first, "playing"),
        Value::Null,
        painted["revision"].clone(),
    )
    .await;
    let next = &waiting["playback"]["pending"];
    assert_eq!(waiting["playback"]["current"]["id"], first["id"]);
    let started = poll_after_paint(
        &table,
        &tv,
        report(&first, "playing"),
        report(next, "ready"),
        painted["revision"].clone(),
    )
    .await;
    let current = &started["playback"]["current"];
    assert_eq!(started["playback"]["tailId"], first["id"]);
    assert_eq!(current["id"], next["id"]);
    assert!(current["tracks"][0]["offsetMs"].as_u64().unwrap() > 0);
    assert!(fetch(&table, &tv, &first, 1).await.status().is_success());
    let replay = json!({"action":"playback","target":1,"playback":{"id":current["id"],"seq":current["seq"],"op":"play"}});
    command(host, json!({"action":"stopAudio","target":0}))
        .await
        .unwrap();
    assert!(command(host, replay).await.is_err());
    for p in [&first, current] {
        assert!(!fetch(&table, &tv, p, 1).await.status().is_success());
    }
    let stopped = poll_after_paint(
        &table,
        &tv,
        report(current, "playing"),
        Value::Null,
        started["revision"].clone(),
    )
    .await;
    assert_eq!(stopped["revision"], started["revision"]);
    assert_eq!(stopped["playback"]["current"]["stopped"], true);
    assert!(stopped["playback"]["tailId"].is_null());
    table.close().await;
}

#[tokio::test]
async fn a_second_gm_must_take_over_the_mix_and_cannot_restore_a_revoked_presentation() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let tv = connect(&table, 1).await;
    let joined = table.seat("Mira").await;
    table.pair(&joined.token, "Mira", true);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", joined.token).parse().unwrap(),
    );
    let remote = |input: Value| {
        let who = authed(host, &headers).ok().unwrap();
        screen::remote(
            host.clone(),
            &headers,
            who,
            json!({"input":playback_input(input)}),
        )
    };
    let mut request = review(&table, &scene, 1, 1).await;
    request["action"] = json!("preview");
    let approved = remote(request.clone()).await.ok().unwrap().0;
    request["action"] = json!("show");
    request["proof"] = approved["preview"]["proof"].clone();
    let _ = remote(request).await.ok().unwrap();
    let proposal = poll(&table, &tv, Value::Null, Value::Null).await;
    let frame = poll(
        &table,
        &tv,
        Value::Null,
        report(&proposal["playback"]["pending"], "ready"),
    )
    .await;
    let p = &frame["playback"]["current"];
    let mut ctl = json!({"action":"playback","target":1,"playback":{"id":p["id"],"seq":p["seq"],"op":"pause"}});
    assert!(command(host, ctl.clone()).await.is_err());
    ctl["playback"]["op"] = json!("takeover");
    let updated = command(host, ctl.clone()).await.unwrap();
    ctl["revision"] = updated["revision"].clone();
    ctl["epoch"] = updated["epoch"].clone();
    ctl["presentationId"] = updated["presentationId"].clone();
    ctl["playback"]["seq"] = updated["playback"]["seq"].clone();
    ctl["playback"]["op"] = json!("pause");
    assert!(remote(ctl.clone()).await.is_err());
    command(host, ctl).await.unwrap();
    let mut registry = players::load(&state);
    registry[0].gm = false;
    players::save(&state, &registry).unwrap();
    assert!(!fetch(&table, &tv, p, 0).await.status().is_success());
    let after = poll(&table, &tv, report(p, "playing"), Value::Null).await;
    assert!(after["playback"]["current"].is_null());
    assert_eq!(after["state"], "blank");
    table.close().await;
}

#[tokio::test]
#[ignore = "requires local FFmpeg with AAC support"]
async fn prepared_audio_over_the_lan_matches_the_reviewed_bytes() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("pulse.mp3");
    let input = include_bytes!("../../../../../../web/click.mp3");
    std::fs::write(&source, input.repeat(4)).unwrap();
    let file = clips::import(&state, &campaign, &source, None, |_| Ok(())).unwrap();
    let id = file["id"].as_str().unwrap();
    let listed = || {
        scenes::command(&state, json!({"action":"list","mapAnnotationsV1":true})).unwrap()["clips"]
            [0]
        .clone()
    };
    clips::prepare(
        &state,
        &campaign,
        id,
        listed()["revision"].as_str().unwrap(),
        0,
        1400,
        Some(0),
    )
    .unwrap();
    let cut = listed()["cuts"][0].clone();
    assert_eq!(cut["approved"], true);
    let cut_id = cut["id"].as_str().unwrap();
    let rev = cut["revision"].as_str().unwrap();
    let key = format!("{campaign}.{id}.{cut_id}.{rev}.audio");
    let mut review = clips::preview(&state, &key).unwrap();
    let expected = review.read(0, review.size - 1).unwrap();
    let scene = save_mix(&state, id, cut_id);
    let token = connect(&table, 1).await;
    let active = begin(&table, &token, &scene, 1).await;
    let track = &active["tracks"][0];
    let parts = track["times"].as_array().unwrap().len();
    assert!(track["lastSampleMs"].as_u64().unwrap() < track["mediaEndMs"].as_u64().unwrap());
    let mut cursor = 0;
    for index in 0..=parts {
        let response = fetch(&table, &token, &active, index).await;
        assert_eq!(response.status(), StatusCode::OK);
        let data = response.bytes().await.unwrap();
        assert_eq!(&data[4..8], if index == 0 { b"ftyp" } else { b"moof" });
        assert!(data[..] == expected[cursor..cursor + data.len()]);
        cursor += data.len();
        if index == 0 {
            let index_len = 32 + 12 * parts;
            assert_eq!(
                expected[cursor..cursor + 4],
                (index_len as u32).to_be_bytes()
            );
            assert_eq!(&expected[cursor + 4..cursor + 8], b"sidx");
            cursor += index_len;
        }
    }
    assert_eq!(cursor, expected.len());
    table.close().await;
}

#[tokio::test]
async fn pending_group_switch_blocks_old_mix_actions_but_keeps_calibration_and_emergency_stop() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (clip, cut, _) = clips::test_playback_clip(&state);
    let mut scene = save_mix(&state, &clip, &cut);
    scene["audioGroups"][0]["mode"] = json!("cues");
    scene["tracks"][0]["kind"] = json!("effect");
    scene["tracks"][0]["loop"] = json!(false);
    let first = connect(&table, 1).await;
    let _second = connect(&table, 2).await;
    let active = begin(&table, &first, &scene, 1).await;
    let pending = command(host, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    assert!(pending["screens"][0]["pendingPlayback"]["id"].is_string());
    for op in ["pause", "trigger"] {
        let input = json!({"action":"playback","target":1,"playback":{
            "op":op,"id":active["id"],"seq":active["seq"],"trackId":scene["tracks"][0]["id"]
        }});
        let result = command(host, input).await;
        assert!(result.unwrap_err().contains("switch"));
    }
    let calibrated = command(
        host,
        json!({"action":"playback","target":1,"playback":{"op":"calibrate","value":0.25}}),
    )
    .await
    .unwrap();
    assert_eq!(calibrated["calibration"]["volume"], 0.25);
    assert_eq!(
        calibrated["pendingPlayback"]["id"],
        pending["screens"][0]["pendingPlayback"]["id"]
    );
    let stopped = command(host, json!({"action":"stopAudio"})).await.unwrap();
    assert_eq!(stopped["playback"]["stopped"], true);
    assert!(
        stopped["screens"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["pendingPlayback"].is_null())
    );
    table.close().await;
}

#[tokio::test]
async fn cancelling_a_switch_from_one_tv_keeps_the_group_live_without_playback_errors() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let first = connect(&table, 1).await;
    let _second = connect(&table, 2).await;
    let active = begin(&table, &first, &scene, 1).await;
    let pending = command(host, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    let switch = &pending["screens"][0]["pendingPlayback"]["id"];
    assert!(switch.is_string());
    assert_eq!(pending["screens"][1]["pendingPlayback"]["id"], *switch);
    let cancel = json!({"action":"playback","target":2,"playback":{"op":"cancel","id":switch}});
    let cancelled = command(host, cancel.clone()).await.unwrap();
    let screens = cancelled["screens"].as_array().unwrap();
    assert_eq!(screens.len(), 2);
    assert_eq!(screens[0]["playback"]["id"], active["id"]);
    for screen in screens {
        assert!(screen["pendingPlayback"].is_null());
        assert!(screen["playbackError"].is_null());
    }
    // A delayed second click cannot cancel any replacement.
    let next = command(host, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    assert_ne!(next["screens"][0]["pendingPlayback"]["id"], *switch);
    assert!(command(host, cancel).await.is_err());
    table.close().await;
}

#[tokio::test]
async fn only_a_reapproved_whole_audience_can_replace_a_buffering_show() {
    let table = plain_table().await;
    let host = &table.served;
    let state = table.app.state::<AppState>();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let scene = save_mix(&state, &id, &cut);
    let first = connect(&table, 1).await;
    let second = connect(&table, 2).await;
    let old = command(host, review(&table, &scene, 0, 0).await)
        .await
        .unwrap();
    assert_eq!(old["supersedePlayback"], true);
    let previous = &old["screens"][0]["pendingPlayback"]["id"];
    assert!(previous.is_string());
    let approved = async |target: u8, message: bool, supersede: &Value| {
        let mut input = if message {
            json!({"action":"preview","target":target,"message":"End of the act"})
        } else {
            json!({"action":"preview","target":target,"scene":scene,"routing":{"audioTarget":target}})
        };
        input["supersedePlaybackId"] = supersede.clone();
        let preview = command(host, input.clone()).await.unwrap();
        input["revision"] = preview["revision"].clone();
        input["epoch"] = preview["epoch"].clone();
        input["proof"] = preview["preview"]["proof"].clone();
        input["action"] = json!("show");
        input
    };
    for message in [false, true] {
        assert!(
            command(host, approved(1, message, previous).await)
                .await
                .is_err()
        );
        assert!(
            command(host, approved(0, message, &Value::Null).await)
                .await
                .is_err()
        );
    }
    let mut tampered = approved(0, false, &Value::Null).await;
    tampered["supersedePlaybackId"] = previous.clone();
    assert!(command(host, tampered).await.is_err());
    let delayed = approved(0, false, previous).await;
    let cancel = json!({"action":"cancelShow","target":0,"proof":delayed["proof"],
        "revision":delayed["revision"],"epoch":delayed["epoch"]});
    let preserved = command(host, cancel.clone()).await.unwrap();
    assert_eq!(preserved["cancelledRevision"], delayed["revision"]);
    assert_eq!(preserved["revision"], delayed["revision"]);
    assert_eq!(preserved["screens"][0]["pendingPlayback"]["id"], *previous);
    assert!(command(host, delayed).await.is_err());
    let next = approved(0, false, previous).await;
    let replacement = command(host, next.clone()).await.unwrap();
    let id = &replacement["screens"][0]["pendingPlayback"]["id"];
    assert_ne!(id, previous);
    assert_eq!(replacement["screens"][1]["pendingPlayback"]["id"], *id);
    assert!(command(host, next).await.is_err());
    let late = command(host, cancel).await.unwrap();
    assert_eq!(late["screens"][0]["pendingPlayback"]["id"], *id);
    for token in [&first, &second] {
        let reply = poll(
            &table,
            token,
            Value::Null,
            json!({"id":previous,"seq":0,"status":"ready"}),
        )
        .await;
        assert_eq!(reply["playback"]["pending"]["id"], *id);
        assert_eq!(reply["state"], "blank");
    }
    let still = command(host, approved(0, true, id).await).await.unwrap();
    for screen in still["screens"].as_array().unwrap() {
        assert!(screen["pendingPlayback"].is_null());
        assert_eq!(screen["title"], "Quick message");
    }
    table.close().await;
}
