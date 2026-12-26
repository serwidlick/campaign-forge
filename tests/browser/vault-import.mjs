/* global document, process, window */
// Complete a 5,000-note review with only the keyboard, against in-memory
// answers. Set VAULT_SHOTS to a folder to also save screenshots there.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const shots = process.env.VAULT_SHOTS;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 760 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/vault-import-fixture.jsx", {});
  // The app decides whether it is on the desktop as its modules load.
  await page.addInitScript(() => (window.__TAURI_INTERNALS__ = {}));
  await page.goto("http://127.0.0.1/");
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: path.join(shots, name) });
  };
  /** Tab until the wanted control has focus, as a keyboard user would. */
  const tabTo = async (locator) => {
    for (let n = 0; n < 60; n++) {
      await page.keyboard.press("Tab");
      if (await locator.evaluate((node) => node === document.activeElement))
        return;
    }
    assert.fail("Tab never reached " + locator);
  };
  const button = (name) => page.getByRole("button", { name });

  await tabTo(page.getByRole("button", { name: "Import", exact: true }));
  await page.keyboard.press("Enter");
  // Opening moves focus to the first item.
  await page.locator('[role="menuitem"]:focus').waitFor();
  await page.keyboard.press("ArrowDown");
  await page
    .locator('[role="menuitem"]:focus', { hasText: "Obsidian vault" })
    .waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.opened), "vault");

  await tabTo(button("Choose a folder"));
  await page.keyboard.press("Enter");
  await page.getByText("5,000 notes found").waitFor();
  // Every note, and the PDF one of them shows.
  const go = button("Import 5,001 pages and 1 file");
  assert.equal(await go.isDisabled(), true);
  await shot("review.png");

  await tabTo(button(/^Needs a choice 2/));
  await page.keyboard.press("Enter");
  assert.equal(await page.getByLabel(/^What to do with/).count(), 2);
  const dara = button(/^Dara/);
  await tabTo(dara);
  await page.keyboard.press("Enter");
  await page.getByText("Ask at the [Inn](cf://element/1).").waitFor();
  await shot("note.png");
  // One choice settles both notes. The row stays for a second thought.
  const link = page.getByLabel(/opens/);
  await tabTo(link);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await link.inputValue(), "Places/South/Inn.md");
  await button(/^Needs a choice 0/).waitFor();
  await tabTo(button(/^Needs a choice 0/));
  await page.keyboard.press("Enter");
  await page.getByText("No notes to show here.").waitFor();
  assert.equal(await go.isDisabled(), false);

  // Nothing scrolls sideways on a narrow window.
  await tabTo(button(/^All 5,000/));
  await page.keyboard.press("Enter");
  await page.setViewportSize({ width: 380, height: 700 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  await shot("narrow.png");
  await page.setViewportSize({ width: 1100, height: 760 });

  await go.focus();
  await page.keyboard.press("Enter");
  await page.getByText("0 pages created").waitFor();
  const sent = await page.evaluate(
    () =>
      window.sent.find(([command]) => command === "import_vault")[1].choices,
  );
  assert.equal(sent.notes.length, 5000);
  assert.equal(sent.links.length, 2);
  assert.ok(sent.links.every((l) => l.key === "Places/South/Inn.md"));
  await shot("report.png");
  assert.deepEqual(errors, []);
  console.log("Vault import review passed");
} finally {
  await browser.close();
}
