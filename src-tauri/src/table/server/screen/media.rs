//! GM-only scene operations and read-only delivery of a single flattened frame.
//! Keep disk access and rendering out of the display and player locks.
use super::*;
use tauri::Emitter;

pub(super) struct Picture {
    pub thumbnail: String,
    pub scene: Scene,
    pub geometry: share::scene::Geometry,
    pub variant: Option<String>,
    pub digest: String,
    pub png: Bytes,
}

fn render(state: &AppState, scene: &Scene, live: bool) -> Result<share::scene::Rendered, String> {
    // Bound decoded images even when multiple GM devices are preparing at once.
    let _permit = state
        .scene_renders
        .try_acquire()
        .map_err(|_| "The host is rendering two pictures. Try again in a moment.")?;
    let output = if live {
        share::scene::render_live(state, scene)?
    } else {
        share::scene::render(state, scene)?
    };
    if output.png.len() > 10 * 1024 * 1024 {
        return Err("The rendered picture exceeds 10 MiB.".into());
    }
    Ok(output)
}

impl Picture {
    pub(super) fn prepare(state: &AppState, scene: &Scene) -> Result<(Self, bool, String), String> {
        Self::compose(state, scene, false)
    }

    pub(super) fn prepare_live(
        state: &AppState,
        scene: &Scene,
    ) -> Result<(Self, bool, String), String> {
        Self::compose(state, scene, true)
    }

    fn compose(
        state: &AppState,
        scene: &Scene,
        live: bool,
    ) -> Result<(Self, bool, String), String> {
        let output = render(state, scene, live)?;
        // Preview and Show must still match the file revision. A live edit
        // continues the TV's confirmed picture under its own proof. Reading
        // the file checks it still exists and identifies unsaved variants,
        // without replacing the revision needed to guard a later disk save.
        let saved = if scene.id.is_empty() {
            false
        } else {
            let disk = scenes::read_scene(state, &scene.id)?;
            if !live && disk.revision != scene.revision {
                return Err(
                    "The saved scene changed. Reopen it or save this as a new scene.".into(),
                );
            }
            disk == *scene
        };
        if share::scene::fingerprint(state, scene)? != output.fingerprint {
            return Err("A scene source changed during rendering. Preview again.".into());
        }
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(scene).map_err(|e| e.to_string())?);
        hash.update(&output.png);
        let digest = format!("{:x}", hash.finalize());
        Ok((
            Self {
                scene: scene.clone(),
                geometry: output.geometry,
                thumbnail: BASE64_STANDARD.encode(output.thumbnail),
                variant: (!saved).then(|| digest.clone()),
                digest,
                png: output.png.into(),
            },
            output.whole_body,
            output.fingerprint,
        ))
    }

    pub(super) fn valid(&self, state: &AppState, fingerprint: &str) -> bool {
        (self.scene.id.is_empty() || scenes::read_scene(state, &self.scene.id).is_ok())
            && share::scene::fingerprint(state, &self.scene).is_ok_and(|f| f == fingerprint)
    }
}

impl ScreenHub {
    fn clear_using(&self, id: &str, media: bool) -> Result<(), String> {
        self.change(|displays, _| {
            for slot in &mut displays.slots {
                if let Some(pic) = slot.item.as_ref().and_then(|item| item.picture.as_ref()) {
                    let affected = if media {
                        pic.scene.items.iter().any(|i| {
                            !i.hidden && i.kind == "image" && i.source_id.as_deref() == Some(id)
                        })
                    } else {
                        pic.scene.id == id
                    };
                    if affected {
                        slot.clear()
                    }
                }
            }
            Ok(())
        })
    }

    fn fetch(&self, state: &AppState, token: &str, req: &Frame) -> Result<Bytes, String> {
        self.check_campaign(state)?;
        let matches = |s: &Session, now: Instant| {
            s.phase == Phase::Connected
                && s.token.as_deref() == Some(token)
                && s.revision == req.revision
                && s.sent == Some(req.revision)
                && s.frame_key == req.frame
                && s.lease.is_some_and(|until| now < until)
        };
        let item = self.with_tv(token, |s, now| {
            s.item
                .clone()
                .filter(|_| matches(s, now))
                .ok_or_else(|| STALE.into())
        })?;
        let picture = item.picture.ok_or(STALE)?;
        for _ in 0..3 {
            let version = state.version();
            let valid = picture.valid(state, &item.fingerprint);
            let seat = item
                .owner
                .as_ref()
                .map(|o| o.authorise(state, &self.campaign))
                .transpose();
            self.check_campaign(state)?;
            let bytes = self.with_tv(token, |s, now| {
                if !matches(s, now) {
                    return Err(STALE.into());
                }
                if state.version() != version {
                    return Ok(None);
                }
                if !valid || seat.is_err() {
                    s.clear();
                    s.failed = true;
                    return Err(STALE.into());
                }
                // Neither download nor the final, post-decode check grants a lease.
                Ok(Some(picture.png.clone()))
            })?;
            if let Some(bytes) = bytes {
                return Ok(bytes);
            }
        }
        Err(STALE.into())
    }
}

#[derive(Deserialize)]
pub(super) struct Frame {
    frame: String,
    revision: u64,
    #[serde(default)]
    confirm: bool,
}

pub(super) async fn frame<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    headers: HeaderMap,
    Json(req): Json<Frame>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    let token = bearer(&headers).to_owned();
    let confirm = req.confirm;
    let bytes = tokio::task::spawn_blocking(move || {
        s.screen.fetch(&s.app.state::<AppState>(), &token, &req)
    })
    .await
    .map_err(|_| poisoned())?
    .map_err(|_| ApiError(StatusCode::CONFLICT, STALE.into()))?;
    if confirm {
        return Ok(private(json!({"valid":true})));
    }
    Ok(png_response(bytes))
}

fn png_response(bytes: Bytes) -> Response {
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "image/png"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response()
}

// The metadata is exactly the public poll response. The TV still confirms
// its frame key after decoding, before it can replace the previous picture.
pub(super) fn poll_response(frame: Value, png: Option<Bytes>) -> Response {
    if let Some(bytes) = png {
        let data = frame.to_string();
        if data.len() <= 1024
            && let Ok(value) = HeaderValue::from_str(&data)
        {
            let mut response = png_response(bytes);
            response.headers_mut().insert("x-screen-frame", value);
            return response;
        }
    }
    private(frame)
}

pub(in crate::table) async fn library<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Option<Arc<ScreenHub>>,
    owner: Option<Controller>,
    mut input: Value,
) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let campaign = state.current_campaign().ok_or("No campaign is open.")?;
        let check = || {
            if let Some(hub) = &hub {
                hub.check_campaign(&state)?;
                if let Some(owner) = &owner {
                    let seat = owner.authorise(&state, &hub.campaign)?;
                    hub.change(|displays, _| {
                        if displays.stopped {
                            Err(ENDED.into())
                        } else {
                            Ok(())
                        }
                    })?;
                    return Ok::<_, String>(Some(seat));
                }
            }
            Ok(None)
        };
        drop(check()?);
        if input.get("campaignId").is_some_and(|id| id != &campaign.id) {
            return Err(ENDED.into());
        }
        let action = input["action"].as_str().unwrap_or("").to_owned();
        let id = input["id"].as_str().unwrap_or("").to_owned();
        let revoke = action == "remove" || (action == "approve" && input["approved"] == false);
        // Only the GM editor receives individual layers. A TV can only
        // retrieve its own revalidated, flattened presentation.
        let output = if action == "layerFont" {
            json!({"data": BASE64_STANDARD.encode(epaint_default_fonts::UBUNTU_LIGHT)})
        } else if action == "layer" {
            let item = serde_json::from_value(input["item"].take()).map_err(|e| e.to_string())?;
            let _permit = state
                .scene_renders
                .try_acquire()
                .map_err(|_| "The host is rendering two pictures. Try again in a moment.")?;
            share::scene::layer(&state, &item)?
        } else if action == "render" {
            let scene = serde_json::from_value(input["scene"].take()).map_err(|e| e.to_string())?;
            let output = render(&state, &scene, false)?;
            json!({"data":BASE64_STANDARD.encode(output.png),"wholeBody":output.whole_body})
        } else {
            if action == "delete"
                && let Some(hub) = &hub
            {
                let current = scenes::read_scene(&state, &id)?;
                if current.revision.as_deref() != input["revision"].as_str() {
                    return Err("The saved scene changed.".into());
                }
                let _seat = check()?;
                hub.clear_using(&id, false)?;
            }
            if !input.is_object() {
                return Err("Invalid scene command.".into());
            }
            input["campaignId"] = json!(campaign.id);
            let _permit = (matches!(action.as_str(), "import" | "inspect")
                || (action == "approve" && !revoke))
                .then(|| state.scene_renders.try_acquire())
                .transpose()
                .map_err(|_| "The host is processing two pictures. Try again in a moment.")?;
            let output = scenes::command_with_guard(&state, input, check)?;
            if (revoke || action == "delete")
                && let Some(hub) = &hub
            {
                hub.clear_using(&id, revoke)?;
            }
            if !matches!(action.as_str(), "list" | "inspect") {
                let _ = app.emit(
                    crate::watcher::FILES_CHANGED_EVENT,
                    DiskChanges {
                        scenes_changed: true,
                        ..Default::default()
                    },
                );
            }
            output
        };
        let _seat = check()?;
        if state
            .current_campaign()
            .is_none_or(|c| c.id != campaign.id || c.path != campaign.path)
        {
            return Err(ENDED.into());
        }
        Ok(output)
    })
    .await
    .map_err(|_| "The host could not prepare the scene.".to_string())?
}

pub(in crate::table::server) async fn remote_library<R: tauri::Runtime>(
    s: Served<R>,
    headers: &HeaderMap,
    who: Who,
    mut args: Value,
) -> Result<Json<Value>, ApiError> {
    let owner = Controller::remote(&s, headers, who)?;
    let input = args
        .get_mut("input")
        .map(Value::take)
        .ok_or_else(|| ApiError(StatusCode::BAD_REQUEST, "Missing scene command.".into()))?;
    library(s.app.clone(), Some(s.screen.clone()), Some(owner), input)
        .await
        .map(Json)
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))
}
