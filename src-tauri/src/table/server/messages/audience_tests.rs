//! The Chat plugin's audience in the message hub: what is taken and what
//! is sent under each setting, and what a change does mid-session.
use super::*;
use crate::table::share::roster::RosterState;

const A: &str = "player:a";
const B: &str = "player:b";
const GUEST: &str = "guest:c";
/// Someone seated as a GM on their own device.
const HELPER: &str = "player:helper";

fn entry(key: &str, role: RosterRole) -> RosterEntry {
    RosterEntry {
        key: key.into(),
        name: key.into(),
        role,
        state: RosterState::Active,
        away_since: None,
    }
}

fn table(audience: Audience) -> MessageHub {
    let hub = MessageHub::default();
    hub.set_audience(audience);
    hub.set_present(&[
        entry(HOST_KEY, RosterRole::Host),
        entry(HELPER, RosterRole::Gm),
        entry(A, RosterRole::Player),
        entry(B, RosterRole::Player),
        entry(GUEST, RosterRole::Guest),
    ]);
    hub
}

const EVERYBODY: [&str; 5] = [HOST_KEY, HELPER, A, B, GUEST];

/// Sends with a fresh client id each time, well apart, so neither the
/// send limit nor de-duplication gets in the way of what is being tested.
struct Table {
    hub: MessageHub,
    now: Instant,
    sent: u64,
}

impl Table {
    fn new(audience: Audience) -> Self {
        Table {
            hub: table(audience),
            now: Instant::now(),
            sent: 0,
        }
    }

    fn send(&mut self, from: &str, to: &str, text: &str) -> ChatAck {
        self.sent += 1;
        self.now += SEND_WINDOW;
        self.hub.send(
            self.sent,
            from,
            Outgoing {
                to,
                cid: None,
                client_id: &format!("c{}", self.sent),
                text,
                invite: None,
            },
            self.now,
            self.sent,
        )
    }

    fn taken(&mut self, from: &str, to: &str) -> bool {
        self.send(from, to, "hello").error.is_none()
    }

    fn refused(&mut self, from: &str, to: &str) -> bool {
        self.send(from, to, "hello").error.as_deref() == Some("not allowed")
    }

    /// Everything `key` would be sent on a fresh socket.
    fn snapshot(&self, key: &str) -> ChatFrame {
        self.hub.frame_for(key, &mut ChatView::default(), self.now)
    }

    /// Every text `key` would be sent on a fresh socket, in any
    /// conversation.
    fn reads(&self, key: &str) -> Vec<String> {
        let mut texts: Vec<String> = self
            .snapshot(key)
            .chats
            .expect("a first frame is a snapshot")
            .conversations
            .into_iter()
            .flat_map(|c| c.messages.into_iter().map(|m| m.text))
            .collect();
        texts.sort();
        texts
    }

    fn has_general(&self, key: &str) -> bool {
        self.snapshot(key)
            .chats
            .unwrap()
            .conversations
            .iter()
            .any(|c| c.with == GENERAL_KEY)
    }

    fn access(&self, key: &str) -> Access {
        self.snapshot(key).rules.unwrap().chat
    }
}

#[test]
fn everyone_is_chat_as_it_always_was() {
    let mut t = Table::new(Audience::Everyone);
    for from in EVERYBODY {
        assert!(t.taken(from, GENERAL_KEY), "{from}");
        assert_eq!(t.access(from), Access::All);
    }
    assert!(t.taken(HOST_KEY, A));
    assert!(t.taken(A, HELPER));
    assert!(t.taken(A, B));
    for key in EVERYBODY {
        assert!(t.has_general(key), "{key}");
    }
}

#[test]
fn off_takes_nothing_and_sends_nothing() {
    let mut t = Table::new(Audience::Off);
    for from in EVERYBODY {
        assert!(t.refused(from, GENERAL_KEY), "{from}");
        for to in EVERYBODY {
            if to != from {
                assert!(t.refused(from, to), "{from} to {to}");
            }
        }
    }
    for key in EVERYBODY {
        let frame = t.snapshot(key);
        // An empty snapshot, not silence: a device that held conversations
        // from before drops them, and shows no Table bubble.
        let chats = frame.chats.unwrap();
        assert!(chats.snapshot && chats.conversations.is_empty(), "{key}");
        assert_eq!(frame.rules.unwrap().chat, Access::Off);
        assert_eq!(frame.typing, Some(vec![]));
        assert_eq!(frame.general_typing, Some(vec![]));
    }
}

#[test]
fn players_only_leaves_the_gms_out_both_ways() {
    let mut t = Table::new(Audience::Players);
    // The GM side neither sends...
    for gm in [HOST_KEY, HELPER] {
        assert!(t.refused(gm, GENERAL_KEY));
        assert!(t.refused(gm, A));
        assert!(t.refused(A, gm));
        assert_eq!(t.access(gm), Access::Off);
    }
    assert!(t.refused(HOST_KEY, HELPER));
    // ...nor sees: what the players say reaches the players only.
    assert!(t.send(A, GENERAL_KEY, "to the table").error.is_none());
    assert!(t.send(A, B, "to bo").error.is_none());
    assert!(t.taken(GUEST, A));
    for gm in [HOST_KEY, HELPER] {
        assert!(t.reads(gm).is_empty());
        assert!(!t.has_general(gm));
    }
    assert_eq!(t.reads(B), ["to bo", "to the table"]);
    assert_eq!(t.reads(GUEST), ["hello", "to the table"]);
    assert_eq!(t.access(A), Access::Side);

    // A device already connected is sent nothing as the players talk.
    let mut host = ChatView::default();
    t.hub.frame_for(HOST_KEY, &mut host, t.now);
    assert!(t.taken(B, GENERAL_KEY));
    t.hub.typing(9, A, GENERAL_KEY, true, t.now);
    assert!(t.hub.frame_for(HOST_KEY, &mut host, t.now).is_empty());
}

#[test]
fn gm_only_never_reaches_a_player() {
    let mut t = Table::new(Audience::Gm);
    assert!(
        t.send(HOST_KEY, GENERAL_KEY, "behind the screen")
            .error
            .is_none()
    );
    assert!(
        t.send(HELPER, HOST_KEY, "ready when you are")
            .error
            .is_none()
    );
    assert_eq!(t.reads(HELPER), ["behind the screen", "ready when you are"]);
    assert_eq!(t.access(HOST_KEY), Access::Side);
    for player in [A, B, GUEST] {
        assert!(t.refused(player, GENERAL_KEY));
        assert!(t.refused(player, HOST_KEY));
        assert!(t.refused(HOST_KEY, player));
        assert!(t.refused(player, if player == A { B } else { A }));
        assert!(t.reads(player).is_empty());
        assert!(!t.has_general(player));
        assert_eq!(t.access(player), Access::Off);
    }
    // A player's connected device hears nothing while the GMs write.
    let mut a = ChatView::default();
    t.hub.frame_for(A, &mut a, t.now);
    assert!(t.taken(HOST_KEY, GENERAL_KEY));
    t.hub.typing(9, HELPER, GENERAL_KEY, true, t.now);
    assert!(t.hub.frame_for(A, &mut a, t.now).is_empty());
}

#[test]
fn typing_seen_and_mute_follow_the_audience() {
    let mut t = Table::new(Audience::Everyone);
    let general = t.send(A, GENERAL_KEY, "one").cid.unwrap();
    let private = t.send(A, HOST_KEY, "psst").cid.unwrap();
    t.hub.typing(1, HOST_KEY, A, true, t.now);
    t.hub.typing(2, HOST_KEY, GENERAL_KEY, true, t.now);
    t.hub.typing(3, B, GENERAL_KEY, true, t.now);
    let typing = |t: &Table, key: &str| {
        let frame = t.snapshot(key);
        (frame.typing.unwrap(), frame.general_typing.unwrap())
    };
    assert_eq!(
        typing(&t, A),
        (
            vec![HOST_KEY.to_owned()],
            vec![HOST_KEY.to_owned(), B.to_owned()]
        )
    );

    // Players only: the GM's typing ends at once, the player's stands.
    t.hub.set_audience(Audience::Players);
    assert_eq!(typing(&t, A), (vec![], vec![B.to_owned()]));
    assert_eq!(typing(&t, HOST_KEY), (vec![], vec![]));
    // The GM can start none, report nothing seen and mute nothing.
    t.now += TYPING_REFRESH * 2;
    t.hub.typing(1, HOST_KEY, GENERAL_KEY, true, t.now);
    t.hub.typing(4, HOST_KEY, A, true, t.now);
    t.hub.typing(5, A, HOST_KEY, true, t.now);
    assert_eq!(typing(&t, A), (vec![], vec![B.to_owned()]));
    assert_eq!(typing(&t, B).1, Vec::<String>::new());
    assert!(!t.hub.mute(HOST_KEY, &general, true));
    assert!(!t.hub.mute(HOST_KEY, &private, true));
    assert!(t.hub.mute(B, &general, true));
    let before = t.hub.hub().revision;
    t.hub
        .seen(&mut ChatView::default(), HOST_KEY, &general, 1, t.now);
    assert_eq!(t.hub.hub().revision, before, "nothing recorded");
    t.hub.seen(&mut ChatView::default(), B, &general, 1, t.now);
    assert!(t.hub.hub().revision > before);
}

#[test]
fn narrowing_mid_session_ends_what_is_no_longer_allowed() {
    let mut t = Table::new(Audience::Everyone);
    assert!(t.send(HOST_KEY, GENERAL_KEY, "welcome").error.is_none());
    let with_host = t.send(A, HOST_KEY, "a secret").cid.unwrap();
    let with_bo = t.send(A, B, "between us").cid.unwrap();
    let mut host = ChatView::default();
    let mut a = ChatView::default();
    let first = t.hub.frame_for(HOST_KEY, &mut host, t.now);
    let general = first
        .chats
        .unwrap()
        .conversations
        .into_iter()
        .find(|c| c.with == GENERAL_KEY)
        .unwrap()
        .cid;
    t.hub.frame_for(A, &mut a, t.now);

    t.hub.set_audience(Audience::Players);
    // The GM's connected device is told both of its conversations ended,
    // and that chat is off for it.
    let frame = t.hub.frame_for(HOST_KEY, &mut host, t.now);
    let mut ended: Vec<String> = frame
        .chats
        .unwrap()
        .conversations
        .into_iter()
        .map(|c| {
            assert!(c.ended && c.messages.is_empty());
            c.cid
        })
        .collect();
    ended.sort();
    let mut expected = vec![general.clone(), with_host.clone()];
    expected.sort();
    assert_eq!(ended, expected);
    assert_eq!(frame.rules.unwrap().chat, Access::Off);
    // The player loses the conversation with the GM and keeps the rest.
    let frame = t.hub.frame_for(A, &mut a, t.now);
    let changed = frame.chats.unwrap().conversations;
    assert_eq!(changed.len(), 1);
    assert!(changed[0].ended && changed[0].cid == with_host);
    assert_eq!(frame.rules.unwrap().chat, Access::Side);
    assert_eq!(t.reads(A), ["between us", "welcome"]);
    // A send that was on its way into the ended conversation goes nowhere.
    t.sent += 1;
    let late = t.hub.send(
        t.sent,
        A,
        Outgoing {
            to: HOST_KEY,
            cid: Some(&with_host),
            client_id: "late",
            text: "one more thing",
            invite: None,
        },
        t.now + SEND_WINDOW,
        1,
    );
    assert_eq!(late.error.as_deref(), Some("not allowed"));
    assert!(t.taken(A, B));
    assert_eq!(t.hub.hub().by_pair.len(), 1);
    assert!(t.hub.hub().conversations.contains_key(&with_bo));

    // Off: the players' devices are told everything ended too.
    t.hub.set_audience(Audience::Off);
    let frame = t.hub.frame_for(A, &mut a, t.now);
    let changed = frame.chats.unwrap().conversations;
    assert!(changed.len() == 2 && changed.iter().all(|c| c.ended));
    assert_eq!(frame.rules.unwrap().chat, Access::Off);
    assert!(t.refused(A, GENERAL_KEY));
    // Nothing is left for anyone, and nothing more is said about it.
    assert!(t.hub.frame_for(A, &mut a, t.now).is_empty());
    assert!(t.hub.frame_for(HOST_KEY, &mut host, t.now).is_empty());
}

#[test]
fn a_side_let_back_in_never_reads_what_was_said_without_it() {
    let mut t = Table::new(Audience::Everyone);
    assert!(t.send(HOST_KEY, GENERAL_KEY, "for all").error.is_none());
    let mut host = ChatView::default();
    let mut a = ChatView::default();
    t.hub.frame_for(HOST_KEY, &mut host, t.now);
    t.hub.frame_for(A, &mut a, t.now);

    t.hub.set_audience(Audience::Players);
    assert!(t.send(A, GENERAL_KEY, "about the gm").error.is_none());
    assert!(t.send(B, A, "do not tell").error.is_none());
    t.hub.frame_for(HOST_KEY, &mut host, t.now);
    t.hub.frame_for(A, &mut a, t.now);

    // Back to everyone: the table's conversation starts again, empty, for
    // the GM and the players alike.
    t.hub.set_audience(Audience::Everyone);
    for key in EVERYBODY {
        assert!(t.has_general(key));
    }
    assert!(t.reads(HOST_KEY).is_empty());
    assert!(t.reads(HELPER).is_empty());
    // The players keep their private conversation, which the GM never had.
    assert_eq!(t.reads(A), ["do not tell"]);
    // Connected devices are told: the GM's gains an empty conversation,
    // the player's swaps the old one for it.
    let gained = t.hub.frame_for(HOST_KEY, &mut host, t.now).chats.unwrap();
    assert_eq!(gained.conversations.len(), 1);
    assert_eq!(gained.conversations[0].with, GENERAL_KEY);
    assert!(gained.conversations[0].messages.is_empty());
    let swapped = t.hub.frame_for(A, &mut a, t.now).chats.unwrap();
    assert_eq!(swapped.conversations.iter().filter(|c| c.ended).count(), 1);
    assert!(
        swapped
            .conversations
            .iter()
            .any(|c| c.with == GENERAL_KEY && !c.ended && c.messages.is_empty())
    );
    assert_eq!(
        t.hub.hub().total_messages,
        1,
        "only the private one is kept"
    );

    // The same the other way round: GM only, then players only.
    let mut t = Table::new(Audience::Gm);
    assert!(
        t.send(HOST_KEY, GENERAL_KEY, "the villain is the butler")
            .error
            .is_none()
    );
    t.hub.set_audience(Audience::Players);
    assert!(t.reads(A).is_empty());
    assert!(t.has_general(A));
    // And through off: GM only, off, everyone.
    let mut t = Table::new(Audience::Gm);
    assert!(t.send(HELPER, GENERAL_KEY, "spoilers").error.is_none());
    t.hub.set_audience(Audience::Off);
    t.hub.set_audience(Audience::Everyone);
    assert!(t.reads(A).is_empty());
    assert!(t.reads(HOST_KEY).is_empty());
}

#[test]
fn switching_off_and_on_again_keeps_what_everyone_had() {
    let mut t = Table::new(Audience::Everyone);
    assert!(t.send(HOST_KEY, GENERAL_KEY, "welcome").error.is_none());
    let general = t.hub.hub().general.clone();
    t.hub.set_audience(Audience::Off);
    assert!(t.reads(A).is_empty());
    t.hub.set_audience(Audience::Everyone);
    assert_eq!(t.hub.hub().general, general);
    assert_eq!(t.reads(A), ["welcome"]);
    assert_eq!(t.reads(HOST_KEY), ["welcome"]);
    // Narrowing and coming back to the same side keeps it too.
    t.hub.set_audience(Audience::Players);
    t.hub.set_audience(Audience::Off);
    t.hub.set_audience(Audience::Players);
    assert_eq!(t.reads(A), ["welcome"]);
    assert!(t.reads(HOST_KEY).is_empty());
    // Setting what is already set changes nothing and wakes nobody.
    let before = t.hub.hub().revision;
    t.hub.set_audience(Audience::Players);
    assert_eq!(t.hub.hub().revision, before);
}

#[test]
fn a_change_of_role_changes_sides() {
    let mut t = Table::new(Audience::Gm);
    assert!(t.send(HOST_KEY, HELPER, "notes").error.is_none());
    assert!(t.refused(A, HOST_KEY));
    // The helper is made a player, and a player a GM.
    t.hub.set_present(&[
        entry(HOST_KEY, RosterRole::Host),
        entry(HELPER, RosterRole::Player),
        entry(A, RosterRole::Gm),
        entry(B, RosterRole::Player),
        entry(GUEST, RosterRole::Guest),
    ]);
    assert!(t.reads(HELPER).is_empty());
    assert!(!t.has_general(HELPER));
    assert!(t.refused(HELPER, HOST_KEY));
    assert!(t.hub.hub().by_pair.is_empty(), "their conversation ended");
    assert!(t.taken(A, HOST_KEY));
    assert!(t.has_general(A));
    assert_eq!(t.access(A), Access::Side);
    assert_eq!(t.access(HELPER), Access::Off);
}

#[test]
fn someone_not_yet_on_the_roster_has_chat_only_when_everyone_does() {
    let t = Table::new(Audience::Everyone);
    assert!(t.has_general("player:new"));
    assert_eq!(t.access("player:new"), Access::All);
    for audience in [Audience::Players, Audience::Gm, Audience::Off] {
        let t = Table::new(audience);
        assert!(!t.has_general("player:new"), "{audience:?}");
        assert_eq!(t.access("player:new"), Access::Off);
    }
}

#[test]
fn the_rules_on_the_wire_say_what_chat_allows() {
    let t = Table::new(Audience::Players);
    assert_eq!(
        serde_json::to_value(t.snapshot(A).rules.unwrap()).unwrap(),
        serde_json::json!({"playersMayMessage": true, "chat": "side"})
    );
    // A host from before the plugin sends no `chat`: everyone may.
    let old: ChatRules = serde_json::from_str(r#"{"playersMayMessage":false}"#).unwrap();
    assert_eq!(old.chat, Access::All);
}
