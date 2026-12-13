import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { inventoryWeight } = await loadModule(
  "/src/features/templates/dnd5e-model.ts",
);
test("empty inventory rows weigh nothing", () => {
  const rope = { weight: "10", qty: 0 };
  assert.deepEqual(
    [2, 1, 0].map((qty) => inventoryWeight([{ ...rope, qty }])),
    [20, 10, 0],
  );
  assert.equal(
    inventoryWeight([rope, { weight: "1.5", qty: 2 }, { weight: "", qty: 3 }]),
    3,
  );
});
