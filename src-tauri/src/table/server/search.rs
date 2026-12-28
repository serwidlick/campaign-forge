//! `POST /api/search`: a player's search in the text of their shared pages.
//! What it may find is decided by [`share::search`]; this is how often.
//!
//! The words travel in the request body and are never logged.

use super::rate::Rate;
use super::*;
use std::collections::HashSet;
use std::sync::PoisonError;

/// Room for the longest query with every character escaped.
const SEARCH_BODY: usize = 2 * 1024;
/// How many searches one person may start in any [`WINDOW`].
const PER_WINDOW: u32 = 15;
const WINDOW: Duration = Duration::from_secs(10);
/// Searches running at once, over everyone.
const RUNNING: usize = 2;

/// Asks a device to try again in a moment. Devices recognise the text.
const BUSY: &str = "SEARCH_BUSY";

/// One search at a time for each person, a limited number in a row, and a
/// few at once for the whole table, so no phone can keep the host busy.
pub(super) struct SearchGate {
    busy: Mutex<HashSet<String>>,
    rate: Rate,
    running: Arc<tokio::sync::Semaphore>,
}

impl Default for SearchGate {
    fn default() -> Self {
        Self {
            busy: Mutex::default(),
            rate: Rate::new(PER_WINDOW, WINDOW),
            running: Arc::new(tokio::sync::Semaphore::new(RUNNING)),
        }
    }
}

/// Held for as long as a search runs, also when its device stops waiting.
struct Pass {
    gate: Arc<SearchGate>,
    person: String,
}

impl SearchGate {
    fn enter(self: &Arc<Self>, person: &str, now: Instant) -> Option<Pass> {
        let mut busy = self.busy.lock().unwrap_or_else(PoisonError::into_inner);
        if busy.contains(person) || !self.rate.allow(person, now) {
            return None;
        }
        busy.insert(person.to_owned());
        Some(Pass {
            gate: self.clone(),
            person: person.to_owned(),
        })
    }
}

impl Drop for Pass {
    fn drop(&mut self) {
        let mut busy = (self.gate.busy.lock()).unwrap_or_else(PoisonError::into_inner);
        busy.remove(&self.person);
    }
}

#[derive(Deserialize)]
struct SearchRequest {
    query: String,
}

pub(super) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new().route(
        "/api/search",
        post(search::<R>).layer(DefaultBodyLimit::max(SEARCH_BODY)),
    )
}

/// The rules for asking, shared with the app and served to the phone page.
pub(super) async fn script() -> Response {
    served(JS, include_str!("../../../../src/lib/text-search.js"), None)
}

async fn search<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Json(input): Json<SearchRequest>,
) -> Result<Response, ApiError> {
    let who = authed(&s, &headers)?;
    share::search::text_query(&input.query).map_err(storage_error)?;
    let pass = (s.searches.enter(&who.roster_key, Instant::now()))
        .ok_or_else(|| ApiError(StatusCode::TOO_MANY_REQUESTS, BUSY.to_owned()))?;
    // At most one waits here for each person at the table.
    let turn = (s.searches.running.clone().acquire_owned().await).map_err(|_| poisoned())?;
    tokio::task::spawn_blocking(move || {
        let _held = (pass, turn);
        let state = s.app.state::<AppState>();
        let found =
            share::search::shared_search(&state, &input.query, Some(&who.viewer()), who.map_fog_v1)
                .map_err(storage_error)?;
        // The seat may have been given to someone else meanwhile.
        if authorize(&s, bearer(&headers), false)?.epoch != who.epoch {
            return Err(ApiError(StatusCode::NOT_FOUND, "not shared".to_owned()));
        }
        Ok(([(header::CACHE_CONTROL, "no-store")], Json(found)).into_response())
    })
    .await
    .map_err(|_| poisoned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_search_at_a_time_and_a_limited_number_in_a_row() {
        let gate = Arc::new(SearchGate::default());
        let now = Instant::now();
        let first = gate.enter("tam", now).unwrap();
        assert!(gate.enter("tam", now).is_none());
        // Someone else is not held up, and time does not end a running one.
        assert!(gate.enter("ada", now).is_some());
        assert!(gate.enter("tam", now + WINDOW).is_none());
        drop(first);
        for _ in 1..PER_WINDOW {
            assert!(gate.enter("tam", now).is_some());
        }
        assert!(gate.enter("tam", now).is_none());
        assert!(gate.enter("tam", now + WINDOW).is_some());
        assert!(gate.busy.lock().unwrap().is_empty());
    }
}
