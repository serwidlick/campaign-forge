//! A running Show can temporarily advance an encounter or its calendar.
//! None of this state is part of the authored scene or an element write.
//! Commands carry only a direction and the ID of a layer in the confirmed
//! layout. Private row positions and dates stay on the host.
use super::*;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Step {
    id: String,
    kind: Kind,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Start,
    Next,
    Previous,
    Day,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize)]
struct Turn {
    index: usize,
    round: u64,
}

#[derive(Default, Clone, PartialEq, Serialize)]
pub(crate) struct ShowState {
    turns: BTreeMap<String, Turn>,
    today: Option<counters::Date>,
}

impl ShowState {
    // A verified editor save is authoritative for the source it edits.
    // Changes to another source must keep these temporary positions.
    pub(crate) fn reset_encounter(&mut self, id: &str) {
        self.turns.remove(id);
    }

    pub(crate) fn reset_day(&mut self) {
        self.today = None;
    }

    pub(super) fn day(&self) -> Option<counters::Date> {
        self.today
    }

    pub(super) fn turn(&self, id: &str) -> Option<usize> {
        self.turns.get(id).map(|t| t.index)
    }

    pub(super) fn prepare(
        &mut self,
        sources: &Sources,
        scene: &Scene,
        step: Option<&Step>,
    ) -> Result<(), String> {
        let visible = || scene.items.iter().filter(|i| !i.hidden);
        self.turns.retain(|id, _| {
            visible().any(|i| {
                matches!(i.kind.as_str(), "initiative" | "battle")
                    && i.source_id.as_ref() == Some(id)
            })
        });
        if !visible().any(|i| i.kind == "date") {
            self.reset_day();
        }
        let Some(step) = step else { return Ok(()) };
        let invalid = "Choose an unlocked, visible turn, battle or date layer on this Show.";
        let item = visible()
            .find(|i| i.id == step.id && !i.locked)
            .ok_or(invalid)?;
        match (step.kind, item.kind.as_str()) {
            (Kind::Day, "date") => {
                self.today = Some(
                    sources
                        .next_day(self.today)
                        .ok_or("This date cannot advance.")?,
                );
            }
            (Kind::Start | Kind::Next | Kind::Previous, "initiative" | "battle") => {
                let id = item.source_id.as_deref().ok_or(invalid)?;
                let encounter = sources.scene_page(id)?;
                if encounter.meta.kind != "encounter" {
                    return Err(invalid.into());
                }
                let next = turn_step(
                    &encounter.meta.extra,
                    self.turns.get(id).copied(),
                    step.kind,
                )
                .ok_or("That turn is not available on this Show.")?;
                self.turns.insert(id.to_owned(), next);
            }
            _ => return Err(invalid.into()),
        }
        Ok(())
    }

    pub(super) fn roster(
        &self,
        encounter: &Element,
        roster: initiative::Roster<'_>,
    ) -> RunningRoster {
        let data = &encounter.meta.extra;
        let current = self.turns.get(&encounter.meta.id).copied();
        let can = |kind| turn_step(data, current, kind).is_some();
        RunningRoster {
            names: roster.names.into_iter().map(str::to_owned).collect(),
            current: roster.current,
            running: current.is_some() || data.get("status").is_some_and(|s| s == "running"),
            can_start: can(Kind::Start),
            can_next: can(Kind::Next),
            can_previous: can(Kind::Previous),
        }
    }
}

// Mirror the encounter editor: use the original order, skip down rows,
// and never move before the first round. Do not mutate or sort the roster.
fn turn_step(data: &Extra, current: Option<Turn>, action: Kind) -> Option<Turn> {
    let rows = data.get("combatants")?.as_array()?;
    if rows.is_empty()
        || rows
            .iter()
            .any(|row| !row.is_object() || row.get("down").is_some_and(|down| !down.is_boolean()))
    {
        return None;
    }
    let standing = |index: usize| rows[index].get("down") != Some(&Value::Bool(true));
    if action == Kind::Start {
        if current.is_some()
            || data.get("status").is_some_and(|v| v != "planned")
            || data.get("round").is_some_and(|v| v.as_u64() != Some(0))
            || data
                .get("turn")
                .is_some_and(|v| v.as_u64().is_none_or(|t| t >= rows.len() as u64))
        {
            return None;
        }
        return Some(Turn {
            index: (0..rows.len()).find(|&i| standing(i))?,
            round: 1,
        });
    }
    let current = match current {
        Some(value) => value,
        None if data.get("status")? == "running" => Turn {
            index: usize::try_from(data.get("turn")?.as_u64()?).ok()?,
            round: data.get("round")?.as_u64()?,
        },
        _ => return None,
    };
    const MAX_ROUND: u64 = (1 << 53) - 1;
    if current.index >= rows.len() || !(1..=MAX_ROUND).contains(&current.round) {
        return None;
    }
    let mut next = current;
    for _ in rows {
        match action {
            Kind::Next => {
                next.index += 1;
                if next.index == rows.len() {
                    next.index = 0;
                    next.round += 1;
                }
            }
            Kind::Previous => {
                if next.index == 0 {
                    next.index = rows.len();
                    next.round -= 1;
                }
                next.index -= 1;
            }
            _ => return None,
        }
        if standing(next.index) {
            return (1..=MAX_ROUND).contains(&next.round).then_some(next);
        }
    }
    None
}
