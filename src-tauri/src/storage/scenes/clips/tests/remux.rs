use super::*;

// 96 frames and 150 full AAC packets. Offset the encoder delay so the stereo
// tone has no hidden prefix. The second track is silent mono and needs encoding.
fn fixture(c: &Campaign, aud: bool) -> Clip {
    let path = c.dir.path().join("movie.mp4");
    let status = encode::ffmpeg()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=30:duration=3.2",
        ])
        .args([
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:sample_rate=48000:duration=3.2",
        ])
        .args(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono"])
        .args(["-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0"])
        .args(["-c:v", "libx264", "-profile:v", "main", "-level:v", "3.1"])
        .args(["-bf", "0", "-g", "30", "-sc_threshold", "0"])
        .args(["-x264-params", if aud { "aud=1" } else { "aud=0" }])
        .args([
            "-c:a",
            "aac",
            "-af",
            "atrim=end_sample=152576,asetpts=PTS+1024",
        ])
        .args(["-ac:a:0", "2", "-metadata", "title=PRIVATE_TAG"])
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    let clip = c.import(&path);
    assert_eq!((clip.duration_ms, clip.audio_tracks), (3200, 2));
    let source = eligibility::candidate(&path, clip.duration_ms, Some(0)).unwrap();
    assert_eq!(source.video_codec, "4D401F");
    assert_eq!(source.audio_rate, Some(48_000));
    clip
}

fn decode(path: &Path, args: &[&str]) -> Vec<u8> {
    let out = encode::ffmpeg()
        .unwrap()
        .args(["-xerror", "-i"])
        .arg(path)
        .args(args)
        .arg("pipe:1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(!out.stdout.is_empty());
    out.stdout
}

#[test]
#[ignore = "requires local FFmpeg with libx264 and AAC encoders"]
fn whole_movie_remux_preserves_seekable_picture_and_only_selected_sound() {
    let c = Campaign::new();
    let clip = fixture(&c, false);
    let copy = |audio| {
        prepare_with_progress(
            &c.state,
            &c.campaign_id,
            &clip.id,
            &clip.revision,
            0..clip.duration_ms,
            audio,
            &mut |_| Ok(()),
        )
        .unwrap()
    };
    let copied = copy(Some(0));
    assert_eq!(copied["remuxedVideo"], true);
    assert_eq!(copied["remuxedAudio"], true);
    assert_eq!(copied["videoCodec"], "avc1.4D401F");
    let id = copied["id"].as_str().unwrap();
    let video = resolve(&c.state, &clip.id, id, true).unwrap();
    assert_eq!(video.mime, r#"video/mp4; codecs="avc1.4D401F""#);
    let (last, end) = video.sample_bounds_ms;
    assert_eq!(
        copied["videoTiming"],
        json!({"lastSampleMs": last, "mediaEndMs":end})
    );
    assert_eq!(video.times, [0, 1000, 2000, 3000]);
    let init = video.segment(&c.state, 0).unwrap();
    assert!(!init.windows(4).any(|w| w == b"soun"));
    let group = c.dir.path().join("group.mp4");
    for (i, frames) in [30, 30, 30, 6].into_iter().enumerate() {
        let part = video.segment(&c.state, i + 1).unwrap();
        let bytes = [init.as_slice(), &part].concat();
        assert!(!bytes.windows(11).any(|w| w == b"PRIVATE_TAG"));
        fs::write(&group, bytes).unwrap();
        let picture = decode(&group, &["-pix_fmt", "gray", "-f", "rawvideo"]);
        assert_eq!(picture.len(), frames * 160 * 90);
    }

    let hybrid = copy(Some(1));
    assert_eq!(hybrid["remuxedVideo"], true);
    assert_ne!(hybrid["remuxedAudio"], true);
    for (cut, tone) in [(&copied, true), (&hybrid, false)] {
        let id = cut["id"].as_str().unwrap();
        let audio = resolve(&c.state, &clip.id, id, false).unwrap();
        assert_eq!(audio.mime, r#"audio/mp4; codecs="mp4a.40.2""#);
        let path = Files::new(&c.root, &clip.id, id, false)
            .unwrap()
            .media(false);
        let sound = decode(&path, &["-f", "s16le"]);
        assert_eq!(
            sound
                .as_chunks::<2>()
                .0
                .iter()
                .any(|s| i16::from_le_bytes(*s).unsigned_abs() > 100),
            tone
        );
    }
    let silent = copy(None);
    assert_eq!(silent["remuxedVideo"], true);
    assert_ne!(silent["remuxedAudio"], true);
    assert!(resolve(&c.state, &clip.id, silent["id"].as_str().unwrap(), false).is_err());

    let current = || {
        c.clip(&clip.id)
            .cuts
            .into_iter()
            .find(|cut| cut.id == id)
            .unwrap()
    };
    c.set_approval(&clip.id, &current(), false).unwrap();
    assert!(video.segment(&c.state, 1).is_err());
    assert!(resolve(&c.state, &clip.id, id, false).is_err());
    c.set_approval(&clip.id, &current(), true).unwrap();
    assert!(resolve(&c.state, &clip.id, id, true).is_ok());
    let record = Files::new(&c.root, &clip.id, id, false).unwrap().record;
    let raw = fs::read_to_string(&record).unwrap();
    for changed in [
        raw.replace("4D401F", "640028"),
        raw.replace("48000", "44100"),
    ] {
        fs::write(&record, changed).unwrap();
        assert_eq!(current().status, "settingsChanged");
        assert!(resolve(&c.state, &clip.id, id, true).is_err());
        assert!(c.set_approval(&clip.id, &current(), true).is_err());
    }
}

#[test]
#[ignore = "requires local FFmpeg with libx264 and AAC encoders"]
fn remux_cancellation_discards_staging_and_trim_or_opt_out_encodes() {
    let c = Campaign::new();
    let clip = fixture(&c, false);
    for stop in [10, 15, 20, 25, 30, 96, 99] {
        let mut cancelled = false;
        let result = prepare_with_progress(
            &c.state,
            &c.campaign_id,
            &clip.id,
            &clip.revision,
            0..clip.duration_ms,
            Some(0),
            &mut |p| {
                assert!(!cancelled, "preparation resumed after cancellation");
                if p >= stop {
                    cancelled = true;
                    return Err("cancelled".into());
                }
                Ok(())
            },
        );
        assert_eq!(result.unwrap_err(), "cancelled");
        assert!(c.clip(&clip.id).cuts.is_empty());
        let root = c.root.join(ORIGINALS);
        assert_eq!(
            fs::read_dir(root.join("prepared").join(&clip.id))
                .unwrap()
                .count(),
            0
        );
        assert_eq!(fs::read_dir(root).unwrap().count(), 2); // Original and prepared directory.
    }
    for (range, allow) in [
        (0..clip.duration_ms, false),
        (1..clip.duration_ms, true),
        (0..clip.duration_ms - 1, true),
    ] {
        let cut = encode::prepare_selected(
            &c.state,
            &c.campaign_id,
            &clip.id,
            &clip.revision,
            range,
            (Some(0), allow),
            &mut |_| Ok(()),
        )
        .unwrap();
        assert_ne!(cut["remuxedVideo"], true);
        assert_ne!(cut["remuxedAudio"], true);
        let video = resolve(&c.state, &clip.id, cut["id"].as_str().unwrap(), true).unwrap();
        assert_eq!(video.mime, r#"video/mp4; codecs="avc1.42C028""#);
    }
}

#[test]
#[ignore = "requires local FFmpeg with libx264 and AAC encoders"]
fn remux_falls_back_to_one_encoded_copy_when_payload_fails_indexing() {
    let c = Campaign::new();
    // Access-unit delimiters pass header checks but fail the slice-only index.
    let clip = fixture(&c, true);
    let mut last = 0;
    let cut = prepare_with_progress(
        &c.state,
        &c.campaign_id,
        &clip.id,
        &clip.revision,
        0..clip.duration_ms,
        Some(0),
        &mut |p| {
            assert!(p >= last && p <= 99);
            last = p;
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(last, 99);
    assert_eq!(c.clip(&clip.id).cuts.len(), 1);
    assert_ne!(cut["remuxedVideo"], true);
    let video = resolve(&c.state, &clip.id, cut["id"].as_str().unwrap(), true).unwrap();
    assert_eq!(video.mime, r#"video/mp4; codecs="avc1.42C028""#);
}
