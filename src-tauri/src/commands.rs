//! Tauri commands exposed to the frontend. Each one is a thin wrapper over
//! the storage layer; keep logic out of here so it stays testable in Rust.

use std::path::Path;

use base64::prelude::*;
use tauri::{AppHandle, State};

use crate::pdf::{self, PdfText};
use crate::storage::plugins::{Audience, PluginSetting};
use crate::storage::safety::{SafetyEdit, SafetySettings};
use crate::storage::stash::{Give, Settle as SettleClaim, StashEdit};
use crate::storage::{
    AppState, CampaignMeta, CampaignPatch, Capture, CaptureList, CaptureRef, ClockDecision,
    ClockOutcome, Conversation, ConversationSummary, Element, ElementSummary, Extra, ImportKind,
    ImportedDocument, ImportedImage, MAX_IMAGE_BYTES, NewCapture, PreparedSort, SaveElementInput,
    SearchHit, Settle, SkippedFile, StashError, StashView, StorageError, TrashedElement,
};
use crate::table::share;
use crate::watcher::FolderWatch;

type CommandResult<T> = Result<T, String>;

#[cfg(desktop)]
mod upgrade;

fn to_command_error(err: StorageError) -> String {
    err.to_string()
}

#[tauri::command]
pub fn create_campaign(
    app: AppHandle,
    state: State<'_, AppState>,
    watch: State<'_, FolderWatch>,
    path: String,
    name: String,
    system: Option<String>,
) -> CommandResult<CampaignMeta> {
    let meta = state
        .create_campaign(path, name, system)
        .map_err(to_command_error)?;
    watch.start(&app, Path::new(&meta.path));
    Ok(meta)
}

#[tauri::command]
pub async fn open_campaign(app: AppHandle, path: String) -> CommandResult<CampaignMeta> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        #[cfg(desktop)]
        let meta = upgrade::open(&app, &state, path)?;
        #[cfg(not(desktop))]
        let meta = state.open_campaign(path).map_err(to_command_error)?;
        app.state::<FolderWatch>()
            .start(&app, Path::new(&meta.path));
        Ok(meta)
    })
    .await
    .map_err(|e| format!("Opening the campaign was interrupted: {e}"))?
}

#[cfg(desktop)]
#[tauri::command]
pub async fn backup_campaign(app: AppHandle) -> CommandResult<Option<String>> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;

    // The desktop host chooses a destination. No path comes from the webview
    // and this command isn't available through the remote GM dispatcher.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let campaign = state.current_campaign().ok_or("No campaign is open")?;
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Back up campaign")
            .add_filter("ZIP archive", &["zip"])
            .set_file_name(campaign.backup_file_name())
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = file.into_path().map_err(|e| e.to_string())?;
        if path.extension().is_none() {
            path.set_extension("zip");
        }
        state
            .backup_campaign(&campaign, &path)
            .map_err(to_command_error)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| format!("Backup was interrupted: {e}"))?
}

#[cfg(mobile)]
#[tauri::command]
pub fn backup_campaign() -> CommandResult<Option<String>> {
    Err("Back up on the computer that holds the campaign.".into())
}

/// For each path, whether a campaign still lives there. Aligned with the
/// input so the welcome screen can flag moved or deleted folders.
#[tauri::command]
pub fn probe_campaigns(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .map(|p| crate::storage::campaign_exists(p))
        .collect()
}

#[tauri::command]
pub fn get_campaign(state: State<'_, AppState>) -> CommandResult<Option<CampaignMeta>> {
    Ok(state.current_campaign())
}

#[tauri::command]
pub async fn patch_campaign(app: AppHandle, input: CampaignPatch) -> CommandResult<CampaignMeta> {
    crate::table::patch_campaign(app, input).await
}

#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>) -> CommandResult<Vec<PluginSetting>> {
    state.list_plugins().map_err(to_command_error)
}

#[tauri::command]
pub fn set_plugin_audience(
    state: State<'_, AppState>,
    campaign_id: String,
    id: String,
    audience: Audience,
) -> CommandResult<Vec<PluginSetting>> {
    state
        .set_plugin_audience(&campaign_id, &id, audience)
        .map_err(to_command_error)
}

/// The agreed list and the pause switch, for the GM's Safety panel.
#[tauri::command]
pub fn table_safety(state: State<'_, AppState>) -> CommandResult<SafetySettings> {
    state.table_safety().map_err(to_command_error)
}

#[tauri::command]
pub fn edit_table_safety(
    state: State<'_, AppState>,
    campaign_id: String,
    edit: SafetyEdit,
) -> CommandResult<SafetySettings> {
    state
        .edit_table_safety(&campaign_id, &edit)
        .map_err(to_command_error)
}

/// Runs a storage read on the blocking pool. A plain command runs on the
/// main thread, where a scan of every element file, or one large image,
/// freezes the window until the disk answers.
async fn off_main_thread<T: Send + 'static>(
    app: AppHandle,
    read: impl FnOnce(&AppState) -> Result<T, StorageError> + Send + 'static,
) -> CommandResult<T> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || read(&app.state::<AppState>()))
        .await
        .map_err(|e| format!("Reading the campaign was interrupted: {e}"))?
        .map_err(to_command_error)
}

/// One approved, skipped or recorded clock in a world review.
#[tauri::command]
pub async fn resolve_clock(app: AppHandle, input: ClockDecision) -> CommandResult<ClockOutcome> {
    off_main_thread(app, move |state| state.resolve_clock(input)).await
}

/// Writes the event an interrupted approval still owes.
#[tauri::command]
pub async fn finish_recording(
    app: AppHandle,
    campaign_id: String,
    event: String,
) -> CommandResult<ClockOutcome> {
    off_main_thread(app, move |state| {
        state.finish_recording(&campaign_id, &event)
    })
    .await
}

#[tauri::command]
pub async fn list_elements(app: AppHandle) -> CommandResult<Vec<ElementSummary>> {
    off_main_thread(app, AppState::list_elements).await
}

/// Files the campaign left out because they could not be read. GM only.
#[tauri::command]
pub async fn list_skipped_files(app: AppHandle) -> CommandResult<Vec<SkippedFile>> {
    off_main_thread(app, AppState::skipped_files).await
}

#[tauri::command]
pub async fn read_element(app: AppHandle, id: String) -> CommandResult<Element> {
    off_main_thread(app, move |state| state.read_element(&id)).await
}

#[tauri::command]
pub fn list_conversations(state: State<'_, AppState>) -> CommandResult<Vec<ConversationSummary>> {
    state.list_conversations().map_err(to_command_error)
}

#[tauri::command]
pub fn read_conversation(state: State<'_, AppState>, id: String) -> CommandResult<Conversation> {
    state.read_conversation(&id).map_err(to_command_error)
}

#[tauri::command]
pub fn save_conversation(
    state: State<'_, AppState>,
    conversation: Conversation,
) -> CommandResult<ConversationSummary> {
    state
        .save_conversation(conversation)
        .map_err(to_command_error)
}

#[tauri::command]
pub fn delete_conversation(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    state.delete_conversation(&id).map_err(to_command_error)
}

#[tauri::command]
pub async fn list_captures(app: AppHandle, campaign_id: String) -> CommandResult<CaptureList> {
    off_main_thread(app, move |state| state.list_captures(&campaign_id)).await
}

#[tauri::command]
pub async fn append_capture(
    app: AppHandle,
    campaign_id: String,
    line: NewCapture,
) -> CommandResult<Capture> {
    off_main_thread(app, move |state| state.append_capture(&campaign_id, &line)).await
}

#[tauri::command]
pub async fn edit_capture(
    app: AppHandle,
    campaign_id: String,
    line: CaptureRef,
    text: String,
) -> CommandResult<CaptureList> {
    off_main_thread(app, move |state| {
        state.edit_capture(&campaign_id, &line, &text)
    })
    .await
}

#[tauri::command]
pub async fn settle_capture(
    app: AppHandle,
    campaign_id: String,
    lines: Vec<CaptureRef>,
    outcome: Settle,
) -> CommandResult<CaptureList> {
    off_main_thread(app, move |state| {
        state.settle_capture(&campaign_id, &lines, outcome)
    })
    .await
}

#[tauri::command]
pub async fn prepare_capture_sort(
    app: AppHandle,
    campaign_id: String,
    target: String,
    lines: Vec<CaptureRef>,
    confirmed: Option<share::Readers>,
) -> CommandResult<PreparedSort> {
    off_main_thread(app, move |state| {
        state.prepare_capture_sort(&campaign_id, &target, &lines, confirmed.as_ref())
    })
    .await
}

#[tauri::command]
pub fn read_stash(state: State<'_, AppState>) -> CommandResult<StashView> {
    state.read_stash().map_err(|e| e.to_string())
}

/// Runs a change to the party stash and tells this window which pages it
/// touched, without waiting for the folder watcher.
async fn change_stash(
    app: AppHandle,
    change: impl FnOnce(&AppState) -> Result<StashView, StashError> + Send + 'static,
) -> CommandResult<StashView> {
    use tauri::{Emitter, Manager};
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        let before = state.version();
        let result = change(&state);
        let note = state.changes_since(before);
        if !note.is_empty() {
            let _ = handle.emit(crate::watcher::FILES_CHANGED_EVENT, note);
        }
        result.map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Saving the party stash was interrupted: {e}"))?
}

#[tauri::command]
pub async fn edit_stash(app: AppHandle, input: StashEdit) -> CommandResult<StashView> {
    change_stash(app, move |state| state.edit_stash(input)).await
}

#[tauri::command]
pub async fn give_stash(app: AppHandle, input: Give) -> CommandResult<StashView> {
    change_stash(app, move |state| state.give_stash(input)).await
}

#[tauri::command]
pub async fn settle_stash(app: AppHandle, input: SettleClaim) -> CommandResult<StashView> {
    change_stash(app, move |state| state.settle_stash(input)).await
}

#[tauri::command]
pub fn shared_stash(
    state: State<'_, AppState>,
    player_id: Option<String>,
) -> CommandResult<Option<share::stash::SharedStash>> {
    crate::table::shared_stash(&state, player_id.as_deref()).map_err(to_command_error)
}

#[tauri::command]
pub fn commit_character(
    state: State<'_, AppState>,
    input: crate::storage::CharacterCommit,
) -> CommandResult<Element> {
    state.commit_character(input).map_err(to_command_error)
}

/// One change to a secret's private record; see `storage/secrets.rs`.
#[tauri::command]
pub fn edit_secret(
    state: State<'_, AppState>,
    input: crate::storage::secrets::SecretEdit,
) -> CommandResult<Element> {
    state.edit_secret(input).map_err(to_command_error)
}

/// What sending a secret would show each of these players.
#[tauri::command]
pub fn preview_secret(
    state: State<'_, AppState>,
    id: String,
    by: serde_json::Value,
) -> CommandResult<share::secrets::Preview> {
    share::secrets::preview(&state, &id, &by).map_err(to_command_error)
}

/// Adds a player without a device, so the GM can record what they learned.
#[tauri::command]
pub fn add_player(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> CommandResult<crate::table::players::PlayerRecord> {
    crate::table::players::add(&state, &id, &name).map_err(to_command_error)
}

#[tauri::command]
pub fn create_element(
    state: State<'_, AppState>,
    kind: String,
    name: String,
    extra: Option<Extra>,
) -> CommandResult<Element> {
    state
        .create_element(&kind, &name, extra)
        .map_err(to_command_error)
}

#[tauri::command]
pub async fn save_element(app: AppHandle, input: SaveElementInput) -> CommandResult<Element> {
    crate::table::save_element(app, input).await
}

#[tauri::command]
pub fn change_element_kind_checked(
    state: State<'_, AppState>,
    id: String,
    kind: String,
    base_version: String,
) -> CommandResult<Element> {
    state
        .change_element_kind(&id, &kind, &base_version)
        .map_err(to_command_error)
}

#[tauri::command]
pub fn delete_element(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    state.delete_element(&id).map_err(to_command_error)
}

#[tauri::command]
pub fn list_trash(state: State<'_, AppState>) -> CommandResult<Vec<TrashedElement>> {
    state.list_trash().map_err(to_command_error)
}

#[tauri::command]
pub fn restore_element(state: State<'_, AppState>, id: String) -> CommandResult<Element> {
    state.restore_element(&id).map_err(to_command_error)
}

#[tauri::command]
pub fn purge_element(state: State<'_, AppState>, id: String) -> CommandResult<()> {
    state.purge_element(&id).map_err(to_command_error)
}

#[tauri::command]
pub fn import_map_image(
    state: State<'_, AppState>,
    map_id: String,
    source: String,
) -> CommandResult<ImportedImage> {
    state
        .import_map_image(&map_id, &source)
        .map_err(to_command_error)
}

#[tauri::command]
pub fn import_element_image(
    state: State<'_, AppState>,
    element_id: String,
    source: String,
) -> CommandResult<ImportedImage> {
    state
        .import_element_image(&element_id, &source)
        .map_err(to_command_error)
}

#[tauri::command]
pub fn import_element_image_bytes(
    state: State<'_, AppState>,
    element_id: String,
    data_base64: String,
) -> CommandResult<ImportedImage> {
    let bytes = BASE64_STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("invalid image data: {e}"))?;
    state
        .import_element_image_bytes(&element_id, &bytes)
        .map_err(to_command_error)
}

#[tauri::command]
pub fn import_document(
    state: State<'_, AppState>,
    source: String,
) -> CommandResult<ImportedDocument> {
    state.import_document(&source).map_err(to_command_error)
}

/// Text of a PDF or plain-text file anywhere on disk, page by page, for the
/// import wizard. A text file is cut into pseudo-pages. Nothing is copied
/// into the campaign; `import_document` does that.
#[tauri::command]
pub async fn extract_document_text(
    source: String,
    from: Option<usize>,
    to: Option<usize>,
) -> CommandResult<PdfText> {
    let path = std::path::PathBuf::from(source);
    let is_text = matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("txt" | "text" | "md" | "markdown")
    );
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = ImportKind::Document.read(&path).map_err(to_command_error)?;
        if bytes.starts_with(b"%PDF-") {
            pdf::extract(&bytes, from, to)
        } else if is_text {
            pdf::paginate_text(&String::from_utf8_lossy(&bytes), from, to)
        } else {
            Err("choose a PDF or a plain-text (.txt, .md) file".into())
        }
    })
    .await
    .map_err(|e| format!("extraction was interrupted: {e}"))?
}

/// Hard ceiling on a page-range slice sent to the model as a document: the
/// API takes 32 MB per request and base64 adds a third.
const MAX_SLICE_BYTES: usize = 22 * 1024 * 1024;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfSlice {
    /// The page range as a PDF, base64; None when it would be too large to
    /// send, in which case the caller asks for fewer pages.
    pub data: Option<String>,
    pub bytes: usize,
}

/// A page range of a PDF anywhere on disk as a smaller PDF, for the import
/// wizard to send scanned pages to the model as pictures.
#[tauri::command]
pub async fn slice_document_pages(
    source: String,
    from: usize,
    to: usize,
) -> CommandResult<PdfSlice> {
    let path = std::path::PathBuf::from(source);
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = ImportKind::Document.read(&path).map_err(to_command_error)?;
        let out = pdf::slice(&bytes, from, to)?;
        let data = (out.len() <= MAX_SLICE_BYTES).then(|| BASE64_STANDARD.encode(&out));
        Ok(PdfSlice {
            data,
            bytes: out.len(),
        })
    })
    .await
    .map_err(|e| format!("slicing was interrupted: {e}"))?
}

/// Text of a PDF already in the campaign (`assets/docs/...`), for the
/// assistant's `read_document` tool. Pages the PDF has no text for fall back
/// to the text an import kept beside it, when there is one.
#[tauri::command]
pub async fn read_document_text(
    state: State<'_, AppState>,
    path: String,
    from: Option<usize>,
    to: Option<usize>,
) -> CommandResult<PdfText> {
    let bytes = state.read_asset(&path).map_err(to_command_error)?;
    let sidecar = state.read_document_text(&path).map_err(to_command_error)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut text = pdf::extract(&bytes, from, to)?;
        if let Some(raw) = sidecar.filter(|_| text.empty_pages > 0) {
            let kept = pdf::sidecar_pages(&raw, text.page_count);
            for (i, page) in text.pages.iter_mut().enumerate() {
                let fallback = &kept[text.first_page - 1 + i];
                if page.is_empty() && !fallback.is_empty() {
                    *page = fallback.clone();
                    text.empty_pages -= 1;
                    text.chars += page.len();
                }
            }
        }
        Ok(text)
    })
    .await
    .map_err(|e| format!("extraction was interrupted: {e}"))?
}

/// Keeps text the import's model read off a PDF's pages beside the file, so
/// the assistant can read a scanned book later without paying for it again.
#[tauri::command]
pub fn save_document_text(
    state: State<'_, AppState>,
    path: String,
    first_page: usize,
    pages: Vec<String>,
    page_count: usize,
) -> CommandResult<String> {
    state
        .save_document_text(&path, first_page, &pages, page_count)
        .map_err(to_command_error)
}

#[tauri::command]
pub async fn search_elements(
    app: AppHandle,
    query: String,
    limit: Option<usize>,
) -> CommandResult<Vec<SearchHit>> {
    off_main_thread(app, move |state| {
        state.search_elements(&query, limit.unwrap_or(20).clamp(1, 100))
    })
    .await
}

/// Imports an image from base64-encoded bytes (a File dropped from a browser).
#[tauri::command]
pub fn import_map_image_bytes(
    state: State<'_, AppState>,
    map_id: String,
    data_base64: String,
) -> CommandResult<ImportedImage> {
    let bytes = BASE64_STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| format!("invalid image data: {e}"))?;
    state
        .import_map_image_bytes(&map_id, &bytes)
        .map_err(to_command_error)
}

/// Downloads an image (an URL dragged in from a browser) and imports it.
#[tauri::command]
pub async fn import_map_image_from_url(
    state: State<'_, AppState>,
    map_id: String,
    url: String,
) -> CommandResult<ImportedImage> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("only http(s) image URLs can be imported".into());
    }
    let response = reqwest::get(&url)
        .await
        .map_err(|e| format!("download failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("download failed: HTTP {}", response.status()));
    }
    if let Some(len) = response.content_length()
        && usize::try_from(len).unwrap_or(usize::MAX) > MAX_IMAGE_BYTES
    {
        return Err("image is too large to import".into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("download failed: {e}"))?;
    state
        .import_map_image_bytes(&map_id, &bytes)
        .map_err(to_command_error)
}

/// Returns raw bytes; the frontend receives an `ArrayBuffer`.
#[tauri::command]
pub async fn read_asset(app: AppHandle, path: String) -> CommandResult<tauri::ipc::Response> {
    off_main_thread(app, move |state| state.read_asset(&path))
        .await
        .map(tauri::ipc::Response::new)
}

/// A small PNG of a campaign picture, for the tiles in lists. Returns raw
/// bytes like [`read_asset`], which it falls back to for a picture that is
/// already small or cannot be scaled.
#[tauri::command]
pub async fn read_thumbnail(app: AppHandle, path: String) -> CommandResult<tauri::ipc::Response> {
    off_main_thread(app, move |state| state.read_thumbnail(&path))
        .await
        .map(tauri::ipc::Response::new)
}

/// Shared elements exactly as the table server would send them: the GM's
/// "preview as player" reads through this so it can never drift.
/// `player_id` previews what one paired player sees; `None` is anyone.
#[tauri::command]
pub fn list_shared_elements(
    state: State<'_, AppState>,
    player_id: Option<String>,
) -> CommandResult<Vec<ElementSummary>> {
    let registry = crate::table::players::load(&state);
    let record = player_id
        .as_deref()
        .and_then(|id| crate::table::players::find_by_id(&registry, id));
    let viewer = record.map(|p| share::Viewer {
        name: &p.name,
        player_id: Some(&p.id),
    });
    share::shared_summaries(&state, viewer.as_ref()).map_err(to_command_error)
}

/// The search of that preview, answered as the table server would.
#[tauri::command]
pub async fn search_shared_elements(
    app: AppHandle,
    query: String,
    player_id: Option<String>,
) -> CommandResult<Vec<share::search::TextMatch>> {
    off_main_thread(app, move |state| {
        share::search::preview_search(state, &query, player_id.as_deref())
    })
    .await
}

#[tauri::command]
pub fn read_shared_element(
    state: State<'_, AppState>,
    id: String,
    player_id: Option<String>,
) -> CommandResult<Option<Element>> {
    let registry = crate::table::players::load(&state);
    let record = player_id
        .as_deref()
        .and_then(|pid| crate::table::players::find_by_id(&registry, pid));
    let viewer = record.map(|p| share::Viewer {
        name: &p.name,
        player_id: Some(&p.id),
    });
    share::shared_element(&state, &id, viewer.as_ref()).map_err(to_command_error)
}
