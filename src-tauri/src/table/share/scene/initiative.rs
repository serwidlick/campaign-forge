//! A public scene shows only explicitly supplied turn labels. No fallback to
//! a combatant name or linked page, even when that page happens to be shared.
use super::*;

impl Sources {
    pub(super) fn initiative(&self, id: &str, hash: &mut Sha256) -> Result<String, String> {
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
        if let Some(turns) = data.get("combatants").and_then(Value::as_array) {
            for (index, row) in turns.iter().enumerate() {
                let Some(name) = row
                    .get("screenName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|n| !n.is_empty())
                else {
                    continue;
                };
                if !super::super::public_combatant(row) {
                    continue;
                }
                if let Some(link) = row.get("element").filter(|v| !v.is_null()) {
                    let Some(link) = link.as_str() else {
                        continue;
                    };
                    let Some(link_version) = self.public_version(link)? else {
                        continue;
                    };
                    bind(hash, &(link, link_version))?;
                }
                if !text::valid_caption(name) || name.chars().count() > 64 || names.len() >= 24 {
                    return Err("Use up to 24 plain screen names, each up to 64 characters.".into());
                }
                let prefix = if current == Some(index as u64) {
                    "Now · "
                } else {
                    ""
                };
                names.push(format!("{prefix}{name}"));
            }
        }
        if names.is_empty() {
            return Err(
                "Set a screen name for at least one public combatant in the encounter.".into(),
            );
        }
        bind(hash, &names)?;
        Ok(format!("Turn order\n\n{}", names.join("\n")))
    }
}
