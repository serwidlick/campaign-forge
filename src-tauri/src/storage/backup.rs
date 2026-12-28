//! Private desktop backups. Keep the ZIP outside the campaign and publish
//! it only after the whole folder has been copied successfully.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use tempfile::NamedTempFile;
use walkdir::WalkDir;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use super::{AppState, CampaignMeta, StorageError, campaign::CAMPAIGN_FILE, scenes, slug::slugify};

impl CampaignMeta {
    pub fn backup_file_name(&self) -> String {
        let name = slugify(&self.name);
        let date = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
        format!("{name}-{date}.zip")
    }
}

impl AppState {
    pub fn backup_campaign(
        &self,
        campaign: &CampaignMeta,
        destination: &Path,
    ) -> Result<(), StorageError> {
        let current = self
            .current_campaign()
            .ok_or(StorageError::NoCampaignOpen)?;
        if current.id != campaign.id || current.path != campaign.path {
            return Err(StorageError::InvalidInput(
                "The open campaign changed.".into(),
            ));
        }
        let version = self.version();
        let root = Path::new(&campaign.path);
        let archive = build_archive(root, destination, &campaign.id, false)
            .map_err(|e| StorageError::io(destination, e))?;
        // Don't block the editor or a live table on a large asset copy.
        if self.version() != version {
            return Err(StorageError::InvalidInput(
                "Campaign changed during backup. Try again.".into(),
            ));
        }
        archive
            .persist_noclobber(destination)
            .map_err(|e| StorageError::io(destination, e.error))?;
        Ok(())
    }
}

#[derive(PartialEq)]
struct Entry {
    directory: bool,
    size: u64,
    modified: SystemTime,
}

// Check the file list twice to catch edits by other apps as well as our own.
fn contents(root: &Path, include_imports: bool) -> io::Result<BTreeMap<PathBuf, Entry>> {
    let mut entries = BTreeMap::new();
    for item in WalkDir::new(root)
        .min_depth(1)
        .into_iter()
        // A media import may still be copying, or be cancelled, during either
        // pass. Only its published original and record belong in the archive.
        // Offline upgrades also preserve interrupted batches for recovery.
        .filter_entry(|e| {
            e.file_name() != ".git"
                && (include_imports
                    || !(scenes::is_import_temp(root, e.path())
                        || super::import::is_staging(root, e.path())))
        })
    {
        let item = item?;
        let path = item.path();
        let meta = fs::symlink_metadata(path)?;
        // A directory junction on Windows may look like a regular folder.
        if !(meta.is_file() || meta.is_dir()) || path.canonicalize()? != path {
            return Err(io::Error::other(format!(
                "Cannot back up a link or special file: {}",
                path.display()
            )));
        }
        let relative = path.strip_prefix(root).map_err(io::Error::other)?;
        if relative.to_str().is_none()
            || (cfg!(unix) && item.file_name().to_string_lossy().contains('\\'))
        {
            return Err(io::Error::other(format!(
                "Cannot store this name in a ZIP: {}",
                path.display()
            )));
        }
        entries.insert(
            relative.to_owned(),
            Entry {
                directory: meta.is_dir(),
                size: meta.len(),
                modified: meta.modified()?,
            },
        );
    }
    Ok(entries)
}

pub(super) fn build_archive(
    root: &Path,
    destination: &Path,
    campaign_id: &str,
    include_imports: bool,
) -> io::Result<NamedTempFile> {
    let root = root.canonicalize()?;
    let parent = destination
        .parent()
        .ok_or_else(|| io::Error::other("Choose a folder."))?
        .canonicalize()?;
    if parent.starts_with(&root) {
        return Err(io::Error::other("Choose a folder outside the campaign."));
    }
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
        || destination.try_exists()?
    {
        return Err(io::Error::other("Choose a new .zip filename."));
    }

    let entries = contents(&root, include_imports)?;
    let meta: CampaignMeta = serde_json::from_reader(File::open(root.join(CAMPAIGN_FILE))?)?;
    if meta.id != campaign_id {
        return Err(io::Error::other("The campaign folder changed."));
    }
    let mut temp = NamedTempFile::new_in(parent)?;
    let mut zip = ZipWriter::new(temp.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (path, entry) in &entries {
        if entry.directory {
            zip.add_directory_from_path(path, options)?;
        } else {
            let mut file = File::open(root.join(path))?;
            zip.start_file_from_path(path, options.large_file(entry.size >= u32::MAX as u64))?;
            if io::copy(&mut file, &mut zip)? != entry.size {
                return Err(io::Error::other("File changed during backup. Try again."));
            }
        }
    }
    zip.finish()?.sync_all()?;
    if contents(&root, include_imports)? != entries {
        return Err(io::Error::other(
            "Campaign files changed during backup. Try again.",
        ));
    }
    Ok(temp)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, AppState, CampaignMeta) {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let root = temp.path().join("original");
        let campaign = state
            .create_campaign(root.to_str().unwrap().into(), "The Sea".into(), None)
            .unwrap();
        (temp, state, campaign)
    }

    fn backup_and_extract(
        temp: &tempfile::TempDir,
        state: &AppState,
        campaign: &CampaignMeta,
    ) -> PathBuf {
        let path = temp.path().join(campaign.backup_file_name());
        state.backup_campaign(campaign, &path).unwrap();
        let restored = temp.path().join("restored");
        zip::ZipArchive::new(File::open(path).unwrap())
            .unwrap()
            .extract(&restored)
            .unwrap();
        restored
    }

    #[test]
    fn restores_independent_effect_snapshots_and_favourites_but_never_import_staging() {
        use serde_json::{Value, json};
        let (temp, state, campaign) = setup();
        let call = |mut input: Value| {
            input["campaignId"] = json!(campaign.id);
            input["playbackRevision"] = json!(crate::table::PLAYBACK_REVISION);
            scenes::command(&state, input).unwrap()
        };
        let effects = |request: Value| call(json!({"action":"effects","request":request}));
        let mut saved = effects(
            json!({"action":"save","effect":{"name":"Harbour fog","version":1,
            "data":{"kind":"mist","color":"#6a82cf","strength":34,"durationMs":2000}}}),
        );
        let id = saved["effect"]["id"].clone();
        effects(json!({"action":"favourite","id":id,"enabled":true}));
        let mut copies = Vec::new();
        for (name, strength) in [("Dock", 34), ("Hill", 64)] {
            let mut cue = saved["effect"]["data"].clone();
            cue["id"] = json!(uuid::Uuid::new_v4().to_string());
            cue["name"] = json!("Fog");
            cue["strength"] = json!(strength);
            let mut scene = json!({"version":scenes::LATEST_SCENE_VERSION,"id":"","name":name,
                "order":1,"canvas":[16,9],"items":[],"visualCues":[cue]});
            if name == "Hill" {
                let group_id = uuid::Uuid::new_v4().to_string();
                scene["visualCueGroups"] = json!([{"id":group_id,"name":"Dawn","mode":"together"}]);
                scene["visualCues"][0]["groupId"] = json!(group_id);
            }
            copies.push(call(json!({"action":"save","scene":scene})));
        }
        saved["effect"]["archived"] = json!(true);
        saved["effect"]["data"]["color"] = json!("#ababab");
        effects(json!({"action":"save","effect":saved["effect"],"revision":saved["revision"]}));
        let staging = "scenes/effects/packs/.effect-import-6376ceaa-5648-496c-86c5-44f2e09edd5c";
        let folder = Path::new(&campaign.path).join(staging);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("partial.md"), "incomplete").unwrap();
        let restored = backup_and_extract(&temp, &state, &campaign);
        assert!(!restored.join(staging).exists());
        state
            .open_campaign(restored.to_str().unwrap().into())
            .unwrap();
        let list = effects(json!({"action":"list"}));
        assert_eq!(list["warnings"], json!([]));
        assert_eq!(list["favourites"], json!([id]));
        assert_eq!(list["effects"][0]["archived"], true);
        let layouts = call(json!({"action":"list"}));
        for copy in copies {
            assert!(layouts["scenes"].as_array().unwrap().contains(&copy));
            assert_eq!(copy["visualCues"][0]["color"], "#6a82cf");
        }
    }

    #[test]
    fn extracted_archive_opens_as_a_campaign_with_private_files_and_stable_ids() {
        let (temp, state, campaign) = setup();
        let root = Path::new(&campaign.path);
        let page = state.create_element("note", "GM notes", None).unwrap();
        let scene_id = uuid::Uuid::new_v4();
        let template_id = uuid::Uuid::new_v4();
        // The open check validates both folders. Use real Markdown, including
        // private bodies, and compare the restored bytes with the source.
        let documents = [
            (
                "scenes/.trash/old.md",
                format!(
                    "---\nid: {scene_id}\nname: Shore\nversion: {}\norder: 1\ncanvas: [16,9]\nitems: []\n---\nSecret\n",
                    scenes::LATEST_SCENE_VERSION
                ),
            ),
            (
                "scenes/templates/layout.md",
                format!(
                    "---\nid: {template_id}\nname: Grid\nversion: {}\ndata: {{ kind: template, canvas: [16,9], slots: [] }}\n---\nLayout notes",
                    scenes::TEMPLATE_VERSION
                ),
            ),
        ];
        for (name, contents) in &documents {
            let file = root.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, contents).unwrap();
        }
        for name in [
            "assets/maps/coast.png",
            "conversations/chat.json",
            ".trash/note/gone.md",
            "scenes/playlists/queue.md",
            "scenes/collections/favourites.md",
            "scenes/bookmarks/map.md",
            ".git/config",
        ] {
            let file = root.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, [0, 1, 255]).unwrap();
        }
        let restored = backup_and_extract(&temp, &state, &campaign);
        assert!(!restored.join(".git").exists());
        for (name, contents) in documents {
            assert_eq!(fs::read(restored.join(name)).unwrap(), contents.as_bytes());
        }
        for name in [
            "assets/maps/coast.png",
            "conversations/chat.json",
            ".trash/note/gone.md",
            "scenes/playlists/queue.md",
            "scenes/collections/favourites.md",
            "scenes/bookmarks/map.md",
        ] {
            assert_eq!(fs::read(restored.join(name)).unwrap(), [0, 1, 255]);
        }
        let opened = state
            .open_campaign(restored.to_str().unwrap().into())
            .unwrap();
        assert_eq!(opened.id, campaign.id);
        let original = state.read_element(&page.meta.id).unwrap();
        assert_eq!(original.meta.name, "GM notes");
    }

    #[test]
    #[cfg(desktop)]
    fn restored_playback_copies_retain_approval_and_fragment_identity() {
        let (temp, state, campaign) = setup();
        let (id, cut, _) = scenes::clips::test_playback_clip(&state);
        let original = scenes::clips::resolve(&state, &id, &cut, false).unwrap();
        let expected = original.segment(&state, 1).unwrap();
        let restored = backup_and_extract(&temp, &state, &campaign);
        assert!(
            scenes::upgrade::check_references(&restored)
                .unwrap()
                .is_empty()
        );
        state
            .open_campaign(restored.to_str().unwrap().into())
            .unwrap();
        assert!(original.segment(&state, 1).is_err());
        let list = scenes::command(
            &state,
            serde_json::json!({"action":"list","playbackRevision":crate::table::PLAYBACK_REVISION}),
        )
        .unwrap();
        assert_eq!(list["clips"][0]["cuts"][0]["approved"], true);
        let output = scenes::clips::resolve(&state, &id, &cut, false).unwrap();
        assert_eq!(output.segment(&state, 1).unwrap(), expected);
    }

    #[test]
    fn restores_private_media_with_its_id_and_skips_unfinished_imports() {
        let (temp, state, campaign) = setup();
        let root = Path::new(&campaign.path);
        let source = temp.path().join("click.mp3");
        let bytes = include_bytes!("../../web/click.mp3");
        fs::write(&source, bytes).unwrap();
        let imported =
            scenes::clips::import(&state, &campaign.id, &source, None, |_| Ok(())).unwrap();
        let id = imported["id"].as_str().unwrap();
        let original = format!("assets/screen/{id}.mp3");
        let record = format!("screen-media/{id}.md");
        let partial = "assets/screen/.scene-import-abc123.tmp";
        let unrelated = ".scene-import-abc123.tmp";
        fs::write(root.join(partial), b"unfinished").unwrap();
        fs::write(root.join(unrelated), b"keep").unwrap();
        let changes = state.apply_disk_changes(&[root.join(partial)]).unwrap();
        assert!(changes.is_empty());

        let restored = backup_and_extract(&temp, &state, &campaign);
        assert!(!restored.join(partial).exists());
        assert_eq!(fs::read(restored.join(unrelated)).unwrap(), b"keep");
        assert_eq!(fs::read(restored.join(&original)).unwrap(), bytes);
        assert_eq!(
            fs::read(restored.join(&record)).unwrap(),
            fs::read(root.join(&record)).unwrap()
        );

        state
            .open_campaign(restored.to_str().unwrap().into())
            .unwrap();
        let list = scenes::command(
            &state,
            serde_json::json!({"action":"list","playbackRevision":crate::table::PLAYBACK_REVISION}),
        )
        .unwrap();
        assert_eq!(list["clips"][0]["id"], id);
        assert_eq!(list["clips"][0]["status"], "ready");
        assert!(state.table_entries().unwrap().is_empty());
        assert!(scenes::read_player_asset(&state, &original).is_err());
    }

    #[test]
    fn rejects_nested_or_existing_files_and_campaign_switches() {
        let (temp, state, campaign) = setup();
        let nested = Path::new(&campaign.path).join("elements/backup.zip");
        assert!(state.backup_campaign(&campaign, &nested).is_err());
        assert!(!nested.exists());
        let existing = temp.path().join("existing.zip");
        fs::write(&existing, "old backup").unwrap();
        assert!(state.backup_campaign(&campaign, &existing).is_err());
        assert_eq!(fs::read_to_string(existing).unwrap(), "old backup");
        let other = temp.path().join("other");
        state
            .create_campaign(other.to_str().unwrap().into(), "Other".into(), None)
            .unwrap();
        let output = temp.path().join("new.zip");
        assert!(state.backup_campaign(&campaign, &output).is_err());
        assert!(!output.exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links_to_files_outside_the_campaign() {
        let (temp, state, campaign) = setup();
        let private = temp.path().join("private");
        fs::write(&private, "outside").unwrap();
        std::os::unix::fs::symlink(private, Path::new(&campaign.path).join("link")).unwrap();
        let output = temp.path().join("backup.zip");
        assert!(state.backup_campaign(&campaign, &output).is_err());
        assert!(!output.exists());
    }
}
