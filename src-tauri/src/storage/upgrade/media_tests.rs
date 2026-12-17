use super::*;
use crate::storage::{AppState, scenes::clips};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn set_time(path: &Path, time: SystemTime) {
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

fn campaign() -> (tempfile::TempDir, PathBuf, AppState) {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().join("Campaign");
    let state = AppState::default();
    state
        .create_campaign(root.display().to_string(), "Test".into(), None)
        .unwrap();
    (folder, root, state)
}

#[test]
fn mixed_copy_restores_approved_times_without_rewriting_current_records_or_enabling_private_cuts() {
    let (folder, source, state) = campaign();
    let (id, cut, original_revision) = clips::test_video_clip(&state, [9, 45, 100]);
    let (revoked, disabled, revision) = clips::test_video_clip(&state, [20, 40, 60]);
    clips::approve(
        &state,
        &state.current_campaign().unwrap().id,
        &revoked,
        &disabled,
        &revision,
        false,
    )
    .unwrap();
    let (old, sound, _) = clips::test_playback_clip(&state);
    clips::make_legacy_clip(&state, &old, &sound);
    let moved = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
    let original_paths = [
        format!("assets/screen/{id}.mp4"),
        format!("assets/screen/prepared/{id}/{cut}.poster.jpg"),
        format!("assets/screen/prepared/{id}/{cut}.audio.mp4"),
        format!("assets/screen/prepared/{id}/{cut}.video.mp4"),
        format!("screen-media/cuts/{id}/{cut}.audio.json"),
        format!("screen-media/cuts/{id}/{cut}.video.json"),
        format!("assets/screen/{revoked}.mp4"),
        format!("assets/screen/{old}.mp3"),
    ];
    for path in &original_paths {
        set_time(&source.join(path), moved);
    }
    assert!(clips::resolve(&state, &id, &cut, true).is_err());
    let before = inventory(&source.canonicalize().unwrap()).unwrap();
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    assert_eq!(inventory(&source.canonicalize().unwrap()).unwrap(), before);
    for path in original_paths {
        assert_eq!(
            fs::metadata(source.join(&path))
                .unwrap()
                .modified()
                .unwrap(),
            moved
        );
        assert_eq!(
            fs::read(source.join(&path)).unwrap(),
            fs::read(copy.join(path)).unwrap()
        );
    }
    for (clip, track) in [(&id, &cut), (&revoked, &disabled)] {
        for path in [
            format!("screen-media/{clip}.md"),
            format!("screen-media/cuts/{clip}/{track}.md"),
        ] {
            assert_eq!(
                fs::read(source.join(&path)).unwrap(),
                fs::read(copy.join(path)).unwrap()
            );
        }
    }
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    for video in [true, false] {
        let stream = clips::resolve(&fresh, &id, &cut, video).unwrap();
        assert_eq!(stream.revision, original_revision);
        assert_eq!(stream.sample_bounds_ms, (300, 400));
        assert!(stream.segment(&fresh, 1).unwrap().ends_with(b"segment"));
        assert!(clips::resolve(&fresh, &revoked, &disabled, video).is_err());
    }
    assert!(clips::poster(&fresh, &id, &cut).is_ok());
    assert!(clips::poster(&fresh, &revoked, &disabled).is_err());
    assert!(
        clips::resolve(&fresh, &old, &sound, false)
            .unwrap()
            .segment(&fresh, 1)
            .is_ok()
    );
}

#[test]
fn approval_is_never_recovered_from_lengths_and_times_alone() {
    let (folder, source, state) = campaign();
    let (id, cut, _) = clips::test_video_clip(&state, [20, 40, 60]);
    let (old, sound, _) = clips::test_playback_clip(&state);
    clips::make_legacy_clip(&state, &old, &sound);
    for path in [
        format!("assets/screen/{id}.mp4"),
        format!("assets/screen/prepared/{id}/{cut}.video.mp4"),
        format!("assets/screen/prepared/{id}/{cut}.poster.jpg"),
        format!("screen-media/cuts/{id}/{cut}.audio.json"),
    ] {
        let original = source.join(&path);
        let time = fs::metadata(&original).unwrap().modified().unwrap();
        let bytes = fs::read(&original).unwrap();
        let mut changed = bytes.clone();
        *changed.last_mut().unwrap() ^= 1;
        fs::write(&original, &changed).unwrap();
        set_time(&original, time);
        let error = inspect(&source)
            .and_then(|plan| plan.publish(folder.path()))
            .unwrap_err();
        assert!(
            error.contains(original.file_name().unwrap().to_str().unwrap()),
            "{error}"
        );
        assert_eq!(fs::read(&original).unwrap(), changed);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        fs::write(&original, &bytes).unwrap();
        set_time(&original, time);
    }
}

#[test]
fn legacy_and_current_cuts_of_one_restored_source_play_on_a_fresh_host() {
    let (folder, source, state) = campaign();
    let (id, first, revision) = clips::test_playback_clip(&state);
    // A second preparation reuses the original recording. The fixture
    // returns the first sorted cut, which may be either of the two.
    assert_eq!(clips::test_playback_clip(&state).0, id);
    let second = scenes::files(&source, &format!("screen-media/cuts/{id}"))
        .unwrap()
        .into_iter()
        .map(|path| path.file_stem().unwrap().to_str().unwrap().to_owned())
        .find(|id| id != &first)
        .unwrap();
    clips::make_legacy_clip(&state, &id, &second);
    set_time(
        &source.join(format!("assets/screen/{id}.mp3")),
        UNIX_EPOCH + Duration::from_secs(1_600_000_000),
    );
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    let current = clips::resolve(&fresh, &id, &first, false).unwrap();
    let converted = clips::resolve(&fresh, &id, &second, false).unwrap();
    assert_eq!(current.revision, revision);
    assert_eq!(
        current.segment(&fresh, 1).unwrap(),
        converted.segment(&fresh, 1).unwrap()
    );
}

#[test]
fn missing_current_output_remains_unavailable_in_a_mixed_campaign() {
    let (folder, source, state) = campaign();
    let (id, cut, _) = clips::test_video_clip(&state, [8, 16, 32]);
    let missing = format!("assets/screen/prepared/{id}/{cut}.video.mp4");
    fs::remove_file(source.join(&missing)).unwrap();
    let (old, sound, _) = clips::test_playback_clip(&state);
    clips::make_legacy_clip(&state, &old, &sound);
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    assert!(!copy.join(missing).exists());
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    assert!(clips::resolve(&fresh, &id, &cut, false).is_err());
    assert!(clips::poster(&fresh, &id, &cut).is_err());
    assert!(clips::resolve(&fresh, &old, &sound, false).is_ok());
}

#[test]
fn ordinary_open_leaves_legacy_fields_to_the_offline_inspector() {
    let (_folder, source, state) = campaign();
    let (id, cut, _) = clips::test_playback_clip(&state);
    let path = source.join(format!("screen-media/cuts/{id}/{cut}.md"));
    fs::write(&path, "---\nspec:\n  version: 1\n---\n").unwrap();
    assert!(media::needs_upgrade(&source).unwrap());
    assert!(media::inspect(&source).unwrap_err().contains(&cut));
}

#[test]
fn inspection_reports_malformed_and_future_media_together() {
    let (_folder, source, state) = campaign();
    let (id, cut, _) = clips::test_video_clip(&state, [5, 10, 15]);
    let cuts = source.join(format!("screen-media/cuts/{id}"));
    let future = cuts.join(format!("{cut}.md"));
    let text = fs::read_to_string(&future).unwrap();
    fs::write(&future, text.replace("version: 3", "version: 42")).unwrap();
    fs::write(cuts.join("truncated.md"), b"---\n").unwrap();
    fs::write(source.join("screen-media/broken.md"), [0xff]).unwrap();
    let before = inventory(&source.canonicalize().unwrap()).unwrap();
    let message = inspect(&source).err().unwrap();
    for detail in [cut.as_str(), "version 42", "broken.md", "truncated.md"] {
        assert!(message.contains(detail), "{message}");
    }
    assert_eq!(inventory(&source.canonicalize().unwrap()).unwrap(), before);
}
