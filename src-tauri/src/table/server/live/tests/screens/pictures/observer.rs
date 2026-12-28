//! Exercise the same GM API used by both a joined app and a browser. A
//! monitor can display the current public output before its TV has painted.
use super::*;

#[tokio::test]
async fn watch_screen_does_not_confirm_paint_and_rejects_stale_assets() {
    let table = plain_table().await;
    let host = &table.served;
    let tv = pair_display(host, &table.http, &table.origin).await;
    poll_media(&table, &tv, None).await;
    let seat = table.seat("GM").await;
    let (show, png) = review(&table, &sample(), 1).await;
    let status = command(host, show).await.unwrap();
    let address = json!({
        "playbackRevision":crate::table::PLAYBACK_REVISION, "epoch":status["epoch"], "target":1, "pairingRevision":status["pairingRevision"]
    });
    let watch = |input| performance::gm(&table, &seat.token, "table_watch_screen", input);
    let read_asset = |input: &Value| {
        table
            .http
            .post(format!("{}/api/gm/v3/screen-asset", table.origin))
            .bearer_auth(&seat.token)
            .json(input)
            .send()
    };
    assert_eq!(
        read_asset(&address).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    table.pair(&seat.token, "Remote GM", true);

    let first = watch(address.clone()).await;
    assert_eq!(first["confirmed"], false);
    assert_eq!(first["output"]["state"], "present");
    assert_eq!(first["dimensions"], json!([1280, 720]));
    assert_eq!(first["output"]["revision"], status["revision"]);
    for private in [
        &tv,
        "Do not broadcast!",
        "Private tavern plan",
        "proof",
        "notes",
        "data",
    ] {
        assert!(!first["output"].to_string().contains(private));
    }
    let mut requested = address.clone();
    requested["revision"] = first["output"]["revision"].clone();
    requested["frame"] = first["output"]["frame"].clone();
    let asset = read_asset(&requested).await.unwrap();
    assert_eq!(asset.status(), StatusCode::OK);
    assert_eq!(asset.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(BASE64_STANDARD.encode(asset.bytes().await.unwrap()), png);
    // Observation and asset I/O cannot issue the frame for a TV or
    // acknowledge it. Only an actual receiver poll may start delivery.
    assert!(
        !frame(&table, &tv, &first["output"])
            .await
            .status()
            .is_success()
    );
    assert_eq!(
        command(host, json!({"action":"status"})).await.unwrap()["display"],
        "sending"
    );

    let mut after = address.clone();
    after["version"] = first["version"].clone();
    let (shown, confirmed) = tokio::join!(paint(&table, 1, &tv), watch(after));
    // A monitor that cannot draw pieces sees each of them as a new picture.
    let frame = first["output"]["frame"].as_str().unwrap();
    assert!(frame.starts_with(shown["frame"].as_str().unwrap()));
    assert_eq!(confirmed["confirmed"], true);
    assert_eq!(confirmed["lastPaint"]["revision"], shown["revision"]);
    assert!(confirmed["version"].as_u64() > first["version"].as_u64());
    let grant = command(host, json!({"action":"beginTool","tool":"pointer"}))
        .await
        .unwrap();
    command(
        host,
        json!({"action":"pointer","proof":grant["toolProof"],"point":[0.27,0.81],
        "sample":{"op":"send","seq":1,"id":format!("{:032x}",1)}}),
    )
    .await
    .unwrap();
    let mark = watch(address.clone()).await;
    assert_eq!(mark["output"]["pointer"]["point"], json!([0.27, 0.81]));
    assert_eq!(mark["output"]["frame"], first["output"]["frame"]);
    assert!(mark["version"].as_u64() > confirmed["version"].as_u64());
    assert!(!mark.to_string().contains(png.as_str()));

    let mut stale = requested.clone();
    stale["pairingRevision"] = json!(0);
    assert!(!read_asset(&stale).await.unwrap().status().is_success());
    let mut next = address.clone();
    next["version"] = mark["version"].clone();
    let blank = async {
        tokio::time::sleep(Duration::from_millis(30)).await;
        command(host, json!({"action":"blank"})).await.unwrap();
    };
    let (latest, _) = tokio::time::timeout(Duration::from_secs(2), async {
        tokio::join!(watch(next), blank)
    })
    .await
    .unwrap();
    assert_eq!(latest["output"]["state"], "blank");
    assert!(latest["output"].get("pointer").is_none());
    assert!(latest["version"].as_u64() > mark["version"].as_u64());
    assert!(!read_asset(&requested).await.unwrap().status().is_success());

    let preview = command(host, json!({"action":"preview","message":"Turn around."}))
        .await
        .unwrap();
    command(
        host,
        json!({"action":"show","message":"Turn around.","proof":preview["preview"]["proof"]}),
    )
    .await
    .unwrap();
    let message = watch(address).await;
    assert_eq!(message["output"]["text"], "Turn around.");
    assert_eq!(message["output"]["page"], 1);
    assert!(message["output"].get("frame").is_none());
    table.close().await;
}

#[tokio::test]
async fn watch_screen_rechecks_gm_authority_and_pairing_after_waiting() {
    use futures_util::FutureExt;
    let table = plain_table().await;
    let host = &table.served;
    let _tv = pair_display(host, &table.http, &table.origin).await;
    let seat = table.seat("GM").await;
    table.pair(&seat.token, "Remote GM", true);
    let status = command(host, json!({"action":"status"})).await.unwrap();
    let mut input = json!({"playbackRevision":crate::table::PLAYBACK_REVISION, "epoch":status["epoch"], "target":1, "pairingRevision":status["pairingRevision"]});
    let first = performance::gm(&table, &seat.token, "table_watch_screen", input.clone()).await;
    input["version"] = first["version"].clone();
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", seat.token).parse().unwrap(),
    );
    let who = authed(host, &headers).ok().unwrap();
    {
        let args = json!({"input":input.clone()});
        let mut watching = std::pin::pin!(screen::remote_watch(host.clone(), &headers, who, args));
        // Every new request reads the role from the registry again, so take
        // it from the seat only once this one has passed that and waits.
        assert!(watching.as_mut().now_or_never().is_none());
        host.players
            .lock()
            .unwrap()
            .get_mut(&seat.token)
            .unwrap()
            .gm = false;
        command(host, json!({"action":"blank"})).await.unwrap();
        let error = watching
            .await
            .expect_err("a revoked GM received private status");
        assert_eq!(error.0, StatusCode::CONFLICT);
        assert_eq!(error.1, "GM access has been revoked.");
    }
    command(host, json!({"action":"disconnect"})).await.unwrap();
    let stale = screen::watch_screen(
        host.app.clone(),
        host.screen.clone(),
        None,
        serde_json::from_value(input).unwrap(),
    )
    .await;
    assert!(stale.is_err());
    table.close().await;
}
