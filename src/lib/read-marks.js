/**
 * Which shared pages this device has opened, for the "New" and "Updated"
 * marks in the player view. The app imports this file and the host serves the
 * same one to the phone page at `/read-marks.js`, so both follow one set of
 * rules.
 *
 * What a player has read stays in their own device's storage: page IDs and
 * versions, one record per player. It is never sent to the host. A page is
 * new when it is listed and its ID is not in the record.
 *
 * With each ID goes the version the page had, which the host makes from what
 * it sends this player, so a private edit leaves it alone. A read page whose
 * version is another now is updated. Without a version to compare, or with
 * one made in another way (an older host, a record from before versions, an
 * upgrade), the page counts as seen as it is now.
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

/** The version each page in a stored record was seen at. */
export function parseSeen(text) {
  try {
    const { seen } = JSON.parse(text);
    return new Map(
      Object.entries(seen ?? {}).filter(([, v]) => typeof v === "string"),
    );
  } catch {
    return new Map();
  }
}

export function serializeRead(ids, seen = new Map()) {
  const read = [...ids].slice(-READ_LIMIT);
  const versions = read.filter((id) => seen.has(id));
  // Beside the IDs, where an app that only knows those ignores it.
  return JSON.stringify({
    version: 1,
    read,
    ...(versions.length > 0 && {
      seen: Object.fromEntries(versions.map((id) => [id, seen.get(id)])),
    }),
  });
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
 * A page that changes with every turn of play: an encounter's order, or the
 * hit points on a player character's sheet. A mark for each would say
 * nothing, so these are never marked as updated.
 */
function inPlay(e) {
  return (
    e.type === "encounter" ||
    (e.type === "character" && (e.role ?? e.sheet?.role) === "pc")
  );
}

/** The listed pages that changed since this device opened them, in list
 *  order; none while `updated` is null. */
export function updatedPages(elements, updated, mine) {
  return updated
    ? elements.filter((e) => updated.has(e.id) && !mine(e) && !inPlay(e))
    : [];
}

/** A version as it is kept: how the host made it, then the part that covers
 *  what the player sees. What follows a "-" is for saving. */
function stamp(scheme, version) {
  return scheme + ":" + version.split("-")[0];
}

/**
 * The record of whoever sits at this device, for one stay at a table. Tell
 * it who that is with `seat`, hand it every change the host sends with `sent`,
 * then each complete list to `list`.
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
  /** The version each read page was seen at. */
  #seen = new Map();
  /** The version of each listed page now, and how the host makes them. */
  #now = new Map();
  #scheme = null;
  #shown = null;
  #updated = null;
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

  /** The IDs of read pages that changed since, a new set after each change.
   *  Null while marks are hidden. */
  get updated() {
    return this.#updated;
  }

  /** Calls back after every change to `read` or `updated`; returns how to
   *  stop. */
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
    const guestSeen = paired ? this.#seen : [];
    this.#key = key;
    this.#guest = key !== null && !playerId ? name : null;
    this.#joinedAs = guest ?? joinedAs;
    this.#begun = paired;
    const record = this.#load(key);
    this.#known = record !== null;
    this.#read = new Set(mergeRead(record?.read ?? [], guestRead));
    this.#seen = new Map([...(record?.seen ?? []), ...guestSeen]);
    if (paired) this.#save(this.#seen);
    this.#publish();
  }

  /** A change to the listed pages, as the host sent it. */
  sent(delta) {
    if (!this.#storage) return;
    if (delta.reset) {
      this.#now = new Map();
      this.#scheme = null;
    }
    for (const id of delta.removed) this.#now.delete(id);
    if (delta.scheme) this.#scheme = delta.scheme;
    if (this.#scheme !== null)
      for (const [id, version] of Object.entries(delta.versions ?? {}))
        this.#now.set(id, stamp(this.#scheme, version));
    if (this.#begun) this.#compare();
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
      const record = this.#load(readKey(null, this.#joinedAs));
      const guest = new Set(record?.read);
      visited = knowsAny(guest, elements);
      if (visited) {
        this.#read = guest;
        this.#seen = record.seen;
      }
    }
    if (!visited && !resumed) for (const e of elements) this.#read.add(e.id);
    // Even an empty record tells a player's next visit from their first.
    if (player || !visited) this.#save();
    this.#publish();
    this.#compare();
  }

  /**
   * The player was shown these pages, or marked them all as read. `version`
   * is that of the one page on screen: if the host has sent word of a newer
   * one, the page stays updated until that is shown.
   */
  open(ids, version) {
    if (!this.#shown) return;
    const fresh = ids.filter((id) => !this.#read.has(id));
    const seen = new Map();
    for (const id of ids) {
      const now = this.#now.get(id);
      if (!now || now === this.#seen.get(id)) continue;
      if (version && stamp(this.#scheme, version) !== now) continue;
      seen.set(id, now);
    }
    if (fresh.length === 0 && seen.size === 0) return;
    for (const id of fresh) this.#read.add(id);
    this.#save(seen);
    this.#publish();
  }

  /** Finds what changed. A read page with nothing to compare is taken as it
   *  is now. */
  #compare() {
    const unknown = new Map();
    for (const [id, now] of this.#now) {
      if (!this.#read.has(id)) continue;
      const scheme = this.#seen.get(id)?.split(":")[0];
      if (scheme !== now.split(":")[0]) unknown.set(id, now);
    }
    if (unknown.size > 0) this.#save(unknown);
    const before = this.#updated;
    const updated = this.#changed();
    if (
      !this.#storage ||
      updated.size !== before?.size ||
      [...updated].some((id) => !before.has(id))
    )
      this.#publish();
  }

  #changed() {
    const changed = new Set();
    for (const [id, now] of this.#now)
      if (this.#read.has(id) && (this.#seen.get(id) ?? now) !== now)
        changed.add(id);
    return changed;
  }

  #load(key) {
    if (!this.#storage || !key) return null;
    try {
      const text = this.#storage.getItem(key);
      const read = parseRead(text);
      return read && { read, seen: parseSeen(text) };
    } catch {
      this.#storage = null;
      return null;
    }
  }

  /** `seen` holds the versions that are news from this tab. */
  #save(seen = new Map()) {
    // Another tab may have added to the record since it was read here.
    const record = this.#load(this.#key);
    this.#read = new Set(mergeRead(record?.read ?? [], this.#read));
    this.#seen = new Map([...(record?.seen ?? this.#seen), ...seen]);
    try {
      this.#storage?.setItem(this.#key, serializeRead(this.#read, this.#seen));
    } catch {
      this.#storage = null;
    }
  }

  #publish() {
    this.#shown = this.#storage && this.#begun ? new Set(this.#read) : null;
    this.#updated = this.#shown && this.#changed();
    for (const listener of [...this.#listeners]) listener();
  }
}
