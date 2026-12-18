import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  actionGuide,
  rollHealing,
  restResources,
  sheetSummary,
  characterLevel,
  passivePerception,
} from "../src/lib/sheet-5e.js";
import { loadModule } from "./load-module.mjs";

const [model, build, views, encounters, { RollGuide }, { CharacterSheet5e }] =
  await loadModule([
    "/src/features/templates/dnd5e-model.ts",
    "/src/features/templates/dnd5e-build.ts",
    "/src/features/player/player-views.ts",
    "/src/features/encounters/encounter-model.ts",
    "/src/features/templates/RollGuide.tsx",
    "/src/features/templates/CharacterSheet5e.tsx",
  ]);
const raw = JSON.parse(
  readFileSync(
    new globalThis.URL("./fixtures/phone-character.json", import.meta.url),
    "utf8",
  ),
);
const sheet = model.readSheet5e(raw);

test("ordered class rows override stale mirrors and determine slots", () => {
  const stale = { ...raw, level: 17, class: "Wizard", subclass: "Evocation" };
  assert.equal(characterLevel(stale), 3);
  assert.equal(passivePerception(stale), 15);
  assert.equal(
    sheetSummary(stale),
    "Level 3 Human Druid 2 (Circle of the Moon) / Barbarian 1",
  );
  const read = model.readSheet5e(stale);
  assert.equal(read.level, 3);
  assert.equal(read.class, "Druid");
  assert.equal(read.subclass, "Circle of the Moon");
  assert.equal(stale.level, 17);
  assert.equal(
    sheetSummary({ ...stale, classes: [] }),
    "Level 17 Human Wizard (Evocation)",
  );
  const auto = (classes) =>
    build.withAutoSlots(
      model.withClasses(
        { ...read, spellcasting: { ...read.spellcasting, slotsAuto: true } },
        classes,
      ),
    ).spellcasting.slots;
  assert.deepEqual(auto(sheet.classes), { 1: { max: 3, used: 0 } });
  assert.deepEqual(auto([{ ...sheet.classes[0], level: 3 }]), {
    1: { max: 4, used: 0 },
    2: { max: 2, used: 0 },
  });
  assert.deepEqual(read.spellcasting.slots, {
    1: { max: 3, used: 0 },
    2: { max: 0, used: 0 },
  });
  assert.equal(
    read.spellcasting.spells.find((s) => s.name === "Find Familiar").prepared,
    null,
  );
  assert.equal(
    read.spellcasting.spells.find((s) => s.name === "Faerie Fire").prepared,
    false,
  );
  assert.equal(
    read.spellcasting.spells.find((s) => s.name === "Guidance").prepared,
    true,
  );
});

test("automatic slots follow the class table until a second class grants Spellcasting", () => {
  const slots = (...classes) => {
    const parts = build.castingParts(
      classes.map(([name, level, subclass = ""]) => ({
        name,
        level,
        subclass,
      })),
    );
    return model.slotsForClasses(parts);
  };
  const paladin = ["Paladin", 5];
  const knight = ["Fighter", 7, "Eldritch Knight"];
  const thirdLevel = { 1: 4, 2: 2 };
  assert.deepEqual(slots(["Paladin", 1]).slots, {});
  assert.deepEqual(slots(["Ranger", 2]).slots, { 1: 2 });
  assert.deepEqual(slots(["Ranger", 3]).slots, { 1: 3 });
  assert.deepEqual(slots(paladin).slots, thirdLevel);
  assert.deepEqual(slots(["Rogue", 4, "Arcane Trickster"]).slots, { 1: 3 });
  assert.deepEqual(slots(knight).slots, thirdLevel);
  assert.deepEqual(slots(knight, ["Paladin", 1]).slots, thirdLevel);
  assert.deepEqual(slots(paladin, ["Barbarian", 2]).slots, thirdLevel);
  assert.deepEqual(slots(paladin, ["Warlock", 3]), {
    slots: thirdLevel,
    pact: { max: 2, level: 2 },
  });
  assert.deepEqual(slots(paladin, knight).slots, { 1: 4, 2: 3 });
  assert.deepEqual(slots(["Wizard", 1], paladin).slots, thirdLevel);
  assert.deepEqual(slots(["Artificer", 3], ["Wizard", 1]).slots, thirdLevel);
});

test("a manual class edit cannot consume already spent slots", () => {
  const spent = { 1: { max: 4, used: 4 }, 2: { max: 2, used: 1 } };
  const input = {
    ...sheet,
    spellcasting: { ...sheet.spellcasting, slotsAuto: true, slots: spent },
  };
  const updated = build.withClassSlots(input);
  assert.equal(updated.spellcasting.slotsAuto, false);
  assert.deepEqual(updated.spellcasting.slots, spent);
  const pact = { level: 2, max: 2, used: 1 };
  const separate = build.withClassSlots({
    ...input,
    spellcasting: { ...input.spellcasting, slots: {}, pact },
  });
  assert.deepEqual(separate.spellcasting.pact, pact);
});

test("blank, zero and positive current HP stay distinct through snapshots and adjustments", () => {
  for (const current of [null, 0, 8]) {
    const pc = {
      type: "character",
      id: "pc",
      name: "Mira",
      sheet: { hp: { max: 20, current } },
    };
    assert.deepEqual(views.hitPoints(pc), { max: 20, current });
    const row = encounters.combatantFrom(pc, []);
    assert.equal(row.hp, current);
    assert.equal(row.hpMax, 20);
    assert.equal(
      encounters.applyHpInput(current, "+3"),
      current === null ? null : current + 3,
    );
    assert.equal(
      encounters.applyHpInput(current, "-2"),
      current === null ? null : current - 2,
    );
    assert.equal(encounters.applyHpInput(current, "0"), 0);
    assert.equal(encounters.applyHpInput(current, "11"), 11);
    assert.equal(encounters.applyHpInput(current, ""), null);
  }
  const built = build.buildSheet({ ...build.emptyBuild(), hpMax: 17 });
  assert.deepEqual(built.hp, { current: 17, max: 17, temp: null });
});

test("row identities include trusted legacy positions only when needed", () => {
  const rows = [
    null,
    { name: "Same" },
    { name: "Same" },
    { name: "Existing", id: "aa000003", _fromIndex: 9 },
  ];
  const keys = ["inventory", "features", "actions", "attacks", "resources"];
  const read = model.readSheet5e({
    ...Object.fromEntries(keys.map((k) => [k, rows])),
    spellcasting: { spells: rows },
  });
  for (const list of [...keys.map((k) => read[k]), read.spellcasting.spells]) {
    assert.deepEqual(
      list.map((x) => x._fromIndex),
      [1, 2, undefined],
    );
    assert.match(list[0].id, /^[a-f0-9]{8}$/);
    assert.notEqual(list[0].id, list[1].id);
    assert.equal(list[2].id, "aa000003");
  }
  assert.equal(rows[1].id, undefined);
});

test("named attack totals stay distinct from generic bonuses and legacy extras", () => {
  const [bow, staff, variant] = sheet.attacks;
  const total = (attack) => model.rollTotal(model.attackRoll(sheet, attack));
  assert.equal(total(bow), 3);
  assert.equal(total({ ...bow, bonus: "", bonusMode: undefined }), 4);
  assert.equal(
    total({ ...bow, bonus: "+1", kind: "finesse", bonusMode: undefined }),
    5,
  );
  assert.equal(total({ ...bow, kind: "", bonusMode: undefined }), 3);
  assert.equal(staff.damage, "1d6+2");
  assert.equal(total(variant), 5);
  const item = sheet.inventory.find((i) => i.name === "Quarterstaff");
  const created = model.shillelaghAttack(sheet, variant.spellId, item.id);
  assert.equal(total(created), 5);
  assert.equal(created.damage, "1d8+3");
  assert.equal(created.itemId, item.id);
  assert.equal(created.spellId, variant.spellId);
  assert.equal(staff.damage, "1d6+2");
});

test("actions use saving throws, direct healing or information without a caster d20", () => {
  const [word, wave] = sheet.actions;
  assert.deepEqual(actionGuide(sheet, wave), {
    instruction: "Target makes a DC 13 Constitution save",
    effect: "Damage 2d8",
    canRoll: false,
  });
  assert.deepEqual(
    actionGuide(sheet, { ...wave, dc: null }),
    actionGuide(sheet, wave),
  );
  assert.equal(
    actionGuide(sheet, { ...wave, dc: 17 }).instruction,
    "Target makes a DC 17 Constitution save",
  );
  assert.deepEqual(actionGuide(sheet, word), {
    instruction: "",
    effect: "Healing 1d4+3",
    canRoll: true,
  });
  const before = globalThis.structuredClone(sheet);
  for (let i = 0; i < 30; i++) {
    const result = rollHealing(word);
    assert.ok(result >= 4 && result <= 7);
  }
  assert.deepEqual(sheet, before);
  for (const formula of ["1d5", "11d4", "1d4 + 3 + 1", "1d4+3000", "text"]) {
    const unknown = { ...word, formula };
    assert.equal(rollHealing(unknown), null);
    assert.equal(actionGuide(sheet, unknown).effect, "Healing " + formula);
  }
  assert.equal(rollHealing(wave), null);
  const utility = {
    ...word,
    id: "utility",
    name: "Guidance",
    resolution: "info",
    notes: "Assist a check",
  };
  const html = renderToStaticMarkup(
    createElement(RollGuide, {
      sheet: { ...sheet, actions: [word, wave, utility] },
    }),
  )
    .split("Actions and spells")
    .at(-1);
  assert.match(html, /Healing Word.*Healing 1d4\+3.*Roll healing/);
  assert.match(html, /Thunderwave.*DC 13 Constitution save.*Damage 2d8/);
  assert.match(html, /Guidance.*Assist a check/);
  assert.doesNotMatch(html, /1d20/);
  assert.doesNotMatch(html.split("Thunderwave")[0], /Damage/);
});

test("legacy action suggestions never infer a rule from a name alone", () => {
  const item = { ...sheet.attacks[0], name: "Healing Word", damage: "1d4+3" };
  const guess = model.previewAction(item);
  assert.equal(guess.effect, "");
  assert.equal(guess.formula, item.damage);
  assert.equal(guess.notes, item.bonus);
  const save = model.previewAction({ ...item, bonus: "CON save DC 13" });
  assert.equal(save.resolution, "save");
  assert.equal(save.saveAbility, "con");
  assert.equal(save.dc, 13);
  assert.equal(
    model.previewAction({ ...item, notes: "healing" }).effect,
    "healing",
  );
});

test("rests affect only eligible resources and preserve unrelated data", () => {
  const spent = sheet.resources.map((r) => ({ ...r, used: 1 }));
  assert.deepEqual(
    restResources(spent, "short").map((r) => r.used),
    [1, 0, 1],
  );
  assert.deepEqual(
    restResources(spent, "long").map((r) => r.used),
    [1, 0, 0],
  );
  assert.deepEqual(
    spent.map((r) => r.used),
    [1, 1, 1],
  );
  const manual = model.readSheet5e({ resources: [{ max: 3, used: 1 }] })
    .resources[0];
  assert.equal(manual.recovery, "manual");
});

test("a final-score sheet renders proficiencies, all spells and trackers without species prompts, even with no slots", () => {
  const element = {
    id: "pc",
    type: "character",
    sheet: {
      ...raw,
      attacks: [],
      spellcasting: { ...raw.spellcasting, slots: {} },
    },
  };
  const html = renderToStaticMarkup(
    createElement(CharacterSheet5e, { element, readOnly: true }),
  );
  assert.doesNotMatch(html, /Add to scores|still to place/);
  assert.match(html, /Spell list/);
  for (const item of [
    ...raw.spellcasting.spells,
    ...raw.resources,
    ...raw.features,
  ])
    assert.ok(html.includes(item.name), item.name);
  assert.match(
    html,
    /Find Familiar prepared[^>]*><option[^>]*selected[^>]*>Unknown/,
  );
  assert.match(html, /Flute\nHerbalism Kit/);
  assert.match(html, /aria-label="Wisdom score"[^>]*value="16"/);
  assert.match(html, /aria-label="Current hit points"[^>]*value=""/);
  assert.equal(sheet.inventory.filter((i) => i.name === "Mess Kit").length, 2);
});
