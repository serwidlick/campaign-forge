//! Opt-in, synthetic GM and receiver loopback benchmark. Run alone with
//! --ignored --nocapture. CF_SCENE_SMOKE=1 shortens it for fixture checks.
use super::*;
use crate::table::share::scene::timings;
use futures_util::future::join_all;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) async fn gm(table: &Table, token: &str, cmd: &str, input: Value) -> Value {
    let response = table
        .http
        .post(format!("{}/api/gm/call", table.origin))
        .bearer_auth(token)
        .json(&json!({"command":cmd,"args":{"input":playback_input(input)}}))
        .send()
        .await
        .unwrap();
    let status = response.status();
    let body = response.text().await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    serde_json::from_str(&body).unwrap()
}

#[derive(Default)]
struct Measurements {
    bytes: AtomicU64,
    last: std::sync::Mutex<Vec<u8>>,
}

async fn display(
    table: &Table,
    token: &str,
    mut ack: Option<u64>,
    slow: bool,
    measure: &Measurements,
) {
    loop {
        let response = poll_inline(table, token, ack).await;
        if !response.headers().contains_key("x-screen-frame") {
            let same = read(response).await;
            assert_eq!(same["revision"].as_u64(), ack);
            continue;
        }
        let (frame, bytes) = read_inline(response).await;
        measure
            .bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        *measure.last.lock().unwrap() = Sha256::digest(&bytes).to_vec();
        tokio::task::spawn_blocking(move || {
            let pixels = image::load_from_memory(&bytes).unwrap();
            assert!(matches!(
                (pixels.width(), pixels.height()),
                (1920, 1080) | (960, 540)
            ));
        })
        .await
        .unwrap();
        if slow {
            tokio::time::sleep(Duration::from_millis(70)).await;
        }
        let valid = request(
            &table.http,
            &table.origin,
            "frame",
            token,
            json!({"frame":frame["frame"],"revision":frame["revision"],"confirm":true}),
        )
        .await;
        assert_eq!(read(valid).await["valid"], true);
        ack = frame["revision"].as_u64();
    }
}

fn asset(table: &Table) -> Value {
    let file = table._folder.path().join("assets/maps/shore.jpg");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let image = image::RgbImage::from_fn(2048, 1152, |x, y| {
        let n = ((x / 29) ^ (y / 13)) as u8;
        image::Rgb([n.wrapping_add((x / 12) as u8), (y / 5) as u8, n])
    });
    image.save(&file).unwrap();
    let map=table.app.state::<AppState>().create_element("map","Coast",Some(serde_json::from_value(
        json!({"shared":true,"image":"assets/maps/shore.jpg","pins":[{"x":42,"y":50,"icon":"castle","label":"Inn","shared":true}]})
    ).unwrap())).unwrap();
    let mut scene = sample();
    scene["items"][0] = json!({"id":Uuid::new_v4().to_string(),"kind":"map","sourceId":map.meta.id,"rect":[0,0,1,1],"fit":"contain","annotations":crate::storage::scenes::MapAnnotations::default()});
    println!("WORKLOAD imageBytes={}", file.metadata().unwrap().len());
    scene
}

// Run alone so the process-wide counters describe this save only. The
// receivers do not fetch the changed frame until measurement has stopped.
#[tokio::test]
#[ignore = "isolated source redraw measurement"]
async fn scene_source_work() {
    for count in [1, 2, 8] {
        let table = plain_table().await;
        let host = &table.served;
        let mut tokens = vec![pair_display(host, &table.http, &table.origin).await];
        for target in 2..=count {
            tokens.push(pending_display(&table, target).await);
            command(host, json!({"action":"allow","target":target}))
                .await
                .unwrap();
        }
        for token in &tokens {
            poll_media(&table, token, None).await;
        }
        let seat = table.seat("GM").await;
        table.pair(&seat.token, "GM", true);
        let mut scene = asset(&table);
        let id = scene["items"][0]["sourceId"].as_str().unwrap().to_owned();
        scene["items"][0]["rect"] = json!([0, 0, 0.5, 1]);
        scene["items"][1] = json!({
            "id":Uuid::new_v4().to_string(), "kind":"map","sourceId":id,
            "rect":[0.5,0,0.5,1],"fit":"contain","annotations":{"pins":true,"routes":true,"territories":true}
        });
        let (show, before) = review(&table, &scene, 0).await;
        command(host, show).await.unwrap();
        join_all(
            tokens
                .iter()
                .enumerate()
                .map(|(i, token)| paint(&table, i + 1, token)),
        )
        .await;
        let state = table.app.state::<AppState>();
        let mut map = state.read_element(&id).unwrap();
        map.meta.extra.get_mut("pins").unwrap()[0]["x"] = json!(70);
        let input = json!({"id":id,"name":map.meta.name,"body":map.body,"tags":map.meta.tags,
            "extra":map.meta.extra,"baseVersion":map.version});
        timings::take();
        timings::IMAGE_CHECKS.store(0, Ordering::Relaxed);
        gm(&table, &seat.token, "save_element", input).await;
        let [scans, ..] = timings::take();
        let checks = timings::IMAGE_CHECKS.swap(0, Ordering::Relaxed);
        println!("SOURCE receivers={count} scans={scans} imageChecks={checks}");
        // One render and its recheck, one predecessor check, then a fresh
        // validation per TV. A second layer must not double the image work.
        assert_eq!(scans, 3 + count as u64);
        assert_eq!(checks, scans);

        let (_, expected) = review(&table, &scene, 0).await;
        assert!(before != expected);
        let frames = join_all(
            tokens
                .iter()
                .enumerate()
                .map(|(i, token)| paint(&table, i + 1, token)),
        )
        .await;
        for (token, item) in tokens.iter().zip(frames) {
            let bytes = frame(&table, token, &item).await.bytes().await.unwrap();
            assert!(BASE64_STANDARD.encode(bytes) == expected);
        }
        table.close().await;
    }
}

struct Operator<'a> {
    table: &'a Table,
    gm: &'a str,
    current: Value,
    metrics: &'a Measurements,
    sample: Value,
    caption: Value,
    count: usize,
}

impl Operator<'_> {
    async fn update(&mut self, scene: &Value, kind: &str, round: u32, coalesced: u32) {
        timings::take();
        self.metrics.bytes.store(0, Ordering::Relaxed);
        let motion =
            matches!(kind, "pan" | "annotated") && std::env::var_os("CF_SCENE_FULL").is_none();
        let begin = Instant::now();
        let next = gm(
            self.table,
            self.gm,
            "table_screen",
            json!({"action":"updateLive","target":0,"moving":motion,
          "epoch":self.current["epoch"],"revision":self.current["revision"],
          "proof":self.current["liveProof"],"scene":scene}),
        )
        .await;
        let elapsed = begin.elapsed().as_micros() as u64;
        assert_eq!(next["display"], "showing");
        if !motion || kind != "pan" {
            assert_eq!(next["motionFrame"], false);
        } else if self.current["revision"].as_u64().unwrap() > 0 && coalesced > 0 {
            assert_eq!(next["motionFrame"], true, "expected a scaled camera pan");
        }
        self.current = next;
        let [scans, render, encode] = timings::take();
        let ack = self.table.served.screen.delivery_micros();
        assert_eq!(ack.len(), self.count);
        assert!(ack.iter().all(|n| *n > 0));
        println!(
            "MEASURE {}",
            json!({"receivers":self.count,"round":round,"kind":kind,
            "gm":elapsed,"scaled":self.current["motionFrame"],"render":render,"encode":encode,"ack":ack,"scans":scans,"coalesced":coalesced,
            "bytes":self.metrics.bytes.load(Ordering::Relaxed)})
        );
    }

    async fn drive(&mut self, smoke: bool) {
        let length = if smoke { 1.0 } else { 30.0 };
        for round in 1..=if smoke { 1 } else { 3 } {
            let start = Instant::now();
            let mut previous = 0;
            let mut scene = self.sample.clone();
            loop {
                let progress = (start.elapsed().as_secs_f64() / length).min(1.);
                let tick = (progress * 60. * length) as u32;
                if tick == previous && previous != 0 {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                    continue;
                }
                scene["items"][0]["view"] = json!({"center":[0.25+progress*0.5,0.5],"zoom":2.0});
                let annotated = progress >= 0.5;
                scene["items"][0]["annotations"] =
                    json!({"pins":annotated,"routes":annotated,"territories":annotated});
                let kind = if progress >= 1. {
                    "stop"
                } else if annotated {
                    "annotated"
                } else {
                    "pan"
                };
                self.update(&scene, kind, round, tick.saturating_sub(previous + 1))
                    .await;
                previous = tick;
                if progress >= 1. {
                    println!(
                        "SETTLE {} {} {}",
                        self.count,
                        round,
                        (start.elapsed().as_secs_f64() - length) * 1000.
                    );
                    break;
                }
            }
            let check = gm(
                self.table,
                self.gm,
                "scene_command",
                json!({"action":"render","scene":scene}),
            )
            .await;
            let expected = BASE64_STANDARD
                .decode(check["data"].as_str().unwrap())
                .unwrap();
            assert_eq!(
                *self.metrics.last.lock().unwrap(),
                Sha256::digest(expected).to_vec()
            );
            for i in 0..if smoke { 2 } else { 20 } {
                let text = i % 2 == 0;
                let swap = if text {
                    self.caption.clone()
                } else {
                    self.sample.clone()
                };
                self.update(&swap, if text { "caption" } else { "image" }, round, 0)
                    .await;
            }
        }
    }
}

#[tokio::test]
#[ignore = "manual scene latency benchmark, runs for several minutes"]
async fn scene_latency() {
    let smoke = std::env::var_os("CF_SCENE_SMOKE").is_some();
    for count in [1, 2, 8] {
        let table = plain_table().await;
        let mut tokens = vec![pair_display(&table.served, &table.http, &table.origin).await];
        for n in 2..=count {
            tokens.push(pending_display(&table, n as u8).await);
            command(&table.served, json!({"action":"allow","target":n}))
                .await
                .unwrap();
        }
        for token in &tokens {
            poll_media(&table, token, None).await;
        }
        let seat = table.seat("GM").await;
        table.pair(&seat.token, "GM", true);
        let sample = asset(&table);
        let (show, _) = review(&table, &sample, 0).await;
        command(&table.served, show).await.unwrap();
        let first = join_all(
            tokens
                .iter()
                .enumerate()
                .map(|(i, token)| paint(&table, i + 1, token)),
        )
        .await;
        let status = command(&table.served, json!({"action":"status","target":0}))
            .await
            .unwrap();
        let current=gm(&table,&seat.token,"table_screen",json!({"action":"editLive","target":0,"revision":status["revision"],"epoch":status["epoch"]})).await;
        {
            let metrics = Measurements::default();
            let mut operator = Operator {
                table: &table,
                gm: &seat.token,
                current,
                metrics: &metrics,
                sample,
                caption: super::sample(),
                count,
            };
            let displays = join_all(tokens.iter().enumerate().map(|(i, token)| {
                display(
                    &table,
                    token,
                    first[i]["revision"].as_u64(),
                    count > 1 && i + 1 == count,
                    &metrics,
                )
            }));
            tokio::select! {
                _=operator.drive(smoke)=>{},
                _=displays=>panic!("receiver exited early"),
            }
        }
        table.close().await;
    }
}
