import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadModule } from "./load-module.mjs";

// The panels, store and wrappers must see the desktop app.
const calls = [];
let answer = () => null;
let channel = 0;
globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: async (command, args) => {
      calls.push([command, args]);
      return answer(command, args);
    },
    transformCallback: () => ++channel,
    unregisterCallback() {},
  },
};

const all = await loadModule("/tests/adventure-pack-fixture.mjs");
const { packs, storage, store } = all;
const get = packs.getState;
const tick = () => new Promise((r) => setTimeout(r));
const sent = (name) =>
  calls.filter(([c]) => c === name).map(([, args]) => args);

const row = (id, more = {}) => ({
  id,
  kind: "location",
  name: id,
  group: "needed",
  why: "Linked from Arc",
  included: true,
  playerCharacter: false,
  ...more,
});
const page = (id, more = {}) => ({
  id,
  kind: "location",
  name: id,
  playerCharacter: false,
  path: `elements/location/${id}.md`,
  notes: [],
  ...more,
});
const view = {
  token: "t",
  packId: "p",
  release: 1,
  title: "The Dock",
  author: "",
  terms: "",
  description: "",
  contentNotes: ["spiders"],
  rules: "dnd5e",
  createdAt: "2026-12-24T12:00:00Z",
  root: "inn",
  bytes: 2048,
  pages: [page("inn"), page("cave")],
  files: [{ path: "assets/docs/tides.pdf", bytes: 10, size: null }],
};
const built = { ...view, changes: {}, names: [], fileName: "dock.zip" };
const incoming = { ...view, earlier: null, states: {}, gone: [] };
const report = {
  id: "record",
  name: "The Dock",
  importedAt: "2026-12-24T12:00:00Z",
  created: ["new-1"],
  updated: [],
  skipped: [],
  unconverted: [
    { key: "Inn", text: "", reason: "Has no Players know section." },
  ],
  unlisted: 0,
  missing: [],
  root: "new-1",
};
const details = { ...built, title: "The Dock" };
const open = (id = "game") =>
  store.setState({
    campaign: { id, path: "/" + id, name: "Game" },
    elements: [],
  });

test("ticks are kept apart from what the adventure brings along", () => {
  let s = { ...all.NO_SELECTION, roots: ["arc"] };
  s = all.toggleRow(s, row("inn"));
  assert.deepEqual(s.exclude, ["inn"]);
  s = all.toggleRow(s, row("inn", { included: false }));
  assert.deepEqual([s.include, s.exclude], [[], []]);
  s = all.toggleRow(s, row("far", { group: "linked", included: false }));
  assert.deepEqual(s.include, ["far"]);
  // A player character is only ever in a pack by its own tick.
  const hero = row("hero", { playerCharacter: true, included: false });
  assert.deepEqual(all.toggleRow(s, hero).include, ["far", "hero"]);
  assert.equal(all.toggleRow(s, row("n", { group: "left" })), s);
  const more = all.addRoot({ ...s, exclude: ["inn"] }, "inn");
  assert.deepEqual([more.roots, more.exclude], [["arc", "inn"], []]);
  assert.deepEqual(
    all
      .groupRows([row("a", { group: "left" }), row("b")])
      .map(({ group }) => group),
    ["needed", "left"],
  );
});

test("an update keeps what the GM changed unless they say otherwise", () => {
  const states = {
    a: "changed",
    b: "edited",
    c: "deleted",
    d: "unchanged",
    e: "new",
  };
  const update = {
    ...incoming,
    pages: Object.keys(states).map((id) => page(id)),
    states,
    earlier: { release: 1, importedAt: "", state: "update" },
  };
  const none = all.NO_CHOICES;
  const actions = (choices) =>
    update.pages.map((p) => all.pageAction(update, choices, p.id)).join(" ");
  assert.equal(actions(none), "update keep skip keep add");
  assert.equal(
    all.importSummary(update, none).label,
    "Import 1 page, update 1 page",
  );
  const replace = all.togglePage(update, none, "b");
  assert.equal(actions(replace), "update replace skip keep add");
  assert.equal(all.togglePage(update, none, "c"), null);
  const skip = all.togglePage(update, all.togglePage(update, none, "a"), "e");
  assert.equal(actions(skip), "keep keep skip keep skip");
  assert.deepEqual(all.importSummary(update, skip), {
    label: "Finish the update",
    ready: true,
  });
  assert.equal(actions({ ...none, copy: true }), "add add add add add");
  assert.equal(all.mustCopy(incoming), false);
  assert.equal(all.mustCopy(update), false);
  const same = { ...update, earlier: { ...update.earlier, state: "same" } };
  assert.equal(all.mustCopy(same), true);
  const nothing = all.importSummary(incoming, {
    ...none,
    skip: ["inn", "cave"],
  });
  assert.equal(nothing.ready, false);
});

test("scenes are counted apart, and one from a newer app is left out", () => {
  const pack = {
    ...incoming,
    pages: [
      page("inn"),
      page("quay", { kind: "scene" }),
      page("future", { kind: "scene", unsupported: true }),
    ],
  };
  const none = all.NO_CHOICES;
  assert.equal(all.pageAction(pack, none, "future"), "skip");
  assert.equal(all.togglePage(pack, none, "future"), null);
  assert.equal(
    all.importSummary(pack, none).label,
    "Import 1 page and 1 scene",
  );
  assert.equal(all.describePages(pack.pages), "1 location, 2 scenes");
});

test("a changed selection or description throws the review away", async (t) => {
  t.after(() => get().reset());
  open();
  calls.length = 0;
  answer = (command) =>
    ({
      pack_contents: [row("arc")],
      past_packs: [
        {
          packId: "p",
          release: 3,
          savedAt: "",
          details,
          selection: all.NO_SELECTION,
        },
      ],
      review_pack: built,
      save_pack: "dock.zip",
    })[command] ?? null;
  get().begin(["arc"]);
  await tick();
  assert.deepEqual(sent("pack_contents")[0].selection.roots, ["arc"]);
  assert.equal(get().past.length, 1);
  // Nothing is filled in for the GM, the author least of all.
  assert.equal(get().details.author, "");
  get().describe({ ...get().details, title: "The Dock" });
  await get().review();
  assert.equal(get().step, "review");
  assert.equal(sent("review_pack")[0].packId, null);

  get().describe({ ...get().details, author: "Me" });
  assert.equal(get().exported, null);
  await get().review();
  await get().select({ ...get().selection, keepProgress: true });
  assert.equal(get().exported, null);
  assert.equal(sent("discard_pack").length, 2);

  await get().continuePack(get().past[0]);
  await get().review();
  assert.equal(sent("review_pack").at(-1).packId, "p");
  await get().save(true);
  assert.deepEqual([get().step, get().savedAs], ["saved", "dock.zip"]);
  const save = sent("save_pack")[0];
  assert.deepEqual([save.token, save.rights], ["t", true]);
  // The window never names a place on this disk.
  assert.ok(!JSON.stringify(save).includes("/game"));
});

test("a refused save keeps the review, and another campaign drops everything", async (t) => {
  t.after(() => get().reset());
  open();
  let release;
  answer = (command) => {
    if (command === "review_pack") return built;
    if (command === "save_pack") return null;
    if (command === "pick_pack") return incoming;
    if (command === "import_pack")
      return new Promise((resolve, reject) => (release = { resolve, reject }));
    return null;
  };
  get().begin([]);
  await get().review();
  // The GM closed the dialog.
  await get().save(true);
  assert.deepEqual([get().step, get().error], ["review", null]);
  answer = () => Promise.reject("The campaign changed since the review.");
  await get().save(true);
  assert.match(get().error, /changed since/);
  assert.equal(get().exported.token, "t");

  answer = (command) =>
    command === "pick_pack"
      ? incoming
      : command === "import_pack"
        ? new Promise((resolve, reject) => (release = { resolve, reject }))
        : null;
  await get().pick();
  assert.equal(get().imported.token, "t");
  let running = get().run();
  await tick();
  assert.equal(get().work, "importing");
  get().cancel();
  assert.equal(calls.at(-1)[0], "cancel_import");
  release.reject("Import cancelled.");
  await running;
  assert.deepEqual([get().work, get().error], [null, null]);
  assert.equal(get().imported.token, "t");

  running = get().run();
  await tick();
  open("other");
  assert.equal(get().imported, null);
  release.resolve(report);
  await running;
  assert.equal(get().report, null);
});

test("starting a pack leaves the one being imported alone", async (t) => {
  t.after(() => get().reset());
  open();
  storage.listElements = async () => [];
  let finish;
  answer = (command) =>
    command === "pick_pack"
      ? { ...incoming, token: "in" }
      : command === "review_pack"
        ? { ...built, token: "out" }
        : command === "import_pack"
          ? new Promise((resolve) => (finish = resolve))
          : null;
  // Neither side puts the other's review away.
  await get().pick();
  get().begin(["arc"]);
  assert.equal(get().imported.token, "in");
  await get().review();
  assert.equal(get().exported.token, "out");
  get().startOver();
  assert.deepEqual([get().imported, get().exported.token], [null, "out"]);
  await get().pick();
  assert.equal(get().exported.token, "out");

  calls.length = 0;
  const running = get().run();
  await tick();
  get().begin(["inn"]);
  assert.deepEqual(get().selection.roots, ["inn"]);
  assert.equal(get().work, "importing");
  assert.equal(sent("cancel_import").length, 0);
  finish(report);
  await running;
  assert.deepEqual([get().work, get().report], [null, report]);
  get().begin([]);
  assert.equal(get().report, report);

  // A pack being made is dropped for the next one, as before.
  answer = (command) =>
    command === "review_pack" ? new Promise(() => {}) : null;
  void get().review();
  await tick();
  get().begin([]);
  assert.equal(get().work, null);
  assert.equal(sent("cancel_import").length, 1);
});

test("an import goes from file to report", async (t) => {
  t.after(() => get().reset());
  open();
  storage.listElements = async () => [];
  calls.length = 0;
  const same = {
    ...incoming,
    earlier: { release: 1, importedAt: "2026-12-01T00:00:00Z", state: "same" },
  };
  answer = (command) =>
    ({ pick_pack: same, import_pack: report })[command] ?? null;
  await get().pick();
  assert.equal(get().choices.copy, true);
  await get().run();
  assert.equal(get().report.root, "new-1");
  assert.deepEqual(sent("import_pack")[0].choices, {
    skip: [],
    replace: [],
    copy: true,
  });
  assert.deepEqual(Object.keys(sent("pick_pack")[0]).sort(), [
    "job",
    "progress",
  ]);
});

test("panels warn first, escape pack text and hold back the last button", (t) => {
  const initial = packs.getInitialState();
  const before = { ...initial };
  t.after(() => Object.assign(initial, before));
  const show = (Panel, state) => {
    Object.assign(initial, before, state);
    return renderToStaticMarkup(createElement(Panel, { onClose() {} }));
  };
  const cover = show(all.PackImportPanel, {
    imported: {
      ...incoming,
      title: "<img src=x>",
      rules: "generic",
      earlier: { release: 1, importedAt: "2026-12-01", state: "same" },
      pages: [page("inn", { name: "Who the traitor is" })],
    },
  });
  assert.match(cover, /This pack contains spoilers for players/);
  assert.match(cover, /spiders/);
  assert.match(cover, /gave no licence or terms/);
  assert.match(cover, /Written for Another game/);
  assert.match(cover, /You already imported this release/);
  assert.match(cover, /Import another copy/);
  assert.match(cover, />Cancel</);
  assert.doesNotMatch(cover, /<img/);
  // Page names give the story away, so the cover does not show them.
  assert.doesNotMatch(cover, /traitor/);

  const review = show(all.PackExportPanel, {
    step: "review",
    exported: {
      ...built,
      names: ["elements/location/inn.md"],
      changes: { "elements/location/inn.md": ["Left out: audience."] },
    },
  });
  assert.match(review, /name of somebody who plays/);
  assert.match(review, /Left out: audience/);
  assert.match(review, /whole PDF/);
  assert.match(review, /I have the right to share the text, pictures, maps/);
  assert.match(review, /disabled=""[^>]*>Save pack/);
  const contents = show(all.PackExportPanel, {
    rows: [
      row("hero", { playerCharacter: true }),
      row("diary", { group: "left", included: false, kind: "journal" }),
    ],
  });
  assert.match(contents, /one its player agreed to share/);
  assert.match(contents, /never go into a pack/);
  assert.match(
    renderToStaticMarkup(createElement(all.Report, { report })),
    /Worth knowing \(1\)/,
  );
});

test("a GM on another computer can't open or make packs", (t) => {
  t.after(() => all.setRemoteGm(false));
  const menu = () =>
    renderToStaticMarkup(
      createElement(all.ImportMenu, {
        active: null,
        onOpen() {},
        onClose() {},
      }),
    );
  assert.match(menu(), /Make an adventure pack/);
  all.setRemoteGm(true);
  assert.doesNotMatch(menu(), /adventure pack/i);
  for (const Panel of [all.PackExportPanel, all.PackImportPanel])
    assert.match(
      renderToStaticMarkup(createElement(Panel, { onClose() {} })),
      /on the computer that holds the campaign/,
    );
});
