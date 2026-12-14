import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const map = await loadModule("/src/features/map/map-model.ts");

test("map tools use the same image coordinates regardless of zoom, with calibrated lengths and areas", () => {
  const width = 1024,
    height = 512;
  const triangle = [
    { x: 20, y: 30 },
    { x: 23, y: 30 },
    { x: 23, y: 34 },
  ];
  for (const zoom of [-3, 0, 2, 3.5]) {
    for (const p of [...triangle, { x: 0, y: 0 }, { x: width, y: height }]) {
      const [lat, lng] = map.toMapPoint(height, p);
      const scale = 2 ** zoom;
      assert.deepEqual(
        map.fromMapPoint(height, {
          lat: (lat * scale) / scale,
          lng: (lng * scale) / scale,
        }),
        p,
      );
    }
  }
  assert.equal(map.fitZoom("contain", 512, 512, width, height), -1);
  assert.equal(map.fitZoom("cover", 512, 512, width, height), 0);
  const scale = { distance: 5, pixels: 10, unit: "miles" };
  assert.equal(map.pathPixelLength(triangle), 7);
  assert.equal(map.toDistance(7, scale), 3.5);
  assert.equal(map.polygonPixelArea(triangle), 6);
  assert.equal(map.toArea(6, scale), 1.5);
  assert.equal(map.polygonPixelArea([...triangle].reverse()), 6);
});

test("map edits retain audience restrictions, IDs and linked territory captions", () => {
  const points = [
    { x: -2, y: 9 },
    { x: 5, y: 10 },
    { x: 10, y: 3 },
  ];
  const input = {
    pins: [{ id: "gate", x: 5, y: 3, shared: true, audience: ["mira"] }],
    routes: [
      { id: "east", points, shared: true, audience: null, notes: "private" },
      { id: "west", points, shared: true, element: "town" },
    ],
    territories: [
      {
        id: "woods",
        points,
        shared: true,
        audience: ["mira"],
        element: "county",
        name: "",
      },
    ],
  };
  const data = map.readMap(input);
  assert.deepEqual(data.pins[0].audience, ["mira"]);
  assert.equal(data.routes[0].audience, null);
  assert.equal(data.routes[0].notes, "private");
  assert.equal(data.routes[1].color, "#7dd3fc");
  assert.deepEqual(data.routes[1].points, points);
  assert.deepEqual(data.territories[0].audience, ["mira"]);
  assert.deepEqual(map.mapLinks(data), ["town", "county"]);
  assert.equal(
    map.territoryName(data.territories[0], { id: "county", name: "Forest" }),
    "Forest",
  );
});

test("map edits change only the requested raw fields and preserve invalid rows", () => {
  const points = [
    { x: 1, y: 2, height: 5 },
    { x: "broken", y: 4 },
    { x: 4, y: 6 },
  ];
  const guarded = {
    id: "road",
    points,
    shared: true,
    element: "",
    audience: ["gm"],
    notes: "draft",
  };
  const page = {
    routes: [false, guarded, { id: "other", points }],
    territories: [{ id: "woods", element: 42, points, shared: true }],
    pins: [null, { x: 0, y: 1, label: "Gate", local: 1 }, { id: "bad", x: 4 }],
  };
  const edit = (group, id, patch) => map.editMark(page, { group, id, patch });
  assert.deepEqual(edit("routes", "other", { name: "West" }), {
    routes: [false, guarded, { id: "other", points, name: "West" }],
  });
  assert.deepEqual(edit("routes", "road", { shared: false }).routes[1], {
    ...guarded,
    shared: false,
  });
  assert.deepEqual(edit("territories", "woods", { color: "#abcdef" }), {
    territories: [{ ...page.territories[0], color: "#abcdef" }],
  });
  assert.deepEqual(edit("routes", "other", null), { routes: [false, guarded] });
  const id = map.readMap(page).pins[0].id;
  assert.equal(map.readMap(page).pins[0].id, id);
  assert.deepEqual(edit("pins", id, { x: 8 }).pins, [
    null,
    { ...page.pins[1], id, x: 8 },
    page.pins[2],
  ]);
  const added = { id: "added", x: 1, y: 3 };
  assert.deepEqual(map.editMark(page, { group: "pins", add: added }), {
    pins: [...page.pins, added],
  });
  assert.equal(edit("pins", "deleted", { shared: true }), null);
  assert.equal(
    map.editMark({ pins: "future format" }, { group: "pins", add: added }),
    null,
  );
  assert.equal(
    map.editMark(
      { routes: [guarded, guarded] },
      { group: "routes", id: "road", patch: null },
    ),
    null,
  );
  assert.equal(page.pins[1].id, undefined);
  assert.equal(page.routes[1].shared, true);
});

test("map display uses palette positions for invalid colours without rewriting the file", () => {
  const raw = {
    routes: [{}, { id: "r", color: "url(secret)" }],
    pins: [{ x: 8, y: 4, color: "#F08" }],
  };
  const data = map.readMap(raw);
  assert.equal(data.routes[1].color, map.routeColor(1));
  assert.equal(data.pins[0].color, "#FF0088");
  assert.equal(raw.routes[1].color, "url(secret)");
});

const [drawing, model, scenes] = await loadModule([
  "/src/features/map/fog-drawing.ts",
  "/src/features/map/fog-model.ts",
  "/src/features/scenes/model.ts",
]);
const rect = (l, t, r, b) => [
  [l, t],
  [r, t],
  [r, b],
  [l, b],
];
const apply = (regions, points, op = "reveal", r = null) =>
  drawing.editRegions(regions, points, op, r, 100, 80);
const area = (region) =>
  map.polygonPixelArea(region.outer.map(([x, y]) => ({ x, y }))) -
  region.holes.reduce(
    (total, hole) =>
      total + map.polygonPixelArea(hole.map(([x, y]) => ({ x, y }))),
    0,
  );

test("fog merges overlapping strokes, clips to artwork and keeps holes and disjoint areas", () => {
  const all = apply([], rect(-20, -10, 130, 90));
  assert.equal(area(all[0]), 8000);
  const left = apply([], rect(0, 0, 25, 70));
  const expanded = apply(left, rect(20, 0, 50, 70));
  assert.equal(expanded.length, 1);
  assert.equal(area(expanded[0]), 3500);
  const hidden = apply(expanded, rect(5, 10, 45, 60), "cover");
  assert.equal(hidden[0].holes.length, 1);
  assert.equal(area(hidden[0]), 1500);
  assert.equal(drawing.outline(hidden[0]).split("M").length, 3);
  const island = apply(hidden, rect(10, 25, 25, 45));
  assert.equal(island.length, 2);
  assert.equal(
    island.map(area).reduce((x, y) => x + y),
    1800,
  );
  assert.deepEqual(apply(island, rect(0, 0, 100, 80), "cover"), []);
  assert.equal(
    apply(hidden, [
      [3, 4],
      [4, 6],
    ]),
    hidden,
  );
});

test("fog brush connects skipped points, handles a single tap and has bounded undo/redo", () => {
  const band = apply(
    [],
    [
      [10, 40],
      [90, 40],
    ],
    "reveal",
    5,
  );
  assert.equal(band.length, 1);
  assert.ok(area(band[0]) > 870);
  const tap = apply(band, [[50, 40]], "cover", 2);
  assert.equal(tap[0].holes.length, 1);
  let history = drawing.change(drawing.historyOf(band), tap);
  assert.equal(drawing.redo(drawing.undo(history)).current, tap);
  assert.equal(drawing.undo(history).current, band);
  assert.equal(drawing.change(drawing.undo(history), []).future.length, 0);
  for (let i = 0; i < 100; i++)
    history = drawing.change(history, i % 2 ? tap : band);
  assert.equal(history.past.length, 40);
  assert.throws(
    () => apply([], Array(1025).fill([5, 5]), "reveal", 5),
    /shorter/,
  );
});

test("only valid published protected maps enter the scene catalog, never as handouts or portraits", () => {
  const page = {
    id: "map",
    type: "map",
    name: "Shore",
    shared: false,
    image: "assets/maps/shore.png",
    portrait: "p.png",
    links: [],
    fog: {
      version: 1,
      published: true,
      imageDigest: "b".repeat(64),
      revealed: [],
    },
  };
  const visible = (element) => scenes.catalog([element], []);
  assert.equal(map.readMap(page).fog.published, true);
  assert.equal(model.published(page), true);
  assert.equal(visible(page).map[0].available, true);
  assert.equal(visible(page).handout[0].available, false);
  assert.equal(visible(page).portrait[0].available, false);
  assert.equal(visible({ ...page, audience: ["Ria"] }).map[0].available, false);
  for (const data of [
    { ...page, shared: true },
    { ...page, type: "location" },
    { ...page, fog: null },
    { ...page, fog: { ...page.fog, version: 2 } },
    { ...page, fog: { ...page.fog, published: false } },
  ]) {
    assert.equal(model.published(data), false);
  }
  assert.equal(model.published({ shared: true }), true);
});
