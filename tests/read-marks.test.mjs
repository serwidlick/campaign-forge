import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate, setTimeout as wait } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { act } from "react";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";
import {
  READ_LIMIT,
  ReadMarks,
  newPages,
  parseRead,
  parseSeen,
  readKey,
  serializeRead,
  updatedPages,
} from "../src/lib/read-marks.js";

// The table store imports the game and presence custom elements.
globalThis.HTMLElement = class {};
// Leaflet, behind the reader's maps, measures the browser as it loads.
const blank = () => ({ style: {}, setAttribute() {}, appendChild() {} });
globalThis.window = Object.assign(globalThis, { devicePixelRatio: 1 });
globalThis.document = {
  documentElement: blank(),
  createElement: blank,
  createElementNS: blank,
};
const [
  { table, useCampaignStore, useTableStore },
  { PlayerScreen },
  { PlayerHome },
  { PlayerRail, PlayerTabs },
  { localPreviewSource, remoteSource },
  { TextMatches },
  { storage: storageApi },
] = await loadModule([
  "/tests/table-leave-fixture.mjs",
  "/src/features/player/PlayerScreen.tsx",
  "/src/features/player/PlayerHome.tsx",
  "/src/features/player/PlayerNav.tsx",
  "/src/features/player/player-model.ts",
  "/src/features/player/TextMatches.tsx",
  "/src/lib/tauri.ts",
]);
delete globalThis.window;
delete globalThis.document;

const TAM = "cf.read.player:tam";
const GUEST = "cf.read.guest:Tam";

/** A device's storage, with what it holds in plain sight. */
function device(items = {}) {
  return {
    items,
    getItem: (key) => items[key] ?? null,
    setItem: (key, value) => void (items[key] = String(value)),
    removeItem: (key) => void delete items[key],
  };
}
function sit(storage, playerId = "tam", name = "Tam") {
  const marks = new ReadMarks(() => storage);
  marks.seat(playerId, name);
  return marks;
}
const pages = (...ids) =>
  ids.map((id) => ({ id, type: "location", name: id, tags: [], links: [] }));
const news = (marks, list) =>
  newPages(list, marks.read, () => false).map((e) => e.id);
const stored = (storage, key = TAM) => parseRead(storage.getItem(key)) ?? [];

test("the first complete list is read, and what comes after it is new", () => {
  const storage = device();
  const marks = sit(storage);
  assert.equal(marks.read, null);
  marks.list(pages("a", "b"));
  assert.deepEqual(news(marks, pages("a", "b")), []);
  assert.deepEqual(news(marks, pages("a", "b", "c")), ["c"]);
  marks.open(["c"]);
  assert.deepEqual(news(marks, pages("a", "b", "c")), []);
  // IDs and nothing else.
  assert.deepEqual(storage.items, {
    [TAM]: '{"version":1,"read":["a","b","c"]}',
  });

  // Away for a session: three pages wait, and reading one leaves two.
  const back = sit(storage);
  const list = pages("a", "b", "c", "d", "e", "f");
  back.list(list);
  assert.deepEqual(news(back, list), ["d", "e", "f"]);
  back.open(["e"]);
  assert.deepEqual(news(back, list), ["d", "f"]);
  assert.deepEqual(news(sit(storage), list), []);
});

test("nothing shared yet is still a first list, so the first page shared live is new", () => {
  const marks = sit(device());
  marks.list([]);
  assert.deepEqual(news(marks, pages("a")), ["a"]);
  // Reconnecting before it is read must not turn it into a first visit.
  marks.list(pages("a", "b"));
  assert.deepEqual(news(marks, pages("a", "b")), ["a", "b"]);
});

test("before a complete list there are no marks, and nothing is recorded", () => {
  const storage = device();
  const marks = sit(storage);
  marks.open(["a"]);
  assert.equal(marks.read, null);
  assert.deepEqual(storage.items, {});
  marks.list(pages("a", "b"));
  assert.deepEqual(news(marks, pages("a", "b")), []);
});

test("a guest at another campaign's table starts with nothing marked and keeps the old record", () => {
  const storage = device({ [GUEST]: serializeRead(["old1", "old2"]) });
  const marks = sit(storage, null);
  marks.list(pages("a", "b"));
  assert.deepEqual(news(marks, pages("a", "b")), []);
  assert.deepEqual(stored(storage, GUEST), ["old1", "old2", "a", "b"]);
  const home = sit(storage, null);
  home.list(pages("old1", "old2", "old3"));
  assert.deepEqual(news(home, pages("old1", "old2", "old3")), ["old3"]);
});

test("a paired player's record means they have been here, whatever is listed now", () => {
  // Nothing shared yet, then a reload or a week away before opening any.
  const storage = device();
  sit(storage).list([]);
  assert.deepEqual(storage.items, { [TAM]: '{"version":1,"read":[]}' });
  const back = sit(storage);
  back.list(pages("a", "b", "c"));
  assert.deepEqual(news(back, pages("a", "b", "c")), ["a", "b", "c"]);

  // Everything they had read was withdrawn while they were away.
  const gone = sit(device({ [TAM]: serializeRead(["old"]) }));
  gone.list(pages("a"));
  assert.deepEqual(news(gone, pages("a")), ["a"]);

  // Paired while nothing was shared, then a reload.
  const guest = device();
  const marks = sit(guest, null);
  marks.list([]);
  marks.seat("tam", "Tam");
  const reloaded = sit(guest);
  reloaded.list(pages("a"));
  assert.deepEqual(news(reloaded, pages("a")), ["a"]);
});

test("a guest who reloads at the same table keeps an empty start", () => {
  const storage = device();
  const first = sit(storage, null);
  first.list([]);
  const reloaded = sit(storage, null);
  reloaded.list(pages("a"), true);
  assert.deepEqual(news(reloaded, pages("a")), ["a"]);
  // Another evening, perhaps another campaign: the first visit rule.
  const later = sit(storage, null);
  later.list(pages("b"));
  assert.deepEqual(news(later, pages("b")), []);
});

test("a guest paired while away brings their marks on the first list as a player", () => {
  const join = (items, name = "Tamsin", joinedAs = "Tam") => {
    const storage = device(items);
    const marks = new ReadMarks(() => storage);
    marks.seat("tam", name, joinedAs);
    marks.list(pages("a", "b"));
    return { storage, news: news(marks, pages("a", "b")) };
  };
  const guest = { [GUEST]: serializeRead(["a"]) };
  const taken = join({ ...guest });
  assert.deepEqual(taken.news, ["b"]);
  assert.deepEqual(stored(taken.storage), ["a"]);
  // Another campaign's guest of that name is no reason to mark everything.
  const other = join({ [GUEST]: serializeRead(["elsewhere"]) });
  assert.deepEqual(other.news, []);
  assert.deepEqual(stored(other.storage), ["a", "b"]);
  // A player with a record of their own keeps to it, even an empty one.
  for (const read of [[], ["b"]]) {
    const kept = join({ ...guest, [TAM]: serializeRead(read) });
    assert.deepEqual(stored(kept.storage), read);
  }
  // Another person's guest record is not theirs.
  assert.deepEqual(join({ ...guest }, "Ada", "Ada").news, []);
});

test("withdrawn pages return as they left: read stays read, unread stays new", () => {
  const marks = sit(device({ [TAM]: serializeRead(["a", "b"]) }));
  marks.list(pages("a", "b", "c"));
  assert.deepEqual(news(marks, pages("a")), []);
  marks.list(pages("a"));
  assert.deepEqual(news(marks, pages("a", "b", "c")), ["c"]);
});

test("pairing a guest carries their record over without losing the player's own", () => {
  const storage = device({
    [TAM]: serializeRead(["before"]),
    [GUEST]: serializeRead(["a"]),
  });
  const marks = sit(storage, null);
  marks.list(pages("a", "b"));
  marks.seat("tam", "Tamsin");
  marks.list(pages("a", "b", "letter", "before"));
  assert.deepEqual(news(marks, pages("a", "b", "letter", "before")), [
    "b",
    "letter",
  ]);
  assert.deepEqual(stored(storage), ["before", "a"]);
  assert.deepEqual(stored(storage, GUEST), ["a"]);

  // Paired in the first frame after a reload, before any list came.
  const fresh = device({ [GUEST]: serializeRead(["a"]) });
  const reloaded = sit(fresh, null);
  reloaded.seat("tam", "Tam");
  reloaded.list(pages("a", "b"));
  assert.deepEqual(news(reloaded, pages("a", "b")), ["b"]);

  // Paired while nothing was shared: the next page is still new.
  const empty = sit(device(), null);
  empty.list([]);
  empty.seat("tam", "Tam");
  empty.list(pages("a"));
  assert.deepEqual(news(empty, pages("a")), ["a"]);
});

test("two players on one device keep separate marks", () => {
  const storage = device({
    [TAM]: serializeRead(["a"]),
    "cf.read.player:ada": serializeRead(["a", "b"]),
  });
  const marks = sit(storage);
  marks.list(pages("a", "b"));
  assert.deepEqual(news(marks, pages("a", "b")), ["b"]);
  marks.seat("ada", "Ada");
  assert.equal(marks.read, null);
  marks.list(pages("a", "b", "c"));
  assert.deepEqual(news(marks, pages("a", "b", "c")), ["c"]);
  marks.open(["c"]);
  assert.deepEqual(stored(storage), ["a"]);
  assert.equal(readKey(null, "  "), null);
  assert.notEqual(readKey("tam", "x"), readKey(null, "tam"));
});

test("corrupt data is a first visit and blocked storage hides the marks", () => {
  for (const bad of [
    "{",
    "null",
    "7",
    '{"version":1}',
    '{"version":2,"read":["a"]}',
  ]) {
    const storage = device({ [TAM]: bad });
    const marks = sit(storage);
    marks.list(pages("a", "b"));
    assert.deepEqual(news(marks, pages("a", "b")), [], bad);
    assert.deepEqual(stored(storage), ["a", "b"]);
  }
  const blocked = [
    () => {
      throw Error("SecurityError");
    },
    () => undefined,
    () => ({
      ...device(),
      setItem() {
        throw Error("QuotaExceededError");
      },
    }),
  ];
  for (const open of blocked) {
    const marks = new ReadMarks(open);
    marks.seat("tam", "Tam");
    marks.list(pages("a"));
    marks.open(["b"]);
    assert.equal(marks.read, null);
    assert.deepEqual(news(marks, pages("a", "b")), []);
  }
  // Storage that fails part way takes the marks with it.
  const storage = device();
  const marks = sit(storage);
  marks.list(pages("a"));
  storage.setItem = () => {
    throw Error("QuotaExceededError");
  };
  marks.open(["b"]);
  assert.equal(marks.read, null);
});

test("a record keeps the newest IDs, and what another tab wrote meanwhile", () => {
  const ids = Array.from({ length: READ_LIMIT + 2 }, (_, i) => "p" + i);
  const storage = device({ [TAM]: serializeRead(ids) });
  assert.equal(stored(storage).length, READ_LIMIT);
  assert.equal(stored(storage)[0], "p2");
  const marks = sit(storage);
  marks.list(pages("p9"));
  marks.open(["last"]);
  assert.equal(stored(storage).length, READ_LIMIT);
  assert.equal(stored(storage).at(-1), "last");

  const shared = device({ [TAM]: serializeRead(["a"]) });
  const [one, two] = [sit(shared), sit(shared)];
  for (const tab of [one, two]) tab.list(pages("a", "b", "c"));
  one.open(["b"]);
  two.open(["c"]);
  assert.deepEqual(new Set(stored(shared)), new Set(["a", "b", "c"]));
});

// ---- Updated marks ------------------------------------------------------

/** A change as the host sends it, from { id: version }. */
const change = (versions, { reset = true, scheme = 1, removed = [] } = {}) => ({
  reset,
  removed,
  versions,
  scheme,
});
const updates = (marks, list) =>
  updatedPages(list, marks.updated, () => false).map((e) => e.id);
function visit(storage, versions, options) {
  const marks = sit(storage);
  const list = pages(...Object.keys(versions));
  marks.sent(change(versions, options));
  marks.list(list);
  return { marks, list, updated: () => updates(marks, list) };
}

test("a read page is updated when its version changes, until it is shown", () => {
  const storage = device();
  visit(storage, { a: "1", b: "1" });
  assert.deepEqual(storage.items, {
    [TAM]: '{"version":1,"read":["a","b"],"seen":{"a":"1:1","b":"1:1"}}',
  });
  const back = visit(storage, { a: "2", b: "1", c: "1" });
  assert.deepEqual(back.updated(), ["a"]);
  assert.deepEqual(news(back.marks, back.list), ["c"]);
  // What was on screen is older than what the host has now.
  back.marks.open(["a"], "1");
  assert.deepEqual(back.updated(), ["a"]);
  back.marks.open(["a"], "2");
  assert.deepEqual(back.updated(), []);

  // Live, a new page that changes before it is read is only new.
  back.marks.sent(change({ b: "2", c: "2" }, { reset: false }));
  assert.deepEqual(back.updated(), ["b"]);
  assert.deepEqual(news(back.marks, back.list), ["c"]);
  back.marks.open(["b", "c"]);
  assert.deepEqual(back.updated(), []);
  assert.deepEqual(visit(storage, { a: "2", b: "2", c: "2" }).updated(), []);
  // Changed back to what was read last: nothing to see.
  back.marks.sent(change({ a: "3" }, { reset: false }));
  assert.deepEqual(back.updated(), ["a"]);
  back.marks.sent(change({ a: "2" }, { reset: false }));
  assert.deepEqual(back.updated(), []);
});

test("records of page IDs only, older hosts and upgrades mark nothing as updated", () => {
  // From the release before: IDs, no versions.
  const storage = device({ [TAM]: serializeRead(["a", "b"]) });
  assert.deepEqual(visit(storage, { a: "1", b: "1" }).updated(), []);
  assert.deepEqual(visit(storage, { a: "2", b: "1" }).updated(), ["a"]);

  // A host that sends no versions, then the current one again.
  const old = sit(storage);
  old.sent({ reset: true, removed: [], upserts: [] });
  old.list(pages("a", "b"));
  assert.deepEqual(updates(old, pages("a", "b")), []);
  old.open(["a"], "file-version");
  assert.deepEqual(visit(storage, { a: "2", b: "1" }).updated(), ["a"]);

  // A release that makes them differently: every value is another.
  const options = { scheme: 2 };
  const next = visit(storage, { a: "x", b: "y" }, options);
  assert.deepEqual(next.updated(), []);
  assert.deepEqual(visit(storage, { a: "x", b: "z" }, options).updated(), [
    "b",
  ]);

  // The release before still reads this record, and drops the versions.
  assert.deepEqual(stored(storage), ["a", "b"]);
  storage.items[TAM] = serializeRead(stored(storage));
  assert.deepEqual(visit(storage, { a: "9", b: "9" }, options).updated(), []);
});

test("the player's own pages and those in play are not marked as updated", () => {
  const list = [
    { id: "mine", type: "note", author: "tam" },
    { id: "fight", type: "encounter" },
    { id: "pc", type: "character", role: "pc" },
    { id: "legacy", type: "character", sheet: { role: "pc" } },
    { id: "npc", type: "character", role: "npc" },
    { id: "plain", type: "character" },
  ];
  const all = new Set(list.map((e) => e.id));
  const found = updatedPages(list, all, (e) => e.author === "tam");
  assert.deepEqual(
    found.map((e) => e.id),
    ["npc", "plain"],
  );
  assert.deepEqual(
    updatedPages(list, null, () => false),
    [],
  );
});

test("saving a sheet moves the part for saving, not what counts as seen", () => {
  const storage = device();
  visit(storage, { a: "1-x" });
  const back = visit(storage, { a: "1-y" });
  assert.deepEqual(back.updated(), []);
  back.marks.sent(change({ a: "2-y" }, { reset: false }));
  back.marks.open(["a"], "2-z");
  assert.deepEqual(back.updated(), []);
});

test("versions follow a guest who is paired, and other tabs", () => {
  const storage = device();
  const guest = sit(storage, null);
  guest.sent(change({ a: "1", b: "1" }));
  guest.list(pages("a", "b"));
  guest.seat("tam", "Tamsin");
  guest.sent(change({ a: "1", b: "2" }));
  guest.list(pages("a", "b"));
  assert.deepEqual(updates(guest, pages("a", "b")), ["b"]);

  // A tab that still holds the old version does not write it back.
  const other = visit(storage, { a: "1", b: "2" });
  assert.deepEqual(other.updated(), ["b"]);
  guest.open(["b"], "2");
  other.marks.sent(change({ c: "1" }, { reset: false }));
  other.marks.open(["c"], "1");
  assert.equal(parseSeen(storage.getItem(TAM)).get("b"), "1:2");
  // Versions of pages the record no longer holds go with them.
  const kept = serializeRead(["a"], new Map([["gone", "1:1"]]));
  assert.equal(kept, '{"version":1,"read":["a"]}');
  assert.equal(parseSeen('{"seen":{"a":7}}').size, 0);
  assert.equal(parseSeen("{").size, 0);
});

test("a withdrawn page comes back updated if it changed meanwhile", () => {
  const storage = device();
  const { marks } = visit(storage, { a: "1", b: "1" });
  marks.sent(change({}, { reset: false, removed: ["a", "b"] }));
  marks.sent(change({ a: "1", b: "2" }, { reset: false }));
  assert.deepEqual(updates(marks, pages("a", "b")), ["b"]);
});

// ---- The app's table store ----------------------------------------------

function useStorage(t, storage) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
}

/** A seat at a table whose host's frames the test sends. */
async function seated(t, storage, session = {}) {
  useStorage(t, storage);
  let next = Promise.withResolvers();
  t.mock.method(table, "nextEvent", () => next.promise);
  t.mock.method(table, "leave", async () => {});
  t.mock.method(table, "discoverStop", async () => {});
  t.mock.method(table, "join", async () => ({
    address: "host",
    playerName: "Tam",
    playerId: "tam",
    gm: false,
    info: { name: "World", version: 1, players: [] },
    ...session,
  }));
  // The loop's pause before it reconnects.
  t.mock.method(globalThis, "setTimeout", (done) => void done());
  await useTableStore.getState().join("host", "Tam");
  t.after(() => useTableStore.getState().leave());
  const settle = async (act) => {
    const last = next;
    next = Promise.withResolvers();
    act(last);
    await setImmediate();
  };
  return {
    drop: () => settle((last) => last.reject(Error("offline"))),
    frame: (list, extra = {}) =>
      settle((last) =>
        last.resolve({
          version: 1,
          gm: false,
          spotlightSeq: 0,
          delta: list && { reset: false, removed: [], upserts: list },
          ...extra,
        }),
      ),
    reset: (list, extra) =>
      settle((last) =>
        last.resolve({
          version: 1,
          gm: false,
          spotlightSeq: 0,
          delta: { reset: true, removed: [], upserts: list },
          ...extra,
        }),
      ),
    news: () => {
      const { readMarks, elements } = useTableStore.getState();
      return news(readMarks, elements);
    },
  };
}
const map = { ...pages("map")[0], type: "map" };

test("reconnecting does not mark the maps that were dropped with the connection", async (t) => {
  const storage = device();
  const seat = await seated(t, storage);
  assert.equal(useTableStore.getState().readMarks.read, null);
  await seat.frame(null);
  assert.equal(useTableStore.getState().readMarks.read, null);
  await seat.reset([...pages("a"), map]);
  assert.deepEqual(seat.news(), []);
  await seat.frame(pages("b"));
  assert.deepEqual(seat.news(), ["b"]);
  await seat.drop();
  assert.equal(useTableStore.getState().connection, "reconnecting");
  assert.deepEqual(
    useTableStore.getState().elements.map((e) => e.id),
    ["a", "b"],
  );
  await seat.reset([...pages("a", "b", "c"), map]);
  assert.deepEqual(seat.news(), ["b", "c"]);
  assert.deepEqual(stored(storage), ["a", "map"]);
});

test("a connection lost before the first list is not an empty first visit", async (t) => {
  const seat = await seated(t, device());
  await seat.drop();
  assert.equal(useTableStore.getState().readMarks.read, null);
  await seat.reset(pages("a", "b"));
  assert.deepEqual(seat.news(), []);
});

test("a private edit to a read page, with a new date and version, leaves it read", async (t) => {
  const seat = await seated(t, device());
  await seat.reset(pages("a"));
  await seat.frame([
    { ...pages("a")[0], updatedAt: "2099-01-01", version: "v2" },
  ]);
  assert.deepEqual(seat.news(), []);
});

test("the host's versions reach the marks, live and after a reconnect", async (t) => {
  const seat = await seated(t, device());
  const sent = (reset, versions) => ({
    delta: {
      ...change(versions, { reset }),
      upserts: pages(...Object.keys(versions)),
    },
  });
  const updated = () => {
    const { readMarks, elements } = useTableStore.getState();
    return updates(readMarks, elements);
  };
  await seat.frame(null, sent(true, { a: "1", b: "1" }));
  assert.deepEqual(updated(), []);
  await seat.frame(null, sent(false, { a: "2" }));
  assert.deepEqual(updated(), ["a"]);
  assert.deepEqual(seat.news(), []);
  await seat.drop();
  await seat.frame(null, sent(true, { a: "2", b: "2" }));
  assert.deepEqual(updated(), ["a", "b"]);
});

test("pairing at the table keeps the guest's marks", async (t) => {
  const storage = device({ [GUEST]: serializeRead(["a"]) });
  const seat = await seated(t, storage, { playerId: null });
  await seat.reset(pages("a", "b"));
  assert.deepEqual(seat.news(), ["b"]);
  await seat.reset(pages("a", "b", "c"), {
    playerId: "tam",
    playerName: "Tamsin",
  });
  assert.deepEqual(seat.news(), ["b", "c"]);
  assert.deepEqual(stored(storage), ["a"]);
});

test("a guest paired while away is seated with the name they typed", async (t) => {
  const storage = device({ [GUEST]: serializeRead(["a"]) });
  const seat = await seated(t, storage, { playerName: "Tamsin" });
  await seat.reset(pages("a", "b"));
  assert.deepEqual(seat.news(), ["b"]);
  assert.deepEqual(stored(storage), ["a"]);
});

test("a GM at a joined table records nothing", async (t) => {
  const { restore } = useCampaignStore.getState();
  useCampaignStore.setState({ restore: async () => {} });
  t.after(() => useCampaignStore.setState({ restore }));
  const storage = device();
  const seat = await seated(t, storage, { gm: true });
  await seat.reset(pages("a", "secret"), { gm: true, playerId: "tam" });
  assert.equal(useTableStore.getState().elements.length, 2);
  assert.equal(useTableStore.getState().readMarks.read, null);
  assert.deepEqual(storage.items, {});
});

test("nobody seated and the GM's preview have no marks", async (t) => {
  const storage = device();
  const marks = new ReadMarks(() => storage);
  marks.seat("tam", "Tam");
  marks.list(pages("a"));
  const before = { ...storage.items };
  marks.seat(null, "");
  marks.list(pages("a", "secret"));
  marks.open(["secret"]);
  assert.equal(marks.read, null);
  assert.deepEqual(storage.items, before);
  const source = localPreviewSource(pages("a"), { id: "tam", name: "Tam" });
  assert.equal(source.readMarks, undefined);
});

// ---- The app's player view ----------------------------------------------

function all(view, type, out = []) {
  if (Array.isArray(view)) for (const v of view) all(v, type, out);
  else if (view?.props) {
    if (view.type === type) out.push(view.props);
    all(view.props.children, type, out);
  }
  return out;
}
const text = (view) =>
  Array.isArray(view)
    ? view.map(text).join("")
    : view?.props
      ? text(view.props.children)
      : typeof view === "string" || typeof view === "number"
        ? String(view)
        : "";

/** The player view over a source whose page bodies the test delivers. */
async function playerView(t, { source, narrow = false }) {
  const loads = [];
  const screen = {
    source: {
      ...source,
      readElement: (id) => {
        const load = Promise.withResolvers();
        loads.push({ id, ...load });
        return load.promise;
      },
    },
    calendar: {},
    title: "World",
    exitLabel: "Leave",
    onExit() {},
  };
  let view;
  const render = await mount(
    t,
    () => (view = PlayerScreen(screen)),
    () => {
      globalThis.window.matchMedia = () => ({
        matches: narrow,
        addEventListener() {},
        removeEventListener() {},
      });
    },
  );
  const nav = () => all(view, narrow ? PlayerTabs : PlayerRail)[0];
  const rows = () =>
    all(view, "li")
      .map((li) => li.children)
      .filter((row) => row?.type === "button");
  return {
    nav,
    home: () => all(view, PlayerHome)[0],
    go: (area) => act(async () => void (await nav().onView(area))),
    press: (match) =>
      act(async () => {
        const hit = find(
          view,
          (p) => p.onClick && (p.label === match || text(p.children) === match),
        );
        assert.ok(hit, `No control called ${match}`);
        await hit.props.onClick();
      }),
    filter: (label) => find(view, (p) => p.label === label)?.props,
    text: () => all(view, TextMatches)[0],
    rows: () => rows().map((row) => text(row.props.children)),
    marked: () =>
      rows()
        .filter((row) => row.props.children.at(-1))
        .map((row) => row.props.onClick && text(row.props.children)),
    pick: (name) =>
      act(async () => {
        const row = rows().find((r) => text(r.props.children).startsWith(name));
        await row.props.onClick();
      }),
    load: (id, value) =>
      act(async () => {
        const load = loads.filter((l) => l.id === id).at(-1);
        if (value instanceof Error) load.reject(value);
        else load.resolve(value ?? screen.source.elements.find(isPage(id)));
      }),
    share: (elements) => {
      screen.source = { ...screen.source, elements };
      return render({});
    },
  };
}
const isPage = (id) => (e) => e.id === id;

const own = {
  ...pages("note")[0],
  type: "note",
  author: "tam",
};
const hero = {
  ...pages("hero")[0],
  type: "character",
  role: "pc",
  sheet: { system: "dnd5e", owner: "tam" },
};
function joined(storage, list) {
  const marks = sit(storage);
  marks.list(list);
  return remoteSource(list, "Tam", "tam", [], marks);
}

test("a page loses its mark when its body is shown, not when it is picked", async (t) => {
  const storage = device({ [TAM]: serializeRead(["read"]) });
  const list = [...pages("read", "ash", "bog", "cave"), own, hero];
  const view = await playerView(t, { source: joined(storage, list) });
  // Home: unread pages only, never the player's own.
  assert.deepEqual(
    view.home().unread.map((e) => e.id),
    ["ash", "bog", "cave"],
  );
  assert.equal(view.nav().unread, 3);
  await view.go("lore");
  assert.equal(view.filter("New").count, 3);
  assert.equal(view.marked().length, 3);

  await view.pick("ash");
  assert.equal(view.nav().unread, 3);
  // Gone to another page before the first one loaded.
  await view.pick("bog");
  await view.load("ash");
  assert.equal(view.nav().unread, 3);
  await view.load("bog");
  assert.equal(view.nav().unread, 2);
  assert.deepEqual(stored(storage), ["read", "bog"]);

  // A page that would not open keeps its mark, and so does a refused one.
  await view.pick("cave");
  await view.load("cave", new Error("offline"));
  assert.equal(view.nav().unread, 2);
  await view.go("home");
  assert.deepEqual(
    view.home().unread.map((e) => e.id),
    ["ash", "cave"],
  );
});

test("the New filter keeps the row being read, and Mark all as read clears the rest", async (t) => {
  const storage = device({ [TAM]: serializeRead(["read"]) });
  const maps = { ...pages("bridge")[0], type: "map", pins: [] };
  const list = [...pages("read", "ash", "cave"), maps];
  const view = await playerView(t, { source: joined(storage, list) });
  await act(async () => void (await view.home().onNew()));
  assert.equal(view.nav().view, "lore");
  assert.equal(view.filter("New").active, true);
  assert.equal(view.rows().length, 3);

  // A map belongs to another area, but reading it here stays in the list.
  await view.pick("bridge");
  assert.equal(view.nav().view, "lore");
  await view.load("bridge");
  assert.equal(view.filter("New").count, 2);
  assert.equal(view.rows().length, 3);
  await view.pick("ash");
  await view.load("ash");
  assert.equal(view.rows().length, 2);

  await view.press("Mark all as read");
  assert.equal(view.nav().unread, 0);
  assert.deepEqual(stored(storage), ["read", "bridge", "ash", "cave"]);
  assert.deepEqual(view.home(), undefined);
  await view.share([...list, ...pages("dell")]);
  assert.equal(view.filter("New").count, 1);
  assert.deepEqual(view.marked().length, 1);
});

test("an updated page is listed, filtered and cleared like a new one", async (t) => {
  const storage = device();
  visit(storage, { read: "1", ash: "1", bog: "1" });
  const list = pages("read", "ash", "bog", "cave").map((e) => ({
    ...e,
    version: "2",
  }));
  const marks = sit(storage);
  marks.sent(change({ read: "1", ash: "2", bog: "2", cave: "2" }));
  marks.list(list);
  const source = remoteSource(list, "Tam", "tam", [], marks);
  assert.equal(source.search, undefined);
  const view = await playerView(t, { source });
  assert.equal(view.nav().unread, 1);
  assert.deepEqual(
    view.home().updated.map((e) => e.id),
    ["ash", "bog"],
  );
  await act(async () => void (await view.home().onUpdated()));
  assert.equal(view.filter("Updated").active, true);
  assert.equal(view.rows().length, 2);
  await view.pick("ash");
  assert.equal(view.filter("Updated").count, 2);
  await view.load("ash");
  assert.equal(view.filter("Updated").count, 1);
  assert.equal(view.rows().length, 2);
  await view.press("Mark all as read");
  assert.equal(view.filter("Updated").count, 0);
  assert.equal(view.nav().unread, 0);
  // With nothing left to list, the filter goes once it is no longer on.
  await view.press("Everything");
  assert.equal(view.filter("Updated"), undefined);
  assert.deepEqual(view.marked(), []);
});

test("matches in the text follow the names and keep to the filter", async (t) => {
  const asked = [];
  const list = [
    ...pages("lamp", "guild", "letter"),
    { ...pages("coast")[0], type: "map", pins: [] },
  ];
  const source = {
    ...remoteSource(list, "Tam", "tam", [], undefined, true),
    search: async (query) => {
      asked.push(query);
      return ["guild", "lamp", "coast", "withdrawn"].map((id) => ({
        id,
        type: "location",
        name: id,
        excerpt: "sold lamp oil",
      }));
    },
  };
  const view = await playerView(t, { source });
  await act(async () => void (await view.home().onSearch("Lamp")));
  assert.equal(view.text().status, "searching");
  assert.equal(view.rows().length, 1);
  await act(() => wait(350));
  assert.deepEqual(asked, ["Lamp"]);
  const found = () => view.text().hits.map((h) => h.element.id);
  // "lamp" is listed by its name already, and one is not listed at all.
  assert.deepEqual(found(), ["guild", "coast"]);
  await act(async () => view.filter("Maps").onClick());
  assert.deepEqual(found(), ["coast"]);
  await act(async () => view.filter("Everything").onClick());
  // Withdrawn while the words are still in the box.
  await view.share(list.filter((e) => e.id !== "guild"));
  assert.deepEqual(found(), ["coast"]);
});

test("the preview searches as its player, unless the host cannot", async (t) => {
  const asked = t.mock.method(
    storageApi,
    "searchSharedElements",
    async () => [],
  );
  const tam = { id: "tam", name: "Tam" };
  await localPreviewSource([], tam).search("oil");
  await localPreviewSource([]).search("oil");
  assert.deepEqual(
    asked.mock.calls.map((call) => call.arguments),
    [
      ["oil", "tam"],
      ["oil", undefined],
    ],
  );
  assert.equal(localPreviewSource([], tam, [], false).search, undefined);
});

test("a map opened by its area counts as opened", async (t) => {
  const storage = device({ [TAM]: serializeRead(["read"]) });
  const maps = { ...pages("bridge")[0], type: "map", pins: [] };
  const view = await playerView(t, {
    source: joined(storage, [...pages("read"), maps]),
    narrow: true,
  });
  await view.go("map");
  assert.equal(view.nav().unread, 1);
  await view.load("bridge");
  assert.equal(view.nav().unread, 0);
});

test("the GM's preview shows no marks and writes nothing", async (t) => {
  const storage = device();
  useStorage(t, storage);
  const view = await playerView(t, {
    source: localPreviewSource(pages("a", "b"), { id: "tam", name: "Tam" }),
  });
  assert.deepEqual(view.home().unread, []);
  await view.go("lore");
  assert.equal(view.filter("New"), undefined);
  await view.pick("a");
  await view.load("a");
  assert.equal(view.nav().unread, 0);
  assert.deepEqual(view.marked(), []);
  assert.deepEqual(storage.items, {});
});

// ---- The phone page ------------------------------------------------------

test("the phone page marks a page once its body is drawn, not a late one", async () => {
  const page = readFileSync(
    new URL("../src-tauri/web/player.html", import.meta.url),
    "utf8",
  );
  const from = page.indexOf("var readGeneration = 0;");
  const to = page.indexOf("function escapeHtml(s)", from);
  assert.ok(from >= 0 && to > from);
  const loads = [];
  const opened = [];
  const openElement = runInNewContext(
    `var draft = null, noteDrafts = new Map();
    ${page.slice(from, to)}
    openElement`,
    {
      state: { token: "t", marks: { open: (ids) => opened.push(...ids) } },
      json: () => {
        const load = Promise.withResolvers();
        loads.push(load);
        return load.promise;
      },
      $: () => ({}),
      window: { scrollTo() {} },
      byId: () => null,
      closeGames() {},
      closeStash() {},
      closeTheories() {},
      offerPin() {},
      theoriesOpen: false,
      renderElement() {},
      clearReader() {},
      setNotice() {},
    },
  );
  openElement("a");
  openElement("b");
  loads[0].resolve({ id: "a", type: "lore" });
  await setImmediate();
  assert.deepEqual(opened, []);
  loads[1].resolve({ id: "b", type: "lore" });
  await setImmediate();
  assert.deepEqual(opened, ["b"]);
  openElement("c");
  loads[2].reject(Error("gone"));
  await setImmediate();
  assert.deepEqual(opened, ["b"]);
});
