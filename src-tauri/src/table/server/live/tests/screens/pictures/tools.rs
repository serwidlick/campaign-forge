use super::*;

#[tokio::test]
async fn tool_ownership_is_atomic_bound_to_the_gm_and_safe_after_a_delayed_clear() {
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
    let poll = |token, prior: &Value| {
        request(
            &table.http,
            &table.origin,
            "poll",
            token,
            json!({
                "pages":1,"dimensions":[1280,720],"ack":prior["revision"],
                "pointerSeq":999,"tableMarks":true,
            }),
        )
    };
    let _ = read(poll(&a, &one).await).await;
    let begin = |target| {
        command(
            s,
            json!({"action":"beginTool","target":target,"tool":"ping"}),
        )
    };
    // Screen 2 has not yet advertised support for marks.
    assert!(begin(0).await.is_err());
    let _ = read(poll(&b, &two).await).await;
    let first = begin(2).await.unwrap();
    assert!(first["toolProof"].is_string());
    assert!(first.get("live").is_none() && first.get("liveProof").is_none());
    assert!(first["toolProof"].is_string());
    assert!(
        command(
            s,
            json!({"action":"updateLive","target":2,"proof":first["toolProof"],"scene":sample()})
        )
        .await
        .is_err()
    );
    // A failed group reservation cannot lock its first member.
    assert!(begin(0).await.is_err());
    let single = begin(1).await.unwrap();
    let release = |grant: &Value| {
        command(
            s,
            json!({
                "action":"pointer","target":grant["target"],"proof":grant["toolProof"],
                "sample":{"op":"release"}
            }),
        )
    };
    release(&single).await.unwrap();
    release(&first).await.unwrap();
    let edit = command(s, json!({"action":"editLive","target":0}))
        .await
        .unwrap();
    let joined = table.seat("Morgan").await;
    table.pair(&joined.token, "Morgan", true);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", joined.token).parse().unwrap(),
    );
    let remote = |mut input: Value| {
        let who = authed(s, &headers).ok().unwrap();
        input["epoch"] = edit["epoch"].clone();
        input["revision"] = edit["revision"].clone();
        input["target"] = json!(0);
        screen::remote(
            s.clone(),
            &headers,
            who,
            json!({"input":playback_input(input)}),
        )
    };
    let owned = remote(json!({"action":"beginTool","tool":"ping"}))
        .await
        .ok()
        .unwrap()
        .0;
    assert!(begin(1).await.is_err());
    // A valid layout proof and even another GM's activation cannot release it.
    assert!(
        command(
            s,
            json!({"action":"pointer","target":0,"proof":edit["liveProof"]})
        )
        .await
        .is_err()
    );
    assert!(release(&owned).await.is_err());
    let ping = |seq| {
        json!({
            "action":"pointer","point":[0.2,0.4],"mark":{"kind":"ping"},"proof":owned["toolProof"],
            "sample":{"op":"send","seq":seq,"id":format!("{seq:032x}")}
        })
    };
    assert!(remote(ping(1)).await.is_ok());
    assert!(remote(ping(1)).await.is_err());
    assert!(remote(ping(2)).await.is_ok());
    assert!(remote(ping(1)).await.is_err());
    for response in [poll(&a, &one).await, poll(&b, &two).await] {
        let received = read(response).await;
        assert_eq!(received["pings"].as_array().unwrap().len(), 2);
        assert_eq!(received["pings"][0]["sampleId"], format!("{:032x}", 1));
        assert_eq!(received["pings"][1]["sampleId"], format!("{:032x}", 2));
        assert!(received.get("point").is_none());
        assert!(
            !received
                .to_string()
                .contains(owned["toolProof"].as_str().unwrap())
        );
    }
    let clear = json!({"action":"pointer","proof":owned["toolProof"],"sample":{"op":"release"}});
    assert!(remote(clear.clone()).await.is_ok());
    let fresh = begin(0).await.unwrap();
    assert!(remote(clear).await.is_err());
    assert!(remote(ping(3)).await.is_err());
    let mut latest = ping(1);
    latest["proof"] = fresh["toolProof"].clone();
    latest["target"] = json!(0);
    command(s, latest).await.unwrap();
    command(s, json!({"action":"blank","target":2}))
        .await
        .unwrap();
    // Losing a single group member must clear the other TV before a new tool.
    let reply = read(poll(&a, &one).await).await;
    assert_eq!(reply["state"], "pointer");
    assert!(reply["point"].is_null());
    assert!(release(&fresh).await.is_err());
    begin(1).await.unwrap();
    table.close().await;
}
