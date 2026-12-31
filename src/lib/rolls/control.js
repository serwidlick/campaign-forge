/**
 * The roll card's logic, without any DOM: which requests to show, what the
 * player has typed so far and the answers on their way.
 *
 * An answer carries a random id made on this device and is sent again after
 * a lost connection, so the host counts it once. While the table is paused
 * for safety, anything new waits: no card and no buzz until it resumes.
 */

import { haptic } from "../presence/haptics.js";
import { randomId } from "../safety/round.js";
import { BAD_MODIFIER, BAD_TOTAL } from "./wording.js";

export const MAX_MODIFIER = 999;
/** Results of others kept on the card at once. */
const MAX_SHARED = 8;

/** A whole number as people type it, with either minus sign. */
function whole(text, digits) {
  const match = /^([+\-−]?)\s*(\d+)$/.exec(String(text).trim());
  if (!match || match[2].length > digits) return null;
  const n = Number(match[2]);
  return match[1] && match[1] !== "+" ? 0 - n : n;
}

export class RollControl {
  #send;
  #changed;
  #buzz;
  #epoch = 0;
  #paused = false;
  /** The next frame with the requests is a new connection's first. */
  #resend = false;
  #shared = [];
  /** Shared results put away, or here before this device was. */
  #putAway = new Set();
  /** Whether the host has said that it takes answers. */
  ready = false;
  online = false;
  /** **Not now**: only a small button is left. */
  folded = false;
  /** What a screen reader is told, until what it is about is gone. */
  news = "";
  /** Counts the news: the same words twice are told twice. */
  told = 0;
  /** The request or shared result the news is about. */
  #about = null;
  /** @type {Map<string, object>} by target id, in the host's order */
  #items = new Map();

  constructor({ send, changed = () => {}, buzz = haptic }) {
    this.#send = send;
    this.#changed = changed;
    this.#buzz = buzz;
  }

  /** The requests and results on the card. */
  get items() {
    return [...this.#items.values()].filter((i) => i.shown && !i.done);
  }

  get shared() {
    return this.#shared
      .filter((r) => r.shown && !this.#putAway.has(r.id))
      .slice(-MAX_SHARED);
  }

  /** Requests nobody has answered yet. */
  get waiting() {
    return [...this.#items.values()].filter((i) => i.shown && !i.roll.answered)
      .length;
  }

  /** Whether a typed total put away could still be corrected. */
  get correctable() {
    return [...this.#items.values()].some(
      (i) => i.shown && i.roll.answered && !i.roll.fixed,
    );
  }

  receive(change) {
    if (typeof change?.epoch === "number") {
      // This device may be somebody else's now, who may not be told the same.
      if (change.epoch !== this.#epoch) this.news = "";
      this.#epoch = change.epoch;
    }
    let touched = false;
    if (change?.safety) {
      const paused = !!change.safety.pause;
      touched = paused !== this.#paused;
      this.#paused = paused;
    }
    if (change?.rolls) {
      this.#take(change.rolls);
      touched = true;
    }
    for (const ack of change?.rollAcks ?? []) {
      for (const item of this.#items.values()) {
        if (item.pending?.submission !== ack.submission) continue;
        const { after } = item.pending.reply;
        item.pending = null;
        item.error = ack.error ?? null;
        // Answered on another device since: show that instead.
        item.typing =
          !!ack.error && item.typing && after === (item.roll.answers ?? 0);
        touched = true;
      }
    }
    if (touched) {
      this.#reveal();
      this.#changed();
    }
  }

  connected(online) {
    if (this.online === online) return;
    this.online = online;
    if (!online) this.#resend = true;
    this.#changed();
  }

  #take({ mine = [], shared = [] }) {
    const first = !this.ready;
    this.ready = true;
    const next = new Map();
    for (const roll of mine) {
      const item = this.#items.get(roll.target) ?? {
        roll,
        shown: false,
        // Finished before this page was opened: nothing to say.
        done: roll.answered,
        modifier: String(roll.modifier),
        mode: "normal",
        total: "",
        typing: false,
        pending: null,
        error: null,
      };
      const had = item.roll;
      if (
        roll.answered &&
        (!had.answered || had.result?.total !== roll.result?.total)
      )
        this.#tell(
          roll.target,
          roll.result
            ? `${roll.name ?? "You"}: ${roll.result.total}.`
            : "Sent to the GM.",
        );
      item.roll = roll;
      // Used while it was being corrected: it stands.
      if (roll.fixed) item.typing = false;
      next.set(roll.target, item);
    }
    this.#items = next;
    if (first) for (const { id } of shared) this.#putAway.add(id);
    const before = new Map(this.#shared.map((r) => [r.id, r]));
    this.#shared = shared.map((r) => ({
      ...r,
      shown: before.get(r.id)?.shown ?? false,
    }));
    const about = shared.find((r) => r.id === this.#about);
    const was = before.get(this.#about);
    if (about ? was && about.name !== was.name : !next.has(this.#about))
      this.news = "";
    for (const r of this.shared)
      if (before.has(r.id) && before.get(r.id).total !== r.total)
        this.#tellShared(r);
    if (this.#resend) {
      this.#resend = false;
      for (const item of next.values()) if (item.pending) this.#transmit(item);
    }
  }

  #tell(about, news) {
    this.#about = about;
    this.news = news;
    this.told += 1;
  }

  #tellShared({ id, name, label, total }) {
    this.#tell(id, `${name}, ${label}: ${total}.`);
  }

  /** Puts up what has arrived, unless the table is paused. */
  #reveal() {
    if (this.#paused) return;
    let asked = null;
    for (const item of this.#items.values()) {
      if (item.shown) continue;
      item.shown = true;
      if (!item.roll.answered) asked ??= item.roll;
    }
    for (const roll of this.#shared) {
      if (roll.shown) continue;
      roll.shown = true;
      if (this.#putAway.has(roll.id)) continue;
      // Results come up by themselves, but not over a card put away.
      this.#tellShared(roll);
    }
    if (!asked) return;
    this.folded = false;
    this.#tell(
      asked.target,
      "The GM asks for a roll: " +
        (asked.initiative ? "initiative" : asked.label) +
        (asked.name ? ` for ${asked.name}.` : "."),
    );
    this.#buzz("notice");
  }

  /** Remembers what is being typed. Nothing is painted again. */
  draft(target, draft) {
    const item = this.#items.get(target);
    if (item) Object.assign(item, draft);
  }

  /** The modifier as typed, or null when it isn't one. */
  modifierOf(item) {
    if (String(item.modifier).trim() === "") return 0;
    return whole(item.modifier, 3);
  }

  /** The − and + beside the modifier. Returns what it is now. */
  step(target, by) {
    const item = this.#items.get(target);
    if (!item) return "";
    const next = (this.modifierOf(item) ?? 0) + by;
    item.modifier = String(
      Math.max(-MAX_MODIFIER, Math.min(MAX_MODIFIER, next)),
    );
    return item.modifier;
  }

  /** **Advantage** or **Disadvantage**; pressed again, neither. */
  setMode(target, mode) {
    const item = this.#items.get(target);
    if (!item) return;
    item.mode = item.mode === mode ? "normal" : mode;
    this.#changed();
  }

  /** **Roll for me**. */
  roll(target) {
    const item = this.#items.get(target);
    if (!item || item.pending || item.roll.answered) return;
    const modifier = this.modifierOf(item);
    if (modifier === null) {
      item.error = BAD_MODIFIER;
      this.#changed();
      return;
    }
    this.#answer(item, { how: "roll", modifier, mode: item.mode });
  }

  /** **Type my total**, or back to the choice. */
  type(target, on = true) {
    const item = this.#items.get(target);
    if (!item || item.roll.fixed || item.roll.sees === "hidden") return;
    item.typing = on;
    item.error = null;
    if (on && item.roll.result) item.total = String(item.roll.result.total);
    this.#changed();
  }

  /** Sends the total typed, the first or a corrected one. */
  submit(target) {
    const item = this.#items.get(target);
    if (!item?.typing || item.pending) return;
    const total = whole(item.total, 5);
    if (total === null) {
      item.error = BAD_TOTAL;
      this.#changed();
      return;
    }
    const after = item.roll.answers ?? 0;
    this.#answer(item, { how: "typed", total, after });
  }

  #answer(item, reply) {
    item.error = null;
    item.pending = { submission: randomId(), reply };
    this.#transmit(item);
    this.#changed();
  }

  #transmit(item) {
    // Not sent: the next connection's first frame sends it again.
    const lost = () => (this.#resend = true);
    try {
      const sent = this.#send({
        t: "rollAnswer",
        epoch: this.#epoch,
        request: item.roll.request,
        target: item.roll.target,
        ...item.pending,
      });
      Promise.resolve(sent).then((ok) => ok === false && lost(), lost);
    } catch {
      lost();
    }
  }

  /** **Not now**. The GM still sees them as waiting. */
  notNow() {
    this.folded = true;
    this.#changed();
  }

  /** The small button: everything unfinished, and totals to correct. */
  unfold() {
    this.folded = false;
    for (const item of this.#items.values())
      if (!item.roll.fixed) item.done = false;
    this.#changed();
  }

  /** **Done** with a result. */
  finish(target) {
    const item = this.#items.get(target);
    if (item) item.done = true;
    this.#changed();
  }

  putAwayShared() {
    for (const roll of this.shared) this.#putAway.add(roll.id);
    this.#changed();
  }

  dispose() {
    this.#items = new Map();
    this.#shared = [];
    this.ready = false;
    this.online = false;
  }
}
