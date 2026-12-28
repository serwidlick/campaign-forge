use super::prepared::{Files, Output, Record, Spec};
use super::*;

mod remux;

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

    fn preview_bytes(&self, clip_id: &str, cut: &prepared::Cut, part: &str) -> Vec<u8> {
        let key = format!(
            "{}.{}.{}.{}.{}",
            self.campaign_id, clip_id, cut.id, cut.revision, part
        );
        let mut output = preview(&self.state, &key).unwrap();
        let bytes = output.read(0, output.size - 1).unwrap();
        assert!(!bytes.is_empty());
        bytes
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
fn local_selection_size_is_read_before_staging_and_ignores_missing_files() {
    let c = Campaign::new();
    let paths = ["one.mp4", "missing.mp3", "two.wav"]
        .map(|name| c.dir.path().join(name).to_str().unwrap().to_owned());
    fs::write(&paths[0], b"one").unwrap();
    fs::write(&paths[2], b"second").unwrap();
    assert_eq!(import_size(&c.state, &c.campaign_id, &paths).unwrap(), 9);
    assert!(import_size(&c.state, "other", &paths).is_err());
    assert!(!c.root.join(ORIGINALS).exists());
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
        const [id, mode, quality, warnBytes, confirmed] = process.argv.slice(2);
        const client = await createClient(async () => new Response(data, {
            headers: { "content-length": String(data.length), "content-type": "audio/mp4" }
        }));
        client.getInfo = async () => ({
            videoDetails: {id, title:"Test tone", lengthSeconds:1},
            expiresAt: Date.now() + 3600000,
            formats:[{client:"tv", container:"mp4", hasAudio:true, hasVideo:false, itag:140,
                contentLength:data.length, url:"https://example.invalid/audio"}],
        });
        process.exitCode = await download(client,id,mode,Number(quality),Number(warnBytes),process.stdout,Number(confirmed));
    "#.replace("HELPER",source.as_str())).unwrap();
    // Match Tauri resource_dir(), including the Windows verbatim path prefix.
    let script = script.canonicalize().unwrap();
    let input = || {
        serde_json::from_value(json!({
            "url":"https://youtu.be/abC-D_12345","mode":"audio","quality":720,"authorised":true
        }))
        .unwrap()
    };
    let mut started = false;
    let cancelled = youtube::import(&test.state, &test.campaign_id, &script, input(), |_| {
        if started {
            return Err("cancelled".into());
        }
        started = true;
        Ok(())
    });
    assert_eq!(cancelled.unwrap_err(), "cancelled");
    assert!(!test.root.join("screen-media").exists());
    let mut last = None;
    let first = youtube::import(&test.state, &test.campaign_id, &script, input(), |p| {
        if let Some(youtube::Progress::Saving { percent }) = last {
            assert!(matches!(p, youtube::Progress::Saving {percent: next} if next >= percent));
        }
        last = Some(p);
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        last,
        Some(youtube::Progress::Saving { percent: 99.. })
    ));
    let clip = test.clip(first["id"].as_str().unwrap());
    assert_eq!(clip.name, "YouTube - Test tone.mp3");
    assert!(clip.cuts.is_empty());
    assert!(read_media(&test.state, &clip.id).is_err());
    let second =
        youtube::import(&test.state, &test.campaign_id, &script, input(), |_| Ok(())).unwrap();
    assert_eq!(second, json!({"id":clip.id,"duplicate":true}));
    let mut switched = false;
    let changed = youtube::import(&test.state, &test.campaign_id, &script, input(), |p| {
        if !switched && matches!(p, youtube::Progress::Converting { .. }) {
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

// Turn a real fixture into an authenticated pre-timing v1 playback copy.
pub(crate) fn make_legacy_clip(state: &AppState, clip_id: &str, cut_id: &str) {
    let root = state.root().unwrap();
    let files = Files::new(&root, clip_id, cut_id, false).unwrap();
    let raw = fs::read_to_string(&files.record).unwrap();
    let (head, body) = frontmatter::split(&raw).unwrap();
    let mut record: Record = yaml::from_str(head).unwrap();
    let approved = record.approval.is_some();
    record.spec.version = 1;
    for (video, stream) in [
        (false, &mut record.spec.audio),
        (true, &mut record.spec.video),
    ] {
        if let Some(stream) = stream {
            let path = files.index(video);
            let mut parts: Vec<Value> = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            for part in &mut parts {
                let fields = part.as_object_mut().unwrap();
                fields.remove("ticks");
                fields.remove("timing");
            }
            let raw = serde_json::to_vec(&parts).unwrap();
            fs::write(&path, &raw).unwrap();
            stream.index = encode::describe(&path, digest(&raw)).unwrap();
        }
    }
    let binding = record.binding().unwrap();
    if approved {
        record.approval = Some(binding);
    } else {
        record.revoked_binding = Some(binding);
    }
    fs::write(&files.record, document(&record, body).unwrap()).unwrap();
}

fn convert_fixture(c: &Campaign) {
    assert!(upgrade::needs_upgrade(&c.root).unwrap());
    let changes = upgrade::inspect(&c.root).unwrap();
    assert_eq!(changes, upgrade::inspect(&c.root).unwrap());
    for (relative, content) in changes {
        assert!(relative.is_relative());
        let path = c.root.join(relative);
        let time = path.metadata().unwrap().modified().unwrap();
        fs::write(&path, content).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }
    assert!(!upgrade::needs_upgrade(&c.root).unwrap());
    assert!(upgrade::inspect(&c.root).unwrap().is_empty());
}

#[test]
fn offline_clip_upgrade_preserves_identity_authority_and_exact_timing() {
    for approved in [true, false] {
        let c = Campaign::new();
        let (id, cut, _) = test_video_clip(&c.state, [42, 84, 126]);
        let files = Files::new(&c.root, &id, &cut, false).unwrap();
        let current = c.clip(&id);
        assert_eq!(
            json!(&current.cuts[0])["videoTiming"],
            json!({"lastSampleMs":300,"mediaEndMs":400})
        );
        assert_eq!(
            current.cuts[0].video_codec,
            Some(AvcProfile::Baseline.codec())
        );
        if !approved {
            c.set_approval(&id, &current.cuts[0], false).unwrap();
        }
        make_legacy_clip(&c.state, &id, &cut);
        let raw = fs::read_to_string(&files.record)
            .unwrap()
            .replace("spec:\n", "spec:\n  extra: retain\n");
        fs::write(&files.record, raw).unwrap();
        assert!(resolve(&c.state, &id, &cut, true).is_err());
        convert_fixture(&c);
        let record = fs::read_to_string(&files.record).unwrap();
        assert!(record.ends_with("private notes") && record.contains("extra: retain"));
        let clip = c.clip(&id);
        assert_eq!(clip.cuts[0].approved, approved);
        assert_eq!(
            json!(&clip.cuts[0])["videoTiming"],
            json!({"lastSampleMs":300,"mediaEndMs":400})
        );
        for video in [false, true] {
            let stream = resolve(&c.state, &id, &cut, video);
            if approved {
                let stream = stream.unwrap();
                assert_eq!(stream.sample_bounds_ms, (300, 400));
                assert!(stream.segment(&c.state, 1).unwrap().ends_with(b"segment"));
            } else {
                assert!(stream.is_err());
            }
        }
    }
}

#[test]
fn upgrade_probes_the_original_when_audio_track_count_is_absent() {
    let c = Campaign::new();
    let (clip, _) = test_cut(&c.state);
    let path = c.root.join(format!("{RECORDS}/{}.md", clip.id));
    let text = fs::read_to_string(&path).unwrap();
    let old = text.replace("  audioTracks: 1\n", "");
    assert_ne!(old, text);
    fs::write(&path, old).unwrap();
    assert!(media::original(&c.root, &clip.id).is_err());
    convert_fixture(&c);
    assert_eq!(c.clip(&clip.id).audio_tracks, 1);
    assert!(resolve(&c.state, &clip.id, &clip.cuts[0].id, false).is_ok());
}

#[test]
fn upgrade_reports_orphans_and_invalid_tracks_before_publication() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let id = &clip.id;
    make_legacy_clip(&c.state, id, &clip.cuts[0].id);
    let raw = fs::read_to_string(&files.record).unwrap();
    // Even a formerly private cut must refer to a real track and range.
    let (header, body) = frontmatter::split(&raw).unwrap();
    let mut cut: yaml::Value = yaml::from_str(header).unwrap();
    cut["approval"] = yaml::Value::Null;
    cut["spec"]["audioTrack"] = 1.into();
    fs::write(&files.record, document(&cut, body).unwrap()).unwrap();
    assert!(
        upgrade::inspect(&c.root)
            .unwrap_err()
            .contains("Mismatched playback")
    );
    fs::remove_file(c.root.join(format!("{RECORDS}/{id}.md"))).unwrap();
    assert!(upgrade::needs_upgrade(&c.root).unwrap_err().contains(id));
    assert!(upgrade::inspect(&c.root).unwrap_err().contains(id));
}

#[test]
fn a_conflicted_copy_or_garbled_record_does_not_stop_the_campaign_opening() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    let records = c.root.join(RECORDS);
    let record = records.join(format!("{}.md", clip.id));
    // What Dropbox and Syncthing leave beside a record and a playback copy,
    // and a record whose bytes were damaged on the way.
    let copy = records.join(format!("{} (conflicted copy).md", clip.id));
    fs::copy(&record, &copy).unwrap();
    let cut_copy = files
        .record
        .with_extension("sync-conflict-20261227-101500-ABCDEFG.md");
    fs::copy(&files.record, &cut_copy).unwrap();
    let garbled = records.join(format!("{}.md", Uuid::new_v4()));
    fs::write(&garbled, [0xff, 0xfe, b'-']).unwrap();
    let before = [&record, &copy, &cut_copy, &garbled, &files.record]
        .map(|path| (path.clone(), fs::read(path).unwrap()));

    assert!(!upgrade::needs_upgrade(&c.root).unwrap());
    let opened = AppState::default();
    opened
        .open_campaign(c.root.to_str().unwrap().to_owned())
        .unwrap();
    // The real clip and its playback copy are still there.
    let listed = summary(&opened, &media::original(&c.root, &clip.id).unwrap()).unwrap();
    assert_eq!(listed.cuts.len(), 1);
    assert!(resolve(&opened, &clip.id, &clip.cuts[0].id, false).is_ok());
    let mut warnings = vec![];
    let (_, clips) = media::list(Some(&opened), &c.root, &mut warnings).unwrap();
    assert_eq!(clips.len(), 1);

    // The GM is told which records were left out. Nothing can play them.
    let skipped = opened.skipped_files().unwrap();
    let mut expected = [&copy, &garbled]
        .map(|path| format!("{RECORDS}/{}", path.file_name().unwrap().to_str().unwrap()));
    expected.sort();
    assert_eq!(
        skipped.iter().map(|file| &file.path).collect::<Vec<_>>(),
        expected.iter().collect::<Vec<_>>()
    );
    for path in [&copy, &garbled] {
        let id = path.file_stem().unwrap().to_str().unwrap();
        assert!(media::original(&c.root, id).is_err());
    }
    for (path, bytes) in before {
        assert_eq!(fs::read(path).unwrap(), bytes);
    }

    // The offline upgrade converts files, so it still accounts for each one.
    let report = upgrade::inspect(&c.root).unwrap_err();
    assert!(report.contains("conflicted copy") && report.contains("sync-conflict"));

    // A record that is merely wrong, not a stray, still stops an ordinary open.
    let text = fs::read_to_string(&record).unwrap();
    fs::write(&record, text.replace("version: 2", "version: 9")).unwrap();
    assert!(upgrade::needs_upgrade(&c.root).is_err());
}

#[test]
fn remux_upgrade_preserves_approved_profile_and_hashed_sidecars() {
    let c = Campaign::new();
    let (clip, id, _) = test_video_clip(&c.state, [1, 2, 3]);
    let files = Files::new(&c.root, &clip, &id, false).unwrap();
    let raw = fs::read_to_string(&files.record).unwrap();
    let (header, body) = frontmatter::split(&raw).unwrap();
    let mut old: Record = yaml::from_str(header).unwrap();
    old.spec.version = 2;
    old.spec.remux = Some(prepared::Remux {
        video_codec: AvcProfile::Baseline.id().to_owned(),
        audio_rate: Some(48_000),
    });
    old.approval = Some(old.binding().unwrap());
    fs::write(&files.record, document(&old, body).unwrap()).unwrap();
    assert!(resolve(&c.state, &clip, &id, true).is_err());
    assert_eq!(upgrade::inspect(&c.root).unwrap().len(), 1);
    convert_fixture(&c);
    let cut = &c.clip(&clip).cuts[0];
    assert!(cut.approved && cut.remuxed_audio && cut.remuxed_video);
    assert_eq!(cut.video_codec, Some(AvcProfile::Baseline.codec()));
    assert!(resolve(&c.state, &clip, &id, true).is_ok());
}

#[test]
fn offline_conversion_rejects_changed_bytes_and_changed_approvals() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    make_legacy_clip(&c.state, &clip.id, &clip.cuts[0].id);
    let valid = fs::read_to_string(&files.record).unwrap();
    fs::write(&files.record, valid.replace("endMs: 400", "endMs: 401")).unwrap();
    assert!(upgrade::inspect(&c.root).is_err());
    fs::write(&files.record, valid).unwrap();
    change_bytes_without_changing_stamp(&files.media(false));
    assert!(upgrade::inspect(&c.root).is_err());
}

// Small indexed fragments let the loopback suite exercise routing without
// depending on a platform decoder. The browser suite uses actual FFmpeg.
fn test_output(files: &Files, video: bool) -> Output {
    let scale = if video { 90_000 } else { 48_000 };
    let mut init = atom(b"trak", &atom(b"mdia", &words(b"mdhd", &[0, 0, 0, scale])));
    if video {
        init.extend(atom(b"avcC", &[1, 66, 192, 40]));
    }
    let traf = [
        words(b"tfdt", &[0, 0]),
        words(b"tfhd", &[8, 1, scale / 10]),
        words(b"trun", &[0, 4]),
    ]
    .concat();
    let data = [
        atom(b"ftyp", b"test"),
        atom(b"moov", &init),
        atom(b"moof", &atom(b"traf", &traf)),
        atom(b"mdat", b"segment"),
    ]
    .concat();
    fs::write(files.media(video), data).unwrap();
    let (sha, index) = fragments::Index::build(&files.media(video), video, |_| Ok(())).unwrap();
    fs::write(files.index(video), &index).unwrap();
    Output {
        media: encode::describe(&files.media(video), sha).unwrap(),
        index: encode::describe(&files.index(video), digest(&index)).unwrap(),
    }
}

pub(crate) fn test_video_clip(state: &AppState, color: [u8; 3]) -> (String, String, String) {
    let root = state.root().unwrap();
    let info = Metadata {
        size: color.len() as u64,
        sha256: digest(&color),
        modified_ns: 0,
        codec: "H.264 + AAC".into(),
        duration_ms: 400,
        audio_tracks: 1,
        standalone: false,
    };
    let id = media::store(&root, "Private.mp4".into(), "mp4", Some(info), |path| {
        write(path, &color, None)
    })
    .unwrap();
    let item = media::original(&root, &id).unwrap();
    let cut = Uuid::new_v4().to_string();
    let files = Files::new(&root, &id, &cut, true).unwrap();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
        .encode_image(&image::RgbImage::from_pixel(32, 18, image::Rgb(color)))
        .unwrap();
    fs::write(files.poster(), &jpeg).unwrap();
    let record = Record::for_screens(Spec {
        version: prepared::CURRENT_VERSION,
        clip_id: id.clone(),
        id: cut.clone(),
        start_ms: 0,
        end_ms: 400,
        audio_track: Some(0),
        source: encode::describe(&item.path, digest(&color)).unwrap(),
        remux: None,
        video: Some(test_output(&files, true)),
        poster: Some(encode::describe(&files.poster(), digest(&jpeg)).unwrap()),
        audio: Some(test_output(&files, false)),
    })
    .unwrap();
    fs::write(&files.record, document(&record, "private notes").unwrap()).unwrap();
    let stream = resolve(state, &id, &cut, true).unwrap();
    (id, cut, stream.revision)
}

/// A clip with a longer private original, and one converted copy made of
/// real encoder output.
pub(crate) fn test_finished_clip(
    state: &AppState,
    name: &str,
    original: &[u8],
    media: [Option<&[u8]>; 2],
    duration_ms: u64,
) -> (String, String) {
    let root = state.root().unwrap();
    let info = Metadata {
        size: original.len() as u64,
        sha256: digest(original),
        modified_ns: 0,
        codec: "H.264 + AAC".into(),
        duration_ms: 60_000,
        audio_tracks: 1,
        standalone: false,
    };
    let kind = if media[0].is_some() { "mp4" } else { "mp3" };
    let id = media::store(&root, name.into(), kind, Some(info), |path| {
        write(path, original, None)
    })
    .unwrap();
    let item = media::original(&root, &id).unwrap();
    let cut = Uuid::new_v4().to_string();
    let files = Files::new(&root, &id, &cut, true).unwrap();
    let output = |video: bool| {
        let bytes = media[usize::from(!video)]?;
        let path = files.media(video);
        fs::write(&path, bytes).unwrap();
        let (sha, index) = fragments::Index::build(&path, video, |_| Ok(())).unwrap();
        fs::write(files.index(video), &index).unwrap();
        Some(Output {
            media: encode::describe(&path, sha).unwrap(),
            index: encode::describe(&files.index(video), digest(&index)).unwrap(),
        })
    };
    let mut poster = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut poster)
        .encode_image(&image::RgbImage::new(32, 32))
        .unwrap();
    // A comment, as a camera or an editor would leave.
    poster.splice(2..2, *b"\xff\xfe\0\x0bZZPRIVATE");
    fs::write(files.poster(), &poster).unwrap();
    let video = output(true);
    let record = Record::for_screens(Spec {
        version: prepared::CURRENT_VERSION,
        clip_id: id.clone(),
        id: cut.clone(),
        start_ms: 20_000,
        end_ms: 20_000 + duration_ms,
        audio_track: media[1].map(|_| 0),
        source: encode::describe(&item.path, digest(original)).unwrap(),
        remux: None,
        poster: video
            .is_some()
            .then(|| encode::describe(&files.poster(), digest(&poster)).unwrap()),
        video,
        audio: output(false),
    })
    .unwrap();
    fs::write(&files.record, document(&record, "ZZPRIVATE-notes").unwrap()).unwrap();
    (id, cut)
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
    let record = Record::for_screens(Spec {
        version: prepared::CURRENT_VERSION,
        clip_id: item.record.id.clone(),
        id,
        start_ms: 0,
        end_ms: 400,
        audio_track: Some(0),
        source: encode::describe(&item.path, digest(input)).unwrap(),
        remux: None,
        video: None,
        poster: None,
        audio: Some(test_output(&files, false)),
    })
    .unwrap();
    fs::write(&files.record, document(&record, "private notes").unwrap()).unwrap();
    (summary(state, &item).unwrap(), files)
}

fn assert_sidx(index: &[u8], scale: u32, fragment_sizes: &[usize]) {
    assert_eq!(index.len(), 32 + 12 * fragment_sizes.len());
    assert_eq!(index[..4], (index.len() as u32).to_be_bytes());
    assert_eq!(&index[4..8], b"sidx");
    assert_eq!(index[8], 0);
    assert_eq!(index[12..16], 1u32.to_be_bytes());
    assert_eq!(index[16..20], scale.to_be_bytes());
    assert_eq!(index[30..32], (fragment_sizes.len() as u16).to_be_bytes());
    for (entry, &size) in index[32..].as_chunks::<12>().0.iter().zip(fragment_sizes) {
        assert_eq!(entry[..4], (size as u32).to_be_bytes());
    }
}

fn words(name: &[u8; 4], values: &[u32]) -> Vec<u8> {
    atom(
        name,
        &values
            .iter()
            .flat_map(|v| v.to_be_bytes())
            .collect::<Vec<_>>(),
    )
}

#[test]
fn index_requires_real_sample_bounds_and_preserves_the_track_clock() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("track.mp4");
    let sidecar = temp.path().join("index.json");
    let header = atom(b"trak", &atom(b"mdia", &words(b"mdhd", &[0, 0, 0, 44_100])));
    let fragment = |start, duration| {
        let mut traf = words(b"tfdt", &[0, start]);
        if duration > 0 {
            traf.extend(words(b"tfhd", &[8, 1, duration]));
            traf.extend(words(b"trun", &[0, 1]));
        }
        [
            atom(b"moof", &atom(b"traf", &traf)),
            atom(b"mdat", b"audio"),
        ]
        .concat()
    };
    // The first presentation slot starts a fraction of a millisecond after zero.
    let first = fragment(1, 1024);
    let second = fragment(1025, 3385);
    let init = [atom(b"ftyp", b"test"), atom(b"moov", &header)].concat();
    fs::write(&file, [&init[..], &first, &fragment(1025, 0)].concat()).unwrap();
    assert!(fragments::Index::build(&file, false, |_| Ok(())).is_err());
    let track = [&init[..], &first, &second].concat();
    let size = track.len() as u64;
    fs::write(&file, &track).unwrap();
    let (_, json) = fragments::Index::build(&file, false, |_| Ok(())).unwrap();
    fs::write(&sidecar, &json).unwrap();
    let index = fragments::Index::load(&sidecar, &digest(&json), size).unwrap();
    assert_eq!(index.timing().unwrap().bounds_ms(), (24, 100));
    let local = index.preview_index(size).unwrap();
    assert_sidx(&local.bytes, 44_100, &[first.len(), second.len()]);
    assert_eq!(local.bytes[20..24], 1u32.to_be_bytes());
    assert_eq!(local.bytes[36..40], 1024u32.to_be_bytes());
    assert_eq!(local.bytes[48..52], 3385u32.to_be_bytes());
}

#[test]
fn index_preserves_fractional_endpoints_and_groups_a_dependent_tail() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("track.mp4");
    let sidecar = temp.path().join("index.json");
    let header = atom(b"trak", &atom(b"mdia", &words(b"mdhd", &[0, 0, 0, 90_000])));
    let init = [
        atom(b"ftyp", b"test"),
        atom(b"moov", &[header, atom(b"avcC", &[1, 77, 64, 31])].concat()),
    ]
    .concat();
    let fragment = |start, nal| {
        let traf = [
            words(b"tfdt", &[0, start]),
            words(b"tfhd", &[8, 1, 3003]),
            words(b"trun", &[0, 1]),
        ]
        .concat();
        [
            atom(b"moof", &atom(b"traf", &traf)),
            atom(b"mdat", &[0, 0, 0, 1, nal]),
        ]
        .concat()
    };
    let first = fragment(0, 0x65);
    let second = fragment(3003, 0x65);
    let tail = fragment(6006, 0x41);
    let track = [&init[..], &first, &second, &tail].concat();
    let size = track.len() as u64;
    fs::write(&file, &track).unwrap();
    // The normal encoder path must still reject the trial's Main profile.
    assert!(fragments::Index::build(&file, true, |_| Ok(())).is_err());
    let build = || fragments::Index::index_track(&file, true, Some("4D401F"), |_| Ok(()));
    let (hash, json) = build().unwrap();
    assert_eq!(hash, digest(&track));
    fs::write(&sidecar, &json).unwrap();
    let index = fragments::Index::load(&sidecar, &digest(&json), size).unwrap();
    assert_eq!(index.times(), vec![0, 33]);
    assert_eq!(
        index.read(&file, size, 2).unwrap(),
        [second.clone(), tail.clone()].concat()
    );
    let timing = index.timing().unwrap();
    assert_eq!(timing.bounds_ms(), (67, 101));
    let local = index.preview_index(size).unwrap();
    assert_sidx(
        &local.bytes,
        90_000,
        &[first.len(), second.len() + tail.len()],
    );
    assert_eq!(local.bytes[36..40], 3003u32.to_be_bytes());
    assert_eq!(local.bytes[48..52], 6006u32.to_be_bytes());
    for malformed in [
        vec![fragment(0, 0x41)],
        vec![fragment(0, 0x06)],
        vec![first.clone(), fragment(6006, 0x65)],
    ] {
        fs::write(&file, [&init[..], &malformed.concat()].concat()).unwrap();
        assert!(build().is_err());
    }
}

#[test]
fn local_cut_ranges_include_the_seek_index_without_reenabling_a_private_copy() {
    let c = Campaign::new();
    let (clip, files) = test_cut(&c.state);
    c.set_approval(&clip.id, &clip.cuts[0], false).unwrap();
    let cut = &c.clip(&clip.id).cuts[0];
    assert!(!cut.approved);
    let original = fs::read(files.media(false)).unwrap();
    let request = |range: &str| {
        let req = tauri::http::Request::builder()
            .uri(format!(
                "http://sceneclip.localhost/{}.{}.{}.{}.audio",
                c.campaign_id, clip.id, cut.id, cut.revision
            ))
            .header("Range", range)
            .body(vec![])
            .unwrap();
        crate::scene_media::response(&c.state, &req).unwrap()
    };
    // test_cut has a 60-byte init segment and one 44-byte sidx box.
    let index = request("bytes=60-103").into_body();
    assert_sidx(&index, 48_000, &[original.len() - 60]);
    assert!(resolve(&c.state, &clip.id, &cut.id, false).is_err());
    let local = [&original[..60], &index, &original[60..]].concat();
    assert_eq!(request("bytes=0-103").body(), &local[..104]);
    for (range, expected) in [
        ("bytes=58-62", &local[58..63]),
        ("bytes=101-106", &local[101..107]),
        ("bytes=-7", &local[local.len() - 7..]),
        ("bytes=0-", &local[..]),
    ] {
        let response = request(range);
        assert_eq!(response.status(), 206);
        assert_eq!(response.body(), expected);
    }
    let last = local.len() - 1;
    assert_eq!(
        request("bytes=-7").headers()["content-range"],
        format!("bytes {}-{last}/{}", last - 6, local.len())
    );
    assert!(!c.clip(&clip.id).cuts[0].approved);
    assert!(resolve(&c.state, &clip.id, &cut.id, false).is_err());
    assert_eq!(fs::read(files.media(false)).unwrap(), original);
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
    legacy["spec"]["version"] = 1.into();
    legacy["approval"] = yaml::Value::Null;
    fs::write(&files.record, document(&legacy, body).unwrap()).unwrap();
    assert!(c.clip(&clip.id).cuts.is_empty());
    convert_fixture(&c);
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
        if (95..=99).contains(&stop) {
            assert_eq!(last, stop, "skipped preparation stage");
        }
        result
    };
    // Snapshot, both encoders, indexing, poster, source check and publication.
    for stop in [0, 10, 30, 95, 96, 97, 98, 99] {
        assert_eq!(copy(stop).unwrap_err(), "cancelled");
        assert!(c.clip(&clip.id).cuts.is_empty());
    }
    let result = copy(100).unwrap();
    let cut = &c.clip(&clip.id).cuts[0];
    assert_eq!(result["id"], cut.id);
    assert_eq!(result["approved"], true);
    assert!(cut.approved);
    let picture = c.preview_bytes(&clip.id, cut, "video");
    let sound = c.preview_bytes(&clip.id, cut, "audio");
    let (poster, _) = poster(&c.state, &clip.id, &cut.id).unwrap();
    assert!(media::decode(&poster).unwrap().to_rgb8().get_pixel(32, 32)[2] > 220);
    for (video, local) in [(true, picture), (false, sound)] {
        let stream = resolve(&c.state, &clip.id, &cut.id, video).unwrap();
        assert_eq!(stream.duration_ms, 1500);
        let (last, end) = stream.sample_bounds_ms;
        assert!(last < end);
        if video {
            assert_eq!((last, end), (1467, 1500));
        } else {
            assert!((1500..=1550).contains(&end));
        }
        assert_eq!(stream.times.len(), 2, "video={video} {:?}", stream.times);
        let mut bytes = vec![];
        let mut sizes = vec![];
        for index in 0..=stream.times.len() {
            let part = stream.segment(&c.state, index).unwrap();
            sizes.push(part.len());
            bytes.extend(part);
        }
        let init = sizes[0];
        let index_end = init + 32 + 12 * stream.times.len();
        let scale = if video { 90_000 } else { 48_000 };
        assert_sidx(&local[init..index_end], scale, &sizes[1..]);
        assert_eq!(local[..init], bytes[..init]);
        assert_eq!(local[index_end..], bytes[init..]);
        let file = Files::new(&c.root, &clip.id, &cut.id, false)
            .unwrap()
            .media(video);
        assert_eq!(bytes, fs::read(&file).unwrap());
        // Only offline conversion can recover timing from an old sidecar.
        let files = Files::new(&c.root, &clip.id, &cut.id, false).unwrap();
        let mut legacy: Vec<Value> =
            serde_json::from_slice(&fs::read(files.index(video)).unwrap()).unwrap();
        for part in &mut legacy {
            let part = part.as_object_mut().unwrap();
            part.remove("ticks");
            part.remove("timing");
            part.remove("scale");
        }
        let body = serde_json::to_vec(&legacy).unwrap();
        let path = c.dir.path().join("legacy.json");
        fs::write(&path, &body).unwrap();
        assert!(fragments::Index::load(&path, &digest(&body), bytes.len() as u64).is_err());
        let fixed = upgrade::rebuild(&body, &file, video, &digest(&bytes)).unwrap();
        let index = fragments::Index::parse(&fixed, bytes.len() as u64).unwrap();
        assert_eq!(index.timing().unwrap().bounds_ms(), (last, end));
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
