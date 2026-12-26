//! What a player gets of the party stash. The only place that decides it.
//!
//! While the Party stash plugin is off or for the GM only: nothing, not even
//! that there is one. Otherwise, of every entry the GM offers: its ID, what
//! it is called, what is left, weight, the public notes and the names of the
//! players who took some. Its Item page is named only to someone who can
//! open that page. Never: prepared entries, GM notes, the file's body,
//! private titles, whose character took something, file versions or the ID
//! of another player's claim.
//!
//! A sheet never stores which Item page a row came from. Someone who can
//! open both pages is told here instead, for as long as they can.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{Viewer, page_visible_to};
use crate::storage::stash::{Claim, ClaimState, Entry, StashSource};
use crate::storage::{AppState, StorageError, TableEntry};

/// The kind of page an entry may point at.
pub const ITEM_KIND: &str = "item";

/// Said of an entry whose page the players don't know, whatever the reason.
const UNIDENTIFIED: &str = "Unidentified item";
const COINS: &str = "Coins";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedStash {
    /// `false` once, when the stash closes for someone who had it open.
    pub open: bool,
    /// Taking something waits for the GM.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub approval: bool,
    /// The campaign keeps no sheets, so a player holds things, not a
    /// character.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub held: bool,
    #[serde(default)]
    pub entries: Vec<SharedEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<RowLink>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedEntry {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qty: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coins: Option<BTreeMap<String, u64>>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub weight: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub notes: String,
    /// Its Item page, for a viewer who can open that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    /// Who has some of it, by the name everyone at the table knows.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub claimed_by: Vec<String>,
    /// The viewer's own claims.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mine: Vec<OwnClaim>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnClaim {
    pub id: String,
    pub state: ClaimState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qty: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coins: Option<BTreeMap<String, u64>>,
}

/// A row on a character sheet and the Item page it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowLink {
    pub character: String,
    pub row: String,
    pub item: String,
}

/// What everyone calls an entry: the name the GM gave it, else the title of
/// its Item page if everyone can see that page. The same for all viewers, as
/// it also ends up on a sheet.
pub(crate) fn public_name(entry: &Entry, page: Option<&TableEntry>) -> String {
    if let Some(name) = &entry.name {
        return name.clone();
    }
    if entry.item.is_none() {
        return if entry.amount.coins().is_some() {
            COINS.into()
        } else {
            UNIDENTIFIED.into()
        };
    }
    page.filter(|page| !page.duplicate)
        .map(|page| &page.summary.meta)
        .filter(|meta| meta.kind == ITEM_KIND && page_visible_to(&meta.kind, &meta.extra, None))
        .map(|meta| meta.name.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|name| !name.is_empty() && name.len() <= 500)
        .unwrap_or_else(|| UNIDENTIFIED.into())
}

/// Whether a player made this claim. The GM's own gifts are nobody's to undo
/// but the GM's. A guest has only a name, which goes no further here than it
/// does for editing a sheet: the caller checks the character as well.
pub(crate) fn is_theirs(claim: &Claim, viewer: &Viewer<'_>) -> bool {
    !claim.given
        && match (&claim.by, viewer.player_id) {
            (Some(by), Some(id)) => by == id,
            (None, None) => {
                claim.character.is_some()
                    && claim
                        .by_name
                        .trim()
                        .eq_ignore_ascii_case(viewer.name.trim())
            }
            _ => false,
        }
}

/// The stash as one viewer may see it, or `None` while it is not open to
/// players. `visible` holds the pages this viewer can open.
pub(crate) fn for_viewer(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
    visible: impl Fn(&str) -> bool,
) -> Result<Option<SharedStash>, StorageError> {
    let Some(source) = state.stash_for_players()? else {
        return Ok(None);
    };
    let pages = state.table_entries()?;
    Ok(Some(project(&source, &pages, viewer, visible)))
}

fn project(
    source: &StashSource,
    pages: &[TableEntry],
    viewer: Option<&Viewer<'_>>,
    visible: impl Fn(&str) -> bool,
) -> SharedStash {
    let page = |id: &str| pages.iter().find(|page| page.summary.meta.id == id);
    // A page that is no longer an Item is not this entry's any more.
    let openable =
        |id: &str| visible(id) && page(id).is_some_and(|page| page.summary.meta.kind == ITEM_KIND);
    let entries = source
        .entries
        .iter()
        .filter(|entry| entry.offered && entry.problem.is_none())
        .map(|entry| {
            let claims = || source.claims.iter().filter(|c| c.entry == entry.id);
            let mut claimed_by = Vec::new();
            for claim in claims().filter(|claim| claim.state.holds()) {
                let name = claim.by_name.trim();
                if !name.is_empty() && !claimed_by.iter().any(|other| other == name) {
                    claimed_by.push(name.to_owned());
                }
            }
            SharedEntry {
                id: entry.id.clone(),
                name: public_name(entry, entry.item.as_deref().and_then(page)),
                qty: entry.remaining.qty(),
                coins: entry.remaining.coins().cloned(),
                weight: entry.weight.clone(),
                notes: entry.notes.clone(),
                item: entry.item.clone().filter(|id| openable(id)),
                claimed_by,
                mine: claims()
                    .filter(|claim| viewer.is_some_and(|viewer| is_theirs(claim, viewer)))
                    .map(|claim| OwnClaim {
                        id: claim.id.clone(),
                        state: claim.state,
                        qty: claim.amount.qty(),
                        coins: claim.amount.coins().cloned(),
                    })
                    .collect(),
            }
        })
        .collect();
    let links = source
        .claims
        .iter()
        .filter(|claim| claim.state == ClaimState::Done)
        .filter_map(|claim| {
            let entry = source.entries.iter().find(|e| e.id == claim.entry)?;
            Some(RowLink {
                character: claim.character.clone().filter(|id| visible(id))?,
                row: claim.row.clone()?,
                item: entry.item.clone().filter(|id| openable(id))?,
            })
        })
        .collect();
    SharedStash {
        open: true,
        approval: source.approval,
        held: source.held,
        entries,
        links,
    }
}

/// The stash for the GM's player preview, with the pages that player can
/// open worked out here.
pub fn preview(
    state: &AppState,
    viewer: Option<&Viewer<'_>>,
) -> Result<Option<SharedStash>, StorageError> {
    let visible = super::shared_ids(&super::shared_versions(state, viewer, true)?);
    for_viewer(state, viewer, |id| visible.contains(id))
}
