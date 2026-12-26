import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

const [
  {
    addRow,
    cellShows,
    cellSource,
    evenRanges,
    fillProblem,
    fillRanges,
    moveRow,
    readRows,
    removeRow,
    setCell,
  },
  { parseRandomTable },
  { parseDice },
  { placeBlock, insertIntoEditor },
  { RollOnTable },
  { RandomTableBody },
  { store, storage },
  { TableViewContext, useTableViewState },
  { Editor },
  { default: StarterKit },
  { Markdown },
] = await loadModule([
  "/src/features/tables/row-edit.ts",
  "/src/features/tables/table-model.ts",
  "/src/lib/dice.js",
  "/src/features/bible/insert-block.ts",
  "/src/features/tables/RollOnTable.tsx",
  "/src/features/tables/RandomTableBody.tsx",
  "/tests/store-fixture.mjs",
  "/src/features/tables/table-view.ts",
  "@tiptap/core",
  "@tiptap/starter-kit",
  "@tiptap/markdown",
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
const top = "Intro *text*  \n\n";
const head = "| d6  | Rumour |\n| :-- | ------ |\n";
const rest =
  "\n## Notes\n\n<div>odd</div>\n\n| b | c |\n|---|---|\n| 1 | 2 |\n\n## Players know\n\nNothing yet";
const rows = [
  "| 1-3 | Boats \\| `a\\|b` <b>now</b> |",
  "|4|![map](x.png) [Ivel](cf://element/1)|",
  "  5-6 |  spaced   ",
];
const page = (list = rows, eol = "\n") =>
  (top + head + list.map((r) => r + "\n").join("") + rest).replaceAll(
    "\n",
    eol,
  );

test("cells are shown as Markdown, with their pipes unescaped", () => {
  const source = readRows(page());
  assert.deepEqual(
    source.rows.map((row) => row.cells),
    [
      ["1-3", "Boats | `a|b` <b>now</b>"],
      ["4", "![map](x.png) [Ivel](cf://element/1)"],
      ["5-6", "spaced"],
    ],
  );
  for (const [text, written] of [
    ["a|b", "a\\|b"],
    ["a\\|b", "a\\|b"],
    ["a\\\\|b", "a\\\\\\|b"],
    [" two\r\nlines ", "two lines"],
  ])
    assert.equal(cellSource(text), written);
  // Whatever is typed settles: showing it again writes the same.
  for (const text of ["|", "\\", "\\\\", "\\\\|", "a|\\|\\\\\\|b\\"])
    assert.equal(cellSource(cellShows(text)), cellSource(text));
});

test("editing a cell changes only that cell, with any line ending", () => {
  for (const eol of ["\n", "\r\n"]) {
    const body = page(rows, eol);
    const next = setCell(body, 0, 1, "Crows | `2d6`");
    assert.equal(
      next,
      page(["| 1-3 | Crows \\| `2d6` |", rows[1], rows[2]], eol),
    );
    // Typing it back restores every byte.
    assert.equal(setCell(next, 0, 1, "Boats | `a|b` <b>now</b>"), body);
    assert.equal(
      setCell(body, 1, 0, "4-4"),
      page([rows[0], rows[1].replace("|4|", "|4-4|"), rows[2]], eol),
    );
    assert.equal(setCell(body, 2, 0, "5-6 "), body);
  }
});

test("rows are added, removed and moved without touching the rest", () => {
  for (const eol of ["\n", "\r\n"]) {
    const body = page(rows, eol);
    const added = addRow(body);
    assert.equal(added, page([...rows, "|  |  |"], eol));
    assert.equal(removeRow(added, 3), body);
    assert.equal(removeRow(body, 1), page([rows[0], rows[2]], eol));
    assert.equal(moveRow(body, 0, 2), page([rows[1], rows[2], rows[0]], eol));
    assert.equal(moveRow(moveRow(body, 0, 1), 1, 0), body);
  }
  assert.equal(moveRow(page(), 0, 3), null);
  assert.equal(removeRow(page(), 3), null);
  const weights = addRow("| Weight | x |\n|-|-|\n| 2 | a |\n");
  assert.equal(weights, "| Weight | x |\n|-|-|\n| 2 | a |\n| 1 |  |\n");
});

test("a table at the very end of the file keeps the missing line ending", () => {
  const body = "| Omen |\r\n|---|\r\n| a |\r\n| b |";
  assert.equal(addRow(body), body + "\r\n|  |");
  assert.equal(moveRow(body, 1, 0), "| Omen |\r\n|---|\r\n| b |\r\n| a |");
  assert.equal(removeRow(body, 1), "| Omen |\r\n|---|\r\n| a |");
  const empty = removeRow(removeRow(body, 0), 0);
  assert.equal(empty, "| Omen |\r\n|---|");
  assert.equal(addRow(empty), "| Omen |\r\n|---|\r\n|  |");
});

test("short rows are filled in and long rows are left as written", () => {
  const body = "| d6 | A | B |\n|-|-|-|\n| 1-3 | x |\n| 4-6 | x | y | lost |\n";
  assert.equal(
    setCell(body, 0, 2, "z"),
    body.replace("| 1-3 | x |", "| 1-3 | x | z |"),
  );
  assert.equal(readRows(body).rows[1].tooLong, true);
  assert.ok(moveRow(body, 1, 0).includes("| 4-6 | x | y | lost |\n| 1-3"));
  assert.ok(fillRanges(body).includes("| 4-6 | x | y | lost |"));
});

test("a pipeless row gets its pipes when the text would start a block", () => {
  const body = "a | b\n--|--\nx | y\n\nAfter\n";
  assert.equal(setCell(body, 0, 0, "z"), "a | b\n--|--\nz | y\n\nAfter\n");
  for (const text of ["# Players know", "> quote", "- item", "```"])
    assert.equal(
      setCell(body, 0, 0, text),
      `a | b\n--|--\n| ${text} | y |\n\nAfter\n`,
    );
});

test("ranges are shared out in order, over any dice", () => {
  assert.deepEqual(evenRanges(3, parseDice("d6")), ["1-2", "3-4", "5-6"]);
  assert.deepEqual(evenRanges(4, parseDice("d6")), ["1-2", "3-4", "5", "6"]);
  assert.deepEqual(evenRanges(1, parseDice("2d6+1")), ["3-13"]);
  assert.deepEqual(evenRanges(3, parseDice("d100")), [
    "1-34",
    "35-67",
    "68-100",
  ]);
  assert.match(fillProblem(7, parseDice("d6")), /6 totals, too few for 7 rows/);
  const filled = fillRanges(page());
  assert.equal(
    filled,
    page([
      rows[0].replace("1-3", "1-2"),
      rows[1].replace("|4|", "|3-4|"),
      rows[2],
    ]),
  );
  for (const dice of ["d6", "2d6-3", "d100", "3d4+2"])
    for (let n = 1; n <= 6; n++) {
      const body = `| ${dice} | x |\n|-|-|\n${"| ? | a |\n".repeat(n)}`;
      assert.deepEqual(parseRandomTable(fillRanges(body)).problems, []);
    }
  assert.equal(
    fillRanges(`| d2 | x |\n|-|-|\n${"| 1 | a |\n".repeat(3)}`),
    null,
  );
  assert.equal(fillRanges("| Weight | x |\n|-|-|\n| 1 | a |"), null);
  assert.equal(fillRanges("| d66 | x |\n|-|-|\n| 1 | a |"), null);
});

test("tables that cannot be followed line by line are left to the text area", () => {
  for (const body of [
    "",
    "Just notes",
    "> | a | b |\n> |---|---|\n> | 1 | 2 |",
    "| a |\r|---|\r| 1 |",
    // Without tables, the host reads a heading in the middle of these rows.
    "a | b\n--|--\nPlayers know\n===\nx | y\n",
  ])
    assert.equal(readRows(body), null, JSON.stringify(body));
});

test("rows never cross the Players know heading, on either side of it", () => {
  const table = "| Omen |\n|---|\n| a |\n| b |\n";
  for (const body of [
    `${table}## Players know\n\nPublic\n`,
    `## Players know\n\n${table}\n## Secret\n\nx\n`,
    `## Players know\n${table}`,
  ]) {
    const at = body.indexOf(table);
    const outside = (text) => [
      text.slice(0, at),
      text.slice(text.lastIndexOf("|\n") + 2),
    ];
    for (const next of [
      addRow(body),
      removeRow(body, 0),
      removeRow(body, 1),
      moveRow(body, 0, 1),
      setCell(body, 1, 0, "## Players know"),
    ]) {
      assert.ok(next);
      assert.deepEqual(outside(next), outside(body));
    }
  }
});

test("a result goes in as a block of its own after the caret's block", () => {
  const block = "- **T** (1): x\n  - **U** (2): y";
  const text =
    "Para one\nstill\n\n- a\n- b\n\n| t |\n|---|\n| r |\n\n## Players know\n\nSeen\n";
  const put = (caret, body = text) => {
    const place = placeBlock(body, caret, block);
    return (
      place && [
        body.slice(0, place.offset) + place.typed + body.slice(place.offset),
        place.public,
      ]
    );
  };
  assert.deepEqual(put(3), [
    text.replace("still\n\n", `still\n\n${block}\n\n`),
    false,
  ]);
  assert.deepEqual(put(text.indexOf("| r")), [
    text.replace("| r |\n\n", `| r |\n\n${block}\n\n`),
    false,
  ]);
  const own = text.replace("## Players", () => `${block}\n\n## Players`);
  // No caret yet, or one on the heading itself: the GM's part.
  assert.deepEqual(put(null), [own, false]);
  assert.deepEqual(put(text.indexOf("Players")), [own, false]);
  assert.deepEqual(put(text.indexOf("Seen")), [`${text}\n${block}\n`, true]);
  assert.deepEqual(put(null, ""), [`${block}\n`, false]);
  assert.deepEqual(put(null, "Only"), [`Only\n\n${block}\n`, false]);
  // Nothing can follow a fence that is never closed.
  assert.deepEqual(put(12, "Before\n\n```\ncode"), [
    `Before\n\n${block}\n\n\`\`\`\ncode`,
    false,
  ]);
});

function editorWith(content) {
  return new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    content,
    contentType: "markdown",
  });
}

test("the rich editor takes a result whole or not at all", () => {
  const block =
    "- **Thieves \\& Rogues** (1): [Ivel](cf://element/1) pays *well*\n  - **Next** (row 2): `x`";
  const body = "First\n\n## Players know\n\nSeen";
  const insert = (caretText, md = block) => {
    const editor = editorWith(body);
    if (caretText) {
      let at = 0;
      editor.state.doc.descendants((node, pos) => {
        if (node.text === caretText) at = pos + 2;
      });
      editor.commands.setTextSelection(at);
    }
    const outcome = insertIntoEditor(editor, md, Boolean(caretText), "caret");
    return [outcome, editor.getMarkdown().replaceAll("&amp;", "\\&").trim()];
  };
  const own = body.replace("## Players", () => `${block}\n\n## Players`);
  assert.deepEqual(insert(null), ["private", own]);
  assert.deepEqual(insert("First"), ["private", own]);
  assert.deepEqual(insert("Players know"), ["private", own]);
  assert.deepEqual(insert("Seen"), ["public", `${body}\n\n${block}`]);
  assert.deepEqual(insert("First", "- **T** (1): ![map](x.png)"), [
    "failed",
    body,
  ]);
});

const d6Table = (...results) =>
  `| d6 | x |\n|---|---|\n${results.map((x, i) => `| ${i + 1} | ${x} |\n`).join("")}`;

const button = (view, label) =>
  find(
    view,
    (p) => p.onClick && renderToStaticMarkup(p.children).includes(label),
  );

test("rolling elsewhere reads the saved table and only inserts when asked", async (t) => {
  const table = {
    id: id(2),
    type: "random-table",
    name: "Omens",
    path: "2.md",
    body: "| x |\n|---|\n| Crows |",
  };
  store.setState({
    campaign: { path: "/a" },
    elements: [table, { ...table, id: id(3), type: "note", name: "Not me" }],
  });
  const real = storage.readElement;
  t.after(() => (storage.readElement = real));
  storage.readElement = async () => table;
  const inserted = [];
  let view;
  await mount(t, () => {
    view = RollOnTable({
      insert: (md) => (inserted.push(md), "public"),
      close() {},
    });
  });
  const html = () => renderToStaticMarkup(view);
  assert.doesNotMatch(html(), /Not me/);
  assert.equal(button(view, "Roll").props.disabled, true);
  const select = find(view, (p) => p.autoFocus);
  await act(async () => select.props.onChange({ target: { value: id(2) } }));
  await act(async () => button(view, "Roll").props.onClick());
  assert.match(html(), /Crows/);
  assert.deepEqual(inserted, []);
  await act(async () => button(view, "Insert").props.onClick());
  assert.deepEqual(inserted, ["- **Omens** (row 1): Crows"]);
  assert.match(html(), /where players can read it/);
  storage.readElement = async () => {
    throw new Error("gone");
  };
  await act(async () => button(view, "Roll").props.onClick());
  assert.match(html(), /This table is missing or could not be read\./);
});

test("the row editor hands every change to the page's draft and can undo", async (t) => {
  let body = page();
  let view;
  const render = await mount(t, () => {
    view = RandomTableBody({
      body,
      onChange: (next) => (body = next),
      children: "TEXT",
    });
  });
  const press = async (label) => {
    const target = find(view, (p) => p.label === label) ?? button(view, label);
    await act(async () => target.props.onClick());
    await render({});
  };
  const type = async (label, text) => {
    const field = find(view, (p) => p.label === label);
    await act(async () => field.props.onChange(text));
    await render({});
  };
  assert.doesNotMatch(renderToStaticMarkup(view), /TEXT/);
  await press("Remove row 1");
  assert.equal(body, page(rows.slice(1)));
  await type("Rumour, row 1", "Cr");
  await type("Rumour, row 1", "Crow");
  await press("Undo");
  assert.equal(body, page(rows.slice(1)));
  await press("Undo");
  assert.equal(body, page());
  assert.equal(button(view, "Undo").props.disabled, true);
  // Text typed elsewhere since then is not thrown away by an old step.
  await press("Add row");
  body += " and more";
  await render({});
  assert.equal(button(view, "Undo").props.disabled, true);
  await press("Edit as text");
  assert.match(renderToStaticMarkup(view), /TEXT/);
});

test("the mark stays with the rolled row, or goes when that row does", async (t) => {
  const start = d6Table("a", "b", "c", "d", "e", "f");
  let body = start;
  let view;
  let shared;
  const render = await mount(
    t,
    () => {
      shared = useContext(TableViewContext);
      view = RandomTableBody({
        body,
        onChange: (next) => (body = next),
        children: "TEXT",
      });
    },
    undefined,
    inView,
  );
  let key = 0;
  const roll = (row) =>
    act(async () => shared.setRolled({ key: ++key, row, body }));
  const press = async (label) => {
    const target = find(view, (p) => p.label === label) ?? button(view, label);
    await act(async () => target.props.onClick());
    await render({});
  };
  const type = async (label, text) => {
    const field = find(view, (p) => p.label === label);
    await act(async () => field.props.onChange(text));
    await render({});
  };
  const marked = () =>
    /<tr aria-current="true".*?<th[^>]*>(\d+)</.exec(
      renderToStaticMarkup(view),
    )?.[1] ?? null;
  assert.equal(shared.grid, true);
  assert.equal(marked(), null);

  await roll(3);
  assert.equal(marked(), "3");
  await press("Move row 3 up");
  assert.equal(marked(), "2");
  await press("Move row 1 down");
  assert.equal(marked(), "1");
  await press("Remove row 4");
  assert.equal(marked(), "1");
  await press("Move row 1 down");
  await press("Remove row 1");
  assert.equal(marked(), "1");
  await press("Add row");
  await type("x, row 3", "Other");
  assert.equal(marked(), "1");
  // Every step back moves the mark back with its row.
  for (const row of ["1", "1", "2", "1", "1", "2", "3"]) {
    await press("Undo");
    assert.equal(marked(), row);
  }
  assert.equal(body, start);

  // Another row's text is the only thing typing may leave the mark on.
  await type("x, row 3", "c ");
  assert.equal(marked(), "3");
  await type("x, row 3", "changed");
  assert.equal(marked(), null);
  await roll(5);
  await press("Remove row 5");
  assert.equal(marked(), null);
  // Filling turns 1, 2, 3, 4, 6 into 1-2, 3, 4, 5, 6: the last row is as it was.
  await roll(5);
  await press("Fill ranges evenly");
  assert.equal(marked(), "5");
  await press("Undo");
  await roll(4);
  await press("Fill ranges evenly");
  assert.equal(marked(), null);
  // A total no row covers marks nothing, whatever happens to the rows.
  await roll(null);
  await press("Add row");
  assert.equal(marked(), null);

  await roll(1);
  body += "\nTyped as text";
  await render({});
  assert.equal(marked(), null);
  await press("Edit as text");
  assert.equal(shared.grid, false);
});
