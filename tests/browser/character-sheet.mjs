/* global console, document, window */
// Exercise the React owner sheet against an in-memory save boundary.
import assert from "node:assert/strict";
import { launchBrowser, mount } from "./harness.mjs";
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/character-sheet-fixture.jsx", {});
  await page.goto("http://127.0.0.1/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const flush = () =>
    page.evaluate(async () => {
      if (!(await window.flushSheet())) throw Error("Failed to save the draft");
      return window.writes.at(-1);
    });
  await button("Roll healing").waitFor();
  for (const width of [360, 390, 500, 720]) {
    await page.setViewportSize({ width, height: 800 });
    assert.deepEqual(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll("details"))
          .filter((d) => d.clientWidth < d.scrollWidth)
          .map((d) => d.querySelector("summary").innerText),
      ),
      [],
      `Sheet sections fit at ${width}px`,
    );
  }
  await button("Roll healing").click();
  await page
    .locator("output")
    .filter({ hasText: /Healing roll [4-7] HP/ })
    .waitFor();
  assert.equal(await flush(), undefined);
  assert.equal(await page.getByLabel("Current hit points").inputValue(), "");
  assert.equal(
    await page.getByLabel("Level 2 slots", { exact: true }).inputValue(),
    "0",
  );
  assert.equal(
    await page.getByLabel("Level 3 slots", { exact: true }).inputValue(),
    "",
  );
  await button("Spend Wild Shape").click();
  const spent = await flush();
  assert.equal(spent.baseVersion, "v1");
  assert.deepEqual(
    spent.patch.changes.map((c) => c.path),
    [["resources"]],
  );
  assert.deepEqual(
    spent.sheet.resources.map((r) => r.used),
    [0, 1, 0],
  );
  await button("Short rest · restore resources").click();
  const rested = await flush();
  assert.equal(rested.baseVersion, "v2");
  assert.deepEqual(
    rested.sheet.resources.map((r) => r.used),
    [0, 0, 0],
  );
  await page.getByLabel("Species", { exact: true }).fill("Elf");
  const changed = await flush();
  assert.deepEqual(changed.sheet.abilities, spent.sheet.abilities);
  assert.equal(changed.sheet.hp.current, null);
  await page.setViewportSize({ width: 1100, height: 800 });
  const legacy = button("Convert to action…").first();
  await legacy.click();
  await button("Cancel").click();
  assert.equal((await flush()).baseVersion, changed.baseVersion);
  await legacy.click();
  await button("Replace attack").click();
  const converted = await flush();
  assert.deepEqual(
    converted.sheet.attacks.map((a) => a.name),
    ["Quarterstaff", "Shillelagh"],
  );
  assert.equal(converted.sheet.actions.at(-1).name, "Light Crossbow");
  assert.equal(converted.sheet.actions.at(-1).formula, "1d8+2");
  const hp = page.getByLabel("Current hit points");
  const alert = page.getByRole("alert");
  await page.evaluate(() => {
    window.failure = "the table answered 405";
  });
  await hp.fill("7");
  assert.equal(await page.evaluate(() => window.flushSheet()), false);
  await alert.getByText(/Update the GM/).waitFor();
  assert.equal(await hp.inputValue(), "7");
  await page.evaluate(() => {
    window.failure = null;
  });
  await button("Retry").click();
  await alert.waitFor({ state: "hidden" });
  assert.equal((await flush()).sheet.hp.current, 7);

  await page.evaluate(() => {
    window.failure = "conflict: element changed on disk";
  });
  await hp.fill("5");
  assert.equal(await page.evaluate(() => window.flushSheet()), false);
  await alert.getByText(/Changed on both copies/).waitFor();
  assert.match(await alert.innerText(), /hp.current · Your draft 5 · Host 11/);
  await button("Retry").click();
  assert.equal(await hp.inputValue(), "5");
  await button("Discard draft and use host copy").click();
  await alert.waitFor({ state: "hidden" });
  assert.equal(await hp.inputValue(), "11");
  await page.evaluate(() => {
    window.failure = null;
  });
  await hp.fill("12");
  const reconciled = await flush();
  assert.equal(reconciled.baseVersion, "host");
  assert.deepEqual(reconciled.patch.changes, [
    { path: ["hp", "current"], value: 12 },
  ]);

  // An item from the party stash lands under an unsaved edit: both stay, and
  // nobody is asked anything.
  const land = () =>
    page.evaluate(() => {
      window.land = (sheet) => ({
        ...sheet,
        currency: { ...sheet.currency, gp: 77 },
        inventory: [
          ...sheet.inventory,
          {
            id: "c0ffee12",
            name: "Claimed ring",
            qty: 1,
            weight: "",
            notes: "",
          },
        ],
      });
    });
  await land();
  await hp.fill("9");
  const merged = await flush();
  assert.equal(merged.baseVersion, "landed");
  assert.equal(merged.sheet.hp.current, 9);
  assert.equal(merged.sheet.currency.gp, 77);
  assert.equal(merged.sheet.inventory.at(-1).name, "Claimed ring");
  assert.deepEqual(merged.patch.changes, [
    { path: ["hp", "current"], value: 9 },
  ]);
  assert.equal(await alert.count(), 0);

  // Coins changed on both sides can't both be right. The way out keeps
  // everything else.
  await land();
  await page.evaluate(() => {
    const { land } = window;
    window.land = (sheet) => {
      const next = land(sheet);
      return { ...next, currency: { ...next.currency, gp: 90 } };
    };
  });
  await hp.fill("8");
  await page.getByLabel("gp", { exact: true }).fill("70");
  assert.equal(await page.evaluate(() => window.flushSheet()), false);
  assert.match(
    await alert.innerText(),
    /currency.gp · Your draft 70 · Host 90/,
  );
  await button("Use the host’s values there and keep my other edits").click();
  await alert.waitFor({ state: "hidden" });
  const settled = await flush();
  assert.equal(settled.sheet.hp.current, 8);
  assert.equal(settled.sheet.currency.gp, 90);
  assert.deepEqual(errors, []);
  console.log("React character sheet interactions passed");
} finally {
  await browser.close();
}
