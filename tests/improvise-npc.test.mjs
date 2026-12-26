import assert from "node:assert/strict";
import test from "node:test";

import { loadModule } from "./load-module.mjs";

const [
  { storage, store },
  { useImproviseStore: improvise, textOf },
  model,
  { STARTER_NPC },
  { rollLine, tidyLine, plainLine },
  { rollTable },
  { parseRandomTable },
  { needsMarkdownSource, markdownParser },
  { playerSectionStatus },
  { registerEditorFlush },
] = await loadModule([
  "/tests/store-fixture.mjs",
  "/src/features/improvise/improvise-store.ts",
  "/src/features/improvise/npc-model.ts",
  "/src/features/improvise/starter-tables.ts",
  "/src/features/improvise/table-choice.ts",
  "/src/features/tables/roll-table.ts",
  "/src/features/tables/table-model.ts",
  "/src/features/bible/markdown-source.ts",
  "/src/features/player/player-model.ts",
  "/src/stores/campaign-store.ts",
]);

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const link = (label, n) => `[${label}](cf://element/${id(n)})`;
const one = (cell, header = "Result") =>
  `| ${header} |\n| --- |\n| ${cell} |\n`;
const real = { ...storage };

/** A campaign folder in memory, with the version check of the real one. */
function campaign(t, pages = [], extra = {}) {
  const files = new Map(
    pages.map((p) => [
      p.id,
      { tags: [], links: [], type: "random-table", version: "v0", ...p },
    ]),
  );
  const log = [];
  /** Set to fail a call: `(command, input) => void`, before or after it. */
  const disk = { files, log, before: () => {}, after: () => {} };
  let made = 0;
  let meta = { id: "world", path: "/world", ...extra };
  const summary = ({ body: _body, version: _version, ...rest }) => rest;
  const call =
    (name, run) =>
    async (...args) => {
      await disk.before(name, ...args);
      log.push(name);
      const result = structuredClone(run(...args));
      await disk.after(name, ...args);
      return result;
    };
  const find = (key) => {
    if (!files.has(key)) throw Error("not found");
    return files.get(key);
  };
  Object.assign(storage, {
    listElements: call("list", () => [...files.values()].map(summary)),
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
      if (input.baseVersion && input.baseVersion !== page.version)
        throw Error("conflict: the file changed");
      const next = {
        ...input.extra,
        id: page.id,
        type: page.type,
        links: [],
        name: input.name,
        tags: input.tags,
        body: input.body.trimEnd() + "\n",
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
  t.after(() => {
    Object.assign(storage, real);
    store.getState().closeCampaign();
  });
  store.getState().closeCampaign();
  store.setState({
    campaign: meta,
    elements: [...files.values()].map(summary),
    error: null,
  });
  disk.writes = () => log.filter((c) => /create|save|settings/.test(c));
  return disk;
}
const ui = () => improvise.getState();
const npc = () => ui().npcs[ui().at];
const table = (n, body, name = `Table ${n}`) => ({ id: id(n), name, body });
const tables = (npc) => ({ improvise: { npc } });
const custom = (n, extra) => tables({ want: id(n), ...extra });

test("the starter lists are clean tables that stay in the rich editor", () => {
  const sizes = { name: 40, want: 30, quirk: 30 };
  for (const [line, { table }] of Object.entries(STARTER_NPC)) {
    const { problems, rows, ready } = parseRandomTable(table);
    assert.deepEqual(problems, []);
    assert.ok(ready);
    assert.equal(rows.length, sizes[line]);
    const cells = rows.map((r) => r.cells[0]);
    assert.equal(new Set(cells).size, cells.length);
    for (const cell of cells)
      for (const rules of ["generic", "dnd5e"]) {
        const page = model.npcPage(
          { name: "Ambry Rusk", want: "", quirk: "", [line]: cell },
          rules,
        );
        assert.equal(needsMarkdownSource(page.body), false, cell);
        if (line !== "name") assert.ok(page.body.includes(cell), cell);
        assert.equal(plainLine(cell), cell);
      }
  }
});

test("a kept page is an ordinary private NPC for the campaign's rules", () => {
  const text = {
    name: " Ambry \n Rusk ",
    want: `Get even with ${link("Ivel", 7)}.`,
    quirk: "Counts coins aloud.",
  };
  const page = model.npcPage(text, "generic");
  assert.equal(page.name, "Ambry Rusk");
  assert.deepEqual(page.extra, { role: "npc" });
  assert.ok(
    page.body.startsWith(
      `## At a glance\n\n- **Want:** Get even with ${link("Ivel", 7)}.\n` +
        "- **Quirk:** Counts coins aloud.\n\n## Appearance\n",
    ),
  );
  assert.match(page.body, /## Players know\n+$/);
  assert.deepEqual(Object.keys(model.npcPage(text, "dnd5e").extra).sort(), [
    "role",
    "sheet",
  ]);
  const bare = model.npcPage({ name: "A", want: " ", quirk: "" }, "generic");
  assert.ok(bare.body.startsWith("## Appearance"));
});

test("whatever is typed stays on its line, in the rich editor and private", () => {
  for (const typed of [
    "# | [ \"quotes\" ] 'x'",
    "## Players know",
    "a\n\n## Players know\n\nb",
    "<b>bold</b> <!-- note --> <br> x",
    "![map](https://example.com/a.png)",
    "&copy; &amp; &#35; R&D 3 < 4 > 2",
    "[odd](<a b>) [bad](javascript:alert) [x]: y",
    "- [ ] task * _a_ **b** ~~c~~ `2d6` ``a`b`` \\# \\",
    "Players know\n---",
    "| a | b |",
  ]) {
    const page = model.npcPage(
      { name: typed, want: typed, quirk: typed },
      "generic",
    );
    assert.equal(needsMarkdownSource(page.body), false, typed);
    assert.equal(playerSectionStatus(page.body), "section", typed);
    const blocks = markdownParser.lexer(page.body);
    assert.equal(blocks.filter((b) => b.type === "heading").length, 6, typed);
    assert.equal(blocks.find((b) => b.type === "list").items.length, 2, typed);
    // Tidying is stable, so saving the same text twice changes nothing.
    assert.equal(tidyLine(tidyLine(typed)), tidyLine(typed), typed);
    assert.doesNotMatch(page.name, /\n/);
  }
  assert.equal(plainLine(tidyLine("3 < 4 & *so* [on](x)")), "3 < 4 & so on");
});

test("links to tables give way to their results and other links stay", async () => {
  const pages = {
    2: table(2, one("Ambry", "First")),
    3: table(3, one("**Rusk**", "Family")),
    4: { ...table(4, ""), type: "character" },
    5: table(5, one(`the ${link("Ivel", 4)} of ${link("Next", 2)}`)),
    6: table(6, "| d6 | R |\n| --- | --- |\n| 9 | x |\n| 1 | \\| |\n"),
  };
  const read = async (key) => {
    const page = Object.values(pages).find((p) => p.id === key);
    if (!page) throw Error("missing");
    return { type: "random-table", ...page };
  };
  const roll = async (cell, face = 1) =>
    rollLine(
      await rollTable(
        { type: "random-table", ...table(1, one(cell)) },
        read,
        () => face - 1,
      ),
      " ",
    );
  const names = await roll(`${link("First", 2)} ${link("Family", 3)}`);
  assert.equal(plainLine(names.markdown), "Ambry Rusk");
  assert.deepEqual(names.problems, []);
  // The same character twice, a missing table with that label, then a table.
  const mixed = await roll(
    `${link("X", 4)} ${link("X", 8)} ${link("X", 2)} ${link("Deep", 5)}`,
  );
  assert.equal(
    mixed.markdown,
    `${link("X", 4)} ${link("X", 8)} Ambry the ${link("Ivel", 4)} of Ambry`,
  );
  assert.deepEqual(mixed.problems, [
    "X: This page is missing or could not be read.",
  ]);
  const gap = await rollLine(
    await rollTable(
      { type: "random-table", ...table(1, one(link("Gap", 6))) },
      read,
      () => 2,
    ),
  );
  assert.equal(gap.markdown, link("Gap", 6));
  assert.deepEqual(gap.problems, ["Table 6: No row covers 3."]);
});

test("rolling, rerolling, editing and stepping back write nothing", async (t) => {
  const disk = campaign(t);
  await ui().roll();
  const first = textOf(npc());
  assert.ok(first.name && first.want && first.quirk);
  ui().edit("want", "Be left alone.");
  for (let i = 0; i < 50; i++) await ui().reroll("name");
  assert.equal(npc().lines.want.text, "Be left alone.");
  assert.equal(npc().lines.quirk.text, first.quirk);
  await ui().roll();
  assert.notEqual(npc().lines.want.text, "Be left alone.");
  ui().step(-1);
  assert.equal(npc().lines.want.text, "Be left alone.");
  ui().step(-1);
  assert.equal(ui().at, 0);
  // A new one goes to the end, wherever the GM was looking.
  for (let i = 0; i < 12; i++) await ui().roll();
  assert.equal(ui().npcs.length, 10);
  assert.equal(ui().at, 9);
  assert.deepEqual(disk.log, []);
  store.getState().closeCampaign();
  assert.deepEqual(ui().npcs, []);
});

test("typing wins over a reroll still on its way, and so does closing", async (t) => {
  const disk = campaign(t, [table(2, one("Rolled"))], custom(2));
  await ui().roll();
  let release;
  disk.before = () => new Promise((resolve) => (release = resolve));
  const reroll = ui().reroll("want");
  ui().edit("want", "Typed");
  release();
  await reroll;
  assert.equal(npc().lines.want.text, "Typed");
  const late = ui().roll();
  store.getState().closeCampaign();
  release();
  await late;
  assert.deepEqual(ui().npcs, []);
});

test("keep writes one page and leaves the workspace alone", async (t) => {
  const open = { ...table(2, "Draft"), type: "note" };
  const disk = campaign(t, [open], { rules: "dnd5e" });
  store.setState({
    selected: { ...disk.files.get(id(2)), body: "Unsaved" },
    selectedId: id(2),
    paneIds: [id(3)],
  });
  const { selected, mainVisit, revisions } = store.getState();
  await ui().roll();
  await Promise.all([ui().keep(), ui().keep()]);
  await ui().keep();
  assert.deepEqual(disk.writes(), ["create", "save"]);
  const page = disk.files.get(npc().kept.id);
  assert.equal(page.name, npc().lines.name.text);
  assert.equal(page.role, "npc");
  assert.ok(page.sheet);
  assert.deepEqual(page.tags, []);
  for (const key of [
    "shared",
    "audience",
    "relations",
    "secret",
    "theory",
    "status",
    "improvise",
  ])
    assert.ok(!(key in page), key);
  assert.ok(page.body.includes(npc().lines.want.text));
  const after = store.getState();
  assert.equal(after.selected, selected);
  assert.deepEqual(after.paneIds, [id(3)]);
  assert.equal(after.mainVisit, mainVisit);
  assert.equal(after.revisions, revisions);
  assert.ok(after.elements.some((e) => e.id === page.id));
  // Changing a line makes it a new, unkept NPC.
  ui().edit("quirk", "Whistles.");
  assert.equal(npc().kept, undefined);
  ui().edit("name", "  ");
  await ui().keep();
  assert.equal(disk.writes().length, 2);
});

test("a failed second write is finished on the same page", async (t) => {
  const disk = campaign(t);
  await ui().roll();
  disk.before = (name) => {
    if (name === "save") throw Error("offline");
  };
  await ui().keep();
  assert.match(npc().error, /offline/);
  assert.ok(npc().attempt.created);
  assert.equal(npc().kept, undefined);
  ui().edit("want", "Something else.");
  disk.before = () => {};
  await ui().keep();
  assert.ok(npc().kept);
  assert.equal(npc().error, undefined);
  assert.equal(disk.files.size, 1);
  assert.match([...disk.files.values()][0].body, /Something else\./);
});

test("replies lost after either write do not make a second page", async (t) => {
  for (const lost of ["create", "save"]) {
    const disk = campaign(t);
    await ui().roll();
    let down = false;
    disk.before = () => {
      if (down) throw Error("offline");
    };
    disk.after = (name) => {
      if (name !== lost) return;
      down = true;
      throw Error("offline");
    };
    await ui().keep();
    assert.ok(npc().attempt, lost);
    // Still down: the retry fails and forgets nothing.
    await ui().keep();
    assert.ok(npc().attempt, lost);
    down = false;
    disk.after = () => {};
    ui().edit("name", "New Name");
    await ui().keep();
    assert.ok(npc().kept, `${lost}: ${npc().error}`);
    assert.equal(disk.files.size, 1, lost);
    const [page] = disk.files.values();
    assert.equal(page.name, "New Name");
    assert.match(page.body, /## At a glance/);
  }
});

test("a page changed by someone else between the writes is not overwritten", async (t) => {
  const disk = campaign(t);
  await ui().roll();
  disk.before = (name) => {
    if (name !== "save") return;
    const [page] = disk.files.values();
    disk.files.set(page.id, { ...page, body: "Theirs", version: "other" });
  };
  await ui().keep();
  assert.match(npc().error, /changed somewhere else/);
  assert.equal(npc().attempt.changed, true);
  disk.before = () => {};
  await ui().keep();
  assert.equal([...disk.files.values()][0].body, "Theirs");
  assert.equal(disk.files.size, 1);
});

test("a half-written page that was deleted can be kept afresh", async (t) => {
  const disk = campaign(t);
  await ui().roll();
  disk.before = (name) => {
    if (name === "save") disk.files.clear();
  };
  await ui().keep();
  assert.match(npc().error, /was deleted/);
  disk.before = () => {};
  await ui().keep();
  assert.ok(npc().kept);
  assert.equal(disk.files.size, 1);
});

test("a chosen table is used, and a broken one falls back without losing the choice", async (t) => {
  const starter = parseRandomTable(STARTER_NPC.want.table).rows.map(
    (r) => r.cells[0],
  );
  const disk = campaign(t, [table(2, one("Mine"), "Wants")], custom(2));
  await ui().roll();
  assert.deepEqual(npc().lines.want, { text: "Mine" });
  const good = disk.files.get(id(2));
  for (const [page, why] of [
    [null, /missing or could not be read.*starter list/],
    [{ ...good, body: "No table" }, /“Wants” has no row to roll/],
    [{ ...good, body: "| d66 | R |\n| - | - |\n| 11 | x |" }, /no row to roll/],
    [{ ...good, type: "note" }, /no longer a random table/],
    [
      { ...good, body: "| 1d2+8 | R |\n| - | - |\n| 9-10 | |\n| 9 | |" },
      /no row to roll/,
    ],
  ]) {
    if (page) disk.files.set(id(2), page);
    else disk.files.delete(id(2));
    await ui().reroll("want");
    assert.ok(starter.includes(npc().lines.want.text));
    assert.match(npc().lines.want.note, why);
    assert.equal(model.readNpcTables(store.getState().campaign).want, id(2));
  }
  disk.files.set(id(2), good);
  await ui().reroll("want");
  assert.deepEqual(npc().lines.want, { text: "Mine" });
  assert.deepEqual(disk.writes(), []);
});

test("table choices are read strictly and keep keys from newer versions", async (t) => {
  for (const improviseValue of [
    null,
    3,
    [],
    { npc: "x" },
    { npc: { name: "../x" } },
  ])
    assert.deepEqual(model.readNpcTables({ improvise: improviseValue }), {
      name: null,
      want: null,
      quirk: null,
    });
  campaign(t, [], {
    improvise: { place: 1, npc: { voice: "v", want: id(2) } },
  });
  await ui().chooseTable("name", id(3));
  await ui().chooseTable("want", null);
  assert.deepEqual(store.getState().campaign.improvise, {
    place: 1,
    npc: { voice: "v", name: id(3) },
  });
  assert.equal(
    model.withNpcTables(
      { improvise: { npc: { want: id(2) } } },
      { want: null },
    ),
    null,
  );
});

test("copying the starter lists makes three private tables once and selects them", async (t) => {
  const disk = campaign(t);
  let saves = 0;
  disk.before = (name) => {
    if (name === "save" && ++saves === 2) throw Error("offline");
  };
  await ui().copyStarters();
  assert.match(ui().copying.message, /Not all lists were copied.*offline/);
  assert.equal(store.getState().campaign.improvise, undefined);
  await Promise.all([ui().copyStarters(), ui().copyStarters()]);
  const pages = [...disk.files.values()];
  assert.equal(pages.length, 3);
  for (const page of pages) {
    assert.equal(page.type, "random-table");
    assert.deepEqual(parseRandomTable(page.body).problems, []);
    assert.match(page.body, /\n## Notes\n[^]*\n## Players know\n$/);
    assert.ok(!("shared" in page));
  }
  assert.deepEqual(
    Object.values(model.readNpcTables(store.getState().campaign)),
    pages.map((p) => p.id),
  );
  await ui().roll();
  assert.equal(npc().lines.name.note, undefined);
});

const SESSION = "## Recap\n\n\n## Notes\n\nOld\n\n## Loot and rewards\n\n";
const session = (n, body = SESSION, extra = {}) => ({
  ...table(n, body, `Session ${n}`),
  type: "session",
  number: n,
  status: "planned",
  beats: [{ id: "b", title: "Private beat" }],
  ...extra,
});

test("a session link goes under Notes and never into the players' part", () => {
  const page = { id: id(9), name: "Ivel [x]" };
  const at = `[Ivel \\[x\\]](cf://element/${id(9)})`;
  const add = (body) => model.linkFromSession(body, page);
  assert.equal(
    add(SESSION),
    `## Recap\n\n\n## Notes\n\nOld\n\n${at}\n\n## Loot and rewards\n\n`,
  );
  assert.equal(add(add(SESSION)), add(SESSION));
  // An awkward name must not push the session into source mode.
  const odd = model.linkFromSession(SESSION, {
    id: id(9),
    name: "a|b <i> R&D *",
  });
  assert.equal(needsMarkdownSource(odd), false);
  assert.equal(add(""), at);
  assert.equal(add("Plan\r\n\r\nMore\r\n"), `Plan\n\nMore\n\n${at}`);
  for (const body of [
    "Plan\n\n## Players know\n\nHi\n",
    "## Players know\n\n### Notes\n\nHi\n",
    "## Players know\n\nHi\n\n## Notes\n",
  ]) {
    const next = add(body);
    assert.equal(playerSectionStatus(next), playerSectionStatus(body));
    const shown = next
      .split(/^## Players know$/m)
      .at(-1)
      .split(/^## /m)[0];
    if (playerSectionStatus(body) === "section")
      assert.ok(!shown.includes(at), next);
    assert.ok(next.includes(at));
  }
  for (const unclear of [
    "> ## Players know\n\nHi",
    "## Notes\n\n```\n## Players know\n```\n",
  ])
    assert.throws(() => add(unclear), /headings on that session are unclear/);
});

test("the session on screen comes first, else the latest numbered one", () => {
  const list = [
    session(3),
    session(1),
    session(2),
    { ...session(4), number: undefined },
  ];
  const pick = (open) => model.sessionInPlay(list, open)?.id;
  assert.equal(pick([id(8), id(1), id(2)]), id(1));
  assert.equal(pick([null]), id(3));
  assert.equal(model.sessionInPlay([], []), undefined);
});

test("adding to a closed session changes only its text", async (t) => {
  const disk = campaign(t, [session(1)]);
  await ui().roll();
  await ui().addToSession(id(1));
  assert.deepEqual(disk.log, []);
  await ui().keep();
  const before = disk.files.get(id(1));
  await ui().addToSession(id(1));
  assert.equal(npc().linked, "Added to Session 1.");
  const { body, version: _v, ...rest } = disk.files.get(id(1));
  const { body: _b, version: _w, ...old } = before;
  assert.deepEqual(rest, old);
  assert.ok(body.includes(`cf://element/${npc().kept.id}`));
  const saves = disk.writes().length;
  await ui().addToSession(id(1));
  assert.equal(npc().linked, "Already in Session 1.");
  assert.equal(disk.writes().length, saves);
  // A change from elsewhere is never overwritten.
  await ui().roll();
  await ui().keep();
  disk.before = (name, input) => {
    if (name === "save")
      disk.files.set(input.id, { ...before, body: "Theirs", version: "z" });
  };
  await ui().addToSession(id(1));
  assert.match(npc().linked, /changed somewhere else/);
  assert.equal(disk.files.get(id(1)).body, "Theirs");
});

test("adding to the open session keeps typing that is not saved yet", async (t) => {
  const disk = campaign(t, [session(1)]);
  store.setState({
    selected: structuredClone(disk.files.get(id(1))),
    selectedId: id(1),
  });
  await ui().roll();
  await ui().keep();
  let typed = SESSION.replace("Old", "Old and typed");
  t.after(
    registerEditorFlush(() => {
      if (typed) void store.getState().saveElement(id(1), { body: typed });
      typed = null;
    }),
  );
  await ui().addToSession(id(1));
  assert.equal(npc().linked, "Added to Session 1.");
  const { selected, revisions } = store.getState();
  assert.match(selected.body, /Old and typed\n\n\[/);
  assert.equal(revisions[id(1)], 1);
  assert.equal(disk.files.get(id(1)).body.trimEnd(), selected.body.trimEnd());
  // During a conflict nothing is added until the GM has chosen.
  await ui().roll();
  await ui().keep();
  store.setState({ conflicts: { [id(1)]: true } });
  await ui().addToSession(id(1));
  assert.match(npc().linked, /Choose a version/);
  assert.equal(store.getState().selected.body, selected.body);
});
