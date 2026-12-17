//! v1 sends leaf edits against an exact base version. Lists describe the
//! desired membership and order. Surviving rows are merged by ID rather than
//! replaced with the subset of fields understood by this client.
use super::{Extra, StorageError, Value, invalid, json};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(PartialEq, Clone, Copy)]
pub(super) enum Mode {
    Gm,
    Owner,
    Legacy,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    version: u8,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Change {
    Set { path: Vec<String>, value: Value },
    Remove { path: Vec<String>, remove: bool },
}

const REFRESH: &str =
    "This edit could discard sheet data. Refresh in a current client and try again.";
const ROW_IDS: &str =
    "Missing or duplicate sheet row ID. Refresh the sheet and resolve ambiguous rows.";
const ABILITIES: &[&str] = &["str", "dex", "con", "int", "wis", "cha"];

pub(super) fn apply(fields: &mut Extra, input: Value, mode: Mode) -> Result<(), StorageError> {
    let changes = if mode == Mode::Legacy {
        let Value::Object(old_client) = input else {
            return Err(invalid(REFRESH));
        };
        // Old pages sent the entire sheet, including owner. Never accept that
        // assignment from a player. An omitted field is never a deletion.
        old_client
            .into_iter()
            .filter(|(key, _)| key != "owner")
            .map(|(key, value)| Change::Set {
                path: vec![key],
                value,
            })
            .collect()
    } else {
        let patch: Patch =
            serde_json::from_value(input).map_err(|_| invalid("Invalid sheet patch."))?;
        if patch.version != 1 {
            return Err(invalid("Unsupported sheet patch version."));
        }
        patch.changes
    };
    if changes.len() > 512 {
        return Err(invalid("Too many sheet edits."));
    }
    if changes.is_empty() {
        return Ok(());
    }
    let sheet = fields.entry("sheet").or_insert_with(|| json!({}));
    if sheet.is_null() && mode == Mode::Gm {
        *sheet = json!({});
    }
    let raw = sheet
        .as_object_mut()
        .ok_or_else(|| invalid("Expected a character sheet."))?;
    let mut paths = HashSet::new();
    let before = raw.clone();
    for change in changes {
        let (path, value) = match change {
            Change::Set { path, value } => (path, Some(value)),
            Change::Remove { path, remove: true } => (path, None),
            Change::Remove { remove: false, .. } => {
                return Err(invalid("Expected an explicit removal."));
            }
        };
        if path.is_empty() || path.len() > 4 || !paths.insert(path.clone()) {
            return Err(invalid("Missing, duplicate or invalid sheet path."));
        }
        let path: Vec<_> = path.iter().map(String::as_str).collect();
        edit(raw, &path, value, mode).map_err(|error| {
            if mode == Mode::Legacy {
                invalid(REFRESH)
            } else {
                error
            }
        })?;
    }
    if mode == Mode::Legacy
        && before
            .get("classes")
            .and_then(Value::as_array)
            .is_some_and(|rows| !rows.is_empty())
        && before.get("classes") == raw.get("classes")
        && ["class", "subclass", "level"]
            .iter()
            .any(|field| before.get(*field) != raw.get(*field))
    {
        // A single-class client cannot describe which level changed.
        return Err(invalid(REFRESH));
    }
    validate_counts(&before, raw, mode)
}

fn slot_level(key: &str) -> bool {
    matches!(key, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
}

fn object(path: &[&str]) -> bool {
    match path {
        [
            "hp" | "abilities" | "asiChosen" | "currency" | "proficiencies" | "personality"
            | "status" | "spellcasting",
        ]
        | ["status", "deathSaves"]
        | ["spellcasting", "slots" | "pact"] => true,
        ["spellcasting", "slots", level] => slot_level(level),
        _ => false,
    }
}

fn is_rows(path: &[&str]) -> bool {
    matches!(
        path,
        ["inventory" | "classes" | "attacks" | "resources" | "actions" | "features"]
            | ["spellcasting", "spells"]
    )
}

fn number(value: &Value, min: u64, max: u64) -> bool {
    value.as_u64().is_some_and(|n| (min..=max).contains(&n))
}

fn text(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.len() <= 65_536 && !s.contains('\0'))
}

fn ability(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.is_empty() || ABILITIES.contains(&s))
}

// Return None for an unknown path so removal cannot bypass the allowlist.
fn leaf(path: &[&str], value: &Value) -> Option<bool> {
    Some(match path {
        ["owner"] => text(value) && value.as_str().is_some_and(|s| s.len() <= 512),
        [
            "class" | "subclass" | "species" | "background" | "alignment" | "speed" | "asiFrom"
            | "senses" | "languages",
        ]
        | ["personality", "traits" | "ideals" | "bonds" | "flaws"] => text(value),
        ["level"] => number(value, 1, 20),
        ["abilities", key] if ABILITIES.contains(key) => number(value, 1, 30),
        ["asiChosen", key] if ABILITIES.contains(key) => number(value, 0, 30),
        ["abilitiesFinal"] | ["status", "inspiration"] | ["spellcasting", "slotsAuto"] => {
            value.is_boolean()
        }
        ["ac"] | ["hp", "max" | "current" | "temp"] => {
            value.is_null() || number(value, 0, 1_000_000)
        }
        ["currency", "cp" | "sp" | "ep" | "gp" | "pp"] => number(value, 0, 1_000_000_000),
        ["status", "deathSaves", "successes" | "failures"] => number(value, 0, 3),
        ["status", "exhaustion"] => number(value, 0, 6),
        ["status", "hitDiceUsed"] => number(value, 0, 20),
        ["spellcasting", "ability"] => ability(value),
        ["spellcasting", "slots", level, "max" | "used"] if slot_level(level) => {
            number(value, 0, 999)
        }
        ["spellcasting", "pact", "max" | "used"] => number(value, 0, 999),
        ["spellcasting", "pact", "level"] => number(value, 1, 5),
        ["saves" | "skills" | "expertise"]
        | ["status", "conditions"]
        | ["proficiencies", "armor" | "weapons" | "tools"] => value
            .as_array()
            .is_some_and(|a| a.len() <= 512 && a.iter().all(text)),
        _ => return None,
    })
}

fn edit(
    raw: &mut Extra,
    path: &[&str],
    value: Option<Value>,
    mode: Mode,
) -> Result<(), StorageError> {
    if path[0] == "owner" && mode != Mode::Gm {
        return Err(invalid("Only the GM can assign a character."));
    }
    let (&key, parents) = path
        .split_last()
        .ok_or_else(|| invalid("Missing sheet path."))?;
    let empty = Value::Null;
    if value.is_none()
        && leaf(path, &empty).is_none()
        && !is_rows(path)
        && path != ["spellcasting", "pact"]
        && !matches!(path, ["spellcasting","slots",level] if slot_level(level))
    {
        return Err(invalid("Cannot remove this sheet field."));
    }
    let mut target = &mut *raw;
    for (index, &part) in parents.iter().enumerate() {
        if !object(&path[..=index]) {
            return Err(invalid("Invalid sheet field."));
        }
        if value.is_none() && !target.contains_key(part) {
            return Ok(());
        }
        let child = target.entry(part).or_insert_with(|| json!({}));
        if child.is_null() && part == "pact" {
            if value.is_none() {
                return Ok(());
            }
            *child = json!({});
        }
        target = child.as_object_mut().ok_or_else(|| invalid(REFRESH))?;
    }
    let old = target.get(key);
    let Some(value) = value else {
        target.remove(key);
        return Ok(());
    };
    if old == Some(&value) && mode == Mode::Legacy {
        return Ok(());
    }
    let next = if is_rows(path) {
        rows(key, old, value, mode)?
    } else if object(path) {
        if path == ["spellcasting", "pact"] && value.is_null() {
            if mode == Mode::Legacy && old.is_some_and(Value::is_object) {
                return Err(invalid(REFRESH));
            }
            Value::Null
        } else {
            let Value::Object(incoming) = value else {
                return Err(invalid("Expected a sheet object."));
            };
            target.entry(key).or_insert_with(|| json!({}));
            for (field, value) in incoming {
                let mut nested = path.to_vec();
                nested.push(&field);
                edit(raw, &nested, Some(value), mode)?;
            }
            return Ok(());
        }
    } else if leaf(path, &value) == Some(true) {
        if mode == Mode::Legacy
            && let (Some(Value::Array(old)), Value::Array(new)) = (old, &value)
            && old.iter().any(|v| !new.contains(v))
        {
            return Err(invalid(REFRESH));
        }
        value
    } else {
        return Err(invalid(&format!(
            "Invalid character sheet field or value: {}",
            path.join(".")
        )));
    };
    target.insert(key.into(), next);
    Ok(())
}

fn valid_id(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn row_field(list: &str, key: &str, value: &Value) -> bool {
    match (list, key) {
        (_, "name")
        | ("classes", "subclass")
        | ("features", "source")
        | ("attacks", "bonus" | "damage")
        | ("inventory", "weight")
        | ("actions", "formula")
        | ("attacks" | "actions" | "spells" | "features" | "inventory", "notes") => text(value),
        ("classes", "level") => number(value, 1, 20),
        ("inventory", "qty") => number(value, 0, 1_000_000),
        ("resources", "max" | "used") => number(value, 0, 999),
        ("resources", "recovery") => matches!(value.as_str(), Some("manual" | "short" | "long")),
        ("spells", "level") => number(value, 0, 9),
        ("spells", "prepared") => value.is_boolean() || value.is_null(),
        ("attacks", "kind") => matches!(
            value.as_str(),
            Some("" | "melee" | "finesse" | "ranged" | "thrown" | "spell")
        ),
        ("attacks", "bonusMode") => matches!(value.as_str(), Some("extra" | "total")),
        ("actions" | "attacks", "itemId" | "spellId") => value
            .as_str()
            .is_some_and(|id| id.is_empty() || valid_id(id)),
        ("actions", "resolution") => matches!(value.as_str(), Some("direct" | "save" | "info")),
        ("actions", "effect") => matches!(value.as_str(), Some("" | "damage" | "healing")),
        ("actions", "saveAbility") => ability(value),
        ("actions", "dc") => value.is_null() || number(value, 1, 999),
        _ => false,
    }
}

fn rows(list: &str, old: Option<&Value>, value: Value, mode: Mode) -> Result<Value, StorageError> {
    let Value::Array(incoming) = value else {
        return Err(invalid("Expected a sheet list."));
    };
    if incoming.len() > 2048 {
        return Err(invalid("Too many sheet rows."));
    }
    let previous = match old {
        Some(Value::Array(rows)) => rows.as_slice(),
        None => &[],
        _ => return Err(invalid(REFRESH)),
    };
    let classes = list == "classes";
    let mut ids = HashMap::new();
    for (i, row) in previous.iter().enumerate() {
        if !row.is_object() {
            return Err(invalid(REFRESH));
        }
        if let Some(id) = row["id"].as_str().filter(|id| !id.trim().is_empty())
            && ids.insert(id, i).is_some()
        {
            return Err(invalid(ROW_IDS));
        }
    }
    // An inserted class must not inherit the raw values of a class that
    // was simply moved to another position.
    let class_names: HashSet<String> = if classes {
        incoming
            .iter()
            .filter_map(|row| row["name"].as_str().map(str::to_owned))
            .collect()
    } else {
        HashSet::new()
    };
    let mut consumed = HashSet::new();
    let mut assigned = HashSet::new();
    let mut result = Vec::with_capacity(incoming.len());
    for (i, row) in incoming.into_iter().enumerate() {
        let Value::Object(mut next) = row else {
            return Err(invalid("Expected a sheet row."));
        };
        let source = if classes {
            // Class levels predate row IDs. Prefer the class itself over its
            // index if e.g. removing a different class shifted this one.
            let name = next.get("name").and_then(Value::as_str);
            previous
                .iter()
                .enumerate()
                .find(|(j, row)| !consumed.contains(j) && row["name"].as_str() == name)
                .map(|(j, _)| j)
                .or_else(|| {
                    (i < previous.len()
                        && !consumed.contains(&i)
                        && !previous[i]["name"]
                            .as_str()
                            .is_some_and(|old| class_names.contains(old)))
                    .then_some(i)
                })
        } else {
            let marker = next.remove("_fromIndex");
            let id = next
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| invalid(ROW_IDS))?;
            if !assigned.insert(id.to_owned()) {
                return Err(invalid(ROW_IDS));
            }
            if let Some(&index) = ids.get(id) {
                // Queued changes can still carry their pre-save source index.
                Some(index)
            } else {
                if !valid_id(id) {
                    return Err(invalid(ROW_IDS));
                }
                if let Some(index) = marker {
                    let index = index
                        .as_u64()
                        .and_then(|n| usize::try_from(n).ok())
                        .ok_or_else(|| invalid(ROW_IDS))?;
                    let original = previous.get(index).ok_or_else(|| invalid(ROW_IDS))?;
                    if original["id"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        return Err(invalid(ROW_IDS));
                    }
                    Some(index)
                } else {
                    None
                }
            }
        };
        let mut row = if let Some(index) = source {
            if !consumed.insert(index) {
                return Err(invalid(ROW_IDS));
            }
            previous[index].as_object().unwrap().clone()
        } else {
            Extra::new()
        };
        for (field, value) in next {
            // Older readers materialise unknown preparation as true, even
            // for an HP-only save. Only a versioned edit can confirm that.
            if mode == Mode::Legacy
                && list == "spells"
                && source.is_some()
                && field == "prepared"
                && value == true
                && row.get("prepared").is_none_or(Value::is_null)
            {
                continue;
            }
            if row.get(&field) != Some(&value)
                && !(field == "id" && !classes)
                && !row_field(list, &field, &value)
            {
                return Err(invalid(&format!(
                    "Invalid {list} row field or value: {field}"
                )));
            }
            row.insert(field, value);
        }
        let row = Value::Object(row);
        // Hand-edited files can contain a malformed pool. Validate every
        // new pool and every count change, leaving unrelated rows intact.
        if list == "resources"
            && source.is_none_or(|index| {
                ["max", "used"]
                    .iter()
                    .any(|k| previous[index].get(k) != row.get(k))
            })
        {
            validate_pool(&row)?;
        }
        result.push(row);
    }
    if mode == Mode::Legacy && consumed.len() != previous.len() {
        return Err(invalid(REFRESH));
    }
    if classes
        && result.iter().fold(0u64, |total, row| {
            total.saturating_add(row["level"].as_u64().unwrap_or(1))
        }) > 20
    {
        return Err(invalid("Total character level must be at most 20."));
    }
    Ok(Value::Array(result))
}

fn validate_pool(pool: &Value) -> Result<(), StorageError> {
    let max = pool["max"]
        .as_u64()
        .ok_or_else(|| invalid("Missing slot or resource capacity."))?;
    let used = pool.get("used").map_or(Some(0), Value::as_u64);
    if max > 999 || used.is_none_or(|used| used > max) {
        return Err(invalid(
            "Spent uses must be between zero and the pool's capacity.",
        ));
    }
    Ok(())
}

// Check the combined result so changing both max and used is independent
// of operation order. Do not reject unrelated edits to a legacy character.
fn validate_counts(before: &Extra, raw: &Extra, mode: Mode) -> Result<(), StorageError> {
    let old = before.get("spellcasting").unwrap_or(&Value::Null);
    let new = raw.get("spellcasting").unwrap_or(&Value::Null);
    let check = |prior: &Value, next: &Value| {
        if prior != next && !next.is_null() {
            validate_pool(next)?;
            if mode == Mode::Legacy
                && prior["max"].as_u64().unwrap_or(0) > next["max"].as_u64().unwrap_or(0)
            {
                return Err(invalid(REFRESH));
            }
        }
        Ok(())
    };
    check(&old["pact"], &new["pact"])?;
    for level in 1..=9 {
        let level = level.to_string();
        check(&old["slots"][&level], &new["slots"][&level])?;
    }
    let status = raw.get("status").unwrap_or(&Value::Null);
    if let Some(used) = status["hitDiceUsed"].as_u64()
        && before
            .get("status")
            .is_none_or(|old| old["hitDiceUsed"] != used)
    {
        let level = raw
            .get("classes")
            .and_then(Value::as_array)
            .filter(|c| !c.is_empty())
            .map(|classes| {
                classes.iter().fold(0u64, |total, row| {
                    total.saturating_add(row["level"].as_u64().unwrap_or(1))
                })
            })
            .or_else(|| raw.get("level").and_then(Value::as_u64))
            .unwrap_or(1);
        if used > level {
            return Err(invalid("Too many hit dice used."));
        }
    }
    Ok(())
}
