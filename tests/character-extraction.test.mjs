import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const [draft, review, rolls] = await loadModule([
  "/src/features/import/character-draft.ts",
  "/src/features/import/character-review.ts",
  "/src/lib/sheet-5e.js",
]);
const { extractRows, pageEvidence } = draft;
const rows = (name, value) => extractRows([{ name, value, page: 1 }]).rows;
const values = (name, value) => rows(name, value).map((r) => r.values);
const glyph = (text, x, y, width = 65) => ({ text, x, y, width, height: 10 });
const widget = (name, value, x, y, width = 100, height = 12) => ({
  page: 1,
  name,
  value,
  x,
  y,
  width,
  height,
});

test("a maximum without used counts remains reviewable, including pact and printed slots", () => {
  for (const label of ["Spell Slots", "Pact", "Pact Magic"]) {
    for (const text of ["Level 1: 3", "1: 3", "1st: 3", "1st level: 3"]) {
      assert.deepEqual(values(label, text), [["1", "3", ""]]);
    }
    assert.deepEqual(values(label, "2: 0"), [["2", "0", "0"]]);
    assert.deepEqual(values(label, "1: 3 used 2"), [["1", "3", "2"]]);
  }
  const input = pageEvidence(
    1,
    [
      glyph("Spell slots", 10, 20),
      glyph("Level 1: 3", 10, 40),
      glyph("2nd: 0", 10, 55),
    ],
    [],
  );
  const { rows: printed } = extractRows(input);
  assert.deepEqual(
    printed.map((r) => [r.key, ...r.values]),
    [
      ["slots", "1", "3", ""],
      ["slots", "2", "0", "0"],
    ],
  );
  const result = review.reviewCharacter(printed, null);
  assert.ok(result.comparisons.get(printed[0].id).error);
  assert.equal(result.comparisons.get(printed[1].id).error, undefined);
});

test("class separators after a subclass preserve class order and clipped levels require correction", () => {
  for (const text of [
    "Druid 2 (Circle of the Moon), Barbarian 1",
    "Druid (Circle of the Moon) 2, Barbarian 1",
    "Druid 2 (Circle of the Moon) Barbarian 1",
    "Druid (Circle of the Moon) level 2 / Barbarian 1",
  ]) {
    assert.deepEqual(values("ClassLevel", text), [
      ["Druid", "2", "Circle of the Moon"],
      ["Barbarian", "1", ""],
    ]);
  }
  assert.deepEqual(values("ClassLevel", "Druid 2 Barbarian 1"), [
    ["Druid", "2", ""],
    ["Barbarian", "1", ""],
  ]);
  for (const text of [
    "Druid 2 (Moon), Bar…",
    "Druid 2Barbarian 1",
    "Druid 2 (Cir…",
  ]) {
    assert.ok(rows("ClassLevel", text).some((r) => r.warning && !r.values[1]));
  }
});

test("form appearances suppress only the same physical occurrence, including split runs and inline labels", () => {
  const kit = widget("ItemName1", "Mess Kit", 10, 25);
  const input = pageEvidence(
    1,
    [
      glyph("Equipment", 10, 15),
      glyph("Mess", 12, 35, 26),
      glyph("Kit", 40, 35),
      glyph("Mess Kit", 12, 49),
      glyph("Flute", 12, 65),
      glyph("Inventory: Staff", 12, 80, 125),
      glyph("Languages", 225, 15),
      glyph("Druidic", 225, 35),
    ],
    [
      kit,
      kit,
      widget("ToolProficiencies", "Flute", 225, 55),
      widget("Equipment", "Staff", 90, 72),
      widget("Features", "Druidic", 225, 82),
    ],
  );
  const { rows: imported } = extractRows(input);
  const names = (key) =>
    imported
      .filter((r) => r.key === key)
      .map((r) => r.values[0])
      .sort();
  assert.deepEqual(names("inventory"), [
    "Flute",
    "Mess Kit",
    "Mess Kit",
    "Staff",
  ]);
  assert.deepEqual(names("tools"), ["Flute"]);
  assert.deepEqual(names("features"), ["Druidic"]);
  assert.deepEqual(names("languages"), ["Druidic"]);
});

test("a single widget cannot erase two readings or a row whose position is unknown", () => {
  const printed = [
    glyph("Equipment", 10, 15),
    glyph("Mess Kit", 10, 35),
    glyph("Mess Kit", 10, 50),
  ];
  for (const field of [
    widget("ItemName1", "Mess Kit", 10, 20, 110, 40),
    { name: "ItemName1", value: "Mess Kit", page: 1, x: 10, y: 35 },
  ]) {
    const input = pageEvidence(1, printed, [field]);
    assert.equal(extractRows(input).rows.length, 2);
  }
  const input = pageEvidence(1, printed.slice(0, 2), [
    { name: "ItemName1", value: "Mess Kit", page: 1 },
  ]);
  assert.equal(extractRows(input).rows.length, 2);
});

test("dimensions and the x in a name never become multipliers", () => {
  const items = rows(
    "Equipment",
    "Box 2\n50 ft. rope\nRope, hempen (50 feet)\n2 Mess Kits\nTorch x3\nRations (4)\nStaff, Quarterstaff",
  );
  assert.deepEqual(
    items.map((r) => r.values.slice(0, 2)),
    [
      ["Box 2", "1"],
      ["50 ft. rope", "1"],
      ["Rope, hempen (50 feet)", "1"],
      ["Mess Kits", "2"],
      ["Torch", "3"],
      ["Rations", "4"],
      ["Staff", "1"],
      ["Quarterstaff", "1"],
    ],
  );
  assert.ok(items.every((r) => /quantity/.test(r.warning)));
  assert.deepEqual(
    items.map((r) => !!r.assumedQuantity),
    [true, true, true, false, false, false, true, true],
  );
});

test("preserve compound effects and save qualifiers and only roll complete simple healing", () => {
  const effects = rows(
    "Attacks",
    [
      "Mend | | 1d4 + 3 + 1d6 healing",
      "Healing Word | | 1d4 + 3 healing",
      "Thunderwave | DC 13 CON | 2d8 thunder, half on save, push 10 ft.",
      "Push | DC 12 STR | push 10 ft.",
      "Mend II | | heals 1d4 | plus 1d6",
      "Mend III | | 1d4+3 | + 5 healing",
    ].join("\n"),
  );
  const result = review.reviewCharacter(effects, null);
  const [compound, heal, wave, push, split, extra] = result.sheet.actions;
  assert.equal(compound.formula, "1d4 + 3 + 1d6 healing");
  assert.equal(rolls.actionGuide(result.sheet, compound).canRoll, false);
  assert.equal(rolls.actionGuide(result.sheet, split).canRoll, false);
  assert.equal(rolls.actionGuide(result.sheet, extra).canRoll, false);
  assert.equal(rolls.actionGuide(result.sheet, heal).canRoll, true);
  assert.equal(heal.formula, "1d4+3");
  assert.equal(wave.formula, "2d8 thunder, half on save, push 10 ft.");
  assert.equal(push.notes, "push 10 ft.");
});

test("a remaining/maximum ratio does not invent a recovery schedule", () => {
  assert.deepEqual(values("Resources", "Wild Shape 1/2"), [
    ["Wild Shape", "2", "1", ""],
  ]);
});
