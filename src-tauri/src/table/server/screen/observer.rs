//! Read-only projection of a single paired TV. The delivery session alone
//! issues frames, accepts paint reports and renews receiver permissions.
use super::*;

const WATCH_WAIT: Duration = Duration::from_secs(2);

// A small comparable key for changes that can affect the public display.
// No effect clocks, timers or PNG bytes are serialized for this comparison.
#[derive(PartialEq)]
struct Key {
    phase: Phase,
    revision: u64,
    source_revision: u64,
    ack: Option<u64>,
    dimensions: Option<[u32; 2]>,
    background: bool,
    refreshing: bool,
    visual: u64,
    countdown: u64,
    playback: (u64, Option<u64>, bool),
}

// A proof about public asset references only. It never authorises a binary
// read, supplies a GM permission or extends the receiver's own lease.
struct AssetCheck {
    epoch: u64,
    version: u64,
    until: Instant,
}

pub(super) struct Output {
    changed: watch::Sender<u64>,
    key: Option<Key>,
    pointer: u64,
    assets: Option<AssetCheck>,
    source_revision: u64,
    advanced_at: u64,
    keep_visuals: bool,
    pub(super) camera_only: bool,
    // Last successful TV validation. Observation can reuse this for
    // metadata while the receiver's own permission check is current.
    pub(super) checked_version: Option<u64>,
    /// The latest pictures that monitors read, to send only what changed.
    watched: Vec<Arc<Picture>>,
}

/// Each keeps its pixels, so this is only enough for a few GM devices.
const MAX_WATCHED: usize = 3;

impl Default for Output {
    fn default() -> Self {
        Self {
            changed: watch::channel(0).0,
            key: None,
            pointer: 0,
            assets: None,
            source_revision: 0,
            advanced_at: 0,
            keep_visuals: false,
            camera_only: false,
            checked_version: None,
            watched: Vec::new(),
        }
    }
}

impl Output {
    pub(super) fn advance(&mut self, keep_visuals: bool) {
        self.keep_visuals = keep_visuals;
        self.camera_only = false;
        self.advanced_at = playback::clock();
        self.watched.clear();
        self.source_changed();
    }

    /// The picture with this name, if a monitor read it a moment ago.
    fn watched(&self, name: &str) -> Option<Arc<Picture>> {
        let is_it = |picture: &&Arc<Picture>| {
            let staged = picture.staged();
            staged.is_some_and(|staged| staged.stage.base_name() == name)
        };
        self.watched.iter().rev().find(is_it).cloned()
    }

    fn watch(&mut self, picture: &Arc<Picture>) {
        self.watched.retain(|other| !Arc::ptr_eq(other, picture));
        if self.watched.len() >= MAX_WATCHED {
            self.watched.remove(0);
        }
        self.watched.push(picture.clone());
    }

    // A GM's monitor treats new pieces as any other redraw of this Show.
    pub(super) fn swap(&mut self, keep_visuals: bool, camera_only: bool) {
        self.keep_visuals = keep_visuals;
        self.camera_only = camera_only;
        self.source_changed();
    }

    // A source save can change a GM map link without changing a single
    // player-facing pixel. Invalidate the hit targets independently.
    pub(super) fn source_changed(&mut self) {
        self.source_revision += 1;
        self.checked_version = None;
        self.assets = None;
    }

    fn pointer_only(&self, version: Option<u64>, epoch: u64, now: Instant) -> bool {
        let (Some(version), Some(check)) = (version, &self.assets) else {
            return false;
        };
        epoch == check.epoch
            && now < check.until
            && (check.version..*self.changed.borrow()).contains(&version)
    }
}

impl Session {
    pub(super) fn checked_picture(&self, version: u64) -> bool {
        let now = Instant::now();
        self.item.as_ref().is_some_and(|i| i.picture.is_some())
            && self.ack == Some(self.revision)
            && self.output.checked_version == Some(version)
            && self.next_check.is_some_and(|next| next > now)
            && self.lease.is_some_and(|until| until > now)
    }

    pub(super) fn publish(&mut self) {
        let key = Key {
            phase: self.phase,
            revision: self.edition(),
            source_revision: self.output.source_revision,
            ack: self.ack,
            dimensions: self.dimensions,
            background: self.background,
            refreshing: self.revealing,
            visual: self.visual.output_key(),
            countdown: self.countdowns.seq,
            playback: self.playback.output_key(),
        };
        let content_changed = self.output.key.as_ref() != Some(&key);
        if content_changed {
            // A new cue, program, source, pairing, receipt or viewport
            // needs a fresh proof even when the picture did not advance.
            self.output.assets = None;
            self.output.key = Some(key);
        }
        if content_changed || self.output.pointer != self.pointer.seq {
            self.output.pointer = self.pointer.seq;
            self.output.changed.send_modify(|version| *version += 1);
        }
    }

    pub(super) fn keeps_visuals(&self) -> bool {
        self.output.keep_visuals && self.visual.supported
    }

    /// The TV's receipt also covers what it has since drawn on that picture.
    pub(super) fn painted(&self) -> Option<LastPaint> {
        let mut paint = self.last_paint.clone()?;
        if paint.revision == self.revision {
            paint.revision = self.edition();
        }
        Some(paint)
    }

    // The GM needs to recognise a camera change even on a TV that cannot
    // retain effects. Turn and battle redraws may keep effects too.
    pub(super) fn watch_frame(&self) -> Value {
        let mut frame = self.public_frame();
        frame["revision"] = json!(self.edition());
        if frame.get("frame").is_some() {
            frame["cameraOnly"] = json!(self.output.camera_only);
        }
        frame
    }

    // Both TV delivery and GM observation start with exactly these fields.
    pub(super) fn public_frame(&self) -> Value {
        let revision = self.revision;
        match &self.item {
            None => json!({"state":"blank","revision":revision}),
            Some(item) if item.picture.is_some() => {
                let mut frame =
                    json!({"state":"present","revision":revision,"frame":self.frame_key});
                if self.keeps_visuals() {
                    frame["keepVisuals"] = json!(true);
                }
                frame
            }
            Some(item) => json!({
                "state":"present", "revision":revision, "title":item.title,
                "text":item.text, "page":self.page, "message":item.source.is_none()
            }),
        }
    }

    pub(super) fn attach_overlays(&self, frame: &mut Value, poll: Option<&Poll>) {
        self.attach_countdowns(frame);
        if poll.is_none_or(|p| p.pointer_seq.is_some()) {
            frame["pointer"] = self.pointer.json();
        }
        // A paint receipt consumes the receiver's hint, but an observer
        // already following this cut may still need its elapsed phase.
        let painted = self
            .last_paint
            .as_ref()
            .is_some_and(|p| p.revision == self.revision);
        let elapsed = playback::clock().saturating_sub(self.output.advanced_at);
        if self.fade && poll.map_or(elapsed < 180, |p| p.fades && !painted) {
            frame["fade"] = json!(true);
            if poll.is_none() {
                frame["fadeStartMs"] = json!(self.output.advanced_at);
            }
        }
        if let Some(motion) = &self.motion
            && poll.map_or(elapsed < 300, |p| {
                !painted && p.motion && p.ack == Some(motion.previous)
            })
        {
            frame["motion"] = json!(motion);
            if poll.is_none() {
                frame["motion"]["previous"] = json!(motion.edition);
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Address {
    playback_revision: Option<u32>,
    epoch: String,
    target: usize,
    pairing_revision: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    #[serde(flatten)]
    address: Address,
    version: Option<u64>,
    playback_id: Option<String>,
    /// The display moves pieces itself. An older app reads a new picture.
    #[serde(default)]
    pieces: bool,
}

impl ScreenHub {
    fn observe<T>(
        &self,
        address: &Address,
        f: impl FnOnce(&mut Session) -> Result<T, String>,
    ) -> Result<T, String> {
        if self.epoch != address.epoch || !(1..=MAX_SCREENS).contains(&address.target) {
            return Err(STALE.into());
        }
        self.change(|displays, _| {
            let s = &mut displays.slots[address.target - 1];
            if displays.stopped
                || s.phase != Phase::Connected
                || s.approved_at != address.pairing_revision
            {
                return Err(STALE.into());
            }
            // Include any expiry applied at lock acquisition in this version.
            s.publish();
            f(s)
        })
    }

    pub(super) fn snapshot(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        watch: &Watch,
        wait: Duration,
    ) -> Result<Value, String> {
        let address = &watch.address;
        // Verify immutable sources off-lock, then fold in the latest pointer
        // and weather. A different picture, video or card needs a fresh check.
        for _ in 0..3 {
            self.check_campaign(state)?;
            let epoch = state.version();
            let started = Instant::now();
            let (source, item, visual, video, checked, reuse) = self.observe(address, |s| {
                // A cursor sweep only needs the opaque reference. Do not
                // rescan map images at input rate. Initial reads, text and
                // all binary downloads still prove their own current bytes.
                let checked = watch.version.is_some() && s.checked_picture(epoch);
                Ok((
                    s.output.source_revision,
                    s.item.clone(),
                    s.visual.check(),
                    s.playback.video(),
                    checked,
                    checked && s.output.pointer_only(watch.version, epoch, started),
                ))
            })?;
            let valid = checked
                || item
                    .as_ref()
                    .is_none_or(|i| i.verify_sources(state).is_ok());
            let blocked = if reuse {
                vec![]
            } else {
                item.as_ref()
                    .map(|i| visual.blocked(state, i))
                    .unwrap_or_default()
            };
            let manifest = video.as_ref().and_then(|v| {
                v.check(state, &self.campaign, !reuse).ok()?;
                Some(v.manifest(watch.playback_id.as_deref()))
            });
            self.check_campaign(state)?;
            let _seats = Controller::authorise_presentation(
                state,
                &self.campaign,
                owner,
                item.as_ref().and_then(|i| i.owner.as_ref()),
            )?;
            let reply = self.observe(address, |s| {
                if epoch != state.version()
                    || source != s.output.source_revision
                    || (checked && !s.checked_picture(epoch))
                    || (reuse && !s.output.pointer_only(watch.version, epoch, Instant::now()))
                    || !visual.matches(&s.visual)
                    || video.as_ref().is_some_and(|v| !v.matches(&s.playback))
                    || (video.is_none() && s.playback.has_video())
                {
                    return Ok(None);
                }
                if !s.revealing && !valid {
                    return Err(STALE.into());
                }
                if !reuse {
                    // Never renew this deadline on a pointer-only response.
                    // Use the TV's media cadence and at most one second for
                    // a still with a card. Clear failures immediately.
                    s.output.assets = (s.checked_picture(epoch)
                        && !s.revealing
                        && !s.background
                        && blocked.is_empty()
                        && (video.is_none() || manifest.is_some()))
                    .then(|| AssetCheck {
                        epoch,
                        // Preserve the window across simultaneous GMs.
                        // A full refresh by one need not force the rest
                        // to reread identical sources on the next move.
                        version: s
                            .output
                            .assets
                            .as_ref()
                            .filter(|check| check.epoch == epoch)
                            .map_or_else(|| *s.output.changed.borrow(), |check| check.version),
                        until: started + s.playback.wait().unwrap_or(Duration::from_secs(1)),
                    });
                } else if video.is_some() && manifest.is_none() {
                    s.output.assets = None;
                }
                let now = playback::clock();
                let mut frame = if s.revealing || s.background {
                    json!({"state":"blank","revision":s.edition()})
                } else {
                    s.watch_frame()
                };
                frame["nowMs"] = json!(now);
                let picture = s.item.as_ref().and_then(|i| i.picture.as_ref());
                let poster = manifest.is_none()
                    && picture.is_some_and(|p| {
                        !p.scene.still && p.scene.visible_videos().next().is_some()
                    });
                let interrupted = s.playback.output_key().2 || poster;
                if frame.get("frame").is_some() {
                    if let Some(staged) = picture.and_then(|p| p.staged()) {
                        if watch.pieces {
                            frame["pieces"] = staged.json();
                        } else {
                            frame["frame"] = json!(format!("{}.{}", s.frame_key, staged.tag));
                        }
                    }
                    if poster {
                        frame["poster"] = json!(true);
                    }
                    s.attach_overlays(&mut frame, None);
                    frame["visual"] = s.visual.monitor(&blocked);
                    if let Some(current) = manifest {
                        let mut playback = json!({"nowMs": now});
                        playback["current"] = current;
                        frame["playback"] = playback;
                    }
                }
                let mut response = json!({
                    "epoch":self.epoch, "target":address.target,
                    "pairingRevision":s.approved_at, "dimensions":s.dimensions,
                    "version":*s.output.changed.borrow(), "sourceRevision":source,
                    "presentationId":s.item.as_ref().map(|i| &i.occurrence),
                    "sceneId":picture.map(|p| &p.scene.id),
                    "confirmed":s.ack == Some(s.revision) && !s.revealing && !s.background,
                    "lastPaint":s.painted(), "pending":s.playback.switching(),
                    "pendingId":s.playback.pending_id(),
                    "failed":s.failed || s.playback.failed_switch(), "expired":s.expired,
                    "background":s.background, "interrupted":interrupted,
                    "refreshing":s.revealing, "nowMs":now, "waitMs":wait.as_millis(),
                });
                response["output"] = frame;
                Ok(Some(response))
            })?;
            if let Some(reply) = reply {
                return Ok(reply);
            }
        }
        Err(STALE.into())
    }
}

pub(in crate::table) async fn watch_screen<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    input: Watch,
) -> Result<Value, String> {
    crate::table::require_playback(input.address.playback_revision)?;
    let mut updates = hub.observe(&input.address, |s| Ok(s.output.changed.subscribe()))?;
    let start = Instant::now();
    if input.version == Some(*updates.borrow_and_update()) {
        let _ = tokio::time::timeout(WATCH_WAIT, updates.changed()).await;
    }
    // A source save can spend a fraction of a second rebuilding a fogged
    // map or turn board. Keep an existing monitor's movie alive through the
    // same bounded redraw grace as the TV. Blank and replacement wake this
    // subscription immediately. A fresh viewer never sees stale pixels.
    if input.version.is_some() {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(1500);
        while let Some(mut done) = hub.observe(&input.address, |s| {
            Ok((s.revealing && s.can_redraw()).then(|| s.changed.subscribe()))
        })? {
            if !matches!(
                tokio::time::timeout_at(deadline, done.changed()).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
    }
    let wait = start.elapsed();
    tokio::task::spawn_blocking(move || {
        hub.snapshot(&app.state::<AppState>(), owner.as_ref(), &input, wait)
    })
    .await
    .map_err(|_| ENDED)?
}

pub(in crate::table::server) async fn remote_watch<R: tauri::Runtime>(
    s: Served<R>,
    headers: &HeaderMap,
    who: Who,
    args: Value,
) -> Result<Json<Value>, ApiError> {
    let owner = Controller::remote(&s, headers, who)?;
    let input = serde_json::from_value(args["input"].clone())
        .map_err(|_| ApiError(StatusCode::BAD_REQUEST, STALE.into()))?;
    watch_screen(s.app.clone(), s.screen.clone(), Some(owner), input)
        .await
        .map(Json)
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Asset {
    // An older app adds the pieces it wants to the key, after a dot.
    Frame(String),
    VisualSeq(u64),
    Poster(bool),
    Segment(playback::Segment),
}

#[derive(Deserialize)]
struct Read {
    #[serde(flatten)]
    address: Address,
    revision: u64,
    #[serde(default)]
    pieces: bool,
    /// The still picture on the monitor, to get only what changed since.
    from: Option<String>,
    #[serde(flatten)]
    asset: Asset,
}

impl Read {
    fn current<'a>(&self, s: &'a Session) -> Result<&'a Presentation, String> {
        if s.background || s.revealing || self.revision != s.edition() {
            return Err(STALE.into());
        }
        match &self.asset {
            Asset::Frame(key) if key.split('.').next() == Some(&s.frame_key) => {}
            Asset::Poster(true) => {}
            Asset::VisualSeq(seq) if s.visual.visual_asset(*seq).is_some() => {}
            _ => return Err(STALE.into()),
        }
        s.item.as_ref().ok_or_else(|| STALE.into())
    }
}

impl ScreenHub {
    // A map gesture can advance the picture several times during one
    // fragment read. Authorise the still-current video program itself, as
    // on the receiver. A different Show, pairing, track or stream still
    // invalidates the read, including a replacement at the same file path.
    fn video_asset(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        req: &Read,
        segment: &playback::Segment,
    ) -> Result<Bytes, String> {
        let current = |s: &Session| {
            if s.background
                || s.item.is_none()
                || !(s.approved_at..=s.edition()).contains(&req.revision)
            {
                return Err(STALE.to_owned());
            }
            s.playback
                .visual_stream(segment, req.revision)
                .ok_or_else(|| STALE.to_owned())
        };
        let (stream, presenter) = self.observe(&req.address, |s| {
            Ok((current(s)?, s.playback.video_owner().cloned()))
        })?;
        let authorise =
            || Controller::authorise_presentation(state, &self.campaign, owner, presenter.as_ref());
        drop(authorise()?);
        // The segment reader verifies its approval before and after I/O.
        let data = share::playback_segment(state, &stream, segment.index)?;
        self.check_campaign(state)?;
        let _seats = authorise()?;
        self.observe(&req.address, |s| {
            if !Arc::ptr_eq(&stream, &current(s)?) {
                return Err(STALE.into());
            }
            Ok(data.into())
        })
    }

    fn asset(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        req: &Read,
    ) -> Result<Bytes, String> {
        self.check_campaign(state)?;
        if let Asset::Segment(segment) = &req.asset {
            return self.video_asset(state, owner, req, segment);
        }
        // An unrelated save can change the campaign's read version while
        // the picture and its approval stay identical. Retry a fresh scan.
        for _ in 0..3 {
            if let Some(bytes) = self.picture_asset(state, owner, req)? {
                return Ok(bytes);
            }
        }
        Err(STALE.into())
    }

    fn picture_asset(
        &self,
        state: &AppState,
        owner: Option<&Controller>,
        req: &Read,
    ) -> Result<Option<Bytes>, String> {
        let version = state.version();
        let from = req.from.as_deref().filter(|_| req.pieces);
        let (item, source, image, shown) = self.observe(&req.address, |s| {
            let item = req.current(s)?.clone();
            let shown = from.and_then(|name| s.output.watched(name));
            let image = if let Asset::VisualSeq(seq) = &req.asset {
                Some((s.visual.check(), s.visual.visual_asset(*seq).ok_or(STALE)?))
            } else {
                None
            };
            Ok((item, s.output.source_revision, image, shown))
        })?;
        drop(Controller::authorise_presentation(
            state,
            &self.campaign,
            owner,
            item.owner.as_ref(),
        )?);
        if let Err(error) = item.verify_sources(state) {
            if state.version() != version {
                return Ok(None);
            }
            return Err(error);
        }
        let picture = item.picture.as_ref().ok_or(STALE)?;
        let bytes = match &req.asset {
            Asset::Frame(_) => shown
                .and_then(|shown| picture.change_from(&shown))
                .unwrap_or_else(|| picture.image_for(req.pieces).0),
            Asset::Poster(_) => picture.poster()?.into(),
            Asset::VisualSeq(seq) => {
                let (check, bytes) = image.ok_or(STALE)?;
                if !check.valid(state, &item, *seq) {
                    return Err(STALE.into());
                }
                bytes
            }
            Asset::Segment(_) => return Err(STALE.into()),
        };
        self.check_campaign(state)?;
        let _seats =
            Controller::authorise_presentation(state, &self.campaign, owner, item.owner.as_ref())?;
        self.observe(&req.address, |s| {
            req.current(s)?;
            if state.version() != version || source != s.output.source_revision {
                return Ok(None);
            }
            if req.pieces && matches!(req.asset, Asset::Frame(_)) {
                s.output.watch(picture);
            }
            Ok(Some(bytes))
        })
    }
}

pub(in crate::table) async fn read_asset<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    input: Value,
) -> Result<Bytes, String> {
    // Independent capacity: monitor downloads cannot occupy receiver permits.
    static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    static IMAGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let req: Read = serde_json::from_value(input).map_err(|_| STALE)?;
    crate::table::require_playback(req.address.playback_revision)?;
    let slots = if matches!(req.asset, Asset::VisualSeq(_)) {
        &IMAGES
    } else {
        &READS
    };
    let permit = tokio::time::timeout(WATCH_WAIT, slots.acquire())
        .await
        .map_err(|_| STALE)?
        .map_err(|_| STALE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        hub.asset(&app.state::<AppState>(), owner.as_ref(), &req)
    })
    .await
    .map_err(|_| ENDED)?
}

pub(super) async fn remote_asset<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Result<Response, ApiError> {
    let who = authed(&s, &headers)?;
    who.require_gm()?;
    let owner = Controller::remote(&s, &headers, who)?;
    let bytes = read_asset(s.app.clone(), s.screen.clone(), Some(owner), input)
        .await
        .map_err(|_| ApiError(StatusCode::CONFLICT, STALE.into()))?;
    Ok((
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

#[test]
fn only_new_pointer_samples_can_reuse_a_current_asset_check() {
    let now = Instant::now();
    let mut tv = Session::new(now);
    tv.publish();
    let first = *tv.output.changed.borrow();
    let deadline = now + Duration::from_secs(1);
    tv.output.assets = Some(AssetCheck {
        epoch: 5,
        version: first,
        until: deadline,
    });
    assert!(!tv.output.pointer_only(Some(first), 5, now));
    tv.set_pointer(Some([0.3, 0.6]), now);
    tv.publish();
    assert!(tv.output.pointer_only(Some(first), 5, now));
    assert!(!tv.output.pointer_only(None, 5, now));
    assert!(!tv.output.pointer_only(Some(first), 6, now));
    assert!(!tv.output.pointer_only(Some(first), 5, deadline));
    tv.dimensions = Some([1280, 720]);
    tv.publish();
    assert!(!tv.output.pointer_only(Some(first), 5, now));
}
