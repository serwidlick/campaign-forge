//! `stash/party.md` on disk: reading, checking and writing it back.
//!
//! The raw YAML is what gets edited, one key at a time, so keys this version
//! does not know and the Markdown below the frontmatter survive every write.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_yaml_ng::{Mapping, Value as Yaml};

use super::super::{StorageError, frontmatter, looks_like_uuid, model, version_of};

pub(in crate::storage) const DIR: &str = "stash";
pub(super) const FILE: &str = "party.md";
/// Temporary names the folder watcher may see beside the file.
const TEMP: &str = ".stash-";
const KIND: &str = "party-stash";
const FORMAT: u64 = 1;
const MAX_BYTES: u64 = 1024 * 1024;
pub(super) const MAX_ENTRIES: usize = 500;
pub(super) const MAX_CLAIMS: usize = 2000;
/// The sheet's own limits, so whatever the stash holds fits on a sheet.
pub(super) const MAX_QTY: u64 = 1_000_000;
pub(super) const MAX_COINS: u64 = 1_000_000_000;
const MAX_TEXT: usize = 65_536;
const MAX_NAME: usize = 500;
pub(super) const MAX_UNIT: usize = 32;
/// The coins a D&D 5e sheet has a place for.
pub(in crate::storage) const SHEET_COINS: [&str; 5] = ["cp", "sp", "ep", "gp", "pp"];

fn invalid(message: impl Into<String>) -> StorageError {
    StorageError::InvalidInput(message.into())
}

pub(super) fn path(root: &Path) -> PathBuf {
    root.join(DIR).join(FILE)
}

/// Whether the watcher saw a file of the stash change. Temporary names of
/// our own writes are not news; a conflicted copy beside the file is.
pub(in crate::storage) fn is_change(root: &Path, changed: &Path) -> Option<bool> {
    let dir = root.join(DIR);
    if !changed.starts_with(&dir) {
        return None;
    }
    Some(
        changed == dir
            || (changed.extension().and_then(|e| e.to_str()) == Some("md")
                && !changed
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(TEMP))),
    )
}

/// Other Markdown files beside the stash: a sync client's conflicted copy.
pub(super) fn copies(root: &Path) -> Vec<String> {
    let Ok(dir) = fs::read_dir(root.join(DIR)) else {
        return Vec::new();
    };
    let mut names: Vec<_> = dir
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.ends_with(".md") && !name.eq_ignore_ascii_case(FILE))
        .collect();
    names.sort();
    names
}

/// The file as last read. `version` is `None` until it has been written once.
pub(super) struct Doc {
    pub yaml: Mapping,
    pub body: String,
    pub version: Option<String>,
}

impl Doc {
    fn empty() -> Self {
        let mut yaml = Mapping::new();
        for (key, value) in [
            ("id", Yaml::from(model::new_id())),
            ("type", Yaml::from(KIND)),
            ("version", Yaml::from(FORMAT)),
            ("createdAt", Yaml::from(model::now_rfc3339())),
            ("updatedAt", Yaml::Null),
            ("approval", Yaml::from(false)),
            (
                "units",
                Yaml::Sequence(SHEET_COINS.into_iter().map(Yaml::from).collect()),
            ),
            ("entries", Yaml::Sequence(Vec::new())),
            ("claims", Yaml::Sequence(Vec::new())),
        ] {
            yaml.insert(key.into(), value);
        }
        Self {
            yaml,
            body: String::new(),
            version: None,
        }
    }

    pub fn load(root: &Path) -> Result<Self, StorageError> {
        let Some(text) = read(root)? else {
            return Ok(Self::empty());
        };
        let (yaml, body) = frontmatter::split(&text)
            .ok_or_else(|| invalid("stash/party.md has no frontmatter. Fix the file by hand."))?;
        let yaml: Mapping = serde_yaml_ng::from_str(yaml)
            .map_err(|e| invalid(format!("stash/party.md can't be read: {e}")))?;
        if yaml.get("type").and_then(Yaml::as_str) != Some(KIND)
            || yaml
                .get("version")
                .and_then(Yaml::as_u64)
                .is_none_or(|v| v == 0)
        {
            return Err(invalid("stash/party.md is not a party stash."));
        }
        for list in ["entries", "claims"] {
            if yaml
                .get(list)
                .is_some_and(|v| !v.is_null() && !v.is_sequence())
            {
                return Err(invalid(format!("{list} in stash/party.md is not a list.")));
            }
        }
        Ok(Self {
            yaml,
            body: body.to_owned(),
            version: Some(version_of(&text)),
        })
    }

    /// A file from a newer app may mean things this one would get wrong.
    pub fn read_only(&self) -> bool {
        self.yaml.get("version").and_then(Yaml::as_u64) != Some(FORMAT)
    }

    /// Replaces the file, on disk before this returns, unless it changed
    /// since it was read.
    pub fn save(&mut self, root: &Path) -> Result<(), StorageError> {
        self.yaml
            .insert("updatedAt".into(), model::now_rfc3339().into());
        let yaml = serde_yaml_ng::to_string(&self.yaml)?;
        let text = format!("---\n{}\n---\n{}", yaml.trim_end_matches('\n'), self.body);
        if text.len() as u64 > MAX_BYTES {
            return Err(invalid("The party stash is full. Remove old entries."));
        }
        let dir = root.join(DIR);
        fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
        let path = path(root);
        let mut temp = tempfile::Builder::new()
            .prefix(TEMP)
            .suffix(".tmp")
            .tempfile_in(&dir)
            .map_err(|e| StorageError::io(&path, e))?;
        temp.write_all(text.as_bytes())
            .and_then(|()| temp.as_file().sync_all())
            .map_err(|e| StorageError::io(&path, e))?;
        let on_disk = read(root)?.map(|text| version_of(&text));
        if on_disk != self.version {
            return Err(StorageError::Conflict("the party stash".into()));
        }
        temp.persist(&path)
            .map_err(|e| StorageError::io(&path, e.error))?;
        super::super::elements::sync_dir(&dir);
        self.version = Some(version_of(&text));
        Ok(())
    }

    fn list_mut(&mut self, key: &str) -> &mut Vec<Yaml> {
        let list = self
            .yaml
            .entry(key.into())
            .or_insert_with(|| Yaml::Sequence(Vec::new()));
        if list.is_null() {
            *list = Yaml::Sequence(Vec::new());
        }
        list.as_sequence_mut()
            .expect("checked when the file was read")
    }

    pub fn entries_mut(&mut self) -> &mut Vec<Yaml> {
        self.list_mut("entries")
    }

    pub fn claims_mut(&mut self) -> &mut Vec<Yaml> {
        self.list_mut("claims")
    }

    pub fn claim_mut(&mut self, id: &str) -> Option<&mut Mapping> {
        self.claims_mut()
            .iter_mut()
            .find(|claim| text(claim, "id") == Some(id))
            .and_then(Yaml::as_mapping_mut)
    }

    /// Puts a claim in the place of the one with its ID, or at the end.
    pub fn put_claim(&mut self, id: &str, claim: Mapping) {
        match self.claim_mut(id) {
            Some(old) => *old = claim,
            None => self.claims_mut().push(Yaml::Mapping(claim)),
        }
    }

    pub fn drop_claim(&mut self, id: &str) {
        self.claims_mut()
            .retain(|claim| text(claim, "id") != Some(id));
    }

    pub fn parse(&self) -> Stash {
        Stash::of(self)
    }
}

/// `None` when there is no stash yet. Links are refused: a stash must stay
/// inside the campaign folder.
fn read(root: &Path) -> Result<Option<String>, StorageError> {
    let path = path(root);
    for part in [root.join(DIR), path.clone()] {
        match fs::symlink_metadata(&part) {
            Ok(meta) if meta.is_symlink() => {
                return Err(invalid("The stash folder can't be a link."));
            }
            Ok(meta) if part == path && (!meta.is_file() || meta.len() > MAX_BYTES) => {
                return Err(invalid("stash/party.md is too large to be a party stash."));
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(StorageError::io(part, e)),
        }
    }
    fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| StorageError::io(&path, e))
}

pub(super) fn text<'a>(row: &'a Yaml, key: &str) -> Option<&'a str> {
    row.get(key).and_then(Yaml::as_str)
}

pub(in crate::storage) type Coins = BTreeMap<String, u64>;

/// How many of an item, or how much of each coin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Amount {
    Qty(u64),
    Coins(Coins),
}

impl Amount {
    /// Something, of one kind, within what a sheet can hold.
    pub fn new(qty: Option<u64>, coins: Option<Coins>) -> Result<Self, String> {
        match (qty, coins) {
            (Some(qty), None) if (1..=MAX_QTY).contains(&qty) => Ok(Self::Qty(qty)),
            (None, Some(coins))
                if coins.len() <= 64
                    && coins.values().any(|n| *n > 0)
                    && coins
                        .iter()
                        .all(|(unit, n)| valid_unit(unit) && *n <= MAX_COINS) =>
            {
                Ok(Self::Coins(coins))
            }
            _ => Err("Choose an amount of an item, or of coins.".into()),
        }
    }

    pub fn is_empty(&self) -> bool {
        match self {
            Self::Qty(qty) => *qty == 0,
            Self::Coins(coins) => coins.values().all(|n| *n == 0),
        }
    }

    /// What is left after taking `part`, or `None` when it does not cover it.
    pub fn less(&self, part: &Self) -> Option<Self> {
        match (self, part) {
            (Self::Qty(whole), Self::Qty(part)) => whole.checked_sub(*part).map(Self::Qty),
            (Self::Coins(whole), Self::Coins(part)) => {
                let mut left = whole.clone();
                for (unit, n) in part.iter().filter(|(_, n)| **n > 0) {
                    let have = left.get_mut(unit)?;
                    *have = have.checked_sub(*n)?;
                }
                Some(Self::Coins(left))
            }
            _ => None,
        }
    }

    fn nothing_like(&self) -> Self {
        match self {
            Self::Qty(_) => Self::Qty(0),
            Self::Coins(coins) => Self::Coins(coins.keys().map(|k| (k.clone(), 0)).collect()),
        }
    }

    pub fn qty(&self) -> Option<u64> {
        match self {
            Self::Qty(qty) => Some(*qty),
            Self::Coins(_) => None,
        }
    }

    pub fn coins(&self) -> Option<&Coins> {
        match self {
            Self::Coins(coins) => Some(coins),
            Self::Qty(_) => None,
        }
    }
}

pub(super) fn valid_unit(unit: &str) -> bool {
    !unit.is_empty()
        && unit.len() <= MAX_UNIT
        && unit.trim() == unit
        && !unit.contains(char::is_control)
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Entry {
    pub id: String,
    pub offered: bool,
    pub item: Option<String>,
    pub name: Option<String>,
    pub amount: Amount,
    pub weight: String,
    pub notes: String,
    pub gm_notes: String,
    /// The amount less every claim that holds some of it.
    pub remaining: Amount,
    /// Why players don't get to see it and nothing can be taken from it.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClaimState {
    /// Waiting for the GM. Holds nothing.
    Asked,
    /// On its way to the sheet.
    Writing,
    Done,
    /// On its way back.
    Returning,
    Returned,
    Refused,
}

impl ClaimState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Asked => "asked",
            Self::Writing => "writing",
            Self::Done => "done",
            Self::Returning => "returning",
            Self::Returned => "returned",
            Self::Refused => "refused",
        }
    }

    fn parse(word: &str) -> Option<Self> {
        [
            Self::Asked,
            Self::Writing,
            Self::Done,
            Self::Returning,
            Self::Returned,
            Self::Refused,
        ]
        .into_iter()
        .find(|state| state.as_str() == word)
    }

    pub fn holds(self) -> bool {
        matches!(self, Self::Writing | Self::Done | Self::Returning)
    }

    pub fn unfinished(self) -> bool {
        matches!(self, Self::Writing | Self::Returning)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Claim {
    pub id: String,
    pub entry: String,
    /// `None` when the campaign keeps no sheets: the stash is the record.
    pub character: Option<String>,
    /// The paired player who claimed. A guest has only a name.
    pub by: Option<String>,
    pub by_name: String,
    /// The GM handed it out.
    pub given: bool,
    pub amount: Amount,
    pub row: Option<String>,
    pub state: ClaimState,
    pub after: Option<String>,
    pub at: String,
}

/// The file as understood by this version. Whatever is not is listed under
/// `problems` and withheld from players.
pub(crate) struct Stash {
    pub approval: bool,
    pub units: Vec<String>,
    pub entries: Vec<Entry>,
    pub claims: Vec<Claim>,
    pub problems: Vec<String>,
}

impl Stash {
    pub fn entry(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    pub fn claim(&self, id: &str) -> Option<&Claim> {
        self.claims.iter().find(|claim| claim.id == id)
    }

    fn of(doc: &Doc) -> Self {
        let rows = |key: &str| {
            doc.yaml
                .get(key)
                .and_then(Yaml::as_sequence)
                .map(Vec::as_slice)
                .unwrap_or_default()
        };
        let repeated = |rows: &[Yaml], id: &str| {
            rows.iter()
                .filter(|row| text(row, "id").is_some_and(|other| other.eq_ignore_ascii_case(id)))
                .count()
                > 1
        };
        let mut problems = Vec::new();
        let raw_entries = rows("entries");
        let raw_claims = rows("claims");
        let mut entries = Vec::new();
        for (index, raw) in raw_entries.iter().enumerate() {
            match parse_entry(raw) {
                Ok(entry) if repeated(raw_entries, &entry.id) => problems.push(format!(
                    "Entry {}: another entry has the ID {}.",
                    index + 1,
                    entry.id
                )),
                Ok(entry) => entries.push(entry),
                Err(reason) => problems.push(format!("Entry {}: {reason}", index + 1)),
            }
        }
        if raw_entries.len() > MAX_ENTRIES {
            problems.push(format!("Only {MAX_ENTRIES} entries fit in a stash."));
        }
        // A claim nobody can read may hold part of an entry. Taking from that
        // entry could then hand something out twice.
        let mut unknown_claim = false;
        let mut doubtful = Vec::new();
        let mut claims = Vec::new();
        for (index, raw) in raw_claims.iter().enumerate() {
            let problem = match parse_claim(raw) {
                Ok(claim) if repeated(raw_claims, &claim.id) => "another claim has its ID.".into(),
                Ok(claim) => {
                    claims.push(claim);
                    continue;
                }
                Err(reason) => reason,
            };
            problems.push(format!("Claim {}: {problem}", index + 1));
            match text(raw, "entry") {
                Some(entry) => doubtful.push(entry.to_owned()),
                None => unknown_claim = true,
            }
        }
        for entry in &mut entries {
            let mut left = Some(entry.amount.clone());
            for claim in claims
                .iter()
                .filter(|claim| claim.entry == entry.id && claim.state.holds())
            {
                left = left.and_then(|left| left.less(&claim.amount));
            }
            entry.remaining = left.unwrap_or_else(|| {
                entry.problem = Some("More has been claimed than the entry holds.".into());
                entry.amount.nothing_like()
            });
            if unknown_claim || doubtful.contains(&entry.id) {
                entry.problem = Some("A claim on it can't be read.".into());
            }
            if let Some(problem) = &entry.problem {
                problems.push(format!("Entry {}: {problem}", entry.id));
            }
        }
        Self {
            approval: doc.yaml.get("approval").is_some_and(|v| {
                // Anything but a clear "no" waits for the GM.
                !v.is_null() && v.as_bool() != Some(false)
            }),
            units: doc
                .yaml
                .get("units")
                .and_then(Yaml::as_sequence)
                .map(|units| {
                    units
                        .iter()
                        .filter_map(Yaml::as_str)
                        .filter(|unit| valid_unit(unit))
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_else(|| SHEET_COINS.map(str::to_owned).to_vec()),
            entries,
            claims,
            problems,
        }
    }
}

/// An optional text. Missing, `null` and blank all mean there is none.
fn optional(row: &Yaml, key: &str, max: usize) -> Result<Option<String>, String> {
    match row.get(key) {
        None | Some(Yaml::Null) => Ok(None),
        Some(Yaml::String(s)) if s.trim().is_empty() => Ok(None),
        Some(Yaml::String(s)) if s.len() <= max && !s.contains('\0') => Ok(Some(s.clone())),
        _ => Err(format!("{key} is not a text this app can use.")),
    }
}

fn amount(row: &Yaml, default: Option<u64>) -> Result<Amount, String> {
    match row.get("coins") {
        None | Some(Yaml::Null) => {
            let qty = match row.get("qty") {
                None | Some(Yaml::Null) => default,
                Some(qty) => Some(qty.as_u64().ok_or("qty is not a whole number.")?),
            };
            Amount::new(qty, None).map_err(|_| "qty is out of range.".into())
        }
        Some(coins) => {
            let coins = coins
                .as_mapping()
                .and_then(|coins| {
                    coins
                        .iter()
                        .map(|(unit, n)| Some((unit.as_str()?.to_owned(), n.as_u64()?)))
                        .collect::<Option<Coins>>()
                })
                .ok_or("coins is not a list of whole amounts.")?;
            Amount::new(None, Some(coins)).map_err(|_| "coins holds no usable amount.".into())
        }
    }
}

pub(super) fn parse_entry(row: &Yaml) -> Result<Entry, String> {
    let id = text(row, "id")
        .filter(|id| valid_id(id))
        .ok_or("the ID is missing or is not eight hexadecimal digits.")?;
    let offered = match text(row, "state") {
        Some("offered") => true,
        Some("prepared") => false,
        _ => return Err("state is neither offered nor prepared.".into()),
    };
    let item = optional(row, "item", 200)?;
    if item.as_deref().is_some_and(|id| !looks_like_uuid(id)) {
        return Err("item is not the ID of a page.".into());
    }
    let name = optional(row, "name", MAX_NAME)?.map(|name| name.trim().to_owned());
    if name.as_deref().is_some_and(|n| n.contains(['\r', '\n'])) {
        return Err("name has more than one line.".into());
    }
    let amount = amount(row, Some(1))?;
    if item.is_none() && name.is_none() && amount.coins().is_none() {
        return Err("it has no item, name or coins.".into());
    }
    Ok(Entry {
        id: id.to_owned(),
        offered,
        item,
        name,
        remaining: amount.clone(),
        amount,
        weight: optional(row, "weight", MAX_NAME)?.unwrap_or_default(),
        notes: optional(row, "notes", MAX_TEXT)?.unwrap_or_default(),
        gm_notes: optional(row, "gmNotes", MAX_TEXT)?.unwrap_or_default(),
        problem: None,
    })
}

fn parse_claim(row: &Yaml) -> Result<Claim, String> {
    let id = text(row, "id")
        .filter(|id| looks_like_uuid(id))
        .ok_or("the ID is missing or malformed.")?;
    let entry = text(row, "entry").ok_or("it names no entry.")?;
    let state = text(row, "state")
        .and_then(ClaimState::parse)
        .ok_or("its state is unknown.")?;
    let character = optional(row, "character", 200)?;
    let slot = optional(row, "row", 8)?;
    if slot.as_deref().is_some_and(|id| !valid_id(id)) {
        return Err("row is not the ID of a sheet row.".into());
    }
    let amount = amount(row, None)?;
    if character.is_some() && amount.qty().is_some() && slot.is_none() && state.holds() {
        return Err("it does not say which sheet row it is.".into());
    }
    if state.unfinished() && character.is_none() {
        return Err("it does not say which character it was for.".into());
    }
    Ok(Claim {
        id: id.to_owned(),
        entry: entry.to_owned(),
        character,
        by: optional(row, "by", 200)?,
        by_name: optional(row, "byName", MAX_NAME)?.unwrap_or_default(),
        given: row.get("given").and_then(Yaml::as_bool) == Some(true),
        amount,
        row: slot,
        state,
        after: optional(row, "after", 200)?,
        at: optional(row, "at", 200)?.unwrap_or_default(),
    })
}
