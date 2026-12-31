import assert from "node:assert/strict";
import { test } from "node:test";

import { TableGames } from "../src/lib/games/controller.js";
import {
  holdsSeat,
  invitable,
  isOut,
  nameOf,
  outcomeText,
  playerCount,
  roomActions,
  roomStatus,
  seatIndex,
  sortedRooms,
  yourTurn,
} from "../src/lib/games/lobby.js";

const ME = "guest:me";
const BO = "player:bo";
const CY = "player:cy";
const ROSTER = [
  { key: "host", name: "Dana", role: "host", state: "active" },
  { key: ME, name: "Me", role: "guest", state: "active" },
  { key: BO, name: "Bo", role: "player", state: "active" },
  { key: CY, name: "Cy", role: "player", state: "active" },
];
const NOUGHTS = {
  id: "noughts",
  name: "Noughts & Crosses",
  blurb: "",
  min: 2,
  max: 2,
};
const BOXES = { id: "boxes", name: "Dots & Boxes", blurb: "", min: 2, max: 4 };
const MINES = { id: "mines", name: "Minesweeper", blurb: "", min: 1, max: 1 };
const CATALOGUE = [NOUGHTS, BOXES, MINES];

function room(over = {}) {
  return {
    id: "r1",
    game: "noughts",
    creator: ME,
    seats: [ME],
    phase: "waiting",
    watching: 0,
    seq: 1,
    updatedAt: 1,
    ...over,
  };
}

function frame(
  rooms,
  rules = { enabled: true, games: ["noughts", "boxes", "mines"] },
) {
  return {
    you: ME,
    epoch: 3,
    roster: ROSTER,
    games: { rules, catalogue: CATALOGUE, rooms },
  };
}

test("player counts read as people do", () => {
  assert.equal(playerCount(NOUGHTS), "2 players");
  assert.equal(playerCount(BOXES), "2–4 players");
  assert.equal(playerCount(MINES), "1 player");
  assert.equal(playerCount(null), "");
});

test("seats, turns and names", () => {
  const r = room({ seats: [ME, BO], phase: "playing", turn: 1 });
  assert.equal(seatIndex(r, ME), 0);
  assert.equal(seatIndex(r, CY), -1);
  assert.equal(seatIndex(r, null), -1);
  assert.equal(yourTurn(r, ME), false);
  assert.equal(yourTurn(r, BO), true);
  assert.equal(yourTurn(room({ seats: [ME, BO] }), ME), false, "not started");
  assert.equal(nameOf(ROSTER, ME, ME), "You");
  assert.equal(nameOf(ROSTER, BO, ME), "Bo");
  assert.equal(nameOf(ROSTER, "host", ME), "Dana");
  assert.equal(nameOf([], "host", ME), "GM");
  assert.equal(nameOf([], "guest:gone", ME), "Someone");
});

test("a room's status says what it is waiting for", () => {
  assert.equal(
    roomStatus(room(), NOUGHTS, ROSTER, ME),
    "Waiting for 1 more player",
  );
  assert.equal(
    roomStatus(room({ game: "boxes", seats: [ME, BO] }), BOXES, ROSTER, ME),
    "Ready: 2 of 4 seated",
  );
  assert.equal(
    roomStatus(room({ seats: [ME, BO] }), NOUGHTS, ROSTER, ME),
    "Ready to start",
  );
  const playing = room({ seats: [ME, BO], phase: "playing", turn: 0 });
  assert.equal(roomStatus(playing, NOUGHTS, ROSTER, ME), "Your move");
  assert.equal(roomStatus(playing, NOUGHTS, ROSTER, BO), "Me to move");
  assert.equal(roomStatus(playing, NOUGHTS, ROSTER, CY), "Me to move");
});

test("outcomes are told from each seat's point of view", () => {
  const won = room({
    seats: [ME, BO],
    phase: "over",
    outcome: { kind: "win", seat: 1 },
  });
  assert.equal(outcomeText(won, ROSTER, ME), "Bo won");
  assert.equal(outcomeText(won, ROSTER, BO), "You won");
  assert.equal(
    outcomeText(room({ phase: "over", outcome: { kind: "draw" } }), ROSTER, ME),
    "A draw",
  );
  const lost = room({
    game: "mines",
    phase: "over",
    outcome: { kind: "lost" },
  });
  assert.equal(outcomeText(lost, ROSTER, ME), "You lost");
  assert.equal(outcomeText(lost, ROSTER, CY), "Me lost");
  const gone = room({
    seats: [ME, BO],
    phase: "over",
    outcome: { kind: "abandoned", by: BO },
  });
  assert.equal(outcomeText(gone, ROSTER, ME), "Bo left");
  assert.equal(outcomeText(gone, ROSTER, BO), "You left");
  assert.equal(roomStatus(gone, NOUGHTS, ROSTER, ME), "Bo left");
});

test("what a person may do with a room", () => {
  const waiting = room();
  assert.deepEqual(roomActions(waiting, NOUGHTS, BO), {
    join: true,
    start: false,
    leave: false,
    close: false,
    invite: false,
    watch: true,
  });
  // Seated elsewhere: no joining a second game.
  assert.equal(roomActions(waiting, NOUGHTS, BO, true).join, false);
  // Nobody (no identity yet) cannot join.
  assert.equal(roomActions(waiting, NOUGHTS, null).join, false);
  // The opener may leave while waiting (the host hands the room on, or
  // closes it when nobody is left), and start once enough are in but
  // seats are still open. Nobody closes a waiting room from here.
  assert.deepEqual(roomActions(waiting, NOUGHTS, ME), {
    join: false,
    start: false,
    leave: true,
    close: false,
    invite: true,
    watch: true,
  });
  const boxes = room({ game: "boxes", seats: [ME, BO] });
  assert.equal(roomActions(boxes, BOXES, ME).start, true);
  assert.equal(roomActions(boxes, BOXES, BO).start, false, "not the opener");
  assert.equal(roomActions(boxes, BOXES, BO).invite, true, "anyone seated");
  const full = room({ seats: [ME, BO] });
  assert.equal(roomActions(full, NOUGHTS, CY).join, false, "full");
  assert.equal(roomActions(full, NOUGHTS, ME).start, false, "starts itself");
  assert.equal(roomActions(full, NOUGHTS, ME).invite, false, "no seat left");
  const playing = room({ seats: [ME, BO], phase: "playing", turn: 0 });
  assert.equal(roomActions(playing, BOXES, ME).invite, false, "under way");
  assert.equal(roomActions(playing, NOUGHTS, ME).leave, true, "give up");
  assert.equal(roomActions(playing, NOUGHTS, ME).close, false);
  assert.equal(roomActions(playing, NOUGHTS, CY).join, false);
  const over = room({
    seats: [ME, BO],
    phase: "over",
    outcome: { kind: "draw" },
  });
  assert.equal(
    roomActions(over, NOUGHTS, BO).close,
    true,
    "seated may clear it",
  );
  assert.equal(
    roomActions(over, NOUGHTS, CY).close,
    false,
    "a watcher may not",
  );
  assert.equal(roomActions(over, NOUGHTS, BO).leave, false);
});

test("a game with no turn says whom it waits for", () => {
  // Battleships while both sides set up: no turn, Bo is ready, Me is not.
  const setup = room({
    game: "battleships",
    seats: [ME, BO],
    phase: "playing",
    awaits: [0],
  });
  assert.equal(yourTurn(setup, ME), true);
  assert.equal(yourTurn(setup, BO), false);
  assert.equal(yourTurn(setup, CY), false, "watching");
  assert.equal(roomStatus(setup, null, ROSTER, ME), "Waiting for you");
  assert.equal(roomStatus(setup, null, ROSTER, BO), "Waiting for Me");
  const both = { ...setup, awaits: [0, 1] };
  assert.equal(roomStatus(both, null, ROSTER, CY), "Waiting for Me and Bo");
  assert.equal(
    roomStatus({ ...setup, awaits: [] }, null, ROSTER, ME),
    "Playing",
  );
  // The badge on the Games button counts it.
  const games = new TableGames({ send: () => true });
  games.receive(frame([setup]));
  assert.equal(games.attention.turns, 1);
  games.receive(frame([{ ...setup, awaits: [1] }]));
  assert.equal(games.attention.turns, 0);
});

test("a seat out of a game that goes on is free to play elsewhere", () => {
  const liars = room({
    game: "liars",
    seats: [ME, BO, CY],
    phase: "playing",
    turn: 1,
    out: [0],
  });
  assert.equal(isOut(liars, ME), true);
  assert.equal(isOut(liars, BO), false);
  assert.equal(isOut(liars, "player:nobody"), false);
  assert.equal(holdsSeat(liars, ME), false);
  assert.equal(holdsSeat(liars, BO), true);
  // Nothing to give up, and the game is not theirs to end.
  assert.equal(roomActions(liars, null, ME).leave, false);
  assert.equal(roomActions(liars, null, BO).leave, true);
  // Once it is over nobody is out any more.
  assert.equal(isOut({ ...liars, phase: "over" }, ME), false);
  // The controller no longer counts it as their game, so New game works.
  const games = new TableGames({ send: () => true });
  games.receive(frame([liars]));
  assert.equal(games.view().mine, null);
  games.receive(frame([{ ...liars, out: [] }]));
  assert.equal(games.view().mine.id, "r1");
});

test("the lobby lists your games first, then waiting, playing, over", () => {
  const rooms = [
    room({ id: "over", phase: "over", seats: [BO, CY], updatedAt: 9 }),
    room({ id: "theirs", phase: "playing", seats: [BO, CY], updatedAt: 5 }),
    room({ id: "waiting-old", seats: [BO], creator: BO, updatedAt: 1 }),
    room({ id: "waiting-new", seats: [CY], creator: CY, updatedAt: 2 }),
    room({ id: "mine", phase: "playing", seats: [ME, BO], updatedAt: 3 }),
  ];
  assert.deepEqual(
    sortedRooms(rooms, ME).map((r) => r.id),
    ["mine", "waiting-new", "waiting-old", "theirs", "over"],
  );
  assert.equal(rooms[0].id, "over", "the input is left alone");
});

test("the controller sends commands with the seat's epoch and follows acks", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  assert.equal(games.enabled, false);
  assert.deepEqual(games.attention, { turns: 0, open: 0 });
  games.receive(frame([]));
  assert.equal(games.enabled, true);
  assert.equal(games.you, ME);
  assert.deepEqual(
    games.view().catalogue.map((g) => g.id),
    ["noughts", "boxes", "mines"],
  );

  const id = games.create("noughts");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].t, "gameCreate");
  assert.equal(sent[0].epoch, 3);
  assert.equal(sent[0].clientId, id);
  assert.equal(sent[0].game, "noughts");
  assert.equal(games.busy, true);

  // The room arrives with its ack: the controller opens it and tells the
  // host what this socket is looking at.
  games.receive({
    games: {
      rules: { enabled: true, games: ["noughts"] },
      catalogue: CATALOGUE,
      rooms: [room()],
    },
    gameAcks: [{ clientId: id, room: "r1" }],
  });
  assert.equal(games.busy, false);
  assert.equal(games.openRoom, "r1");
  assert.deepEqual(sent[1], { t: "gameWatch", epoch: 3, room: "r1" });
  assert.equal(games.view().open.id, "r1");
  assert.equal(games.view().mine.id, "r1");

  // A refusal is shown and nothing opens.
  const bad = games.join("nowhere");
  games.receive({ gameAcks: [{ clientId: bad, error: "that game is gone" }] });
  assert.equal(games.view().error, "that game is gone");
  assert.equal(games.openRoom, "r1");

  // The room starts and it is this person's move: attention says so.
  games.receive(
    frame([room({ seats: [ME, BO], phase: "playing", turn: 0, seq: 2 })]),
  );
  assert.deepEqual(games.attention, { turns: 1, open: 1 });
  assert.equal(games.view().error, null, "news clears the last refusal");
  games.move("r1", { cell: 4 });
  const move = sent.at(-1);
  assert.equal(move.t, "gameMove");
  assert.deepEqual(move.move, { cell: 4 });

  // The room goes away: back to the lobby, and the host is told.
  games.receive(frame([]));
  assert.equal(games.openRoom, null);
  assert.deepEqual(sent.at(-1), { t: "gameWatch", epoch: 3, room: null });
  assert.deepEqual(games.attention, { turns: 0, open: 0 });
});

test("the controller copes with no socket and a reconnect", () => {
  let online = true;
  const sent = [];
  const games = new TableGames({
    send: (c) => {
      if (!online) return false;
      sent.push(c);
      return true;
    },
  });
  games.receive(frame([room({ seats: [BO], creator: BO })]));
  online = false;
  assert.equal(games.join("r1"), null);
  assert.equal(games.view().error, "The table cannot be reached right now.");
  assert.equal(games.busy, false);
  games.connected(false);
  assert.equal(games.view().online, false);
  online = true;
  games.open("r1");
  assert.equal(sent.length, 0, "nothing goes out while offline");
  // Back: the new socket is told what this device is looking at.
  games.connected(true);
  assert.deepEqual(sent.at(-1), { t: "gameWatch", epoch: 3, room: "r1" });
  assert.equal(games.view().online, true);
});

test("the controller tells listeners when its picture changes, until disposed", () => {
  let calls = 0;
  const games = new TableGames({ send: () => true });
  const stop = games.onChange(() => calls++);
  games.receive(frame([]));
  assert.equal(calls, 1);
  games.receive({ version: 1 });
  assert.equal(calls, 1, "a frame without games or roster changes nothing");
  stop();
  games.receive(frame([]));
  assert.equal(calls, 1);
  games.onChange(() => calls++);
  games.dispose();
  games.receive(frame([]));
  assert.equal(calls, 1, "nothing after dispose");
});

test("the games switched off hide the lobby and turn the attention off", () => {
  const games = new TableGames({ send: () => true });
  games.receive(frame([room({ seats: [ME, BO], phase: "playing", turn: 0 })]));
  assert.deepEqual(games.attention, { turns: 1, open: 1 });
  games.receive(frame([], { enabled: false, games: [] }));
  assert.equal(games.enabled, false);
  assert.deepEqual(games.attention, { turns: 0, open: 0 });
  assert.deepEqual(games.view().catalogue, []);
});

test("who can be invited to your game", async () => {
  const { canInvite } = await import("../src/lib/games/card.js");
  const waiting = room({ seats: [ME] });
  assert.equal(canInvite({ key: BO, role: "player" }, waiting), true);
  assert.equal(canInvite({ key: CY, role: "guest" }, waiting), true);
  assert.equal(
    canInvite({ key: ME, role: "guest", self: true }, waiting),
    false,
  );
  assert.equal(
    canInvite({ key: BO, role: "player", stale: true }, waiting),
    false,
  );
  assert.equal(canInvite({ key: "host", role: "host" }, waiting), false);
  assert.equal(canInvite({ key: BO, role: "gm" }, waiting), false);
  assert.equal(
    canInvite({ key: BO, role: "player" }, room({ seats: [ME, BO] })),
    false,
    "already in",
  );
  assert.equal(canInvite({ key: BO, role: "player" }, null), false);
});

test("who the board's Invite button lists", () => {
  const names = (people) => people.map((e) => e.name);
  // Players and guests not yet in: never you, never the GM.
  assert.deepEqual(names(invitable(room({ seats: [ME] }), ROSTER, ME)), [
    "Bo",
    "Cy",
  ]);
  assert.deepEqual(names(invitable(room({ seats: [ME, BO] }), ROSTER, ME)), [
    "Cy",
  ]);
  // Someone the table has lost touch with is not asked.
  const gone = ROSTER.map((e) => (e.key === CY ? { ...e, stale: true } : e));
  assert.deepEqual(names(invitable(room({ seats: [ME] }), gone, ME)), ["Bo"]);
  // Only a room waiting for players.
  assert.deepEqual(
    invitable(room({ seats: [ME, BO], phase: "playing", turn: 0 }), ROSTER, ME),
    [],
  );
  assert.deepEqual(invitable(null, ROSTER, ME), []);
  assert.deepEqual(invitable(room(), undefined, ME), []);
});

test("nobody is offered an invitation the chat rules would refuse", async () => {
  const { canInvite } = await import("../src/lib/games/card.js");
  const me = ROSTER.find((e) => e.key === ME);
  const bo = ROSTER.find((e) => e.key === BO);
  const waiting = room({ seats: [ME] });
  const names = (rules) =>
    invitable(waiting, ROSTER, ME, { me, rules }).map((e) => e.name);
  // Chat on for you and them, or a host from before the plugin.
  for (const rules of [
    null,
    { playersMayMessage: true },
    { playersMayMessage: true, chat: "all" },
    // Players only: a player is told "side", and Bo is on their side.
    { playersMayMessage: true, chat: "side" },
  ]) {
    assert.equal(canInvite(bo, waiting, { me, rules }), true);
    assert.deepEqual(names(rules), ["Bo", "Cy"]);
  }
  // Chat off for you (off, or GM only): nobody can be asked.
  const off = { playersMayMessage: true, chat: "off" };
  assert.equal(canInvite(bo, waiting, { me, rules: off }), false);
  assert.deepEqual(names(off), []);
  // The players' own switch refuses the same message.
  const quiet = { playersMayMessage: false, chat: "all" };
  assert.equal(canInvite(bo, waiting, { me, rules: quiet }), false);
  assert.deepEqual(names(quiet), []);
});

test("the controller hands the chat rules to the board and the cards", () => {
  const games = new TableGames({ send: () => true });
  const states = [];
  games.bindPresence({
    addEventListener() {},
    removeEventListener() {},
    setSectionState: (id, state) => states.push(state),
  });
  games.receive(frame([room({ game: "boxes", seats: [ME] })]));
  assert.equal(games.view().chat.me.key, ME);
  assert.equal(games.view().chat.rules, null);
  assert.equal(states.at(-1).rules, null);
  // The rules arrive on their own, and are kept through later frames.
  games.receive({ messageRules: { playersMayMessage: true, chat: "off" } });
  assert.equal(games.view().chat.rules.chat, "off");
  assert.equal(states.at(-1).rules.chat, "off");
  assert.equal(states.at(-1).room.id, "r1");
  games.receive(frame([room({ game: "boxes", seats: [ME] })]));
  assert.equal(games.view().chat.rules.chat, "off");
  games.receive({ messageRules: { playersMayMessage: true, chat: "all" } });
  assert.equal(states.at(-1).rules.chat, "all");
});

test("an invitation refused as a message says why on the card", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  games.receive(frame([room({ game: "boxes", seats: [ME] })]));
  const replies = [];
  const reply = (text) => replies.push(text);
  // Chat was switched off after the action was offered: the rules reach
  // this device with the refusal.
  let id = games.invite(BO, null, reply);
  games.receive({
    messageRules: { playersMayMessage: true, chat: "off" },
    acks: [{ clientId: id, error: "not allowed" }],
  });
  assert.equal(replies.at(-1), "Chat is switched off at this table.");
  assert.equal(games.view().error, null, "never on the lobby");
  // The players' switch, likewise.
  id = games.invite(BO, null, reply);
  games.receive({
    messageRules: { playersMayMessage: false, chat: "all" },
    acks: [{ clientId: id, error: "not allowed" }],
  });
  assert.match(replies.at(-1), /between players/);
  // Refused before this device has heard why: still words, not a code.
  id = games.invite(BO, null, reply);
  games.receive({
    messageRules: { playersMayMessage: true, chat: "all" },
    acks: [{ clientId: id, error: "not allowed" }],
  });
  assert.match(replies.at(-1), /invitation was not sent/);
  // Other refusals are the host's own words, as before.
  id = games.invite(BO, null, reply);
  games.receive({ acks: [{ clientId: id, error: "that game is full" }] });
  assert.equal(replies.at(-1), "that game is full");
});

test("play again with chat off opens the room and invites nobody", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  const over = room({
    game: "boxes",
    seats: [ME, BO, CY],
    phase: "over",
    outcome: { kind: "win", seat: 1 },
  });
  games.receive({
    ...frame([over]),
    messageRules: { playersMayMessage: true, chat: "off" },
  });
  const id = games.again("r1");
  games.receive({
    games: {
      rules: { enabled: true, games: ["boxes"] },
      catalogue: CATALOGUE,
      rooms: [room({ id: "r2", game: "boxes", seats: [ME] })],
    },
    gameAcks: [{ clientId: id, room: "r2" }],
  });
  assert.deepEqual(
    sent.slice(0, 2).map((c) => c.t),
    ["gameClose", "gameCreate"],
  );
  assert.equal(
    sent.some((c) => c.t === "invite"),
    false,
    "no invitation is sent",
  );
  assert.equal(games.openRoom, "r2");
  assert.equal(games.view().error, null);
});

test("invitations go out as message commands and answer on the card", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  games.receive(frame([]));
  const replies = [];
  const reply = (text) => replies.push(text);
  assert.equal(games.invite(BO, null, reply), null, "no room yet");
  assert.equal(replies.at(-1), "Open a game first, then invite people to it.");
  assert.equal(games.inviteRoom(), null);

  games.receive(frame([room({ game: "boxes", seats: [ME] })]));
  assert.equal(games.inviteRoom().id, "r1");
  const id = games.invite(BO, null, reply);
  const command = sent.at(-1);
  assert.equal(command.t, "invite");
  assert.equal(command.to, BO);
  assert.equal(command.room, "r1");
  assert.equal(command.clientId, id);
  // Answered among the chat's acks, never shown on the lobby.
  games.receive({
    acks: [
      { clientId: "someone-elses" },
      { clientId: id, error: "that game is full" },
    ],
  });
  assert.equal(replies.at(-1), "that game is full");
  assert.equal(games.view().error, null);
  const ok = games.invite(CY, null, reply);
  games.receive({ acks: [{ clientId: ok, id: "m1", cid: "c1", seq: 1 }] });
  assert.equal(replies.at(-1), "Invited.");

  // A full room has nobody to invite.
  games.receive(frame([room({ game: "noughts", seats: [ME, BO] })]));
  assert.equal(games.inviteRoom(), null);
});

test("nobody is sat down at a game this copy has no board for", () => {
  // A newer host offers chess; this copy cannot draw it.
  const sent = [];
  const replies = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  const open = room({ id: "r1", game: "chess", seats: [BO], creator: BO });
  const over = room({
    id: "r2",
    game: "chess",
    seats: [ME, BO],
    phase: "over",
    outcome: { kind: "draw" },
  });
  games.receive(frame([open, over]));
  sent.length = 0;
  assert.equal(games.create("chess"), null);
  assert.equal(games.join("r1"), null);
  assert.equal(
    games.joinInvite("r1", (text) => replies.push(text)),
    null,
  );
  // The old room stays: it is not cleared for a round that cannot follow.
  assert.equal(games.again("r2"), null);
  assert.deepEqual(sent, []);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /newer version/);
  // Looking on is still possible, and so is every game it does know.
  games.open("r1");
  assert.equal(games.openRoom, "r1");
  assert.ok(games.create("noughts"));
  assert.equal(sent.at(-1).t, "gameCreate");
  games.dispose();
});

test("an invitation to a game without a board is refused where it was pressed", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  const bubbles = new EventTarget();
  games.bindPresence(bubbles);
  const press = (room, game) => {
    let said = null;
    const detail = { room, game, reply: (text) => (said = text) };
    bubbles.dispatchEvent(
      Object.assign(new Event("table-presence:game-join"), { detail }),
    );
    return said;
  };
  // A device that is told of no rooms, such as a GM's, goes by the invitation.
  assert.match(press("r1", "chess") ?? "", /newer version/);
  assert.deepEqual(sent, []);
  // Someone looking at a game that works is not told that it does not.
  games.receive(
    frame([
      room({ id: "r1", game: "chess", seats: [BO], creator: BO }),
      room({ id: "r2", game: "noughts", seats: [BO], creator: BO }),
    ]),
  );
  games.open("r2");
  assert.match(press("r1", "chess") ?? "", /newer version/);
  assert.equal(games.view().error, null);
  assert.equal(press("r2", "noughts"), null);
  assert.equal(sent.at(-1).t, "gameJoin");
  games.dispose();
});

test("taking up an invitation joins the room and asks the page to show the games", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  let shown = 0;
  games.onShow(() => shown++);
  games.receive(frame([room({ seats: [BO], creator: BO })]));
  const id = games.joinInvite("r1");
  assert.equal(sent.at(-1).t, "gameJoin");
  games.receive({
    games: {
      rules: { enabled: true, games: ["noughts"] },
      catalogue: CATALOGUE,
      rooms: [
        room({ seats: [BO, ME], creator: BO, phase: "playing", turn: 0 }),
      ],
    },
    gameAcks: [{ clientId: id, room: "r1" }],
  });
  assert.equal(shown, 1);
  assert.equal(games.openRoom, "r1");
});

test("play again opens a fresh room and invites everyone from the last one", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => (sent.push(c), true) });
  const over = room({
    game: "boxes",
    seats: [ME, BO, "guest:gone"],
    phase: "over",
    outcome: { kind: "win", seat: 1 },
  });
  games.receive(frame([over]));
  const id = games.again("r1");
  assert.deepEqual(
    sent.map((c) => c.t),
    ["gameClose", "gameCreate"],
  );
  assert.equal(sent[1].game, "boxes");
  assert.equal(sent[1].clientId, id);
  games.receive({
    games: {
      rules: { enabled: true, games: ["boxes"] },
      catalogue: CATALOGUE,
      rooms: [room({ id: "r2", game: "boxes", seats: [ME] })],
    },
    gameAcks: [{ clientId: id, room: "r2" }],
  });
  // Bo is asked; the guest who left the table is not.
  const invites = sent.filter((c) => c.t === "invite");
  assert.deepEqual(
    invites.map((c) => [c.to, c.room]),
    [[BO, "r2"]],
  );
  assert.equal(games.openRoom, "r2");
  assert.equal(games.again("nowhere"), null);
});

test("the board is free again once an invitation is answered", () => {
  const sent = [];
  const games = new TableGames({ send: (c) => sent.push(c) > 0 });
  const board = new EventTarget();
  let shown = null;
  board.setState = (view) => (shown = view);
  games.attach(board);
  games.receive(frame([room({ phase: "over", seats: [ME, BO] })]));
  const id = games.again("r1");
  games.receive({
    ...frame([room({ id: "r2" })]),
    gameAcks: [{ clientId: id, room: "r2" }],
  });
  for (const c of sent.filter((c) => c.t === "gameClose"))
    games.receive({ gameAcks: [{ clientId: c.clientId }] });
  // The answer to the invitation comes last and alone, among the chat's acks.
  const invite = sent.find((c) => c.t === "invite");
  assert.equal(shown.busy, true);
  games.receive({ acks: [{ clientId: invite.clientId }] });
  assert.equal(shown.busy, false);
  games.dispose();
});

test("a game that ended with a restart of the host leaves the lobby, not a dead board", () => {
  const sent = [];
  let up = true;
  const games = new TableGames({
    send: (command) => up && Boolean(sent.push(command)),
  });
  let view;
  games.attach({
    addEventListener() {},
    removeEventListener() {},
    setState: (next) => (view = next),
  });
  const rules = { enabled: true, games: ["battleships", "pairs", "liars"] };
  for (const game of rules.games) {
    const playing = { game, seats: [ME, BO], phase: "playing", turn: 0 };
    games.receive(frame([room(playing)], rules));
    games.open("r1");
    assert.equal(view.open.game, game);
    assert.equal(games.attention.turns, 1);

    // While the host is down the board says so when it is used.
    up = false;
    games.connected(false);
    assert.equal(view.online, false);
    assert.equal(games.move("r1", { cell: 3 }), null);
    assert.match(view.error, /cannot be reached/);

    // The new host knows no rooms.
    up = true;
    games.connected(true);
    games.receive(frame([], rules));
    assert.equal(view.open, null);
    assert.equal(view.mine, null);
    assert.equal(view.error, null);
    assert.equal(games.attention.turns, 0);
    assert.ok(games.create(game), "another can be started");
    assert.equal(sent.at(-1).t, "gameCreate");
  }
  games.dispose();
});
