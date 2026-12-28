import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { history, undo } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";

import { loadModule } from "./load-module.mjs";

const [
  { storage, store },
  { useSoloStore: solo, blockFor },
  model,
  { ORACLES, readSolo, withSolo },
  { STARTER_ORACLES },
  { parseRandomTable },
  { needsMarkdownSource, markdownParser },
  { playerSectionStatus },
  { placeInEditor, placeInSource },
  { insertBlock, registerBlockInsert, registerEditorFlush },
  { useImproviseStore: improvise },
  { todayIso },
] = await loadModule([
  "/tests/store-fixture.mjs",
  "/src/features/solo/solo-store.ts",
  "/src/features/solo/solo-model.ts",
  "/src/features/solo/solo-setting.ts",
  "/src/features/solo/starter-oracles.ts",
  "/src/features/tables/table-model.ts",
  "/src/features/bible/markdown-source.ts",
  "/src/features/player/player-model.ts",
  "/src/features/bible/insert-block.ts",
  "/src/stores/campaign-store.ts",
  "/src/features/improvise/improvise-store.ts",
  "/src/features/journal/journal-model.ts",
]);

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const real = { ...storage };
const none = readSolo(null).tables;
const missing = async () => {
  throw Error("not found");
};
/** Dice that always show this face of a d20. */
const face = (n) => () => n - 1;

// ---- Tables and odds -------------------------------------------------------

test("each starter oracle answers every total once, with the documented odds", () => {
  const yes = { unlikely: 8, even: 10, likely: 12 };
  for (const [oracle, faces] of Object.entries(yes)) {
    const { rows, problems, method } = parseRandomTable(
      STARTER_ORACLES[oracle].table,
    );
    assert.deepEqual(problems, []);
    assert.equal(method.dice.text, "d20");
    let count = 0;
    for (let total = 1; total <= 20; total++) {
      const hits = rows.filter((r) => r.from <= total && total <= r.to);
      assert.equal(hits.length, 1, `${oracle} ${total}`);
      if (hits[0].cells[1].startsWith("Yes")) count++;
    }
    assert.equal(count, faces, oracle);
  }
  assert.deepEqual(
    parseRandomTable(STARTER_ORACLES.likely.table).rows.map((r) => r.cells),
    [
      ["1-2", "No, and…"],
      ["3-6", "No"],
      ["7-8", "No, but…"],
      ["9-11", "Yes, but…"],
      ["12-18", "Yes"],
      ["19-20", "Yes, and…"],
    ],
  );
});

test("the prompt lists hold forty different single words each", () => {
  for (const oracle of ["actions", "themes"]) {
    const { rows, problems } = parseRandomTable(STARTER_ORACLES[oracle].table);
    assert.deepEqual(problems, []);
    assert.equal(rows.length, 40);
    assert.equal(new Set(rows.map((r) => r.cells[0])).size, 40);
    for (const row of rows) assert.match(row.cells[0], /^[A-Z][a-z]+$/);
  }
});

test("a copied oracle is an ordinary private table", () => {
  for (const oracle of ORACLES) {
    const page = model.oraclePage(oracle, "generic");
    assert.equal(page.kind, "random-table");
    assert.deepEqual(parseRandomTable(page.body).problems, []);
    assert.equal(playerSectionStatus(page.body), "section");
    assert.match(page.body, /## Players know\n+$/);
    assert.equal("extra" in page, false);
  }
});

// ---- The setting -----------------------------------------------------------

test("the setting is read strictly and unknown parts of it survive", () => {
  for (const odd of [undefined, null, true, "yes", [], { enabled: "true" }]) {
    const setting = readSolo({ solo: odd });
    assert.equal(setting.enabled, false);
    assert.deepEqual(setting.tables, none);
  }
  const campaign = {
    solo: {
      enabled: true,
      later: 1,
      oracles: { likely: id(1), even: 7, someday: "x" },
      prompt: ["not an id", id(2), "extra"],
    },
  };
  const { enabled, tables } = readSolo(campaign);
  assert.equal(enabled, true);
  assert.deepEqual(tables, { ...none, likely: id(1), themes: id(2) });
  const off = withSolo(campaign, { enabled: false });
  assert.deepEqual(off, { ...campaign.solo, enabled: false });
  const changed = withSolo(campaign, {
    tables: { likely: null, unlikely: id(3), actions: id(4) },
  });
  assert.deepEqual(changed.oracles, { even: 7, someday: "x", unlikely: id(3) });
  assert.deepEqual(changed.prompt, [id(4), id(2), "extra"]);
  assert.equal(changed.later, 1);
  // One prompt table alone keeps its place, and no choice leaves no key.
  const one = withSolo(null, { tables: { themes: id(5) } });
  assert.deepEqual(one, { prompt: [null, id(5)] });
  assert.deepEqual(readSolo({ solo: one }).tables, { ...none, themes: id(5) });
  assert.deepEqual(withSolo({ solo: one }, { tables: { themes: null } }), {});
});

// ---- Answers as Markdown ---------------------------------------------------

test("an answer is a quote with the question, the likelihood and the roll", async () => {
  const answer = await model.ask(
    " Is it\n guarded? ",
    "likely",
    none,
    missing,
    face(10),
  );
  assert.equal(
    answer.block,
    "> **Is it guarded?** Likely\n>\n> **Yes, but…** (d20: 10)",
  );
  assert.equal(answer.came, "d20: 10");
  assert.equal(answer.note, undefined);
  const bare = await model.ask("  ", "even", none, missing, face(1));
  assert.equal(bare.block, "> Even\n>\n> **No, and…** (d20: 1)");
  const words = await model.prompt(none, missing, () => 0);
  assert.equal(words.block, "> Prompt\n>\n> **Conceal · Debt** (row 1, row 1)");
});

const editor = (content) =>
  new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    contentType: "markdown",
    content,
  });

test("a typed question stays literal text on one line", async () => {
  for (const question of [
    "# Heading?",
    "> quoted?",
    "Is [it](https://example.com/a_b) open?",
    "<b>Bold</b> <!-- x --> <img src=x>",
    "one\n\n## Players know\n\ntwo",
    "one\r\ntwo\u2028three",
    "- item 1. item",
    "**a** _b_ ~~c~~ `d` \\",
    "R&D &copy; &#35; 3 < 4",
    "see https://example.com/a_b or www.example.com or me@example.com",
    "![x](y) | cell |",
  ]) {
    const { block } = await model.ask(question, "even", none, missing, face(1));
    assert.equal(block.split("\n").length, 3, question);
    assert.equal(needsMarkdownSource(block), false, question);
    assert.equal(playerSectionStatus(block), "whole", question);
    const types = [];
    markdownParser.walkTokens(markdownParser.lexer(block), (t) => {
      types.push(t.type);
    });
    for (const type of ["link", "image", "html", "heading", "list", "codespan"])
      assert.ok(!types.includes(type), `${type} in ${question}`);
    // The rich editor writes back exactly what it was given.
    const page = editor(block);
    assert.equal(page.getMarkdown().trim(), block, question);
    assert.equal(
      page.state.doc.firstChild.firstChild.textContent
        .replaceAll("\u2060", "")
        .replace(/ Even$/, ""),
      question.replace(/\s+/g, " ").trim(),
    );
  }
});

test("results from the campaign's own tables cannot break the quote", async () => {
  const page = (name, cell, header = "Result") => ({
    id: id(1),
    type: "random-table",
    name,
    body: `| ${header} |\n| --- |\n| ${cell} |\n`,
  });
  for (const [name, cell, expected] of [
    ["# Doors", "1. Run", "> **# Doors** (row 1): 1. Run"],
    ["Doors", "**Shut** fast", "> **Doors** (row 1): **Shut** fast"],
    ["a * b", "<b>x</b>", "> **a \\* b** (row 1): `<b>`x`</b>`"],
  ]) {
    const { block } = await model.rollPage(id(1), async () => page(name, cell));
    assert.equal(block, expected);
    assert.equal(needsMarkdownSource(block), false);
  }
  const marked = await model.ask(
    "",
    "even",
    { ...none, even: id(1) },
    async () => page("Mine", "**Yes** indeed"),
  );
  assert.equal(marked.block, "> Even\n>\n> Result: **Yes** indeed (row 1)");
});

test("a missing or broken oracle table falls back to its starter and says so", async () => {
  const tables = { ...none, likely: id(1), themes: id(2) };
  const gone = await model.ask("", "likely", tables, missing, face(10));
  assert.match(gone.note, /^Likely: .*missing.* Used the starter list\.$/);
  assert.equal(gone.came, "d20: 10");
  assert.equal(gone.text, "Yes, but…");
  for (const body of [
    "No table here",
    "| d6 | A |\n| --- | --- |\n| x | y |",
  ]) {
    const broken = await model.ask(
      "",
      "likely",
      tables,
      async () => ({ id: id(1), type: "random-table", name: "Mine", body }),
      face(10),
    );
    assert.match(broken.note, /“Mine” has no row to roll/);
    assert.equal(broken.text, "Yes, but…");
  }
  const words = await model.prompt(tables, missing, () => 0);
  assert.match(words.note, /^Themes: /);
  assert.equal(words.text, "Conceal · Debt");
  // A table picked by hand has no starter to fall back to.
  await assert.rejects(model.rollPage(id(1), missing), /missing/);
  await assert.rejects(
    model.rollPage(
      id(1),
      async () => ({
        id: id(1),
        type: "random-table",
        name: "Gap",
        body: "| d6 | A |\n| --- | --- |\n| 1 | y |",
      }),
      face(4),
    ),
    /No row covers 4/,
  );
});

// ---- Inserting -------------------------------------------------------------

const BLOCK = "> **Is it?** Likely\n>\n> **Yes** (d20: 12)";
const publicOf = (text) => {
  const at = text.search(/^## Players know/m);
  return at < 0 ? null : text.slice(at).trimEnd();
};

test("source: the block goes at the caret, never splits a block or goes public", () => {
  const text =
    "First line\nsecond line.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n" +
    "```\n## Players know\n\ncode\n```\n\n- one\n- two\n\n## Players know\n\nOpen gate.\n\n### More\n\nx\n\n## Later\n\nprivate\n";
  const blocks = (t) =>
    markdownParser
      .lexer(t)
      .filter((b) => b.type !== "space")
      .map((b) => b.raw.trim());
  const section = text.lastIndexOf("## Players know");
  const later = text.indexOf("## Later");
  for (let caret = 0; caret <= text.length; caret++) {
    const place = placeInSource(text, caret, BLOCK);
    assert.equal(typeof place, "object", `${caret}: ${place}`);
    const next =
      text.slice(0, place.offset) + place.typed + text.slice(place.offset);
    const after = blocks(next);
    const at = after.indexOf(BLOCK);
    assert.ok(at >= 0, String(caret));
    after.splice(at, 1);
    assert.deepEqual(after, blocks(text));
    assert.ok(place.offset <= section || place.offset > later, String(caret));
    if (caret > section && caret <= later) assert.equal(place.offset, section);
    // Writing on, or adding again, starts a paragraph of its own below.
    const on = next.slice(0, place.caret) + "More" + next.slice(place.caret);
    assert.ok(blocks(on).includes("More"), String(caret));
    const second = placeInSource(next, place.caret, "> second");
    assert.equal(second.offset, place.caret);
  }
  // With no caret it goes to the end, or above a section that runs to it.
  assert.equal(placeInSource("Text\n", null, BLOCK).offset, 5);
  assert.equal(placeInSource("", null, BLOCK).offset, 0);
  assert.equal(
    placeInSource("Text\n\n## Players know\n\nHi\n", null, BLOCK).offset,
    6,
  );
  assert.equal(placeInSource("## Players know\n\nHi\n", 20, BLOCK).offset, 0);
});

const UNCLEAR = [
  "Text\n\n## Players know\n\na\n\n## Players know\n\nb\n",
  "> ## Players know\n>\n> a\n",
];

test("source: an unclear heading or an unclosed block refuses the insertion", () => {
  for (const text of UNCLEAR)
    for (const caret of [null, 0, text.length])
      assert.equal(placeInSource(text, caret, BLOCK), "unclear");
  assert.equal(placeInSource("```\nstill code\n", null, BLOCK), "failed");
  assert.equal(placeInSource("<!-- note\n\n", null, BLOCK), "failed");
});

/** Applies an insertion at a caret, as the editor would. */
function insertAt(page, pos, block = BLOCK) {
  let { state } = page;
  if (pos !== null)
    state = state.apply(
      state.tr.setSelection(TextSelection.near(state.doc.resolve(pos))),
    );
  const tr = placeInEditor(state, page.markdown, block, pos !== null);
  return typeof tr === "string" ? tr : state.apply(tr);
}
const write = (page, state) => page.markdown.serialize(state.doc.toJSON());

test("rich editor: the block follows the caret's block and stays private", () => {
  const body =
    "First\n\n- one\n- two\n\n## Players know\n\nOpen gate.\n\n### More\n\nx\n\n## Later\n\nprivate";
  const page = editor(body);
  const { doc } = page.state;
  const shared = publicOf(body.slice(0, body.indexOf("## Later")));
  for (let pos = 1; pos < doc.content.size; pos++) {
    const next = write(page, insertAt(page, pos));
    assert.equal(next.split(BLOCK).length, 2, String(pos));
    const at = next.indexOf(BLOCK);
    const section = next.indexOf("## Players know");
    assert.ok(at < section || at > next.indexOf("## Later"), String(pos));
    assert.ok(next.includes(shared), String(pos));
    assert.equal(needsMarkdownSource(next), false);
  }
  const end = write(page, insertAt(page, null));
  assert.ok(end.indexOf(BLOCK) > end.indexOf("private"));
  const first = write(page, insertAt(page, 2));
  assert.ok(first.startsWith(`First\n\n${BLOCK}\n\n`), first);
  for (const text of UNCLEAR)
    assert.equal(insertAt(editor(text), null), "unclear", text);
});

test("rich editor: results keep their order and leave a line to write on", () => {
  const page = editor("Scout arrives.\n\nNight falls.");
  let state = insertAt(page, 3);
  assert.equal(state.selection.$from.parent.childCount, 0);
  state = state.apply(placeInEditor(state, page.markdown, "> second", true));
  state = state.apply(state.tr.insertText("Asleep."));
  assert.equal(
    write(page, state).trim(),
    `Scout arrives.\n\n${BLOCK}\n\n> second\n\nAsleep.\n\nNight falls.`,
  );
  // An empty page has no stray lines around the quote.
  const empty = EditorState.create({
    doc: page.schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph" }],
    }),
  });
  const alone = placeInEditor(empty, page.markdown, BLOCK, false);
  assert.equal(write(page, empty.apply(alone)).trim(), BLOCK);
});

test("rich editor: one undo takes back the quote and leaves the typing", () => {
  const page = editor("Start");
  let state = EditorState.create({
    doc: page.state.doc,
    selection: TextSelection.atEnd(page.state.doc),
    plugins: [history()],
  });
  const text = () => write(page, state).trim();
  state = state.apply(state.tr.insertText(" and typed"));
  state = state.apply(placeInEditor(state, page.markdown, BLOCK, true));
  assert.equal(text(), `Start and typed\n\n${BLOCK}`);
  undo(state, (tr) => (state = state.apply(tr)));
  assert.equal(text(), "Start and typed");
  undo(state, (tr) => (state = state.apply(tr)));
  assert.equal(text(), "Start");
});

// ---- The panel's store -----------------------------------------------------

/** A campaign folder in memory, with the version check of the real one. */
function campaign(t, pages = [], extra = { solo: { enabled: true } }) {
  const files = new Map(
    pages.map((p) => [
      p.id,
      { tags: [], links: [], type: "journal", version: "v0", body: "", ...p },
    ]),
  );
  const log = [];
  const disk = { files, log, before: async () => {} };
  let made = 0;
  let meta = { id: "world", path: "/world", ...extra };
  const call =
    (name, run) =>
    async (...args) => {
      await disk.before(name, ...args);
      log.push(name);
      return structuredClone(run(...args));
    };
  const find = (key) => {
    if (!files.has(key)) throw Error("not found");
    return files.get(key);
  };
  Object.assign(storage, {
    listElements: call("list", () =>
      [...files.values()].map(({ body: _b, version: _v, ...rest }) => rest),
    ),
    listTrash: async () => [],
    readElement: call("read", find),
    createElement: call("create", (type, name, fields) => {
      const page = {
        ...fields,
        id: `${String(++made).padStart(8, "0")}-1111-4000-8000-000000000000`,
        type,
        name,
        tags: [],
        links: [],
        body: `# ${name}\n`,
        version: "c1",
      };
      files.set(page.id, page);
      return page;
    }),
    saveElement: call("save", (input) => {
      const page = find(input.id);
      if (input.baseVersion !== page.version) throw Error("conflict: changed");
      const next = {
        ...input.extra,
        id: page.id,
        type: page.type,
        links: [],
        name: input.name,
        tags: input.tags,
        body: input.body,
        version: page.version + "+",
      };
      files.set(page.id, next);
      return next;
    }),
    updateCampaign: call("settings", ({ extra: change }) => {
      meta = { ...meta, ...change };
      return meta;
    }),
    getCampaign: async () => meta,
  });
  const saved = new Map();
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  t.after(() => {
    Object.assign(storage, real);
    store.getState().closeCampaign();
    delete globalThis.localStorage;
  });
  store.getState().closeCampaign();
  store.setState({
    campaign: meta,
    elements: [...files.values()],
    error: null,
    landing: null,
  });
  disk.writes = () => log.filter((c) => /create|save|settings/.test(c));
  disk.layout = (value) => saved.set("cf.layout.world", JSON.stringify(value));
  return disk;
}
const ui = () => solo.getState();
const latest = () => ui().results.at(-1);
/** Stands in for the open editor of a page. */
function openEditor(t, key) {
  const got = [];
  t.after(
    registerBlockInsert(key, (block) => {
      got.push(block);
      return "inserted";
    }),
  );
  return got;
}
const ASK = { kind: "ask", question: "Is it?", likelihood: "likely" };

test("asking, prompting and rolling write nothing and remember ten", async (t) => {
  const disk = campaign(t, [
    {
      id: id(1),
      type: "random-table",
      name: "Doors",
      body: "| Door |\n| --- |\n| Shut |\n",
    },
  ]);
  await ui().roll(ASK);
  assert.equal(latest().title, "Is it? · Likely");
  await ui().roll({ kind: "prompt" });
  await ui().roll({ kind: "table", id: id(1) });
  assert.equal(latest().text, "Shut");
  assert.deepEqual(ui().recent, [id(1)]);
  for (let i = 0; i < 9; i++) await ui().roll(ASK);
  assert.equal(ui().results.length, 10);
  assert.equal(ui().shown, latest().key);
  await ui().roll({ kind: "table", id: id(9) });
  assert.match(ui().problem, /missing/);
  assert.equal(ui().results.length, 10);
  assert.deepEqual(disk.writes(), []);
});

test("a roll that answers after the campaign changed is dropped", async (t) => {
  const disk = campaign(t, [], {
    solo: { enabled: true, oracles: { likely: id(1) } },
  });
  let release;
  disk.before = () => new Promise((resolve) => (release = resolve));
  const rolling = ui().roll(ASK);
  store.setState({ campaign: { id: "other", path: "/other" } });
  release();
  await rolling;
  assert.deepEqual(ui().results, []);
  assert.equal(ui().rolling, false);
});

test("a result goes only to the entry that was shown", async (t) => {
  campaign(t, [
    { id: id(1), name: "One" },
    { id: id(2), name: "Two" },
  ]);
  const one = openEditor(t, id(1));
  const two = openEditor(t, id(2));
  await store.getState().select(id(1));
  await ui().roll(ASK);
  await ui().add(id(1));
  assert.deepEqual(one, [latest().block]);
  assert.equal(ui().notice, "Added to One.");
  // The button still named the first entry when another one opened.
  await store.getState().select(id(2));
  await ui().add(id(1));
  assert.match(ui().notice, /Another page was opened/);
  store.setState({ conflicts: { [id(2)]: true } });
  await ui().add(id(2));
  assert.match(ui().notice, /Choose a version/);
  assert.equal(one.length, 1);
  assert.deepEqual(two, []);
  assert.equal(insertBlock(id(1), "x"), "closed");
});

test("adding waits for the editor and stops if the entry or campaign changes", async (t) => {
  campaign(t, [
    { id: id(1), name: "One" },
    { id: id(2), name: "Two" },
  ]);
  await store.getState().select(id(1));
  await ui().roll(ASK);
  let adding = ui().add(id(1));
  // A second press while the first is waiting adds nothing more.
  await ui().add(id(1));
  const one = openEditor(t, id(1));
  await adding;
  assert.equal(one.length, 1);

  const two = [];
  await store.getState().select(id(2));
  adding = ui().add(id(2));
  await store.getState().select(id(1));
  t.after(registerBlockInsert(id(2), (b) => (two.push(b), "inserted")));
  await adding;
  assert.match(ui().notice, /Another page was opened/);

  const three = openEditor(t, id(3));
  store.setState({ selectedId: id(3) });
  const unregister = registerBlockInsert(id(3), () => "inserted");
  unregister();
  adding = ui().add(id(3));
  store.setState({ campaign: { id: "other", path: "/other" } });
  store.setState({ selectedId: id(3) });
  openEditor(t, id(3));
  await adding;
  assert.deepEqual([one.length, two, three], [1, [], []]);
  assert.equal(ui().notice, undefined);
  assert.equal(ui().adding, false);
});

test("typing that is not saved yet is still there after adding", async (t) => {
  const disk = campaign(t, [{ id: id(1), name: "One", body: "Start" }]);
  await store.getState().select(id(1));
  // The panel hands the block to the editor, whose draft holds the typing.
  let draft = "Start and typed";
  const save = () => store.getState().saveElement(id(1), { body: draft });
  t.after(registerEditorFlush(() => void save()));
  t.after(
    registerBlockInsert(id(1), (block) => {
      draft += `\n\n${block}`;
      return "inserted";
    }),
  );
  await ui().roll(ASK);
  await ui().add(id(1));
  assert.deepEqual(disk.writes(), []);
  await save();
  assert.deepEqual(disk.writes(), ["save"]);
  assert.equal(
    disk.files.get(id(1)).body,
    `Start and typed\n\n${latest().block}`,
  );
});

test("today's entry is started once and an existing one is opened", async (t) => {
  const disk = campaign(t);
  await ui().roll(ASK);
  const adding = ui().add(null);
  const again = ui().startToday();
  const made = await again;
  const got = openEditor(t, made);
  await adding;
  assert.equal(disk.writes().filter((c) => c === "create").length, 1);
  assert.equal(got.length, 1);
  const page = disk.files.get(made);
  assert.equal(page.date, todayIso());
  assert.deepEqual(page.scope, { type: "campaign" });
  await store.getState().select(null);
  assert.equal(await ui().startToday(), made);
  assert.equal(store.getState().selectedId, made);
  assert.equal(disk.files.size, 1);
});

test("a campaign closed while today's entry is made gets no answer", async (t) => {
  const disk = campaign(t);
  await ui().roll(ASK);
  let release;
  disk.before = (name) =>
    name === "create" && new Promise((resolve) => (release = resolve));
  const adding = ui().add(null);
  while (!release) await new Promise((resolve) => setTimeout(resolve, 1));
  store.getState().closeCampaign();
  release();
  await adding;
  assert.equal(ui().notice, undefined);
  assert.equal(ui().adding, false);
  assert.equal(ui().starting, false);
});

test("solo play opens on the newest entry, and hosting on the usual page", async (t) => {
  const pages = [
    { id: id(1), name: "Old", date: "2026-01-02" },
    { id: id(2), name: "New", date: "2026-03-04" },
    { id: id(3), name: "Inn", type: "location" },
  ];
  const disk = campaign(t, pages);
  const open = async (landing = null) => {
    store.getState().closeCampaign();
    store.setState({ landing });
    await store.getState().restore();
    return store.getState().selectedId;
  };
  disk.layout({ selectedId: id(3), paneIds: [id(2)] });
  assert.equal(await open(), id(2));
  assert.deepEqual(store.getState().paneIds, []);
  assert.equal(await open("table"), id(3));
  store.setState({ landing: null });
  await ui().setEnabled(false);
  assert.equal(await open(), id(3));
  // With no entry at all, nothing is created and nothing is opened.
  await ui().setEnabled(true);
  disk.files.delete(id(1));
  disk.files.delete(id(2));
  assert.equal(await open(), null);
  assert.deepEqual(disk.writes(), ["settings", "settings"]);
});

test("copying the starters resumes after a failure and selects all five", async (t) => {
  const disk = campaign(t);
  let saves = 0;
  disk.before = async (name) => {
    if (name === "save" && ++saves === 3) throw Error("disk full");
  };
  await ui().copyStarters();
  assert.match(ui().copying.message, /Not all tables were copied.*disk full/);
  assert.deepEqual(readSolo(store.getState().campaign).tables, none);
  await ui().copyStarters();
  assert.equal(disk.files.size, 5);
  const { enabled, tables } = readSolo(store.getState().campaign);
  assert.equal(enabled, true);
  for (const oracle of ORACLES)
    assert.equal(
      disk.files.get(tables[oracle]).name,
      STARTER_ORACLES[oracle].name,
    );
  await ui().roll(ASK);
  assert.match(latest().came, /^d20: \d+$/);
  assert.equal(latest().note, undefined);
});

test("a kept NPC becomes a result that links to its page", async (t) => {
  const disk = campaign(t);
  await improvise.getState().roll();
  assert.deepEqual(ui().results, []);
  improvise.getState().edit("name", "Ivel [the] *Quiet*");
  await improvise.getState().keep();
  assert.equal(ui().results.length, 1);
  const { page, source } = latest();
  assert.equal(source, undefined);
  assert.ok(disk.files.has(page.id));
  assert.equal(
    blockFor(latest()),
    `[Ivel \\[the\\] \\*Quiet\\*](cf://element/${page.id})`,
  );
  store.setState((s) => ({
    elements: s.elements.map((e) => ({ ...e, name: "Ivel" })),
  }));
  assert.equal(blockFor(latest()), `[Ivel](cf://element/${page.id})`);
});
