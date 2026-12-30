/**
 * <table-games>: the minigames a table offers, as players see them. Two
 * views in one element: the lobby (open rooms to join or watch, and the
 * games on offer to open a new one) and a board (one room, with its seats,
 * whose move it is, the board itself and the room's buttons).
 *
 * The page gives it state through `setState(view)` (what a TableGames
 * controller publishes: controller.js) and hears what the person does as
 * events: `table-games:create` {game}, `:join` {room}, `:start` {room},
 * `:leave` {room}, `:close` {room}, `:move` {room, move}, `:open`
 * {room | null} and `:invite` {room, to, name, reply}, where `reply(text)`
 * is shown beside the person asked. Names only ever go in as text.
 *
 * Games are meant to be dropped the moment the GM is ready: nothing here
 * blocks the page, and a room left mid-game simply ends.
 */

import { NO_BOARD, canDraw, rendererOf } from "./catalogue.js";
import { el, fill, seatColour } from "./dom.js";
import {
  INVITED,
  invitable,
  nameOf,
  outcomeText,
  playerCount,
  roomActions,
  roomStatus,
  seatIndex,
  sortedRooms,
  yourTurn,
} from "./lobby.js";
import { haptic } from "../presence/haptics.js";

export const TAG = "table-games";

export class TableGames extends HTMLElement {
  #root;
  #styled = false;
  #state = null;
  #view;
  /** The board as last drawn, so a frame that changes nothing about the
   *  board (someone else's room, a watcher count) leaves it alone. */
  #boardRoot = null;
  #boardKey = "";
  /** Whether it was this person's move when last painted, for one buzz
   *  when it becomes so. */
  #wasYourTurn = false;
  /** The board's Invite picker: open or not, the room it belongs to, and
   *  what each person asked was answered with ("Invited.", a refusal). */
  #inviteOpen = false;
  #inviteRoom = null;
  #inviteNotes = new Map();

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    if (!this.#view) {
      const sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = this.getAttribute("stylesheet") || "/table-games.css";
      sheet.addEventListener("load", () => {
        this.#styled = true;
        this.#view.hidden = false;
      });
      this.#view = el("div", { class: "games", hidden: true });
      this.#root.append(sheet, this.#view);
    }
    this.#paint();
  }

  /** Everything the element shows (see TableGames#view in controller.js). */
  setState(state) {
    this.#state = state;
    this.#paint();
  }

  #emit(name, detail) {
    this.dispatchEvent(
      new CustomEvent("table-games:" + name, {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  #paint() {
    if (!this.#view) return;
    const s = this.#state;
    if (!s) {
      fill(this.#view, el("p", { class: "empty" }, "Waiting for the table…"));
      return;
    }
    if (!s.ready) {
      fill(this.#view, el("p", { class: "empty" }, "Waiting for the table…"));
      return;
    }
    if (!s.enabled) {
      this.#boardRoot = null;
      fill(
        this.#view,
        el("p", { class: "empty" }, "The GM has not switched the games on."),
      );
      return;
    }
    if (s.open) this.#paintBoard(s);
    else this.#paintLobby(s);
  }

  // ---- The lobby -----------------------------------------------------------

  #paintLobby(s) {
    this.#boardRoot = null;
    this.#boardKey = "";
    this.#resetInvites(null);
    const rooms = sortedRooms(s.rooms, s.you);
    const offline = !s.online;
    const seatedElsewhere = s.mine !== null;
    const parts = [];
    if (offline) {
      parts.push(
        el("p", { class: "banner" }, "The table cannot be reached right now."),
      );
    }
    if (s.error) parts.push(el("p", { class: "banner error" }, s.error));

    parts.push(
      el(
        "section",
        { class: "rooms" },
        el(
          "h2",
          {},
          "Open games",
          el("span", { class: "count" }, String(rooms.length)),
        ),
        rooms.length === 0
          ? el(
              "p",
              { class: "muted" },
              "Nobody is playing yet. Open one below and others can join or watch.",
            )
          : el(
              "ul",
              { class: "room-list" },
              rooms.map((room) =>
                this.#roomCard(room, s, seatedElsewhere, offline),
              ),
            ),
      ),
    );

    parts.push(
      el(
        "section",
        { class: "catalogue" },
        el("h2", {}, "Start a game"),
        s.catalogue.length === 0
          ? el("p", { class: "muted" }, "The GM is not offering any game.")
          : el(
              "ul",
              { class: "game-list" },
              s.catalogue.map((game) =>
                el(
                  "li",
                  { class: "game-card" },
                  el(
                    "div",
                    { class: "game-head" },
                    el("span", { class: "game-name" }, game.name),
                    el("span", { class: "players" }, playerCount(game)),
                  ),
                  el("p", { class: "blurb" }, game.blurb),
                  canDraw(game.id)
                    ? el(
                        "button",
                        {
                          type: "button",
                          class: "action primary",
                          disabled: offline || seatedElsewhere || s.busy,
                          title: seatedElsewhere
                            ? "Leave your game first"
                            : null,
                          onclick: () =>
                            this.#emit("create", { game: game.id }),
                        },
                        game.max === 1 ? "Play" : "New game",
                      )
                    : el("p", { class: "muted" }, NO_BOARD),
                ),
              ),
            ),
        seatedElsewhere
          ? el(
              "p",
              { class: "muted" },
              "You are in a game already. Leave it to open another.",
            )
          : null,
      ),
    );
    fill(this.#view, parts);
  }

  #roomCard(room, s, seatedElsewhere, offline) {
    const game = s.catalogue.find((g) => g.id === room.game) ?? {
      id: room.game,
      name: room.game,
      min: room.seats.length,
      max: room.seats.length,
    };
    const can = roomActions(room, game, s.you, seatedElsewhere);
    const seated = seatIndex(room, s.you) >= 0;
    const mine = yourTurn(room, s.you);
    const seats = el(
      "div",
      { class: "seats" },
      room.seats.map((key, seat) =>
        el(
          "span",
          {
            class:
              "seat" +
              (key === s.you ? " you" : "") +
              (room.phase === "playing" && room.turn === seat
                ? " current"
                : ""),
            style: `--seat: ${seatColour(seat)}`,
          },
          el("span", { class: "swatch" }),
          nameOf(s.roster, key, s.you),
        ),
      ),
      Array.from({ length: Math.max(0, game.max - room.seats.length) }, () =>
        el("span", { class: "seat open" }, "open seat"),
      ),
    );
    const buttons = [];
    const action = (label, name, primary = false) =>
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action" + (primary ? " primary" : ""),
            disabled: offline || s.busy,
            onclick: () => this.#emit(name, { room: room.id }),
          },
          label,
        ),
      );
    if (can.join && canDraw(room.game)) action("Join", "join", true);
    if (seated && room.phase !== "over") {
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action primary",
            onclick: () => this.#emit("open", { room: room.id }),
          },
          mine ? "Your move" : "Open",
        ),
      );
    } else {
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action",
            onclick: () => this.#emit("open", { room: room.id }),
          },
          room.phase === "over" ? "Look" : "Watch",
        ),
      );
    }
    if (can.leave && room.phase === "waiting") action("Leave", "leave");
    return el(
      "li",
      {
        class:
          "room-card phase-" +
          room.phase +
          (seated ? " seated" : "") +
          (mine ? " your-turn" : ""),
      },
      el(
        "div",
        { class: "room-head" },
        el("span", { class: "game-name" }, game.name),
        el(
          "span",
          { class: "status" },
          roomStatus(room, game, s.roster, s.you),
        ),
      ),
      seats,
      can.join && !canDraw(room.game)
        ? el("p", { class: "muted" }, NO_BOARD)
        : null,
      el(
        "div",
        { class: "room-foot" },
        el(
          "span",
          { class: "watching" },
          room.watching > 0 ? `${room.watching} watching` : "",
        ),
        el("span", { class: "buttons" }, buttons),
      ),
    );
  }

  // ---- A board -------------------------------------------------------------

  #paintBoard(s) {
    const room = s.open;
    const game = s.game ?? {
      id: room.game,
      name: room.game,
      min: room.seats.length,
      max: room.seats.length,
    };
    const seat = seatIndex(room, s.you);
    const seated = seat >= 0;
    const mine = yourTurn(room, s.you);
    const canPlay = seated && mine && s.online && !s.busy;
    const canAct = seated && room.phase === "playing" && s.online && !s.busy;
    const names = room.seats.map((key) => nameOf(s.roster, key, s.you));
    const can = roomActions(
      room,
      game,
      s.you,
      s.mine !== null && s.mine.id !== room.id,
    );

    if (mine && !this.#wasYourTurn) haptic("notice");
    this.#wasYourTurn = mine;

    // Who can be asked to this room, while it waits for players.
    if (this.#inviteRoom !== room.id) this.#resetInvites(room.id);
    if (!can.invite) this.#inviteOpen = false;
    const people = can.invite ? invitable(room, s.roster, s.you, s.chat) : [];

    const head = el(
      "div",
      { class: "board-head" },
      el(
        "button",
        {
          type: "button",
          class: "back",
          onclick: () => this.#emit("open", { room: null }),
        },
        "‹ Games",
      ),
      el("h2", { class: "game-name" }, game.name),
      el(
        "span",
        { class: "watching" },
        room.watching > 0 ? `${room.watching} watching` : "",
      ),
    );

    const seats = el(
      "div",
      { class: "seats" },
      room.seats.map((key, index) =>
        el(
          "span",
          {
            class:
              "seat" +
              (key === s.you ? " you" : "") +
              (room.phase === "playing" && room.turn === index
                ? " current"
                : ""),
            style: `--seat: ${seatColour(index)}`,
          },
          el("span", { class: "swatch" }),
          names[index],
        ),
      ),
      Array.from({ length: Math.max(0, game.max - room.seats.length) }, () =>
        el("span", { class: "seat open" }, "open seat"),
      ),
    );

    const status = el(
      "p",
      {
        class:
          "status-line" +
          (mine ? " yours" : "") +
          (room.phase === "over" ? " over" : ""),
      },
      !s.online
        ? "The table cannot be reached right now."
        : room.phase === "over"
          ? outcomeText(room, s.roster, s.you)
          : seated
            ? roomStatus(room, game, s.roster, s.you)
            : "Watching · " + roomStatus(room, game, s.roster, s.you),
    );

    // The board itself, redrawn only when what it shows has changed.
    const key = [room.id, room.seq, canPlay, canAct, names.join("\u0000")].join(
      "|",
    );
    if (!this.#boardRoot || this.#boardKey !== key) {
      const root =
        this.#boardRoot?.dataset.room === room.id
          ? this.#boardRoot
          : el("div", { class: "board", dataset: { room: room.id } });
      root.replaceChildren();
      if (room.phase === "waiting") {
        root.appendChild(
          el(
            "p",
            { class: "muted centred" },
            room.seats.length < game.min
              ? "Waiting for players to join…"
              : can.start
                ? "Everyone who wants to play is in? Press Start."
                : "Waiting for the opener to start…",
          ),
        );
      } else {
        const render = rendererOf(room.game);
        const ctx = {
          you: s.you,
          seat,
          yourTurn: mine,
          canPlay,
          canAct,
          roster: s.roster,
          names,
          colour: seatColour,
          move: (move) => this.#emit("move", { room: room.id, move }),
        };
        if (render) {
          try {
            render(root, room, ctx);
          } catch {
            root.appendChild(
              el("p", { class: "muted" }, "This board could not be drawn."),
            );
          }
        } else {
          root.appendChild(
            el(
              "pre",
              { class: "raw" },
              JSON.stringify(room.state ?? {}, null, 2),
            ),
          );
        }
      }
      this.#boardRoot = root;
      this.#boardKey = key;
    }

    const buttons = [];
    const action = (label, name, primary = false, extra = {}) =>
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action" + (primary ? " primary" : ""),
            disabled: !s.online || s.busy,
            ...extra,
            onclick: () => this.#emit(name, { room: room.id }),
          },
          label,
        ),
      );
    if (can.join && canDraw(room.game)) action("Join", "join", true);
    if (can.start) action("Start now", "start", true);
    if (can.invite && (people.length > 0 || this.#inviteOpen)) {
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action" + (this.#inviteOpen ? " pressed" : ""),
            "aria-expanded": this.#inviteOpen ? "true" : "false",
            title: "Ask someone at the table to play",
            onclick: () => {
              this.#inviteOpen = !this.#inviteOpen;
              this.#paint();
            },
          },
          "Invite",
        ),
      );
    }
    if (room.phase === "over" && seated && canDraw(room.game)) {
      buttons.push(
        el(
          "button",
          {
            type: "button",
            class: "action primary",
            disabled: !s.online || s.busy,
            title:
              room.seats.length > 1
                ? "A fresh room, with everyone from this one invited"
                : null,
            onclick: () => this.#emit("again", { room: room.id }),
          },
          "Play again",
        ),
      );
    }
    if (can.leave) {
      action(
        room.phase === "playing" ? "Give up" : "Leave",
        "leave",
        false,
        room.phase === "playing"
          ? { title: "Leaving a game under way ends it" }
          : {},
      );
    }
    if (can.close) action("Done", "close");

    fill(
      this.#view,
      head,
      s.error ? el("p", { class: "banner error" }, s.error) : null,
      seats,
      status,
      canDraw(room.game) ? null : el("p", { class: "muted" }, NO_BOARD),
      this.#boardRoot,
      el("div", { class: "board-actions" }, buttons),
      this.#inviteOpen ? this.#invitePanel(room, people, s) : null,
    );
  }

  /** The picker under the board's buttons: everyone who can be asked, with
   *  the host's answer beside each name once they have been. */
  #invitePanel(room, people, s) {
    return el(
      "div",
      { class: "invite-panel" },
      el("h2", {}, "Ask someone to play"),
      people.length === 0
        ? el(
            "p",
            { class: "muted" },
            "Everyone at the table is already in a game or watching.",
          )
        : el(
            "ul",
            { class: "invite-list" },
            people.map((entry) => {
              const note = this.#inviteNotes.get(entry.key);
              const done = note === INVITED || note === "Inviting…";
              return el(
                "li",
                {},
                el(
                  "button",
                  {
                    type: "button",
                    class: "action",
                    disabled: !s.online || done,
                    onclick: () => this.#invite(room.id, entry),
                  },
                  entry.name,
                ),
                note ? el("span", { class: "invite-note" }, note) : null,
              );
            }),
          ),
    );
  }

  #invite(roomId, entry) {
    this.#inviteNotes.set(entry.key, "Inviting…");
    this.#paint();
    this.#emit("invite", {
      room: roomId,
      to: entry.key,
      name: entry.name,
      reply: (text) => {
        if (this.#inviteRoom !== roomId) return;
        this.#inviteNotes.set(entry.key, text);
        this.#paint();
      },
    });
  }

  #resetInvites(roomId) {
    this.#inviteOpen = false;
    this.#inviteRoom = roomId;
    this.#inviteNotes.clear();
  }
}

/** Registers the element once; safe to call from every page that uses it. */
export function defineTableGames() {
  if (!customElements.get(TAG)) customElements.define(TAG, TableGames);
}

/** Adds the games to `parent` and returns the element; a TableGames
 *  controller's `attach` fills it. */
export function mountTableGames({
  stylesheet = "/table-games.css",
  parent = document.body,
} = {}) {
  defineTableGames();
  const node = document.createElement(TAG);
  node.setAttribute("stylesheet", stylesheet);
  parent.appendChild(node);
  return node;
}
