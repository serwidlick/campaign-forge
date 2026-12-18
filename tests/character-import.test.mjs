import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";
const [draft, review, scan, book, api, model, save] = await loadModule([
  "/src/features/import/character-draft.ts",
  "/src/features/import/character-review.ts",
  "/src/features/import/character-scan.ts",
  "/src/features/import/pdf-import.ts",
  "/src/lib/tauri.ts",
  "/src/features/templates/dnd5e-model.ts",
  "/src/features/templates/sheet-save.ts",
]);
const { extractRows, pageEvidence } = draft;
const { reviewCharacter } = review;
const form = (fields, page = 1) =>
  Object.entries(fields).map(([name, value]) => ({ page, name, value }));
const features = [
  "Wild Shape",
  "Unarmored Defense",
  "Wanderer",
  "Lucky",
  "Wild Companion",
  "Druidic",
  "Combat Wild Shape",
  "Ritual Casting",
  "Rage",
  "Armor Proficiency",
  "Beast Shape",
];
const identity = {
  CharacterName: "Briar",
  ClassLevel: "Druid 2 (Circle of the Moon) / Barbarian 1",
  STR: "12",
  DEX: "14",
  CON: "12",
  INT: "10",
  WIS: "16",
  CHA: "8",
};
const spells = [
  "Shillelagh",
  "Guidance",
  "Healing Word",
  "Goodberry",
  "Thunderwave",
  "Find Familiar",
  "Faerie Fire",
  "Entangle",
];
function filled() {
  return extractRows([
    ...form({
      ...identity,
      HPCurrent: "",
      HPMax: "24",
      Speed: "30 ft.",
      Passive: "15",
      Background: "Outlander (Guide)",
      Alignment: "Chaotic Good",
      Perception: "Yes",
      ProficienciesLang:
        "Languages: Common, Druidic, Giant, Sylvan\nArmor: Light armour, Medium armour, Shields\nWeapons: Simple, Martial\nTools: Flute, Herbalism Kit",
      Equipment:
        "Staff\nQuarterstaff\nMess Kit\nMess Kit\nExplorer’s Pack\nBackpack",
      "Wpn Name": "Light Crossbow",
      "Wpn1 AtkBonus": "+3",
      "Wpn1 Damage": "1d8+1",
      "Wpn Name 2": "Quarterstaff",
      "Wpn2 AtkBonus": "+3",
      "Wpn2 Damage": "1d6+2",
      "Wpn Name 3": "Thunderwave",
      "Wpn3 AtkBonus": "DC 13 CON",
      "Wpn3 Damage": "2d8 thunder",
      attacks: "Healing Word | | 1d4+3 healing",
      personalityTraits: "One\nTwo",
      ideals: "Choose freely",
      bonds: "My family",
      flaws: "Pride",
      resources: "Lucky Points 3/3\nWild Shape 2/2\nRage 2/2",
    }),
    ...form({ "Features and traits": features.join("\n") }, 2),
    ...form(
      {
        SpellcastingAbility2: "WIS",
        SpellSaveDC2: "13",
        "SlotsTotal 19": "3",
        "SlotsExpended 19": "0",
        "SlotsTotal 20": "0",
        Spells:
          "Cantrips: Shillelagh, Guidance\n1st level: " +
          spells.slice(2).join(", "),
      },
      3,
    ),
  ]);
}
test("form review covers the complete reported example without inferring the class from features", () => {
  const { rows, unmatched } = filled();
  assert.deepEqual(unmatched, []);
  const result = reviewCharacter(rows, null);
  assert.deepEqual(result.errors, []);
  const s = result.sheet;
  assert.equal(
    model.sheetSummary(s),
    "Level 3 Druid 2 (Circle of the Moon) / Barbarian 1",
  );
  assert.equal(s.abilitiesFinal, true);
  assert.equal(s.speed, "30 ft.");
  assert.deepEqual(s.hp, { max: 24, current: null, temp: null });
  assert.equal(result.passive, 15);
  assert.equal(result.dc, 13);
  assert.equal(s.background, "Outlander (Guide)");
  assert.equal(s.alignment, "Chaotic good");
  assert.equal(s.languages, "Common, Druidic, Giant, Sylvan");
  assert.deepEqual(s.proficiencies, {
    tools: ["Flute", "Herbalism Kit"],
    weapons: ["Simple", "Martial"],
    armor: ["Light armour", "Medium armour", "Shields"],
  });
  assert.deepEqual(
    s.inventory.map((r) => r.name),
    [
      "Staff",
      "Quarterstaff",
      "Mess Kit",
      "Mess Kit",
      "Explorer’s Pack",
      "Backpack",
    ],
  );
  assert.equal(new Set(s.inventory.map((r) => r.id)).size, 6);
  assert.deepEqual(
    s.features.map((r) => r.name),
    features,
  );
  assert.deepEqual(s.personality, {
    traits: "One\nTwo",
    ideals: "Choose freely",
    bonds: "My family",
    flaws: "Pride",
  });
  assert.deepEqual(
    s.spellcasting.spells.map((r) => r.name),
    spells,
  );
  assert.deepEqual(
    s.spellcasting.spells.map((r) => r.level),
    [0, 0, 1, 1, 1, 1, 1, 1],
  );
  assert.ok(s.spellcasting.spells.every((s) => s.prepared === null));
  assert.deepEqual(s.spellcasting.slots, {
    1: { max: 3, used: 0 },
    2: { max: 0, used: 0 },
  });
  assert.equal(s.spellcasting.slotsAuto, false);
  assert.deepEqual(result.auto.slots, { 1: { max: 3, used: 0 } });
  assert.deepEqual(
    s.resources.map((r) => [r.name, r.max - r.used]),
    [
      ["Lucky Points", 3],
      ["Wild Shape", 2],
      ["Rage", 2],
    ],
  );
  const wave = s.actions.find((a) => a.name === "Thunderwave"),
    heal = s.actions.find((a) => a.name === "Healing Word");
  assert.equal(wave.resolution, "save");
  assert.equal(wave.saveAbility, "con");
  assert.equal(wave.dc, 13);
  assert.equal(heal.resolution, "direct");
  assert.equal(heal.effect, "healing");
  assert.equal(heal.formula, "1d4+3");
  assert.equal(heal.spellId, s.spellcasting.spells[2].id);
  assert.equal(s.attacks.length, 2);
  assert.equal(s.attacks[0].bonusMode, "total");
  assert.equal(s.attacks[0].bonus, "+3");
  assert.equal(s.attacks[1].damage, "1d6+2");
  assert.match(result.warnings.join(" "), /ranged is \+4/);
  assert.match(result.warnings.join(" "), /1d6\+1/);
  const variant = {
    spellId: s.spellcasting.spells[0].id,
    itemId: s.inventory[1].id,
    id: "abcd1234",
  };
  const updated = reviewCharacter(rows, null, { variant }).sheet;
  const attack = updated.attacks[2];
  assert.equal(model.rollTotal(model.attackRoll(updated, attack)), 5);
  assert.equal(attack.damage, "1d8+3");
  assert.equal(attack.itemId, variant.itemId);
});
test("blank fields, modifiers and clipped class text remain unresolved until reviewed", () => {
  const { rows } = extractRows(
    form({
      ...identity,
      ClassLevel: "Druid 2 / Bar…",
      DEX: "+2",
      HPCurrent: "0",
      resources: "Rage | 2 | ",
      Spells: "Guidance",
      Inventory: "Bow | ",
    }),
  );
  const result = reviewCharacter(rows, null);
  assert.equal(result.sheet.hp.current, 0);
  assert.equal(result.sheet.speed, "");
  assert.ok(result.errors.length >= 5, result.errors.join("\n"));
  const simple = extractRows(
    form({
      ...identity,
      ClassLevel: "Druid 3",
      spells: "Guidance | 0 | false\nLight | 0 | true",
    }),
  );
  const druid = reviewCharacter(simple.rows, null);
  assert.deepEqual(druid.auto.slots, {
    1: { max: 4, used: 0 },
    2: { max: 2, used: 0 },
  });
  assert.deepEqual(druid.sheet.spellcasting.slots, {});
  assert.deepEqual(
    druid.sheet.spellcasting.spells.map((s) => s.prepared),
    [false, true],
  );
});
const glyph = (text, x, y, width = 70) => ({ text, x, y, width, height: 10 });
test("flattened columns, interleaving, physical duplicates, one form widget, clipped print", () => {
  const widget = {
    name: "ClassLevel",
    value: identity.ClassLevel,
    x: 10,
    y: 5,
    page: 1,
  };
  const input = pageEvidence(
    1,
    [
      glyph("Class & Level: Druid 2 / Bar…", 0, 10),
      glyph("Equipment", 10, 40),
      glyph("Features & traits", 240, 40),
      glyph("Mess Kit", 10, 80),
      glyph("Lucky", 240, 60),
      glyph("Mess Kit", 10, 60),
      glyph("Rage", 240, 80),
      glyph("Cantrips", 240, 110),
      glyph("Guidance", 240, 130),
      glyph("Personality traits", 10, 150),
      glyph("One", 10, 165),
      glyph("Two", 10, 178),
    ],
    [widget, widget],
  );
  const { rows } = extractRows(input);
  assert.equal(rows.filter((r) => r.key === "inventory").length, 2);
  assert.deepEqual(
    rows.filter((r) => r.key === "features").map((r) => r.values[0]),
    ["Lucky", "Rage"],
  );
  assert.equal(rows.find((r) => r.key === "traits").values[0], "One\nTwo");
  assert.equal(rows.find((r) => r.key === "spells").values[1], "0");
  assert.equal(
    rows.filter((r) => r.key === "classes" && r.values[0] === "Barbarian")
      .length,
    1,
  );
  assert.ok(rows.some((r) => r.warning && r.key === "classes"));
});
test("repair keeps manual pools and refuses a silent automatic refund including Pact Magic", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.spellcasting.slotsAuto = true;
  sheet.spellcasting.slots = { 1: { max: 4, used: 4 }, 2: { max: 2, used: 1 } };
  sheet.spellcasting.pact = { level: 1, max: 2, used: 1 };
  sheet.classes = [{ name: "Druid", subclass: "", level: 3 }];
  const rows = filled().rows.filter((r) => r.key === "classes");
  const target = { sheet, name: "Saved" };
  const check = reviewCharacter(rows, target);
  assert.equal(check.sheet.spellcasting.slotsAuto, false);
  assert.equal(check.warnings.length, 3);
  assert.deepEqual(check.sheet.spellcasting.slots, sheet.spellcasting.slots);
  assert.deepEqual(check.sheet.spellcasting.pact, sheet.spellcasting.pact);
  assert.match(
    reviewCharacter(rows, target, { automatic: true }).errors.join(),
    /Reconcile/,
  );
});
test("repair keeps omitted cells, the matched subclass and saved HP, but respects a written zero", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.hp.current = 9;
  sheet.inventory[0].qty = 2;
  sheet.spellcasting.slots[1].used = 2;
  sheet.resources[1].recovery = "short";
  sheet.abilitiesFinal = false;
  const wave = sheet.actions.find((a) => a.name === "Thunderwave");
  wave.dc = 15;
  wave.notes = "Push the target";
  const target = { sheet, name: "Saved" };
  const { rows } = extractRows(
    form({
      ClassLevel: "Druid 2 / Barbarian 1",
      HPCurrent: "",
      attacks: "Thunderwave | CON save | ",
      resources: "Wild Shape 2/2",
      Spells: "Find Familiar",
      STR: "12",
      Inventory: "Staff | ",
      SlotsTotal19: "3",
    }),
  );
  const result = reviewCharacter(rows, target);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.patch.changes, []);
  assert.equal(result.sheet.subclass, "Circle of the Moon");
  assert.equal(result.sheet.resources[1].recovery, "short");
  assert.equal(result.sheet.hp.current, 9);
  assert.deepEqual(result.sheet.actions, sheet.actions);
  const { patch } = reviewCharacter([draft.makeRow("current", ["0"])], target);
  assert.deepEqual(patch.changes, [{ path: ["hp", "current"], value: 0 }]);
  const item = extractRows(form({ Inventory: "Staff" })).rows[0];
  const quantity = reviewCharacter([item], target);
  assert.equal(quantity.comparisons.get(item.id).savedQuantity, 2);
  assert.deepEqual(quantity.patch.changes, []);
  assert.equal(
    reviewCharacter([{ ...item, assumedQuantity: false }], target).sheet
      .inventory[0].qty,
    1,
  );
  const clipped = draft.makeRow("classes", ["Druid", "2", "Circle of the Mo…"]);
  assert.match(
    reviewCharacter([clipped], target).errors.join(),
    /Complete the subclass name/,
  );
  const malformed = draft.makeRow("classes", ["Druid 2 Barbarian", "1"]);
  assert.match(
    reviewCharacter([malformed], target).errors.join(),
    /one row per class/,
  );
});

test("action repair requires a reviewed attack choice and replaces only the selected d20 rows once", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.actions = [];
  sheet.attacks.push(
    {
      id: "aaaabbbb",
      name: "Healing Word",
      kind: "spell",
      bonus: "+5",
      damage: "1d4+3",
      notes: "Bonus action",
    },
    { name: "Thunderwave", bonus: "+5", damage: "2d8" },
    {
      id: "5555bbbb",
      name: "Healing Word",
      bonus: "+3",
      damage: "1d6",
      notes: "Staff",
    },
  );
  const target = { sheet, name: "Saved" };
  const { rows } = extractRows(
    form({
      attacks: "Healing Word | | 1d4+3 healing\nThunderwave | DC 13 CON | 2d8",
    }),
  );
  const check = reviewCharacter(rows, target);
  assert.equal(check.errors.length, 2);
  assert.match(check.errors.join(), /replace the saved d20 attack/);
  assert.equal(check.comparisons.get(rows[0].id).attacks.length, 2);
  assert.equal(check.sheet.attacks.length, 5);
  assert.equal(
    reviewCharacter(
      rows.map((r) => ({ ...r, attack: "keep" })),
      target,
    ).sheet.attacks.length,
    5,
  );
  rows[0].attack = "2";
  rows[1].attack = "3";
  const repair = reviewCharacter(rows, target);
  assert.deepEqual(repair.errors, []);
  const saved = save.previewSheetPatch(sheet, repair.patch);
  assert.deepEqual(saved.attacks, [
    sheet.attacks[0],
    sheet.attacks[1],
    sheet.attacks[4],
  ]);
  assert.equal(saved.actions[0].id, "aaaabbbb");
  assert.equal(saved.actions[0].notes, "Bonus action");
  assert.equal(saved.actions[0].effect, "healing");
  assert.equal(saved.actions[1]._fromIndex, undefined);
  assert.equal(saved.actions[1].dc, 13);
  assert.equal(saved.actions[1].saveAbility, "con");
  const edit = draft.makeRow("attacks", ["Thunderwave", "+6"]);
  assert.match(
    reviewCharacter([edit, ...rows], target).errors.join(),
    /Already matched/,
  );
  // Reread this PDF once more. The other Healing Word entry is intentionally retained.
  rows[0].attack = "keep";
  const repeat = reviewCharacter(rows, { ...target, sheet: saved });
  assert.deepEqual(repeat.errors, []);
  assert.deepEqual(repeat.patch.changes, []);
  const both = { ...sheet, actions: saved.actions };
  rows[0].attack = "2";
  const clean = reviewCharacter(rows, { ...target, sheet: both });
  assert.deepEqual(clean.errors, []);
  assert.deepEqual(
    clean.patch.changes.map((c) => c.path),
    [["attacks"]],
  );
});

test("changes to spent slots, pact and trackers need separate approval even at unchanged capacity", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.spellcasting.slots[1].used = 3;
  sheet.spellcasting.pact = { level: 1, max: 2, used: 1 };
  sheet.resources[1].used = 1;
  const target = { sheet, name: "Saved" };
  const { rows } = extractRows(
    form({
      slots: "1 | 3 | 0",
      pact: "1 | 2 | 0",
      resources: "Wild Shape | 2 | 0",
    }),
  );
  const check = reviewCharacter(rows, target);
  assert.equal(check.poolChanges.length, 3);
  assert.equal(check.errors.length, 3);
  assert.match(
    check.warnings.join(),
    /Level 1 · saved max 3 · used 3 · proposed max 3 · used 0/,
  );
  const oneLeft = reviewCharacter(rows, target, {
    approvedPools: check.poolChanges.slice(1),
  });
  assert.equal(oneLeft.errors.length, 1);
  const approved = reviewCharacter(rows, target, {
    approvedPools: check.poolChanges,
  });
  assert.deepEqual(approved.errors, []);
  assert.equal(approved.sheet.spellcasting.slots[1].used, 0);
  assert.equal(approved.sheet.spellcasting.pact.used, 0);
  assert.equal(approved.sheet.resources[1].used, 0);
  const repeat = reviewCharacter(rows, { ...target, sheet: approved.sheet });
  assert.deepEqual(repeat.errors, []);
  assert.deepEqual(repeat.patch.changes, []);
  rows.find((r) => r.key === "pact").values[1] = "1";
  const changed = reviewCharacter(rows, target, {
    approvedPools: check.poolChanges,
  });
  assert.equal(changed.errors.length, 1);
  assert.deepEqual(
    reviewCharacter(
      rows.map((r) => ({ ...r, skip: true })),
      target,
    ).patch.changes,
    [],
  );
});

test("approved repairs compare written counts even when display values are clamped", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.spellcasting.slots[1].used = 5;
  sheet.spellcasting.pact = { level: 1, max: 2, used: 3 };
  sheet.resources[1].used = 3;
  const target = { sheet, name: "Saved" },
    base = model.readSheet5e(sheet);
  const snapshot = structuredClone(base);
  const { rows } = extractRows(
    form({
      slots: "1 | 3 | 3",
      pact: "1 | 2 | 2",
      resources: "Wild Shape | 2 | 2",
    }),
  );
  const unrelated = reviewCharacter([draft.makeRow("current", ["6"])], target, {
    base,
  });
  assert.deepEqual(unrelated.errors, []);
  assert.deepEqual(unrelated.patch.changes, [
    { path: ["hp", "current"], value: 6 },
  ]);
  const check = reviewCharacter(rows, target, { base });
  assert.equal(check.poolChanges.length, 3);
  const reviewed = reviewCharacter(rows, target, {
    base,
    approvedPools: check.poolChanges,
  });
  assert.deepEqual(reviewed.errors, []);
  assert.deepEqual(base, snapshot);
  const saved = save.previewSheetPatch(sheet, reviewed.patch);
  assert.equal(saved.spellcasting.slots[1].used, 3);
  assert.equal(saved.spellcasting.pact.used, 2);
  assert.equal(saved.resources[1].used, 2);
  assert.deepEqual(
    reviewCharacter(rows, { ...target, sheet: saved }).patch.changes,
    [],
  );
});

test("switching to automatic mode requires review of removed and reduced pools", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.spellcasting.slots[1].max = 4;
  sheet.spellcasting.pact = { level: 1, max: 2, used: 0 };
  const target = { sheet, name: "Saved" };
  const check = reviewCharacter([], target, { automatic: true });
  assert.equal(check.poolChanges.length, 3);
  assert.equal(check.errors.length, 3);
  const approved = reviewCharacter([], target, {
    automatic: true,
    approvedPools: check.poolChanges,
  });
  assert.deepEqual(approved.errors, []);
  assert.deepEqual(approved.sheet.spellcasting.slots, {
    1: { max: 3, used: 0 },
  });
  assert.equal(approved.sheet.spellcasting.pact, null);
});

test("duplicate repair asks for the saved row, reuses ids and can be a true no-op", () => {
  const { sheet } = reviewCharacter(filled().rows, null);
  sheet.resources[0].used = 2;
  const target = { name: "Saved", sheet };
  const rows = filled().rows.filter((r) => r.key === "inventory");
  assert.match(
    reviewCharacter(rows, target).errors.join(),
    /Choose a saved row/,
  );
  rows.forEach((r, i) => {
    r.match = String(i);
  });
  const update = reviewCharacter(rows, target);
  assert.deepEqual(update.errors, []);
  assert.deepEqual(update.patch.changes, []);
  assert.equal(update.sheet.resources[0].used, 2);
  rows[3].values[1] = "4";
  const second = reviewCharacter(rows, target);
  assert.equal(second.sheet.inventory[3].id, sheet.inventory[3].id);
  assert.equal(second.sheet.inventory[3].qty, 4);
  assert.equal(second.sheet.inventory[2].qty, 1);
  assert.deepEqual(
    reviewCharacter(rows, { sheet: second.sheet, name: "Saved" }).patch.changes,
    [],
  );
});
test("legacy rows linked by an edit are adopted once, unknown nested fields survive the preview", () => {
  const raw = {
    custom: 42,
    inventory: [{ name: "Staff", qty: 1, runic: true }],
    spellcasting: { spells: [{ name: "Light", level: 0 }] },
  };
  const next = model.readSheet5e(raw);
  assert.deepEqual(save.editSheet(raw, next).changes, []);
  next.attacks.push({
    id: "eeeebbba",
    name: "Light",
    itemId: next.inventory[0].id,
    spellId: next.spellcasting.spells[0].id,
    bonus: "+1",
    kind: "",
    damage: "",
    notes: "",
  });
  const patch = save.editSheet(raw, next);
  const result = save.previewSheetPatch(raw, patch);
  assert.equal(result.custom, 42);
  assert.equal(result.inventory[0].runic, true);
  assert.equal(result.attacks[0].spellId, result.spellcasting.spells[0].id);
  assert.equal(result.attacks[0].itemId, result.inventory[0].id);
});
test("scan help sends selected JPEG pixels only and stops before the next request", async () => {
  const controller = new globalThis.AbortController();
  const calls = [];
  const client = {
    beta: {
      messages: {
        stream: (payload, { signal }) => {
          calls.push(payload);
          assert.equal(controller.signal, signal);
          return {
            finalMessage: async () => ({
              stop_reason: "end_turn",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    rows: [{ key: "name", values: ["Lily"], original: "Lily" }],
                    unmatched: [],
                  }),
                },
              ],
            }),
          };
        },
      },
    },
  };
  const page = {
    page: 1,
    image: "data:image/jpeg;base64,YWJj",
    evidence: form({ name: "hidden" }),
    metadata: "path/to.pdf",
  };
  const result = await scan.scanPages(
    [page],
    "model",
    client,
    controller.signal,
  );
  assert.equal(result.rows[0].values[0], "Lily");
  assert.deepEqual(calls[0].messages[0].content, [
    {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "YWJj" },
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(calls),
    /hidden|to\.pdf|application\/pdf|excluded/,
  );
  controller.abort();
  await assert.rejects(
    scan.scanPages([page], "model", client, controller.signal),
  );
  assert.equal(calls.length, 1);
});
test("book sheets remain review evidence across chunks, only bounded creature fields can be saved", async () => {
  const proposal = (kind, fields, page) => ({
    kind,
    name: "Briar",
    pages: [page],
    fields: {
      ...fields,
      audience: ["all"],
      owner: "other",
      role: "pc",
      shared: true,
    },
  });
  const raw = book.parseReply(
    JSON.stringify({
      elements: [
        proposal(
          "character",
          {
            sheet: { owner: "other", features: [{ id: "bad", name: "Lucky" }] },
          },
          1,
        ),
        proposal(
          "character",
          { sheet: { inventory: [{ name: "Mess Kit", qty: 2 }] } },
          2,
        ),
        proposal(
          "creature",
          {
            statblock: {
              ac: 11,
              owner: "bad",
              traits: [{ id: "bad", name: "Hide", text: "Tree" }],
            },
          },
          3,
        ),
      ],
    }),
  ).elements;
  const merged = book.mergeProposals([], raw, []);
  assert.deepEqual(
    merged[0].characterRows.map((r) => r.key),
    ["features", "inventory"],
  );
  assert.equal(merged[0].fields, undefined);
  assert.deepEqual(merged[1].fields, {
    statblock: { ac: 11, traits: [{ name: "Hide", text: "Tree" }] },
  });
  const created = [];
  const { storage } = api;
  const original = { ...storage };
  try {
    storage.createElement = async (type, name, extra) => {
      created.push(extra);
      return { type, id: type, name, ...extra, version: "v1" };
    };
    storage.saveElement = async (data) => {
      assert.equal(data.baseVersion, "v1");
      return { ...data, type: data.id, version: "v2" };
    };
    merged[0].fields = {
      owner: "bad",
      role: "pc",
      shared: true,
      sheet: { owner: "bad" },
    };
    for (const rules of ["dnd5e", "generic"])
      await book.writeProposals({
        campaign: { rules },
        proposals: merged,
        sourceName: "Book",
        attach: null,
      });
    assert.equal(created[0].role, "npc");
    assert.equal(created[0].sheet.owner, "");
    assert.equal(created[0].shared, undefined);
    assert.equal(created[1].statblock.ac, 11);
    assert.equal(created[3].statblock, undefined);
  } finally {
    Object.assign(storage, original);
  }
});

test("inherited names, numbered fields and explicit checkboxes stay on their own rows", () => {
  const cells = [
    { name: "name", origin: "sheet.spell.1.name", value: "Guidance" },
    { name: "SpellLevel1", value: "0" },
    { name: "SpellPrepared1", value: "Off" },
    { name: "SpellPrepared2", value: "Yes" },
    { name: "Spells2", value: "Goodberry" },
    { name: "SpellLevel2", value: "1" },
    { name: "Spells1014", value: "Unclassified" },
    { name: "ItemName1", value: "Mess Kit" },
    { name: "ItemQuantity1", value: "3" },
    { name: "Pact", value: "1 | 0 | 0" },
  ].map((e) => ({ ...e, page: 2 }));
  const { rows } = extractRows([...form(identity), ...cells]);
  const incomplete = rows.find((r) => r.values[0] === "Unclassified");
  assert.equal(incomplete.values[1], "");
  const { sheet, errors } = reviewCharacter(
    rows.filter((r) => r !== incomplete),
    null,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    sheet.spellcasting.spells.map((r) => [r.name, r.level, r.prepared]),
    [
      ["Guidance", 0, false],
      ["Goodberry", 1, true],
    ],
  );
  assert.equal(sheet.inventory[0].qty, 3);
  assert.deepEqual(model.readSheet5e(sheet).spellcasting.pact, {
    level: 1,
    max: 0,
    used: 0,
  });
});
test("plain save and healing cues infer actions without relying on spell names", () => {
  const { rows } = extractRows(
    form({ attacks: "Gale CON 13 2d8 thunder\nMend 1d4+3 healing" }),
  );
  assert.deepEqual(
    rows.map((r) => r.values.slice(0, 6)),
    [
      ["Gale", "save", "con", "13", "damage", "2d8"],
      ["Mend", "direct", "", "", "healing", "1d4+3"],
    ],
  );
});
