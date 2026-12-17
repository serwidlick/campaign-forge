//! Native prompts and local path preferences only. Storage owns every
//! campaign read and write, including validation and recovery.
use super::*;
use crate::storage::upgrade;
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Mutex};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_store::StoreExt;

const COPIES: &str = "upgradedCampaigns";
static UPGRADE: Mutex<()> = Mutex::new(());

#[derive(serde::Deserialize, serde::Serialize)]
struct Copy {
    id: String,
    original: PathBuf,
    copy: PathBuf,
}

fn remember(copies: &mut Vec<Copy>, original: PathBuf, copy: PathBuf, id: String) {
    // A sync can reintroduce old files into a converted folder. The original
    // and every earlier copy should then point to the newest verified copy.
    copies.retain(|r| r.original != original);
    for r in copies
        .iter_mut()
        .filter(|r| r.id == id && r.copy == original)
    {
        r.copy.clone_from(&copy);
    }
    copies.push(Copy { id, original, copy });
}

fn updated_recents(
    current: Option<Value>,
    source: &Path,
    original: &Path,
    copy: &str,
    name: &str,
) -> Value {
    let mut rows =
        vec![json!({"path":copy, "name":name, "openedAt":chrono::Utc::now().to_rfc3339()})];
    if let Some(Value::Array(entries)) = current {
        rows.extend(
            entries
                .into_iter()
                .filter(|entry| {
                    entry["path"].as_str().is_some_and(|p| {
                        let path = Path::new(p);
                        path != source && path != original && path != Path::new(copy)
                    })
                })
                .take(7),
        );
    }
    Value::Array(rows)
}

fn idle(app: &AppHandle) -> CommandResult<()> {
    if app
        .state::<crate::table::TableState>()
        .host_status()?
        .is_some()
    {
        return Err("Stop hosting before upgrading or restoring a campaign.".into());
    }
    Ok(())
}

fn confirm(app: &AppHandle, title: &str, message: String, action: &str) -> bool {
    app.dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            action.into(),
            "Cancel".into(),
        ))
        .blocking_show()
}

pub(super) fn review(app: &AppHandle, root: &Path) -> CommandResult<CampaignMeta> {
    let _guard = UPGRADE
        .try_lock()
        .map_err(|_| "An upgrade is already in progress.")?;
    idle(app)?;
    if !confirm(app, "Review a rollback", "Pause sync and close other copies first. Verify original.zip and compare the upgraded folder with inventory.json? This creates a separate private review folder here. The original and upgraded campaigns stay unchanged.".into(), "Prepare review") {
        return Err("Recovery cancelled.".into());
    }
    idle(app)?;
    let path = upgrade::prepare_rollback(root)?;
    app.dialog().message(format!("Review changes.json in {}. Changed scenes and media need manual reconciliation. Device pairings and GM grants have been cleared. Check sharing, map visibility and approvals before placing campaign.review.json in files as campaign.json. Use the earlier app for that folder.", path.display())).title("Rollback review ready").blocking_show();
    Err(format!(
        "Review saved at {}. No campaign was opened.",
        path.display()
    ))
}

pub(super) fn open(
    app: &AppHandle,
    state: &AppState,
    mut path: String,
) -> CommandResult<CampaignMeta> {
    // A previously verified copy can itself need upgrading after a sync or a
    // new release. Keep following the user's choice, never an unchecked loop.
    let mut visited = std::collections::HashSet::new();
    loop {
        match state.open_campaign(path.clone()) {
            Err(StorageError::NeedsUpgrade) => {
                let source = Path::new(&path);
                if !visited.insert(upgrade::identity(source)?.0) {
                    return Err("Choose the most recent upgraded campaign folder directly.".into());
                }
                path = campaign(app, source)?;
            }
            Err(StorageError::NotACampaign(_)) if upgrade::is_recovery(Path::new(&path)) => {
                return review(app, Path::new(&path));
            }
            result => return result.map_err(to_command_error),
        }
    }
}

fn campaign(app: &AppHandle, source: &Path) -> CommandResult<String> {
    let _guard = UPGRADE
        .try_lock()
        .map_err(|_| "An upgrade is already in progress.")?;
    idle(app)?;
    let (original, meta) = upgrade::identity(source)?;
    let settings = app.store("settings.json").map_err(|e| e.to_string())?;
    let mut copies: Vec<Copy> = settings
        .get(COPIES)
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if let Some(saved) = copies
        .iter()
        .find(|r| r.id == meta.id && r.original == original)
    {
        let copy = &saved.copy;
        if upgrade::identity(copy).is_ok_and(|(p, target)| p != original && target.id == meta.id) {
            if !confirm(
                app,
                "Campaign already upgraded",
                format!(
                    "Open the existing upgraded copy at {}? It may contain newer edits. The original will stay untouched.",
                    copy.display()
                ),
                "Open copy",
            ) {
                return Err("Open cancelled.".into());
            }
            idle(app)?;
            return Ok(copy.to_string_lossy().into_owned());
        }
        if !confirm(
            app,
            "Upgraded copy unavailable",
            format!(
                "The previous copy at {} is missing or has a different identity. Cancel to locate it. Starting over from the original will exclude any newer edits.",
                copy.display()
            ),
            "Start over",
        ) {
            return Err("Choose the folder containing your latest edits.".into());
        }
    }
    let plan = crate::storage::upgrade::inspect(source)?;
    let cancelled = "Upgrade cancelled. Your original campaign is unchanged.";
    if !app
        .dialog()
        .message(plan.summary())
        .title("Upgrade scenes in a separate copy")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Choose folder".into(),
            "Cancel".into(),
        ))
        .blocking_show()
    {
        return Err(cancelled.into());
    }
    let parent = app
        .dialog()
        .file()
        .set_title("Choose a private folder for the copy and backup")
        .blocking_pick_folder()
        .ok_or(cancelled)?
        .into_path()
        .map_err(|e| e.to_string())?;
    idle(app)?;
    if let Some(path) = upgrade::interrupted_at(&parent)?
        && !confirm(
            app,
            "Interrupted upgrade",
            format!(
                "A partial recovery folder at {} may contain private files. Leave it untouched and create a separate verified copy?",
                path.display()
            ),
            "Create copy",
        )
    {
        return Err(cancelled.into());
    }
    idle(app)?;
    let (copy, warnings) = plan.publish(&parent)?;
    let result = copy
        .to_str()
        .ok_or("The new folder name cannot be displayed.")?
        .to_owned();
    let recents = updated_recents(
        settings.get("recentCampaigns"),
        source,
        &original,
        &result,
        &meta.name,
    );
    remember(&mut copies, original, copy.clone(), meta.id);
    settings.set(
        COPIES,
        serde_json::to_value(copies).map_err(|e| e.to_string())?,
    );
    settings.set("recentCampaigns", recents);
    settings
        .save()
        .map_err(|e| format!("Upgrade complete at {result}. Could not update Recents: {e}"))?;
    let note = if warnings == 0 {
        String::new()
    } else {
        format!("\n\nReview {warnings} recovery notes in inventory.json before presenting.")
    };
    app.dialog().message(format!("Open the upgraded campaign at {}?{note}\n\nThe verified original.zip and inventory.json are alongside this folder. Keep them private. Use only the upgraded copy for future sessions.",copy.display()))
        .title("Campaign upgrade complete")
        .buttons(MessageDialogButtons::OkCancelCustom("Open copy".into(), "Close".into()))
        .blocking_show().then_some(()).ok_or("Upgrade complete. The upgraded copy is in Recent campaigns.")?;
    idle(app)?;
    Ok(result)
}

#[test]
fn remembers_the_latest_copy_even_if_the_user_closes_the_dialog() {
    let mut copies = vec![];
    remember(&mut copies, "a".into(), "b".into(), "one".into());
    remember(&mut copies, "b".into(), "c".into(), "one".into());
    assert_eq!(copies.len(), 2);
    assert!(copies.iter().all(|r| r.copy == Path::new("c")));
    let rows = updated_recents(
        Some(json!([{"path":"other"},{"path":"a"},{"path":"c"}])),
        Path::new("a"),
        Path::new("a"),
        "c",
        "My campaign",
    );
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["path"], "c");
    assert_eq!(rows[1]["path"], "other");
}
