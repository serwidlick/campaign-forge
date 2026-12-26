import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };
const {
  model,
  shortcutSpot,
  newEntry,
  newPage,
  sortLines,
  CaptureBar,
  CapturesPanel,
  PrepPanel,
  captures,
  setRemoteGm,
  storage,
  table,
  handleWindowClose,
  useUpdateStore,
  registerEditorFlush,
  useCampaignStore: campaigns,
  useCaptureStore: store,
  useTableStore: tables,
  leaveCaptures,
  unsentCaptures,
} = await loadModule("/tests/captures-fixture.mjs");

const HARBOUR = { id: "harbour", path: "/harbour", name: "Harbour" };
const DESERT = { id: "desert", path: "/desert", name: "Desert" };
const EMPTY = { lines: [], unrecognised: 0, unreadable: [] };
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** A host that keeps lines by campaign and ID, as the Rust side does. */
let host;
let prompts;
let answer;
beforeEach(() => {
  host = { saved: [], calls: [], before: null, after: null };
  prompts = [];
  answer = false;
  globalThis.window = {
    confirm: (text) => {
      prompts.push(text);
      return answer;
    },
  };
  globalThis.document = {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  captures.list = async () => EMPTY;
  captures.append = async (campaignId, line) => {
    host.calls.push([campaignId, line.text]);
    await host.before?.(line);
    if (!host.saved.some((l) => l.id === line.id))
      host.saved.push({ campaignId, ...line });
    await host.after?.(line);
    return { ...line, date: line.time.slice(0, 10) };
  };
  tables.setState({ session: null, connection: "connected" });
  setRemoteGm(false);
  campaigns.getState().closeCampaign();
  store.setState({ queues: {}, open: null, hidden: false, online: true });
});

function open(campaign, remote = false) {
  setRemoteGm(remote);
  if (remote)
    tables.setState({ session: { gm: true }, connection: "connected" });
  campaigns.getState().closeCampaign();
  campaigns.setState({ campaign, elements: [] });
}
function type(...lines) {
  for (const line of lines) {
    store.getState().setDraft(line);
    assert.equal(store.getState().capture(), true);
  }
}
const texts = () => host.saved.map((l) => l.text);
const html = (element) => {
  // Static rendering reads a store's initial state.
  Object.assign(store.getInitialState(), store.getState());
  Object.assign(campaigns.getInitialState(), campaigns.getState());
  return renderToStaticMarkup(element);
};
const bar = () => html(createElement(CaptureBar));

test("a line is stamped with this device's clock and offset, on one line", () => {
  const at = new Date(2026, 11, 24, 20, 14, 32);
  const stamp = model.localStamp(at);
  assert.match(stamp, /^2026-12-24T20:14:32[+-]\d\d:\d\d$/);
  assert.equal(new Date(stamp).getTime(), at.getTime());
  const behind = { ...stub(at), getTimezoneOffset: () => 210 };
  assert.match(model.localStamp(behind), /-03:30$/);
  assert.equal(model.oneLine("a \r\n\r\nb\u2028c"), "a b c");
  assert.equal(model.lengthOf("🜁é"), 2);
});
function stub(at) {
  return Object.fromEntries(
    ["FullYear", "Month", "Date", "Hours", "Minutes", "Seconds"].map((k) => [
      `get${k}`,
      () => at[`get${k}`](),
    ]),
  );
}

test("the shortcut leaves dialogs, handled keys and other chords alone", () => {
  const key = (extra) =>
    shortcutSpot({
      key: "j",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      ...extra,
    });
  assert.equal(key({}), "strip");
  assert.equal(key({ ctrlKey: false, metaKey: true }), "strip");
  for (const extra of [
    { key: "k" },
    { ctrlKey: false },
    { shiftKey: true },
    { altKey: true },
    { defaultPrevented: true },
  ])
    assert.equal(key(extra), null);
  let own = null;
  document.querySelectorAll = () => [{ querySelector: () => own }];
  assert.equal(key({}), null);
  own = {};
  assert.equal(key({}), "dialog");
});

test("saved is said only after the host answers, and the box stays open", async () => {
  open(HARBOUR);
  const reply = Promise.withResolvers();
  host.after = () => reply.promise;
  store.getState().setOpen("strip");
  type("Ivel's sister is Maren");
  await settle();
  assert.equal(store.getState().saved, null);
  assert.match(bar(), /1 not saved yet[^]*Not saved yet[^]*Maren/);
  reply.resolve();
  await settle();
  assert.equal(store.getState().open, "strip");
  assert.match(bar(), />Saved</);
  assert.equal(unsentCaptures(), 0);
  // Nothing, or too much, is not sent and not cleared.
  store.getState().setDraft("   ");
  assert.equal(store.getState().capture(), false);
  store.getState().setDraft("x".repeat(2001));
  assert.equal(store.getState().capture(), false);
  assert.match(bar(), /1 character too long/);
  assert.equal(unsentCaptures(), 1);
});

test("a request or an answer that never arrives leaves one line, in order", async () => {
  open(HARBOUR, true);
  host.before = () => {
    throw new Error("connection refused");
  };
  type("one");
  await settle();
  type("two", "three");
  await settle();
  assert.deepEqual(texts(), []);
  assert.match(bar(), /3 waiting for the host/);

  // Saved, but the answer to the second is lost partway through the batch.
  host.before = null;
  host.after = (line) => {
    if (line.text !== "two") return;
    host.after = null;
    throw new Error("socket closed");
  };
  await store.getState().retry();
  assert.deepEqual(texts(), ["one", "two"]);
  assert.equal(unsentCaptures(), 2);
  await store.getState().retry();
  assert.deepEqual(texts(), ["one", "two", "three"]);
  assert.equal(unsentCaptures(), 0);
});

test("lines wait while the host is away and go once when it is back", async () => {
  open(HARBOUR, true);
  tables.setState({ connection: "reconnecting" });
  type("one", "two");
  await settle();
  assert.equal(host.calls.length, 0);
  store.getState().setOpen("strip");
  assert.match(bar(), /can’t be reached/);
  tables.setState({ connection: "connected" });
  await settle();
  assert.deepEqual(texts(), ["one", "two"]);
  assert.equal(host.calls.length, 2);
});

test("a remote failure is tried again without being asked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  open(HARBOUR, true);
  host.before = () => {
    host.before = null;
    throw new Error("timed out");
  };
  type("one");
  await settle();
  assert.deepEqual(texts(), []);
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(texts(), ["one"]);
});

test("a GM whose access ended sends nothing until the same campaign is back", async () => {
  open(HARBOUR, true);
  host.before = () => {
    throw new Error("the GM has not made this player a GM");
  };
  type("one", "two");
  await settle();
  assert.equal(host.calls.length, 1);
  assert.equal(store.getState().stopped, true);
  host.before = null;

  // The seat becomes a player's; the lines stay on screen to copy.
  tables.setState({ session: { gm: false } });
  setRemoteGm(false);
  campaigns.getState().closeCampaign();
  await settle();
  const left = bar();
  assert.match(left, /2 captured lines from Harbour not saved/);
  assert.match(left, /Copy all/);
  assert.doesNotMatch(left, /Ctrl\+J/);

  // Another campaign, and this one's copy on this computer, get nothing.
  open(DESERT, true);
  await settle();
  open(HARBOUR);
  await settle();
  assert.deepEqual(texts(), []);
  assert.equal(host.calls.length, 1);

  open(HARBOUR, true);
  await settle();
  assert.deepEqual(texts(), ["one", "two"]);
  assert.equal(unsentCaptures(), 0);
});

test("switching campaign mid-send keeps each line with its own campaign", async () => {
  open(HARBOUR);
  const reply = Promise.withResolvers();
  host.after = () => reply.promise;
  type("harbour one", "harbour two");
  await settle();
  open(DESERT);
  type("desert one");
  host.after = null;
  reply.resolve();
  await settle();
  assert.deepEqual(
    host.saved.map((l) => [l.campaignId, l.text]),
    [
      ["harbour", "harbour one"],
      ["desert", "desert one"],
    ],
  );
  assert.equal(unsentCaptures(), 1);
  open(HARBOUR);
  await settle();
  assert.deepEqual(texts(), ["harbour one", "desert one", "harbour two"]);
});

test("a host too old to save captures says so and keeps the lines", async () => {
  captures.list = async () => {
    throw new Error("no such command over the table: list_captures");
  };
  host.before = () => {
    throw new Error("no such command over the table: append_capture");
  };
  open(HARBOUR, true);
  type("one");
  await settle();
  store.getState().setOpen("strip");
  assert.match(
    bar(),
    /Update the computer hosting this campaign to save captures/,
  );
  assert.match(bar(), /Copy all/);
  assert.equal(unsentCaptures(), 1);
});

test("a failing disk waits for Retry, and one bad line does not hold up the rest", async () => {
  open(HARBOUR);
  host.before = () => {
    throw "io error at captures: access denied";
  };
  type("one");
  await settle();
  store.getState().setOpen("strip");
  assert.match(bar(), /access denied/);
  host.before = (line) => {
    if (line.text === "one")
      throw "invalid input: a captured line can hold 2,000 characters";
  };
  type("two");
  await settle();
  assert.deepEqual(texts(), ["two"]);
  assert.match(bar(), /a captured line can hold 2,000 characters/);
  assert.equal(unsentCaptures(), 1);
});

test("a line whose ID is taken gets another one instead of being dropped", async () => {
  open(HARBOUR);
  const ids = [];
  host.before = (line) => {
    ids.push(line.id);
    if (ids.length === 1)
      throw "invalid input: that capture ID is already used";
  };
  type("one");
  await settle();
  assert.deepEqual(texts(), ["one"]);
  assert.notEqual(ids[0], ids[1]);
  assert.match(ids[1], /^[0-9a-f]{8}$/);
});

test("closing the window tries once more, then asks, and counts typed text", async () => {
  open(HARBOUR);
  let cancelled = 0;
  const close = () => handleWindowClose({ preventDefault: () => cancelled++ });
  host.before = () => {
    throw new Error("disk full");
  };
  type("one");
  await settle();
  store.getState().setDraft("half a thou");
  await close();
  assert.equal(cancelled, 1);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /2 captured lines are not saved and exist only/);
  host.before = null;
  store.getState().setDraft("");
  await close();
  assert.deepEqual(texts(), ["one"]);
  assert.deepEqual([cancelled, prompts.length], [1, 1]);
});

test("an update waits for unsaved lines, and asks before it drops any", async () => {
  open(HARBOUR);
  const steps = [];
  const update = {
    version: "9.9.9",
    download: async () => {
      steps.push("download");
      // Typed while the package was on its way.
      if (steps.length === 1) type("one");
    },
    install: async () => {
      steps.push("install");
      throw new Error("no installer here");
    },
  };
  const install = async () => {
    await useUpdateStore.getState().install();
    return useUpdateStore.getState().phase;
  };
  useUpdateStore.setState({ update, phase: "available" });
  host.before = () => {
    throw new Error("disk full");
  };
  assert.equal(await install(), "available", "the GM can go on");
  assert.deepEqual(steps, ["download"]);
  assert.match(prompts[0], /1 captured line is not saved/);
  assert.equal(unsentCaptures(), 1);

  // Saved in the meantime: nothing to ask, and no second download.
  host.before = null;
  assert.equal(await install(), "error");
  assert.deepEqual(steps, ["download", "install"]);
  assert.deepEqual(texts(), ["one"]);
  assert.equal(prompts.length, 1);

  // Agreeing to lose what can't be saved installs it. A used package is
  // fetched again.
  host.before = () => {
    throw new Error("disk full");
  };
  type("two");
  await settle();
  answer = true;
  await install();
  assert.deepEqual(steps.slice(2), ["download", "install"]);
  assert.equal(prompts.length, 2);
  useUpdateStore.setState({ update: null, phase: "idle" });
});

test("leaving the table with lines waiting asks first and keeps them", async () => {
  open(HARBOUR, true);
  let left = 0;
  table.leave = async () => left++;
  tables.setState({ connection: "reconnecting" });
  type("one");
  await tables.getState().leave();
  assert.equal(left, 0);
  assert.match(prompts[0], /rejoin this campaign as a GM/);
  answer = true;
  await tables.getState().leave();
  assert.equal(left, 1);
  assert.equal(unsentCaptures(), 1);
  assert.match(bar(), /from Harbour not saved/);
  assert.equal(await leaveCaptures(), true);
  assert.equal(prompts.length, 2);
});

test("a half-typed line is not promised to save itself", async () => {
  open(HARBOUR);
  store.getState().setDraft("half a thou");
  assert.equal(await leaveCaptures(), false);
  assert.match(prompts[0], /^The line you were typing is not saved\./);
  assert.match(prompts[0], /back in the box if you open this campaign again/);
  assert.doesNotMatch(prompts[0], /saves/);
  host.before = () => {
    throw new Error("disk full");
  };
  type("one");
  await settle();
  store.getState().setDraft("half a thou");
  await leaveCaptures();
  assert.match(
    prompts[1],
    /^1 captured line is not saved, and nor is the line you were typing\./,
  );
  assert.match(prompts[1], /saves the captured line and puts the other back/);

  // The other campaign says the same about them.
  open(DESERT);
  assert.match(
    bar(),
    /1 captured line and one half-typed from Harbour not saved\. Open that campaign as a GM to save it and finish the other\./,
  );
  store.setState((s) => ({
    queues: { k: { ...Object.values(s.queues)[0], lines: [] } },
  }));
  assert.match(
    bar(),
    /A half-typed line from Harbour is not saved\. Open that campaign as a GM to finish it\./,
  );
  // Opening it again leaves the line in the box, and sends nothing.
  host.calls = [];
  store.setState({ queues: {} });
  open(HARBOUR);
  store.getState().setDraft("half a thou");
  open(DESERT);
  open(HARBOUR);
  await settle();
  assert.deepEqual(host.calls, []);
  assert.equal(Object.values(store.getState().queues)[0].draft, "half a thou");
});

test("the player preview, and a player's own screen, show nothing of captures", async () => {
  assert.equal(bar(), "");
  open(HARBOUR);
  assert.match(bar(), /Capture/);
  store.getState().setOpen("strip");
  store.getState().setHidden(true);
  assert.equal(bar(), "");
  assert.equal(store.getState().open, null);
});

const line = (id, fields = {}) => ({
  id,
  date: "2026-12-24",
  time: "20:14:32+01:00",
  text: id,
  settled: false,
  outcome: null,
  copies: 1,
  otherTexts: [],
  ...fields,
});

test("the list follows other windows, and an old read never replaces a new one", async () => {
  open(HARBOUR);
  await settle();
  const slow = Promise.withResolvers();
  captures.list = () => slow.promise;
  store.getState().filesChanged({ elementIds: [], capturesChanged: true });
  captures.settle = async () => ({ ...EMPTY, lines: [line("new")] });
  await store.getState().settle([], { type: "discarded" });
  slow.resolve({ ...EMPTY, lines: [line("old")] });
  await settle();
  assert.equal(store.getState().list.lines[0].id, "new");
  let reads = 0;
  captures.list = async () => (reads++, EMPTY);
  store.getState().filesChanged({ elementIds: ["a"], listChanged: true });
  assert.equal(reads, 0);
});

test("the view and the prep page list what waits, and the odd lines beside it", async () => {
  captures.list = async () => ({
    unrecognised: 3,
    unreadable: ["2026-12-20.md"],
    lines: [
      line("Maren runs the ropewalk"),
      line("twice", { copies: 2, otherTexts: ["edited elsewhere"] }),
      line("gone", { settled: true, outcome: { type: "discarded" } }),
    ],
  });
  open(HARBOUR);
  await settle();
  const view = html(createElement(CapturesPanel, { onClose() {} }));
  assert.match(view, /Maren runs the ropewalk/);
  assert.match(view, /3 other lines are/);
  assert.match(view, /2026-12-20\.md/);
  assert.match(view, /Another copy says: edited elsewhere/);
  assert.match(view, /Sorted \(1\)[^]*gone[^]*Put back/);
  const prep = html(
    createElement(PrepPanel, {
      choice: { last: null, next: null },
      onCaptures() {},
    }),
  );
  const section = prep
    .split("<section")
    .find((s) => s.includes(">Waiting captures<"));
  assert.match(section, />2<[^]*Sort them[^]*Maren/);
  assert.doesNotMatch(section, /gone/);
  assert.doesNotMatch(prep, /<input/);
});

test("that day's session is suggested first", () => {
  const page = (id, type, fields) => ({
    id,
    type,
    name: id,
    tags: [],
    links: [],
    updatedAt: "2026-01-01",
    ...fields,
  });
  const pages = [
    page("Maren", "character", { updatedAt: "2026-12-24" }),
    page("Night", "session", { date: "2026-12-24" }),
    page("Other", "session", { date: "2026-12-10" }),
  ];
  const names = (query, date) =>
    model.pageChoices(pages, query, date).map((p) => p.name);
  assert.deepEqual(names("", "2026-12-24"), ["Night", "Maren", "Other"]);
  assert.deepEqual(names("", "2026-12-23")[0], "Maren");
  assert.deepEqual(names("ma", "2026-12-24"), ["Maren"]);
});

// ---- Sorting ----------------------------------------------------------------

function desk(t) {
  const page = {
    id: "p",
    type: "lore",
    name: "Ledger",
    tags: ["old"],
    links: [],
    body: "Old",
    version: "v1",
    updatedAt: "1",
  };
  const disk = { page, saves: [], settled: [], readers: null, log: [] };
  open(HARBOUR);
  campaigns.setState({ elements: [page], selected: page, selectedId: "p" });
  storage.readElement = async () => disk.page;
  storage.listElements = async () => [disk.page];
  storage.listTrash = async () => [];
  storage.saveElement = async (input) => {
    disk.log.push("save");
    disk.saves.push(input);
    if (input.baseVersion !== disk.page.version)
      throw "conflict: element p changed on disk since it was loaded";
    disk.page = {
      ...disk.page,
      ...input,
      version: `v${disk.saves.length + 1}`,
    };
    return disk.page;
  };
  captures.prepareSort = async (_campaign, _id, lines, confirmed) => {
    const item = `- 20:14 ${lines[0].text}`;
    if (disk.page.body.includes(item))
      return { body: disk.page.body, baseVersion: disk.page.version, added: 0 };
    const agreed =
      !disk.readers ||
      JSON.stringify(confirmed) === JSON.stringify(disk.readers);
    return {
      body: agreed ? `${disk.page.body}\n\n## Captured\n\n${item}\n` : null,
      baseVersion: disk.page.version,
      added: 1,
      readers: disk.readers,
    };
  };
  captures.settle = async (_campaign, lines, outcome) => {
    disk.log.push("settle");
    disk.settled.push([lines[0].id, outcome]);
    return EMPTY;
  };
  t.after(() => campaigns.getState().closeCampaign());
  return disk;
}

test("a line is on the page before it is marked, with no field added", async (t) => {
  const disk = desk(t);
  assert.equal(await sortLines([line("a")], "p"), null);
  assert.deepEqual(disk.log, ["save", "settle"]);
  assert.deepEqual(Object.keys(disk.saves[0]).sort(), [
    "baseVersion",
    "body",
    "id",
    "name",
    "tags",
  ]);
  assert.deepEqual(disk.settled, [["a", { type: "sorted", id: "p" }]]);
  assert.match(campaigns.getState().selected.body, /## Captured/);
  assert.equal(campaigns.getState().revisions.p, 1);
});

test("stopping between the page and the mark leaves the line waiting, not doubled", async (t) => {
  const disk = desk(t);
  const { settle: mark } = captures;
  captures.settle = async () => {
    throw new Error("host gone");
  };
  await assert.rejects(sortLines([line("a")], "p"), /on the page/);
  captures.settle = mark;
  assert.equal(await sortLines([line("a")], "p"), null);
  assert.equal(disk.saves.length, 1);
  assert.equal(disk.settled.length, 1);
});

test("a page players read in full takes a line only after the GM agrees", async (t) => {
  const disk = desk(t);
  disk.readers = { everyone: false, players: ["Mira"] };
  const asked = await sortLines([line("a")], "p");
  assert.match(model.readersText(asked), /Mira can read this whole page/);
  assert.deepEqual(disk.log, []);
  // Shared with someone else since: asks again.
  disk.readers = { everyone: true, players: [] };
  const again = await sortLines([line("a")], "p", asked);
  assert.match(model.readersText(again), /Every player/);
  assert.deepEqual(disk.log, []);
  assert.equal(await sortLines([line("a")], "p", again), null);
  assert.deepEqual(disk.log, ["save", "settle"]);
});

test("a page with typing, a conflict, a newer file or no file keeps the line waiting", async (t) => {
  const disk = desk(t);
  const fails = async (why) => {
    await assert.rejects(sortLines([line("a")], "p"), why);
    assert.deepEqual(disk.settled, []);
  };
  campaigns.getState().setEditing("p", true);
  await fails(/not saved yet/);
  campaigns.getState().setEditing("p", false);
  campaigns.setState({ conflicts: { p: true } });
  await fails(/not saved yet/);
  campaigns.setState({ conflicts: {} });
  assert.equal(disk.saves.length, 0);

  // Changed on disk since it was opened: the new copy is loaded first.
  disk.page = { ...disk.page, body: "Newer", version: "v9" };
  await fails(/page changed/);
  assert.equal(disk.saves.length, 0);

  captures.prepareSort = async () => {
    throw "element not found: p";
  };
  await fails(/not found/);
});

test("typed text is saved before the line, and typing during the save is kept", async (t) => {
  const disk = desk(t);
  let draft = "Typed";
  t.after(
    registerEditorFlush(() => {
      if (draft === null) return;
      const body = draft;
      draft = null;
      void campaigns.getState().saveElement("p", { body });
    }),
  );
  await sortLines([line("a")], "p");
  assert.equal(disk.saves[0].body, "Typed");
  assert.match(disk.saves[1].body, /^Typed\n\n## Captured/);

  const { saveElement } = storage;
  storage.saveElement = async (input) => {
    const saved = await saveElement(input);
    if (input.body.includes("- 20:14 b")) draft = "Typed meanwhile";
    return saved;
  };
  await assert.rejects(sortLines([line("b")], "p"), /edited at the same time/);
  assert.equal(campaigns.getState().selected.body, "Typed meanwhile");
  assert.equal(campaigns.getState().conflicts.p, true);
  assert.equal(disk.settled.length, 1);
});

test("a new page or entry is made without leaving the captures", async (t) => {
  desk(t);
  const made = [];
  storage.createElement = async (type, name, extra) => {
    made.push([type, name, extra]);
    return { id: "n", type, name, tags: [], links: [], version: "v1" };
  };
  const { mainVisit } = campaigns.getState();
  storage.saveElement = async (input) => ({ ...input, type: "x" });
  assert.equal((await newPage("lore", "Ropewalk")).id, "n");
  await newEntry("2026-12-24", "s12");
  await newEntry("2026-12-24", null);
  assert.equal(campaigns.getState().selectedId, "p");
  assert.equal(campaigns.getState().mainVisit, mainVisit);
  assert.deepEqual(
    made.slice(1).map(([type, , extra]) => [type, extra.date, extra.scope]),
    [
      ["journal", "2026-12-24", { type: "session", id: "s12" }],
      ["journal", "2026-12-24", { type: "campaign" }],
    ],
  );
  storage.createElement = async () => {
    throw new Error("disk full");
  };
  await assert.rejects(newPage("lore", "x"), /disk full/);
});
