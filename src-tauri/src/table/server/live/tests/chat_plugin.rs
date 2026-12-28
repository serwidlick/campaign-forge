//! The Chat plugin over real sockets: each audience, and the GM changing
//! it while people are connected.
use super::*;
use crate::storage::plugins::Audience;
use crate::table::server::messages::{ChatConversation, HOST_KEY};
use crate::table::share::chat::Access;

/// The hosting window sends as its command does: the audience is read
/// from the campaign first.
fn host_says(table: &Table, id: &str, text: &str) -> ChatAck {
    let hub = &table.served.messages;
    hub.set_audience(share::chat::audience_now(&table.app.state::<AppState>()));
    hub.send(
        0,
        HOST_KEY,
        Outgoing {
            to: "general",
            cid: None,
            client_id: id,
            text,
            invite: None,
        },
        Instant::now(),
        super::super::super::unix_ms(),
    )
}

async fn say(socket: &mut ClientSocket, epoch: u64, id: &str, text: &str) {
    command(
        socket,
        json!({"t": "send", "epoch": epoch, "to": "general", "clientId": id, "text": text}),
    )
    .await;
}

/// The answer to this socket's send: `None` when it was taken.
async fn answer(socket: &mut ClientSocket) -> Option<String> {
    let frame = frame_until(socket, |f| f.acks.is_some()).await;
    frame.acks.unwrap().remove(0).error
}

/// The general conversation in a frame, if it carries new words.
fn said(frame: &TableChange) -> Option<ChatConversation> {
    frame.chats.as_ref().and_then(|c| {
        c.conversations
            .iter()
            .find(|c| c.with == "general" && !c.messages.is_empty())
            .cloned()
    })
}

async fn hears(socket: &mut ClientSocket, text: &str) {
    let frame = frame_until(socket, |f| said(f).is_some()).await;
    let texts: Vec<String> = said(&frame)
        .unwrap()
        .messages
        .into_iter()
        .map(|m| m.text)
        .collect();
    assert_eq!(texts, [text]);
}

/// Reads up to the frame that says what chat now allows this device, and
/// returns it.
async fn told(socket: &mut ClientSocket, access: Access) -> TableChange {
    let frame = frame_until(socket, |f| f.message_rules.is_some()).await;
    assert_eq!(frame.message_rules.unwrap().chat, access);
    frame
}

/// How many conversations a frame ends, and whether it brings an empty
/// general conversation.
fn ends_and_opens(frame: &TableChange) -> (usize, bool) {
    let conversations = &frame.chats.as_ref().expect("chats changed").conversations;
    (
        conversations.iter().filter(|c| c.ended).count(),
        conversations
            .iter()
            .any(|c| c.with == "general" && !c.ended && c.messages.is_empty()),
    )
}

#[tokio::test]
async fn the_chat_plugin_decides_who_sends_and_who_is_sent_to() {
    let table = plain_table().await;
    let state = table.app.state::<AppState>();
    let campaign = state.current_campaign().unwrap().id;
    let set = |audience| {
        state
            .set_plugin_audience(&campaign, "chat", audience)
            .unwrap();
    };
    // A campaign that has never chosen has chat off: someone who sits
    // down is sent no conversations, and nothing they send is taken.
    set(Audience::Off);
    state
        .update_campaign(
            None,
            None,
            Some({
                let mut extra = crate::storage::Extra::new();
                extra.insert("plugins".into(), json!({}));
                extra
            }),
        )
        .unwrap();
    assert_eq!(
        state.current_campaign().unwrap().extra["plugins"],
        json!({}),
        "the campaign says nothing about chat"
    );
    let zed = table.seat("Zed").await;
    let mut z = connect(&table.origin, &table.http, None, &zed.token, true).await;
    let first = receive(&mut z).await;
    let chats = first.chats.unwrap();
    assert!(chats.snapshot && chats.conversations.is_empty());
    assert_eq!(first.message_rules.unwrap().chat, Access::Off);
    drain(&mut z).await;
    say(&mut z, first.epoch.unwrap(), "z1", "is this thing on").await;
    assert_eq!(answer(&mut z).await.as_deref(), Some("not allowed"));
    drop(z);
    set(Audience::Everyone);
    let (ava, bo, cy) = (
        table.seat("Ava").await,
        table.seat("Bo").await,
        table.seat("Cy").await,
    );
    // Ava sits as a GM on her own device; Bo and Cy are players.
    table.pair(&ava.token, "Ava", true);
    let mut a = connect(&table.origin, &table.http, None, &ava.token, false).await;
    let first = receive(&mut a).await;
    assert!(first.gm);
    let a_epoch = first.epoch.unwrap();
    assert_eq!(first.message_rules.unwrap().chat, Access::All);
    let (mut b, _, b_epoch) = open(&table, &bo.token).await;
    let (mut c, _, _) = open(&table, &cy.token).await;
    settle(&table, &["Ava", "Bo", "Cy"], &mut [&mut a, &mut b, &mut c]).await;
    // The hosting window, as its own task would read the hub.
    let mut host = ChatView::default();
    let host_frame = |host: &mut ChatView| {
        table
            .served
            .messages
            .frame_for(HOST_KEY, host, Instant::now())
    };
    assert!(host_frame(&mut host).chats.unwrap().snapshot);

    // Everyone: a player's words reach the GMs and the other player.
    say(&mut b, b_epoch, "b1", "one").await;
    assert_eq!(answer(&mut b).await, None);
    hears(&mut a, "one").await;
    hears(&mut c, "one").await;
    let to_host = host_frame(&mut host).chats.unwrap();
    assert_eq!(to_host.conversations[0].messages[0].text, "one");

    // Players only, mid-session: both GMs lose the conversation at once...
    set(Audience::Players);
    assert_eq!(ends_and_opens(&told(&mut a, Access::Off).await), (1, false));
    told(&mut b, Access::Side).await;
    told(&mut c, Access::Side).await;
    let to_host = host_frame(&mut host);
    assert_eq!(to_host.rules.unwrap().chat, Access::Off);
    assert!(to_host.chats.unwrap().conversations[0].ended);
    // ...neither can send...
    say(&mut a, a_epoch, "a1", "can you hear me").await;
    assert_eq!(answer(&mut a).await.as_deref(), Some("not allowed"));
    assert_eq!(
        host_says(&table, "h1", "nor me").error.as_deref(),
        Some("not allowed")
    );
    // ...and neither is sent what the players go on to say.
    say(&mut b, b_epoch, "b2", "two").await;
    assert_eq!(answer(&mut b).await, None);
    hears(&mut c, "two").await;
    silent(&mut a).await;
    assert!(host_frame(&mut host).is_empty());

    // GM only: the players lose it, and the GMs start a fresh conversation
    // without the players' "two" in it.
    set(Audience::Gm);
    assert_eq!(ends_and_opens(&told(&mut b, Access::Off).await), (1, false));
    assert_eq!(ends_and_opens(&told(&mut c, Access::Off).await), (1, false));
    assert_eq!(ends_and_opens(&told(&mut a, Access::Side).await), (0, true));
    assert_eq!(
        ends_and_opens(&TableChange {
            chats: host_frame(&mut host).chats,
            ..TableChange::default()
        }),
        (0, true)
    );
    say(&mut b, b_epoch, "b3", "hello?").await;
    assert_eq!(answer(&mut b).await.as_deref(), Some("not allowed"));
    assert!(host_says(&table, "h2", "three").error.is_none());
    hears(&mut a, "three").await;
    silent(&mut b).await;
    silent(&mut c).await;

    // Off: nobody sends, and someone who sits down now is sent an empty
    // set of conversations.
    set(Audience::Off);
    assert_eq!(ends_and_opens(&told(&mut a, Access::Off).await), (1, false));
    say(&mut a, a_epoch, "a2", "anyone").await;
    assert_eq!(answer(&mut a).await.as_deref(), Some("not allowed"));
    assert_eq!(
        host_says(&table, "h3", "no").error.as_deref(),
        Some("not allowed")
    );
    let dee = table.seat("Dee").await;
    let mut d = connect(&table.origin, &table.http, None, &dee.token, true).await;
    let first = receive(&mut d).await;
    let chats = first.chats.unwrap();
    assert!(chats.snapshot && chats.conversations.is_empty());
    assert_eq!(first.message_rules.unwrap().chat, Access::Off);
    // Dee's arrival is roster news for Bo, and carries no chat.
    let news = frame_until(&mut b, |f| f.roster.is_some()).await;
    assert!(news.chats.is_none() && news.message_rules.is_none());

    // Everyone again: all of them get an empty conversation, with nothing
    // the GMs said among themselves.
    set(Audience::Everyone);
    assert_eq!(ends_and_opens(&told(&mut a, Access::All).await), (0, true));
    assert_eq!(ends_and_opens(&told(&mut b, Access::All).await), (0, true));
    assert_eq!(ends_and_opens(&told(&mut c, Access::All).await), (0, true));
    assert_eq!(ends_and_opens(&told(&mut d, Access::All).await), (0, true));
    say(&mut b, b_epoch, "b4", "four").await;
    assert_eq!(answer(&mut b).await, None);
    hears(&mut a, "four").await;
    hears(&mut c, "four").await;
    hears(&mut d, "four").await;
    // Someone joining now reads only that.
    let eli = table.seat("Eli").await;
    let mut e = connect(&table.origin, &table.http, None, &eli.token, true).await;
    let texts: Vec<String> = receive(&mut e)
        .await
        .chats
        .unwrap()
        .conversations
        .into_iter()
        .flat_map(|c| c.messages.into_iter().map(|m| m.text))
        .collect();
    assert_eq!(texts, ["four"]);
    table.close().await;
}
