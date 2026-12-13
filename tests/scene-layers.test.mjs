import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, Children, isValidElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

const { catalog, newItem, newScene, edit, openDraft, undo } = await loadModule(
  "/src/features/scenes/model.ts",
);
const { createLayerReader, layerKey, frameSize, viewport } = await loadModule(
  "/src/features/scenes/editor-layers.ts",
);
const { wrapLayerText } = await loadModule(
  "/src/features/scenes/layer-type.ts",
);
const { SceneCanvas } = await loadModule(
  "/src/features/scenes/SceneCanvas.tsx",
);
const source = { id: "bridge", name: "Bridge", available: true, revision: "1" };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("the first editor paint contains visible text with no renderer or timer", () => {
  const item = { ...newItem("text"), text: "The river <runs>" };
  const hidden = { ...newItem("text"), text: "Private plot", hidden: true };
  const scene = {
    ...newScene(),
    items: [item, hidden],
    notes: "The GM's reminder",
  };
  const draw = () =>
    renderToStaticMarkup(
      createElement(SceneCanvas, { scene, sources: catalog([], []) }),
    );
  const initial = draw();
  assert.match(initial, /<tspan[^>]*>The river &lt;runs&gt;<\/tspan>/);
  assert.doesNotMatch(initial, /Private plot|reminder|Rendering/);
  item.text = "A new clue";
  assert.match(draw(), /<tspan[^>]*>A new clue<\/tspan>/);
});

test("text matches the rasterizer's size steps and explicit paragraph breaks", () => {
  assert.deepEqual(wrapLayerText("A\r\n\nB\n", 1920, 1080, "sans-serif"), {
    size: 80,
    lines: ["A", "", "B"],
  });
  assert.equal(wrapLayerText("A", 1000, 98, "sans-serif").size, 64);
  assert.equal(wrapLayerText("A", 1000, 12, "sans-serif"), null);
  assert.equal(wrapLayerText("A".repeat(500), 120, 400, "sans-serif"), null);
});

test("fit, cover and pan transform the same local layer and use shared pixel boundaries", () => {
  const picture = { width: 400, height: 200 };
  const item = newItem("map", source.id);
  assert.deepEqual(viewport(item, 200, 200, picture), {
    x: 0,
    y: 50,
    width: 200,
    height: 100,
    scale: 0.5,
  });
  item.fit = "cover";
  assert.deepEqual(viewport(item, 200, 200, picture), {
    x: -100,
    y: 0,
    width: 400,
    height: 200,
    scale: 1,
  });
  item.view = { center: [0.25, 0.75], zoom: 2 };
  assert.deepEqual(viewport(item, 200, 200, picture), {
    x: -100,
    y: -200,
    width: 800,
    height: 400,
    scale: 2,
  });
  const left = frameSize([9, 16], [0, 0, 0.334, 1]);
  const right = frameSize([9, 16], [0.334, 0, 0.666, 1]);
  assert.equal(left.width + right.width, 1080);
  assert.equal(left.height, 1920);
});

test("only one layer projection runs at once and duplicate frames share it", async () => {
  const calls = [],
    results = [];
  const slow = Promise.withResolvers();
  const reader = createLayerReader(async (request) => {
    calls.push(request);
    if (request.kind === "map") return slow.promise;
    return { text: "Read aloud" };
  });
  const map = layerKey("campaign", "map", source);
  const handout = layerKey("campaign", "handout", source);
  const receive = () => (layer) => results.push(layer);
  const stop = reader.subscribe(map, receive());
  reader.subscribe(map, receive());
  const remove = reader.subscribe(
    layerKey("campaign", "portrait", source),
    receive(),
  );
  reader.subscribe(handout, receive());
  await tick();
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["map"],
  );
  stop();
  remove();
  slow.resolve({ src: "A map" });
  await tick();
  assert.deepEqual(
    calls.map((r) => r.kind),
    ["map", "handout"],
  );
  assert.deepEqual(results, [{ src: "A map" }, { text: "Read aloud" }]);
  reader.subscribe(map, receive());
  assert.equal(results.at(-1).src, "A map");
  reader.invalidate({ scenesChanged: true, elementIds: [] });
  await tick();
  assert.equal(calls.length, 2);
});

test("a delayed source cannot resurrect revoked artwork or overwrite its replacement", async () => {
  const old = Promise.withResolvers();
  const seen = [];
  const reader = createLayerReader(async (request) => {
    if (request.revision === "1") return old.promise;
    throw new Error("Private picture");
  });
  const stop = reader.subscribe(
    layerKey("campaign", "image", source),
    (value) => seen.push(value),
  );
  await tick();
  stop();
  reader.subscribe(
    layerKey("campaign", "image", { ...source, revision: "2" }),
    (value) => seen.push(value),
  );
  old.resolve({ src: "Withdrawn" });
  await tick();
  assert.deepEqual(seen, [{ error: "Private picture" }]);
});

test("an external edit invalidates a page immediately and ignores its in-flight read", async () => {
  let count = 0;
  const old = Promise.withResolvers();
  const seen = [];
  const reader = createLayerReader(async () =>
    ++count === 1 ? old.promise : { text: "New projection" },
  );
  reader.subscribe(layerKey("campaign", "handout", source), (value) =>
    seen.push(value),
  );
  await tick();
  reader.invalidate({ elementIds: ["bridge"] });
  assert.deepEqual(seen, [undefined]);
  old.resolve({ text: "Withdrawn" });
  await tick();
  assert.deepEqual(seen, [undefined, { text: "New projection" }]);
});

test("switching scenes can reuse a loaded map, and only an affected page invalidates its pin permissions", async () => {
  const sources = catalog(
    [
      {
        type: "map",
        image: "map.png",
        id: "map",
        shared: true,
        name: "Bridge",
        updatedAt: "a",
        pins: [
          {
            id: "pin",
            label: "Start",
            x: 2,
            y: 2,
            shared: true,
            element: "inn",
          },
        ],
      },
    ],
    [],
  );
  const key = layerKey("campaign", "map", sources.map[0]);
  const results = [];
  let count = 0;
  const reader = createLayerReader(async () => ({ src: "map-" + ++count }));
  const stop = reader.subscribe(key, (value) => results.push(value));
  await tick();
  stop();
  reader.subscribe(key, (value) => results.push(value));
  reader.invalidate({ elementIds: ["unrelated"] });
  await tick();
  assert.deepEqual(results, [{ src: "map-1" }, { src: "map-1" }]);
  reader.invalidate({ elementIds: ["inn"] });
  assert.equal(results.at(-1), undefined);
  await tick();
  assert.deepEqual(results.at(-1), { src: "map-2" });
});

test("a busy host retries the projection without retrying permission denials", async () => {
  let calls = 0;
  const reader = createLayerReader(async () => {
    if (!calls++)
      throw new Error(
        "The host is rendering two pictures. Try again in a moment.",
      );
    throw new Error("Private");
  });
  const done = Promise.withResolvers();
  reader.subscribe(layerKey("campaign", "image", source), done.resolve);
  assert.deepEqual(await done.promise, { error: "Private" });
  assert.equal(calls, 2);
});

// Render the canvas handlers under React and drive a controlled frame clock.
async function mountCanvas(t) {
  const frames = new Map();
  let seq = 0;
  const globals = {
    window: Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }),
    IS_REACT_ACT_ENVIRONMENT: true,
    Element: class {},
    requestAnimationFrame: (fn) => {
      frames.set(++seq, fn);
      return seq;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(
    Object.assign(new EventTarget(), {
      nodeType: 1,
      tagName: "DIV",
      ownerDocument: new EventTarget(),
    }),
  );
  t.after(async () => {
    await act(() => root.unmount());
    for (const name of Object.keys(globals)) {
      if (original[name])
        Object.defineProperty(globalThis, name, original[name]);
      else delete globalThis[name];
    }
  });
  let draft = openDraft({
    ...newScene(),
    items: [{ ...newItem("text", undefined, [0, 0, 0.5, 0.5]), text: "Live" }],
  });
  let canvas, button;
  let reads = 0;
  const points = [],
    updates = [];
  const surface = {
    getBoundingClientRect: () => {
      reads++;
      return { left: 100, top: 20, width: 800, height: 450 };
    },
  };
  const target = Object.assign(new Element(), {
    closest: () => null,
    focus() {},
    setPointerCapture() {},
  });
  function find(view, prop) {
    if (!isValidElement(view)) return;
    if (view.props[prop]) return view.props;
    return Children.toArray(view.props.children)
      .map((child) => find(child, prop))
      .find(Boolean);
  }
  function Probe() {
    const view = SceneCanvas({
      scene: draft.scene,
      sources: catalog([], []),
      selected: draft.scene.items[0].id,
      select: () => {},
      onPoint: (point) => points.push(point),
      update: (item, merge) => {
        updates.push(merge);
        draft = edit(draft, { items: [item] }, merge);
      },
    });
    canvas = find(view, "onPointerMoveCapture");
    canvas.ref.current = surface;
    button = find(view, "onPointerMove");
    return null;
  }
  const render = () => act(async () => root.render(createElement(Probe)));
  await render();
  return {
    points,
    updates,
    frames,
    get draft() {
      return draft;
    },
    get reads() {
      return reads;
    },
    async replace(next) {
      draft = next;
      await render();
    },
    async frame() {
      const snapshot = [...frames.values()];
      frames.clear();
      for (const fn of snapshot) fn();
      await render();
    },
    pointer(type, x, y = 20, pointerId = 1) {
      const e = {
        pointerId,
        isPrimary: true,
        button: 0,
        clientX: x,
        clientY: y,
        currentTarget: surface,
        target,
      };
      const name = "onPointer" + type;
      canvas[name + "Capture"]?.(e);
      button[name]?.({ ...e, currentTarget: target });
      canvas[name]?.(e);
    },
  };
}

test("drag updates coalesce per frame, preserve a distinct release, and undo together", async (t) => {
  const c = await mountCanvas(t);
  c.pointer("Down", 100);
  for (let x = 110; x <= 300; x++) c.pointer("Move", x);
  assert.equal(c.frames.size, 1);
  await c.frame();
  assert.equal(c.draft.scene.items[0].rect[0], 0.25);
  c.pointer("Move", 310);
  await c.frame();
  c.pointer("Move", 320);
  c.pointer("Up", 400);
  assert.equal(c.frames.size, 0);
  assert.deepEqual(c.updates, [false, true, true]);
  assert.equal(c.draft.scene.items[0].rect[0], 0.375);
  assert.deepEqual(undo(c.draft).scene.items[0].rect, [0, 0, 0.5, 0.5]);
  assert.equal(c.reads, 1);
});

test("live cursor follows the canvas, including captured drags beyond its edges, and clears on cancellation", async (t) => {
  const c = await mountCanvas(t);
  c.pointer("Move", 500, 245);
  c.pointer("Down", 100, 20);
  c.pointer("Move", 901, 50);
  c.pointer("Move", 900, 470);
  c.pointer("Move", 0, 500);
  c.pointer("Cancel", 500, 245);
  c.pointer("Move", 300, 20);
  c.pointer("Leave", 300, 20);
  assert.deepEqual(c.points, [
    [0.5, 0.5],
    [0, 0],
    null,
    [1, 1],
    null,
    null,
    [0.25, 0],
    null,
  ]);
  await c.frame();
  assert.deepEqual(c.updates, []);
});

test("queued motion never crosses undo, lock or scene changes", async (t) => {
  const c = await mountCanvas(t);
  c.pointer("Down", 100);
  c.pointer("Move", 300);
  await c.frame();
  c.pointer("Move", 320);
  await c.replace(undo(c.draft));
  c.pointer("Up", 350);
  c.pointer("Down", 100);
  c.pointer("Move", 200);
  const scene = c.draft.scene;
  await c.replace(
    openDraft({ ...scene, items: [{ ...scene.items[0], locked: true }] }),
  );
  c.pointer("Down", 100);
  c.pointer("Move", 240);
  c.pointer("Up", 280);
  await c.replace(openDraft(scene));
  c.pointer("Down", 100);
  c.pointer("Move", 200);
  await c.replace(openDraft({ ...scene, id: "other-scene" }));
  c.pointer("Up", 300);
  await c.frame();
  assert.deepEqual(c.updates, [false]);
  assert.equal(c.draft.scene.id, "other-scene");
  assert.equal(c.draft.scene.items[0].rect[0], 0);
});
