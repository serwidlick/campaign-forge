//! Search in the text of the pages a viewer may open.
//!
//! A search over the files would answer guesses: a hit would tell a player
//! that private notes contain a word. This one reads only the text each page
//! would be sent with, after every redaction, and matches that. What was
//! withheld is not there to be found, so a query that occurs only in private
//! text takes the same path and gets the same answer as one that occurs
//! nowhere. Every visible page is read whatever was asked, and names, tags
//! and other fields are left to the player's own list, which has them.

use pulldown_cmark::{Event, Options, Parser, TagEnd};
use serde::{Deserialize, Serialize};

use super::{Viewer, markdown, player_text, shared_ids, shared_versions};
use crate::storage::{AppState, StorageError, excerpt_around};
use crate::table::players;

const MIN_QUERY: usize = 2;
const MAX_QUERY: usize = 100;
const MAX_MATCHES: usize = 50;

/// Stands where a mention was withheld. A query cannot contain it, so the
/// marker is never matched and no phrase runs across it.
const GAP: char = '\0';

/// A page whose text has the words, by named fields only: whatever else its
/// file holds has no way in here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextMatch {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub excerpt: String,
}

/// The words to look for, or an error when there are too few or too many.
pub fn text_query(query: &str) -> Result<String, StorageError> {
    let words = tidy(query);
    if (MIN_QUERY..=MAX_QUERY).contains(&words.chars().count()) {
        Ok(words.to_lowercase())
    } else {
        Err(StorageError::InvalidInput(format!(
            "search for {MIN_QUERY} to {MAX_QUERY} characters"
        )))
    }
}

/// The pages this viewer may open whose text, as they receive it, contains
/// the words. In name order, so the order says nothing about the rest.
pub(in crate::table) fn shared_search(
    state: &AppState,
    query: &str,
    viewer: Option<&Viewer<'_>>,
    capable: bool,
) -> Result<Vec<TextMatch>, StorageError> {
    let needle = text_query(query)?;
    state.refresh_table()?;
    let pages = shared_versions(state, viewer, capable)?;
    let visible = shared_ids(&pages);
    let mut found = Vec::new();
    for page in pages {
        let text = plain(&player_text(&page.body, &visible, page.own_note));
        let lower = text.to_lowercase();
        let Some(at) = lower.find(&needle) else {
            continue;
        };
        let meta = page.summary.meta;
        found.push(TextMatch {
            id: meta.id,
            kind: meta.kind,
            name: meta.name,
            excerpt: excerpt_around(&text, unlowered(&text, at), needle.len())
                .replace(GAP, markdown::HIDDEN),
        });
    }
    found.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
    found.truncate(MAX_MATCHES);
    Ok(found)
}

/// The GM's "preview as player": what that player's own search would find,
/// or anyone's without a player.
pub fn preview_search(
    state: &AppState,
    query: &str,
    player_id: Option<&str>,
) -> Result<Vec<TextMatch>, StorageError> {
    let registry = players::load(state);
    let viewer = player_id
        .and_then(|id| players::find_by_id(&registry, id))
        .map(|p| Viewer {
            name: &p.name,
            player_id: Some(&p.id),
        });
    shared_search(state, query, viewer.as_ref(), true)
}

/// One line, without control characters or addresses of pages.
fn tidy(text: &str) -> String {
    text.replace(char::is_control, " ")
        .split_whitespace()
        .filter(|word| !word.to_ascii_lowercase().contains("cf://"))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The words of a page as they read, without Markdown, link targets or HTML.
fn plain(body: &str) -> String {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    let mut out = String::with_capacity(body.len());
    for event in Parser::new_ext(body, options) {
        match event {
            Event::Text(text) | Event::Code(text) => out.push_str(&text),
            Event::End(
                TagEnd::Emphasis
                | TagEnd::Strong
                | TagEnd::Strikethrough
                | TagEnd::Link
                | TagEnd::Image,
            ) => {}
            Event::End(_) | Event::SoftBreak | Event::HardBreak | Event::Rule => out.push(' '),
            _ => {}
        }
    }
    tidy(&out).replace(markdown::HIDDEN, &GAP.to_string())
}

/// Where the character at byte `at` of the lower-case text starts in the
/// original: a letter can change its length in lower case.
fn unlowered(text: &str, at: usize) -> usize {
    let mut lower = 0;
    for (start, letter) in text.char_indices() {
        if lower >= at {
            return start;
        }
        lower += letter.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    text.len()
}

#[cfg(test)]
mod tests;
