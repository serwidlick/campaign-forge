use super::*;
use base64::prelude::*;
use std::io::Cursor;
use tempfile::TempDir;

fn setup() -> (TempDir, AppState, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::default();
    let root = dir.path().join("campaign");
    state
        .create_campaign(root.to_str().unwrap().into(), "The coast".into(), None)
        .unwrap();
    (dir, state, root)
}

fn draft() -> Value {
    json!({
        "id": "", "version": 1, "name": "The Lantern Inn", "canvas": [16,9], "order": 1.5,
        "notes": "\r\n\n# Secret\n\n---\n\nA **clue** with no final newline",
        "items": [
            { "id": Uuid::new_v4().to_string(), "kind":"map", "sourceId": Uuid::new_v4().to_string(),
               "rect":[0,0,0.7,1], "fit":"contain", "view":{"center":[0.5,0.5], "zoom":1} },
            { "id": Uuid::new_v4().to_string(), "kind":"text", "text":"Welcome!",
              "rect":[0.7,0,0.3,1], "fit":"contain", "hidden": true },
        ]
    })
}

fn save_scene(state: &AppState, scene: &Value) -> Result<Value, String> {
    command(state, json!({"action":"save", "scene":scene}))
}

fn picture(color: u8) -> Vec<u8> {
    let mut out = Cursor::new(vec![]);
    image::RgbImage::from_pixel(2, 3, image::Rgb([color, 22, 33]))
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn import(state: &AppState, bytes: &[u8]) -> Value {
    command(
        state,
        json!({"action":"import", "name":"Clue", "data":BASE64_STANDARD.encode(bytes)}),
    )
    .unwrap()
}

fn approve(state: &AppState, media: &Value, approved: bool) -> Result<Value, String> {
    command(
        state,
        json!({"action":"approve", "id":media["id"], "revision":media["revision"], "approved":approved}),
    )
}

#[test]
fn layer_backgrounds_default_to_solid_and_round_trip_independently() {
    let (_dir, state, _) = setup();
    let mut scene = draft();
    scene["items"][1]["transparent"] = true.into();
    let mut saved = save_scene(&state, &scene).unwrap();
    let id = saved["id"].as_str().unwrap().to_owned();
    let loaded = read_scene(&state, &id).unwrap();
    assert!(!loaded.items[0].transparent);
    assert!(loaded.items[1].transparent);

    saved["items"][1]["transparent"] = false.into();
    save_scene(&state, &saved).unwrap();
    assert!(!read_scene(&state, &id).unwrap().items[1].transparent);
}

#[test]
fn renames_reorders_and_conflicts_preserve_unknown_fields_and_notes() {
    let (_dir, state, root) = setup();
    let first = save_scene(&state, &draft()).unwrap();
    let id = first["id"].as_str().unwrap();
    let file = files(&root, SCENES).unwrap().pop().unwrap();
    let mut doc = layout(file.clone(), None).unwrap().unwrap();
    doc.header["future"] = "custom".into();
    doc.header["items"][0]["label"] = "new key".into();
    doc.header["items"][0]["view"]["layer"] = "secret".into();
    fs::write(&file, document(&doc.header, &doc.scene.notes).unwrap()).unwrap();
    let changes = state
        .apply_disk_changes(std::slice::from_ref(&file))
        .unwrap();
    assert!(changes.scenes_changed && !changes.list_changed && changes.element_ids.is_empty());
    assert!(
        save_scene(&state, &first)
            .unwrap_err()
            .starts_with("conflict:")
    );
    assert!(
        command(
            &state,
            json!({"action":"delete", "id":id, "revision":first["revision"]})
        )
        .is_err()
    );
    let mut edited = serde_json::to_value(read_scene(&state, id).unwrap()).unwrap();
    edited["name"] = "The Cellar".into();
    edited["items"].as_array_mut().unwrap().reverse();
    let second = save_scene(&state, &edited).unwrap();
    assert_eq!(first["id"], second["id"]);
    let stored = layout(file, None).unwrap().unwrap();
    assert_eq!(stored.scene.notes, draft()["notes"]);
    assert_eq!(stored.header["future"], "custom");
    assert_eq!(stored.header["items"][1]["label"], "new key");
    assert_eq!(stored.header["items"][1]["view"]["layer"], "secret");
    assert!(stored.header.get("revision").is_none() && stored.header.get("notes").is_none());
    assert!(state.table_entries().unwrap().is_empty());
    command(
        &state,
        json!({"action":"delete", "id":id, "revision":second["revision"]}),
    )
    .unwrap();
    assert!(save_scene(&state, &second).is_err());
    assert!(read_scene(&state, id).is_err());
}

#[test]
fn refuses_invalid_layouts_and_duplicate_ids() {
    let (_dir, state, root) = setup();
    for (field, value) in [
        ("version", json!(2)),
        ("canvas", json!([0, 1])),
        ("id", json!("../bad")),
    ] {
        let mut invalid = draft();
        invalid[field] = value;
        assert!(save_scene(&state, &invalid).is_err());
    }
    let mut invalid = draft();
    invalid["items"][1]["id"] = invalid["items"][0]["id"].clone();
    assert!(save_scene(&state, &invalid).is_err());
    for rect in [
        json!([0, 0, 0, 1]),
        json!([0.5, 0, 0.51, 1]),
        json!([-0.1, 0, 1, 1]),
    ] {
        let mut invalid = draft();
        invalid["items"][0]["rect"] = rect;
        assert!(save_scene(&state, &invalid).is_err());
    }
    let mut scene = draft();
    scene["id"] = Uuid::new_v4().to_string().into();
    let saved = save_scene(&state, &scene).unwrap();
    assert!(save_scene(&state, &scene).is_err());
    let file = files(&root, SCENES).unwrap().pop().unwrap();
    fs::copy(&file, file.with_file_name("copy.md")).unwrap();
    assert!(save_scene(&state, &saved).is_err());
    assert!(read_scene(&state, saved["id"].as_str().unwrap()).is_err());
}

#[test]
fn unsupported_or_broken_siblings_do_not_replace_or_retire_a_valid_scene() {
    let (_dir, state, root) = setup();
    let current = save_scene(&state, &draft()).unwrap();
    let id = current["id"].as_str().unwrap();
    let next_id = Uuid::new_v4().to_string();
    let newer = root.join("scenes/future.md");
    let future = format!("---\nversion: 2\nid: {next_id}\n---\nPrivate text");
    fs::write(&newer, &future).unwrap();
    fs::write(root.join("scenes/unreadable.md"), "unfinished").unwrap();
    fs::write(root.join("scenes/binary.md"), [0xff, 0xfe]).unwrap();
    fs::write(root.join("scenes/huge.md"), vec![b'a'; MAX_DOCUMENT + 1]).unwrap();
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["warnings"].as_array().unwrap().len(), 4);
    assert_eq!(list["scenes"][0], current);
    assert!(read_scene(&state, id).is_ok());
    let mut conflict = draft();
    conflict["id"] = next_id.into();
    assert!(save_scene(&state, &conflict).is_err());
    assert_eq!(fs::read_to_string(newer).unwrap(), future);
    assert!(
        command(
            &state,
            json!({"action":"save", "campaignId":"other", "scene":draft()})
        )
        .is_err()
    );
    assert!(save_scene(&state, &current).is_ok());
}

#[test]
fn damaged_notes_still_reserve_the_scene_id() {
    let (_dir, state, root) = setup();
    let saved = save_scene(&state, &draft()).unwrap();
    let id = saved["id"].as_str().unwrap();
    let copy = root.join("scenes/duplicate.md");
    for body in [vec![0xff], vec![b'a'; MAX_DOCUMENT + 1]] {
        let mut data = format!("---\nid: {id}\n---\n").into_bytes();
        data.extend(body);
        fs::write(&copy, &data).unwrap();
        assert!(read_scene(&state, id).is_err());
        assert!(save_scene(&state, &saved).is_err());
        assert_eq!(fs::read(&copy).unwrap(), data);
    }
}

#[test]
fn deleting_pictures_rechecks_confirmed_scene_revisions() {
    let (_dir, state, root) = setup();
    let image = picture(2);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let id = media["id"].as_str().unwrap();
    let remove = |references: Value| {
        command(
            &state,
            json!({
                "action":"remove", "id":id, "revision":media["revision"], "references":references
            }),
        )
    };
    let mut scene = draft();
    scene["items"][1]["kind"] = "image".into();
    scene["items"][1]["sourceId"] = id.into();
    let mut saved = save_scene(&state, &scene).unwrap();
    assert!(remove(json!([])).unwrap_err().contains("Review"));
    let old = json!([[saved["id"], saved["revision"]]]);
    saved["name"] = "Second GM's edit".into();
    let updated = save_scene(&state, &saved).unwrap();
    assert!(remove(old).unwrap_err().contains("Review"));
    let confirmed = json!([[updated["id"], updated["revision"]]]);
    let unreadable = root.join("scenes/incomplete.md");
    fs::write(&unreadable, [0xff]).unwrap();
    assert!(
        remove(confirmed.clone())
            .unwrap_err()
            .contains("incomplete.md")
    );
    assert_eq!(read_media(&state, id).unwrap(), image);
    fs::remove_file(unreadable).unwrap();
    save_scene(&state, &draft()).unwrap(); // An unrelated save should not invalidate confirmation.
    remove(confirmed).unwrap();
    assert!(read_media(&state, id).is_err());
}

#[test]
fn cloud_files_allowlist_excludes_junctions_symlinks_and_unknown_tags() {
    for variant in 0..16 {
        assert!(cloud_tag(0x9000_001a | (variant << 12)));
    }
    for tag in [0xa000_0003, 0xa000_000c, 0xb000_001a, 0x9000_001b, 0] {
        assert!(!cloud_tag(tag));
    }
}

#[cfg(windows)]
#[test]
fn ordinary_files_have_no_cloud_tag() {
    let (_dir, _state, root) = setup();
    assert!(!cloud_placeholder(&root).unwrap());
    assert!(!cloud_placeholder(&root.join("campaign.json")).unwrap());
}

#[test]
fn nested_private_files_only_block_matching_bytes() {
    let (_dir, state, root) = setup();
    let image = picture(3);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let id = media["id"].as_str().unwrap();
    let archive = root.join(ORIGINALS).join("archive/2026");
    fs::create_dir_all(&archive).unwrap();
    let copy = archive.join(format!("{id}.png"));
    fs::write(&copy, picture(4)).unwrap();
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    assert!(!matches_screen_media(&state, b"public PDF", None).unwrap());
    assert!(matches_screen_media(&state, &picture(4), None).unwrap());
    fs::write(copy, &image).unwrap();
    assert!(matches_screen_media(&state, &image, Some(id)).unwrap());
}

#[test]
fn approval_binds_the_inspected_original_and_fails_closed_for_aliases() {
    let (_dir, state, root) = setup();
    let image = picture(0);
    let imported = import(&state, &image);
    let id = imported["id"].as_str().unwrap();
    let rel = format!("assets/screen/{id}.png");
    assert!(read_media(&state, id).is_err());
    assert!(read_source(&state, &rel).is_err());
    assert!(read_source(&state, "assets/../campaign.json").is_err());
    assert!(read_source(&state, "assets/SCREEN/foo.png").is_err());
    assert!(read_player_asset(&state, &rel).is_err());
    assert!(read_player_asset(&state, "assets/../campaign.json").is_err());
    assert!(read_media(&state, "../campaign").is_err());
    let alias = "assets/alias.png";
    // Windows sandboxes may disallow creating hard links even inside a
    // temp directory. Independent copies must be blocked by the same check.
    #[cfg(not(unix))]
    fs::copy(root.join(&rel), root.join(alias)).unwrap();
    #[cfg(unix)]
    fs::hard_link(root.join(&rel), root.join(alias)).unwrap();
    assert_eq!(read_player_asset(&state, alias).unwrap(), image);
    assert_eq!(
        asset_digest(&state, alias, &[image.len()]).unwrap(),
        Some(Sha256::digest(&image).into())
    );
    assert_eq!(
        asset_digest(&state, alias, &[image.len() + 1]).unwrap(),
        None
    );
    assert!(matches_screen_media(&state, &read_source(&state, alias).unwrap(), None).unwrap());
    let inspect = command(&state, json!({"action":"inspect", "id":id})).unwrap();
    assert_eq!(inspect["revision"], imported["revision"]);
    assert_eq!(inspect["data"], BASE64_STANDARD.encode(&image));
    let accepted = approve(&state, &imported, true).unwrap();
    assert_eq!(read_media(&state, id).unwrap(), image);
    assert!(matches_screen_media(&state, &image, None).unwrap());
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    let other = import(&state, &image);
    assert!(matches_screen_media(&state, &image, Some(id)).unwrap());
    let other = approve(&state, &other, true).unwrap();
    assert!(!matches_screen_media(&state, &image, Some(id)).unwrap());
    command(
        &state,
        json!({"action":"remove","id":other["id"], "revision":other["revision"], "references":[]}),
    )
    .unwrap();
    assert!(read_media(&state, other["id"].as_str().unwrap()).is_err());

    fs::write(root.join(&rel), picture(1)).unwrap();
    assert!(read_media(&state, id).is_err());
    assert!(approve(&state, &accepted, true).is_err());
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["media"][0]["approved"], false);
    let renewed = approve(&state, &list["media"][0], true).unwrap();
    assert_eq!(read_media(&state, id).unwrap(), picture(1));
    approve(&state, &renewed, false).unwrap();
    assert!(read_media(&state, id).is_err());
}

#[test]
fn decoder_rejects_non_images_oversized_and_animated_files() {
    assert!(decode(b"https://example.com/file.png").is_err());
    assert!(decode(&vec![0; 16 * 1024 * 1024 + 1]).is_err());
    let mut large = Cursor::new(vec![]);
    image::RgbImage::new(8193, 1)
        .write_to(&mut large, image::ImageFormat::Png)
        .unwrap();
    assert!(decode(large.get_ref()).is_err());
    let mut animated = picture(0);
    // One-frame APNG animation control chunk, including its CRC.
    animated.splice(
        33..33,
        [
            0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 1, 0, 0, 0, 0, 180, 45, 233, 160,
        ],
    );
    assert!(decode(&animated).unwrap_err().contains("Animated"));
}

#[test]
fn orientation_is_applied_before_render_but_the_original_jpeg_stays_intact() {
    let (_dir, state, _) = setup();
    let mut out = Cursor::new(vec![]);
    image::RgbImage::new(2, 3)
        .write_to(&mut out, image::ImageFormat::Jpeg)
        .unwrap();
    let mut jpeg = out.into_inner();
    // APP1 with a little-endian TIFF containing Orientation=6 (quarter turn).
    let exif =
        b"\xff\xe1\0\x22Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    jpeg.splice(2..2, exif.iter().copied());
    let oriented = decode(&jpeg).unwrap();
    assert_eq!((oriented.width(), oriented.height()), (3, 2));
    let media = approve(&state, &import(&state, &jpeg), true).unwrap();
    let id = media["id"].as_str().unwrap();
    assert_eq!(read_media(&state, id).unwrap(), jpeg);
    let inspect = command(&state, json!({"action":"inspect","id":id})).unwrap();
    assert_eq!(inspect["mime"], "image/jpeg");
}

#[cfg(desktop)]
#[test]
fn restored_backup_reopens_private_scene_with_its_approved_original() {
    let (dir, state, _root) = setup();
    let image = picture(1);
    let media = approve(&state, &import(&state, &image), true).unwrap();
    let mut scene = draft();
    scene["items"][0]["kind"] = "image".into();
    scene["items"][0]["sourceId"] = media["id"].clone();
    let saved = save_scene(&state, &scene).unwrap();
    let backup = dir.path().join("backup.zip");
    state
        .backup_campaign(&state.current_campaign().unwrap(), &backup)
        .unwrap();
    let restored = dir.path().join("restored");
    zip::ZipArchive::new(File::open(backup).unwrap())
        .unwrap()
        .extract(&restored)
        .unwrap();
    state
        .open_campaign(restored.to_str().unwrap().into())
        .unwrap();
    let list = command(&state, json!({"action":"list"})).unwrap();
    assert_eq!(list["scenes"][0], saved);
    assert_eq!(list["media"][0], media);
    assert_eq!(
        read_media(&state, media["id"].as_str().unwrap()).unwrap(),
        image
    );
    assert!(state.table_entries().unwrap().is_empty());
}

#[cfg(unix)]
#[test]
fn symlinks_are_rejected_for_reads_and_writes() {
    let (dir, state, root) = setup();
    let outside = dir.path().join("other");
    fs::create_dir_all(&outside).unwrap();
    for folder in [SCENES, RECORDS, "assets"] {
        std::os::unix::fs::symlink(&outside, root.join(folder)).unwrap();
    }
    assert!(save_scene(&state, &draft()).is_err());
    assert!(
        command(
            &state,
            json!({"action":"import","name":"Clue","data":BASE64_STANDARD.encode(picture(1))})
        )
        .is_err()
    );
    assert!(read_source(&state, "assets/maps/foo.png").is_err());
    assert!(read_player_asset(&state, "assets/maps/foo.png").is_err());
    assert_eq!(outside.read_dir().unwrap().count(), 0);
}
