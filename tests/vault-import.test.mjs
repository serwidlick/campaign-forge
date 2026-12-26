import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The panel, store and wrappers must see the desktop app.
const calls = [];
let answer = () => null;
let channel = 0;
const native = {
  __TAURI_INTERNALS__: {
    invoke: async (command, args) => {
      calls.push([command, args]);
      return answer(command, args);
    },
    transformCallback: () => ++channel,
    unregisterCallback() {},
  },
};
globalThis.window = native;

const review = await loadModule("/tests/vault-import-fixture.mjs");
const {
  ImportedProperties,
  ImportMenu,
  Report,
  setRemoteGm,
  storage,
  store,
  vault,
  VaultImportPanel,
} = review;

const note = (key, more = {}) => ({
  key,
  folder: "",
  name: key.replace(/\.md$/, ""),
  kind: "note",
  reason: null,
  tags: [],
  warnings: [],
  missing: [],
  ambiguous: [],
  files: [],
  state: "new",
  pageId: null,
  renamedFrom: null,
  shared: false,
  pageChanges: false,
  ...more,
});
const none = new Set();
const D = review.NO_DECISIONS;
const twins = (chosen = null) => [
  { target: "Inn", matches: ["N/Inn.md", "S/Inn.md"], nearest: null, chosen },
];
const report = {
  id: "record",
  name: "Vault",
  importedAt: "2026-12-24T12:00:00Z",
  created: ["new-1"],
  updated: [],
  skipped: [],
  unconverted: [],
  unlisted: 0,
  missing: [],
};

test("each state starts with the choice that cannot lose or reveal anything", () => {
  const usual = (more) => review.actionOf(note("A.md", more), D, none);
  assert.equal(usual({}), "import");
  assert.equal(usual({ state: "unchanged" }), "skip");
  assert.equal(usual({ state: "changed", pageChanges: true }), "update");
  assert.equal(usual({ state: "edited" }), "skip");
  assert.equal(usual({ state: "deleted" }), "skip");
  assert.equal(usual({ state: "renamed" }), null);
  const shared = { state: "changed", shared: true };
  assert.equal(usual({ ...shared, pageChanges: true }), "skip");
  assert.equal(usual({ ...shared, pageChanges: false }), "update");
  // The GM can still choose it.
  const chosen = { ...D, actions: { "A.md": "update" } };
  assert.equal(
    review.actionOf(
      note("A.md", { ...shared, pageChanges: true }),
      chosen,
      none,
    ),
    "update",
  );
});

test("a page of the same kind and name is skipped, whatever kind is chosen", () => {
  const pages = review.pagesByName([
    { type: "location", name: " the CAFE\u0301 " },
  ]);
  const cafe = note("The Caf\u00e9.md", { name: "The Caf\u00e9" });
  assert.equal(review.actionOf(cafe, D, pages), "import");
  const place = {
    ...D,
    fallback: "location",
    actions: { [cafe.key]: "import" },
  };
  assert.equal(review.actionOf(cafe, place, pages), "skip");
  assert.deepEqual(review.actionsFor(cafe, place, pages), ["skip", "separate"]);
  assert.deepEqual(review.filterNotes([cafe], "present", place, pages), [cafe]);
  // One note's kind wins over the control for all unsorted notes, and that
  // control leaves notes with a suggestion alone.
  const one = review.chooseKind(place, [cafe], "lore");
  assert.equal(review.kindOf(cafe, one), "lore");
  assert.equal(
    review.kindOf(
      note("B.md", { kind: "item", reason: "folder Items" }),
      place,
    ),
    "item",
  );
});

test("links are chosen one by one or by name, and block the import until then", () => {
  const notes = [
    note("A.md", { ambiguous: twins(), files: ["a.png"] }),
    note("B.md", { ambiguous: twins(), files: ["a.png", "b.png"] }),
    note("C.md", { ambiguous: twins("S/Inn.md") }),
    note("D.md", { ambiguous: twins(), state: "unchanged", pageId: "d" }),
  ];
  const all = { name: "V", notes, skipped: [], missing: [] };
  assert.equal(review.summarise(all, D, none).waiting, 2);
  const one = review.chooseLink(notes, D, "A.md", "Inn", "N/Inn.md", false);
  assert.equal(review.summarise(all, one, none).waiting, 1);
  const every = review.chooseLink(notes, D, "A.md", "Inn", null, true);
  assert.equal(review.summarise(all, every, none).waiting, 0);
  const choices = review.toChoices(all, one, none);
  assert.deepEqual(choices.links, [
    { note: "A.md", target: "Inn", key: "N/Inn.md" },
  ]);
  assert.deepEqual(
    choices.notes.map((n) => [n.key, n.action]),
    [
      ["A.md", "import"],
      ["B.md", "import"],
      ["C.md", "import"],
    ],
  );
  const left = { ...D, actions: { "A.md": "skip", "B.md": "skip" } };
  assert.equal(review.summarise(all, left, none).waiting, 0);
  assert.deepEqual(review.summarise(all, D, none), {
    created: 3,
    updated: 0,
    files: 2,
    waiting: 2,
  });
});

test("an embedded PDF counts as the page it becomes, once", () => {
  const notes = [
    note("A.md", { files: ["map.png", "Rules.PDF"] }),
    note("B.md", {
      state: "changed",
      pageId: "b",
      files: ["Rules.PDF", "tides.pdf"],
    }),
    note("C.md", { state: "unchanged", pageId: "c", files: ["left.pdf"] }),
  ];
  const all = { name: "V", notes, skipped: [], missing: [] };
  const summary = review.summarise(all, D, none);
  assert.deepEqual(summary, { created: 3, updated: 1, files: 1, waiting: 0 });
  assert.equal(
    review.importLabel(summary),
    "Import 3 pages, update 1 page and copy 1 file",
  );
});

test("the button says what will happen", () => {
  const label = (created, updated, files) =>
    review.importLabel({ created, updated, files, waiting: 0 });
  assert.equal(label(418, 0, 63), "Import 418 pages and 63 files");
  assert.equal(label(1, 0, 0), "Import 1 page");
  assert.equal(label(0, 2, 1), "Update 2 pages and copy 1 file");
  assert.equal(
    label(1200, 2, 3),
    "Import 1,200 pages, update 2 pages and copy 3 files",
  );
  assert.equal(label(0, 0, 0), "Nothing to import");
});

const scan = (token, earlier = []) => ({
  token,
  name: "Vault",
  notes: 1,
  earlier,
});
const open = () =>
  store.setState({
    campaign: { id: "game", path: "/game", name: "Game" },
    elements: [],
  });

test("a review goes from folder to report and can be run once", async (t) => {
  t.after(() => vault.getState().reset());
  open();
  storage.listElements = async () => [];
  calls.length = 0;
  answer = (command) =>
    ({
      pick_vault: scan("t1", [{ id: "old", importedAt: "", pages: 3 }]),
      review_vault: {
        name: "Vault",
        notes: [note("A.md"), note("B.md", { state: "unchanged" })],
        skipped: [],
        missing: [],
      },
      import_vault: report,
    })[command] ?? null;
  await vault.getState().choose();
  // The same name does not prove it is the same vault: the GM says.
  assert.equal(vault.getState().stage, "vault");
  await vault.getState().compare("old");
  assert.equal(vault.getState().stage, "review");
  await vault.getState().run();
  assert.equal(vault.getState().stage, "done");
  assert.deepEqual(vault.getState().report, report);
  assert.equal(vault.getState().scan, null);
  const sent = (name) => calls.find(([command]) => command === name)[1];
  assert.equal(sent("review_vault").earlier, "old");
  assert.deepEqual(sent("import_vault").choices, {
    notes: [{ key: "A.md", kind: "note", action: "import" }],
    links: [],
    firstPictureIsPortrait: false,
  });
  // No path on this disk is ever sent.
  assert.deepEqual(Object.keys(sent("pick_vault")).sort(), ["job", "progress"]);
});

test("failure keeps the choices; Cancel, a closed picker and another campaign do not import", async (t) => {
  t.after(() => vault.getState().reset());
  open();
  const get = vault.getState;
  answer = () => null;
  await get().choose();
  assert.equal(get().stage, "idle");
  assert.equal(get().error, null);

  let release;
  answer = (command) => {
    if (command === "pick_vault") return scan("t2");
    if (command === "review_vault")
      return { name: "Vault", notes: [note("A.md")], skipped: [], missing: [] };
    if (command === "import_vault")
      return new Promise((resolve, reject) => {
        release = { resolve, reject };
      });
    return null;
  };
  await get().choose();
  assert.equal(get().stage, "review");
  get().decide((d) => ({ ...d, portrait: true }));
  let running = get().run();
  await new Promise((r) => setTimeout(r));
  release.reject("The campaign changed.");
  await running;
  assert.equal(get().stage, "review");
  assert.equal(get().error, "The campaign changed.");
  assert.equal(get().decisions.portrait, true);

  calls.length = 0;
  running = get().run();
  await new Promise((r) => setTimeout(r));
  get().cancel();
  assert.equal(calls.at(-1)[0], "cancel_import");
  release.reject("Import cancelled.");
  await running;
  assert.equal(get().stage, "review");
  assert.equal(get().error, null);

  // A late answer for a campaign that is no longer open is dropped.
  running = get().run();
  await new Promise((r) => setTimeout(r));
  store.setState({ campaign: { id: "other", path: "/other", name: "Other" } });
  assert.equal(get().stage, "idle");
  assert.ok(
    calls.some(([c, args]) => c === "discard_vault" && args.token === "t2"),
  );
  release.resolve(report);
  await running;
  assert.equal(get().stage, "idle");
  assert.equal(get().report, null);
});

test("the review shows warnings, needs choices and escapes vault text", (t) => {
  t.after(() => vault.getState().reset());
  open();
  const markup = () =>
    renderToStaticMarkup(createElement(VaultImportPanel, { onClose() {} }));
  assert.match(markup(), /may\s+download files/);
  const review = {
    name: "Vault",
    notes: [
      note("<img src=x>.md", { ambiguous: twins(), warnings: ["Careful"] }),
      note("Public.md", {
        state: "changed",
        pageId: "p",
        shared: true,
        pageChanges: true,
      }),
      ...Array.from({ length: 150 }, (_, n) => note("Extra " + n + ".md")),
    ],
    skipped: [{ key: "Board.canvas", reason: "Stays in the vault." }],
    missing: ["Gone.md"],
  };
  // Server rendering reads a store's initial state.
  const initial = vault.getInitialState();
  const before = { ...initial };
  t.after(() => Object.assign(initial, before));
  const show = (state) => {
    Object.assign(initial, before, state);
    return markup();
  };
  const html = show({ stage: "review", scan: scan("t"), review });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /1 note needs a choice/);
  assert.match(html, /This page is shared/);
  assert.match(html, /Page 1 of 2/);
  assert.match(html, /Board\.canvas/);
  assert.match(html, /Gone\.md/);
  assert.match(html, /disabled=""[^>]*>Import 151 pages/);
  assert.match(
    show({
      stage: "importing",
      progress: { phase: "saving", done: 0, total: 0 },
    }),
    /disabled=""[^>]*>Cancel/,
  );
  assert.match(
    renderToStaticMarkup(createElement(Report, { report })),
    /1 page created/,
  );
});

test("the import menu offers a vault only where the campaign is held", (t) => {
  t.after(() => setRemoteGm(false));
  const markup = () =>
    renderToStaticMarkup(
      createElement(ImportMenu, { active: null, onOpen() {}, onClose() {} }),
    );
  assert.match(markup(), /PDF or text/);
  assert.match(markup(), /Obsidian vault or Markdown folder/);
  setRemoteGm(true);
  assert.match(markup(), /aria-label="Import a PDF"/);
  assert.doesNotMatch(markup(), /vault/i);
});

test("imported properties are copied only when players would not receive them", async (t) => {
  answer = (command) =>
    command === "imported_properties"
      ? { source: "Vault", key: "A.md", properties: "status: dead\n" }
      : null;
  let view;
  const copied = [];
  const render = await mount(
    t,
    ({ canCopy = true }) => {
      view = ImportedProperties({
        id: "a",
        canCopy,
        onCopy: (yaml) => copied.push(yaml),
      });
    },
    () => Object.assign(globalThis.window, native),
  );
  await act(async () => new Promise((r) => setTimeout(r)));
  const button = () => find(view, (p) => p.onClick).props;
  assert.equal(button().disabled, false);
  button().onClick();
  assert.deepEqual(copied, ["status: dead\n"]);
  await render({ canCopy: false });
  assert.equal(button().disabled, true);
});
