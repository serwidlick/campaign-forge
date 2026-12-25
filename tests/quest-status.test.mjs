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
  { QuestPanel },
  { useQuestStatus },
  { readQuest, questStatusLabel },
  { closeWarning, useWarningDue, warnOfOldHosts },
  { useTableStore },
  { flushOpenEditors, registerEditorFlush },
  { storage, store },
] = await loadModule([
  "/src/features/prep/PrepPanel.tsx",
  "/src/features/quests/QuestPanel.tsx",
  "/src/features/quests/use-quest-status.ts",
  "/src/features/quests/quest-model.ts",
  "/src/features/quests/status-warning.ts",
  "/src/stores/table-store.ts",
  "/src/stores/campaign-store.ts",
  "/tests/store-fixture.mjs",
]);

const get = store.getState;
const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * One shared quest in a folder with the host's version check. Hooks run
 * around a save: `before` may change the file, `after` may lose the reply.
 */
function host(t, fields = {}, { open = true, main = false } = {}) {
  let file;
  let clock = 0;
  const world = { saves: [], before: null, after: null, gone: false };
  world.put = (next) => {
    file = { ...file, ...clone(next), version: `v${++clock}` };
    file.updatedAt = String(clock);
    return clone(file);
  };
  world.file = () => file;
  world.put({
    ...{ id: "q", type: "quest", name: "The ledger", tags: ["harbour"] },
    ...{ links: [], createdAt: "0", path: "q.md", body: "Hook" },
    ...{ shared: true, audience: null, someday: { x: [1, null] } },
    ...fields,
  });
  const present = () => {
    if (world.gone) throw "element not found: q";
  };
  world.save = (input) => {
    present();
    if (input.baseVersion !== file.version)
      throw "conflict: element q changed on disk since it was loaded";
    const { id, type, links, createdAt, path } = file;
    const { name, tags, body, extra } = input;
    file = { id, type, links, createdAt, path };
    return world.put({ ...extra, name, tags, body });
  };
  storage.readElement = async () => {
    present();
    return clone(file);
  };
  storage.listElements = async () => {
    if (world.gone) return [];
    const summary = clone(file);
    delete summary.body;
    delete summary.version;
    return [summary];
  };
  storage.listTrash = async () => [];
  storage.saveElement = async (input) => {
    await world.before?.(input);
    const saved = world.save(clone(input));
    world.saves.push(clone(input));
    await world.after?.(saved);
    return saved;
  };
  get().closeCampaign();
  store.setState({
    campaign: { id: "game", path: "/game" },
    elements: [clone(file)],
    ...(main ? { selectedId: "q", selected: clone(file) } : {}),
    ...(open && !main ? { paneIds: ["q"], loaded: { q: clone(file) } } : {}),
    error: null,
  });
  t.after(() => get().closeCampaign());
  world.listed = () => get().elements[0];
  world.shown = () => (main ? get().selected : get().loaded.q);
  /** The GM's page as loaded now, for a press made later. */
  world.press = (status) => {
    const seen = world.listed();
    return () => get().setQuestStatus(seen, status);
  };
  return world;
}

/** Typing that an open editor still holds. */
function typing(t, patch) {
  let pending = patch;
  t.after(
    registerEditorFlush(() => {
      if (!pending) return;
      const edit = pending;
      pending = null;
      void get().saveElement("q", edit);
    }),
  );
  return (next) => (pending = next);
}

const lost = "the table did not answer in time";
const once = (world, hook, run) => {
  world[hook] = (arg) => {
    world[hook] = null;
    return run(arg);
  };
};

test("a status is read defensively, and unknown ones count as open", () => {
  for (const [raw, status, other, open] of [
    [undefined, null, null, true],
    [null, null, null, true],
    ["  ", null, null, true],
    ["active", "active", null, true],
    ["complete", "complete", null, false],
    ["dropped", "dropped", null, false],
    ["played", null, "played", true],
    ["Complete", null, "Complete", true],
    [3, null, "3", true],
    [["dropped"], null, '["dropped"]', true],
  ])
    assert.deepEqual(readQuest({ status: raw }), { status, other, open });
  assert.equal(questStatusLabel({}), "Not set");
  assert.equal(questStatusLabel({ status: "on hold" }), "“on hold”");
});

test("setting and clearing changes that field alone, open or not", async (t) => {
  for (const where of [{ open: false }, { open: true }, { main: true }]) {
    const world = host(t, {}, where);
    const before = clone(world.file());
    const rest = ({ status: _s, version: _v, updatedAt: _u, ...page }) => page;
    for (const status of ["active", "complete", "dropped"]) {
      await world.press(status)();
      assert.equal(world.file().status, status);
      assert.equal(world.listed().status, status);
      assert.equal(world.listed().body, undefined);
      assert.equal(
        world.shown()?.status,
        where.open === false ? undefined : status,
      );
    }
    await world.press(null)();
    assert.ok(!("status" in world.file()));
    assert.ok(!("status" in world.listed()));
    assert.deepEqual(rest(world.file()), rest(before));
    assert.ok(world.saves.every((s) => s.baseVersion));
    for (const { extra } of world.saves)
      for (const key of ["relations", "secret", "theory", "playerUpdatedAt"])
        assert.ok(!(key in extra));
    // An open editor stays mounted, with its cursor.
    assert.equal(get().revisions.q, undefined);
    if (world.shown())
      assert.equal(world.shown().version, world.file().version);
  }
});

test("an unknown status stays through other edits until the GM picks one", async (t) => {
  for (const status of ["played", "on hold", { by: "hand" }]) {
    const world = host(t, { status });
    await get().saveElement("q", { body: "typed" });
    assert.deepEqual(world.file().status, status);
    await world.press("active")();
    assert.equal(world.file().status, "active");
    assert.equal(world.file().body, "typed");
  }
});

test("typing before and during the save survives, without a conflict", async (t) => {
  for (const main of [false, true]) {
    const world = host(t, {}, { main });
    const type = typing(t, { body: "typed before" });
    once(world, "after", () => {
      // The first save is the typing itself.
      once(world, "after", () => type({ body: "typed during" }));
    });
    await world.press("complete")();
    assert.equal(world.saves[0].body, "typed before");
    assert.ok(!("status" in world.saves[0].extra));
    await flushOpenEditors();
    assert.equal(world.file().body, "typed during");
    assert.equal(world.file().status, "complete");
    assert.equal(world.shown().status, "complete");
    assert.deepEqual(get().conflicts, {});
  }
});

test("another change to the quest is kept under the new status", async (t) => {
  let world = host(t);
  once(world, "before", () => world.put({ body: "theirs", name: "Renamed" }));
  await world.press("dropped")();
  assert.equal(world.file().status, "dropped");
  assert.equal(world.file().body, "theirs");
  // The open page catches up instead of raising a conflict.
  assert.equal(world.shown().body, "theirs");
  assert.equal(world.shown().version, world.file().version);
  assert.deepEqual(get().conflicts, {});

  // A page that never stops changing is given up on, not overwritten.
  world = host(t);
  world.before = () => world.put({ body: "again" });
  await assert.rejects(world.press("active")(), /keeps being changed/);
  assert.ok(!("status" in world.file()));
});

test("two GMs: the second is told, and may choose again", async (t) => {
  // Changed before the press, and between the read and the write.
  for (const race of [false, true]) {
    const world = host(t, { status: "active" });
    const press = world.press("dropped");
    const theirs = () => world.put({ status: "complete" });
    if (race) once(world, "before", theirs);
    else theirs();
    await assert.rejects(press(), /changed to Complete somewhere else/);
    assert.equal(world.file().status, "complete");
    assert.equal(world.listed().status, "complete");
    assert.equal(world.shown().status, "complete");
    await world.press("dropped")();
    assert.equal(world.file().status, "dropped");
  }
  // Both picked the same: nothing to write, nothing to report.
  const world = host(t);
  const press = world.press("complete");
  world.put({ status: "complete" });
  await press();
  assert.equal(world.saves.length, 0);
  assert.equal(world.listed().status, "complete");
});

test("quick presses are saved in order, though the page shows the first late", async (t) => {
  const world = host(t);
  const presses = ["active", "complete", "dropped"].map(world.press);
  await Promise.all(presses.map((press) => press()));
  assert.equal(world.file().status, "dropped");
  assert.equal(world.saves.length, 3);
});

test("a lost reply is recognised, and typing goes on from it", async (t) => {
  let world = host(t);
  const type = typing(t, null);
  once(world, "after", () => {
    type({ body: "typed" });
    throw lost;
  });
  await world.press("complete")();
  assert.equal(world.saves.length, 1);
  await flushOpenEditors();
  assert.deepEqual(get().conflicts, {});
  assert.equal(world.file().body, "typed");
  assert.equal(world.file().status, "complete");

  // The host stays out of reach until the GM presses again.
  world = host(t);
  const { readElement } = storage;
  const press = world.press("complete");
  const other = world.press("dropped");
  once(world, "after", () => {
    storage.readElement = async () => {
      throw "could not reach the table";
    };
    throw lost;
  });
  await assert.rejects(press(), /did not answer in time/);
  storage.readElement = readElement;
  await press();
  assert.equal(world.saves.length, 1);
  // Choosing another is not mistaken for someone else's change.
  await other();
  assert.equal(world.file().status, "dropped");

  // The write lands only after the next attempt has read the page.
  world = host(t);
  let late;
  world.before = (input) => {
    if (late) {
      world.before = null;
      world.save(late);
    } else {
      late = clone(input);
      throw lost;
    }
  };
  const again = world.press("active");
  await assert.rejects(again(), /did not answer in time/);
  assert.ok(!("status" in world.file()));
  await again();
  assert.equal(world.file().status, "active");
  assert.equal(world.saves.length, 0);
});

test("a stale open page keeps the status through its own conflict", async (t) => {
  const world = host(t);
  // Changed elsewhere, and not noticed here yet; then the GM types on.
  world.put({ body: "theirs" });
  store.getState().setEditing("q", true);
  t.after(() => store.getState().setEditing("q", false));
  await world.press("complete")();
  assert.equal(world.shown().body, "Hook");
  await get().saveElement("q", { body: "mine" });
  assert.equal(get().conflicts.q, true);
  assert.equal(world.file().body, "theirs");
  // While it is unresolved a status is refused, and nothing is written.
  await assert.rejects(world.press("active")(), /not saved/);
  storage.saveElement = async (input) =>
    world.save({ ...input, baseVersion: world.file().version });
  await get().resolveConflict("q", "mine");
  assert.equal(world.file().body, "mine");
  assert.equal(world.file().status, "complete");
});

test("a failed page save, a deleted quest or another kind gets no status", async (t) => {
  let world = host(t);
  world.before = () => {
    throw "disk full";
  };
  typing(t, { body: "typed" });
  await assert.rejects(world.press("active")(), /not saved/);
  assert.equal(world.shown().body, "typed");

  world = host(t);
  let press = world.press("active");
  world.gone = true;
  await assert.rejects(press(), /was deleted/);
  assert.deepEqual(get().elements, []);

  world = host(t);
  press = world.press("active");
  world.put({ type: "lore" });
  await assert.rejects(press(), /no longer a quest/);
  assert.equal(world.saves.length, 0);

  world = host(t);
  press = world.press("active");
  const { readElement } = storage;
  storage.readElement = async () => {
    const page = await readElement();
    get().closeCampaign();
    return page;
  };
  await assert.rejects(press(), /campaign was closed/);
  assert.equal(world.saves.length, 0);
});

const quest = (id, fields) => ({
  ...{ id, type: "quest", name: id, tags: [], links: [] },
  ...fields,
});

/** Static rendering reads the stores' initial state. */
function render(t, element, elements, table = {}) {
  const initial = useTableStore.getInitialState();
  const alone = { session: null, connection: "connected" };
  t.after(() => Object.assign(initial, alone));
  Object.assign(initial, alone, table);
  Object.assign(store.getInitialState(), {
    campaign: { id: "game", path: "/game", name: "Game" },
    elements,
  });
  return renderToStaticMarkup(element);
}
const NONE = { last: null, next: null };
const remote = (info, connection = "connected") => ({
  session: { gm: true, info },
  connection,
});

test("both pages hide the control on an older host and disable it offline", (t) => {
  const page = quest("Ledger", { status: "played", body: "" });
  const views = [
    createElement(PrepPanel, { choice: NONE }),
    createElement(QuestPanel, { element: page }),
  ];
  const buttons = (html) => html.match(/<button[^>]*aria-pressed[^>]*>/g) ?? [];
  for (const view of views) {
    const local = render(t, view, [page]);
    assert.equal(buttons(local).length, 4);
    // The unknown one is shown as written, and no choice is pressed.
    assert.match(local, /aria-label="Status of Ledger"[^]*>played</);
    assert.ok(buttons(local).every((b) => /aria-pressed="false"/.test(b)));
    assert.ok(buttons(local).every((b) => !/ disabled=/.test(b)));

    for (const info of [{}, { questStatusV1: false }, undefined])
      assert.equal(buttons(render(t, view, [page], remote(info))).length, 0);

    const ok = { questStatusV1: true };
    assert.equal(buttons(render(t, view, [page], remote(ok))).length, 4);
    const away = render(t, view, [page], remote(ok, "reconnecting"));
    assert.ok(buttons(away).every((b) => / disabled=""/.test(b)));
    assert.match(away, /computer that holds the campaign/);
  }
  // The list itself stays, on an older host as well.
  assert.match(render(t, views[0], [page], remote({})), /Ledger/);
});

test("the prep page lists open quests and marks the current status", (t) => {
  const many = Array.from({ length: 14 }, (_, i) => quest(`side-${i + 10}`));
  const html = render(t, createElement(PrepPanel, { choice: NONE }), [
    quest("Ledger", { status: "active" }),
    quest("Over", { status: "complete" }),
    quest("Lost", { status: "dropped" }),
    ...many,
  ]);
  assert.match(html, /aria-pressed="true"[^>]*>Active</);
  assert.doesNotMatch(html, /Status of (Over|Lost)/);
  assert.equal(html.match(/aria-label="Status of/g).length, 12);
  assert.match(html, /Show all 15 quests/);
});

test("the first status warns about older hosts until the GM closes it", async (t) => {
  const kept = new Map();
  globalThis.localStorage = {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => kept.set(k, v),
  };
  t.after(() => delete globalThis.localStorage);
  const world = host(t);
  let status;
  let due;
  await mount(t, () => {
    status = useQuestStatus();
    due = useWarningDue("game");
  });
  const choose = (value) => act(() => status.choose(world.listed(), value));
  assert.equal(due, false);
  await choose("complete");
  assert.deepEqual(status.notice, {
    failed: false,
    text: "“The ledger” is now complete, so it is off this list.",
  });
  assert.equal(due, true);
  await choose("active");
  assert.equal(due, true);
  await act(async () => closeWarning("game"));
  assert.equal(due, false);
  await choose(null);
  assert.equal(status.notice.text, "“The ledger” has no status now.");
  assert.equal(due, false);
  // Remembered on this device, for this campaign alone.
  assert.deepEqual([...kept], [["cf.questStatusWarning.game", "seen"]]);
  await act(async () => warnOfOldHosts("game"));
  assert.equal(due, false);
  await act(async () => warnOfOldHosts("other"));
  assert.equal(kept.get("cf.questStatusWarning.other"), "due");

  world.before = () => {
    throw "disk full";
  };
  await choose("dropped");
  assert.equal(status.notice.failed, true);
  assert.match(status.notice.text, /“The ledger” was not saved\. disk full/);
  assert.equal(status.busy.size, 0);
});

test("nothing is sent to a host that is older or out of reach", async (t) => {
  const world = host(t);
  let status;
  await mount(t, () => {
    status = useQuestStatus();
  });
  t.after(() => useTableStore.setState({ session: null }));
  for (const table of [
    remote({}),
    remote({ questStatusV1: true }, "reconnecting"),
  ]) {
    await act(async () => useTableStore.setState(table));
    await act(() => status.choose(world.listed(), "complete"));
    assert.equal(world.saves.length, 0);
  }
  await act(async () =>
    useTableStore.setState(remote({ questStatusV1: true })),
  );
  await act(() => status.choose(world.listed(), "complete"));
  assert.equal(world.file().status, "complete");
});
