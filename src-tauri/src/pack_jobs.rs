//! Desktop commands for adventure packs. Like the other batch imports, only
//! the computer that holds the campaign runs them: they are absent from the
//! remote GM dispatcher. Rust opens the file dialogs, so the window never
//! names a path on this disk. It holds a random token instead.

use std::mem::discriminant;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, State, ipc::Channel, ipc::Response};
use tauri_plugin_dialog::DialogExt;

use crate::import_jobs::{locked, run, worker};
use crate::storage::AppState;
use crate::storage::import::Progress;
use crate::storage::import::pack::{self, Comparison, Pack, PackChoices, PackReport, PackReview};
use crate::storage::pack_export::{self, Details, Export, ExportReview, PastPack, Row, Selection};

const GONE: &str = "That pack is no longer open. Start again.";

/// At most one pack of each kind is open: one reviewed for saving, and one
/// for importing. Starting on one leaves the other as it is.
#[derive(Default)]
pub(crate) struct PackJobs(Mutex<Vec<Arc<Open>>>);

struct Open {
    token: String,
    campaign_id: String,
    pack: Held,
}

enum Held {
    Export(Export),
    Import(Pack, Comparison),
}

#[derive(serde::Serialize)]
pub(crate) struct Opened<T> {
    token: String,
    #[serde(flatten)]
    review: T,
}

impl PackJobs {
    fn hold(&self, campaign_id: String, pack: Held) -> Result<String, String> {
        let token = uuid::Uuid::new_v4().to_string();
        let mut open = locked(&self.0)?;
        open.retain(|p| discriminant(&p.pack) != discriminant(&pack));
        open.push(Arc::new(Open {
            token: token.clone(),
            campaign_id,
            pack,
        }));
        Ok(token)
    }

    fn get(&self, token: &str, state: &AppState) -> Result<Arc<Open>, String> {
        let open = state.current_campaign().map(|c| c.id);
        locked(&self.0)?
            .iter()
            .find(|p| p.token == token && Some(&p.campaign_id) == open.as_ref())
            .cloned()
            .ok_or_else(|| GONE.into())
    }

    fn close(&self, token: &str) -> Result<(), String> {
        locked(&self.0)?.retain(|p| p.token != token);
        Ok(())
    }
}

fn campaign(state: &AppState) -> Result<String, String> {
    let open = state.current_campaign().ok_or("No campaign is open.")?;
    Ok(open.id)
}

/// The pages a selection brings along, and why.
#[tauri::command]
pub(crate) async fn pack_contents(
    app: AppHandle,
    selection: Selection,
) -> Result<Vec<Row>, String> {
    worker(app, move |app| {
        pack_export::contents(&app.state::<AppState>(), &selection)
    })
    .await
}

/// Packs exported from this campaign before.
#[tauri::command]
pub(crate) async fn past_packs(app: AppHandle) -> Result<Vec<PastPack>, String> {
    worker(app, |app| pack_export::past(&app.state::<AppState>())).await
}

/// Builds the pack for the GM to read. Nothing is saved yet.
#[tauri::command]
pub(crate) async fn review_pack(
    app: AppHandle,
    selection: Selection,
    details: Details,
    pack_id: Option<String>,
    job: String,
    progress: Channel<Progress>,
) -> Result<Opened<ExportReview>, String> {
    worker(app, move |app| {
        run(app, job, &progress, |state, report| {
            let id = campaign(state)?;
            let (export, review) =
                pack_export::review(state, selection, details, pack_id.as_deref(), report)?;
            let token = app.state::<PackJobs>().hold(id, Held::Export(export))?;
            Ok(Opened { token, review })
        })
    })
    .await
}

/// Asks where to save the reviewed pack. `None` when the GM closes the
/// dialog, otherwise the name of the new file.
#[tauri::command]
pub(crate) async fn save_pack(
    app: AppHandle,
    token: String,
    file_name: String,
    rights: bool,
    job: String,
    progress: Channel<Progress>,
) -> Result<Option<String>, String> {
    worker(app, move |app| {
        let open = app
            .state::<PackJobs>()
            .get(&token, &app.state::<AppState>())?;
        let Held::Export(export) = &open.pack else {
            return Err(GONE.into());
        };
        if !rights {
            return Err("Confirm that you have the right to share what is in this pack.".into());
        }
        let Some(path) = app
            .dialog()
            .file()
            .set_title("Save adventure pack")
            .add_filter("Adventure pack", &["zip"])
            .set_file_name(file_name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = path
            .into_path()
            .map_err(|_| "Could not save to that folder.")?;
        run(app, job, &progress, |state, report| {
            pack_export::save(state, export, &path, rights, report)
        })?;
        app.state::<PackJobs>().close(&token)?;
        Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()))
    })
    .await
}

/// Opens the file picker and checks the chosen pack. `None` when the GM
/// closes the picker.
#[tauri::command]
pub(crate) async fn pick_pack(
    app: AppHandle,
    job: String,
    progress: Channel<Progress>,
) -> Result<Option<Opened<PackReview>>, String> {
    worker(app, move |app| {
        let Some(path) = app
            .dialog()
            .file()
            .set_title("Choose an adventure pack")
            .add_filter("Adventure pack", &["zip"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|_| "Could not open that file.")?;
        run(app, job, &progress, |state, report| {
            let id = campaign(state)?;
            let pack = Pack::open(&path, report)?;
            let (comparison, review) = pack::review(state, &pack)?;
            let held = Held::Import(pack, comparison);
            let token = app.state::<PackJobs>().hold(id, held)?;
            Ok(Some(Opened { token, review }))
        })
    })
    .await
}

/// One file of the open pack, byte for byte.
#[tauri::command]
pub(crate) async fn pack_file(
    app: AppHandle,
    token: String,
    path: String,
) -> Result<Response, String> {
    worker(app, move |app| {
        let open = app
            .state::<PackJobs>()
            .get(&token, &app.state::<AppState>())?;
        let bytes = match &open.pack {
            Held::Export(export) => export.file(&path)?,
            Held::Import(pack, _) => pack.file(&path)?,
        };
        Ok(Response::new(bytes))
    })
    .await
}

/// One page as this campaign would get it.
#[tauri::command]
pub(crate) async fn preview_pack_page(
    app: AppHandle,
    token: String,
    id: String,
    choices: PackChoices,
) -> Result<String, String> {
    worker(app, move |app| {
        let open = app
            .state::<PackJobs>()
            .get(&token, &app.state::<AppState>())?;
        let Held::Import(pack, comparison) = &open.pack else {
            return Err(GONE.into());
        };
        pack::preview(pack, comparison, &id, &choices)
    })
    .await
}

#[tauri::command]
pub(crate) async fn import_pack(
    app: AppHandle,
    token: String,
    choices: PackChoices,
    job: String,
    progress: Channel<Progress>,
) -> Result<PackReport, String> {
    worker(app, move |app| {
        let report = run(app, job, &progress, |state, report| {
            let open = app.state::<PackJobs>().get(&token, state)?;
            let Held::Import(pack, comparison) = &open.pack else {
                return Err(GONE.into());
            };
            pack::import(state, &open.campaign_id, pack, comparison, &choices, report)
        })?;
        // Its IDs are used up: a second import needs a new review.
        app.state::<PackJobs>().close(&token)?;
        Ok(report)
    })
    .await
}

/// Forgets a pack the GM closed.
#[tauri::command]
pub(crate) fn discard_pack(jobs: State<'_, PackJobs>, token: String) -> Result<(), String> {
    jobs.close(&token)
}
