//! Independently approved, memory-only displays. A display token is
//! never registered as a seat. Only a GM can change the presentation.
use super::*;
use crate::storage::scenes::{self, Scene};
use axum::http::Uri;
use uuid::Uuid;

mod displays;
mod fog;
mod live_edit;
mod media;
mod pointer;
mod renewal;
mod source_save;
use media::Picture;
pub(in crate::table) use media::library;
pub(super) use media::remote_library;
use pointer::Pointer;
pub(super) use source_save::remote_save;
pub(in crate::table) use source_save::{save_scene_source, source_save_candidate};
#[cfg(test)]
mod tests;
use displays::Displays;

// Target 0 is the GM's group selection. The fixed slots keep the number of
// active presentations, validation jobs and retired credentials bounded.
const MAX_SCREENS: usize = 8;
const PAIR_WINDOW: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_secs(4);
// Leave time for the response before the controller's six-second watchdog.
const SHOW_LIMIT: Duration = Duration::from_secs(5);
const LEASE: Duration = Duration::from_secs(15);
const RECONNECT: Duration = Duration::from_secs(60);
const STALE: &str = "The screen changed. Check its status and try again.";
const ENDED: &str = "The screen session has ended.";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Status,
    Open,
    Cancel,
    Allow,
    Deny,
    Preview,
    Show,
    EditLive,
    ReadLive,
    UpdateLive,
    Pointer,
    CancelShow,
    Page,
    Blank,
    Disconnect,
}

#[derive(Deserialize)]
pub struct Command {
    #[serde(rename = "sceneVersion")]
    scene_version: Option<u32>,
    #[serde(default, rename = "mapAnnotationsV1")]
    map_annotations: bool,
    #[serde(default)]
    moving: bool,
    #[serde(default)]
    fade: bool,
    action: Action,
    target: Option<usize>,
    epoch: Option<String>,
    revision: Option<u64>,
    id: Option<String>,
    message: Option<String>,
    scene: Option<Scene>,
    proof: Option<String>,
    point: Option<[f64; 2]>,
    mark: Option<pointer::Mark>,
    page: Option<u32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Idle,
    Pairing,
    Pending,
    Connected,
    Closing,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    group_revision: u64,
    epoch: String,
    #[serde(flatten)]
    current: Summary,
    screens: Vec<Summary>,
    expired_targets: Vec<usize>,
    phrase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<Preview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    live: Option<Scene>,
    #[serde(skip_serializing_if = "Option::is_none")]
    live_proof: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cancelled_revision: Option<u64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LastPaint {
    revision: u64,
    scene_id: Option<String>,
    variant: Option<String>,
    title: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    fades: bool,
    table_marks: bool,
    motion_frame: bool,
    pairing_revision: u64,
    last_paint: Option<LastPaint>,
    live_eligibility: Option<&'static str>,
    dimensions: Option<[u32; 2]>,
    scene_id: Option<String>,
    variant: Option<String>,
    last_confirmed: Option<String>,
    failed: bool,
    target: usize,
    revision: u64,
    phase: Phase,
    display: &'static str,
    title: Option<String>,
    page: u32,
    pages: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    current: HashMap<usize, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<String>,
    title: String,
    text: String,
    whole_body: bool,
    proof: String,
}

// Capture the requesting seat as well as its identity. Never trust a controller
// id supplied by a client. The host's own Tauri command has no remote seat.
#[derive(Clone)]
pub(in crate::table) struct Controller {
    seats: Players,
    token: String,
    player: String,
    epoch: u64,
}

impl Controller {
    // As in the live command handler, lock the seat before the hub and
    // retain the lock through the transition. Never hold it during disk IO.
    fn authorise(
        &self,
        state: &AppState,
        campaign: &(String, String),
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, Player>>, String> {
        // Check the file even for quick messages. Then check the current seat
        // and in-memory registry in case the host revoked access during IO.
        let devices = state
            .live_devices(&campaign.0, &campaign.1)
            .map_err(|_| "Could not verify GM access.")?;
        let seats = self.seats.lock().map_err(|_| ENDED)?;
        let seat = seats.get(&self.token).ok_or(ENDED)?;
        if seat.gm
            && seat.epoch == self.epoch
            && seat.player_id.as_ref() == Some(&self.player)
            && seat.device.as_ref().is_some_and(|device| {
                devices
                    .identity(&device.fingerprint, &self.player)
                    .is_some_and(|(_, gm)| gm)
                    && state
                        .paired_identity(&device.fingerprint, &self.player)
                        .is_some_and(|(_, gm)| gm)
            })
        {
            Ok(seats)
        } else {
            Err("GM access has been revoked.".to_owned())
        }
    }
}

#[derive(Clone)]
struct Presentation {
    picture: Option<Arc<Picture>>,
    source: Option<String>,
    fingerprint: String,
    owner: Option<Controller>,
    title: String,
    text: String,
}

// Only the public pixel transform is serializable. Its predecessor belongs
// to a particular TV, even when several TVs share the same rendered picture.
#[derive(Serialize)]
struct Motion {
    previous: u64,
    #[serde(flatten)]
    transform: Value,
}

struct Session {
    revealing: bool,
    // Unlike the current paint receipt, this survives a receiver retry
    // and a chain of verified redraws of the same confirmed scene.
    source_confirmed: bool,
    #[cfg(test)]
    last_delivery: Option<(Instant, u64)>,
    fades: bool,
    fade: bool,
    can_scale: bool,
    table_marks: bool,
    dimensions: Option<[u32; 2]>,
    frame_key: String,
    motion: Option<Motion>,
    pointer: Pointer,
    pointer_changed: watch::Sender<()>,
    last_confirmed: Option<String>,
    last_paint: Option<LastPaint>,
    failed: bool,
    changed: watch::Sender<()>,
    revision: u64,
    phase: Phase,
    // The same timer covers both the code entry and the GM's approval.
    deadline: Instant,
    token: Option<String>,
    phrase: Option<String>,
    approved_at: u64,
    last_seen: Instant,
    sent: Option<u64>,
    ack: Option<u64>,
    // An outstanding lease can outlive a Blank or Disconnect command.
    lease: Option<Instant>,
    next_check: Option<Instant>,
    render_due: Option<Instant>,
    expired: bool,
    item: Option<Presentation>,
    page: u32,
    pages: u32,
    retired: Option<(String, u64, &'static str)>,
}

impl Session {
    fn new(now: Instant) -> Self {
        Self {
            revealing: false,
            source_confirmed: false,
            #[cfg(test)]
            last_delivery: None,
            fades: false,
            fade: false,
            can_scale: false,
            table_marks: false,
            dimensions: None,
            frame_key: String::new(),
            motion: None,
            pointer: Pointer::default(),
            pointer_changed: watch::channel(()).0,
            last_confirmed: None,
            last_paint: None,
            failed: false,
            changed: watch::channel(()).0,
            revision: 0,
            phase: Phase::Idle,
            deadline: now,
            token: None,
            phrase: None,
            approved_at: 0,
            last_seen: now,
            sent: None,
            ack: None,
            lease: None,
            next_check: None,
            render_due: None,
            expired: false,
            item: None,
            page: 1,
            pages: 1,
            retired: None,
        }
    }

    fn advance(&mut self) {
        self.revision += 1;
        self.revealing = false;
        self.source_confirmed = false;
        self.motion = None;
        self.fade = false;
        self.pointer = Pointer::default();
        self.frame_key = Uuid::new_v4().to_string();
        self.sent = None;
        self.ack = None;
        self.changed.send_replace(());
    }

    fn clear(&mut self) {
        self.failed = false;
        self.item = None;
        self.next_check = None;
        self.render_due = None;
        self.page = 1;
        self.pages = 1;
        self.advance();
    }

    fn retire(&mut self, reason: &'static str) {
        self.dimensions = None;
        self.can_scale = false;
        self.fades = false;
        self.table_marks = false;
        self.last_confirmed = None;
        self.last_paint = None;
        self.phase = Phase::Idle;
        self.phrase = None;
        self.lease = None;
        self.clear();
        if let Some(token) = self.token.take() {
            self.retired = Some((token, self.revision, reason));
        }
    }

    fn expire(&mut self, now: Instant) {
        self.expire_pointer(now);
        match self.phase {
            Phase::Pending | Phase::Pairing if now >= self.deadline => {
                self.retire("Pairing expired. Ask the GM to connect again.");
            }
            Phase::Closing if now >= self.deadline => {
                self.expired = true;
                self.retire("Screen disconnected.");
            }
            Phase::Connected if now.duration_since(self.last_seen) >= RECONNECT => {
                self.expired = true;
                self.retire("Connection expired. Ask the GM to connect again.");
            }
            Phase::Connected if self.lease.is_some_and(|until| now >= until) => {
                self.lease = None;
                self.expired = true;
                self.clear();
            }
            Phase::Connected if self.render_due.is_some_and(|until| now >= until) => {
                // Repeated failed paints cannot keep the same item alive.
                self.clear();
                self.failed = true;
            }
            _ => {}
        }
    }

    fn summary(&self, target: usize) -> Summary {
        let display = match self.phase {
            Phase::Closing => "clearing",
            _ if self.expired => "expired",
            Phase::Connected if self.ack == Some(self.revision) => {
                if self.item.is_some() {
                    "showing"
                } else {
                    "blank"
                }
            }
            Phase::Connected if self.item.is_some() => "sending",
            Phase::Connected if self.lease.is_some() => "clearing",
            _ => "offline",
        };
        let picture = self.item.as_ref().and_then(|p| p.picture.as_ref());
        Summary {
            fades: self.fades,
            table_marks: self.table_marks,
            motion_frame: picture.is_some_and(|p| p.motion_frame),
            pairing_revision: self.approved_at,
            last_paint: self.last_paint.clone(),
            live_eligibility: picture
                .filter(|_| display == "showing")
                .map(|p| if p.whole_body { "wholeBody" } else { "ready" }),
            dimensions: self.dimensions,
            scene_id: picture.map(|p| p.scene.id.clone()),
            variant: picture.and_then(|p| p.variant()).map(str::to_owned),
            last_confirmed: self.last_confirmed.clone(),
            failed: self.failed,
            target,
            revision: self.revision,
            phase: self.phase,
            display,
            title: self.item.as_ref().map(|p| p.title.clone()),
            page: self.page,
            pages: self.pages,
        }
    }

    fn check(&self, epoch: &str, cmd: &Command) -> Result<(), String> {
        // Blank must be able to interrupt another controller or a slow Show,
        // but an action from an earlier pairing must never affect a new TV.
        let can_blank = matches!(cmd.action, Action::Blank)
            && self.phase == Phase::Connected
            && cmd
                .revision
                .is_some_and(|r| r >= self.approved_at && r <= self.revision);
        if cmd.epoch.as_deref() != Some(epoch)
            || (!can_blank && cmd.revision != Some(self.revision))
        {
            return Err(STALE.into());
        }
        Ok(())
    }

    fn apply(&mut self, action: Action, page: Option<u32>, now: Instant) -> Result<(), String> {
        match (self.phase, action) {
            (Phase::Idle, Action::Open) => {
                self.deadline = now + PAIR_WINDOW;
                self.phase = Phase::Pairing;
                self.expired = false;
                self.advance();
            }
            (Phase::Pairing, Action::Cancel) | (Phase::Pending, Action::Deny | Action::Cancel) => {
                self.retire("Pairing declined. Ask the GM to try again.");
            }
            (Phase::Pending, Action::Allow) => {
                self.phase = Phase::Connected;
                self.phrase = None;
                self.last_seen = now;
                self.advance();
                self.approved_at = self.revision;
            }
            (Phase::Connected, Action::Blank) => self.clear(),
            (Phase::Connected, Action::Disconnect) => {
                self.clear();
                self.phase = Phase::Closing;
                self.deadline = self.lease.unwrap_or(now + LEASE);
            }
            (Phase::Connected, Action::Page)
                if self.item.as_ref().is_some_and(|i| i.picture.is_none()) =>
            {
                self.page = page
                    .filter(|v| (1..=self.pages).contains(v))
                    .ok_or("Page unavailable.")?;
                self.render_due = Some(now + LEASE);
                self.advance();
            }
            _ => return Err(STALE.into()),
        }
        Ok(())
    }
}

pub(in crate::table) struct ScreenHub {
    epoch: String,
    campaign: (String, String),
    // Serialise overlapping edits to different layers of the same picture.
    // Blank, Disconnect and receiver polls never take this lock.
    source_edits: Mutex<()>,
    displays: Mutex<Displays>,
}

impl ScreenHub {
    pub(in crate::table) fn new(state: &AppState) -> Result<Self, String> {
        let meta = state.current_campaign().ok_or(ENDED)?;
        Ok(Self {
            epoch: Uuid::new_v4().to_string(),
            campaign: (meta.id, meta.path),
            source_edits: Mutex::new(()),
            displays: Mutex::new(Displays::new(Instant::now())),
        })
    }

    #[cfg(test)]
    pub(in crate::table) fn delivery_micros(&self) -> Vec<u64> {
        self.displays
            .lock()
            .unwrap()
            .slots
            .iter()
            .filter_map(|s| s.last_delivery.map(|(_, v)| v))
            .collect()
    }

    pub(in crate::table) fn stop(&self) {
        if let Ok(mut displays) = self.displays.lock() {
            displays.stopped = true;
            for s in &mut displays.slots {
                s.retire(CLOSED_MESSAGE);
            }
        }
    }

    fn check_campaign(&self, state: &AppState) -> Result<(), String> {
        if state
            .current_campaign()
            .is_some_and(|c| (c.id, c.path) == self.campaign)
        {
            return Ok(());
        }
        self.stop();
        Err(ENDED.into())
    }

    // No file reads, sleeps or network IO under the screen mutex.
    fn change<T>(
        &self,
        f: impl FnOnce(&mut Displays, Instant) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut displays = self.displays.lock().map_err(|_| ENDED)?;
        let now = Instant::now();
        for screen in &mut displays.slots {
            screen.expire(now);
        }
        f(&mut displays, now)
    }

    fn with_tv<T>(
        &self,
        token: &str,
        f: impl FnOnce(&mut Session, Instant) -> Result<T, String>,
    ) -> Result<T, String> {
        self.change(|displays, now| f(displays.by_token(token)?, now))
    }

    fn command(
        &self,
        state: &AppState,
        owner: Option<Controller>,
        cmd: Command,
        received: Instant,
    ) -> Result<Status, String> {
        self.check_campaign(state)?;
        let version = cmd.scene_version.unwrap_or(1);
        if cmd
            .scene
            .as_ref()
            .is_some_and(|scene| scene.version > version)
        {
            return Err("Update the GM app to present this scene.".into());
        }
        let target = cmd.target.unwrap_or(1);
        if target > MAX_SCREENS {
            return Err("Choose an available screen.".into());
        }
        let check_seat = || {
            owner
                .as_ref()
                .map(|o| o.authorise(state, &self.campaign))
                .transpose()
        };
        if matches!(cmd.action, Action::ReadLive | Action::EditLive) {
            return self.open_live(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::Pointer) {
            let _seat = check_seat()?;
            return self.change(|displays, now| {
                let slots = displays.recipients(&self.epoch, &cmd, target)?;
                let (picture, proof) =
                    self.confirmed_picture(displays, &slots, target, owner.as_ref())?;
                if picture.scene.version > version || picture.whole_body {
                    return Err(STALE.into());
                }
                if cmd.proof.as_ref() != Some(&proof) {
                    return Err(STALE.into());
                }
                if cmd
                    .point
                    .is_some_and(|p| !p.iter().all(|v| (0.0..=1.0).contains(v)))
                {
                    return Err("Choose a point inside the scene.".into());
                }
                if let Some(mark) = &cmd.mark
                    && (!mark.valid()
                        || cmd.point.is_none()
                        || slots.iter().any(|i| !displays.slots[*i].table_marks))
                {
                    return Err("This mark is unavailable on the selected screens.".into());
                }
                for i in slots {
                    displays.slots[i].set_mark(cmd.point, cmd.mark.clone(), now);
                }
                Ok(displays.status(&self.epoch, target))
            });
        }
        let updating = matches!(cmd.action, Action::UpdateLive);
        if !matches!(
            cmd.action,
            Action::Preview | Action::Show | Action::UpdateLive
        ) {
            let version = state.version();
            let disconnect = matches!(cmd.action, Action::Disconnect);
            if matches!(cmd.action, Action::Status) {
                self.refresh_variants(state, false)?;
                self.check_campaign(state)?;
            } else if disconnect {
                self.refresh_variants(state, true)?;
            }
            let _seat = check_seat()?;
            return self.change(|displays, now| {
                if disconnect && version != state.version() {
                    return Err(STALE.into());
                }
                displays.apply(&self.epoch, &cmd, target, now)
            });
        }

        // Reject unrelated updates before spending time rendering, then
        // repeat the same check under the commit lock so Blank always wins.
        let recipients = |displays: &Displays| -> Result<Vec<usize>, String> {
            let slots = displays.recipients(&self.epoch, &cmd, target)?;
            if let Some(id) = &displays.removing
                && (cmd.scene.as_ref().is_some_and(|scene| &scene.id == id)
                    || slots.iter().any(|i| {
                        displays.slots[*i]
                            .item
                            .as_ref()
                            .and_then(|p| p.picture.as_ref())
                            .is_some_and(|p| &p.scene.id == id)
                    }))
            {
                return Err("This scene is being moved to Recently deleted.".into());
            }
            if updating {
                let (picture, proof) =
                    self.confirmed_picture(displays, &slots, target, owner.as_ref())?;
                if picture.scene.version > version
                    || picture.whole_body
                    || cmd.proof.as_ref() != Some(&proof)
                    || cmd.scene.as_ref().is_none_or(|scene| {
                        scene.id != picture.scene.id || scene.version < picture.scene.version
                    })
                {
                    return Err(STALE.into());
                }
            }
            Ok(slots)
        };
        let previous = self.change(|displays, _| {
            let slots = recipients(displays)?;
            if !updating {
                return Ok(None);
            }
            // confirmed_picture checked the same fingerprint on every target.
            // Retain one immutable snapshot for the off-lock source check.
            let item = displays.slots[*slots.first().ok_or(STALE)?]
                .item
                .as_ref()
                .ok_or(STALE)?;
            Ok(Some((
                item.picture.clone().ok_or(STALE)?,
                item.fingerprint.clone(),
                cmd.moving && slots.iter().all(|i| displays.slots[*i].can_scale),
            )))
        })?;
        let version = state.version();
        let mut picture = None;
        let mut data = None;
        let (title, text, whole_body, fingerprint) = match (&cmd.id, &cmd.message, &cmd.scene) {
            (None, None, Some(scene)) => {
                let (frame, whole_body, fingerprint) = if let Some((old, proof, moving)) = previous
                {
                    let result = Picture::prepare_live(state, scene, &old.scene, &proof, moving)?;
                    if result.1 {
                        return Err("A handout would show its whole body. Preview the scene before showing it.".into());
                    }
                    result
                } else {
                    Picture::prepare(state, scene)?
                };
                if matches!(cmd.action, Action::Preview) {
                    data = Some(BASE64_STANDARD.encode(&frame.png));
                }
                picture = Some(Arc::new(frame));
                (scene.name.clone(), String::new(), whole_body, fingerprint)
            }
            (Some(id), None, None) => {
                let h = share::screen_handout(state, id)?;
                (h.title, h.text, h.whole_body, h.fingerprint)
            }
            (None, Some(msg), None) => (
                "Quick message".to_string(),
                share::screen_message(msg)?.to_owned(),
                false,
                format!("{:x}", Sha256::digest(msg.as_bytes())),
            ),
            _ => {
                return Err(
                    "Choose a handout or enter a message of up to 2,000 characters.".into(),
                );
            }
        };
        if !updating {
            self.refresh_variants(state, true)?;
        }
        self.check_campaign(state)?;
        let _seat = check_seat()?;
        self.change(|displays, now| {
            if version != state.version() {
                return Err(STALE.into());
            }
            let slots = recipients(displays)?;
            if picture.as_ref().is_some_and(|p| p.motion_frame)
                && !slots.iter().all(|i| displays.slots[*i].can_scale)
            {
                return Err(STALE.into());
            }
            if !updating {
                // Bind the proof to the precise group, including each TV's current
                // pairing and revision. A single-TV preview cannot be broadcast.
                let audience: Vec<_> = slots
                    .iter()
                    .map(|&i| {
                        let s = &displays.slots[i];
                        (
                            i,
                            s.token.as_ref(),
                            s.revision,
                            cmd.scene.as_ref().and(s.dimensions),
                            displays.last_copy(i, target),
                        )
                    })
                    .collect();
                let binding = serde_json::to_vec(&(
                    &self.epoch,
                    &self.campaign,
                    picture.as_ref().map(|p| &p.digest),
                    displays.removals,
                    target,
                    cmd.revision,
                    audience,
                    owner.as_ref().map(|o| (&o.token, o.epoch, &o.player)),
                    &cmd.id,
                    &fingerprint,
                ))
                .map_err(|e| e.to_string())?;
                let proof = format!("{:x}", Sha256::digest(binding));
                if matches!(cmd.action, Action::Preview) {
                    let mut status = displays.status(&self.epoch, target);
                    let current = slots
                        .iter()
                        .filter_map(|&i| {
                            let slot = &displays.slots[i];
                            let live = slot.item.as_ref()?.picture.as_ref()?;
                            (slot.ack == Some(slot.revision))
                                .then(|| (i + 1, live.thumbnail.clone()))
                        })
                        .collect();
                    status.preview = Some(Preview {
                        current,
                        data,
                        title,
                        text,
                        whole_body,
                        proof,
                    });
                    return Ok(status);
                }
                if cmd.proof.as_ref() != Some(&proof) {
                    return Err(
                        "The source or screen changed. Preview again before showing it.".into(),
                    );
                }
            }
            if now.duration_since(received) >= SHOW_LIMIT {
                return Err("Showing the presentation timed out. Preview it again.".into());
            }
            let item = Presentation {
                picture,
                source: cmd.id.clone(),
                fingerprint,
                owner: owner.clone(),
                title,
                text,
            };
            let fade = cmd.fade
                && !updating
                && item.picture.is_some()
                && slots.iter().all(|i| displays.slots[*i].fades);
            for i in slots {
                displays.slots[i].present(&item, updating, now);
                displays.slots[i].fade = fade;
            }
            Ok(displays.status(&self.epoch, target))
        })
    }
}

pub(in crate::table) async fn control<R: tauri::Runtime>(
    app: AppHandle<R>,
    hub: Arc<ScreenHub>,
    owner: Option<Controller>,
    cmd: Command,
) -> Result<Status, String> {
    let received = Instant::now();
    let update = matches!(cmd.action, Action::UpdateLive);
    let worker = hub.clone();
    let caller = owner.clone();
    let runtime = app.clone();
    let status = tokio::task::spawn_blocking(move || {
        worker.command(&runtime.state::<AppState>(), caller, cmd, received)
    })
    .await
    .map_err(|_| "Could not update the screen.".to_owned())??;
    if !update {
        return Ok(status);
    }
    let confirmed = hub.confirm_update(status, owner.as_ref()).await?;
    // A remote GM may have been revoked while awaiting the TV receipts.
    // Recheck before returning any new private status or continuation proof.
    if let Some(owner) = owner {
        tokio::task::spawn_blocking(move || {
            let state = app.state::<AppState>();
            hub.check_campaign(&state)?;
            owner.authorise(&state, &hub.campaign).map(drop)
        })
        .await
        .map_err(|_| ENDED)??;
    }
    Ok(confirmed)
}

pub(super) async fn remote<R: tauri::Runtime>(
    s: Served<R>,
    headers: &HeaderMap,
    who: Who,
    args: Value,
) -> Result<Json<Value>, ApiError> {
    let owner = Controller::remote(&s, headers, who)?;
    let input = serde_json::from_value(args["input"].clone())
        .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "Invalid screen command.".into()))?;
    let status = control(s.app.clone(), s.screen.clone(), Some(owner), input)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(status)))
}

impl Controller {
    fn remote<R: tauri::Runtime>(
        s: &Served<R>,
        headers: &HeaderMap,
        who: Who,
    ) -> Result<Self, ApiError> {
        Ok(Self {
            seats: s.players.clone(),
            token: bearer(headers).to_owned(),
            epoch: who.epoch,
            player: who.player_id.ok_or_else(|| {
                ApiError(StatusCode::FORBIDDEN, "Pair this GM device first.".into())
            })?,
        })
    }
}

// Keep /screen self-contained and hash the exact module the browser receives.
// The installed app loads the same markup and starts the module with native I/O.
static SCREEN: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    include_str!("../../../web/screen.html").replace(
        "<!-- screen-receiver -->",
        concat!(
            "<script type=\"module\">\n",
            include_str!("../../../web/screen.js"),
            "\nstartScreen(window);\n</script>",
        ),
    )
});

pub(super) fn routes<R: tauri::Runtime>() -> Router<Served<R>> {
    Router::new()
        .route("/screen", get(page))
        .route("/screen/", get(page))
        .route("/api/screen/pair", post(pair::<R>))
        .route("/api/screen/poll", post(poll::<R>))
        .route("/api/screen/frame", post(media::frame::<R>))
        .layer(DefaultBodyLimit::max(1024))
}

async fn page() -> Response {
    static CSP: OnceLock<String> = OnceLock::new();
    let csp = CSP.get_or_init(|| {
        let scripts = inline_hashes(&SCREEN, "<script type=\"module\">", "</script>");
        let styles = inline_hashes(&SCREEN, "<style>", "</style>");
        format!(
            "default-src 'none'; script-src{scripts}; style-src{styles}; \
             connect-src 'self'; img-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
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

#[derive(Deserialize)]
struct Pair {
    code: String,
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
            let (index, screen) = displays
                .slots
                .iter_mut()
                .enumerate()
                .find(|(_, s)| s.phase == Phase::Pairing)
                .ok_or("Pairing is closed. Ask the GM to connect a screen.")?;
            let mut failures = s.failures.lock().map_err(|_| ENDED)?;
            match code_attempt(&mut failures, peer.ip(), req.code == s.code, now) {
                Attempt::Wrong => return Err("Incorrect room code. Check the six digits.".into()),
                Attempt::Locked(_) => {
                    return Err("Too many attempts. Try again in a minute.".into());
                }
                Attempt::Allowed => {}
            }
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
            screen.phase = Phase::Pending;
            screen.advance();
            Ok(json!({"token": token, "phrase": phrase, "target": index + 1}))
        })
        .map_err(|e| ApiError(StatusCode::FORBIDDEN, e))?;
    Ok(private(response))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Poll {
    #[serde(default)]
    leave: bool,
    dimensions: Option<[u32; 2]>,
    #[serde(default)]
    motion: bool,
    #[serde(default)]
    inline_frame: bool,
    #[serde(default)]
    table_marks: bool,
    #[serde(default)]
    fades: bool,
    pointer_seq: Option<u64>,
    failed: Option<u64>,
    ack: Option<u64>,
    pages: u32,
}

impl Session {
    // Count the scan, response and paint towards the polling interval. A
    // 3.5s scan followed by a full 4s wait would miss the TV's 7s deadline.
    fn poll_wait(&self, now: Instant) -> Duration {
        self.next_check
            .map_or(POLL, |due| due.saturating_duration_since(now).min(POLL))
    }

    fn can_redraw(&self) -> bool {
        self.phase == Phase::Connected && self.lease.is_some() && self.source_confirmed
    }

    // Acknowledge only a frame this display was actually sent. A Blank
    // or new item supersedes every outstanding acknowledgement.
    fn acknowledge(&mut self, token: &str, req: &Poll, now: Instant) -> Result<bool, String> {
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
        self.can_scale = req.motion && req.inline_frame;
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
            self.clear();
            self.failed = true;
            return Ok(false);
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
                self.source_confirmed = self.item.is_some();
                self.motion = None;
                self.fade = false;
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

    fn frame(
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
                if let Some(item) = &self.item {
                    // Never send the result of a read that raced a new Show.
                    if verified != Some(revision) {
                        return Err(STALE.into());
                    }
                    // Aborted and resized tabs can leave an older read in flight.
                    self.lease = self.lease.max(Some(started + LEASE));
                    if item.picture.is_some() {
                        json!({"state":"present","revision":revision,"frame":self.frame_key})
                    } else {
                        json!({
                            "state": "present",
                            "revision": revision,
                            "title": item.title,
                            "text": item.text,
                            "page": self.page,
                            "message": item.source.is_none()
                        })
                    }
                } else {
                    json!({"state": "blank", "revision": revision})
                }
            }
            _ => return Err(ENDED.into()),
        };
        self.sent = Some(revision);
        Ok(tv)
    }
}

impl ScreenHub {
    // Let an in-flight save finish its permission checks. Keep the wait
    // inside one request budget, including any preceding long poll.
    async fn wait_for_redraw(&self, token: &str, deadline: Instant) {
        let deadline = tokio::time::Instant::from_std(deadline);
        while let Ok(Some(mut done)) = self.with_tv(token, |s, _| {
            Ok((s.revealing && s.token.as_deref() == Some(token)).then(|| s.changed.subscribe()))
        }) {
            if !matches!(
                tokio::time::timeout_at(deadline, done.changed()).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
    }

    // A conflict can mean Blank, lost access, or a newer redraw. Only a
    // continuing picture can name the last paint the TV may briefly keep.
    // This reply never grants a lease or confirms the abandoned frame.
    async fn stale_picture(&self, token: &str, deadline: Instant) -> Result<Response, ApiError> {
        self.wait_for_redraw(token, deadline).await;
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

    fn refresh(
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
        for _ in 0..3 {
            let checking = Instant::now();
            let version = state.version();
            let candidate = self.with_tv(token, |s, _| {
                if s.revealing {
                    return Err(STALE.into());
                }
                Ok(if s.token.as_deref() == Some(token) {
                    s.item.as_ref().map(|item| (s.revision, item.clone()))
                } else {
                    None
                })
            })?;
            let valid = candidate.as_ref().is_none_or(|(_, item)| {
                item.picture
                    .as_ref()
                    .is_none_or(|p| p.valid(state, &item.fingerprint))
                    && item.source.as_ref().is_none_or(|id| {
                        share::screen_handout(state, id)
                            .is_ok_and(|h| h.fingerprint == item.fingerprint)
                    })
            });
            let seat = candidate
                .as_ref()
                .and_then(|(_, item)| item.owner.as_ref())
                .map(|o| o.authorise(state, &self.campaign))
                .transpose();
            let verified = candidate.as_ref().map(|(rev, _)| *rev);
            // Inline delivery combines this source check with the download.
            // As in media::fetch, recheck the campaign after disk access.
            if req.inline_frame && verified != req.ack {
                self.check_campaign(state)?;
            }
            let result = self.with_tv(token, |s, now| {
                if verified == Some(s.revision) {
                    if s.revealing {
                        return Err(STALE.into());
                    }
                    if version != state.version() {
                        return Err(STALE.to_owned());
                    }
                    if !valid || seat.is_err() {
                        s.clear();
                        s.failed = true;
                    } else {
                        s.next_check = Some(checking + POLL);
                    }
                }
                let mut frame = s.frame(token, verified, started, now)?;
                let mut png = None;
                // Only attach a hint to the validated public frame, and only
                // if this poll says the TV still displays its predecessor.
                if frame.get("frame").is_some() {
                    // Capture the exact bytes under the same revision, lease
                    // and seat checks. A renewal never resends the image.
                    if req.inline_frame && req.ack != Some(s.revision) {
                        png = s
                            .item
                            .as_ref()
                            .and_then(|item| item.picture.as_ref())
                            .map(|picture| picture.png.clone());
                    }
                    if req.fades && s.fade && req.ack != Some(s.revision) {
                        frame["fade"] = json!(true);
                    }
                    if let Some(motion) = &s.motion
                        && req.motion
                        && req.ack == Some(motion.previous)
                    {
                        frame["motion"] = json!(motion);
                    }
                    if req.pointer_seq.is_some() {
                        frame["pointer"] = s.pointer.json();
                    }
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
            let wait = screen.acknowledge(&token, &req, now)?;
            let delay = if wait {
                screen.poll_wait(now).min(screen.pointer_wait(&req, now))
            } else {
                Duration::ZERO
            };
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
    s.screen.wait_for_redraw(&token, redraw_deadline).await;
    if *s.closing.borrow() {
        return Err(ApiError(StatusCode::GONE, CLOSED_MESSAGE.into()));
    }
    if req.pointer_seq.is_some()
        && let Some(pointer) = s
            .screen
            .with_tv(&token, |screen, now| {
                Ok(screen.pointer_reply(&token, &req, now))
            })
            .map_err(unauthorized)?
    {
        return Ok(private(pointer));
    }
    let screen = s.screen.clone();
    let result = tokio::task::spawn_blocking(move || {
        s.screen
            .refresh(&s.app.state::<AppState>(), &token, started, &req)
    })
    .await
    .map_err(|_| poisoned())?;
    match result {
        Ok((frame, png)) => Ok(media::poll_response(frame, png)),
        Err(e) if e == STALE => {
            screen
                .stale_picture(bearer(&headers), redraw_deadline)
                .await
        }
        Err(e) => Err(unauthorized(e)),
    }
}
