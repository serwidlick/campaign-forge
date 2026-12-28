//! The party stash at the table: players taking things and putting them
//! back, and their live view of it. What they see is decided by
//! `share/stash.rs`, what happens to the files by `storage/stash.rs`.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::Manager;

use super::rate::Rate;
use super::{ApiError, FromSeat, JS, Router, Served, Who, authed, served, share};
use crate::storage::stash::{ClaimState, PlayerClaim};
use crate::storage::{AppState, StashError, StorageError};
use share::Viewer;
use share::stash::SharedStash;

/// How often one person may take something or put it back: more than anyone
/// taps, so only a device stuck in a loop is held up. Each one writes files.
pub(super) fn rate() -> Rate {
    Rate::new(30, Duration::from_secs(10))
}

pub(super) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new()
        .route("/party-stash.js", get(model))
        .route("/party-stash-page.js", get(page))
        .route("/api/stash/claims", post(claim))
        .route("/api/stash/claims/{id}/return", post(give_back))
}

async fn model() -> Response {
    served(JS, include_str!("../../../../src/lib/party-stash.js"), None)
}

async fn page() -> Response {
    served(
        JS,
        include_str!("../../../../src/lib/party-stash-page.js"),
        None,
    )
}

/// What became of a claim. The rest arrives with the next live frame.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaimAnswer {
    pub state: ClaimState,
}

/// A storage error can name files, so a player gets a plain sentence.
fn answer(result: Result<ClaimState, StashError>) -> Result<Json<ClaimAnswer>, ApiError> {
    result
        .map(|state| Json(ClaimAnswer { state }))
        .map_err(|error| {
            let status = match &error {
                StashError::Closed | StashError::Gone => StatusCode::NOT_FOUND,
                StashError::NotYours => StatusCode::FORBIDDEN,
                StashError::Taken(_) => StatusCode::CONFLICT,
                StashError::Refused(_) => StatusCode::BAD_REQUEST,
                StashError::Storage(StorageError::Conflict(_)) => {
                    return ApiError(
                        StatusCode::CONFLICT,
                        "This changed at the same moment. Try again.".into(),
                    );
                }
                StashError::Storage(error) => {
                    eprintln!("party stash: {error}");
                    return ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "The GM's app could not save this. Try again.".into(),
                    );
                }
            };
            ApiError(status, error.to_string())
        })
}

/// Runs a change off the async threads: it waits for the disk.
async fn run<R: tauri::Runtime>(
    s: &Served<R>,
    who: Who,
    change: impl FnOnce(&AppState, &Viewer<'_>) -> Result<ClaimState, StashError> + Send + 'static,
) -> Result<Json<ClaimAnswer>, ApiError> {
    if !s.claims.allow(&who.roster_key, Instant::now()) {
        return Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "That was a lot at once. Try again in a few seconds.".into(),
        ));
    }
    let app = s.app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        change(&app.state::<AppState>(), &who.viewer())
    })
    .await
    .map_err(|_| {
        ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The GM's app could not save this. Try again.".into(),
        )
    })?;
    answer(result)
}

async fn claim<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    FromSeat(who, Json(input)): FromSeat<Json<PlayerClaim>>,
) -> Result<Json<ClaimAnswer>, ApiError> {
    run(&s, who, move |state, viewer| {
        state.claim_stash(viewer, input)
    })
    .await
}

async fn give_back<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<ClaimAnswer>, ApiError> {
    let who = authed(&s, &headers)?;
    run(&s, who, move |state, viewer| {
        state.return_stash(viewer, &id)
    })
    .await
}

/// What one socket was last told about the stash.
#[derive(Default)]
pub(super) struct StashFrames {
    last: Option<SharedStash>,
    /// It has had an open stash, so it needs to hear when there is none.
    opened: bool,
}

impl StashFrames {
    pub fn next(
        &mut self,
        state: &AppState,
        viewer: &Viewer<'_>,
        reset: bool,
        visible: impl Fn(&str) -> bool,
    ) -> Option<SharedStash> {
        let now = share::stash::for_viewer(state, Some(viewer), visible)
            .ok()
            .flatten();
        self.opened |= now.is_some();
        let told = (reset || self.last != now) && self.opened;
        self.last = now;
        told.then(|| self.last.clone().unwrap_or_default())
    }
}
