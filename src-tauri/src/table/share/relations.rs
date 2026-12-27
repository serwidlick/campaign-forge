//! Which relations on a page players may see.
//!
//! `sanitize_extra` still removes the whole `relations` field from every
//! player response. Only [`project`] can put rows back, rebuilt from the
//! three fields players are shown, so a path that forgets to call it sends
//! nothing. The rows are the page's own: a player's app works out the other
//! side from the pages it already has.
//!
//! `src/features/bible/relation-model.ts` reads rows by the same rules for
//! the GM. Change both together.

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use super::{scene, visible_to};
use crate::storage::{ElementMeta, Extra};

const KEY: &str = "relations";
const LABEL_CHARS: usize = 80;

/// The rows of `meta` that a viewer who can see the pages in `visible` may
/// have, or `None` when there are none. The viewer must be allowed to see
/// the page itself. Nothing says that a row was held back.
pub(super) fn project(meta: &ElementMeta, visible: &HashSet<String>) -> Option<Value> {
    // Protected maps are rebuilt from a list of public fields without these.
    if scene::protected(&meta.extra) {
        return None;
    }
    let rows: Vec<_> = meta
        .extra
        .get(KEY)?
        .as_array()?
        .iter()
        .filter_map(|row| public_row(&meta.id, row, visible))
        .collect();
    (!rows.is_empty()).then_some(Value::Array(rows))
}

/// Puts the result of [`project`] on the player's copy of the page.
pub(super) fn insert(extra: &mut Extra, rows: Option<Value>) {
    match rows {
        Some(rows) => extra.insert(KEY.to_owned(), rows),
        None => extra.remove(KEY),
    };
}

fn public_row(page: &str, row: &Value, visible: &HashSet<String>) -> Option<Value> {
    let row = row.as_object()?;
    // A row for named players is withheld from everyone, them included.
    if !visible_to(row, None) {
        return None;
    }
    let element = row.get("element")?.as_str()?;
    if element == page || !visible.contains(element) {
        return None;
    }
    let mut public = Map::new();
    public.insert("element".to_owned(), json!(element));
    public.insert("label".to_owned(), json!(label(row.get("label")?)?));
    if let Some(inverse) = row.get("inverse").filter(|value| !missing(value)) {
        public.insert("inverse".to_owned(), json!(label(inverse)?));
    }
    Some(Value::Object(public))
}

/// `inverse:` with nothing after it is not a wording.
fn missing(value: &Value) -> bool {
    let blank = |text: &str| !text.contains(char::is_control) && trim(text).is_empty();
    value.is_null() || value.as_str().is_some_and(blank)
}

/// One line of up to 80 characters. JavaScript also trims U+FEFF.
fn label(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if text.contains(|c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
        return None;
    }
    let text = trim(text);
    (!text.is_empty() && text.chars().count() <= LABEL_CHARS).then_some(text)
}

fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

#[cfg(test)]
mod tests;
