//! Scene trash never enters the element index. Preserve the complete file,
//! including hand-edited headers and line endings, independently of assets.
use super::*;

pub(super) const TRASH: &str = "scenes/.trash";

pub(super) fn entries(root: &Path, warnings: &mut Vec<String>) -> Result<Vec<Scene>, String> {
    let mut scenes = Vec::new();
    let mut ids = HashSet::new();
    for path in files(root, TRASH)? {
        match layout(path.clone(), None) {
            Ok(Some(entry)) if ids.insert(entry.scene.id.clone()) => scenes.push(entry.scene),
            Ok(_) => warnings
                .push("Two deleted scenes have the same ID. Resolve the duplicate files.".into()),
            Err(e) => warnings.push(format!(
                "Deleted scene {}: {e}",
                path.file_name().unwrap_or_default().to_string_lossy()
            )),
        }
    }
    scenes.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok(scenes)
}

pub(super) fn transfer(
    root: &Path,
    id: &str,
    revision: &str,
    restore: bool,
    editor: EditorSupport,
) -> Result<Value, String> {
    let (from, to) = if restore {
        (TRASH, SCENES)
    } else {
        (SCENES, TRASH)
    };
    let entry = find_in(root, from, id)?.ok_or(CONFLICT)?;
    if !editor.supports_tracks(&entry.scene) {
        return Err("Update the GM app before moving this scene.".into());
    }
    if entry.scene.revision.as_deref() != Some(revision) {
        return Err(CONFLICT.into());
    }
    if find_in(root, to, id)?.is_some() {
        return Err(
            "A scene with this ID already exists in the destination. No files changed.".into(),
        );
    }
    let destination =
        folder(root, to, true)?.join(entry.path.file_name().ok_or("Missing scene name.")?);
    if real_path(&destination, false)? {
        return Err("Another file already has that name.".into());
    }
    // persist_noclobber works on synced folders that cannot hard link. Keep
    // the original until an exact, durable destination exists. If interrupted
    // both copies remain recoverable and a later transfer refuses collisions.
    let raw = bytes(&entry.path, MAX_DOCUMENT)?;
    if digest(&raw) != revision {
        return Err(CONFLICT.into());
    }
    write(&destination, &raw, None)?;
    let finish = || {
        if digest(&bytes(&entry.path, MAX_DOCUMENT)?) != revision {
            return Err(CONFLICT.to_owned());
        }
        fs::remove_file(&entry.path).map_err(error)
    };
    if let Err(e) = finish() {
        if bytes(&destination, MAX_DOCUMENT).is_ok_and(|copy| copy == raw) {
            let _ = fs::remove_file(destination);
        }
        return Err(e);
    }
    serde_json::to_value(entry.scene).map_err(error)
}
