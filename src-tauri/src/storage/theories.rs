//! The players' theory board: one page of cards and the threads between
//! them, kept in the campaign folder like everything else.
//!
//! ```text
//! type: theory
//! theory:
//!   version: 1
//!   for: party
//!   cards:
//!     - { id, element | text, x, y, by }
//!   threads:
//!     - { id, from, to, label, by }
//! ```
//!
//! Every edit is one operation on the file as it is now, made under the
//! campaign lock, so two people editing at once cannot undo each other.
//! `theory` stays a plain JSON value throughout: keys, rows and a page body
//! this version does not understand are carried along untouched.
//!
//! An edit arrives with the pages its author can open. A card pinned to any
//! other page, and every thread touching one, does not exist for them: the
//! answer is the one a made-up ID gets. That includes the ID of a new row,
//! which is derived from the one the client sends rather than taken as it
//! is, and the limits, which count only what the author can see.
#[cfg(test)]
mod tests;

use std::collections::{HashSet, VecDeque};

use serde::Deserialize;
use serde_json::{Value, json};

use super::elements;
use super::plugins::{THEORIES, audience_of};
use super::{AppState, DiskChanges, Element, Extra, OpenCampaign, StorageError, TableEntry};

/// The kind of the page, and the key in it that holds the board.
pub const KIND: &str = "theory";
const NAME: &str = "What is going on?";
const VERSION: u64 = 1;
const PARTY: &str = "party";

pub const MAX_CARDS: usize = 200;
pub const MAX_THREADS: usize = 400;
/// Far more than a table can fill, counting what one player cannot see. A
/// board this large is refused whoever asks, so nobody can fill the disk.
const MAX_ROWS: usize = 5_000;
pub const MAX_TEXT: usize = 280;
pub const MAX_LABEL: usize = 80;
pub const MAX_POSITION: u64 = 10_000;
/// Removals kept for Undo, and to recognise a repeated request that would
/// put a removed row back.
const KEPT_REMOVALS: usize = 200;

/// One edit, as a player's device sends it. `id` of a new row is made up by
/// the device, so asking twice is the same as asking once.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
// The names are the operations on the wire.
#[allow(clippy::enum_variant_names)]
pub enum Edit {
    AddCard {
        id: String,
        #[serde(default)]
        element: Option<String>,
        #[serde(default)]
        text: Option<String>,
        x: u64,
        y: u64,
    },
    EditCard {
        id: String,
        text: String,
    },
    MoveCard {
        id: String,
        x: u64,
        y: u64,
    },
    RemoveCard {
        id: String,
    },
    AddThread {
        id: String,
        from: String,
        to: String,
        #[serde(default)]
        label: String,
    },
    EditThread {
        id: String,
        label: String,
    },
    RemoveThread {
        id: String,
    },
    /// Undo of a removal: the card with its threads, or the thread, exactly
    /// as it was, whoever added it.
    Restore {
        id: String,
    },
}

/// Why an edit was not made, in words for the player.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Not on the board, or not for this player. Never say which.
    Gone,
    /// No such page, or one they cannot open. Never say which.
    NoPage,
    Off,
    ReadOnly,
    AlreadyPinned,
    AlreadyConnected,
    Full,
    Invalid,
}

impl Refusal {
    pub fn message(self) -> &'static str {
        match self {
            Self::Gone => "That is not on the board any more.",
            Self::NoPage => "That page is not shared with you.",
            Self::Off => "There is no theory board here.",
            Self::ReadOnly => "This board can only be read for now. Ask the GM to open it.",
            Self::AlreadyPinned => "That page is already on the board.",
            Self::AlreadyConnected => "Those cards are already connected.",
            Self::Full => "The board is full. Remove something first.",
            Self::Invalid => "That does not fit on the board.",
        }
    }
}

/// A card this version can show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub id: String,
    pub content: Content,
    pub x: u64,
    pub y: u64,
    pub by: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Content {
    Page(String),
    Text(String),
}

impl Card {
    /// A written card is for everyone; a pin only for who can open its page.
    pub fn visible(&self, pages: &HashSet<String>) -> bool {
        match &self.content {
            Content::Page(id) => pages.contains(id),
            Content::Text(_) => true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Thread {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: String,
    pub by: String,
}

/// The rows of a board that make sense, whoever may see them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rows {
    pub cards: Vec<Card>,
    pub threads: Vec<Thread>,
}

impl Rows {
    /// What someone who can open `pages` may know of: their cards, and the
    /// threads with both ends among those.
    pub fn seen_by(mut self, pages: &HashSet<String>) -> Self {
        self.cards.retain(|card| card.visible(pages));
        let known: HashSet<&str> = self.cards.iter().map(|card| card.id.as_str()).collect();
        self.threads
            .retain(|t| known.contains(t.from.as_str()) && known.contains(t.to.as_str()));
        self
    }
}

/// The party's board, before anything is withheld.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    pub id: String,
    /// Written by a newer version, or in two files at once.
    pub read_only: bool,
    pub rows: Rows,
}

/// A row taken off the board, for Undo.
#[derive(Debug, Clone)]
pub(super) struct Removal {
    board: String,
    id: String,
    card: Option<Value>,
    threads: Vec<Value>,
}

fn is_row_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Text as it may be kept: no control characters but line breaks, and those
/// only in a card.
fn clean(text: &str, max: usize, lines: bool) -> Option<String> {
    let text = text.replace("\r\n", "\n");
    let text = text.trim();
    let fits = text.chars().count() <= max
        && text
            .chars()
            .all(|c| !c.is_control() || (lines && c == '\n'));
    fits.then(|| text.to_owned())
}

fn text_of(row: &Value, key: &str) -> Option<String> {
    row.get(key)?.as_str().map(str::to_owned)
}

fn position_of(row: &Value, key: &str) -> Option<u64> {
    row.get(key)?.as_u64().filter(|n| *n <= MAX_POSITION)
}

fn read_card(row: &Value) -> Option<Card> {
    let content = match (row.get("element"), row.get("text")) {
        (Some(id), None) => Content::Page(id.as_str().filter(|id| !id.is_empty())?.to_owned()),
        (None, Some(text)) => {
            Content::Text(clean(text.as_str()?, MAX_TEXT, true).filter(|t| !t.is_empty())?)
        }
        _ => return None,
    };
    Some(Card {
        id: text_of(row, "id").filter(|id| is_row_id(id))?,
        content,
        x: position_of(row, "x")?,
        y: position_of(row, "y")?,
        by: text_of(row, "by").unwrap_or_default(),
    })
}

fn read_thread(row: &Value) -> Option<Thread> {
    let (from, to) = (text_of(row, "from")?, text_of(row, "to")?);
    let label = match row.get("label") {
        None | Some(Value::Null) => String::new(),
        Some(label) => clean(label.as_str()?, MAX_LABEL, false)?,
    };
    (from != to).then_some(Thread {
        id: text_of(row, "id").filter(|id| is_row_id(id))?,
        from,
        to,
        label,
        by: text_of(row, "by").unwrap_or_default(),
    })
}

fn list<'a>(theory: &'a Value, key: &str) -> &'a [Value] {
    theory
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Everything on a board that can be shown. A row that is damaged, repeats
/// an ID or hangs in the air is left out here and stays in the file.
pub fn rows(theory: &Value) -> Rows {
    let mut ids = HashSet::new();
    let cards: Vec<Card> = list(theory, "cards")
        .iter()
        .filter_map(read_card)
        .filter(|card| ids.insert(card.id.clone()))
        .collect();
    let mut thread_ids = HashSet::new();
    let threads = list(theory, "threads")
        .iter()
        .filter_map(read_thread)
        .filter(|t| ids.contains(&t.from) && ids.contains(&t.to))
        .filter(|t| thread_ids.insert(t.id.clone()))
        .collect();
    Rows { cards, threads }
}

/// The board on a page, if it is the party's. Any other `for` is nobody's.
fn party_board<'a>(kind: &str, extra: &'a Extra) -> Option<&'a Value> {
    let theory = extra.get(KIND)?;
    (kind == KIND && theory.get("for").and_then(Value::as_str) == Some(PARTY)).then_some(theory)
}

/// Whether this version may change the board.
fn editable(theory: &Value) -> bool {
    let is_list = |key| theory.get(key).is_none_or(Value::is_array);
    theory.get("version").and_then(Value::as_u64) == Some(VERSION)
        && is_list("cards")
        && is_list("threads")
}

/// The row a card or thread was read from: the first that makes sense.
fn row_position(rows: &[Value], key: &str, id: &str) -> Option<usize> {
    rows.iter().position(|row| {
        row.get("id").and_then(Value::as_str) == Some(id)
            && match key {
                "cards" => read_card(row).is_some(),
                _ => read_thread(row).is_some(),
            }
    })
}

fn rows_mut<'a>(theory: &'a mut Value, key: &str) -> Option<&'a mut Vec<Value>> {
    theory
        .as_object_mut()?
        .entry(key)
        .or_insert_with(|| json!([]))
        .as_array_mut()
}

/// Where a new row goes: it is already there, or this is its ID.
enum Place {
    Done(String),
    New(String),
}

/// The ID a row a client calls `sent` is kept under. Knowing the ID of a
/// row is no use for finding out whether it exists: sending it back as a new
/// one gives a different ID. Where the row is there already, but hidden from
/// this player by now, the next ID is used, as if it were not there.
fn place(sent: &str, state: impl Fn(&str) -> RowState) -> Place {
    let mut n = 0u32;
    loop {
        let id = super::version_of(&format!("theory-row:{n}:{sent}"));
        match state(&id) {
            RowState::Free => return Place::New(id),
            RowState::Known => return Place::Done(id),
            RowState::Hidden => n += 1,
        }
    }
}

enum RowState {
    Free,
    Known,
    Hidden,
}

/// Applies one edit to `theory`. `Ok` is the ID of the row it was about.
fn apply(
    theory: &mut Value,
    board: &str,
    by: &str,
    edit: Edit,
    pages: &HashSet<String>,
    removals: &mut VecDeque<Removal>,
) -> Result<String, Refusal> {
    let all = rows(theory);
    let every_id = |key: &str| -> HashSet<String> {
        list(theory, key)
            .iter()
            .filter_map(|row| text_of(row, "id"))
            .collect()
    };
    let seen = all.seen_by(pages);
    let card = |id: &str| seen.cards.iter().find(|card| card.id == id);
    let thread = |id: &str| seen.threads.iter().find(|thread| thread.id == id);
    // One card for a page, one thread between two cards. Whoever can see a
    // page or both ends can see what is there already.
    let pinned = |content: &Content| {
        matches!(content, Content::Page(_)) && seen.cards.iter().any(|c| c.content == *content)
    };
    let connected = |a: &str, b: &str| {
        seen.threads
            .iter()
            .any(|t| (t.from == a && t.to == b) || (t.from == b && t.to == a))
    };
    match edit {
        Edit::AddCard {
            id: sent,
            element,
            text,
            x,
            y,
        } => {
            if !is_row_id(&sent) || x > MAX_POSITION || y > MAX_POSITION {
                return Err(Refusal::Invalid);
            }
            let content = match (element, text) {
                (Some(page), None) => Content::Page(page),
                (None, Some(text)) => Content::Text(
                    clean(&text, MAX_TEXT, true)
                        .filter(|t| !t.is_empty())
                        .ok_or(Refusal::Invalid)?,
                ),
                _ => return Err(Refusal::Invalid),
            };
            if let Content::Page(page) = &content
                && !pages.contains(page)
            {
                return Err(Refusal::NoPage);
            }
            let taken = every_id("cards");
            let id = match place(&sent, |id| {
                if card(id).is_some() {
                    RowState::Known
                } else if taken.contains(id) {
                    RowState::Hidden
                } else {
                    // Taken off again since: a late repeat must not put it
                    // back. If they could no longer see it, it never was.
                    match removals.iter().find(|r| r.board == board && r.id == id) {
                        None => RowState::Free,
                        Some(gone) => match gone.card.as_ref().and_then(read_card) {
                            Some(card) if card.visible(pages) => RowState::Known,
                            _ => RowState::Hidden,
                        },
                    }
                }
            }) {
                Place::Done(id) => return Ok(id),
                Place::New(id) => id,
            };
            if pinned(&content) {
                return Err(Refusal::AlreadyPinned);
            }
            if seen.cards.len() >= MAX_CARDS || taken.len() >= MAX_ROWS {
                return Err(Refusal::Full);
            }
            let row = match content {
                Content::Page(page) => json!({"id": id, "element": page, "x": x, "y": y, "by": by}),
                Content::Text(text) => json!({"id": id, "text": text, "x": x, "y": y, "by": by}),
            };
            rows_mut(theory, "cards")
                .ok_or(Refusal::ReadOnly)?
                .push(row);
            Ok(id)
        }
        Edit::EditCard { id, text } => {
            let found = card(&id).ok_or(Refusal::Gone)?;
            let text = clean(&text, MAX_TEXT, true).filter(|t| !t.is_empty());
            let (Content::Text(_), Some(text)) = (&found.content, text) else {
                return Err(Refusal::Invalid);
            };
            set(theory, "cards", &id, &[("text", json!(text))])?;
            Ok(id)
        }
        Edit::MoveCard { id, x, y } => {
            card(&id).ok_or(Refusal::Gone)?;
            if x > MAX_POSITION || y > MAX_POSITION {
                return Err(Refusal::Invalid);
            }
            set(theory, "cards", &id, &[("x", json!(x)), ("y", json!(y))])?;
            Ok(id)
        }
        Edit::RemoveCard { id } => {
            card(&id).ok_or(Refusal::Gone)?;
            let cards = rows_mut(theory, "cards").ok_or(Refusal::ReadOnly)?;
            let at = row_position(cards, "cards", &id).ok_or(Refusal::Gone)?;
            let row = cards.remove(at);
            // Threads this player cannot see go too: they would hang in the
            // air. Undo puts them back with the rest.
            let touches = |row: &Value| {
                ["from", "to"]
                    .iter()
                    .any(|end| row.get(*end).and_then(Value::as_str) == Some(&id))
            };
            let threads = rows_mut(theory, "threads").ok_or(Refusal::ReadOnly)?;
            let (cut, kept) = std::mem::take(threads).into_iter().partition(touches);
            *threads = kept;
            removals.push_back(Removal {
                board: board.to_owned(),
                id: id.clone(),
                card: Some(row),
                threads: cut,
            });
            Ok(id)
        }
        Edit::AddThread {
            id: sent,
            from,
            to,
            label,
        } => {
            let label = clean(&label, MAX_LABEL, false).ok_or(Refusal::Invalid)?;
            if !is_row_id(&sent) || from == to {
                return Err(Refusal::Invalid);
            }
            let ends = card(&from).and(card(&to)).is_some();
            let taken = every_id("threads");
            let id = match place(&sent, |id| {
                if thread(id).is_some() {
                    RowState::Known
                } else if taken.contains(id) {
                    RowState::Hidden
                } else if ends && removed_thread(removals, board, id) {
                    RowState::Known
                } else {
                    RowState::Free
                }
            }) {
                Place::Done(id) => return Ok(id),
                Place::New(id) => id,
            };
            if !ends {
                return Err(Refusal::Gone);
            }
            if connected(&from, &to) {
                return Err(Refusal::AlreadyConnected);
            }
            if seen.threads.len() >= MAX_THREADS || taken.len() >= MAX_ROWS {
                return Err(Refusal::Full);
            }
            rows_mut(theory, "threads")
                .ok_or(Refusal::ReadOnly)?
                .push(json!({"id": id, "from": from, "to": to, "label": label, "by": by}));
            Ok(id)
        }
        Edit::EditThread { id, label } => {
            thread(&id).ok_or(Refusal::Gone)?;
            let label = clean(&label, MAX_LABEL, false).ok_or(Refusal::Invalid)?;
            set(theory, "threads", &id, &[("label", json!(label))])?;
            Ok(id)
        }
        Edit::RemoveThread { id } => {
            thread(&id).ok_or(Refusal::Gone)?;
            let threads = rows_mut(theory, "threads").ok_or(Refusal::ReadOnly)?;
            let at = row_position(threads, "threads", &id).ok_or(Refusal::Gone)?;
            let row = threads.remove(at);
            removals.push_back(Removal {
                board: board.to_owned(),
                id: id.clone(),
                card: None,
                threads: vec![row],
            });
            Ok(id)
        }
        Edit::Restore { id } => {
            if card(&id).is_some() || thread(&id).is_some() {
                return Ok(id);
            }
            let at = removals
                .iter()
                .rposition(|r| r.board == board && r.id == id)
                .ok_or(Refusal::Gone)?;
            let removal = removals[at].clone();
            let cards = every_id("cards");
            let threads = every_id("threads");
            if let Some(row) = &removal.card {
                let old = read_card(row).filter(|card| card.visible(pages));
                let Some(old) = old.filter(|_| !cards.contains(&id)) else {
                    return Err(Refusal::Gone);
                };
                if pinned(&old.content) {
                    return Err(Refusal::AlreadyPinned);
                }
                if seen.cards.len() >= MAX_CARDS || cards.len() >= MAX_ROWS {
                    return Err(Refusal::Full);
                }
            }
            let there = |end: &str| {
                if removal.card.is_some() {
                    cards.contains(end) || end == id
                } else {
                    // A thread alone comes back only between cards they see.
                    card(end).is_some()
                }
            };
            let back: Vec<Value> = removal
                .threads
                .iter()
                .filter(|row| {
                    text_of(row, "id").is_none_or(|id| !threads.contains(&id))
                        && ["from", "to"]
                            .iter()
                            .all(|end| text_of(row, end).is_some_and(|end| there(&end)))
                })
                .cloned()
                .collect();
            if removal.card.is_none() {
                let row = back.first().and_then(read_thread).ok_or(Refusal::Gone)?;
                if connected(&row.from, &row.to) {
                    return Err(Refusal::AlreadyConnected);
                }
            }
            if let Some(row) = removal.card {
                rows_mut(theory, "cards")
                    .ok_or(Refusal::ReadOnly)?
                    .push(row);
            }
            rows_mut(theory, "threads")
                .ok_or(Refusal::ReadOnly)?
                .extend(back);
            removals.remove(at);
            Ok(id)
        }
    }
}

fn removed_thread(removals: &VecDeque<Removal>, board: &str, id: &str) -> bool {
    removals.iter().any(|removal| {
        removal.board == board
            && removal
                .threads
                .iter()
                .any(|row| row.get("id").and_then(Value::as_str) == Some(id))
    })
}

fn set(theory: &mut Value, key: &str, id: &str, values: &[(&str, Value)]) -> Result<(), Refusal> {
    let rows = rows_mut(theory, key).ok_or(Refusal::ReadOnly)?;
    let at = row_position(rows, key, id).ok_or(Refusal::Gone)?;
    let row = rows[at].as_object_mut().ok_or(Refusal::Gone)?;
    for (key, value) in values {
        row.insert((*key).to_owned(), value.clone());
    }
    Ok(())
}

impl OpenCampaign {
    fn theories_on(&self) -> bool {
        audience_of(&self.meta.extra, THEORIES).includes_players()
    }

    /// The one board the party uses: the oldest, should there be several.
    fn party_page(&self) -> Option<&TableEntry> {
        self.table_index
            .values()
            .filter(|entry| {
                let meta = &entry.summary.meta;
                party_board(&meta.kind, &meta.extra).is_some()
            })
            .min_by(|a, b| {
                let key = |e: &TableEntry| {
                    let meta = &e.summary.meta;
                    (meta.created_at.clone(), meta.id.clone())
                };
                key(a).cmp(&key(b))
            })
    }
}

impl AppState {
    /// The party's board, `Ok(None)` when nobody has started one, or
    /// [`Refusal::Off`] while the GM has the plugin off for players.
    pub(crate) fn party_theories(&self) -> Result<Result<Option<Board>, Refusal>, StorageError> {
        let guard = self.lock()?;
        let open = guard.as_ref().ok_or(StorageError::NoCampaignOpen)?;
        if !open.theories_on() {
            return Ok(Err(Refusal::Off));
        }
        Ok(Ok(open.party_page().and_then(|entry| {
            let meta = &entry.summary.meta;
            let theory = party_board(&meta.kind, &meta.extra)?;
            Some(Board {
                id: meta.id.clone(),
                read_only: entry.duplicate || !editable(theory),
                rows: rows(theory),
            })
        })))
    }

    /// Makes the party's board if there is none. Two people starting one at
    /// once get the same.
    pub(crate) fn start_theories(&self) -> Result<Result<(), Refusal>, StorageError> {
        // A board another program put in the folder counts.
        self.refresh_table()?;
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if !open.theories_on() {
            return Ok(Err(Refusal::Off));
        }
        if open.party_page().is_some() {
            return Ok(Ok(()));
        }
        let mut extra = Extra::new();
        extra.insert(
            KIND.into(),
            json!({"version": VERSION, "for": PARTY, "cards": [], "threads": []}),
        );
        let page = elements::create(&open.root, KIND, NAME, Some(extra))?;
        // Not marked as seen: the host's window did not make this page, so
        // its folder watcher should report it.
        let path = open.root.join(&page.meta.path);
        open.index.insert(page.meta.id.clone(), path);
        open.table_index
            .insert(page.meta.id.clone(), TableEntry::at(&open.root, &page));
        drop(guard);
        let mut note = DiskChanges::element(&page.meta.id, &page.version);
        note.list_changed = true;
        self.bump_with(note);
        Ok(Ok(()))
    }

    /// Applies one edit by `by` (a player ID, or a guest's name), who can
    /// open `pages`, to the board as it is on disk now.
    pub(crate) fn edit_theories(
        &self,
        board: &str,
        by: &str,
        edit: Edit,
        pages: &HashSet<String>,
    ) -> Result<Result<String, Refusal>, StorageError> {
        // Another program can save the file between the read and the write.
        for _ in 0..3 {
            match self.edit_theories_once(board, by, edit.clone(), pages) {
                Err(StorageError::Conflict(_)) => {}
                result => return result,
            }
        }
        self.edit_theories_once(board, by, edit, pages)
    }

    fn edit_theories_once(
        &self,
        board: &str,
        by: &str,
        edit: Edit,
        pages: &HashSet<String>,
    ) -> Result<Result<String, Refusal>, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if !open.theories_on() {
            return Ok(Err(Refusal::Off));
        }
        // Only the party's own board, and only while its ID is in one file.
        let Some(entry) = open.party_page().filter(|e| e.summary.meta.id == board) else {
            return Ok(Err(Refusal::Gone));
        };
        if entry.duplicate {
            return Ok(Err(Refusal::ReadOnly));
        }
        let Some(path) = open.index.get(board).cloned() else {
            return Ok(Err(Refusal::Gone));
        };
        let page: Element = elements::read(&open.root, &path)?;
        if page.meta.id != board {
            return Ok(Err(Refusal::Gone));
        }
        let Some(theory) = party_board(&page.meta.kind, &page.meta.extra) else {
            return Ok(Err(Refusal::Gone));
        };
        if !editable(theory) {
            return Ok(Err(Refusal::ReadOnly));
        }
        let mut theory = theory.clone();
        let mut removals = self
            .theory_removals
            .lock()
            .map_err(|_| StorageError::Poisoned)?;
        let mut next = removals.clone();
        let id = match apply(&mut theory, board, by, edit, pages, &mut next) {
            Ok(id) => id,
            Err(refusal) => return Ok(Err(refusal)),
        };
        if page.meta.extra.get(KIND) == Some(&theory) {
            return Ok(Ok(id));
        }
        let mut extra = page.meta.extra.clone();
        extra.insert(KIND.into(), theory);
        let saved = open.write_fields(path.clone(), &page, extra)?;
        while next.len() > KEPT_REMOVALS {
            next.pop_front();
        }
        *removals = next;
        drop(removals);
        open.seen.remove(&path);
        drop(guard);
        self.bump_with(DiskChanges::element(board, &saved.version));
        Ok(Ok(id))
    }
}
