use super::*;
use crate::storage::SaveElementInput;
use tauri::Emitter;

// This is only a routing hint. The host checks the saved map and the
// precise revision change before it can replace a confirmed picture.
pub(in crate::table) fn map_save_candidate(input: &SaveElementInput) -> bool {
    input.base_version.is_some()
        && input
            .extra
            .as_ref()
            .is_some_and(|fields| fields.contains_key("image"))
}

pub(in crate::table) async fn save_map<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    input: SaveElementInput,
) -> Result<Element, String> {
    tokio::task::spawn_blocking(move || {
        fog::save_map(&app.state::<AppState>(), &hub, owner.as_ref(), input)
    })
    .await
    .map_err(|_| "The host could not save the map.".to_owned())?
}

pub(in crate::table::server) async fn remote_save<R: tauri::Runtime>(
    s: Served<R>,
    headers: &HeaderMap,
    who: Who,
    args: Value,
) -> Result<Json<Value>, ApiError> {
    #[derive(Deserialize)]
    struct Save {
        input: SaveElementInput,
    }
    let Save { input } = serde_json::from_value(args)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad arguments: {e}")))?;
    let saved = if map_save_candidate(&input) {
        let owner = Controller::remote(&s, headers, who)?;
        save_map(s.app.clone(), s.screen.clone(), Some(owner), input)
            .await
            .map_err(|e| ApiError(StatusCode::CONFLICT, e))?
    } else {
        s.app
            .state::<AppState>()
            .save_element(input)
            .map_err(storage_error)?
    };
    let _ = s.app.emit(
        crate::watcher::FILES_CHANGED_EVENT,
        DiskChanges::element(&saved.meta.id, &saved.version),
    );
    serde_json::to_value(saved)
        .map(Json)
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}
