//! World reviews for a GM working from another machine: the clock commands
//! of `commands.rs`, over the GM API. The caller has checked that the seat
//! is a GM's.
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::server::{ApiError, storage_error};
use crate::storage::{AppState, ClockDecision, ClockOutcome, DiskChanges};
use crate::watcher::FILES_CHANGED_EVENT;

/// How a joined GM's app learns that this host can review the world. A host
/// without it refuses the command, and nothing has to be added to what the
/// table tells players about itself.
pub(super) const VERSION: &str = "world_review_version";
pub(super) const RESOLVE: &str = "resolve_clock";
pub(super) const FINISH: &str = "finish_recording";

fn args<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, ApiError> {
    serde_json::from_value(v).map_err(|e| {
        ApiError(
            axum::http::StatusCode::BAD_REQUEST,
            format!("bad arguments: {e}"),
        )
    })
}

pub(super) fn call<R: Runtime>(
    app: &AppHandle<R>,
    command: &str,
    input: Value,
) -> Result<Value, ApiError> {
    #[derive(Deserialize)]
    struct Resolve {
        input: ClockDecision,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Finish {
        campaign_id: String,
        event: String,
    }
    let state = app.state::<AppState>();
    let outcome = match command {
        RESOLVE => state.resolve_clock(args::<Resolve>(input)?.input),
        FINISH => {
            let a: Finish = args(input)?;
            state.finish_recording(&a.campaign_id, &a.event)
        }
        _ => return Ok(json!(1)),
    }
    .map_err(storage_error)?;
    let _ = app.emit(FILES_CHANGED_EVENT, changed(&outcome));
    Ok(json!(outcome))
}

fn changed(outcome: &ClockOutcome) -> DiskChanges {
    let mut note = DiskChanges::campaign();
    if let Some(event) = &outcome.event {
        note.merge(&DiskChanges::element(&event.meta.id, &event.version));
        note.merge(&DiskChanges::list());
    }
    note
}
