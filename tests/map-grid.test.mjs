import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const map = await loadModule("/src/features/map/map-model.ts");

test("a map without a usable grid has none", () => {
  assert.equal(map.readMap({}).grid, null);
  for (const grid of [null, "70", [], {}, { size: "70" }, { size: 4 }])
    assert.equal(map.readMap({ grid }).grid, null);
});

test("a saved grid keeps its cell size and wraps its offset into one cell", () => {
  assert.deepEqual(map.readMap({ grid: { size: 70 } }).grid, {
    size: 70,
    offsetX: 0,
    offsetY: 0,
    color: "#000000",
  });
  assert.deepEqual(
    map.readMap({
      grid: { size: 50, offsetX: 120, offsetY: -10, color: "#fff" },
    }).grid,
    { size: 50, offsetX: 20, offsetY: 40, color: "#ffffff" },
  );
});

test("grid lines start at the offset and stay inside the image", () => {
  const grid = { size: 50, offsetX: 20, offsetY: 0, color: "#000000" };
  assert.deepEqual(map.gridLines(grid, 200, 100), {
    xs: [20, 70, 120, 170],
    ys: [0, 50, 100],
  });
});

test("a cell size far too small for the image draws nothing", () => {
  const grid = { size: 8, offsetX: 0, offsetY: 0, color: "#000000" };
  assert.equal(map.gridLines(grid, 8000, 8000), null);
  assert.notEqual(map.gridLines({ ...grid, size: 70 }, 8000, 8000), null);
});
