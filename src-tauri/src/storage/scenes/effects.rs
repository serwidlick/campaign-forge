//! Reusable GM appearances. Nothing in this folder is resolved at show time.
//! Reading the normal scene list does not open a single effect document.
use super::*;
mod packs;
#[cfg(desktop)]
pub(crate) use packs::file_dialog;
#[cfg(test)]
mod tests;

const DIR: &str = "scenes/effects";
const FAVOURITES: &str = "favourites.md";
const UPDATE: &str = "Update the GM app to use this effect.";
const AMBIGUOUS: &str = "Multiple effect files have this ID. Resolve the duplicate before editing.";
const PLACEHOLDER: &str = "00000000-0000-4000-8000-000000000000";

#[derive(Deserialize)]
pub(super) struct Revision {
    id: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Request {
    List,
    Check {
        scenes: Vec<Revision>,
        effect: Option<Revision>,
    },
    Read {
        id: String,
        revision: String,
    },
    Save {
        effect: Box<Record>,
        revision: Option<String>,
    },
    Favourite {
        id: String,
        enabled: bool,
        revision: Option<String>,
    },
    PreviewExport {
        selection: Vec<packs::Selection>,
    },
    ImportPack {
        pack: packs::Pack,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    #[serde(default)]
    id: String,
    version: u32,
    name: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    archived: bool,
    // A local binding for an artwork layer only. Portable appearances never
    // carry this, even when there is a hidden layer.
    #[serde(skip_serializing_if = "Option::is_none")]
    artwork_id: Option<String>,
    data: Appearance,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Appearance {
    kind: String,
    color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    placement: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    center: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    strength: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flash: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recipe: Option<visual::EffectRecipe>,
}

impl Record {
    fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(UPDATE.into());
        }
        check_id(&self.id)?;
        check_name(&self.name)?;
        let mut tags = HashSet::new();
        if self.tags.len() > 12
            || self.tags.iter().any(|tag| {
                tag.chars().count() > 32
                    || tag.trim() != tag
                    || tag.is_empty()
                    || tag.contains([',', '\n'])
                    || tag.contains(char::is_control)
                    || !tags.insert(tag.to_lowercase())
            })
        {
            return Err("Use up to 12 distinct tags of 1–32 characters each.".into());
        }
        // Let the same validators own settings for portable effects and
        // playable snapshots. Supply required content only for this check.
        let mut value = json!(self.data);
        value["id"] = json!(self.id);
        value["name"] = json!(self.name);
        if self.data.duration_ms.is_none() {
            value["durationMs"] = json!(visual::default_duration());
        }
        match self.data.kind.as_str() {
            "title" => value["text"] = json!("Title"),
            "highlight" => {
                value["sourceId"] = json!(PLACEHOLDER);
                value["layerId"] = json!(PLACEHOLDER);
                value["featureId"] = json!(PLACEHOLDER);
            }
            "image" | "portrait" => value["sourceId"] = json!(PLACEHOLDER),
            _ => {}
        }
        if self.artwork_id.is_some() != self.data.recipe.as_ref().is_some_and(|r| r.has_artwork()) {
            return Err("Choose the campaign artwork for this layer.".into());
        }
        if let Some(id) = &self.artwork_id {
            value["sourceId"] = json!(id);
        }
        let cue: VisualCue = serde_json::from_value(value).map_err(error)?;
        visual::validate_appearance(&cue)
    }
}

struct Entry {
    path: PathBuf,
    revision: String,
    record: Record,
    pack: bool,
}

fn front(data: &[u8]) -> Result<(yaml::Value, &str), String> {
    let (meta, body) = frontmatter::split(std::str::from_utf8(data).map_err(error)?)
        .ok_or("Missing effect frontmatter.")?;
    Ok((yaml::from_str(meta).map_err(error)?, body))
}

fn read(
    path: PathBuf,
    root: &Path,
    identified: &mut Option<String>,
    only: Option<&str>,
) -> Result<Option<Entry>, String> {
    // Identify duplicates even in a newer, oversized or damaged document.
    // For single-ID reads, validate only the requested appearance. Never
    // accumulate the entire campaign's Markdown bodies in the index.
    let data = prefix(&path, MAX_DOCUMENT)?;
    let text = std::str::from_utf8(&data);
    let readable = match text {
        Ok(_) => data.as_slice(),
        Err(e) => &data[..e.valid_up_to()],
    };
    let (mut editable, _) = front(readable)?;
    *identified = editable["id"].as_str().map(str::to_owned);
    if only.is_some() && only != identified.as_deref() {
        return Ok(None);
    }
    check_size(&data, MAX_DOCUMENT)?;
    text.map_err(error)?;
    if let Some(recipe) = editable.get_mut("data").and_then(|v| v.get_mut("recipe")) {
        visual::recipe::strip_extensions(recipe)?;
    }
    let record: Record = yaml::from_value(editable).map_err(error)?;
    record.validate()?;
    Ok(Some(Entry {
        pack: path.starts_with(root.join(packs::DIR)),
        path,
        revision: digest(&data),
        record,
    }))
}

#[derive(Default)]
struct Index {
    entries: BTreeMap<String, Entry>,
    warnings: Vec<String>,
    duplicates: HashSet<String>,
}

impl Index {
    fn scan(root: &Path) -> Result<Self, String> {
        Self::matching(root, None)
    }

    fn matching(root: &Path, only: Option<&str>) -> Result<Self, String> {
        let mut index = Self::default();
        let mut paths = files(root, DIR)?;
        paths.retain(|p| {
            !p.file_name()
                .unwrap_or_default()
                .eq_ignore_ascii_case(FAVOURITES)
        });
        packs::discover(root, &mut paths, &mut index.warnings)?;
        paths.sort();
        let mut seen = HashSet::new();
        for path in paths {
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let mut identified = None;
            let result = read(path, root, &mut identified, only);
            if let Some(id) = identified
                && !seen.insert(id.clone())
            {
                index.entries.remove(&id);
                index.duplicates.insert(id);
                index.warnings.push(format!("{name}: {AMBIGUOUS}"));
                continue;
            }
            match result {
                Ok(None) => {}
                Ok(Some(entry)) => {
                    index.entries.insert(entry.record.id.clone(), entry);
                }
                Err(message) => index.warnings.push(format!("{name}: {message}")),
            }
        }
        Ok(index)
    }

    fn get(&self, id: &str, revision: &str) -> Result<&Entry, String> {
        if self.duplicates.contains(id) {
            return Err(AMBIGUOUS.into());
        }
        let entry = self.entries.get(id).ok_or(CONFLICT)?;
        if entry.revision != revision {
            return Err(CONFLICT.into());
        }
        Ok(entry)
    }

    fn summaries(&self) -> Vec<Value> {
        self.entries
            .values()
            .map(|entry| {
                let r = &entry.record;
                let mut summary = json!({"id":r.id,"revision":entry.revision,"name":r.name,"archived":r.archived,
                "tags":r.tags,"kind":r.data.kind,"color":r.data.color,
                "pack":entry.pack,"artwork":r.artwork_id.is_some()});
                if let Some(recipe) = &r.data.recipe {
                    summary["swatches"] = json!(recipe.swatches(&r.data.color));
                }
                summary
            })
            .collect()
    }
}

fn response(record: &Record, revision: &str) -> Value {
    json!({"effect":record, "revision":revision})
}

fn save(
    open: &mut OpenCampaign,
    mut effect: Record,
    revision: Option<String>,
) -> Result<Value, String> {
    let root = &open.root;
    let old = match (effect.id.is_empty(), revision.as_deref()) {
        (true, None) => {
            effect.id = Uuid::new_v4().to_string();
            None
        }
        (false, Some(r)) => {
            let mut index = Index::matching(root, Some(&effect.id))?;
            index.get(&effect.id, r)?;
            index.entries.remove(&effect.id)
        }
        _ => return Err(CONFLICT.into()),
    };
    effect.validate()?;
    let mut header = yaml::to_value(&effect).map_err(error)?;
    let (path, body) = if let Some(entry) = old {
        let data = bytes(&entry.path, MAX_DOCUMENT)?;
        if digest(&data) != entry.revision {
            return Err(CONFLICT.into());
        }
        let (previous, body) = front(&data)?;
        preserve_unknown_except(&mut header, &previous, &["artworkId"]);
        visual::recipe::preserve_extensions(&mut header["data"], &previous["data"])?;
        (entry.path, body.to_owned())
    } else {
        (
            folder(root, DIR, true)?.join(format!("{}.md", effect.id)),
            String::new(),
        )
    };
    let text = document(&header, &body)?;
    write(&path, text.as_bytes(), revision.as_deref())?;
    let next = digest(text.as_bytes());
    open.seen.insert(path, next.clone());
    Ok(response(&effect, &next))
}

#[derive(Serialize, Deserialize)]
struct Favourites {
    version: u32,
    ids: Vec<String>,
}

struct Preferences {
    file: Favourites,
    header: yaml::Value,
    body: String,
    revision: Option<String>,
}

fn preferences(root: &Path) -> Result<Preferences, String> {
    let path = folder(root, DIR, false)?.join(FAVOURITES);
    if !real_path(&path, false)? {
        return Ok(Preferences {
            file: Favourites {
                version: 1,
                ids: vec![],
            },
            header: yaml::Value::Null,
            body: String::new(),
            revision: None,
        });
    }
    let data = bytes(&path, MAX_DOCUMENT)?;
    let (header, body) = front(&data)?;
    let file: Favourites = yaml::from_value(header.clone()).map_err(error)?;
    let mut unique = HashSet::new();
    if file.version != 1
        || file
            .ids
            .iter()
            .any(|id| !unique.insert(id) || (!visual::built_in(id) && check_id(id).is_err()))
    {
        return Err("Unsupported favourites file. Update or repair favourites.md.".into());
    }
    Ok(Preferences {
        file,
        header,
        body: body.to_owned(),
        revision: Some(digest(&data)),
    })
}

fn toggle(
    open: &mut OpenCampaign,
    id: String,
    enabled: bool,
    revision: Option<String>,
) -> Result<Value, String> {
    let root = &open.root;
    let mut previous = preferences(root)?;
    if previous.revision != revision {
        return Err(CONFLICT.into());
    }
    previous.file.ids.retain(|old| *old != id);
    if enabled {
        if !visual::built_in(&id)
            && Index::matching(root, Some(&id))?
                .entries
                .get(&id)
                .is_none_or(|e| e.record.archived)
        {
            return Err("This effect is no longer available.".into());
        }
        previous.file.ids.push(id);
    }
    let mut header = yaml::to_value(&previous.file).map_err(error)?;
    preserve_unknown(&mut header, &previous.header);
    let text = document(&header, &previous.body)?;
    let path = folder(root, DIR, true)?.join(FAVOURITES);
    write(&path, text.as_bytes(), revision.as_deref())?;
    let next = digest(text.as_bytes());
    open.seen.insert(path, next.clone());
    Ok(json!({"favourites":previous.file.ids,"revision":next}))
}

// Read-only requests hold the GM seat guard, never the campaign I/O
// lock. Validate the open campaign again before returning the result.
pub(super) fn query(root: &Path, local: bool, request: &Request) -> Result<Option<Value>, String> {
    let read = |value| Ok(Some(value));
    match request {
        Request::Check { scenes, effect } => {
            if scenes.len() > 2 {
                return Err(CONFLICT.into());
            }
            for proof in scenes {
                let saved = find(root, &proof.id)?.ok_or(CONFLICT)?.scene;
                if saved.revision.as_deref() != Some(&proof.revision) {
                    return Err("A scene changed. Close the gallery and reopen the scene.".into());
                }
            }
            if let Some(proof) = effect {
                let index = Index::matching(root, Some(&proof.id))?;
                if index.get(&proof.id, &proof.revision)?.record.archived {
                    return Err(CONFLICT.into());
                }
            }
            read(json!({"current":true}))
        }
        Request::List => {
            let mut index = Index::scan(root)?;
            let mut output = json!({"effects": index.summaries(), "packs":local && cfg!(desktop)});
            match preferences(root) {
                Ok(p) => {
                    output["favourites"] = json!(p.file.ids);
                    output["revision"] = json!(p.revision);
                }
                Err(reason) => index.warnings.push(format!("{FAVOURITES}: {reason}")),
            }
            output["warnings"] = json!(index.warnings);
            read(output)
        }
        Request::Read { id, revision } => {
            let index = Index::matching(root, Some(id))?;
            let entry = index.get(id, revision)?;
            read(response(&entry.record, &entry.revision))
        }
        Request::PreviewExport { selection } if local && cfg!(desktop) => {
            read(packs::preview(root, selection)?)
        }
        Request::PreviewExport { .. } => {
            Err("Only the campaign host can exchange effect packs.".into())
        }
        _ => Ok(None),
    }
}

pub(super) fn commit(
    open: &mut OpenCampaign,
    local: bool,
    request: Request,
) -> Result<Value, String> {
    match request {
        Request::Save { effect, revision } => save(open, *effect, revision),
        Request::Favourite {
            id,
            enabled,
            revision,
        } => toggle(open, id, enabled, revision),
        Request::ImportPack { pack } if local && cfg!(desktop) => packs::import(&open.root, pack),
        _ => Err("Only the campaign host can exchange effect packs.".into()),
    }
}

/// The upgrade reads through the normal library index, including imported
/// packs and archived effects. No pending import is published here.
#[cfg(desktop)]
pub(super) fn check_references(
    root: &Path,
    pictures: &HashSet<String>,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    let index = Index::scan(root)?;
    if let Some(error) = index.warnings.first() {
        return Err(format!("{DIR}: {error}"));
    }
    for entry in index.entries.values() {
        if let Some(id) = &entry.record.artwork_id
            && !pictures.contains(id)
        {
            warnings.push(format!("Effect {}: missing artwork {id}.", entry.record.id));
        }
    }
    let prefs = preferences(root).map_err(|e| format!("{DIR}/{FAVOURITES}: {e}"))?;
    for id in prefs.file.ids {
        if !visual::built_in(&id) && !index.entries.contains_key(&id) {
            warnings.push(format!("{DIR}/{FAVOURITES}: missing effect {id}."));
        }
    }
    Ok(())
}

pub(super) fn check_picture(root: &Path, id: &str) -> Result<(), String> {
    let index = Index::scan(root)?;
    if let Some(entry) = index
        .entries
        .values()
        .find(|e| e.record.artwork_id.as_deref() == Some(id))
    {
        return Err(format!(
            "Remove the artwork from “{}” in My effects before deleting this image. Check archived effects too.",
            entry.record.name
        ));
    }
    if !index.warnings.is_empty() {
        return Err("Repair unreadable effects before deleting artwork. Their references could not be checked.".into());
    }
    Ok(())
}

pub(super) fn staging(root: &Path, path: &Path) -> bool {
    packs::staging(root, path)
}

pub(super) fn recover(root: &Path) -> Vec<(PathBuf, PathBuf)> {
    packs::recover(root)
}
