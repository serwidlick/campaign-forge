import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";
import { mount } from "./react-probe.mjs";

// The table store registers its custom elements as it loads.
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };

const [
  { PrepPanel },
  { useCarry },
  { useTableStore },
  { registerEditorFlush },
  { isCarried },
  { readSession, newSession },
  { storage, store },
] = await loadModule([
  "/src/features/prep/PrepPanel.tsx",
  "/src/features/prep/use-carry.ts",
  "/src/stores/table-store.ts",
  "/src/stores/campaign-store.ts",
  "/src/features/sessions/carry-beat.ts",
  "/src/features/sessions/session-model.ts",
  "/tests/store-fixture.mjs",
]);

const get = store.getState;
const clone = (v) => JSON.parse(JSON.stringify(v));
const bribe = {
  id: "aa",
  title: "Ivel offers a bribe",
  notes: "In the *dark*",
  role: "beat",
  done: false,
  encounterId: "dock",
  mood: { tense: true },
  colour: null,
};
const META = ["id", "type", "tags", "links", "createdAt", "path"];

/**
 * A campaign folder with the host's version check, shared by every GM. Hooks
 * run around a save: `before` may change the files, `after` may lose the reply.
 */
function host(t, { last = [bribe], next = [], open = [] } = {}) {
  const files = new Map();
  let clock = 0;
  const put = (id, fields) => {
    const page = { ...files.get(id), ...clone(fields) };
    page.version = `v${++clock}`;
    page.updatedAt = String(clock);
    files.set(id, page);
    return clone(page);
  };
  const add = (id, fields) =>
    put(id, { id, name: id, tags: [], links: [], body: id, ...fields });
  const session = { type: "session" };
  add("s12", { ...session, number: 12, status: "played", beats: last });
  add("s13", { ...session, number: 13, status: "planned", beats: next });
  const world = { files, put, saves: [], before: null, after: null };

  const missing = (id) => {
    if (!files.has(id)) throw `element not found: ${id}`;
  };
  world.save = (input) => {
    missing(input.id);
    const old = files.get(input.id);
    if (input.baseVersion && input.baseVersion !== old.version)
      throw `conflict: element ${input.id} changed on disk since it was loaded`;
    const kept = Object.fromEntries(META.map((k) => [k, old[k]]));
    const { name, body, extra } = input;
    files.set(input.id, {});
    return put(input.id, { ...kept, ...extra, name, body });
  };
  storage.readElement = async (id) => {
    missing(id);
    return clone(files.get(id));
  };
  storage.listElements = async () =>
    [...files.values()].map((page) => {
      const summary = clone(page);
      delete summary.body;
      delete summary.version;
      return summary;
    });
  storage.listTrash = async () => [];
  storage.saveElement = async (input) => {
    await world.before?.(input);
    const saved = world.save(clone(input));
    world.saves.push(clone(input));
    await world.after?.(saved);
    return saved;
  };
  get().closeCampaign();
  const loaded = Object.fromEntries(
    open.map((id) => [id, clone(files.get(id))]),
  );
  store.setState({
    campaign: { id: "game", path: "/game" },
    elements: [...files.values()].map(clone),
    paneIds: open,
    loaded,
    error: null,
  });
  t.after(() => get().closeCampaign());

  world.beats = (id = "s13") => files.get(id).beats;
  /** The GM's page as loaded now, for a press made later. */
  world.press = (n = 0) => {
    const from = get().elements.find((e) => e.id === "s12");
    const beat = readSession(from).beats[n];
    return () => get().carryBeat(from, beat, "s13");
  };
  return world;
}

/** Typing that an open editor still holds. */
function typing(t, id, patch) {
  let pending = patch;
  t.after(
    registerEditorFlush(() => {
      if (!pending) return;
      const edit = pending;
      pending = null;
      void get().saveElement(id, edit);
    }),
  );
  return (next) => (pending = next);
}

test("a copy keeps every field, gets its own id and leaves the original alone", async (t) => {
  const kept = { id: "zz", title: "Kept", someday: [1, null] };
  const world = host(t, { next: [kept, "a stray line"] });
  world.put("s13", { shared: true, audience: null, later: null });
  const original = clone(world.files.get("s12"));
  assert.equal(await world.press()(), "added");
  const [first, stray, copy] = world.beats();
  assert.deepEqual([first, stray], [kept, "a stray line"]);
  assert.match(copy.id, /^[\da-f]{8}$/);
  assert.deepEqual(copy, { ...bribe, id: copy.id });
  assert.deepEqual(world.files.get("s12"), original);
  // Everything else on the page is written back as it was read.
  const [{ extra, body, baseVersion }] = world.saves;
  assert.equal(body, "s13");
  assert.ok(baseVersion);
  assert.equal(extra.audience, null);
  assert.ok("later" in extra);
  for (const key of ["relations", "secret", "theory", "carriedFrom"])
    assert.ok(!(key in extra) && !(key in copy));
  // The page's own list knows at once.
  const listed = get().elements.find((e) => e.id === "s13");
  assert.equal(readSession(listed).beats.at(-1).id, copy.id);
  assert.equal(listed.body, undefined);
});

test("unknown beat fields also survive an edit in the session panel", () => {
  const [beat] = readSession({ beats: [bribe] }).beats;
  assert.deepEqual(clone(beat), bribe);
});

test("a second main encounter or cliffhanger becomes an ordinary beat", async (t) => {
  for (const role of ["encounter", "cliffhanger"]) {
    let world = host(t, { last: [{ ...bribe, role }] });
    await world.press()();
    assert.equal(world.beats()[0].role, role);
    world = host(t, {
      last: [{ ...bribe, role }],
      next: [{ id: "x", title: "Other", role }],
    });
    await world.press()();
    assert.deepEqual(
      world.beats().map((b) => b.role),
      [role, "beat"],
    );
  }
});

test("pressing twice, and pressing again later, adds one copy", async (t) => {
  const world = host(t);
  const press = world.press();
  assert.deepEqual(await Promise.all([press(), press()]), ["added", "already"]);
  assert.equal(await press(), "already");
  assert.equal(world.beats().length, 1);
  assert.equal(world.saves.length, 1);
});

test("different beats pressed together all arrive", async (t) => {
  const last = ["a", "b", "c"].map((id) => ({ id, title: id }));
  const world = host(t, { last, open: ["s13"] });
  await Promise.all([0, 1, 2].map((n) => world.press(n)()));
  const titles = (beats) => beats.map((b) => b.title);
  assert.deepEqual(titles(world.beats()), ["a", "b", "c"]);
  assert.deepEqual(titles(get().loaded.s13.beats), ["a", "b", "c"]);
});

test("unsaved typing in either open session is saved, and carried", async (t) => {
  const world = host(t, {
    next: [{ id: "n", title: "Old" }],
    open: ["s12", "s13"],
  });
  const press = world.press();
  typing(t, "s12", { beats: [{ ...bribe, title: "Ivel offers a knife" }] });
  typing(t, "s13", { beats: [{ id: "n", title: "New" }], body: "typed" });
  assert.equal(await press(), "added");
  const titles = ["New", "Ivel offers a knife"];
  assert.deepEqual(
    world.beats().map((b) => b.title),
    titles,
  );
  assert.equal(world.files.get("s13").body, "typed");
  const page = get().loaded.s13;
  assert.deepEqual(
    page.beats.map((b) => b.title),
    titles,
  );
  assert.equal(page.version, world.files.get("s13").version);
  // The panel's own draft is replaced, or its next edit would drop the copy.
  assert.equal(get().revisions.s13, 1);
  assert.deepEqual(get().conflicts, {});
});

test("typing while the copy is being saved keeps both", async (t) => {
  for (const patch of [
    { beats: [{ id: "n", title: "Typed" }] },
    { body: "typed" },
  ]) {
    const world = host(t, {
      next: [{ id: "n", title: "Old" }],
      open: ["s13"],
    });
    const type = typing(t, "s13", null);
    world.after = () => {
      world.after = null;
      type(patch);
    };
    assert.equal(await world.press()(), "added");
    await get().saveElement("s13", {});
    const { beats, body } = world.files.get("s13");
    assert.deepEqual(
      beats.map((b) => b.title),
      [patch.beats ? "Typed" : "Old", bribe.title],
    );
    assert.equal(body, patch.body ?? "s13");
    assert.deepEqual(get().loaded.s13.beats, beats);
    assert.deepEqual(get().conflicts, {});
  }
});

test("two GMs carrying the same beat at once leave one copy", async (t) => {
  const world = host(t, { open: ["s13"] });
  world.before = () => {
    world.before = null;
    const theirs = { ...bribe, id: "theirs" };
    world.put("s13", { beats: [theirs], body: "their recap" });
  };
  assert.equal(await world.press()(), "already");
  assert.deepEqual(
    world.beats().map((b) => b.id),
    ["theirs"],
  );
  assert.equal(world.saves.length, 0);
  // The open page now shows their version instead of a conflict.
  assert.equal(get().loaded.s13.body, "their recap");
  assert.deepEqual(get().conflicts, {});
});

test("another change to the next session is kept, and the copy goes on top", async (t) => {
  const world = host(t, { open: ["s13"] });
  world.before = () => {
    world.before = null;
    world.put("s13", { beats: [{ id: "x", title: "Theirs" }], body: "new" });
  };
  assert.equal(await world.press()(), "added");
  assert.deepEqual(
    world.beats().map((b) => b.title),
    ["Theirs", bribe.title],
  );
  assert.equal(world.files.get("s13").body, "new");
  assert.equal(get().loaded.s13.body, "new");
  // A page that never stops changing is given up on, not overwritten.
  const busy = host(t);
  busy.before = () => busy.put("s13", { body: "again" });
  await assert.rejects(busy.press()(), /keeps being changed/);
  assert.deepEqual(busy.beats(), []);
});

test("a page with a conflict or a failed save is left for the GM", async (t) => {
  for (const id of ["s12", "s13"]) {
    let world = host(t, { open: [id] });
    store.setState({ conflicts: { [id]: true } });
    await assert.rejects(world.press()(), /changes that are not saved/);
    assert.equal(world.saves.length, 0);

    world = host(t, { open: [id] });
    world.before = () => {
      throw "disk full";
    };
    typing(t, id, { body: "typed" });
    await assert.rejects(world.press()(), /changes that are not saved/);
    assert.equal(get().loaded[id].body, "typed");
    assert.deepEqual(world.beats(), []);
  }
});

test("a lost reply never leads to a second copy", async (t) => {
  // The copy arrived; reading the page again shows it.
  let world = host(t);
  world.after = () => {
    world.after = null;
    throw "the table did not answer in time";
  };
  assert.equal(await world.press()(), "added");
  assert.equal(world.beats().length, 1);

  // It arrived, but the host stays out of reach until the GM retries. The
  // copy has been renamed by then.
  world = host(t);
  const { readElement } = storage;
  const press = world.press();
  world.after = () => {
    storage.readElement = async () => {
      throw "could not reach the table";
    };
    throw "the table did not answer in time";
  };
  await assert.rejects(press(), /did not answer in time/);
  storage.readElement = readElement;
  world.after = null;
  world.put("s13", { beats: [{ ...world.beats()[0], title: "Renamed" }] });
  assert.equal(await press(), "already");
  assert.equal(world.beats().length, 1);

  // It arrives only after the retry has read the page.
  world = host(t);
  let late;
  world.before = (input) => {
    if (late) {
      world.before = null;
      world.save(late);
    } else {
      late = clone(input);
      throw "the table did not answer in time";
    }
  };
  const again = world.press();
  await assert.rejects(again(), /did not answer in time/);
  assert.deepEqual(world.beats(), []);
  assert.equal(await again(), "already");
  assert.equal(world.beats().length, 1);
});

test("a beat changed after the page was loaded is judged as it is now", async (t) => {
  const carry = async (beats, options) => {
    const world = host(t, options);
    const press = world.press();
    world.put("s12", { beats });
    return { world, result: await press().catch((e) => e.message) };
  };
  const edited = { ...bribe, title: "Ivel threatens", notes: "new" };
  let { world, result } = await carry([{ id: "0", title: "First" }, edited]);
  assert.equal(result, "added");
  assert.equal(world.beats()[0].title, "Ivel threatens");
  assert.equal(world.beats()[0].notes, "new");

  ({ world, result } = await carry([{ ...bribe, done: true }]));
  assert.match(result, /ticked off/);
  assert.deepEqual(world.beats(), []);
  // The page catches up with what it was told.
  const seen = get().elements.find((e) => e.id === "s12");
  assert.equal(readSession(seen).beats[0].done, true);

  ({ world, result } = await carry([]));
  assert.match(result, /no longer in the last session/);
  assert.deepEqual(world.beats(), []);
});

test("beats without ids are told apart, or not carried at all", async (t) => {
  const fight = (notes, done = false) => ({ title: "Fight", notes, done });
  let world = host(t, { last: [fight("a"), fight("b"), fight("b", true)] });
  const press = world.press(1);
  assert.equal(await press(), "added");
  assert.equal(world.beats()[0].notes, "b");
  assert.ok(world.beats()[0].id);
  assert.equal(await world.press(0)(), "added");
  assert.equal(await press(), "already");
  assert.equal(world.beats().length, 2);

  world = host(t, { last: [fight("a"), fight("b")] });
  const unsure = world.press(0);
  world.put("s12", { beats: [fight("c"), fight("d")] });
  await assert.rejects(unsure(), /no longer in the last session/);
  assert.deepEqual(world.beats(), []);
});

test("a next session that is deleted, played or unreadable gets nothing", async (t) => {
  let world = host(t);
  let press = world.press();
  world.files.delete("s13");
  await assert.rejects(press(), /next session was deleted/);
  assert.ok(!get().elements.some((e) => e.id === "s13"));
  assert.equal(get().error, null);

  // Deleted between the read and the write.
  world = host(t);
  world.before = () => world.files.delete("s13");
  await assert.rejects(world.press()(), /next session was deleted/);

  world = host(t);
  press = world.press();
  world.put("s13", { status: "played" });
  await assert.rejects(press(), /already played/);

  world = host(t);
  press = world.press();
  world.put("s13", { beats: "written by hand" });
  await assert.rejects(press(), /can’t be read/);
  assert.equal(world.beats(), "written by hand");

  world = host(t);
  press = world.press();
  world.put("s13", { type: "lore" });
  await assert.rejects(press(), /no longer a session/);
  assert.equal(world.saves.length, 0);
});

test("nothing is written to a campaign opened meanwhile", async (t) => {
  const world = host(t);
  const { readElement } = storage;
  storage.readElement = async (id) => {
    const page = await readElement(id);
    get().closeCampaign();
    return page;
  };
  await assert.rejects(world.press()(), /campaign was closed/);
  assert.equal(world.saves.length, 0);
});

test("the same title and encounter count as carried, notes only when needed", () => {
  const beat = { title: "Fight", encounterId: "dock", notes: "a" };
  assert.ok(isCarried(beat, [beat], [{ ...beat, notes: "z", done: true }]));
  assert.ok(!isCarried(beat, [beat], [{ title: "Fight", notes: "a" }]));
  assert.ok(!isCarried(beat, [beat], [null, "Fight", { title: "Other" }]));
  // A neighbour of the same name must not pass for this one.
  const twin = { ...beat, notes: "b" };
  assert.ok(!isCarried(beat, [beat, twin], [twin]));
  assert.ok(isCarried(beat, [beat, twin], [twin, beat]));
  const blank = { title: "", notes: "Ivel lies" };
  assert.ok(!isCarried(blank, [blank], [{ title: "", notes: "" }]));
});

const NONE = { last: null, next: null };
function render(elements) {
  Object.assign(store.getInitialState(), {
    campaign: { id: "game", path: "/game", name: "Game" },
    elements,
  });
  return renderToStaticMarkup(createElement(PrepPanel, { choice: NONE }));
}
const page = (id, number, status, beats) => ({
  ...{ id, type: "session", name: id, tags: [], links: [] },
  ...{ number, status, beats },
});

test("the page offers each unfinished beat once, and a session to put it in", () => {
  const last = page("s12", 12, "played", [
    bribe,
    { id: "b", title: "Won", done: true },
    { id: "c", title: "Fled" },
  ]);
  const html = render([
    last,
    page("s13", 13, "planned", [{ ...bribe, id: "x" }]),
  ]);
  assert.equal(html.match(/aria-label="Carry over to/g).length, 1);
  assert.match(html, /aria-label="Carry over to #13: Fled"/);
  assert.match(html, /Already in #13/);
  assert.doesNotMatch(html, /New session/);

  const alone = render([last]);
  assert.doesNotMatch(alone, /aria-label="Carry over/);
  assert.match(alone, /add the next session under Planned for next time/);
  assert.match(alone, /New session/);
  assert.deepEqual(newSession([last], "harbour"), [
    "Session 13",
    { arc: "harbour", number: 13, status: "planned", beats: [] },
  ]);
  assert.ok(!("arc" in newSession([last], null)[1]));
});

test("a GM on another computer cannot write while the host is out of reach", (t) => {
  const initial = useTableStore.getInitialState();
  const { session, connection } = initial;
  t.after(() => Object.assign(initial, { session, connection }));
  const elements = [
    page("s12", 12, "played", [bribe]),
    page("s13", 13, "planned", []),
  ];
  const button = () => /<button[^>]*aria-label="Carry over[^>]*>/;
  Object.assign(initial, { session: { gm: true }, connection: "live" });
  assert.doesNotMatch(render(elements).match(button())[0], / disabled=""/);
  Object.assign(initial, { connection: "reconnecting" });
  const html = render(elements);
  assert.match(html.match(button())[0], / disabled=""/);
  assert.match(html, /can’t be reached/);
  assert.match(html, /Ivel offers a bribe/);
});

test("New session continues the last one's arc, once per press", async (t) => {
  let carry;
  const world = host(t);
  world.files.delete("s13");
  const made = [];
  storage.createElement = async (type, name, extra) => {
    made.push(extra);
    return world.put("new", {
      ...{ id: "new", type, name, tags: [], links: [], body: "" },
      ...extra,
    });
  };
  await mount(t, () => {
    carry = useCarry();
  });
  const add = async (elements) => {
    store.setState({ elements });
    await act(() =>
      Promise.all([
        carry.addSession(elements[0]),
        carry.addSession(elements[0]),
      ]),
    );
  };
  const last = { ...page("s12", 12, "played", []), arc: "harbour" };
  await add([last, { ...page("harbour"), type: "arc" }]);
  assert.equal(get().selectedId, "new");
  // An arc that was deleted is not passed on.
  await add([last]);
  assert.deepEqual(
    made.map(({ arc, number, status }) => [arc, number, status]),
    [
      ["harbour", 13, "planned"],
      [undefined, 13, "planned"],
    ],
  );
});

test("the page says what happened, by name", async (t) => {
  let carry;
  const world = host(t);
  await mount(t, () => {
    carry = useCarry();
  });
  const by = (id) => get().elements.find((e) => e.id === id);
  const press = () =>
    act(() =>
      carry.carry(by("s12"), readSession(by("s12")).beats[0], by("s13")),
    );
  await press();
  assert.deepEqual(carry.notice, {
    failed: false,
    text: "“Ivel offers a bribe” is now in #13 as well.",
  });
  assert.equal(carry.busy.size, 0);
  await press();
  assert.match(carry.notice.text, /already in #13/);
  world.put("s13", { beats: [] });
  world.before = () => {
    throw "disk full";
  };
  await press();
  assert.equal(carry.notice.failed, true);
  assert.match(carry.notice.text, /not carried over to #13\. disk full/);
});
