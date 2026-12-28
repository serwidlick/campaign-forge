//! Browser and installed-screen delivery. A poll, a separate download
//! and a post-decode confirmation must all verify the same live sources.
use super::*;
use axum::http::Uri;

// Keep /screen self-contained and hash the exact module the browser receives.
// The installed app loads the same markup and starts the module with native I/O.
static SCREEN: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    include_str!("../../../../web/screen.html")
        .replace(
            "<!-- screen-receiver -->",
            concat!(
                "<script type=\"module\">\n",
                include_str!("../../../../web/screen.js"),
                "\nstartScreen(window);\n</script>",
            ),
        )
        .replace(
            "import { playbackRevision } from \"./playback-revision.js\";",
            include_str!("../../../../web/playback-revision.js"),
        )
        .replace(
            "import { createDisplay } from \"./screen-display.js\";",
            include_str!("../../../../web/screen-display.js"),
        )
        .replace(
            "import { createVisualCues } from \"./screen-cues.js\";",
            include_str!("../../../../web/screen-cues.js"),
        )
        .replace(
            "import { openPieces, piecesIn, supportsPieces } from \"./screen-pieces.js\";",
            include_str!("../../../../web/screen-pieces.js"),
        )
        .replace(
            "import { screenEffects } from \"./screen-effects.js\";",
            include_str!("../../../../web/screen-effects.js"),
        )
        .replace(
            r#"import visualCatalogue from "../visual-presets.json" with { type: "json" };"#,
            concat!(
                "const visualCatalogue = ",
                include_str!("../../../../visual-presets.json"),
                ";"
            ),
        )
        .replace(
            "import { drawAtmosphere, validRecipe, warmCanvas } from \"./screen-recipes.js\";",
            include_str!("../../../../web/screen-recipes.js"),
        )
        .replace(
            "import { leafColor, particleField } from \"./screen-particles.js\";",
            include_str!("../../../../web/screen-particles.js"),
        )
        // Recipe mist and standalone weather use one copy of the same painter.
        .replace("import { mistTexture } from \"./screen-weather.js\";", "")
        .replace("import { videoPressure } from \"./screen-shaders.js\";", "")
        .replace(
            "import { warmWeather, weatherDrawings } from \"./screen-weather.js\";",
            include_str!("../../../../web/screen-weather.js"),
        )
        .replace(
            "import { createWeatherCanvas } from \"./screen-shaders.js\";",
            include_str!("../../../../web/screen-shaders.js"),
        )
        .replace(
            "import { createSoundTest } from \"./screen-sound.js\";",
            include_str!("../../../../web/screen-sound.js"),
        )
        .replace(
            "import { createPlayback, fitViewport } from \"./screen-playback.js\";",
            include_str!("../../../../web/screen-playback.js"),
        )
        .replace(
            "import { fragmentQueue, openStream } from \"./screen-media-stream.js\";",
            include_str!("../../../../web/screen-media-stream.js"),
        )
        .replace(
            "import { fadeGain, gapSchedule } from \"./playback-gain.js\";",
            include_str!("../../../../web/playback-gain.js"),
        )
        .replace(
            "import { videoFraming } from \"./video-layout.js\";",
            include_str!("../../../../web/video-layout.js"),
        )
        .replace(
            "import { videoProfiles } from \"./video-profiles.js\";",
            include_str!("../../../../web/video-profiles.js"),
        )
});

pub(in crate::table::server) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    // Version every receiver route, including the reads that bypass polling.
    // A previous host cannot accidentally accept a code sent to the new URL.
    let receiver = Router::new()
        .route("/preflight", post(preflight::<R>))
        .route("/pair", post(pair::<R>))
        .route("/poll", post(poll::<R>))
        .route("/frame", post(frame::<R>))
        .route("/segment", post(segment::<R>))
        .route("/media", post(media_segment::<R>));
    Router::new()
        .route("/screen", get(page))
        .route("/screen/", get(page))
        .nest(
            &format!("/api/screen/v{}", crate::table::PLAYBACK_REVISION),
            receiver,
        )
        .route("/api/screen/{action}", post(update_required))
        .route("/api/screen/{revision}/{action}", post(update_required))
        .route(
            &format!("/api/gm/v{}/screen-asset", crate::table::PLAYBACK_REVISION),
            post(observer::remote_asset::<R>),
        )
        .layer(DefaultBodyLimit::max(1024))
}

async fn update_required(uri: Uri) -> Response {
    // A tab left open across an upgrade treats a conflict as a temporary
    // camera redraw. End its poll instead, with no session or picture data.
    if uri.path().ends_with("/poll") {
        return private(json!({
            "state":"closed","revision":null,"reason":crate::table::PLAYBACK_UPDATE
        }));
    }
    ApiError(StatusCode::CONFLICT, crate::table::PLAYBACK_UPDATE.into()).into_response()
}

async fn page() -> Response {
    static CSP: OnceLock<String> = OnceLock::new();
    let csp = CSP.get_or_init(|| {
        let scripts = inline_hashes(&SCREEN, "<script type=\"module\">", "</script>");
        let styles = inline_hashes(&SCREEN, "<style>", "</style>");
        format!(
            "default-src 'none'; script-src{scripts}; style-src{styles}; \
             connect-src 'self'; img-src blob:; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        )
    });
    let mut response = served("text/html; charset=utf-8", SCREEN.as_str(), Some(csp));
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    response
}

fn private(value: Value) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

fn check_origin<R: tauri::Runtime>(
    s: &Served<R>,
    uri: &Uri,
    headers: &HeaderMap,
) -> Result<(), ApiError> {
    if *s.closing.borrow() {
        return Err(ApiError(StatusCode::GONE, CLOSED_MESSAGE.into()));
    }
    // HTTP/2 carries :authority on the URI instead of a Host header.
    let origin = match uri.authority() {
        Some(authority) => authority_origin(s.secure, authority.as_str()),
        None => request_origin(s.secure, headers),
    };
    if origin.is_none_or(|expected| {
        headers
            .get(header::ORIGIN)
            .is_none_or(|v| v.as_bytes() != expected.as_bytes())
    }) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Open the screen address shown by the GM.".into(),
        ));
    }
    Ok(())
}

/// Whether the page was opened at an address only this table can have. A
/// website could point a name of its own at the table and ask from there.
fn known_address(secure: bool, uri: &Uri, headers: &HeaderMap) -> bool {
    let host = match uri.authority() {
        Some(authority) => Some(authority.as_str()),
        None => headers.get(header::HOST).and_then(|v| v.to_str().ok()),
    };
    let Some(url) = host.and_then(|h| reqwest::Url::parse(&format!("http://{h}")).ok()) else {
        return false;
    };
    // A certificate already ties the name to this host.
    secure
        || url.host_str().is_some_and(|name| {
            // Only devices on this network answer for a .local name.
            name.ends_with(".local")
                || name == "localhost"
                || name.trim_matches(['[', ']']).parse::<IpAddr>().is_ok()
        })
}

/// Confirms the protocol before a display sends a room code, and says
/// whether it can ask to join without one.
async fn preflight<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let joinable = check_origin(&s, &uri, &headers).is_ok()
        && known_address(s.secure, &uri, &headers)
        && s.screen
            .change(|displays, _| Ok(displays.joinable(peer.ip())))
            .unwrap_or(false);
    private(json!({
        "playbackRevision": crate::table::PLAYBACK_REVISION,
        "joinable": joinable
    }))
}

#[derive(Deserialize)]
struct Pair {
    /// Absent when somebody pressed Join on the display.
    code: Option<String>,
}

async fn pair<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<Pair>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    s.screen
        .check_campaign(&s.app.state::<AppState>())
        .map_err(|e| ApiError(StatusCode::GONE, e))?;
    let response = s
        .screen
        .change(|displays, now| {
            let Some(index) = displays
                .slots
                .iter()
                .position(|s| s.phase == Phase::Pairing)
            else {
                let busy = displays.slots.iter().any(|s| s.phase == Phase::Pending);
                return Err(if busy {
                    "The GM is connecting another screen. Try again in a moment."
                } else {
                    "Pairing is closed. Ask the GM to connect a screen."
                }
                .into());
            };
            let asked_by = match &req.code {
                Some(code) => {
                    let mut failures = s.failures.lock().map_err(|_| ENDED)?;
                    match code_attempt(&mut failures, peer.ip(), *code == s.code, now) {
                        Attempt::Wrong => {
                            return Err("Incorrect room code. Check the six digits.".into());
                        }
                        Attempt::Locked(_) => {
                            return Err("Too many attempts. Try again in a minute.".into());
                        }
                        Attempt::Allowed => {}
                    }
                    displays.trust(peer.ip());
                    None
                }
                None if known_address(s.secure, &uri, &headers) && displays.may_ask(peer.ip()) => {
                    Some(peer.ip())
                }
                None => return Err("Use the room code to connect this screen.".into()),
            };
            let screen = &mut displays.slots[index];
            let token = Uuid::new_v4().to_string();
            let nonce = Uuid::new_v4();
            let phrase = format!(
                "{} {:04}",
                [
                    "Amber", "Ember", "Willow", "Birch", "Ivy", "Cedar", "Rowan", "Maple"
                ][usize::from(nonce.as_bytes()[0] % 8)],
                nonce.as_u128() % 10000
            );
            screen.token = Some(token.clone());
            screen.phrase = Some(phrase.clone());
            screen.asked_by = asked_by;
            screen.phase = Phase::Pending;
            screen.advance();
            Ok(json!({"token": token, "phrase": phrase, "target": index + 1}))
        })
        .map_err(|e| ApiError(StatusCode::FORBIDDEN, e))?;
    Ok(private(response))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Poll {
    /// Presence acknowledges the shared overlay protocol, even at idle.
    pub(super) visual_seq: Option<u64>,
    pub(super) visual_layers: Option<Vec<u64>>,
    #[serde(default)]
    pub(super) visual_failed: Vec<u64>,
    pub(super) playback: Option<playback::Receipt>,
    pub(super) sound_test: Option<sound_test::Receipt>,
    #[serde(default)]
    pub(super) background: bool,
    #[serde(default)]
    pub(super) leave: bool,
    pub(super) dimensions: Option<[u32; 2]>,
    #[serde(default)]
    pub(super) motion: bool,
    #[serde(default)]
    pub(super) inline_frame: bool,
    #[serde(default)]
    pub(super) table_marks: bool,
    #[serde(default)]
    pub(super) fades: bool,
    /// Presence says that this TV draws tokens itself. Names the pieces it
    /// shows on the picture it acknowledges.
    pub(super) pieces: Option<String>,
    /// The number of the still picture under them, as a change named it.
    pub(super) still: Option<u64>,
    pub(super) pointer_seq: Option<u64>,
    pub(super) countdown_seq: Option<u64>,
    pub(super) failed: Option<u64>,
    pub(super) ack: Option<u64>,
    pub(super) pages: u32,
}

impl Session {
    // Count the scan, response and paint towards the polling interval. A
    // 3.5s scan followed by a full 4s wait would miss the TV's 7s deadline.
    pub(super) fn poll_wait(&self, now: Instant) -> Duration {
        if let Some(wait) = self.playback.wait() {
            return wait;
        }
        if self.sound_test.active() {
            return Duration::from_millis(500);
        }
        self.next_check
            .map_or(POLL, |due| due.saturating_duration_since(now).min(POLL))
    }

    pub(super) fn poll_delay(
        &mut self,
        token: &str,
        req: &Poll,
        now: Instant,
    ) -> Result<Duration, String> {
        // A command between polls has already sent its change notification.
        if !self.acknowledge(token, req, now)?
            || self.countdowns.changed(req)
            || self.visual_changed(req)
            || self.pieces_for(req).is_some()
            || self
                .playback
                .needs_update(req.playback.as_ref(), req.background)
        {
            return Ok(Duration::ZERO);
        }
        Ok(self
            .poll_wait(now)
            .min(self.pointer_wait(req, now))
            .min(self.still_wait(req, now))
            .min(self.visual.receipt_wait()))
    }

    // Acknowledge only a frame this display was actually sent. A Blank
    // or new item supersedes every outstanding acknowledgement.
    pub(super) fn acknowledge(
        &mut self,
        token: &str,
        req: &Poll,
        now: Instant,
    ) -> Result<bool, String> {
        if self.token.as_deref() != Some(token) {
            if self.retired.as_ref().is_some_and(|(t, ..)| t == token) {
                return Ok(false);
            }
            return Err(ENDED.into());
        }
        // An explicit leave confirms the TV has already cleared itself,
        // including when a GM disconnect raced the local exit. A retired
        // token may only read its closed frame, never evict its successor.
        if req.leave {
            self.expired = false;
            self.retire("Screen disconnected.");
            return Ok(false);
        }
        self.last_seen = now;
        let was_background = self.background;
        self.background = req.background;
        self.playback
            .observe(req.playback.as_ref(), req.ack.is_some());
        self.observe_sound(req);
        self.observe_visual(req);
        self.observe_pieces(req, now);
        self.can_scale = req.motion && req.inline_frame;
        self.countdowns.supported = req.countdown_seq.is_some();
        if !self.countdowns.supported && !self.countdowns.clocks.is_empty() {
            self.fail();
            return Ok(false);
        }
        self.fades = req.fades;
        self.table_marks = req.table_marks && req.pointer_seq.is_some();
        if !self.table_marks {
            self.pointer = self.pointer.cursor_only();
        }
        self.dimensions = req
            .dimensions
            .filter(|d| d.iter().all(|x| (1..=32768).contains(x)));
        if self.item.as_ref().is_some_and(|i| i.picture.is_some())
            && (self.dimensions.is_none()
                || (req.failed == Some(self.revision) && self.sent == req.failed))
        {
            self.fail();
            return Ok(false);
        }
        // Hidden screens can report playback and an actual clear, never
        // a new paint. Only an already confirmed source may wait for the
        // foreground without a paint deadline. Its lease still expires.
        if self.background && self.phase == Phase::Connected && self.item.is_some() {
            self.ack = None;
            self.motion = None;
            self.pointer = Pointer::default();
            if self.can_redraw() {
                self.render_due = None;
            }
            if !was_background {
                self.changed.send_replace(());
            }
            return Ok(was_background);
        }
        if req.ack.is_none() && self.phase == Phase::Connected {
            self.ack = None;
            self.motion = None;
            self.pointer = Pointer::default();
            if self.item.is_some() {
                self.render_due.get_or_insert(now + LEASE);
            }
        }
        if req.ack != Some(self.revision) || self.sent != req.ack {
            return Ok(false);
        }
        match self.phase {
            Phase::Closing => {
                self.retire("Screen disconnected.");
                return Ok(false);
            }
            Phase::Connected => {
                if self.ack != req.ack {
                    #[cfg(test)]
                    if let Some((start, elapsed)) = &mut self.last_delivery {
                        *elapsed = now.duration_since(*start).as_micros() as u64;
                    }
                    // The acknowledged poll subscribes to changes only after
                    // this notification, so it still waits for the next frame.
                    self.changed.send_replace(());
                }
                self.ack = req.ack;
                self.playback.held_video = None;
                self.source_confirmed = self.item.is_some();
                // A second observer can still be decoding the new picture.
                // Suppress retransmission to this receiver independently.
                self.last_confirmed = self.item.as_ref().map(|item| item.title.clone());
                let picture = self.item.as_ref().and_then(|item| item.picture.as_ref());
                self.last_paint = Some(LastPaint {
                    revision: self.revision,
                    title: self.last_confirmed.clone(),
                    scene_id: picture.map(|p| p.scene.id.clone()),
                    variant: picture.and_then(|p| p.variant()).map(str::to_owned),
                });
                self.render_due = None;
                self.expired = false;
                if self.item.is_some() {
                    self.pages = if self.item.as_ref().is_some_and(|i| i.picture.is_some()) {
                        1
                    } else {
                        req.pages.clamp(1, 10000)
                    };
                    self.page = self.page.min(self.pages);
                } else {
                    self.lease = None;
                }
            }
            _ => {}
        }
        Ok(true)
    }

    pub(super) fn frame(
        &mut self,
        token: &str,
        verified: Option<u64>,
        started: Instant,
        now: Instant,
    ) -> Result<Value, String> {
        if self.token.as_deref() != Some(token) {
            if let Some((old, revision, reason)) = &self.retired
                && old == token
            {
                return Ok(json!({"state": "closed", "revision": revision, "reason": reason}));
            }
            return Err(ENDED.into());
        }
        if now.duration_since(started) >= LEASE {
            return Err(ENDED.into());
        }
        let revision = self.revision;
        let tv = match self.phase {
            Phase::Pending => json!({"state": "pending", "revision": revision}),
            Phase::Closing => {
                json!({"state": "closed", "revision": revision, "reason": "The GM disconnected this screen."})
            }
            Phase::Connected => {
                if self.item.is_some() {
                    // Never send the result of a read that raced a new Show.
                    if verified != Some(revision) {
                        return Err(STALE.into());
                    }
                    // Aborted and resized tabs can leave an older read in flight.
                    self.lease = self.lease.max(Some(started + LEASE));
                    self.public_frame()
                } else if let Some(sound) = self.sound_test.issue(revision) {
                    json!({"state": "blank", "revision": revision, "soundTest": true, "soundRevision": sound})
                } else {
                    self.public_frame()
                }
            }
            _ => return Err(ENDED.into()),
        };
        self.sent = Some(revision);
        Ok(tv)
    }
}

impl Presentation {
    /// Whether a check of one covers the other.
    fn same_sources(&self, other: &Self) -> bool {
        self.fingerprint == other.fingerprint
            || self
                .picture
                .as_ref()
                .zip(other.picture.as_ref())
                .is_some_and(|(a, b)| a.same_sources(b))
    }

    pub(super) fn verify_sources(&self, state: &AppState) -> Result<(), String> {
        if let Some(picture) = &self.picture
            && !picture.valid(state, &self.fingerprint)
        {
            return Err(STALE.into());
        }
        if let Some(id) = &self.source
            && share::screen_handout(state, id)?.fingerprint != self.fingerprint
        {
            return Err(STALE.into());
        }
        Ok(())
    }
}

impl ScreenHub {
    pub(super) fn with_tv<T>(
        &self,
        token: &str,
        f: impl FnOnce(&mut Session, Instant) -> Result<T, String>,
    ) -> Result<T, String> {
        self.change(|displays, now| f(displays.by_token(token)?, now))
    }

    // Check files outside the display lock. Keep the seat guard alive
    // through the final revision and lease checks under that lock.
    pub(super) fn verify_delivery<'a>(
        &self,
        state: &AppState,
        item: &'a Presentation,
    ) -> Result<Option<SeatGuard<'a>>, String> {
        item.verify_sources(state)?;
        item.owner
            .as_ref()
            .map(|o| o.authorise(state, &self.campaign))
            .transpose()
    }

    // Let an in-flight save finish its permission checks. Keep the wait
    // inside one request budget, including any preceding long poll.
    async fn wait_for_redraw(
        &self,
        token: &str,
        deadline: Instant,
        poll: Option<&Poll>,
    ) -> Option<Value> {
        let deadline = tokio::time::Instant::from_std(deadline);
        while let Ok((reply, wait)) = self.with_tv(token, |s, now| {
            // Only a clear can interrupt a redraw. Never send a positive
            // effect here, including after a failed source verification.
            let reply = poll
                .filter(|_| s.revealing)
                .and_then(|req| s.visual_reply(token, req, now));
            let wait =
                (s.revealing && s.token.as_deref() == Some(token)).then(|| s.changed.subscribe());
            Ok((reply, wait))
        }) {
            if reply.is_some() {
                return reply;
            }
            let Some(mut done) = wait else {
                break;
            };
            if !matches!(
                tokio::time::timeout_at(deadline, done.changed()).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
        None
    }

    // A conflict can mean Blank, lost access, or a newer redraw. Only a
    // continuing picture can name the last paint the TV may briefly keep.
    // This reply never grants a lease or confirms the abandoned frame.
    pub(super) async fn stale_picture(
        &self,
        token: &str,
        deadline: Instant,
        poll: Option<&Poll>,
    ) -> Result<Response, ApiError> {
        if let Some(clear) = self.wait_for_redraw(token, deadline, poll).await {
            return Ok(private(clear));
        }
        if let Some(req) = poll
            && let Ok(Some(kept)) = self.with_tv(token, |s, now| Ok(s.kept_reply(token, req, now)))
        {
            return Ok(private(kept));
        }
        let revision = self.with_tv(token, |s, _| {
            if s.token.as_deref() != Some(token)
                || s.revealing
                || !s.can_redraw()
                || !s.item.as_ref().is_some_and(|item| item.picture.is_some())
            {
                return Ok(None);
            }
            Ok(s.last_paint.as_ref().map(|paint| paint.revision))
        });
        let Ok(Some(revision)) = revision else {
            return Err(ApiError(StatusCode::CONFLICT, STALE.into()));
        };
        Ok((
            StatusCode::CONFLICT,
            private(json!({"retryPicture":revision})),
        )
            .into_response())
    }

    pub(super) fn refresh(
        &self,
        state: &AppState,
        token: &str,
        started: Instant,
        req: &Poll,
    ) -> Result<(Value, Option<Bytes>), String> {
        // A campaign switch retires the token. Return its closed frame so
        // the TV resets to the room-code form even if this host is still up.
        if self.check_campaign(state).is_err() {
            return self.with_tv(token, |s, now| {
                Ok((s.frame(token, None, started, now)?, None))
            });
        }
        // Snapshot under lock. Run the disk and authority checks without
        // blocking Blank. Retry short races in this request. If another scan
        // would exceed the polling interval, ask the TV for a fresh request
        // instead of using up its remaining time on a second slow read.
        let validation = Instant::now();
        self.renew_playback(state, token)?;
        for _ in 0..3 {
            let checking = Instant::now();
            let version = state.version();
            let (candidate, held, visual) = self.with_tv(token, |s, _| {
                if s.revealing {
                    return Err(STALE.into());
                }
                if s.token.as_deref() != Some(token) {
                    return Ok((None, None, s.visual.check()));
                }
                Ok((
                    s.item.as_ref().map(|item| (s.revision, item.clone())),
                    s.playback.held_video.clone(),
                    s.visual.check(),
                ))
            })?;
            // Revalidate the outgoing picture and film before taking the
            // incoming presentation's seat guard. Both may use the same lock.
            let held = held.filter(|h| h.valid(self, state, req.ack));
            let blocked = candidate
                .as_ref()
                .map(|(_, item)| visual.blocked(state, item))
                .unwrap_or_default();
            let approval = match &candidate {
                Some((_, item)) => self.verify_delivery(state, item),
                None => Ok(None),
            };
            let verified = candidate.as_ref().map(|(rev, _)| *rev);
            // Inline delivery combines this source check with the download.
            // As in fetch, recheck the campaign after disk access.
            let mut inline = None;
            if req.inline_frame && verified != req.ack {
                self.check_campaign(state)?;
                inline = candidate
                    .as_ref()
                    .and_then(|(_, item)| item.picture.as_ref())
                    .map(|picture| (picture, picture.image_for(req.pieces.is_some())));
            }
            let result = self.with_tv(token, |s, now| {
                if verified == Some(s.revision) {
                    // A turn or a move replaces the picture under the same
                    // revision. This check was for its predecessor.
                    // A map that moved was drawn from the very same sources.
                    let same = s
                        .item
                        .as_ref()
                        .zip(candidate.as_ref())
                        .is_some_and(|(now, (_, then))| now.same_sources(then));
                    if !same {
                        return Err(STALE.into());
                    }
                    if s.revealing {
                        return Err(STALE.into());
                    }
                    if version != state.version() {
                        return Err(STALE.to_owned());
                    }
                    if approval.is_err() {
                        s.fail();
                    } else {
                        s.output.checked_version = Some(version);
                        s.next_check = Some(checking + POLL);
                    }
                }
                let mut frame = s.frame(token, verified, started, now)?;
                // Withdraw unapproved cards and their linked voices before
                // building the playback manifest for this very same poll.
                if frame.get("frame").is_some() {
                    s.attach_visual(&mut frame, req, &visual, &blocked, checking)?;
                }
                if s.token.as_deref() == Some(token) && s.phase == Phase::Connected {
                    s.playback
                        .attach(&mut frame, req.playback.as_ref(), held.as_ref(), now);
                    if req.background {
                        // The receiver keeps its playback clock running but
                        // requests a fresh picture only on return.
                        frame["background"] = json!(true);
                        return Ok((frame, None));
                    }
                }
                let mut png = None;
                // Only attach a hint to the validated public frame, and only
                // if this poll says the TV still displays its predecessor.
                if frame.get("frame").is_some() {
                    // Capture the exact bytes under the same revision, lease
                    // and seat checks. A renewal never resends the image.
                    if frame.get("playback").is_none()
                        && req.ack != Some(s.revision)
                        && let Some((picture, (bytes, with_pieces))) = &inline
                    {
                        s.sent_picture(picture, *with_pieces);
                        png = Some(bytes.clone());
                    }
                    if let Some(pieces) = s.pieces_for(req) {
                        frame["pieces"] = pieces;
                    }
                    s.attach_overlays(&mut frame, Some(req));
                }
                Ok((frame, png))
            });
            if !matches!(&result, Err(e) if e == STALE)
                || validation.elapsed() + checking.elapsed() >= POLL
            {
                return result;
            }
        }
        Err(STALE.into())
    }
}

/// Acknowledgement and the next request share one round trip. Waiting on
/// the revision wakes the TV immediately on a GM action. A timeout still
/// requires a fresh source check, even when the watcher missed an edit.
async fn poll<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    headers: HeaderMap,
    Json(req): Json<Poll>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    let started = Instant::now();
    let token = bearer(&headers).to_owned();
    let unauthorized = |e| ApiError(StatusCode::UNAUTHORIZED, e);
    let (wait, mut updates, mut pointers) = s
        .screen
        .with_tv(&token, |screen, now| {
            let delay = screen.poll_delay(&token, &req, now)?;
            Ok((
                delay,
                screen.changed.subscribe(),
                screen.pointer_changed.subscribe(),
            ))
        })
        .map_err(unauthorized)?;
    if !wait.is_zero() {
        let mut closed = s.closing.clone();
        tokio::select! {
            _ = closed.changed() => return Ok(private(json!({
                "state": "closed", "revision": req.ack, "reason": CLOSED_MESSAGE
            }))),
            _ = updates.changed() => {},
            _ = pointers.changed(), if req.pointer_seq.is_some() => {},
            _ = tokio::time::sleep(wait) => {}
        }
    }
    let redraw_deadline = started + Duration::from_secs(5);
    let visual = s
        .screen
        .wait_for_redraw(&token, redraw_deadline, Some(&req))
        .await;
    if *s.closing.borrow() {
        return Err(ApiError(StatusCode::GONE, CLOSED_MESSAGE.into()));
    }
    if let Some(visual) = visual {
        return Ok(private(visual));
    }
    let change = s
        .screen
        .with_tv(&token, |screen, now| {
            Ok(screen.still_change(&token, &req, now))
        })
        .map_err(unauthorized)?;
    let changed = match change {
        Some(change) => {
            let revision = req.ack.unwrap_or_default();
            let changed = tokio::task::spawn_blocking(|| change.work_out())
                .await
                .map_err(|_| poisoned())?;
            s.screen
                .with_tv(&token, |screen, now| {
                    let Some(changed) = changed else {
                        screen.send_whole(revision, now);
                        return Ok(None);
                    };
                    Ok(screen.send_change(&req, changed, now))
                })
                .map_err(unauthorized)?
        }
        None => None,
    };
    if (req.pointer_seq.is_some() || req.visual_seq.is_some())
        && let Some(overlay) = s
            .screen
            .with_tv(&token, |screen, now| {
                let overlay = if screen.countdowns.changed(&req) {
                    None
                } else if let Some(visual) = screen.visual_reply(&token, &req, now) {
                    Some(visual)
                } else if screen.visual_changed(&req)
                    || !screen.playback.can_send_pointer(req.playback.as_ref())
                {
                    None
                } else {
                    screen.pointer_reply(&token, &req, now)
                };
                // A turn never waits for the sound or the cue it starts.
                Ok(screen.quick_reply(&token, &req, overlay, changed, now))
            })
            .map_err(unauthorized)?
    {
        return Ok(private(overlay));
    }
    let screen = s.screen.clone();
    let (result, req) = tokio::task::spawn_blocking(move || {
        let result = s
            .screen
            .refresh(&s.app.state::<AppState>(), &token, started, &req);
        (result, req)
    })
    .await
    .map_err(|_| poisoned())?;
    match result {
        Ok((frame, png)) => Ok(poll_response(frame, png)),
        Err(e) if e == STALE => {
            screen
                .stale_picture(bearer(&headers), redraw_deadline, Some(&req))
                .await
        }
        Err(e) => Err(unauthorized(e)),
    }
}

impl ScreenHub {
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
            let (item, image) = self.with_tv(token, |s, now| {
                let item = s
                    .item
                    .clone()
                    .filter(|_| matches(s, now))
                    .ok_or_else(|| STALE.to_owned())?;
                let image = if let Some(seq) = req.visual_seq {
                    if s.background
                        || s.ack != Some(req.revision)
                        || s.visual.visual_asset(seq).is_none()
                    {
                        return Err(STALE.into());
                    }
                    Some((seq, s.visual.check()))
                } else {
                    None
                };
                Ok((item, image))
            })?;
            let picture = item.picture.as_ref().ok_or(STALE)?;
            let approval = self.verify_delivery(state, &item);
            let image_valid = image
                .as_ref()
                .is_none_or(|(seq, check)| check.valid(state, &item, *seq));
            self.check_campaign(state)?;
            // Drawn before taking the lock. A confirmation needs no pixels.
            let (image, with_pieces) = if req.confirm || req.visual_seq.is_some() {
                (Bytes::new(), false)
            } else {
                picture.image_for(req.pieces)
            };
            let bytes = self.with_tv(token, |s, now| {
                if !matches(s, now) {
                    return Err(STALE.into());
                }
                if state.version() != version {
                    return Ok(None);
                }
                if let Some(seq) = req.visual_seq {
                    if approval.is_err()
                        || !image_valid
                        || s.background
                        || s.ack != Some(req.revision)
                    {
                        return Err(STALE.into());
                    }
                    return s
                        .visual
                        .visual_asset(seq)
                        .map(Some)
                        .ok_or_else(|| STALE.into());
                }
                if approval.is_err() {
                    s.fail();
                    return Err(STALE.into());
                }
                // Neither download nor the final, post-decode check grants a lease.
                if !req.confirm {
                    s.sent_picture(picture, with_pieces);
                }
                Ok(Some(image))
            })?;
            if let Some(bytes) = bytes {
                return Ok(bytes);
            }
        }
        Err(STALE.into())
    }
}

#[derive(Deserialize)]
struct Frame {
    frame: String,
    revision: u64,
    #[serde(rename = "visualSeq")]
    visual_seq: Option<u64>,
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    pieces: bool,
}

async fn frame<R: tauri::Runtime>(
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
    let image = req.visual_seq.is_some();
    let screen = s.screen.clone();
    let result = tokio::task::spawn_blocking(move || {
        s.screen.fetch(&s.app.state::<AppState>(), &token, &req)
    })
    .await
    .map_err(|_| poisoned())?;
    match result {
        Ok(_) if confirm => Ok(private(json!({"valid":true}))),
        Ok(bytes) => Ok(png_response(bytes)),
        Err(e) if e == STALE && !image => {
            screen
                .stale_picture(bearer(&headers), redraw_deadline, None)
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Segment {
    revision: u64,
    index: u8,
}

async fn media_segment<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    headers: HeaderMap,
    Json(req): Json<playback::Segment>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    let token = bearer(&headers).to_owned();
    let data = tokio::task::spawn_blocking(move || {
        s.screen
            .media_bytes(&s.app.state::<AppState>(), &token, &req)
    })
    .await
    .map_err(|_| poisoned())?
    .map_err(|_| ApiError(StatusCode::CONFLICT, STALE.into()))?;
    let mut response = (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        data,
    )
        .into_response();
    response
        .headers_mut()
        .insert("x-screen-time", HeaderValue::from(playback::clock()));
    Ok(response)
}

async fn segment<R: tauri::Runtime>(
    State(s): State<Served<R>>,
    uri: Uri,
    headers: HeaderMap,
    Json(req): Json<Segment>,
) -> Result<Response, ApiError> {
    check_origin(&s, &uri, &headers)?;
    s.screen
        .check_campaign(&s.app.state::<AppState>())
        .map_err(|e| ApiError(StatusCode::GONE, e))?;
    let token = bearer(&headers);
    let delay = s
        .screen
        .with_tv(token, |screen, now| {
            screen.sound_segment_delay(token, req.revision, req.index, now)
        })
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    let mut response = (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "audio/mpeg"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Bytes::from_static(include_bytes!("../../../../web/click.mp3")),
    )
        .into_response();
    response
        .headers_mut()
        .insert("x-screen-start", HeaderValue::from(delay));
    Ok(response)
}

// The metadata is exactly the public poll response. The TV still confirms
// its frame key after decoding, before it can replace the previous picture.
fn poll_response(frame: Value, png: Option<Bytes>) -> Response {
    if let Some(bytes) = png {
        let data = frame.to_string();
        // A camera frame can now carry a title. Fetch exposes header
        // bytes as Latin-1, so send Unicode text in the UTF-8 JSON body.
        if data.len() <= 1024
            && data.is_ascii()
            && let Ok(value) = HeaderValue::from_str(&data)
        {
            let mut response = png_response(bytes);
            response.headers_mut().insert("x-screen-frame", value);
            return response;
        }
    }
    private(frame)
}

#[test]
fn camera_frames_with_unicode_cues_use_the_json_body() {
    let frame = json!({"keepVisuals":true,"visual":{"seq":1,"nowMs":1,
        "layers":[{"seq":1,"startMs":1,"endMs":1001,"cue":{"kind":"title","text":"Été à l’aube"}}]}});
    let response = poll_response(frame, Some(Bytes::new()));
    assert!(!response.headers().contains_key("x-screen-frame"));
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
}
