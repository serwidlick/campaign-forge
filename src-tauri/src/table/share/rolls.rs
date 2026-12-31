//! What each device is told about roll requests.
//!
//! A player gets the requests made to them, their own results, and results
//! the GM asked to have shown to everyone. A GM gets everything. What a
//! player's copy leaves out: who else was asked, the encounter, the number
//! the GM wants to see, and, when the GM rolls out of sight, the result
//! itself. A shared result names the character only to someone who can see
//! that page, by the name it has now, and otherwise the person, whom the
//! roster shows anyway.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::storage::Extra;

/// Who sees the results, besides the GM.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sees {
    /// Whoever rolled.
    Player,
    Everyone,
    /// Nobody: the host rolls and the player hears only that it was sent.
    Hidden,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Normal,
    Advantage,
    Disadvantage,
}

/// What came up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollResult {
    pub total: i32,
    /// Typed in from real dice, rather than rolled by the host.
    pub typed: bool,
    /// The dice as they fell, both of them for advantage.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rolls: Vec<u32>,
    /// The die that counted, with advantage or disadvantage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<u32>,
    #[serde(default)]
    pub modifier: i32,
    #[serde(default)]
    pub mode: Mode,
}

/// A request as the host keeps it and as a GM's device receives it. Never
/// sent to a player: they get [`MyRoll`] and [`SharedRoll`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: String,
    /// The encounter this is the initiative for.
    pub encounter: Option<String>,
    pub label: String,
    /// The dice without a modifier: `d20`.
    pub dice: String,
    pub sees: Sees,
    /// The number the GM hopes to see reached. Theirs alone.
    pub needed: Option<i32>,
    pub targets: Vec<Target>,
}

/// One character, or one person without one, who was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    /// The combatant's row in the encounter, and the initiative it had.
    pub row: Option<String>,
    pub had: Option<i32>,
    /// Their roster key and name.
    pub person: String,
    pub person_name: String,
    pub character: Option<String>,
    /// The file of the character's page when they were asked.
    #[serde(skip)]
    pub path: Option<String>,
    /// The character's name, or the person's.
    pub name: String,
    /// What the card starts with.
    pub modifier: i32,
    /// The part of it that the GM wrote with the dice.
    #[serde(skip)]
    pub written: i32,
    /// Their app can answer.
    pub ready: bool,
    /// The character changed hands or the device became someone else.
    pub gone: bool,
    /// The GM has put the result to use, so it stands.
    pub used: bool,
    pub result: Option<RollResult>,
    /// Names the result to others at the table, and orders it.
    #[serde(skip)]
    pub shown: Option<(u64, String)>,
    /// How many answers were taken.
    #[serde(skip)]
    pub answers: u32,
    /// Submissions taken or refused already: each counts once.
    #[serde(skip)]
    pub seen: Vec<String>,
}

/// A request, as whoever was asked receives it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyRoll {
    pub request: String,
    pub target: String,
    pub initiative: bool,
    pub label: String,
    /// Their own character's name.
    pub name: Option<String>,
    pub dice: String,
    pub modifier: i32,
    pub sees: Sees,
    pub answered: bool,
    /// How many answers were taken. A total sent back names the count it was
    /// typed after, so one held up on another device can't undo a newer one.
    #[serde(default)]
    pub answers: u32,
    /// The result stands and can't be typed again.
    pub fixed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<RollResult>,
}

/// Somebody's result the GM asked to have shown to everyone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedRoll {
    pub id: String,
    pub label: String,
    pub name: String,
    pub total: i32,
    pub typed: bool,
}

/// A device's whole view of the requests. Sent even when empty on the first
/// frame: it says that this host takes answers.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RollsFrame {
    #[serde(default)]
    pub mine: Vec<MyRoll>,
    #[serde(default)]
    pub shared: Vec<SharedRoll>,
    /// Everything, on a GM's device only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gm: Option<Vec<Request>>,
}

pub fn for_gm(requests: &[Request]) -> RollsFrame {
    RollsFrame {
        gm: Some(requests.to_vec()),
        ..RollsFrame::default()
    }
}

/// The view of the person with roster key `person`. `name_of` gives the name
/// of a page they can open as they see it now. The name from when it was asked
/// for may be one they were never meant to hear.
///
/// `answers` is false on a GM's browser at the player page. What that person
/// is asked goes to their phone app, and nothing sent from here would count,
/// so their own results are like anybody else's.
pub fn for_player<'a>(
    requests: &[Request],
    person: &str,
    answers: bool,
    name_of: impl Fn(&str) -> Option<&'a str>,
) -> RollsFrame {
    let mut mine = Vec::new();
    let mut shared = Vec::new();
    for request in requests {
        for target in &request.targets {
            if answers && target.person == person {
                if !target.gone {
                    mine.push(my_roll(request, target));
                }
            } else if request.sees == Sees::Everyone
                && let Some(result) = &target.result
                && let Some((at, id)) = &target.shown
            {
                let name = target.character.as_deref().and_then(&name_of);
                shared.push((
                    *at,
                    SharedRoll {
                        id: id.clone(),
                        label: request.label.clone(),
                        name: name.unwrap_or(&target.person_name).to_owned(),
                        total: result.total,
                        typed: result.typed,
                    },
                ));
            }
        }
    }
    shared.sort_by_key(|(at, _)| *at);
    RollsFrame {
        mine,
        shared: shared.into_iter().map(|(_, roll)| roll).collect(),
        gm: None,
    }
}

fn my_roll(request: &Request, target: &Target) -> MyRoll {
    let result = target.result.as_ref();
    MyRoll {
        request: request.id.clone(),
        target: target.id.clone(),
        initiative: request.encounter.is_some(),
        label: request.label.clone(),
        name: target.character.is_some().then(|| target.name.clone()),
        dice: request.dice.clone(),
        modifier: target.modifier,
        sees: request.sees,
        answered: result.is_some(),
        answers: target.answers,
        fixed: target.used || result.is_some_and(|r| !r.typed),
        result: result.filter(|_| request.sees != Sees::Hidden).cloned(),
    }
}

// ---- The modifier a card starts with ---------------------------------------

/// Skills and the ability each uses. The app's own list is in
/// `dnd5e-model.ts`; both are tested against `tests/roll-modifiers.json`.
const SKILLS: [(&str, &str); 18] = [
    ("acrobatics", "dex"),
    ("animal-handling", "wis"),
    ("arcana", "int"),
    ("athletics", "str"),
    ("deception", "cha"),
    ("history", "int"),
    ("insight", "wis"),
    ("intimidation", "cha"),
    ("investigation", "int"),
    ("medicine", "wis"),
    ("nature", "int"),
    ("perception", "wis"),
    ("performance", "cha"),
    ("persuasion", "cha"),
    ("religion", "int"),
    ("sleight-of-hand", "dex"),
    ("stealth", "dex"),
    ("survival", "wis"),
];

const ABILITIES: [(&str, &str); 6] = [
    ("strength", "str"),
    ("dexterity", "dex"),
    ("constitution", "con"),
    ("intelligence", "int"),
    ("wisdom", "wis"),
    ("charisma", "cha"),
];

/// What a character's 5e sheet adds to a roll with this label: initiative, a
/// skill, an ability check or a saving throw. 0 for any other label, and
/// for a page without such a sheet.
pub fn sheet_modifier(extra: &Extra, label: &str) -> i32 {
    let Some(sheet) = extra.get("sheet").and_then(Value::as_object) else {
        return 0;
    };
    let label = label.trim().to_lowercase();
    let (name, save) = match label
        .strip_suffix(" saving throw")
        .or_else(|| label.strip_suffix(" save"))
    {
        Some(name) => (name, true),
        None => (label.strip_suffix(" check").unwrap_or(&label), false),
    };
    let ability = ABILITIES
        .iter()
        .find(|(long, short)| name == *long || name == *short)
        .map(|(_, short)| *short);
    if name == "initiative" {
        return ability_modifier(sheet, "dex");
    }
    if let Some(ability) = ability {
        let trained = save && lists(sheet, "saves", ability);
        return ability_modifier(sheet, ability) + i32::from(trained) * proficiency(sheet);
    }
    let id = name.split_whitespace().collect::<Vec<_>>().join("-");
    let Some((skill, ability)) = SKILLS.iter().find(|(skill, _)| *skill == id && !save) else {
        return 0;
    };
    let times = if lists(sheet, "expertise", skill) {
        2
    } else {
        i32::from(lists(sheet, "skills", skill))
    };
    ability_modifier(sheet, ability) + times * proficiency(sheet)
}

fn lists(sheet: &Map<String, Value>, key: &str, id: &str) -> bool {
    sheet
        .get(key)
        .and_then(Value::as_array)
        .is_some_and(|ids| ids.iter().any(|v| v.as_str() == Some(id)))
}

fn whole(value: Option<&Value>) -> Option<i32> {
    let number = value?.as_f64()?;
    Some(number.round().clamp(-1000.0, 1000.0) as i32)
}

fn ability_modifier(sheet: &Map<String, Value>, ability: &str) -> i32 {
    let score = sheet
        .get("abilities")
        .and_then(|a| whole(a.get(ability)))
        .unwrap_or(10)
        .clamp(1, 30);
    (score - 10).div_euclid(2)
}

fn proficiency(sheet: &Map<String, Value>) -> i32 {
    let level = |v: Option<&Value>| whole(v).unwrap_or(1).clamp(1, 20);
    let rows: Vec<_> = sheet
        .get("classes")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter(|r| r.is_object()).collect())
        .unwrap_or_default();
    let total = if rows.is_empty() {
        level(sheet.get("level"))
    } else {
        rows.iter()
            .map(|r| level(r.get("level")))
            .sum::<i32>()
            .clamp(1, 20)
    };
    2 + (total - 1) / 4
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn target(n: u64, person: &str, character: &str, total: Option<i32>) -> Target {
        Target {
            id: format!("target-{character}"),
            row: Some(format!("row-{character}")),
            had: Some(4),
            person: person.into(),
            person_name: format!("Person {person}"),
            character: Some(character.into()),
            path: None,
            name: character.into(),
            modifier: 3,
            written: 0,
            ready: true,
            gone: false,
            used: false,
            result: total.map(|total| RollResult {
                total,
                typed: false,
                rolls: vec![total as u32],
                kept: None,
                modifier: 0,
                mode: Mode::Normal,
            }),
            shown: total.map(|_| (n, format!("result-{n}"))),
            answers: 0,
            seen: Vec::new(),
        }
    }

    fn request(sees: Sees, targets: Vec<Target>) -> Request {
        Request {
            id: "r1".into(),
            encounter: Some("ambush".into()),
            label: "Perception".into(),
            dice: "d20".into(),
            sees,
            needed: Some(4321),
            targets,
        }
    }

    fn wire(frame: &RollsFrame) -> String {
        serde_json::to_string(frame).unwrap()
    }

    #[test]
    fn a_player_gets_their_own_part_and_no_sign_of_the_rest() {
        let requests = [request(
            Sees::Player,
            vec![
                target(1, "ana", "Ayla", Some(1717)),
                target(2, "bo", "Borin", Some(1212)),
            ],
        )];
        let frame = for_player(&requests, "ana", true, |_| Some(""));
        assert_eq!(frame.mine.len(), 1);
        assert_eq!(frame.mine[0].result.as_ref().unwrap().total, 1717);
        assert!(frame.shared.is_empty() && frame.gm.is_none());
        let text = wire(&frame);
        for private in ["Borin", "bo", "1212", "4321", "ambush", "row-", "needed"] {
            assert!(!text.contains(private), "{private} in {text}");
        }
        assert_eq!(
            for_player(&requests, "cy", true, |_| Some("")),
            RollsFrame::default(),
            "someone who wasn't asked hears nothing"
        );
        assert!(wire(&for_gm(&requests)).contains("4321"));
    }

    #[test]
    fn a_hidden_result_reaches_nobody_but_the_gm() {
        let requests = [request(
            Sees::Hidden,
            vec![target(1, "ana", "Ayla", Some(1717))],
        )];
        let own = for_player(&requests, "ana", true, |_| Some(""));
        assert!(own.mine[0].answered && own.mine[0].fixed);
        assert!(!wire(&own).contains("1717"));
        assert_eq!(
            for_player(&requests, "bo", true, |_| Some("")),
            RollsFrame::default()
        );
    }

    #[test]
    fn a_shared_result_names_only_characters_the_viewer_can_see() {
        let requests = [request(
            Sees::Everyone,
            vec![
                target(2, "ana", "Ayla", Some(9)),
                target(1, "cy", "Cora", Some(14)),
                target(3, "bo", "Borin", None),
            ],
        )];
        let frame = for_player(&requests, "dee", true, |id| {
            (id == "Ayla").then_some("Ayla the Bold")
        });
        let told: Vec<_> = frame
            .shared
            .iter()
            .map(|r| (r.name.as_str(), r.total))
            .collect();
        assert_eq!(told, [("Person cy", 14), ("Ayla the Bold", 9)]);
        let text = wire(&frame);
        for private in ["Cora", "Borin", "target-", "row-", "4321", "ambush"] {
            assert!(!text.contains(private), "{private} in {text}");
        }
        // Their own result comes once, with their request.
        let own = for_player(&requests, "ana", true, |_| Some(""));
        assert_eq!((own.mine.len(), own.shared.len()), (1, 1));
    }

    #[test]
    fn a_character_that_changed_hands_leaves_the_old_player() {
        let mut gone = target(1, "ana", "Ayla", None);
        gone.gone = true;
        let requests = [request(Sees::Player, vec![gone])];
        assert_eq!(
            for_player(&requests, "ana", true, |_| Some("")),
            RollsFrame::default()
        );
    }

    #[test]
    fn the_sheet_decides_where_a_card_starts() {
        #[derive(Deserialize)]
        struct Cases {
            sheet: Value,
            rolls: Vec<(String, i32)>,
        }
        let cases: Cases =
            serde_json::from_str(include_str!("../../../../tests/roll-modifiers.json")).unwrap();
        let mut extra = Extra::new();
        assert_eq!(sheet_modifier(&extra, "Perception"), 0);
        extra.insert("sheet".into(), cases.sheet);
        for (label, expected) in cases.rolls {
            assert_eq!(sheet_modifier(&extra, &label), expected, "{label}");
        }
        extra.insert("sheet".into(), json!({"abilities": "none"}));
        assert_eq!(sheet_modifier(&extra, "Initiative"), 0);
    }
}
