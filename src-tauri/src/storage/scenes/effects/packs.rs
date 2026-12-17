//! The only file crossing the campaign boundary is a bounded JSON list of
//! appearances. A pack cannot choose a destination, a filename or an ID.
use super::*;

pub(super) const DIR: &str = "scenes/effects/packs";
const STAGE: &str = ".effect-import-";
const MANIFEST: &str = "manifest.json";
const LIMIT: usize = 256 * 1024;
const COUNT: usize = 64;
const INVALID: &str = "Use a version 1 effect pack with 1–64 effects, at most 256 KiB.";
const INTERRUPTED: &str = "An interrupted effect import contains incomplete or changed files. Its staging folder was preserved. Review it before importing again.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::storage::scenes) struct Selection {
    id: String,
    revision: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::storage::scenes) struct Pack {
    version: u8,
    effects: Vec<Portable>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Portable {
    name: String,
    tags: Vec<String>,
    data: Value,
}

fn layers(data: &mut Value) -> impl Iterator<Item = &mut Value> {
    data.get_mut("recipe")
        .and_then(|recipe| recipe.get_mut("layers"))
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
}

impl Pack {
    fn records(&self) -> Result<Vec<Record>, String> {
        if self.version != 1
            || !(1..=COUNT).contains(&self.effects.len())
            || serde_json::to_vec(self).map_err(error)?.len() > LIMIT
        {
            return Err(INVALID.into());
        }
        self.effects
            .iter()
            .map(|entry| {
                let mut data = entry.data.clone();
                for layer in layers(&mut data) {
                    if !layer.is_object() || layer.get("id").is_some() {
                        return Err("A pack cannot supply layer IDs.".into());
                    }
                    layer["id"] = json!(Uuid::new_v4().to_string());
                }
                let record = Record {
                    id: Uuid::new_v4().to_string(),
                    version: 1,
                    name: entry.name.clone(),
                    tags: entry.tags.clone(),
                    data: serde_json::from_value(data).map_err(error)?,
                    artwork_id: None,
                    archived: false,
                };
                record.validate()?;
                Ok(record)
            })
            .collect()
    }
}

pub(super) fn preview(root: &Path, selection: &[Selection]) -> Result<Value, String> {
    if !(1..=COUNT).contains(&selection.len()) {
        return Err(INVALID.into());
    }
    let index = Index::scan(root)?;
    let mut effects = Vec::new();
    let mut seen = HashSet::new();
    for selected in selection {
        if !seen.insert(selected.id.clone()) {
            return Err("Select each effect once.".into());
        }
        let r = &index.get(&selected.id, &selected.revision)?.record;
        if r.artwork_id.is_some() {
            return Err("Remove campaign artwork before exporting this effect.".into());
        }
        let mut data = json!(r.data);
        for layer in layers(&mut data) {
            if let Some(fields) = layer.as_object_mut() {
                fields.remove("id");
            }
        }
        effects.push(Portable {
            name: r.name.clone(),
            tags: r.tags.clone(),
            data,
        });
    }
    let pack = Pack {
        version: 1,
        effects,
    };
    pack.records()?;
    Ok(json!(pack))
}

pub(super) fn staging(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root.join(DIR))
        .ok()
        .and_then(|rest| rest.components().next())
        .and_then(|c| c.as_os_str().to_str())
        .is_some_and(|name| {
            name.strip_prefix(STAGE)
                .is_some_and(|id| check_id(id).is_ok())
        })
}

fn folders(root: &Path) -> Result<Vec<PathBuf>, String> {
    let parent = folder(root, DIR, false)?;
    if !real_path(&parent, true)? {
        return Ok(vec![]);
    }
    fs::read_dir(parent)
        .map_err(error)?
        .map(|entry| entry.map(|e| e.path()).map_err(error))
        .collect()
}

pub(super) fn discover(
    root: &Path,
    paths: &mut Vec<PathBuf>,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    for dir in folders(root)? {
        if staging(root, &dir) {
            warnings.push(INTERRUPTED.into());
            continue;
        }
        let Some(name) = dir
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|name| check_id(name).is_ok())
        else {
            continue;
        };
        paths.extend(files(root, &format!("{DIR}/{name}"))?);
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u8,
    files: BTreeMap<String, String>,
}

// The folder rename is the single publication point. A crash before the
// manifest is durable leaves no visible records. Recover only exact batches.
fn publish(root: &Path, stage: &Path, batch: &str) -> Result<(), String> {
    check_id(batch)?;
    if !real_path(stage, true)? {
        return Err(INTERRUPTED.into());
    }
    let manifest: Manifest =
        serde_json::from_slice(&bytes(&stage.join(MANIFEST), LIMIT)?).map_err(error)?;
    if manifest.version != 1
        || !(1..=COUNT).contains(&manifest.files.len())
        || fs::read_dir(stage).map_err(error)?.count() != manifest.files.len() + 1
    {
        return Err(INTERRUPTED.into());
    }
    let dest = folder(root, DIR, false)?.join(batch);
    if real_path(&dest, true)? {
        return Err(CONFLICT.into());
    }
    let current = Index::scan(root)?;
    for (id, expected) in manifest.files {
        if current.entries.contains_key(&id) || current.duplicates.contains(&id) {
            return Err(CONFLICT.into());
        }
        check_id(&id)?;
        let path = stage.join(format!("{id}.md"));
        let entry = read(path, root, &mut None, None)?.ok_or(INTERRUPTED)?;
        if entry.record.id != id || entry.revision != expected || entry.record.artwork_id.is_some()
        {
            return Err(INTERRUPTED.into());
        }
    }
    fs::rename(stage, dest).map_err(error)
}

pub(super) fn recover(root: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut moved = Vec::new();
    if let Ok(dirs) = folders(root) {
        for dir in dirs {
            if let Some(batch) = dir
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix(STAGE))
            {
                // discover() reports a conflict. Never remove changed files.
                if publish(root, &dir, batch).is_ok() {
                    let dest = root.join(DIR).join(batch);
                    moved.push((dir, dest));
                }
            }
        }
    }
    moved
}

fn stage(root: &Path, records: &[Record]) -> Result<(PathBuf, String), String> {
    let batch = Uuid::new_v4().to_string();
    let dir = folder(root, DIR, true)?.join(format!("{STAGE}{batch}"));
    fs::create_dir(&dir).map_err(error)?;
    let mut manifest = Manifest {
        version: 1,
        files: BTreeMap::new(),
    };
    for record in records {
        let text = document(record, "")?;
        write(
            &dir.join(format!("{}.md", record.id)),
            text.as_bytes(),
            None,
        )?;
        manifest
            .files
            .insert(record.id.clone(), digest(text.as_bytes()));
    }
    write(
        &dir.join(MANIFEST),
        &serde_json::to_vec(&manifest).map_err(error)?,
        None,
    )?;
    Ok((dir, batch))
}

#[cfg(all(test, desktop))]
#[test]
fn offline_upgrade_recovers_a_verified_pack_only_on_the_copy() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Campaign");
    AppState::default()
        .create_campaign(root.display().to_string(), "Pack".into(), None)
        .unwrap();
    let id = Uuid::new_v4().to_string();
    let record: Record = serde_json::from_value(
        json!({"name":"Drizzle", "id":id,"version":1,"data":{"kind":"rain","color":"#6789aa"}}),
    )
    .unwrap();
    let (pending, batch) = stage(&root, &[record]).unwrap();
    fs::write(
        root.join("scenes/Old.md"),
        format!(
            "---\nid: {}\nversion: 12\nname: Storm\norder: 1\ncanvas: [16,9]\nitems: []\n---\n",
            Uuid::new_v4()
        ),
    )
    .unwrap();
    let (copy, _) = crate::storage::upgrade::inspect(&root)
        .unwrap()
        .publish(dir.path())
        .unwrap();
    assert!(pending.is_dir());
    assert!(
        copy.join(DIR)
            .join(batch)
            .join(format!("{id}.md"))
            .is_file()
    );
    assert!(Index::scan(&copy).unwrap().entries.contains_key(&id));
}

#[test]
fn interrupted_publication_recovers_as_one_batch_and_preserves_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let records: Vec<Record> = (0..2)
        .map(|_| {
            serde_json::from_value(json!({"name":"Drizzle",
        "id":Uuid::new_v4().to_string(),"version":1,"data":{"kind":"rain","color":"#6789aa"}}))
            .unwrap()
        })
        .collect();
    let (first, _) = stage(root, &records).unwrap();
    assert!(is_import_temp(root, &first));
    let (second, _) = stage(root, &records).unwrap();
    let changed = second.join(format!("{}.md", records[0].id));
    fs::write(&changed, "edited").unwrap();
    assert!(Index::scan(root).unwrap().entries.is_empty());
    recover(root);
    let index = Index::scan(root).unwrap();
    assert_eq!(index.entries.len(), 2);
    assert_eq!(index.warnings.len(), 1);
    assert_eq!(fs::read_to_string(&changed).unwrap(), "edited");
    assert!(!first.exists());
}

pub(super) fn import(root: &Path, pack: Pack) -> Result<Value, String> {
    let records = pack.records()?;
    let (dir, batch) = stage(root, &records)?;
    publish(root, &dir, &batch)?;
    Ok(json!({"ids":records.iter().map(|r| &r.id).collect::<Vec<_>>()}))
}

// Local desktop entry only. No path received from a webview or table peer.
// Do not hold the campaign lock while the native file chooser is open.
#[cfg(desktop)]
pub(crate) fn file_dialog<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    state: &AppState,
    mut input: Value,
) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    EditorSupport::deserialize(&input)
        .map_err(error)?
        .require_current()?;
    let campaign = state.current_campaign().ok_or("No open campaign.")?;
    if input["campaignId"] != campaign.id {
        return Err(CONFLICT.into());
    }
    let export = input["action"] == "exportEffectPack";
    let chooser = app.dialog().file().add_filter("Effect pack", &["json"]);
    let selected = if export {
        chooser
            .set_title("Export effects")
            .set_file_name("effects.json")
            .blocking_save_file()
    } else {
        chooser
            .set_title("Open an effect pack")
            .blocking_pick_file()
    };
    let Some(file) = selected else {
        return Ok(Value::Null);
    };
    let mut path = file.into_path().map_err(error)?;
    let guard = state.lock().map_err(error)?;
    let open = guard
        .as_ref()
        .filter(|o| o.meta.id == campaign.id && o.root == Path::new(&campaign.path))
        .ok_or(CONFLICT)?;
    if export {
        if path.extension().is_none() {
            path.set_extension("json");
        }
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        {
            return Err("Choose a new .json file.".into());
        }
        let selection: Vec<Selection> =
            serde_json::from_value(input["selection"].take()).map_err(error)?;
        let pack = preview(&open.root, &selection)?;
        if pack != input["pack"] {
            return Err(CONFLICT.into());
        }
        let data = serde_json::to_vec(&pack).map_err(error)?;
        write(&path, &data, None)?;
        Ok(json!({"exported":true}))
    } else {
        let data = prefix(&path, LIMIT)?;
        if data.len() > LIMIT {
            return Err(INVALID.into());
        }
        let pack: Pack = serde_json::from_slice(&data).map_err(error)?;
        pack.records()?;
        Ok(json!(pack))
    }
}
