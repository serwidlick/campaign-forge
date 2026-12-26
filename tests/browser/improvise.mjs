/* global console, document, process, window */
// Improvise NPC in the real workspace: node tests/browser/improvise.mjs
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
  page(1, "session", "The docks", "## Notes\n\nStart\n\n## Loot\n\nCoins\n", {
    number: 4,
  }),
  page(2, "character", "Ivel", "Harbourmaster", { role: "npc" }),
  page(
    3,
    "random-table",
    "Dock wants",
    `| Want |\n| --- |\n| Revenge on [the harbourmaster](cf://element/${id(2)}). |\n`,
  ),
];

const browser = await launchBrowser();
const failures = [];
try {
  const tab = await browser.newPage({
    viewport: { width: 1500, height: 900 },
  });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript((pages) => (window.initialPages = pages), pages);
  await mount(tab, "tests/browser/improvise-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const log = () => tab.evaluate(() => window.log);
  const file = (key) => tab.evaluate((k) => window.files.get(k), key);
  const focused = () =>
    tab.evaluate(
      () =>
        document.activeElement.getAttribute("aria-label") ??
        document.activeElement.textContent.trim(),
    );

  // Open a session and leave typing in it that is not saved yet.
  await tab.evaluate((k) => window.state().select(k), id(1));
  const editor = tab.locator(".tiptap");
  await editor.getByText("Start").click();
  await tab.keyboard.press("End");

  const opener = tab.getByRole("button", { name: "Improvise NPC" });
  const panel = tab.getByRole("dialog", { name: "Improvise an NPC" });
  const button = (name) => panel.getByRole("button", { name, exact: true });
  const texts = () => panel.locator("p[aria-live]").allInnerTexts();
  await opener.focus();
  await tab.keyboard.press("Enter");
  await panel.getByText("Not saved").waitFor();
  assert.equal(await focused(), "New NPC");
  assert.equal((await texts()).length, 3);

  // Reroll one line, edit another by keyboard, close with Escape, reopen.
  await button("Edit the name").focus();
  await tab.keyboard.press("Enter");
  await tab.keyboard.press("Control+a");
  await tab.keyboard.type('Ivel # | [x] "q"');
  await tab.keyboard.press("Escape");
  assert.equal(await focused(), "Edit the name");
  const [, want, quirk] = await texts();
  for (let i = 0; i < 20 && (await texts())[2] === quirk; i++)
    await button("Reroll the quirk").click();
  assert.deepEqual((await texts()).slice(0, 2), ['Ivel # | [x] "q"', want]);
  await tab.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  assert.equal(await focused(), "Improvise NPC");
  await opener.click();
  assert.equal((await texts())[0], 'Ivel # | [x] "q"');

  // A chosen table keeps its links to pages.
  await button("Choose tables…").click();
  await panel.getByLabel("Table for the want").selectOption("Dock wants");
  await button("Reroll the want").click();
  await button("the harbourmaster").waitFor();
  assert.deepEqual(await log(), ["settings"]);
  if (process.env.SCREENSHOT)
    await tab.screenshot({ path: process.env.SCREENSHOT });

  // The page behind stays put while an NPC is kept, twice pressed.
  await editor.getByText("Start").click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" and typed");
  await button("Keep").focus();
  await tab.keyboard.press("Enter");
  await tab.keyboard.press("Enter");
  await button("Kept").waitFor();
  assert.equal(await focused(), "Kept");
  assert.match(await editor.innerText(), /Start and typed/);
  const kept = await tab.evaluate(() => [...window.files.values()].at(-1));
  assert.equal(kept.name, 'Ivel # | [x] "q"');
  assert.equal((await log()).filter((c) => c === "create").length, 1);

  // Straight after more typing, the link and the typing both survive.
  await editor.getByText("Start and typed").click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" more");
  await button("Add to session").click();
  await panel.getByText("Added to The docks.").waitFor();
  const { body } = await file(id(1));
  assert.match(body, /Start and typed more\n\n\[Ivel [^\n]*\n\n## Loot/);
  assert.ok(body.includes(kept.id));
  await tab.locator(".tiptap a").getByText("Ivel").waitFor();

  // The kept page opens in the rich editor and survives an edit there.
  await button("Open beside").click();
  const side = tab.locator(".tiptap").nth(1);
  await side.getByText("At a glance").waitFor();
  assert.equal(await tab.getByLabel("Markdown source").count(), 0);
  await side.getByText("Quirk:").click();
  // A long quirk wraps, and End would stop at the end of its first line.
  await side
    .locator("li p", { hasText: "Quirk:" })
    .evaluate((line) =>
      window.getSelection().setPosition(line, line.childNodes.length),
    );
  await tab.keyboard.type("!");
  await tab.evaluate(() => window.flush());
  assert.equal(
    (await file(kept.id)).body.trimEnd().replace(/\n+/g, "\n"),
    kept.body
      .trimEnd()
      .replace(/(\*\*Quirk:\*\* .*)/, "$1!")
      .replace(/\n+/g, "\n"),
  );

  // A failed second write is finished later on the same page.
  await button("New NPC").click();
  await panel.getByText("Not saved").waitFor();
  await tab.evaluate(() => (window.failSave = true));
  await button("Keep").click();
  await panel.getByRole("alert").waitFor();
  await tab.evaluate(() => (window.failSave = false));
  await button("Retry saving").click();
  await button("Kept").waitFor();
  assert.equal(await tab.evaluate(() => window.files.size), 5);

  assert.deepEqual(failures, []);
  console.log("improvise: ok");
} finally {
  await browser.close();
}
