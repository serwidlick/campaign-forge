/**
 * Asking the host for the shared pages with some words in their text. The app
 * imports this file and the host serves the same one to the phone page at
 * `/text-search.js`, so both ask, wait and give up in the same way.
 *
 * The host decides what can be found (`src-tauri/src/table/share/search.rs`).
 * This decides when to ask: after a pause in the typing, one question at a
 * time, and again when the pages have changed. An answer is only kept for
 * pages that are still listed as they were when it was asked for, so nothing
 * withdrawn stays on screen in an excerpt.
 */

/** What the host accepts, in characters. */
export const MIN_QUERY = 2;
export const MAX_QUERY = 100;

/** After the last key, after a change to the pages, and when told to wait. */
const TYPING_MS = 300;
const CHANGED_MS = 1500;
const BUSY_MS = 1000;

/** The host's word for "too many searches, try again in a moment". */
const BUSY = "SEARCH_BUSY";

/** The words to ask for, or null when there are too few or too many. */
export function textQuery(query) {
  const words = query.trim().replace(/\s+/g, " ");
  const length = Array.from(words).length;
  return length >= MIN_QUERY && length <= MAX_QUERY ? words : null;
}

export class TextSearch {
  #ask;
  #query = null;
  #pages = new Map();
  /** Counts changes of the words or the pages; an answer to an older one
   *  is not the last word. */
  #turn = 0;
  #changed = new Set();
  #asking = false;
  #timer;
  #listeners = new Set();
  #state = { matches: [], status: "idle" };

  /** `ask` sends the words to the host and resolves to its matches. */
  constructor(ask) {
    this.#ask = ask;
  }

  /** The matches so far, and "idle" (nothing to search for), "searching",
   *  "done" or "failed". A new object after each change. */
  get state() {
    return this.#state;
  }

  /** Calls back after every change to `state`; returns how to stop. */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** What is typed in the search box now. */
  type(query) {
    const words = textQuery(query);
    if (words === this.#query) return;
    this.#query = words;
    this.#turn++;
    if (words === null) {
      clearTimeout(this.#timer);
      this.#set([], "idle");
    } else {
      this.#set([], "searching");
      this.#wait(TYPING_MS);
    }
  }

  /** The pages listed now. A page the host sends again is a new object. */
  list(elements) {
    const before = this.#pages;
    this.#pages = new Map(elements.map((e) => [e.id, e]));
    const changed = new Set();
    for (const [id, e] of before)
      if (this.#pages.get(id) !== e) changed.add(id);
    for (const id of this.#pages.keys()) if (!before.has(id)) changed.add(id);
    if (changed.size === 0) return;
    for (const id of changed) this.#changed.add(id);
    if (this.#query === null) return;
    this.#turn++;
    const { matches, status } = this.#state;
    const kept = matches.filter((m) => !changed.has(m.id));
    if (kept.length !== matches.length) this.#set(kept, status);
    // Typing is already waiting for its own, sooner, turn.
    if (status !== "searching") this.#wait(CHANGED_MS);
  }

  /** The screen is gone: nothing more is asked until something is typed. */
  stop() {
    this.#query = null;
    clearTimeout(this.#timer);
    this.#state = { matches: [], status: "idle" };
  }

  #wait(ms) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#run(), ms);
  }

  async #run() {
    // The one that is out asks again when it is back.
    if (this.#asking || this.#query === null) return;
    const query = this.#query;
    const turn = this.#turn;
    this.#asking = true;
    this.#changed.clear();
    let matches = null;
    let busy = false;
    try {
      matches = await this.#ask(query);
    } catch (error) {
      busy = String(error?.message ?? error).includes(BUSY);
    }
    this.#asking = false;
    if (this.#query === null) return;
    if (busy) return this.#wait(BUSY_MS);
    if (this.#query !== query) return this.#wait(0);
    if (matches)
      this.#set(
        matches.filter(
          (m) => this.#pages.has(m.id) && !this.#changed.has(m.id),
        ),
        "done",
      );
    else this.#set([], "failed");
    if (this.#turn !== turn) this.#wait(CHANGED_MS);
  }

  #set(matches, status) {
    const same =
      JSON.stringify(matches) === JSON.stringify(this.#state.matches);
    if (same && status === this.#state.status) return;
    this.#state = { matches, status };
    for (const listener of [...this.#listeners]) listener();
  }
}
