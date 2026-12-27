//! The theory board over HTTP:
//!
//! ```text
//! POST /api/theories               start the party's board, or find it
//! POST /api/theories/{id}/edits    one edit: {op, …}
//! ```
//!
//! Both answer with the board as this player may see it. Everyone else hears
//! of a change on their live socket. A board carries `rev`, which goes up
//! when, and only when, this seat's own view of it changes: it orders an
//! answer and a live frame, and says nothing about cards the player cannot
//! see. `share::theories` decides what is in a view.

use std::collections::HashSet;

use super::*;
use crate::storage::theories::{Edit, Refusal};
use share::theories::SharedBoard;

/// One edit is at most a card's worth of text.
pub(super) const EDIT_LIMIT: usize = 8 * 1024;
/// Edits a seat may make at once, and how many it gets back per second.
const BURST: f64 = 40.0;
const PER_SECOND: f64 = 4.0;

/// A board as sent to one seat.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardFrame {
    /// Names this seat's run of `rev`: revisions of another do not compare.
    pub view: String,
    pub rev: u64,
    #[serde(flatten)]
    pub board: SharedBoard,
}

struct Seat {
    view: String,
    rev: u64,
    last: Option<SharedBoard>,
    tokens: f64,
    refilled: Instant,
}

/// What the table remembers about each seat's board.
#[derive(Default)]
pub(super) struct Desk(Mutex<HashMap<String, Arc<Mutex<Seat>>>>);

impl Desk {
    fn seat(&self, token: &str, seated: impl Fn(&str) -> bool) -> Arc<Mutex<Seat>> {
        let mut seats = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(seat) = seats.get(token) {
            return seat.clone();
        }
        seats.retain(|token, _| seated(token));
        let seat = Arc::new(Mutex::new(Seat {
            view: uuid::Uuid::new_v4().to_string(),
            rev: 0,
            last: None,
            tokens: BURST,
            refilled: Instant::now(),
        }));
        seats.insert(token.to_owned(), seat.clone());
        seat
    }
}

fn seat_of<R: tauri::Runtime>(s: &Served<R>, token: &str) -> Arc<Mutex<Seat>> {
    s.theories.seat(token, |token| {
        s.players
            .lock()
            .is_ok_and(|seats| seats.contains_key(token))
    })
}

impl Seat {
    fn take(&mut self, now: Instant) -> bool {
        let waited = now.saturating_duration_since(self.refilled).as_secs_f64();
        self.tokens = (self.tokens + waited * PER_SECOND).min(BURST);
        self.refilled = now;
        let ok = self.tokens >= 1.0;
        if ok {
            self.tokens -= 1.0;
        }
        ok
    }

    fn stamp(&mut self, board: SharedBoard) -> BoardFrame {
        if self.last.as_ref() != Some(&board) {
            self.rev += 1;
            self.last = Some(board.clone());
        }
        BoardFrame {
            view: self.view.clone(),
            rev: self.rev,
            board,
        }
    }
}

/// The campaign changed while a view of it was put together.
pub(super) struct Stale;

/// The board for one seat, which can open `pages` as of `revision` of the
/// campaign, or `None` while the plugin is off for players.
pub(super) fn frame<R: tauri::Runtime>(
    s: &Served<R>,
    token: &str,
    pages: &HashSet<String>,
    revision: u64,
) -> Result<Option<BoardFrame>, Stale> {
    let state = s.app.state::<AppState>();
    let seat = seat_of(s, token);
    // Held from reading the board until it has its number, so numbers are in
    // the order the boards were read.
    let mut seat = seat
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Ok(board) = share::theories::for_pages(&state, pages) else {
        return Ok(None);
    };
    // A page withdrawn meanwhile must not leave its card in.
    if state.version() != revision {
        return Err(Stale);
    }
    Ok(board.map(|board| seat.stamp(board)))
}

pub(super) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new()
        .route("/api/theories", post(start))
        .route("/api/theories/{id}/edits", post(edit))
        .layer(DefaultBodyLimit::max(EDIT_LIMIT))
        .route("/theories/{file}", get(file))
}

/// What the phone page loads for the board, by the names it asks for.
const FILES: [(&str, &str, &str); 3] = [
    (
        "board.js",
        JS,
        include_str!("../../../../src/lib/theories/board.js"),
    ),
    (
        "page.js",
        JS,
        include_str!("../../../../src/lib/theories/page.js"),
    ),
    (
        "page.css",
        CSS,
        include_str!("../../../../src/lib/theories/page.css"),
    ),
];

async fn file(Path(name): Path<String>) -> Response {
    match FILES.iter().find(|(file, ..)| *file == name) {
        Some((_, kind, body)) => served(kind, *body, None),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Serialize)]
struct Answer {
    /// The card or thread the edit was about: a new one's ID is the host's.
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    board: BoardFrame,
}

fn refused(refusal: Refusal) -> ApiError {
    let status = if share::theories::is_missing(refusal) {
        StatusCode::NOT_FOUND
    } else if refusal == Refusal::Invalid {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::CONFLICT
    };
    ApiError(status, refusal.message().to_owned())
}

/// A player is never told which file, or what about it, went wrong.
fn failed(_: crate::storage::StorageError) -> ApiError {
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        "The board could not be saved. Try again.".to_owned(),
    )
}

async fn start<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
) -> Result<Json<Answer>, ApiError> {
    let who = authed(&s, &headers)?;
    run(s, who, &headers, |state, _| {
        Ok(state.start_theories()?.map(|()| None))
    })
    .await
}

async fn edit<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    FromSeat(who, Json(input)): FromSeat<Json<Edit>>,
) -> Result<Json<Answer>, ApiError> {
    run(s, who, &headers, move |state, who| {
        let viewer = who.viewer();
        let pages = share::theories::pages_of(state, &viewer, who.map_fog_v1)?;
        let by = share::theories::author(&viewer);
        Ok(state.edit_theories(&id, &by, input, &pages)?.map(Some))
    })
    .await
}

type Outcome = Result<Result<Option<String>, Refusal>, crate::storage::StorageError>;

async fn run<R: tauri::Runtime>(
    s: Served<R>,
    who: Who,
    headers: &HeaderMap,
    change: impl FnOnce(&AppState, &Who) -> Outcome + Send + 'static,
) -> Result<Json<Answer>, ApiError> {
    let token = bearer(headers).to_owned();
    if !who.theories_v1 {
        return Err(refused(Refusal::Off));
    }
    if who.gm {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "The board is the players'. The GM can read it.".to_owned(),
        ));
    }
    {
        let seat = seat_of(&s, &token);
        let mut seat = seat.lock().map_err(|_| poisoned())?;
        if !seat.take(Instant::now()) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "That was a lot of changes at once. Wait a moment and try again.".to_owned(),
            ));
        }
    }
    tokio::task::spawn_blocking(move || {
        let state = s.app.state::<AppState>();
        let id = change(&state, &who).map_err(failed)?.map_err(refused)?;
        // The answer is their view after the edit.
        for _ in 0..10 {
            let revision = state.version();
            let who = authorize(&s, &token, false)?;
            let pages =
                share::theories::pages_of(&state, &who.viewer(), who.map_fog_v1).map_err(failed)?;
            match frame(&s, &token, &pages, revision) {
                Ok(Some(board)) => return Ok(Json(Answer { id, board })),
                Ok(None) => return Err(refused(Refusal::Off)),
                Err(Stale) => {}
            }
        }
        Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "The table is busy. Try again.".to_owned(),
        ))
    })
    .await
    .map_err(|_| poisoned())?
}

/// The plugins a device is told of. One whose app has no board is not told
/// that there is one.
pub(super) fn known_to(
    mut plugins: Vec<share::plugins::SharedPlugin>,
    theories: bool,
) -> Vec<share::plugins::SharedPlugin> {
    plugins.retain(|plugin| theories || plugin.id != crate::storage::plugins::THEORIES);
    plugins
}
