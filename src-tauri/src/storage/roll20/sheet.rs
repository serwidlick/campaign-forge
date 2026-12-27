//! A creature's stat block, read from the attributes of Roll20's "D&D 5e by
//! Roll20" sheet (`ogl5e`) and written in the shape the app's 5e creature
//! template stores as `statblock`.

use std::collections::HashMap;

use serde_json::{Map, Value, json};

/// One sheet attribute. Roll20 stores numbers as strings or as numbers.
#[derive(serde::Deserialize)]
pub(super) struct Attribute {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub current: Value,
    #[serde(default)]
    pub max: Value,
}

const SIZES: [&str; 6] = ["Tiny", "Small", "Medium", "Large", "Huge", "Gargantuan"];

const ABILITIES: [(&str, &str, &str); 6] = [
    ("str", "strength", "Str"),
    ("dex", "dexterity", "Dex"),
    ("con", "constitution", "Con"),
    ("int", "intelligence", "Int"),
    ("wis", "wisdom", "Wis"),
    ("cha", "charisma", "Cha"),
];

const SKILLS: [(&str, &str); 18] = [
    ("acrobatics", "Acrobatics"),
    ("animal_handling", "Animal Handling"),
    ("arcana", "Arcana"),
    ("athletics", "Athletics"),
    ("deception", "Deception"),
    ("history", "History"),
    ("insight", "Insight"),
    ("intimidation", "Intimidation"),
    ("investigation", "Investigation"),
    ("medicine", "Medicine"),
    ("nature", "Nature"),
    ("perception", "Perception"),
    ("performance", "Performance"),
    ("persuasion", "Persuasion"),
    ("religion", "Religion"),
    ("sleight_of_hand", "Sleight of Hand"),
    ("stealth", "Stealth"),
    ("survival", "Survival"),
];

/// Length of a Roll20 object id, which is how a repeating row is told from
/// the field name that follows it (both may contain underscores).
const ROW_ID_LEN: usize = 20;

fn text(value: &Value) -> String {
    match value {
        Value::String(s) => plain_rolls(
            &s.replace(['\u{2060}', '\u{200b}', '\u{feff}'], "")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
        ),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// Roll20 writes a rollable amount as `[[2d4]] (2d4)`. Outside Roll20 the
/// brackets are noise: keep the dice once.
fn plain_rolls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("[[") {
        let Some(len) = rest[open + 2..].find("]]") else {
            break;
        };
        let roll = &rest[open + 2..open + 2 + len];
        out.push_str(&rest[..open]);
        rest = &rest[open + 2 + len + 2..];
        let echo = format!(" ({roll})");
        rest = rest.strip_prefix(echo.as_str()).unwrap_or(rest);
        out.push_str(roll);
    }
    out.push_str(rest);
    out
}

fn int(value: &str) -> Option<i64> {
    let value = value.trim();
    value
        .parse::<i64>()
        .ok()
        .or_else(|| value.parse::<f64>().ok().map(|n| n.round() as i64))
}

/// Whether the sheet is filled in as an NPC (a stat block, not a player's
/// character sheet).
pub(super) fn is_npc(attributes: &[Attribute]) -> bool {
    attributes
        .iter()
        .any(|a| a.name == "npc" && text(&a.current) == "1")
}

/// The `statblock` for a creature, or `None` when the sheet holds no NPC
/// stats (a bare journal entry, or another game system's sheet).
pub(super) fn statblock(
    attributes: &[Attribute],
    new_id: &mut dyn FnMut() -> String,
) -> Option<Value> {
    let plain: HashMap<&str, &Attribute> = attributes
        .iter()
        .filter(|a| !a.name.starts_with("repeating_"))
        .map(|a| (a.name.as_str(), a))
        .collect();
    let get = |key: &str| plain.get(key).map(|a| text(&a.current)).unwrap_or_default();
    if get("npc_type").is_empty() && get("npc_ac").is_empty() && get("npc_challenge").is_empty() {
        return None;
    }

    let (size, kind, alignment) = split_type(&get("npc_type"));
    let hp = plain
        .get("hp")
        .and_then(|a| int(&text(&a.max)).or_else(|| int(&text(&a.current))));
    let mut abilities = Map::new();
    for (key, attribute, _) in ABILITIES {
        abilities.insert(key.into(), json!(int(&get(attribute)).unwrap_or(10)));
    }
    let saves = ABILITIES
        .iter()
        .filter_map(|(key, _, label)| {
            bonus(&get, &format!("npc_{key}_save")).map(|b| format!("{label} {b}"))
        })
        .collect::<Vec<_>>()
        .join(", ");
    let skills = SKILLS
        .iter()
        .filter_map(|(key, label)| {
            bonus(&get, &format!("npc_{key}")).map(|b| format!("{label} {b}"))
        })
        .collect::<Vec<_>>()
        .join(", ");

    let rows = repeating(attributes);
    let traits = section(&rows, "npctrait", new_id);
    let actions = section(&rows, "npcaction", new_id);
    let bonus_actions = section(&rows, "npcbonusaction", new_id);
    let reactions = section(&rows, "npcreaction", new_id);
    let mut legendary = section(&rows, "npcaction-l", new_id);
    let intro = get("npc_legendary_actions_desc");
    if !intro.is_empty() && !legendary.is_empty() {
        legendary.insert(
            0,
            json!({ "id": new_id(), "name": "Legendary Actions", "text": intro }),
        );
    }
    legendary.extend(section(&rows, "npcaction-m", new_id));

    Some(json!({
        "size": size,
        "type": kind,
        "alignment": alignment,
        "ac": int(&get("npc_ac")),
        "acNote": get("npc_actype"),
        "hp": hp,
        "hpFormula": get("npc_hpformula"),
        "speed": get("npc_speed"),
        "abilities": abilities,
        "saves": saves,
        "skills": skills,
        "vulnerabilities": get("npc_vulnerabilities"),
        "resistances": get("npc_resistances"),
        "immunities": get("npc_immunities"),
        "conditionImmunities": get("npc_condition_immunities"),
        "senses": get("npc_senses"),
        "languages": get("npc_languages"),
        "cr": get("npc_challenge"),
        "traits": traits,
        "actions": actions,
        "bonusActions": bonus_actions,
        "reactions": reactions,
        "legendary": legendary,
    }))
}

/// "Medium undead (shapechanger), lawful evil" → size, type, alignment.
fn split_type(line: &str) -> (String, String, String) {
    let (head, alignment) = match line.rsplit_once(", ") {
        Some((head, alignment)) => (head, alignment.trim()),
        None => (line, ""),
    };
    let (size, kind) = match head.split_once(' ') {
        Some((first, rest)) if SIZES.iter().any(|s| s.eq_ignore_ascii_case(first)) => {
            (first, rest.trim())
        }
        _ if SIZES.iter().any(|s| s.eq_ignore_ascii_case(head)) => (head, ""),
        _ => ("", head.trim()),
    };
    let size = SIZES
        .iter()
        .find(|s| s.eq_ignore_ascii_case(size))
        .map_or("Medium", |s| *s);
    (size.to_owned(), kind.to_owned(), alignment.to_owned())
}

/// A signed bonus such as "+9", from `<key>_base` or the bare number.
fn bonus(get: &dyn Fn(&str) -> String, key: &str) -> Option<String> {
    let base = get(&format!("{key}_base"));
    let value = if base.is_empty() { get(key) } else { base };
    let number = int(value.trim_start_matches('+'))?;
    Some(format!("{number:+}"))
}

struct Row<'a> {
    section: &'a str,
    id: &'a str,
    fields: HashMap<&'a str, String>,
}

/// Groups `repeating_<section>_<row id>_<field>` attributes into rows, in
/// the order each row first appears.
fn repeating(attributes: &[Attribute]) -> Vec<Row<'_>> {
    let mut rows: Vec<Row<'_>> = Vec::new();
    let mut at: HashMap<(&str, &str), usize> = HashMap::new();
    for attribute in attributes {
        let Some(rest) = attribute.name.strip_prefix("repeating_") else {
            continue;
        };
        let Some((section, rest)) = rest.split_once('_') else {
            continue;
        };
        if rest.len() <= ROW_ID_LEN + 1
            || !rest.is_char_boundary(ROW_ID_LEN)
            || rest.as_bytes()[ROW_ID_LEN] != b'_'
        {
            continue;
        }
        let (id, field) = (&rest[..ROW_ID_LEN], &rest[ROW_ID_LEN + 1..]);
        let index = *at.entry((section, id)).or_insert_with(|| {
            rows.push(Row {
                section,
                id,
                fields: HashMap::new(),
            });
            rows.len() - 1
        });
        rows[index].fields.insert(field, text(&attribute.current));
    }
    rows.retain(|row| !row.id.is_empty());
    rows
}

fn section(rows: &[Row<'_>], name: &str, new_id: &mut dyn FnMut() -> String) -> Vec<Value> {
    rows.iter()
        .filter(|row| row.section == name)
        .filter_map(|row| entry(row, new_id))
        .collect()
}

fn entry(row: &Row<'_>, new_id: &mut dyn FnMut() -> String) -> Option<Value> {
    let field = |key: &str| row.fields.get(key).cloned().unwrap_or_default();
    let name = field("name");
    let mut parts = Vec::new();
    if field("attack_flag") == "on" {
        let kind = field("attack_type");
        let reach = field("attack_tohitrange");
        if !reach.is_empty() {
            let label = if kind.is_empty() {
                "Attack".to_owned()
            } else {
                format!("{kind} Attack")
            };
            parts.push(format!("{label}: {reach}."));
        }
        let hit = field("attack_onhit");
        if !hit.is_empty() {
            parts.push(format!("Hit: {hit}."));
        }
    }
    let description = field("description");
    if !description.is_empty() {
        parts.push(description);
    }
    let text = parts.join(" ");
    if name.is_empty() && text.is_empty() {
        return None;
    }
    Some(json!({ "id": new_id(), "name": name, "text": text }))
}

#[cfg(test)]
mod tests {
    use super::{Attribute, is_npc, statblock};
    use serde_json::{Value, json};

    fn attributes(pairs: &[(&str, &str)]) -> Vec<Attribute> {
        pairs
            .iter()
            .map(|(name, current)| Attribute {
                name: (*name).to_owned(),
                current: json!(current),
                max: Value::String(String::new()),
            })
            .collect()
    }

    #[test]
    fn reads_an_npc_sheet() {
        let row = "-NQS55opvaDsu03UAu_S";
        let trait_name = format!("repeating_npctrait_{row}_name");
        let trait_text = format!("repeating_npctrait_{row}_description");
        let action = "-NQS55opvaDsu03UAuKT";
        let fields = [
            ("name", "Bite"),
            ("attack_flag", "on"),
            ("attack_type", "Melee"),
            ("attack_tohitrange", "+9, Reach 5 ft., one target"),
            ("attack_onhit", "7 (1d6+4) piercing damage"),
            ("description", "The target is grappled."),
        ]
        .map(|(field, value)| (format!("repeating_npcaction_{action}_{field}"), value));
        let mut pairs = vec![
            ("npc", "1"),
            ("npc_type", "Medium undead (shapechanger), lawful evil"),
            ("npc_ac", "16"),
            ("npc_actype", "natural armor"),
            ("hp", "144"),
            ("npc_hpformula", "17d8+68"),
            ("npc_speed", "30 ft."),
            ("strength", "18"),
            ("npc_dex_save_base", "+9"),
            ("npc_dex_save", "9"),
            ("npc_stealth_base", "+14"),
            (
                "npc_resistances",
                "necrotic; bludgeoning, piercing, and \nslashing",
            ),
            ("npc_challenge", "15"),
            (trait_name.as_str(), "Shapechanger"),
            (trait_text.as_str(), "Strahd can change form."),
        ];
        pairs.extend(fields.iter().map(|(k, v)| (k.as_str(), *v)));
        let sheet = attributes(&pairs);
        assert!(is_npc(&sheet));

        let mut n = 0;
        let block = statblock(&sheet, &mut || {
            n += 1;
            format!("id{n}")
        })
        .unwrap();
        assert_eq!(block["size"], "Medium");
        assert_eq!(block["type"], "undead (shapechanger)");
        assert_eq!(block["alignment"], "lawful evil");
        assert_eq!(block["ac"], 16);
        assert_eq!(block["hp"], 144);
        assert_eq!(block["abilities"]["str"], 18);
        assert_eq!(block["abilities"]["cha"], 10);
        assert_eq!(block["saves"], "Dex +9");
        assert_eq!(block["skills"], "Stealth +14");
        assert_eq!(
            block["resistances"],
            "necrotic; bludgeoning, piercing, and slashing"
        );
        assert_eq!(block["cr"], "15");
        assert_eq!(block["traits"][0]["name"], "Shapechanger");
        assert_eq!(
            block["actions"][0]["text"],
            "Melee Attack: +9, Reach 5 ft., one target. Hit: 7 (1d6+4) piercing damage. The target is grappled."
        );
        assert_eq!(block["legendary"], json!([]));
    }

    #[test]
    fn inline_rolls_read_as_plain_dice() {
        let sheet = attributes(&[
            ("npc_type", "Tiny beast, unaligned"),
            (
                "npc_senses",
                "calls [[2d4]] (2d4) bats, then [[d20]] and [[open",
            ),
        ]);
        let block = statblock(&sheet, &mut String::new).unwrap();
        assert_eq!(block["senses"], "calls 2d4 bats, then d20 and [[open");
    }

    #[test]
    fn a_sheet_without_npc_stats_has_no_statblock() {
        let sheet = attributes(&[("strength", "12"), ("class", "Fighter")]);
        assert!(!is_npc(&sheet));
        assert!(statblock(&sheet, &mut String::new).is_none());
    }
}
