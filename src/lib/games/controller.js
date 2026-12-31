/**
 * Binds the table's minigames to a page: the frames the host sends (the
 * GM's switches, the catalogue and every open room), the commands a device
 * sends back, and the element that shows it all. Every page uses this one
 * controller (the phone page and the app), so the rules about epochs,
 * acknowledgements and "your turn" live in one place.
 *
 *   const games = new TableGames({
 *     // Hands one command ({t: "gameCreate" | "gameJoin" | ...}) to the
 *     // table. Return true if it went out, false if not (no socket), or a
 *     // promise of either.
 *     send: (command) => socket.send(command),
 *   });
 *   games.receive(frame);        // every frame from the table, from the first
 *   games.connected(false);      // the socket dropped (true once back)
 *   games.attach(element);       // whenever the <table-games> element exists
 *   games.onChange(() => ...);   // enabled, attention or rooms changed
 *   games.bindPresence(bubbles); // invitations: from a person's card, and
 *                                // Join on an invitation they sent you
 *   games.onShow(() => ...);     // the page should bring the games up
 *
 * It lives with the connection, not the element, so nothing is missed
 * before the element mounts (a games screen that is opened and closed
 * keeps its state here).
 *
 * Invitations are table messages (presence/chat.js) with a room in them:
 * the host writes the words and the recipient's card shows a Join button.
 * Play again opens a fresh room and invites everyone from the last one.
 * Being messages, invitations follow the message rules the host tells
 * this device (the Chat plugin, the players' switch): one the host would
 * refuse is not offered, and Play again leaves it out without a word.
 */

import { GAME_INVITES, registerGameCardActions } from "./card.js";
import { NO_BOARD, canDraw } from "./catalogue.js";
import {
  gameOf,
  holdsSeat,
  INVITED,
  roomOf,
  seatIndex,
  yourTurn,
} from "./lobby.js";
import { mayMessage, messagingRefused } from "../presence/messages.js";

/** How long an answer to a command is waited for before it is given up. */
const ACK_FOR = 8_000;

function newId() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export class TableGames {
  #el = null;
  #send;
  #now;
  /** The last games frame: `{ rules, catalogue, rooms }`, or null before
   *  the first. */
  #frame = null;
  #roster = [];
  #you = null;
  /** The message rules the host last told this device (`messageRules`),
   *  or null before any: invitations are messages. */
  #messageRules = null;
  #epoch = 0;
  #online = true;
  /** Commands waiting for their ack, by client id. */
  #pending = new Map();
  /** The room this device is looking at (null: the lobby). */
  #open = null;
  /** The last refusal, shown until the next change. */
  #error = null;
  #listeners = [];
  #changeListeners = new Set();
  #showListeners = new Set();
  /** The presence bubbles, for invitations (their card's action and the
   *  Join button on an invitation). */
  #presence = null;
  #presenceListeners = [];
  #disposed = false;
  #timer = 0;

  constructor({ send, now = () => Date.now() } = {}) {
    this.#send = send;
    this.#now = now;
  }

  /** Shows the games on `element` (a <table-games>) and answers its
   *  events. Replaces any element attached before. */
  attach(element) {
    this.detach();
    if (!element) return;
    this.#el = element;
    const on = (name, fn) => {
      const handler = (event) => fn(event.detail ?? {});
      element.addEventListener("table-games:" + name, handler);
      this.#listeners.push(() =>
        element.removeEventListener("table-games:" + name, handler),
      );
    };
    on("create", ({ game }) => this.create(game));
    on("join", ({ room }) => this.join(room));
    on("start", ({ room }) => this.start(room));
    on("leave", ({ room }) => this.leave(room));
    on("close", ({ room }) => this.close(room));
    on("move", ({ room, move }) => this.move(room, move));
    on("again", ({ room }) => this.again(room));
    on("invite", ({ room, to, reply }) => this.invite(to, room ?? null, reply));
    on("open", ({ room }) => this.open(room ?? null));
    this.#publish();
  }

  /** Stops showing on the attached element. */
  detach() {
    for (const off of this.#listeners) off();
    this.#listeners = [];
    this.#el = null;
  }

  /** Puts invitations on the presence bubbles (a <table-presence>): an
   *  "Invite to your game" action on people's cards, and the Join button
   *  on an invitation someone sent. Replaces any bubbles bound before. */
  bindPresence(bubbles) {
    this.unbindPresence();
    if (!bubbles) return;
    registerGameCardActions();
    this.#presence = bubbles;
    const on = (name, fn) => {
      const handler = (event) => fn(event.detail ?? {});
      bubbles.addEventListener("table-presence:" + name, handler);
      this.#presenceListeners.push(() =>
        bubbles.removeEventListener("table-presence:" + name, handler),
      );
    };
    on("game-invite", ({ key, reply }) => this.invite(key, null, reply));
    on("game-join", ({ room, game, reply }) =>
      this.joinInvite(room, reply, game),
    );
    this.#publish();
  }

  unbindPresence() {
    for (const off of this.#presenceListeners) off();
    this.#presenceListeners = [];
    this.#presence?.setSectionState?.(GAME_INVITES, undefined);
    this.#presence = null;
  }

  /** Done with this table: detach and forget everything. */
  dispose() {
    this.detach();
    this.unbindPresence();
    clearTimeout(this.#timer);
    for (const p of this.#pending.values()) clearTimeout(p.timer);
    this.#pending.clear();
    this.#disposed = true;
    this.#changeListeners.clear();
    this.#showListeners.clear();
  }

  /** Calls `fn` whenever something a page shows outside the element may
   *  have changed (enabled, attention). Returns a function that stops. */
  onChange(fn) {
    this.#changeListeners.add(fn);
    return () => this.#changeListeners.delete(fn);
  }

  /** Calls `fn` when the page should bring the games into view: an
   *  invitation was taken up. Returns a function that stops. */
  onShow(fn) {
    this.#showListeners.add(fn);
    return () => this.#showListeners.delete(fn);
  }

  /** Who this device's person is, when the frames do not say. */
  set you(key) {
    this.#you = key;
    this.#publish();
  }

  get you() {
    return this.#you;
  }

  /** Whether the GM has minigames switched on (false before the first
   *  frame). */
  get enabled() {
    return this.#frame?.rules?.enabled === true;
  }

  /** The last picture from the host, or null. */
  get frame() {
    return this.#frame;
  }

  /** The room this device is looking at, or null for the lobby. */
  get openRoom() {
    return this.#open;
  }

  /** What a page's "Games" button can show: how many of this person's
   *  games wait for their move, and how many rooms are open. */
  get attention() {
    const rooms = this.#frame?.rooms ?? [];
    let turns = 0;
    for (const room of rooms) {
      if (yourTurn(room, this.#you)) turns += 1;
    }
    return { turns, open: rooms.length };
  }

  /** Every frame from the table: games, acks, roster, identity. */
  receive(frame) {
    if (!frame || this.#disposed) return;
    if (typeof frame.you === "string") this.#you = frame.you;
    if (typeof frame.epoch === "number") this.#epoch = frame.epoch;
    if (Array.isArray(frame.roster)) this.#roster = frame.roster;
    let changed = false;
    if (frame.messageRules && typeof frame.messageRules === "object") {
      this.#messageRules = { ...frame.messageRules };
      changed = true;
    }
    if (frame.games && typeof frame.games === "object") {
      // News from the table: the last refusal has had its say. An ack in
      // this same frame sets a new one below.
      this.#error = null;
      this.#frame = {
        rules: frame.games.rules ?? { enabled: false, games: [] },
        catalogue: Array.isArray(frame.games.catalogue)
          ? frame.games.catalogue
          : (this.#frame?.catalogue ?? []),
        rooms: Array.isArray(frame.games.rooms) ? frame.games.rooms : [],
      };
      // The room we were looking at is gone: back to the lobby.
      if (this.#open && !roomOf(this.#frame, this.#open)) {
        this.#open = null;
        this.#tellWatch();
      }
      changed = true;
    }
    if (Array.isArray(frame.gameAcks)) {
      for (const ack of frame.gameAcks) this.#ack(ack);
      changed = true;
    }
    // Invitations are message commands, answered among the chat's acks;
    // those for sends the chat made are not ours and are left alone.
    if (Array.isArray(frame.acks)) {
      for (const ack of frame.acks) {
        if (!this.#pending.get(ack?.clientId)?.invite) continue;
        this.#ack(ack);
        changed = true;
      }
    }
    if (changed || Array.isArray(frame.roster)) this.#publish();
  }

  /** The socket dropped (false) or a new one is up (true). */
  connected(on) {
    on = Boolean(on);
    if (on === this.#online) return;
    this.#online = on;
    if (on) {
      // A new socket is looking at nothing until told.
      this.#tellWatch();
    } else {
      for (const p of this.#pending.values()) clearTimeout(p.timer);
      this.#pending.clear();
    }
    this.#publish();
  }

  // ---- Actions -------------------------------------------------------------

  /** Whether `game` has no board here (it is from a newer host). Then no
   *  seat in it is asked for, and this says why: to `reply` where there is
   *  one, since the board in view may be of a game that works. */
  #refuseWithoutBoard(game, reply = null) {
    if (!game || canDraw(game)) return false;
    if (reply) reply(NO_BOARD);
    else {
      this.#error = NO_BOARD;
      this.#publish();
    }
    return true;
  }

  /** Opens a room for `game` with this person in its first seat. */
  create(game) {
    if (this.#refuseWithoutBoard(game)) return null;
    return this.#command({ t: "gameCreate", game }, { opens: true });
  }

  join(room) {
    if (this.#refuseWithoutBoard(roomOf(this.#frame, room)?.game)) return null;
    return this.#command({ t: "gameJoin", room }, { opens: true });
  }

  start(room) {
    return this.#command({ t: "gameStart", room });
  }

  leave(room) {
    return this.#command({ t: "gameLeave", room });
  }

  close(room) {
    return this.#command({ t: "gameClose", room });
  }

  move(room, move) {
    return this.#command({ t: "gameMove", room, move });
  }

  /** Asks `to` (a roster key) to a waiting room of yours: `room`, or the
   *  one you sit in. `reply(text)`, if given, is told how it went. */
  invite(to, room = null, reply = null) {
    const target = room ?? this.inviteRoom()?.id;
    if (!target) {
      reply?.("Open a game first, then invite people to it.");
      return null;
    }
    return this.#command(
      { t: "invite", to, room: target },
      { invite: true, to, reply },
    );
  }

  /** What invitations go by, being messages: this person's roster entry
   *  and the message rules the host told this device. */
  #chat() {
    return {
      me: this.#roster.find((e) => e.key === this.#you) ?? null,
      rules: this.#messageRules,
    };
  }

  /** What the card says of an invitation the host refused. */
  #inviteRefusal(error, to) {
    if (error !== "not allowed") return error;
    const { me, rules } = this.#chat();
    const them = this.#roster.find((e) => e.key === to) ?? null;
    return (
      messagingRefused(me, them, rules) ??
      "Messages are not allowed there, so the invitation was not sent."
    );
  }

  /** Takes up an invitation: joins the room and, once the host agrees,
   *  asks the page to show the games. `game` is the one the invitation
   *  names, for a device that is not told of the rooms. */
  joinInvite(room, reply = null, game = null) {
    const known = roomOf(this.#frame, room)?.game ?? game;
    if (this.#refuseWithoutBoard(known, reply)) return null;
    return this.#command(
      { t: "gameJoin", room },
      { opens: true, show: true, reply },
    );
  }

  /** Another round of a finished game with the same people: a fresh room
   *  of the same game, and an invitation to everyone who sat in the old
   *  one. The old room is cleared. */
  again(room) {
    const old = roomOf(this.#frame, room);
    // Before the old room is cleared, which could not be taken back.
    if (!old || this.#refuseWithoutBoard(old.game)) return null;
    const others = old.seats.filter((key) => key !== this.#you);
    this.close(room);
    return this.#command(
      { t: "gameCreate", game: old.game },
      { opens: true, invites: others },
    );
  }

  /** The room this person can invite people to: theirs, waiting, with a
   *  seat to spare. Null otherwise. */
  inviteRoom() {
    const you = this.#you;
    const frame = this.#frame;
    const room = (frame?.rooms ?? []).find(
      (r) => r.phase === "waiting" && seatIndex(r, you) >= 0,
    );
    if (!room) return null;
    const game = gameOf(frame, room.game);
    if (game && room.seats.length >= game.max) return null;
    return room;
  }

  /** Looks at a room (its board), or at the lobby with null. The host
   *  counts who is looking, for "N watching". */
  open(room) {
    const next = room && roomOf(this.#frame, room) ? room : null;
    if (next === this.#open) return;
    this.#open = next;
    this.#error = null;
    this.#tellWatch();
    this.#publish();
  }

  #tellWatch() {
    if (!this.#online) return;
    this.#dispatch({ t: "gameWatch", epoch: this.#epoch, room: this.#open });
  }

  /** Sends a command with this seat's epoch and a client id, remembering
   *  it until the host answers. Returns the client id, or null when it
   *  could not go out. */
  #command(command, options = {}) {
    if (this.#disposed) return null;
    const clientId = newId();
    const full = { ...command, epoch: this.#epoch, clientId };
    this.#error = null;
    const sent = this.#dispatch(full);
    if (!sent) {
      this.#error = "The table cannot be reached right now.";
      options.reply?.(this.#error);
      this.#publish();
      return null;
    }
    const timer = setTimeout(() => {
      if (this.#pending.delete(clientId)) {
        options.reply?.("The table did not answer.");
        this.#publish();
      }
    }, ACK_FOR);
    this.#pending.set(clientId, { ...options, command: full, timer });
    this.#publish();
    return clientId;
  }

  #dispatch(command) {
    let result;
    try {
      result = this.#send?.(command);
    } catch {
      result = false;
    }
    if (result && typeof result.then === "function") {
      result.then(
        (answer) => {
          if (answer === false) this.#notSent(command);
        },
        () => this.#notSent(command),
      );
      return true;
    }
    return result !== false;
  }

  #notSent(command) {
    const p = this.#pending.get(command.clientId);
    if (!p) return;
    clearTimeout(p.timer);
    this.#pending.delete(command.clientId);
    this.#error = "The table cannot be reached right now.";
    p.reply?.(this.#error);
    this.#publish();
  }

  #ack(ack) {
    const p = this.#pending.get(ack?.clientId);
    if (!p) return;
    clearTimeout(p.timer);
    this.#pending.delete(ack.clientId);
    if (ack.error) {
      // An invitation's refusal belongs on the card it was sent from, not
      // on the lobby. One refused as a message (the setting changed after
      // it was offered) says why in the chat's own words.
      if (p.invite) p.reply?.(this.#inviteRefusal(ack.error, p.to));
      else {
        this.#error = ack.error;
        p.reply?.(ack.error);
      }
      return;
    }
    if (p.invite) {
      p.reply?.(INVITED);
      return;
    }
    // Opening or joining a room: look at it. The frame with the room may
    // come in the same message as the ack, or just before it.
    if (p.opens && ack.room && roomOf(this.#frame, ack.room)) {
      this.#open = ack.room;
      this.#tellWatch();
    }
    // Another round: everyone from the last one is asked to this one.
    if (ack.room && Array.isArray(p.invites)) {
      // Those still here whom this person may message: an invitation
      // the host would refuse is not sent, and the room opens all the same.
      const chat = this.#chat();
      for (const key of p.invites) {
        const entry = this.#roster.find((e) => e.key === key);
        if (entry && mayMessage(chat.me, entry, chat.rules)) {
          this.invite(key, ack.room);
        }
      }
    }
    if (p.show) {
      p.reply?.("Joined.");
      for (const fn of this.#showListeners) {
        try {
          fn(this);
        } catch {
          /* a listener's trouble is its own */
        }
      }
    }
  }

  /** Whether a command is still waiting for the host's answer. */
  get busy() {
    return this.#pending.size > 0;
  }

  // ---- The element's state -------------------------------------------------

  /** Everything the element draws from. */
  view() {
    const frame = this.#frame;
    const you = this.#you;
    const rooms = frame?.rooms ?? [];
    const open = this.#open ? roomOf(frame, this.#open) : null;
    const mine = rooms.find((r) => holdsSeat(r, you));
    return {
      you,
      online: this.#online,
      enabled: this.enabled,
      ready: frame !== null,
      rules: frame?.rules ?? { enabled: false, games: [] },
      catalogue: (frame?.catalogue ?? []).filter((g) =>
        (frame?.rules?.games ?? []).includes(g.id),
      ),
      rooms,
      roster: this.#roster,
      /** Who invitations may go to, being messages (lobby.js). */
      chat: this.#chat(),
      open,
      game: open ? gameOf(frame, open.game) : null,
      /** The room this person is seated in and still playing, if any. */
      mine: mine ?? null,
      busy: this.busy,
      error: this.#error,
    };
  }

  #publish() {
    if (this.#disposed) return;
    this.#el?.setState?.(this.view());
    this.#presence?.setSectionState?.(GAME_INVITES, {
      room: this.enabled ? this.inviteRoom() : null,
      rules: this.#messageRules,
    });
    for (const fn of this.#changeListeners) {
      try {
        fn(this);
      } catch {
        /* a listener's trouble is its own */
      }
    }
  }
}
