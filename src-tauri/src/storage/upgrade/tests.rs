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
    fs::write(source.join("scenes/Current.md"), scene(13)).unwrap();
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
    let current = scene(13);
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
    fs::write(&path, scene(12)).unwrap();
    fs::write(
        source.join("assets/screen/.scene-import-123.tmp"),
        b"partial",
    )
    .unwrap();
    assert!(inspect(&source).err().unwrap().contains("import"));
}
