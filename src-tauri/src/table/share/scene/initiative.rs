//! Turn labels are opt-in. Only an explicit checkbox can authorise the
//! encounter name. Never look up a name from a linked page.
use super::*;

/// Before the checkbox existed, only a non-empty alias opted a row in.
/// Ignore malformed preferences rather than disclosing a name by mistake.
fn display_name(row: &Value) -> Option<&str> {
    let alias = match row.get("screenName") {
        Some(Value::String(name)) => name.trim(),
        None => "",
        _ => return None,
    };
    match row.get("showOnScreen") {
        Some(Value::Bool(true)) if alias.is_empty() => {
            Some(row.get("name").and_then(Value::as_str).unwrap_or("").trim())
        }
        Some(Value::Bool(true)) | None if !alias.is_empty() => Some(alias),
        _ => None,
    }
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
    ) -> Result<String, String> {
        let version = self.public_version(id)?.ok_or(PRIVATE)?;
        let element = self.selected.get(id).ok_or(PRIVATE)?;
        if element.meta.kind != "encounter" {
            return Err("Choose a public encounter.".into());
        }
        bind(hash, &(id, version))?;
        let data = &element.meta.extra;
        let current = if data.get("status").and_then(Value::as_str) == Some("running") {
            data.get("turn").and_then(Value::as_u64)
        } else {
            None
        };
        let mut names = Vec::new();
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
                    if self.public_version(link.as_str().unwrap_or(""))?.is_none() {
                        restricted = true;
                        continue;
                    }
                    // Only eligibility depends on this link. The display name
                    // comes from the encounter, never the linked page.
                    bind(hash, link)?;
                }
                if names.len() >= 24 {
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
                let prefix = if current == Some(index as u64) {
                    "Now · "
                } else {
                    ""
                };
                names.push(format!("{prefix}{name}"));
            }
        }
        bind(hash, &names)?;
        if names.is_empty() {
            if policy == TurnOrder::OnScreen {
                return Ok("Turn order".into());
            }
            return Err(if restricted {
                "No selected combatant is visible to everyone. Check the linked pages and sharing settings in Encounters."
            } else {
                "Open Encounters → Turn order and tick Show on screen for at least one combatant."
            }.into());
        }
        Ok(format!("Turn order\n\n{}", names.join("\n")))
    }
}
