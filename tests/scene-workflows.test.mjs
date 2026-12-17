import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";
const [models, records, arrangement, { thumbnailQueue }] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/records.ts",
  "/src/features/scenes/arrangement.ts",
  "/src/features/scenes/thumbnail-queue.ts",
]);
const { newScene, newItem, openDraft, edit, undo, zoomMap } = models;
const { arrangeSelection } = arrangement;

test("templates keep only frame properties and instantiate independent IDs", () => {
  const scene = newScene("side");
  scene.id = "original";
  scene.notes = "secret";
  Object.assign(scene.items[0], {
    sourceId: "map-id",
    annotations: { pins: true, routes: false, territories: true },
    view: { center: [0.2, 0.4], zoom: 3 },
    locked: true,
    hidden: true,
    transparent: true,
  });
  Object.assign(scene.items[1], {
    kind: "text",
    text: "Never copy me",
    style: { align: "center", placement: "middle", border: "gold" },
  });
  const template = records.templateFor(scene, "My frame");
  const stored = JSON.stringify(template);
  for (const name of [
    "original",
    "secret",
    "map-id",
    "Never copy me",
    'center":\u005b',
    "locked",
    "hidden",
    "sourceId",
    'text":',
  ])
    assert.equal(stored.includes(name), false);
  const a = records.instantiate(template, "First", 10);
  const b = records.instantiate(template, "Second", 20);
  assert.equal(a.version, 14);
  assert.equal(a.id, "");
  assert.equal(a.notes, "");
  assert.equal(a.items[0].transparent, true);
  assert.deepEqual(a.items[0].annotations, scene.items[0].annotations);
  assert.deepEqual(a.items[1].style, scene.items[1].style);
  assert.deepEqual(a.items[0].rect, scene.items[0].rect);
  assert.equal(a.items[0].locked, false);
  assert.equal(
    new Set(
      [...scene.items, ...a.items, ...b.items, ...template.data.slots].map(
        (i) => i.id,
      ),
    ).size,
    8,
  );
});

test("group transforms snap once, clamp as one unit and leave both lock types and stacking untouched", () => {
  const items = [
    newItem("text", undefined, [0.1, 0.2, 0.1, 0.1]),
    newItem("text", undefined, [0.3, 0.4, 0.2, 0.2]),
    { ...newItem("map", "secret"), locked: true },
    { ...newItem("map", "road"), frameLocked: true },
  ];
  const ids = items.map((i) => i.id);
  const result = arrangeSelection(
    items,
    ids,
    "move",
    0.398,
    0.15,
    [0.01, 0.01],
  );
  assert.equal(result.guides.x, 0.5);
  assert.ok(Math.abs(result.items[0].rect[0] - 0.5) < 1e-8);
  assert.deepEqual(
    result.items.map((i) => i.id),
    ids,
  );
  assert.equal(result.items[2], items[2]);
  assert.equal(result.items[3], items[3]);
  const moved = arrangeSelection(items, ids, "move", 4, 6);
  assert.ok(Math.abs(moved.items[1].rect[0] - 0.8) < 1e-6);
  assert.ok(Math.abs(moved.items[0].rect[0] - 0.6) < 1e-6);
  const small = arrangeSelection(items, ids, "resize", -2, -2);
  for (const layer of small.items)
    assert.ok(layer.rect[2] >= 0.00999 && layer.rect[3] >= 0.00999);
  const scene = { ...newScene(), items };
  const draft = edit(
    edit(openDraft(scene), { items: result.items }),
    { items: moved.items },
    true,
  );
  assert.equal(undo(draft).scene, scene);
  assert.equal(zoomMap(items[2], 2), items[2]);
  assert.equal(zoomMap(items[3], 2).view.zoom, 2);
});

test("a map frame lock stays in the current schema through edits and reopening", () => {
  const scene = newScene("side");
  const first = edit(openDraft(scene), {
    items: [{ ...scene.items[0], frameLocked: true }],
  });
  assert.equal(first.scene.version, 14);
  assert.equal(scene.version, 14);
  const reopened = openDraft(first.scene);
  assert.equal(edit(reopened, { items: scene.items }).scene.version, 14);
  assert.equal(undo(first).scene, scene);
});

test("thumbnail jobs stay serial, suppress cancelled results and yield to interactive work", async () => {
  const schedule = thumbnailQueue();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const last = Promise.withResolvers();
  const values = [];
  let active = 0,
    high = 0,
    interactive = true;
  const task = (name, read) => ({
    idle: () => !interactive,
    ready: (value) => values.push(value),
    read: async () => {
      high = Math.max(++active, high);
      try {
        return await read();
      } finally {
        active--;
      }
    },
  });
  const cancel = schedule(
    task("one", async () => {
      started.resolve();
      await finish.promise;
      return "stale";
    }),
  );
  const discard = schedule(task("two", () => assert.fail("cancelled job ran")));
  schedule(
    task("three", async () => {
      last.resolve();
      return "current";
    }),
  );
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(active, 0);
  interactive = false;
  await started.promise;
  discard();
  cancel();
  finish.resolve();
  await last.promise;
  await new Promise((r) => setImmediate(r));
  assert.equal(high, 1);
  assert.deepEqual(values, ["current"]);
});

test("playlists use persisted unique beat IDs and preserve broken cues by occurrence", async () => {
  const { stableBeats, cueList, moveCue } = await loadModule(
    "/src/features/scenes/cue-list.ts",
  );
  const sessions = [
    {
      type: "session",
      id: "ferry",
      name: "The crossing",
      beats: [
        { title: "old" },
        { id: "c", title: "A" },
        { id: "c", title: "B" },
        { id: "persisted", title: "Clue" },
      ],
    },
  ];
  assert.deepEqual(stableBeats(sessions[0]), [
    { id: "persisted", title: "Clue" },
  ]);
  const scene = { ...newScene(), id: "road", name: "Renamed" };
  const cues = [
    records.cue("road"),
    records.cue("gone"),
    { ...records.cue("road"), sessionId: "ferry", beatId: "persisted" },
  ];
  const list = records.record("Session", { kind: "playlist", cues });
  const rows = cueList([scene], list, sessions);
  assert.equal(rows[0].name, "Renamed");
  assert.equal(rows[1].missing, "Missing scene");
  assert.equal(rows[2].beat, "Clue");
  assert.notEqual(cues[0].id, cues[2].id);
  assert.equal(
    cueList([scene], list, [{ ...sessions[0], beats: [] }])[2].missing,
    "Missing beat",
  );
  assert.deepEqual(moveCue(cues, cues[2].id, 0), [cues[2], cues[0], cues[1]]);
  assert.equal(cues[0].sceneId, "road");
});

test("text and handout templates preserve fixed alignment without copying the text or source", () => {
  const style = { border: "gold", placement: "top", align: "left" };
  const scene = {
    ...newScene(),
    items: [
      { ...newItem("text"), text: "Private draft", style },
      { ...newItem("handout", "private-source"), style },
      newItem("text"),
    ],
  };
  const saved = JSON.stringify(records.templateFor(scene, "Reusable"));
  assert.doesNotMatch(saved, /Private draft|private-source/);
  const { items } = records.instantiate(JSON.parse(saved), "Reopened", 1);
  assert.deepEqual(items[0].style, style);
  assert.deepEqual(items[1].style, style);
  assert.equal(items[2].style ?? null, null);
});

test("introduction templates and turn order keep the current format and never create text fallback pages", () => {
  const { instantiate, templateFor } = records;
  for (const portrait of [false, true]) {
    const scene = newScene("introduction", "Ally", 1, portrait);
    assert.equal(scene.version, 14);
    assert.deepEqual(scene.canvas, portrait ? [9, 16] : [16, 9]);
    assert.deepEqual(
      scene.items.map((i) => i.kind),
      ["portrait", "text"],
    );
    assert.equal(scene.items[0].style.border, "gold");
    const copy = instantiate(templateFor(scene, "Ally"), "Second", 2);
    assert.equal(copy.version, 14);
    assert.deepEqual(copy.items[0].style, scene.items[0].style);
  }
  const encounter = newItem("initiative", "fight");
  const draft = edit(openDraft(newScene()), { items: [encounter] });
  assert.equal(draft.scene.version, 14);
  assert.equal(
    models.pagedSource(draft.scene, models.catalog([], [])),
    undefined,
  );
});
