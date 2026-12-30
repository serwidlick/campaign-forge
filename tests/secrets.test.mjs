import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { loadModule } from "./load-module.mjs";

const [
  model,
  { storage, store },
  { findTool },
  { clueGroups, kindForPlayers, viewForElement },
  { catalog },
  { published },
  { templateFor },
  { playerSectionStatus },
] = await loadModule([
  "/src/features/secrets/secret-model.ts",
  "/tests/store-fixture.mjs",
  "/src/features/agent/agent-tools.ts",
  "/src/features/player/player-views.ts",
  "/src/features/scenes/model.ts",
  "/src/features/map/fog-model.ts",
  "/src/features/templates/templates.ts",
  "/src/features/player/player-model.ts",
]);

const page = (id, type, extra = {}) => ({
  id,
  type,
  name: id,
  tags: [],
  links: [],
  ...extra,
});
const secret = (id, record = {}, extra = {}) =>
  page(id, "secret", { secret: { version: 1, ...record }, ...extra });
const row = (id, by, extra = {}) => ({ id, by, at: "2027-01-09", ...extra });
const names = (list) => list.map((e) => (e.secret?.id ? e.secret.id : e.id));

// ---- Reading the record -------------------------------------------------------

test("an entry that names people badly covers nobody", () => {
  const bad = [undefined, null, "", "mira", [], ["mira", 3], ["mi ra"], {}];
  for (const by of bad) {
    const e = secret("s", { learned: [row("r", by, { sent: true })] });
    const [entry] = model.readSecret(e).learned;
    assert.equal(entry.by, null, JSON.stringify(by));
    assert.equal(model.covers(entry, "mira"), false);
    assert.deepEqual(names(model.notKnownYet([e], "mira")), ["s"]);
    assert.deepEqual(names(model.notKnownYet([e], null)), ["s"]);
    assert.deepEqual(model.unsentSecrets([e]), []);
  }
});

test("a newer or damaged record is not read, and stays a secret", () => {
  for (const value of [{ version: 2 }, "text", null, [], { title: "x" }]) {
    const e = page("s", "secret", { secret: value });
    assert.equal(model.readSecret(e).readable, false);
    assert.equal(model.holdsSecret(e), true);
    assert.deepEqual(model.secretsOf([e]), []);
  }
  assert.equal(model.readSecret(page("s", "secret")).readable, true);
  assert.equal(model.holdsSecret(page("l", "lore", { secret: null })), true);
  assert.equal(model.holdsSecret(page("l", "lore")), false);
});

// ---- The Secrets view ---------------------------------------------------------

test("what a player does not know yet", () => {
  const all = [
    secret("everyone", { learned: [row("a", "party")] }),
    secret("mira", { learned: [row("b", ["mira"])] }),
    secret("nobody"),
  ];
  assert.deepEqual(names(model.notKnownYet(all, "mira")), ["nobody"]);
  assert.deepEqual(names(model.notKnownYet(all, "tam")), ["mira", "nobody"]);
  assert.deepEqual(names(model.notKnownYet(all, null)), ["nobody"]);
  // Someone who only has the phone app is a player, whatever was set before.
  const app = { playerApp: true };
  assert.deepEqual(
    names(
      model.learnersIn([
        { id: "gm", gm: true, devices: [] },
        { id: "gm with the app too", gm: true, devices: [app, {}] },
        { id: "app only", gm: true, devices: [app] },
        { id: "player", gm: false, devices: [] },
      ]),
    ),
    ["app only", "player"],
  );
});

test("fragile counts distinct pages that still exist and are open", () => {
  const way = (id, element, extra) => ({ id, element, ...extra });
  const all = [
    page("ivel", "character"),
    page("ledger", "item"),
    secret("two rows, one NPC", {
      sources: [way("a", "ivel"), way("b", "ivel")],
    }),
    secret("closed", {
      sources: [way("a", "ivel", { closed: true }), way("b", "gone")],
    }),
    secret("safe", { sources: [way("a", "ivel"), way("b", "ledger")] }),
    secret("known", { learned: [row("a", ["mira"])] }),
  ];
  assert.deepEqual(
    model.fragile(all).map((f) => [f.secret.id, f.ways]),
    [
      ["closed", []],
      ["two rows, one NPC", ["ivel"]],
    ],
  );
});

test("discoveries group by session, with lost sessions and players named so", () => {
  const all = [
    page("s7", "session", { number: 7 }),
    page("s8", "session", { number: 8 }),
    secret("a", {
      learned: [
        row("1", ["mira"], { session: "s7" }),
        row("2", ["gone"], { session: "s8" }),
        row("3", "party"),
        row("4", ["tam"], { session: "deleted" }),
      ],
    }),
  ];
  assert.deepEqual(
    model
      .learnedBySession(all)
      .map((g) => [g.id, g.session?.id, g.found.map((f) => f.entry.id)]),
    [
      ["s8", "s8", ["2"]],
      ["s7", "s7", ["1"]],
      ["deleted", undefined, ["4"]],
      [null, undefined, ["3"]],
    ],
  );
  const players = [{ id: "mira", name: "Mira" }];
  assert.equal(
    model.whoLabel(["mira", "gone"], players),
    "Mira, Unknown player",
  );
});

test("removing an entry says whether anybody loses the page", () => {
  const covered = (learned, id) =>
    model.stillCovered(secret("s", { learned }), id);
  const sent = { sent: true };
  const mira = row("m", ["mira"], sent);
  assert.equal(covered([mira], "m"), false);
  assert.equal(covered([mira, row("p", "party", sent)], "m"), true);
  assert.equal(covered([mira, row("p", "party", sent)], "p"), false);
  // One that was only recorded lets nobody keep it.
  assert.equal(covered([mira, row("p", "party")], "m"), false);
  assert.equal(covered([row("m", ["mira"])], "m"), null);
});

test("a page and an encounter lead to the secrets they can give away", () => {
  const all = [
    secret("a", { sources: [{ id: "1", element: "ivel" }] }),
    secret("b", { sources: [{ id: "2", element: "ledger" }] }),
    page("fake", "lore", {
      secret: { version: 1, sources: [{ id: "3", element: "ivel" }] },
    }),
  ];
  assert.deepEqual(
    model.revealsOf(all, ["ivel"]).map((r) => [r.secret.id, r.source.id]),
    [["a", "1"]],
  );
  assert.equal(
    model.likelySession([
      page("nine", "session", { number: 9 }),
      page("eight", "session", { number: 8 }),
      page("seven", "session", { number: 7, status: "played" }),
    ]),
    "eight",
  );
});

test("a new secret starts with an empty section, and is never shared or shown", () => {
  for (const rules of ["generic", "dnd5e"]) {
    const { body } = templateFor(rules, "secret");
    assert.equal(playerSectionStatus(body), "section");
    assert.match(body, /## Players know\s*$/);
  }
  const stray = { shared: true, portrait: "assets/images/x.png" };
  const kept = page("old", "lore", { secret: { version: 1 }, ...stray });
  const all = [secret("s", {}, stray), kept];
  assert.equal(published(all[0]), false);
  assert.equal(published(kept), false);
  const sources = catalog(all, []);
  assert.deepEqual([sources.handout, sources.portrait], [[], []]);
});

// ---- Saving -------------------------------------------------------------------

const onDisk = {
  ...secret("s", { title: "Old" }),
  name: "Ivel forged it",
  body: "\nPrivate\n",
  version: "v1",
};
const op = { type: "setTitle", title: "New" };
const settled = {
  ...onDisk,
  version: "v2",
  secret: { version: 1, title: "New" },
};

beforeEach(() => {
  storage.listElements = async () => [settled];
  storage.readElement = async () => settled;
  store.setState({
    campaign: { id: "c", path: "folder" },
    elements: [onDisk],
    selectedId: "s",
    // What an editor holds: the same text without the writer's blank lines.
    selected: { ...onDisk, body: "Private" },
    paneIds: [],
    loaded: {},
    conflicts: {},
    error: null,
  });
});

test("a change to the record keeps the open text and the saved version", async () => {
  const calls = [];
  storage.editSecret = async (input) => (calls.push(input), settled);
  await store.getState().editSecret("s", op);
  assert.deepEqual(calls, [{ campaignId: "c", id: "s", op }]);
  const { selected, elements } = store.getState();
  assert.equal(selected.body, "Private");
  assert.equal(selected.version, "v2");
  assert.equal(selected.secret.title, "New");
  assert.equal(elements[0].secret.title, "New");
  assert.equal("body" in elements[0], false);
});

test("a change to a page that is not open updates the list", async () => {
  store.setState({ selectedId: null, selected: null });
  storage.editSecret = async () => settled;
  await store.getState().editSecret("s", op);
  assert.equal(store.getState().elements[0].secret.title, "New");
  assert.equal(store.getState().selected, null);
});

test("text changed elsewhere is loaded, not claimed as our own version", async () => {
  const theirs = { ...settled, body: "\nTheirs\n", version: "v3" };
  storage.editSecret = async () => theirs;
  storage.readElement = async () => theirs;
  await store.getState().editSecret("s", op);
  const { selected } = store.getState();
  assert.equal(selected.body, "\nTheirs\n");
  assert.equal(selected.version, "v3");
});

test("a lost answer is an error that still shows what was saved", async () => {
  storage.editSecret = async () => {
    throw new Error("offline");
  };
  await assert.rejects(store.getState().editSecret("s", op), /offline/);
  assert.equal(store.getState().elements[0].secret.title, "New");
  // The queue goes on, and the same request can be sent again.
  storage.editSecret = async () => settled;
  await store.getState().editSecret("s", op);
});

test("an unresolved conflict stops the change", async () => {
  let called = false;
  storage.editSecret = async () => ((called = true), settled);
  store.setState({ conflicts: { s: true } });
  await assert.rejects(store.getState().editSecret("s", op));
  assert.equal(called, false);
});

test("a page that becomes a secret, or stops being one, is not left shared", async () => {
  const lore = { ...onDisk, type: "lore", shared: true };
  delete lore.secret;
  store.setState({ selected: lore });
  storage.changeElementKind = async () => ({
    ...lore,
    type: "secret",
    shared: false,
    secret: { version: 1 },
    version: "v2",
  });
  await store.getState().changeElementKind("s", "secret");
  assert.equal(store.getState().selected.shared, false);
  assert.deepEqual(store.getState().selected.secret, { version: 1 });
  storage.changeElementKind = async () => ({
    ...lore,
    shared: false,
    version: "v3",
  });
  await store.getState().changeElementKind("s", "lore");
  assert.equal(store.getState().selected.shared, false);
  assert.equal(model.holdsSecret(store.getState().selected), false);
});

// ---- The assistant ------------------------------------------------------------

test("the assistant writes a secret's text and nothing that could reveal it", async () => {
  const saves = [];
  let existing = onDisk;
  storage.readElement = async () => existing;
  storage.createElement = async (...args) => (saves.push(args), onDisk);
  storage.saveElement = async (input) => (saves.push(input), onDisk);
  const create = (input) =>
    findTool("create_element").run({ kind: "secret", name: "X", ...input });
  const update = (input) =>
    findTool("update_element").run({ id: "s", ...input });
  for (const fields of [
    { secret: { version: 1 } },
    { secret: null },
    { shared: true },
    { audience: [] },
    { type: "lore" },
  ]) {
    assert.match(await create({ fields }), /^INVALID_INPUT/);
    assert.match(await update({ fields }), /^INVALID_INPUT/);
  }
  const lore = { kind: "lore", fields: { secret: { version: 1 } } };
  assert.match(await create(lore), /^INVALID_INPUT/);
  assert.deepEqual(saves, []);
  assert.match(await create({ body: "Draft" }), /^Created secret/);
  assert.match(await update({ append: "More" }), /^Updated secret/);
  // Players read this one already: a word more would reach them.
  saves.length = 0;
  existing = {
    ...onDisk,
    secret: { version: 1, learned: [row("r", ["mira"], { sent: true })] },
  };
  assert.match(await update({ append: "More" }), /^INVALID_INPUT/);
  assert.match(await update({ body: "All" }), /^INVALID_INPUT/);
  assert.deepEqual(saves, []);
});

// ---- Players ------------------------------------------------------------------

const table = [
  page("s7", "session", { number: 7 }),
  page("s8", "session", { number: 8 }),
  page("a", "secret", { learnedIn: "s7" }),
  page("b", "secret", { learnedIn: "s8" }),
  page("c", "secret"),
  // A session this player cannot see, and a page that is not a session.
  page("d", "secret", { learnedIn: "hidden" }),
  page("e", "secret", { learnedIn: "a" }),
];
const clues = table.filter((e) => e.type === "secret");
const grouped = [
  ["s8", ["b"]],
  ["s7", ["a"]],
  [undefined, ["c", "d", "e"]],
];
const shape = (groups) =>
  Array.from(groups, (g) => [g.session?.id, Array.from(g.clues, (e) => e.id)]);

test("players read clues, under the sessions they can see", () => {
  assert.equal(kindForPlayers("secret").label, "Clue");
  assert.equal(kindForPlayers("secret").plural, "Clues");
  assert.equal(kindForPlayers("quest").label, "Quest");
  assert.equal(viewForElement(clues[0]), "lore");
  assert.deepEqual(shape(clueGroups(clues, table)), grouped);
});

test("the phone page groups clues the same way", () => {
  const html = readFileSync(
    new URL("../src-tauri/web/player.html", import.meta.url),
    "utf8",
  );
  const from = html.indexOf("/** The session a clue was learned in");
  const to = html.indexOf("// ---- Assets", from);
  assert.ok(from > 0 && to > from);
  const groups = runInNewContext(
    `${html.slice(from, to)}; clueGroups(state.elements.filter((e) => e.type === "secret"))`,
    { state: { elements: table } },
  );
  assert.deepEqual(shape(groups), grouped);
  assert.match(html, /\["secret", "Clue", "Clues"\]/);
});
