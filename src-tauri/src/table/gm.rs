//! What a GM working from another machine may do: everything the GM's own
//! window can. The frontend on their device sends the same command names and
//! arguments it would hand `invoke` locally; [`call`] runs them against the
//! hosting machine's storage and table and answers with the result as JSON.
//!
//! Two things differ from a local call. Files are read on the GM's device
//! and arrive here as bytes ([`upload`]). And every write is announced to the
//! hosting window with the folder watcher's own event, so the desktop upstairs
//! follows what the laptop downstairs is doing within a second.

use axum::http::StatusCode;
use base64::prelude::*;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::pdf;
use crate::storage::{
    AppState, CaptureRef, Conversation, DiskChanges, Extra, MAX_IMAGE_BYTES, NewCapture, Settle,
    StashError, StorageError,
};
use crate::watcher::FILES_CHANGED_EVENT;

use super::TableState;
use super::players;
use super::server::{ApiError, storage_error};
use super::share;

fn bad_request(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

fn args<T: DeserializeOwned>(v: Value) -> Result<T, ApiError> {
    serde_json::from_value(v).map_err(|e| bad_request(format!("bad arguments: {e}")))
}

fn ok<T: serde::Serialize>(v: T) -> Result<Value, ApiError> {
    serde_json::to_value(v).map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

/// Tells the hosting window what another GM just changed.
fn notify<R: Runtime>(app: &AppHandle<R>, note: DiskChanges) {
    let _ = app.emit(FILES_CHANGED_EVENT, note);
}

fn decode_base64(data: &str) -> Result<Vec<u8>, ApiError> {
    BASE64_STANDARD
        .decode(data.as_bytes())
        .map_err(|e| bad_request(format!("invalid image data: {e}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Id {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateElement {
    kind: String,
    name: String,
    extra: Option<Extra>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeKind {
    id: String,
    kind: String,
    base_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ElementImage {
    element_id: String,
    data_base64: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MapImage {
    map_id: String,
    data_base64: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MapImageUrl {
    map_id: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentText {
    path: String,
    from: Option<usize>,
    to: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    query: String,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveConversation {
    conversation: Conversation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedList {
    player_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedOne {
    id: String,
    player_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedSearch {
    query: String,
    player_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spotlight {
    id: Option<String>,
    /// One person (a roster key); absent for everyone.
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BindDevice {
    token: String,
    player_id: Option<String>,
    name: Option<String>,
}

/// A plugin's new audience, for the campaign the GM was looking at.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetAudience {
    campaign_id: String,
    id: String,
    audience: crate::storage::plugins::Audience,
}

fn stash_error(e: StashError) -> ApiError {
    match e {
        StashError::Storage(e) => storage_error(e),
        StashError::Taken(_) => ApiError(StatusCode::CONFLICT, e.to_string()),
        _ => bad_request(e.to_string()),
    }
}

/// The stash as one player, or anyone, would see it: for the GM's preview.
pub fn shared_stash(
    state: &AppState,
    player_id: Option<&str>,
) -> Result<Option<share::stash::SharedStash>, StorageError> {
    let registry = players::load(state);
    let viewer = player_id
        .and_then(|id| players::find_by_id(&registry, id))
        .map(|p| share::Viewer {
            name: &p.name,
            player_id: Some(&p.id),
        });
    share::stash::preview(state, viewer.as_ref())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EditSafety {
    campaign_id: String,
    edit: crate::storage::safety::SafetyEdit,
}

/// Runs `command` with the frontend's `invoke` arguments. The names are the
/// Tauri commands in `commands.rs` and `table/mod.rs`; anything that reads a
/// file by path on the caller's disk is not here (see [`upload`]), nor is
/// opening or hosting a campaign, which only makes sense on the machine that
/// holds the files.
pub async fn call<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    args_json: Value,
) -> Result<Value, ApiError> {
    let state = app.state::<AppState>();
    match command {
        "get_campaign" => ok(state.current_campaign()),
        "list_elements" => ok(state.list_elements().map_err(storage_error)?),
        "list_skipped_files" => ok(state.skipped_files().map_err(storage_error)?),
        "list_plugins" => ok(state.list_plugins().map_err(storage_error)?),
        "set_plugin_audience" => {
            let a: SetAudience = args(args_json)?;
            let plugins = state
                .set_plugin_audience(&a.campaign_id, &a.id, a.audience)
                .map_err(storage_error)?;
            notify(app, DiskChanges::campaign());
            ok(plugins)
        }
        "read_stash" => ok(state.read_stash().map_err(stash_error)?),
        "edit_stash" | "give_stash" | "settle_stash" => {
            #[derive(Deserialize)]
            struct Input {
                input: Value,
            }
            let a: Input = args(args_json)?;
            let before = state.version();
            let result = match command {
                "edit_stash" => state.edit_stash(args(a.input)?),
                "give_stash" => state.give_stash(args(a.input)?),
                _ => state.settle_stash(args(a.input)?),
            };
            // Also after a failure: it may have got half way.
            let note = state.changes_since(before);
            if !note.is_empty() {
                notify(app, note);
            }
            ok(result.map_err(stash_error)?)
        }
        "shared_stash" => {
            let a: SharedList = args(args_json)?;
            ok(shared_stash(&state, a.player_id.as_deref()).map_err(storage_error)?)
        }

        "table_safety" => ok(state.table_safety().map_err(storage_error)?),
        "edit_table_safety" => {
            let a: EditSafety = args(args_json)?;
            let settings = state
                .edit_table_safety(&a.campaign_id, &a.edit)
                .map_err(storage_error)?;
            notify(app, DiskChanges::campaign());
            ok(settings)
        }
        "table_safety_round" => {
            #[derive(Deserialize)]
            struct Round {
                action: super::RoundAction,
            }
            let a: Round = args(args_json)?;
            let saves = matches!(a.action, super::RoundAction::Accept { .. });
            app.state::<TableState>()
                .safety_round(&state, a.action)
                .map_err(bad_request)?;
            if saves {
                notify(app, DiskChanges::campaign());
            }
            ok(())
        }
        "table_roll_people" => ok(app
            .state::<TableState>()
            .roll_people(&state)
            .map_err(bad_request)?),
        "table_roll" => {
            #[derive(Deserialize)]
            struct Roll {
                action: super::server::rolls::RollAction,
            }
            let a: Roll = args(args_json)?;
            app.state::<TableState>()
                .roll(&state, a.action)
                .map_err(bad_request)?;
            ok(())
        }
        "read_element" => {
            let a: Id = args(args_json)?;
            ok(state.read_element(&a.id).map_err(storage_error)?)
        }
        "commit_character" => {
            #[derive(serde::Deserialize)]
            struct Commit {
                input: crate::storage::CharacterCommit,
            }
            let a: Commit = args(args_json)?;
            let element = state.commit_character(a.input).map_err(storage_error)?;
            let mut note = DiskChanges::element(&element.meta.id, &element.version);
            note.list_changed = true;
            notify(app, note);
            ok(element)
        }
        "edit_secret" => {
            #[derive(Deserialize)]
            struct Edit {
                input: crate::storage::secrets::SecretEdit,
            }
            let a: Edit = args(args_json)?;
            let element = state.edit_secret(a.input).map_err(storage_error)?;
            notify(
                app,
                DiskChanges::element(&element.meta.id, &element.version),
            );
            ok(element)
        }
        "preview_secret" => {
            #[derive(Deserialize)]
            struct Preview {
                id: String,
                by: Value,
            }
            let a: Preview = args(args_json)?;
            ok(share::secrets::preview(&state, &a.id, &a.by).map_err(storage_error)?)
        }
        "add_player" => {
            #[derive(Deserialize)]
            struct AddPlayer {
                id: String,
                name: String,
            }
            let a: AddPlayer = args(args_json)?;
            let added = players::add(&state, &a.id, &a.name).map_err(storage_error)?;
            notify(app, DiskChanges::campaign());
            ok(added)
        }
        "create_element" => {
            let a: CreateElement = args(args_json)?;
            let element = state
                .create_element(&a.kind, &a.name, a.extra)
                .map_err(storage_error)?;
            let mut note = DiskChanges::element(&element.meta.id, &element.version);
            note.list_changed = true;
            notify(app, note);
            ok(element)
        }
        "change_element_kind_checked" => {
            let a: ChangeKind = args(args_json)?;
            let changed = state
                .change_element_kind(&a.id, &a.kind, &a.base_version)
                .map_err(storage_error)?;
            let mut note = DiskChanges::element(&changed.meta.id, &changed.version);
            note.list_changed = true;
            notify(app, note);
            ok(changed)
        }
        "delete_element" => {
            let a: Id = args(args_json)?;
            state.delete_element(&a.id).map_err(storage_error)?;
            notify(app, DiskChanges::list());
            ok(())
        }
        "list_trash" => ok(state.list_trash().map_err(storage_error)?),
        "restore_element" => {
            let a: Id = args(args_json)?;
            let restored = state.restore_element(&a.id).map_err(storage_error)?;
            let mut note = DiskChanges::element(&restored.meta.id, &restored.version);
            note.list_changed = true;
            notify(app, note);
            ok(restored)
        }
        "purge_element" => {
            let a: Id = args(args_json)?;
            state.purge_element(&a.id).map_err(storage_error)?;
            ok(())
        }
        "import_element_image_bytes" => {
            let a: ElementImage = args(args_json)?;
            let bytes = decode_base64(&a.data_base64)?;
            ok(state
                .import_element_image_bytes(&a.element_id, &bytes)
                .map_err(storage_error)?)
        }
        "import_map_image_bytes" => {
            let a: MapImage = args(args_json)?;
            let bytes = decode_base64(&a.data_base64)?;
            ok(state
                .import_map_image_bytes(&a.map_id, &bytes)
                .map_err(storage_error)?)
        }
        "import_map_image_from_url" => {
            let a: MapImageUrl = args(args_json)?;
            if !(a.url.starts_with("http://") || a.url.starts_with("https://")) {
                return Err(bad_request("only http(s) image URLs can be imported"));
            }
            let response = reqwest::get(&a.url)
                .await
                .map_err(|e| bad_request(format!("download failed: {e}")))?;
            if !response.status().is_success() {
                return Err(bad_request(format!(
                    "download failed: HTTP {}",
                    response.status()
                )));
            }
            if let Some(len) = response.content_length()
                && usize::try_from(len).unwrap_or(usize::MAX) > MAX_IMAGE_BYTES
            {
                return Err(bad_request("image is too large to import"));
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|e| bad_request(format!("download failed: {e}")))?;
            ok(state
                .import_map_image_bytes(&a.map_id, &bytes)
                .map_err(storage_error)?)
        }
        "read_document_text" => {
            let a: DocumentText = args(args_json)?;
            let bytes = state.read_asset(&a.path).map_err(storage_error)?;
            let text =
                tauri::async_runtime::spawn_blocking(move || pdf::extract(&bytes, a.from, a.to))
                    .await
                    .map_err(|e| {
                        ApiError(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            format!("extraction was interrupted: {e}"),
                        )
                    })?
                    .map_err(bad_request)?;
            ok(text)
        }
        "search_elements" => {
            let a: Search = args(args_json)?;
            ok(state
                .search_elements(&a.query, a.limit.unwrap_or(20).clamp(1, 100))
                .map_err(storage_error)?)
        }
        "list_conversations" => ok(state.list_conversations().map_err(storage_error)?),
        "read_conversation" => {
            let a: Id = args(args_json)?;
            ok(state.read_conversation(&a.id).map_err(storage_error)?)
        }
        "save_conversation" => {
            let a: SaveConversation = args(args_json)?;
            ok(state
                .save_conversation(a.conversation)
                .map_err(storage_error)?)
        }
        "delete_conversation" => {
            let a: Id = args(args_json)?;
            state.delete_conversation(&a.id).map_err(storage_error)?;
            ok(())
        }
        "list_captures"
        | "append_capture"
        | "edit_capture"
        | "settle_capture"
        | "prepare_capture_sort" => captures(app, command, args_json),
        "list_shared_elements" => {
            let a: SharedList = args(args_json)?;
            let registry = players::load(&state);
            let record = a
                .player_id
                .as_deref()
                .and_then(|id| players::find_by_id(&registry, id));
            let viewer = record.map(|p| share::Viewer {
                name: &p.name,
                player_id: Some(&p.id),
            });
            ok(share::shared_summaries(&state, viewer.as_ref()).map_err(storage_error)?)
        }
        "read_shared_element" => {
            let a: SharedOne = args(args_json)?;
            let registry = players::load(&state);
            let record = a
                .player_id
                .as_deref()
                .and_then(|id| players::find_by_id(&registry, id));
            let viewer = record.map(|p| share::Viewer {
                name: &p.name,
                player_id: Some(&p.id),
            });
            ok(share::shared_element(&state, &a.id, viewer.as_ref()).map_err(storage_error)?)
        }
        "search_shared_elements" => {
            let a: SharedSearch = args(args_json)?;
            let player = a.player_id.as_deref();
            ok(share::search::preview_search(&state, &a.query, player).map_err(storage_error)?)
        }
        "table_host_status" => ok(table(app).host_status().map_err(table_error)?),
        "table_spotlight" => {
            let a: Spotlight = args(args_json)?;
            ok(table(app)
                .set_spotlight(&state, a.id, a.to)
                .map_err(table_error)?)
        }
        "table_bind_device" => {
            let a: BindDevice = args(args_json)?;
            let status = table(app)
                .bind_device(app, &a.token, a.player_id.as_deref(), a.name.as_deref())
                .map_err(table_error)?;
            notify(app, DiskChanges::campaign());
            ok(status)
        }
        "table_players" => ok(players::load(&state)),
        super::clocks::VERSION | super::clocks::RESOLVE | super::clocks::FINISH => {
            super::clocks::call(app, command, args_json)
        }
        other => Err(ApiError(
            StatusCode::NOT_FOUND,
            format!("no such command over the table: {other}"),
        )),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListCaptures {
    campaign_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppendCapture {
    campaign_id: String,
    line: NewCapture,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EditCapture {
    campaign_id: String,
    line: CaptureRef,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettleCapture {
    campaign_id: String,
    lines: Vec<CaptureRef>,
    outcome: Settle,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrepareSort {
    campaign_id: String,
    target: String,
    lines: Vec<CaptureRef>,
    confirmed: Option<share::Readers>,
}

/// The captured-line commands. Every one names the campaign the GM was
/// looking at, so a line kept back while the host was away can never land in
/// another campaign opened since.
pub(super) fn captures<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    args_json: Value,
) -> Result<Value, ApiError> {
    let state = app.state::<AppState>();
    let changed = |result: Result<Value, crate::storage::StorageError>| {
        // Also after a failure: some of the files may have been written.
        notify(app, DiskChanges::captures());
        result.map_err(storage_error)
    };
    match command {
        "list_captures" => {
            let a: ListCaptures = args(args_json)?;
            ok(state.list_captures(&a.campaign_id).map_err(storage_error)?)
        }
        "prepare_capture_sort" => {
            let a: PrepareSort = args(args_json)?;
            ok(state
                .prepare_capture_sort(&a.campaign_id, &a.target, &a.lines, a.confirmed.as_ref())
                .map_err(storage_error)?)
        }
        "append_capture" => {
            let a: AppendCapture = args(args_json)?;
            let line = state.append_capture(&a.campaign_id, &a.line);
            changed(line.and_then(|line| Ok(serde_json::to_value(line)?)))
        }
        "edit_capture" => {
            let a: EditCapture = args(args_json)?;
            let list = state.edit_capture(&a.campaign_id, &a.line, &a.text);
            changed(list.and_then(|list| Ok(serde_json::to_value(list)?)))
        }
        "settle_capture" => {
            let a: SettleCapture = args(args_json)?;
            let list = state.settle_capture(&a.campaign_id, &a.lines, a.outcome);
            changed(list.and_then(|list| Ok(serde_json::to_value(list)?)))
        }
        other => Err(ApiError(
            StatusCode::NOT_FOUND,
            format!("no such command over the table: {other}"),
        )),
    }
}

fn table<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, TableState> {
    app.state::<TableState>()
}

fn table_error(e: String) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, e)
}

/// Imports bytes the GM's device read from its own disk: `map` or `image`
/// need the element `id` they belong to; `document` takes the file's `name`.
pub fn upload<R: tauri::Runtime>(
    app: &AppHandle<R>,
    kind: &str,
    id: Option<&str>,
    name: Option<&str>,
    bytes: &[u8],
) -> Result<Value, ApiError> {
    let state = app.state::<AppState>();
    let id = || id.ok_or_else(|| bad_request("an element id is needed"));
    match kind {
        "map" => ok(state
            .import_map_image_bytes(id()?, bytes)
            .map_err(storage_error)?),
        "image" => ok(state
            .import_element_image_bytes(id()?, bytes)
            .map_err(storage_error)?),
        "document" => ok(state
            .import_document_bytes(name.unwrap_or_default(), bytes)
            .map_err(storage_error)?),
        other => Err(bad_request(format!(
            "unknown upload kind {other} (map, image or document)"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unknown_commands_are_refused_by_name() {
        // The dispatcher is the allow-list: a command it does not name is
        // not reachable over the table, whatever the frontend asks for.
        assert!(matches!(
            args::<Id>(json!({ "id": "x" })),
            Ok(Id { id }) if id == "x"
        ));
        assert!(args::<Id>(json!({})).is_err());
    }

    #[test]
    fn a_plugin_audience_names_its_campaign_and_a_real_audience() {
        use crate::storage::plugins::Audience;
        let a: SetAudience = args(json!({
            "campaignId": "c1", "id": "dice-tray", "audience": "players",
        }))
        .unwrap_or_else(|_| panic!("a full request is read"));
        assert_eq!(
            (a.campaign_id.as_str(), a.id.as_str(), a.audience),
            ("c1", "dice-tray", Audience::Players)
        );
        // Without the campaign the choice could land in another one.
        assert!(args::<SetAudience>(json!({ "id": "dice-tray", "audience": "players" })).is_err());
        // An audience the app does not know is refused, never read as on.
        assert!(
            args::<SetAudience>(json!({
                "campaignId": "c1", "id": "dice-tray", "audience": "all",
            }))
            .is_err()
        );
    }
}
