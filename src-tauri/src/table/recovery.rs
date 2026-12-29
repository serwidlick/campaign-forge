//! Just enough about a running table to start it again after a crash.
//!
//! While hosting, `table-session.json` in the app's data directory holds the
//! join code, the port, the listing choice, the seated guests and the
//! devices the GM removed. It is not in the campaign folder, which may be
//! synced or shared, and it holds no seat tokens, messages, campaign text or
//! safety state. Paired devices are left out: `campaign.json` lists them.
//!
//! Stopping on purpose deletes it, so finding one means the app or the
//! computer went down while hosting. Whenever it goes, the devices the GM had
//! removed move to `table-removed.json` until that campaign is hosted again:
//! a device that slept through its removal asks to return to any later run.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, watch};

use super::server::Players;

pub const FILE_NAME: &str = "table-session.json";
/// Beside it: devices removed from tables that ended.
const REMOVED_NAME: &str = "table-removed.json";
const VERSION: u32 = 1;
/// A table that went down longer ago than this is not offered again.
const MAX_AGE: chrono::Duration = chrono::Duration::hours(12);
/// Changes within this long are written together.
const COALESCE: Duration = Duration::from_secs(1);
/// The file is refreshed this often with nothing to say, so that its last
/// update tells when the table went down.
const REFRESH: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTable {
    version: u32,
    pub campaign: String,
    /// The table ID that players remember it by.
    pub table: String,
    pub started_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub code: String,
    pub port: u16,
    pub listed: bool,
    pub guests: Vec<SavedGuest>,
    /// Fingerprints of devices the GM took off the table.
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedGuest {
    pub fingerprint: String,
    pub name: String,
    /// Whether they entered the join code, which is what gives a guest the
    /// agreed safety list.
    pub entered_code: bool,
}

fn recent(at: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    now.signed_duration_since(at).abs() <= MAX_AGE
}

/// The table `campaign` was hosting when it went down. `None` when there is
/// no such file, or it is damaged, too old or about another campaign.
pub fn read(file: &Path, campaign: &str, now: DateTime<Utc>) -> Option<SavedTable> {
    read_any(file, now).filter(|saved| saved.campaign == campaign)
}

fn read_any(file: &Path, now: DateTime<Utc>) -> Option<SavedTable> {
    let saved: SavedTable = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let usable = saved.version == VERSION
        && recent(saved.updated_at, now)
        && saved.port != 0
        && saved.code.len() == 6
        && saved.code.bytes().all(|b| b.is_ascii_digit());
    usable.then_some(saved)
}

/// Temp file and rename, so a crash never leaves half a file.
fn write(file: &Path, content: &impl Serialize) -> std::io::Result<()> {
    let dir = file.parent().unwrap_or(file);
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec_pretty(content)?)?;
    // It is there for a power cut, so it has to survive one.
    temp.as_file().sync_all()?;
    temp.persist(file).map_err(|e| e.error)?;
    Ok(())
}

pub fn forget(file: &Path) {
    if let Err(e) = std::fs::remove_file(file)
        && e.kind() != std::io::ErrorKind::NotFound
    {
        eprintln!("table: could not delete {}: {e}", file.display());
    }
}

/// Devices taken off a table that ended.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct SentAway {
    at: DateTime<Utc>,
    devices: Vec<String>,
}

/// By campaign, without those that are too old to matter.
fn sent_away(file: &Path, now: DateTime<Utc>) -> BTreeMap<String, SentAway> {
    let mut all: BTreeMap<String, SentAway> = std::fs::read(file.with_file_name(REMOVED_NAME))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    all.retain(|_, sent| recent(sent.at, now));
    all
}

/// Keeps who was taken off `gone` when its own file is about to go.
fn set_aside(file: &Path, gone: SavedTable, now: DateTime<Utc>) -> std::io::Result<()> {
    let sent = SentAway {
        at: gone.updated_at,
        devices: gone.removed,
    };
    let sent = (!sent.devices.is_empty()).then_some(sent);
    replace_sent_away(file, gone.campaign, sent, now)
}

fn replace_sent_away(
    file: &Path,
    campaign: String,
    sent: Option<SentAway>,
    now: DateTime<Utc>,
) -> std::io::Result<()> {
    let mut all = sent_away(file, now);
    if let Some(sent) = sent {
        all.insert(campaign, sent);
    } else if all.remove(&campaign).is_none() {
        return Ok(());
    }
    let kept = file.with_file_name(REMOVED_NAME);
    if all.is_empty() {
        forget(&kept);
        return Ok(());
    }
    write(&kept, &all)
}

/// The GM would rather not resume `campaign`'s table: it is not offered
/// again. Whoever they had taken off it still does not come back unasked.
pub fn decline(file: &Path, campaign: &str, now: DateTime<Utc>) -> std::io::Result<()> {
    if let Some(gone) = read(file, campaign, now) {
        set_aside(file, gone, now)?;
        forget(file);
    }
    Ok(())
}

/// What a new table for `campaign` starts with: whoever the GM had taken off
/// the one that went down stays off until they join by hand.
pub fn fresh(file: Option<&Path>, campaign: &str, listed: bool, now: DateTime<Utc>) -> Start {
    let removed = file.map_or_else(Vec::new, |file| match read(file, campaign, now) {
        Some(gone) => gone.removed,
        None => sent_away(file, now)
            .remove(campaign)
            .map(|sent| sent.devices)
            .unwrap_or_default(),
    });
    Start {
        listed,
        removed,
        ..Default::default()
    }
}

/// A table for `campaign` is about to take the file over from another
/// campaign's table that went down.
pub fn make_room(file: &Path, campaign: &str, now: DateTime<Utc>) {
    if let Some(other) = read_any(file, now).filter(|saved| saved.campaign != campaign)
        && let Err(e) = set_aside(file, other, now)
    {
        eprintln!("table: could not keep the removed devices: {e}");
    }
}

struct State {
    listed: bool,
    /// Guests of the table that went down who have not come back yet.
    returning: HashMap<String, SavedGuest>,
    removed: BTreeSet<String>,
}

/// Who may come back by themselves, and the file that remembers it. Lock
/// order is `ended`, then the seats, then `state`; the server takes `state`
/// while it holds the seats.
pub struct Recovery {
    file: Option<PathBuf>,
    campaign: String,
    table: String,
    code: String,
    port: u16,
    started_at: DateTime<Utc>,
    players: Players,
    state: Mutex<State>,
    /// Set once hosting stopped on purpose: nothing is written after that.
    /// Held for each whole write, so an older picture never lands last.
    ended: Mutex<bool>,
    failed: AtomicBool,
    dirty: Notify,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a table starts with: nothing, or what one that went down left.
#[derive(Default)]
pub struct Start {
    pub listed: bool,
    pub guests: Vec<SavedGuest>,
    pub removed: Vec<String>,
}

impl Recovery {
    /// `file` is `None` where there is nowhere to keep it. `table` is the ID
    /// that players know this table by.
    pub fn new(
        file: Option<PathBuf>,
        campaign: String,
        table: String,
        code: String,
        port: u16,
        players: Players,
        start: Start,
    ) -> Self {
        let removed: BTreeSet<String> = start.removed.into_iter().collect();
        Self {
            file,
            campaign,
            table,
            code,
            port,
            started_at: Utc::now(),
            players,
            state: Mutex::new(State {
                listed: start.listed,
                returning: start
                    .guests
                    .into_iter()
                    .filter(|g| !removed.contains(&g.fingerprint))
                    .map(|g| (g.fingerprint.clone(), g))
                    .collect(),
                removed,
            }),
            ended: Mutex::new(false),
            failed: AtomicBool::new(false),
            dirty: Notify::new(),
        }
    }

    /// Whether this table could be resumed after a crash right now.
    pub fn is_kept(&self) -> bool {
        self.file.is_some() && !self.failed.load(Ordering::Relaxed)
    }

    /// The GM took this device off the table. The caller writes the file
    /// with [`Recovery::save`] before telling the GM it is done.
    pub fn remove(&self, fingerprint: &str) {
        let mut state = lock(&self.state);
        state.returning.remove(fingerprint);
        state.removed.insert(fingerprint.to_owned());
    }

    pub fn is_removed(&self, fingerprint: &str) -> bool {
        lock(&self.state).removed.contains(fingerprint)
    }

    /// The guest this device was, if it has not come back yet.
    pub fn returning(&self, fingerprint: &str) -> Option<SavedGuest> {
        lock(&self.state).returning.get(fingerprint).cloned()
    }

    /// This device has been given a seat: its entry is spent, and somebody
    /// who was sent away and then joined by hand counts as back.
    pub fn seated(&self, fingerprint: &str) {
        let mut state = lock(&self.state);
        state.returning.remove(fingerprint);
        state.removed.remove(fingerprint);
    }

    pub fn set_listed(&self, listed: bool) {
        lock(&self.state).listed = listed;
        self.touch();
    }

    /// Something worth keeping changed: written within a second.
    pub fn touch(&self) {
        self.dirty.notify_one();
    }

    fn picture(&self) -> SavedTable {
        let seats = lock(&self.players);
        let state = lock(&self.state);
        // Those still to come back first, then whoever holds a seat now. A
        // sleeping phone keeps its seat, so it counts.
        let mut guests: BTreeMap<String, SavedGuest> = state
            .returning
            .iter()
            .map(|(k, g)| (k.clone(), g.clone()))
            .collect();
        for seat in seats.values().filter(|p| p.player_id.is_none()) {
            if let Some(device) = &seat.device {
                guests.insert(
                    device.fingerprint.clone(),
                    SavedGuest {
                        fingerprint: device.fingerprint.clone(),
                        name: seat.name.clone(),
                        entered_code: seat.entered_code,
                    },
                );
            }
        }
        SavedTable {
            version: VERSION,
            campaign: self.campaign.clone(),
            table: self.table.clone(),
            started_at: self.started_at,
            updated_at: Utc::now(),
            code: self.code.clone(),
            port: self.port,
            listed: state.listed,
            guests: guests.into_values().collect(),
            removed: state.removed.iter().cloned().collect(),
        }
    }

    /// Writes the file now. Failing never stops the table: the host panel
    /// says that it can't be resumed.
    pub fn save(&self) {
        let Some(file) = &self.file else { return };
        let ended = lock(&self.ended);
        if *ended {
            return;
        }
        let result = write(file, &self.picture());
        if let Err(e) = &result
            && !self.failed.load(Ordering::Relaxed)
        {
            eprintln!("table: could not write {}: {e}", file.display());
        }
        self.failed.store(result.is_err(), Ordering::Relaxed);
    }

    /// Writes the file for the first time. From then on it says who was taken
    /// off this campaign's table, so the list kept meanwhile can go.
    pub fn begin(&self) {
        self.save();
        let Some(file) = self.file.as_deref().filter(|_| self.is_kept()) else {
            return;
        };
        if let Err(e) = replace_sent_away(file, self.campaign.clone(), None, Utc::now()) {
            eprintln!("table: could not update the removed devices: {e}");
        }
    }

    /// Hosting stopped on purpose: there is nothing to resume. Only who was
    /// taken off the table is kept.
    pub fn end(&self) {
        let mut ended = lock(&self.ended);
        if std::mem::replace(&mut *ended, true) {
            return;
        }
        if let Some(file) = &self.file {
            if let Err(e) = set_aside(file, self.picture(), Utc::now()) {
                eprintln!("table: could not keep the removed devices: {e}");
            }
            forget(file);
        }
    }
}

/// Keeps the file up to date until the table closes.
pub async fn run(recovery: Arc<Recovery>, mut closing: watch::Receiver<bool>) {
    loop {
        tokio::select! {
            _ = closing.changed() => return,
            () = recovery.dirty.notified() => tokio::time::sleep(COALESCE).await,
            () = tokio::time::sleep(REFRESH) => {}
        }
        let recovery = recovery.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || recovery.save()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guest(fingerprint: &str) -> SavedGuest {
        SavedGuest {
            fingerprint: fingerprint.into(),
            name: format!("name of {fingerprint}"),
            entered_code: true,
        }
    }

    fn recovery(file: &Path, start: Start) -> Recovery {
        recovery_of("one", file, start)
    }

    fn recovery_of(campaign: &str, file: &Path, start: Start) -> Recovery {
        Recovery::new(
            Some(file.to_owned()),
            campaign.into(),
            "its table".into(),
            "012345".into(),
            80,
            Players::default(),
            start,
        )
    }

    #[test]
    fn a_table_that_went_down_is_read_back() {
        let dir = tempfile::tempdir().unwrap();
        // The app's data directory may not exist yet.
        let file = dir.path().join("data").join(FILE_NAME);
        let running = recovery(
            &file,
            Start {
                listed: true,
                guests: vec![guest("tam"), guest("bo")],
                removed: vec!["bo".into(), "cy".into()],
            },
        );
        running.save();
        assert!(running.is_kept());
        let saved = read(&file, "one", Utc::now()).unwrap();
        assert_eq!((saved.code.as_str(), saved.port), ("012345", 80));
        assert!(saved.listed);
        assert_eq!(saved.guests, [guest("tam")]);
        assert_eq!(saved.removed, ["bo", "cy"]);
    }

    #[test]
    fn a_damaged_old_or_foreign_file_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let now = Utc::now();
        assert_eq!(read(&file, "one", now), None);
        recovery(&file, Start::default()).save();
        assert!(read(&file, "one", now).is_some());
        assert_eq!(read(&file, "two", now), None);
        let later = now + MAX_AGE + chrono::Duration::minutes(1);
        assert_eq!(read(&file, "one", later), None);
        let text = std::fs::read_to_string(&file).unwrap();
        for bad in [
            String::new(),
            text[..text.len() / 2].to_owned(),
            text.replace("\"version\": 1", "\"version\": 2"),
            text.replace("012345", "12345x"),
            text.replace("\"port\": 80", "\"port\": 0"),
        ] {
            assert_ne!(bad, text);
            std::fs::write(&file, bad).unwrap();
            assert_eq!(read(&file, "one", now), None);
        }
    }

    fn without(device: &str) -> Start {
        Start {
            removed: vec![device.into()],
            ..Default::default()
        }
    }

    #[test]
    fn a_declined_table_is_not_offered_but_keeps_who_was_removed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let kept = dir.path().join(REMOVED_NAME);
        let now = Utc::now();
        recovery(&file, without("bo")).save();
        // Nothing is held in memory, so this is what a restarted app finds.
        decline(&file, "one", now).unwrap();
        assert_eq!(read(&file, "one", now), None);
        assert_eq!(fresh(Some(&file), "one", true, now).removed, ["bo"]);
        assert!(fresh(Some(&file), "two", true, now).removed.is_empty());
        let later = now + MAX_AGE + chrono::Duration::minutes(1);
        assert!(fresh(Some(&file), "one", true, later).removed.is_empty());
        // The next table's own file takes over.
        let next = recovery(&file, fresh(Some(&file), "one", true, now));
        next.begin();
        assert!(!kept.exists());
        assert_eq!(read(&file, "one", now).unwrap().removed, ["bo"]);
        // Stopping on purpose keeps them too, until they have joined by hand.
        next.end();
        assert!(!file.exists());
        assert_eq!(fresh(Some(&file), "one", true, now).removed, ["bo"]);
        let last = recovery(&file, fresh(Some(&file), "one", true, now));
        last.begin();
        last.seated("bo");
        last.end();
        assert!(!kept.exists());
        assert!(fresh(Some(&file), "one", true, now).removed.is_empty());
    }

    #[test]
    fn hosting_another_campaign_keeps_who_was_removed_from_the_first() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let now = Utc::now();
        recovery(&file, without("bo")).save();
        make_room(&file, "two", now);
        let second = recovery_of("two", &file, fresh(Some(&file), "two", true, now));
        second.begin();
        assert!(read(&file, "two", now).unwrap().removed.is_empty());
        second.end();
        assert_eq!(fresh(Some(&file), "one", true, now).removed, ["bo"]);
    }

    #[test]
    fn a_table_is_still_offered_when_its_removed_devices_cannot_be_kept() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let now = Utc::now();
        recovery(&file, without("bo")).save();
        std::fs::create_dir(dir.path().join(REMOVED_NAME)).unwrap();
        assert!(decline(&file, "one", now).is_err());
        assert_eq!(read(&file, "one", now).unwrap().removed, ["bo"]);
    }

    #[test]
    fn ending_on_purpose_deletes_the_file_and_nothing_brings_it_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        let running = recovery(&file, Start::default());
        running.save();
        running.end();
        assert!(!file.exists());
        // A write that was already on its way.
        running.save();
        assert!(!file.exists());
    }

    #[test]
    fn a_file_that_cannot_be_written_says_so_and_recovers() {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("data");
        std::fs::write(&blocked, "a file where the folder should be").unwrap();
        let running = recovery(&blocked.join(FILE_NAME), Start::default());
        running.save();
        assert!(!running.is_kept());
        std::fs::remove_file(&blocked).unwrap();
        running.save();
        assert!(running.is_kept());
    }
}
