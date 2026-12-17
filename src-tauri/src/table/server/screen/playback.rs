//! Only a reviewed Show may introduce a new source or audience. Receiver
//! reports, playback commands and transfers never renew display permission.
use super::*;
use crate::storage::scenes::{AudioMode, CueEvent, GroupMode, Track, clips};
use std::collections::BTreeMap;

mod commands;
mod groups;
mod program;
mod transition;
pub(super) use commands::{Control, LinkedSounds};
use program::{Program, Voice};
use transition::Pending;

pub(super) const LEAD_MS: u64 = 250;
const MAX_EXTRA_VOICES: usize = 8;

pub(super) fn clock() -> u64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum StatusCode {
    Buffering,
    Ready,
    Playing,
    Paused,
    Stopped,
    Blocked,
    Failed,
    Interrupted,
    Finished,
}

#[derive(Default, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    audio: bool,
    video: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    multi_video: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    audio_playlist: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    audio_groups: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    avc_main31: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    avc_high40: bool,
    #[serde(default)]
    reduced_motion: bool,
}

impl Capabilities {
    // A delayed poll may overlap a new probe. Only send tracks both
    // support, without dropping audio for an unrelated video change.
    fn common(self, other: Self) -> Self {
        Self {
            audio: self.audio && other.audio,
            video: self.video && other.video,
            multi_video: self.multi_video && other.multi_video,
            audio_playlist: self.audio_playlist && other.audio_playlist,
            audio_groups: self.audio_groups && other.audio_groups,
            avc_main31: self.avc_main31 && other.avc_main31,
            avc_high40: self.avc_high40 && other.avc_high40,
            reduced_motion: self.reduced_motion || other.reduced_motion,
        }
    }

    fn supports_video(self, mime: &str) -> bool {
        use clips::AvcProfile;
        !self.reduced_motion
            && match AvcProfile::from_mime(mime) {
                Some(AvcProfile::Baseline) => self.video,
                Some(AvcProfile::Main31) => self.avc_main31,
                Some(AvcProfile::High40) => self.avc_high40,
                None => false,
            }
    }

    // Check both the proposed Show and subsequent receiver polls. An older
    // page can decode a film but only positions its first visual channel.
    fn check_voices(self, voices: &[Voice]) -> Result<(), &'static str> {
        let mut video = false;
        for voice in voices {
            if voice.visual {
                if !self.supports_video(&voice.stream.mime) {
                    return Err(
                        "needs a still poster. Review the first frame or choose another display.",
                    );
                }
                if video && !self.multi_video {
                    return Err(
                        "needs a newer player for multiple videos. Reload the screen or use first frames only.",
                    );
                }
                video = true;
            } else if !self.audio {
                return Err("cannot play this audio. Choose another sound destination.");
            } else if !self.audio_groups && voice.track.group_id.is_some() {
                return Err(
                    "needs a newer player for audio groups. Reload the screen or choose another sound destination.",
                );
            } else if !self.audio_playlist
                && voice.track.group_id.is_none()
                && voice.playlist.is_some_and(|p| p.repeat)
            {
                return Err(
                    "needs a newer player to repeat a playlist. Reload the screen or play the playlist once.",
                );
            }
        }
        Ok(())
    }
}

#[test]
fn a_receiver_must_advertise_the_requested_avc_profile() {
    let cases = clips::AvcProfile::cases();
    for flag in cases.iter().filter_map(|(_, flag)| *flag) {
        let mut report = json!({"audio": false, "video": false});
        report[flag] = json!(true);
        let caps: Capabilities = serde_json::from_value(report).unwrap();
        let reduced = Capabilities {
            reduced_motion: true,
            ..caps
        };
        for &(codec, expected) in &cases {
            let mime = format!(r#"video/mp4; codecs="{codec}""#);
            assert_eq!(
                caps.supports_video(&mime),
                expected == Some(flag),
                "{flag}: {codec}"
            );
            assert!(!caps.supports_video(codec));
            assert!(!caps.common(reduced).supports_video(&mime));
            assert!(!caps.common(Capabilities::default()).supports_video(&mime));
        }
    }
}

#[test]
fn legacy_and_overlapping_receiver_probes_keep_only_common_capabilities() {
    let baseline = r#"video/mp4; codecs="avc1.42C028""#;
    let main = r#"video/mp4; codecs="avc1.4D401F""#;
    let legacy = json!({"audio": true, "video": true, "reducedMotion": false});
    let caps: Capabilities = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(json!(caps), legacy);
    let new_probe = Capabilities {
        audio: true,
        multi_video: true,
        audio_playlist: true,
        audio_groups: true,
        avc_main31: true,
        ..Default::default()
    };
    let common = caps.common(new_probe);
    assert!(common.audio);
    assert!(!common.multi_video);
    assert!(!common.audio_playlist);
    assert!(!common.audio_groups);
    assert_eq!(json!(new_probe)["audioGroups"], true);
    assert_eq!(json!(new_probe)["audioPlaylist"], true);
    assert_eq!(json!(new_probe)["multiVideo"], true);
    assert!(!common.supports_video(baseline));
    assert!(!common.supports_video(main));
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    id: String,
    seq: u64,
    status: StatusCode,
    #[serde(default)]
    failed_links: Vec<String>,
}

#[derive(Deserialize)]
pub(super) struct Receipt {
    #[serde(flatten)]
    capabilities: Capabilities,
    current: Option<Report>,
    pending: Option<Report>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Segment {
    playback_id: String,
    track_id: String,
    pub(super) index: usize,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(super) struct Routing {
    audio_target: usize,
    tracks: BTreeMap<String, Vec<usize>>,
    pub(super) poster: bool,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Calibration {
    volume: f64,
    muted: bool,
    delay_ms: u64,
}

impl Default for Calibration {
    fn default() -> Self {
        Self {
            volume: 1.,
            muted: false,
            delay_ms: 0,
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    #[serde(skip_serializing_if = "Option::is_none")]
    media_show: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    playback: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_playback: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    playback_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    media_capabilities: Option<Capabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    calibration: Option<Calibration>,
}

#[derive(Default)]
pub(super) struct Playback {
    first_revision: u64,
    media_show: Option<String>,
    capabilities: Option<Capabilities>,
    calibration: Calibration,
    current: Option<Program>,
    pending: Option<Pending>,
    tail: Option<(Program, u64)>,
    pub(super) held_video: Option<Arc<HeldVideo>>,
    error: Option<String>,
    generation: u64,
}

// Keep only a proof for the already decoded frame. This snapshot is never
// consulted by find(), so it cannot grant new fragment requests or playback.
pub(super) struct HeldVideo {
    program: Program,
    item: Presentation,
    revision: u64,
    until: Instant,
}

impl HeldVideo {
    fn capture(slot: &Session) -> Option<Arc<Self>> {
        let program = slot.playback.current.as_ref()?;
        if slot.ack != Some(slot.revision)
            || slot.revealing
            || program.interrupted
            || !program.has_video()
        {
            return None;
        }
        Some(Arc::new(Self {
            program: program.clone(),
            item: slot.item.clone()?,
            revision: slot.revision,
            until: slot.lease?,
        }))
    }

    pub(super) fn valid(&self, hub: &ScreenHub, state: &AppState, ack: Option<u64>) -> bool {
        ack == Some(self.revision)
            && Instant::now() < self.until
            && self.program.validate(state, &hub.campaign).is_ok()
            && hub.verify_delivery(state, &self.item).is_ok()
    }
}

impl Playback {
    // A mixer change can overtake a failed fragment. The disposable voice
    // ID still identifies the exact play until that voice is released.
    pub(super) fn failed_visual_links(&self, receipt: Option<&Receipt>) -> Vec<visual::SoundLink> {
        let Some(report) = receipt.and_then(|r| r.current.as_ref()) else {
            return vec![];
        };
        if !(1..=MAX_EXTRA_VOICES).contains(&report.failed_links.len()) {
            return vec![];
        }
        let Some(program) = self
            .current
            .as_ref()
            .filter(|p| p.id == report.id && (1..=p.seq).contains(&report.seq))
        else {
            return vec![];
        };
        program
            .voices
            .iter()
            .filter(|v| report.failed_links.contains(&v.id))
            .filter_map(|v| v.visual_link)
            .collect()
    }

    pub(super) fn output_key(&self) -> (u64, Option<u64>, bool) {
        (
            self.generation,
            self.current.as_ref().map(|p| p.seq),
            self.current.as_ref().is_some_and(|p| p.interrupted),
        )
    }

    pub(super) fn pending_id(&self) -> Option<&str> {
        self.pending.as_ref().map(|p| p.program.id.as_str())
    }

    pub(super) fn failed_switch(&self) -> bool {
        self.error.is_some()
    }

    // Unlike receiver delivery, an observer may only read the current
    // visual tracks. Never prepare the next Show or revive a crossfade.
    fn visible(&self) -> Option<&Program> {
        self.current
            .as_ref()
            .filter(|p| !p.interrupted && p.has_video())
    }

    pub(super) fn video(&self) -> Option<Video> {
        self.visible().cloned().map(Video)
    }

    pub(super) fn has_video(&self) -> bool {
        self.visible().is_some()
    }

    pub(super) fn visual_stream(
        &self,
        request: &Segment,
        revision: u64,
    ) -> Option<Arc<clips::Stream>> {
        if revision < self.first_revision {
            return None;
        }
        let p = self.visible().filter(|p| p.id == request.playback_id)?;
        p.voices
            .iter()
            .find(|v| v.visual && v.id == request.track_id)
            .map(|v| v.stream.clone())
    }

    pub(super) fn video_owner(&self) -> Option<&Controller> {
        self.visible()?.owner.as_ref()
    }

    pub(super) fn switching(&self) -> bool {
        self.pending.is_some()
    }

    /// Called once for a public turn change by the display owner. Pending
    /// proposals and crossfade tails never receive automatic triggers.
    pub(super) fn trigger_turn(&mut self, at: u64) -> bool {
        let Some(program) = &mut self.current else {
            return false;
        };
        if program.stopped
            || program.interrupted
            || program.paused
            || matches!(program.status, StatusCode::Blocked | StatusCode::Stopped)
        {
            return false;
        }
        if !program.trigger_event(CueEvent::Turn, at.max(program.start)) {
            return false;
        }
        program.seq += 1;
        true
    }

    pub(super) fn clear(&mut self) {
        self.media_show = None;
        self.current = None;
        self.tail = None;
        self.held_video = None;
        self.cancel_pending();
        self.error = None;
    }
    pub(super) fn cancel_pending(&mut self) {
        if self.pending.take().is_some() {
            self.generation += 1;
        }
    }
    pub(super) fn binding(&self) -> impl Serialize {
        (self.generation, self.capabilities)
    }
    pub(super) fn needs_update(&self, receipt: Option<&Receipt>, background: bool) -> bool {
        let actual = receipt
            .and_then(|r| r.current.as_ref())
            .map(|p| (&p.id, p.seq));
        let wanted = self
            .current
            .as_ref()
            .filter(|p| !p.interrupted)
            .map(|p| (&p.id, p.seq));
        if background {
            // A hidden receiver can only continue the program it reports.
            // Deliver changes to it immediately, but don't spin on a new
            // Show or proposal it cannot prepare until it is visible.
            return actual.is_some() && actual != wanted;
        }
        let buffering = receipt
            .and_then(|r| r.pending.as_ref())
            .map(|p| (&p.id, p.seq));
        let proposal = self
            .pending
            .as_ref()
            .map(|p| &p.program)
            .filter(|p| !p.voices.is_empty())
            .map(|p| (&p.id, p.seq));
        buffering != proposal || actual != wanted
    }
    pub(super) fn can_send_pointer(&self, receipt: Option<&Receipt>) -> bool {
        self.pending.is_none() && !self.needs_update(receipt, false)
    }
    pub(super) fn wait(&self) -> Option<Duration> {
        if self.pending.is_some() {
            Some(Duration::from_millis(180))
        } else if self.current.is_some() || self.tail.is_some() {
            Some(Duration::from_millis(850))
        } else {
            None
        }
    }
    pub(super) fn observe(&mut self, receipt: Option<&Receipt>, painting: bool) {
        self.capabilities = receipt.map(|r| r.capabilities);
        if let Some(p) = &mut self.pending
            && !p.program.voices.is_empty()
        {
            // A reloaded page loses its buffer. Never count its previous
            // Ready report towards a coordinated cut.
            let report = receipt.and_then(|r| r.pending.as_ref());
            p.program
                .observe(report, p.program.status != StatusCode::Ready);
            if !p.program.compatible(self.capabilities.unwrap_or_default()) {
                p.program.interrupt(StatusCode::Interrupted);
            }
        }
        if let Some(p) = &mut self.current {
            let switching = receipt.and_then(|r| r.pending.as_ref()).is_some_and(|r| {
                r.id == p.id && r.seq.checked_add(1) == Some(p.seq) && r.status == StatusCode::Ready
            });
            p.observe(
                receipt.and_then(|r| r.current.as_ref()),
                painting || switching,
            );
            if receipt.is_none() || !p.compatible(self.capabilities.unwrap_or_default()) {
                p.interrupt(StatusCode::Interrupted);
            }
            if p.interrupted {
                self.tail = None;
            }
        }
    }
    pub(super) fn summary(&self) -> Summary {
        Summary {
            media_show: self.media_show.clone(),
            playback: self.current.as_ref().map(|p| p.summary(self.calibration.delay_ms)),
            pending_playback: self
                .pending
                .as_ref()
                .map(|p| json!({"id":p.program.id,"sceneId":p.program.scene.scene.id,"name":p.item.title,"status":p.program.status})),
            playback_error: self.error.clone(),
            media_capabilities: self.capabilities,
            calibration: self.capabilities.map(|_| self.calibration),
        }
    }
    pub(super) fn attach(
        &mut self,
        frame: &mut Value,
        receipt: Option<&Receipt>,
        held: Option<&Arc<HeldVideo>>,
        now: Instant,
    ) {
        if frame.get("soundTest").is_some() {
            frame["calibration"] = json!(self.calibration);
        }
        // A delayed poll must not inherit another receiver's profile probe.
        let (Some(receipt), Some(latest)) = (receipt, self.capabilities) else {
            return;
        };
        let caps = latest.common(receipt.capabilities);
        if self.current.is_none() && self.pending.is_none() {
            return;
        }
        // The receiver already holds the immutable segment index for the
        // reported sequence. Don't rebuild or send it every poll.
        let manifest = |p: &mut Program, report: Option<&Report>| {
            if p.interrupted || p.voices.is_empty() || !p.compatible(caps) {
                return None;
            }
            p.issued = true;
            let known = report.is_some_and(|r| r.id == p.id && r.seq == p.seq);
            Some(p.manifest(self.calibration, !known))
        };
        let current = self
            .current
            .as_mut()
            .and_then(|p| manifest(p, receipt.current.as_ref()));
        let pending = self
            .pending
            .as_mut()
            .and_then(|p| manifest(&mut p.program, receipt.pending.as_ref()));
        frame["playback"] = json!({
            "nowMs":clock(),
            "current":current,
            "pending":pending,
            "tailId":self.tail.as_ref().filter(|(p,until)|clock()<*until && p.compatible(caps)).map(|(p,_)|&p.id),
        });
        if let Some(held) = held
            && now < held.until
            && self
                .held_video
                .as_ref()
                .is_some_and(|h| Arc::ptr_eq(h, held))
            && current.is_some()
            && held.program.compatible(caps)
        {
            frame["playback"]["holdVideoId"] = json!(held.program.id);
        }
    }

    fn find(&self, id: &str) -> Option<&Program> {
        let caps = self.capabilities?;
        self.current
            .iter()
            .chain(self.pending.iter().map(|p| &p.program))
            .chain(
                self.tail
                    .iter()
                    .filter(|(_, until)| clock() < *until)
                    .map(|(p, _)| p),
            )
            .find(|p| p.id == id && !p.interrupted && p.compatible(caps))
    }
}

/// Build large immutable seek indexes outside the display lock. This never
/// sets issued or participates in a receiver's Ready vote.
pub(super) struct Video(Program);

impl Video {
    pub(super) fn manifest(&self, known: Option<&str>) -> Value {
        self.0.project(
            Calibration {
                muted: true,
                ..Default::default()
            },
            known != Some(&self.0.id),
            true,
        )
    }

    pub(super) fn matches(&self, playback: &Playback) -> bool {
        playback
            .visible()
            .is_some_and(|p| p.id == self.0.id && p.seq == self.0.seq)
    }

    pub(super) fn check(
        &self,
        state: &AppState,
        campaign: &(String, String),
        check_streams: bool,
    ) -> Result<(), String> {
        if let Some(owner) = &self.0.owner {
            drop(owner.authorise(state, campaign)?);
        }
        if check_streams {
            for voice in self.0.voices.iter().filter(|v| v.visual) {
                voice.stream.check(state)?;
            }
        }
        Ok(())
    }
}

/// All routed copies share the full timeline, including silent slots.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Playlist {
    duration_ms: u64,
    repeat: bool,
    // Private identity for continuation across scenes. Never sent to a TV.
    signature: Option<[u8; 32]>,
}

pub(super) struct Plan {
    voices: Vec<Voice>,
    routing: Routing,
    pub(super) proof: String,
}

impl Plan {
    pub(super) fn resolve(
        state: &AppState,
        scene: Option<&Scene>,
        route: &Routing,
    ) -> Result<Option<Self>, String> {
        let Some(scene) = scene.filter(|s| s.has_media()) else {
            return Ok(None);
        };
        scenes::validate(scene)?;
        let mut voices = vec![];
        for t in &scene.tracks {
            if t.video.as_ref().is_some_and(|v| v.hidden) {
                continue;
            }
            if let Some(video) = &t.video {
                if route.poster {
                    continue;
                }
                voices.push(Voice::resolve(state, t.clone(), true)?);
                if !video.audio {
                    continue;
                }
            }
            voices.push(Voice::resolve(
                state,
                groups::effective_track(scene, t),
                false,
            )?);
        }
        if voices.is_empty() {
            return Ok(None);
        }
        // Schedule before routing. Muted and separately routed entries still
        // occupy their slots, even when the group is shuffled.
        groups::schedule(scene, &mut voices);
        let outputs: Vec<_> = voices.iter().map(|v| (&v.id, &v.stream.revision)).collect();
        let proof = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(outputs, route)).map_err(|_| STALE)?)
        );
        Ok(Some(Self {
            voices,
            routing: route.clone(),
            proof,
        }))
    }
    fn for_slot(&self, i: usize) -> Vec<Voice> {
        let target = i + 1;
        self.voices
            .iter()
            .filter(|v| {
                v.visual
                    || (self.routing.audio_target == 0 || self.routing.audio_target == target)
                        && self
                            .routing
                            .tracks
                            .get(&v.track.id)
                            .is_none_or(|route| route.contains(&target))
            })
            .cloned()
            .collect()
    }
    pub(super) fn check_targets(
        &self,
        displays: &Displays,
        slots: &[usize],
        now: Instant,
    ) -> Result<(), String> {
        let selected = |n: usize| n > 0 && slots.contains(&(n - 1));
        if (self.routing.audio_target != 0 && !selected(self.routing.audio_target))
            || self.routing.tracks.iter().any(|(id, out)| {
                out.iter().any(|i| !selected(*i))
                    || !self.voices.iter().any(|v| v.track.id == *id && !v.visual)
            })
        {
            return Err("Review the selected sound destinations again.".into());
        }
        for &i in slots {
            let s = &displays.slots[i];
            let caps = s.playback.capabilities.unwrap_or_default();
            if now.duration_since(s.last_seen) >= LEASE {
                return Err(format!("Reconnect Screen {} before showing media.", i + 1));
            }
            caps.check_voices(&self.for_slot(i))
                .map_err(|reason| format!("Screen {} {reason}", i + 1))?;
        }
        Ok(())
    }
}

impl ScreenHub {
    pub(super) fn media_bytes(
        &self,
        state: &AppState,
        token: &str,
        req: &Segment,
    ) -> Result<Vec<u8>, String> {
        self.check_campaign(state)?;
        let snapshot = |s: &Session, now: Instant| -> Result<_, String> {
            if s.phase != Phase::Connected
                || s.token.as_deref() != Some(token)
                || now.duration_since(s.last_seen) >= LEASE
            {
                return Err(STALE.into());
            }
            let p = s.playback.find(&req.playback_id).ok_or(STALE)?;
            let v = p
                .voices
                .iter()
                .find(|v| v.id == req.track_id && (v.visual || !p.stopped))
                .ok_or(STALE)?;
            Ok((v.stream.clone(), p.owner.clone()))
        };
        let (stream, owner) = self.with_tv(token, |s, now| snapshot(s, now))?;
        let bytes = share::playback_segment(state, &stream, req.index)?;
        self.check_campaign(state)?;
        let _seat = owner
            .as_ref()
            .map(|o| o.authorise(state, &self.campaign))
            .transpose()?;
        self.with_tv(token, |s, now| {
            let (current, _) = snapshot(s, now)?;
            if !Arc::ptr_eq(&stream, &current) {
                return Err(STALE.into());
            }
            Ok(bytes)
        })
    }
}
