/* global console, document, process, window, getSelection */
// Quick capture with a real keyboard, focus and dialogs. Set CAPTURE_SHOTS to
// a folder to keep pictures. Run: node tests/browser/captures.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
try {
  const tab = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  tab.setDefaultTimeout(10000);
  const failures = [];
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/captures-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const shot = (name) =>
    process.env.CAPTURE_SHOTS &&
    tab.screenshot({
      path: path.join(process.env.CAPTURE_SHOTS, name + ".png"),
    });
  const box = tab.getByLabel("Captured line");
  const texts = () => tab.evaluate(() => window.saved.map((l) => l.text));
  const keys = () => tab.evaluate(() => window.keys.splice(0));
  const active = () =>
    tab.evaluate(() => document.activeElement.getAttribute("aria-label"));

  // Mid-sentence in a field: capture twice, and go on where you were.
  const notes = tab.getByLabel("Notes");
  await notes.focus();
  await notes.evaluate((el) => el.setSelectionRange(4, 11));
  await tab.keyboard.press("Control+j");
  await box.waitFor();
  assert.equal(await active(), "Captured line");
  await keys();
  await tab.keyboard.type("Maren runs the ropewalk");
  await tab.keyboard.press("Enter");
  await tab.getByText("Saved", { exact: true }).waitFor();
  await tab.keyboard.type("Check grapple rules");
  await tab.keyboard.press("Enter");
  await shot("box");
  await tab.waitForFunction(() => window.saved.length === 2);
  await tab.keyboard.type("half a thought");
  await tab.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  assert.deepEqual(await keys(), [], "Keys reached the window");
  assert.equal(await active(), "Notes");
  assert.deepEqual(
    await notes.evaluate((el) => [el.selectionStart, el.selectionEnd]),
    [4, 11],
  );

  // The same for rich text, with the unfinished line still there.
  await tab.getByLabel("Page").evaluate((el) => {
    el.focus();
    getSelection().setBaseAndExtent(el.firstChild, 5, el.firstChild, 10);
  });
  await tab.keyboard.press("Control+j");
  assert.equal(await box.inputValue(), "half a thought");
  await tab.keyboard.press("Escape");
  assert.equal(await tab.evaluate(() => String(getSelection())), "waits");

  // The box stays open while the GM works elsewhere. Closing it goes back to
  // where they were last, however they came to the box, and never types over
  // what was selected before.
  for (const back of ["shortcut", "click"]) {
    await notes.fill("The harbour at dusk");
    await notes.evaluate((el) => el.setSelectionRange(4, 11));
    await tab.keyboard.press("Control+j");
    const other = tab.getByLabel("Other");
    await other.click();
    await other.fill("Ivel says ");
    if (back === "shortcut") await tab.keyboard.press("Control+j");
    else await box.click();
    assert.equal(await active(), "Captured line", back);
    await tab.keyboard.press("Escape");
    await tab.keyboard.type("hello");
    assert.equal(await other.inputValue(), "Ivel says hello", back);
    assert.equal(await notes.inputValue(), "The harbour at dusk", back);
  }
  // Nowhere in particular: the button that opened it, not an old field.
  await tab.keyboard.press("Control+j");
  await tab.evaluate(() => document.activeElement.blur());
  await tab.keyboard.press("Control+j");
  await tab.keyboard.press("Escape");
  assert.match(
    await tab.evaluate(() => document.activeElement.textContent),
    /^\s*Capture/,
  );

  // A paste of several lines is one line, and composing never sends.
  await tab.keyboard.press("Control+j");
  await box.fill("");
  await box.evaluate((el) => {
    const data = new window.DataTransfer();
    data.setData("text/plain", "one\r\ntwo\nthree");
    el.dispatchEvent(
      new window.ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.equal(await box.inputValue(), "one two three");
  await box.evaluate((el) =>
    el.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
      }),
    ),
  );
  assert.equal(await box.inputValue(), "one two three");
  assert.equal((await texts()).length, 2);

  // A failing save is listed, and Retry sends it once.
  await tab.evaluate(() => (window.broken = true));
  await tab.keyboard.press("Enter");
  await tab.getByText("Not saved yet.").waitFor();
  await tab.getByText("access denied").waitFor();
  await shot("unsaved");
  await tab.evaluate(() => (window.broken = false));
  await tab.getByRole("button", { name: "Retry" }).click();
  await tab.waitForFunction(() => window.saved.length === 3);
  await tab.getByLabel("Captured line").press("Escape");

  // Behind a dialog the shortcut does nothing; one with its own button works.
  await tab.getByRole("button", { name: "Plain dialog" }).click();
  await tab.keyboard.press("Control+j");
  assert.equal(await box.count(), 0);
  await tab.keyboard.press("Escape");
  await tab.getByRole("button", { name: "Playing" }).click();
  await tab.keyboard.press("Control+j");
  await box.waitFor();
  await tab.keyboard.type("from the dialog");
  await shot("dialog");
  await tab.keyboard.press("Enter");
  await tab.waitForFunction(() => window.saved.length === 4);
  await tab.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  assert.equal(await tab.locator("dialog[open]").count(), 1);
  await tab.keyboard.press("Escape");
  assert.equal(await tab.locator("dialog[open]").count(), 0);

  // Sort one: the players who would read it are named before it is written.
  const row = tab.locator("li", { hasText: "Maren runs the ropewalk" });
  await row.getByRole("button", { name: "Add to page" }).click();
  await row.getByRole("button", { name: /The missing ledger/ }).click();
  await row.getByText(/Every player at the table can read/).waitFor();
  await shot("captures");
  await row.getByRole("button", { name: /where they can read/ }).click();
  await tab.getByText("Added 1 line to The missing ledger.").waitFor();
  await tab.getByText("Sorted (1)").click();
  await shot("sorted");
  await tab.getByRole("button", { name: "Put back" }).click();
  await tab.getByText(/Waiting again/).waitFor();

  // Lines from two days go in one entry. When only the first day's file can
  // be marked, the form stays, says why, and tries the same entry again.
  await tab.evaluate(() => window.earlier("The tide turned"));
  for (const text of ["The tide turned", "Check grapple rules"])
    await tab.getByLabel("Select " + text).check();
  await tab.evaluate(
    () =>
      (window.stuck = window.saved.find(
        (l) => !l.settled && l.id !== "e0000001",
      ).date),
  );
  const chosen = tab.locator("div.sticky");
  await chosen.getByRole("button", { name: "Add to journal" }).click();
  await chosen.getByRole("button", { name: "Create and add" }).click();
  await chosen.getByText("1 line selected").waitFor();
  await chosen
    .getByRole("alert")
    .filter({
      hasText:
        "some lines could not be marked as sorted. Adding to the same page again will not repeat anything. access denied",
    })
    .waitFor();
  await shot("half-sorted");
  await tab.evaluate(() => (window.stuck = null));
  await chosen
    .getByRole("button", { name: /^Try adding to .* again$/ })
    .click();
  await tab.getByText(/^Added 1 line to/).waitFor();
  const entries = await tab.evaluate(() =>
    window.pages.filter((p) => p.type === "journal").map((p) => p.body),
  );
  assert.deepEqual(entries, ["\n- The tide turned\n- Check grapple rules"]);
  assert.deepEqual(failures, []);
  console.log("Quick capture walkthrough passed");
} finally {
  await browser.close();
}
