/**
 * The players' theory board on this device: what the host last sent, the
 * edits still on their way, and Undo. The app imports this file and the host
 * serves the same one to the phone page at `/theories/board.js`.
 *
 * An edit shows at once and is sent when the ones before it are answered.
 * The host applies each to the board as it is then, so nobody's edits undo
 * another's. A refused edit goes back to what the host has, and says why. An
 * edit whose answer got lost is sent again; the host knows a new card or
 * thread by the ID made up here, so it is never added twice.
 */

export const MAX_TEXT = 280;
export const MAX_LABEL = 80;
export const MAX_POSITION = 10000;
/** How far apart new cards are put, on a board of 10,000 by 10,000. */
export const CARD_STEP = Object.freeze({ x: 260, y: 150 });

/** Said wherever a page is about to be pinned. */
export const PIN_WARNING =
  "Others see this card only if the page is shared with them too.";
/** Always on show with the board. */
export const BOARD_NOTE =
  "Everyone at the table can edit this. The GM can read it.";
/** Said while the live socket is down. */
export const AWAY_NOTE =
  "The connection to the table dropped. You can read the board until it is back.";

const RETRY_MS = 1500;
const TRIES = 5;

function clampPosition(n) {
  return Math.min(MAX_POSITION, Math.max(0, Math.round(n)));
}

/** A name for a new row, that nobody could guess. */
export function newId() {
  // `randomUUID` is withheld on plain HTTP, all a LAN address gets.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Free room for a new card, near the middle, or near `at`. */
export function freeSpot(cards, at = { x: 5000, y: 5000 }) {
  const taken = (x, y) =>
    cards.some(
      (card) =>
        Math.abs(card.x - x) < CARD_STEP.x * 0.9 &&
        Math.abs(card.y - y) < CARD_STEP.y * 0.9,
    );
  // Rings around the middle, in each the nearest first: beside, then below.
  for (let ring = 0; ring < 40; ring++) {
    const spots = [];
    for (let row = -ring; row <= ring; row++)
      for (let column = -ring; column <= ring; column++)
        if (Math.max(Math.abs(row), Math.abs(column)) === ring)
          spots.push({
            x: clampPosition(at.x + column * CARD_STEP.x),
            y: clampPosition(at.y + row * CARD_STEP.y),
            far: Math.abs(row) + Math.abs(column) - (column + row / 2) / 100,
          });
    spots.sort((a, b) => a.far - b.far);
    const free = spots.find(({ x, y }) => !taken(x, y));
    if (free) return { x: free.x, y: free.y };
  }
  return { x: clampPosition(at.x), y: clampPosition(at.y) };
}

/** The board after `edit`, as the host will most likely have it. */
export function applyEdit(board, edit) {
  const cards = board.cards;
  const threads = board.threads;
  switch (edit.op) {
    case "addCard":
      if (cards.some((card) => card.id === edit.id)) return board;
      return {
        ...board,
        cards: [
          ...cards,
          {
            id: edit.id,
            ...(edit.element === undefined
              ? { text: edit.text }
              : { element: edit.element }),
            x: edit.x,
            y: edit.y,
            by: "",
          },
        ],
      };
    case "editCard":
    case "moveCard": {
      const { op, id, ...fields } = edit;
      return {
        ...board,
        cards: cards.map((card) =>
          card.id === id ? { ...card, ...fields } : card,
        ),
      };
    }
    case "removeCard":
      return {
        ...board,
        cards: cards.filter((card) => card.id !== edit.id),
        threads: threads.filter((t) => t.from !== edit.id && t.to !== edit.id),
      };
    case "addThread": {
      const known = (id) => cards.some((card) => card.id === id);
      if (
        threads.some((t) => t.id === edit.id) ||
        !known(edit.from) ||
        !known(edit.to)
      )
        return board;
      return {
        ...board,
        threads: [
          ...threads,
          {
            id: edit.id,
            from: edit.from,
            to: edit.to,
            label: edit.label,
            by: "",
          },
        ],
      };
    }
    case "editThread":
      return {
        ...board,
        threads: threads.map((t) =>
          t.id === edit.id ? { ...t, label: edit.label } : t,
        ),
      };
    case "removeThread":
      return { ...board, threads: threads.filter((t) => t.id !== edit.id) };
    default:
      return board;
  }
}

/** Every row an edit is about or hangs on. */
function idsIn(edit) {
  return [edit.id, edit.from, edit.to].filter((id) => id !== undefined);
}

const CLOSED = Object.freeze({
  on: false,
  board: null,
  canEdit: false,
  busy: false,
  undo: null,
  error: null,
});

export class TheoryBoard {
  #send;
  #sleep;
  #listeners = new Set();
  /** The host's last word: {view, rev, id, readOnly, cards, threads}. */
  #host = null;
  #connected = false;
  /** Edits not answered yet, the first of them on its way. */
  #queue = [];
  #running = false;
  /** What the host calls the rows made here, and the other way round. */
  #hostId = new Map();
  #localId = new Map();
  #undo = null;
  #error = null;
  #snapshot = CLOSED;
  #life = 0;

  /**
   * `send(board, edit)` asks the host, starting a board when both are null.
   * It resolves to {status, body} for any answer and rejects without one.
   */
  constructor({ send, sleep }) {
    this.#send = send;
    this.#sleep =
      sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** What to show now; a new object after each change, never changed. */
  get snapshot() {
    return this.#snapshot;
  }

  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose() {
    this.#reset();
    this.#listeners.clear();
  }

  /** The live socket opened (its first frame is about to come) or went. */
  connected(on) {
    // Frames of a new socket start over; until one brings the board, the
    // copy here may be old and is only for reading.
    if (!on) {
      this.#connected = false;
      this.#publish();
    }
  }

  /** Every live frame, in order. */
  receive(frame) {
    if (
      frame.gm ||
      (frame.plugins && !frame.plugins.some((p) => p.id === "theories"))
    ) {
      // Off, or not for this device any more: nothing stays behind.
      this.#reset();
      return;
    }
    if (!frame.theories) return;
    const fresh = !this.#connected || frame.delta?.reset === true;
    this.#connected = true;
    this.#take(frame.theories, fresh);
    this.#publish();
    void this.#run();
  }

  clearError() {
    this.#error = null;
    this.#publish();
  }

  /** Starts the party's board, or opens the one somebody else started. */
  start() {
    return this.#push({ op: "start" });
  }

  /** Adds a written card; returns its key, or null when it cannot. */
  write(text, at) {
    const spot = this.#spot(at);
    const id = newId();
    return this.#push({ op: "addCard", id, text: text.trim(), ...spot })
      ? id
      : null;
  }

  /** Pins a page. One that is there already gives its card's key. */
  pin(element, at) {
    const cards = this.#snapshot.board?.cards ?? [];
    const there = cards.find((card) => card.element === element);
    if (there) return there.key;
    const id = newId();
    return this.#push({ op: "addCard", id, element, ...this.#spot(at) })
      ? id
      : null;
  }

  edit(id, text) {
    return this.#push({ op: "editCard", id, text: text.trim() });
  }

  move(id, x, y) {
    return this.#push({
      op: "moveCard",
      id,
      x: clampPosition(x),
      y: clampPosition(y),
    });
  }

  /** Takes a card with its threads, or a thread, off the board. */
  remove(id) {
    const { board } = this.#snapshot;
    const card = board?.cards.some((c) => c.id === id);
    return this.#push({ op: card ? "removeCard" : "removeThread", id });
  }

  connect(from, to, label = "") {
    const id = newId();
    return this.#push({ op: "addThread", id, from, to, label: label.trim() })
      ? id
      : null;
  }

  label(id, label) {
    return this.#push({ op: "editThread", id, label: label.trim() });
  }

  /** Puts back what this device last took off. */
  undo() {
    const undo = this.#undo;
    if (!undo || !this.#push({ op: "restore", id: undo.id })) return false;
    this.#undo = null;
    this.#publish();
    return true;
  }

  #spot(at) {
    const cards = this.#snapshot.board?.cards ?? [];
    return freeSpot(cards, at);
  }

  #push(edit) {
    const { on, canEdit, board } = this.#snapshot;
    const starting = edit.op === "start";
    if (starting ? !on || !this.#connected || board : !canEdit) return false;
    if (starting && this.#queue.length > 0) return false;
    const known = (id) =>
      id === undefined ? id : (this.#hostId.get(id) ?? id);
    const next = { ...edit };
    for (const key of ["id", "from", "to"])
      if (next[key] !== undefined) next[key] = known(next[key]);
    this.#error = null;
    // Only the last place matters while an earlier one waits to be sent.
    const waiting = this.#queue.findIndex(
      (item, index) =>
        index > 0 &&
        next.op === "moveCard" &&
        item.edit.op === "moveCard" &&
        item.edit.id === next.id,
    );
    if (waiting > 0) this.#queue.splice(waiting, 1);
    this.#queue.push({ edit: next, board: this.#host?.id ?? null });
    this.#publish();
    void this.#run();
    return true;
  }

  async #run() {
    if (this.#running) return;
    this.#running = true;
    const life = this.#life;
    let tries = 0;
    while (life === this.#life && this.#connected && this.#queue.length > 0) {
      const item = this.#queue[0];
      const { edit } = item;
      let answer = null;
      try {
        answer = await (edit.op === "start"
          ? this.#send(null, null)
          : this.#send(item.board, edit));
      } catch {
        // No answer. It may have been made all the same.
      }
      if (life !== this.#life) return;
      const status = answer?.status ?? 0;
      if (status === 200 && answer.body?.board) {
        this.#done(item, answer.body);
        tries = 0;
        continue;
      }
      // Busy, or lost on the way: ask again, once the socket is back.
      const worthRetrying = status === 0 || status === 429 || status >= 500;
      if (worthRetrying && ++tries < TRIES) {
        await this.#sleep(RETRY_MS);
        if (life !== this.#life) return;
        continue;
      }
      // Waiting for the connection: keep it for when there is one.
      if (status === 0 && !this.#connected) break;
      this.#refused(item, status, answer?.body?.error);
      tries = 0;
    }
    if (life === this.#life) this.#running = false;
  }

  /** The queue can change while an edit is on its way: a new board. */
  #drop(item) {
    this.#queue = this.#queue.filter((other) => other !== item);
  }

  #done(item, body) {
    const { edit } = item;
    this.#drop(item);
    if (body.id !== undefined && body.id !== edit.id && edit.id !== undefined) {
      this.#hostId.set(edit.id, body.id);
      this.#localId.set(body.id, edit.id);
      for (const { edit: later } of this.#queue)
        for (const key of ["id", "from", "to"])
          if (later[key] === edit.id) later[key] = body.id;
    }
    if (edit.op === "removeCard" || edit.op === "removeThread")
      this.#undo = { id: edit.id, card: edit.op === "removeCard" };
    this.#take(body.board, false);
    this.#publish();
  }

  #refused(item, status, message) {
    const { edit } = item;
    this.#drop(item);
    // Already gone is what was wanted.
    const gone = status === 404 && edit.op.startsWith("remove");
    // Whatever hangs on a row that was never made goes with it.
    if (edit.op === "addCard" || edit.op === "addThread")
      this.#queue = this.#queue.filter(
        (other) => !idsIn(other.edit).includes(edit.id),
      );
    if (!gone)
      this.#error =
        typeof message === "string" && message
          ? message
          : "That did not reach the table. The board is as the table has it.";
    this.#publish();
  }

  #take(board, fresh) {
    const host = this.#host;
    // An answer and a live frame can pass each other. `rev` says which is
    // newer; `view` names the seat's count, and a new seat counts afresh.
    const newer = host && board.view === host.view && board.rev > host.rev;
    if (host && !fresh && !newer) return;
    if (host && (board.id ?? null) !== (host.id ?? null)) {
      this.#queue = this.#queue.filter(
        (item) => item.edit.op !== "start" && item.board === board.id,
      );
      this.#undo = null;
    }
    this.#host = board;
  }

  #reset() {
    this.#life += 1;
    this.#running = false;
    this.#host = null;
    this.#connected = false;
    this.#queue = [];
    this.#hostId.clear();
    this.#localId.clear();
    this.#undo = null;
    this.#error = null;
    this.#publish();
  }

  #publish() {
    const host = this.#host;
    if (!host) {
      if (this.#snapshot === CLOSED) return;
      this.#snapshot = CLOSED;
    } else {
      let shown = { cards: host.cards, threads: host.threads };
      for (const { edit } of this.#queue) shown = applyEdit(shown, edit);
      const id = host.id ?? null;
      // A row keeps the key it was made with when the host names it, so the
      // control in use does not vanish from under anyone.
      const keyed = (row) => ({
        ...row,
        key: this.#localId.get(row.id) ?? row.id,
      });
      this.#snapshot = {
        on: true,
        board:
          id === null
            ? null
            : {
                id,
                readOnly: host.readOnly === true,
                cards: shown.cards.map(keyed),
                threads: shown.threads.map(keyed),
              },
        canEdit: id !== null && !host.readOnly && this.#connected,
        connected: this.#connected,
        busy: this.#queue.length > 0,
        undo: this.#undo,
        error: this.#error,
      };
    }
    for (const listener of [...this.#listeners]) listener();
  }
}
