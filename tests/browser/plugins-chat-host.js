/* global window, queueMicrotask */
// A stand-in for the table's host, for the plugin walkthrough: it relays
// chat between the fixture's two windows by the Chat plugin's audience,
// with frames shaped like the real host's. The rule itself is tested in
// Rust (src-tauri/src/table/share/chat.rs and the message hub); this only
// has to be faithful enough to show what the windows do with those frames.
import { TableChat } from "@/lib/table-presence.js";

export const GM = "host";
export const MIRA = "player:mira";
export const PEOPLE = [
  { key: GM, name: "Game Master", role: "host", state: "active" },
  { key: MIRA, name: "Mira", role: "player", state: "active" },
  { key: "player:bo", name: "Bo", role: "player", state: "active" },
];

const gmSide = (key) => key === GM;
// Off until the GM switches it on, like every plugin.
const audience = () => window.audiences.chat ?? "off";
const admits = (key) =>
  audience() === "everyone" ||
  (audience() === "gm" && gmSide(key)) ||
  (audience() === "players" && !gmSide(key));

let general = { cid: "general-1", with: "general", messages: [], seen: {} };
let generals = 1;
// Whether each side could have read all of the general conversation.
let readBy = { gm: true, players: true };
const privates = new Map();
const pairOf = (a, b) => [a, b].sort().join("|");

function conversationFor(key, c, from = 0) {
  const seen = c.seen[key] ?? 0;
  return {
    cid: c.cid,
    with: c.with ?? (c.a === key ? c.b : c.a),
    messages: c.messages
      .filter((m) => m.seq > from)
      .map(({ clientId, ...m }) => (m.from === key ? { ...m, clientId } : m)),
    seenByMe: seen,
    seenByThem: 0,
    unread: c.messages.filter((m) => m.from !== key && m.seq > seen).length,
    muted: false,
  };
}

function snapshot(key) {
  const mine = admits(key)
    ? [
        general,
        ...[...privates.values()].filter((c) => c.a === key || c.b === key),
      ]
    : [];
  return {
    you: key,
    epoch: 1,
    roster: PEOPLE,
    chats: {
      snapshot: true,
      conversations: mine.map((c) => conversationFor(key, c)),
    },
    typing: [],
    generalTyping: [],
    messageRules: {
      playersMayMessage: true,
      chat: !admits(key) ? "off" : audience() === "everyone" ? "all" : "side",
    },
  };
}

const windows = new Map();

function command(key, c) {
  const chat = windows.get(key);
  if (c.t === "seen") {
    const conversation =
      c.cid === general.cid
        ? general
        : [...privates.values()].find((p) => p.cid === c.cid);
    if (!conversation || !admits(key)) return;
    conversation.seen[key] = Math.max(conversation.seen[key] ?? 0, c.seq);
    chat.receive({
      chats: { conversations: [conversationFor(key, conversation, Infinity)] },
    });
    return;
  }
  if (c.t !== "send") return;
  const refuse = () =>
    chat.receive({ acks: [{ clientId: c.clientId, error: "not allowed" }] });
  if (!admits(key)) return refuse();
  let conversation = general;
  if (c.to !== "general") {
    if (!admits(c.to)) return refuse();
    const pair = pairOf(key, c.to);
    if (!privates.has(pair)) {
      privates.set(pair, {
        cid: "private-" + pair,
        a: key,
        b: c.to,
        messages: [],
        seen: {},
      });
    }
    conversation = privates.get(pair);
  }
  const seq = conversation.messages.length + 1;
  conversation.messages.push({
    id: conversation.cid + "-" + seq,
    seq,
    from: key,
    text: c.text.trim(),
    at: Date.now(),
    clientId: c.clientId,
  });
  conversation.seen[key] = seq;
  // To each window of someone in the conversation that chat is on for.
  for (const [other, window_] of windows) {
    const inIt =
      conversation === general ||
      conversation.a === other ||
      conversation.b === other;
    if (!inIt || !admits(other)) continue;
    window_.receive({
      chats: { conversations: [conversationFor(other, conversation, seq - 1)] },
      ...(other === key && {
        acks: [
          {
            clientId: c.clientId,
            id: conversation.cid + "-" + seq,
            cid: conversation.cid,
            seq,
          },
        ],
      }),
    });
  }
}

// The GM changed who has chat: what it no longer allows ends, a side let
// back in starts the general conversation afresh, and every window is
// sent its whole set again.
window.addEventListener("audiences", () => {
  const now = audience();
  if (now !== "off") {
    const sides = { gm: now !== "players", players: now !== "gm" };
    if ((sides.gm && !readBy.gm) || (sides.players && !readBy.players)) {
      generals += 1;
      general = {
        cid: "general-" + generals,
        with: "general",
        messages: [],
        seen: {},
      };
    }
    readBy = sides;
  }
  for (const [pair, c] of privates) {
    if (!admits(c.a) || !admits(c.b)) privates.delete(pair);
  }
  for (const [key, chat] of windows) chat.receive(snapshot(key));
});

/** The chat of the window where `key` sits: the app's own controller. */
export function chatOf(key) {
  if (!windows.has(key)) {
    const chat = new TableChat({
      send: (c) => {
        queueMicrotask(() => command(key, c));
        return true;
      },
    });
    windows.set(key, chat);
    chat.receive(snapshot(key));
  }
  return windows.get(key);
}
