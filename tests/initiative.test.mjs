import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const {
  customCombatant,
  patchCombatant,
  readEncounter,
  removeCombatant,
  screenNameMatches,
  showAllOnScreen,
  shownOnScreen,
} = await loadModule("/src/features/encounters/encounter-model.ts");
const encounter = {
  status: "running",
  turn: 2,
  round: 1,
  combatants: ["A", "B", "C"].map((id) => ({ id, down: false })),
};
test("TV visibility always needs explicit consent, even with a screen name", () => {
  const rows = [
    { name: "New" },
    { screenName: "  " },
    { screenName: "Masked rider" },
    { showOnScreen: true, screenName: "Approved alias" },
    { showOnScreen: false, screenName: "Hidden alias" },
    { showOnScreen: true, name: "Guard" },
    { showOnScreen: "true", screenName: "Invalid flag" },
    { screenName: 42 },
  ].map((row, i) => ({ id: String(i), ...row }));
  const data = readEncounter({ combatants: rows });
  assert.deepEqual(data.combatants.map(shownOnScreen), [
    false,
    false,
    false,
    true,
    false,
    true,
    false,
    false,
  ]);
  assert.equal(shownOnScreen(customCombatant("Guard", [])), false);
  const renamed = patchCombatant(data, "2", { name: "Count" });
  assert.equal(renamed.combatants[2].screenName, "Masked rider");
  assert.equal(renamed.combatants[2].showOnScreen, undefined);
});

test("showing everyone keeps aliases and leaves hidden combatants alone", () => {
  const rows = [
    { name: "Guard" },
    { name: "Count", screenName: "Masked rider" },
    { name: "Spy", showOnScreen: false, screenName: "" },
    { name: "Scout", showOnScreen: true, screenName: "Lookout" },
    { name: "Lurker", hidden: true },
    { name: "Ally", audience: ["mira"] },
    { name: "Broken", screenName: 42 },
  ].map((row, i) => ({ id: String(i), ...row }));
  const data = readEncounter({ combatants: rows });
  const all = showAllOnScreen(data, { 2: "Hooded figure" }).combatants;
  assert.deepEqual(
    all.map((c) => [shownOnScreen(c), c.screenName]),
    [
      [true, ""],
      [true, "Masked rider"],
      [true, "Hooded figure"],
      [true, "Lookout"],
      [false, undefined],
      [false, undefined],
      [true, ""],
    ],
  );
  assert.equal(all[3], data.combatants[3]);
});

test("only a page's own name brings its portrait to a screen", async () => {
  // The host reads the same list in table/share/scene/tokens.rs.
  const cases = JSON.parse(
    await readFile(new URL("./screen-names.json", import.meta.url), "utf8"),
  );
  for (const [shown, page, expected] of cases)
    assert.equal(
      screenNameMatches(shown, page),
      expected,
      JSON.stringify([shown, page]),
    );
});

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
