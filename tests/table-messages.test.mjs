import assert from "node:assert/strict";
import { test } from "node:test";

import { TableChat } from "../src/lib/presence/chat.js";
import {
  GENERAL,
  RESEND_FOR,
  applyAck,
  applyFrame,
  conversationView,
  disconnected,
  dueSends,
  emptyChats,
  queueSend,
  rosterChanged,
  unreadCounts,
  withTimeBreaks,
} from "../src/lib/presence/conversation.js";
import { daysAgo, formatClock } from "../src/lib/presence/time.js";
import { CARD_GAP, placeCard } from "../src/lib/presence/placement.js";
import { setHapticDriver } from "../src/lib/presence/haptics.js";
import {
  composerBlocked,
  mayMessage,
  messageVisible,
  typingWords,
} from "../src/lib/presence/messages.js";

setHapticDriver(() => {});

const ME = "guest:me";
const BO = "player:bo";

function message(seq, from, text, extra = {}) {
  return { id: "id" + seq + from, seq, from, text, at: seq, ...extra };
}

function snapshot(conversations, extra = {}) {
  return { epoch: 1, chats: { snapshot: true, conversations }, ...extra };
}

test("the newest message must be visible inside the thread and the card", () => {
  const bounds = (top, bottom) => ({
    getBoundingClientRect: () => ({ top, bottom }),
  });
  const body = bounds(12, 124);
  assert.equal(messageVisible(bounds(160, 178), bounds(145, 185), body), false);
  assert.equal(messageVisible(bounds(110, 128), bounds(95, 135), body), true);
  assert.equal(messageVisible(bounds(65, 83), bounds(85, 135), body), false);
});

test("a snapshot replaces the whole set, and is never news", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "c1",
        with: BO,
        messages: [message(1, BO, "hi")],
        seenByMe: 0,
        seenByThem: 0,
        unread: 1,
      },
    ]),
  );
  assert.equal(s.synced, true);
  assert.equal(unreadCounts(s).total, 1);
  // Ended while this device was away: the next snapshot simply lacks it.
  const { arrived } = applyFrame(s, snapshot([]));
  assert.equal(s.byWith.size, 0);
  assert.deepEqual(arrived, []);
});

test("live messages from them are news; your own echo is not", () => {
  const s = emptyChats();
  applyFrame(s, snapshot([]));
  const { arrived } = applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "c1",
          with: BO,
          messages: [message(1, BO, "hey"), message(2, ME, "yo")],
          seenByMe: 0,
          seenByThem: 0,
          unread: 1,
        },
      ],
    },
  });
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].messages.length, 1);
  assert.equal(arrived[0].messages[0].text, "hey");
  // The same frame again adds nothing.
  const again = applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "c1",
          with: BO,
          messages: [message(1, BO, "hey")],
          seenByMe: 0,
          seenByThem: 0,
          unread: 1,
        },
      ],
    },
  });
  assert.equal(again.arrived.length, 0);
  assert.equal(s.byWith.get(BO).messages.length, 2);
});

test("a send waits for its snapshot, goes out once per connection, and settles", () => {
  const s = emptyChats();
  queueSend(s, { to: BO, text: "first", clientId: "m1", now: 0 });
  assert.deepEqual(dueSends(s, 0, 0), [], "nothing before the snapshot");
  applyFrame(s, snapshot([]));
  const out = dueSends(s, 0, 0);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    t: "send",
    epoch: 1,
    to: BO,
    clientId: "m1",
    text: "first",
  });
  assert.deepEqual(dueSends(s, 0, 0), [], "not twice on one connection");
  // The socket drops before any answer, and the first message is not in
  // the new snapshot: it is left to the person, never sent into what may be
  // a new meeting.
  disconnected(s);
  applyFrame(s, snapshot([]));
  assert.deepEqual(dueSends(s, 1, 10), []);
  assert.equal(conversationView(s, BO, ME).status, "unsure");
});

test("a message in a conversation is resent after a drop, for two minutes", () => {
  const s = emptyChats();
  const open = {
    cid: "c1",
    with: BO,
    messages: [],
    seenByMe: 0,
    seenByThem: 0,
    unread: 0,
  };
  applyFrame(s, snapshot([open]));
  queueSend(s, { to: BO, text: "again", clientId: "m1", now: 0 });
  assert.equal(dueSends(s, 0, 0)[0].cid, "c1");
  disconnected(s);
  applyFrame(s, snapshot([open]));
  assert.equal(dueSends(s, 1, 10).length, 1, "resent on the new socket");
  disconnected(s);
  applyFrame(s, snapshot([open]));
  assert.equal(dueSends(s, 2, RESEND_FOR + 1).length, 0);
  assert.equal(conversationView(s, BO, ME).status, "unsure");
});

test("this device keeps the last 100 messages of a conversation", () => {
  const s = emptyChats();
  applyFrame(s, snapshot([]));
  for (let i = 1; i <= 250; i++) {
    applyFrame(s, {
      chats: {
        conversations: [
          {
            cid: "c1",
            with: BO,
            messages: [message(i, BO, "m" + i)],
            seenByMe: 0,
            seenByThem: 0,
            unread: i,
          },
        ],
      },
    });
  }
  const c = s.byWith.get(BO);
  assert.equal(c.messages.length, 100);
  assert.equal(c.messages[0].seq, 151);
  assert.equal(conversationView(s, BO, ME).trimmed, true);
});

test("ack, echo and snapshot settle a send in any order, with no copies", () => {
  for (const order of [
    "ack-first",
    "echo-first",
    "snapshot-first",
    "together",
  ]) {
    const s = emptyChats();
    applyFrame(s, snapshot([]));
    queueSend(s, { to: BO, text: "hello", clientId: "m1", now: 0 });
    dueSends(s, 0, 0);
    const ack = { clientId: "m1", id: "real", cid: "c1", seq: 1 };
    const conversation = {
      cid: "c1",
      with: BO,
      messages: [
        { id: "real", seq: 1, from: ME, text: "hello", at: 1, clientId: "m1" },
      ],
      seenByMe: 1,
      seenByThem: 0,
      unread: 0,
    };
    const echo = { chats: { conversations: [conversation] } };
    if (order === "ack-first") {
      applyFrame(s, { acks: [ack] });
      applyFrame(s, echo);
    } else if (order === "echo-first") {
      applyFrame(s, echo);
      applyFrame(s, { acks: [ack] });
    } else if (order === "snapshot-first") {
      // The ack was lost with the socket; the next snapshot has the message.
      disconnected(s);
      applyFrame(s, snapshot([conversation]));
      assert.deepEqual(dueSends(s, 1, 1), [], "nothing to resend");
    } else {
      applyFrame(s, { ...echo, acks: [ack] });
    }
    const view = conversationView(s, BO, ME);
    assert.equal(view.items.length, 1, order);
    assert.equal(view.items[0].id, "real", order);
    assert.equal(view.status, "sent", order);
  }
});

test("a send into a conversation that ended, or to someone who left, fails", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "c1",
        with: BO,
        messages: [],
        seenByMe: 0,
        seenByThem: 0,
        unread: 0,
      },
    ]),
  );
  queueSend(s, { to: BO, text: "still there?", clientId: "m1", now: 0 });
  applyFrame(s, { chats: { conversations: [{ cid: "c1", ended: true }] } });
  assert.equal(conversationView(s, BO, ME).status, "failed");
  // A first message (no conversation yet) to someone who then leaves.
  queueSend(s, { to: "guest:x", text: "hi", clientId: "m2", now: 0 });
  rosterChanged(s, ["host", ME]);
  assert.equal(s.pending.get("m2").status, "failed");
});

test("a new identity drops everything of the old one", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "c1",
        with: BO,
        messages: [message(1, BO, "a")],
        seenByMe: 0,
        seenByThem: 0,
        unread: 1,
      },
    ]),
  );
  queueSend(s, { to: BO, text: "x", clientId: "m1", now: 0 });
  applyFrame(s, { epoch: 2, chats: { snapshot: true, conversations: [] } });
  assert.equal(s.byWith.size, 0);
  assert.equal(s.pending.get("m1").status, "failed");
  assert.equal(s.pending.get("m1").error, "identity changed");
});

test("acks cannot revive a send invalidated by an identity change", () => {
  const s = emptyChats();
  const now = Date.now();
  applyFrame(s, snapshot([]));
  queueSend(s, { to: BO, text: "from the old identity", clientId: "m1", now });
  assert.equal(dueSends(s, 0, now)[0].epoch, 1);

  applyFrame(
    s,
    snapshot([], {
      epoch: 2,
      acks: [{ clientId: "m1", error: "too fast", retryAfter: 0 }],
    }),
  );
  assert.deepEqual(dueSends(s, 0, now + 1_000), []);
  assert.equal(s.pending.get("m1").status, "failed");

  // A delayed error or success must not change the invalidated send either.
  applyFrame(s, {
    acks: [
      { clientId: "m1", error: "not ready" },
      { clientId: "m1", cid: "old", id: "sent", seq: 1 },
    ],
  });
  assert.equal(s.pending.get("m1").status, "failed");
  assert.equal(s.pending.get("m1").error, "identity changed");
});

test("too fast waits and goes again; a refusal fails", () => {
  const s = emptyChats();
  applyFrame(s, snapshot([]));
  queueSend(s, { to: BO, text: "x", clientId: "m1", now: 0 });
  dueSends(s, 0, 0);
  applyAck(s, { clientId: "m1", error: "too fast", retryAfter: 2000 }, 0);
  assert.deepEqual(dueSends(s, 0, 1000), []);
  assert.equal(dueSends(s, 0, 2000).length, 1);
  applyAck(s, { clientId: "m1", error: "not allowed" }, 2000);
  assert.equal(conversationView(s, BO, ME).status, "failed");
});

test("Seen marks your newest message they have read", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "c1",
        with: BO,
        messages: [
          message(1, ME, "one"),
          message(2, ME, "two"),
          message(3, BO, "ok"),
        ],
        seenByMe: 3,
        seenByThem: 1,
        unread: 0,
      },
    ]),
  );
  let view = conversationView(s, BO, ME);
  assert.equal(view.status, "sent", "two is not seen yet");
  assert.equal(view.seenId, "id1" + ME);
  applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "c1",
          with: BO,
          messages: [],
          seenByMe: 3,
          seenByThem: 2,
          unread: 0,
        },
      ],
    },
  });
  view = conversationView(s, BO, ME);
  assert.equal(view.status, "seen");
  assert.equal(view.statusFor, "id2" + ME);
});

test("a card opens beside its bubble, away from the edge, inside the area", () => {
  const area = {
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    width: 1200,
    height: 800,
  };
  const bubble = { left: 10, top: 380, width: 42, height: 42 };
  const size = { width: 300, height: 400 };
  const left = placeCard(area, bubble, "left", size);
  assert.equal(left.x, 10 + 42 + CARD_GAP);
  assert.equal(left.sheet, false);
  assert.equal(left.origin.x, 10 + 21 - left.x, "grows from the bubble");
  const right = placeCard(area, { ...bubble, left: 1148 }, "right", size);
  assert.equal(right.x, 1148 - CARD_GAP - 300);
  // Near the top: clamped inside.
  const high = placeCard(area, { ...bubble, top: 0 }, "left", size);
  assert.equal(high.y, CARD_GAP);
  // A phone: a sheet across the bottom, or the top when docked at the bottom.
  const phone = {
    left: 0,
    top: 0,
    right: 375,
    bottom: 800,
    width: 375,
    height: 800,
  };
  const sheet = placeCard(phone, bubble, "left", size);
  assert.equal(sheet.sheet, true);
  assert.equal(sheet.width, 375 - 2 * CARD_GAP);
  assert.equal(sheet.y, 800 - CARD_GAP - 400);
  assert.equal(placeCard(phone, bubble, "bottom", size).y, CARD_GAP);
  // A keyboard can leave just a short, panned strip of the phone viewport.
  const short = { ...phone, top: 85, bottom: 205, height: 120 };
  assert.equal(placeCard(short, bubble, "left", size).y, short.top + CARD_GAP);
});

test("the chat controller resends on a new socket after its snapshot", async () => {
  const sent = [];
  let up = true;
  const chat = new TableChat({
    send: (command) => {
      if (!up) return false;
      sent.push(command);
      return true;
    },
    now: () => 0,
  });
  const open = {
    cid: "c1",
    with: BO,
    messages: [],
    seenByMe: 0,
    seenByThem: 0,
    unread: 0,
  };
  chat.receive({
    you: ME,
    epoch: 4,
    chats: { snapshot: true, conversations: [open] },
  });
  chat.sendMessage(BO, "  hello  ");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "hello");
  assert.equal(sent[0].epoch, 4);
  chat.connected(false);
  up = false;
  chat.sendMessage(BO, "while down");
  chat.connected(true);
  up = true;
  assert.equal(sent.length, 1, "waits for the snapshot");
  chat.receive({ epoch: 4, chats: { snapshot: true, conversations: [open] } });
  assert.deepEqual(
    sent.slice(1).map((c) => c.text),
    ["hello", "while down"],
  );
  chat.dispose();
});

test("the hosting window's chat takes acks straight from its commands", async () => {
  const chat = new TableChat({
    send: (command) =>
      Promise.resolve(
        command.t === "send"
          ? { clientId: command.clientId, id: "m", cid: "c", seq: 1 }
          : undefined,
      ),
    now: () => 0,
  });
  chat.you = "host";
  chat.receive({ chats: { snapshot: true, conversations: [] } });
  const shown = [];
  const fake = {
    setSectionState: (_, state) => shown.push(state),
    setUnread() {},
    setActivity() {},
    addEventListener() {},
    removeEventListener() {},
  };
  chat.attach(fake);
  chat.sendMessage(BO, "hi");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const view = shown.at(-1).view(BO);
  assert.equal(view.items.length, 1);
  assert.equal(view.status, "sent");
  chat.dispose();
});

test("the general conversation is everyone's: others' words are news, nothing is Seen, typers are named", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "g",
        with: GENERAL,
        messages: [],
        seenByMe: 0,
        seenByThem: 0,
        unread: 0,
        muted: false,
      },
    ]),
  );
  assert.ok(s.byWith.has(GENERAL), "the table has a general conversation");
  const { arrived } = applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "g",
          with: GENERAL,
          messages: [
            message(1, BO, "hi all"),
            message(2, ME, "hey", { clientId: "mine" }),
          ],
          unread: 1,
          muted: false,
        },
      ],
    },
  });
  assert.deepEqual(
    arrived.map((a) => [a.with, a.messages.map((m) => m.text), a.muted]),
    [[GENERAL, ["hi all"], false]],
  );
  applyFrame(s, { generalTyping: [BO, "player:cy"] });
  const view = conversationView(s, GENERAL, ME);
  assert.equal(view.general, true);
  assert.equal(view.typing, true);
  assert.deepEqual(view.typers, [BO, "player:cy"]);
  assert.equal(view.items[0].from, BO);
  assert.equal(view.items[1].mine, true);
  assert.equal(view.status, "sent", "nothing there is ever Seen");
  assert.equal(conversationView(s, BO, ME).typing, false);
  // A first message to the table is never "not at the table".
  queueSend(s, { to: GENERAL, text: "x", clientId: "q", now: 0 });
  s.pending.get("q").cid = null;
  rosterChanged(s, [BO]);
  assert.equal(s.pending.get("q").status, "sending");
  disconnected(s);
  assert.deepEqual(s.generalTyping, []);
  assert.equal(typingWords([]), "");
  assert.equal(typingWords(["Bo"]), "Bo is typing");
  assert.equal(typingWords(["Ava", "Bo"]), "Ava and Bo are typing");
  assert.equal(
    typingWords(["Ava", "Bo", "Cy"]),
    "Ava, Bo and 1 other is typing",
  );
  assert.equal(
    typingWords(["Ava", "Bo", "Cy", "Di"]),
    "Ava, Bo and 2 others are typing",
  );
  // Everyone may write there, whatever the players' switch says.
  const state = {
    online: true,
    synced: true,
    rules: { playersMayMessage: false },
  };
  const me = { key: ME, role: "guest" };
  assert.equal(
    composerBlocked(state, me, { key: GENERAL, general: true }),
    null,
  );
  assert.match(
    composerBlocked(state, me, { key: BO, role: "player", name: "Bo" }),
    /turned off/,
  );
});

test("a muted conversation counts for nothing and its news is quiet", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([
      {
        cid: "c1",
        with: BO,
        messages: [message(1, BO, "psst")],
        seenByMe: 0,
        seenByThem: 0,
        unread: 1,
        muted: true,
      },
    ]),
  );
  assert.deepEqual(unreadCounts(s), { per: {}, total: 0, muted: [BO] });
  assert.equal(conversationView(s, BO, ME).muted, true);
  const { arrived } = applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "c1",
          with: BO,
          messages: [message(2, BO, "again")],
          unread: 2,
          muted: true,
        },
      ],
    },
  });
  assert.equal(arrived[0].muted, true);
  // Unmuting reads as one, and the count is back.
  applyFrame(s, {
    chats: {
      conversations: [
        { cid: "c1", with: BO, messages: [], unread: 2, muted: false },
      ],
    },
  });
  assert.deepEqual(unreadCounts(s), { per: { [BO]: 2 }, total: 2, muted: [] });
  // A host older than muting says nothing of it: it stays as it was.
  applyFrame(s, {
    chats: {
      conversations: [{ cid: "c1", with: BO, messages: [], unread: 3 }],
    },
  });
  assert.equal(conversationView(s, BO, ME).muted, false);
  assert.equal(conversationView(s, BO, ME).unread, 3);
});

test("the chat controller mutes by key or id, and muted arrivals make no noise", () => {
  const sent = [];
  const chat = new TableChat({
    send: (command) => {
      sent.push(command);
      return true;
    },
    now: () => 0,
  });
  let envelopes = 0;
  const states = [];
  const fake = {
    roster: [{ key: BO, name: "Bo" }],
    muted: null,
    setSectionState: (_, state) => states.push(state),
    setUnread() {},
    setMuted(keys) {
      fake.muted = keys;
    },
    setActivity() {},
    messageArrived() {
      envelopes += 1;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  chat.attach(fake);
  chat.receive({
    you: ME,
    epoch: 1,
    chats: {
      snapshot: true,
      conversations: [
        { cid: "g", with: GENERAL, messages: [], unread: 0, muted: true },
        { cid: "c1", with: BO, messages: [], unread: 0 },
      ],
    },
  });
  assert.deepEqual(fake.muted, [GENERAL]);
  const state = states.at(-1);
  assert.equal(state.general, true);
  assert.equal(state.nameOf(BO), "Bo");
  assert.equal(state.nameOf("player:zed"), "Someone");
  assert.equal(chat.mute(GENERAL, false), true);
  assert.equal(chat.mute("c1", true), true);
  assert.deepEqual(
    sent.map((c) => [c.t, c.epoch, c.cid, c.on]),
    [
      ["mute", 1, "g", false],
      ["mute", 1, "c1", true],
    ],
  );
  // Words in the muted general conversation come without an envelope;
  // Bo's come with one.
  chat.receive({
    chats: {
      conversations: [
        {
          cid: "g",
          with: GENERAL,
          messages: [message(1, BO, "all")],
          unread: 1,
          muted: true,
        },
        { cid: "c1", with: BO, messages: [message(1, BO, "you")], unread: 1 },
      ],
    },
  });
  assert.equal(envelopes, 1);
  chat.dispose();
});

test("a host without a general conversation shows none", () => {
  const chat = new TableChat({ send: () => true, now: () => 0 });
  const states = [];
  const fake = {
    setSectionState: (_, state) => states.push(state),
    setUnread() {},
    setMuted() {},
    setActivity() {},
    addEventListener() {},
    removeEventListener() {},
  };
  chat.attach(fake);
  chat.receive({
    you: ME,
    epoch: 1,
    chats: { snapshot: true, conversations: [] },
  });
  assert.equal(states.at(-1).general, false);
  chat.dispose();
});

test("a time line goes above the first message and after every pause", () => {
  const noon = new Date(2026, 10, 20, 12, 0).getTime();
  const min = 60_000;
  const items = [
    { id: "a", at: noon },
    { id: "b", at: noon + 2 * min },
    { id: "c", at: noon + 9 * min },
    { id: "d", at: noon + 10 * min, pending: "sending" },
  ];
  const shown = withTimeBreaks(items).map((i) => i.id);
  assert.deepEqual(shown, ["time:a", "a", "b", "time:c", "c", "d"]);
  // Host times are moved onto this clock; pending ones already are.
  const ahead = withTimeBreaks(items, { offset: 3 * min });
  assert.equal(ahead[0].at, noon + 3 * min);
  // A pause across midnight always gets a line, however short.
  const late = new Date(2026, 10, 20, 23, 58).getTime();
  const marks = withTimeBreaks([
    { id: "x", at: late },
    { id: "y", at: late + 3 * min },
  ]).map((i) => i.id);
  assert.deepEqual(marks, ["time:x", "x", "time:y", "y"]);
});

test("times read as today, yesterday, the weekday, then the date", () => {
  const now = new Date(2026, 10, 20, 9, 0).getTime();
  const at = (d, h) => new Date(2026, 10, d, h, 30).getTime();
  assert.equal(daysAgo(at(20, 8), now), 0);
  assert.equal(daysAgo(at(19, 23), now), 1, "late last night is yesterday");
  assert.equal(daysAgo(at(14, 12), now), 6);
  const today = formatClock(at(20, 8), now, "en-GB");
  assert.match(today, /^0?8:30$/);
  assert.match(formatClock(at(19, 23), now, "en-GB"), /^Yesterday 23:30$/);
  assert.match(formatClock(at(16, 10), now, "en-GB"), /^Monday 10:30$/);
  assert.match(formatClock(at(2, 10), now, "en-GB"), /^2 Nov 10:30$/);
});

test("a late answer cannot revive a send whose conversation ended", () => {
  const s = emptyChats();
  const open = {
    cid: "c1",
    with: BO,
    messages: [],
    seenByMe: 0,
    seenByThem: 0,
    unread: 0,
  };
  applyFrame(s, snapshot([open]));
  queueSend(s, { to: BO, text: "bye?", clientId: "m1", now: 0 });
  dueSends(s, 0, 0);
  applyFrame(s, { chats: { conversations: [{ cid: "c1", ended: true }] } });
  assert.equal(
    applyAck(s, { clientId: "m1", id: "x", cid: "c1", seq: 1 }),
    false,
  );
  assert.equal(s.pending.get("m1").status, "failed");
});

test("every snapshot is a new generation, so the card treats it as history", () => {
  const s = emptyChats();
  applyFrame(s, snapshot([]));
  const first = conversationView(s, BO, ME).generation;
  applyFrame(s, {
    chats: {
      conversations: [
        {
          cid: "c1",
          with: BO,
          messages: [message(1, BO, "hi")],
          seenByMe: 0,
          seenByThem: 0,
          unread: 1,
        },
      ],
    },
  });
  assert.equal(
    conversationView(s, BO, ME).generation,
    first,
    "live updates keep it",
  );
  applyFrame(s, snapshot([]));
  assert.ok(conversationView(s, BO, ME).generation > first);
});

// ---- The Chat plugin: what the host's `messageRules.chat` allows ----------

const HOST = { key: "host", role: "host" };
const HELPER = { key: "player:helper", role: "gm", name: "Ava" };
const PLAYER = { key: ME, role: "player", name: "Me" };
const OTHER = { key: BO, role: "player", name: "Bo" };
const TABLE = { key: GENERAL, general: true };

test("chat on for everyone is as it was, and an older host says nothing", () => {
  for (const rules of [
    { playersMayMessage: true },
    { playersMayMessage: true, chat: "all" },
    // Not a word this version knows: read as the open default, since the
    // host enforces the real rule either way.
    { playersMayMessage: true, chat: "everyone" },
    undefined,
  ]) {
    assert.equal(mayMessage(PLAYER, TABLE, rules), true);
    assert.equal(mayMessage(PLAYER, HOST, rules), true);
    assert.equal(mayMessage(HOST, PLAYER, rules), true);
    assert.equal(mayMessage(PLAYER, OTHER, rules), true);
  }
});

test("chat off closes every message box, the table's included", () => {
  const rules = { playersMayMessage: true, chat: "off" };
  const state = { online: true, synced: true, rules };
  for (const [me, them] of [
    [PLAYER, TABLE],
    [PLAYER, HOST],
    [PLAYER, OTHER],
    [HOST, PLAYER],
    [HOST, HELPER],
    [HOST, TABLE],
  ]) {
    assert.equal(mayMessage(me, them, rules), false);
    // A player is told it is off; the GM hosting the table is told that
    // they can change it, and where.
    assert.match(
      composerBlocked(state, me, them),
      me === HOST
        ? /off for you\. You can choose.*under Plugins/
        : /switched off/,
    );
  }
  // A GM seated on their own device does not hold the switch: they are
  // told who does.
  assert.match(
    composerBlocked(state, HELPER, HOST),
    /off for you\. Whoever runs the table chooses.*under Plugins/,
  );
});

test("chat for one side only lets that side write among themselves", () => {
  const rules = { playersMayMessage: true, chat: "side" };
  const state = { online: true, synced: true, rules };
  // Players only, from a player's seat.
  assert.equal(mayMessage(PLAYER, TABLE, rules), true);
  assert.equal(mayMessage(PLAYER, OTHER, rules), true);
  assert.equal(mayMessage(PLAYER, HOST, rules), false);
  assert.equal(mayMessage(PLAYER, HELPER, rules), false);
  assert.equal(composerBlocked(state, PLAYER, TABLE), null);
  assert.equal(composerBlocked(state, PLAYER, OTHER), null);
  assert.match(composerBlocked(state, PLAYER, HOST), /players only/);
  // GM only, from a GM's seat.
  assert.equal(mayMessage(HOST, TABLE, rules), true);
  assert.equal(mayMessage(HOST, HELPER, rules), true);
  assert.equal(mayMessage(HELPER, HOST, rules), true);
  assert.equal(mayMessage(HOST, PLAYER, rules), false);
  assert.match(composerBlocked(state, HOST, PLAYER), /GMs only/);
  // The players' own switch still applies within their side.
  const quiet = { playersMayMessage: false, chat: "side" };
  assert.equal(mayMessage(PLAYER, OTHER, quiet), false);
  assert.equal(mayMessage(PLAYER, TABLE, quiet), true);
  assert.match(
    composerBlocked({ ...state, rules: quiet }, PLAYER, OTHER),
    /between players/,
  );
});

test("the GM switching chat away mid-session empties this device", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot(
      [
        { cid: "g", with: GENERAL, messages: [message(1, BO, "hi all")] },
        { cid: "h", with: "host", messages: [message(1, "host", "psst")] },
      ],
      { messageRules: { playersMayMessage: true, chat: "all" } },
    ),
  );
  assert.equal(s.byWith.has(GENERAL), true);
  queueSend(s, { to: "host", text: "on my way", clientId: "c1", now: 0 });

  // Chat goes GM only: the host ends both conversations and says so.
  const { changed } = applyFrame(s, {
    chats: {
      conversations: [
        { cid: "g", ended: true },
        { cid: "h", ended: true },
      ],
    },
    messageRules: { playersMayMessage: true, chat: "off" },
  });
  assert.equal(changed, true);
  assert.equal(s.byWith.size, 0, "no Table bubble, no conversations");
  assert.equal(s.rules.chat, "off");
  assert.deepEqual(unreadCounts(s), { per: {}, total: 0, muted: [] });
  // What was on its way is shown as not sent, never resent later.
  assert.equal(s.pending.get("c1").status, "failed");
  assert.deepEqual(dueSends(s, 1), []);

  // Back on for everyone: a new, empty conversation under a new id.
  applyFrame(s, {
    chats: { conversations: [{ cid: "g2", with: GENERAL, messages: [] }] },
    messageRules: { playersMayMessage: true, chat: "all" },
  });
  assert.equal(s.byWith.get(GENERAL).cid, "g2");
  assert.deepEqual(conversationView(s, GENERAL).items, []);
  assert.equal(s.rules.chat, "all");
});

test("someone chat is off for starts with nothing at all", () => {
  const s = emptyChats();
  applyFrame(
    s,
    snapshot([], { messageRules: { playersMayMessage: true, chat: "off" } }),
  );
  assert.equal(s.synced, true);
  assert.equal(s.byWith.has(GENERAL), false);
  assert.match(
    composerBlocked({ online: true, synced: true, rules: s.rules }, PLAYER, {
      ...HOST,
      name: "GM",
    }),
    /switched off/,
  );
});
