import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [{ storage, store }, { sceneTurn }] = await loadModule([
  "/tests/store-fixture.mjs",
  "/src/features/encounters/scene-turn.ts",
]);
const summary = {
  id: "crossing",
  name: "At the crossing",
  type: "encounter",
  tags: ["ambush"],
  links: [],
  updatedAt: "2026-12-14T19:00:00Z",
  shared: true,
  extraKey: null,
  combatants: [
    { id: "a", name: "Guard", down: true },
    { id: "b", name: "Mira", showOnScreen: true, hp: 16, notes: "GM" },
    { id: "c", name: "Tavi", hidden: true, custom: [null, 9] },
  ],
};
let page, writes;
const current = () => store.getState().elements[0];
const advance = (action) =>
  store.getState().advanceEncounter(current(), action);
test.beforeEach(() => {
  store.getState().closeCampaign();
  store.setState({
    campaign: { id: "world" },
    elements: [summary],
    revisions: {},
  });
  page = { ...summary, body: "# Tactics\n\nKeep this.\n", version: "v0" };
  writes = [];
  storage.listElements = async () => [page];
  storage.readElement = async () => structuredClone(page);
  storage.saveElement = async (input) => {
    writes.push(input);
    assert.equal(input.baseVersion, page.version);
    page = { ...page, ...input.extra, version: "v" + writes.length };
    return page;
  };
});

test("scene controls use the full encounter order without rewriting hand-edited rows", async () => {
  await advance("start");
  await advance("next");
  await advance("next");
  await advance("previous");
  assert.deepEqual(
    writes.map(({ extra }) => [extra.status, extra.round, extra.turn]),
    [
      ["running", 1, 1],
      ["running", 1, 2],
      ["running", 2, 1],
      ["running", 1, 2],
    ],
  );
  for (const { id, body, tags, extra } of writes) {
    assert.equal(id, summary.id);
    assert.equal(body, page.body);
    assert.deepEqual(tags, summary.tags);
    assert.deepEqual(extra.combatants, summary.combatants);
    assert.equal(extra.extraKey, null);
    assert.equal(extra.shared, true);
    assert.ok(!("body" in extra || "version" in extra));
  }
  assert.equal(current().turn, 2);
  assert.equal(store.getState().selected, null);
});

test("a sorted planned encounter starts on the new first standing row", async () => {
  const { sortByInitiative, readEncounter } = await loadModule(
    "/src/features/encounters/encounter-model.ts",
  );
  const sorted = sortByInitiative(
    readEncounter({
      combatants: [
        { id: "a", name: "Guard", initiative: 1 },
        { id: "b", name: "Mira", initiative: 20 },
      ],
    }),
  );
  assert.equal(sorted.turn, 1);
  assert.deepEqual(sceneTurn({ ...summary, ...sorted }, "start"), {
    status: "running",
    round: 1,
    turn: 0,
  });
  assert.equal(
    sceneTurn({ ...summary, ...sorted, turn: 2 }, "start"),
    undefined,
  );
});

test("scene shortcuts cannot reset a finished encounter or repair malformed turn data", () => {
  const running = { ...summary, status: "running", round: 1, turn: 1 };
  assert.equal(sceneTurn(running, "previous"), undefined);
  assert.equal(sceneTurn(running, "start"), undefined);
  assert.equal(sceneTurn({ ...summary, status: "done" }, "start"), undefined);
  for (const invalid of [
    { type: "note" },
    { status: "done" },
    { turn: 4 },
    { round: 0 },
    { turn: "1" },
    { combatants: [{ down: true }] },
    { combatants: [{ down: "no" }, {}] },
    { combatants: [null, {}] },
    { combatants: [[], {}] },
  ])
    assert.equal(sceneTurn({ ...running, ...invalid }, "next"), undefined);
});

test("changing the roster within one second rejects the stale click and refreshes the source", async () => {
  page = { ...page, combatants: summary.combatants.slice(1) };
  await assert.rejects(advance("start"), /encounter changed/);
  assert.equal(writes.length, 0);
  assert.deepEqual(current().combatants, page.combatants);
});

test("a refreshed, unchanged summary can still start the encounter", async () => {
  storage.readElement = async () => {
    store.setState({ elements: [structuredClone(summary)] });
    return structuredClone(page);
  };
  await advance("start");
  assert.equal(writes.length, 1);
  assert.equal(current().turn, 1);
});

test("a second click on the same snapshot cannot advance twice", async () => {
  await advance("start");
  const results = await Promise.allSettled([advance("next"), advance("next")]);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["fulfilled", "rejected"],
  );
  assert.equal(writes.length, 2);
  assert.equal(current().turn, 2);
  assert.equal(current().round, 1);
});

test("a newer pane version and an unresolved conflict both prevent writes", async () => {
  const id = page.id;
  store.setState({ selectedId: id, selected: { ...page, version: "another" } });
  await assert.rejects(advance("start"), /encounter changed/);
  store.setState({ conflicts: { [id]: true } });
  await assert.rejects(advance("start"), /pending saves/);
  assert.equal(writes.length, 0);
});

test("a conflicting save leaves the pane untouched and a fresh retry updates its revision", async () => {
  const id = page.id;
  store.setState({ paneIds: [id], loaded: { [id]: page } });
  const save = storage.saveElement;
  storage.saveElement = async () => {
    throw Error("conflict: concurrent write");
  };
  await assert.rejects(advance("start"), /encounter changed/);
  assert.equal(store.getState().loaded[id].status, undefined);
  assert.equal(store.getState().saveStates[id], undefined);
  storage.saveElement = save;
  await advance("start");
  assert.equal(store.getState().loaded[id].version, "v1");
  assert.equal(store.getState().loaded[id].turn, 1);
  assert.equal(store.getState().revisions[id], 1);
});

test("returning to Encounters and editing during a slow turn save keeps the draft", async () => {
  const id = page.id;
  store.setState({ selectedId: id, selected: page });
  const save = storage.saveElement;
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  storage.saveElement = async (input) => {
    started.resolve();
    await finish.promise;
    return save(input);
  };
  const pending = advance("start");
  await started.promise;
  const autosave = store.getState().saveElement(id, { body: "New draft" });
  finish.resolve();
  await assert.rejects(pending, /concurrent edit/);
  await autosave;
  assert.equal(store.getState().selected.body, "New draft");
  assert.equal(store.getState().conflicts[id], true);
  assert.equal(writes.length, 1);
});
