//! Plugins: optional features a GM switches on per campaign, each for one
//! audience. The plugins themselves are built into the app and listed in
//! [`BUILT_IN`]; nothing is loaded from disk or the network.
//!
//! The settings live in `campaign.json` under `plugins`, as an object of
//! plugin id to audience:
//!
//! ```json
//! "plugins": { "dice-tray": "everyone" }
//! ```
//!
//! Reading is strict: only a known audience word switches a plugin on, so a
//! typo or a damaged file can never widen who gets one. Every plugin is
//! off until the GM switches it on, chat included. Writing changes one
//! entry and leaves the rest alone, including ids this version does not
//! know (a newer version's plugins survive an older one).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::error::StorageError;
use super::model::Extra;

/// The key in `campaign.json` that holds the settings.
pub const SETTINGS_KEY: &str = "plugins";

/// Who a plugin is switched on for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Audience {
    #[default]
    Off,
    Everyone,
    Gm,
    Players,
}

impl Audience {
    fn parse(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "off" => Some(Self::Off),
            "everyone" => Some(Self::Everyone),
            "gm" => Some(Self::Gm),
            "players" => Some(Self::Players),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Everyone => "everyone",
            Self::Gm => "gm",
            Self::Players => "players",
        }
    }

    pub fn includes_players(self) -> bool {
        matches!(self, Self::Everyone | Self::Players)
    }

    pub fn includes_gm(self) -> bool {
        matches!(self, Self::Everyone | Self::Gm)
    }
}

/// A plugin built into the app. The id is stable: it is what the campaign
/// file and the table protocol name the plugin by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Plugin {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
}

/// The chat plugin's id: the switch for the table's messages
/// (`table/server/messages.rs`, governed by `table/share/chat.rs`).
pub const CHAT: &str = "chat";

/// The theory board's id: the switch for players reading and editing it
/// (`storage/theories.rs`, governed by `table/share/theories.rs`).
pub const THEORIES: &str = "theories";

/// The party stash's id (`storage/stash.rs`, governed for players by
/// `table/share/stash.rs`).
pub const PARTY_STASH: &str = "party-stash";

/// Every plugin this version of the app has.
pub const BUILT_IN: &[Plugin] = &[
    Plugin {
        id: "dice-tray",
        name: "Dice tray",
        description: "A tray of dice to roll on your own device. Rolls stay with whoever made them.",
    },
    Plugin {
        id: CHAT,
        name: "Chat",
        description: "Messages at the table: one conversation for everyone and private ones between two people, opened from the bubbles. Kept for the session only, never saved.",
    },
    Plugin {
        id: THEORIES,
        name: "Theories",
        description: "A board where players pin what they know, write what they suspect and connect the two. Everyone at the table can edit it; the GM can read it.",
    },
    Plugin {
        id: PARTY_STASH,
        name: "Party stash",
        description: "Loot and coins you prepare, offer and hand out. Players take what you offer onto their own character sheet.",
    },
];

pub fn find(id: &str) -> Option<&'static Plugin> {
    BUILT_IN.iter().find(|p| p.id == id)
}

/// A plugin and who it is switched on for in the open campaign: a row of
/// the GM's Plugins screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSetting {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub audience: Audience,
}

/// Who `id` is switched on for. Anything but a known audience word for a
/// known plugin, under a well-formed `plugins` object, is off.
pub fn audience_of(extra: &Extra, id: &str) -> Audience {
    if find(id).is_none() {
        return Audience::Off;
    }
    extra
        .get(SETTINGS_KEY)
        .and_then(Value::as_object)
        .and_then(|settings| settings.get(id))
        .and_then(Audience::parse)
        .unwrap_or_default()
}

/// Every built-in plugin with its audience in this campaign.
pub fn list(extra: &Extra) -> Vec<PluginSetting> {
    BUILT_IN
        .iter()
        .map(|p| PluginSetting {
            id: p.id,
            name: p.name,
            description: p.description,
            audience: audience_of(extra, p.id),
        })
        .collect()
}

/// The campaign patch that sets one plugin's audience, keeping every other
/// entry as it is on disk.
pub fn patch(extra: &Extra, id: &str, audience: Audience) -> Result<Extra, StorageError> {
    if find(id).is_none() {
        return Err(StorageError::InvalidInput(format!("unknown plugin: {id}")));
    }
    let mut settings = match extra.get(SETTINGS_KEY) {
        None | Some(Value::Null) => serde_json::Map::new(),
        Some(Value::Object(settings)) => settings.clone(),
        // Something else was written there by hand or another tool. Leave
        // it for the GM to sort out rather than overwrite it.
        Some(_) => {
            return Err(StorageError::InvalidInput(
                "the plugins setting in campaign.json is not an object; fix or remove it first"
                    .into(),
            ));
        }
    };
    settings.insert(id.to_owned(), Value::String(audience.as_str().to_owned()));
    let mut patch = Extra::new();
    patch.insert(SETTINGS_KEY.to_owned(), Value::Object(settings));
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn extra(plugins: Value) -> Extra {
        let mut extra = Extra::new();
        extra.insert(SETTINGS_KEY.to_owned(), plugins);
        extra
    }

    const ID: &str = "dice-tray";

    #[test]
    fn ids_are_unique_and_safe_to_use_as_keys() {
        for (i, p) in BUILT_IN.iter().enumerate() {
            assert!(!p.id.is_empty() && !p.name.is_empty() && !p.description.is_empty());
            assert!(
                p.id.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
                "{} is not kebab-case",
                p.id
            );
            assert!(BUILT_IN[i + 1..].iter().all(|other| other.id != p.id));
        }
    }

    #[test]
    fn a_plugin_is_off_until_switched_on() {
        assert_eq!(audience_of(&Extra::new(), ID), Audience::Off);
        assert_eq!(audience_of(&extra(json!({})), ID), Audience::Off);
        assert!(
            list(&Extra::new())
                .iter()
                .all(|p| p.audience == Audience::Off)
        );
    }

    #[test]
    fn chat_is_off_until_the_gm_switches_it_on() {
        // No setting at all, or settings that do not mention it: off, like
        // every other plugin, though tables had chat before plugins.
        assert_eq!(audience_of(&Extra::new(), CHAT), Audience::Off);
        assert_eq!(audience_of(&extra(json!({})), CHAT), Audience::Off);
        assert_eq!(
            audience_of(&extra(json!({ ID: "everyone" })), CHAT),
            Audience::Off
        );
        // The GM's choice is read as written.
        for (word, audience) in [
            ("off", Audience::Off),
            ("gm", Audience::Gm),
            ("players", Audience::Players),
            ("everyone", Audience::Everyone),
        ] {
            assert_eq!(audience_of(&extra(json!({ CHAT: word })), CHAT), audience);
        }
        // A damaged entry or a damaged setting never switches it on.
        for bad in [
            json!({ CHAT: "Everyone" }),
            json!({ CHAT: true }),
            json!({ CHAT: null }),
            json!([CHAT]),
            json!("everyone"),
            json!(null),
        ] {
            assert_eq!(
                audience_of(&extra(bad.clone()), CHAT),
                Audience::Off,
                "{bad}"
            );
        }
        assert_eq!(audience_of(&Extra::new(), "no-such-plugin"), Audience::Off);
    }

    #[test]
    fn each_audience_word_is_read() {
        for (word, audience) in [
            ("off", Audience::Off),
            ("everyone", Audience::Everyone),
            ("gm", Audience::Gm),
            ("players", Audience::Players),
        ] {
            assert_eq!(audience_of(&extra(json!({ ID: word })), ID), audience);
            assert_eq!(serde_json::to_value(audience).unwrap(), json!(word));
        }
    }

    #[test]
    fn anything_malformed_is_off() {
        for bad in [
            json!({ ID: "Everyone" }),
            json!({ ID: "all" }),
            json!({ ID: true }),
            json!({ ID: ["everyone"] }),
            json!({ ID: { "audience": "everyone" } }),
            json!([ID]),
            json!("everyone"),
            json!(null),
        ] {
            assert_eq!(audience_of(&extra(bad.clone()), ID), Audience::Off, "{bad}");
        }
    }

    #[test]
    fn audiences_cover_the_right_seats() {
        assert!(!Audience::Off.includes_players());
        assert!(Audience::Everyone.includes_players());
        assert!(!Audience::Gm.includes_players());
        assert!(Audience::Players.includes_players());
        assert!(!Audience::Off.includes_gm());
        assert!(Audience::Everyone.includes_gm());
        assert!(Audience::Gm.includes_gm());
        assert!(!Audience::Players.includes_gm());
    }

    #[test]
    fn setting_one_plugin_keeps_the_other_entries() {
        let before = extra(json!({ "from-a-newer-version": "players", ID: "gm" }));
        let patch = patch(&before, ID, Audience::Everyone).unwrap();
        assert_eq!(
            patch.get(SETTINGS_KEY),
            Some(&json!({ "from-a-newer-version": "players", ID: "everyone" }))
        );
        // Switching off is written down, not removed.
        let off = super::patch(&before, ID, Audience::Off).unwrap();
        assert_eq!(off[SETTINGS_KEY][ID], json!("off"));
    }

    #[test]
    fn unknown_plugins_and_damaged_settings_are_refused() {
        assert!(patch(&Extra::new(), "no-such-plugin", Audience::Everyone).is_err());
        assert!(patch(&extra(json!("everyone")), ID, Audience::Everyone).is_err());
        assert!(patch(&extra(json!(null)), ID, Audience::Everyone).is_ok());
    }
}
