import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The GM screen registers its custom elements as it loads.
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };

const [
  model,
  play,
  { referencesOf },
  { editLooseEnds },
  { editSetting },
  { LooseEndsPanel },
  { NoteSearch },
  { OverviewPanel },
  { BibleScreen },
  { useTableStore },
  { useStashStore },
  { storage, store },
] = await loadModule([
  "/src/features/loose-ends/loose-ends-model.ts",
  "/src/features/sessions/play-record.ts",
  "/src/lib/references.ts",
  "/src/features/loose-ends/save-loose-ends.ts",
  "/src/features/campaign/edit-setting.ts",
  "/src/features/loose-ends/LooseEndsPanel.tsx",
  "/src/features/loose-ends/NoteSearch.tsx",
  "/src/features/bible/OverviewPanel.tsx",
  "/src/features/bible/BibleScreen.tsx",
  "/src/stores/table-store.ts",
  "/src/stores/stash-store.ts",
  "/tests/store-fixture.mjs",
]);

const page = (type, id, fields = {}) => ({
  id,
  type,
  name: id,
  tags: [],
  links: [],
  createdAt: "2020-01-01T12:00:00Z",
  ...fields,
});
const played = (id, fields) =>
  page("session", id, { status: "played", ...fields });
const journal = (id, fields) => page("journal", id, fields);
const quest = (id, fields) => page("quest", id, fields);
const npc = (id, fields) => page("character", id, fields);
const day = (n) => `2026-10-${String(n).padStart(2, "0")}`;
/** Sessions s1..sN, a day apart. */
const sessions = (count, links = {}) =>
  Array.from({ length: count }, (_, i) =>
    played(`s${i + 1}`, {
      number: i + 1,
      date: day(i + 1),
      links: links[i + 1] ?? [],
    }),
  );
const report = (elements, raw, scenes) =>
  model.looseEnds(elements, model.readLooseEnds(raw), scenes);
const ids = (elements, rule, raw, scenes) =>
  report(elements, raw, scenes).results[rule].map((r) => r.page.id);
const quiet = (elements, raw) => ids(elements, "quiet-quest", raw);
const once = (elements, raw) => ids(elements, "seen-once", raw);
const unlinked = (elements, raw, scenes) =>
  ids(elements, "unlinked", raw, scenes);

test("play order is one stable order for numbered, unnumbered and undated sessions", () => {
  const elements = [
    played("b2", { number: 2, date: day(8) }),
    played("a2", { number: 2, date: day(8) }),
    played("early2", { number: 2, date: day(6) }),
    played("undated2", { number: 2 }),
    played("one", { number: 1, date: day(1) }),
    played("three", { number: 3 }),
    played("before", { date: "2026-09-01" }),
    played("between-late", { date: day(7) }),
    played("between", { date: day(6) }),
    played("after", { date: day(20) }),
    played("nowhere"),
    played("bad-date", { date: "last week" }),
    page("session", "planned", { number: 9 }),
  ];
  const expected = [
    "before",
    "one",
    "early2",
    "between",
    "between-late",
    "a2",
    "b2",
    "after",
    "undated2",
    "three",
  ];
  for (const list of [elements, [...elements].reverse()]) {
    const order = play.playOrder(list);
    assert.deepEqual(
      order.sessions.map((s) => s.id),
      expected,
    );
    assert.equal(order.unplaced, 2);
  }
  // An edit to an old page is not play.
  const edited = elements.map((e) =>
    e.id === "one" ? { ...e, updatedAt: "2027-01-01T00:00:00Z" } : e,
  );
  assert.deepEqual(
    play.playOrder(edited).sessions.map((s) => s.id),
    expected,
  );
  assert.deepEqual(play.playOrder([]), { sessions: [], unplaced: 0 });
});

test("a fight on a carried-over beat counts for one session", () => {
  const at = (...ticked) => {
    const elements = [
      ...sessions(3),
      npc("guard"),
      page("encounter", "fight", {
        status: "done",
        combatants: [{ id: "row", element: "guard" }],
      }),
    ];
    ticked.forEach((done, i) => {
      elements[i].beats = [
        { id: "b", title: "Goal", done, encounterId: "fight" },
      ];
    });
    return play.playRecord(elements).mentionsOf("guard");
  };
  assert.deepEqual(at(false, true), [1]);
  assert.deepEqual(at(false, false), [1]);
  // The same encounter fought twice.
  assert.deepEqual(at(true, true), [0, 1]);
  assert.deepEqual(at(true, false), [0]);
});

test("a faction that owns a clock is in use", () => {
  const clock = {
    id: "clock",
    owner: { type: "faction", id: "smugglers" },
    name: "Buy the harbour watch",
    size: 6,
    value: 4,
  };
  const elements = [page("faction", "smugglers"), page("faction", "idle")];
  const loose = (clocks) =>
    model
      .looseEnds(elements, model.readLooseEnds(undefined), [], clocks)
      .results.unlinked.map((r) => r.page.id);
  assert.deepEqual(loose([clock]), ["idle"]);
  assert.deepEqual(loose(undefined), ["idle", "smugglers"]);
  assert.deepEqual(loose("unreadable"), ["idle", "smugglers"]);
});

test("a quest is quiet once the recent sessions leave it out", () => {
  const elements = [
    ...sessions(6, { 3: ["fourth-last"], 4: ["third-last"] }),
    quest("fourth-last"),
    quest("third-last"),
    quest("never"),
    quest("complete", { status: "complete" }),
    quest("dropped", { status: "dropped" }),
    quest("open", { status: "active" }),
    quest("odd-status", { status: 7 }),
  ];
  assert.deepEqual(quiet(elements), [
    "never",
    "odd-status",
    "open",
    "fourth-last",
  ]);
  const [never, , , fourth] = report(elements).results["quiet-quest"];
  assert.equal(never.last, null);
  assert.equal(fourth.last.id, "s3");
  // The window is the GM's to choose.
  assert.ok(quiet(elements, { sessions: 2 }).includes("third-last"));
  assert.ok(!quiet(elements, { sessions: 4 }).includes("fourth-last"));
});

test("a quest made since the oldest recent session is not quiet yet", () => {
  // Noon, so the local day is the same almost anywhere this runs.
  const made = (n) => ({ createdAt: `${day(n)}T12:00:00Z` });
  const elements = [
    ...sessions(5),
    quest("old", made(2)),
    quest("same-day", made(3)),
    quest("new", made(5)),
    quest("no-date", { createdAt: "whenever" }),
  ];
  assert.deepEqual(quiet(elements), ["no-date", "old"]);
  assert.equal(report(elements).undated, null);
  // Without a date there is nothing to compare with, and the page says so.
  const undated = elements.map((e) =>
    e.id === "s3" ? { ...e, date: undefined } : e,
  );
  assert.equal(quiet(undated).length, 4);
  assert.equal(report(undated).undated.id, "s3");
});

test("both counting rules wait for enough played sessions", () => {
  const people = [npc("oda"), quest("ledger")];
  const two = report([...sessions(2, { 1: ["oda"] }), ...people]);
  assert.equal(two.started, false);
  assert.equal(two.played, 2);
  assert.deepEqual(two.results["quiet-quest"], []);
  assert.deepEqual(two.results["seen-once"], []);
  const three = report([...sessions(3, { 1: ["oda"] }), ...people]);
  assert.equal(three.started, true);
  assert.deepEqual(three.results["seen-once"], []);
  assert.equal(three.results["quiet-quest"].length, 1);
  // A session that fits nowhere does not count towards the start.
  assert.equal(
    report([...sessions(2), played("lost"), ...people]).started,
    false,
  );
});

test("seen once is an NPC in one session, before the recent ones", () => {
  const elements = [
    ...sessions(6, {
      1: ["twice", "oldest", "hero", "guild"],
      2: ["twice", "oda"],
      4: ["recent"],
    }),
    ...["twice", "oldest", "oda", "recent", "never"].map((id) => npc(id)),
    npc("hero", { role: "pc" }),
    page("faction", "guild"),
  ];
  assert.deepEqual(once(elements), ["oldest", "oda"]);
  assert.equal(report(elements).results["seen-once"][1].last.id, "s2");
  // Two pages of one session are still one session.
  elements.push(
    journal("entry", { scope: { type: "session", id: "s2" }, links: ["oda"] }),
  );
  assert.deepEqual(once(elements), ["oldest", "oda"]);
  // Named again as plain text only: still seen once.
  elements.find((e) => e.id === "s6").body = "oda came back";
  assert.ok(once(elements).includes("oda"));
});

test("a link counts from either end, and capitals in an id do not matter", () => {
  const A = "aaaaaaaa-1111-2222-3333-444444444444";
  const elements = [
    ...sessions(4),
    quest("points-back", { links: ["s4"] }),
    quest(A.toUpperCase()),
  ];
  assert.deepEqual(quiet(elements), [A.toUpperCase()]);
  elements[3].links.push(A);
  assert.deepEqual(quiet(elements), []);
});

test("an encounter counts when its beat is done or the fight has started", () => {
  const seen = (done, status, encounterId = "fight") => {
    const elements = [
      ...sessions(3),
      quest("goal"),
      npc("guard"),
      page("encounter", "fight", {
        status,
        links: ["goal"],
        combatants: [{ id: "row", element: "GUARD" }],
      }),
    ];
    elements[2].beats = [{ id: "b", title: "Goal", done, encounterId }];
    const record = play.playRecord(elements);
    assert.equal(
      record.mentionsOf("goal").length,
      record.mentionsOf("guard").length,
    );
    return record.mentionsOf("goal").length === 1;
  };
  assert.equal(seen(false, "planned"), false);
  assert.equal(seen(true, "planned"), true);
  assert.equal(seen(false, "running"), true);
  assert.equal(seen(false, "done"), true);
  assert.equal(seen(false, "done", "FIGHT"), true);
  assert.equal(seen(true, "done", "deleted"), false);
  assert.equal(seen(true, "done", "s1"), false);
});

test("journal entries land on the session they were written after", () => {
  const at = (fields) =>
    play
      .playRecord([
        played("s1", { number: 1, date: day(1) }),
        played("s2", { number: 2, date: day(8) }),
        played("s3", { number: 3 }),
        page("session", "s4", { number: 4, date: day(9) }),
        journal("entry", { links: ["goal"], ...fields }),
        quest("goal"),
      ])
      .mentionsOf("goal");
  const arc = { type: "arc", id: "arc" };
  assert.deepEqual(at({ date: day(1) }), [0]);
  assert.deepEqual(at({ date: day(7) }), [0]);
  assert.deepEqual(at({ date: day(8), scope: arc }), [1]);
  // A planned session is not play, whatever its date.
  assert.deepEqual(at({ date: day(20) }), [1]);
  assert.deepEqual(at({ date: "2026-09-30" }), []);
  assert.deepEqual(at({}), []);
  // An entry of a session belongs there, whatever its own date.
  const of = (id) => ({ scope: { type: "session", id }, date: day(1) });
  assert.deepEqual(at(of("S3")), [2]);
  assert.deepEqual(at(of("s4")), []);
  assert.deepEqual(at(of("gone")), []);
});

test("a page is unlinked only when its last reference goes", () => {
  const T = "bbbbbbbb-1111-2222-3333-444444444444";
  const upper = T.toUpperCase();
  const sources = {
    link: page("lore", "x", { links: [T] }),
    arc: page("session", "x", { arc: upper }),
    scope: journal("x", { scope: { type: "arc", id: upper } }),
    beat: page("session", "x", { beats: [{ encounterId: upper }] }),
    combatant: page("encounter", "x", { combatants: [{ element: upper }] }),
    battle: page("encounter", "x", { battle: { map: upper } }),
    pin: page("map", "x", { pins: [{ element: upper }] }),
    territory: page("map", "x", { territories: [{ element: upper }] }),
    way: page("secret", "x", {
      secret: { version: 1, sources: [{ id: "s", element: upper }] },
    }),
    relation: page("lore", "x", {
      relations: [{ id: "r", element: upper, label: "near" }],
    }),
  };
  const target = page("location", T);
  for (const [name, source] of Object.entries(sources)) {
    assert.ok(!unlinked([target, source]).includes(T), name);
    assert.deepEqual([...referencesOf(source)], [T], name);
  }
  // All of them together, taken away one at a time.
  const left = Object.values(sources).map((s, i) => ({ ...s, id: `x${i}` }));
  while (left.length) {
    assert.ok(!unlinked([target, ...left]).includes(T));
    left.pop();
  }
  assert.ok(unlinked([target]).includes(T));
  // The same fields left over on another kind refer to nothing.
  assert.ok(
    unlinked([
      target,
      page("lore", "x", { arc: T, battle: { map: T } }),
    ]).includes(T),
  );
  assert.ok(!unlinked([target], {}, [upper]).includes(T));
});

test("links that lead nowhere do not hide a page, and unknown kinds are listed", () => {
  const elements = [
    page("location", "mill", { links: ["mill", "MILL", "deleted", "inn"] }),
    page("location", "inn"),
    page("spaceship", "nostromo"),
    npc("oda"),
    page("event", "someday"),
    page("event", "broken", { when: "soon" }),
    // None of these needs anything to point at it.
    ...[
      "arc",
      "session",
      "journal",
      "note",
      "random-table",
      "secret",
      "theory",
    ].map((kind) => page(kind, kind)),
    npc("hero", { role: "pc" }),
    npc("old-hero", { sheet: { role: "pc" } }),
    page("event", "battle", { when: { year: 1, month: 1, day: 1 } }),
  ];
  const { results } = report(elements);
  assert.deepEqual(
    results.unlinked.map((r) => [r.page.id, r.linksTo]),
    [
      ["broken", 0],
      ["someday", 0],
      ["mill", 1],
      ["oda", 0],
      ["nostromo", 0],
    ],
  );
});

const LEDGER = { sessions: 3, dismissed: {} };
const today = "2026-12-24";

test("a dismissal holds until the page is mentioned again and goes quiet", () => {
  const ledger = quest("ledger");
  const upTo = (count, extra = {}) => [
    ...sessions(count, { 1: ["ledger"], ...extra }),
    ledger,
  ];
  const [end] = report(upTo(4)).results["quiet-quest"];
  const raw = model.withDismissal(LEDGER, end, today);
  assert.deepEqual(raw.dismissed["quiet-quest"].ledger, {
    name: "ledger",
    on: today,
    lastSession: "s1",
  });
  assert.deepEqual(quiet(upTo(4), raw), []);
  // More sessions without it, and a new name, change nothing.
  assert.deepEqual(quiet(upTo(9), raw), []);
  const renamed = upTo(4).map((e) =>
    e.id === "ledger" ? { ...e, name: "The found ledger" } : e,
  );
  assert.deepEqual(quiet(renamed, raw), []);
  assert.equal(report(renamed, raw).dismissed[0].page.name, "The found ledger");
  // Back in play, then quiet again.
  assert.deepEqual(quiet(upTo(6, { 6: ["ledger"] }), raw), []);
  assert.deepEqual(quiet(upTo(9, { 6: ["ledger"] }), raw), ["ledger"]);
  assert.equal(
    report(upTo(9, { 6: ["ledger"] }), raw).dismissed[0].lapsed,
    true,
  );
  // Deleted, the dismissal waits; restored, it still holds.
  const [gone] = report(sessions(4), raw).dismissed;
  assert.deepEqual([gone.page, gone.name], [null, "ledger"]);
  assert.deepEqual(quiet(upTo(4), raw), []);
  assert.deepEqual(
    quiet(upTo(4), model.withoutDismissal(raw, "quiet-quest", "LEDGER")),
    ["ledger"],
  );
});

test("a quest never mentioned is dismissed until its first mention", () => {
  const elements = [...sessions(4), quest("ledger")];
  const [end] = report(elements).results["quiet-quest"];
  const raw = model.withDismissal(undefined, end, today);
  assert.equal(raw.dismissed["quiet-quest"].ledger.lastSession, null);
  assert.deepEqual(quiet(elements, raw), []);
  elements[0].links.push("ledger");
  assert.deepEqual(quiet(elements, raw), ["ledger"]);
});

test("each rule is dismissed on its own, and an unlinked page for good", () => {
  const elements = [...sessions(5), npc("oda", { links: ["s1"] })];
  const { results } = report(elements);
  const raw = model.withDismissal({}, results.unlinked[0], today);
  assert.deepEqual(raw.dismissed.unlinked.oda, { name: "oda", on: today });
  assert.deepEqual(unlinked(elements, raw), []);
  assert.deepEqual(once(elements, raw), ["oda"]);
  const both = model.withDismissal(raw, results["seen-once"][0], today);
  assert.deepEqual(once(elements, both), []);
  elements[4].links.push("oda");
  assert.deepEqual(unlinked(elements, both), []);
});

test("damaged settings can only show more, and never throw", () => {
  const elements = [...sessions(4, { 1: ["oda"] }), npc("oda"), quest("q")];
  const good = { name: "oda", on: today, lastSession: "s1" };
  for (const sessions of [undefined, null, 0, 11, 2.5, "4", NaN, [3], {}])
    assert.equal(model.readLooseEnds({ sessions }).sessions, 3);
  assert.equal(model.readLooseEnds({ sessions: 10 }).sessions, 10);
  for (const bad of [
    null,
    "x",
    7,
    [],
    { dismissed: null },
    { dismissed: "x" },
    { dismissed: [good] },
    { dismissed: { "seen-once": null } },
    { dismissed: { "seen-once": [good] } },
    ...[null, true, "s1", [], {}].map((entry) => ({
      dismissed: { "seen-once": { oda: entry } },
    })),
    ...[undefined, 6, "", [], {}, "s2"].map((lastSession) => ({
      dismissed: { "seen-once": { oda: { ...good, lastSession } } },
    })),
  ]) {
    assert.deepEqual(once(elements, bad), ["oda"], JSON.stringify(bad));
    // A write over the damage works.
    const [end] = report(elements, bad).results["seen-once"];
    assert.deepEqual(once(elements, model.withDismissal(bad, end, today)), []);
  }
  // A damaged label does not undo a dismissal.
  for (const label of [undefined, null, 5, {}, "soon"]) {
    const raw = {
      dismissed: { "seen-once": { ODA: { ...good, name: label, on: label } } },
    };
    assert.deepEqual(once(elements, raw), []);
    assert.equal(report(elements, raw).dismissed[0].on, null);
  }
});

test("writing keeps rules and keys this version does not know", () => {
  const raw = {
    sessions: 5,
    future: { a: 1 },
    dismissed: {
      "new-rule": { x: { odd: true } },
      unlinked: { mill: { name: "Old Mill", on: today, note: "why" } },
    },
  };
  const before = structuredClone(raw);
  const end = { rule: "unlinked", page: page("location", "inn"), last: null };
  const written = model.withDismissal(raw, end, today);
  assert.deepEqual(written, {
    ...before,
    dismissed: {
      ...before.dismissed,
      unlinked: {
        ...before.dismissed.unlinked,
        inn: { name: "inn", on: today },
      },
    },
  });
  assert.deepEqual(model.withoutDismissal(written, "unlinked", "inn"), before);
  assert.deepEqual(model.withSessions(raw, 2), { ...before, sessions: 2 });
  assert.deepEqual(raw, before);
});

/** campaign.json on a host that checks the base of a write as Rust does. */
function host(looseEnds) {
  const file = { id: "game", path: "/game", other: "kept", looseEnds };
  const read = () => structuredClone(file);
  storage.getCampaign = async () => read();
  storage.updateCampaign = async ({ expected, extra }) => {
    await Promise.resolve();
    for (const key of Object.keys(extra)) {
      if (JSON.stringify(file[key] ?? null) !== JSON.stringify(expected[key]))
        throw Error(`${key} changed elsewhere. Reopen the settings.`);
    }
    Object.assign(file, extra);
    return read();
  };
  store.setState({ campaign: read(), error: null });
  return file;
}
const dismissing = (id) => (raw) =>
  model.withDismissal(
    raw,
    { rule: "unlinked", page: page("location", id), last: null },
    today,
  );

test("two GMs dismissing at once both keep their dismissal", async () => {
  const file = host({ sessions: 4 });
  // The other window writes first; this one still has the old copy.
  file.looseEnds = dismissing("theirs")(file.looseEnds);
  assert.deepEqual(
    await Promise.all([
      editLooseEnds(dismissing("mine")),
      editLooseEnds(dismissing("mine-too")),
    ]),
    [true, true],
  );
  assert.equal(file.looseEnds.sessions, 4);
  assert.deepEqual(Object.keys(file.looseEnds.dismissed.unlinked).sort(), [
    "mine",
    "mine-too",
    "theirs",
  ]);
  assert.deepEqual(store.getState().campaign, file);
  assert.equal(store.getState().error, null);
});

test("edits to two settings refused together both land on the other GM's copy", async () => {
  const file = host({ sessions: 4 });
  file.clocks = [];
  store.setState({ campaign: structuredClone(file) });
  file.looseEnds = dismissing("theirs")(file.looseEnds);
  file.clocks = [{ id: "theirs" }];
  const [dismissed] = await Promise.all([
    editLooseEnds(dismissing("mine")),
    editSetting("clocks", (raw) => [...raw, { id: "mine" }]),
  ]);
  assert.equal(dismissed, true);
  assert.deepEqual(Object.keys(file.looseEnds.dismissed.unlinked).sort(), [
    "mine",
    "theirs",
  ]);
  assert.deepEqual(file.clocks, [{ id: "theirs" }, { id: "mine" }]);
  assert.deepEqual(store.getState().campaign, file);
  assert.equal(store.getState().error, null);
});

test("an edit that outlives its campaign says nothing in the next one", async () => {
  host({});
  storage.updateCampaign = async () => {
    store.setState({ campaign: { id: "other", path: "/other" }, error: null });
    throw Error("offline");
  };
  assert.equal(await editLooseEnds(dismissing("mine")), false);
  assert.equal(store.getState().error, null);
});

test("a second refusal gives up, puts the row back and shows the error", async () => {
  const file = host({});
  let writes = 0;
  storage.updateCampaign = async () => {
    writes++;
    throw Error("looseEnds changed elsewhere. Reopen the settings.");
  };
  assert.equal(await editLooseEnds(dismissing("mine")), false);
  assert.equal(writes, 2);
  assert.deepEqual(store.getState().campaign, file);
  assert.match(store.getState().error, /changed elsewhere/);
  // Any other failure is not tried again.
  storage.updateCampaign = async () => {
    writes++;
    throw Error("offline");
  };
  assert.equal(await editLooseEnds(dismissing("mine")), false);
  assert.equal(writes, 3);
  assert.deepEqual(store.getState().campaign, file);
});

test("a name search leaves out linked pages, the page itself and tag matches", () => {
  const oda = npc("oda", { name: "Sister Oda" });
  const elements = [
    oda,
    journal("typed"),
    journal("linked", { links: ["ODA"] }),
    page("lore", "tagged"),
  ];
  const hit = (id, snippet) => ({ id, snippet, name: id });
  const hits = [
    hit("oda", "Sister Oda is a nun"),
    hit("typed", "we met sister oda again"),
    hit("linked", "we met [Sister Oda](cf://element/oda)"),
    hit("tagged", "Nothing about her"),
    hit("deleted", "Sister Oda"),
  ];
  assert.deepEqual(
    model.unlinkedMentions(hits, oda, elements).map((f) => f.page.id),
    ["typed"],
  );
});

/** Every element in a rendered tree that matches, including function children. */
function all(node, match, out = []) {
  if (Array.isArray(node)) node.forEach((n) => all(n, match, out));
  else if (node?.props) {
    if (match(node.props)) out.push(node.props);
    all(node.props.children, match, out);
  }
  return out;
}

async function panel(
  t,
  elements,
  looseEnds,
  scenes = async () => ({ pages: [], unreadable: 0 }),
) {
  storage.listScenePages = scenes;
  const file = host(looseEnds);
  let view;
  const render = await mount(
    t,
    () => {
      view = LooseEndsPanel({ onClose() {} });
    },
    () => store.setState({ elements }),
  );
  await render({});
  t.after(() => store.setState({ campaign: null, elements: [] }));
  const section = (title) => find(view, (p) => p.title === title);
  return {
    file,
    render,
    view: () => view,
    section,
    rows: (title) => find(section(title), (p) => p.ends)?.props,
    text: (title) =>
      renderToStaticMarkup(createElement("div", null, section(title))),
  };
}

test("an item in the party stash is in use", async (t) => {
  const ui = await panel(t, [page("item", "ring"), page("item", "spoon")]);
  const listed = () => ui.rows("Nothing links here").ends.map((e) => e.page.id);
  assert.deepEqual(listed(), ["ring", "spoon"]);
  t.after(() => useStashStore.getState().clear());
  await act(async () =>
    useStashStore
      .getState()
      .show({ entries: [{ item: "ring" }, { item: null, name: "Rope" }] }),
  );
  assert.deepEqual(listed(), ["spoon"]);
});

test("the page dismisses, undoes and restores through campaign.json", async (t) => {
  const elements = [page("location", "mill"), page("location", "inn")];
  const ui = await panel(t, elements, undefined);
  const listed = () => ui.rows("Nothing links here").ends.map((e) => e.page.id);
  const dismiss = (at) =>
    act(async () => {
      const rows = ui.rows("Nothing links here");
      rows.onDismiss(rows.ends[at]);
      await new Promise((r) => setTimeout(r));
    });
  const press = (section, match) =>
    act(async () => {
      find(ui.section(section), match).props.onClick();
      await new Promise((r) => setTimeout(r));
    });
  assert.deepEqual(listed(), ["inn", "mill"]);
  await dismiss(1);
  assert.deepEqual(listed(), ["inn"]);
  assert.equal(ui.file.looseEnds.dismissed.unlinked.mill.name, "mill");
  assert.equal(ui.file.other, "kept");
  assert.match(ui.text("Dismissed"), /mill/);
  await press("Nothing links here", (p) => p.children === "Undo");
  assert.deepEqual(listed(), ["inn", "mill"]);
  assert.equal(ui.section("Dismissed"), undefined);
  await dismiss(0);
  await press("Dismissed", (p) => p.children === "Restore");
  assert.deepEqual(listed(), ["inn", "mill"]);

  // A deleted page keeps its dismissal, labelled, and can be let go.
  await dismiss(1);
  await act(async () => store.setState({ elements: [elements[1]] }));
  assert.match(ui.text("Dismissed"), /mill[^]*Deleted page/);
  await press("Dismissed", (p) => p.children === "Remove");
  assert.deepEqual(ui.file.looseEnds.dismissed.unlinked, {});

  // The number of sessions is saved the same way.
  await act(async () => {
    find(ui.view(), (p) => p.value === 3 && p.onChange).props.onChange({
      target: { value: "5" },
    });
    await new Promise((r) => setTimeout(r));
  });
  assert.equal(ui.file.looseEnds.sessions, 5);
  assert.match(ui.text("Quiet quests"), /starts after 5 played sessions/);

  // A failed write brings the row back and drops the offer to undo it.
  storage.updateCampaign = async () => {
    throw Error("offline");
  };
  await dismiss(0);
  assert.deepEqual(listed(), ["inn"]);
  assert.equal(
    find(ui.section("Nothing links here"), (p) => p.children === "Undo"),
    undefined,
  );
});

test("pages used by scenes are not unlinked, and an old host says so", async (t) => {
  const elements = [page("map", "coast"), page("map", "cave")];
  const reads = [];
  const ui = await panel(t, elements, {}, () => {
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  });
  assert.equal(ui.rows("Nothing links here"), undefined);
  assert.match(ui.text("Nothing links here"), /Checking saved scenes/);
  reads[0].resolve({ pages: ["coast"], unreadable: 2 });
  await ui.render({});
  assert.deepEqual(
    ui.rows("Nothing links here").ends.map((e) => e.page.id),
    ["cave"],
  );
  assert.match(
    ui.text("Nothing links here"),
    /2 scene files could not be read/,
  );
  await ui.render();
});

test("without a scene check every unlinked page is listed and the page says why", async (t) => {
  const ui = await panel(t, [page("map", "coast")], {}, async () => {
    throw Error("unknown variant `pageReferences`");
  });
  assert.equal(ui.rows("Nothing links here").ends.length, 1);
  assert.match(ui.text("Nothing links here"), /Scenes are not checked/);
});

test("while the host is unreachable the report stays and nothing can be written", async (t) => {
  const ui = await panel(t, [page("map", "coast"), page("map", "cave")], {
    dismissed: { unlinked: { cave: { name: "cave", on: today } } },
  });
  t.after(() =>
    useTableStore.setState({ session: null, connection: undefined }),
  );
  await act(async () =>
    useTableStore.setState({
      session: { gm: true },
      connection: "reconnecting",
    }),
  );
  assert.equal(ui.rows("Nothing links here").ends.length, 1);
  assert.equal(ui.rows("Nothing links here").offline, true);
  assert.equal(
    find(ui.section("Dismissed"), (p) => p.children === "Restore").props
      .disabled,
    true,
  );
  assert.equal(find(ui.view(), (p) => p.value === 3).props.disabled, true);
});

test("the page explains itself and offers the name search on quiet rows only", async (t) => {
  const elements = [
    ...sessions(5, { 1: ["oda", "ledger"] }),
    played("lost"),
    npc("oda"),
    quest("ledger"),
    quest("never"),
    page("location", "mill", { links: ["oda"] }),
  ];
  const ui = await panel(t, elements, {});
  const quests = ui.text("Quiet quests");
  assert.match(quests, /Never mentioned in play[^]*Last mentioned in[^]*#1/);
  assert.match(quests, /aria-label="Dismiss ledger"/);
  assert.match(ui.text("Seen once"), /Only in[^]*#1/);
  assert.match(ui.text("Nothing links here"), /Location[^]*Links to 1 page/);
  assert.match(quests, /Search notes for this name/);
  assert.match(ui.text("Seen once"), /Search notes for this name/);
  assert.doesNotMatch(ui.text("Nothing links here"), /Search notes/);
  const html = renderToStaticMarkup(ui.view());
  assert.match(html, /a name typed as plain text is missed/);
  assert.match(html, /1 played session has neither a number nor a date/);
  assert.doesNotMatch(html, />Delete</);
  // Opening from a row, beside or in place.
  const opened = [];
  const navigate = store.getState().navigate;
  t.after(() => store.setState({ navigate }));
  await act(async () =>
    store.setState({ navigate: async (id, opts) => opened.push([id, opts]) }),
  );
  await ui.render({});
  ui.rows("Quiet quests").onOpen("ledger", true);
  assert.deepEqual(opened, [["ledger", { pane: true }]]);
});

test("the name search shows its result, its failure and only its newest answer", async (t) => {
  const oda = npc("oda", { name: "Sister Oda" });
  const elements = [oda, journal("typed")];
  const reads = [];
  storage.searchElements = (query) => {
    const read = Promise.withResolvers();
    reads.push({ query, ...read });
    return read.promise;
  };
  let view;
  const render = await mount(t, () => {
    view = NoteSearch({ page: oda, elements, onOpen() {} });
  });
  const press = () =>
    act(async () => find(view, (p) => p.variant === "ghost").props.onClick());
  const text = () => renderToStaticMarkup(view);
  await press();
  assert.equal(reads[0].query, "Sister Oda");
  assert.match(text(), /Searching/);
  await press();
  reads[1].resolve([{ id: "typed", snippet: "met Sister Oda" }]);
  await render({});
  reads[0].resolve([]);
  await render({});
  assert.match(text(), /typed[^]*met Sister Oda/);
  await press();
  reads[2].reject(Error("disk"));
  await render({});
  assert.match(text(), /The search failed. disk/);
  await press();
  reads[3].resolve([]);
  await render({});
  assert.match(text(), /No other page has “Sister Oda”/);
});

test("only the GM's screen offers the report, and a page opened replaces it", async (t) => {
  const offers = (props) =>
    /Loose ends/.test(
      renderToStaticMarkup(
        createElement(OverviewPanel, { onNew() {}, ...props }),
      ),
    );
  Object.assign(store.getInitialState(), {
    campaign: { id: "game", path: "/game", name: "Game" },
    elements: [],
  });
  assert.equal(offers({}), false);
  assert.equal(offers({ onLooseEnds() {} }), true);

  const get = store.getState;
  storage.listSharedElements = async () => [];
  storage.readElement = async (id) => ({ ...page("location", id), body: "" });
  let view;
  await mount(
    t,
    () => {
      view = BibleScreen({});
    },
    () => {
      get().closeCampaign();
      store.setState({ campaign: { id: "game", path: "/game", name: "Game" } });
    },
  );
  t.after(() => get().closeCampaign());
  const shown = () => all(view, (p) => p.children === "Loose ends").length > 0;
  assert.equal(shown(), false);
  await act(async () => find(view, (p) => p.onLooseEnds).props.onLooseEnds());
  assert.equal(shown(), true);
  await act(async () => {
    await get().navigate("mill");
  });
  assert.equal(shown(), false);
});

test("2,000 pages are reported quickly", () => {
  const count = 2000;
  const elements = Array.from({ length: count }, (_, i) => {
    const links = Array.from(
      { length: 8 },
      (_, n) => `p${(i * 7 + n) % count}`,
    );
    const kind = ["character", "quest", "location", "journal"][i % 4];
    return page(kind, `p${i}`, { links, date: day((i % 28) + 1) });
  });
  elements.push(...sessions(28));
  report(elements);
  const start = performance.now();
  report(elements);
  const took = performance.now() - start;
  console.log(`2,000 pages: ${took.toFixed(1)} ms`);
  assert.ok(took < 1000, `took ${took} ms`);
});
