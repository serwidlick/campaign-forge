//! What a player gets of the theory board. The only place that decides it.
//!
//! While the Theories plugin is off or for the GM only: nothing. Otherwise a
//! list of what is named below and nothing else: IDs, the text of written
//! cards, which page a pin is of, where cards are, labels, and who added
//! them by the name everyone at the table knows.
//!
//! A pin to a page this player cannot open is left out, with every thread
//! touching it. Nothing says so: no count, gap, or placeholder, and nothing
//! about the file, whose version and times change with it.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::roster::display_name;
use super::{Viewer, shared_versions};
use crate::storage::theories::{Content, KIND, Refusal};
use crate::storage::{AppState, Extra, StorageError, looks_like_uuid};
use crate::table::players::PlayerRecord;

/// The board as one player may see it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedBoard {
    /// `None` until someone at the table starts one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_only: bool,
    #[serde(default)]
    pub cards: Vec<SharedCard>,
    #[serde(default)]
    pub threads: Vec<SharedThread>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedCard {
    pub id: String,
    /// The page a pin is of. The device already has its name and portrait.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub x: u64,
    pub y: u64,
    /// Who added it, as a name.
    pub by: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedThread {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: String,
    pub by: String,
}

/// A theory page is not for a shared screen either, unlike other private
/// pages: the players wrote it for themselves.
pub(super) fn kept_from_screens(kind: &str, extra: &Extra) -> bool {
    kind.trim().eq_ignore_ascii_case(KIND) || extra.contains_key(KIND)
}

/// How an author is kept in the file: a player ID, or a guest's table name.
/// A guest whose name is written like an ID could pass for a player.
pub(crate) fn author(viewer: &Viewer<'_>) -> String {
    match viewer.player_id {
        Some(id) => id.to_owned(),
        None if looks_like_uuid(viewer.name.trim()) => "Guest".to_owned(),
        None => viewer.name.trim().to_owned(),
    }
}

fn author_name(by: &str, players: &[PlayerRecord]) -> String {
    match players.iter().find(|player| player.id == by) {
        Some(player) => display_name(&player.name),
        // A player the GM has removed since.
        None if by.trim().is_empty() || looks_like_uuid(by) => "Someone".to_owned(),
        None => display_name(by),
    }
}

/// The board for someone who can open `pages`, or `None` while the plugin
/// is off for players.
pub(crate) fn for_pages(
    state: &AppState,
    pages: &HashSet<String>,
) -> Result<Option<SharedBoard>, StorageError> {
    let board = match state.party_theories()? {
        Err(_) => return Ok(None),
        Ok(None) => return Ok(Some(SharedBoard::default())),
        Ok(Some(board)) => board,
    };
    let players = crate::table::players::load(state);
    let rows = board.rows.seen_by(pages);
    Ok(Some(SharedBoard {
        id: Some(board.id),
        read_only: board.read_only,
        cards: rows
            .cards
            .into_iter()
            .map(|card| {
                let (element, text) = match card.content {
                    Content::Page(id) => (Some(id), None),
                    Content::Text(text) => (None, Some(text)),
                };
                SharedCard {
                    id: card.id,
                    element,
                    text,
                    x: card.x,
                    y: card.y,
                    by: author_name(&card.by, &players),
                }
            })
            .collect(),
        threads: rows
            .threads
            .into_iter()
            .map(|thread| SharedThread {
                id: thread.id,
                from: thread.from,
                to: thread.to,
                label: thread.label,
                by: author_name(&thread.by, &players),
            })
            .collect(),
    }))
}

/// Every page this player can open now, a secret they have learned
/// included. That is more than `shared_ids`, which other pages may link to.
pub(crate) fn pages_of(
    state: &AppState,
    viewer: &Viewer<'_>,
    capable: bool,
) -> Result<HashSet<String>, StorageError> {
    Ok(shared_versions(state, Some(viewer), capable)?
        .into_iter()
        .map(|page| page.summary.meta.id)
        .collect())
}

/// Whether a refusal is about the request rather than what is on the board.
pub(crate) fn is_missing(refusal: Refusal) -> bool {
    matches!(refusal, Refusal::Gone | Refusal::NoPage | Refusal::Off)
}
