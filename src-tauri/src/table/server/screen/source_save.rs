//! Keep the displayed layout in sync with version-checked GM edits.
//! Local and remote GM saves must follow the same path.
use super::renewal::{PendingPaint, Renewal, SourceChange};
use super::*;
use crate::storage::{CampaignMeta, CampaignPatch, Element, SaveElementInput};
use futures_util::future::join_all;
use tauri::Emitter;

// This is only a routing hint. The host checks the saved source and the
// precise revision change before it can replace a confirmed picture.
fn source_save_candidate(input: &SaveElementInput) -> bool {
    input.base_version.is_some()
        && input.extra.as_ref().is_none_or(|fields| {
            ["image", "combatants", "shared", "audience", "when"]
                .iter()
                .any(|&key| fields.contains_key(key))
        })
}

impl ScreenHub {
    /// A combatant's page can lose its portrait without naming the field, so
    /// ask the screens instead of the save.
    pub(in crate::table) fn needs_source_save(&self, input: &SaveElementInput) -> bool {
        source_save_candidate(input)
            || (input.base_version.is_some()
                && self.displays.lock().is_ok_and(|displays| {
                    displays.slots.iter().any(|slot| {
                        slot.item
                            .as_ref()
                            .and_then(|item| item.picture.as_ref())
                            .is_some_and(|picture| picture.geometry.shows_token(&input.id))
                    })
                }))
    }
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
    if matches!(saved.meta.kind.as_str(), "encounter" | "event") && !paints.is_empty() {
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
    matches!(a.kind.as_str(), "map" | "encounter" | "event")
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

// The date picker approves the selected event's name, never a replacement
// title. Only a direct edit to its start date can update the countdown.
fn date_only(previous: &Element, saved: &Element) -> bool {
    let a = &previous.meta;
    let b = &saved.meta;
    if a.kind != "event"
        || b.kind != "event"
        || a.id != b.id
        || a.name != b.name
        || a.tags != b.tags
        || crate::storage::body_content(&previous.body) != crate::storage::body_content(&saved.body)
        || a.extra.get("when") == b.extra.get("when")
    {
        return false;
    }
    let mut fields = a.extra.clone();
    let Some(when) = b.extra.get("when") else {
        return false;
    };
    fields.insert("when".into(), when.clone());
    fields == b.extra
}

fn save_source(
    state: &AppState,
    hub: &ScreenHub,
    owner: Option<&Controller>,
    input: SaveElementInput,
) -> Result<(Element, Vec<PendingPaint>), String> {
    hub.check_campaign(state)?;
    let mut renewal = Renewal::reserve(hub, &input.id)?;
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
    renewal.committed = true;
    let paints = if let Some(previous) = previous
        && let Ok(current) = state.read_element(&saved.meta.id)
        && current.version == saved.version
    {
        let unchanged = share::scene::scene_revision(&previous).is_ok_and(|before| {
            share::scene::scene_revision(&current).is_ok_and(|after| before == after)
        });
        let change = if unchanged {
            SourceChange::Unchanged
        } else if date_only(&previous, &current) {
            SourceChange::Date
        } else if same_publication(&previous, &current) {
            SourceChange::Redraw
        } else {
            SourceChange::Withdraw
        };
        renewal.refresh(state, &previous, &current, owner, change)
    } else {
        Vec::new()
    };
    Ok((saved, paints))
}

// Calendar settings and Now playing both use the campaign field's
// compare-and-set. The write can succeed even when a TV cannot repaint.
pub(in crate::table) async fn patch_campaign<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    input: CampaignPatch,
) -> Result<CampaignMeta, String> {
    let worker = hub.clone();
    let (saved, paints) = tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let previous = input.expected.get("calendar").cloned();
        let mut renewal = input
            .extra
            .contains_key("calendar")
            .then(|| Renewal::reserve_calendar(&worker))
            .transpose()?;
        let saved = {
            let _seat = owner
                .as_ref()
                .map(|o| o.authorise(&state, &worker.campaign))
                .transpose()?;
            worker.check_campaign(&state)?;
            worker.change(|d, _| if d.stopped { Err(ENDED.into()) } else { Ok(()) })?;
            state.patch_campaign(input).map_err(|e| e.to_string())?
        };
        let mut paints = Vec::new();
        if let Some(renewal) = renewal.as_mut()
            && previous.as_ref() != saved.extra.get("calendar")
        {
            renewal.committed = true;
            if let (Some(before), Some(after)) = (previous, saved.extra.get("calendar")) {
                paints = renewal.refresh_calendar(&state, &before, after, owner.as_ref());
            }
        }
        Ok::<_, String>((saved, paints))
    })
    .await
    .map_err(|_| "The host could not update the calendar.".to_owned())??;
    let started = Instant::now();
    join_all(paints.into_iter().map(|paint| paint.wait(&hub, started))).await;
    Ok(saved)
}

pub(in crate::table::server) async fn remote_patch<R: tauri::Runtime>(
    s: Served<R>,
    headers: &HeaderMap,
    who: Who,
    args: Value,
) -> Result<Json<Value>, ApiError> {
    #[derive(Deserialize)]
    struct Patch {
        input: CampaignPatch,
    }
    let Patch { input } = serde_json::from_value(args)
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("bad arguments: {e}")))?;
    let owner = Controller::remote(&s, headers, who)?;
    let saved = patch_campaign(s.app.clone(), s.screen.clone(), Some(owner), input)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    let _ = s
        .app
        .emit(crate::watcher::FILES_CHANGED_EVENT, DiskChanges::campaign());
    Ok(Json(json!(saved)))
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
    let saved = if s.screen.needs_source_save(&input) {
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
