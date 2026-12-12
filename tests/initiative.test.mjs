import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { removeCombatant } = await loadModule(
  "/src/features/encounters/encounter-model.ts",
);
const encounter = {
  status: "running",
  turn: 2,
  round: 1,
  combatants: ["A", "B", "C"].map((id) => ({ id, down: false })),
};
test("removing the last active row wraps and skips down combatants", () => {
  const next = removeCombatant(encounter, "C");
  assert.equal(next.round, 2);
  assert.equal(next.combatants[next.turn].id, "A");
  const skip = removeCombatant(
    {
      ...encounter,
      combatants: encounter.combatants.map((c) => ({
        ...c,
        down: c.id === "A",
      })),
    },
    "C",
  );
  assert.equal(skip.round, 2);
  assert.equal(skip.combatants[skip.turn].id, "B");
});
test("removing another combatant preserves a turn and an empty list cannot advance", () => {
  const next = removeCombatant(encounter, "B");
  assert.equal(next.round, 1);
  assert.equal(next.combatants[next.turn].id, "C");
  const last = removeCombatant(
    { ...encounter, turn: 0, combatants: [{ id: "A" }] },
    "A",
  );
  assert.equal(last.round, 1);
  assert.equal(last.turn, 0);
});
