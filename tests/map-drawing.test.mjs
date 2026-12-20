import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const [drawing, mapModel] = await loadModule([
  "/src/features/map/drawing-model.ts",
  "/src/features/map/map-model.ts",
]);

const grid = { size: 70, offsetX: 10, offsetY: 0, color: "#000000" };
const wall = {
  id: "w1",
  kind: "wall",
  points: [
    { x: 70, y: 70 },
    { x: 350, y: 70 },
    { x: 350, y: 280.5 },
  ],
  color: "#2b2b2b",
  width: 8,
  fill: false,
  hidden: false,
};

test("points are one line of text and nothing else is a point", () => {
  assert.equal(drawing.formatPoints(wall.points), "70,70 350,70 350,280.5");
  assert.deepEqual(
    drawing.parsePoints(" 70,70  350,70\n350,280.5 "),
    wall.points,
  );
  assert.deepEqual(drawing.parsePoints("-5,0.25"), [{ x: -5, y: 0.25 }]);
  for (const bad of ["70", "70,70,70", "70,", "a,b", "1,2 the vault", "1,NaN"])
    assert.equal(drawing.parsePoints(bad), null, bad);
  // Only what the table reads too (`coordinate` in drawing.rs): no
  // exponents, hex, signs, bare dots, infinities or other white space.
  for (const bad of [
    "0,1e2",
    "0,+5",
    "0,.5",
    "0,5.",
    "0,0x10",
    "0,Infinity",
    "0,inf",
    "0,1000001",
    "0,0\u00a05,10",
    "0,1_0",
  ])
    assert.equal(drawing.parsePoints(bad), null, bad);
  // Nothing the editor writes needs a form the table refuses.
  assert.equal(
    drawing.formatPoints([
      { x: 1e-9, y: -0 },
      { x: 1 / 3, y: 123456.789 },
    ]),
    "0,0 0.33,123456.79",
  );
  assert.equal(drawing.parsePoints([{ x: 1, y: 2 }]), null);
});

test("a drawing reads back exactly as it was saved", () => {
  const room = {
    ...wall,
    id: "r1",
    kind: "rect",
    points: wall.points.slice(0, 2),
    fill: true,
  };
  const secret = { ...wall, id: "s1", hidden: true };
  const rows = [wall, room, secret].map(drawing.drawingRow);
  assert.deepEqual(rows[0], {
    id: "w1",
    kind: "wall",
    points: "70,70 350,70 350,280.5",
    color: "#2b2b2b",
    width: 8,
  });
  assert.equal(rows[1].fill, true);
  assert.equal(rows[2].hidden, true);
  assert.deepEqual(drawing.readDrawings(rows), [wall, room, secret]);
  // The map's display model carries them, and YAML's JSON twin keeps them.
  const map = mapModel.readMap(JSON.parse(JSON.stringify({ drawings: rows })));
  assert.deepEqual(map.drawings, [wall, room, secret]);
});

test("rows that cannot be drawn are skipped and odd fields fall back", () => {
  const read = drawing.readDrawings([
    "a note",
    { kind: "wall", points: "0,0" },
    { kind: "rect", points: "0,0 1,1 2,2" },
    { kind: "area", points: "0,0 1,1" },
    { kind: "trap", points: "0,0 1,1" },
    {
      kind: "stroke",
      points: "0,0 10,10",
      color: "red",
      width: 9000,
      fill: true,
      hidden: "yes",
    },
  ]);
  assert.equal(read.length, 1);
  assert.deepEqual(
    { ...read[0], points: null },
    {
      id: "#5",
      kind: "stroke",
      points: null,
      color: "#2b2b2b",
      width: 400,
      // A line cannot be filled, and anything but false hides a row.
      fill: false,
      hidden: true,
    },
  );
  assert.deepEqual(drawing.readDrawings("nothing"), []);
});

test("editing keeps the rows it does not touch as they are on disk", () => {
  const kept = { id: "old", kind: "spiral", points: "?", gm: "my own note" };
  const map = {
    drawings: [
      kept,
      drawing.drawingRow(wall),
      { kind: "wall", points: "0,0 9,9" },
    ],
  };
  const added = drawing.editDrawings(map, { add: { ...wall, id: "new" } });
  assert.equal(added.drawings.length, 4);
  assert.equal(added.drawings[0], kept);
  assert.equal(added.drawings[3].id, "new");

  const removed = drawing.editDrawings(map, { remove: "w1" });
  assert.deepEqual(removed.drawings, [kept, map.drawings[2]]);
  // A row written by hand without an id is erased by its place.
  assert.deepEqual(drawing.editDrawings(map, { remove: "#2" }).drawings, [
    kept,
    map.drawings[1],
  ]);
  assert.equal(drawing.editDrawings(map, { remove: "gone" }), null);

  assert.deepEqual(drawing.editDrawings(map, { clear: true }).drawings, []);
  assert.equal(drawing.editDrawings({}, { clear: true }), null);
  assert.deepEqual(drawing.editDrawings({}, { add: wall }).drawings, [
    drawing.drawingRow(wall),
  ]);
  // A field that is not a list is never edited, and never overwritten.
  const odd = { drawings: "notes" };
  assert.equal(drawing.drawingsUnreadable(odd), true);
  assert.equal(drawing.drawingsUnreadable(map), false);
  assert.equal(drawing.drawingsUnreadable({}), false);
  for (const edit of [{ add: wall }, { clear: true }, { remove: "w1" }])
    assert.equal(drawing.editDrawings(odd, edit), null);
});

test("every edit comes with the edit that takes it back", () => {
  const kept = { id: "old", kind: "spiral", points: "?", gm: "my own note" };
  const map = { drawings: [kept, drawing.drawingRow(wall), { kind: "wall" }] };
  const apply = (rows, edit) => drawing.editDrawings({ drawings: rows }, edit);

  // Drawing is undone by removing that drawing, wherever it now is.
  const added = apply(map.drawings, { add: { ...wall, id: "new" } });
  assert.deepEqual(added.undo, { remove: "new" });
  assert.deepEqual(apply(added.drawings, added.undo).drawings, map.drawings);

  // An erased row comes back in its place, exactly as it was on disk.
  const erased = apply(map.drawings, { remove: "old" });
  const back = apply(erased.drawings, erased.undo);
  assert.deepEqual(back.drawings, map.drawings);
  assert.equal(back.drawings[0], kept);

  // So does everything a clear removed.
  const cleared = apply(map.drawings, { clear: true });
  assert.deepEqual(
    apply(cleared.drawings, cleared.undo).drawings,
    map.drawings,
  );

  // A place that no longer exists puts the row at the end.
  assert.deepEqual(
    apply([map.drawings[1]], { restore: [kept], at: 9 }).drawings,
    [map.drawings[1], kept],
  );
  assert.equal(apply(map.drawings, { restore: [], at: 0 }), null);
});

test("the GM is told when players are sent fewer drawings than meant", () => {
  const dot = (hidden) => ({ ...wall, points: [wall.points[0]], hidden });
  const few = [dot(false), dot(true), dot(false)];
  assert.deepEqual(drawing.playersReceive(few), { sent: 2, meant: 2 });
  // The table carries 2,000 shapes; GM-only ones do not count.
  const many = [...Array(2001).fill(dot(false)), ...Array(50).fill(dot(true))];
  assert.deepEqual(drawing.playersReceive(many), { sent: 2000, meant: 2001 });
  assert.deepEqual(drawing.playersReceive(many.slice(1)), {
    sent: 2000,
    meant: 2000,
  });
  // And 40,000 points, stopping at the first drawing that does not fit.
  const long = { ...wall, points: Array(30_000).fill(wall.points[0]) };
  assert.deepEqual(drawing.playersReceive([long, long, dot(false)]), {
    sent: 1,
    meant: 3,
  });
});

test("points snap to the corners, edges and centres of the grid", () => {
  assert.deepEqual(drawing.snapToGrid(grid, { x: 82, y: 4 }), { x: 80, y: 0 });
  assert.deepEqual(drawing.snapToGrid(grid, { x: 40, y: 30 }), {
    x: 45,
    y: 35,
  });
  assert.deepEqual(drawing.snapToGrid(grid, { x: 2, y: 68 }), { x: 10, y: 70 });
  assert.deepEqual(drawing.snapToGrid(grid, { x: -20, y: -40 }), {
    x: -25,
    y: -35,
  });
  // A grid of an odd size still snaps to exact halves.
  const odd = { size: 25, offsetX: 0, offsetY: 0 };
  assert.deepEqual(drawing.snapToGrid(odd, { x: 13, y: 36 }), {
    x: 12.5,
    y: 37.5,
  });
});

test("a freehand stroke loses the points that add nothing", () => {
  const line = Array.from({ length: 50 }, (_, i) => ({
    x: i * 2,
    y: i % 2 ? 0.4 : 0,
  }));
  assert.deepEqual(drawing.simplifyStroke(line, 1), [line[0], line[49]]);
  const corner = [
    { x: 0, y: 0 },
    { x: 50, y: 1 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
    { x: 100, y: 100 },
  ];
  assert.deepEqual(drawing.simplifyStroke(corner, 2), [
    corner[0],
    corner[2],
    corner[4],
  ]);
  for (const p of corner)
    assert.ok(
      drawing.hitsDrawing(
        { ...wall, points: drawing.simplifyStroke(corner, 2), width: 0 },
        p,
        2,
      ),
    );
  assert.deepEqual(
    drawing.withoutRepeats([
      corner[0],
      corner[0],
      corner[1],
      corner[1],
      corner[0],
    ]),
    [corner[0], corner[1], corner[0]],
  );
});

test("the eraser finds the drawing under a click, topmost first", () => {
  const line = {
    ...wall,
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    width: 10,
  };
  assert.ok(drawing.hitsDrawing(line, { x: 50, y: 5 }, 0));
  assert.ok(drawing.hitsDrawing(line, { x: 50, y: 8 }, 3));
  assert.ok(!drawing.hitsDrawing(line, { x: 50, y: 9 }, 3));
  assert.ok(!drawing.hitsDrawing(line, { x: 120, y: 0 }, 3));

  const room = {
    ...wall,
    id: "room",
    kind: "rect",
    points: [
      { x: 100, y: 100 },
      { x: 0, y: 0 },
    ],
    width: 2,
  };
  assert.ok(drawing.hitsDrawing(room, { x: 0, y: 50 }, 2), "its outline");
  assert.ok(
    !drawing.hitsDrawing(room, { x: 50, y: 50 }, 2),
    "not its empty middle",
  );
  assert.ok(drawing.hitsDrawing({ ...room, fill: true }, { x: 50, y: 50 }, 2));

  const pool = { ...room, id: "pool", kind: "ellipse" };
  assert.ok(drawing.hitsDrawing(pool, { x: 50, y: 0 }, 2));
  assert.ok(!drawing.hitsDrawing(pool, { x: 50, y: 50 }, 2));
  assert.ok(!drawing.hitsDrawing(pool, { x: 2, y: 2 }, 2), "outside the curve");
  assert.ok(drawing.hitsDrawing({ ...pool, fill: true }, { x: 50, y: 50 }, 2));

  const marsh = {
    ...room,
    id: "marsh",
    kind: "area",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ],
    fill: true,
  };
  assert.ok(drawing.hitsDrawing(marsh, { x: 20, y: 20 }, 0));
  assert.ok(!drawing.hitsDrawing(marsh, { x: 80, y: 80 }, 0));
  assert.ok(
    drawing.hitsDrawing({ ...marsh, fill: false }, { x: 50, y: 50 }, 2),
    "the closing side",
  );

  const filled = { ...room, fill: true };
  assert.equal(drawing.drawingAt([filled, marsh], { x: 20, y: 20 }, 0), marsh);
  assert.equal(drawing.drawingAt([filled, marsh], { x: 90, y: 90 }, 0), filled);
  assert.equal(drawing.drawingAt([filled, marsh], { x: 300, y: 300 }, 5), null);
});

test("a measurement counts squares with diagonals as one", () => {
  const at = (col, row) => ({ x: 10 + col * 70 + 35, y: row * 70 + 35 });
  assert.equal(drawing.squaresBetween(grid, at(0, 0), at(0, 0)), 0);
  assert.equal(drawing.squaresBetween(grid, at(0, 0), at(4, 0)), 4);
  assert.equal(drawing.squaresBetween(grid, at(1, 1), at(4, 6)), 5);
  assert.equal(drawing.squaresBetween(grid, at(-1, 2), at(1, 2)), 2);
});

test("every kind of drawing has one shape for every screen", () => {
  assert.deepEqual(drawing.drawingShape(wall), {
    tag: "polyline",
    attrs: {
      points: "70,70 350,70 350,280.5",
      stroke: "#2b2b2b",
      "stroke-width": 8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      fill: "none",
      "fill-opacity": drawing.FILL_OPACITY,
      "fill-rule": "evenodd",
    },
  });
  const corners = [
    { x: 100, y: 60 },
    { x: 20, y: 20 },
  ];
  const room = drawing.drawingShape({
    ...wall,
    kind: "rect",
    points: corners,
    fill: true,
  });
  assert.equal(room.tag, "rect");
  assert.deepEqual(
    [
      room.attrs.x,
      room.attrs.y,
      room.attrs.width,
      room.attrs.height,
      room.attrs.fill,
    ],
    [20, 20, 80, 40, "#2b2b2b"],
  );
  const pool = drawing.drawingShape({
    ...wall,
    kind: "ellipse",
    points: corners,
  });
  assert.deepEqual(
    [pool.tag, pool.attrs.cx, pool.attrs.cy, pool.attrs.rx, pool.attrs.ry],
    ["ellipse", 60, 40, 40, 20],
  );
  assert.equal(drawing.drawingShape({ ...wall, kind: "area" }).tag, "polygon");
  // The host fills with the same strength (FILL_ALPHA in drawing.rs).
  assert.equal(Math.round(drawing.FILL_OPACITY * 255), 89);
});

test("a blank map is whole squares and small enough to fog later", () => {
  assert.deepEqual(drawing.blankMap(30, 20, 70), { width: 2100, height: 1400 });
  assert.ok(drawing.blankMap(0, 20, 70).error);
  assert.ok(drawing.blankMap(30.5, 20, 70).error);
  assert.ok(drawing.blankMap(30, 20, 4).error);
  assert.ok(drawing.blankMap(200, 20, 70).error, "wider than 8192 px");
  assert.ok(drawing.blankMap(80, 80, 70).error, "more than 16 megapixels");
  assert.equal(drawing.gridColorOn("#e9dfc6"), "#000000");
  assert.equal(drawing.gridColorOn("#2c3038"), "#ffffff");
});
