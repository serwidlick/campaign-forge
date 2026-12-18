use super::*;
mod checks;
mod controls;
mod countdown;
mod encounter_save;
mod fog;
mod observer;
mod performance;
mod tools;
mod visuals;
use base64::prelude::*;
use uuid::Uuid;

fn sample() -> Value {
    json!({
        "id":"","name":"Private tavern plan","version":crate::storage::scenes::LATEST_SCENE_VERSION,"canvas":[16,9],"order":1,"notes":"Do not broadcast!",
        "items":[
            {"id":Uuid::new_v4().to_string(),"kind":"text","text":"Meet at dawn","rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()},
            {"id":Uuid::new_v4().to_string(),"kind":"image","hidden":true,"rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()}
        ]
    })
}

#[tokio::test]
async fn a_whole_handout_can_be_recovered_but_cannot_grant_a_live_proof() {
    use crate::storage::SaveElementInput;
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let campaign = table.app.state::<AppState>();
    let page = campaign.create_element("location", "Ferry", None).unwrap();
    let id = page.meta.id;
    campaign
        .save_element(SaveElementInput {
            id: id.clone(),
            name: "Ferry".into(),
            tags: vec![],
            body: "At dawn".into(),
            extra: Some(serde_json::from_value(json!({"shared":true})).unwrap()),
            base_version: Some(page.version),
        })
        .unwrap();
    let mut scene = sample();
    scene["items"][0]["kind"] = json!("handout");
    scene["items"][0]["text"] = Value::Null;
    scene["items"][0]["sourceId"] = json!(id);
    let (show, _) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    let pending = poll_media(&table, &token, None).await;
    let recover = || command(s, json!({"action":"readLive"}));
    assert!(recover().await.is_err());
    poll_media(&table, &token, pending["revision"].as_u64()).await;
    let edit = command(s, json!({"action":"editLive"})).await;
    assert!(edit.is_err(), "whole page opened a live link");
    assert!(
        command(s, json!({"action":"beginTool","tool":"pointer"}))
            .await
            .is_err()
    );
    let copy = recover().await.unwrap();
    assert_eq!(copy["liveEligibility"], "wholeBody");
    assert_eq!(copy["live"]["notes"], scene["notes"]);
    assert!(copy.get("liveProof").is_none());
    assert!(
        command(
            s,
            json!({"action":"updateLive","scene":sample(),"proof":""})
        )
        .await
        .is_err()
    );
    assert!(pending.get("liveEligibility").is_none());
    assert!(pending.get("lastPaint").is_none());
    table.close().await;
}

#[tokio::test]
async fn imported_artwork_needs_current_approval_during_preview_fetch_and_renewal() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(10, 10)
        .write_to(&mut bytes, image::ImageFormat::Png)
        .unwrap();
    let imported = gm(
        json!({"action":"import","name":"bar.png","data":BASE64_STANDARD.encode(bytes.get_ref())}),
    )
    .await
    .unwrap();
    let mut scene = sample();
    scene["items"][0]["kind"] = json!("image");
    scene["items"][0]["sourceId"] = imported["id"].clone();
    assert!(gm(json!({"action":"render","scene":scene})).await.is_err());
    let approved=gm(json!({"action":"approve","id":imported["id"],"approved":true,"revision":imported["revision"]})).await.unwrap();
    let (show, pixels) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    let a = poll_media(&table, &token, None).await;
    assert!(frame(&table, &token, &a).await.status().is_success());
    let (inline, bytes) = read_inline(poll_inline(&table, &token, None).await).await;
    assert_eq!(inline, a);
    assert_eq!(BASE64_STANDARD.encode(bytes), pixels);
    let confirm = || {
        request(
            &table.http,
            &table.origin,
            "frame",
            &token,
            json!({"frame":inline["frame"],"revision":inline["revision"],"confirm":true}),
        )
    };
    assert_eq!(read(confirm().await).await, json!({"valid":true}));
    gm(json!({"action":"approve","id":imported["id"],"approved":false,"revision":approved["revision"]})).await.unwrap();
    assert_eq!(confirm().await.status(), StatusCode::CONFLICT);
    assert!(!frame(&table, &token, &a).await.status().is_success());
    assert_eq!(
        read(poll_inline(&table, &token, None).await).await["state"],
        "blank"
    );
    assert!(gm(json!({"action":"render","scene":scene})).await.is_err());
    table.close().await;
}

async fn poll_media(table: &Table, token: &str, ack: Option<u64>) -> Value {
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"dimensions":[1280,720],"ack":ack}),
        )
        .await,
    )
    .await
}

async fn poll_inline(table: &Table, token: &str, ack: Option<u64>) -> reqwest::Response {
    request(
        &table.http,
        &table.origin,
        "poll",
        token,
        json!({"pages":1,"dimensions":[1280,720],"ack":ack,"motion":true,"inlineFrame":true}),
    )
    .await
}

async fn read_inline(response: reqwest::Response) -> (Value, Bytes) {
    assert_eq!(response.status(), StatusCode::OK);
    let headers = response.headers();
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::CONTENT_TYPE], "image/png");
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    let metadata = headers["x-screen-frame"].as_bytes();
    assert!(metadata.len() <= 1024);
    let data = serde_json::from_slice(metadata).unwrap();
    (data, response.bytes().await.unwrap())
}

async fn poll_motion(table: &Table, token: &str, previous: &Value) -> Value {
    read(
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"dimensions":[1280,720],"ack":previous,"motion":true}),
        )
        .await,
    )
    .await
}

async fn frame(table: &Table, token: &str, item: &Value) -> reqwest::Response {
    request(
        &table.http,
        &table.origin,
        "frame",
        token,
        json!({"frame":item["frame"],"revision":item["revision"]}),
    )
    .await
}

async fn review(table: &Table, scene: &Value, target: u8) -> (Value, String) {
    let preview = command(
        &table.served,
        json!({"action":"preview","scene":scene,"target":target}),
    )
    .await
    .unwrap();
    let show = json!({"action":"show","scene":scene,"target":target,"epoch":preview["epoch"],"revision":preview["revision"],"proof":preview["preview"]["proof"]});
    (
        show,
        preview["preview"]["data"].as_str().unwrap().to_string(),
    )
}

// A TV waits for the following revision in the same request that carries
// the paint receipt. Stop waiting once the host records that receipt.
async fn paint(table: &Table, target: usize, token: &str) -> Value {
    let wait_for = |display: &'static str| async move {
        loop {
            let status = command(&table.served, json!({"action":"status", "target":target}))
                .await
                .unwrap();
            assert!(status.get("liveProof").is_none());
            if status["display"] == display {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(6), wait_for("sending"))
        .await
        .unwrap();
    let fresh = poll_media(table, token, None).await;
    assert_eq!(fresh.as_object().unwrap().len(), 3);
    assert!(frame(table, token, &fresh).await.status().is_success());
    tokio::select! {
        _ = poll_media(table, token, fresh["revision"].as_u64()) => panic!("Missing receipt"),
        _ = wait_for("showing") => {}
    }
    fresh
}

#[tokio::test]
async fn gm_pointer_wakes_only_opted_in_confirmed_tvs_without_replacing_the_picture() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &a, None).await;
    poll_media(&table, &b, None).await;
    let (show, _) = review(&table, &sample(), 0).await;
    command(s, show).await.unwrap();
    let (one, two) = tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b));
    let edit = command(s, json!({"action":"editLive","target":0}))
        .await
        .unwrap();
    // A valid edit proof cannot send a cursor, even before a tool is active.
    assert!(
        command(
            s,
            json!({"action":"pointer","target":0,"proof":edit["liveProof"],"point":[0.1,0.1]})
        )
        .await
        .is_err()
    );
    let grant = command(s, json!({"action":"beginTool","tool":"pointer","target":0}))
        .await
        .unwrap();
    assert!(
        command(
            s,
            json!({"action":"pointer","target":0,"proof":grant["toolProof"],"point":[0.1,0.1]})
        )
        .await
        .is_err()
    );
    let sequence = std::cell::Cell::new(0u64);
    let point = |target, value: Value| {
        let seq = sequence.get() + 1;
        sequence.set(seq);
        command(
            s,
            json!({
                "action":"pointer","target":target,"proof":grant["toolProof"],"point":value,
                "sample":{"op":"send","seq":seq,"id":format!("{seq:032x}")},
            }),
        )
    };
    let poll = |token, prior: &Value, seq| {
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({"pages":1,"dimensions":[1280,720],"ack":prior["revision"],"pointerSeq":seq,"inlineFrame":true}),
        )
    };
    assert!(point(1, json!([0.5, 0.5])).await.is_err());
    assert!(point(0, json!([1.01, 0.25])).await.is_err());
    assert!(point(0, json!([0.25, -0.01])).await.is_err());
    let (response, status) = tokio::join!(poll(&a, &one, 0), async {
        tokio::time::sleep(Duration::from_millis(10)).await;
        point(0, json!([0.25, 0.75])).await.unwrap()
    });
    assert_eq!(status["revision"], edit["revision"]);
    assert!(status.get("live").is_none());
    assert!(status.get("pointer").is_none());
    assert_eq!(
        read(response).await,
        json!({
            "state":"pointer","revision":one["revision"],"seq":1,"sampleId":format!("{:032x}",4),"point":[0.25,0.75]
        })
    );
    point(0, json!([0.5, 0.5])).await.unwrap();
    point(0, json!([0.0, 1.0])).await.unwrap();
    // A slower TV receives only the latest coordinates, without GM metadata.
    assert_eq!(
        read(poll(&b, &two, 0).await).await,
        json!({
            "state":"pointer","revision":two["revision"],"seq":3,"sampleId":format!("{:032x}",6),"point":[0.0,1.0]
        })
    );
    assert_eq!(poll_media(&table, &a, Some(0)).await, one);
    let (full, _) = read_inline(poll(&a, &json!({"revision":0}), 0).await).await;
    assert_eq!(full["frame"], one["frame"]);
    assert_eq!(
        full["pointer"],
        json!({"seq":3,"sampleId":format!("{:032x}",6),"point":[0.0,1.0]})
    );
    point(0, Value::Null).await.unwrap();
    let hidden = read(poll(&a, &one, 3).await).await;
    assert_eq!(hidden["state"], "pointer");
    assert!(hidden["point"].is_null());
    assert!(frame(&table, &a, &one).await.status().is_success());
    point(0, json!([0.75, 0.25])).await.unwrap();
    command(s, json!({"action":"blank","target":1}))
        .await
        .unwrap();
    let blank = read(poll(&a, &one, 4).await).await;
    assert_eq!(blank["state"], "blank");
    assert!(blank.get("pointer").is_none());
    assert!(point(0, json!([0.2, 0.2])).await.is_err());
    table.close().await;
}

#[tokio::test]
async fn slow_tv_receives_overlapping_pings_on_poll_and_frame_renewal() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let (show, _) = review(&table, &sample(), 1).await;
    command(s, show).await.unwrap();
    let picture = paint(&table, 1, &token).await;
    let revision = picture["revision"].as_u64().unwrap();
    let poll = |ack: u64, seq: u64| {
        request(
            &table.http,
            &table.origin,
            "poll",
            &token,
            json!({"pages":1,"dimensions":[1280,720],"ack":ack,"pointerSeq":seq,"tableMarks":true}),
        )
    };
    // A previous sequence number forces an immediate capabilities refresh.
    let _ = read(poll(revision, 99).await).await;
    let grant = command(s, json!({"action":"beginTool","tool":"ping"}))
        .await
        .unwrap();
    for (seq, x, color) in [(1, 0.2, "#FF9933"), (2, 0.8, "#3366ff")] {
        let status = command(
            s,
            json!({
                "action":"pointer","proof":grant["toolProof"],"point":[x,0.4],
                "sample":{"op":"send","seq":seq,"id":format!("{seq:032x}")},
                "mark":{"kind":"ping"},"color":color
            }),
        )
        .await
        .unwrap();
        assert_eq!(status["revision"], revision);
    }
    let latest = read(poll(revision, 0).await).await;
    assert_eq!(latest["state"], "pointer");
    let full = read(poll(0, 0).await).await;
    assert_eq!(full["frame"], picture["frame"]);
    for payload in [&latest, &full["pointer"]] {
        assert!(payload.get("point").is_none() && payload.get("color").is_none());
        assert_eq!(payload["pings"][1]["point"], json!([0.8, 0.4]));
        assert_eq!(payload["mark"], json!({"kind":"ping"}));
        assert_eq!(payload["pings"][0]["color"], "#FF9933");
        assert_eq!(payload["pings"][1]["color"], "#3366ff");
        assert_eq!(payload["pings"][1]["seq"], payload["seq"]);
    }
    table.close().await;
}

#[tokio::test]
async fn live_motion_is_opt_in_and_bound_to_each_tvs_confirmed_predecessor() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    // Different revision histories, then both TVs receive the same picture.
    command(s, json!({"action":"blank","target":1}))
        .await
        .unwrap();
    poll_media(&table, &a, None).await;
    poll_media(&table, &b, None).await;
    let mut scene = sample();
    scene["items"][0]["rect"] = json!([0.0, 0.0, 0.5, 0.5]);
    let (show, _) = review(&table, &scene, 0).await;
    command(s, show).await.unwrap();
    let (first, second) = tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b));
    assert_ne!(first["revision"], second["revision"]);

    let linked = command(s, json!({"action":"editLive","target":0}))
        .await
        .unwrap();
    scene["items"][0]["rect"] = json!([0.25, 0.25, 0.5, 0.5]);
    let edit = command(
        s,
        json!({
            "action":"updateLive","target":0,"scene":scene,"proof":linked["liveProof"],
            "revision":linked["revision"],"epoch":linked["epoch"]
        }),
    );
    let receive = async {
        let (one, two) = tokio::join!(
            poll_motion(&table, &a, &first["revision"]),
            poll_inline(&table, &b, second["revision"].as_u64()),
        );
        let (two, _) = read_inline(two).await;
        for (next, prior) in [(&one, &first), (&two, &second)] {
            assert_eq!(next.as_object().unwrap().len(), 4);
            assert_eq!(
                next["motion"],
                json!({
                    "previous":prior["revision"],"from":[0,0,960,540],"to":[480,270,960,540]
                })
            );
        }
        // Even while the transform is available, an older browser or a
        // different acknowledged revision gets just the normal frame.
        let legacy = poll_media(&table, &a, first["revision"].as_u64()).await;
        let stale = poll_motion(&table, &a, &second["revision"]).await;
        for plain in [legacy, stale] {
            assert_eq!(plain["frame"], one["frame"]);
            assert!(plain.get("motion").is_none());
        }
        tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b))
    };
    let (reply, (painted, _)) = tokio::join!(edit, receive);
    let reply = reply.unwrap();
    assert_eq!(reply["display"], "showing");
    assert!(reply.get("motion").is_none());
    let repeat = poll_motion(&table, &a, &first["revision"]).await;
    assert!(repeat.get("motion").is_none());

    // A normal, separately previewed Show is never an animated edit.
    scene["items"][0]["rect"] = json!([0.5, 0.5, 0.5, 0.5]);
    let (show, _) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    let normal = poll_motion(&table, &a, &painted["revision"]).await;
    assert_ne!(normal["frame"], painted["frame"]);
    assert!(normal.get("motion").is_none());
    command(s, json!({"action":"blank","target":1}))
        .await
        .unwrap();
    let blank = poll_motion(&table, &a, &normal["revision"]).await;
    assert_eq!(blank["state"], "blank");
    assert!(blank.get("motion").is_none());
    table.close().await;
}

#[tokio::test]
async fn separately_presented_copies_are_independent_even_when_pixels_match() {
    let table = plain_table().await;
    let host = &table.served;
    let one = pair_display(host, &table.http, &table.origin).await;
    let two = pending_display(&table, 2).await;
    command(host, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    let scene = sample();
    for (target, token) in [(1, &one), (2, &two)] {
        poll_media(&table, token, None).await;
        let (show, _) = review(&table, &scene, target).await;
        command(host, show).await.unwrap();
        paint(&table, usize::from(target), token).await;
        assert!(
            command(host, json!({"action":"editLive","target":target}))
                .await
                .is_ok()
        );
    }
    let group = command(host, json!({"action":"status","target":0}))
        .await
        .unwrap();
    assert_eq!(group["display"], "mixed");
    assert_ne!(
        group["screens"][0]["presentationId"],
        group["screens"][1]["presentationId"]
    );
    assert!(
        command(host, json!({"action":"editLive","target":0}))
            .await
            .is_err()
    );
    assert!(
        command(
            host,
            json!({"action":"beginTool","tool":"pointer","target":0})
        )
        .await
        .is_err()
    );
    table.close().await;
}

#[tokio::test]
async fn live_edits_follow_confirmed_frames_and_cannot_move_between_screens() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &a, None).await;
    poll_media(&table, &b, None).await;
    let scene = sample();
    let (show, _) = review(&table, &scene, 0).await;
    let preview_proof = show["proof"].clone();
    command(s, show).await.unwrap();
    let edit = |target| command(s, json!({"action":"editLive", "target":target}));
    assert!(edit(0).await.is_err());
    let (first, _) = tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b));
    let linked = edit(0).await.unwrap();
    assert!(linked["liveProof"].is_string());
    assert_eq!(linked["live"]["items"][0]["text"], "Meet at dawn");
    let mut draft = linked["live"].clone();
    draft["items"][0]["text"] = json!("Meet at sunset");
    let update = |target, proof: &Value, scene: &Value| {
        command(
            s,
            json!({"action":"updateLive","target":target,"proof":proof,"scene":scene}),
        )
    };
    assert!(update(1, &linked["liveProof"], &draft).await.is_err());
    assert!(update(0, &preview_proof, &draft).await.is_err());
    let mut different = draft.clone();
    different["id"] = json!(Uuid::new_v4().to_string());
    assert!(update(0, &linked["liveProof"], &different).await.is_err());
    assert!(update(0, &linked["liveProof"], &Value::Null).await.is_err());
    assert!(frame(&table, &a, &first).await.status().is_success());

    let reply = {
        let updating = update(0, &linked["liveProof"], &draft);
        tokio::pin!(updating);
        let next = tokio::select! {
            reply = &mut updating => panic!("Finished before both TV receipts: {reply:?}"),
            next = paint(&table, 1, &a) => next,
        };
        assert_ne!(next["frame"], first["frame"]);
        assert!(!frame(&table, &a, &first).await.status().is_success());
        assert!(edit(0).await.is_err());
        let (reply, _) = tokio::join!(&mut updating, paint(&table, 2, &b));
        reply.unwrap()
    };
    assert_eq!(reply["display"], "showing");
    assert!(reply["liveProof"].is_string());
    assert_ne!(reply["liveProof"], linked["liveProof"]);
    assert!(reply.get("preview").is_none());
    assert!(reply.get("live").is_none());
    // Even a new status revision cannot revive the previous live approval.
    assert!(update(0, &linked["liveProof"], &draft).await.is_err());
    assert_eq!(edit(0).await.unwrap()["liveProof"], reply["liveProof"]);
    let single = edit(1).await.unwrap();
    draft["items"][0]["hidden"] = json!(true);
    let (reply, _) = tokio::join!(
        update(1, &single["liveProof"], &draft),
        paint(&table, 1, &a),
    );
    let reply = reply.unwrap();
    assert_eq!(reply["display"], "showing");
    assert!(edit(0).await.is_err());
    assert_eq!(
        edit(2).await.unwrap()["live"]["items"][0]["text"],
        "Meet at sunset"
    );
    command(s, json!({"action":"blank","target":1}))
        .await
        .unwrap();
    assert!(update(1, &reply["liveProof"], &draft).await.is_err());
    assert_eq!(poll_media(&table, &a, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn a_missing_second_receipt_stops_the_group_until_both_displays_confirm() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &a, None).await;
    poll_media(&table, &b, None).await;
    let mut draft = sample();
    let (show, _) = review(&table, &draft, 0).await;
    command(s, show).await.unwrap();
    tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b));
    let edit = || command(s, json!({"action":"editLive","target":0}));
    let linked = edit().await.unwrap();
    draft["items"][0]["text"] = json!("At sunset");
    let update = |scene: &Value| {
        command(
            s,
            json!({
                "action":"updateLive","target":0,"scene":scene,"proof":linked["liveProof"]
            }),
        )
    };
    // The second TV stops polling. The first can finish, but the host must
    // not grant the controller another group edit on that receipt alone.
    let (result, painted) = tokio::join!(update(&draft), paint(&table, 1, &a));
    assert!(result.unwrap_err().contains("unconfirmed"));
    assert!(edit().await.is_err());
    let mut queued = draft.clone();
    queued["items"][0]["text"] = json!("Keep private");
    assert!(update(&queued).await.is_err());
    assert!(frame(&table, &a, &painted).await.status().is_success());
    paint(&table, 2, &b).await;
    let resumed = edit().await.unwrap();
    assert_eq!(resumed["live"]["items"][0]["text"], "At sunset");
    assert_ne!(resumed["liveProof"], linked["liveProof"]);
    assert!(update(&queued).await.is_err());
    table.close().await;
}

#[tokio::test]
async fn a_scene_is_private_until_reviewed_and_each_screen_owns_its_confirmed_copy() {
    let table = plain_table().await;
    let s = &table.served;
    let first = pair_display(s, &table.http, &table.origin).await;
    let second = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    let scene = sample();
    poll_media(&table, &first, None).await;
    // An old text-only TV blocks the entire group.
    assert!(
        command(s, json!({"action":"preview","scene":scene,"target":0}))
            .await
            .is_err()
    );
    poll_media(&table, &second, None).await;
    let (show, approved) = review(&table, &scene, 0).await;
    assert_eq!(poll_media(&table, &first, None).await["state"], "blank");
    command(s, show).await.unwrap();
    let a = poll_media(&table, &first, None).await;
    let b = poll_media(&table, &second, None).await;
    assert_eq!(a.as_object().unwrap().len(), 3);
    assert_eq!(a["state"], "present");
    assert!(a["frame"].is_string());
    assert_ne!(a["frame"], b["frame"]);
    assert!(!frame(&table, &second, &a).await.status().is_success());
    assert!(!frame(&table, "", &a).await.status().is_success());
    let response = frame(&table, &first, &a).await;
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        BASE64_STANDARD.encode(response.bytes().await.unwrap()),
        approved
    );
    let edit = || command(s, json!({"action":"editLive","includeFrame":true}));
    let preview = || command(s, json!({"action":"readLive","includeFrame":true}));
    assert!(edit().await.is_err());
    assert!(preview().await.is_err());
    assert!(
        command(s, json!({"action":"readLive","target":1}))
            .await
            .is_err()
    );
    let (a2, b2) = tokio::join!(
        poll_media(&table, &first, a["revision"].as_u64()),
        poll_inline(&table, &second, b["revision"].as_u64())
    );
    // A checked renewal for an unchanged image stays a small JSON reply.
    assert!(!b2.headers().contains_key("x-screen-frame"));
    let b2 = read(b2).await;
    assert_eq!((a2, b2), (a.clone(), b.clone()));
    let ready = edit().await.unwrap();
    assert!(ready.get("liveFrame").is_none());
    assert_eq!(ready["liveEligibility"], "ready");
    assert_eq!(ready["lastPaint"]["revision"], a["revision"]);
    let recovered = command(s, json!({"action":"readLive","target":1}))
        .await
        .unwrap();
    assert!(recovered.get("liveProof").is_none());
    assert!(recovered.get("liveFrame").is_none());
    assert_eq!(recovered["live"], ready["live"]);
    // Layout reads never acquire a render slot or expose artwork, even
    // when a caller attempts to request a still image.
    {
        let state = table.app.state::<AppState>();
        let _busy = state.scene_renders.try_acquire_many(2).unwrap();
        let snapshot = preview().await.unwrap();
        assert!(snapshot.get("liveFrame").is_none());
        assert_eq!(snapshot["live"], ready["live"]);
        assert!(snapshot.get("liveProof").is_none());
    }
    let mut live = ready["live"].clone();
    assert_eq!(live["notes"], scene["notes"]);
    live["items"][0]["text"] = json!("Meet at dusk");
    let (show, _) = review(&table, &live, 1).await;
    command(s, show).await.unwrap();
    assert!(!frame(&table, &first, &a).await.status().is_success());
    assert_eq!(
        command(s, json!({"action":"editLive","target":2}))
            .await
            .unwrap()["live"]["items"][0]["text"],
        "Meet at dawn"
    );
    let changed = poll_media(&table, &first, None).await;
    assert_ne!(changed["frame"], a["frame"]);
    let blank = read(
        request(
            &table.http,
            &table.origin,
            "poll",
            &first,
            json!({"pages":1,"dimensions":[800,600],"failed":changed["revision"]}),
        )
        .await,
    )
    .await;
    assert_eq!(blank["state"], "blank");
    assert_eq!(
        command(s, json!({"action":"status"})).await.unwrap()["failed"],
        true
    );
    assert!(!frame(&table, &first, &changed).await.status().is_success());
    assert!(frame(&table, &second, &b).await.status().is_success());
    command(s, json!({"action":"blank","target":0}))
        .await
        .unwrap();
    assert!(!frame(&table, &second, &b).await.status().is_success());
    table.close().await;
}

#[tokio::test]
async fn replacing_a_public_map_between_polls_requires_fresh_review_before_a_live_pan() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let file = table._folder.path().join("assets/maps/shore.png");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let replace = |rgb: [u8; 3]| {
        image::RgbImage::from_pixel(16, 9, image::Rgb(rgb))
            .save(&file)
            .unwrap();
    };
    replace([0, 0, 255]);
    let map = table
        .app
        .state::<AppState>()
        .create_element(
            "map",
            "Shore",
            Some(
                serde_json::from_value(json!({"shared":true,"image":"assets/maps/shore.png"}))
                    .unwrap(),
            ),
        )
        .unwrap();
    let mut scene = sample();
    scene["items"][0] = json!({
        "id":Uuid::new_v4().to_string(), "kind":"map", "sourceId":map.meta.id,
        "rect":[0,0,1,1], "fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()
    });
    let (show, before) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    let painted = paint(&table, 1, &token).await;
    let linked = command(s, json!({"action":"editLive"})).await.unwrap();
    let mut next = linked["live"].clone();
    next["items"][0]["view"] = json!({"center":[0.3,0.4],"zoom":2});

    // No file watcher, renewal or frame request between the overwrite and the edit.
    replace([255, 0, 0]);
    // A correctable caption is no excuse to retain a revoked source.
    let mut invalid = next.clone();
    invalid["items"][1]["kind"] = json!("text");
    invalid["items"][1]["hidden"] = json!(false);
    invalid["items"][1]["text"] = json!("1/");
    assert!(
        command(
            s,
            json!({
                "action":"updateLive","sceneChecks":true,"scene":invalid,"proof":linked["liveProof"]
            })
        )
        .await
        .is_err()
    );
    let result = command(
        s,
        json!({
            "action":"updateLive","scene":next,"proof":linked["liveProof"]
        }),
    )
    .await;
    assert!(result.unwrap_err().contains("Preview"));
    let current = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(current["revision"], painted["revision"]);
    // Before any renewal, the original GM or a second GM must not be able
    // to reopen this stale source and acquire a brand new live proof.
    assert!(
        command(s, json!({"action":"editLive"}))
            .await
            .unwrap_err()
            .contains("Preview")
    );
    assert_eq!(poll_media(&table, &token, None).await["state"], "blank");

    let (show, after) = review(&table, &scene, 1).await;
    assert_ne!(before, after);
    command(s, show).await.unwrap();
    paint(&table, 1, &token).await;
    let fresh = command(s, json!({"action":"editLive"})).await.unwrap();
    let update = command(
        s,
        json!({"action":"updateLive","scene":next,"proof":fresh["liveProof"]}),
    );
    let (receipt, _) = tokio::join!(update, paint(&table, 1, &token));
    assert_eq!(receipt.unwrap()["display"], "showing");
    table.close().await;
}

#[tokio::test]
async fn replacing_the_last_copy_requires_a_new_preview_after_a_private_save() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let original = gm(json!({"action":"save","scene":sample()})).await.unwrap();
    let (show, _) = review(&table, &original, 1).await;
    command(s, show).await.unwrap();
    let first = paint(&table, 1, &token).await;
    let replacement = sample();
    let (stale, _) = review(&table, &replacement, 1).await;

    // The new file changes only GM notes. The incoming scene is unrelated,
    // and no status read or TV poll separates the save from Show.
    let mut newer = original.clone();
    newer["notes"] = json!("Private change");
    let newer = gm(json!({"action":"save","scene":newer})).await.unwrap();
    assert!(command(s, stale).await.unwrap_err().contains("Preview"));
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(status["revision"], first["revision"]);
    assert!(status["variant"].is_string());
    let preview = command(s, json!({"action":"preview","scene":replacement}))
        .await
        .unwrap();
    assert_eq!(preview["screens"][0]["variant"], status["variant"]);

    // Preserve the confirmed scene as a copy. Its old revision still
    // prevents an overwrite, and a copy doesn't invalidate the preview.
    let edit = command(s, json!({"action":"editLive"})).await.unwrap();
    assert_eq!(edit["live"], original);
    assert!(
        gm(json!({"action":"save","scene":edit["live"]}))
            .await
            .is_err()
    );
    let mut copy = edit["live"].clone();
    copy["id"] = json!("");
    copy["revision"] = json!(null);
    let copy = gm(json!({"action":"save","scene":copy})).await.unwrap();
    assert_ne!(copy["id"], newer["id"]);
    let library = gm(json!({"action":"list"})).await.unwrap();
    assert!(library["scenes"].as_array().unwrap().contains(&newer));
    command(
        s,
        json!({"action":"show","scene":replacement,"proof":preview["preview"]["proof"]}),
    )
    .await
    .unwrap();
    table.close().await;
}

#[tokio::test]
async fn disconnect_cannot_skip_a_new_last_copy_warning_between_status_polls() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let mut scene = gm(json!({"action":"save","scene":sample()})).await.unwrap();
    let (show, _) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    paint(&table, 1, &token).await;
    let before = command(s, json!({"action":"status"})).await.unwrap();
    assert!(before["variant"].is_null());
    let mut disconnect = json!({
        "action":"disconnect","epoch":before["epoch"],"revision":before["revision"]
    });
    scene["notes"] = json!("Private change");
    gm(json!({"action":"save","scene":scene})).await.unwrap();
    assert!(
        command(s, disconnect.clone())
            .await
            .unwrap_err()
            .contains("last live copy")
    );
    let after = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(after["display"], "showing");
    assert!(after["variant"].is_string());
    disconnect["proof"] = after["variant"].clone();
    command(s, disconnect).await.unwrap();
    table.close().await;
}

#[tokio::test]
async fn losing_a_second_tv_changes_the_last_copy_offer_and_saving_the_layout_clears_it() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    poll_media(&table, &a, None).await;
    poll_media(&table, &b, None).await;
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let mut draft = gm(json!({"action":"save","scene":sample()})).await.unwrap();
    draft["items"][0]["text"] = json!("Unsaved change");
    let (show, _) = review(&table, &draft, 0).await;
    command(s, show).await.unwrap();
    tokio::join!(paint(&table, 1, &a), paint(&table, 2, &b));
    let (stale, _) = review(&table, &sample(), 1).await;
    command(s, json!({"action":"blank","target":2}))
        .await
        .unwrap();
    assert!(command(s, stale).await.unwrap_err().contains("Preview"));
    let status = command(s, json!({"action":"status"})).await.unwrap();
    assert!(status["variant"].is_string());

    // Saving exactly the live layout advances only its disk revision.
    gm(json!({"action":"save","scene":draft})).await.unwrap();
    let saved = command(s, json!({"action":"status"})).await.unwrap();
    assert_eq!(saved["revision"], status["revision"]);
    assert!(saved["variant"].is_null());
    assert!(saved["screens"][0]["variant"].is_null());
    table.close().await;
}

#[tokio::test]
async fn a_disk_edit_invalidates_preview_but_live_edits_continue_until_deletion() {
    let table = plain_table().await;
    let s = &table.served;
    let token = pair_display(s, &table.http, &table.origin).await;
    poll_media(&table, &token, None).await;
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let scene = gm(json!({"action":"save","scene":sample()})).await.unwrap();
    let (show, _) = review(&table, &scene, 1).await;
    command(s, show).await.unwrap();
    let a = paint(&table, 1, &token).await;
    let (stale, _) = review(&table, &scene, 1).await;
    let mut updated = scene.clone();
    updated["name"] = json!("New private name");
    let updated = gm(json!({"action":"save","scene":updated})).await.unwrap();
    assert!(command(s, stale).await.is_err());
    assert!(frame(&table, &token, &a).await.status().is_success());

    // Discard in Prepare resumes the TV's copy, even if the file has since
    // changed. Its first edit must leave that newer file alone.
    let linked = command(s, json!({"action":"editLive"})).await.unwrap();
    let mut draft = linked["live"].clone();
    assert_eq!(draft["revision"], scene["revision"]);
    draft["items"][0]["text"] = json!("Meet at sunset");
    let update = command(
        s,
        json!({"action":"updateLive","proof":linked["liveProof"],"scene":draft}),
    );
    let (receipt, painted) =
        tokio::try_join!(update, async { Ok(paint(&table, 1, &token).await) }).unwrap();
    assert_eq!(receipt["display"], "showing");
    assert!(receipt["variant"].is_string());
    assert_ne!(painted["frame"], a["frame"]);
    assert!(
        command(s, json!({"action":"preview","scene":draft}))
            .await
            .is_err()
    );
    assert!(gm(json!({"action":"save","scene":draft})).await.is_err());
    let library = gm(json!({"action":"list"})).await.unwrap();
    assert_eq!(library["scenes"][0], updated);

    let mut delete = json!({"action":"delete","id":scene["id"],"revision":updated["revision"]});
    assert!(gm(delete.clone()).await.is_err());
    delete["epoch"] = receipt["epoch"].clone();
    delete["copies"] =
        json!([{"target":1,"revision":receipt["revision"],"variant":receipt["variant"]}]);
    let mut stale = delete.clone();
    stale["revision"] = json!("stale");
    assert!(gm(stale).await.is_err());
    assert!(frame(&table, &token, &painted).await.status().is_success());
    gm(delete).await.unwrap();
    assert!(!frame(&table, &token, &painted).await.status().is_success());
    assert_eq!(poll_media(&table, &token, None).await["state"], "blank");
    table.close().await;
}

#[tokio::test]
async fn deletion_requires_each_confirmed_variant_and_restore_stays_private() {
    let table = plain_table().await;
    let s = &table.served;
    let a = pair_display(s, &table.http, &table.origin).await;
    let b = pending_display(&table, 2).await;
    command(s, json!({"action":"allow","target":2}))
        .await
        .unwrap();
    let gm = |input| {
        screen::library(
            s.app.clone(),
            Some(s.screen.clone()),
            None,
            playback_input(input),
        )
    };
    let saved = gm(json!({"action":"save","scene":sample()})).await.unwrap();
    let mut live = saved.clone();
    for (target, token, caption) in [(1, &a, "First"), (2, &b, "Second")] {
        poll_media(&table, token, None).await;
        live["items"][0]["text"] = json!(caption);
        command(s, review(&table, &live, target).await.0)
            .await
            .unwrap();
        paint(&table, usize::from(target), token).await;
    }
    let removal = |status: &Value| {
        let copies:Vec<_>=status["screens"].as_array().unwrap().iter()
            .filter(|screen|screen["sceneId"]==saved["id"])
            .map(|screen|json!({"target":screen["target"],"revision":screen["revision"],"variant":screen["variant"]})).collect();
        assert_eq!(copies.len(), 2);
        assert_ne!(copies[0]["variant"], copies[1]["variant"]);
        json!({"action":"delete","id":saved["id"],"revision":saved["revision"],"epoch":status["epoch"],"copies":copies})
    };
    let stale = removal(&command(s, json!({"action":"status"})).await.unwrap());
    live["items"][0]["text"] = json!("New second");
    command(s, review(&table, &live, 2).await.0).await.unwrap();
    // Neither a sending replacement nor its new confirmation matches the
    // two copies the user reviewed. No TV is cleared on either failure.
    assert!(gm(stale.clone()).await.is_err());
    paint(&table, 2, &b).await;
    assert!(gm(stale).await.is_err());
    for (target, title) in [(1, "First"), (2, "New second")] {
        let read = command(s, json!({"action":"readLive","target":target}))
            .await
            .unwrap();
        assert_eq!(read["live"]["items"][0]["text"], title);
    }
    let status = command(s, json!({"action":"status"})).await.unwrap();
    gm(removal(&status)).await.unwrap();
    let restored = gm(json!({"action":"restore","id":saved["id"],"revision":saved["revision"]}))
        .await
        .unwrap();
    assert_eq!(restored, saved);
    for token in [&a, &b] {
        assert_eq!(poll_media(&table, token, None).await["state"], "blank");
    }
    table.close().await;
}

#[tokio::test]
async fn only_paired_gms_can_get_the_private_library_or_the_confirmation_proof() {
    let table = plain_table().await;
    let seat = table.seat("Player").await;
    for command in ["scene_command", "table_screen", "table_watch_screen"] {
        let input = if command == "scene_command" {
            json!({"action":"list"})
        } else {
            json!({"action":"editLive"})
        };
        let response = table
            .http
            .post(format!("{}/api/gm/call", table.origin))
            .bearer_auth(&seat.token)
            .json(&json!({"command":command,"args":{"input":input}}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    table.pair(&seat.token, "GM", true);
    let private = performance::gm(
        &table,
        &seat.token,
        "scene_command",
        json!({"action":"list"}),
    )
    .await;
    assert_eq!(
        private["sceneVersion"],
        crate::storage::scenes::LATEST_SCENE_VERSION
    );
    table.close().await;
}
