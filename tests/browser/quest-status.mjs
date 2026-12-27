/* global console, process, window, document */
// Setting a quest's status with the quest open beside the prep page: what is
// typed in the real editor before and during the save must survive it. Set
// QUEST_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
try {
  const tab = await browser.newPage({
    viewport: { width: 1300, height: 900 },
  });
  tab.setDefaultTimeout(10000);
  const failures = [];
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/quest-status-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const shot = (name) =>
    process.env.QUEST_SHOTS &&
    tab.screenshot({ path: path.join(process.env.QUEST_SHOTS, name + ".png") });
  const prep = tab.locator("#prep");
  const quest = tab.locator("#quest");
  const status = (where, label) =>
    where
      .getByRole("group", { name: "Status of The missing ledger" })
      .getByRole("button", { name: label, exact: true });
  const file = () => tab.evaluate(() => window.file("ledger"));
  const text = quest.locator(".tiptap");
  await status(prep, "Active").waitFor();
  await shot("unknown");

  // Typed a moment ago, then set from the prep page. Typing goes on, also in
  // a field that only saves on blur, while the status is being written.
  await text.click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" Soon.");
  await status(prep, "Active").click();
  await prep.getByText("is now active").waitFor();
  assert.equal((await file()).status, "active");
  assert.match((await file()).body, /back\. Soon\./);
  assert.equal(
    await status(quest, "Active").getAttribute("aria-pressed"),
    "true",
  );
  await shot("active");

  await tab.evaluate(() => {
    window.hold = new Promise((resolve) => (window.release = resolve));
  });
  await status(prep, "Dropped").click();
  await prep.locator('[aria-busy="true"]').waitFor();
  await text.click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" Bring rope.");
  await quest.getByLabel("Tags").click();
  await tab.keyboard.type("harb");
  await tab.evaluate(() => window.release());
  await prep.getByText(/is now dropped, so it is off this list/).waitFor();
  await tab.keyboard.type("our");
  await text.click();
  await tab.waitForFunction(() => {
    const { body, tags } = window.file("ledger");
    return /rope/.test(body) && tags[0] === "harbour";
  });
  assert.equal((await file()).status, "dropped");
  assert.equal(
    await status(quest, "Dropped").getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await status(prep, "Dropped").count(), 0);

  // The warning closes on both pages at once.
  assert.equal(await tab.getByText(/Update every computer/).count(), 2);
  await quest.getByRole("button", { name: "Got it" }).click();
  assert.equal(await tab.getByText(/Update every computer/).count(), 0);

  // The keyboard keeps a place when its row leaves the list.
  await status(quest, "Active").click();
  await status(prep, "Complete").focus();
  await tab.keyboard.press("Enter");
  await prep.getByText(/is now complete/).waitFor();
  assert.match(
    await tab.evaluate(() => document.activeElement.textContent),
    /is now complete/,
  );
  await shot("complete");
  const { conflicts, error, revisions } = await tab.evaluate(() =>
    window.state(),
  );
  // Never remounted, so the cursor stayed where it was.
  assert.deepEqual([conflicts, error, revisions], [{}, null, {}]);
  assert.deepEqual(failures, []);
  console.log("A quest's status is set beside its open page, typing intact.");
} finally {
  await browser.close();
}
