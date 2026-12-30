//! What players get of a secret they have learned: a page made here from
//! named parts, never a cut-down copy of the GM's. Its title and text are
//! the ones written for players, its times are when it was learned, and it
//! says in which session only when they can see that session. The GM's
//! title, the file, tags, ways to find it, notes and other learners have no
//! way in.
//!
//! No other page may point at a secret. A link carries the GM's title as
//! its label, so for links a secret stays hidden even from someone who has
//! learned it.
#[cfg(test)]
mod tests;

use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{HashSet, Shared, Viewer, markdown, visible_pages};
use crate::storage::secrets::{self, By, SECRET};
use crate::storage::{AppState, Element, ElementMeta, ElementSummary, Extra, StorageError};
use crate::storage::{TableEntry, extract_links};
use crate::table::players;

/// The part of the page for players, before links are checked. Unlike an
/// ordinary page there is no falling back to the whole text.
fn section(body: &str) -> Option<String> {
    let (text, found) = markdown::project(body, None);
    (found && !text.trim().is_empty()).then_some(text)
}

/// The text the table keeps of a secret someone has been sent, with its
/// links. Nothing else of the page's text is kept.
pub(crate) fn table_text(element: &Element) -> Option<(String, Vec<String>)> {
    let record = secrets::record(&element.meta.kind, &element.meta.extra)?;
    secrets::title(record)?;
    secrets::sent(record).next()?;
    let text = section(&element.body)?;
    let links = extract_links(&text);
    Some((text, links))
}

/// Stands for the title and text a GM was shown. Sending needs the current
/// one, so nobody is sent words the GM has not just read.
pub(crate) fn approval(id: &str, record: &Map<String, Value>, body: &str) -> Option<String> {
    let seen = json!([id, secrets::title(record)?, section(body)?]);
    Some(format!("{:x}", Sha256::digest(seen.to_string())))
}

/// This viewer's copy of a secret, or `None` when for them it does not
/// exist. `visible` holds the pages they may be told about.
pub(super) fn learned(
    entry: &TableEntry,
    viewer: Option<&Viewer<'_>>,
    visible: &HashSet<String>,
) -> Option<Shared> {
    if entry.duplicate {
        return None;
    }
    let meta = &entry.summary.meta;
    let record = secrets::record(&meta.kind, &meta.extra)?;
    let player = viewer.and_then(|v| v.player_id);
    // The first of equal times wins, as they stand in the file.
    let (_, _, row) = secrets::sent(record)
        .filter(|(by, ..)| by.covers(player))
        .min_by_key(|(_, at, _)| *at)?;
    let at = row.get("at")?.as_str()?;
    let name = secrets::title(record)?;
    if markdown::project(&entry.body, Some(visible))
        .0
        .trim()
        .is_empty()
    {
        return None;
    }
    let mut extra = Extra::new();
    if let Some(session) = row.get("session").and_then(Value::as_str)
        && visible.contains(session)
    {
        extra.insert("learnedIn".into(), json!(session));
    }
    Some(Shared {
        summary: ElementSummary {
            meta: ElementMeta {
                id: meta.id.clone(),
                kind: SECRET.into(),
                name: name.into(),
                tags: Vec::new(),
                created_at: at.into(),
                updated_at: at.into(),
                player_updated_at: None,
                path: String::new(),
                extra,
            },
            links: (entry.player_links.iter())
                .filter(|id| visible.contains(*id))
                .cloned()
                .collect(),
        },
        version: entry.version.clone(),
        body: entry.body.clone(),
        own_note: false,
        linkable: false,
    })
}

/// What sending a secret would show, before anything is sent.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub title: Option<String>,
    /// Goes back with the request to send. Missing when there is no title
    /// or no text for players, and nothing can be sent.
    pub approve: Option<String>,
    /// Each different text, with who would get it.
    pub copies: Vec<Copy>,
}

#[derive(Debug, Serialize)]
pub struct Copy {
    /// Player ids, and `party` for everyone without one.
    pub to: Vec<String>,
    pub body: String,
}

/// The exact text each of `by` would receive, made as the table makes it.
/// It can differ between them: a link shows only to those who can open it.
pub fn preview(state: &AppState, id: &str, by: &Value) -> Result<Preview, StorageError> {
    let by =
        By::read(by).ok_or_else(|| StorageError::InvalidInput("Choose who learned it.".into()))?;
    state.refresh_table()?;
    let page = state.read_element(id)?;
    let record = secrets::record(&page.meta.kind, &page.meta.extra);
    let mut preview = Preview {
        title: record.and_then(secrets::title).map(str::to_owned),
        approve: record.and_then(|record| approval(id, record, &page.body)),
        copies: Vec::new(),
    };
    let Some(text) = section(&page.body) else {
        return Ok(preview);
    };
    let entries = state.table_entries()?;
    let mut add = |to: &str, viewer: Option<&Viewer<'_>>| {
        let visible = visible_pages(state, &entries, viewer, true).0;
        let body = markdown::project(&text, Some(&visible)).0;
        match preview.copies.iter_mut().find(|copy| copy.body == body) {
            Some(copy) => copy.to.push(to.to_owned()),
            None => preview.copies.push(Copy {
                to: vec![to.to_owned()],
                body,
            }),
        }
    };
    if by == By::Party {
        add("party", None);
    }
    for player in players::load(state) {
        if !player.is_gm() && by.covers(Some(&player.id)) {
            let viewer = Viewer {
                name: &player.name,
                player_id: Some(&player.id),
            };
            add(&player.id, Some(&viewer));
        }
    }
    // Words that are all withheld from someone would reach them as nothing.
    if preview
        .copies
        .iter()
        .any(|copy| copy.body.trim().is_empty())
    {
        preview.approve = None;
    }
    Ok(preview)
}
