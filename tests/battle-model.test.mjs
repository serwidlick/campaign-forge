import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const [battle, encounter] = await loadModule([
  "/src/features/battle/battle-model.ts",
  "/src/features/encounters/encounter-model.ts",
]);

const grid = { size: 50, offsetX: 20, offsetY: 10, color: "#000000" };

test("a point belongs to the cell it is in, and a cell knows its square", () => {
  assert.deepEqual(battle.cellAt(grid, { x: 20, y: 10 }), [0, 0]);
  assert.deepEqual(battle.cellAt(grid, { x: 69, y: 59 }), [0, 0]);
  assert.deepEqual(battle.cellAt(grid, { x: 70, y: 60 }), [1, 1]);
  // Left of the offset is the partial column before the first full cell.
  assert.deepEqual(battle.cellAt(grid, { x: 5, y: 5 }), [-1, -1]);
  assert.deepEqual(battle.cellCorner(grid, [2, 1]), { x: 120, y: 60 });
  assert.deepEqual(battle.cellCenter(grid, [2, 1]), { x: 145, y: 85 });
  assert.deepEqual(
    battle.cellAt(grid, battle.cellCenter(grid, [7, 3])),
    [7, 3],
  );
});

test("a token can only stand where its cell's centre is on the image", () => {
  assert.equal(battle.cellOnMap(grid, 200, 100, [0, 0]), true);
  assert.equal(battle.cellOnMap(grid, 200, 100, [3, 1]), true);
  assert.equal(battle.cellOnMap(grid, 200, 100, [4, 0]), false);
  assert.equal(battle.cellOnMap(grid, 200, 100, [0, 2]), false);
  assert.equal(battle.cellOnMap(grid, 200, 100, [-1, 0]), false);
});

test("tokens placed one after another take the nearest empty cells", () => {
  const taken = [];
  for (let i = 0; i < 8; i++) {
    const cell = battle.freeCellNear(grid, 200, 100, [1, 0], taken);
    assert.ok(cell, "the map has eight cells");
    assert.ok(battle.cellOnMap(grid, 200, 100, cell));
    assert.ok(!taken.some(([c, r]) => c === cell[0] && r === cell[1]));
    taken.push(cell);
  }
  assert.deepEqual(taken[0], [1, 0]);
  assert.equal(battle.freeCellNear(grid, 200, 100, [1, 0], taken), null);
});

const fight = (extra = {}) =>
  encounter.readEncounter({
    status: "running",
    round: 1,
    turn: 0,
    combatants: [
      { id: "a", name: "Ayla", initiative: 15, pos: [2, 3] },
      { id: "b", name: "Bram", initiative: 15 },
      { id: "c", name: "Goblin", initiative: 9, pos: [1.5, 2] },
      { id: "d", name: "Ogre", initiative: 15, down: true },
    ],
    ...extra,
  });

test("an encounter reads its battle map and only whole-cell positions", () => {
  const data = fight({ battle: { map: "map-1" } });
  assert.deepEqual(data.battle, { map: "map-1" });
  assert.deepEqual(data.combatants[0].pos, [2, 3]);
  assert.equal("pos" in data.combatants[1], false);
  assert.equal("pos" in data.combatants[2], false);
  assert.equal(fight().battle, null);
  assert.equal(fight({ battle: { map: "" } }).battle, null);
});

test("placing moves one token and taking it off removes its position", () => {
  const placed = encounter.placeToken(fight(), "b", [4, 4]);
  assert.deepEqual(placed.combatants[1].pos, [4, 4]);
  assert.deepEqual(placed.combatants[0].pos, [2, 3]);
  const off = encounter.placeToken(placed, "a", null);
  assert.equal("pos" in off.combatants[0], false);
  assert.deepEqual(off.combatants[1].pos, [4, 4]);
});

test("changing the battle map clears the board; the same map keeps it", () => {
  const data = fight({ battle: { map: "map-1" } });
  assert.equal(encounter.setBattleMap(data, "map-1"), data);
  const moved = encounter.setBattleMap(data, "map-2");
  assert.deepEqual(moved.battle, { map: "map-2" });
  assert.ok(moved.combatants.every((c) => !("pos" in c)));
  assert.equal(encounter.setBattleMap(data, null).battle, null);
});

test("combatants tied on initiative share the turn, unless they are down", () => {
  assert.deepEqual([...encounter.actingNow(fight())].sort(), ["a", "b"]);
  assert.deepEqual([...encounter.actingNow(fight({ turn: 2 }))], ["c"]);
  assert.equal(encounter.actingNow(fight({ status: "planned" })).size, 0);
  const blank = encounter.readEncounter({
    status: "running",
    combatants: [
      { id: "x", name: "X" },
      { id: "y", name: "Y" },
    ],
  });
  assert.deepEqual([...encounter.actingNow(blank)], ["x"]);
});
