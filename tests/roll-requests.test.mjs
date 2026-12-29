import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseDice } from "../src/lib/dice.js";
import { loadModule } from "./load-module.mjs";

const [encounters, sheets, rollModel] = await loadModule([
  "/src/features/encounters/encounter-model.ts",
  "/src/features/templates/dnd5e-model.ts",
  "/src/features/rolls/roll-model.ts",
]);
const { readEncounter, rollFits, rollForTheRest, putInRolls } = encounters;
const read = (name) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

const fight = (over) =>
  readEncounter({
    status: "planned",
    combatants: [
      { id: "ayla", element: "ayla", name: "Ayla" },
      { id: "borin", element: "borin", name: "Borin", initiative: 11 },
      { id: "goblin", element: "gob", name: "Goblin", initiativeBonus: 2 },
      { id: "guard", name: "Guard" },
      { id: "boss", element: "boss", name: "Boss", initiative: 0 },
      { id: "smith", element: "smith", name: "Smith" },
      { id: "wolf", element: "wolf", name: "Wolf" },
    ],
    ...over,
  });
const pages = [
  { id: "ayla", type: "character", role: "pc" },
  { id: "gob", type: "creature" },
  { id: "smith", type: "character", role: "npc" },
  { id: "wolf", type: "character", role: "npc", sheet: { owner: "Ana" } },
];
const values = (data) =>
  Object.fromEntries(data.combatants.map((c) => [c.id, c.initiative]));

test("rolling for the rest leaves players and filled rows alone", () => {
  const data = fight();
  const next = rollForTheRest(data, pages, () => 10);
  assert.deepEqual(values(next), {
    ayla: null,
    borin: 11,
    goblin: 12,
    guard: 10,
    boss: 0,
    smith: 10,
    wolf: null,
  });
  assert.deepEqual(
    next.combatants.map((c) => c.id),
    data.combatants.map((c) => c.id),
  );
  assert.equal(rollForTheRest(next, pages), next, "nothing left to roll");
  for (const c of rollForTheRest(data, pages).combatants)
    if (c.id === "guard") assert.ok(c.initiative >= 1 && c.initiative <= 20);
});

test("using rolls keeps what the GM typed and whose turn it is", () => {
  const data = fight({ status: "running", round: 2, turn: 1 });
  const rolls = [
    { row: "ayla", had: null, total: 15 },
    { row: "borin", had: 9, total: 20 },
    { row: "deleted", had: null, total: 30 },
  ];
  assert.deepEqual(
    rolls.map((r) => rollFits(data, r)),
    [true, false, false],
  );
  const next = putInRolls(data, rolls);
  assert.equal(values(next).ayla, 15);
  assert.equal(values(next).borin, 11, "typed since asking");
  assert.equal(next.combatants[0].id, "ayla");
  assert.equal(next.combatants[next.turn].id, "borin");
  assert.equal(putInRolls(data, rolls.slice(1)), data, "nothing to save");
});

test("a row's roll is found until it is used, in its own encounter", () => {
  const target = (row, over) => ({ id: "t-" + row, row, used: false, ...over });
  const requests = [
    { id: "a", encounter: "gate", targets: [target("x"), target("y")] },
    { id: "b", encounter: "gate", targets: [target("z", { used: true })] },
    { id: "c", encounter: "other", targets: [target("w")] },
    { id: "d", encounter: null, targets: [target(null)] },
  ];
  const rows = rollModel.rowRolls(requests, "gate");
  assert.deepEqual([...rows.keys()], ["x", "y"]);
  assert.equal(rows.get("y").request, "a");
  assert.equal(rollModel.rowRolls(null, "gate").size, 0);
});

test("a roll closed without an answer is neither waiting nor in", () => {
  const { isOpen, progress } = rollModel;
  const waiting = { result: null, gone: false };
  const lost = { result: null, gone: true };
  const inside = { result: { total: 9 }, gone: false };
  const kept = { result: { total: 9 }, gone: true };
  assert.deepEqual([waiting, lost, inside, kept].map(isOpen), [
    true,
    false,
    true,
    true,
  ]);
  assert.equal(progress([inside, kept]), "Every roll is in.");
  assert.equal(progress([inside, waiting]), "Waiting for 1 of 2 rolls.");
  assert.equal(progress([inside, lost]), "1 roll can’t be answered.");
  assert.equal(
    progress([waiting, lost, lost]),
    "Waiting for 1 of 3 rolls. 2 rolls can’t be answered.",
  );
});

test("the GM reads how each result came about", () => {
  const note = (over) =>
    rollModel.targetNote({ name: "Ayla", ready: true, gone: false, ...over });
  assert.equal(note({ result: null }), "waiting");
  assert.match(note({ result: null, ready: false }), /Ayla’s app needs/);
  assert.match(note({ result: null, gone: true }), /no longer/);
  const result = { total: 9, typed: true };
  assert.equal(note({ result }), "typed");
  assert.match(note({ result, gone: true }), /^typed, no longer theirs/);
  assert.equal(
    note({ result: { total: 9, typed: false, rolls: [6], modifier: 3 } }),
    "rolled in the app: 6 + 3",
  );
});

test("the app reads dice as the host does", () => {
  const cases = read("./dice-cases.json");
  for (const { text, short, ...expected } of cases.valid) {
    const { count, sides, modifier, text: found } = parseDice(text);
    assert.deepEqual({ count, sides, modifier }, expected, text);
    assert.equal(found, short);
  }
  for (const text of cases.invalid) assert.equal(parseDice(text), null, text);
});

test("cards start with the modifiers the sheet shows", () => {
  const { sheet: raw, rolls } = read("./roll-modifiers.json");
  const sheet = sheets.readSheet5e(raw);
  const expected = new Map(rolls);
  for (const skill of sheets.SKILLS) {
    if (expected.has(skill.label))
      assert.equal(
        sheets.skillBonus(sheet, skill),
        expected.get(skill.label),
        skill.label,
      );
  }
  assert.equal(
    sheets.modifier(sheet.abilities.dex),
    expected.get("Initiative"),
  );
});
