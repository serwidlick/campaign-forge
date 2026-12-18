import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { act, createElement, Children, isValidElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

const { catalog, newItem, newScene, edit, openDraft, undo, zoomMap } =
  await loadModule("/src/features/scenes/model.ts");
const { createLayerReader, layerKey, frameSize, viewport, useLayer, peekMap } =
  await loadModule("/src/features/scenes/editor-layers.ts");
const { wrapLayerText } = await loadModule(
  "/src/features/scenes/layer-type.ts",
);
const { SceneCanvas } = await loadModule(
  "/src/features/scenes/SceneCanvas.tsx",
);
const { layerNames } = await loadModule("/src/features/scenes/layer-names.ts");
const { SceneMapOverlay } = await loadModule(
  "/src/features/scenes/SceneMapOverlay.tsx",
);
const { PIN_ICONS, GLYPH_SIZE, pinMarker } = await loadModule(
  "/src/features/map/pin-icons.tsx",
);
const { mapMarks, visitMap, parentView, focusMark } = await loadModule(
  "/src/features/scenes/map-navigation.ts",
);
const source = { id: "bridge", name: "Bridge", available: true, revision: "1" };
const tick = () => new Promise((resolve) => globalThis.setImmediate(resolve));

test("turn boards adapt to side panels, strips and portrait scenes without refetching layout", async () => {
  const { placeLayer, frames } = await loadModule(
    "/src/features/scenes/placement.ts",
  );
  const { turnGrid } = await loadModule("/src/features/scenes/turn-board.ts");
  const source = { kind: "initiative", sourceId: "fight" };
  const alone = placeLayer([], source).item;
  assert.deepEqual(alone.rect, frames.full);
  assert.equal(alone.transparent, false);
  const map = newItem("map", "road");
  const over = placeLayer([map], source).item;
  assert.deepEqual(over.rect, frames.side);
  assert.ok(over.transparent);
  assert.deepEqual(
    placeLayer([], { ...source, overVideo: true, portrait: true }).item.rect,
    frames.strip,
  );
  assert.deepEqual(
    placeLayer([map], { ...source, at: [0.01, 0.5] }).item.rect,
    [0, 0, 0.34, 1],
  );
  const swapped = placeLayer([over], {
    ...source,
    sourceId: "another",
    replace: over,
  }).item;
  assert.deepEqual(swapped.rect, over.rect);
  assert.ok(swapped.transparent);

  const board = {
    names: ["Mira", "Scout", "Guide", "Mira"],
    current: 2,
    cellWidth: 7.72,
  };
  const side = turnGrid(board, 653, 1080);
  const strip = turnGrid(board, 1920, 270);
  assert.equal(side.cols, 1);
  assert.equal(strip.cols, 4);
  assert.deepEqual(turnGrid({ ...board, current: null }, 1920, 270), strip);
  for (const [w, h] of [
    [300, 500],
    [1920, 1080],
    [1080, 1920],
    [480, 70],
  ]) {
    const result = turnGrid({ ...board, names: Array(24).fill("Guide") }, w, h);
    assert.ok(
      result.size > 0 &&
        result.width * result.size <= w &&
        result.height * result.size <= h,
    );
  }
});

test("every map glyph has a distinct full-HD mask for host-rendered screens", () => {
  const masks = JSON.parse(
    readFileSync(
      new URL(
        "../src-tauri/src/table/share/scene/pin-icons.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const icons = PIN_ICONS.filter(({ Icon }) => Icon);
  assert.deepEqual(Object.keys(masks).sort(), icons.map(({ id }) => id).sort());
  assert.equal(new Set(Object.values(masks)).size, icons.length);
  for (const { id } of icons) {
    const pixels = Buffer.from(masks[id], "base64");
    assert.equal(pixels.length, (GLYPH_SIZE * 2) ** 2);
    assert.ok(pixels.includes(0) && pixels.includes(255), id);
  }
});

function drawOverlay(annotations, opts = {}) {
  return renderToStaticMarkup(
    createElement(SceneMapOverlay, {
      width: 800,
      height: 400,
      font: "sans-serif",
      view: { x: 0, y: 0, scale: 1 },
      annotations,
      ...opts,
    }),
  );
}

test("scene pins use the map editor's glyphs and a plain dot for unknown icons", () => {
  for (const id of [...PIN_ICONS.map(({ id }) => id), "<svg>unknown</svg>"]) {
    const pin = { x: 100, y: 150, color: "#00ff00", icon: id };
    const leaflet = pinMarker(pin);
    const scene = drawOverlay({ pins: [pin], territories: [], routes: [] });
    const paths = (s) => [...s.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(paths(scene), paths(leaflet.html), id);
    assert.equal(
      scene.includes("lucide-"),
      leaflet.html.includes("lucide-"),
      id,
    );
    assert.ok(scene.includes(`rx="${leaflet.size - 2}"`));
    assert.doesNotMatch(scene, /data-map-mark|unknown/);
  }
});

test("scene map links, captions and path selection survive zoom and stay local to Interact", () => {
  const points = [
    { x: 50, y: 20 },
    { x: 100, y: 50 },
    { x: 50, y: 80 },
  ];
  const annotations = {
    pins: [
      {
        x: 90,
        y: 80,
        label: "Keep",
        linksMap: true,
        color: "#fcaf12",
        icon: "castle",
      },
      { x: 70, y: 5, label: "Gate", color: "#e69a57" },
    ],
    territories: [
      {
        points,
        x: 66,
        y: 50,
        label: "West",
        caption: "WEST",
        color: "#6fcf8a",
      },
    ],
    routes: [{ points, color: "#7dd3fc" }],
  };
  const navigation = { "route:0": { label: "River & Road" } };
  const scene = drawOverlay(annotations, {
    interactive: true,
    selectedMark: "route:0",
    view: { x: 0, y: 0, scale: 2 },
    navigation,
  });
  assert.match(scene, /data-map-mark="pin:0"/);
  assert.match(scene, /translate\(180 160\)/);
  assert.match(scene, /rx="8" stroke="#0e0f13"/);
  assert.match(scene, /translate\([^ ]+ 68\).*?>Keep<\/text>/);
  assert.match(scene, /translate\([^ ]+ 40\).*?>Gate<\/text>/);
  assert.match(scene, />WEST<\/text>/);
  assert.match(scene, /<title>River &amp; Road<\/title>/);
  assert.match(scene, /stroke="#7dd3fc" stroke-opacity="1"/);
  assert.match(scene, /fill-opacity="0.2"/);
  const arranged = drawOverlay(annotations, { navigation });
  assert.match(arranged, /stroke="#7dd3fc" stroke-opacity="0.8"/);
  assert.doesNotMatch(arranged, /data-map-mark|River/);
});

test("screen labels stay bright and use the compact size only when space is tight", () => {
  const marks = {
    pins: [
      { x: 140, y: 120, label: "West Light", icon: "castle", color: "#fcaf12" },
    ],
    territories: [],
    routes: [],
  };
  const large = drawOverlay(marks);
  // At 720px across, the 1920px scene should approximate the player map's 11px name.
  const em = Number(large.match(/font-size="([\d.]+)"/)?.[1]);
  assert.ok(Math.abs((em * 720) / 1920 - 11) < 0.5);
  assert.match(large, /fill="rgb\(248, 250, 252\)"/);
  assert.match(large, /height="50" rx="8"/);
  const tight = drawOverlay(marks, { width: 145 });
  assert.match(tight, /height="38" rx="8"/);
  assert.match(tight, />West Light<\/text>/);
  const edge = { ...marks, pins: [{ ...marks.pins[0], y: 80 }] };
  assert.match(
    drawOverlay(edge, { height: 160 }),
    /translate\([^ ]+ 0\).*?>West Light<\/text>/,
  );
  assert.doesNotMatch(
    drawOverlay(edge, { height: 159, width: 60 }),
    /West Light/,
  );
});

test("scene drawing never joins separate road sections or outlines a clipped area edge", () => {
  const strokes = [
    [
      { x: 0, y: 5 },
      { x: 100, y: 5 },
    ],
    [
      { x: 100, y: 40 },
      { x: 10, y: 40 },
    ],
  ];
  const ring = [
    { x: 0, y: 10 },
    { x: 40, y: 10 },
    { x: 40, y: 20 },
    { x: 0, y: 20 },
  ];
  const overlay = drawOverlay(
    {
      pins: [],
      routes: [{ points: strokes.flat(), strokes, color: "#7dd3fc" }],
      territories: [{ points: ring, strokes: [ring], color: "#f00" }],
    },
    { interactive: true },
  );
  assert.match(
    overlay,
    /d="M0,5 100,5M100,40 10,40" fill="none" stroke="#7dd3fc"/,
  );
  assert.match(
    overlay,
    /d="M0,5 100,5M100,40 10,40" fill="none" stroke="transparent"/,
  );
  assert.match(overlay, /d="M0,10 40,10 40,20 0,20Z" fill="#ff0000"/);
  assert.match(
    overlay,
    /d="M0,10 40,10 40,20 0,20" fill="none" stroke="#ff0000"/,
  );
  assert.doesNotMatch(overlay, /100,5 100,40/);
});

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
      createElement(SceneCanvas, {
        scene,
        sources: catalog([], []),
        identities: layerNames(scene.items, [], catalog([], [])),
      }),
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

test("the map projection refreshes when a route or territory link changes independently", () => {
  const map = {
    id: "coast",
    name: "The coast",
    type: "map",
    shared: true,
    image: "coast.png",
    updatedAt: "one",
    territories: [{ element: "county" }, { element: "county" }],
    routes: [{ element: "road" }],
  };
  const key = (elements, source = map) =>
    layerKey("campaign", "map", catalog([source, ...elements], []).map[0]);
  const county = {
    id: "county",
    updatedAt: "one",
    name: "County",
    type: "faction",
  };
  const road = { id: "road", updatedAt: "one", name: "Road", type: "location" };
  const original = key([county, road]);
  assert.deepEqual(JSON.parse(original).links, ["road", "county"]);
  assert.notEqual(key([county]), original);
  assert.notEqual(key([road, { ...county, audience: null }]), original);
  assert.notEqual(key([road, { ...county, shared: true }]), original);
  assert.notEqual(
    key([county, road], {
      ...map,
      routes: [{ element: "road", shared: true }],
    }),
    original,
  );
  assert.notEqual(key([road, { ...county, updatedAt: "two" }]), original);
  assert.equal(
    key([
      county,
      road,
      { id: "other", type: "item", name: "Other", updatedAt: "new" },
    ]),
    original,
  );
});

test("same-second edits update projections without copying map content into layer keys", () => {
  const mark = {
    id: "r",
    element: "a",
    points: [
      { x: 1, y: 1 },
      { x: 8, y: 9 },
    ],
    shared: true,
  };
  const map = {
    id: "m",
    type: "map",
    name: "County",
    shared: true,
    image: "p.png",
    updatedAt: "one",
    routes: [mark],
  };
  const town = {
    id: "a",
    type: "location",
    name: "Mill",
    shared: true,
    updatedAt: "one",
  };
  const key = (page, link = town) =>
    layerKey("campaign", "map", catalog([page, link], []).map[0]);
  const before = key(map);
  for (const patch of [
    { name: "Harbour" },
    { color: "#553377" },
    {
      points: [
        { x: 5, y: 3 },
        { x: 7, y: 9 },
      ],
    },
  ])
    assert.notEqual(key({ ...map, routes: [{ ...mark, ...patch }] }), before);
  assert.notEqual(key(map, { ...town, name: "New mill" }), before);
  assert.notEqual(key(map, { ...town, type: "map" }), before);
  assert.equal(key(map), before);
  const large = key({
    ...map,
    fog: {
      version: 1,
      published: true,
      imageDigest: "a".repeat(64),
      revealed: [{ outer: Array(3000).fill([30, 90]) }],
    },
    shared: false,
  });
  assert.ok(large.length < 500);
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

test("map zoom keeps the same source point under the pointer across fits and crops", () => {
  for (const fit of ["contain", "cover"]) {
    for (const picture of [
      { width: 1200, height: 800 },
      { width: 800, height: 1200 },
    ]) {
      const item = {
        ...newItem("map", "bridge"),
        fit,
        view: { center: [0.4, 0.55], zoom: 2 },
      };
      const next = zoomMap(
        item,
        3.5,
        0.65,
        0.3,
        16 / 9,
        picture.width / picture.height,
      );
      function point(layer) {
        const { x, y, scale } = viewport(layer, 960, 540, picture);
        return [(960 * 0.65 - x) / scale, (540 * 0.3 - y) / scale];
      }
      const before = point(item);
      assert.ok(
        point(next).every((value, i) => Math.abs(value - before[i]) < 0.001),
      );
      assert.equal(next.rect, item.rect);
      assert.equal(zoomMap(item, 20).view.zoom, 8);
      assert.equal(zoomMap(item, 0).view.zoom, 1);
      const locked = { ...item, locked: true };
      assert.equal(zoomMap(locked, 3), locked);
    }
  }
});

test("map links follow the host's visible indexes, with no guesses for coincident pins", () => {
  const sources = catalog(
    [
      {
        id: "bridge",
        type: "map",
        name: "Bridge",
        shared: true,
        image: "bridge.png",
      },
      {
        id: "room",
        type: "map",
        name: "Room",
        shared: true,
        image: "room.png",
      },
      { id: "keeper", type: "character", name: "Keeper", shared: true },
      {
        id: "mira",
        type: "character",
        name: "Mira",
        shared: true,
        audience: ["Ria"],
      },
      {
        id: "vault",
        type: "map",
        name: "Vault",
        shared: false,
        image: "secret.png",
      },
    ],
    [],
  );
  const pin = { x: 320, y: 120, label: "Gate" };
  const path = {
    points: [
      { x: 320, y: 120 },
      { x: 480, y: 120 },
      { x: 400, y: 280 },
    ],
  };
  const picture = {
    width: 800,
    height: 400,
    annotations: {
      pins: [pin, pin, pin, pin],
      territories: [path],
      routes: [path],
    },
    navigation: {
      "pin:1": { elementId: "room" },
      "pin:2": { elementId: "vault" },
      "pin:3": { elementId: "mira" },
      "territory:0": { elementId: "keeper" },
      "route:0": { label: "River road" },
    },
  };
  const marks = mapMarks(picture, sources, "bridge");
  // Both pages can be chosen directly. A pin cannot grant that choice.
  assert.equal(sources.map.find((m) => m.id === "vault").available, true);
  assert.equal(sources.handout.find((p) => p.id === "mira").available, true);
  assert.deepEqual(
    marks.map((m) => m.target),
    [undefined, "room", undefined, undefined, "keeper", undefined],
  );
  assert.equal(marks[1].action, "Open map");
  assert.equal(marks[4].action, "Open page");
  assert.equal(marks[5].label, "River road");
  const map = newItem("map", "bridge");
  const focused = focusMark(map, [16, 9], picture, marks[5]);
  assert.deepEqual(focused.view.center, [0.5, 0.5]);
  assert.ok(focused.view.zoom > 1);
  assert.equal(focused.rect, map.rect);
  assert.ok(
    mapMarks({ ...picture, navigation: undefined }, sources, "bridge").every(
      (m) => !m.target,
    ),
  );
});

test("following nested maps preserves layer identity and Back restores the previous view only", () => {
  const root = {
    ...newItem("map", "world"),
    view: { center: [0.2, 0.3], zoom: 2 },
    fit: "cover",
  };
  const town = visitMap(root, [], "town");
  assert.equal(town.item.id, root.id);
  assert.equal(town.item.view, null);
  const room = visitMap(town.item, town.trail, "room");
  const moved = { ...room.item, rect: [0.2, 0.2, 0.6, 0.6] };
  const back = { ...moved, ...parentView(moved, room.trail) };
  assert.equal(back.sourceId, "town");
  const home = { ...back, ...parentView(back, room.trail) };
  assert.deepEqual(home, { ...root, rect: moved.rect });
  assert.equal(parentView(home, room.trail), undefined);
  const cycle = visitMap(room.item, room.trail, "world");
  assert.deepEqual(cycle.item, root);
  assert.equal(parentView(cycle.item, cycle.trail), undefined);
});

// Render the editor hooks under React and drive a controlled frame clock.
function mountEditor(t) {
  const frames = new Map();
  let seq = 0;
  const globals = {
    window: Object.assign(new globalThis.EventTarget(), {
      HTMLIFrameElement: class {},
    }),
    IS_REACT_ACT_ENVIRONMENT: true,
    Element: class extends globalThis.EventTarget {},
    requestAnimationFrame: (fn) => {
      frames.set(++seq, fn);
      return seq;
    },
    cancelAnimationFrame: (id) => frames.delete(id),
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(
    Object.assign(new globalThis.EventTarget(), {
      nodeType: 1,
      tagName: "DIV",
      ownerDocument: new globalThis.EventTarget(),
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
  return { root, frames };
}

test("layer updates reuse source keys and never paint a previous or revoked map", async (t) => {
  const { root } = mountEditor(t);
  const reads = [];
  const reader = createLayerReader(async ({ sourceId }) => {
    reads.push(sourceId);
    return { src: sourceId };
  });
  let serializations = 0;
  const map = {
    ...source,
    get links() {
      serializations++;
      return ["town"];
    },
  };
  const painted = [];
  function Probe({ source }) {
    const { layer } = useLayer(reader, "campaign", "map", source);
    painted.push(layer?.src);
    return null;
  }
  const render = (source) =>
    act(async () => root.render(createElement(Probe, { source })));
  await render(map);
  assert.equal(painted.at(-1), "bridge");
  await render(map);
  assert.equal(serializations, 1);
  painted.length = 0;
  await render({ ...source, id: "town" });
  assert.deepEqual(painted, [undefined, "town"]);
  painted.length = 0;
  await render({ ...source, id: "town", available: false });
  assert.deepEqual(painted, [undefined]);
  assert.deepEqual(reads, ["bridge", "town"]);
});

test("a crowded map retries just the selected details and keeps click targets on the same projection", async (t) => {
  const { root } = mountEditor(t);
  const reads = [];
  const pinsOnly = { pins: true, routes: false, territories: false };
  const reader = createLayerReader(async ({ annotations }) => {
    reads.push(annotations);
    return annotations
      ? {
          src: "map",
          annotations: {
            pins: [{ label: "Dock" }],
            routes: [],
            territories: [],
          },
        }
      : { src: "map", annotationError: "Too many routes" };
  });
  let current;
  function Probe({ setting }) {
    current = useLayer(reader, "campaign", "map", source, setting);
    return null;
  }
  const render = (setting) =>
    act(async () => root.render(createElement(Probe, { setting })));
  await render({ pins: true, routes: true, territories: true });
  assert.equal(current.layer.annotationError, "Too many routes");
  await render(pinsOnly);
  assert.equal(current.layer.annotations.pins[0].label, "Dock");
  assert.equal(
    peekMap(reader, layerKey("campaign", "map", source), pinsOnly),
    current.raw,
  );
  await render({ pins: false, routes: false, territories: false });
  assert.equal(current.layer.src, "map");
  assert.equal(current.layer.annotationError, undefined);
  assert.equal(current.layer.annotations, undefined);
  assert.deepEqual(reads, [undefined, pinsOnly]);
});

async function mountCanvas(t, map = false) {
  let interacting = map;
  const { root, frames } = mountEditor(t);
  let draft = openDraft({
    ...newScene(),
    items: [
      map
        ? newItem("map", "bridge")
        : { ...newItem("text", undefined, [0, 0, 0.5, 0.5]), text: "Live" },
    ],
  });
  let canvas, button;
  let reads = 0;
  const moving = [],
    points = [],
    updates = [];
  const surface = {
    getBoundingClientRect: () => {
      reads++;
      return { left: 100, top: 20, width: 800, height: 450 };
    },
  };
  const target = Object.assign(new globalThis.Element(), {
    querySelector: () => null,
    matches: () => false,
    getBoundingClientRect: surface.getBoundingClientRect,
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
    const sources = { ...catalog([], []), map: [source] };
    const view = SceneCanvas({
      scene: draft.scene,
      interacting,
      sources,
      identities: layerNames(draft.scene.items, [], sources),
      selected: draft.scene.items[0].id,
      select: () => {},
      onPoint: (point) => points.push(point),
      onMoving: (active) => moving.push(active),
      update: (item, merge) => {
        updates.push(merge);
        draft = edit(draft, { items: [item] }, merge);
      },
    });
    canvas = find(view, "onPointerMoveCapture");
    canvas.ref.current = surface;
    button = find(view, "onPointerMove");
    if (button.ref) button.ref.current = target;
    return null;
  }
  const render = () => act(async () => root.render(createElement(Probe)));
  await render();
  return {
    points,
    moving,
    updates,
    frames,
    async changeMode(next) {
      interacting = next;
      await render();
    },
    wheel(deltaY, timeStamp, ctrlKey = false) {
      const event = new globalThis.Event("wheel", { cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: timeStamp });
      Object.assign(event, {
        deltaY,
        deltaMode: 0,
        clientX: 700,
        clientY: 245,
        ctrlKey,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    },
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
      act(() => {
        for (const fn of snapshot) fn();
      });
      await render();
    },
    key(key, options = {}) {
      button.onKeyDown({
        key,
        currentTarget: target,
        preventDefault() {},
        ...options,
      });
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
      act(() => {
        canvas[name + "Capture"]?.(e);
        button[name]?.({ ...e, currentTarget: target });
        canvas[name]?.(e);
      });
    },
  };
}

test("selected map consumes wheel bursts as one undo, and navigation retires a queued zoom", async (t) => {
  const c = await mountCanvas(t, true);
  const original = c.draft;
  assert.equal(c.wheel(-100, 0, true), false);
  assert.equal(c.wheel(-200, 10), true);
  assert.equal(c.wheel(-200, 20), true);
  assert.equal(c.frames.size, 1);
  await c.frame();
  assert.deepEqual(c.draft.scene.items[0].view, {
    center: [0.625, 0.5],
    zoom: 2,
  });
  c.wheel(-400, 40);
  await c.frame();
  assert.deepEqual(c.updates, [false, true]);
  assert.equal(undo(c.draft).scene, original.scene);
  c.wheel(-200, 500);
  await c.frame();
  assert.equal(c.draft.past.length, 2);
  c.wheel(-200, 510);
  await c.replace(original);
  await c.frame();
  assert.equal(c.draft.scene, original.scene);
});

test("a new edit or mode change ends a map wheel undo group", async (t) => {
  const c = await mountCanvas(t, true);
  c.wheel(-200, 10);
  await c.frame();
  const renamed = edit(c.draft, { name: "Crossing" });
  await c.replace(renamed);
  c.wheel(-200, 20);
  await c.frame();
  assert.equal(undo(c.draft).scene, renamed.scene);

  const beforeSwitch = c.draft.scene;
  await c.changeMode(false);
  await c.changeMode(true);
  c.wheel(-200, 30);
  await c.frame();
  assert.equal(undo(c.draft).scene, beforeSwitch);
});

test("blocked arrow movements never create undo entries or live updates", async (t) => {
  const c = await mountCanvas(t, true);
  const map = { ...c.draft.scene.items[0], view: { center: [0, 0], zoom: 1 } };
  await c.replace(openDraft({ ...c.draft.scene, items: [map] }));
  c.key("ArrowRight");
  c.key("ArrowDown");
  await c.changeMode(false);
  c.key("ArrowLeft");
  c.key("ArrowRight", { altKey: true });
  assert.deepEqual(c.updates, []);
  c.key("ArrowLeft", { altKey: true });
  assert.deepEqual(c.draft.scene.items[0].rect, [0, 0, 0.99, 1]);
  assert.equal(c.draft.past.length, 1);
});

test("switching canvas mode retires queued gestures without editing the scene", async (t) => {
  const c = await mountCanvas(t, true);
  const frame = { ...c.draft.scene.items[0], rect: [0, 0, 0.5, 0.5] };
  const initial = openDraft({ ...c.draft.scene, items: [frame] });
  await c.replace(initial);
  assert.equal(c.wheel(-100, 10), true);
  await c.changeMode(false);
  await c.frame();
  assert.equal(c.draft, initial);
  assert.equal(c.wheel(-100, 50), false);
  c.pointer("Down", 200);
  c.pointer("Move", 300);
  await c.changeMode(true);
  c.pointer("Up", 400);
  await c.frame();
  assert.equal(c.draft, initial);
  await c.changeMode(false);
  c.pointer("Down", 200);
  c.pointer("Up", 400);
  assert.deepEqual(c.draft.scene.items[0].rect, [0.25, 0, 0.5, 0.5]);
  assert.equal(c.draft.scene.items[0].view, undefined);
});

test("interacting with a map pans without moving its scene frame", async (t) => {
  const c = await mountCanvas(t, true);
  c.pointer("Down", 200);
  c.pointer("Move", 300);
  await c.frame();
  c.pointer("Up", 400);
  assert.deepEqual(c.moving, [true, false]);
  const [map] = c.draft.scene.items;
  assert.deepEqual(map.rect, [0, 0, 1, 1]);
  assert.deepEqual(map.view, { center: [0.25, 0.5], zoom: 1 });
});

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
