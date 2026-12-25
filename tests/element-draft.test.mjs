import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The panels show secrets, which ask the table store about the host.
globalThis.HTMLElement = class {};

const [
  { SessionPanel },
  { EncounterPanel },
  { StatBlock5e },
  { store, storage },
  { flushCampaignSaves },
] = await loadModule([
  "/src/features/sessions/SessionPanel.tsx",
  "/src/features/encounters/EncounterPanel.tsx",
  "/src/features/templates/StatBlock5e.tsx",
  "/tests/store-fixture.mjs",
  "/src/stores/campaign-store.ts",
]);

// Exercise panel callbacks and the real campaign write queue. Only disk I/O
// and the 400 ms debounce clock are simulated.
async function panel(t, Panel, fields, beforeSave) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = {
    id: fields.type,
    name: "At the gate",
    tags: [],
    body: "Notes",
    links: [],
    version: "v0",
    ...fields,
  };
  store.setState({
    selected: page,
    selectedId: page.id,
    elements: [page],
    error: null,
  });
  const writes = [];
  storage.saveElement = async (input) => {
    writes.push(input);
    await beforeSave?.(writes.length);
    return { ...page, ...input.extra, version: "v" + writes.length };
  };
  let view;
  const render = await mount(t, () => {
    view = Panel({ element: store.getState().selected });
  });
  return {
    writes,
    row: (predicate) => find(view, predicate).props,
    tick: (ms) => act(async () => t.mock.timers.tick(ms)),
    unmount: () => render(null),
  };
}

test("closing a session during a write drains the newer beat with the saved version", async (t) => {
  const first = Promise.withResolvers();
  const { row, writes, tick, unmount } = await panel(
    t,
    SessionPanel,
    { type: "session", beats: [{ id: "intro", title: "Start" }] },
    (count) => (count === 1 ? first.promise : undefined),
  );
  const beat = () => row((p) => p.beat?.id === "intro");
  await act(() => beat().onChange({ title: "Opening" }));
  await tick(399);
  assert.equal(writes.length, 0);
  await tick(1);
  assert.equal(writes.length, 1);
  await act(() => beat().onChange({ title: "Opening scene" }));
  await unmount();
  let closed = false;
  const closing = flushCampaignSaves().then((saved) => (closed = saved));
  await tick(500);
  assert.equal(closed, false);
  assert.equal(writes.length, 1);
  first.resolve();
  await closing;
  assert.equal(closed, true);
  assert.deepEqual(
    writes.map((w) => [w.baseVersion, w.extra.beats[0].title]),
    [
      ["v0", "Opening"],
      ["v1", "Opening scene"],
    ],
  );
});

test("a failed stat block patch blocks close and retries from the optimistic copy", async (t) => {
  const { row, writes, tick } = await panel(
    t,
    StatBlock5e,
    { type: "creature" },
    (count) => {
      if (count === 1) throw new Error("disk full");
    },
  );
  await act(() => row((p) => p.label === "Speed").onChange("30 ft."));
  assert.equal(await flushCampaignSaves(), false);
  assert.equal(store.getState().saveStates.creature, "failed");
  assert.equal(store.getState().selected.statblock.speed, "30 ft.");
  await tick(500);
  assert.equal(writes.length, 1);
  // Same retry as the element header.
  await act(() => store.getState().saveElement("creature", {}));
  assert.equal(await flushCampaignSaves(), true);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
});

test("an immediate beat edit includes pending typing once, even before a rerender", async (t) => {
  const { row, writes, tick } = await panel(t, SessionPanel, {
    type: "session",
    beats: [{ id: "a" }, { id: "b" }],
  });
  const beat = row((p) => p.beat?.id === "b");
  await act(async () => {
    beat.onChange({ title: "Finish" });
    beat.onMove(-1);
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].extra.beats[0].title, "Finish");
  await tick(500);
  assert.equal(writes.length, 1);
});

test("adding and removing a stat block trait saves immediately with outstanding text", async (t) => {
  function Traits(props) {
    const list = find(StatBlock5e(props), (p) => p.title === "Traits");
    return list.type(list.props);
  }
  const { row, writes, tick } = await panel(t, Traits, { type: "creature" });
  const add = () => row((p) => p.onClick && !p["aria-label"]).onClick();
  await act(async () => add());
  assert.equal(writes.length, 1);
  await act(async () => {
    row((p) => p.placeholder?.startsWith("Pack Tactics")).onChange({
      target: { value: "Keen Smell" },
    });
    add();
  });
  await act(async () =>
    row((p) => p["aria-label"] === "Remove entry").onClick(),
  );
  assert.equal(writes.length, 3);
  assert.deepEqual(
    writes.map((w) => w.extra.statblock.traits.map((e) => e.name)),
    [[""], ["Keen Smell", ""], ["Keen Smell"]],
  );
  await tick(500);
  assert.equal(writes.length, 3);
});

test("encounter drag cancels typing debounce and saves the final order on drop", async (t) => {
  const { row, writes, tick } = await panel(t, EncounterPanel, {
    type: "encounter",
    combatants: [{ id: "a" }, { id: "b" }],
  });
  const combatant = (id) => row((p) => p.combatant?.id === id);
  const event = { preventDefault() {}, dataTransfer: { setData() {} } };
  await act(() => {
    combatant("a").onChange({ notes: "Lookout" });
    combatant("a").onDragStart(event);
  });
  await act(() => combatant("b").onDragOver(event));
  await tick(500);
  assert.equal(writes.length, 0);
  await act(async () => combatant("a").onDragEnd());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].extra.combatants[1].notes, "Lookout");
});

test("rapid encounter turns keep one queued save and navigation waits for the final draft", async (t) => {
  const first = Promise.withResolvers();
  const last = Promise.withResolvers();
  const { row, writes, unmount } = await panel(
    t,
    EncounterPanel,
    {
      type: "encounter",
      status: "running",
      round: 1,
      turn: 0,
      combatants: [{ id: "a" }, { id: "b" }, { id: "c" }],
    },
    (count) => (count === 1 ? first.promise : last.promise),
  );
  const next = row((p) => p.title === "Next combatant still standing").onClick;
  const back = row((p) => p.title === "Back one turn").onClick;
  await act(async () => next());
  assert.equal(writes.length, 1);
  await act(() => {
    for (let i = 0; i < 23; i++) next();
    for (let i = 0; i < 4; i++) back();
    row((p) => p.combatant?.id === "a").onChange({ notes: "Lookout" });
  });
  assert.equal(store.getState().selected.round, 7);
  assert.equal(store.getState().selected.turn, 2);
  await unmount();
  const leaving = store.getState().select(null);
  assert.equal(writes.length, 1);
  await act(async () => first.resolve());
  assert.equal(writes.length, 2);
  assert.equal(store.getState().selectedId, "encounter");
  last.resolve();
  await leaving;
  assert.equal(store.getState().selectedId, null);
  assert.deepEqual(
    writes.map((w) => [w.baseVersion, w.extra.round, w.extra.turn]),
    [
      ["v0", 1, 1],
      ["v1", 7, 2],
    ],
  );
  assert.equal(writes[1].extra.combatants[0].notes, "Lookout");
});

test("encounter autosaves stay separate from a forced conflict resolution", async (t) => {
  const { writes } = await panel(t, EncounterPanel, { type: "encounter" });
  t.mock.method(storage, "listElements", async () => []);
  t.mock.method(storage, "readElement", async (id) => ({
    id,
    version: "theirs",
  }));
  const { saveElement, resolveConflict } = store.getState();
  await act(async () => {
    const before = saveElement("encounter", { body: "Revised notes" });
    store.setState({ conflicts: { encounter: true } });
    const keep = resolveConflict("encounter", "mine");
    const after = saveElement("encounter", { name: "Evening watch" });
    await Promise.all([before, keep, after]);
  });
  assert.deepEqual(
    writes.map((w) => w.baseVersion),
    ["v0", "theirs", "v2"],
  );
});
