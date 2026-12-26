use super::*;
use crate::storage::AppState;
use uuid::Uuid;

fn scene(version: u32) -> String {
    format!(
        "---\nid: {}\nversion: {version}\nname: Storm\norder: 1\ncanvas: [16,9]\nitems: []\nextra: untouched\n---\n# Keep this note\n",
        Uuid::new_v4()
    )
}

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("My campaign");
    campaign::create(&source, "Test", None).unwrap();
    fs::create_dir_all(source.join("scenes/.trash")).unwrap();
    fs::write(source.join("scenes/Storm.md"), scene(12)).unwrap();
    fs::write(source.join("scenes/.trash/Old.md"), scene(1)).unwrap();
    fs::write(
        source.join("scenes/Current.md"),
        scene(format::SCENE_VERSION),
    )
    .unwrap();
    fs::create_dir_all(source.join("assets/screen")).unwrap();
    fs::write(source.join("assets/screen/tide.mp4"), b"video bytes").unwrap();
    (folder, source)
}

#[test]
fn preflight_and_verified_copy_keep_the_original_and_current_content_intact() {
    let (folder, source) = fixture();
    fs::remove_dir(source.join("elements")).unwrap();
    let state = AppState::default();
    let before = inventory(&source.canonicalize().unwrap()).unwrap();
    assert!(matches!(
        state.open_campaign(source.display().to_string()),
        Err(StorageError::NeedsUpgrade)
    ));
    assert!(!source.join("elements").exists());
    assert!(state.current_campaign().is_none());
    let plan = inspect(&source).unwrap();
    assert_eq!(plan.changes, 2);
    let expected = plan.after.clone();
    let (copy, _) = plan.publish(folder.path()).unwrap();
    assert_eq!(inventory(&source.canonicalize().unwrap()).unwrap(), before);
    assert_eq!(inventory(&copy).unwrap(), expected);
    assert_eq!(
        before[Path::new("scenes/Current.md")],
        expected[Path::new("scenes/Current.md")]
    );
    assert!(
        fs::read_to_string(copy.join("scenes/Storm.md"))
            .unwrap()
            .ends_with("# Keep this note\n")
    );
    let output = copy.parent().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(output).unwrap().permissions().mode() & 0o077,
            0
        );
    }
    assert!(output.join("inventory.json").is_file());
    let report: serde_json::Value =
        serde_json::from_slice(&fs::read(output.join("inventory.json")).unwrap()).unwrap();
    for key in ["before", "after", "times"] {
        assert!(report[key].get("assets/screen/tide.mp4").is_some());
    }
    let mut archive =
        zip::ZipArchive::new(File::open(output.join("original.zip")).unwrap()).unwrap();
    let restored = tempfile::tempdir().unwrap();
    archive.extract(restored.path()).unwrap();
    assert_eq!(
        inventory(&restored.path().canonicalize().unwrap()).unwrap(),
        before
    );
    for _ in 0..2 {
        let opened = state.open_campaign(copy.display().to_string()).unwrap();
        assert_eq!(opened.id, campaign::read_meta(&source).unwrap().id);
    }
    assert_eq!(
        fs::read(copy.join("assets/screen/tide.mp4")).unwrap(),
        b"video bytes"
    );
    assert!(inspect(&copy).is_err());
}

#[test]
fn encounter_only_upgrade_preserves_the_source_and_opens_with_explicit_visibility() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("Watch");
    let state = AppState::default();
    state
        .create_campaign(source.display().to_string(), "Watch".into(), None)
        .unwrap();
    let encounter = state.create_element("encounter", "Guard", Some(serde_json::from_value(serde_json::json!({
        "turn":1, "status":"running", "combatants":[
            {"name":"Secret", "screenName":"Masked rider", "notes":"private"},
            {"id":"hidden", "name":"Count", "screenName":"Unused", "showOnScreen":false},
            {"id":"new", "name":"Private"}
        ]
    })).unwrap())).unwrap();
    let path = source.join(&encounter.meta.path);
    let before = fs::read(&path).unwrap();
    assert!(matches!(
        check_open(&source),
        Err(StorageError::NeedsUpgrade)
    ));
    let plan = inspect(&source).unwrap();
    assert_eq!(plan.encounters.len(), 1);
    assert_eq!(plan.changes, 0);
    let (copy, _) = plan.publish(dir.path()).unwrap();
    assert_eq!(fs::read(path).unwrap(), before);
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    let converted = fresh.read_element(&encounter.meta.id).unwrap();
    let rows = &converted.meta.extra["combatants"];
    assert_eq!(rows[0]["showOnScreen"], true);
    assert_eq!(rows[0]["screenName"], "Masked rider");
    assert_eq!(rows[0]["notes"], "private");
    assert!(rows[0]["id"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(rows[1], encounter.meta.extra["combatants"][1]);
    assert_eq!(rows[2], encounter.meta.extra["combatants"][2]);
    assert_eq!(converted.meta.extra["turn"], 1);
    assert!(check_open(&copy).is_ok());
}

#[test]
fn approved_media_plays_before_the_new_host_opens_the_media_library() {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("Sound");
    let state = AppState::default();
    state
        .create_campaign(source.display().to_string(), "Test".into(), None)
        .unwrap();
    let (id, cut, _) = scenes::clips::test_playback_clip(&state);
    let original = scenes::clips::resolve(&state, &id, &cut, false).unwrap();
    let expected = original.segment(&state, 1).unwrap();
    fs::create_dir_all(source.join("scenes")).unwrap();
    fs::write(source.join("scenes/Legacy.md"), scene(12)).unwrap();
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    let restored = scenes::clips::resolve(&fresh, &id, &cut, false).unwrap();
    assert_eq!(restored.segment(&fresh, 1).unwrap(), expected);
}

#[test]
fn media_only_upgrade_preserves_the_source_and_serves_verified_fragments_immediately() {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("Sound");
    let state = AppState::default();
    state
        .create_campaign(source.display().to_string(), "Test".into(), None)
        .unwrap();
    let (id, cut, _) = scenes::clips::test_playback_clip(&state);
    let original = scenes::clips::resolve(&state, &id, &cut, false).unwrap();
    let expected = original.segment(&state, 1).unwrap();
    scenes::clips::make_legacy_clip(&state, &id, &cut);
    let before = inventory(&source.canonicalize().unwrap()).unwrap();
    assert!(matches!(
        check_open(&source),
        Err(StorageError::NeedsUpgrade)
    ));
    let plan = inspect(&source).unwrap();
    assert_eq!(plan.changes, 0);
    assert!(
        plan.media
            .contains_key(&PathBuf::from(format!("screen-media/cuts/{id}/{cut}.md")))
    );
    let (copy, warnings) = plan.publish(folder.path()).unwrap();
    assert_eq!(warnings, 0);
    assert_eq!(inventory(&source.canonicalize().unwrap()).unwrap(), before);
    let mut archive =
        zip::ZipArchive::new(File::open(copy.parent().unwrap().join("original.zip")).unwrap())
            .unwrap();
    let recovered = tempfile::tempdir().unwrap();
    archive.extract(recovered.path()).unwrap();
    assert_eq!(
        inventory(&recovered.path().canonicalize().unwrap()).unwrap(),
        before
    );
    let fresh = AppState::default();
    fresh.open_campaign(copy.display().to_string()).unwrap();
    let stream = scenes::clips::resolve(&fresh, &id, &cut, false).unwrap();
    assert_eq!(stream.segment(&fresh, 1).unwrap(), expected);
    assert!(!media::needs_upgrade(&copy).unwrap());
    assert!(media::inspect(&copy).unwrap().is_empty());
}

#[test]
fn duplicate_current_documents_block_open_before_folder_maintenance() {
    let folder = tempfile::tempdir().unwrap();
    let source = folder.path().join("Conflicted");
    campaign::create(&source, "Test", None).unwrap();
    fs::remove_dir(source.join("elements")).unwrap();
    fs::create_dir_all(source.join("scenes/.trash")).unwrap();
    let current = scene(format::SCENE_VERSION);
    fs::write(source.join("scenes/Storm.md"), &current).unwrap();
    fs::write(source.join("scenes/.trash/Copy.md"), &current).unwrap();
    let state = AppState::default();
    let result = state.open_campaign(source.display().to_string());
    assert!(
        matches!(result, Err(StorageError::InvalidInput(message)) if message.contains("Duplicate"))
    );
    assert!(!source.join("elements").exists());
}

#[test]
fn changed_source_unsafe_destination_and_interrupted_staging_fail_closed() {
    let (folder, source) = fixture();
    assert!(
        inspect(&source)
            .unwrap()
            .publish(&source.join("assets"))
            .is_err()
    );
    let plan = inspect(&source).unwrap();
    fs::write(source.join("assets/screen/tide.mp4"), b"other bytes").unwrap();
    assert!(plan.publish(folder.path()).is_err());
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    let stage = folder.path().join(STAGING);
    campaign::create(&stage, "Unfinished", None).unwrap();
    assert!(check_open(&stage).is_err());
    assert!(inspect(&stage).is_err());
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    assert!(check_open(&copy).is_ok());
}

#[test]
fn private_preflight_reports_duplicate_ids_and_unsupported_files() {
    let (_folder, source) = fixture();
    let path = source.join("scenes/.trash/Old.md");
    fs::copy(source.join("scenes/Storm.md"), &path).unwrap();
    assert!(inspect(&source).err().unwrap().contains("Duplicate"));
    fs::write(&path, scene(99)).unwrap();
    let message = inspect(&source).err().unwrap();
    assert!(
        message.contains("Old.md") && message.contains("99"),
        "{message}"
    );
    fs::write(source.join("scenes/Broken.md"), "oops").unwrap();
    fs::write(
        source.join("scenes/Other.md"),
        scene(format::SCENE_VERSION + 1),
    )
    .unwrap();
    let blocked = inspect(&source).err().unwrap();
    for name in ["Old.md", "Broken.md", "Other.md"] {
        assert!(blocked.contains(name), "{blocked}");
    }
}

#[test]
fn partial_imports_are_preserved_outside_the_copy() {
    let (folder, source) = fixture();
    fs::write(
        source.join("assets/screen/.scene-import-123.tmp"),
        b"partial",
    )
    .unwrap();
    let name = "assets/screen/.scene-import-123.tmp";
    let pack = format!("scenes/effects/packs/.effect-import-{}", Uuid::new_v4());
    fs::create_dir_all(source.join(&pack)).unwrap();
    fs::write(source.join(&pack).join("partial.md"), "stopped").unwrap();
    let plan = inspect(&source).unwrap();
    assert_eq!(plan.imports.len(), 2);
    let (copy, warnings) = plan.publish(folder.path()).unwrap();
    assert_eq!(warnings, 2);
    let private = copy.parent().unwrap().join("interrupted-imports");
    assert_eq!(fs::read(private.join(name)).unwrap(), b"partial");
    assert_eq!(
        fs::read(private.join(&pack).join("partial.md")).unwrap(),
        b"stopped"
    );
    assert!(source.join(name).exists() && source.join(&pack).exists());
    assert!(!copy.join(name).exists() && !copy.join(&pack).exists());
    assert!(check_open(&copy).is_ok());
}

#[test]
fn every_failed_write_stage_leaves_only_the_original_and_can_retry() {
    let (folder, source) = fixture();
    let before = inventory(&source.canonicalize().unwrap()).unwrap();
    for stage in [
        "archive",
        "restored",
        "validated",
        "inventory",
        "backup",
        "publish",
    ] {
        let err = inspect(&source)
            .unwrap()
            .publish_with(folder.path(), |step| {
                if step == stage {
                    Err(format!("Interrupted {step}"))
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
        assert_eq!(err, format!("Interrupted {stage}"));
        assert_eq!(inventory(&source.canonicalize().unwrap()).unwrap(), before);
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }
    let partial = folder.path().join("Campaign Forge recovery-interrupted");
    fs::create_dir_all(partial.join(STAGING)).unwrap();
    assert_eq!(
        interrupted_at(folder.path()).unwrap(),
        Some(partial.clone())
    );
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    assert!(partial.join(STAGING).exists());
    assert!(check_open(&copy).is_ok());
}

#[test]
fn rollback_keeps_latest_notes_and_visibility_and_withholds_conflicts_and_grants() {
    let (folder, source) = fixture();
    let mut meta: serde_json::Value =
        serde_json::from_slice(&fs::read(source.join("campaign.json")).unwrap()).unwrap();
    meta["players"] =
        serde_json::json!([{"id":"guest","gm":true,"devices":[{"label":"old laptop"}]}]);
    fs::write(source.join("campaign.json"), meta.to_string()).unwrap();
    let (copy, _) = inspect(&source).unwrap().publish(folder.path()).unwrap();
    let output = copy.parent().unwrap();
    assert!(is_recovery(output));
    meta["players"][0]["gm"] = false.into();
    fs::write(copy.join("campaign.json"), meta.to_string()).unwrap();
    fs::write(copy.join("scenes/Storm.md"), "later edits").unwrap();
    fs::write(copy.join("elements/new-note.md"), "New session notes").unwrap();
    fs::write(copy.join("elements/map.md"), "shared: false").unwrap();
    for (path, text) in [
        ("captures/2026-12-24.md", "- [ ] A line from play"),
        ("stash/party.md", "Forty gold pieces"),
    ] {
        fs::create_dir_all(copy.join(path).parent().unwrap()).unwrap();
        fs::write(copy.join(path), text).unwrap();
    }
    fs::remove_file(copy.join("scenes/Current.md")).unwrap();
    fs::create_dir_all(copy.join("screen-media")).unwrap();
    fs::write(copy.join("screen-media/revoked.md"), "approved: false").unwrap();
    let snapshot = inventory(&copy).unwrap();
    let review = prepare_rollback(output).unwrap();
    let files = review.join("files");
    assert!(!campaign::exists(&files));
    assert_eq!(
        fs::read(files.join("elements/new-note.md")).unwrap(),
        b"New session notes"
    );
    assert_eq!(
        fs::read(files.join("elements/map.md")).unwrap(),
        b"shared: false"
    );
    for path in ["captures/2026-12-24.md", "stash/party.md"] {
        assert_eq!(
            fs::read(files.join(path)).unwrap(),
            fs::read(copy.join(path)).unwrap()
        );
    }
    assert!(!files.join("scenes/Current.md").exists());
    assert!(!files.join("scenes/Storm.md").exists());
    assert!(!files.join("screen-media/revoked.md").exists());
    assert_eq!(
        fs::read(files.join("scenes/.trash/Old.md")).unwrap(),
        fs::read(source.join("scenes/.trash/Old.md")).unwrap()
    );
    let review_meta: serde_json::Value =
        serde_json::from_slice(&fs::read(review.join("campaign.review.json")).unwrap()).unwrap();
    assert!(review_meta["players"][0]["devices"].is_null());
    assert!(review_meta["players"][0]["gm"].is_null());
    let changes = fs::read_to_string(review.join("changes.json")).unwrap();
    for name in ["Storm.md", "Current.md", "new-note.md", "revoked.md"] {
        assert!(changes.contains(name), "{changes}");
    }
    assert_eq!(snapshot, inventory(&copy).unwrap());
    assert_eq!(
        fs::metadata(source.join("assets/screen/tide.mp4"))
            .unwrap()
            .modified()
            .unwrap(),
        fs::metadata(files.join("assets/screen/tide.mp4"))
            .unwrap()
            .modified()
            .unwrap()
    );
    fs::write(output.join("original.zip"), b"broken").unwrap();
    assert!(prepare_rollback(output).is_err());
}

#[test]
fn rollback_does_not_resurrect_an_approved_cut_after_revocation() {
    let folder = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let music = folder.path().join("Music");
    state
        .create_campaign(music.display().to_string(), "Music".into(), None)
        .unwrap();
    let (id, cut, revision) = scenes::clips::test_playback_clip(&state);
    fs::create_dir_all(music.join("scenes")).unwrap();
    fs::write(music.join("scenes/Legacy.md"), scene(12)).unwrap();
    let (copy, _) = inspect(&music).unwrap().publish(folder.path()).unwrap();
    let root = copy.parent().unwrap();
    let review = prepare_rollback(root).unwrap();
    let files = review.join("files");
    // Simulate deliberate approval of this disposable review with the current
    // test reader. Remove the legacy scene before opening it.
    fs::remove_file(files.join("scenes/Legacy.md")).unwrap();
    fs::copy(
        review.join("campaign.review.json"),
        files.join("campaign.json"),
    )
    .unwrap();
    let fresh = AppState::default();
    fresh.open_campaign(files.display().to_string()).unwrap();
    let stream = scenes::clips::resolve(&fresh, &id, &cut, false).unwrap();
    assert!(stream.segment(&fresh, 1).is_ok());
    let record = format!("screen-media/cuts/{id}/{cut}.md");
    let live = AppState::default();
    let current = live.open_campaign(copy.display().to_string()).unwrap();
    scenes::clips::approve(&live, &current.id, &id, &cut, &revision, false).unwrap();
    let review = prepare_rollback(root).unwrap();
    assert!(!review.join("files").join(record).exists());
}
