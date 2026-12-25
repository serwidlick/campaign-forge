//! The private record of a secret: its title for players, the ways to find
//! it and who has learned it. Everything sits under one `secret` key:
//!
//! ```yaml
//! secret:
//!   version: 1
//!   title: The tide ledger is a forgery
//!   sources:
//!     - { id: k3v9q2, element: <uuid>, note: If pressed, closed: true }
//!   learned:
//!     - { id: r5t0ab, by: [<player id>], session: <uuid>, via: k3v9q2,
//!         at: 2027-01-09T21:14:00Z, sent: true }
//! ```
//!
//! An entry in `learned` is a fact for the GM. Only `sent: true` shows the
//! secret to the players it names, and only a GM who has just been shown the
//! exact text can set it (`approve`). Rows have ids chosen by the client, so
//! a repeated request changes nothing, and each request changes one row, so
//! two GMs can work on the same secret. The rules for players are in
//! `table/share/secrets.rs`.
#[cfg(test)]
mod tests;

use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::elements;
use super::model::{Element, Extra, now_rfc3339};
use super::{AppState, DiskChanges, StorageError, looks_like_uuid};
use crate::table::{players, share};

/// Both the kind of the page and the key of its record.
pub(crate) const SECRET: &str = "secret";
const VERSION: u64 = 1;
const MAX_TEXT: usize = 2000;
const MAX_TITLE: usize = 200;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecretEdit {
    pub campaign_id: String,
    pub id: String,
    pub op: Op,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Op {
    SetTitle {
        title: String,
    },
    /// Adds a way to find the secret, or changes the parts given. An empty
    /// note removes it. Only a new row needs its `element`.
    PutSource {
        row: String,
        element: Option<String>,
        note: Option<String>,
        closed: Option<bool>,
    },
    RemoveSource {
        row: String,
    },
    /// Records who learned it. With `approve`, they are shown it as well.
    Learn {
        row: String,
        by: Value,
        session: Option<String>,
        via: Option<String>,
        approve: Option<String>,
    },
    /// Shows the secret to the people of entries recorded earlier.
    Send {
        rows: Vec<String>,
        approve: String,
    },
    /// Removes an entry, and with it the page from their devices.
    Unlearn {
        row: String,
    },
}

/// Who an entry is about. Unlike a page's `audience`, leaving someone out
/// never means everyone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum By {
    Party,
    Players(Vec<String>),
}

impl By {
    /// `None` for anything but `party` or a list of well-formed player ids.
    pub(crate) fn read(value: &Value) -> Option<Self> {
        if value == "party" {
            return Some(Self::Party);
        }
        let list = value.as_array().filter(|list| !list.is_empty())?;
        list.iter()
            .map(|id| {
                id.as_str()
                    .filter(|id| !id.is_empty() && !id.contains(bad_in_id))
                    .map(str::to_owned)
            })
            .collect::<Option<Vec<_>>>()
            .map(Self::Players)
    }

    pub(crate) fn covers(&self, player: Option<&str>) -> bool {
        match self {
            Self::Party => true,
            Self::Players(ids) => player.is_some_and(|p| ids.iter().any(|id| id == p)),
        }
    }

    fn within(&self, other: &Self) -> bool {
        match self {
            Self::Party => *other == Self::Party,
            Self::Players(ids) => {
                *other != Self::Party && ids.iter().all(|id| other.covers(Some(id)))
            }
        }
    }

    fn value(&self) -> Value {
        match self {
            Self::Party => json!("party"),
            Self::Players(ids) => json!(ids),
        }
    }
}

fn bad_in_id(c: char) -> bool {
    c.is_whitespace() || c.is_control()
}

/// A page ordinary saves and sharing must leave to this module.
pub(crate) fn holds_secret(kind: &str, extra: &Extra) -> bool {
    kind.trim().eq_ignore_ascii_case(SECRET) || extra.contains_key(SECRET)
}

/// The record of a secret page this version understands, or `None`.
pub(crate) fn record<'a>(kind: &str, extra: &'a Extra) -> Option<&'a Map<String, Value>> {
    let record = extra.get(SECRET)?.as_object()?;
    (kind == SECRET && record.get("version").and_then(Value::as_u64) == Some(VERSION))
        .then_some(record)
}

/// The title players get, when there is one.
pub(crate) fn title(record: &Map<String, Value>) -> Option<&str> {
    let title = record.get("title")?.as_str()?.trim();
    (!title.is_empty() && !title.contains(char::is_control)).then_some(title)
}

/// Entries the GM has sent, with who they are for and when. Malformed ones
/// are left out, so they show nobody anything.
pub(crate) fn sent(
    record: &Map<String, Value>,
) -> impl Iterator<
    Item = (
        By,
        chrono::DateTime<chrono::FixedOffset>,
        &Map<String, Value>,
    ),
> {
    record
        .get("learned")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let row = row.as_object()?;
            if row.get("sent") != Some(&Value::Bool(true)) {
                return None;
            }
            let by = By::read(row.get("by")?)?;
            let at = chrono::DateTime::parse_from_rfc3339(row.get("at")?.as_str()?).ok()?;
            Some((by, at, row))
        })
}

fn invalid(message: &str) -> StorageError {
    StorageError::InvalidInput(message.into())
}

/// A new secret starts with an empty record, so the page is recognised by
/// its key as well as its kind.
pub(super) fn prepare(kind: &str, extra: Option<Extra>) -> Result<Option<Extra>, StorageError> {
    if extra.as_ref().is_some_and(|e| e.contains_key(SECRET)) {
        return Err(invalid("Use the secret's own page to change its record."));
    }
    if super::slug::slugify(kind) != SECRET {
        return Ok(extra);
    }
    let mut extra = extra.unwrap_or_default();
    extra.remove("shared");
    extra.insert(SECRET.into(), json!({ "version": VERSION }));
    Ok(Some(extra))
}

/// Ordinary saves replace a page's fields wholesale. The record is not
/// theirs to change, whatever copy of it they started from, and neither is
/// sharing the page.
pub(super) fn guard(existing: &Element, next: Option<&mut Extra>) {
    let Some(next) = next else { return };
    let old = &existing.meta;
    match old.extra.get(SECRET) {
        Some(record) => next.insert(SECRET.into(), record.clone()),
        None => next.remove(SECRET),
    };
    if holds_secret(&old.kind, &old.extra) && next.get("shared") == Some(&Value::Bool(true)) {
        next.insert("shared".into(), Value::Bool(false));
    }
}

/// Turning a page into a secret, or back, never leaves it shared. A record
/// with anything in it stays, and keeps the page private.
pub(super) fn change_kind(from: &str, to: &str, extra: &mut Extra) {
    if !holds_secret(from, extra) && to != SECRET {
        return;
    }
    extra.insert("shared".into(), Value::Bool(false));
    let blank = json!({ "version": VERSION });
    if to == SECRET {
        extra.entry(SECRET).or_insert(blank);
    } else if extra.get(SECRET) == Some(&blank) {
        extra.remove(SECRET);
    }
}

impl AppState {
    /// GM only. Reads the current file, makes one change and writes it back,
    /// all under the campaign lock. The Markdown stays byte for byte.
    pub(crate) fn edit_secret(&self, input: SecretEdit) -> Result<Element, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if input.campaign_id != open.meta.id {
            return Err(StorageError::Conflict(input.id));
        }
        let path = open
            .index
            .get(&input.id)
            .ok_or_else(|| StorageError::ElementNotFound(input.id.clone()))?
            .clone();
        let page = elements::read(&open.root, &path)?;
        if page.meta.id != input.id {
            return Err(StorageError::Conflict(input.id));
        }
        elements::check_unique(&open.root, &input.id, Some(&path))?;
        let known = Known {
            players: open
                .meta
                .extra
                .get("players")
                .and_then(|v| Vec::<players::PlayerRecord>::deserialize(v).ok())
                .unwrap_or_default()
                .into_iter()
                .map(|p| p.id)
                .collect(),
            kind_of: &|id| {
                open.table_index
                    .get(id)
                    .map(|entry| entry.summary.meta.kind.as_str())
            },
        };
        let fields = apply(&page, input.op, &known)?;
        if fields == page.meta.extra {
            return Ok(page);
        }
        let saved = open.write_fields(path, &page, fields)?;
        drop(guard);
        self.bump_with(DiskChanges::element(&saved.meta.id, &saved.version));
        Ok(saved)
    }
}

/// What the ids in a request may refer to.
struct Known<'a> {
    players: Vec<String>,
    kind_of: &'a dyn Fn(&str) -> Option<&'a str>,
}

fn row_id(id: &str) -> Result<&str, StorageError> {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    if id.is_empty() || id.len() > 64 || !id.chars().all(plain) {
        return Err(invalid("Malformed row id."));
    }
    Ok(id)
}

fn rows<'a>(
    record: &'a mut Map<String, Value>,
    key: &str,
) -> Result<&'a mut Vec<Value>, StorageError> {
    record
        .entry(key)
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| invalid("This secret's record is damaged. Correct it in the file first."))
}

fn has_id(row: &Value, id: &str) -> bool {
    row.get("id").and_then(Value::as_str) == Some(id)
}

/// The fields of the page after `op`.
fn apply(page: &Element, op: Op, known: &Known<'_>) -> Result<Extra, StorageError> {
    let mut fields = page.meta.extra.clone();
    if page.meta.kind != SECRET {
        return Err(invalid("This page is not a secret."));
    }
    let blank = match fields.get(SECRET) {
        None => true,
        Some(Value::Object(record)) if record.is_empty() => true,
        _ => record(&page.meta.kind, &fields)
            .map(|_| false)
            .ok_or_else(|| {
                invalid("This secret was written by a newer version of Campaign Forge. Update to change it.")
            })?,
    };
    if blank {
        fields.insert(SECRET.into(), json!({ "version": VERSION }));
    }
    // Only an older version or another program can have shared it.
    if fields.get("shared") == Some(&Value::Bool(true)) {
        fields.remove("shared");
    }
    let record = fields[SECRET].as_object_mut().expect("checked above");
    match op {
        Op::SetTitle { title } => {
            let title = title.trim();
            if title.contains(char::is_control) || title.chars().count() > MAX_TITLE {
                return Err(invalid("Use one line of up to 200 characters."));
            }
            if title.is_empty() {
                record.remove("title");
            } else {
                record.insert("title".into(), json!(title));
            }
        }
        Op::PutSource {
            row,
            element,
            note,
            closed,
        } => put_source(page, record, known, row_id(&row)?, element, note, closed)?,
        Op::RemoveSource { row } => {
            let id = row_id(&row)?;
            rows(record, "sources")?.retain(|row| !has_id(row, id));
        }
        Op::Learn {
            row,
            by,
            session,
            via,
            approve,
        } => {
            let approved = approve.map(|seen| check(page, record, &seen)).transpose()?;
            let entry = Entry {
                id: row_id(&row)?,
                by: who(&by, known)?,
                session,
                via,
                send: approved.is_some(),
            };
            learn(record, entry, known)?;
        }
        Op::Send { rows: ids, approve } => {
            check(page, record, &approve)?;
            let learned = rows(record, "learned")?;
            for id in &ids {
                let id = row_id(id)?;
                let mut matching = learned.iter_mut().filter(|row| has_id(row, id));
                let (Some(row), None) = (matching.next(), matching.next()) else {
                    return Err(invalid(
                        "That entry is no longer there. Check the list again.",
                    ));
                };
                row["sent"] = json!(true);
            }
        }
        Op::Unlearn { row } => {
            let id = row_id(&row)?;
            rows(record, "learned")?.retain(|row| !has_id(row, id));
        }
    }
    Ok(fields)
}

/// Whether the GM was shown the text players would get right now.
fn check(page: &Element, record: &Map<String, Value>, seen: &str) -> Result<(), StorageError> {
    match share::secrets::approval(&page.meta.id, record, &page.body) {
        Some(now) if now == seen => Ok(()),
        _ => Err(invalid(
            "The text for players has changed. Read it again before you send it.",
        )),
    }
}

fn who(by: &Value, known: &Known<'_>) -> Result<By, StorageError> {
    let by = By::read(by).ok_or_else(|| invalid("Choose who learned it."))?;
    if let By::Players(ids) = &by
        && !ids.iter().all(|id| known.players.contains(id))
    {
        return Err(invalid("That player is not in this campaign."));
    }
    Ok(by)
}

fn put_source(
    page: &Element,
    record: &mut Map<String, Value>,
    known: &Known<'_>,
    id: &str,
    element: Option<String>,
    note: Option<String>,
    closed: Option<bool>,
) -> Result<(), StorageError> {
    if let Some(element) = &element
        && (!looks_like_uuid(element)
            || *element == page.meta.id
            || (known.kind_of)(element).is_none())
    {
        return Err(invalid("Choose a page of this campaign."));
    }
    if note.as_ref().is_some_and(|n| n.chars().count() > MAX_TEXT) {
        return Err(invalid("Use a note of up to 2,000 characters."));
    }
    let sources = rows(record, "sources")?;
    let at = match sources.iter().position(|row| has_id(row, id)) {
        Some(at) => at,
        None if element.is_some() => {
            sources.push(json!({ "id": id }));
            sources.len() - 1
        }
        None => return Err(invalid("That way to find it was removed.")),
    };
    let row = sources[at].as_object_mut().expect("rows with an id");
    if let Some(element) = element {
        row.insert("element".into(), json!(element));
    }
    match note.as_deref().map(str::trim) {
        Some("") => {
            row.remove("note");
        }
        Some(note) => {
            row.insert("note".into(), json!(note));
        }
        None => {}
    }
    match closed {
        Some(true) => {
            row.insert("closed".into(), json!(true));
        }
        Some(false) => {
            row.remove("closed");
        }
        None => {}
    }
    Ok(())
}

struct Entry<'a> {
    id: &'a str,
    by: By,
    session: Option<String>,
    via: Option<String>,
    send: bool,
}

fn learn(
    record: &mut Map<String, Value>,
    entry: Entry<'_>,
    known: &Known<'_>,
) -> Result<(), StorageError> {
    let is_sent = |row: &Value| row.get("sent") == Some(&Value::Bool(true));
    let people = |row: &Value| row.get("by").and_then(By::read);

    // A repeat of a request whose answer was lost. This comes first: what it
    // refers to may have been removed in the meantime.
    if let Some(row) = rows(record, "learned")?
        .iter_mut()
        .find(|row| has_id(row, entry.id))
    {
        let text = |key: &str| row.get(key).and_then(Value::as_str);
        if !people(row).is_some_and(|by| by.within(&entry.by))
            || text("session") != entry.session.as_deref()
            || text("via") != entry.via.as_deref()
        {
            return Err(invalid("This entry was already recorded differently."));
        }
        if entry.send {
            row["sent"] = json!(true);
        }
        return Ok(());
    }

    if let Some(session) = &entry.session
        && (known.kind_of)(session) != Some("session")
    {
        return Err(invalid("That session is no longer there."));
    }
    if let Some(via) = &entry.via
        && !rows(record, "sources")?.iter().any(|row| has_id(row, via))
    {
        return Err(invalid("That way to find it was removed."));
    }

    // Someone who already has it does not learn it twice: another GM may
    // have been faster.
    let learned = rows(record, "learned")?;
    let had = |player: Option<&str>| {
        learned
            .iter()
            .filter(|row| !entry.send || is_sent(row))
            .filter_map(people)
            .any(|by| match player {
                Some(_) => by.covers(player),
                None => by == By::Party,
            })
    };
    let by = match entry.by {
        By::Party if had(None) => return Ok(()),
        By::Party => By::Party,
        By::Players(mut ids) => {
            ids.retain(|id| !had(Some(id)));
            let mut seen = std::collections::HashSet::new();
            ids.retain(|id| seen.insert(id.clone()));
            if ids.is_empty() {
                return Ok(());
            }
            By::Players(ids)
        }
    };
    // Recorded earlier for the same people, and only now sent.
    if entry.send
        && let Some(row) = learned.iter_mut().find(|row| {
            !is_sent(row) && people(row).is_some_and(|b| b.within(&by) && by.within(&b))
        })
    {
        row["sent"] = json!(true);
        return Ok(());
    }
    let mut row = json!({ "id": entry.id, "by": by.value() });
    if let Some(session) = entry.session {
        row["session"] = json!(session);
    }
    if let Some(via) = entry.via {
        row["via"] = json!(via);
    }
    row["at"] = json!(now_rfc3339());
    if entry.send {
        row["sent"] = json!(true);
    }
    learned.push(row);
    Ok(())
}
