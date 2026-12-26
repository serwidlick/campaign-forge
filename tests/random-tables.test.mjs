import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

const [
  { diceProblem, parseDice, randomInt, rollFormula },
  { countCells, parseRandomTable, pickRow, resolveRow, NO_TABLE },
  { chainText, copyText, plainResult, rollTable, MAX_LEVELS, MAX_ROLLS },
  { RandomTablePanel },
  { store, storage },
  { pageLink, insertPageLink },
  { templateFor },
  { ELEMENT_KINDS },
  { WHEEL },
  { needsMarkdownSource },
  { playerSectionStatus },
  { TableViewContext, useTableViewState },
] = await loadModule([
  "/src/lib/dice.js",
  "/src/features/tables/table-model.ts",
  "/src/features/tables/roll-table.ts",
  "/src/features/tables/RandomTablePanel.tsx",
  "/tests/store-fixture.mjs",
  "/src/features/bible/page-link.ts",
  "/src/features/templates/templates.ts",
  "/src/lib/types.ts",
  "/src/features/bible/wheel.ts",
  "/src/features/bible/markdown-source.ts",
  "/src/features/player/player-model.ts",
  "/src/features/tables/table-view.ts",
]);

/** The state the page editor puts around the panel and the grid. */
function View({ children }) {
  return createElement(
    TableViewContext,
    { value: useTableViewState() },
    children,
  );
}
const inView = (child) => createElement(View, null, child);

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const link = (label, n) => `[${label}](cf://element/${id(n)})`;
/** A random source that shows these die faces (or 1-based picks) in turn. */
const faces = (...list) => {
  let i = 0;
  return () => {
    assert.ok(i < list.length, "rolled more often than expected");
    return list[i++] - 1;
  };
};
const always = (face) => () => face - 1;
const page = (n, body, name = `Table ${n}`) => ({
  id: id(n),
  type: "random-table",
  name,
  body,
});
const d6 = (...rows) => `| d6 | Result |\n| --- | --- |\n${rows.join("\n")}\n`;
const missing = async () => {
  throw new Error("not found");
};

test("randomInt redraws from the short final bucket", () => {
  const edge = 2 ** 32 - (2 ** 32 % 6);
  const draws = [edge, 2 ** 32 - 1, edge - 1];
  assert.equal(
    randomInt(6, () => draws.shift()),
    5,
  );
  assert.equal(draws.length, 0);
  assert.equal(
    randomInt(6, () => 6),
    0,
  );
  // A power of two divides evenly, so nothing is redrawn.
  assert.equal(
    randomInt(2 ** 32, () => 2 ** 32 - 1),
    2 ** 32 - 1,
  );
  for (const bad of [0, -1, 1.5, 2 ** 32 + 1, NaN])
    assert.throws(() => randomInt(bad), RangeError);
  for (let i = 0; i < 50; i++) assert.ok([0, 1, 2].includes(randomInt(3)));
});

test("dice formulas respect their limits and d66 is refused", () => {
  assert.deepEqual(parseDice(" 2D6 + 1 "), {
    count: 2,
    sides: 6,
    modifier: 1,
    min: 3,
    max: 13,
    text: "2d6+1",
  });
  assert.equal(parseDice("d6").text, "d6");
  assert.equal(parseDice("20d1000-3").min, 17);
  assert.equal(parseDice("d6+0").text, "d6");
  for (const bad of ["d66", "1d66", "0d6", "21d6", "d1", "d1001", "d%"]) {
    assert.equal(parseDice(bad), null, bad);
    assert.ok(diceProblem(bad), bad);
  }
  assert.match(diceProblem("d66"), /not supported yet/);
  for (const text of ["d6", "Weight", "Dragon", "roll d6", "door"])
    assert.equal(diceProblem(text), null, text);
  assert.deepEqual(rollFormula(parseDice("2d6-1"), faces(3, 6)), {
    rolls: [3, 6],
    total: 8,
  });
});

test("every row boundary picks the right row, with en dashes", () => {
  const table = parseRandomTable(d6("| 1-3 | a |", "| 4–5 | b |", "| 6 | c |"));
  assert.deepEqual(table.problems, []);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((n) => pickRow(table, faces(n)).row.number),
    [1, 1, 1, 2, 2, 3],
  );
  const sum = parseRandomTable("|2d6+1|x|\n|-|-|\n|3-12|a|\n|13|b|");
  assert.equal(pickRow(sum, faces(6, 5)).row.number, 1);
  assert.deepEqual(
    [pickRow(sum, faces(6, 6))].map((p) => [p.total, p.row.number]),
    [[13, 2]],
  );
});

test("00 is 100 on a d100 only", () => {
  const table = parseRandomTable(
    "| d100 | x |\n|---|---|\n| 01-90 | a |\n| 91-99 | b |\n| 00 | c |",
  );
  assert.deepEqual(table.problems, []);
  assert.deepEqual(
    [90, 91, 99, 100].map((n) => pickRow(table, faces(n)).row.number),
    [1, 2, 2, 3],
  );
  const wide = parseRandomTable("| d100 | x |\n|---|---|\n| 1-00 | a |");
  assert.deepEqual(wide.problems, []);
  assert.match(
    parseRandomTable(d6("| 1-6 | a |", "| 00 | b |")).problems[0],
    /Row 2: 0 goes outside d6/,
  );
});

test("weights are proportional and zero never comes up", () => {
  const table = parseRandomTable(
    "| Weight | x |\n|---|---|\n| 2 | a |\n| 0 | b |\n| 1000 | c |\n| 1001 | d |\n| -1 | e |\n| some | f |",
  );
  assert.equal(table.problems.length, 3);
  assert.match(table.problems[0], /Row 4: “1001” is not a weight/);
  assert.deepEqual(
    [1, 2, 3, 1002].map((n) => pickRow(table, faces(n)).row.number),
    [1, 1, 3, 3],
  );
  const zero = parseRandomTable("| weight | x |\n|---|---|\n| 0 | a |");
  assert.equal(zero.ready, false);
});

test("any other header makes rows equally likely, single columns included", () => {
  const single = parseRandomTable("| Omen |\n| --- |\n| Crows |\n| Rain |");
  assert.equal(single.method.kind, "equal");
  const { row } = pickRow(single, faces(2));
  assert.equal(resolveRow(row).cells[0].text, "Rain");
  const pair = parseRandomTable("| Who | Where |\n|--|--|\n| Ivel | Docks |");
  assert.deepEqual(
    resolveRow(pickRow(pair, faces(1)).row).cells.map((c) => [
      c.header,
      c.text,
    ]),
    [
      ["Who", "Ivel"],
      ["Where", "Docks"],
    ],
  );
  for (const header of ["d6", "Weight"]) {
    const only = parseRandomTable(`| ${header} |\n| --- |\n| 1 |`);
    assert.equal(only.ready, false);
    assert.match(only.problems[0], /only has a .* column/);
  }
  const d66 = parseRandomTable("| d66 | x |\n|---|---|\n| 11 | a |");
  assert.equal(d66.ready, false);
  assert.deepEqual(d66.problems, ["d66 is not supported yet."]);
});

test("cells are counted as written, so short and long rows are listed", () => {
  for (const [line, count] of [
    ["| 1 | a |", 2],
    ["1 | a", 2],
    ["| 1 |", 1],
    ["| 1 | a | b |", 3],
    ["| 1 | a \\| b |", 2],
    ["| 1 | a \\\\| b |", 3],
    ["| 1 | |", 2],
    ["| 1 | a \\|", 2],
    ["just text", 1],
  ])
    assert.equal(countCells(line), count, line);
  const table = parseRandomTable(
    d6("| 1 | a |", "| 2 |", "| 3 | c | lost |", "| 4-6 | left \\| right |"),
  );
  assert.deepEqual(
    table.rows.map((r) => r.usable),
    [true, false, false, true],
  );
  assert.match(table.problems[0], /^Row 2 has 1 cell instead of 2/);
  assert.match(table.problems[1], /^Row 3 has 3 cells instead of 2/);
  assert.equal(table.problems[2], "No row covers 2–3.");
  assert.equal(resolveRow(table.rows[3]).cells[0].text, "left | right");
});

test("gaps, overlaps, outside ranges and unreadable rows are listed", async () => {
  const body = d6(
    "| 1-2 | a |",
    "| 2-3 | b |",
    "| 6-7 | c |",
    "| five | d |",
    "| 5-4 | e |",
    "| 9 | f |",
    "| 1 | |",
  );
  const table = parseRandomTable(body);
  assert.deepEqual(table.problems, [
    "Row 4: “five” is not a number or range, such as 4 or 4-5.",
    "Row 5: “5-4” is not a number or range, such as 4 or 4-5.",
    "Row 7 has no result.",
    "Row 2 overlaps row 1 on 2. Row 1 is used.",
    "Row 3: 6–7 goes outside d6, which rolls 1–6.",
    "Row 6: 9 goes outside d6, which rolls 1–6.",
    "No row covers 4–5.",
  ]);
  assert.equal(pickRow(table, faces(2)).row.number, 1);
  assert.equal(pickRow(table, faces(6)).row.number, 3);
  const roll = await rollTable(page(1, body), missing, faces(4));
  assert.equal(roll.row, null);
  assert.equal(plainResult(roll), "No row covers 4.");
  assert.equal(parseRandomTable(d6("| 7 | a |")).ready, false);
});

test("only the first top-level table is rolled", () => {
  const table = d6("| 1-6 | real |");
  const decoys =
    "> | d4 | x |\n> |---|---|\n> | 1 | q |\n\n- item\n\n  | d4 | x |\n  |---|---|\n  | 1 | q |\n\n```\n| d4 | x |\n|---|---|\n| 1 | q |\n```\n\n    | d4 | x |\n    |---|---|\n    | 1 | q |\n\n";
  const found = parseRandomTable(decoys + "Text\n\n" + table);
  assert.deepEqual(found.problems, []);
  assert.equal(found.rows[0].cells[1], "real");
  assert.match(
    parseRandomTable(table + "\n## More\n\n" + table).problems[0],
    /Only the first table/,
  );
  assert.deepEqual(parseRandomTable(decoys).problems, [NO_TABLE]);
  const windows = parseRandomTable(
    d6("| 1 |", "| 2-6 | b |").replace(/\n/g, "\r\n"),
  );
  assert.match(windows.problems[0], /^Row 1 has 1 cell/);
});

test("results keep emphasis and links while their dice are rolled", () => {
  const table = parseRandomTable(
    d6(
      `| 1-6 | **\`2d6\` rats** near ${link("the *docks*", 2)}, \`d66\`, \`code\` and 2d6 [ref][r] |`,
    ) + `\n[r]: cf://element/${id(3)}\n`,
  );
  assert.deepEqual(table.problems, ["Row 1: d66 is not supported yet."]);
  const result = resolveRow(table.rows[0], faces(3, 4));
  assert.equal(
    result.cells[0].markdown,
    `**7 rats** near ${link("the *docks*", 2)}, \`d66\`, \`code\` and 2d6 [ref](<cf://element/${id(3)}>)`,
  );
  assert.deepEqual(result.links, [
    { id: id(2), label: "the docks" },
    { id: id(3), label: "ref" },
  ]);
  assert.deepEqual(result.dice, [
    { formula: "2d6", rolls: [3, 4], modifier: 0, total: 7 },
  ]);
});

test("a linked table is rolled every time it is mentioned, read by id", async () => {
  const pages = {
    [id(2)]: page(2, d6("| 1-6 | A brawl |"), "Renamed since"),
    [id(3)]: { ...page(3, ""), type: "character" },
  };
  const reads = [];
  const roll = await rollTable(
    page(
      1,
      d6(`| 1-6 | ${link("Old", 2)}, ${link("Ivel", 3)}, ${link("Old", 2)} |`),
    ),
    async (target) => (reads.push(target), pages[target]),
    faces(6, 2, 5),
  );
  assert.equal(
    chainText(roll),
    "Table 1 6 → (Renamed since 2, Renamed since 5)",
  );
  assert.equal(roll.next.length, 2);
  assert.deepEqual(reads, [id(2), id(3)]);
  assert.equal(
    copyText(roll),
    `- **Table 1** (6): ${link("Old", 2)}, ${link("Ivel", 3)}, ${link("Old", 2)}\n` +
      "  - **Renamed since** (2): A brawl\n" +
      "  - **Renamed since** (5): A brawl",
  );
});

const stops = (roll) =>
  roll.next.flatMap((n) => ("roll" in n ? stops(n.roll) : [n.stopped]));
const count = (roll) =>
  1 + roll.next.reduce((sum, n) => sum + ("roll" in n ? count(n.roll) : 0), 0);

test("a table that leads to itself, or to one that leads back, stops", async () => {
  const self = page(1, d6(`| 1-6 | Again: ${link("Me", 1)} |`));
  const alone = await rollTable(self, missing, always(1));
  assert.equal(count(alone), MAX_LEVELS);
  assert.deepEqual(stops(alone), ["Stopped after 5 levels."]);
  assert.match(copyText(alone), /Me: Stopped after 5 levels\.$/);

  const other = page(2, d6(`| 1-6 | ${link("One", 1)} |`));
  const first = page(1, d6(`| 1-6 | ${link("Two", 2)} |`));
  const mutual = await rollTable(first, async () => other, always(1));
  assert.equal(count(mutual), MAX_LEVELS);

  const twice = page(1, d6(`| 1-6 | ${link("Me", 1)} ${link("Me", 1)} |`));
  const many = await rollTable(twice, missing, always(1));
  assert.equal(count(many), MAX_ROLLS);
  assert.ok(stops(many).includes("Stopped after 20 rolls."));
});

test("a missing or empty target leaves the other results intact", async () => {
  const start = page(
    1,
    d6(`| 1-6 | ${link("Gone", 2)}, ${link("Bare", 3)}, ${link("Here", 4)} |`),
  );
  const pages = {
    [id(3)]: page(3, "Notes"),
    [id(4)]: page(4, d6("| 1-6 | ok |")),
  };
  const read = async (target) => pages[target] ?? missing();
  const roll = await rollTable(start, read, always(1));
  assert.deepEqual(roll.next.slice(0, 2), [
    { label: "Gone", stopped: "This page is missing or could not be read." },
    { label: "Bare", stopped: "This table has no row to roll." },
  ]);
  assert.equal(roll.next[2].roll.cells[0].text, "ok");
  // Restoring the page repairs the link.
  pages[id(2)] = page(2, d6("| 1-6 | back |"));
  const again = await rollTable(start, read, always(1));
  assert.equal(again.next[0].roll.cells[0].text, "back");
});

test("the kind is registered under Play and its template hides the rows", () => {
  const kind = ELEMENT_KINDS.find((k) => k.id === "random-table");
  assert.deepEqual(
    [kind.label, kind.plural, kind.family],
    ["Random table", "Random tables", "play"],
  );
  // A kind without a spoke would be filed under Story.
  for (const { id } of ELEMENT_KINDS)
    assert.ok(
      WHEEL.some((n) => n.kinds.includes(id)),
      id,
    );
  for (const rules of ["generic", "dnd5e"]) {
    const { body, extra } = templateFor(rules, "random-table");
    assert.deepEqual(extra, {});
    assert.match(body, /\n## Notes\n\n\n## Players know\n\n$/);
    assert.ok(needsMarkdownSource(body));
    const table = parseRandomTable(body);
    assert.equal(table.method.dice.text, "d6");
    assert.equal(table.rows.length, 6);
    assert.deepEqual(table.problems, [
      "No row in this table can come up.",
      "Rows 1, 2, 3, 4, 5, 6 have no result.",
    ]);
    const filled = body.replace(/\| +\|\n/g, "| x |\n");
    assert.deepEqual(parseRandomTable(filled).problems, []);
  }
});

test("the phone page names the kind", () => {
  const html = readFileSync("src-tauri/web/player.html", "utf8");
  assert.match(html, /\["random-table", "Random table", "Random tables"\]/);
});

test("a page link keeps its label inside a table cell", () => {
  const name = "Keep | the [old] \\ one *now*";
  const text = pageLink({ id: id(2), name });
  assert.equal(
    text,
    `[Keep \\| the \\[old\\] \\\\ one \\*now\\*](cf://element/${id(2)})`,
  );
  const table = parseRandomTable(d6(`| 1-6 | ${text} |`));
  assert.deepEqual(table.problems, []);
  assert.deepEqual(resolveRow(table.rows[0]).links, [
    { id: id(2), label: name },
  ]);
});

/** A text area that takes edits as the browser does without execCommand. */
const field = (value, start, end = start, native = false) => ({
  value,
  selectionStart: start,
  selectionEnd: end,
  events: [],
  edits: 0,
  focus() {},
  setSelectionRange(a, b) {
    [this.selectionStart, this.selectionEnd] = [a, b];
  },
  setRangeText(text, a, b) {
    this.edits++;
    this.value = this.value.slice(0, a) + text + this.value.slice(b);
  },
  dispatchEvent(event) {
    this.events.push(event.type);
  },
  ownerDocument: { execCommand: () => native },
});
const LINK = pageLink({ id: id(9), name: "Ivel | [x]" });
const insert = (value, start, end, placed) => {
  const f = field(value, start, end);
  insertPageLink(f, LINK, placed);
  assert.equal(f.edits, 1, "one step to undo");
  assert.equal(f.value.slice(0, f.selectionStart).endsWith(LINK), true);
  return f.value;
};
/** Inserts at the "^" in the text and marks the link "@". */
const at = (text) => {
  const start = text.indexOf("^");
  return insert(text.replace("^", ""), start).replace(LINK, "@");
};

test("a page link is typed at the caret as ordinary input", () => {
  const middle = field("| x |  |\n| --- | --- |", 6);
  insertPageLink(middle, "[A](b)");
  assert.equal(middle.value, "| x | [A](b) |\n| --- | --- |");
  assert.deepEqual(middle.events, ["input"]);
  assert.equal(middle.selectionStart, 12);
  // The browser's own command already sent its input event.
  const native = field("a", 1, 1, true);
  insertPageLink(native, "[A](b)");
  assert.deepEqual(native.events, []);
  assert.equal(insert("Meet someone now", 5, 12), `Meet ${LINK} now`);
});

test("a page link leaves the block at the caret whole", () => {
  for (const [before, after] of [
    [
      "Secret\n\n^## Players know\n\nHi",
      "Secret\n\n@\n\n## Players know\n\nHi",
    ],
    [
      "Secret\n\n## Play^ers know\n\nHi",
      "Secret\n\n@\n\n## Players know\n\nHi",
    ],
    [
      "Secret\n\nPlayers know\n^---\n\nHi",
      "Secret\n\n@\n\nPlayers know\n---\n\nHi",
    ],
    ["## Players know\n^\nHi", "## Players know\n@\nHi"],
    [
      "Intro\n^| d6 | R |\n|--|--|\n| 1 | a |",
      "Intro\n\n@\n\n| d6 | R |\n|--|--|\n| 1 | a |",
    ],
    ["Intro\n\n^d6 | R\n--|--\n1 | a", "Intro\n\n@\n\nd6 | R\n--|--\n1 | a"],
    [
      "| d6 | R |\n|--|--|\n| 1 | a |^\n| 2 | b |",
      "| d6 | R |\n|--|--|\n| 1 | a @|\n| 2 | b |",
    ],
    ["| d6 | R |\n|--|--|\n^| 1 | a |", "| d6 | R |\n|--|--|\n| 1 |@ a |"],
    ["Hi\n\n^```\ncode\n```", "Hi\n\n@\n\n```\ncode\n```"],
    ["```\nco^de\n```", "```\nco@de\n```"],
    ["- one\n^- two", "- one\n- @two"],
    ["Look out!^", "Look out! @"],
    ["A\n^\nB", "A\n\n@\n\nB"],
  ])
    assert.equal(at(before), after, before);
});

test("with no caret placed yet, a page link goes under the GM's own text", () => {
  const body = d6("| 1-6 | a |") + "\n## Notes\n\n## Players know\n\nHi\n";
  assert.equal(
    insert(body, 0, 0, false),
    body.replace("## Players", () => `${LINK}\n\n## Players`),
  );
  assert.equal(insert("Just text\n", 0, 0, false), `Just text\n\n${LINK}`);
  assert.equal(insert("", 0, 0, false), LINK);
});

test("no page link moves the sharing boundary or breaks the table", () => {
  const table = "| d6 | Result |\n| --- | --- |\n| 1-3 | a |\n| 4-6 | b |\n";
  const body =
    `Intro\n${table}\nSetext\n===\n\n- one\n- two\n\n> quoted!\n\n` +
    "```md\n## Players know\n```\n\n## Players know\n\nPublic\n\n### More\n\n## GM notes\n\nSecret\n";
  const headings = (text) =>
    text.replace(/^```\w*\n[^]*?^```$/m, "").match(/^(?:#+(?: .*)?|=+)$/gm)
      .length;
  // The fenced example comes first, so the last heading is the real one.
  const publicPart = (text) =>
    text.slice(text.lastIndexOf("\n## Players know\n") + 17).split(/^## /m)[0];
  const check = (start, end) => {
    const where = JSON.stringify([start, body.slice(start, end)]);
    const next = insert(body, start, end);
    assert.equal(playerSectionStatus(next), "section", where);
    assert.equal(headings(next), headings(body), where);
    assert.doesNotMatch(publicPart(next), /Secret|quoted/, where);
    const found = parseRandomTable(next);
    assert.equal(found.method.kind, "dice", where);
    // Nothing but the selection is ever lost.
    const left = next.replace(LINK, "").replace(/\s/g, "");
    const kept = [body.slice(0, start) + body.slice(end), body];
    assert.ok(
      kept.some((text) => text.replace(/\s/g, "") === left),
      where,
    );
    return { next, found, where };
  };
  const opens = body.lastIndexOf("## Players know") + "## Players know".length;
  const closes = body.indexOf("## GM notes");
  for (let i = 0; i <= body.length; i++) {
    const { next, found, where } = check(i, i);
    assert.equal(
      next.replace(LINK, "").replace(/\s/g, ""),
      body.replace(/\s/g, ""),
      where,
    );
    assert.deepEqual(found.problems, [], where);
    // A caret in the GM's part never publishes the link.
    if (i <= opens || i >= closes)
      assert.ok(!publicPart(next).includes(LINK), where);
  }
  for (const length of [1, 2, 5, 20])
    for (let i = 0; i + length <= body.length; i++) check(i, i + length);
});

test("HTML in a result stays visible as text and a line break is a space", async () => {
  const table = parseRandomTable(
    d6(
      "| 1 | one<br>two<BR/>three |",
      "| 2 | <br> |",
      "| 3 | &nbsp; |",
      "| 4-6 | <b>Bold</b> <!-- psst --> |",
    ),
  );
  assert.deepEqual(table.problems, [
    "Rows 2, 3 have no result.",
    "No row covers 2–3.",
  ]);
  assert.equal(table.rows[0].cells[1], "one two three");
  const broken = resolveRow(table.rows[0]).cells[0];
  assert.deepEqual(
    [broken.markdown, broken.text],
    ["one two three", "one two three"],
  );
  const tags = resolveRow(table.rows[3]).cells[0];
  assert.equal(tags.text, "<b>Bold</b> <!-- psst -->");
  assert.equal(tags.markdown, "`<b>`Bold`</b>` `<!-- psst -->`");
});

test("entities are decoded in plain text but not in code", async () => {
  const body = d6("| 1&ndash;6 | Salt &amp; &#83;ons&hellip; `&amp;` |");
  const table = parseRandomTable(body);
  assert.deepEqual(table.problems, []);
  assert.deepEqual(table.rows[0].cells, ["1–6", "Salt & Sons… &amp;"]);
  const roll = await rollTable(page(1, body), missing, always(1));
  assert.equal(plainResult(roll), "Salt & Sons… &amp;");
});

async function panel(t, body, elements = []) {
  const element = page(1, "saved text", "Rumours");
  store.setState({ campaign: { path: "/a" }, elements });
  const writes = [];
  const real = storage.saveElement;
  storage.saveElement = async (input) => writes.push(input);
  t.after(() => (storage.saveElement = real));
  let view;
  const render = await mount(
    t,
    (props) => {
      view = RandomTablePanel({ element, body: props.body ?? body });
    },
    undefined,
    inView,
  );
  const button = (label) =>
    find(
      view,
      (p) => p.onClick && renderToStaticMarkup(p.children).includes(label),
    );
  return {
    render,
    writes,
    button,
    press: (label) => act(async () => button(label).props.onClick()),
    html: () => renderToStaticMarkup(view),
    live: () =>
      renderToStaticMarkup(find(view, (p) => p["aria-live"] === "polite")),
  };
}

test("the panel rolls the text on screen, announces it and writes nothing", async (t) => {
  const { press, html, live, writes, render, button } = await panel(
    t,
    d6(`| 1-6 | 1. Meet ${link("Ivel", 3)} <b>now</b> |`),
    [{ ...page(3, ""), type: "character", name: "Ivel" }],
  );
  assert.equal(button("Copy"), undefined);
  assert.doesNotMatch(html(), /aria-current/);
  await press("Roll");
  assert.match(live(), /Rumours · row 1/);
  // The number is part of the result, not a list, and the link works.
  assert.match(live(), /1\. Meet <button type="button"[^>]*>Ivel<\/button>/);
  assert.doesNotMatch(live(), /<ol|<b>/);
  assert.match(live(), /&lt;b&gt;/);
  assert.match(html(), /<tr aria-current="true"/);
  assert.ok(button("Roll again"));
  for (let i = 0; i < 12; i++) await press("Roll again");
  assert.equal(html().match(/<li>/g).length, 9);
  // The mark goes once the text it belongs to has changed.
  await render({ body: d6("| 1-6 | Edited |") });
  assert.doesNotMatch(html(), /aria-current/);
  await press("Roll again");
  assert.match(live(), /Edited/);
  assert.deepEqual(writes, []);
});

test("the panel lists problems and refuses a page without a table", async (t) => {
  const { html, button, render } = await panel(t, d6("| 1-3 | a |"));
  assert.match(html(), /No row covers 4–6\./);
  assert.equal(button("Roll").props.disabled, false);
  await render({ body: "Just notes" });
  assert.equal(button("Roll").props.disabled, true);
  assert.match(html(), /There is no table on this page yet/);
  assert.match(html(), /The first column says how to roll/);
});

test("copy writes Markdown and says so, or explains a failure", async (t) => {
  const { press, html } = await panel(t, d6("| 1-6 | **Gold** |"));
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  t.after(() => Object.defineProperty(globalThis, "navigator", original));
  let copied;
  let fail = false;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text) => {
          if (fail) throw new Error("denied");
          copied = text;
        },
      },
    },
  });
  await press("Roll");
  await press("Copy");
  assert.match(copied, /^- \*\*Rumours\*\* \([1-6]\): \*\*Gold\*\*$/);
  assert.match(html(), /role="status"[^>]*>Copied</);
  fail = true;
  await press("Copy");
  assert.match(html(), /Could not copy/);
});

test("a late reply is dropped after a newer roll, another campaign or closing", async (t) => {
  const real = storage.readElement;
  t.after(() => (storage.readElement = real));
  const waiting = [];
  storage.readElement = () => new Promise((resolve) => waiting.push(resolve));
  const reply = (i, text) =>
    act(async () => waiting[i](page(2, d6(`| 1-6 | ${text} |`))));
  const { press, live, html, render } = await panel(
    t,
    d6(`| 1-6 | ${link("Next", 2)} |`),
  );
  await press("Roll");
  await press("Roll");
  await reply(1, "newer");
  assert.match(live(), /newer/);
  await reply(0, "older");
  assert.match(live(), /newer/);
  assert.doesNotMatch(html(), /older/);
  await press("Roll again");
  await act(() => store.setState({ campaign: { path: "/b" } }));
  // The rest of the chain would come from the other campaign.
  await reply(2, `elsewhere ${link("More", 3)}`);
  assert.doesNotMatch(html(), /elsewhere/);
  assert.equal(waiting.length, 3);
  await press("Roll again");
  // A closed page stops following links instead of reading on.
  await render(null);
  await reply(3, link("More", 3));
  assert.equal(waiting.length, 4);
});
