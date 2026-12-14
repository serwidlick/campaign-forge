use super::prepared::{Files, Output, Record, Spec};
use super::*;

struct Campaign {
    dir: tempfile::TempDir,
    state: AppState,
    campaign_id: String,
    root: PathBuf,
}

impl Campaign {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = dir.path().join("world");
        let campaign_id = state
            .create_campaign(root.to_str().unwrap().to_owned(), "Test".into(), None)
            .unwrap()
            .id;
        Self {
            dir,
            state,
            campaign_id,
            root,
        }
    }

    fn import(&self, source: &Path) -> Clip {
        let result = import(&self.state, &self.campaign_id, source, None, |_| Ok(())).unwrap();
        self.clip(result["id"].as_str().unwrap())
    }

    fn clip(&self, id: &str) -> Clip {
        summary(&self.state, &media::original(&self.root, id).unwrap()).unwrap()
    }

    fn set_approval(&self, id: &str, cut: &prepared::Cut, value: bool) -> Result<(), String> {
        approve(
            &self.state,
            &self.campaign_id,
            id,
            &cut.id,
            &cut.revision,
            value,
        )
    }
}

#[test]
fn converted_output_moves_once_and_cancellation_removes_staging() {
    let c = Campaign::new();
    let output = c.dir.path().join("converted.mp3");
    let data: &[u8] = include_bytes!("../../../../web/click.mp3");
    let originals = c.root.join(ORIGINALS);
    fs::write(&output, data.repeat(120)).unwrap();
    let cancelled = desktop::import_download(&c.state, &c.campaign_id, &output, |p| {
        if p > 0 && p < 95 {
            return Err("cancelled".into());
        }
        Ok(())
    });
    assert_eq!(cancelled.unwrap_err(), "cancelled");
    assert!(!output.exists());
    assert_eq!(fs::read_dir(&originals).unwrap().count(), 0);
    assert!(files(&c.root, RECORDS).unwrap().is_empty());

    fs::write(&output, data).unwrap();
    let result = desktop::import_download(&c.state, &c.campaign_id, &output, |_| Ok(())).unwrap();
    assert!(!output.exists());
    let id = result["id"].as_str().unwrap();
    let item = media::original(&c.root, id).unwrap();
    assert_eq!(fs::read(&item.path).unwrap(), data);
    assert_eq!(metadata(&item).unwrap().sha256, digest(data));
    assert_eq!(c.clip(id).status, "ready");

    // An ordinary file picker import of those bytes must leave its source.
    fs::write(&output, data).unwrap();
    assert_eq!(c.import(&output).id, id);
    assert_eq!(fs::read(&output).unwrap(), data);
    assert_eq!(fs::read_dir(&originals).unwrap().count(), 1);
}

#[test]
#[ignore = "requires local FFmpeg with libx264"]
fn three_hour_video_import_keeps_campaign_available_during_copy() {
    let c = Campaign::new();
    let source = c.dir.path().join("three hours.mp4");
    // A moving pattern crosses several copy chunks even at one frame per
    // second. Exercise real MP4 timestamps without a large fixture.
    let status = encode::ffmpeg()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=1:duration=10800",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
        ])
        .arg(&source)
        .status()
        .unwrap();
    assert!(status.success());
    let mut mid_copy = false;
    let result = desktop::import(&c.state, &c.campaign_id, &source, None, |p| {
        if p > 0 && p < 95 {
            assert!(c.state.inner.try_lock().is_ok());
            mid_copy = true;
        }
        Ok(())
    })
    .unwrap();
    assert!(mid_copy);
    let clip = c.clip(result["id"].as_str().unwrap());
    assert_eq!(clip.status, "ready");
    assert_eq!(clip.duration_ms, 3 * 60 * 60 * 1000);
    assert_eq!(clip.audio_tracks, 0);
    assert_eq!(clip.size, source.metadata().unwrap().len());
    let late = prepare(
        &c.state,
        &c.campaign_id,
        &clip.id,
        &clip.revision,
        clip.duration_ms - 3000,
        clip.duration_ms - 1000,
        None,
    )
    .unwrap();
    assert_eq!(late["endMs"], 10_799_000);
    assert_eq!(late["approved"], true);
    assert_eq!(late["status"], "ready");
}

#[test]
#[ignore = "requires Node.js, installed ytdl-core and local FFmpeg"]
fn youtube_offline_import_is_private_cancellable_and_reuses_duplicates() {
    let test = Campaign::new();
    let folder = test.dir.path();
    // Test the real download stream against a synthetic response. No
    // account, live URL, network request or published media is involved.
    let fixture = folder.join("tone.m4a");
    assert!(
        encode::ffmpeg()
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "aac",
                "-f",
                "mp4"
            ])
            .arg(&fixture)
            .status()
            .unwrap()
            .success()
    );
    let script = folder.join("import fixture.mjs");
    let module = Path::new(env!("CARGO_MANIFEST_DIR")).join("youtube/import.mjs");
    let source = reqwest::Url::from_file_path(module).unwrap();
    fs::write(&script, r#"
        import { createClient, download } from "HELPER";
        import { readFileSync } from "node:fs";
        const data = readFileSync(new URL("tone.m4a", import.meta.url));
        const [id, mode, quality, limit] = process.argv.slice(2);
        const client = await createClient(async () => new Response(data, {
            headers: { "content-length": String(data.length), "content-type": "audio/mp4" }
        }));
        client.getInfo = async () => ({
            videoDetails: {id, title:"Test tone", lengthSeconds:1},
            expiresAt: Date.now() + 3600000,
            formats:[{client:"tv", container:"mp4", hasAudio:true, hasVideo:false, itag:140,
                contentLength:data.length, url:"https://example.invalid/audio"}],
        });
        process.exitCode = await download(client,id,mode,Number(quality),Number(limit),process.stdout);
    "#.replace("HELPER",source.as_str())).unwrap();
    // Match Tauri resource_dir(), including the Windows verbatim path prefix.
    let script = script.canonicalize().unwrap();
    let input = || {
        serde_json::from_value(json!({
            "url":"https://youtu.be/abC-D_12345","mode":"audio","quality":720,"authorised":true
        }))
        .unwrap()
    };
    let cancelled = youtube::import(&test.state, &test.campaign_id, &script, input(), |p| {
        if p >= 2 {
            return Err("cancelled".into());
        }
        Ok(())
    });
    assert_eq!(cancelled.unwrap_err(), "cancelled");
    assert!(!test.root.join("screen-media").exists());
    let mut last = 0;
    let first = youtube::import(&test.state, &test.campaign_id, &script, input(), |p| {
        assert!(p >= last);
        last = p;
        Ok(())
    })
    .unwrap();
    assert!(last >= 99);
    let clip = test.clip(first["id"].as_str().unwrap());
    assert_eq!(clip.name, "YouTube - Test tone.mp3");
    assert!(clip.cuts.is_empty());
    assert!(read_media(&test.state, &clip.id).is_err());
    let second =
        youtube::import(&test.state, &test.campaign_id, &script, input(), |_| Ok(())).unwrap();
    assert_eq!(second, json!({"id":clip.id,"duplicate":true}));
    let mut switched = false;
    let changed = youtube::import(&test.state, &test.campaign_id, &script, input(), |p| {
        if !switched && p >= 80 {
            switched = true;
            test.state
                .create_campaign(
                    folder.join("other").to_str().unwrap().into(),
                    "Other".into(),
                    None,
                )
                .unwrap();
        }
        Ok(())
    });
    assert_eq!(changed.unwrap_err(), "The open campaign changed.");
    assert!(!folder.join("other/screen-media").exists());
}

// A tiny synthetic container tests fragment boundaries, checksums and state
// transitions on CI even when FFmpeg isn't installed.
fn atom(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
    [&((data.len() + 8) as u32).to_be_bytes()[..], name, data].concat()
}

fn change_bytes_without_changing_stamp(path: &Path) {
    let mtime = fs::metadata(path).unwrap().modified().unwrap();
    let mut bytes = fs::read(path).unwrap();
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(path, bytes).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
}

pub(crate) fn test_playback_clip(state: &AppState) -> (String, String, String) {
    let (clip, _) = test_cut(state);
    let cut = &clip.cuts[0];
    let stream = resolve(state, &clip.id, &cut.id, false).unwrap();
    (clip.id, cut.id.clone(), stream.revision)
}

fn test_cut(state: &AppState) -> (Clip, Files) {
    let dir = tempfile::tempdir().unwrap();
    let root = state.root().unwrap();
    let source = dir.path().join("pulse.mp3");
    let input = include_bytes!("../../../../web/click.mp3");
    fs::write(&source, input).unwrap();
    let result = import(
        state,
        &state.current_campaign().unwrap().id,
        &source,
        None,
        |_| Ok(()),
    )
    .unwrap();
    let item = media::original(&root, result["id"].as_str().unwrap()).unwrap();
    let id = Uuid::new_v4().to_string();
    let files = Files::new(&root, &item.record.id, &id, true).unwrap();
    let data = [
        atom(b"ftyp", b"test"),
        atom(b"moov", b"init"),
        atom(b"moof", &atom(b"traf", &atom(b"tfdt", &[0; 8]))),
        atom(b"mdat", b"segment"),
    ]
    .concat();
    fs::write(files.media(false), data).unwrap();
    let (sha, index) = fragments::Index::build(&files.media(false), false, |_| Ok(())).unwrap();
    fs::write(files.index(false), &index).unwrap();
    let record = Record::for_screens(Spec {
        version: 1,
        clip_id: item.record.id.clone(),
        id,
        start_ms: 0,
        end_ms: 400,
        audio_track: Some(0),
        source: encode::describe(&item.path, digest(input)).unwrap(),
        video: None,
        poster: None,
        audio: Some(Output {
            media: encode::describe(&files.media(false), sha).unwrap(),
            index: encode::describe(&files.index(false), digest(&index)).unwrap(),
        }),
    })
    .unwrap();
    fs::write(&files.record, document(&record, "private notes").unwrap()).unwrap();
    (summary(state, &item).unwrap(), files)
}

#[test]
fn cancelling_playback_index_stops_between_fragments() {
    let c = Campaign::new();
    let (_, files) = test_cut(&c.state);
    let mut checked = Vec::new();
    let result = fragments::Index::build(&files.media(false), false, |percent| {
        checked.push(percent);
        if percent > 0 {
            return Err("cancelled".into());
        }
        Ok(())
    });
    assert_eq!(result.unwrap_err(), "cancelled");
    assert_eq!(checked.len(), 2);
    assert_eq!(checked[0], 0);
}

#[test]
fn prepared_copy_plays_without_a_preview_and_stops_old_handles_on_revoke_or_change() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let cut = &clip.cuts[0];
    let stream = || resolve(&c.state, &clip.id, &cut.id, false);
    assert!(cut.approved);
    let first = stream().unwrap();
    assert_eq!(first.times, vec![0]);
    let full = [
        first.segment(&c.state, 0).unwrap(),
        first.segment(&c.state, 1).unwrap(),
    ]
    .concat();
    assert_eq!(full, fs::read(files.media(false)).unwrap());
    assert!(first.segment(&c.state, 2).is_err());
    assert!(resolve(&c.state, &clip.id, &cut.id, true).is_err());
    assert_eq!(first.revision, cut.revision);
    assert!(remove(&c.state, &c.campaign_id, &clip.id, &clip.revision).is_err());
    c.set_approval(&clip.id, cut, false).unwrap();
    assert!(first.segment(&c.state, 1).is_err());
    assert!(stream().is_err());
    let revoked = c.clip(&clip.id);
    let inactive = &revoked.cuts[0];
    assert!(!inactive.approved);
    assert!(c.set_approval(&clip.id, cut, true).is_err());
    c.set_approval(&clip.id, inactive, true).unwrap();
    let second = stream().unwrap();
    assert!(first.check(&c.state).is_err());
    assert_ne!(first.revision, second.revision);
    assert!(
        fs::read_to_string(&files.record)
            .unwrap()
            .ends_with("private notes")
    );
    // Even a same-length edit with the same modification time cannot be sent.
    let path = files.media(false);
    change_bytes_without_changing_stamp(&path);
    assert!(second.segment(&c.state, 1).is_err());
    fs::remove_file(path).unwrap();
    let missing = c.clip(&clip.id);
    assert_eq!(missing.cuts[0].status, "missing");
    assert!(!missing.cuts[0].approved && missing.cuts[0].previous_approval);
    remove_cut(
        &c.state,
        &c.campaign_id,
        &clip.id,
        &cut.id,
        &missing.cuts[0].revision,
    )
    .unwrap();
    assert!(!files.record.exists() && !files.index(false).exists());
}

#[test]
fn legacy_private_copy_can_be_enabled_and_a_later_trim_edit_prevents_reenabling() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let raw = fs::read_to_string(&files.record).unwrap();
    let (header, body) = frontmatter::split(&raw).unwrap();
    let mut legacy: yaml::Value = yaml::from_str(header).unwrap();
    legacy["approval"] = yaml::Value::Null;
    fs::write(&files.record, document(&legacy, body).unwrap()).unwrap();
    let private = &c.clip(&clip.id).cuts[0];
    assert!(!private.approved && !private.previous_approval);
    c.set_approval(&clip.id, private, true).unwrap();
    let enabled = &c.clip(&clip.id).cuts[0];
    assert!(enabled.approved);
    c.set_approval(&clip.id, enabled, false).unwrap();
    let revoked = fs::read_to_string(&files.record).unwrap();
    fs::write(&files.record, revoked.replace("endMs: 400", "endMs: 401")).unwrap();
    let edited = &c.clip(&clip.id).cuts[0];
    assert_eq!(edited.status, "settingsChanged");
    assert!(c.set_approval(&clip.id, edited, true).is_err());
}

#[test]
fn private_preview_does_not_share_and_reenabling_checks_the_bytes() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    c.set_approval(&clip.id, &clip.cuts[0], false).unwrap();
    let cut = &c.clip(&clip.id).cuts[0];
    let key = format!(
        "{}.{}.{}.{}.audio",
        c.campaign_id, clip.id, cut.id, cut.revision
    );
    let mut local = preview(&c.state, &key).unwrap();
    assert!(local.read(local.size, local.size).is_err());
    assert!(!local.read(0, local.size - 1).unwrap().is_empty());
    drop(local);
    assert!(!c.clip(&clip.id).cuts[0].approved);
    assert!(resolve(&c.state, &clip.id, &cut.id, false).is_err());

    // An unchanged size and timestamp are insufficient to restore access.
    change_bytes_without_changing_stamp(&files.media(false));
    assert!(c.set_approval(&clip.id, cut, true).is_err());
    assert!(!c.clip(&clip.id).cuts[0].approved);
}

#[test]
fn a_missing_copy_can_be_revoked_before_restoring_and_preserves_extra_fields() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let raw = fs::read_to_string(&files.record)
        .unwrap()
        .replace("spec:\n", "spec:\n  customNote: retain\n");
    fs::write(&files.record, raw).unwrap();
    let cut = &c.clip(&clip.id).cuts[0];
    assert!(cut.approved);
    let output = files.media(false);
    let bytes = fs::read(&output).unwrap();
    fs::remove_file(&output).unwrap();
    let missing = &c.clip(&clip.id).cuts[0];
    assert!(missing.previous_approval && !missing.approved);
    assert!(c.set_approval(&clip.id, missing, true).is_err());
    c.set_approval(&clip.id, missing, false).unwrap();
    fs::write(&output, bytes).unwrap();
    let restored = &c.clip(&clip.id).cuts[0];
    assert_eq!(restored.status, "ready");
    assert!(!restored.previous_approval && !restored.approved);
    assert!(resolve(&c.state, &clip.id, &cut.id, false).is_err());
    let raw = fs::read_to_string(&files.record).unwrap();
    assert!(raw.contains("customNote: retain") && raw.ends_with("private notes"));
}

#[test]
fn changed_source_or_trim_withdraws_approval_even_with_an_existing_output() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let cut = &clip.cuts[0];
    let stream = resolve(&c.state, &clip.id, &cut.id, false).unwrap();
    let record = fs::read_to_string(&files.record).unwrap();
    let modified = record.replace("endMs: 400", "endMs: 401");
    assert_ne!(modified, record);
    fs::write(&files.record, modified).unwrap();
    assert!(stream.check(&c.state).is_err());
    let changed = &c.clip(&clip.id).cuts[0];
    assert!(!changed.approved);
    assert_eq!(changed.status, "settingsChanged");
    assert!(c.set_approval(&clip.id, changed, true).is_err());
    c.set_approval(&clip.id, changed, false).unwrap();
    let revoked = &c.clip(&clip.id).cuts[0];
    assert!(!revoked.previous_approval);
    assert_eq!(revoked.status, "settingsChanged");
    assert!(c.set_approval(&clip.id, revoked, true).is_err());
    fs::write(&files.record, record).unwrap();
    fs::write(
        c.root.join(format!("assets/screen/{}.mp3", clip.id)),
        b"different",
    )
    .unwrap();
    assert!(stream.check(&c.state).is_err());
    assert!(!c.clip(&clip.id).cuts[0].approved);
}

#[test]
#[ignore = "requires local FFmpeg with libx264 and AAC encoders"]
fn ffmpeg_cut_omits_private_frames_tracks_tags_and_out_of_range_audio() {
    let c = Campaign::new();
    let source = c.dir.path().join("test video.mp4");
    let status = encode::ffmpeg()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "color=red:size=160x90:rate=30:duration=13",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:duration=13",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=900:duration=13",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-map",
            "2:a:0",
            "-vf",
            "drawbox=c=blue:t=fill:enable='between(t,10.6,12.4)'",
            "-filter:a:1",
            "volume=0:enable='between(t,10.6,12.4)'",
            "-metadata",
            "title=PRIVATE_TAG",
            // The cut must start between keyframes, after the input seek.
            "-g",
            "90",
            "-sc_threshold",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
        ])
        .arg(&source)
        .status()
        .unwrap();
    assert!(status.success());
    let clip = c.import(&source);
    assert_eq!(clip.audio_tracks, 2);
    let copy = |stop| {
        let mut last = 0;
        let result = prepare_with_progress(
            &c.state,
            &c.campaign_id,
            &clip.id,
            &clip.revision,
            10_750..12_250,
            Some(1),
            &mut |percent| {
                assert!(percent >= last && percent <= 99);
                last = percent;
                if percent >= stop {
                    return Err("cancelled".into());
                }
                Ok(())
            },
        );
        assert!(last >= stop.min(99));
        result
    };
    // Snapshot, both running encoders, final index and the publication gate.
    for stop in [0, 10, 30, 95, 99] {
        assert_eq!(copy(stop).unwrap_err(), "cancelled");
        assert!(c.clip(&clip.id).cuts.is_empty());
    }
    let result = copy(100).unwrap();
    let cut = &c.clip(&clip.id).cuts[0];
    assert_eq!(result["id"], cut.id);
    assert_eq!(result["approved"], true);
    assert!(cut.approved);
    let (poster, _) = poster(&c.state, &clip.id, &cut.id).unwrap();
    assert!(media::decode(&poster).unwrap().to_rgb8().get_pixel(32, 32)[2] > 220);
    for video in [true, false] {
        let stream = resolve(&c.state, &clip.id, &cut.id, video).unwrap();
        assert_eq!(stream.duration_ms, 1500);
        assert_eq!(stream.times.len(), 2, "video={video} {:?}", stream.times);
        let mut bytes = vec![];
        for index in 0..=stream.times.len() {
            bytes.extend(stream.segment(&c.state, index).unwrap());
        }
        let file = Files::new(&c.root, &clip.id, &cut.id, false)
            .unwrap()
            .media(video);
        assert_eq!(bytes, fs::read(&file).unwrap());
        assert!(!bytes.windows(11).any(|w| w == b"PRIVATE_TAG"));
        assert!(
            !bytes
                .windows(4)
                .any(|w| w == if video { b"soun" } else { b"vide" })
        );
        let mut decoder = encode::ffmpeg().unwrap();
        decoder.arg("-i").arg(&file);
        if video {
            decoder.args(["-pix_fmt", "rgb24", "-f", "rawvideo"]);
        } else {
            decoder.args(["-f", "s16le"]);
        }
        let output = decoder.arg("pipe:1").output().unwrap();
        assert!(output.status.success() && !output.stdout.is_empty());
        if video {
            assert!(
                output
                    .stdout
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .all(|p| p[2] > 200 && p[0] < 20)
            );
        } else {
            assert!(
                output
                    .stdout
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .all(|b| i16::from_le_bytes(*b).unsigned_abs() < 8)
            );
        }
    }
    let silent = prepare(
        &c.state,
        &c.campaign_id,
        &clip.id,
        &clip.revision,
        0,
        1000,
        None,
    )
    .unwrap();
    assert_eq!(c.clip(&clip.id).cuts.len(), 2);
    assert!(silent["audioTrack"].is_null());
    assert!(resolve(&c.state, &clip.id, silent["id"].as_str().unwrap(), false).is_err());

    // Simulate a sync replacing the original after staging, during encoding.
    let original = media::original(&c.root, &clip.id).unwrap().path;
    let mut altered = false;
    let result = prepare_with_progress(
        &c.state,
        &c.campaign_id,
        &clip.id,
        &clip.revision,
        0..1000,
        None,
        &mut |percent| {
            if percent >= 10 && !altered {
                change_bytes_without_changing_stamp(&original);
                altered = true;
            }
            Ok(())
        },
    );
    assert!(altered);
    assert!(result.unwrap_err().contains("original changed"));
    let after = c.clip(&clip.id);
    assert_eq!(after.cuts.len(), 2);
    assert!(after.cuts.iter().all(|cut| !cut.approved));
}
