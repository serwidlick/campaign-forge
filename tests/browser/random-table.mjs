/* global console, document, process, window */
// Rolling and linking in the real page editor: node tests/browser/random-table.mjs
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const page = (n, type, name, body) => ({
  id: id(n),
  type,
  name,
  body,
  tags: [],
  links: [],
  path: `elements/${type}/${n}.md`,
  version: "v0",
});
const body = `| d6  | Rumour |
| --- | --- |
| 1-3 | Boats come back with \`2d6\` fewer crates. |
| 4-6 | [Dockside encounters](cf://element/${id(2)}) |

## Notes

## Players know
`;
const others = [
  page(
    2,
    "random-table",
    "Dockside encounters",
    "| Who |\n| --- |\n| A thug |",
  ),
  page(3, "character", "Ivel | [harbour]", ""),
];

const browser = await launchBrowser();
const failures = [];
async function open(initial) {
  const tab = await browser.newPage({ viewport: { width: 1000, height: 950 } });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript(
    ([initial, others]) => {
      window.initialPage = initial;
      window.otherPages = others;
    },
    [initial, others],
  );
  await mount(tab, "tests/browser/random-table-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  return tab;
}

try {
  const tab = await open(page(1, "random-table", "Dockside rumours", body));
  const source = tab.getByLabel("Markdown source");
  const live = tab.locator("[aria-live=polite][aria-atomic=true]");
  const writes = () => tab.evaluate(() => window.writes);
  await tab.getByRole("button", { name: "Edit as text" }).click();

  // Roll by keyboard until the nested table comes up; focus stays put.
  await tab.getByRole("button", { name: "Roll" }).focus();
  let nested = false;
  for (let i = 0; i < 60 && !nested; i++) {
    await tab.keyboard.press("Enter");
    await tab.getByRole("button", { name: "Roll again" }).waitFor();
    nested = (await live.innerText()).includes("A thug");
  }
  assert.ok(nested);
  assert.match(
    await live.innerText(),
    /Dockside rumours [456] → Dockside encounters row 1/,
  );
  assert.equal(await tab.locator("tr[aria-current=true]").count(), 1);
  assert.equal(
    await tab.evaluate(() => document.activeElement.textContent.trim()),
    "Roll again",
  );
  if (process.env.SCREENSHOT)
    await tab.screenshot({ path: process.env.SCREENSHOT });
  await tab.waitForTimeout(700);
  assert.deepEqual(await writes(), []);
  assert.equal(await source.inputValue(), body);

  // Unsaved typing is what gets rolled, and rolling does not save it early.
  await source.fill("| Omen |\n| --- |\n| Crows |\n");
  await tab.getByRole("button", { name: "Roll again" }).click();
  await live.getByText("Crows").waitFor();
  assert.deepEqual(await writes(), []);
  await tab.evaluate(() => window.flush());
  assert.equal((await writes()).length, 1);

  // Insert a link inside a cell with the keyboard alone, then undo it.
  await source.focus();
  await source.evaluate((f) => {
    const at = f.value.indexOf("Crows") + 5;
    f.setSelectionRange(at, at);
  });
  await tab.getByRole("button", { name: "Insert page link" }).focus();
  await tab.keyboard.press("Enter");
  const search = tab.getByRole("combobox", { name: "Page to link" });
  await search.waitFor();
  await tab.keyboard.press("Escape");
  assert.equal(await search.count(), 0);
  assert.equal(
    await tab.evaluate(() => document.activeElement.textContent.trim()),
    "Insert page link",
  );
  await tab.keyboard.press("Enter");
  await tab.keyboard.type("harb");
  const option = tab.locator("li[role=option][aria-selected=true]");
  assert.equal(
    await search.getAttribute("aria-activedescendant"),
    await option.getAttribute("id"),
  );
  await tab.keyboard.press("Enter");
  const link = `[Ivel \\| \\[harbour\\]](cf://element/${id(3)})`;
  assert.equal(
    await source.inputValue(),
    `| Omen |\n| --- |\n| Crows${link} |\n`,
  );
  assert.ok(await source.evaluate((f) => f === document.activeElement));
  assert.equal(
    await source.evaluate((f) => f.value.slice(0, f.selectionStart)),
    `| Omen |\n| --- |\n| Crows${link}`,
  );
  await tab.waitForFunction(() => window.writes.length === 2);
  assert.ok((await writes())[1].body.includes(link));
  await tab.keyboard.press("Control+z");
  assert.equal(await source.inputValue(), "| Omen |\n| --- |\n| Crows |\n");

  // With the mouse, and before the text area was ever focused.
  const fresh = await open(page(1, "random-table", "Dockside rumours", body));
  await fresh.getByRole("button", { name: "Edit as text" }).click();
  await fresh.getByRole("button", { name: "Insert page link" }).click();
  await fresh.getByRole("option", { name: /Ivel/ }).click();
  const value = await fresh.getByLabel("Markdown source").inputValue();
  assert.equal(
    value,
    body.replace("## Players", () => `${link}\n\n## Players`),
  );
  // A link that has to move away from a heading, replacing a selection, is
  // still undone in one step.
  const field = fresh.getByLabel("Markdown source");
  await field.fill(body);
  for (const [from, to] of [
    ["## Players", "## Players"],
    ["yers", "yers"],
    ["Notes", "\n\n## Players"],
  ]) {
    await field.evaluate(
      (f, [a, b]) =>
        f.setSelectionRange(f.value.indexOf(a), f.value.indexOf(b)),
      [from, to],
    );
    await fresh.getByRole("button", { name: "Insert page link" }).click();
    await fresh.getByRole("option", { name: /Ivel/ }).click();
    const changed = await field.inputValue();
    assert.ok(changed.includes(link), from);
    assert.ok(changed.includes("\n## Players know\n"), from);
    await fresh.keyboard.press("Control+z");
    assert.equal(await field.inputValue(), body);
  }

  // A note turned into a random table can be given a table straight away.
  const note = await open(page(1, "note", "Plain", "Just *text*"));
  await note.locator(".tiptap").waitFor();
  await note.evaluate(() => window.changeKind("random-table"));
  const plain = note.getByLabel("Markdown source");
  assert.equal(await plain.inputValue(), "Just *text*");
  assert.ok(
    await note.getByRole("button", { name: "Roll", exact: true }).isDisabled(),
  );
  await plain.fill("| Omen |\n| --- |\n| Crows |\n");
  await note.getByRole("button", { name: "Roll", exact: true }).click();
  await note.locator("[aria-atomic=true]").getByText("Crows").waitFor();

  // Turned back without an edit, the rich editor still holds the text.
  const back = await open(page(1, "random-table", "Plain", "Just *text*"));
  await back.getByLabel("Markdown source").waitFor();
  await back.evaluate(() => window.changeKind("note"));
  assert.equal(await back.locator(".tiptap").innerText(), "Just text");

  // Rows: typing, moving, adding, filling and undoing, all by keyboard.
  const grid = await open(page(1, "random-table", "Dockside rumours", body));
  const saved = async () => {
    await grid.evaluate(() => window.flush());
    return (await grid.evaluate(() => window.writes)).at(-1);
  };
  const focused = () =>
    grid.evaluate(() => document.activeElement.getAttribute("aria-label"));
  const rows = body.split("\n").slice(2, 4);
  const withRows = (...list) => body.replace(rows.join("\n"), list.join("\n"));
  assert.equal(await grid.getByLabel("Markdown source").count(), 0);
  const second = grid.getByLabel("Rumour, row 2");
  await second.click();
  await grid.keyboard.press("Control+a");
  await grid.keyboard.type("A thug | two  crows ");
  await grid.keyboard.press("Enter");
  assert.equal(await second.inputValue(), "A thug | two  crows ");
  const typed = "| 4-6 | A thug \\| two  crows |";
  let write = await saved();
  assert.equal(write.body, withRows(rows[0], typed));
  assert.equal(write.baseVersion, "v0");

  await grid.getByRole("button", { name: "Move row 2 up" }).focus();
  await grid.keyboard.press("Enter");
  assert.equal(await focused(), "Move row 1 down");
  assert.equal((await saved()).body, withRows(typed, rows[0]));
  await grid.keyboard.press("Enter");
  assert.equal(await focused(), "Move row 2 up");

  await grid.getByRole("button", { name: "Add row" }).focus();
  await grid.keyboard.press("Enter");
  assert.equal(await focused(), "d6, row 3");
  await grid.keyboard.press("Tab");
  await grid.keyboard.type("Fog, ");
  await grid.getByRole("button", { name: "Insert page link" }).click();
  await grid.getByRole("option", { name: /Ivel/ }).click();
  await grid.getByRole("button", { name: "Fill ranges evenly" }).click();
  const filled = withRows(
    rows[0].replace("1-3", "1-2"),
    typed.replace("4-6", "3-4"),
    `| 5-6 | Fog, ${link} |`,
  );
  assert.equal((await saved()).body, filled);
  await grid.getByRole("button", { name: "Roll", exact: true }).click();
  await grid.locator("tr[aria-current=true]").waitFor();
  if (process.env.SCREENSHOT_ROWS)
    await grid.screenshot({ path: process.env.SCREENSHOT_ROWS });
  await grid.getByRole("button", { name: "Remove row 3" }).focus();
  await grid.keyboard.press("Enter");
  assert.equal(await focused(), "Remove row 2");
  await grid.getByRole("button", { name: "Undo" }).click();
  assert.equal((await saved()).body, filled);
  // A page changed elsewhere stops the save and keeps the rows as typed.
  await grid.evaluate(() => window.failSaves("conflict: changed on disk"));
  await grid.getByRole("button", { name: "Move row 3 up" }).click();
  await grid.evaluate(() => window.flush());
  await grid.getByText("This page was changed somewhere else").waitFor();
  assert.equal(await grid.getByLabel("d6, row 2").inputValue(), "5-6");
  await grid.getByRole("button", { name: "Undo" }).click();
  // The text area holds the same draft.
  await grid.getByRole("button", { name: "Edit as text" }).click();
  assert.equal(await grid.getByLabel("Markdown source").inputValue(), filled);

  // The rolled row is marked once, in whichever view is showing. A roll never
  // scrolls the page, takes the caret or changes the typed text.
  const many = `| Omen |\n| --- |\n${Array.from({ length: 60 }, (_, i) => `| Omen ${i + 1} |\n`).join("")}`;
  const long = await open(page(1, "random-table", "Omens", many));
  const readOnly = long.getByRole("region", { name: "Table rows" });
  const mark = long.locator("tr[aria-current=true]");
  await long.getByLabel("Omen, row 1", { exact: true }).waitFor();
  assert.equal(await readOnly.count(), 0);
  const scrolled = () =>
    mark.evaluate((row) => row.closest(".overflow-y-auto").scrollTop);
  const typing = long.getByLabel("Omen, row 2", { exact: true });
  await typing.click();
  await long.keyboard.press("End");
  await long.keyboard.type(" and ");
  // Click without a pointer, so only the roll itself could move the focus.
  const rollButton = long.getByRole("button", { name: /^Roll/ });
  const start = await typing.evaluate(
    (f) => f.closest(".overflow-y-auto").scrollTop,
  );
  let far = false;
  for (let i = 0; i < 60 && !far; i++) {
    await rollButton.evaluate((b) => b.click());
    const came = Number(
      /row (\d+)/.exec(
        await long.locator("[aria-live=polite][aria-atomic=true]").innerText(),
      )[1],
    );
    await long.waitForFunction(
      (n) =>
        document
          .querySelector("tr[aria-current=true] th")
          ?.textContent.trim() === String(n),
      came,
    );
    assert.equal(await mark.count(), 1);
    // The result above the grid says what came up, so it must stay in view.
    assert.equal(await scrolled(), start);
    far = came > 40;
    assert.ok(await typing.evaluate((f) => f === document.activeElement));
    assert.equal(await typing.inputValue(), "Omen 2 and ");
  }
  assert.ok(far);
  await long.keyboard.type("x");
  assert.equal(await typing.inputValue(), "Omen 2 and x");

  // Moving another row past it, then the same row seen under the text view.
  await rollButton.evaluate((b) => b.click());
  const number = Number(await mark.locator("th").innerText());
  const other = number === 1 ? 2 : number - 1;
  await long
    .getByRole("button", {
      name: `Move row ${other} ${number === 1 ? "up" : "down"}`,
      exact: true,
    })
    .click();
  assert.equal(Number(await mark.locator("th").innerText()), other);
  await long.getByRole("button", { name: "Edit as text" }).click();
  assert.equal(await readOnly.count(), 1);
  assert.equal(await mark.count(), 1);
  assert.equal(await mark.locator("td").first().innerText(), String(other));
  await long.getByRole("button", { name: "Edit rows" }).click();
  assert.equal(await readOnly.count(), 0);
  assert.equal(Number(await mark.locator("th").innerText()), other);

  // Rolling from a note in the rich editor, and inserting at the caret.
  const rollOn = async (tab) => {
    await tab.getByRole("button", { name: "Roll on…" }).click();
    const box = tab.getByRole("region", { name: "Roll on a table" });
    await box.getByRole("combobox").selectOption("Dockside encounters");
    await box.getByRole("button", { name: "Roll", exact: true }).click();
    await box.getByText("A thug").waitFor();
    return box;
  };
  const result = "- **Dockside encounters** (row 1): A thug";
  const prose = "One\n\nTwo\n\n## Players know\n\nSeen";
  const rich = await open(page(1, "note", "Night one", prose));
  await rich.locator(".tiptap").getByText("One").click();
  const box = await rollOn(rich);
  await rich.waitForTimeout(700);
  assert.deepEqual(await rich.evaluate(() => window.writes), []);
  await box.getByRole("button", { name: "Insert into page" }).click();
  await box.getByText("Inserted into the page.").waitFor();
  if (process.env.SCREENSHOT_ROLL)
    await rich.screenshot({ path: process.env.SCREENSHOT_ROLL });
  await rich.waitForFunction(() => window.writes.length === 1);
  assert.equal(
    (await rich.evaluate(() => window.writes))[0].body.trim(),
    prose.replace("One\n", `One\n\n${result}\n`),
  );

  // The same on a page that opens as source, undone in one step.
  const table = "| a |\n|---|\n| b |\n\n## Players know\n\nSeen\n";
  const plainPage = await open(page(1, "note", "Night two", table));
  await (
    await rollOn(plainPage)
  )
    .getByRole("button", { name: "Insert into page" })
    .click();
  const area = plainPage.getByLabel("Markdown source");
  assert.equal(
    await area.inputValue(),
    table.replace("## Players", `${result}\n\n## Players`),
  );
  await plainPage.keyboard.press("Control+z");
  assert.equal(await area.inputValue(), table);

  assert.deepEqual(failures, []);
  console.log("random table: ok");
} finally {
  await browser.close();
}
