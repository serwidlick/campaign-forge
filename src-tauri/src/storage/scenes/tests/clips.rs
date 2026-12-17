use super::*;

const CLICK: &[u8] = include_bytes!("../../../../web/click.mp3");

#[test]
fn built_in_sounds_are_ready_in_every_campaign_without_installing_private_media() {
    let (_temp, state, root) = setup();
    let campaign = state.current_campaign().unwrap().id;
    let catalog = command(
        &state,
        json!({"action":"list","playbackRevision":crate::table::PLAYBACK_REVISION}),
    )
    .unwrap();
    let sounds = catalog["builtInSounds"].as_array().unwrap();
    assert_eq!(catalog["clips"], json!([]));
    let mut scene = draft();
    let group = Uuid::new_v4().to_string();
    scene["audioGroups"] = json!([{"id":group,"mode":"together","name":"Storm"}]);
    let mut tracks = Vec::new();
    // Exercise every bundled asset. Only the three original loops belong to
    // this particular saved mix, regardless of catalog order or future size.
    let mut storm = BTreeMap::from([("Rain", 29_056), ("Waves", 31_104), ("Thunder", 34_048)]);
    for clip in sounds {
        let name = clip["name"].as_str().unwrap();
        let duration = clip["durationMs"].as_u64().unwrap();
        let id = clip["id"].as_str().unwrap();
        let cut = &clip["cuts"][0];
        let cut_id = cut["id"].as_str().unwrap();
        let rev = cut["revision"].as_str().unwrap();
        assert!(duration > 0);
        assert_eq!(cut["endMs"], duration);
        assert_eq!(cut["approved"], true);
        assert_eq!(cut["video"], false);
        assert_eq!(cut["audioTrack"], 0);
        let key = format!("{campaign}.{id}.{cut_id}.{rev}.audio");
        let mut preview = clips::preview(&state, &key).unwrap();
        assert_eq!(preview.mime, "audio/mp4");
        let stream = clips::resolve(&state, id, cut_id, false).unwrap();
        assert_eq!(stream.times, [0]);
        assert_eq!(stream.duration_ms, duration);
        assert_eq!(stream.revision, rev);
        let init = stream.segment(&state, 0).unwrap();
        let audio = stream.segment(&state, 1).unwrap();
        assert_eq!(&init[4..8], b"ftyp");
        assert_eq!(&audio[4..8], b"moof");
        let boundary = init.len();
        let bytes = [init, audio].concat();
        assert_eq!(digest(&bytes), rev);
        assert_eq!(preview.size, bytes.len() as u64);
        let mut offset = 0;
        while offset < bytes.len() {
            let chunk = preview.read(offset as u64, preview.size - 1).unwrap();
            assert!(!chunk.is_empty());
            assert_eq!(chunk, bytes[offset..offset + chunk.len()]);
            offset += chunk.len();
        }
        assert_eq!(
            preview
                .read(boundary as u64 - 8, boundary as u64 + 7)
                .unwrap(),
            bytes[boundary - 8..boundary + 8]
        );
        assert!(stream.segment(&state, 2).is_err());
        assert!(clips::resolve(&state, id, cut_id, true).is_err());
        assert!(clips::resolve(&state, id, id, false).is_err());
        assert!(clips::preview(&state, &key.replace(rev, "old")).is_err());
        assert!(clips::preview(&state, &key.replace(".audio", ".video")).is_err());
        assert!(clips::preview(&state, &key.replace(&campaign, "other")).is_err());
        let Some(expected) = storm.remove(name) else {
            continue;
        };
        assert_eq!(duration, expected, "{name}");
        tracks.push(json!({
            "id":Uuid::new_v4().to_string(), "clipId":id, "cutId":cut_id, "name":name,
            "kind":"ambience","lowerDuringCues":false,"groupId":group,"loop":true,"manual":false,"muted":false,
            "level":0.8,"pan":0,"fadeInMs":0,"fadeOutMs":0,"delayMs":0
        }));
    }
    assert!(storm.is_empty(), "Missing built-in loops: {storm:?}");
    scene["tracks"] = json!(tracks);
    let saved = command(
        &state,
        json!({"action":"save","playbackRevision":crate::table::PLAYBACK_REVISION,"scene":scene}),
    )
    .unwrap();
    let reopened = command(
        &state,
        json!({"action":"list","playbackRevision":crate::table::PLAYBACK_REVISION}),
    )
    .unwrap();
    assert_eq!(reopened["scenes"][0], saved);
    assert_eq!(reopened["builtInSounds"], catalog["builtInSounds"]);
    for dir in [RECORDS, ORIGINALS] {
        let path = root.join(dir);
        assert!(!path.exists() || fs::read_dir(path).unwrap().next().is_none());
    }
    let (_dir, other, _) = setup();
    assert_eq!(library(&other)["builtInSounds"], catalog["builtInSounds"]);
}

// Exercise the actual Tauri URL converter, app media policy and WebView2
// range requests. This needs an interactive Windows desktop, unlike CI.
#[cfg(windows)]
#[test]
#[ignore = "requires an installed WebView2 runtime and desktop session"]
fn native_clip_preview_seeks_in_webview2() {
    use std::sync::mpsc::{RecvTimeoutError, channel};
    use std::time::Duration;
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, http::Response};
    let (temp, state, _) = setup();
    let source = temp.path().join("long.mp3");
    fs::write(&source, CLICK.repeat(120)).unwrap();
    add(&state, &source, None).unwrap();
    let clip = library(&state)["clips"][0].clone();
    let key = format!(
        "{}.{}.{}",
        state.current_campaign().unwrap().id,
        clip["id"].as_str().unwrap(),
        clip["revision"].as_str().unwrap()
    );
    let mut tracks = vec![("audio", key, None)];
    let campaign = state.current_campaign().unwrap().id;
    for sound in library(&state)["builtInSounds"].as_array().unwrap() {
        let cut = &sound["cuts"][0];
        tracks.push((
            "audio",
            format!(
                "{campaign}.{}.{}.{}.audio",
                sound["id"].as_str().unwrap(),
                cut["id"].as_str().unwrap(),
                cut["revision"].as_str().unwrap()
            ),
            sound["durationMs"].as_u64(),
        ));
    }
    // Exercise both prepared stream timebases in the same WebView2 event
    // loop. Some FFmpeg distributions don't include the required encoders.
    let can_prepare = clips::test_ffmpeg().is_ok_and(|mut cmd| {
        let output = cmd.arg("-encoders").output().unwrap();
        assert!(output.status.success(), "Could not list FFmpeg encoders.");
        let encoders = String::from_utf8_lossy(&output.stdout);
        ["libx264", "aac"].iter().all(|&codec| {
            encoders
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some(codec))
        })
    });
    if can_prepare {
        let mut cmd = clips::test_ffmpeg().unwrap();
        let video = temp.path().join("movie.mp4");
        assert!(
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=320x180:rate=30:duration=120",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=120",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-c:a",
                "aac"
            ])
            .arg(&video)
            .status()
            .unwrap()
            .success()
        );
        let id = add(&state, &video, None).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let campaign = state.current_campaign().unwrap().id;
        let library = library(&state);
        let movie = library["clips"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap();
        let cut = clips::prepare(
            &state,
            &campaign,
            &id,
            movie["revision"].as_str().unwrap(),
            0,
            120_000,
            Some(0),
        )
        .unwrap();
        for kind in ["video", "audio"] {
            tracks.push((
                kind,
                format!(
                    "{campaign}.{id}.{}.{}.{kind}",
                    cut["id"].as_str().unwrap(),
                    cut["revision"].as_str().unwrap()
                ),
                Some(120_000u64),
            ));
        }
    } else {
        eprintln!("Skipping prepared WebView2 previews. FFmpeg with libx264 and AAC is required.");
    }
    // Optional local benchmark. Seek directly into the last group of the
    // actual prepared file, then back to the middle through the Tauri URL.
    if let Some(path) = std::env::var_os("CAMPAIGN_FORGE_PLAYBACK_SAMPLE") {
        let id = add(&state, Path::new(&path), None).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let campaign = state.current_campaign().unwrap().id;
        let library = library(&state);
        let movie = library["clips"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap();
        let duration = movie["durationMs"].as_u64().unwrap();
        let started = std::time::Instant::now();
        let cut = clips::prepare_selected(
            &state,
            &campaign,
            &id,
            movie["revision"].as_str().unwrap(),
            0..duration,
            (Some(0), true),
            &mut |_| {
                if started.elapsed() > Duration::from_secs(120) {
                    Err("Sample preparation timed out".into())
                } else {
                    Ok(())
                }
            },
        )
        .unwrap();
        assert_eq!(cut["remuxedVideo"], true);
        assert_eq!(cut["remuxedAudio"], true);
        for kind in ["video", "audio"] {
            tracks.push((
                kind,
                format!(
                    "{campaign}.{id}.{}.{}.{kind}",
                    cut["id"].as_str().unwrap(),
                    cut["revision"].as_str().unwrap()
                ),
                Some(duration),
            ));
        }
    }
    let js = r#"
        const tracks = TRACKS;
        function next() {
          if (!tracks.length) { document.title = "seeked"; return; }
          const [kind, key, durationMs] = tracks.shift();
          let targets, target;
          const player = document.createElement(kind);
          player.preload = "metadata";
          player.muted = true;
          document.body.replaceChildren(player);
          player.onerror = () => document.title = "error " + player.error.message;
          player.onloadedmetadata = () => {
            if (durationMs && (!Number.isFinite(player.duration) || Math.abs(player.duration - durationMs / 1000) > 0.101)) {
              document.title = "error wrong " + kind + " duration " + player.duration;
              return;
            }
            targets = durationMs && durationMs !== 120000
              ? [Math.max(0, player.duration - 0.1), player.duration / 2]
              : [85];
            player.currentTime = target = targets.shift();
          };
          player.onseeked = () => {
            if (Math.abs(player.currentTime - target) > 0.05 || player.readyState < 2 ||
                (kind === "video" && !player.videoWidth)) {
              document.title = "error seek failed for " + kind + " at " + target;
            } else if (targets.length) {
              player.currentTime = target = targets.shift();
            } else next();
          };
          player.src = window.__TAURI_INTERNALS__.convertFileSrc(key, "sceneclip");
        }
        next();
    "#
    .replace("TRACKS", &serde_json::to_string(&tracks).unwrap());
    let config: Value = serde_json::from_str(include_str!("../../../../tauri.conf.json")).unwrap();
    let policy = config["app"]["security"]["csp"]
        .as_str()
        .unwrap()
        .to_owned();
    let profile = temp.path().join("webview");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(state)
        .register_asynchronous_uri_scheme_protocol("sceneclip", crate::scene_media::serve)
        .register_uri_scheme_protocol("previewtest", move |_, request| {
            if request.uri().path() == "/check.js" {
                Response::builder()
                    .header("Content-Type", "application/javascript")
                    .body(js.as_bytes().to_vec())
                    .unwrap()
            } else {
                Response::builder()
                    .header("Content-Type", "text/html")
                    .header("Content-Security-Policy", &policy)
                    .body(b"<body><script src=/check.js></script>".to_vec())
                    .unwrap()
            }
        })
        .setup(move |app| {
            let url = WebviewUrl::CustomProtocol("http://previewtest.localhost/".parse()?);
            WebviewWindowBuilder::new(app, "main", url)
                .visible(false)
                .data_directory(profile)
                .on_document_title_changed(|window, title| {
                    if title == "seeked" {
                        window.app_handle().exit(0);
                    }
                    if title.starts_with("error ") {
                        eprintln!("{title}");
                        window.app_handle().exit(1);
                    }
                })
                .build()?;
            Ok(())
        })
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    // The timeout must not call exit after WebView2 has returned. A late
    // exit would terminate the test process in the middle of another test.
    let result = std::thread::scope(|scope| {
        let handle = app.handle().clone();
        let (done, finished) = channel::<()>();
        scope.spawn(move || {
            if finished.recv_timeout(Duration::from_secs(15)) == Err(RecvTimeoutError::Timeout) {
                handle.exit(2);
            }
        });
        let code = app.run_return(|_, _| {});
        drop(done);
        code
    });
    assert_eq!(result, 0, "WebView2 failed to seek or timed out");
}

fn add(state: &AppState, path: &Path, relink: Option<&str>) -> Result<Value, String> {
    clips::import(
        state,
        &state.current_campaign().unwrap().id,
        path,
        relink,
        |_| Ok(()),
    )
}

#[test]
fn imports_reuse_exact_files_and_keep_clip_bytes_private() {
    let (temp, state, root) = setup();
    let source = temp.path().join("Rain.MP3");
    fs::write(&source, CLICK).unwrap();
    let first = add(&state, &source, None).unwrap();
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["duplicate"], false);
    let other = temp.path().join("another.mp3");
    fs::copy(&source, &other).unwrap();
    assert_eq!(
        add(&state, &other, None).unwrap(),
        json!({"id":id,"duplicate":true})
    );
    let list = library(&state);
    assert_eq!(list["media"], json!([]));
    let (remote, _) = command_with_guard(
        &state,
        json!({"action":"list","playbackRevision":crate::table::PLAYBACK_REVISION}),
        false,
        || Ok(()),
    )
    .unwrap();
    assert!(remote.get("clips").is_none());
    let changes = state
        .apply_disk_changes(&[
            root.join(format!("assets/screen/{id}.mp3")),
            root.join(format!("screen-media/{id}.md")),
        ])
        .unwrap();
    assert!(changes.scenes_changed && changes.scene_files_only);
    assert_eq!(list["clips"].as_array().unwrap().len(), 1);
    let clip = &list["clips"][0];
    assert_eq!(clip["name"], "Rain.MP3");
    assert_eq!(clip["status"], "ready");
    assert_eq!(clip["durationMs"], 960);
    assert_eq!(clip["size"], CLICK.len());
    let rel = format!("assets/screen/{id}.mp3");
    assert!(read_media(&state, id).is_err());
    assert!(read_source(&state, &rel).is_err());
    assert!(state.read_asset(&rel).is_err());
    assert!(media::inspect(&root, id).is_err());
    assert!(approve(&state, clip, true).is_err());
    assert!(matches_screen_media(&state, CLICK, None).unwrap());
    let raw = fs::read_to_string(root.join(format!("screen-media/{id}.md"))).unwrap();
    assert!(!raw.contains(&*temp.path().to_string_lossy()));
    assert!(raw.contains(&digest(CLICK)));

    // The desktop mixed-file entry point also understands old PNG records.
    let data = picture(10);
    let pic = import(&state, &data);
    let source = temp.path().join("drawing.png");
    fs::write(&source, &data).unwrap();
    assert_eq!(add(&state, &source, None).unwrap()["id"], pic["id"]);
    fs::write(&source, picture(11)).unwrap();
    let imported = add(&state, &source, None).unwrap();
    assert_ne!(imported["id"], pic["id"]);
    let list = library(&state);
    assert_eq!(list["media"].as_array().unwrap().len(), 2);
    assert!(
        list["media"]
            .as_array()
            .unwrap()
            .iter()
            .all(|pic| pic["approved"] == false && pic["size"].as_u64().unwrap() > 0)
    );
}

#[test]
fn cancellation_probe_errors_and_campaign_switch_leave_no_partial_files() {
    let (temp, state, root) = setup();
    let source = temp.path().join("sound.mp3");
    let campaign = state.current_campaign().unwrap().id;
    fs::write(&source, CLICK.repeat(120)).unwrap();
    let result = clips::import(&state, &campaign, &source, None, |p| {
        if p > 0 && p < 95 {
            return Err("cancelled".into());
        }
        Ok(())
    });
    assert_eq!(result.unwrap_err(), "cancelled");
    fs::write(&source, b"not audio").unwrap();
    assert!(add(&state, &source, None).is_err());
    fs::write(&source, CLICK).unwrap();
    let mut waiting = false;
    let cancelled = clips::import(&state, &campaign, &source, None, |p| {
        if p == 99 {
            if waiting {
                return Err("cancelled while waiting".into());
            }
            waiting = true;
        }
        Ok(())
    });
    assert_eq!(cancelled.unwrap_err(), "cancelled while waiting");
    let result = clips::import(&state, &campaign, &source, None, |p| {
        if p == 99 {
            state
                .create_campaign(
                    temp.path().join("other").to_str().unwrap().into(),
                    "Other".into(),
                    None,
                )
                .unwrap();
        }
        Ok(())
    });
    assert!(result.unwrap_err().contains("campaign changed"));
    assert_eq!(fs::read_dir(root.join(ORIGINALS)).unwrap().count(), 0);
    assert!(files(&root, RECORDS).unwrap().is_empty());
    assert_eq!(library(&state)["clips"], json!([]));
}

#[test]
fn unreadable_playback_copies_are_listed_and_protect_the_original() {
    let (temp, state, root) = setup();
    let source = temp.path().join("rain.mp3");
    fs::write(&source, CLICK).unwrap();
    let campaign = state.current_campaign().unwrap().id;
    let file = add(&state, &source, None).unwrap();
    let id = file["id"].as_str().unwrap();
    let dir = root.join(RECORDS).join("cuts").join(id);
    fs::create_dir_all(&dir).unwrap();
    let bad = format!("{}.md", Uuid::new_v4());
    fs::write(dir.join(&bad), "damaged").unwrap();
    fs::write(dir.join("wrong-name.md"), "unknown").unwrap();
    let clip = &library(&state)["clips"][0];
    assert_eq!(clip["cuts"], json!([]));
    assert_eq!(clip["unreadableCuts"], json!([bad, "wrong-name.md"]));
    let revision = clip["revision"].as_str().unwrap();
    assert!(
        clips::remove(&state, &campaign, id, revision)
            .unwrap_err()
            .contains("unreadable")
    );
    assert_eq!(
        fs::read(root.join(ORIGINALS).join(format!("{id}.mp3"))).unwrap(),
        CLICK
    );
    fs::remove_file(dir.join(bad)).unwrap();
    fs::remove_file(dir.join("wrong-name.md")).unwrap();
    assert!(library(&state)["clips"][0].get("unreadableCuts").is_none());
    clips::remove(&state, &campaign, id, revision).unwrap();
}

#[test]
fn relink_restores_the_same_id_and_delete_rechecks_the_copy_and_record() {
    let (temp, state, root) = setup();
    let source = temp.path().join("rain.mp3");
    fs::write(&source, CLICK).unwrap();
    let campaign = state.current_campaign().unwrap().id;
    let file = add(&state, &source, None).unwrap();
    let id = file["id"].as_str().unwrap();
    let original = root.join(format!("assets/screen/{id}.mp3"));
    let record = root.join(format!("screen-media/{id}.md"));
    let initial = library(&state)["clips"][0].clone();
    let revision = initial["revision"].as_str().unwrap();
    let mut changed = CLICK.to_vec();
    changed[100] ^= 1;
    fs::write(&original, &changed).unwrap();
    File::options()
        .write(true)
        .open(&original)
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1234))
        .unwrap();
    assert_eq!(library(&state)["clips"][0]["status"], "changed");
    assert!(clips::remove(&state, &campaign, id, revision).is_err());
    assert!(add(&state, &source, Some(id)).is_err());
    assert_eq!(fs::read(&original).unwrap(), changed);
    fs::remove_file(&original).unwrap();
    assert_eq!(library(&state)["clips"][0]["status"], "missing");
    fs::write(&source, CLICK.repeat(2)).unwrap();
    assert!(add(&state, &source, Some(id)).is_err());
    fs::write(&source, CLICK).unwrap();
    assert_eq!(add(&state, &source, Some(id)).unwrap()["id"], id);
    assert_eq!(fs::read(&original).unwrap(), CLICK);
    let restored = library(&state)["clips"][0].clone();
    assert_eq!(restored["status"], "ready");
    fs::OpenOptions::new()
        .append(true)
        .open(&record)
        .unwrap()
        .write_all(b"private note")
        .unwrap();
    assert!(
        clips::remove(
            &state,
            &campaign,
            id,
            restored["revision"].as_str().unwrap()
        )
        .is_err()
    );
    let current = library(&state)["clips"][0].clone();
    clips::remove(&state, &campaign, id, current["revision"].as_str().unwrap()).unwrap();
    assert!(!record.exists() && !original.exists());
    assert_eq!(library(&state)["clips"], json!([]));
}

#[test]
fn local_preview_seeks_in_bounded_ranges_and_rejects_a_stale_revision() {
    use tauri::http::Request;
    let (temp, state, root) = setup();
    let source = temp.path().join("long.mp3");
    let bytes = CLICK.repeat(120);
    fs::write(&source, &bytes).unwrap();
    let campaign = state.current_campaign().unwrap().id;
    let file = add(&state, &source, None).unwrap();
    let id = file["id"].as_str().unwrap();
    let clip = library(&state)["clips"][0].clone();
    let revision = clip["revision"].as_str().unwrap();
    let request = |range: &str| {
        let req = Request::builder()
            .uri(format!(
                "http://sceneclip.localhost/{campaign}.{id}.{revision}"
            ))
            .header("Range", range)
            .body(vec![])
            .unwrap();
        crate::scene_media::response(&state, &req)
    };
    let first = request("bytes=0-").unwrap();
    assert_eq!(first.status(), 206);
    assert_eq!(first.headers()["content-type"], "audio/mpeg");
    assert_eq!(first.headers()["cache-control"], "no-store");
    assert!(first.body().len() <= 512 * 1024);
    assert_eq!(first.body(), &bytes[..first.body().len()]);
    let middle = request("bytes=500000-600000").unwrap();
    assert_eq!(middle.body(), &bytes[500000..=600000]);
    assert_eq!(
        middle.headers()["content-range"],
        format!("bytes 500000-600000/{}", bytes.len())
    );
    assert_eq!(
        request("bytes=-7").unwrap().body(),
        &bytes[bytes.len() - 7..]
    );
    for invalid in ["bytes=1-0", "bytes=999999999-", "bytes=1-3,5-6", "bytes=-0"] {
        assert_eq!(request(invalid).unwrap().status(), 416);
    }
    fs::write(root.join(format!("assets/screen/{id}.mp3")), CLICK).unwrap();
    assert!(request("bytes=0-").is_none());
}
