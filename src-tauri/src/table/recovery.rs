//! Just enough about a running table to start it again after a crash.
//!
//! While hosting, `table-session.json` in the app's data directory holds the
//! join code, the port, the listing choice, the seated guests and the
//! devices the GM removed. It is not in the campaign folder, which may be
//! synced or shared, and it holds no seat tokens, messages, campaign text or
//! safety state. Paired devices are left out: `campaign.json` lists them.
//!
//! Stopping on purpose deletes it, so finding one means the app or the
//! computer went down while hosting.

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

/// The table `campaign` was hosting when it went down. `None` when there is
/// no such file, or it is damaged, too old or about another campaign.
pub fn read(file: &Path, campaign: &str, now: DateTime<Utc>) -> Option<SavedTable> {
    let saved: SavedTable = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let age = now.signed_duration_since(saved.updated_at);
    let usable = saved.version == VERSION
        && saved.campaign == campaign
        && age.abs() <= MAX_AGE
        && saved.port != 0
        && saved.code.len() == 6
        && saved.code.bytes().all(|b| b.is_ascii_digit());
    usable.then_some(saved)
}

/// Temp file and rename, so a crash never leaves half a file.
fn write(file: &Path, saved: &SavedTable) -> std::io::Result<()> {
    let dir = file.parent().unwrap_or(file);
    std::fs::create_dir_all(dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    temp.write_all(&serde_json::to_vec_pretty(saved)?)?;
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
    /// `file` is `None` where there is nowhere to keep it.
    pub fn new(
        file: Option<PathBuf>,
        campaign: String,
        code: String,
        port: u16,
        players: Players,
        start: Start,
    ) -> Self {
        let removed: BTreeSet<String> = start.removed.into_iter().collect();
        Self {
            file,
            campaign,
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

    /// Hosting stopped on purpose: there is nothing to resume.
    pub fn end(&self) {
        let mut ended = lock(&self.ended);
        *ended = true;
        if let Some(file) = &self.file {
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
        Recovery::new(
            Some(file.to_owned()),
            "one".into(),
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
