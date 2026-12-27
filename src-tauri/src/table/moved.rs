//! Finding a joined table again after its host moved to another network
//! address. The app goes on trying the old address meanwhile.
//!
//! Anyone on the network can announce a table or answer to `forge.local`,
//! so an address found here is only a candidate. It is asked for the host
//! proof and nothing else, and the seat moves only to a host that holds the
//! key remembered from joining.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream::FuturesUnordered;
use tauri::State;

use super::client::{Session, SessionInfo};
use super::{CommandResult, TableState, discovery, lock};

/// How long one search listens. The frontend starts them, and rests between.
const SEARCH: Duration = Duration::from_secs(10);
const LOOK_EVERY: Duration = Duration::from_millis(250);

/// The most addresses one search asks, however many are announced.
const MAX_ASKED: usize = 16;

/// Looks for the joined table at another address and moves this seat there.
/// `None` when it was not found, answered again by itself, or was left.
#[tauri::command]
pub async fn table_find_moved(table: State<'_, TableState>) -> CommandResult<Option<SessionInfo>> {
    let Some(lost) = lock(&table.client)?.clone() else {
        return Ok(None);
    };
    let (Some(id), Some(port)) = (lost.provable_table(), lost.port()) else {
        return Ok(None);
    };
    let search = discovery::Search::start(id, port)?;
    Ok(find(&table, &lost, SEARCH, || search.endpoints()).await)
}

/// Asks each address `look` reports, once, until one proves to be the table
/// `lost` sat at.
pub(super) async fn find(
    table: &TableState,
    lost: &Session,
    within: Duration,
    look: impl Fn() -> Vec<SocketAddr>,
) -> Option<SessionInfo> {
    let mut asked = HashSet::new();
    let mut answers = FuturesUnordered::new();
    let mut tick = tokio::time::interval(LOOK_EVERY);
    let end = tokio::time::sleep(within);
    tokio::pin!(end);
    loop {
        tokio::select! {
            _ = &mut end => return None,
            Some(found) = answers.next() => {
                if let Some(session) = found {
                    return table.move_seat(lost, session);
                }
            }
            _ = tick.tick() => {
                if !table.is_lost(lost) {
                    return None;
                }
                for endpoint in look() {
                    if asked.len() < MAX_ASKED && asked.insert(endpoint) {
                        answers.push(lost.at(endpoint));
                    }
                }
            }
        }
    }
}

impl TableState {
    /// Whether this is still the joined seat, and still without its table.
    fn is_lost(&self, seat: &Session) -> bool {
        self.client.lock().is_ok_and(|now| {
            now.as_ref()
                .is_some_and(|now| now.same_seat(seat) && !now.is_live())
        })
    }

    /// Puts the session at the new address in place of the one at the old,
    /// in one step, so no request mixes the two.
    fn move_seat(&self, lost: &Session, moved: Session) -> Option<SessionInfo> {
        let mut client = self.client.lock().ok()?;
        let old = client
            .as_ref()
            .filter(|now| now.same_seat(lost) && !now.is_live())?;
        // Whatever still waits on the old address goes on at the new one:
        // see `table_next_event`.
        old.disconnect();
        let info = moved.summary();
        *client = Some(moved);
        Some(info)
    }

    /// The joined session, when `old` is the same seat before it moved.
    pub(super) fn moved_from(&self, old: &Session) -> Option<Session> {
        let client = self.client.lock().ok()?;
        client
            .as_ref()
            .filter(|now| now.same_seat(old) && !now.same_place(old))
            .cloned()
    }
}
