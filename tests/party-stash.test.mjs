import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import {
  Claims,
  chosenAmount,
  coinsText,
  evenShare,
  leftText,
  newClaimId,
} from "../src/lib/party-stash.js";
import { rebaseDraft, sheetPatch } from "../src/lib/sheet-edits.js";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement = class {};
const [model, { table, useTableStore }] = await loadModule([
  "/src/features/stash/stash-model.ts",
  "/tests/table-leave-fixture.mjs",
]);

// ---- Amounts ------------------------------------------------------------

test("an amount stays within what is left, and nothing is not an amount", () => {
  const rope = { qty: 5 };
  assert.deepEqual(chosenAmount(rope, "3"), { qty: 3 });
  assert.deepEqual(chosenAmount(rope, 99), { qty: 5 });
  for (const none of ["", "0", "-2", "x", undefined])
    assert.equal(chosenAmount(rope, none), null);
  const coins = { coins: { gp: 20, sp: 3 } };
  assert.deepEqual(chosenAmount(coins, { gp: "50", sp: "0" }), {
    coins: { gp: 20 },
  });
  assert.equal(chosenAmount(coins, { cp: 5 }), null);
  assert.equal(chosenAmount(coins, undefined), null);
});

test("coins read from high to low and unknown ones stay visible", () => {
  assert.equal(
    coinsText({ sp: 5, crowns: 2, gp: 20, cp: 0 }),
    "20 gp, 5 sp, 2 crowns",
  );
  assert.equal(leftText({ qty: 0, claimedBy: ["Mira"] }), "Already claimed");
  assert.equal(leftText({ qty: 0 }), "None left");
});

test("splitting evenly never hands out more than there is", () => {
  for (const people of [1, 2, 3, 4, 7]) {
    const coins = { gp: 100, sp: 5, cp: 1 };
    const share = evenShare(coins, people);
    for (const [unit, amount] of Object.entries(coins)) {
      const out = (share[unit] ?? 0) * people;
      assert.ok(out <= amount && amount - out < people);
    }
  }
  assert.deepEqual(evenShare({ gp: 2 }, 3), {});
  assert.deepEqual(evenShare({ gp: 2 }, 0), {});
});

// ---- Claims and lost answers ----------------------------------------------

test("a claim ID is a UUID the host accepts", () => {
  assert.match(
    newClaimId(),
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.notEqual(newClaimId(), newClaimId());
});

test("a retry after a lost answer sends the same claim, a new one does not", async () => {
  const claims = new Claims();
  const sent = [];
  const lost = async (claim) => {
    sent.push(claim);
    throw Error("offline");
  };
  const done = async (claim) => {
    sent.push(claim);
    return { state: "done" };
  };
  const take = { character: "ash", qty: 1 };
  await assert.rejects(claims.make("00000001", take, lost), /offline/);
  assert.equal(await claims.make("00000001", take, done), "done");
  assert.deepEqual(sent[0], sent[1]);
  await claims.make("00000001", take, done);
  assert.notEqual(sent[2].id, sent[0].id);
  // Another amount is another claim, whatever became of the first.
  await assert.rejects(claims.make("00000001", take, lost));
  await claims.make("00000001", { ...take, qty: 2 }, done);
  assert.notEqual(sent[3].id, sent[4].id);
});

test("a claim the host lists is answered, even when its reply never comes", async () => {
  const claims = new Claims();
  const take = { qty: 1 };
  const ids = [];
  // The live update overtakes a reply that is then lost.
  const state = await claims.make("00000001", take, async ({ id }) => {
    ids.push(id);
    assert.deepEqual(
      [...claims.note([{ id, state: "writing" }])],
      [],
      "not settled yet",
    );
    assert.deepEqual(
      [...claims.note([{ id, state: "done" }])],
      [["00000001", "done"]],
    );
    throw Error("offline");
  });
  assert.equal(state, "done");
  // The reply is lost first, the update comes after.
  await assert.rejects(
    claims.make("00000001", take, async ({ id }) => {
      ids.push(id);
      throw Error("offline");
    }),
  );
  assert.equal(claims.note([{ id: ids[1], state: "asked" }]).size, 1);
  await claims.make("00000001", take, async ({ id }) => {
    ids.push(id);
    return { state: "done" };
  });
  assert.equal(new Set(ids).size, 3);
});

// ---- Unsaved edits when something lands on the sheet --------------------------

const row = (id, name, qty = 1) => ({ id, name, qty, weight: "", notes: "" });
const sheet = (patch = {}) => ({
  hp: { current: 10, max: 12 },
  currency: { gp: 5, sp: 0 },
  inventory: [row("a1", "Rope"), row("a2", "Torch", 5)],
  attacks: [],
  actions: [],
  ...patch,
});

test("a claimed row and claimed coins survive an unsaved edit, and so does the edit", () => {
  const base = sheet();
  const draft = sheet({
    hp: { current: 7, max: 12 },
    inventory: [
      row("a2", "Torch", 4),
      row("a1", "Rope"),
      row("b1", "My own find"),
    ],
  });
  const host = sheet({
    currency: { gp: 25, sp: 0 },
    inventory: [...base.inventory, row("c1", "Tarnished ring")],
  });
  const before = JSON.stringify([base, draft, host]);
  const {
    base: next,
    sheet: merged,
    conflicts,
  } = rebaseDraft(base, draft, host);
  assert.deepEqual(conflicts, []);
  assert.equal(merged.hp.current, 7);
  assert.equal(merged.currency.gp, 25);
  assert.deepEqual(
    merged.inventory.map((r) => [r.name, r.qty]),
    [
      ["Torch", 4],
      ["Rope", 1],
      ["My own find", 1],
      ["Tarnished ring", 1],
    ],
  );
  assert.equal(JSON.stringify([base, draft, host]), before);
  // What is sent next touches the inventory and hit points, not the coins.
  assert.deepEqual(
    sheetPatch(next, merged).changes.map((c) => c.path.join(".")),
    ["hp.current", "inventory"],
  );
});

test("only what both sides changed is a conflict, and it gets the host's value", () => {
  const draft = sheet({
    hp: { current: 7, max: 12 },
    currency: { gp: 4, sp: 0 },
  });
  const host = sheet({ currency: { gp: 25, sp: 0 } });
  const merged = rebaseDraft(sheet(), draft, host);
  assert.deepEqual(merged.conflicts, [["currency", "gp"]]);
  assert.equal(merged.sheet.currency.gp, 25);
  assert.equal(merged.sheet.hp.current, 7);
});

test("rows changed on both sides are reported, never merged by name", () => {
  const edited = sheet({
    inventory: [row("a1", "Rope", 3), row("a2", "Torch", 5)],
  });
  const host = (rows) => sheet({ inventory: rows });
  const conflict = (theirs) =>
    rebaseDraft(sheet(), edited, host(theirs)).conflicts;
  assert.deepEqual(conflict([row("a1", "Rope", 2), row("a2", "Torch", 5)]), [
    ["inventory"],
  ]);
  // Taken off the sheet by an undo while its amount was being edited.
  assert.deepEqual(conflict([row("a2", "Torch", 5)]), [["inventory"]]);
  // Another field of the same row goes together with the amount.
  const named = rebaseDraft(
    sheet(),
    edited,
    host([row("a1", "Silk rope"), row("a2", "Torch", 5)]),
  );
  assert.deepEqual(named.conflicts, []);
  assert.deepEqual(named.sheet.inventory[0], row("a1", "Silk rope", 3));
  // A row of the same name stays a row of its own.
  const twice = rebaseDraft(
    sheet(),
    edited,
    host([...sheet().inventory, row("c1", "Rope")]),
  );
  assert.deepEqual(
    twice.sheet.inventory.map((r) => r.qty),
    [3, 5, 1],
  );
});

test("a row deleted here stays deleted when something else lands", () => {
  const draft = sheet({ inventory: [row("a2", "Torch", 5)] });
  const host = sheet({
    inventory: [...sheet().inventory, row("c1", "Ring")],
  });
  const merged = rebaseDraft(sheet(), draft, host);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(
    merged.sheet.inventory.map((r) => r.id),
    ["a2", "c1"],
  );
});

test("rows from older files are matched only while they are the same rows", () => {
  // Each read makes up new IDs for these.
  const legacy = (ids, names = ["Rope", "Torch"]) =>
    names.map((name, i) => ({ ...row(ids[i], name), _fromIndex: i }));
  const base = sheet({ inventory: legacy(["t1", "t2"]) });
  const draft = sheet({
    inventory: legacy(["t1", "t2"]).map((r, i) => (i ? r : { ...r, qty: 9 })),
  });
  const claimed = rebaseDraft(
    base,
    draft,
    sheet({ inventory: [...legacy(["u1", "u2"]), row("c1", "Ring")] }),
  );
  assert.deepEqual(claimed.conflicts, []);
  assert.deepEqual(
    claimed.sheet.inventory.map((r) => [r.name, r.qty]),
    [
      ["Rope", 9],
      ["Torch", 1],
      ["Ring", 1],
    ],
  );
  const reordered = rebaseDraft(
    base,
    draft,
    sheet({ inventory: legacy(["u1", "u2"], ["Torch", "Rope"]) }),
  );
  assert.deepEqual(reordered.conflicts, [["inventory"]]);
});

test("an attack loses its link to an item that was taken off the sheet", () => {
  const attack = (name) => ({ id: "d1", name, itemId: "a1" });
  const merged = rebaseDraft(
    sheet({ attacks: [attack("Whip")] }),
    sheet({ attacks: [attack("Rope trick")] }),
    sheet({
      attacks: [{ ...attack("Whip"), itemId: "" }],
      inventory: [row("a2", "Torch", 5)],
    }),
  );
  assert.equal(merged.sheet.attacks[0].itemId, "");
  assert.equal(merged.sheet.attacks[0].name, "Rope trick");
});

// ---- The GM's editor ----------------------------------------------------------

const entry = (patch = {}) => ({
  id: "00000001",
  state: "prepared",
  item: "ring",
  name: null,
  qty: 1,
  coins: null,
  remainingQty: 1,
  remainingCoins: null,
  weight: "",
  notes: "",
  gmNotes: "",
  publicName: "Unidentified item",
  problem: null,
  ...patch,
});
const pages = [
  { id: "ring", type: "item", name: "Ring of Doom" },
  { id: "rope", type: "item", name: "Rope", shared: true },
  { id: "map", type: "item", name: "Map", shared: true, audience: ["mira"] },
  { id: "inn", type: "place", name: "Inn", shared: true },
];

test("the name players get never gives a private title away", () => {
  const called = (item, name = "") =>
    model.publicName({ coin: false, item, name }, pages);
  assert.equal(called("ring"), "Unidentified item");
  assert.equal(called("ring", " Tarnished ring "), "Tarnished ring");
  assert.equal(called("rope"), "Rope");
  // Shared with one player only is not shared with everyone.
  assert.equal(called("map"), "Unidentified item");
  assert.equal(called("inn"), "Unidentified item");
  assert.equal(called("missing"), "Unidentified item");
  assert.equal(
    model.publicName({ coin: true, item: "", name: "" }, []),
    "Coins",
  );
});

test("an edit names only what it changes, with what that was", () => {
  const start = entry({ notes: "Dusty", qty: 3 });
  const draft = { ...model.draftOf(start), notes: "Clean" };
  assert.deepEqual(model.changesTo(start, model.fieldsOf(draft)), {
    expected: { notes: "Dusty" },
    fields: { notes: "Clean" },
  });
  assert.equal(
    model.changesTo(start, model.fieldsOf(model.draftOf(start))),
    null,
  );
  const coins = entry({ item: null, qty: null, coins: { sp: 1, gp: 2 } });
  assert.equal(model.changesTo(coins, { coins: { gp: 2, sp: 1 } }), null);
});

test("the form says what is wrong before anything is sent", () => {
  const draft = { ...model.NEW_ENTRY, name: "Rope" };
  assert.deepEqual(model.fieldsOf(draft).qty, 1);
  for (const bad of [
    { qty: "0" },
    { qty: "1.5" },
    { name: " " },
    { coin: true },
    { coin: true, coins: { gp: "-1" } },
  ])
    assert.equal(typeof model.fieldsOf({ ...draft, ...bad }), "string");
  assert.deepEqual(model.unitsIn(" crowns, credits,,crowns "), [
    "crowns",
    "credits",
  ]);
});

test("a sheet row finds its page only while the claim stands", () => {
  const claim = { entry: "00000001", character: "ash", row: "c1" };
  const at = (state) =>
    model.itemOfRow(
      { entries: [entry()], claims: [{ ...claim, state }] },
      "ash",
      "c1",
    );
  assert.equal(at("done"), "ring");
  assert.equal(at("returned"), null);
  assert.equal(model.itemOfRow(null, "ash", "c1"), null);
});

// ---- The player's copy --------------------------------------------------------

test("a joined player's stash follows the host and never outlives it", async (t) => {
  let next = Promise.withResolvers();
  const kept = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  t.after(() => {
    if (kept) Object.defineProperty(globalThis, "localStorage", kept);
    else delete globalThis.localStorage;
  });
  t.mock.method(table, "nextEvent", () => next.promise);
  t.mock.method(table, "leave", async () => {});
  t.mock.method(table, "discoverStop", async () => {});
  t.mock.method(table, "join", async () => ({
    address: "host",
    playerName: "Mira",
    playerId: "mira",
    gm: false,
    info: { name: "World", version: 1, players: [] },
  }));
  const frame = async (extra) => {
    const last = next;
    next = Promise.withResolvers();
    last.resolve({ version: 1, gm: false, spotlightSeq: 0, ...extra });
    await setImmediate();
    return useTableStore.getState().stash;
  };
  const delta = (reset) => ({ delta: { reset, removed: [], upserts: [] } });
  const open = { open: true, entries: [{ id: "00000001", name: "Rope" }] };

  await useTableStore.getState().join("host", "Mira");
  assert.equal(useTableStore.getState().stash, null);
  // An older host never mentions one.
  assert.equal(await frame(delta(true)), null);
  assert.deepEqual(await frame({ stash: open }), open);
  assert.deepEqual(await frame(delta(false)), open);
  assert.equal(await frame({ stash: { open: false, entries: [] } }), null);
  await frame({ stash: open });
  // A new connection, or a new person, that is not told of a stash.
  assert.equal(await frame(delta(true)), null);
  await frame({ stash: open });
  await useTableStore.getState().leave();
  assert.equal(useTableStore.getState().stash, null);
});

test("the phone page never sets what the host sends as HTML", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.doesNotMatch(
    read("../src/lib/party-stash-page.js"),
    /innerHTML|insertAdjacentHTML|outerHTML/,
  );
  assert.match(
    read("../src-tauri/web/player.html"),
    /id="stash-btn"[^>]*hidden/,
  );
});
