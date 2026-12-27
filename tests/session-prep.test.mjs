import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, Fragment, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

// The GM screen registers its custom elements as it loads.
globalThis.HTMLElement ??= class {};
globalThis.customElements ??= { define() {}, get() {} };

const [
  prep,
  { PrepPanel },
  { PageMarkdown },
  { usePageBody },
  { OpenPrep },
  { SessionPanel },
  { OverviewPanel },
  { BibleScreen },
  { JournalSection },
  { storage, store },
] = await loadModule([
  "/src/features/prep/prep-model.ts",
  "/src/features/prep/PrepPanel.tsx",
  "/src/features/prep/PageMarkdown.tsx",
  "/src/features/prep/use-page-body.ts",
  "/src/features/prep/open-prep.ts",
  "/src/features/sessions/SessionPanel.tsx",
  "/src/features/bible/OverviewPanel.tsx",
  "/src/features/bible/BibleScreen.tsx",
  "/src/features/journal/JournalSection.tsx",
  "/tests/store-fixture.mjs",
]);

const TODAY = "2026-12-24";
const NONE = { last: null, next: null };
const page = (type, id, fields = {}) => ({
  id,
  type,
  name: id,
  tags: [],
  links: [],
  ...fields,
});
const session = (id, fields) => page("session", id, fields);
const played = (id, fields) => session(id, { status: "played", ...fields });
const beat = (id, fields = {}) => ({ id, title: id, role: "beat", ...fields });
const fight = (id, ...elements) =>
  page("encounter", id, {
    combatants: elements.map((element) => ({ id: element, element })),
  });
const journal = (id, of, fields = {}) =>
  page("journal", id, { scope: { type: "session", id: of }, ...fields });
const chosen = (elements, choice = NONE) => {
  const { last, next } = prep.prepSessions(elements, choice, TODAY);
  return [last?.id ?? null, next?.id ?? null];
};
const likely = (elements, choice = NONE) => {
  const { last, next } = prep.prepSessions(elements, choice, TODAY);
  return prep.likelyCharacters(elements, last, next);
};

test("the two sessions follow their numbers, then their dates", () => {
  assert.deepEqual(chosen([]), [null, null]);
  // Nothing played yet: the first planned number is next.
  assert.deepEqual(
    chosen([session("two", { number: 2 }), session("one", { number: 1 })]),
    [null, "one"],
  );
  // A gap in the numbers, two planned sessions and a stale planned one.
  const gap = [
    session("s20", { number: 20 }),
    session("s15", { number: 15 }),
    session("s3", { number: 3 }),
    played("s12", { number: 12 }),
    played("s9", { number: 9, date: "2026-12-20" }),
  ];
  assert.deepEqual(chosen(gap), ["s12", "s15"]);
  assert.deepEqual(chosen([...gap].reverse()), ["s12", "s15"]);
  // Unnumbered: the latest played date, the earliest date from today on.
  const dated = [
    played("old", { date: "2026-12-01" }),
    played("recent", { date: "2026-12-17" }),
    session("missed", { date: "2026-12-23" }),
    session("later", { date: "2027-01-09" }),
    session("today", { date: TODAY }),
    session("undated"),
  ];
  assert.deepEqual(chosen(dated), ["recent", "today"]);
  assert.deepEqual(chosen([session("undated"), dated[1]]), ["recent", null]);
  // No higher number left, but one has a date to come.
  assert.deepEqual(
    chosen([
      played("s5", { number: 5 }),
      session("s4", { number: 4, date: "2027-01-01" }),
    ]),
    ["s5", "s4"],
  );
});

test("a chosen session holds until it no longer fits its menu", () => {
  const elements = [
    played("s1", { number: 1 }),
    played("s2", { number: 2 }),
    session("s3", { number: 3 }),
    session("s4", { number: 4 }),
  ];
  assert.deepEqual(chosen(elements, { last: "s1", next: "s4" }), ["s1", "s4"]);
  assert.deepEqual(chosen(elements, { last: "gone", next: "s1" }), [
    "s2",
    "s3",
  ]);
});

/** One NPC every rule finds, and a weaker match for most of them. */
function campaign() {
  return [
    played("s12", {
      number: 12,
      arc: "missing",
      links: ["ivel", "tomas"],
      beats: [
        beat("fled", { encounterId: "alley" }),
        beat("won", { done: true, encounterId: "docks" }),
        beat("lost", { encounterId: "deleted" }),
      ],
    }),
    session("s13", {
      number: 13,
      arc: "harbour",
      links: ["ivel", "brannoc"],
      beats: [
        beat("ambush", { encounterId: "dock-ambush" }),
        beat("talk", { notes: "Zelda and [Zelda] walk in" }),
      ],
    }),
    page("arc", "harbour", { links: ["ivel", "warden", "arc-quest"] }),
    page("encounter", "unrelated"),
    fight("dock-ambush", "ivel", "aldis", "hero"),
    fight("alley", "ivel", "cutpurse"),
    fight("docks", "finished"),
    journal("entry", "s12", { links: ["ivel", "tomas", "ledger", "inn"] }),
    journal("elsewhere", "s1", { links: ["stranger"] }),
    page("quest", "ledger", { links: ["ivel", "clerk"], status: "played" }),
    page("quest", "arc-quest"),
    page("quest", "idle", { links: ["stranger"] }),
    page("location", "inn", { links: ["stranger"] }),
    page("character", "hero", { role: "pc", links: [] }),
    ...[
      "ivel",
      "aldis",
      "brannoc",
      "cutpurse",
      "tomas",
      "clerk",
      "warden",
      "stranger",
      "finished",
      "Zelda",
    ].map((id) => page("character", id)),
  ];
}

test("NPCs come with every reason that holds, strongest first, in a fixed order", () => {
  const elements = campaign();
  const found = likely(elements);
  assert.deepEqual(
    found.map((c) => [c.character.id, c.reasons.map((r) => r.rule)]),
    [
      ["ivel", [1, 2, 3, 4, 5, 6]],
      ["aldis", [1]],
      ["brannoc", [2]],
      ["cutpurse", [3]],
      ["tomas", [4]],
      ["clerk", [5]],
      ["warden", [6]],
    ],
  );
  assert.deepEqual(
    found[0].reasons.map((r) => r.text),
    [
      "In the encounter “dock-ambush”, planned for #13",
      "Linked from #13",
      "In the encounter “alley”, unfinished in #12",
      "Linked from #12 and the journal entry “entry”",
      "Linked from the quest “ledger”",
      "Linked from the arc “harbour”",
    ],
  );
  assert.deepEqual(likely(elements), found);
  assert.deepEqual(likely([...elements].reverse()), found);
  assert.deepEqual(likely([]), []);
});

test("equal rules are settled by the number of reasons, then by name", () => {
  const elements = [
    session("s1", { number: 1, arc: "arc", links: ["b", "a", "z"] }),
    page("arc", "arc", { links: ["z"] }),
    ...["b", "z", "a"].map((id) => page("character", id)),
  ];
  assert.deepEqual(
    likely(elements).map((c) => c.character.id),
    ["z", "a", "b"],
  );
});

test("a name in beat notes finds nobody until the session body links it", () => {
  const elements = campaign();
  assert.ok(!likely(elements).some((c) => c.character.id === "Zelda"));
  elements.find((e) => e.id === "s13").links.push("Zelda");
  assert.deepEqual(
    likely(elements).find((c) => c.character.id === "Zelda").reasons,
    [{ rule: 2, text: "Linked from #13" }],
  );
});

test("open quests are the linked ones with their reasons, then the rest", () => {
  const elements = campaign();
  const { last, next } = prep.prepSessions(elements, NONE, TODAY);
  const quests = prep.questsInPlay(elements, last, next);
  assert.deepEqual(
    quests.map((q) => [q.quest.id, q.reason]),
    [
      ["arc-quest", "Linked from the arc “harbour”"],
      ["ledger", "Linked from the journal entry “entry”"],
    ],
  );
  const open = () =>
    prep.openQuests(elements, last, next).map((q) => [q.quest.id, !!q.reason]);
  elements.push(
    page("quest", "b-side", { status: "played" }),
    page("quest", "a-side", { status: "active" }),
    page("quest", "over", { status: "complete" }),
  );
  assert.deepEqual(open().slice(0, 3), [
    ["arc-quest", true],
    ["ledger", true],
    ["a-side", false],
  ]);
  assert.ok(open().some(([id]) => id === "b-side"));
  assert.ok(!open().some(([id]) => id === "over"));
  const same = prep.openQuests([...elements].reverse(), last, next);
  assert.deepEqual(same, prep.openQuests(elements, last, next));
  assert.match(render(elements), /Open quests[^]*Not linked from recent play/);

  // A quest that is over brings nobody along with it.
  const byQuest = () =>
    likely(elements).some((c) => c.reasons.some((r) => r.rule === 5));
  assert.ok(byQuest());
  for (const e of elements) if (e.type === "quest") e.status = "dropped";
  assert.ok(!byQuest());
  assert.deepEqual(open(), []);
  assert.match(render(elements), /Every quest is complete or dropped/);
});

function render(
  elements,
  element = createElement(PrepPanel, { choice: NONE }),
) {
  // Static rendering reads the store's initial state.
  Object.assign(store.getInitialState(), {
    campaign: { id: "game", path: "/game", name: "Game" },
    elements,
  });
  return renderToStaticMarkup(element);
}

test("the page shows both sessions' beats, and says when an encounter is gone", () => {
  const html = render(campaign());
  const section = (title) =>
    html.split("<section").find((s) => s.includes(`>${title}<`));
  const unfinished = section("Unfinished beats");
  assert.match(unfinished, /fled[^]*alley[^]*lost[^]*Encounter unavailable/);
  assert.doesNotMatch(unfinished, /won/);
  assert.match(section("Planned for next time"), /ambush[^]*dock-ambush/);
  assert.match(section("Last time"), /entry[^]*Undated[^]*Loading/);
  assert.doesNotMatch(html, /<input|<textarea|contenteditable/i);
});

test("each empty section names the rule that found nothing", () => {
  const empty = render([]);
  assert.match(empty, /No session is marked as played/);
  assert.doesNotMatch(empty, />Last time</);
  assert.match(empty, /No session is planned/);
  const bare = render([
    played("s1", { number: 1, beats: [beat("done", { done: true })] }),
    session("s2", { number: 2 }),
  ]);
  assert.match(bare, /No journal entry belongs to #1/);
  assert.match(bare, /Every beat in #1 is ticked off/);
  assert.match(bare, /This campaign has no quests yet/);
  assert.match(
    render([played("s1", { number: 1 }), page("quest", "loose")]),
    /No open quest is linked from #1,/,
  );
  assert.match(bare, /No NPC is in an encounter on an unfinished beat/);
  assert.match(bare, /notes of #2 link to nothing yet[^<]*@/);
  assert.match(bare, /#2 has no beats yet/);
  assert.match(
    render([played("s1", { number: 1 }), session("undated")]),
    /No planned session has a number above #1 or a date from today onwards/,
  );
});

test("the page changes sessions, shows twelve characters first and opens beside", async (t) => {
  const people = Array.from({ length: 14 }, (_, i) =>
    page("character", `npc-${String(i).padStart(2, "0")}`),
  );
  const links = people.map((p) => p.id);
  const elements = [
    played("s1", { number: 1 }),
    played("s2", { number: 2 }),
    session("s3", { number: 3, links }),
    session("s4", { number: 4, links: links.slice(0, 2) }),
    ...people,
  ];
  let view;
  const render = await mount(
    t,
    () => {
      const [choice, onChoose] = useState({ last: null, next: "s4" });
      view = PrepPanel({ choice, onChoose, onClose() {} });
    },
    () => {
      store.setState({ campaign: { id: "game", path: "/game" }, elements });
    },
  );
  const menu = (label) => find(view, (p) => p.label === label).props;
  const listed = () => {
    const out = [];
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node?.props?.page?.type === "character") out.push(node.props);
      if (node?.props) walk(node.props.children);
    };
    walk(view);
    return out;
  };
  assert.equal(menu("Next session").value.id, "s4");
  assert.equal(menu("Last session").value.id, "s2");
  assert.equal(listed().length, 2);
  await act(async () => {
    menu("Next session").onChange("s3");
  });
  await act(async () => {
    menu("Last session").onChange("s1");
  });
  assert.equal(menu("Last session").value.id, "s1");
  assert.equal(listed().length, 12);
  await act(async () =>
    find(view, (p) => p["aria-expanded"] === false).props.onClick(),
  );
  assert.equal(listed().length, 14);

  // From the overview no page is selected, and the page must still stay up.
  storage.readElement = async (id) => ({ ...page("character", id), body: "" });
  assert.equal(store.getState().mainHeld, true);
  const { mainVisit } = store.getState();
  await act(async () => {
    listed()[0].onOpen("npc-00", true);
    await new Promise((r) => setTimeout(r));
  });
  assert.deepEqual(store.getState().paneIds, ["npc-00"]);
  assert.equal(store.getState().mainVisit, mainVisit);
  await render();
  assert.equal(store.getState().mainHeld, false);
});

test("a held main column sends the page waiting behind it to a side column", async (t) => {
  storage.readElement = async (id) => ({ ...page("session", id), body: "b" });
  const state = store.getState();
  state.closeCampaign();
  store.setState({ campaign: { id: "game", path: "/game" } });
  t.after(() => state.closeCampaign());
  await state.select("s13");
  const { mainVisit } = store.getState();
  const release = state.holdMain();
  assert.equal(await state.navigate("s13", { pane: true }), "pane");
  assert.equal(store.getState().selectedId, null);
  assert.equal(store.getState().selected, null);
  assert.deepEqual(store.getState().paneIds, ["s13"]);
  assert.equal(store.getState().mainVisit, mainVisit);
  // A failed read beside is retried beside.
  storage.readElement = async () => {
    throw Error("offline");
  };
  await state.navigate("ivel", { pane: true });
  assert.equal(store.getState().failedNavigation.pane, true);
  // A plain open still takes the column.
  storage.readElement = async (id) => ({ ...page("character", id), body: "" });
  assert.equal(await state.navigate("ivel"), "main");
  assert.equal(store.getState().mainVisit, mainVisit + 1);
  release();
  assert.equal(await state.navigate("ivel", { pane: true }), "main");
});

test("a body read again after a change keeps its last copy through a failure", async (t) => {
  const reads = [];
  storage.readElement = (id) => {
    const read = Promise.withResolvers();
    reads.push({ id, ...read });
    return read.promise;
  };
  let view;
  const entry = journal("entry", "s12");
  const render = await mount(t, ({ summary = entry }) => {
    view = usePageBody(summary);
  });
  assert.equal(view.body, null);
  reads[0].reject(Error("offline"));
  await render({});
  assert.deepEqual([view.body, view.error], [null, "offline"]);
  await act(async () => view.retry());
  reads[1].resolve({ ...entry, body: "First" });
  await render({});
  assert.deepEqual([view.body, view.error], ["First", null]);

  // The list replaced the entry twice; only the newest read may answer.
  await render({ summary: { ...entry } });
  const latest = { ...entry };
  await render({ summary: latest });
  assert.equal(reads.length, 4);
  reads[3].resolve({ ...entry, body: "Third" });
  await render({ summary: latest });
  reads[2].resolve({ ...entry, body: "Second" });
  await render({ summary: latest });
  assert.equal(view.body, "Third");

  // The host went away: the text stays, with the failure beside it.
  const again = { ...entry };
  await render({ summary: again });
  reads[4].reject(Error("lost the host"));
  await render({ summary: again });
  assert.deepEqual([view.body, view.error], ["Third", "lost the host"]);

  // Unmounted by a campaign or session change: a late reply goes nowhere.
  await render({ summary: { ...entry } });
  await render();
  reads[5].resolve({ ...entry, body: "Late" });
  await new Promise((r) => setTimeout(r));
  assert.equal(view.body, "Third");
});

test("bodies are read for the last session's journal, or the session without one", () => {
  const texts = (elements) =>
    [...render(elements).matchAll(/<article/g)].length;
  const last = played("s1", { number: 1 });
  assert.equal(texts([last]), 1);
  assert.equal(
    texts([last, journal("a", "s1"), journal("b", "s1"), journal("c", "s2")]),
    2,
  );
  const html = render([
    last,
    journal("older", "s1", { date: "2026-12-01" }),
    journal("newer", "s1", { date: "2026-12-02" }),
  ]);
  assert.ok(html.indexOf("newer") < html.indexOf("older"));
});

test("page text keeps element links and fetches nothing", () => {
  const id = "7f0c6a2e-1b1a-4f5c-9d2e-0e4f3a2b1c0d";
  const gone = "11111111-2222-3333-4444-555555555555";
  const html = renderToStaticMarkup(
    createElement(PageMarkdown, {
      body: `[Ivel](cf://element/${id}) [Gone](cf://element/${gone}) [bad](javascript:alert(1)) <script>x</script> ![map](https://example.com/x.png) ![](assets/y.png) [site](https://example.com)`,
      exists: (target) => target === id,
      onOpen() {},
    }),
  );
  assert.match(html, /<button[^>]*element-chip[^>]*>Ivel<\/button>/);
  assert.match(html, /<span>Gone<\/span>/);
  // Nothing goes missing unsaid: tags are shown, pictures are marked.
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /\[Picture: map\]/);
  assert.match(html, /\[Picture\]/);
  assert.match(html, /<a href="https:\/\/example.com">site/);
  assert.doesNotMatch(html, /javascript|<script|<img|[xy]\.png/);
});

test("only the GM's screen offers the page, and only on a planned session", () => {
  const offers = (element, open) =>
    /Prep next session/.test(
      render([], createElement(OpenPrep.Provider, { value: open }, element)),
    );
  const panel = (fields) =>
    createElement(SessionPanel, { element: session("s1", fields) });
  const overview = createElement(OverviewPanel, { onNew() {} });
  assert.equal(
    offers(overview, () => {}),
    true,
  );
  assert.equal(offers(overview, null), false);
  assert.equal(
    offers(panel({}), () => {}),
    true,
  );
  assert.equal(offers(panel({}), null), false);
  assert.equal(
    offers(panel({ status: "played" }), () => {}),
    false,
  );
});

test("raw HTML blocks in a page are shown as written", () => {
  for (const body of [
    "<div>The duke lied</div>",
    "before\n\n<details>\nclue\n</details>\n\nafter",
  ]) {
    const html = renderToStaticMarkup(
      createElement(PageMarkdown, { body, exists: () => true, onOpen() {} }),
    );
    assert.match(html, /The duke lied|clue/);
    assert.doesNotMatch(html, /<div>The|<details/);
  }
});

/**
 * The GM's real screen in one React tree with whatever `show` puts beside it,
 * since the probe renders no children: the prep panel the screen asks for, or
 * a panel from a side column.
 */
async function gmScreen(t) {
  const elements = [
    played("s1", { number: 1 }),
    played("s2", { number: 2 }),
    session("s3", { number: 3 }),
  ];
  const get = store.getState;
  storage.listElements = async () => elements;
  storage.listSharedElements = async () => [];
  storage.readElement = async (id) => ({ ...page("session", id), body: "" });
  storage.createElement = async (type, name) => {
    const made = page(type, "new", { name, body: "" });
    elements.push(made);
    return made;
  };
  storage.saveElement = async (input) => ({
    ...page("journal", "new"),
    ...input,
  });
  let view;
  const shown = {};
  let redraw;
  function Shown({ name }) {
    shown[name].view = shown[name].render();
    return null;
  }
  function Beside() {
    const [, setCount] = useState(0);
    redraw = () => setCount((n) => n + 1);
    return Object.keys(shown).map((name) =>
      createElement(Shown, { key: name, name }),
    );
  }
  await mount(
    t,
    () => {
      view = BibleScreen({});
    },
    async () => {
      get().closeCampaign();
      store.setState({ campaign: { id: "game", path: "/game", name: "Game" } });
      await get().refreshElements();
    },
    (child) => createElement(Fragment, null, child, createElement(Beside)),
  );
  t.after(() => get().closeCampaign());
  const by = (match) => find(view, match)?.props;
  const prep = () => by((p) => p.onClose && p.choice) ?? null;
  /** Mount or unmount the prep panel as the screen now asks. */
  const settle = () =>
    act(async () => {
      if (prep()) shown.prep ??= { render: () => PrepPanel(prep()) };
      else delete shown.prep;
      redraw();
    });
  const run = async (action) => {
    await act(async () => {
      action();
      await new Promise((r) => setTimeout(r));
    });
    await settle();
  };
  return {
    by,
    prep,
    run,
    openPrep: () => run(() => by((p) => typeof p.value === "function").value()),
    panel: (match) => find(shown.prep.view, match).props,
    async show(name, render) {
      shown[name] = { render };
      await settle();
      return (match) => find(shown[name].view, match).props;
    },
  };
}

test("the GM's screen keeps prep beside pages and gives way to a main visit", async (t) => {
  const screen = await gmScreen(t);
  assert.equal(screen.prep(), null);
  await screen.openPrep();
  const link = () => screen.panel((p) => p.action).action.props;
  await screen.run(() => link().onOpen("s2", true));
  assert.deepEqual(store.getState().paneIds, ["s2"]);
  assert.ok(screen.prep());
  await screen.run(() => link().onOpen("s2", false));
  assert.equal(store.getState().selectedId, "s2");
  assert.equal(screen.prep(), null);
  assert.equal(store.getState().mainHeld, false);
});

test("a page made from a side column takes the main column from prep", async (t) => {
  const screen = await gmScreen(t);
  await screen.openPrep();
  await screen.run(() => store.getState().navigate("s2", { pane: true }));
  assert.ok(screen.prep());
  const journal = await screen.show("journal", () =>
    JournalSection({ scope: { type: "session", id: "s2" } }),
  );
  await screen.run(() => journal((p) => p.size === "sm").onClick());
  assert.equal(store.getState().selectedId, "new");
  assert.deepEqual(store.getState().paneIds, ["s2"]);
  assert.equal(screen.prep(), null);
});

test("the chosen sessions survive a look at the player preview, not a new visit", async (t) => {
  const screen = await gmScreen(t);
  const last = () => screen.panel((p) => p.label === "Last session");
  await screen.openPrep();
  await screen.run(() => last().onChange("s1"));
  assert.equal(last().value.id, "s1");
  await screen.run(() => screen.by((p) => p.label === "Preview").onClick());
  assert.equal(screen.prep(), null);
  await screen.run(() => screen.by((p) => p.onExit).onExit());
  assert.equal(last().value.id, "s1");
  await screen.run(() => screen.prep().onClose());
  await screen.openPrep();
  assert.equal(last().value.id, "s2");
});
