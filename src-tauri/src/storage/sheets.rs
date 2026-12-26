//! Version-checked character edits. Keep the original page and its private
//! metadata in storage, never reconstruct it from a player's projection.
pub(super) mod carry;
mod patch;
#[cfg(test)]
mod tests;

use super::*;
use crate::table::share::{Viewer, can_edit_sheet};
use serde_json::{Value, json};
use std::io::Write;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CharacterCommit {
    campaign_id: String,
    campaign_path: String,
    id: String,
    base_version: Option<String>,
    patch: Value,
    role: Option<String>,
    name: Option<String>,
    body: Option<String>,
}

fn invalid(message: &str) -> StorageError {
    StorageError::InvalidInput(message.into())
}

impl AppState {
    /// GM only. A creation and an edit have disjoint preconditions so an
    /// unversioned write can never replace an existing character.
    pub(crate) fn commit_character(&self, input: CharacterCommit) -> Result<Element, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        if input.campaign_id != open.meta.id || input.campaign_path != open.meta.path {
            return Err(StorageError::Conflict(input.id));
        }
        let creating = input.base_version.is_none();
        let saved = if let Some(version) = &input.base_version {
            if input.name.is_some() || input.body.is_some() {
                return Err(invalid(
                    "Sheet edits cannot change a character's name or notes.",
                ));
            }
            let path = open
                .index
                .get(&input.id)
                .ok_or_else(|| StorageError::Conflict(input.id.clone()))?
                .clone();
            let page = elements::read(&open.root, &path)?;
            if page.meta.kind != "character" || page.meta.id != input.id || page.version != *version
            {
                return Err(StorageError::Conflict(input.id));
            }
            elements::check_unique(&open.root, &input.id, Some(&path))?;
            let mut fields = page.meta.extra.clone();
            if let Some(role) = input.role {
                if !matches!(role.as_str(), "pc" | "npc") {
                    return Err(invalid("Unknown character role."));
                }
                fields.insert("role".into(), Value::String(role));
            }
            patch::apply(&mut fields, input.patch, patch::Mode::Gm)?;
            if fields == page.meta.extra {
                return Ok(page);
            }
            open.write_fields(path, &page, fields)?
        } else {
            open.create_character(input)?
        };
        drop(guard);
        let mut note = DiskChanges::element(&saved.meta.id, &saved.version);
        note.list_changed = creating;
        self.bump_with(note);
        Ok(saved)
    }

    /// Call [`AppState::refresh_table`] first. It finds second copies of a page,
    /// and players save too often to read the whole campaign again here.
    pub(crate) fn save_player_sheet(
        &self,
        id: &str,
        viewer: &Viewer<'_>,
        edits: Value,
        version: &str,
        patch: bool,
    ) -> Result<Option<Element>, StorageError> {
        let mut guard = self.lock()?;
        let open = guard.as_mut().ok_or(StorageError::NoCampaignOpen)?;
        let Some(path) = open.index.get(id).cloned() else {
            return Ok(None);
        };
        let page = elements::read(&open.root, &path)?;
        if page.meta.id != id || !can_edit_sheet(&page, viewer) {
            return Ok(None);
        }
        let copied = open.table_index.get(id).is_none_or(|e| e.duplicate);
        if page.version != version || copied {
            return Err(StorageError::Conflict(id.into()));
        }
        let mut fields = page.meta.extra.clone();
        let mode = if patch {
            patch::Mode::Owner
        } else {
            patch::Mode::Legacy
        };
        patch::apply(&mut fields, edits, mode)?;
        if page.meta.extra == fields {
            return Ok(Some(page));
        }
        let saved = open.write_fields(path.clone(), &page, fields)?;
        // The host window did not make this edit. Let its watcher report it.
        open.seen.remove(&path);
        drop(guard);
        self.bump_with(DiskChanges::element(id, &saved.version));
        Ok(Some(saved))
    }
}

impl OpenCampaign {
    fn create_character(&mut self, input: CharacterCommit) -> Result<Element, StorageError> {
        let id = input.id;
        let name = input.name.as_deref().unwrap_or("").trim();
        let body = input
            .body
            .ok_or_else(|| invalid("Missing character template."))?;
        if !looks_like_uuid(&id)
            || name.is_empty()
            || name.len() > 512
            || name.contains(['\r', '\n'])
            || input.role.as_deref().is_some_and(|role| role != "pc")
        {
            return Err(invalid(
                "Expected a new player character, name and stable ID.",
            ));
        }
        let mut fields = Extra::new();
        fields.insert("shared".into(), json!(false));
        fields.insert("role".into(), json!("pc"));
        fields.insert("sheet".into(), json!({"owner":""}));
        patch::apply(&mut fields, input.patch, patch::Mode::Gm)?;
        if fields["sheet"]["owner"] != "" {
            return Err(invalid("New characters must be unassigned."));
        }
        let now = model::now_rfc3339();
        let meta = ElementMeta {
            id: id.clone(),
            kind: "character".into(),
            path: String::new(),
            name: name.to_owned(),
            tags: Vec::new(),
            extra: fields,
            created_at: now.clone(),
            updated_at: now,
            player_updated_at: None,
        };
        let doc = elements::document(&meta, &body)?;
        elements::check_unique(&self.root, &id, self.index.get(&id).map(PathBuf::as_path))?;
        if let Some(path) = self.index.get(&id) {
            // A dropped response after a successful create is safe to retry.
            // Verify the actual contents before accepting an existing ID.
            let page = elements::read(&self.root, path)?;
            if page.meta.id == id
                && page.meta.kind == meta.kind
                && page.meta.name == name
                && page.meta.extra == meta.extra
                && page.meta.tags.is_empty()
                && frontmatter::split(&doc).is_some_and(|(_, body)| page.body == body)
            {
                return Ok(page);
            }
            return Err(StorageError::Conflict(id));
        }
        if trash::list(&self.root)?
            .iter()
            .any(|page| page.summary.meta.id == id)
        {
            return Err(StorageError::Conflict(id));
        }
        let dir = self.root.join(campaign::ELEMENTS_DIR).join("character");
        std::fs::create_dir_all(&dir).map_err(|e| StorageError::io(&dir, e))?;
        let path = elements::unique_path(&dir, &slug::file_stem(name));
        let mut file =
            tempfile::NamedTempFile::new_in(&dir).map_err(|e| StorageError::io(&dir, e))?;
        file.write_all(doc.as_bytes())
            .map_err(|e| StorageError::io(&path, e))?;
        file.persist_noclobber(&path)
            .map_err(|e| StorageError::io(&path, e.error))?;
        let saved = elements::read(&self.root, &path)?;
        if saved.version != elements::version_of(&doc) {
            return Err(StorageError::Conflict(id));
        }
        self.seen.insert(path.clone(), saved.version.clone());
        self.index.insert(id.clone(), path);
        self.table_index
            .insert(id, TableEntry::at(&self.root, &saved));
        Ok(saved)
    }
}
