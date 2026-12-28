//! The party stash: `stash/party.md`, a private file of the GM's, like the
//! ones in `scenes/`. It sits outside `elements/`, so it is never a page, a
//! search hit or something ordinary sharing could send. What players get of
//! it is decided by `table/share/stash.rs` alone.
//!
//! ```text
//! entries:   what is in it. `state` is prepared (the GM's) or offered.
//! claims:    who took what. What is left of an entry is its amount less the
//!            claims that hold some of it, worked out on every read.
//! ```
//!
//! [`file`] reads and writes the format, [`ledger`] moves things between the
//! stash and a character sheet without ever having them in both or neither.

mod file;
mod ledger;
#[cfg(test)]
mod tests;

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_yaml_ng::{Mapping, Value as Yaml};

use super::plugins::{Audience, PARTY_STASH, audience_of};
use super::*;
use crate::table::players::{self, PlayerRecord};
use crate::table::share::{self, Viewer};
pub(super) use file::SHEET_COINS;
use file::is_change;
use file::{Amount, Coins, Doc, Stash};
pub(crate) use file::{Claim, ClaimState, Entry};

/// Why a change to the stash did not happen. The first three say nothing
/// about what the stash holds, and are all a player learns about anything
/// they may not see.
#[derive(Debug, thiserror::Error)]
pub enum StashError {
    #[error("The party stash isn't open.")]
    Closed,
    #[error("That isn't in the party stash any more.")]
    Gone,
    #[error("You can only do this for a character of your own.")]
    NotYours,
    /// Someone else was first, or something changed underneath.
    #[error("{0}")]
    Taken(String),
    #[error("{0}")]
    Refused(String),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

fn refused(message: impl Into<String>) -> StashError {
    StashError::Refused(message.into())
}

/// A player taking something. Never carries what the item is.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlayerClaim {
    /// Made by the client and kept for retries, so a lost answer can't turn
    /// one claim into two.
    pub id: String,
    pub entry: String,
    #[serde(default)]
    pub character: Option<String>,
    #[serde(default)]
    pub qty: Option<u64>,
    #[serde(default)]
    pub coins: Option<Coins>,
}

/// The GM handing something to a character, or to a player in a campaign
/// without sheets.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Give {
    pub campaign_id: String,
    pub id: String,
    pub entry: String,
    #[serde(default)]
    pub character: Option<String>,
    #[serde(default)]
    pub player: Option<String>,
    #[serde(default)]
    pub qty: Option<u64>,
    #[serde(default)]
    pub coins: Option<Coins>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SettleAction {
    Approve,
    Refuse,
    /// Take it off the sheet and put it back.
    Undo,
    /// Put it back without touching the sheet.
    ReturnOnly,
    /// An interrupted write did reach the sheet, says the GM.
    Finish,
    /// An interrupted write did not.
    PutBack,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settle {
    pub campaign_id: String,
    pub claim: String,
    pub action: SettleAction,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StashEdit {
    pub campaign_id: String,
    pub change: StashChange,
}

/// One edit by the GM. `expected` holds the original values of the fields
/// it is about: an edit from another device since then is never overwritten.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum StashChange {
    Add {
        id: String,
        fields: Extra,
    },
    Update {
        id: String,
        expected: Extra,
        fields: Extra,
    },
    Remove {
        id: String,
        expected: Extra,
    },
    Settings {
        expected: Extra,
        fields: Extra,
    },
    Notes {
        expected: String,
        text: String,
    },
}

/// The stash as the GM's editor shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashView {
    pub campaign_id: String,
    /// Made by a newer version of the app: look, don't touch.
    pub read_only: bool,
    pub approval: bool,
    pub units: Vec<String>,
    pub entries: Vec<EntryView>,
    pub claims: Vec<ClaimView>,
    pub notes: String,
    pub problems: Vec<String>,
    /// Other Markdown files beside this one, such as a conflicted copy.
    pub copies: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryView {
    pub id: String,
    pub state: &'static str,
    pub item: Option<String>,
    pub name: Option<String>,
    pub qty: Option<u64>,
    pub coins: Option<Coins>,
    pub remaining_qty: Option<u64>,
    pub remaining_coins: Option<Coins>,
    pub weight: String,
    pub notes: String,
    pub gm_notes: String,
    /// What players call it.
    pub public_name: String,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimView {
    pub id: String,
    pub entry: String,
    pub character: Option<String>,
    pub by: Option<String>,
    pub by_name: String,
    pub given: bool,
    pub qty: Option<u64>,
    pub coins: Option<Coins>,
    pub row: Option<String>,
    pub state: ClaimState,
    pub at: String,
    /// For an interrupted item claim: whether its row is on the sheet now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_sheet: Option<bool>,
}

/// What `table/share/stash.rs` projects from. Never sent anywhere as it is.
pub(crate) struct StashSource {
    pub approval: bool,
    /// No sheets here: the stash itself says who holds what.
    pub held: bool,
    pub entries: Vec<Entry>,
    pub claims: Vec<Claim>,
}

/// Mirrors `rulesOf` in `src/features/templates/rulesets.ts`: a campaign
/// uses the D&D 5e sheet unless it says otherwise.
fn without_sheets(meta: &CampaignMeta) -> bool {
    meta.extra.get("rules").and_then(Value::as_str) == Some("generic")
}

fn audience(meta: &CampaignMeta) -> Audience {
    audience_of(&meta.extra, PARTY_STASH)
}

impl AppState {
    /// The stash for players, or `None` while the plugin is not on for them.
    pub(crate) fn stash_for_players(&self) -> Result<Option<StashSource>, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        if !audience(&open.meta).includes_players() {
            return Ok(None);
        }
        let mut source = StashSource {
            approval: false,
            held: without_sheets(&open.meta),
            entries: Vec::new(),
            claims: Vec::new(),
        };
        // A file that can't be read is the GM's to fix. Players see nothing in it.
        if let Ok(doc) = Doc::load(&open.root)
            && !doc.read_only()
        {
            let stash = doc.parse();
            source.approval = stash.approval;
            source.entries = stash.entries;
            source.claims = stash.claims;
        }
        Ok(Some(source))
    }

    pub fn read_stash(&self) -> Result<StashView, StashError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        Ok(view(open, &Doc::load(&open.root)?))
    }

    pub fn edit_stash(&self, edit: StashEdit) -> Result<StashView, StashError> {
        self.change_stash(Some(&edit.campaign_id), |change| {
            apply(change, edit.change)?;
            Ok(view(change.open, &change.doc))
        })
    }

    pub fn give_stash(&self, give: Give) -> Result<StashView, StashError> {
        self.change_stash(Some(&give.campaign_id), |change| {
            change.give(&give)?;
            Ok(view(change.open, &change.doc))
        })
    }

    pub fn settle_stash(&self, settle: Settle) -> Result<StashView, StashError> {
        self.change_stash(Some(&settle.campaign_id), |change| {
            change.settle_claim(&settle.claim, settle.action)?;
            Ok(view(change.open, &change.doc))
        })
    }

    /// A player's claim. Repeating it with the same ID answers with what
    /// became of the first one.
    pub(crate) fn claim_stash(
        &self,
        viewer: &Viewer<'_>,
        claim: PlayerClaim,
    ) -> Result<ClaimState, StashError> {
        self.change_stash(None, |change| change.claim(viewer, claim))
    }

    /// A player putting back something they took, or withdrawing a request.
    pub(crate) fn return_stash(
        &self,
        viewer: &Viewer<'_>,
        id: &str,
    ) -> Result<ClaimState, StashError> {
        self.change_stash(None, |change| change.give_back(viewer, id))
    }

    /// Finishes claims an earlier run of the app was interrupted in, where
    /// the sheet shows that only the last step was missing.
    pub(super) fn recover_stash(&self) {
        if self.root().is_ok_and(|root| !file::path(&root).is_file()) {
            return;
        }
        let campaign = self.current_campaign().map(|meta| meta.id);
        if let Err(err) = self.change_stash(campaign.as_deref(), |_| Ok(())) {
            eprintln!("party stash: could not finish interrupted claims: {err}");
        }
    }

    /// Runs one change under the campaign lock, against the files as they
    /// are on disk now. `campaign` is the one the GM was looking at; `None`
    /// is a player, for whom the plugin has to be on.
    fn change_stash<T>(
        &self,
        campaign: Option<&str>,
        run: impl FnOnce(&mut Change<'_>) -> Result<T, StashError>,
    ) -> Result<T, StashError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let meta = campaign::open(&open.root)?;
        if meta.id != open.meta.id || campaign.is_some_and(|id| id != meta.id) {
            return Err(match campaign {
                Some(_) => refused("The open campaign changed."),
                None => StashError::Closed,
            });
        }
        if campaign.is_none() && !audience(&meta).includes_players() {
            return Err(StashError::Closed);
        }
        let doc = Doc::load(&open.root)?;
        if doc.read_only() {
            return Err(match campaign {
                Some(_) => refused(
                    "A newer version of Campaign Forge wrote this stash. Update this app to change it.",
                ),
                None => StashError::Gone,
            });
        }
        let mut change = Change {
            without_sheets: without_sheets(&meta),
            players: players::of(&meta),
            open,
            doc,
            note: DiskChanges::default(),
        };
        let result = change.recover().and_then(|()| run(&mut change));
        // Even a change that failed half way has to be announced.
        let note = change.note;
        drop(guard);
        if !note.is_empty() {
            self.bump_with(note);
        }
        result
    }
}

/// One change to the stash, holding the campaign lock.
struct Change<'a> {
    open: &'a mut OpenCampaign,
    doc: Doc,
    without_sheets: bool,
    players: Vec<PlayerRecord>,
    note: DiskChanges,
}

impl Change<'_> {
    fn save(&mut self) -> Result<(), StashError> {
        self.doc.save(&self.open.root)?;
        self.note.stash_changed = true;
        Ok(())
    }

    fn public_name(&self, entry: &Entry) -> String {
        share::stash::public_name(entry, self.open.table_index.get(item_of(entry)))
    }
}

fn item_of(entry: &Entry) -> &str {
    entry.item.as_deref().unwrap_or_default()
}

fn view(open: &OpenCampaign, doc: &Doc) -> StashView {
    let stash = doc.parse();
    let entries = stash
        .entries
        .iter()
        .map(|entry| EntryView {
            id: entry.id.clone(),
            state: if entry.offered { "offered" } else { "prepared" },
            item: entry.item.clone(),
            name: entry.name.clone(),
            qty: entry.amount.qty(),
            coins: entry.amount.coins().cloned(),
            remaining_qty: entry.remaining.qty(),
            remaining_coins: entry.remaining.coins().cloned(),
            weight: entry.weight.clone(),
            notes: entry.notes.clone(),
            gm_notes: entry.gm_notes.clone(),
            public_name: share::stash::public_name(entry, open.table_index.get(item_of(entry))),
            problem: entry.problem.clone(),
        })
        .collect();
    let claims = stash
        .claims
        .iter()
        .map(|claim| ClaimView {
            id: claim.id.clone(),
            entry: claim.entry.clone(),
            character: claim.character.clone(),
            by: claim.by.clone(),
            by_name: claim.by_name.clone(),
            given: claim.given,
            qty: claim.amount.qty(),
            coins: claim.amount.coins().cloned(),
            row: claim.row.clone(),
            state: claim.state,
            at: claim.at.clone(),
            on_sheet: if claim.state.unfinished() {
                on_sheet(open, claim)
            } else {
                None
            },
        })
        .collect();
    StashView {
        campaign_id: open.meta.id.clone(),
        read_only: doc.read_only(),
        approval: stash.approval,
        units: stash.units,
        entries,
        claims,
        notes: doc.body.clone(),
        problems: stash.problems,
        copies: file::copies(&open.root),
    }
}

fn on_sheet(open: &OpenCampaign, claim: &Claim) -> Option<bool> {
    let row = claim.row.as_deref()?;
    let path = open.index.get(claim.character.as_deref()?)?;
    let page = elements::read(&open.root, path).ok()?;
    Some(
        page.meta
            .extra
            .get("sheet")?
            .get("inventory")
            .and_then(Value::as_array)
            .is_some_and(|rows| rows.iter().any(|r| r["id"] == row)),
    )
}

/// The fields of an entry an edit may name.
const FIELDS: [&str; 8] = [
    "state", "item", "name", "qty", "weight", "coins", "notes", "gmNotes",
];

/// A field as compared with what an editor had: missing, `null` and blank
/// are the same, and an entry without a `qty` is one of something.
fn current(raw: &Yaml, key: &str) -> Value {
    let value = raw
        .get(key)
        .and_then(|v| serde_json::to_value(v).ok())
        .unwrap_or_default();
    if key == "qty" && value.is_null() && raw.get("coins").is_none_or(Yaml::is_null) {
        return 1.into();
    }
    comparable(key, value)
}

fn comparable(key: &str, value: Value) -> Value {
    match value.as_str() {
        // The editor is shown the name without the spaces around it.
        Some(name) if key == "name" && !name.trim().is_empty() => name.trim().into(),
        _ => blank_is_null(value),
    }
}

fn blank_is_null(value: Value) -> Value {
    if value.as_str().is_some_and(|s| s.trim().is_empty()) {
        Value::Null
    } else {
        value
    }
}

fn as_expected(raw: &Yaml, expected: &Extra) -> bool {
    expected
        .iter()
        .all(|(key, value)| current(raw, key) == comparable(key, value.clone()))
}

fn changed_elsewhere() -> StashError {
    StashError::Taken("This changed elsewhere. Check it and try again.".into())
}

fn set(row: &mut Mapping, fields: Extra, allowed: &[&str]) -> Result<(), StashError> {
    for (key, value) in fields {
        if !allowed.contains(&key.as_str()) {
            return Err(refused(format!("The stash has no field called {key}.")));
        }
        let value = blank_is_null(value);
        if value.is_null() {
            row.shift_remove(key.as_str());
        } else {
            let value = serde_yaml_ng::to_value(value).map_err(StorageError::from)?;
            row.insert(key.as_str().into(), value);
        }
    }
    Ok(())
}

fn apply(change: &mut Change<'_>, edit: StashChange) -> Result<(), StashError> {
    match edit {
        StashChange::Add { id, fields } => {
            let id = id.to_ascii_lowercase();
            let mut row = Mapping::new();
            row.insert("id".into(), id.as_str().into());
            row.insert("state".into(), "prepared".into());
            set(&mut row, fields, &FIELDS)?;
            let row = Yaml::Mapping(row);
            let entry = file::parse_entry(&row).map_err(refused)?;
            check_item(change.open, &entry)?;
            let list = change.doc.entries_mut();
            if let Some(old) = list.iter().find(|raw| {
                file::text(raw, "id").is_some_and(|other| other.eq_ignore_ascii_case(&id))
            }) {
                // The answer to the first try was lost.
                return if *old == row {
                    Ok(())
                } else {
                    Err(changed_elsewhere())
                };
            }
            if list.len() >= file::MAX_ENTRIES {
                return Err(refused("The party stash is full. Remove old entries."));
            }
            list.push(row);
        }
        StashChange::Update {
            id,
            expected,
            fields,
        } => {
            let index = entry_index(&change.doc, &id)?;
            if fields.keys().any(|key| !expected.contains_key(key)) {
                return Err(refused("An edit has to say what it replaces."));
            }
            let mut row = change.doc.entries_mut()[index].clone();
            if !as_expected(&row, &expected) {
                return Err(changed_elsewhere());
            }
            let linked = fields.get("item").is_some_and(|item| !item.is_null());
            let raw = row.as_mapping_mut().ok_or(StashError::Gone)?;
            set(raw, fields, &FIELDS)?;
            let entry = file::parse_entry(&row).map_err(refused)?;
            if linked {
                check_item(change.open, &entry)?;
            }
            change.doc.entries_mut()[index] = row;
            // Worked out again with the new amount in place.
            if change
                .doc
                .parse()
                .entry(&entry.id)
                .is_none_or(|entry| entry.problem.is_some())
            {
                return Err(refused(
                    "Players have already claimed more than that. Undo a claim first.",
                ));
            }
        }
        StashChange::Remove { id, expected } => {
            let index = entry_index(&change.doc, &id)?;
            if !as_expected(&change.doc.entries_mut()[index], &expected) {
                return Err(changed_elsewhere());
            }
            let stash = change.doc.parse();
            if stash
                .claims
                .iter()
                .any(|claim| claim.entry == id && claim.state.unfinished())
            {
                return Err(refused(
                    "A claim on it was interrupted. Finish it or put it back first.",
                ));
            }
            change.doc.entries_mut().remove(index);
            change
                .doc
                .claims_mut()
                .retain(|claim| file::text(claim, "entry") != Some(&id));
        }
        StashChange::Settings { expected, fields } => {
            let stash = change.doc.parse();
            let now = serde_json::json!({"approval": stash.approval, "units": stash.units});
            if fields.keys().any(|key| expected.get(key) != now.get(key)) {
                return Err(changed_elsewhere());
            }
            check_settings(&fields)?;
            set(&mut change.doc.yaml, fields, &["approval", "units"])?;
        }
        StashChange::Notes { expected, text } => {
            if frontmatter::body_content(&change.doc.body) != frontmatter::body_content(&expected) {
                return Err(changed_elsewhere());
            }
            let text = frontmatter::body_content(&text);
            change.doc.body = if text.is_empty() {
                String::new()
            } else {
                format!("\n{text}\n")
            };
        }
    }
    change.save()
}

fn check_settings(fields: &Extra) -> Result<(), StashError> {
    let units = fields.get("units").is_none_or(|units| {
        units.as_array().is_some_and(|units| {
            let names: Vec<_> = units.iter().filter_map(Value::as_str).collect();
            let unique: HashSet<_> = names.iter().collect();
            (1..=24).contains(&units.len())
                && names.len() == units.len()
                && unique.len() == units.len()
                && names.into_iter().all(file::valid_unit)
        })
    });
    if !units {
        return Err(refused(format!(
            "Name between one and 24 different coins, each at most {} letters.",
            file::MAX_UNIT
        )));
    }
    if fields.get("approval").is_some_and(|v| !v.is_boolean()) {
        return Err(refused("Asking first is either on or off."));
    }
    Ok(())
}

/// The one readable entry with this ID.
fn entry_index(doc: &Doc, id: &str) -> Result<usize, StashError> {
    if doc.parse().entry(id).is_none() {
        return Err(StashError::Gone);
    }
    doc.yaml
        .get("entries")
        .and_then(Yaml::as_sequence)
        .and_then(|rows| {
            rows.iter()
                .position(|row| file::text(row, "id") == Some(id))
        })
        .ok_or(StashError::Gone)
}

fn check_item(open: &OpenCampaign, entry: &Entry) -> Result<(), StashError> {
    let Some(item) = &entry.item else {
        return Ok(());
    };
    if open
        .table_index
        .get(item)
        .is_none_or(|page| page.summary.meta.kind != share::stash::ITEM_KIND)
    {
        return Err(refused("Choose an Item page of this campaign."));
    }
    Ok(())
}

/// The folder watcher saw something change in `stash/`.
pub(super) fn file_changes(root: &Path, path: &Path) -> Option<DiskChanges> {
    is_change(root, path).map(|news| DiskChanges {
        stash_changed: news,
        ..Default::default()
    })
}
