//! Keep the displayed layout in sync with version-checked GM edits.
//! Local and remote GM saves must follow the same path.
use super::renewal::{PendingPaint, Renewal, SourceChange};
use super::*;
use crate::storage::{Element, SaveElementInput};
use futures_util::future::join_all;
use tauri::Emitter;

// This is only a routing hint. The host checks the saved source and the
// precise revision change before it can replace a confirmed picture.
pub(in crate::table) fn source_save_candidate(input: &SaveElementInput) -> bool {
    input.base_version.is_some()
        && input
            .extra
            .as_ref()
            .is_none_or(|fields| fields.contains_key("image") || fields.contains_key("combatants"))
}

pub(in crate::table) async fn save_scene_source<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    input: SaveElementInput,
) -> Result<Element, String> {
    let worker = hub.clone();
    let (saved, paints) = tokio::task::spawn_blocking(move || {
        save_source(&app.state::<AppState>(), &worker, owner.as_ref(), input)
    })
    .await
    .map_err(|_| "The host could not save the scene source.".to_owned())??;
    // The editor serializes saves per page. Give this turn a chance to
    // paint before its next queued edit invalidates the frame in flight.
    // The file is already saved and all edit and seat locks are released.
    if saved.meta.kind == "encounter" && !paints.is_empty() {
        let started = Instant::now();
        join_all(paints.into_iter().map(|paint| paint.wait(&hub, started))).await;
    }
    Ok(saved)
}

// Notes, tags and editor settings can be normalised alongside a mark or
// turn edit. A change of artwork or fog needs its own approval. Player
// sharing only controls the availability of a published fog mask here.
fn same_publication(previous: &Element, saved: &Element) -> bool {
    let a = &previous.meta;
    let b = &saved.meta;
    matches!(a.kind.as_str(), "map" | "encounter")
        && a.kind == b.kind
        && a.id == b.id
        && ["image", "portrait", "file", "fog", "battle"]
            .iter()
            .all(|&key| a.extra.get(key) == b.extra.get(key))
        && (!share::scene::protected(&a.extra)
            || ["shared", "audience"]
                .iter()
                .all(|&key| a.extra.get(key) == b.extra.get(key)))
}

fn save_source(
    state: &AppState,
    hub: &ScreenHub,
    owner: Option<&Controller>,
    input: SaveElementInput,
) -> Result<(Element, Vec<PendingPaint>), String> {
    hub.check_campaign(state)?;
    let mut renewal = Renewal::reserve(hub, &input.id, SourceChange::Save)?;
    let previous = if renewal.is_empty() {
        None
    } else {
        let page = state.read_element(&input.id).map_err(|e| e.to_string())?;
        (Some(&page.version) == input.base_version.as_ref()).then_some(page)
    };
    let saved = {
        let _seat = owner
            .map(|o| o.authorise(state, &hub.campaign))
            .transpose()?;
        hub.check_campaign(state)?;
        if owner.is_some() {
            hub.change(|displays, _| {
                if displays.stopped {
                    Err(ENDED.into())
                } else {
                    Ok(())
                }
            })?;
        }
        state.save_element(input).map_err(|e| e.to_string())?
    };
    // A sharing-only save is the same scene source. Release the reservation
    // without approving any new content, replacing the frame or cancelling
    // an in-flight paint. Normal delivery still checks the entire old proof,
    // including any indirect links that depend on this page's audience.
    if let Some(old) = &previous
        && let Ok(before) = share::scene::scene_revision(old)
        && share::scene::scene_revision(&saved).is_ok_and(|after| before == after)
    {
        return Ok((saved, Vec::new()));
    }
    renewal.committed = true;
    let paints = if let Some(previous) = previous
        && let Ok(current) = state.read_element(&saved.meta.id)
        && current.version == saved.version
        && same_publication(&previous, &current)
    {
        renewal.refresh(state, &previous, &current, owner)
    } else {
        Vec::new()
    };
    Ok((saved, paints))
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
    let saved = if source_save_candidate(&input) {
        let owner = Controller::remote(&s, headers, who)?;
        save_scene_source(s.app.clone(), s.screen.clone(), Some(owner), input)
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
