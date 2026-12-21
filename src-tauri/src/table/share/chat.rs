//! Who the table's messages reach: the Chat plugin's audience, applied to
//! the people at the table. The message hub (`table/server/messages.rs`)
//! asks these questions on every send, typing lease, seen report and frame;
//! it never decides for itself.
//!
//! People are on one of two sides. The hosting GM and anyone seated as a GM
//! are the GM side; players and guests are the player side.
//!
//! | Chat is on for | GM side              | Player side          |
//! | -------------- | -------------------- | -------------------- |
//! | everyone       | anyone               | anyone               |
//! | GM only        | each other           | nothing, either way  |
//! | players only   | nothing, either way  | each other           |
//! | off            | nothing              | nothing              |
//!
//! "Nothing" means no message, typing notice, seen mark or conversation is
//! accepted from that person or sent to their devices. Whether two players
//! may write to each other privately is a separate switch in the hub; this
//! rule only ever narrows it.

use serde::{Deserialize, Serialize};

use super::roster::RosterRole;
use crate::storage::plugins::{Audience, CHAT, audience_of};
use crate::storage::{AppState, Extra};

/// Who chat is on for in a campaign with these settings.
pub fn audience(extra: &Extra) -> Audience {
    audience_of(extra, CHAT)
}

/// Who chat is on for in the open campaign, as it is on disk now. Off when
/// no campaign is open.
pub fn audience_now(state: &AppState) -> Audience {
    state
        .current_campaign()
        .map_or(Audience::Off, |meta| audience(&meta.extra))
}

fn gm_side(role: RosterRole) -> bool {
    matches!(role, RosterRole::Host | RosterRole::Gm)
}

/// Whether someone with this role has chat at all: may write in the
/// table's conversation and is sent what is said there.
pub fn admits(audience: Audience, role: RosterRole) -> bool {
    if gm_side(role) {
        audience.includes_gm()
    } else {
        audience.includes_players()
    }
}

/// Whether anything may pass between these two: both must have chat.
pub fn may_exchange(audience: Audience, a: RosterRole, b: RosterRole) -> bool {
    admits(audience, a) && admits(audience, b)
}

/// What one person's devices are told about chat, so they can switch their
/// message boxes on and off. It says only what that person can do: a player
/// told `off` cannot tell "off for everybody" from "GM only".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    /// Chat with anyone at the table. Also what a host from before the
    /// plugin means by saying nothing.
    #[default]
    All,
    /// Chat with your own side only: the GMs, or the players.
    Side,
    /// No chat.
    Off,
}

/// What someone with this role is told.
pub fn access(audience: Audience, role: RosterRole) -> Access {
    match audience {
        _ if !admits(audience, role) => Access::Off,
        Audience::Everyone => Access::All,
        _ => Access::Side,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::plugins::SETTINGS_KEY;
    use serde_json::json;

    const ROLES: [RosterRole; 4] = [
        RosterRole::Host,
        RosterRole::Gm,
        RosterRole::Player,
        RosterRole::Guest,
    ];
    const AUDIENCES: [Audience; 4] = [
        Audience::Off,
        Audience::Everyone,
        Audience::Gm,
        Audience::Players,
    ];

    #[test]
    fn each_audience_admits_exactly_its_side() {
        for role in ROLES {
            let gm = matches!(role, RosterRole::Host | RosterRole::Gm);
            assert!(!admits(Audience::Off, role), "{role:?}");
            assert!(admits(Audience::Everyone, role), "{role:?}");
            assert_eq!(admits(Audience::Gm, role), gm, "{role:?}");
            assert_eq!(admits(Audience::Players, role), !gm, "{role:?}");
        }
    }

    #[test]
    fn nothing_passes_unless_both_people_have_chat() {
        for audience in AUDIENCES {
            for a in ROLES {
                for b in ROLES {
                    let both = admits(audience, a) && admits(audience, b);
                    assert_eq!(may_exchange(audience, a, b), both);
                    // It never matters who is writing to whom.
                    assert_eq!(may_exchange(audience, a, b), may_exchange(audience, b, a));
                }
            }
        }
        // The cases the settings are named for.
        use RosterRole::{Gm, Guest, Host, Player};
        assert!(!may_exchange(Audience::Players, Host, Player));
        assert!(!may_exchange(Audience::Players, Player, Gm));
        assert!(may_exchange(Audience::Players, Player, Guest));
        assert!(!may_exchange(Audience::Gm, Host, Player));
        assert!(!may_exchange(Audience::Gm, Guest, Gm));
        assert!(may_exchange(Audience::Gm, Host, Gm));
        assert!(!may_exchange(Audience::Off, Host, Gm));
        assert!(may_exchange(Audience::Everyone, Host, Guest));
    }

    #[test]
    fn a_device_is_told_only_what_its_person_can_do() {
        use RosterRole::{Host, Player};
        assert_eq!(access(Audience::Everyone, Host), Access::All);
        assert_eq!(access(Audience::Everyone, Player), Access::All);
        assert_eq!(access(Audience::Gm, Host), Access::Side);
        assert_eq!(access(Audience::Players, Player), Access::Side);
        // "GM only" and "off" look the same from a player's seat, and
        // "players only" and "off" from the GM's.
        assert_eq!(access(Audience::Gm, Player), access(Audience::Off, Player));
        assert_eq!(access(Audience::Players, Host), access(Audience::Off, Host));
        assert_eq!(access(Audience::Off, Host), Access::Off);
        assert_eq!(
            serde_json::to_value([Access::All, Access::Side, Access::Off]).unwrap(),
            json!(["all", "side", "off"])
        );
    }

    #[test]
    fn the_audience_is_read_from_the_campaign_settings() {
        let with = |plugins| {
            let mut extra = Extra::new();
            extra.insert(SETTINGS_KEY.to_owned(), plugins);
            audience(&extra)
        };
        // Off until the GM switches it on, like every plugin.
        assert_eq!(audience(&Extra::new()), Audience::Off);
        assert_eq!(with(json!({})), Audience::Off);
        assert_eq!(with(json!({"chat": "everyone"})), Audience::Everyone);
        assert_eq!(with(json!({"chat": "players"})), Audience::Players);
        assert_eq!(with(json!({"chat": "gm"})), Audience::Gm);
        assert_eq!(with(json!({"chat": "off"})), Audience::Off);
        // A damaged setting switches it off rather than leaving it open.
        assert_eq!(with(json!({"chat": "PLAYERS"})), Audience::Off);
        assert_eq!(with(json!("everyone")), Audience::Off);
        // No campaign open: nothing to host, nothing to say.
        assert_eq!(audience_now(&AppState::default()), Audience::Off);
    }
}
