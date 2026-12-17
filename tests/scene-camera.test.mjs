import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
import { mount } from "./react-probe.mjs";

const [
  { cameraOnly, newItem, newScene, pan, zoomMap },
  { layerNames, useLayerNames },
  { viewport },
] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/layer-names.ts",
  "/src/features/scenes/editor-layers.ts",
]);

test("battle camera updates preserve the grant exclusively for visible, unlocked maps and boards", () => {
  const item = newItem("battle", "encounter");
  const order = newItem("initiative", "encounter");
  const map = newItem("map", "art");
  const before = { ...newScene(), items: [item, order, map] };
  const zoomed = zoomMap(item, 2, 0.75, 0.25, 2, 1);
  assert.deepEqual(zoomed.view, { zoom: 2, center: [0.75, 0.375] });
  const after = { ...before, items: [zoomed, order, map] };
  assert.ok(cameraOnly(before, after));
  assert.ok(cameraOnly(after, structuredClone(after)));
  assert.ok(
    cameraOnly(after, {
      ...after,
      items: [{ ...zoomed, fit: "cover" }, order, pan(map, 0.2, 0.1)],
    }),
  );
  for (const patch of [
    { locked: true },
    { hidden: true },
    { sourceId: "different" },
    { rect: [0, 0, 0.5, 1] },
    { kind: "map" },
    { id: "other" },
  ])
    assert.equal(
      cameraOnly(before, {
        ...after,
        items: [{ ...zoomed, ...patch }, order, map],
      }),
      false,
    );
  for (const patch of [{ locked: true }, { hidden: true }])
    assert.equal(
      cameraOnly(
        { ...before, items: [{ ...item, ...patch }] },
        { ...after, items: [{ ...zoomed, ...patch }] },
      ),
      false,
    );
  assert.equal(cameraOnly(before, { ...after, canvas: [9, 16] }), false);
  assert.equal(
    cameraOnly(before, {
      ...after,
      items: [zoomed, { ...order, hidden: true }, map],
    }),
    false,
  );
});

test("image and portrait pans start at the rendered focus and respect crop limits after replacement", () => {
  for (const kind of ["image", "portrait"]) {
    const original = {
      ...newItem(kind, "source"),
      fit: "cover",
      view: { center: [0.1, 0.5], zoom: 2 },
    };
    for (const picture of [
      { width: 300, height: 1200 },
      { width: 1200, height: 300 },
    ]) {
      const frameAspect = 1.5;
      const aspect = picture.width / picture.height;
      const shifted = pan(original, -0.1, 0, frameAspect, aspect);
      const left = viewport(original, 600, 400, picture);
      const right = viewport(shifted, 600, 400, picture);
      assert.ok(Math.abs(left.x - right.x - 60) < 1e-6);
      const corner = pan(original, 2, -2, frameAspect, aspect);
      const resetZoom = zoomMap(corner, 1, 0.5, 0.5, frameAspect, aspect);
      for (const item of [corner, resetZoom]) {
        const result = viewport(item, 600, 400, picture);
        assert.ok(result.x <= 1e-6 && result.y <= 1e-6);
        assert.ok(
          result.width + result.x >= 600 - 1e-6 &&
            result.height + result.y >= 400 - 1e-6,
        );
      }
      const contain = pan(
        { ...original, fit: "contain", view: null },
        1,
        1,
        frameAspect,
        aspect,
      );
      assert.deepEqual(contain.view.center, [0.5, 0.5]);
    }
  }
});

test("two boards and hidden duplicates have distinct layer names", () => {
  const source = { name: "Harbour", id: "same", available: true };
  const entries = {
    battle: [source],
    initiative: [source],
    portrait: [source],
  };
  const items = ["battle", "initiative", "portrait", "portrait"].map((kind) =>
    newItem(kind, source.id),
  );
  const names = layerNames(items, [], entries);
  assert.deepEqual(
    [...names.values()].map((x) => x.name),
    [
      "Battle map · Harbour",
      "Turn order · Harbour",
      "Portrait 1 · Harbour",
      "Portrait 2 · Harbour",
    ],
  );
  const hidden = items.map((item, i) => ({ ...item, hidden: i === 2 }));
  assert.deepEqual(layerNames(hidden, [], entries), names);
  assert.equal(source.name, "Harbour");
});

test("duplicate layer identities follow IDs through moves, hide and undo even with a read-only video", async (t) => {
  const first = newItem("portrait", "guide");
  const second = newItem("portrait", "guide");
  const sources = {
    portrait: [{ id: "guide", name: "Guide", available: true }],
  };
  const movies = [{ id: "movie", name: "Guide" }];
  const scene = newScene();
  let names;
  const render = await mount(t, ({ items = [first, second], id = "" }) => {
    names = useLayerNames("campaign", { ...scene, items, id }, movies, sources);
  });
  const original = names;
  assert.equal(original.get(first.id).name, "Portrait 1 · Guide");
  assert.equal(original.get(second.id).name, "Portrait 2 · Guide");
  assert.equal(original.get("movie").name, "Video · Guide");
  await render({ items: [second, first] });
  assert.deepEqual(names, original);
  await render({ items: [second, { ...first, hidden: true }] });
  assert.deepEqual(names, original);
  await render({ items: [second] });
  assert.equal(names.get(second.id).name, "Portrait · Guide");
  await render({ items: [second, first] });
  assert.deepEqual(names, original);
  await render({ id: "saved", items: [second, first] });
  assert.deepEqual(names, original);
});
