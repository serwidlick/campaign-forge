//! What a device at the table is told about safety: whether the pause
//! button is on, whether the table is paused, how many people could press
//! it, and the agreed list.
//!
//! The frame never says who asked for a pause, because nothing that builds
//! it knows. The pause part is the same on every device. The list goes to
//! paired players and to people who entered the join code; anyone else on a
//! broadcast table is told only that they don't get it, in the same words
//! whether or not there is a list. Entries go out as text, without ids, and
//! an entry the file has damaged is never mentioned.

use serde::{Deserialize, Serialize};

use crate::storage::Extra;
use crate::storage::safety;

/// The pause in force. The id is random and says nothing about anyone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pause {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetyFrame {
    pub pause_enabled: bool,
    pub pause: Option<Pause>,
    /// People who could press the button right now, for the wording.
    pub can_pause: usize,
    /// Whether this device is given the agreed list.
    pub listed: bool,
    pub lines: Vec<String>,
    pub veils: Vec<String>,
}

/// The frame for a device. `trusted` is a paired player, or someone who
/// entered the join code.
pub fn frame(extra: &Extra, pause: Option<Pause>, can_pause: usize, trusted: bool) -> SafetyFrame {
    let settings = safety::read(extra);
    let texts = |entries: Vec<safety::Entry>| {
        if trusted {
            entries.into_iter().map(|e| e.text).collect()
        } else {
            Vec::new()
        }
    };
    SafetyFrame {
        pause_enabled: settings.pause,
        pause,
        can_pause,
        listed: trusted,
        lines: texts(settings.lines),
        veils: texts(settings.veils),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn players_get_the_text_and_nothing_that_identifies_an_entry() {
        let id = "0b8e5c52-6f0e-4b53-9d0c-0a4c1b1f7a10";
        let mut extra = Extra::new();
        extra.insert(
            safety::SETTINGS_KEY.into(),
            json!({
                "lines": [{"id": id, "text": "Harm to children", "note": "Bo asked"},
                          {"id": "bad", "text": "Damaged entry"}],
                "veils": [{"id": "c1f0a7de-2f3b-4a77-8a55-5b1f0c0f9e21", "text": "Torture"}],
            }),
        );
        let told = frame(&extra, None, 3, true);
        assert_eq!(told.lines, ["Harm to children"]);
        assert_eq!(told.veils, ["Torture"]);
        let wire = serde_json::to_string(&told).unwrap();
        for hidden in [id, "Bo asked", "Damaged", "unreadable"] {
            assert!(!wire.contains(hidden), "{hidden}");
        }
        // Someone who only tapped Join hears the same with or without a list.
        assert_eq!(
            frame(&extra, None, 3, false),
            frame(&Extra::new(), None, 3, false)
        );
    }
}
