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
//!         playerApp: true    the phone app, which never gets the GM view
//!     lastSeen: 2026-11-04T20:05:00Z
//!     gm: false              true hands their devices the GM view over the table
//! ```

use serde::{Deserialize, Serialize};
use serde_json::Value;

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
    /// The phone app, which only has the player view. Its owner can be a GM
    /// on a computer or in a browser, never on this device.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub player_app: bool,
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
    /// Whether this player is a GM anywhere. Not when the phone app is all
    /// they have, even if an older version marked them as one.
    pub fn is_gm(&self) -> bool {
        self.gm && !self.only_player_app()
    }

    fn only_player_app(&self) -> bool {
        !self.devices.is_empty() && self.devices.iter().all(|d| d.player_app)
    }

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

/// Remembers that a paired device is the phone app.
pub fn mark_player_app(state: &AppState, fingerprint: &str) -> Result<(), StorageError> {
    edit(state, |players| {
        for device in players.iter_mut().flat_map(|p| &mut p.devices) {
            device.player_app |= device.fingerprint == fingerprint;
        }
        Ok(())
    })
}

/// The registry without what the host notes down by itself when a device
/// joins. A GM's window is not told of those, and never edits them.
fn without_host_notes(players: &Value) -> Value {
    let mut players = players.clone();
    for player in players.as_array_mut().into_iter().flatten() {
        if let Some(player) = player.as_object_mut() {
            player.remove("lastSeen");
        }
        for device in devices_mut(player) {
            device.remove("playerApp");
        }
    }
    players
}

fn devices_mut(player: &mut Value) -> impl Iterator<Item = &mut serde_json::Map<String, Value>> {
    player
        .get_mut("devices")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
}

/// Whether a GM's edit was based on the players as they are now.
pub(crate) fn same_players(expected: &Value, current: &Value) -> bool {
    without_host_notes(expected) == without_host_notes(current)
}

/// Checks a GM's edit to the players and puts the host's own notes, which
/// the edit may have older copies of, back into it.
pub(crate) fn accept_edit(current: &Value, next: &mut Value) -> Result<(), StorageError> {
    let known = Vec::<PlayerRecord>::deserialize(current).unwrap_or_default();
    for player in next.as_array_mut().into_iter().flatten() {
        let id = player.get("id").and_then(Value::as_str);
        let Some(record) = id.and_then(|id| find_by_id(&known, id)) else {
            continue;
        };
        if let Some(player) = player.as_object_mut() {
            player.insert("lastSeen".into(), serde_json::json!(record.last_seen));
        }
        for device in devices_mut(player) {
            let noted = record.devices.iter().any(|d| {
                d.player_app && device.get("fingerprint") == Some(&Value::from(&*d.fingerprint))
            });
            if noted {
                device.insert("playerApp".into(), true.into());
            }
        }
        let edited = PlayerRecord::deserialize(&*player)?;
        if edited.gm && !record.gm && edited.only_player_app() {
            return Err(StorageError::InvalidInput(format!(
                "{} only uses the phone app, which has no GM view. Pair their computer or browser first.",
                edited.name
            )));
        }
    }
    Ok(())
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
