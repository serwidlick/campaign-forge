//! The table's safety settings: whether players have the pause button, and
//! the agreed list of lines (kept out of the game) and veils (off-screen).
//!
//! They live in `campaign.json` under `tableSafety`:
//!
//! ```json
//! "tableSafety": {
//!   "pause": true,
//!   "lines": [{ "id": "<uuid>", "text": "Harm to children" }],
//!   "veils": [{ "id": "<uuid>", "text": "Torture" }]
//! }
//! ```
//!
//! Reading never fails and never takes the button away by accident: only
//! `"pause": false` turns it off. An entry that cannot be read is left out
//! and counted, and every write keeps it, and every unknown field, as found.
//!
//! Pauses themselves are never written anywhere (`table/server/safety.rs`).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::error::StorageError;
use super::links::looks_like_uuid;
use super::model::{Extra, new_id};

/// The key in `campaign.json` that holds the settings.
pub const SETTINGS_KEY: &str = "tableSafety";
/// Longest entry, in characters.
pub const MAX_TEXT: usize = 200;
/// Most entries in one list.
pub const MAX_ENTRIES: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum List {
    Lines,
    Veils,
}

impl List {
    const BOTH: [Self; 2] = [Self::Lines, Self::Veils];

    fn key(self) -> &'static str {
        match self {
            Self::Lines => "lines",
            Self::Veils => "veils",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub id: String,
    pub text: String,
}

/// The settings as the GM's Safety panel shows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetySettings {
    pub pause: bool,
    pub lines: Vec<Entry>,
    pub veils: Vec<Entry>,
    /// Entries in the file that cannot be read. Players never hear of them.
    pub unreadable: usize,
    /// `tableSafety` is not an object: nothing can be saved until the GM
    /// repairs the file.
    pub broken: bool,
}

/// One change to the settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", deny_unknown_fields)]
pub enum SafetyEdit {
    Pause { on: bool },
    Add { list: List, text: String },
    Edit { id: String, text: String },
    Move { id: String, to: List },
    Remove { id: String },
}

/// An entry's text as it is kept: one trimmed line of 1 to 200 characters.
pub fn clean_text(text: &str) -> Option<String> {
    let text = text.trim();
    let one_line = !text
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'));
    (one_line && !text.is_empty() && text.chars().count() <= MAX_TEXT).then(|| text.to_owned())
}

/// An entry of the file, when it is one this version can read.
fn entry_of(value: &Value) -> Option<Entry> {
    let id = value.get("id")?.as_str()?;
    let text = clean_text(value.get("text")?.as_str()?)?;
    looks_like_uuid(id).then(|| Entry {
        id: id.to_owned(),
        text,
    })
}

pub fn read(extra: &Extra) -> SafetySettings {
    let mut settings = SafetySettings {
        pause: true,
        lines: Vec::new(),
        veils: Vec::new(),
        unreadable: 0,
        broken: false,
    };
    let saved = match extra.get(SETTINGS_KEY) {
        None | Some(Value::Null) => return settings,
        Some(Value::Object(saved)) => saved,
        Some(_) => {
            settings.broken = true;
            return settings;
        }
    };
    settings.pause = saved.get("pause") != Some(&Value::Bool(false));
    let mut ids = HashSet::new();
    for list in List::BOTH {
        let mut read = Vec::new();
        match saved.get(list.key()) {
            None | Some(Value::Null) => {}
            Some(Value::Array(entries)) => {
                for value in entries {
                    // A second entry under one id could not be edited by it.
                    match entry_of(value).filter(|e| !ids.contains(&e.id)) {
                        Some(entry) if read.len() < MAX_ENTRIES => {
                            ids.insert(entry.id.clone());
                            read.push(entry);
                        }
                        _ => settings.unreadable += 1,
                    }
                }
            }
            Some(_) => settings.unreadable += 1,
        }
        match list {
            List::Lines => settings.lines = read,
            List::Veils => settings.veils = read,
        }
    }
    settings
}

fn invalid(why: &str) -> StorageError {
    StorageError::InvalidInput(why.to_owned())
}

fn valid_text(text: &str) -> Result<String, StorageError> {
    clean_text(text).ok_or_else(|| invalid("Write one line of 1 to 200 characters."))
}

/// The list as an array to change, made when it is missing.
fn array(saved: &mut Map<String, Value>, list: List) -> Result<&mut Vec<Value>, StorageError> {
    let slot = saved.entry(list.key()).or_insert(Value::Null);
    if slot.is_null() {
        *slot = json!([]);
    }
    slot.as_array_mut().ok_or_else(|| {
        invalid(
            "a tableSafety list in campaign.json is not a list; repair or remove it, then try again",
        )
    })
}

/// Where the readable entry `id` is: its list and place in the file.
fn find(saved: &Map<String, Value>, id: &str) -> Result<(List, usize), StorageError> {
    List::BOTH
        .into_iter()
        .find_map(|list| {
            let at = saved
                .get(list.key())?
                .as_array()?
                .iter()
                .position(|v| entry_of(v).is_some_and(|e| e.id == id))?;
            Some((list, at))
        })
        .ok_or_else(|| invalid("That entry has been removed."))
}

fn room_in(entries: &[Value]) -> Result<(), StorageError> {
    if entries.iter().filter(|v| entry_of(v).is_some()).count() >= MAX_ENTRIES {
        return Err(invalid("That list is full: 50 entries at most."));
    }
    Ok(())
}

/// The campaign patch that makes one change and keeps the rest of the
/// setting as it is on disk.
pub fn patch(extra: &Extra, edit: &SafetyEdit) -> Result<Extra, StorageError> {
    let mut saved = match extra.get(SETTINGS_KEY) {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(saved)) => saved.clone(),
        Some(_) => {
            return Err(invalid(
                "the tableSafety setting in campaign.json is not an object; repair or remove it, then try again",
            ));
        }
    };
    match edit {
        SafetyEdit::Pause { on } => {
            saved.insert("pause".to_owned(), Value::Bool(*on));
        }
        SafetyEdit::Add { list, text } => {
            let text = valid_text(text)?;
            let entries = array(&mut saved, *list)?;
            room_in(entries)?;
            entries.push(json!({ "id": new_id(), "text": text }));
        }
        SafetyEdit::Edit { id, text } => {
            let text = valid_text(text)?;
            let (list, at) = find(&saved, id)?;
            array(&mut saved, list)?[at]["text"] = Value::String(text);
        }
        SafetyEdit::Move { id, to } => {
            let (from, at) = find(&saved, id)?;
            if from != *to {
                room_in(array(&mut saved, *to)?)?;
                let entry = array(&mut saved, from)?.remove(at);
                array(&mut saved, *to)?.push(entry);
            }
        }
        SafetyEdit::Remove { id } => {
            let (list, at) = find(&saved, id)?;
            array(&mut saved, list)?.remove(at);
        }
    }
    let mut patch = Extra::new();
    patch.insert(SETTINGS_KEY.to_owned(), Value::Object(saved));
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "0b8e5c52-6f0e-4b53-9d0c-0a4c1b1f7a10";
    const B: &str = "c1f0a7de-2f3b-4a77-8a55-5b1f0c0f9e21";

    fn extra(value: Value) -> Extra {
        let mut extra = Extra::new();
        extra.insert(SETTINGS_KEY.to_owned(), value);
        extra
    }

    fn texts(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(|e| e.text.as_str()).collect()
    }

    fn after(value: Value, edit: &SafetyEdit) -> Value {
        patch(&extra(value), edit).unwrap()[SETTINGS_KEY].clone()
    }

    #[test]
    fn the_button_is_on_unless_the_file_says_false() {
        assert!(read(&Extra::new()).pause);
        for value in [
            json!({}),
            json!(null),
            json!([]),
            json!("off"),
            json!({"pause": "false"}),
            json!({"pause": 0}),
            json!({"pause": null}),
        ] {
            assert!(read(&extra(value.clone())).pause, "{value}");
        }
        assert!(!read(&extra(json!({"pause": false}))).pause);
    }

    #[test]
    fn unreadable_entries_are_counted_and_survive_every_edit() {
        let bad = [
            json!("Spiders"),
            json!({"id": A}),
            json!({"id": "x", "text": "No id"}),
            json!({"id": B, "text": "  "}),
            json!({"id": B, "text": "two\nlines"}),
            json!({"id": B, "text": "x".repeat(201)}),
        ];
        let mut lines = bad.to_vec();
        lines.push(json!({"id": A, "text": " Harm to children ", "colour": "red"}));
        lines.push(json!({"id": A, "text": "Same id"}));
        let value = json!({"lines": lines, "veils": 7, "future": {"x": 1}});
        let settings = read(&extra(value.clone()));
        assert_eq!(texts(&settings.lines), ["Harm to children"]);
        assert_eq!(settings.unreadable, 8);
        assert!(!settings.broken);

        // The veils value can't be edited, so nothing is overwritten.
        let add = SafetyEdit::Add {
            list: List::Veils,
            text: "Torture".into(),
        };
        assert!(patch(&extra(value.clone()), &add).is_err());

        let edited = after(
            value,
            &SafetyEdit::Edit {
                id: A.into(),
                text: "Harm to pets".into(),
            },
        );
        assert_eq!(edited["future"], json!({"x": 1}));
        assert_eq!(edited["veils"], json!(7));
        assert_eq!(edited["lines"].as_array().unwrap()[..6], bad);
        assert_eq!(
            edited["lines"][6],
            json!({"id": A, "text": "Harm to pets", "colour": "red"})
        );
    }

    #[test]
    fn an_entry_keeps_its_id_and_fields_when_moved() {
        let value = json!({"lines": [{"id": A, "text": "Gore", "by": "tool"}]});
        let moved = after(
            value,
            &SafetyEdit::Move {
                id: A.into(),
                to: List::Veils,
            },
        );
        assert_eq!(moved["lines"], json!([]));
        assert_eq!(
            moved["veils"],
            json!([{"id": A, "text": "Gore", "by": "tool"}])
        );
        let removed = after(moved, &SafetyEdit::Remove { id: A.into() });
        assert_eq!(removed["veils"], json!([]));
        assert!(patch(&extra(removed), &SafetyEdit::Remove { id: A.into() }).is_err());
    }

    #[test]
    fn a_value_that_is_not_an_object_is_never_overwritten() {
        for value in [json!([]), json!("x"), json!(3), json!(false)] {
            assert!(read(&extra(value.clone())).broken);
            for edit in [
                SafetyEdit::Pause { on: false },
                SafetyEdit::Add {
                    list: List::Lines,
                    text: "Gore".into(),
                },
            ] {
                assert!(patch(&extra(value.clone()), &edit).is_err());
            }
        }
    }

    #[test]
    fn text_is_one_line_counted_in_characters_of_any_script() {
        let long = "竜".repeat(200);
        assert_eq!(clean_text(&format!("  {long} ")), Some(long.clone()));
        assert_eq!(clean_text(&format!("{long}竜")), None);
        assert_eq!(
            clean_text("العنف 👩‍👧 Übergriffe").as_deref(),
            Some("العنف 👩‍👧 Übergriffe")
        );
        for bad in ["", "   ", "a\nb", "a\u{2028}b", "a\u{0}b"] {
            assert_eq!(clean_text(bad), None);
        }
    }

    #[test]
    fn a_list_holds_fifty_entries() {
        let full: Vec<Value> = (0..50)
            .map(|n| json!({"id": new_id(), "text": format!("Entry {n}")}))
            .collect();
        let value = json!({"lines": full, "veils": [{"id": B, "text": "Torture"}]});
        let add = SafetyEdit::Add {
            list: List::Lines,
            text: "One more".into(),
        };
        assert!(patch(&extra(value.clone()), &add).is_err());
        let to_lines = SafetyEdit::Move {
            id: B.into(),
            to: List::Lines,
        };
        assert!(patch(&extra(value), &to_lines).is_err());
    }
}
