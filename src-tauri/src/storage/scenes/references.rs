//! Recheck all recoverable layouts under the same campaign lock as deletion.
//! Hidden layers count. A damaged scene may still reference the original.
use super::*;

fn scan(
    root: &Path,
    mut visit: impl FnMut(Scene, bool) -> Result<(), String>,
) -> Result<(), String> {
    for (directory, deleted) in [(SCENES, false), (trash::TRASH, true)] {
        for path in files(root, directory)? {
            let entry = layout(path.clone(), None).map_err(|_| {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                format!("Repair {directory}/{name} before removing media. Its references could not be checked.")
            })?;
            if let Some(entry) = entry {
                visit(entry.scene, deleted)?;
            }
        }
    }
    Ok(())
}

/// The pages used by saved scenes: layers, cues and links in the GM's notes.
/// Hidden layers count and deleted scenes do not. A damaged file is counted
/// instead of failing the read, since nothing is removed on this evidence.
pub(super) fn pages(root: &Path) -> Result<Value, String> {
    let mut pages = std::collections::BTreeSet::new();
    let mut unreadable = 0;
    for path in files(root, SCENES)? {
        let Ok(Some(Layout { scene, .. })) = layout(path, None) else {
            unreadable += 1;
            continue;
        };
        let layers = scene
            .items
            .into_iter()
            .filter(|item| item.kind != "image")
            .filter_map(|item| item.source_id);
        let cues = scene
            .visual_cues
            .into_iter()
            .filter(|cue| cue.kind != "image" && !cue.has_artwork())
            .filter_map(|cue| cue.source_id);
        pages.extend(
            layers
                .chain(cues)
                .filter(|id| !id.is_empty())
                .map(|id| id.to_ascii_lowercase()),
        );
        pages.extend(super::super::links::extract_links(&scene.notes));
    }
    Ok(json!({"pages": pages, "unreadable": unreadable}))
}

pub(super) fn check_picture_references(
    root: &Path,
    id: &str,
    mut confirmed: Vec<(String, String)>,
    mut confirmed_trash: Vec<(String, String)>,
) -> Result<(), String> {
    let mut saved = vec![];
    let mut trash = vec![];
    effects::check_picture(root, id)?;
    scan(root, |scene, deleted| {
        let uses = |kind: &str, source: Option<&str>| kind == "image" && source == Some(id);
        if scene
            .items
            .iter()
            .any(|item| uses(&item.kind, item.source_id.as_deref()))
            || scene.visual_cues.iter().any(|cue| {
                (cue.kind == "image" || cue.has_artwork()) && cue.source_id.as_deref() == Some(id)
            })
        {
            let group = if deleted { &mut trash } else { &mut saved };
            group.push((scene.id, scene.revision.ok_or(CONFLICT)?));
        }
        Ok(())
    })?;
    // A move preserves the file revision but changes what the GM reviewed.
    trash.sort_unstable();
    confirmed_trash.sort_unstable();
    if trash != confirmed_trash {
        return Err(
            "Review this picture's use in Recently deleted again before deleting it.".into(),
        );
    }
    saved.sort_unstable();
    confirmed.sort_unstable();
    if saved != confirmed {
        return Err(
            "Saved scenes using this picture changed. Review the updated list before deleting it."
                .into(),
        );
    }
    Ok(())
}

#[cfg(desktop)]
pub(super) fn check_clip_references(
    root: &Path,
    clip_id: &str,
    cut_id: Option<&str>,
) -> Result<(), String> {
    scan(root, |scene, deleted| {
        if scene
            .tracks
            .iter()
            .any(|track| track.clip_id == clip_id && cut_id.is_none_or(|id| track.cut_id == id))
        {
            let name = scene.name;
            return Err(if deleted {
                format!(
                    "Restore “{name}” from Recently deleted and remove the track before deleting this file."
                )
            } else {
                format!(
                    "Used in “{name}”. Remove the track from the scene before deleting this file."
                )
            });
        }
        Ok(())
    })
}
