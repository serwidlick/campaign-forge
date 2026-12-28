import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [
  { addGmText, playersCanOpen },
  { isPlayerHeading },
  { findTool },
  book,
  { storage, store },
  { flushOpenEditors, registerEditorFlush },
] = await loadModule([
  "/src/features/bible/gm-text.ts",
  "/src/features/player/player-model.ts",
  "/src/features/agent/agent-tools.ts",
  "/src/features/import/pdf-import.ts",
  "/tests/store-fixture.mjs",
  "/src/stores/campaign-store.ts",
]);

const NOTE = "The mayor is a doppelganger.";
const shared = (body, more = {}) => ({
  type: "npc",
  name: "Mayor",
  shared: true,
  body,
  ...more,
});
const placed = (page) => {
  const result = addGmText(page, NOTE);
  assert.ok("body" in result, JSON.stringify(result));
  return result.body;
};

// The five headings of `is_players_heading` in
// src-tauri/src/table/share/markdown.rs, as that function reads them.
const HEADINGS = [
  "Players know",
  "What players know",
  "What the players know",
  "Player-facing",
  "Player facing",
];

test("the headings that open the players' section are the host's five", () => {
  for (const heading of HEADINGS) {
    for (const label of [
      heading.toLowerCase(),
      `${heading.toLowerCase()}:`,
      `${heading.toLowerCase()}.`,
      `  ${heading.toLowerCase().replace(" ", "   ")} `,
    ])
      assert.equal(isPlayerHeading(label), true, label);
  }
  for (const label of [
    "players",
    "players knowledge",
    "what players knew",
    "the players know",
    "player-facing notes",
    "playerfacing",
    "gm notes",
  ])
    assert.equal(isPlayerHeading(label), false, label);
});

test("a note goes above the players' section, under every spelling of its heading", () => {
  const written = [
    ...HEADINGS.flatMap((h) => [`## ${h}`, `### ${h.toUpperCase()}:`]),
    "# **Players know**",
    "Players know\n------------",
    "What the\nplayers know\n===",
  ];
  for (const heading of written) {
    const body = `\n# Mayor\n\nSecretly bored.\n\n${heading}\n\nRuns the town.\n`;
    const next = placed(shared(body));
    assert.equal(
      next,
      `\n# Mayor\n\nSecretly bored.\n\n${NOTE}\n\n${heading}\n\nRuns the town.\n`,
      heading,
    );
  }
});

test("a note follows a players' section that another heading closes", () => {
  const body =
    "# Mayor\n\n## Players know\n\nRuns the town.\n\n## Plans\n\nNone yet.\n";
  assert.equal(placed(shared(body)), `${body}\n${NOTE}\n`);
  // A deeper heading stays inside the section, so the note cannot follow it.
  const nested = "## Players know\n\nRuns the town.\n\n### Rumours\n\nMany.\n";
  assert.equal(placed(shared(nested)), `${NOTE}\n\n${nested}`);
});

test("a page that opens with the players' heading takes the note above it", () => {
  for (const body of [
    "## Players know\n\nRuns the town.\n",
    "\n## Players know\n",
    "## Players know",
  ]) {
    const next = placed(shared(body));
    assert.ok(next.indexOf(NOTE) < next.indexOf("## Players know"), body);
    assert.ok(next.endsWith(body.replace(/^\n/, "")), body);
  }
});

test("a shared page without a players' section is refused, an unshared one appended to", () => {
  const body = "# Mayor\n\nRuns the town.\n";
  assert.deepEqual(addGmText(shared(body), NOTE), { refused: "whole" });
  assert.deepEqual(addGmText(shared(""), NOTE), { refused: "whole" });
  assert.equal(
    placed({ type: "npc", name: "Mayor", body }),
    `${body}\n${NOTE}\n`,
  );
  assert.equal(placed({ type: "npc", name: "Mayor", body: "" }), `${NOTE}\n`);
  // A published map is read by players without `shared`.
  const map = {
    type: "map",
    name: "Town",
    shared: false,
    fog: { version: 1, published: true },
    body,
  };
  if (playersCanOpen(map))
    assert.deepEqual(addGmText(map, NOTE), { refused: "whole" });
});

test("a heading inside a code fence opens nothing", () => {
  const fence = "```md\n## Players know\n\nAn example.\n```";
  // The real heading comes later: the note goes above it, below the example.
  const body = `# Mayor\n\n${fence}\n\n## Players know\n\nRuns the town.\n`;
  assert.equal(
    placed(shared(body)),
    `# Mayor\n\n${fence}\n\n${NOTE}\n\n## Players know\n\nRuns the town.\n`,
  );
  // With only the look-alike the host shares nothing, and cannot be relied
  // on to keep doing so once the page changes.
  const only = `# Mayor\n\n${fence}\n\nRuns the town.\n`;
  assert.deepEqual(addGmText(shared(only), NOTE), { refused: "unclear" });
  assert.equal(
    placed({ type: "npc", name: "Mayor", body: only }),
    `${only}\n${NOTE}\n`,
  );
  // A fence left open in the players' section swallows what follows it.
  const open = "# Mayor\n\n## Players know\n\n```\nRuns the town.\n";
  assert.deepEqual(addGmText(shared(open), NOTE), { refused: "unclear" });
});

test("a note cannot bring a players' heading of its own, or reach a player's note", () => {
  const body = "# Mayor\n\n## Players know\n\nRuns the town.\n";
  assert.deepEqual(
    addGmText(shared(body), "## Players know\n\nHe is a doppelganger."),
    { refused: "unclear" },
  );
  assert.deepEqual(
    addGmText(
      { type: "note", name: "Clues", author: "mira", shared: false, body },
      NOTE,
    ),
    { refused: "note" },
  );
});

// ---- The assistant ----------------------------------------------------------

function disk(page) {
  const io = {
    page: { tags: [], links: [], version: "v1", ...page },
    saves: [],
  };
  let n = 1;
  storage.readElement = async () => globalThis.structuredClone(io.page);
  storage.listElements = async () => [globalThis.structuredClone(io.page)];
  storage.saveElement = async (input) => {
    if (input.baseVersion !== io.page.version)
      throw "conflict: the file changed on disk";
    io.saves.push(globalThis.structuredClone(input));
    io.page = {
      ...io.page,
      ...input.extra,
      name: input.name,
      tags: input.tags,
      body: input.body,
      version: `v${++n}`,
    };
    return globalThis.structuredClone(io.page);
  };
  return io;
}

function open(page) {
  store.setState({
    campaign: { id: "campaign", path: "folder" },
    selected: page,
    selectedId: page?.id ?? null,
    loaded: {},
    paneIds: [],
    elements: page ? [page] : [],
    error: null,
    conflicts: {},
    saveStates: {},
    revisions: {},
  });
}

test("the assistant's note stays out of a shared page's players' section", async () => {
  const body =
    "# Mayor\n\nSecretly bored.\n\n## Players know\n\nRuns the town.\n";
  const io = disk({ id: "mayor", ...shared(body) });
  open(null);
  const update = findTool("update_element");
  assert.match(
    await update.run({ id: "mayor", append: NOTE }),
    /^Updated npc "Mayor".*appended to body/,
  );
  assert.equal(
    io.saves[0].body,
    `# Mayor\n\nSecretly bored.\n\n${NOTE}\n\n## Players know\n\nRuns the town.\n`,
  );
  assert.equal(io.saves[0].extra.shared, true);

  const whole = disk({ id: "mayor", ...shared("# Mayor\n\nRuns the town.\n") });
  const refused = await update.run({ id: "mayor", append: NOTE });
  assert.match(refused, /^INVALID_INPUT: Players can read all of “Mayor”/);
  assert.match(refused, /nothing was changed/);
  assert.deepEqual(whole.saves, []);
  // Other changes to that page are still the assistant's to make.
  assert.match(
    await update.run({ id: "mayor", tags: ["council"] }),
    /^Updated npc/,
  );
  assert.equal(whole.saves[0].body, "# Mayor\n\nRuns the town.\n");
});

// ---- Book import ------------------------------------------------------------

const proposal = (name, existingId) => ({
  key: `npc:${name.toLowerCase()}`,
  kind: "npc",
  name,
  summary: "",
  tags: ["book"],
  body: `${name} hides a ledger.`,
  pages: [3],
  existingId,
  selected: true,
});

test("the book review marks a match that players can open", () => {
  const raw = [
    { kind: "npc", name: "Mayor", summary: "", tags: [], body: "", pages: [] },
    { kind: "npc", name: "Smith", summary: "", tags: [], body: "", pages: [] },
    { kind: "npc", name: "Baker", summary: "", tags: [], body: "", pages: [] },
  ];
  const [mayor, smith, baker] = book.mergeProposals([], raw, [
    { id: "mayor", type: "npc", name: "The Mayor", shared: true },
    { id: "smith", type: "npc", name: "Smith", shared: false },
  ]);
  assert.deepEqual(
    [mayor.existingId, mayor.sharedTarget, mayor.selected],
    ["mayor", true, false],
  );
  assert.deepEqual([smith.existingId, smith.sharedTarget], ["smith", false]);
  assert.deepEqual([baker.existingId, baker.sharedTarget], [null, false]);
});

test("a book's section goes above the players' section of a shared page", async () => {
  const body = "# Mayor\n\n## Players know\n\nRuns the town.\n";
  const io = disk({ id: "mayor", ...shared(body) });
  const turns = [];
  const result = await book.writeProposals({
    campaign: { rules: "generic" },
    proposals: [proposal("Mayor", "mayor")],
    sourceName: "Book",
    attach: null,
    withPage: (id, write) => {
      turns.push(id);
      return write();
    },
  });
  assert.deepEqual(result.updated, [
    { id: "mayor", name: "Mayor", kind: "npc" },
  ]);
  assert.deepEqual(turns, ["mayor"]);
  assert.equal(
    io.saves[0].body,
    "# Mayor\n\n## From Book\n\nMayor hides a ledger.\n\n_Source: Book, p. 3_\n\n## Players know\n\nRuns the town.\n",
  );
});

test("a book writes nothing when a ticked page is shared in full", async () => {
  const io = disk({ id: "mayor", ...shared("# Mayor\n\nRuns the town.\n") });
  const created = [];
  const original = storage.createElement;
  storage.createElement = async (...args) => {
    created.push(args);
    throw Error("nothing may be created");
  };
  try {
    await assert.rejects(
      book.writeProposals({
        campaign: { rules: "generic" },
        proposals: [proposal("Smith", null), proposal("Mayor", "mayor")],
        sourceName: "Book",
        attach: null,
      }),
      /Players can read all of “Mayor”.*Add a Players know heading to the page, or untick it\./,
    );
  } finally {
    storage.createElement = original;
  }
  assert.deepEqual(created, []);
  assert.deepEqual(io.saves, []);
});

// ---- The open editor --------------------------------------------------------

const page = (body, id = "mayor") => ({
  id,
  type: "npc",
  name: "Mayor",
  tags: [],
  links: [],
  version: "v1",
  body,
});
const addNote = () =>
  store.getState().writeOutsideEditor("mayor", async () => {
    const existing = await storage.readElement("mayor");
    return storage.saveElement({
      id: existing.id,
      name: existing.name,
      tags: existing.tags,
      body: `${existing.body}\n\n${NOTE}`,
      extra: {},
      baseVersion: existing.version,
    });
  });

test("an unsaved draft is saved before a write from outside the editor, and both texts stay", async () => {
  const io = disk(page("Body"));
  open(io.page);
  let draft = "Body, with a typed line";
  const stop = registerEditorFlush(() => {
    if (draft === null) return;
    const body = draft;
    draft = null;
    void store.getState().saveElement("mayor", { body });
  });
  try {
    await addNote();
  } finally {
    stop();
  }
  assert.deepEqual(
    io.saves.map((s) => [s.baseVersion, s.body]),
    [
      ["v1", "Body, with a typed line"],
      ["v2", `Body, with a typed line\n\n${NOTE}`],
    ],
  );
  const state = store.getState();
  assert.equal(state.selected.body, `Body, with a typed line\n\n${NOTE}`);
  assert.equal(state.selected.version, "v3");
  assert.equal(state.revisions.mayor, 1);
  assert.deepEqual(state.conflicts, {});
  // The editor's next save starts from what the write left.
  await store.getState().saveElement("mayor", { body: "Later" });
  assert.equal(await flushOpenEditors(), true);
  assert.deepEqual(io.saves.at(-1).baseVersion, "v3");
});

test("text typed while the write runs is kept and raises the conflict", async () => {
  const io = disk(page("Body"));
  open(io.page);
  let typing;
  await store.getState().writeOutsideEditor("mayor", async () => {
    const existing = await storage.readElement("mayor");
    await storage.saveElement({
      id: existing.id,
      name: existing.name,
      tags: existing.tags,
      body: `${existing.body}\n\n${NOTE}`,
      extra: {},
      baseVersion: existing.version,
    });
    typing = store.getState().saveElement("mayor", { body: "Typed meanwhile" });
  });
  await typing;
  assert.equal(await flushOpenEditors(), false);
  const state = store.getState();
  assert.equal(state.selected.body, "Typed meanwhile");
  assert.equal(state.selected.version, "v1");
  assert.equal(state.conflicts.mayor, true);
  assert.equal(state.revisions.mayor, undefined);
  assert.equal(io.page.body, `Body\n\n${NOTE}`);
  assert.equal(io.saves.length, 1);
});

test("a failed or refused write from outside leaves the page's queue usable", async () => {
  // Its own page: a conflict stays on record until the GM answers it.
  const io = disk(page("Body", "smith"));
  open(io.page);
  await assert.rejects(
    store.getState().writeOutsideEditor("smith", async () => {
      throw Error("disk full");
    }),
    /disk full/,
  );
  assert.equal(
    await store.getState().writeOutsideEditor("smith", async () => "refused"),
    "refused",
  );
  await store.getState().saveElement("smith", { body: "Still saving" });
  assert.equal(await flushOpenEditors(), true);
  assert.equal(io.page.body, "Still saving");

  // A page waiting on the GM's answer is not written behind their back.
  store.setState({ conflicts: { smith: true } });
  let ran = false;
  await assert.rejects(
    store.getState().writeOutsideEditor("smith", async () => {
      ran = true;
    }),
    /changes that are not saved/,
  );
  assert.equal(ran, false);
  store.setState({ conflicts: {} });
});
