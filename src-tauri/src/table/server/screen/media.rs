//! GM-only scene composition, library operations and media removal.
//! Keep disk access and rendering out of the display and player locks.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

pub(super) const BUSY: &str = "The host is rendering two pictures. Try again in a moment.";

pub(super) struct Picture {
    pub active_turn: Option<usize>,
    pub show: share::scene::ShowState,
    pub can_advance_day: bool,
    pub date_labels: HashMap<String, String>,
    pub turn_rosters: share::scene::TurnRosters,
    pub review_required: bool,
    pub thumbnail: String,
    pub video_poster: Option<String>,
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
    show: &share::scene::ShowState,
    step: Option<&share::scene::Step>,
) -> Result<share::scene::Rendered, share::scene::RenderError> {
    // A committed source edit cannot be retried by the caller. Queue behind
    // a busy preview on the blocking worker, without extending a TV lease.
    let _permit = if mode == RenderMode::Redraw {
        tokio::runtime::Handle::current()
            .block_on(tokio::time::timeout(POLL, state.scene_renders.acquire()))
            .map_err(|_| BUSY)?
            .map_err(|_| BUSY)?
    } else {
        state.scene_renders.try_acquire().map_err(|_| BUSY)?
    };
    use share::scene::TurnOrder;
    let output = if mode == RenderMode::Preview {
        share::scene::render(state, scene)?
    } else {
        let order = if mode == RenderMode::Redraw || step.is_some() {
            TurnOrder::OnScreen
        } else {
            TurnOrder::RequireNames
        };
        share::scene::render_show(
            state,
            scene,
            mode == RenderMode::Motion,
            order,
            show.clone(),
            step,
        )?
    };
    if output.png.len() > 10 * 1024 * 1024 {
        return Err("The rendered picture exceeds 10 MiB.".into());
    }
    Ok(output)
}

impl Picture {
    pub(super) fn prepare(state: &AppState, scene: &Scene) -> Result<(Self, bool, String), String> {
        Self::compose(
            state,
            scene,
            None,
            RenderMode::Preview,
            &Default::default(),
            None,
        )
        .map_err(Into::into)
    }

    pub(super) fn after_source_edit(
        state: &AppState,
        scene: &Scene,
        show: &share::scene::ShowState,
    ) -> Result<(Self, bool, String), String> {
        Self::compose(state, scene, None, RenderMode::Redraw, show, None).map_err(Into::into)
    }

    pub(super) fn prepare_live(
        state: &AppState,
        scene: &Scene,
        previous: &Picture,
        proof: &str,
        moving: bool,
        step: Option<&share::scene::Step>,
    ) -> Result<(Self, bool, String), share::scene::RenderError> {
        Self::compose(
            state,
            scene,
            Some((&previous.scene, proof)),
            if moving && simple_pan(&previous.scene, scene) {
                RenderMode::Motion
            } else {
                RenderMode::Live
            },
            &previous.show,
            step,
        )
    }

    fn compose(
        state: &AppState,
        scene: &Scene,
        previous: Option<(&Scene, &str)>,
        mode: RenderMode,
        show: &share::scene::ShowState,
        step: Option<&share::scene::Step>,
    ) -> Result<(Self, bool, String), share::scene::RenderError> {
        let mut output = render(state, scene, mode, show, step)?;
        let motion_frame = mode == RenderMode::Motion;
        let motion_frame = if motion_frame && !output.geometry.can_sample_pan() {
            output = render(state, scene, RenderMode::Live, show, step)?;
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
                return Err("The saved scene changed. Reload it and preview again.".into());
            }
            same_layout(&mut disk, scene)
        };
        share::scene::check_render(state, scene, &output.fingerprint, previous)?;
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(scene).map_err(|e| e.to_string())?);
        // Two private positions can have identical public pixels. Do not
        // share their approval, source renewal or subsequent controls.
        hash.update(serde_json::to_vec(&output.show).map_err(|e| e.to_string())?);
        hash.update(&output.png);
        let digest = format!("{:x}", hash.finalize());
        Ok((
            Self {
                scene: scene.clone(),
                active_turn: output.active_turn,
                show: output.show,
                can_advance_day: output.can_advance_day,
                date_labels: output.date_labels,
                turn_rosters: output.turn_rosters,
                review_required: output.review_required,
                motion_frame,
                geometry: output.geometry,
                whole_body: output.whole_body,
                thumbnail: BASE64_STANDARD.encode(output.thumbnail),
                video_poster: output.video_poster.map(|p| BASE64_STANDARD.encode(p)),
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

// Compare every authored field, including GM notes and hidden items. Adjust
// only the temporary disk snapshot. The live revision still guards a later save.
fn same_layout(disk: &mut Scene, displayed: &Scene) -> bool {
    // Match sameMix in the editor. Reusing this snapshot across screens is
    // safe because only the representation of a default can change.
    fn align_default<T: Copy + PartialEq>(saved: &mut Option<T>, live: Option<T>, default: T) {
        if saved.unwrap_or(default) == live.unwrap_or(default) {
            *saved = live;
        }
    }

    disk.still = displayed.still;
    disk.revision.clone_from(&displayed.revision);
    align_default(&mut disk.master, displayed.master, 1.);
    align_default(&mut disk.crossfade_ms, displayed.crossfade_ms, 0);
    for (saved, live) in disk.tracks.iter_mut().zip(&displayed.tracks) {
        align_default(&mut saved.loop_start_ms, live.loop_start_ms, 0);
        align_default(&mut saved.overlap, live.overlap, false);
        align_default(&mut saved.continue_on_show, live.continue_on_show, false);
    }
    disk == displayed
}

#[test]
fn saved_layout_matches_audio_defaults_without_losing_private_changes() {
    let explicit: Scene = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/scene-layout.json"
    )))
    .unwrap();
    scenes::validate(&explicit).unwrap();
    let mut omitted = explicit.clone();
    omitted.master = None;
    omitted.crossfade_ms = None;
    omitted.tracks[0].loop_start_ms = None;
    omitted.tracks[0].overlap = None;
    omitted.tracks[0].continue_on_show = None;

    // Several TVs can share one saved scene while retaining older revisions.
    let mut disk = omitted.clone();
    disk.revision = Some("newer".into());
    assert!(same_layout(&mut disk, &explicit));
    assert_eq!(explicit.revision.as_deref(), Some("original"));
    assert!(same_layout(&mut disk, &omitted));
    let edits: &[fn(&mut Scene)] = &[
        |s| s.audio_groups[0].mode = scenes::GroupMode::Playlist,
        |s| s.tracks[0].repeat_until_stopped = true,
        |s| s.master = Some(0.),
        |s| s.crossfade_ms = Some(1000),
        |s| s.tracks[0].loop_start_ms = Some(100),
        |s| s.tracks[0].loop_end_ms = Some(2000),
        |s| s.tracks[0].overlap = Some(true),
        |s| s.tracks[0].continue_on_show = Some(true),
        |s| s.notes.clear(),
        |s| s.items[0].text = Some("Edited".into()),
    ];
    for edit in edits {
        let mut changed = explicit.clone();
        edit(&mut changed);
        assert!(!same_layout(&mut disk, &changed));
        assert!(!same_layout(&mut changed, &omitted));
        assert!(same_layout(&mut disk, &omitted));
    }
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
        let ids = pictures.iter().map(|picture| picture.scene.id.as_str());
        let mut files = scenes::read_saved_scenes(state, ids).unwrap_or_default();
        let mut checked = Vec::new();
        for picture in pictures {
            let saved = files
                .get_mut(&picture.scene.id)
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
                slot.revoke_card("image", id);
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
    if input["playbackRevision"] != crate::table::PLAYBACK_REVISION {
        return Err(crate::table::PLAYBACK_UPDATE.into());
    }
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
        if action == "effects" && input["campaignId"] != campaign.id {
            return Err(ENDED.into());
        }
        let id = input["id"].as_str().unwrap_or("").to_owned();
        let revoke = action == "remove" || (action == "approve" && input["approved"] == false);
        // Only the GM editor receives individual layers. A TV can only
        // retrieve its own revalidated, flattened presentation.
        #[cfg(desktop)]
        if matches!(action.as_str(), "openEffectPack" | "exportEffectPack") && owner.is_none() {
            return scenes::effect_pack_dialog(&app, &state, input);
        }
        let output = if action == "saveBeatIds" {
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
        } else if matches!(action.as_str(), "visualFeatures" | "visualPreview") {
            let scene: Scene =
                serde_json::from_value(input["scene"].take()).map_err(|e| e.to_string())?;
            let _permit = state.scene_renders.try_acquire().map_err(|_| BUSY)?;
            if action == "visualFeatures" {
                let layer = input["layerId"].as_str().ok_or("Choose a map layer.")?;
                json!({"features":share::scene::visual::visual_features(&state, &scene, layer)?})
            } else {
                let id = input["cueId"].as_str().ok_or("Choose a visual cue.")?;
                let cue = scene
                    .visual_cues
                    .iter()
                    .find(|c| c.id == id)
                    .ok_or("This cue is no longer available.")?;
                json!({"effect":share::scene::visual::project_visual(&state, &scene, cue)?})
            }
        } else if action == "checkScene" {
            if input["campaignId"] != campaign.id {
                return Err(ENDED.into());
            }
            let scene = serde_json::from_value(input["scene"].take()).map_err(|e| e.to_string())?;
            let _permit = state.scene_renders.try_acquire().map_err(|_| BUSY)?;
            share::scene::check_scene(&state, &scene)?
        } else if matches!(action.as_str(), "layer" | "checkLayer" | "cameraRevision") {
            let item = serde_json::from_value(input["item"].take()).map_err(|e| e.to_string())?;
            let _permit = state.scene_renders.try_acquire().map_err(|_| BUSY)?;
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
            if input["revision"].as_str() != scene.revision.as_deref() {
                return Err(STALE.into());
            }
            let large = input["size"].as_str() == Some("preview");
            let image = share::scene::thumbnail(&state, scene, large)?;
            if version != state.version() {
                // An unrelated save can interrupt the only request for this row.
                // Retry under a fresh snapshot, including the revision check above.
                return Err(BUSY.into());
            }
            json!({"data":BASE64_STANDARD.encode(image)})
        } else if action == "render" {
            let scene = serde_json::from_value(input["scene"].take()).map_err(|e| e.to_string())?;
            let output = render(
                &state,
                &scene,
                RenderMode::Preview,
                &Default::default(),
                None,
            )?;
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
            let (output, changes) =
                scenes::command_with_guard(&state, input, owner.is_none(), check)?;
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
