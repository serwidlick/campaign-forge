//! Host-only commands. These are intentionally separate from the scene
//! dispatcher (which also accepts commands from remote GMs).
use crate::storage::{AppState, scenes::clips};
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, ipc::Channel};

#[derive(Default)]
pub(crate) struct Imports(Mutex<Option<MediaJob>>);

struct MediaJob {
    id: String,
    cancelled: bool,
}

#[tauri::command]
pub(crate) async fn scene_import_size(
    app: AppHandle,
    campaign_id: String,
    paths: Vec<String>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        clips::import_size(&app.state::<AppState>(), &campaign_id, &paths)
    })
    .await
    .map_err(|_| "Could not check the size of the selected files.".to_string())?
}

#[tauri::command]
pub(crate) async fn import_scene_media(
    app: AppHandle,
    campaign_id: String,
    path: String,
    job: String,
    progress: Channel<u8>,
    relink_id: Option<String>,
) -> Result<serde_json::Value, String> {
    run_import(app, job, progress, move |state, report| {
        clips::import(
            state,
            &campaign_id,
            Path::new(&path),
            relink_id.as_deref(),
            report,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn import_youtube_media(
    app: AppHandle,
    campaign_id: String,
    request: clips::youtube::Request,
    job: String,
    progress: Channel<clips::youtube::Progress>,
) -> Result<serde_json::Value, String> {
    let helper = app
        .path()
        .resource_dir()
        .map_err(|_| "Could not locate the YouTube importer.")?
        .join("youtube/import.mjs");
    run_import(app, job, progress, move |state, report| {
        clips::youtube::import(state, &campaign_id, &helper, request, report)
    })
    .await
}

type ImportResult = Result<serde_json::Value, String>;

async fn run_import<P: serde::Serialize + Copy + PartialEq + Send + 'static>(
    app: AppHandle,
    job: String,
    progress: Channel<P>,
    run: impl FnOnce(&AppState, &mut dyn FnMut(P) -> Result<(), String>) -> ImportResult
    + Send
    + 'static,
) -> ImportResult {
    {
        let imports = app.state::<Imports>();
        let mut active = imports.0.lock().map_err(|_| "Import unavailable.")?;
        if active.is_some() {
            return Err("Another media task is already running.".into());
        }
        *active = Some(MediaJob {
            id: job,
            cancelled: false,
        });
    }
    let worker = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = worker.state::<AppState>();
        let imports = worker.state::<Imports>();
        let mut last = None;
        run(&state, &mut |update| {
            if imports
                .0
                .lock()
                .map_err(|_| "Import unavailable.")?
                .as_ref()
                .is_none_or(|job| job.cancelled)
            {
                return Err("Import cancelled.".into());
            }
            if last != Some(update) {
                progress.send(update).map_err(|_| "Import window closed.")?;
                last = Some(update);
            }
            Ok(())
        })
    })
    .await;
    // Keep the slot until the worker has stopped FFmpeg and cleaned staging.
    *app.state::<Imports>()
        .0
        .lock()
        .map_err(|_| "Import unavailable.")? = None;
    result.map_err(|_| "Could not finish the media task.".to_string())?
}

#[tauri::command]
pub(crate) fn cancel_scene_import(imports: State<'_, Imports>, job: String) -> Result<(), String> {
    let mut active = imports.0.lock().map_err(|_| "Import unavailable.")?;
    if let Some(current) = active.as_mut().filter(|current| current.id == job) {
        current.cancelled = true;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn remove_scene_clip(
    app: AppHandle,
    campaign_id: String,
    id: String,
    revision: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clips::remove(&app.state::<AppState>(), &campaign_id, &id, &revision)
    })
    .await
    .map_err(|_| "Could not remove the clip.".to_string())?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Preparation {
    id: String,
    revision: String,
    start_ms: u64,
    end_ms: u64,
    audio_track: Option<usize>,
    #[serde(default)]
    allow_remux: bool,
}

#[tauri::command]
pub(crate) async fn prepare_scene_clip(
    app: AppHandle,
    campaign_id: String,
    request: Preparation,
    job: String,
    progress: Channel<u8>,
) -> Result<serde_json::Value, String> {
    run_import(app, job, progress, move |state, report| {
        clips::prepare_selected(
            state,
            &campaign_id,
            &request.id,
            &request.revision,
            request.start_ms..request.end_ms,
            (request.audio_track, request.allow_remux),
            report,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn approve_scene_cut(
    app: AppHandle,
    campaign_id: String,
    id: String,
    cut_id: String,
    revision: String,
    approved: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clips::approve(
            &app.state::<AppState>(),
            &campaign_id,
            &id,
            &cut_id,
            &revision,
            approved,
        )
    })
    .await
    .map_err(|_| "Could not update playback approval.".to_owned())?
}

#[tauri::command]
pub(crate) async fn remove_scene_cut(
    app: AppHandle,
    campaign_id: String,
    id: String,
    cut_id: String,
    revision: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clips::remove_cut(
            &app.state::<AppState>(),
            &campaign_id,
            &id,
            &cut_id,
            &revision,
        )
    })
    .await
    .map_err(|_| "Could not remove the playback copy.".to_owned())?
}

pub(crate) fn serve(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    let main = context.webview_label() == "main";
    tauri::async_runtime::spawn_blocking(move || {
        let result = main
            .then(|| response(&app.state::<AppState>(), &request))
            .flatten();
        responder.respond(result.unwrap_or_else(|| {
            tauri::http::Response::builder()
                .status(404)
                .body(Vec::new())
                .unwrap()
        }));
    });
}

fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (from, to) = header.strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    let (start, end) = if from.is_empty() {
        (size.saturating_sub(to.parse().ok()?), last)
    } else {
        (
            from.parse().ok()?,
            if to.is_empty() {
                last
            } else {
                to.parse::<u64>().ok()?.min(last)
            },
        )
    };
    (start <= end).then_some((start, end))
}

// Local WebView scheme, never an HTTP route on the table. A request names
// only a campaign, record and revision. No filesystem paths are accepted.
pub(crate) fn response(
    state: &AppState,
    req: &tauri::http::Request<Vec<u8>>,
) -> Option<tauri::http::Response<Vec<u8>>> {
    use tauri::http::{Method, Response, header};
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return None;
    }
    let mut clip = clips::preview(state, req.uri().path().strip_prefix('/')?).ok()?;
    let size = clip.size;
    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, clip.mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    // The local mixer uses an anonymous Web Audio media element to apply
    // pan and fades. Only the desktop app can use the response this way.
    if let Some(origin) = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        && (matches!(
            origin,
            "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
        ) || cfg!(debug_assertions) && origin == "http://localhost:1420")
    {
        builder = builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
            .header(header::VARY, "Origin");
    }
    if req.method() == Method::HEAD {
        return builder
            .header(header::CONTENT_LENGTH, size)
            .body(vec![])
            .ok();
    }
    let requested = req.headers().get(header::RANGE);
    let (start, end) = match requested {
        Some(header) => match range(header.to_str().ok()?, size) {
            Some(bounds) => bounds,
            None => {
                return builder
                    .status(416)
                    .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                    .body(vec![])
                    .ok();
            }
        },
        None => (0, size - 1),
    };
    let data = clip.read(start, end).ok()?;
    if requested.is_some() || data.len() as u64 != size {
        let last = start + data.len() as u64 - 1;
        builder = builder.status(206).header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{last}/{size}"),
        );
    }
    builder
        .header(header::CONTENT_LENGTH, data.len())
        .body(data)
        .ok()
}
