/**
 * Which shared pages this device has opened, for the "New" marks in the
 * player view. The app imports this file and the host serves the same one to
 * the phone page at `/read-marks.js`, so both follow one set of rules.
 *
 * What a player has read stays in their own device's storage: page IDs only,
 * one record per player. It is never sent to the host. A page is new when it
 * is listed and its ID is not in the record; its dates and version say
 * nothing about that, since the GM's private edits move them too.
 */

/** How many IDs a record keeps, the newest. */
export const READ_LIMIT = 5000;

/** Where a person's record is stored; null while nobody is named yet. */
export function readKey(playerId, name) {
  if (playerId) return "cf.read.player:" + playerId;
  const guest = (name ?? "").trim();
  return guest ? "cf.read.guest:" + guest : null;
}

/** The IDs in a stored record, oldest first. Null when there is no record, or
 *  none that can be read: either way, a first visit. */
export function parseRead(text) {
  try {
    const record = JSON.parse(text);
    if (record?.version === 1 && Array.isArray(record.read))
      return record.read.filter((id) => typeof id === "string");
  } catch {
    // Damaged: as good as none.
  }
  return null;
}

export function serializeRead(ids) {
  return JSON.stringify({ version: 1, read: [...ids].slice(-READ_LIMIT) });
}

/** Both lists without repeats, the second list's IDs as the newest. */
export function mergeRead(older, newer) {
  const last = new Set(newer);
  return [...new Set(older)].filter((id) => !last.has(id)).concat([...last]);
}

/** Whether any listed page was read, so the record belongs to this table. */
export function knowsAny(read, elements) {
  return elements.some((e) => read.has(e.id));
}

/**
 * The listed pages this device has not opened, in list order. `mine` picks
 * out the player's own notes and character, which are never new. None while
 * `read` is null: marks are hidden then.
 */
export function newPages(elements, read, mine) {
  return read ? elements.filter((e) => !read.has(e.id) && !mine(e)) : [];
}

/**
 * The record of whoever sits at this device, for one stay at a table. Tell
 * it who that is with `seat`, then hand each complete list to `list`.
 */
export class ReadMarks {
  #storage = null;
  #key = null;
  #guest = null;
  /** This player has a record, so they have been here before. */
  #known = false;
  /** The guest name whose record a player without one may take over. */
  #joinedAs = "";
  /** A complete list has been seen, so whatever comes after it is new. */
  #begun = false;
  #read = new Set();
  #shown = null;
  #listeners = new Set();

  constructor(open = () => globalThis.localStorage) {
    try {
      const storage = open();
      // Some browsers offer storage and then refuse every write.
      storage.setItem("cf.read.probe", "1");
      storage.removeItem("cf.read.probe");
      this.#storage = storage;
    } catch {
      // No marks on this device.
    }
  }

  /** The IDs read so far, a new set after each change. Null while marks are
   *  hidden: before the first complete list, or without storage. */
  get read() {
    return this.#shown;
  }

  /** Calls back after every change to `read`; returns how to stop. */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Who sits here. A guest the GM pairs keeps what they had read, added to
   * anything already recorded for that player; any other change of person
   * starts from that person's own record. No ID and no name means nobody.
   * `joinedAs` is the name typed to join, where the GM's name for the player
   * differs: a guest may have been paired while they were away.
   */
  seat(playerId, name, joinedAs = name) {
    const key = readKey(playerId, name);
    if (!this.#storage || key === this.#key) return;
    const guest = playerId ? this.#guest : null;
    // Before the first list, `list` decides whether the guest's record fits.
    const paired = guest !== null && this.#begun;
    const guestRead = paired ? this.#read : [];
    this.#key = key;
    this.#guest = key !== null && !playerId ? name : null;
    this.#joinedAs = guest ?? joinedAs;
    this.#begun = paired;
    const record = this.#load(key);
    this.#known = record !== null;
    this.#read = new Set(mergeRead(record ?? [], guestRead));
    if (paired) this.#save();
    this.#publish();
  }

  /**
   * A complete list from the host, never a partial one. Only the first of a
   * stay counts: on a first visit it is all taken as read, so a long campaign
   * does not start with every page marked.
   *
   * A player's ID belongs to one campaign, so any record of theirs means they
   * have been here. A guest's name may be used at several tables, so theirs
   * counts only when it knows a listed page, or when `resumed` says this is
   * the same seat picked up again after a reload.
   */
  list(elements, resumed = false) {
    if (!this.#storage || !this.#key || this.#begun) return;
    this.#begun = true;
    const player = this.#guest === null;
    let visited = player ? this.#known : knowsAny(this.#read, elements);
    if (player && !visited) {
      const guest = new Set(this.#load(readKey(null, this.#joinedAs)) ?? []);
      visited = knowsAny(guest, elements);
      if (visited) this.#read = guest;
    }
    if (!visited && !resumed) for (const e of elements) this.#read.add(e.id);
    // Even an empty record tells a player's next visit from their first.
    if (player || !visited) this.#save();
    this.#publish();
  }

  /** The player was shown these pages, or marked them all as read. */
  open(ids) {
    if (!this.#shown) return;
    const fresh = ids.filter((id) => !this.#read.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) this.#read.add(id);
    this.#save();
    this.#publish();
  }

  #load(key) {
    if (!this.#storage || !key) return null;
    try {
      return parseRead(this.#storage.getItem(key));
    } catch {
      this.#storage = null;
      return null;
    }
  }

  #save() {
    // Another tab may have added to the record since it was read here.
    this.#read = new Set(mergeRead(this.#load(this.#key) ?? [], this.#read));
    try {
      this.#storage?.setItem(this.#key, serializeRead(this.#read));
    } catch {
      this.#storage = null;
    }
  }

  #publish() {
    this.#shown = this.#storage && this.#begun ? new Set(this.#read) : null;
    for (const listener of [...this.#listeners]) listener();
  }
}
