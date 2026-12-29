import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const [book, draft] = await loadModule([
  "/src/features/import/pdf-import.ts",
  "/src/features/import/character-draft.ts",
]);

const raw = (name) => ({
  kind: "location",
  name,
  summary: "",
  tags: [],
  body: name,
  pages: [1],
});
const page = (name, id = name) => ({ id, name, type: "location" });
const merge = (names, existing = []) =>
  book.mergeProposals([], names.map(raw), existing);

test("distinct non-Latin names stay distinct proposals", () => {
  for (const pair of [
    ["Барония", "Велес"],
    ["龍の城", "月の森"],
    ["Αθήνα", "Σπάρτη"],
    ["Башня 1", "Замок 1"],
    ["Tower of Велес", "Tower of Перун"],
    ["की", "का"],
    ["Йог", "Иог"],
    ["???", "!!!"],
    ["⚔️", "🛡️"],
  ]) {
    const result = merge(pair);
    assert.deepEqual(
      result.map((p) => p.name),
      pair,
    );
    assert.equal(new Set(result.map((p) => p.key)).size, 2);
  }
});

test("the same non-Latin name still merges and finds its page", () => {
  for (const [a, b] of [
    ["Велес", "ВЕЛЕС"],
    ["龍の城", "龍の城！"],
    ["Σπάρτη", "σπάρτη"],
  ]) {
    const result = merge([a, b], [page(a, "one"), page("Другое", "two")]);
    assert.equal(result.length, 1);
    assert.equal(result[0].existingId, "one");
    assert.equal(result[0].ambiguous, false);
  }
});

test("a punctuation-only name matches only the very same name", () => {
  const [other] = merge(["???"], [page("!!!")]);
  assert.equal(other.existingId, null);
  assert.equal(other.selected, true);
  assert.equal(merge(["???", "???"]).length, 1);
});

test("ASCII names keep the keys they had", () => {
  assert.equal(book.normaliseName("The Rusty Tankard!"), "rusty tankard");
  assert.equal(book.normaliseName("  Baba_Yaga's  hut "), "baba yaga s hut");
  assert.equal(book.normaliseName("Room 12-B"), "room 12 b");
  assert.equal(draft.norm("Class & Level (2)"), "classlevel2");
});

test("accented Latin names still match their unaccented spelling", () => {
  assert.equal(book.normaliseName("José"), "jose");
  assert.equal(book.normaliseName("Élodie"), "elodie");
  assert.equal(book.normaliseName("Jose\u0301"), "jose");
  assert.equal(draft.norm("Élodie"), "elodie");
  assert.equal(merge(["Zoë", "Zoe"]).length, 1);
});

test("character sheet names in other scripts do not collapse", () => {
  assert.notEqual(draft.norm("Огненный шар"), draft.norm("Щит"));
  assert.notEqual(draft.norm("火球"), draft.norm("盾"));
  assert.notEqual(draft.norm("???"), draft.norm("!!!"));
});
