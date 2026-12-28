//! Which plugins a seated player is told about: those the GM switched on
//! for everyone or for players only. A GM-only plugin, a plugin that is
//! off, an id this version does not know and anything malformed in the
//! settings are never mentioned to a player's device.

use serde::{Deserialize, Serialize};

use crate::storage::Extra;
use crate::storage::plugins::{BUILT_IN, audience_of};

/// A plugin as a player's device hears of it: enough to show its surface,
/// and nothing about what else exists or who else has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedPlugin {
    pub id: String,
    pub name: String,
}

/// The plugins switched on for players in a campaign with these settings,
/// in the app's own order.
pub fn for_players(extra: &Extra) -> Vec<SharedPlugin> {
    BUILT_IN
        .iter()
        .filter(|p| audience_of(extra, p.id).includes_players())
        .map(|p| SharedPlugin {
            id: p.id.to_owned(),
            name: p.name.to_owned(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::plugins::{CHAT, SETTINGS_KEY};
    use serde_json::{Value, json};

    fn ids(plugins: Value) -> Vec<String> {
        let mut extra = Extra::new();
        extra.insert(SETTINGS_KEY.to_owned(), plugins);
        for_players(&extra).into_iter().map(|p| p.id).collect()
    }

    #[test]
    fn players_hear_only_of_plugins_switched_on_for_them() {
        assert_eq!(ids(json!({"dice-tray": "everyone"})), ["dice-tray"]);
        assert_eq!(ids(json!({"dice-tray": "players"})), ["dice-tray"]);
        assert!(ids(json!({"dice-tray": "gm"})).is_empty());
        assert!(ids(json!({"dice-tray": "off"})).is_empty());
        assert!(ids(json!({})).is_empty());
        assert!(for_players(&Extra::new()).is_empty());
    }

    #[test]
    fn chat_is_listed_for_players_only_when_switched_on_for_them() {
        let listed = |plugins: Option<Value>| {
            let mut extra = Extra::new();
            if let Some(plugins) = plugins {
                extra.insert(SETTINGS_KEY.to_owned(), plugins);
            }
            for_players(&extra).iter().any(|p| p.id == CHAT)
        };
        assert!(!listed(None));
        assert!(!listed(Some(json!({}))));
        assert!(listed(Some(json!({"chat": "everyone"}))));
        assert!(listed(Some(json!({"chat": "players"}))));
        assert!(!listed(Some(json!({"chat": "gm"}))));
        assert!(!listed(Some(json!({"chat": "off"}))));
        assert!(!listed(Some(json!({"chat": "nonsense"}))));
    }

    #[test]
    fn unknown_ids_and_malformed_settings_reach_nobody() {
        assert!(ids(json!({"not-in-this-version": "everyone"})).is_empty());
        assert!(ids(json!({"dice-tray": "EVERYONE"})).is_empty());
        assert!(ids(json!({"dice-tray": ["players"]})).is_empty());
        assert!(ids(json!(["dice-tray"])).is_empty());
        assert!(ids(json!("everyone")).is_empty());
    }

    #[test]
    fn a_player_is_sent_the_id_and_name_only() {
        let mut extra = Extra::new();
        extra.insert(
            SETTINGS_KEY.to_owned(),
            json!({"dice-tray": "everyone", "chat": "gm"}),
        );
        assert_eq!(
            serde_json::to_value(for_players(&extra)).unwrap(),
            json!([{"id": "dice-tray", "name": "Dice tray"}])
        );
    }
}
