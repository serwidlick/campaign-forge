//! The poll on a TV. It lies over whatever the TV shows, so it has its own
//! long poll: votes never redraw a scene, renew its lease or stand in for a
//! paint receipt. The same display credential authorises it.
use super::delivery::{check_origin, private};
use super::*;
use axum::http::Uri;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ask {
    /// The answer the TV already shows; absent on its first request.
    seq: Option<u64>,
}

/// Answers as soon as the TV should show something else, and otherwise
/// before its request times out.
pub(super) async fn question<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    headers: HeaderMap,
    Json(req): Json<Ask>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    let token = bearer(&headers);
    let deadline = tokio::time::Instant::now() + POLL;
    let mut closed = s.closing.clone();
    let mut votes = s.polls.subscribe();
    loop {
        // Before reading either, so a change in between is not missed.
        votes.borrow_and_update();
        let (blanked, mut screen) = s
            .screen
            .with_tv(token, |tv, _| {
                if tv.token.as_deref() != Some(token) || tv.phase != Phase::Connected {
                    return Err(ENDED.into());
                }
                tv.question = req.seq;
                Ok((tv.blanked, tv.changed.subscribe()))
            })
            .map_err(|e| ApiError(StatusCode::UNAUTHORIZED, e))?;
        let (seq, poll) = s.polls.on_screen(blanked);
        if req.seq != Some(seq) || tokio::time::Instant::now() >= deadline {
            return Ok(private(json!({"seq": seq, "poll": poll})));
        }
        tokio::select! {
            _ = closed.changed() => {
                return Err(ApiError(StatusCode::GONE, CLOSED_MESSAGE.into()));
            }
            _ = votes.changed() => {}
            _ = screen.changed() => {}
            () = tokio::time::sleep_until(deadline) => {}
        }
    }
}

impl ScreenHub {
    /// How many TVs are connected, and how many of them have confirmed a
    /// poll put up at `shown` (when, and at which revision).
    pub(in crate::table) fn question_screens(
        &self,
        shown: Option<(Instant, u64)>,
    ) -> (usize, usize) {
        self.change(|displays, _| {
            let tvs = displays
                .slots
                .iter()
                .filter(|tv| tv.phase == Phase::Connected);
            let showing = tvs.clone().filter(|tv| {
                shown.is_some_and(|(at, revision)| {
                    tv.question.is_some_and(|seq| seq >= revision)
                        && tv.blanked.is_none_or(|blanked| at > blanked)
                })
            });
            Ok((tvs.count(), showing.count()))
        })
        .unwrap_or_default()
    }
}
