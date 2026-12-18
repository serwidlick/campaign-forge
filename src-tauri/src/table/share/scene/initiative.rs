//! Turn labels are opt-in. Only an explicit checkbox can authorise the
//! encounter name. Never look up a name from a linked page.
use super::*;

// Only filtered, public positions are meaningful here. An alias can itself
// start with “Now · ”, so never recover the active turn from display text.
#[derive(Serialize)]
pub(super) struct Roster<'a> {
    pub names: Vec<&'a str>,
    pub current: Option<usize>,
    // Positions in the filtered list. Do not send combatant status to the TV.
    #[serde(skip)]
    standing: Vec<usize>,
    #[serde(skip)]
    rows: Vec<usize>,
}

impl Roster<'_> {
    // Resolve the saved position first so every proof still covers the
    // real source. Temporary turns may select only already eligible rows.
    pub(super) fn show_turn(&mut self, turn: Option<usize>) {
        if let Some(index) = turn {
            self.current = self.rows.iter().position(|&row| row == index);
        }
    }

    // Run only after public filtering and recording the real cue position.
    // With no public active turn there is no safe current/next pair.
    pub(super) fn compact(&mut self) {
        if let Some(current) = self.current {
            let next = self
                .standing
                .iter()
                .copied()
                .find(|&i| i > current)
                .or_else(|| self.standing.first().copied())
                .filter(|&i| i != current);
            self.names = std::iter::once(current)
                .chain(next)
                .map(|i| self.names[i])
                .collect();
            self.current = Some(0);
        } else {
            self.names.clear();
        }
    }
}

/// Ignore malformed preferences rather than disclosing a name by mistake.
pub(super) fn display_name(row: &Value) -> Option<&str> {
    if row.get("showOnScreen") != Some(&Value::Bool(true)) {
        return None;
    }
    let alias = match row.get("screenName") {
        Some(Value::String(name)) => name.trim(),
        None => "",
        _ => return None,
    };
    Some(if alias.is_empty() {
        row.get("name").and_then(Value::as_str).unwrap_or("").trim()
    } else {
        alias
    })
}

// A new presentation needs at least one valid label. An already approved
// layer can temporarily lose all its rows while the GM edits the encounter.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum TurnOrder {
    RequireNames,
    OnScreen,
}

impl Sources {
    pub(super) fn initiative(
        &self,
        id: &str,
        hash: &mut Sha256,
        policy: TurnOrder,
    ) -> Result<Roster<'_>, String> {
        let element = self.scene_page(id)?;
        if element.meta.kind != "encounter" {
            return Err("Choose an encounter.".into());
        }
        bind(hash, &(id, scene_revision(element)?))?;
        let data = &element.meta.extra;
        let current = if data.get("status").and_then(Value::as_str) == Some("running") {
            data.get("turn").and_then(Value::as_u64)
        } else {
            None
        };
        let mut roster = Roster {
            names: Vec::new(),
            current: None,
            standing: Vec::new(),
            rows: Vec::new(),
        };
        let mut restricted = false;
        if let Some(turns) = data.get("combatants").and_then(Value::as_array) {
            for (index, row) in turns.iter().enumerate() {
                let Some(name) = display_name(row) else {
                    continue;
                };
                if !super::super::public_combatant(row) {
                    restricted = true;
                    continue;
                }
                if let Some(link) = row.get("element").filter(|v| !v.is_null()) {
                    if self.combatant_link(link.as_str().unwrap_or(""))?.is_none() {
                        restricted = true;
                        continue;
                    }
                    // Only eligibility depends on this link. The display name
                    // comes from the encounter, never the linked page.
                    bind(hash, link)?;
                }
                if roster.names.len() >= 24 {
                    if policy == TurnOrder::OnScreen {
                        break;
                    }
                    return Err(
                        "Select up to 24 combatants with Show on screen in Encounters.".into(),
                    );
                }
                if !text::valid_caption(name) || name.chars().count() > 64 {
                    if policy == TurnOrder::OnScreen {
                        continue;
                    }
                    return Err(format!(
                        "In Encounters, give row {} a plain display name of 1 to 64 characters.",
                        index + 1
                    ));
                }
                if current == Some(index as u64) {
                    roster.current = Some(roster.names.len());
                }
                if row.get("down").is_none_or(|v| v == false) {
                    roster.standing.push(roster.names.len());
                }
                roster.rows.push(index);
                roster.names.push(name);
            }
        }
        bind(hash, &roster)?;
        if roster.names.is_empty() && policy == TurnOrder::RequireNames {
            return Err(if restricted {
                "No selected combatant can appear on screen. Check the linked pages and hidden or restricted rows in Encounters."
            } else {
                "Open Encounters → Turn order and tick Show on screen for at least one combatant."
            }.into());
        }
        Ok(roster)
    }
}
