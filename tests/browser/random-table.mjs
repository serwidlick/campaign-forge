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

  assert.deepEqual(failures, []);
  console.log("random table: ok");
} finally {
  await browser.close();
}
