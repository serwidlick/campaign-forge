/* global console, document, navigator, process, window */
// Solo play in the real workspace: node tests/browser/solo.mjs
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const page = (n, type, name, body, extra = {}) => ({
  id: id(n),
  type,
  name,
  body,
  tags: [],
  links: [],
  path: `elements/${type}/${n}.md`,
  version: "v0",
  ...extra,
});
const pages = [
  page(1, "journal", "Old entry", "Long ago.\n", { date: "2020-01-02" }),
  page(
    2,
    "journal",
    "The gate",
    "The scout waits.\n\nRain falls.\n\n## Players know\n\nIt rained.\n",
    { date: "2020-03-04", shared: true },
  ),
  page(
    3,
    "journal",
    "Ledger",
    "Before the table.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter.\n\n## Players know\n\nNothing.\n",
    { date: "2020-02-02" },
  ),
  page(
    4,
    "journal",
    "Muddle",
    "Text\n\n## Players know\n\na\n\n## Players know\n\nb\n",
    { date: "2020-02-01" },
  ),
  page(
    5,
    "random-table",
    "Doors",
    "| d6 | Door |\n| --- | --- |\n| 1-6 | Shut |\n",
  ),
  page(6, "location", "Inn", "Warm.\n"),
];

const browser = await launchBrowser();
const failures = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1500, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript((pages) => {
    window.initialPages = pages;
    window.initialCampaign = { id: "solo", path: "/solo", name: "Alone" };
  }, pages);
  await mount(tab, "tests/browser/solo-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const log = () => tab.evaluate(() => window.log);
  const body = (n) => tab.evaluate((k) => window.files.get(k).body, id(n));
  const open = (n) => tab.evaluate((k) => window.state().select(k), id(n));
  const flush = () => tab.evaluate(() => window.flush());
  const button = (name, exact = true) =>
    tab.getByRole("button", { name, exact });
  const oracle = tab.getByRole("region", { name: "Oracle" });
  const editor = tab.locator(".tiptap");
  const source = tab.getByLabel("Markdown source");
  const question = oracle.getByRole("textbox", { name: "Ask" });
  const add = oracle.getByRole("button", { name: "Add to entry" });

  // Off by default: the usual opening page and no Oracle.
  await tab.getByText("Everything").first().waitFor();
  await button("Journal").click();
  const toggle = tab.getByRole("switch", { name: "Solo play" });
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await oracle.count(), 0);
  await toggle.focus();
  await tab.keyboard.press("Space");
  await oracle.waitFor();
  assert.deepEqual(await log(), ["settings"]);

  // Reopened, it lands on the newest entry and creates nothing.
  await tab.evaluate(() => window.openAgain());
  await editor.getByText("The scout waits.").waitFor();
  await oracle.waitFor();
  await button("Start today’s entry").waitFor();
  assert.deepEqual(await log(), ["settings"]);

  // Type, ask and add, all by keyboard, before the autosave has run.
  await editor.getByText("The scout waits.").click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" Quietly.");
  await question.focus();
  await tab.keyboard.type("# Is [it](x) <b>guarded</b>?");
  await tab.keyboard.press("Enter");
  await add.waitFor();
  assert.equal(await oracle.getByText("This entry is shared.").count(), 1);
  await add.focus();
  await tab.keyboard.press("Enter");
  await oracle.getByText("Added to The gate.").waitFor();
  if (process.env.SCREENSHOT)
    await tab.screenshot({ path: process.env.SCREENSHOT });
  // The keyboard is back in the entry, on a line of its own. The editor takes
  // it one frame later, and until then Space would press the button again.
  await tab.waitForFunction(() => document.activeElement?.closest(".tiptap"));
  await tab.keyboard.type("The guard sleeps.");
  await flush();
  assert.match(
    await body(2),
    /^The scout waits\. Quietly\.\n\n> \*\*# Is \\\[it\\\]\(x\) &lt;b>guarded&lt;\/b>\?\*\* Even\n>\n> \*\*[^\n]+\*\* \(d20: \d+\)\n\nThe guard sleeps\.\n\nRain falls\.\n\n## Players know\n\nIt rained\.\s*$/,
  );
  await tab.keyboard.press("Control+z");
  await tab.keyboard.press("Control+z");
  await flush();
  assert.match(await body(2), /^The scout waits\. Quietly\.\n\nRain falls\./);
  assert.ok(
    !(await log()).some((c) => c.startsWith("save") && !c.includes(id(2))),
  );

  // With the caret in the public part, the answer goes above its heading.
  await editor.getByText("It rained.").click();
  await button("Prompt me").click();
  await oracle.getByText(" · ").first().waitFor();
  await add.click();
  await oracle.getByText("Added to The gate.").waitFor();
  await flush();
  assert.match(
    await body(2),
    /Rain falls\.\n\n> Prompt\n>\n> [^\n]+\n+## Players know\n\nIt rained\.\s*$/,
  );
  await open(1);
  await open(2);
  await editor.getByText("It rained.").waitFor();
  assert.equal(await source.count(), 0);

  // Source mode: inside a table, inside the public part, then one undo.
  await open(3);
  await source.waitFor();
  await oracle.getByRole("button", { name: "Roll", exact: true }).click();
  await oracle.getByText("Shut").first().waitFor();
  const caret = (text) =>
    source.evaluate((field, text) => {
      field.focus();
      const at = field.value.indexOf(text) + 1;
      field.setSelectionRange(at, at);
    }, text);
  const original = await source.inputValue();
  await caret("fore the");
  await tab.keyboard.type("X");
  const typed = await source.inputValue();
  await caret("| 1 | 2 |");
  await add.click();
  await oracle.getByText("Added to Ledger.").waitFor();
  assert.match(
    await source.inputValue(),
    /\| 1 \| 2 \|\n\n> \*\*Doors\*\* \(d6: \d\): Shut\n\n\n\nAfter\./,
  );
  await tab.keyboard.press("Control+z");
  assert.equal(await source.inputValue(), typed);
  assert.notEqual(typed, original);
  await caret("othing.");
  await add.click();
  await tab.waitForFunction(() =>
    /Shut\s+## Players know\n\nNothing\.\n$/.test(
      document.querySelector("textarea[aria-label='Markdown source']").value,
    ),
  );
  await flush();
  assert.equal(await body(3), await source.inputValue());

  // Unclear headings: nothing is added, and Copy still works.
  await open(4);
  await editor.getByText("Text").waitFor();
  await add.click();
  await oracle.getByText("Nothing was added").waitFor();
  await flush();
  assert.equal(await body(4), pages[3].body);
  await oracle.getByRole("button", { name: "Copy", exact: true }).click();
  await oracle.getByText("Copied.").waitFor();
  assert.match(
    await tab.evaluate(() => navigator.clipboard.readText()),
    /^> \*\*Doors\*\* \(d6: \d\): Shut$/,
  );

  // A save conflict holds the button until a version is chosen.
  await open(1);
  await editor.getByText("Long ago.").click();
  await tab.evaluate((k) => {
    const page = window.files.get(k);
    window.files.set(k, { ...page, body: "Theirs.\n", version: "other" });
  }, id(1));
  await tab.keyboard.press("End");
  await tab.keyboard.type(" Mine.");
  await button("Keep mine").waitFor();
  assert.equal(await add.isDisabled(), true);
  await button("Keep mine").click();
  await add.click();
  await oracle.getByText("Added to Old entry.").waitFor();
  await flush();
  assert.match(await body(1), /^Long ago\. Mine\.\n\n> \*\*Doors/);

  // A kept NPC is added as a link to its page.
  // The NPC panel covers neither the Oracle nor the entry, even in a small
  // window.
  await tab.setViewportSize({ width: 1280, height: 720 });
  await oracle.getByRole("button", { name: "Improvise NPC" }).click();
  const npc = tab.getByRole("dialog", { name: "Improvise an NPC" });
  const [above, below] = [await oracle.boundingBox(), await npc.boundingBox()];
  assert.ok(above.height > 200 && above.y + above.height <= below.y + 1);
  assert.ok(below.x >= above.x - 1);
  await question.click();
  if (process.env.SCREENSHOT_NPC)
    await tab.screenshot({ path: process.env.SCREENSHOT_NPC });
  await button("Keep").click();
  await button("Kept").waitFor();
  await tab.keyboard.press("Escape");
  await add.click();
  await oracle.getByText("Added to Old entry.").waitFor();
  await flush();
  assert.match(await body(1), /\n\n\[[^\]]+\]\(cf:\/\/element\/00000001-/);

  // With another page open, today's entry is started and gets the answer.
  await open(6);
  await question.fill("");
  await question.press("Enter");
  await oracle
    .getByRole("button", { name: /Start today’s entry and add/ })
    .click();
  await oracle.getByText(/^Added to Journal · /).waitFor();
  await flush();
  const today = await tab.evaluate(() => [...window.files.values()].at(-1));
  assert.equal(today.type, "journal");
  assert.match(today.body, /\n\n> Even\n>\n> [^\n]+\s*$/);
  assert.equal(await body(6), "Warm.\n");
  assert.equal(await button("Start today’s entry").count(), 0);

  // Hide and show the panel by keyboard. The results are still there.
  await button("Hide the Oracle").focus();
  await tab.keyboard.press("Enter");
  await oracle.waitFor({ state: "detached" });
  await tab.keyboard.press("Enter");
  await oracle.getByText("Earlier").waitFor();

  // Copied starters are chosen and used.
  await button("Choose oracle tables…").click();
  await button("Copy the starter oracles into this campaign").click();
  await oracle.getByText(/^Copied\. Your/).waitFor();
  assert.equal(
    await oracle
      .getByLabel("Table for Likely")
      .evaluate((s) => s.selectedOptions[0].text),
    "Likely oracle",
  );
  // One of them goes missing: its starter answers, with a message.
  await tab.evaluate(() => {
    const even = [...window.files.values()].find(
      (p) => p.name === "Even oracle",
    );
    window.files.delete(even.id);
    return window.state().refreshElements();
  });
  await question.press("Enter");
  await oracle.getByText(/Used the starter list\./).waitFor();

  // Continue & host still opens the table.
  await tab.evaluate(() => window.openAgain("table"));
  await tab.getByText("Table", { exact: true }).first().waitFor();
  assert.equal(await oracle.count(), 0);

  assert.deepEqual(failures, []);
  console.log("solo: ok");
} finally {
  await browser.close();
}
