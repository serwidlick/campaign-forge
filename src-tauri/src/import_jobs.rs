//! Desktop commands for batch imports. Only the computer that holds the
//! campaign runs them: they are absent from the remote GM dispatcher. The
//! window gets a random token for a scan and names files by their path
//! within the vault. It never supplies a path on this disk.

use std::sync::{Arc, Mutex, MutexGuard};

use tauri::{AppHandle, Manager, State, ipc::Channel};

use crate::storage::AppState;
use crate::storage::import::vault::{
    self, Choices, Review, Vault, VaultPreview, VaultReview, VaultSummary,
};
use crate::storage::import::{History, ImportReport, ImportedProperties, Progress, Report};

const GONE: &str = "That scan is no longer open. Choose the folder again.";
const UNAVAILABLE: &str = "Import unavailable.";

#[derive(Default)]
pub(crate) struct ImportJobs {
    active: Mutex<Option<Job>>,
    /// Kept in memory until the import, a new scan or a restart.
    scan: Mutex<Option<Arc<Scan>>>,
}

struct Job {
    id: String,
    cancelled: bool,
}

struct Scan {
    token: String,
    campaign_id: String,
    vault: Vault,
    review: Mutex<Option<Review>>,
}

#[derive(serde::Serialize)]
pub(crate) struct Scanned {
    token: String,
    #[serde(flatten)]
    summary: VaultSummary,
}

pub(crate) fn locked<T>(slot: &Mutex<T>) -> Result<MutexGuard<'_, T>, String> {
    slot.lock().map_err(|_| UNAVAILABLE.to_owned())
}

impl ImportJobs {
    fn scan(&self, token: &str, state: &AppState) -> Result<Arc<Scan>, String> {
        let open = state.current_campaign().map(|c| c.id);
        locked(&self.scan)?
            .as_ref()
            .filter(|s| s.token == token && Some(&s.campaign_id) == open.as_ref())
            .cloned()
            .ok_or_else(|| GONE.into())
    }

    fn start(&self, id: String) -> Result<(), String> {
        let mut active = locked(&self.active)?;
        if active.is_some() {
            return Err("Another import is already running.".into());
        }
        *active = Some(Job {
            id,
            cancelled: false,
        });
        Ok(())
    }

    fn cancelled(&self) -> Result<bool, String> {
        Ok(locked(&self.active)?.as_ref().is_none_or(|j| j.cancelled))
    }
}

pub(crate) async fn worker<T: Send + 'static>(
    app: AppHandle,
    run: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || run(&app))
        .await
        .map_err(|e| format!("The import was interrupted: {e}"))?
}

/// Runs one import task at a time, with progress and cancellation.
pub(crate) fn run<T>(
    app: &AppHandle,
    job: String,
    progress: &Channel<Progress>,
    work: impl FnOnce(&AppState, &mut Report<'_>) -> Result<T, String>,
) -> Result<T, String> {
    struct Slot<'a>(&'a ImportJobs);
    impl Drop for Slot<'_> {
        fn drop(&mut self) {
            if let Ok(mut active) = self.0.active.lock() {
                *active = None;
            }
        }
    }
    let jobs = app.state::<ImportJobs>();
    jobs.start(job)?;
    let _slot = Slot(&jobs);
    let mut last: Option<Progress> = None;
    work(&app.state::<AppState>(), &mut |now| {
        if jobs.cancelled()? {
            return Err("Import cancelled.".into());
        }
        // A large vault would otherwise send thousands of messages.
        if last.is_none_or(|l| l.phase != now.phase || now.done >= l.done + 20) {
            progress.send(now).map_err(|_| "Import window closed.")?;
            last = Some(now);
        }
        Ok(())
    })
}

/// Opens the folder picker, then scans the chosen folder. `None` when the
/// GM closes the picker.
#[tauri::command]
pub(crate) async fn pick_vault(
    app: AppHandle,
    job: String,
    progress: Channel<Progress>,
) -> Result<Option<Scanned>, String> {
    use tauri_plugin_dialog::DialogExt;
    worker(app, move |app| {
        let campaign = app
            .state::<AppState>()
            .current_campaign()
            .ok_or("No campaign is open.")?;
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("Choose an Obsidian vault or a folder of Markdown")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let folder = folder
            .into_path()
            .map_err(|_| "Could not open that folder.")?;
        run(app, job, &progress, |state, report| {
            let vault = Vault::open(&folder, campaign.path.as_ref(), report)?;
            let summary = vault::summary(state, &vault)?;
            let token = uuid::Uuid::new_v4().to_string();
            *locked(&app.state::<ImportJobs>().scan)? = Some(Arc::new(Scan {
                token: token.clone(),
                campaign_id: campaign.id,
                vault,
                review: Mutex::new(None),
            }));
            Ok(Some(Scanned { token, summary }))
        })
    })
    .await
}

/// Compares the scan with the campaign. `earlier` is the import to continue.
#[tauri::command]
pub(crate) async fn review_vault(
    app: AppHandle,
    token: String,
    earlier: Option<String>,
    job: String,
    progress: Channel<Progress>,
) -> Result<VaultReview, String> {
    worker(app, move |app| {
        run(app, job, &progress, |state, report| {
            let scan = app.state::<ImportJobs>().scan(&token, state)?;
            let (review, view) = vault::review(state, &scan.vault, earlier.as_deref(), report)?;
            *locked(&scan.review)? = Some(review);
            Ok(view)
        })
    })
    .await
}

/// One note as written and as it would be imported.
#[tauri::command]
pub(crate) async fn preview_vault_note(
    app: AppHandle,
    token: String,
    key: String,
    choices: Choices,
) -> Result<VaultPreview, String> {
    worker(app, move |app| {
        let state = app.state::<AppState>();
        let scan = app.state::<ImportJobs>().scan(&token, &state)?;
        let review = locked(&scan.review)?;
        vault::preview(
            &state,
            &scan.vault,
            review.as_ref().ok_or(GONE)?,
            &key,
            &choices,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn import_vault(
    app: AppHandle,
    token: String,
    choices: Choices,
    job: String,
    progress: Channel<Progress>,
) -> Result<ImportReport, String> {
    worker(app, move |app| {
        let report = run(app, job, &progress, |state, report| {
            let scan = app.state::<ImportJobs>().scan(&token, state)?;
            let review = locked(&scan.review)?;
            vault::import(
                state,
                &scan.campaign_id,
                &scan.vault,
                review.as_ref().ok_or(GONE)?,
                &choices,
                report,
            )
        })?;
        // Its IDs are used up: a second import needs a new review.
        *locked(&app.state::<ImportJobs>().scan)? = None;
        Ok(report)
    })
    .await
}

/// Forgets a scan the GM closed.
#[tauri::command]
pub(crate) fn discard_vault(jobs: State<'_, ImportJobs>, token: String) -> Result<(), String> {
    let mut scan = locked(&jobs.scan)?;
    if scan.as_ref().is_some_and(|s| s.token == token) {
        *scan = None;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn cancel_import(jobs: State<'_, ImportJobs>, job: String) -> Result<(), String> {
    if let Some(active) = locked(&jobs.active)?.as_mut().filter(|j| j.id == job) {
        active.cancelled = true;
    }
    Ok(())
}

/// Earlier imports, and any that stopped partway and need attention.
#[tauri::command]
pub(crate) async fn import_history(app: AppHandle) -> Result<History, String> {
    worker(app, |app| app.state::<AppState>().import_history()).await
}

#[tauri::command]
pub(crate) async fn import_report(app: AppHandle, id: String) -> Result<ImportReport, String> {
    worker(app, move |app| app.state::<AppState>().import_report(&id)).await
}

/// The properties the page's note had in its vault. For the GM only.
#[tauri::command]
pub(crate) async fn imported_properties(
    app: AppHandle,
    id: String,
) -> Result<Option<ImportedProperties>, String> {
    worker(app, move |app| {
        app.state::<AppState>().imported_properties(&id)
    })
    .await
}
