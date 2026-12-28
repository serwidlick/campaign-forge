//! Independently approved, memory-only displays. A display token is
//! never registered as a seat. Only a GM can change the presentation.
use super::*;
use crate::storage::scenes::{self, Scene};
use uuid::Uuid;

mod change;
mod countdown;
mod delivery;
mod displays;
mod fog;
mod live_edit;
mod media;
mod observer;
mod pieces;
mod playback;
mod pointer;
mod renewal;
mod sound_test;
mod source_save;
mod visual;
use delivery::Poll;
pub(super) use delivery::routes;
use media::Picture;
pub(in crate::table) use media::library;
pub(super) use media::remote_library;
pub(super) use observer::remote_watch;
pub(in crate::table) use observer::{Watch, read_asset, watch_screen};
use pieces::{Route, Update};
use pointer::Pointer;
pub(in crate::table) use source_save::{patch_campaign, save_scene_source};
pub(super) use source_save::{remote_patch, remote_save};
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
    PreviewLive,
    EditLive,
    ReadLive,
    RetryPaint,
    UpdateLive,
    BeginTool,
    Countdown,
    Pointer,
    CancelShow,
    Page,
    TestSound,
    Playback,
    StopAudio,
    TriggerVisual,
    ClearVisual,
    Blank,
    Disconnect,
}

#[derive(Deserialize)]
pub struct Command {
    #[serde(rename = "sceneStep")]
    scene_step: Option<share::scene::Step>,
    #[serde(rename = "supersedePlaybackId")]
    supersede_playback_id: Option<String>,
    #[serde(default, rename = "sceneControls")]
    scene_controls: bool,
    #[serde(rename = "reviewProof")]
    review_proof: Option<String>,
    #[serde(default, rename = "sceneChecks")]
    scene_checks: bool,
    #[serde(rename = "presentationId")]
    presentation_id: Option<String>,
    #[serde(flatten)]
    visual: visual::Request,
    #[serde(flatten)]
    editor: scenes::EditorSupport,
    #[serde(default)]
    moving: bool,
    #[serde(default)]
    fade: bool,
    action: Action,
    #[serde(default)]
    routing: playback::Routing,
    playback: Option<playback::Control>,
    target: Option<usize>,
    epoch: Option<String>,
    revision: Option<u64>,
    id: Option<String>,
    message: Option<String>,
    scene: Option<Scene>,
    proof: Option<String>,
    point: Option<[f64; 2]>,
    color: Option<pointer::Color>,
    mark: Option<pointer::Mark>,
    tool: Option<pointer::Tool>,
    timer: Option<pointer::LiveTimer>,
    countdown: Option<countdown::Request>,
    sample: Option<pointer::Sample>,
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
    scene_steps: bool,
    supersede_playback: bool,
    scene_controls: bool,
    scene_checks: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    edit_rejected: Option<share::scene::ItemIssue>,
    now_ms: u64,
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
    tool_proof: Option<String>,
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
    can_advance_day: bool,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    date_labels: HashMap<String, String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    turn_rosters: share::scene::TurnRosters,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    encounter_ids: Vec<String>,
    #[serde(flatten)]
    visual: visual::Summary,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    countdowns: Vec<countdown::Clock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    countdown_seq: Option<u64>,
    #[serde(flatten)]
    playback: playback::Summary,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound_test: Option<sound_test::State>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    background: bool,
    fades: bool,
    table_marks: bool,
    motion_frame: bool,
    pairing_revision: u64,
    last_paint: Option<LastPaint>,
    live_eligibility: Option<live_edit::LiveEligibility>,
    dimensions: Option<[u32; 2]>,
    scene_id: Option<String>,
    variant: Option<String>,
    last_confirmed: Option<String>,
    failed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    retry_paint: bool,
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
    review_required: bool,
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

type SeatGuard<'a> = std::sync::MutexGuard<'a, HashMap<String, Player>>;

impl Controller {
    fn holds_seat(&self, seat: &Player) -> bool {
        seat.gm
            && seat.playback_revision == Some(crate::table::PLAYBACK_REVISION)
            && seat.epoch == self.epoch
            && seat.player_id.as_ref() == Some(&self.player)
    }

    // A GM can act on another GM's presentation. Verify both identities,
    // then keep the shared seat lock through the display commit. Neither
    // disk read can run with the other controller's seat guard held.
    fn authorise_presentation<'a>(
        state: &AppState,
        campaign: &(String, String),
        caller: Option<&'a Self>,
        presenter: Option<&'a Self>,
    ) -> Result<Option<SeatGuard<'a>>, String> {
        if let (Some(_), Some(owner)) = (caller, presenter) {
            drop(owner.authorise(state, campaign)?);
        }
        let seats = caller
            .or(presenter)
            .map(|owner| owner.authorise(state, campaign))
            .transpose()?;
        if let (Some(_), Some(owner), Some(seats)) = (caller, presenter, &seats)
            && !seats.get(&owner.token).is_some_and(|s| owner.holds_seat(s))
        {
            return Err(STALE.into());
        }
        Ok(seats)
    }

    // As in the live command handler, lock the seat before the hub and
    // retain the lock through the transition. Never hold it during disk IO.
    fn authorise(
        &self,
        state: &AppState,
        campaign: &(String, String),
    ) -> Result<SeatGuard<'_>, String> {
        // Check the file even for quick messages. Then check the current seat
        // and in-memory registry in case the host revoked access during IO.
        let devices = state
            .live_devices(&campaign.0, &campaign.1)
            .map_err(|_| "Could not verify GM access.")?;
        let seats = self.seats.lock().map_err(|_| ENDED)?;
        let seat = seats.get(&self.token).ok_or(ENDED)?;
        if self.holds_seat(seat)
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
    occurrence: String,
    // Bind card pixels to Preview → Show independently of the main picture.
    // Redraws and live gestures must never silently approve replacement art.
    card_approvals: Arc<std::collections::BTreeMap<String, String>>,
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
    /// The same picture, as a GM's monitor numbers it.
    #[serde(skip)]
    edition: u64,
    #[serde(flatten)]
    transform: Value,
}

struct Session {
    output: observer::Output,
    countdowns: countdown::State,
    visual: visual::State,
    playback: playback::Playback,
    sound_test: sound_test::SoundTest,
    background: bool,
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
    pieces: pieces::Pieces,
    pointer: Pointer,
    pointer_changed: watch::Sender<()>,
    last_confirmed: Option<String>,
    last_paint: Option<LastPaint>,
    failed: bool,
    changed: watch::Sender<()>,
    // The picture this TV confirms. Turns and moves it draws on that picture
    // count as swaps, and only a GM sees them as new revisions.
    revision: u64,
    swaps: u64,
    phase: Phase,
    // The same timer covers both the code entry and the GM's approval.
    deadline: Instant,
    token: Option<String>,
    phrase: Option<String>,
    /// The device waiting for approval that asked without the room code.
    asked_by: Option<IpAddr>,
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
            output: Default::default(),
            countdowns: Default::default(),
            visual: Default::default(),
            playback: Default::default(),
            sound_test: Default::default(),
            background: false,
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
            pieces: Default::default(),
            pointer: Pointer::default(),
            pointer_changed: watch::channel(()).0,
            last_confirmed: None,
            last_paint: None,
            failed: false,
            changed: watch::channel(()).0,
            revision: 0,
            swaps: 0,
            phase: Phase::Idle,
            deadline: now,
            token: None,
            phrase: None,
            asked_by: None,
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

    /// The revision a GM's commands and monitor work with. It moves on every
    /// visible change, so a tool, an approval or a second press made for the
    /// turn before never applies to this one.
    fn edition(&self) -> u64 {
        self.revision + self.swaps
    }

    fn advance(&mut self) {
        self.advance_frame(None);
    }

    fn advance_frame(&mut self, camera: Option<&share::scene::Geometry>) {
        self.output.advance(camera.is_some());
        if let Some(geometry) = camera {
            self.visual.move_camera(geometry);
        } else {
            self.update_visual(|s| s.visual.advance_picture());
        }
        self.revision = self.edition() + 1;
        self.swaps = 0;
        self.revealing = false;
        self.source_confirmed = false;
        self.motion = None;
        self.fade = false;
        self.pieces = Default::default();
        self.pointer = Pointer::default();
        self.frame_key = Uuid::new_v4().to_string();
        self.sent = None;
        self.ack = None;
        self.changed.send_replace(());
    }

    fn can_redraw(&self) -> bool {
        self.phase == Phase::Connected && self.lease.is_some() && self.source_confirmed
    }

    fn fail(&mut self) {
        self.clear();
        self.failed = true;
    }

    fn clear(&mut self) {
        self.countdowns.clear();
        self.playback.clear();
        self.reset_picture(None);
    }

    fn reset_picture(&mut self, camera: Option<&share::scene::Geometry>) {
        // Cancelling an uncommitted Show only advances the command
        // revision. A real clear or replacement also stops the sound.
        self.sound_test.reset();
        self.failed = false;
        self.item = None;
        self.next_check = None;
        self.render_due = None;
        self.page = 1;
        self.pages = 1;
        self.advance_frame(camera);
    }

    fn retire(&mut self, reason: &'static str) {
        self.countdowns = Default::default();
        self.visual.supported = false;
        self.background = false;
        self.playback = Default::default();
        self.sound_test = Default::default();
        self.dimensions = None;
        self.can_scale = false;
        self.fades = false;
        self.table_marks = false;
        self.last_confirmed = None;
        self.last_paint = None;
        self.phase = Phase::Idle;
        self.phrase = None;
        self.asked_by = None;
        self.lease = None;
        self.clear();
        if let Some(token) = self.token.take() {
            self.retired = Some((token, self.revision, reason));
        }
    }

    fn expire(&mut self, now: Instant) {
        self.update_visual(|s| s.visual.expire(playback::clock()));
        self.expire_pointer(now);
        self.sound_test.expire(now, self.ack == Some(self.revision));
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
                self.fail();
            }
            _ => {}
        }
    }

    fn summary(&self, target: usize) -> Summary {
        let display = match self.phase {
            Phase::Closing => "clearing",
            _ if self.expired => "expired",
            // A sound test changes the command revision but leaves the
            // confirmed blank picture in place while waiting for its poll.
            Phase::Connected if self.sound_test.active() => "blank",
            Phase::Connected if self.background && self.can_redraw() && self.item.is_some() => {
                "background"
            }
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
            visual: self.visual_summary(),
            encounter_ids: picture
                .into_iter()
                .flat_map(|p| &p.scene.items)
                .filter(|layer| {
                    !layer.hidden && matches!(layer.kind.as_str(), "battle" | "initiative")
                })
                .filter_map(|layer| layer.source_id.clone())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect(),
            date_labels: picture.map(|p| p.date_labels.clone()).unwrap_or_default(),
            turn_rosters: picture.map(|p| p.turn_rosters.clone()).unwrap_or_default(),
            can_advance_day: picture.is_some_and(|p| p.can_advance_day),
            countdowns: self.countdowns.clocks.clone(),
            countdown_seq: (!self.countdowns.clocks.is_empty()).then_some(self.countdowns.seq),
            sound_test: self.sound_test.state,
            background: self.background,
            playback: self.playback.summary(),
            fades: self.fades,
            table_marks: self.table_marks,
            motion_frame: picture.is_some_and(|p| p.motion_frame),
            pairing_revision: self.approved_at,
            last_paint: self.painted(),
            live_eligibility: picture
                .filter(|_| display == "showing")
                .map(|p| p.live_eligibility()),
            dimensions: self.dimensions,
            scene_id: picture.map(|p| p.scene.id.clone()),
            variant: picture.and_then(|p| p.variant()).map(str::to_owned),
            last_confirmed: self.last_confirmed.clone(),
            failed: self.failed,
            retry_paint: self.can_retry_paint(),
            target,
            revision: self.edition(),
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
                .is_some_and(|r| r >= self.approved_at && r <= self.edition());
        if cmd.epoch.as_deref() != Some(epoch)
            || (!can_blank && cmd.revision != Some(self.edition()))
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
            (Phase::Pending, Action::Deny) if self.asked_by.is_some() => {
                self.retire("The GM turned this screen down. To try again, use the room code.");
            }
            (Phase::Pairing, Action::Cancel) | (Phase::Pending, Action::Deny | Action::Cancel) => {
                self.retire("Pairing declined. Ask the GM to try again.");
            }
            (Phase::Pending, Action::Allow) => {
                self.phase = Phase::Connected;
                self.phrase = None;
                self.asked_by = None;
                self.last_seen = now;
                self.advance();
                self.approved_at = self.revision;
            }
            (Phase::Connected, Action::Blank) => {
                // A test has no picture lease. Preserve the original deadline
                // for an unconfirmed stop, never for further segment access.
                if let Some(until) = self.sound_test.clear_deadline() {
                    self.lease = Some(until);
                }
                self.clear();
            }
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
    /// Whether the GM is waiting for a screen, for the network announcement.
    connecting: watch::Sender<bool>,
}

impl ScreenHub {
    pub(in crate::table) fn new(state: &AppState) -> Result<Self, String> {
        let meta = state.current_campaign().ok_or(ENDED)?;
        Ok(Self {
            epoch: Uuid::new_v4().to_string(),
            campaign: (meta.id, meta.path),
            source_edits: Mutex::new(()),
            displays: Mutex::new(Displays::new(Instant::now())),
            connecting: watch::channel(false).0,
        })
    }

    /// Whether the GM is waiting for a screen to connect.
    pub(in crate::table) fn connecting(&self) -> watch::Receiver<bool> {
        self.connecting.subscribe()
    }

    /// Ends what has run out of time, when no screen or GM asks for anything.
    pub(in crate::table) fn expire(&self) {
        let _ = self.change(|_, _| Ok(()));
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
                s.publish();
            }
            self.connecting.send_replace(false);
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
        displays.expire_pending(now);
        displays.expire_tools(now);
        let result = f(&mut displays, now);
        // A Show, capability change or split can invalidate other members
        // of a tool group. Clear those marks before publishing any output.
        displays.expire_tools(now);
        // Publish once, after the command and any automatic expiry or
        // receiver-triggered change have committed under the same lock.
        for screen in &mut displays.slots {
            screen.publish();
        }
        let connecting = displays.connecting();
        self.connecting
            .send_if_modified(|was| std::mem::replace(was, connecting) != connecting);
        result
    }

    fn command(
        &self,
        state: &AppState,
        owner: Option<Controller>,
        mut cmd: Command,
        received: Instant,
    ) -> Result<Status, String> {
        self.check_campaign(state)?;
        let target = cmd.target.ok_or("Choose an available screen.")?;
        if target > MAX_SCREENS {
            return Err("Choose an available screen.".into());
        }
        if cmd.scene_step.is_some()
            && (!matches!(cmd.action, Action::UpdateLive)
                || !cmd.scene_controls
                || cmd.moving
                || cmd.review_proof.is_some()
                || cmd.scene.is_none())
        {
            return Err(STALE.into());
        }
        if cmd.supersede_playback_id.is_some()
            && !matches!(cmd.action, Action::Preview | Action::Show)
        {
            return Err(STALE.into());
        }
        let check_seat = || {
            owner
                .as_ref()
                .map(|o| o.authorise(state, &self.campaign))
                .transpose()
        };
        if matches!(
            cmd.action,
            Action::ReadLive | Action::EditLive | Action::BeginTool
        ) {
            return self.open_live(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::RetryPaint) {
            return self.retry_paint(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::Playback | Action::StopAudio) {
            return self.control_playback(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::TriggerVisual | Action::ClearVisual) {
            return self.control_visual(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::Countdown) {
            return self.control_countdown(state, owner.as_ref(), &cmd, target);
        }
        if matches!(cmd.action, Action::Pointer) {
            return self.update_pointer(state, &cmd, target, owner.as_ref());
        }
        let inspecting = matches!(cmd.action, Action::PreviewLive);
        let updating = inspecting || matches!(cmd.action, Action::UpdateLive);
        let scoped = inspecting || (updating && cmd.scene_controls);
        if !updating
            && cmd.routing.poster
            && let Some(scene) = &mut cmd.scene
        {
            if scene.visible_videos().next().is_none() {
                return Err("Select a visible video to use a poster.".into());
            }
            scene.still = true;
        }
        if !matches!(
            cmd.action,
            Action::Preview | Action::Show | Action::PreviewLive | Action::UpdateLive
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
                if matches!(cmd.action, Action::TestSound)
                    && now.saturating_duration_since(received) >= SHOW_LIMIT
                {
                    return Err("The sound test timed out. Try again.".into());
                }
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
            if cmd.scene.as_ref().is_some_and(countdown::visible)
                && slots
                    .iter()
                    .any(|i| !displays.slots[*i].countdowns.supported)
            {
                return Err("Update the selected screens to show a saved countdown.".into());
            }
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
                let picture = self.live_picture(displays, &slots, target, owner.as_ref(), &cmd)?;
                if cmd.scene.as_ref().is_none_or(|scene| {
                    scene.id != picture.scene.id
                        || scene.version < picture.scene.version
                        || scene.visual_cues != picture.scene.visual_cues
                        || scene.visual_cue_groups != picture.scene.visual_cue_groups
                        || scene.tracks != picture.scene.tracks
                        || scene.audio_groups != picture.scene.audio_groups
                        || scene.master != picture.scene.master
                        || scene.crossfade_ms != picture.scene.crossfade_ms
                }) {
                    return Err(STALE.into());
                }
            }
            Ok(slots)
        };
        let version = state.version();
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
                slots
                    .iter()
                    .all(|i| displays.slots[*i].checked_picture(version)),
                slots.iter().all(|i| displays.slots[*i].takes_changes()),
                slots.iter().any(|i| displays.slots[*i].visual.highlights()),
                slots
                    .iter()
                    .all(|i| displays.slots[*i].output.checked_version == Some(version)),
            )))
        })?;
        let plan = if updating {
            None
        } else {
            playback::Plan::resolve(state, cmd.scene.as_ref(), &cmd.routing)?
        };
        let mut picture = None;
        let mut change = None;
        // The GM goes on at once after these. Anything else, like a hidden
        // layer, only counts as done when the TV shows it.
        let mut quick = false;
        let mut public_turn_changed = false;
        // Drawn from sources that a check has covered already.
        let mut from_check = false;
        let mut data = None;
        let card_approvals = Arc::new(
            cmd.scene
                .as_ref()
                .filter(|_| !updating)
                .map(|scene| share::scene::visual::visual_approvals(state, scene))
                .unwrap_or_default(),
        );
        let (title, text, whole_body, fingerprint) = match (&cmd.id, &cmd.message, &cmd.scene) {
            (None, None, Some(scene)) => {
                let (frame, whole_body, fingerprint) = if let Some((
                    old,
                    proof,
                    moving,
                    checked,
                    takes_changes,
                    lit,
                    same_version,
                )) = previous
                {
                    if cmd.scene_step.is_some() {
                        if &old.scene != scene {
                            return Err(STALE.into());
                        }
                    } else if scoped {
                        change = Some(change::classify(&old.scene, scene).ok_or(
                            "This edit changes the layout. Preview the scene and choose Show.",
                        )?);
                        if cmd.moving && change != Some(change::Change::Camera) {
                            return Err(STALE.into());
                        }
                    }
                    // Every turn of this picture is already laid out. Only
                    // its sources need a check, and not again within the
                    // few seconds that a TV's own check covers.
                    let turn = cmd
                        .scene_step
                        .as_ref()
                        .and_then(|step| old.stepped(step))
                        .filter(|_| checked || old.valid(state, &proof));
                    // A dragged map, a counter or the next day needs no new
                    // check either. Each TV still makes its own before it gets
                    // a change, every few seconds. Something new on the screen
                    // always gets a full render.
                    let steps = cmd.scene_step.is_some();
                    let kind = change::classify(&old.scene, scene).filter(|_| !steps);
                    let camera = kind == Some(change::Change::Camera);
                    quick = steps || kind.is_some_and(|kind| kind != change::Change::Review);
                    let follows = takes_changes && !inspecting && !(lit && camera);
                    let again = (follows
                        && same_version
                        && turn.is_none()
                        && (steps || camera || kind == Some(change::Change::Value)))
                    .then(|| old.again(state, scene, cmd.scene_step.as_ref()))
                    .flatten();
                    from_check = turn.is_some() || again.is_some();
                    let prepared = match (turn, again) {
                        (Some(turn), _) => Ok((turn, old.whole_body, proof.clone())),
                        (None, Some(again)) => {
                            let fingerprint = again.approved_sources.clone();
                            Ok((again, old.whole_body, fingerprint))
                        }
                        (None, None) => Picture::prepare_live(
                            state,
                            scene,
                            &old,
                            &proof,
                            // A TV that changes its own picture needs every pixel.
                            moving && !follows,
                            cmd.scene_step.as_ref(),
                        ),
                    };
                    let result = match prepared {
                        Ok(frame) => frame,
                        Err(share::scene::RenderError::Rejected(issue)) if cmd.scene_checks => {
                            // No slot has changed yet. Only let the GM continue
                            // editing a still-approved, still-confirmed picture.
                            if !old.valid(state, &proof) {
                                return Err(STALE.into());
                            }
                            self.check_campaign(state)?;
                            let _seat = check_seat()?;
                            return self.change(|displays, now| {
                                if version != state.version()
                                    || now.duration_since(received) >= SHOW_LIMIT
                                {
                                    return Err(STALE.into());
                                }
                                let slots = recipients(displays)?;
                                if slots.iter().any(|&i| {
                                    displays.slots[i]
                                        .item
                                        .as_ref()
                                        .is_none_or(|item| item.fingerprint != proof)
                                }) {
                                    return Err(STALE.into());
                                }
                                let mut status = displays.status(&self.epoch, target);
                                status.live_proof.clone_from(&cmd.proof);
                                status.edit_rejected = Some(issue);
                                Ok(status)
                            });
                        }
                        Err(err) => return Err(err.into()),
                    };
                    public_turn_changed = cmd.scene_step.is_some()
                        && result.0.active_turn.is_some()
                        && result.0.active_turn != old.active_turn;
                    if result.1 {
                        return Err("A handout would show its whole body. Preview the scene before showing it.".into());
                    }
                    result
                } else {
                    Picture::prepare(state, scene)?
                };
                if inspecting || matches!(cmd.action, Action::Preview) {
                    data = Some(BASE64_STANDARD.encode(frame.png()));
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
        if matches!(cmd.action, Action::Preview) {
            // Draw the small copies of the current pictures before the lock.
            let live = self.change(|displays, _| {
                let live = |s: &Session| s.item.as_ref()?.picture.clone();
                Ok(displays.slots.iter().filter_map(live).collect::<Vec<_>>())
            })?;
            for picture in live {
                picture.thumbnail();
            }
        }
        let pieces = picture
            .as_deref()
            .filter(|_| scoped && cmd.scene_step.is_some())
            .map(|picture| self.pack_pieces(picture))
            .unwrap_or_default();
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
            let review_required = picture.as_ref().is_some_and(|p| p.review_required);
            // Bind the approved player image to this exact live grant. A clock
            // started by a second GM cannot be silently lost during a hide.
            if inspecting
                || change == Some(change::Change::Review)
                || cmd.review_proof.is_some() && scoped
            {
                let clocks: Vec<_> = slots
                    .iter()
                    .map(|&i| {
                        let state = &displays.slots[i].countdowns;
                        (state.seq, &state.clocks)
                    })
                    .collect();
                let binding = serde_json::to_vec(&(
                    "previewLive",
                    &cmd.proof,
                    picture.as_ref().map(|p| &p.digest),
                    &fingerprint,
                    clocks,
                ))
                .map_err(|e| e.to_string())?;
                let proof = format!("{:x}", Sha256::digest(binding));
                if inspecting {
                    let mut status = displays.status(&self.epoch, target);
                    status.preview = Some(Preview {
                        current: HashMap::new(),
                        data,
                        title,
                        text,
                        whole_body,
                        proof,
                        review_required,
                    });
                    return Ok(status);
                }
                if cmd.review_proof.as_ref() != Some(&proof) {
                    return Err("The live picture changed. Preview this change again.".into());
                }
            }
            if !updating {
                if let Some(plan) = &plan {
                    plan.check_targets(displays, &slots, now)?;
                }
                // Bind the proof to the precise group, including each TV's current
                // pairing and revision. A single-TV preview cannot be broadcast.
                let audience: Vec<_> = slots
                    .iter()
                    .map(|&i| {
                        let s = &displays.slots[i];
                        (
                            i,
                            s.token.as_ref(),
                            s.edition(),
                            cmd.scene.as_ref().and(s.dimensions),
                            displays.last_copy(i, target),
                            (s.countdowns.seq, &s.countdowns.clocks),
                            s.playback.binding(),
                        )
                    })
                    .collect();
                let binding = serde_json::to_vec(&(
                    &self.epoch,
                    &self.campaign,
                    picture.as_ref().map(|p| &p.digest),
                    displays.removals,
                    &cmd.supersede_playback_id,
                    review_required,
                    target,
                    cmd.revision,
                    audience,
                    owner.as_ref().map(|o| (&o.token, o.epoch, &o.player)),
                    &cmd.id,
                    &fingerprint,
                    card_approvals.as_ref(),
                    plan.as_ref().map(|plan| &plan.proof),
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
                                .then(|| (i + 1, live.thumbnail().to_owned()))
                        })
                        .collect();
                    status.preview = Some(Preview {
                        review_required,
                        current,
                        data,
                        title,
                        text,
                        whole_body,
                        proof,
                    });
                    return Ok(status);
                }
                displays.check_switch(&slots, target, cmd.supersede_playback_id.as_deref())?;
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
                occurrence: Uuid::new_v4().to_string(),
                card_approvals,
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
            if let Some(plan) = plan {
                displays.stage_playback(
                    &slots,
                    target,
                    item,
                    plan,
                    cmd.proof.as_deref().ok_or(STALE)?,
                    now,
                )?;
                return Ok(displays.status(&self.epoch, target));
            }
            let mut item = item;
            let mut cue_at = None;
            let timer = if updating && cmd.timer.is_some() {
                self.carry_timer(displays, &slots, owner.as_ref(), &cmd, &item)
            } else {
                None
            };
            for i in slots {
                if !updating {
                    displays.slots[i].playback.clear();
                } else {
                    // A shared Edit live may update independent Shows. Keep
                    // each audience separate even if their pixels now agree.
                    item.occurrence = displays.live_occurrence(i, target)?;
                    item.card_approvals = displays.slots[i]
                        .item
                        .as_ref()
                        .ok_or(STALE)?
                        .card_approvals
                        .clone();
                }
                let slot = &mut displays.slots[i];
                if updating {
                    let update = Update {
                        fresh: pieces.get(i).and_then(Option::as_ref),
                        live: true,
                        keep_visuals: scoped,
                        confirm: !quick,
                    };
                    // The next press can rely on the check made for this one.
                    let read_at = item.picture.as_ref().map(|p| p.approved.version());
                    slot.output.checked_version = match slot.update_picture(&item, &update, now) {
                        Route::Pieces => from_check.then_some(version),
                        Route::Change => read_at.filter(|at| *at == version),
                        Route::Whole => None,
                    };
                } else {
                    slot.present_frame(&item, false, scoped, now);
                    slot.fade = fade;
                }
                if public_turn_changed {
                    slot.trigger_turn(&mut cue_at);
                }
            }
            if let Some(timer) = timer {
                displays.restore_timer(timer);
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
    crate::table::require_playback(cmd.editor.playback_revision)?;
    let received = Instant::now();
    let update = matches!(cmd.action, Action::UpdateLive);
    let scoped = cmd.scene_controls;
    let timer = cmd.timer.clone();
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
    let confirmed = if status.edit_rejected.is_some() {
        // A rejected draft never issued a frame or changed the timer.
        status
    } else {
        hub.confirm_update(status, owner.as_ref(), timer.as_ref(), scoped)
            .await?
    };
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
    let input: Command = serde_json::from_value(args["input"].clone())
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
