//! GM-only scene operations and read-only delivery of a single flattened frame.
//! Keep disk access and rendering out of the display and player locks.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

pub(super) struct Picture {
    pub thumbnail: String,
    pub motion_frame: bool,
    pub whole_body: bool,
    pub scene: Scene,
    pub geometry: share::scene::Geometry,
    pub saved: AtomicBool,
    pub digest: String,
    pub approved_sources: String,
    pub png: Bytes,
}

// Only a camera pan over an unchanged, unobstructed map can be sampled
// at half size. Keep clipped frames, overlays, swaps and resizes at full size.
fn simple_pan(previous: &Scene, next: &Scene) -> bool {
    let mut visible = next
        .items
        .iter()
        .enumerate()
        .filter(|(_, item)| !item.hidden);
    let Some((index, map)) = visible.next() else {
        return false;
    };
    let Some(old) = previous.items.get(index) else {
        return false;
    };
    if visible.next().is_some() {
        return false;
    }
    let zoom = |layer: &scenes::SceneItem| layer.view.as_ref().map_or(1., |v| v.zoom);
    if map.kind != "map"
        || map.annotations.any()
        || map.style.is_some()
        || map.hidden
        || map.rect != [0., 0., 1., 1.]
        || map.transparent
        || map.fit != "contain"
        || !matches!(next.canvas, [16, 9] | [9, 16])
        || old.view == map.view
        || zoom(old) != zoom(map)
    {
        return false;
    }
    let mut expected = previous.clone();
    expected.items[index].view.clone_from(&map.view);
    &expected == next
}

#[derive(Clone, Copy, PartialEq)]
enum RenderMode {
    Preview,
    Live,
    Motion,
    Redraw,
}

fn render(
    state: &AppState,
    scene: &Scene,
    mode: RenderMode,
) -> Result<share::scene::Rendered, String> {
    // A committed source edit cannot be retried by the caller. Queue behind
    // a busy preview on the blocking worker, without extending a TV lease.
    const BUSY: &str = "The host is rendering two pictures. Try again in a moment.";
    let _permit = if mode == RenderMode::Redraw {
        tokio::runtime::Handle::current()
            .block_on(tokio::time::timeout(POLL, state.scene_renders.acquire()))
            .map_err(|_| BUSY)?
            .map_err(|_| BUSY)?
    } else {
        state.scene_renders.try_acquire().map_err(|_| BUSY)?
    };
    use share::scene::TurnOrder;
    let output = match mode {
        RenderMode::Motion => share::scene::render_at(state, scene, true, TurnOrder::RequireNames)?,
        RenderMode::Redraw => share::scene::render_at(state, scene, false, TurnOrder::OnScreen)?,
        RenderMode::Live => share::scene::render_live(state, scene)?,
        RenderMode::Preview => share::scene::render(state, scene)?,
    };
    if output.png.len() > 10 * 1024 * 1024 {
        return Err("The rendered picture exceeds 10 MiB.".into());
    }
    Ok(output)
}

impl Picture {
    pub(super) fn prepare(state: &AppState, scene: &Scene) -> Result<(Self, bool, String), String> {
        Self::compose(state, scene, None, RenderMode::Preview)
    }

    pub(super) fn after_source_edit(
        state: &AppState,
        scene: &Scene,
    ) -> Result<(Self, bool, String), String> {
        Self::compose(state, scene, None, RenderMode::Redraw)
    }

    pub(super) fn prepare_live(
        state: &AppState,
        scene: &Scene,
        previous: &Scene,
        proof: &str,
        moving: bool,
    ) -> Result<(Self, bool, String), String> {
        Self::compose(
            state,
            scene,
            Some((previous, proof)),
            if moving && simple_pan(previous, scene) {
                RenderMode::Motion
            } else {
                RenderMode::Live
            },
        )
    }

    fn compose(
        state: &AppState,
        scene: &Scene,
        previous: Option<(&Scene, &str)>,
        mode: RenderMode,
    ) -> Result<(Self, bool, String), String> {
        let mut output = render(state, scene, mode)?;
        let motion_frame = mode == RenderMode::Motion;
        let motion_frame = if motion_frame && !output.geometry.can_sample_pan() {
            output = render(state, scene, RenderMode::Live)?;
            false
        } else {
            motion_frame
        };
        // Preview and Show must still match the file revision. A live edit
        // continues the TV's confirmed picture under its own proof. Reading
        // the file checks it still exists and identifies unsaved variants,
        // without replacing the revision needed to guard a later disk save.
        let saved = if scene.id.is_empty() {
            false
        } else {
            let mut disk = scenes::read_scene(state, &scene.id)?;
            if mode == RenderMode::Preview && disk.revision != scene.revision {
                return Err(
                    "The saved scene changed. Reopen it or save this as a new scene.".into(),
                );
            }
            same_layout(&mut disk, scene)
        };
        share::scene::check_render(state, scene, &output.fingerprint, previous)?;
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(scene).map_err(|e| e.to_string())?);
        hash.update(&output.png);
        let digest = format!("{:x}", hash.finalize());
        Ok((
            Self {
                scene: scene.clone(),
                motion_frame,
                geometry: output.geometry,
                whole_body: output.whole_body,
                thumbnail: BASE64_STANDARD.encode(output.thumbnail),
                saved: AtomicBool::new(saved),
                digest,
                approved_sources: output.fingerprint.clone(),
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

    pub(super) fn variant(&self) -> Option<&str> {
        (!self.saved.load(Ordering::Relaxed)).then_some(&self.digest)
    }
}

// Compare every saved field, including GM notes and hidden items. Only the
// disk revision can change without changing the layout. Never rebase the
// original on-screen draft, whose revision guards against a conflicting save.
fn same_layout(disk: &mut Scene, displayed: &Scene) -> bool {
    disk.revision.clone_from(&displayed.revision);
    disk == displayed
}

impl ScreenHub {
    // A private save doesn't repaint the TV or advance its revision. Refresh
    // the save-copy offer on a library change and before preview, show or
    // disconnect, even if the watcher missed a change. Skip live updates.
    pub(super) fn refresh_variants(&self, state: &AppState, force: bool) -> Result<(), String> {
        let version = state.version();
        let pictures = self.change(|displays, _| {
            if !force && displays.layouts_checked_at == version {
                return Ok(Vec::new());
            }
            Ok(displays
                .slots
                .iter()
                .filter_map(|slot| slot.item.as_ref()?.picture.clone())
                .filter(|p| !p.scene.id.is_empty())
                .collect())
        })?;
        if pictures.is_empty() {
            return Ok(());
        }
        let mut files = HashMap::new();
        let mut checked = Vec::new();
        for picture in pictures {
            let id = &picture.scene.id;
            let disk = files
                .entry(id.clone())
                .or_insert_with(|| scenes::read_scene(state, id).ok());
            let saved = disk
                .as_mut()
                .is_some_and(|disk| same_layout(disk, &picture.scene));
            checked.push((picture, saved));
        }
        self.change(|displays, _| {
            if state.version() == version {
                // Pictures can be shared between slots. A replacement has a
                // new Arc so a delayed read cannot change its saved state.
                for (picture, saved) in checked {
                    picture.saved.store(saved, Ordering::Relaxed);
                }
                displays.layouts_checked_at = version;
            }
            Ok(())
        })
    }

    fn clear_media(&self, id: &str) -> Result<(), String> {
        self.change(|displays, _| {
            for slot in &mut displays.slots {
                if let Some(pic) = slot.item.as_ref().and_then(|item| item.picture.as_ref()) {
                    let affected = pic.scene.items.iter().any(|i| {
                        !i.hidden && i.kind == "image" && i.source_id.as_deref() == Some(id)
                    });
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
                && !s.revealing
                && s.token.as_deref() == Some(token)
                && s.revision == req.revision
                && s.sent == Some(req.revision)
                && s.frame_key == req.frame
                && s.lease.is_some_and(|until| now < until)
        };
        for _ in 0..3 {
            // A verified source save can update the source fingerprint without
            // changing the frame key or pixels. Retry with a fresh snapshot.
            let version = state.version();
            let item = self.with_tv(token, |s, now| {
                s.item
                    .clone()
                    .filter(|_| matches(s, now))
                    .ok_or_else(|| STALE.to_owned())
            })?;
            let picture = item.picture.ok_or(STALE)?;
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
    // The receiver's seven-second watchdog also covers its preceding
    // long poll and decode. Leave time for the replacement request.
    let redraw_deadline = Instant::now() + Duration::from_secs(1);
    let confirm = req.confirm;
    let screen = s.screen.clone();
    let result = tokio::task::spawn_blocking(move || {
        s.screen.fetch(&s.app.state::<AppState>(), &token, &req)
    })
    .await
    .map_err(|_| poisoned())?;
    match result {
        Ok(_) if confirm => Ok(private(json!({"valid":true}))),
        Ok(bytes) => Ok(png_response(bytes)),
        Err(e) if e == STALE => {
            screen
                .stale_picture(bearer(&headers), redraw_deadline)
                .await
        }
        Err(_) => Err(ApiError(StatusCode::CONFLICT, STALE.into())),
    }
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

// Reserve only the affected revisions. Emergency clearing and revocation
// stay available. Dropping an uncommitted reservation leaves the TVs alone.
struct Removal<'a> {
    hub: &'a ScreenHub,
    id: String,
    committed: bool,
}

impl<'a> Removal<'a> {
    fn reserve(
        hub: &'a ScreenHub,
        state: &AppState,
        id: &str,
        input: &Value,
    ) -> Result<Self, String> {
        let version = state.version();
        hub.refresh_variants(state, true)?;
        hub.change(|displays,_|{
            if displays.stopped || displays.removing.is_some() || version!=state.version(){return Err(STALE.into());}
            let mut copies=Vec::new();
            for (index,slot) in displays.slots.iter().enumerate(){
                let Some(pic)=slot.item.as_ref().and_then(|i|i.picture.as_ref()).filter(|p|p.scene.id==id) else {continue};
                if slot.revealing || slot.phase!=Phase::Connected || slot.ack!=Some(slot.revision){
                    return Err("Wait for each screen to confirm, or blank it before deleting.".into());
                }
                copies.push(json!({"target":index+1,"revision":slot.revision,"variant":pic.variant()}));
            }
            if (!copies.is_empty() && input["epoch"].as_str()!=Some(&hub.epoch)) ||
              input.get("copies").map_or(!copies.is_empty(),|seen|seen!=&json!(copies)){
                return Err("The displayed copies changed. Review them before moving this scene to Recently deleted.".into());
            }
            displays.removing=Some(id.to_owned());
            Ok(())
        })?;
        Ok(Self {
            hub,
            id: id.to_owned(),
            committed: false,
        })
    }
}

impl Drop for Removal<'_> {
    fn drop(&mut self) {
        let _ = self.hub.change(|displays, _| {
            if self.committed {
                displays.removals += 1;
                for slot in &mut displays.slots {
                    if slot
                        .item
                        .as_ref()
                        .and_then(|item| item.picture.as_ref())
                        .is_some_and(|pic| pic.scene.id == self.id)
                    {
                        slot.clear();
                    }
                }
            }
            displays.removing = None;
            Ok(())
        });
    }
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
        if input["scene"]["version"].as_u64().unwrap_or(1)
            > input["sceneVersion"].as_u64().unwrap_or(1)
        {
            return Err("Update the GM app before using this scene.".into());
        }
        let revoke = action == "remove" || (action == "approve" && input["approved"] == false);
        // Only the GM editor receives individual layers. A TV can only
        // retrieve its own revalidated, flattened presentation.
        let output = if action == "saveBeatIds" {
            if input["sceneVersion"].as_u64().unwrap_or(1) < 2 {
                return Err("Update the GM app to link session beats.".into());
            }
            let _seat = check()?;
            let saved = scenes::save_beat_ids(
                &state,
                &campaign,
                &id,
                input["baseVersion"].as_str().ok_or(STALE)?,
            )?;
            let _ = app.emit(
                crate::watcher::FILES_CHANGED_EVENT,
                DiskChanges::element(&id, &saved.version),
            );
            json!(saved)
        } else if action == "fog" {
            let output = fog::command(&state, hub.as_deref(), owner.as_ref(), input, check)?;
            if let Some(version) = output["element"]["version"].as_str() {
                let _ = app.emit(
                    crate::watcher::FILES_CHANGED_EVENT,
                    DiskChanges::element(&id, version),
                );
            }
            output
        } else if action == "layerFont" {
            json!({"data": BASE64_STANDARD.encode(epaint_default_fonts::UBUNTU_LIGHT)})
        } else if matches!(action.as_str(), "layer" | "checkLayer" | "cameraRevision") {
            let item = serde_json::from_value(input["item"].take()).map_err(|e| e.to_string())?;
            let _permit = state
                .scene_renders
                .try_acquire()
                .map_err(|_| "The host is rendering two pictures. Try again in a moment.")?;
            if action == "cameraRevision" {
                share::scene::camera_revision(&state, &item)?
            } else {
                share::scene::inspect_layer(&state, &item, action == "checkLayer")?
            }
        } else if action == "thumbnail" {
            // Across all connected GMs only one background job is admitted.
            // If interactive work has started, do not take its second slot.
            const BUSY: &str = "Thumbnail deferred.";
            let _job = state.scene_thumbnails.try_acquire().map_err(|_| BUSY)?;
            // Acquire both atomically, then return one immediately. An
            // interactive request cannot slip in between a capacity probe
            // and admission of a thumbnail as the second render.
            let mut permits = state.scene_renders.try_acquire_many(2).map_err(|_| BUSY)?;
            drop(permits.split(1));
            let version = state.version();
            let scene = scenes::read_scene(&state, &id)?;
            if input["revision"].as_str() != scene.revision.as_deref()
                || scene.version as u64 > input["sceneVersion"].as_u64().unwrap_or(1)
            {
                return Err(STALE.into());
            }
            let image = share::scene::thumbnail(&state, &scene)?;
            if version != state.version() {
                // An unrelated save can interrupt the only request for this row.
                // Retry under a fresh snapshot, including the revision check above.
                return Err(BUSY.into());
            }
            json!({"data":BASE64_STANDARD.encode(image)})
        } else if action == "render" {
            let scene = serde_json::from_value(input["scene"].take()).map_err(|e| e.to_string())?;
            let output = render(&state, &scene, RenderMode::Preview)?;
            share::scene::check_render(&state, &scene, &output.fingerprint, None)?;
            json!({"data":BASE64_STANDARD.encode(output.png),"wholeBody":output.whole_body})
        } else {
            let mut reservation = if action == "delete" {
                if let Some(hub) = &hub {
                    Some(Removal::reserve(hub, &state, &id, &input)?)
                } else if input["copies"]
                    .as_array()
                    .is_some_and(|copies| !copies.is_empty())
                {
                    return Err(STALE.into());
                } else {
                    None
                }
            } else {
                None
            };
            if !input.is_object() {
                return Err("Invalid scene command.".into());
            }
            input["campaignId"] = json!(campaign.id);
            let _permit = (matches!(action.as_str(), "import" | "inspect")
                || (action == "approve" && !revoke))
                .then(|| state.scene_renders.try_acquire())
                .transpose()
                .map_err(|_| "The host is processing two pictures. Try again in a moment.")?;
            let (output, changes) = scenes::command_with_guard(&state, input, check)?;
            if let Some(mut reservation) = reservation.take() {
                reservation.committed = true;
            }
            if revoke && let Some(hub) = &hub {
                hub.clear_media(&id)?;
            }
            if !changes.is_empty() {
                let _ = app.emit(crate::watcher::FILES_CHANGED_EVENT, changes);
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
