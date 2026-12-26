//! The campaign's players and their paired devices, kept in `campaign.json`
//! under `players` so they travel with the folder:
//!
//! ```text
//! players:
//!   - id: 7d1c…            stable; audiences and sheet owners point at it
//!     name: Mira
//!     devices:
//!       - fingerprint: ab12-cd34-ef56-7890-1234
//!         publicKey: <base64 Ed25519>
//!         label: MIRA-LAPTOP
//!         addedAt: 2026-11-04T20:00:00Z
//!     lastSeen: 2026-11-04T20:05:00Z
//!     gm: false              true hands their devices the GM view over the table
//! ```

use serde::{Deserialize, Serialize};

use crate::storage::{AppState, Extra, StorageError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerDevice {
    pub fingerprint: String,
    pub public_key: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub devices: Vec<PlayerDevice>,
    #[serde(default)]
    pub last_seen: Option<String>,
    /// A second GM: their devices get the whole campaign, editable, over
    /// the table instead of the player view (the GM's own laptop downstairs
    /// while the desktop upstairs holds the files).
    #[serde(default)]
    pub gm: bool,
}

/// Authorization only needs the current owner and role of each paired device.
#[derive(Default)]
pub(crate) struct DeviceRegistry(std::collections::HashMap<String, (String, String, bool)>);

impl DeviceRegistry {
    pub(crate) fn from_meta(meta: &crate::storage::CampaignMeta) -> Self {
        let mut registry = Self::default();
        let records = meta
            .extra
            .get("players")
            .and_then(|value| Vec::<PlayerRecord>::deserialize(value).ok())
            .unwrap_or_default();
        for record in records {
            for device in record.devices {
                registry
                    .0
                    .entry(device.fingerprint)
                    .or_insert_with(|| (record.id.clone(), record.name.clone(), record.gm));
            }
        }
        registry
    }

    pub(crate) fn identity(&self, fingerprint: &str, id: &str) -> Option<(String, bool)> {
        let (owner, name, gm) = self.0.get(fingerprint)?;
        (owner == id).then(|| (name.clone(), *gm))
    }
}

/// The registry of the open campaign; empty when none is open.
pub fn load(state: &AppState) -> Vec<PlayerRecord> {
    state
        .current_campaign()
        .and_then(|meta| meta.extra.get("players").cloned())
        .and_then(|v| serde_json::from_value::<Vec<PlayerRecord>>(v).ok())
        .unwrap_or_default()
}

/// The players of a campaign already read from disk.
pub(crate) fn of(meta: &crate::storage::CampaignMeta) -> Vec<PlayerRecord> {
    meta.extra
        .get("players")
        .and_then(|value| Vec::<PlayerRecord>::deserialize(value).ok())
        .unwrap_or_default()
}

/// Read and write the same registry under the storage lock. A join or
/// pairing must never reinstate a GM role that was just revoked.
fn edit<T>(
    state: &AppState,
    change: impl FnOnce(&mut Vec<PlayerRecord>) -> Result<T, StorageError>,
) -> Result<T, StorageError> {
    state
        .edit_campaign(None, None, |meta| {
            let mut players = match meta.extra.get("players") {
                Some(raw) if !raw.is_null() => Vec::<PlayerRecord>::deserialize(raw)?,
                _ => Vec::new(),
            };
            let result = change(&mut players)?;
            let mut patch = Extra::new();
            patch.insert("players".to_owned(), serde_json::to_value(players)?);
            Ok((patch, result))
        })
        .map(|(_, result)| result)
}

#[cfg(test)]
pub fn save(state: &AppState, players: &[PlayerRecord]) -> Result<(), StorageError> {
    edit(state, |registry| {
        *registry = players.to_vec();
        Ok(())
    })
}

pub fn find_by_device<'a>(
    players: &'a [PlayerRecord],
    fingerprint: &str,
) -> Option<&'a PlayerRecord> {
    players
        .iter()
        .find(|p| p.devices.iter().any(|d| d.fingerprint == fingerprint))
}

pub fn find_by_id<'a>(players: &'a [PlayerRecord], id: &str) -> Option<&'a PlayerRecord> {
    players.iter().find(|p| p.id == id)
}

/// The GM adds a player who has no device yet, to record what they know.
/// The id comes from the caller, so a repeated request adds nobody twice.
pub fn add(state: &AppState, id: &str, name: &str) -> Result<PlayerRecord, StorageError> {
    let name = name.trim();
    if !crate::storage::looks_like_uuid(id)
        || name.is_empty()
        || name.chars().count() > 80
        || name.contains(char::is_control)
    {
        return Err(StorageError::InvalidInput("a player needs a name".into()));
    }
    edit(state, |players| {
        if let Some(known) = find_by_id(players, id) {
            return Ok(known.clone());
        }
        if players
            .iter()
            .any(|p| p.name.trim().eq_ignore_ascii_case(name))
        {
            return Err(StorageError::InvalidInput(format!(
                "there is already a player called {name}"
            )));
        }
        let record = PlayerRecord {
            id: id.to_owned(),
            name: name.to_owned(),
            devices: Vec::new(),
            last_seen: None,
            gm: false,
        };
        players.push(record.clone());
        Ok(record)
    })
}

impl PlayerRecord {
    /// Whether a device was ever paired with this player. A name the GM only
    /// wrote down does not keep its owner from joining under it.
    pub fn has_joined(&self) -> bool {
        !self.devices.is_empty() || self.last_seen.is_some()
    }
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Pairs a device with a player: an existing one by id, or a new player with
/// the given name. A device already paired elsewhere moves to this player.
pub fn bind_device(
    state: &AppState,
    player_id: Option<&str>,
    name: &str,
    device: PlayerDevice,
) -> Result<PlayerRecord, StorageError> {
    edit(state, |players| pair(players, player_id, name, device))
}

fn pair(
    players: &mut Vec<PlayerRecord>,
    player_id: Option<&str>,
    name: &str,
    device: PlayerDevice,
) -> Result<PlayerRecord, StorageError> {
    for p in players.iter_mut() {
        p.devices.retain(|d| d.fingerprint != device.fingerprint);
    }
    let device = PlayerDevice {
        added_at: now(),
        ..device
    };
    let record = match player_id.and_then(|id| players.iter_mut().find(|p| p.id == id)) {
        Some(existing) => {
            existing.devices.push(device);
            existing.last_seen = Some(now());
            existing.clone()
        }
        None => {
            let name = name.trim();
            if name.is_empty() {
                return Err(StorageError::InvalidInput("a player needs a name".into()));
            }
            let record = PlayerRecord {
                id: uuid::Uuid::new_v4().to_string(),
                name: name.to_owned(),
                devices: vec![device],
                last_seen: Some(now()),
                gm: false,
            };
            players.push(record.clone());
            record
        }
    };
    Ok(record)
}

/// Records that a known player was at the table just now.
pub fn touch(state: &AppState, player_id: &str) -> Result<(), StorageError> {
    edit(state, |players| {
        let p = players
            .iter_mut()
            .find(|p| p.id == player_id)
            .ok_or_else(|| StorageError::InvalidInput("player is no longer paired".into()))?;
        p.last_seen = Some(now());
        Ok(())
    })
}
