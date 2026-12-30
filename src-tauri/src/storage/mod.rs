//! Plain-file storage for a campaign.
//!
//! Layout on disk:
//!
//! ```text
//! <campaign root>/
//!   campaign.json              campaign metadata
//!   elements/<kind>/<slug>.md  one Markdown file per world-bible element,
//!                              YAML frontmatter + body
//!   conversations/<id>.json    saved assistant conversations (GM-only)
//!   captures/<date>.md         lines jotted down mid-session (GM-only)
//!   imports/<id>.json          what each vault or pack brought in (GM-only)
//!   adventure-packs/<id>.json  what each exported pack was made of (GM-only)
//!   scenes/<slug>.md           prepared layouts and notes (GM-only)
//!   stash/party.md             the party stash: loot, coins and claims
//!   screen-media/<id>.md       picture approvals and private clip metadata
//!   assets/screen/<id>.*       private picture, audio and video originals
//!   .trash/<kind>/<slug>.md    recently deleted elements, kept for 30 days
//! ```
//!
//! The files are the source of truth. The in-memory index maps element IDs to
//! paths so lookups do not need a directory walk on every call; it is rebuilt
//! whenever a campaign is opened and kept in sync by the mutating methods.

mod assets;
#[cfg(desktop)]
mod backup;
mod campaign;
mod captures;
mod clocks;
mod conversations;
mod elements;
mod error;
pub(crate) mod fog;
mod frontmatter;
#[cfg(desktop)]
pub(crate) mod import;
mod links;
mod model;
#[cfg(desktop)]
pub(crate) mod pack_export;
pub mod plugins;
pub mod safety;
pub(crate) mod scenes;
mod search;
pub(crate) mod secrets;
mod sheets;
pub(crate) mod side_by_side;
mod slug;
pub(crate) mod stash;
pub(crate) mod theories;
mod trash;
#[cfg(desktop)]
pub(crate) mod upgrade;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

pub(crate) use assets::ImportKind;
pub use assets::{ImportedDocument, ImportedImage, MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES};
pub use captures::{Capture, CaptureList, CaptureRef, NewCapture, PreparedSort, Settle};
pub use clocks::{ClockDecision, ClockOutcome};
pub use conversations::{Conversation, ConversationSummary};
pub use elements::SkippedFile;
pub(crate) use elements::version_of;
pub use error::StorageError;
pub(crate) use frontmatter::body_content;
pub use links::extract_links;
pub(crate) use links::{element_target, looks_like_uuid};
pub use model::{
    CampaignMeta, CampaignPatch, Element, ElementMeta, ElementSummary, Extra, SaveElementInput,
};
pub use search::SearchHit;
pub(crate) use search::excerpt_around;
pub(crate) use sheets::CharacterCommit;
pub use stash::{StashError, StashView};
pub use trash::TrashedElement;

/// Whether `path` still holds a campaign (its `campaign.json` is present).
/// Needs no open campaign and touches nothing on disk.
pub fn campaign_exists(path: &str) -> bool {
    campaign::exists(Path::new(path))
}

/// The currently open campaign, if any.
struct OpenCampaign {
    fog_edits: HashMap<String, fog::Editing>,
    devices: crate::table::players::DeviceRegistry,
    table_index: HashMap<String, TableEntry>,
    root: PathBuf,
    meta: CampaignMeta,
    /// element id -> absolute path of its Markdown file
    index: HashMap<String, PathBuf>,
    /// Pages the last scan could not read. Shown to the GM only.
    skipped: Vec<SkippedFile>,
    /// Element version last written or reported, or a saved scene layout's
    /// exact content revision. Scene files never enter the element index.
    /// The folder watcher uses it to tell the app's own writes apart from
    /// edits made elsewhere (a sync client, another program).
    seen: HashMap<PathBuf, String>,
}

impl OpenCampaign {
    /// Ids of the pages every player can see.
    fn public_ids(&self) -> HashSet<String> {
        crate::table::share::public_ids(self.table_index.values())
    }

    fn write_fields(
        &mut self,
        path: PathBuf,
        page: &Element,
        fields: Extra,
    ) -> Result<Element, StorageError> {
        let version = elements::write_fields(&self.root, &path, page, fields, &self.public_ids())?;
        let saved = elements::read(&self.root, &path)?;
        if version != saved.version || page.meta.id != saved.meta.id {
            return Err(StorageError::Conflict(page.meta.id.clone()));
        }
        self.table_index
            .insert(page.meta.id.clone(), TableEntry::at(&self.root, &saved));
        self.seen.insert(path, saved.version.clone());
        Ok(saved)
    }

    fn check_assets(&self, extra: &Extra) -> Result<(), StorageError> {
        crate::table::share::fog::guard_assets(extra, self.table_index.values(), |path| {
            scenes::source_digest(&self.root, path)
        })
    }
}

/// Derived in memory alongside the path index. Markdown files remain authoritative.
#[derive(Debug, Clone)]
pub struct TableEntry {
    pub image_digest: Option<String>,
    pub duplicate: bool,
    pub summary: ElementSummary,
    pub player_links: Vec<String>,
    /// The page's text, when a player may be able to see some of it. The
    /// table compares each player's part to tell a public edit from a
    /// private one. Of a secret, only the part for players is kept, once
    /// somebody has been sent it.
    pub body: Arc<str>,
    pub version: String,
}

impl TableEntry {
    fn at(root: &Path, element: &Element) -> Self {
        if secrets::holds_secret(&element.meta.kind, &element.meta.extra)
            && element.meta.kind != crate::table::share::NOTE_KIND
        {
            let (body, player_links) =
                crate::table::share::secrets::table_text(element).unwrap_or_default();
            return Self {
                summary: element.summary(),
                image_digest: fog::source_digest(root, &element.meta.extra),
                duplicate: false,
                player_links,
                body: body.into(),
                version: element.version.clone(),
            };
        }
        let shareable = crate::table::share::is_shared(&element.meta.extra)
            || element.meta.extra.contains_key("fog");
        let player_links = if !element.links.is_empty() && shareable {
            extract_links(&crate::table::share::player_body(&element.body).0)
        } else {
            Vec::new()
        };
        Self {
            summary: element.summary(),
            image_digest: fog::source_digest(root, &element.meta.extra),
            duplicate: false,
            player_links,
            body: if shareable || element.meta.kind == crate::table::share::NOTE_KIND {
                element.body.as_str().into()
            } else {
                Arc::default()
            },
            version: element.version.clone(),
        }
    }
}

/// What changed in the campaign, as a window that did not make the change
/// needs to hear it: what [`AppState::apply_disk_changes`] found in a batch
/// of changed paths, and what each bump of the change counter was about.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DiskChanges {
    /// Elements whose file changed (or appeared) outside this window.
    pub element_ids: Vec<String>,
    /// Elements were added, removed or moved: the list needs a rescan.
    pub list_changed: bool,
    /// `campaign.json` changed outside this window.
    pub campaign_changed: bool,
    /// Private scene layouts, picture records or originals changed. Only
    /// GM windows receive this hint. Never surface their IDs as elements.
    pub scenes_changed: bool,
    /// On-demand GM library. A recipe is copied into a cue at authoring time.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub effects_changed: bool,
    /// Captured lines changed. Only GM windows receive this hint.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub captures_changed: bool,
    /// The party stash changed. Only GM windows receive this hint.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stash_changed: bool,
    /// Every scene change in this batch is covered by saved scene revisions
    /// or library records. Missing hints from older hosts stay conservative.
    pub scene_files_only: bool,
    /// No media records changed, including clips that don't affect thumbnails.
    pub scene_layouts_only: bool,
    /// The file version each changed element now has, by id. A reader that
    /// already shows that version (it made the change) can skip the reload.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub versions: HashMap<String, String>,
}

impl DiskChanges {
    pub fn is_empty(&self) -> bool {
        self.element_ids.is_empty()
            && !self.list_changed
            && !self.campaign_changed
            && !self.scenes_changed
            && !self.effects_changed
            && !self.captures_changed
            && !self.stash_changed
    }

    pub fn element(id: &str, version: &str) -> Self {
        DiskChanges {
            element_ids: vec![id.to_owned()],
            versions: HashMap::from([(id.to_owned(), version.to_owned())]),
            ..Default::default()
        }
    }

    pub fn captures() -> Self {
        Self {
            captures_changed: true,
            ..Default::default()
        }
    }

    fn effects() -> Self {
        Self {
            effects_changed: true,
            ..Default::default()
        }
    }

    fn scene_files() -> Self {
        Self {
            scenes_changed: true,
            scene_files_only: true,
            ..Default::default()
        }
    }

    fn scene_layouts() -> Self {
        Self {
            scene_layouts_only: true,
            ..Self::scene_files()
        }
    }

    fn scene_assets() -> Self {
        Self {
            scenes_changed: true,
            ..Default::default()
        }
    }

    pub fn list() -> Self {
        DiskChanges {
            list_changed: true,
            ..Default::default()
        }
    }

    pub fn campaign() -> Self {
        DiskChanges {
            campaign_changed: true,
            ..Default::default()
        }
    }

    /// Everything may have changed: rescan the list and re-read the metadata.
    pub fn everything() -> Self {
        DiskChanges {
            list_changed: true,
            campaign_changed: true,
            scenes_changed: true,
            effects_changed: true,
            captures_changed: true,
            stash_changed: true,
            ..Default::default()
        }
    }

    pub fn merge(&mut self, other: &DiskChanges) {
        for id in &other.element_ids {
            if !self.element_ids.contains(id) {
                self.element_ids.push(id.clone());
            }
        }
        for (id, version) in &other.versions {
            self.versions.insert(id.clone(), version.clone());
        }
        self.list_changed |= other.list_changed;
        self.campaign_changed |= other.campaign_changed;
        self.effects_changed |= other.effects_changed;
        self.captures_changed |= other.captures_changed;
        self.stash_changed |= other.stash_changed;
        if other.scenes_changed {
            self.scene_files_only =
                other.scene_files_only && (!self.scenes_changed || self.scene_files_only);
            self.scene_layouts_only =
                other.scene_layouts_only && (!self.scenes_changed || self.scene_layouts_only);
            self.scenes_changed = true;
        }
    }
}

/// How many change notes are kept for readers catching up by version.
const CHANGE_LOG_LEN: usize = 512;

/// Tauri-managed application state.
pub struct AppState {
    inner: Mutex<Option<OpenCampaign>>,
    /// Bound simultaneous image decodes on this host across local and remote GMs.
    pub(crate) scene_renders: tokio::sync::Semaphore,
    pub(crate) scene_thumbnails: tokio::sync::Semaphore,
    pub(crate) scene_pixels: scenes::DecodedCache,
    pub(crate) scene_faces: scenes::FaceCache,
    clip_checks: scenes::clips::Checks,
    fog_sizes: Mutex<HashMap<String, Option<[u32; 2]>>>,
    /// Bumped after every write so long-lived readers (the table server) can
    /// wait for "something changed" instead of polling the disk.
    changes: watch::Sender<u64>,
    /// Counts changes to the captured lines, apart from `changes`: players
    /// are sent that one, and must not learn that these exist.
    captures: watch::Sender<u64>,
    /// What each recent bump was about, oldest first, so a GM working from
    /// another machine can ask "what changed since version N".
    log: Mutex<VecDeque<(u64, DiskChanges)>>,
    /// What players took off the theory board, for Undo.
    theory_removals: Mutex<VecDeque<theories::Removal>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(None),
            scene_renders: tokio::sync::Semaphore::new(2),
            scene_thumbnails: tokio::sync::Semaphore::new(1),
            scene_pixels: Default::default(),
            scene_faces: Default::default(),
            clip_checks: Default::default(),
            fog_sizes: Default::default(),
            changes: watch::channel(0).0,
            captures: watch::channel(0).0,
            log: Mutex::new(VecDeque::new()),
            theory_removals: Default::default(),
        }
    }
}

impl AppState {
    /// Current change counter. Monotonic for the life of the process.
    pub fn version(&self) -> u64 {
        *self.changes.borrow()
    }

    /// A receiver that wakes whenever the counter is bumped.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    /// A change nobody's window needs to be told about (an asset import).
    fn bump(&self) {
        self.bump_with(DiskChanges::default());
    }

    /// Bumps the counter and remembers what the bump was about.
    fn bump_with(&self, note: DiskChanges) {
        self.changes.send_modify(|v| {
            *v += 1;
            // scene_files_only describes just the scene part of a watcher batch.
            // Match the whole note so mixed and unclassified writes still evict.
            let keep_pixels = (note.effects_changed || note.scenes_changed || note.stash_changed)
                && (!note.scenes_changed || note.scene_files_only)
                && !note.list_changed
                && !note.campaign_changed
                && note.element_ids.is_empty()
                && note.versions.is_empty();
            self.scene_pixels.advance(*v, keep_pixels);
            if let Ok(mut log) = self.log.lock() {
                log.push_back((*v, note));
                while log.len() > CHANGE_LOG_LEN {
                    log.pop_front();
                }
            }
        });
    }

    /// Everything that changed after version `after`, merged. When the log
    /// no longer reaches back that far, the caller is told to rescan.
    pub fn changes_since(&self, after: u64) -> DiskChanges {
        let Ok(log) = self.log.lock() else {
            return DiskChanges::everything();
        };
        let mut out = DiskChanges::default();
        if let Some((oldest, _)) = log.front()
            && *oldest > after + 1
        {
            out = DiskChanges::everything();
        }
        for (_, note) in log.iter().filter(|(v, _)| *v > after) {
            out.merge(note);
        }
        out
    }

    pub(crate) fn paired_identity(&self, fingerprint: &str, id: &str) -> Option<(String, bool)> {
        self.inner
            .lock()
            .ok()?
            .as_ref()?
            .devices
            .identity(fingerprint, id)
    }

    pub fn current_campaign(&self) -> Option<CampaignMeta> {
        self.inner
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|c| c.meta.clone()))
    }

    pub fn create_campaign(
        &self,
        path: String,
        name: String,
        system: Option<String>,
    ) -> Result<CampaignMeta, StorageError> {
        let root = PathBuf::from(path);
        let meta = campaign::create(&root, &name, system.as_deref())?;
        self.set_open(root, meta.clone())?;
        Ok(meta)
    }

    pub fn open_campaign(&self, path: String) -> Result<CampaignMeta, StorageError> {
        let root = PathBuf::from(path);
        #[cfg(desktop)]
        upgrade::check_open(&root)?;
        let meta = campaign::open(&root)?;
        scenes::recover_effects(&root);
        #[cfg(desktop)]
        import::recover(&root);
        self.set_open(root, meta.clone())?;
        self.recover_stash();
        Ok(meta)
    }

    /// GM edits must match the version of each setting that was actually edited.
    pub fn patch_campaign(&self, mut patch: CampaignPatch) -> Result<CampaignMeta, StorageError> {
        use crate::table::players;

        let system = if patch.clear_system {
            Some(None)
        } else {
            patch.system.map(Some)
        };
        self.edit_campaign(patch.name, system, |current| {
            if patch.campaign_id != current.id {
                return Err(StorageError::InvalidInput(
                    "the open campaign changed".into(),
                ));
            }
            for (key, next) in &mut patch.extra {
                let original = current.extra.get(key).unwrap_or(&serde_json::Value::Null);
                let unchanged = patch.expected.get(key).is_some_and(|expected| {
                    expected == original
                        || (key == "players" && players::same_players(expected, original))
                });
                if !unchanged {
                    return Err(StorageError::InvalidInput(format!(
                        "{key} changed elsewhere. Reopen the settings and try again."
                    )));
                }
                if key == "players" {
                    players::accept_edit(original, next)?;
                }
            }
            Ok((patch.extra, ()))
        })
        .map(|(meta, ())| meta)
    }

    /// Native changes to individual settings. `system: Some(None)` clears the system.
    pub fn update_campaign(
        &self,
        name: Option<String>,
        system: Option<Option<String>>,
        extra: Option<Extra>,
    ) -> Result<CampaignMeta, StorageError> {
        self.edit_campaign(name, system, |_| Ok((extra.unwrap_or_default(), ())))
            .map(|(meta, ())| meta)
    }

    /// Every built-in plugin with who it is switched on for here.
    pub fn list_plugins(&self) -> Result<Vec<plugins::PluginSetting>, StorageError> {
        let meta = self
            .current_campaign()
            .ok_or(StorageError::NoCampaignOpen)?;
        Ok(plugins::list(&meta.extra))
    }

    /// Switches one plugin on for an audience, or off, in `campaign.json`.
    /// `campaign_id` is the campaign the GM was looking at: a choice made
    /// for one campaign never lands in another opened since.
    pub fn set_plugin_audience(
        &self,
        campaign_id: &str,
        id: &str,
        audience: plugins::Audience,
    ) -> Result<Vec<plugins::PluginSetting>, StorageError> {
        self.edit_campaign(None, None, |current| {
            if campaign_id != current.id {
                return Err(StorageError::InvalidInput(
                    "the open campaign changed".into(),
                ));
            }
            Ok((plugins::patch(&current.extra, id, audience)?, ()))
        })
        .map(|(meta, ())| plugins::list(&meta.extra))
    }

    /// The safety settings of the open campaign, as the GM edits them.
    pub fn table_safety(&self) -> Result<safety::SafetySettings, StorageError> {
        let meta = self
            .current_campaign()
            .ok_or(StorageError::NoCampaignOpen)?;
        Ok(safety::read(&meta.extra))
    }

    /// Makes one change to the safety settings in `campaign.json`, for the
    /// campaign the GM was looking at. Each change reads the file again under
    /// the lock, so two GMs adding entries both succeed.
    pub fn edit_table_safety(
        &self,
        campaign_id: &str,
        edit: &safety::SafetyEdit,
    ) -> Result<safety::SafetySettings, StorageError> {
        self.edit_campaign(None, None, |current| {
            if campaign_id != current.id {
                return Err(StorageError::InvalidInput(
                    "the open campaign changed".into(),
                ));
            }
            Ok((safety::patch(&current.extra, edit)?, ()))
        })
        .map(|(meta, ())| safety::read(&meta.extra))
    }

    /// Keep a read-modify-write (e.g. binding a device) under one lock. Read
    /// the file again in case a hand edit reached disk before the watcher ran.
    pub(crate) fn edit_campaign<T>(
        &self,
        name: Option<String>,
        system: Option<Option<String>>,
        edit: impl FnOnce(&CampaignMeta) -> Result<(Extra, T), StorageError>,
    ) -> Result<(CampaignMeta, T), StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let current = campaign::open(&open.root)?;
        if current.id != open.meta.id {
            return Err(StorageError::InvalidInput(
                "the open campaign changed".into(),
            ));
        }
        let (extra, result) = edit(&current)?;
        let meta = campaign::update(
            &open.root,
            &current,
            name.as_deref(),
            system.as_ref().map(|s| s.as_deref()),
            extra,
        )?;
        open.devices = crate::table::players::DeviceRegistry::from_meta(&meta);
        open.meta = meta.clone();
        drop(guard);
        self.bump_with(DiskChanges::campaign());
        Ok((meta, result))
    }

    pub fn list_elements(&self) -> Result<Vec<ElementSummary>, StorageError> {
        self.scan_elements(true)
    }

    /// A missed watcher event must not preserve a removed device or GM role.
    /// Do not hold the storage lock while reading a potentially slow volume.
    pub(crate) fn live_devices(
        &self,
        id: &str,
        path: &str,
    ) -> Result<crate::table::players::DeviceRegistry, StorageError> {
        let root = {
            let guard = self.lock()?;
            let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
            if open.meta.id != id || open.meta.path != path {
                return Err(StorageError::NotACampaign(open.root.clone()));
            }
            open.root.clone()
        };
        let meta = self.read_live_meta(root, id)?;
        Ok(crate::table::players::DeviceRegistry::from_meta(&meta))
    }

    fn live_identity(&self) -> Result<(PathBuf, String), StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        Ok((open.root.clone(), open.meta.id.clone()))
    }

    /// Literal screen text has no element dependencies, but still needs to
    /// verify the open campaign against the current folder on disk.
    pub(crate) fn live_campaign_meta(&self) -> Result<CampaignMeta, StorageError> {
        let (root, id) = self.live_identity()?;
        self.read_live_meta(root, &id)
    }

    /// Publication needs every live copy before indexing picks a winner for
    /// an ID. Slow disk reads must leave the host free to blank the display.
    pub(crate) fn visit_live_elements(
        &self,
        mut inspect: impl FnMut(Element),
    ) -> Result<CampaignMeta, StorageError> {
        let (root, id) = self.live_identity()?;
        let left = elements::visit_reporting(&root, |_, element| {
            inspect(element);
            Ok(())
        })?;
        // A skipped file still counts as a second copy of its page, so that
        // whoever asks refuses the page instead of trusting the other copy.
        for copy in left.copies {
            inspect(elements::unreadable_copy(copy));
        }
        self.read_live_meta(root, &id)
    }

    fn read_live_meta(&self, root: PathBuf, id: &str) -> Result<CampaignMeta, StorageError> {
        let campaign = campaign::read_meta(&root)?;
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        if campaign.id != id || open.meta.id != id || open.root != root {
            return Err(StorageError::NotACampaign(root));
        }
        Ok(campaign)
    }

    pub(crate) fn refresh_table(&self) -> Result<(), StorageError> {
        self.scan_elements(false).map(|_| ())
    }

    fn scan_elements(&self, return_summaries: bool) -> Result<Vec<ElementSummary>, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let elements::Scan {
            entries,
            index,
            skipped,
        } = elements::scan(&open.root)?;
        open.skipped = skipped;
        let changed = open.index != index
            || entries.iter().any(|entry| {
                open.table_index
                    .get(&entry.summary.meta.id)
                    .is_none_or(|old| {
                        old.version != entry.version
                            || old.image_digest != entry.image_digest
                            || old.duplicate != entry.duplicate
                    })
            });
        let mut summaries = Vec::new();
        open.index = index;
        open.table_index.clear();
        for entry in entries {
            if return_summaries {
                summaries.push(entry.summary.clone());
            }
            open.table_index
                .insert(entry.summary.meta.id.clone(), entry);
        }
        drop(guard);
        if changed {
            self.bump_with(DiskChanges::list());
        }
        Ok(summaries)
    }

    /// Files left out of the campaign because they could not be read: pages
    /// from the last scan, and screen media records as they are now. For the
    /// GM's notice only. Nothing here is ever part of what players get.
    pub fn skipped_files(&self) -> Result<Vec<SkippedFile>, StorageError> {
        let (root, mut skipped) = {
            let guard = self.lock()?;
            let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
            (open.root.clone(), open.skipped.clone())
        };
        skipped.extend(scenes::skipped_records(&root));
        Ok(skipped)
    }

    pub fn table_entries(&self) -> Result<Vec<TableEntry>, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        Ok(open.table_index.values().cloned().collect())
    }

    pub fn read_element(&self, id: &str) -> Result<Element, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let path = open
            .index
            .get(id)
            .ok_or_else(|| StorageError::ElementNotFound(id.to_owned()))?;
        elements::read(&open.root, path)
    }

    pub fn create_element(
        &self,
        kind: &str,
        name: &str,
        extra: Option<Extra>,
    ) -> Result<Element, StorageError> {
        let extra = secrets::prepare(kind, extra)?;
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if extra
            .as_ref()
            .is_some_and(|fields| fields.contains_key("fog"))
        {
            return Err(StorageError::InvalidInput(
                "Set up fog from the map editor.".into(),
            ));
        }
        if let Some(fields) = &extra {
            open.check_assets(fields)?;
        }
        let element = elements::create(&open.root, kind, name, extra)?;
        let path = open.root.join(&element.meta.path);
        open.seen.insert(path.clone(), element.version.clone());
        open.index.insert(element.meta.id.clone(), path);
        open.table_index.insert(
            element.meta.id.clone(),
            TableEntry::at(&open.root, &element),
        );
        drop(guard);
        let mut note = DiskChanges::element(&element.meta.id, &element.version);
        note.list_changed = true;
        self.bump_with(note);
        Ok(element)
    }

    /// A save made by the GM's window, which already shows the result.
    pub fn save_element(&self, input: SaveElementInput) -> Result<Element, StorageError> {
        self.save_element_inner(input, true)
    }

    /// A save the GM's window did not make (a player editing their sheet at
    /// the table). It is left out of `seen`, so the folder watcher reports it
    /// to the window exactly like an edit from another program.
    pub fn save_element_unseen(&self, input: SaveElementInput) -> Result<Element, StorageError> {
        self.save_element_inner(input, false)
    }

    fn save_element_inner(
        &self,
        input: SaveElementInput,
        record: bool,
    ) -> Result<Element, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let path = open
            .index
            .get(&input.id)
            .ok_or_else(|| StorageError::ElementNotFound(input.id.clone()))?
            .clone();
        let editing = open
            .fog_edits
            .get(&input.id)
            .is_some_and(fog::Editing::active);
        if let Some(extra) = &input.extra
            && open.table_index.get(&input.id).is_none_or(|entry| {
                ["image", "file", "portrait", "shared"]
                    .into_iter()
                    .any(|k| extra.get(k) != entry.summary.meta.extra.get(k))
            })
        {
            open.check_assets(extra)?;
        }
        let saved = elements::save(&open.root, &path, input, editing, &open.public_ids())?;
        open.table_index
            .insert(saved.meta.id.clone(), TableEntry::at(&open.root, &saved));
        if record {
            open.seen.insert(path, saved.version.clone());
        }
        drop(guard);
        self.bump_with(DiskChanges::element(&saved.meta.id, &saved.version));
        Ok(saved)
    }

    /// Changes an element's kind, moving its file to the new kind's folder.
    pub fn change_element_kind(
        &self,
        id: &str,
        kind: &str,
        base_version: &str,
    ) -> Result<Element, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let old = open
            .index
            .get(id)
            .ok_or_else(|| StorageError::ElementNotFound(id.to_owned()))?
            .clone();
        if open.fog_edits.get(id).is_some_and(fog::Editing::active) {
            return Err(StorageError::InvalidInput(
                "Finish the fog draft first.".into(),
            ));
        }
        let changed =
            elements::change_kind(&open.root, &old, kind, base_version, &open.public_ids())?;
        let new = open.root.join(&changed.meta.path);
        open.seen.remove(&old);
        open.seen.insert(new.clone(), changed.version.clone());
        open.index.insert(id.to_owned(), new);
        open.table_index.insert(
            changed.meta.id.clone(),
            TableEntry::at(&open.root, &changed),
        );
        drop(guard);
        let mut note = DiskChanges::element(&changed.meta.id, &changed.version);
        note.list_changed = true;
        self.bump_with(note);
        Ok(changed)
    }

    /// Moves an element to the trash, where [`Self::restore_element`] can
    /// bring it back for 30 days.
    pub fn delete_element(&self, id: &str) -> Result<(), StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let path = open
            .index
            .get(id)
            .cloned()
            .ok_or_else(|| StorageError::ElementNotFound(id.to_owned()))?;
        elements::check_unique(&open.root, id, Some(&path))?;
        if open.fog_edits.get(id).is_some_and(fog::Editing::active) {
            return Err(StorageError::InvalidInput(
                "Finish the fog draft before moving this map to Recently deleted.".into(),
            ));
        }
        trash::delete(&open.root, &path)?;
        open.index.remove(id);
        open.seen.remove(&path);
        open.table_index.remove(id);
        drop(guard);
        self.bump_with(DiskChanges::list());
        Ok(())
    }

    /// Deleted elements still in the trash, most recently deleted first.
    pub fn list_trash(&self) -> Result<Vec<TrashedElement>, StorageError> {
        trash::list(&self.root()?)
    }

    /// Brings a deleted element back with its id, frontmatter and body, so
    /// every link to it works again.
    pub fn restore_element(&self, id: &str) -> Result<Element, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if open.index.contains_key(id) {
            return Err(StorageError::InvalidInput(format!(
                "element {id} is not deleted"
            )));
        }
        elements::check_unique(&open.root, id, None)?;
        let restored = trash::restore(&open.root, id, |fields| open.check_assets(fields))?;
        let path = open.root.join(&restored.meta.path);
        open.seen.insert(path.clone(), restored.version.clone());
        open.index.insert(id.to_owned(), path);
        open.table_index.insert(
            restored.meta.id.clone(),
            TableEntry::at(&open.root, &restored),
        );
        drop(guard);
        let mut note = DiskChanges::element(&restored.meta.id, &restored.version);
        note.list_changed = true;
        self.bump_with(note);
        Ok(restored)
    }

    /// Removes a deleted element from the trash for good.
    pub fn purge_element(&self, id: &str) -> Result<(), StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        trash::purge(&open.root, id)
    }

    /// Copies an image file into the campaign's assets folder for the given
    /// map element and returns its relative path and size.
    pub fn import_map_image(
        &self,
        map_id: &str,
        source: &str,
    ) -> Result<ImportedImage, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let stem = map_stem(&open.index, map_id);
        let imported =
            assets::import_image(&open.root, "maps", stem, std::path::Path::new(source))?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    /// Same as [`Self::import_map_image`] but from bytes already in memory
    /// (drag and drop from a browser, a download).
    pub fn import_map_image_bytes(
        &self,
        map_id: &str,
        bytes: &[u8],
    ) -> Result<ImportedImage, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let stem = map_stem(&open.index, map_id);
        let imported = assets::import_image_bytes(&open.root, "maps", stem, bytes)?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    /// Copies a picture for any element into `assets/images/`. The caller
    /// stores the returned path in the element's `portrait` field.
    pub fn import_element_image(
        &self,
        element_id: &str,
        source: &str,
    ) -> Result<ImportedImage, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let stem = map_stem(&open.index, element_id);
        let imported =
            assets::import_image(&open.root, "images", stem, std::path::Path::new(source))?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    pub fn import_element_image_bytes(
        &self,
        element_id: &str,
        bytes: &[u8],
    ) -> Result<ImportedImage, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let stem = map_stem(&open.index, element_id);
        let imported = assets::import_image_bytes(&open.root, "images", stem, bytes)?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    /// Copies a PDF into `assets/docs/`. The caller stores the returned path
    /// in a Document element's `file` field.
    pub fn import_document(&self, source: &str) -> Result<ImportedDocument, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let imported = assets::import_document(&open.root, "docs", std::path::Path::new(source))?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    /// Same as [`Self::import_document`] from bytes already in memory (a PDF
    /// uploaded by a GM working from another machine). `name` is the source
    /// file's name without extension.
    pub fn import_document_bytes(
        &self,
        name: &str,
        bytes: &[u8],
    ) -> Result<ImportedDocument, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        let imported = assets::import_document_bytes(&open.root, "docs", name, bytes)?;
        drop(guard);
        self.bump();
        Ok(imported)
    }

    /// Case-insensitive text search over names, tags and bodies.
    pub fn search_elements(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SearchHit>, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        search::search(&open.root, &open.index, query, limit)
    }

    // Conversations do not bump the change counter: they are GM-only, so no
    // player view needs to wake up for them.

    pub fn list_conversations(&self) -> Result<Vec<ConversationSummary>, StorageError> {
        conversations::list(&self.root()?)
    }

    pub fn read_conversation(&self, id: &str) -> Result<Conversation, StorageError> {
        conversations::read(&self.root()?, id)
    }

    pub fn save_conversation(
        &self,
        conversation: Conversation,
    ) -> Result<ConversationSummary, StorageError> {
        conversations::save(&self.root()?, conversation)
    }

    pub fn delete_conversation(&self, id: &str) -> Result<(), StorageError> {
        conversations::delete(&self.root()?, id)
    }

    /// Reads without holding the storage lock: a large map image must not
    /// make a save or a player's request wait for the disk.
    pub fn read_asset(&self, rel: &str) -> Result<Vec<u8>, StorageError> {
        assets::read(&self.root()?, rel)
    }

    /// A small copy of a picture for list tiles. See [`assets::thumbnail`].
    pub fn read_thumbnail(&self, rel: &str) -> Result<Vec<u8>, StorageError> {
        assets::thumbnail(&self.root()?, rel)
    }

    /// Text kept beside a PDF under `assets/docs/` (pages separated by form
    /// feeds), written by an import that read the pages as pictures.
    pub fn read_document_text(&self, pdf_rel: &str) -> Result<Option<String>, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        assets::read_document_text(&open.root, pdf_rel)
    }

    /// Keeps text recovered for a run of a PDF's pages beside it. Not a
    /// change players can see, so the change counter is left alone.
    pub fn save_document_text(
        &self,
        pdf_rel: &str,
        first_page: usize,
        pages: &[String],
        page_count: usize,
    ) -> Result<String, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        assets::write_document_text(&open.root, pdf_rel, first_page, pages, page_count)
    }

    fn set_open(&self, root: PathBuf, meta: CampaignMeta) -> Result<(), StorageError> {
        // Old deletions go for good. A failure here must not stop the open.
        if let Err(err) = trash::prune(&root, chrono::Duration::days(trash::KEEP_DAYS)) {
            eprintln!("trash: could not prune {}: {err}", root.display());
        }
        let elements::Scan {
            entries,
            index,
            skipped,
        } = elements::scan(&root)?;
        let mut guard = self.lock()?;
        *guard = Some(OpenCampaign {
            skipped,
            fog_edits: HashMap::new(),
            devices: crate::table::players::DeviceRegistry::from_meta(&meta),
            root,
            meta,
            index,
            table_index: entries
                .into_iter()
                .map(|entry| (entry.summary.meta.id.clone(), entry))
                .collect(),
            seen: HashMap::new(),
        });
        drop(guard);
        if let Ok(mut sizes) = self.fog_sizes.lock() {
            sizes.clear();
        }
        self.bump_with(DiskChanges::everything());
        Ok(())
    }

    /// Takes a batch of paths the folder watcher saw change and works out
    /// which of them are edits made outside this window. The app's own writes
    /// are recognised by version and skipped. Updates the id index and the
    /// campaign metadata to match the disk, and bumps the change counter so
    /// players at the table see the new content too.
    pub fn apply_disk_changes(&self, paths: &[PathBuf]) -> Result<DiskChanges, StorageError> {
        let mut guard = self.lock()?;
        let Some(open) = guard.as_mut() else {
            return Ok(DiskChanges::default());
        };
        let mut changes = DiskChanges::default();
        let mut captured = false;
        let elements_dir = open.root.join(campaign::ELEMENTS_DIR);

        for path in paths {
            if let Some(note) = scenes::file_changes(open, path) {
                changes.merge(&note);
                continue;
            }
            if let Some(changed) = captures::file_changed(open, path) {
                captured |= changed;
                continue;
            }
            if let Some(note) = stash::file_changes(&open.root, path) {
                changes.merge(&note);
                continue;
            }
            if path == &open.root.join(campaign::CAMPAIGN_FILE) {
                // A half-synced or hand-broken file is ignored until it parses.
                if let Ok(meta) = campaign::open(&open.root)
                    && serde_json::to_value(&meta).ok() != serde_json::to_value(&open.meta).ok()
                {
                    open.devices = crate::table::players::DeviceRegistry::from_meta(&meta);
                    open.meta = meta;
                    changes.campaign_changed = true;
                }
                continue;
            }
            let is_element = path.starts_with(&elements_dir)
                && path.extension().and_then(|e| e.to_str()) == Some("md");
            if !is_element {
                if path.starts_with(open.root.join("assets")) {
                    changes.merge(&DiskChanges::scene_assets());
                    for (id, entry) in &mut open.table_index {
                        let fields = &entry.summary.meta.extra;
                        if fields
                            .get("image")
                            .and_then(serde_json::Value::as_str)
                            .is_some_and(|image| open.root.join(image) == *path)
                        {
                            entry.image_digest = fog::source_digest(&open.root, fields);
                            changes.list_changed = true;
                            if !changes.element_ids.contains(id) {
                                changes.element_ids.push(id.clone());
                            }
                        }
                    }
                }
                continue;
            }
            let element = match elements::read(&open.root, path) {
                Ok(element) => element,
                Err(StorageError::Io { source, .. })
                    if source.kind() != std::io::ErrorKind::NotFound =>
                {
                    continue;
                }
                Err(StorageError::InvalidFrontmatter { .. } | StorageError::Io { .. }) => {
                    // A deletion or partial external rewrite must withdraw the old
                    // publication until a valid file can be read at this path.
                    open.index.retain(|id, known| {
                        if known == path {
                            open.table_index.remove(id);
                            changes.list_changed = true;
                            false
                        } else {
                            true
                        }
                    });
                    open.seen.remove(path);
                    continue;
                }
                Err(other) => return Err(other),
            };
            if open.seen.get(path) == Some(&element.version)
                && open
                    .table_index
                    .get(&element.meta.id)
                    .is_some_and(|entry| entry.version == element.version)
            {
                continue;
            }
            open.seen.insert(path.clone(), element.version.clone());
            let id = element.meta.id.clone();
            // Sync tools can replace a file with a different element at the
            // same path. Both the public view and the ID index lose the old ID.
            if open.index.get(&id) != Some(path) {
                open.index.retain(|known_id, known_path| {
                    if known_path == path && known_id != &id {
                        open.table_index.remove(known_id);
                        changes.list_changed = true;
                        false
                    } else {
                        true
                    }
                });
            }
            changes.versions.insert(id.clone(), element.version.clone());
            match open.index.get(&id) {
                Some(known) if known == path => {}
                // The id already lives in another file that still exists (a
                // sync client's conflict copy): keep the original for now.
                Some(known) if known.is_file() => {
                    if let Some(entry) = open.table_index.get_mut(&id) {
                        entry.duplicate = true;
                    }
                    changes.list_changed = true;
                    continue;
                }
                _ => {
                    open.index.insert(id.clone(), path.clone());
                    changes.list_changed = true;
                }
            }
            open.table_index
                .insert(id.clone(), TableEntry::at(&open.root, &element));
            if !changes.element_ids.contains(&id) {
                changes.element_ids.push(id);
            }
        }
        drop(guard);
        if !changes.is_empty() {
            self.bump_with(changes.clone());
        }
        if captured {
            self.captures_changed();
            changes.captures_changed = true;
        }
        Ok(changes)
    }

    /// Whether a page's file is still there, even if it can't be read now.
    pub(crate) fn element_file_exists(&self, path: &str) -> bool {
        self.root().is_ok_and(|root| root.join(path).is_file())
    }

    /// The open campaign's folder, without holding the lock during file IO.
    fn root(&self) -> Result<PathBuf, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        Ok(open.root.clone())
    }

    fn lock(&self) -> Result<MutexGuard<'_, Option<OpenCampaign>>, StorageError> {
        self.inner.lock().map_err(|_| StorageError::Poisoned)
    }
}

/// File stem for assets belonging to an element: its Markdown file's stem,
/// or "map" when the element is unknown.
fn map_stem<'a>(index: &'a HashMap<String, PathBuf>, id: &str) -> &'a str {
    index
        .get(id)
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .unwrap_or("map")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unique temp folder that is removed when dropped.
    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "campaign-forge-test-{tag}-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TempRoot(dir)
        }

        fn path(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn full_round_trip_through_app_state() {
        let root = TempRoot::new("roundtrip");
        let state = AppState::default();

        // Nothing open yet.
        assert!(state.current_campaign().is_none());
        assert!(matches!(
            state.list_elements(),
            Err(StorageError::NoCampaignOpen)
        ));

        // Create a campaign and an element.
        let meta = state
            .create_campaign(
                root.path(),
                "  Test Campaign ".into(),
                Some("D&D 5e".into()),
            )
            .unwrap();
        assert_eq!(meta.name, "Test Campaign");
        assert_eq!(meta.system.as_deref(), Some("D&D 5e"));
        assert!(root.0.join("campaign.json").is_file());

        let created = state
            .create_element("Location", "The Rusty Tankard", None)
            .unwrap();
        assert_eq!(created.meta.kind, "location");
        assert_eq!(created.meta.path, "elements/location/the-rusty-tankard.md");
        assert_eq!(created.body, "# The Rusty Tankard\n");
        assert!(root.0.join(&created.meta.path).is_file());

        // Same name again gets a distinct file but a distinct id.
        let twin = state
            .create_element("location", "The Rusty Tankard", None)
            .unwrap();
        assert_ne!(twin.meta.id, created.meta.id);
        assert_eq!(twin.meta.path, "elements/location/the-rusty-tankard-2.md");

        // Save with new body and tags, then read it back from disk.
        let saved = state
            .save_element(SaveElementInput {
                id: created.meta.id.clone(),
                name: "The Rusty Tankard (renamed)".into(),
                tags: vec!["tavern".into(), " ".into(), "waterdeep".into()],
                body: "# Renamed\n\nA **dockside** tavern.\n".into(),
                extra: None,
                base_version: None,
            })
            .unwrap();
        assert_eq!(saved.meta.tags, vec!["tavern", "waterdeep"]);

        let read = state.read_element(&created.meta.id).unwrap();
        assert_eq!(read.meta.name, "The Rusty Tankard (renamed)");
        assert_eq!(read.body.trim(), "# Renamed\n\nA **dockside** tavern.");
        // File name is stable across renames; linking is by id.
        assert_eq!(read.meta.path, created.meta.path);

        // Listing sees both, sorted by kind then name.
        let listed = state.list_elements().unwrap();
        assert_eq!(listed.len(), 2);

        // Re-open from disk with a fresh state and confirm the index rebuilds.
        let fresh = AppState::default();
        let reopened = fresh.open_campaign(root.path()).unwrap();
        assert_eq!(reopened.id, meta.id);
        assert_eq!(fresh.list_elements().unwrap().len(), 2);
        assert!(fresh.read_element(&twin.meta.id).is_ok());

        // Delete and confirm it is gone from disk and from the index.
        fresh.delete_element(&twin.meta.id).unwrap();
        assert!(!root.0.join(&twin.meta.path).exists());
        assert!(matches!(
            fresh.read_element(&twin.meta.id),
            Err(StorageError::ElementNotFound(_))
        ));
        assert_eq!(fresh.list_elements().unwrap().len(), 1);

        // It went to the trash, not away: same id, and the list says where
        // it came from.
        let trashed = fresh.list_trash().unwrap();
        assert_eq!(trashed.len(), 1);
        assert_eq!(trashed[0].summary.meta.id, twin.meta.id);
        assert_eq!(trashed[0].deleted_from, twin.meta.path);
        assert_eq!(
            trashed[0].summary.meta.path,
            ".trash/location/the-rusty-tankard-2.md"
        );
        assert!(root.0.join(&trashed[0].summary.meta.path).is_file());
        assert!(!trashed[0].deleted_at.is_empty());
    }

    #[test]
    fn a_deleted_element_comes_back_whole_and_old_ones_are_pruned() {
        let root = TempRoot::new("trash");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Trash".into(), None)
            .unwrap();
        let inn = state
            .create_element("location", "The Rusty Tankard", None)
            .unwrap();
        let inn = state
            .save_element(SaveElementInput {
                id: inn.meta.id.clone(),
                name: inn.meta.name.clone(),
                tags: vec!["inn".into()],
                body: "# The Rusty Tankard\n\nA low-beamed inn.\n".into(),
                extra: Some(
                    serde_json::json!({ "shared": true })
                        .as_object()
                        .unwrap()
                        .clone(),
                ),
                base_version: None,
            })
            .unwrap();
        let session = state.create_element("session", "Session 1", None).unwrap();
        state
            .save_element(SaveElementInput {
                id: session.meta.id.clone(),
                name: "Session 1".into(),
                tags: Vec::new(),
                body: format!(
                    "# Session 1\n\nAt the [inn](cf://element/{}).\n",
                    inn.meta.id
                ),
                extra: None,
                base_version: None,
            })
            .unwrap();

        let before = state.read_element(&inn.meta.id).unwrap();

        // Deleted: out of the list and unreadable, but in the trash.
        state.delete_element(&inn.meta.id).unwrap();
        assert!(!root.0.join(&inn.meta.path).exists());
        assert!(matches!(
            state.read_element(&inn.meta.id),
            Err(StorageError::ElementNotFound(_))
        ));
        assert_eq!(state.list_elements().unwrap().len(), 1);
        assert_eq!(state.list_trash().unwrap().len(), 1);

        // Restored: the same file name, id, tags, fields and body, so the
        // session's link resolves again.
        let restored = state.restore_element(&inn.meta.id).unwrap();
        assert_eq!(restored.meta.id, inn.meta.id);
        assert_eq!(restored.meta.path, inn.meta.path);
        assert_eq!(restored.meta.tags, vec!["inn".to_owned()]);
        assert_eq!(restored.body, before.body);
        // Byte for byte the file it was.
        assert_eq!(restored.version, before.version);
        assert_eq!(
            restored.meta.extra.get("shared"),
            Some(&serde_json::Value::Bool(true))
        );
        assert!(!restored.meta.extra.contains_key("deletedAt"));
        assert!(!restored.meta.extra.contains_key("deletedFrom"));
        assert!(state.list_trash().unwrap().is_empty());
        assert!(!root.0.join(".trash").join("location").exists());
        assert!(state.read_element(&inn.meta.id).is_ok());
        assert_eq!(state.list_elements().unwrap().len(), 2);
        let session = state.read_element(&session.meta.id).unwrap();
        assert!(session.links.contains(&inn.meta.id));
        let on_disk = std::fs::read_to_string(root.0.join(&inn.meta.path)).unwrap();
        assert!(!on_disk.contains("deleted"));

        // An element that is not deleted cannot be restored.
        assert!(matches!(
            state.restore_element(&inn.meta.id),
            Err(StorageError::InvalidInput(_))
        ));

        // Purged: gone for good.
        state.delete_element(&session.meta.id).unwrap();
        state.purge_element(&session.meta.id).unwrap();
        assert!(state.list_trash().unwrap().is_empty());
        assert!(matches!(
            state.restore_element(&session.meta.id),
            Err(StorageError::ElementNotFound(_))
        ));

        // Aged past the keep window: pruned when the campaign is next opened.
        state.delete_element(&inn.meta.id).unwrap();
        let trashed = root
            .0
            .join(&state.list_trash().unwrap()[0].summary.meta.path);
        let metadata_path = trashed.with_extension("md.json");
        let mut metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&metadata_path).unwrap()).unwrap();
        metadata["deletedAt"] = "2000-01-01T00:00:00Z".into();
        std::fs::write(&metadata_path, serde_json::to_vec(&metadata).unwrap()).unwrap();
        let fresh = AppState::default();
        fresh.open_campaign(root.path()).unwrap();
        assert!(fresh.list_trash().unwrap().is_empty());
        assert!(!trashed.exists());
        assert!(!metadata_path.exists());
        assert_eq!(fresh.list_elements().unwrap().len(), 0);
    }

    #[test]
    fn trash_round_trip_preserves_edited_markdown_and_uses_its_actual_folder() {
        let root = TempRoot::new("trash-edited");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Trash".into(), None)
            .unwrap();
        let element = state.create_element("location", "Edited", None).unwrap();
        let original = root.0.join(&element.meta.path);
        let document = format!(
            "---\r\n# Handwritten comment\r\nid: {}\r\ntype: '../../outside/nested'\r\nname: Edited\r\ncreatedAt: 2026-01-01T00:00:00Z\r\nupdatedAt: 2026-01-01T00:00:00Z\r\ndeletedAt: 2000-01-01T00:00:00Z\r\ndeletedFrom: elements/custom/custom.md\r\n---\r\n\r\n# Preserve this\r\n\r\n",
            element.meta.id,
        );
        std::fs::write(&original, &document).unwrap();

        state.delete_element(&element.meta.id).unwrap();
        let trashed = state.list_trash().unwrap().pop().unwrap();
        assert_eq!(trashed.deleted_from, element.meta.path);
        assert_ne!(trashed.deleted_at, "2000-01-01T00:00:00Z");
        assert_eq!(trashed.summary.meta.path, ".trash/location/edited.md");
        assert_eq!(
            std::fs::read(root.0.join(&trashed.summary.meta.path)).unwrap(),
            document.as_bytes()
        );

        let restored = state.restore_element(&element.meta.id).unwrap();
        assert_eq!(restored.meta.path, element.meta.path);
        assert_eq!(restored.meta.kind, "../../outside/nested");
        assert_eq!(restored.meta.extra["deletedAt"], "2000-01-01T00:00:00Z");
        assert_eq!(
            restored.meta.extra["deletedFrom"],
            "elements/custom/custom.md"
        );
        assert_eq!(std::fs::read(&original).unwrap(), document.as_bytes());
        assert!(!root.0.join("outside").exists());

        // A file that now occupies the old location must never be overwritten.
        state.delete_element(&element.meta.id).unwrap();
        let other = state.create_element("location", "Edited", None).unwrap();
        let restored = state.restore_element(&element.meta.id).unwrap();
        assert_eq!(other.meta.path, element.meta.path);
        assert_eq!(restored.meta.path, "elements/location/edited-2.md");
        assert_eq!(
            std::fs::read(root.0.join(&restored.meta.path)).unwrap(),
            document.as_bytes()
        );
        assert_eq!(
            state.read_element(&other.meta.id).unwrap().version,
            other.version
        );
    }

    #[test]
    fn legacy_trash_restores_safely_and_removes_its_trash_fields() {
        let root = TempRoot::new("trash-legacy");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Trash".into(), None)
            .unwrap();
        let dir = root.0.join(".trash/location");

        for (id, from, expected) in [
            (
                "known",
                "elements/faction/written-by-hand.md",
                "elements/faction/written-by-hand.md",
            ),
            (
                "unsafe",
                "elements/../outside/unsafe.md",
                "elements/location/unsafe.md",
            ),
        ] {
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(format!("{id}.md"));
            let document = format!(
                "---\nid: {id}\ntype: '../../outside/nested'\nname: Legacy\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\ndeletedAt: 2026-01-01T00:00:00Z\ndeletedFrom: {from}\n---\n\nLegacy body.\n",
            );
            std::fs::write(path, document).unwrap();

            let trashed = state.list_trash().unwrap().pop().unwrap();
            assert_eq!(trashed.deleted_from, from);
            let restored = state.restore_element(id).unwrap();
            assert_eq!(restored.meta.path, expected);
            assert_eq!(restored.meta.kind, "../../outside/nested");
            assert!(!restored.meta.extra.contains_key("deletedAt"));
            assert!(!restored.meta.extra.contains_key("deletedFrom"));
            assert_eq!(restored.body.trim(), "Legacy body.");
        }
        assert!(!root.0.join("outside").exists());
    }

    #[test]
    fn duplicate_id_cannot_replace_a_private_page_on_delete() {
        let root = TempRoot::new("duplicate");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Copies".into(), None)
            .unwrap();
        let page = state.create_element("npc", "Mira", None).unwrap();
        let id = &page.meta.id;
        let original = root.0.join(&page.meta.path);
        let copy = original.with_file_name("mira-LAPTOP.md");
        let stale =
            std::fs::read_to_string(&original)
                .unwrap()
                .replacen("---\n", "---\nshared: true\n", 1);
        std::fs::write(&copy, &stale).unwrap();
        assert_eq!(
            elements::read(&root.0, &copy).unwrap().meta.extra["shared"],
            true
        );

        // The duplicate arrived after indexing. Neither copy should move.
        let error = state.delete_element(id).unwrap_err().to_string();
        assert!(error.contains("mira-LAPTOP.md"));
        assert!(original.is_file() && copy.is_file());
        assert!(state.list_trash().unwrap().is_empty());
        assert!(
            crate::table::share::shared_summaries(&state, None)
                .unwrap()
                .is_empty()
        );
        assert!(
            crate::table::share::shared_element(&state, id, None)
                .unwrap()
                .is_none()
        );

        std::fs::remove_file(&copy).unwrap();
        state.delete_element(id).unwrap();
        assert!(state.list_elements().unwrap().is_empty());
        std::fs::write(&copy, stale).unwrap();
        assert!(state.restore_element(id).is_err());
        std::fs::remove_file(&copy).unwrap();
        let restored = state.restore_element(id).unwrap();
        assert_eq!(restored.meta.id, *id);
        assert_eq!(restored.body.trim(), page.body.trim());
    }

    #[test]
    fn change_kind_moves_the_file_and_keeps_everything_else() {
        let root = TempRoot::new("changekind");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Kinds".into(), None)
            .unwrap();
        let extra: Extra = serde_json::from_str(r#"{"date":"2026-11-17","shared":true}"#).unwrap();
        let entry = state
            .create_element("journal", "Ambush at the ford", Some(extra))
            .unwrap();
        let saved = state
            .save_element(SaveElementInput {
                id: entry.meta.id.clone(),
                name: entry.meta.name.clone(),
                tags: vec!["fight".into()],
                body: "## Setup\n\nGoblins.\n".into(),
                extra: None,
                base_version: None,
            })
            .unwrap();

        for kind in ["encounter", "journal"] {
            assert!(matches!(
                state.change_element_kind(&entry.meta.id, kind, &entry.version),
                Err(StorageError::Conflict(_))
            ));
            let original = state.read_element(&entry.meta.id).unwrap();
            assert_eq!(original.version, saved.version);
            assert_eq!(original.meta.path, entry.meta.path);
        }
        let changed = state
            .change_element_kind(&entry.meta.id, "encounter", &saved.version)
            .unwrap();
        assert_eq!(changed.meta.id, entry.meta.id);
        assert_eq!(changed.meta.kind, "encounter");
        assert_eq!(
            changed.meta.path,
            "elements/encounter/ambush-at-the-ford.md"
        );
        assert_eq!(changed.meta.tags, vec!["fight".to_owned()]);
        assert_eq!(changed.meta.extra["date"], "2026-11-17");
        assert_eq!(changed.meta.extra["shared"], true);
        assert_eq!(changed.body.trim_start(), "## Setup\n\nGoblins.\n");
        assert!(!root.0.join(&entry.meta.path).exists());
        assert!(root.0.join(&changed.meta.path).is_file());

        // The index follows the file: reads and saves find it at the new path.
        let read = state.read_element(&entry.meta.id).unwrap();
        assert_eq!(read.meta.kind, "encounter");
        assert_eq!(read.version, changed.version);
        let listed = state.list_elements().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].meta.kind, "encounter");

        // Same kind again is a no-op that returns the element as it is.
        let again = state
            .change_element_kind(&entry.meta.id, "encounter", &changed.version)
            .unwrap();
        assert_eq!(again.version, changed.version);

        // A fresh scan agrees.
        let fresh = AppState::default();
        fresh.open_campaign(root.path()).unwrap();
        assert_eq!(fresh.list_elements().unwrap()[0].meta.kind, "encounter");

        // A file dragged into a kind's folder by hand still says the old
        // kind. Fixing it keeps the file where it is, under its own name.
        let dragged = state.create_element("journal", "Dragged", None).unwrap();
        let from = root.0.join(&dragged.meta.path);
        let to = root.0.join("elements/encounter/dragged.md");
        std::fs::rename(&from, &to).unwrap();
        let rescanned = AppState::default();
        rescanned.open_campaign(root.path()).unwrap();
        let fixed = rescanned
            .change_element_kind(&dragged.meta.id, "encounter", &dragged.version)
            .unwrap();
        assert_eq!(fixed.meta.kind, "encounter");
        assert_eq!(fixed.meta.path, "elements/encounter/dragged.md");
        assert!(!root.0.join("elements/encounter/dragged-2.md").exists());
        assert_eq!(
            rescanned.read_element(&dragged.meta.id).unwrap().meta.kind,
            "encounter"
        );
    }

    #[test]
    fn create_refuses_existing_campaign_and_open_refuses_plain_folder() {
        let root = TempRoot::new("guards");
        let state = AppState::default();

        assert!(matches!(
            state.open_campaign(root.path()),
            Err(StorageError::NotACampaign(_))
        ));

        state
            .create_campaign(root.path(), "One".into(), None)
            .unwrap();
        assert!(matches!(
            AppState::default().create_campaign(root.path(), "Two".into(), None),
            Err(StorageError::AlreadyACampaign(_))
        ));
    }

    #[test]
    fn extra_fields_round_trip_and_reserved_keys_are_stripped() {
        let root = TempRoot::new("extra");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Extra".into(), None)
            .unwrap();

        let initial: Extra = serde_json::from_str(
            r#"{"arc":"arc-1","number":3,"status":"planned","name":"EVIL","type":"EVIL"}"#,
        )
        .unwrap();
        let created = state
            .create_element("session", "Session 3", Some(initial))
            .unwrap();
        assert_eq!(created.meta.name, "Session 3");
        assert_eq!(created.meta.kind, "session");
        assert_eq!(created.meta.extra["arc"], "arc-1");
        assert_eq!(created.meta.extra["number"], 3);
        assert!(!created.meta.extra.contains_key("name"));
        assert!(!created.meta.extra.contains_key("type"));

        // Save without `extra` keeps the fields; save with `extra` replaces them.
        let kept = state
            .save_element(SaveElementInput {
                id: created.meta.id.clone(),
                name: "Session 3".into(),
                tags: vec![],
                body: "notes".into(),
                extra: None,
                base_version: None,
            })
            .unwrap();
        assert_eq!(kept.meta.extra["status"], "planned");

        let replaced: Extra = serde_json::from_str(
            r#"{"arc":"arc-1","number":3,"status":"played","beats":[{"id":"b1","title":"Arrive","role":"beat","done":true,"notes":""}]}"#,
        )
        .unwrap();
        state
            .save_element(SaveElementInput {
                id: created.meta.id.clone(),
                name: "Session 3".into(),
                tags: vec![],
                body: "notes".into(),
                extra: Some(replaced),
                base_version: None,
            })
            .unwrap();

        // Reopen from disk: structured fields survive the YAML round trip.
        let fresh = AppState::default();
        fresh.open_campaign(root.path()).unwrap();
        let read = fresh.read_element(&created.meta.id).unwrap();
        assert_eq!(read.meta.extra["status"], "played");
        assert_eq!(read.meta.extra["beats"][0]["title"], "Arrive");
        assert_eq!(read.meta.extra["beats"][0]["done"], true);
        assert_eq!(read.meta.extra["number"], 3);
        let listed = fresh.list_elements().unwrap();
        assert_eq!(listed[0].meta.extra["arc"], "arc-1");
    }

    #[test]
    fn plugin_audiences_are_saved_in_the_campaign_file() {
        use plugins::Audience;
        use serde_json::json;

        let root = TempRoot::new("plugins");
        let state = AppState::default();
        assert!(state.list_plugins().is_err());
        state
            .create_campaign(root.path(), "Plugins".into(), None)
            .unwrap();
        assert!(
            state
                .list_plugins()
                .unwrap()
                .iter()
                .all(|p| p.audience == Audience::Off)
        );

        // Another setting, and a plugin only a newer version knows.
        let mut other = Extra::new();
        other.insert("calendar".into(), json!({"days": 30}));
        other.insert("plugins".into(), json!({"from-the-future": "gm"}));
        state.update_campaign(None, None, Some(other)).unwrap();

        let campaign = state.current_campaign().unwrap().id;
        let before = state.version();
        let listed = state
            .set_plugin_audience(&campaign, "dice-tray", Audience::Players)
            .unwrap();
        assert_eq!(listed[0].id, "dice-tray");
        assert_eq!(listed[0].audience, Audience::Players);
        // Seated players hear of it: the change counter moved.
        assert!(state.version() > before);

        // It is in the file the GM can open, beside what was already there.
        let file = std::fs::read_to_string(root.0.join("campaign.json")).unwrap();
        let on_disk: serde_json::Value = serde_json::from_str(&file).unwrap();
        assert_eq!(
            on_disk["plugins"],
            json!({"from-the-future": "gm", "dice-tray": "players"})
        );
        assert_eq!(on_disk["calendar"], json!({"days": 30}));

        // A hand edit on disk is picked up, not overwritten from memory.
        std::fs::write(
            root.0.join("campaign.json"),
            file.replace(
                "\"from-the-future\": \"gm\"",
                "\"from-the-future\": \"off\"",
            ),
        )
        .unwrap();
        state
            .set_plugin_audience(&campaign, "dice-tray", Audience::Gm)
            .unwrap();
        let reopened = AppState::default();
        reopened.open_campaign(root.path()).unwrap();
        let extra = reopened.current_campaign().unwrap().extra;
        assert_eq!(
            extra["plugins"],
            json!({"from-the-future": "off", "dice-tray": "gm"})
        );
        assert_eq!(reopened.list_plugins().unwrap()[0].audience, Audience::Gm);

        assert!(
            state
                .set_plugin_audience(&campaign, "no-such-plugin", Audience::Everyone)
                .is_err()
        );

        // A choice made for this campaign never lands in one opened since.
        let other_root = TempRoot::new("plugins-other");
        state
            .create_campaign(other_root.path(), "Other".into(), None)
            .unwrap();
        let untouched = std::fs::read_to_string(other_root.0.join("campaign.json")).unwrap();
        assert!(
            state
                .set_plugin_audience(&campaign, "dice-tray", Audience::Everyone)
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(other_root.0.join("campaign.json")).unwrap(),
            untouched
        );
        assert!(
            state
                .list_plugins()
                .unwrap()
                .iter()
                .all(|p| p.audience == Audience::Off)
        );
    }

    #[test]
    fn settings_patches_check_only_changed_keys_and_preserve_registry() {
        use crate::table::players::{self, PlayerDevice};
        use serde_json::json;

        let root = TempRoot::new("settings-patch");
        let state = AppState::default();
        let initial = state
            .create_campaign(root.path(), "Settings".into(), None)
            .unwrap();
        let patch = |expected, extra| {
            state.patch_campaign(
                serde_json::from_value(json!({
                    "campaignId": initial.id, "expected": expected, "extra": extra,
                }))
                .unwrap(),
            )
        };
        patch(
            json!({"calendar":null, "custom":null, "gmName":null, "looseEnds":null}),
            json!({"calendar":{"days":30}, "custom":42, "gmName":"Mira",
                "looseEnds":{"future":true, "dismissed":{"new-rule":{"x":1}}}}),
        )
        .unwrap();
        let device = |fingerprint: &str| PlayerDevice {
            fingerprint: fingerprint.into(),
            public_key: "test".into(),
            label: String::new(),
            added_at: String::new(),
            player_app: false,
        };
        let mira = players::bind_device(&state, None, "Mira", device("A")).unwrap();
        let stale = state.current_campaign().unwrap().extra["players"].clone();
        players::bind_device(&state, Some(&mira.id), "Mira", device("B")).unwrap();
        players::touch(&state, &mira.id).unwrap();
        // A second GM who opened the campaign before either write changes
        // travel without needing to know the newer calendar or pairings.
        patch(json!({"travel":null}), json!({"travel":{"pace":4}})).unwrap();
        patch(json!({"gmName":"Mira"}), json!({"gmName":null})).unwrap();
        assert!(patch(json!({"players":stale}), json!({"players":[]})).is_err());
        assert!(patch(json!({"calendar":null}), json!({"calendar":null})).is_err());
        // The app tries a small edit again when it recognises this refusal.
        let types = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/types.ts"));
        let words = types
            .split_once("const SETTING_CHANGED = \"")
            .and_then(|(_, rest)| rest.split_once('"'))
            .unwrap()
            .0;
        let refusal = patch(json!({"travel":null}), json!({"travel":{}})).unwrap_err();
        assert!(!words.is_empty() && refusal.to_string().contains(words));
        assert!(patch(json!({}), json!({"players":[]})).is_err());
        let fresh = AppState::default();
        let reopened = fresh.open_campaign(root.path()).unwrap();
        assert_eq!(reopened.extra["calendar"]["days"], 30);
        assert_eq!(reopened.extra["travel"]["pace"], 4);
        assert_eq!(reopened.extra["custom"], 42);
        // The app that does not know a setting still keeps every key in it.
        assert_eq!(
            reopened.extra["looseEnds"],
            json!({"future":true, "dismissed":{"new-rule":{"x":1}}})
        );
        assert!(!reopened.extra.contains_key("gmName"));
        for fingerprint in ["A", "B"] {
            assert_eq!(
                fresh.paired_identity(fingerprint, &mira.id),
                Some(("Mira".into(), false))
            );
        }
    }

    #[test]
    fn a_player_sitting_down_does_not_refuse_an_edit_to_the_players() {
        use crate::table::players::{self, PlayerDevice};
        use serde_json::json;

        let root = TempRoot::new("players-seen");
        let state = AppState::default();
        let campaign = state
            .create_campaign(root.path(), "Seen".into(), None)
            .unwrap();
        let device = |fingerprint: &str| PlayerDevice {
            fingerprint: fingerprint.into(),
            public_key: "test".into(),
            label: String::new(),
            added_at: String::new(),
            player_app: false,
        };
        let listed = || state.current_campaign().unwrap().extra["players"].clone();
        let save = |expected: &serde_json::Value, players: &serde_json::Value| {
            state.patch_campaign(
                serde_json::from_value(json!({
                    "campaignId": campaign.id,
                    "expected": {"players": expected}, "extra": {"players": players},
                }))
                .unwrap(),
            )
        };
        let mira = players::bind_device(&state, None, "Mira", device("A")).unwrap();
        // What the GM's window read some days before Mira came back.
        let mut shown = listed();
        shown[0]["lastSeen"] = json!("2026-01-01T00:00:00Z");
        players::save(
            &state,
            &serde_json::from_value::<Vec<_>>(shown.clone()).unwrap(),
        )
        .unwrap();
        players::touch(&state, &mira.id).unwrap();
        let seen = listed()[0]["lastSeen"].clone();
        assert_ne!(seen, shown[0]["lastSeen"]);

        let mut promoted = shown.clone();
        promoted[0]["gm"] = json!(true);
        save(&shown, &promoted).unwrap();
        assert_eq!(listed()[0]["gm"], true);
        // The older list does not turn the clock back.
        assert_eq!(listed()[0]["lastSeen"], seen);

        // Another GM's change to the same players is still protected.
        let mut other = listed();
        other[0]["gm"] = json!(false);
        save(&listed(), &other).unwrap();
        assert!(save(&promoted, &json!([])).is_err());
        let before = listed();
        players::bind_device(&state, Some(&mira.id), "Mira", device("B")).unwrap();
        assert!(save(&before, &promoted).is_err());
        assert_eq!(listed()[0]["devices"].as_array().unwrap().len(), 2);
        assert_eq!(listed()[0]["gm"], false);
    }

    #[test]
    fn a_player_with_only_the_phone_app_cannot_be_made_a_gm() {
        use crate::table::players::{self, PlayerDevice};
        use serde_json::json;

        let root = TempRoot::new("players-app");
        let state = AppState::default();
        let campaign = state
            .create_campaign(root.path(), "App".into(), None)
            .unwrap();
        let device = |fingerprint: &str| PlayerDevice {
            fingerprint: fingerprint.into(),
            public_key: "test".into(),
            label: String::new(),
            added_at: String::new(),
            player_app: false,
        };
        let listed = || state.current_campaign().unwrap().extra["players"].clone();
        let set_gm = |shown: serde_json::Value, gm: bool| {
            let mut next = shown.clone();
            next[0]["gm"] = json!(gm);
            state.patch_campaign(
                serde_json::from_value(json!({
                    "campaignId": campaign.id,
                    "expected": {"players": shown}, "extra": {"players": next},
                }))
                .unwrap(),
            )
        };
        let mira = players::bind_device(&state, None, "Mira", device("phone")).unwrap();
        // A window that has not heard yet that this device is the app.
        let shown = listed();
        players::mark_player_app(&state, "phone").unwrap();
        let refusal = set_gm(shown, true).unwrap_err().to_string();
        assert!(refusal.contains("phone app"), "{refusal}");
        assert_eq!(listed()[0]["gm"], false);

        players::bind_device(&state, Some(&mira.id), "Mira", device("laptop")).unwrap();
        set_gm(listed(), true).unwrap();
        assert_eq!(listed()[0]["gm"], true);
        assert_eq!(listed()[0]["devices"][0]["playerApp"], true);
        assert!(listed()[0]["devices"][1].get("playerApp").is_none());
        set_gm(listed(), false).unwrap();
        assert_eq!(listed()[0]["gm"], false);
    }

    #[test]
    fn campaign_settings_round_trip() {
        let root = TempRoot::new("settings");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Settings".into(), None)
            .unwrap();

        let extra: Extra = serde_json::from_str(
            r#"{"calendar":{"name":"Harptos","months":[{"name":"Hammer","days":30}]},"name":"EVIL"}"#,
        )
        .unwrap();
        let updated = state
            .update_campaign(None, Some(Some("Daggerheart".into())), Some(extra))
            .unwrap();
        assert_eq!(updated.name, "Settings");
        assert_eq!(updated.system.as_deref(), Some("Daggerheart"));
        assert_eq!(updated.extra["calendar"]["name"], "Harptos");
        assert!(!updated.extra.contains_key("name"));

        let fresh = AppState::default();
        let reopened = fresh.open_campaign(root.path()).unwrap();
        assert_eq!(reopened.extra["calendar"]["months"][0]["days"], 30);
        assert_eq!(reopened.system.as_deref(), Some("Daggerheart"));

        // Clearing the system.
        let cleared = fresh.update_campaign(None, Some(None), None).unwrap();
        assert!(cleared.system.is_none());
        assert_eq!(cleared.extra["calendar"]["name"], "Harptos");
    }

    #[test]
    fn scan_skips_stray_markdown_without_frontmatter() {
        let root = TempRoot::new("stray");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Stray".into(), None)
            .unwrap();
        state.create_element("lore", "Real", None).unwrap();

        let stray_dir = root.0.join("elements").join("lore");
        std::fs::write(stray_dir.join("notes.md"), "# just notes\n").unwrap();

        let listed = state.list_elements().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].meta.name, "Real");
    }

    #[test]
    fn a_large_campaign_is_read_in_order_and_an_unreadable_page_is_left_out() {
        let root = TempRoot::new("large");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Large".into(), None)
            .unwrap();
        let page = state.create_element("lore", "Page", None).unwrap();
        let text = std::fs::read_to_string(root.0.join(&page.meta.path)).unwrap();
        let lore = root.0.join("elements").join("lore");
        std::fs::remove_file(root.0.join(&page.meta.path)).unwrap();
        // More pages than one batch, with a stray file between them.
        let names: Vec<_> = (0..300).map(|n| format!("page-{n:03}")).collect();
        for name in &names {
            let text = text.replace(&page.meta.id, name);
            std::fs::write(lore.join(name).with_extension("md"), text).unwrap();
        }
        std::fs::write(lore.join("page-100-notes.md"), "# just notes\n").unwrap();
        let visit = || {
            let mut seen = vec![];
            elements::visit(&root.0, |path, element| {
                assert_eq!(path, lore.join(&element.meta.id).with_extension("md"));
                seen.push(element.meta.id);
                Ok(())
            })
            .map(|()| seen)
        };
        assert_eq!(visit().unwrap(), names);

        // Text that is not UTF-8 is left out and named, not taken for a
        // page that is gone, and the pages after it are still read.
        std::fs::write(lore.join("page-270.md"), [0xff, 0xfe]).unwrap();
        let rest: Vec<_> = names.iter().filter(|n| *n != "page-270").cloned().collect();
        assert_eq!(visit().unwrap(), rest);
        let skipped = elements::visit_reporting(&root.0, |_, _| Ok(())).unwrap();
        assert_eq!(skipped.files.len(), 1);
        assert_eq!(skipped.files[0].path, "elements/lore/page-270.md");
        assert!(skipped.copies.is_empty());
    }

    /// Holds a file so that reading it fails, as a sync tool or a virus
    /// scanner can. `None` where that cannot be arranged (running as root).
    #[allow(dead_code)]
    struct Unreadable(Option<std::fs::File>, PathBuf);

    impl Unreadable {
        fn new(path: &Path) -> Option<Self> {
            #[cfg(windows)]
            let held = {
                use std::os::windows::fs::OpenOptionsExt;
                // No sharing: every other open fails until this one closes.
                let file = std::fs::OpenOptions::new()
                    .read(true)
                    .share_mode(0)
                    .open(path)
                    .unwrap();
                Some(file)
            };
            #[cfg(unix)]
            let held = {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
                None
            };
            let guard = Unreadable(held, path.to_path_buf());
            std::fs::read(path).is_err().then_some(guard)
        }
    }

    impl Drop for Unreadable {
        fn drop(&mut self) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&self.1, std::fs::Permissions::from_mode(0o600));
            }
        }
    }

    #[test]
    fn files_that_cannot_be_read_are_left_out_reported_and_never_touched() {
        let root = TempRoot::new("skipped");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Skipped".into(), None)
            .unwrap();
        let real = state.create_element("lore", "Real", None).unwrap();
        let text = std::fs::read_to_string(root.0.join(&real.meta.path)).unwrap();
        let lore = root.0.join("elements").join("lore");

        // Latin-1 from another editor, a page something else holds open, a
        // header that no longer parses, and plain notes that never were a page.
        let latin = lore.join("caf\u{e9}.md");
        let latin_bytes = b"---\nid: x\nname: Caf\xe9\n---\nBody\n".to_vec();
        std::fs::write(&latin, &latin_bytes).unwrap();
        let locked = lore.join("locked.md");
        let locked_text = text.replace(&real.meta.id, "locked-id");
        std::fs::write(&locked, &locked_text).unwrap();
        let broken = lore.join("broken.md");
        let broken_text = "---\nid: [unclosed\n---\nBody\n";
        std::fs::write(&broken, broken_text).unwrap();
        std::fs::write(lore.join("notes.md"), "# just notes\n").unwrap();
        let hold = Unreadable::new(&locked);

        // The campaign still opens, lists and searches its good pages.
        let reopened = AppState::default();
        reopened.open_campaign(root.path()).unwrap();
        for state in [&state, &reopened] {
            let listed = state.list_elements().unwrap();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].meta.id, real.meta.id);
            assert_eq!(state.search_elements("Real", 10).unwrap().len(), 1);

            let skipped = state.skipped_files().unwrap();
            let mut expected = vec!["elements/lore/broken.md", "elements/lore/caf\u{e9}.md"];
            if hold.is_some() {
                expected.push("elements/lore/locked.md");
            }
            let paths: Vec<_> = skipped.iter().map(|file| file.path.as_str()).collect();
            assert_eq!(paths, expected);
            assert!(skipped.iter().all(|file| !file.reason.is_empty()));
            assert!(skipped[1].reason.contains("UTF-8"));

            // Nothing a player can be sent knows about them.
            let mut live = vec![];
            state
                .visit_live_elements(|page| live.push(page.meta.id))
                .unwrap();
            assert_eq!(live, std::slice::from_ref(&real.meta.id));
            let table = state.table_entries().unwrap();
            assert_eq!(table.len(), 1);
            assert_eq!(table[0].summary.meta.id, real.meta.id);
            assert!(state.read_element("locked-id").is_err());
        }

        // A new page of the same name takes another file, and the trash
        // round trip of a good page leaves the others as they were.
        let twin = state.create_element("lore", "Broken", None).unwrap();
        assert_ne!(root.0.join(&twin.meta.path), broken);
        state.delete_element(&twin.meta.id).unwrap();
        state.restore_element(&twin.meta.id).unwrap();
        drop(hold);
        assert_eq!(std::fs::read(&latin).unwrap(), latin_bytes);
        assert_eq!(std::fs::read_to_string(&locked).unwrap(), locked_text);
        assert_eq!(std::fs::read_to_string(&broken).unwrap(), broken_text);

        // Once it can be read again the page is back and off the list.
        assert_eq!(state.list_elements().unwrap().len(), 3);
        let paths: Vec<_> = state
            .skipped_files()
            .unwrap()
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert_eq!(
            paths,
            ["elements/lore/broken.md", "elements/lore/caf\u{e9}.md"]
        );
    }

    fn save_input(element: &Element, body: &str, base: Option<&str>) -> SaveElementInput {
        SaveElementInput {
            id: element.meta.id.clone(),
            name: element.meta.name.clone(),
            tags: vec![],
            body: body.into(),
            extra: None,
            base_version: base.map(str::to_owned),
        }
    }

    #[test]
    fn save_refuses_when_file_changed_since_it_was_loaded() {
        let root = TempRoot::new("conflict");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Conflict".into(), None)
            .unwrap();
        let created = state.create_element("npc", "Mira", None).unwrap();

        // Saving on top of the version we hold works and moves the version on.
        let first = state
            .save_element(save_input(&created, "one", Some(&created.version)))
            .unwrap();
        assert_ne!(first.version, created.version);
        assert_eq!(
            state.read_element(&created.meta.id).unwrap().version,
            first.version
        );

        // Another device rewrites the file behind our back.
        let file = root.0.join(&created.meta.path);
        let text = std::fs::read_to_string(&file).unwrap();
        std::fs::write(&file, text.replace("one", "theirs")).unwrap();

        assert!(matches!(
            state.save_element(save_input(&created, "mine", Some(&first.version))),
            Err(StorageError::Conflict(_))
        ));
        assert!(std::fs::read_to_string(&file).unwrap().contains("theirs"));

        // No base version means "overwrite", which is what "keep mine" does.
        state
            .save_element(save_input(&created, "mine", None))
            .unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains("mine"));
    }

    #[test]
    fn missed_unshare_withdraws_summaries_and_assets_without_a_watcher_event() {
        use crate::table::share::{shared_asset_paths, shared_element, shared_summaries};
        let root = TempRoot::new("missed-unshare");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Watch".into(), None)
            .unwrap();
        let item = state
            .create_element(
                "npc",
                "Harbor",
                Some(
                    serde_json::from_value(
                        serde_json::json!({"shared": true, "portrait":"images/public.png"}),
                    )
                    .unwrap(),
                ),
            )
            .unwrap();
        let path = root.0.join(&item.meta.path);
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, text.replace("shared: true", "shared: false")).unwrap();
        let before = state.version();
        assert!(shared_asset_paths(&state, None).unwrap().is_empty());
        assert!(state.version() > before);
        assert!(shared_summaries(&state, None).unwrap().is_empty());
        assert!(
            shared_element(&state, &item.meta.id, None)
                .unwrap()
                .is_none()
        );
        let after = state.version();
        state.refresh_table().unwrap();
        assert_eq!(state.version(), after);
        // Invalid UTF-8 is a non-NotFound I/O error on every platform.
        std::fs::write(&path, [0xff]).unwrap();
        assert!(state.apply_disk_changes(&[path]).unwrap().is_empty());
        assert_eq!(state.table_entries().unwrap().len(), 1);
    }

    #[test]
    fn replaced_handout_withdraws_its_old_identity() {
        let root = TempRoot::new("replace-id");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Watch".into(), None)
            .unwrap();
        let handout = state
            .create_element(
                "location",
                "Harbor",
                Some(serde_json::from_value(serde_json::json!({"shared": true})).unwrap()),
            )
            .unwrap();
        let file = root.0.join(&handout.meta.path);
        let original = std::fs::read_to_string(&file).unwrap();
        std::fs::write(&file, original.replace(&handout.meta.id, "replacement")).unwrap();
        state
            .apply_disk_changes(std::slice::from_ref(&file))
            .unwrap();
        let entries = state.table_entries().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].summary.meta.id, "replacement");
        assert!(state.read_element(&handout.meta.id).is_err());
        std::fs::write(&file, "incomplete frontmatter").unwrap();
        state
            .apply_disk_changes(std::slice::from_ref(&file))
            .unwrap();
        assert!(state.table_entries().unwrap().is_empty());
        std::fs::write(&file, original).unwrap();
        state.apply_disk_changes(&[file]).unwrap();
        assert_eq!(
            state.table_entries().unwrap()[0].summary.meta.id,
            handout.meta.id
        );
    }

    #[test]
    fn disk_changes_skip_own_writes_and_report_outside_ones() {
        let root = TempRoot::new("watch");
        let state = AppState::default();
        state
            .create_campaign(root.path(), "Watch".into(), None)
            .unwrap();
        let created = state.create_element("npc", "Mira", None).unwrap();
        let file = root.0.join(&created.meta.path);
        let saved = state
            .save_element(save_input(&created, "ours", Some(&created.version)))
            .unwrap();

        // Our own create and save: nothing to report.
        assert!(
            state
                .apply_disk_changes(std::slice::from_ref(&file))
                .unwrap()
                .is_empty()
        );

        // An outside edit is reported once, then remembered.
        let text = std::fs::read_to_string(&file).unwrap();
        std::fs::write(&file, text.replace("ours", "synced")).unwrap();
        let changes = state
            .apply_disk_changes(std::slice::from_ref(&file))
            .unwrap();
        assert_eq!(changes.element_ids, vec![created.meta.id.clone()]);
        assert!(!changes.list_changed);
        assert!(
            state
                .apply_disk_changes(std::slice::from_ref(&file))
                .unwrap()
                .is_empty()
        );

        // A player's sheet edit at the table is reported to the GM's window.
        let latest = state.read_element(&created.meta.id).unwrap();
        assert_ne!(latest.version, saved.version);
        state
            .save_element_unseen(save_input(&latest, "player", Some(&latest.version)))
            .unwrap();
        let changes = state
            .apply_disk_changes(std::slice::from_ref(&file))
            .unwrap();
        assert_eq!(changes.element_ids, vec![created.meta.id.clone()]);

        // A new file from another device joins the index.
        let other = root.0.join("elements").join("npc").join("bran.md");
        std::fs::write(
            &other,
            "---\nid: bran-1\ntype: npc\nname: Bran\ncreatedAt: x\nupdatedAt: x\n---\n# Bran\n",
        )
        .unwrap();
        let changes = state
            .apply_disk_changes(std::slice::from_ref(&other))
            .unwrap();
        assert!(changes.list_changed);
        assert!(state.read_element("bran-1").is_ok());

        // A conflict copy with the same id does not take over the original.
        let copy = root.0.join("elements").join("npc").join("mira (1).md");
        std::fs::copy(&file, &copy).unwrap();
        state
            .apply_disk_changes(std::slice::from_ref(&copy))
            .unwrap();
        assert_eq!(
            state.read_element(&created.meta.id).unwrap().meta.path,
            created.meta.path
        );
        let listed = state.list_elements().unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(
            state.read_element(&created.meta.id).unwrap().meta.path,
            created.meta.path
        );

        // Deleted on another device: dropped from the index.
        std::fs::remove_file(&other).unwrap();
        assert!(state.apply_disk_changes(&[other]).unwrap().list_changed);
        assert!(state.read_element("bran-1").is_err());

        // campaign.json edited elsewhere is picked up; our own update is not.
        state
            .update_campaign(Some("Renamed".into()), None, None)
            .unwrap();
        let meta_file = root.0.join("campaign.json");
        assert!(
            state
                .apply_disk_changes(std::slice::from_ref(&meta_file))
                .unwrap()
                .is_empty()
        );
        let text = std::fs::read_to_string(&meta_file).unwrap();
        std::fs::write(&meta_file, text.replace("Renamed", "Synced")).unwrap();
        assert!(
            state
                .apply_disk_changes(&[meta_file])
                .unwrap()
                .campaign_changed
        );
        assert_eq!(state.current_campaign().unwrap().name, "Synced");
    }

    #[test]
    fn two_gms_edits_and_a_hand_edit_to_the_agreed_list_all_survive() {
        use super::safety::{List, SafetyEdit};
        use serde_json::json;
        let root = tempfile::tempdir().unwrap();
        let state = AppState::default();
        assert!(state.table_safety().is_err());
        state
            .create_campaign(
                root.path().to_string_lossy().into_owned(),
                "Safety".into(),
                None,
            )
            .unwrap();
        let campaign = state.current_campaign().unwrap();
        let id = campaign.id.as_str();
        assert!(state.table_safety().unwrap().pause, "on by default");
        let add = |text: String| {
            state
                .edit_table_safety(
                    id,
                    &SafetyEdit::Add {
                        list: List::Lines,
                        text,
                    },
                )
                .unwrap()
        };
        add("One".into());

        // Written in a text editor, before the watcher has noticed.
        let path = std::path::Path::new(&campaign.path).join("campaign.json");
        let mut file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        file["tableSafety"]["later"] = json!({"from": "the future"});
        file["tableSafety"]["veils"] =
            json!([{"id": "6d0f2c1e-8a44-4b0e-9a53-0b7f3f3a1c22", "text": "Two", "by": 1}, 7]);
        std::fs::write(&path, file.to_string()).unwrap();

        std::thread::scope(|scope| {
            for n in 0..8 {
                let add = &add;
                scope.spawn(move || add(format!("Line {n}")));
            }
        });
        let now = state.table_safety().unwrap();
        assert_eq!(now.lines.len(), 9);
        assert_eq!(now.veils.len(), 1);
        assert_eq!(now.unreadable, 1);
        let file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(file["tableSafety"]["later"]["from"], "the future");
        assert_eq!(file["tableSafety"]["veils"][0]["by"], 1);
        assert_eq!(file["tableSafety"]["veils"][1], 7);

        // Meant for a campaign that is no longer the open one.
        let before = std::fs::read(&path).unwrap();
        assert!(
            state
                .edit_table_safety("another", &SafetyEdit::Pause { on: false })
                .is_err()
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
