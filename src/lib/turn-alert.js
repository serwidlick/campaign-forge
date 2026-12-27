/**
 * "You're up" and "you're next", worked out on the player's own device from
 * the shared encounters it already has. The host serves this same file to
 * phones (src-tauri/src/table/server.rs), so it is plain browser JavaScript
 * with no imports.
 *
 * Nothing here asks the host for more. A host that worked out "next" from the
 * full order would tell a player with no alert that a hidden creature acts
 * first; the public order says only what the shared page already shows.
 *
 *   const alerts = new TurnAlerts({ buzz });
 *   alerts.receive(frame, elements, mine);  // every frame, once applied
 *   alerts.connected(false);                // the socket dropped
 *   alerts.alert;                           // what the banner says, or null
 */

/** The GM often presses Next turn several times: wait for it to settle. */
export const SETTLE_MS = 700;

const PREFS_KEY = "cf.turnAlerts";

function wholeNumber(value) {
  if (typeof value === "string" && !value.trim()) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** The host sends `turn: null` while a hidden combatant acts. Read as a
 *  number it would be 0, and make the first in the order the one acting. */
export function hiddenTurn(encounter) {
  return encounter.turn === null;
}

const standing = (row) => !!row && typeof row === "object" && row.down !== true;

/**
 * Who acts now and who is next in one shared encounter, or null while it is
 * not running. `before` is what this returned last time: while a hidden
 * combatant acts, whoever was next still is.
 */
export function readTurn(encounter, before = null) {
  if (encounter.type !== "encounter" || encounter.status !== "running")
    return null;
  const rows = Array.isArray(encounter.combatants) ? encounter.combatants : [];
  const round = Math.max(1, wholeNumber(encounter.round) ?? 1);
  if (hiddenTurn(encounter)) {
    const held = before?.next;
    const next = held && rows.find((r) => standing(r) && r.id === held.id);
    return {
      round,
      turn: null,
      up: [],
      next: next ? { ...next, round: held.round } : null,
    };
  }
  if (!rows.length) return { round, turn: null, up: [], next: null };
  const turn = Math.min(
    Math.max(0, wholeNumber(encounter.turn) ?? 0),
    rows.length - 1,
  );
  const initiative = wholeNumber(rows[turn]?.initiative);
  // The same tie rule as `actingNow` in the app and `shares_turn` on the host.
  const acts = (row, i) =>
    standing(row) &&
    (i === turn ||
      (initiative !== null && wholeNumber(row.initiative) === initiative));
  let next = null;
  for (let step = 1; step < rows.length && !next; step++) {
    const i = (turn + step) % rows.length;
    if (standing(rows[i]) && !acts(rows[i], i)) next = { ...rows[i], round };
  }
  return {
    round,
    turn: rows[turn]?.id ?? turn,
    up: rows.filter(acts).map((row) => ({ ...row, round })),
    next,
  };
}

function inWords(names) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function alertFor(encounter, kind, rows) {
  const names = rows.map((r) => (typeof r.name === "string" ? r.name : ""));
  const who = inWords(names.map((name) => name.trim()).filter(Boolean));
  return {
    kind,
    encounter,
    text: (kind === "up" ? "You’re up" : "You’re next") + (who && `, ${who}`),
    keys: rows.map((r) => JSON.stringify([kind, encounter, r.round, r.id])),
  };
}

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** This device's choices. Both are on until the player says otherwise. */
export function readPrefs() {
  try {
    const saved = JSON.parse(storage()?.getItem(PREFS_KEY) ?? "null");
    return { show: saved?.show !== false, buzz: saved?.buzz !== false };
  } catch {
    return { show: true, buzz: true };
  }
}

const same = (a, b) => a?.keys.join() === b?.keys.join();

export class TurnAlerts {
  #buzz;
  #buzzing;
  #listeners = new Set();
  /** Encounter id to its last `readTurn`, with when its turn last moved. */
  #turns = new Map();
  #moves = 0;
  /** What applies to this player now, whether or not it may be shown. */
  #now = null;
  #hidden = null;
  #online = false;
  #paused = false;
  /** The next list starts over: it sets the state and buzzes for nothing. */
  #fresh = true;
  #buzzed = new Set();
  #timer = null;

  /** `buzz(kind)` buzzes for "turn" or "next". `buzzing(on)` switches every
   *  buzz on this device, as the player chose. */
  constructor({ buzz = () => {}, buzzing = () => {} } = {}) {
    this.#buzz = buzz;
    this.#buzzing = buzzing;
    this.prefs = readPrefs();
    buzzing(this.prefs.buzz);
  }

  /** What to show: `{ kind, text, encounter, keys }`, or null. */
  get alert() {
    if (!this.#online || this.#paused || !this.prefs.show) return null;
    return same(this.#now, this.#hidden) ? null : this.#now;
  }

  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A frame from the table. `elements` is the list with its delta applied;
   *  `mine(id)` says whether that page is a character of this player's. */
  receive(frame, elements, mine) {
    this.#online = true;
    const wasPaused = this.#paused;
    if (frame.safety) this.#paused = !!frame.safety.pause;
    if (frame.delta) {
      if (frame.delta.reset) this.#fresh = true;
      if (this.#fresh) this.#turns.clear();
      this.#read(elements, mine);
    }
    this.#settle(this.#fresh || wasPaused || this.#paused);
    if (frame.delta) this.#fresh = false;
  }

  /** While the host is away an old "You're up" is worse than none. */
  connected(online) {
    if (online) return; // The next frame says so, with the list.
    this.#online = false;
    this.#fresh = true;
    this.#now = null;
    this.#settle(true);
  }

  /** Hides this alert until the next change. */
  dismiss() {
    this.#hidden = this.#now;
    this.#settle(true);
  }

  setPrefs(change) {
    this.prefs = { ...this.prefs, ...change };
    try {
      storage()?.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      /* no storage: the choice lasts until the page reloads */
    }
    this.#buzzing(this.prefs.buzz);
    this.#settle(true);
  }

  dispose() {
    clearTimeout(this.#timer);
    this.#online = false;
    this.#now = null;
    this.#changed();
    this.#listeners.clear();
  }

  #read(elements, mine) {
    const turns = new Map();
    const found = [];
    for (const encounter of elements) {
      const { id } = encounter;
      const before = this.#turns.get(id);
      const state = readTurn(encounter, before);
      if (!state) continue;
      const moved =
        !before || before.round !== state.round || before.turn !== state.turn;
      state.moved = moved ? ++this.#moves : before.moved;
      turns.set(id, state);
      const own = (row) => typeof row.element === "string" && mine(row.element);
      const up = state.up.filter(own);
      const next = state.next && own(state.next) ? [state.next] : [];
      if (up.length || next.length)
        found.push({
          moved: state.moved,
          alert: alertFor(id, up.length ? "up" : "next", up.length ? up : next),
        });
    }
    this.#turns = turns;
    // One banner is enough for a phone: up first, then the latest to move.
    found.sort(
      (a, b) =>
        (b.alert.kind === "up") - (a.alert.kind === "up") || b.moved - a.moved,
    );
    const now = found[0]?.alert ?? null;
    if (!same(now, this.#now)) {
      this.#hidden = null;
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#now = now;
  }

  /** Buzzes for what is new once it has stood still, or never if `quiet`. */
  #settle(quiet) {
    const alert = this.#now;
    if (quiet || !this.prefs.show) {
      clearTimeout(this.#timer);
      this.#timer = null;
      this.#mark(alert);
    } else if (!this.#timer && alert?.keys.some((k) => !this.#buzzed.has(k))) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        this.#mark(alert);
        this.#buzz(alert.kind === "up" ? "turn" : "next");
      }, SETTLE_MS);
    }
    this.#changed();
  }

  #mark(alert) {
    for (const key of alert?.keys ?? []) this.#buzzed.add(key);
  }

  #changed() {
    for (const listener of this.#listeners) listener();
  }
}
