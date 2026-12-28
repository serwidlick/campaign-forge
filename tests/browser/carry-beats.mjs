/* global console, process, window, document */
// Carrying a beat over with both sessions open beside the page: what is typed
// in the real editors before and during the save must survive it. Set
// CARRY_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
try {
  const tab = await browser.newPage({
    viewport: { width: 1500, height: 900 },
  });
  tab.setDefaultTimeout(10000);
  const failures = [];
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/carry-beats-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const shot = (name) =>
    process.env.CARRY_SHOTS &&
    tab.screenshot({ path: path.join(process.env.CARRY_SHOTS, name + ".png") });
  const prep = tab.locator("#prep");
  const beat = (id, n) =>
    tab.locator(`#${id}`).getByPlaceholder("What happens?").nth(n);
  const saved = (id) => tab.evaluate((id) => window.file(id), id);
  const settled = () =>
    tab.waitForFunction(
      () => !Object.values(window.state().saveStates).some(Boolean),
    );
  await prep
    .getByRole("button", { name: /^Carry over to #13/ })
    .first()
    .waitFor();
  await shot("before");

  // Typed a moment ago in both sessions, one of them in a field that only
  // saves on blur. The keyboard presses the button.
  await beat("s12", 0).fill("Ivel offers a knife");
  await beat("s13", 0).fill("Dawn, in rain");
  await tab.locator("#s13").getByLabel("Session #").fill("14");
  await prep.getByRole("button", { name: /^Carry over.*Ivel/ }).focus();
  await tab.keyboard.press("Enter");
  await prep.getByText(/“Ivel offers a .*is now in #1[34] as well/).waitFor();
  await settled();
  let next = await saved("s13");
  assert.deepEqual(
    next.beats.map((b) => b.title),
    ["Dawn, in rain", "Ivel offers a knife"],
  );
  assert.equal(next.number, 14);
  assert.equal(next.beats[0].mood, "grey");
  assert.equal(await beat("s13", 1).inputValue(), "Ivel offers a knife");
  assert.equal((await saved("s12")).beats[0].done, false);
  // The keyboard stays where the button was.
  assert.match(
    await tab.evaluate(() => document.activeElement.textContent),
    /^Already in #14$/,
  );

  // Typing goes on while the next copy is being written.
  await tab.evaluate(() => {
    window.hold = new Promise((resolve) => (window.release = resolve));
  });
  await prep.getByRole("button", { name: /^Carry over.*ledger/ }).click();
  await prep.getByText("Carrying over…").waitFor();
  await beat("s13", 0).fill("Dawn, in fog");
  await tab.locator("#s13 .tiptap").click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" Bring rope.");
  await tab.evaluate(() => window.release());
  await prep.getByText(/“The ledger burns” is now in #14/).waitFor();
  await settled();
  await tab.waitForFunction(() => /rope/.test(window.file("s13").body));
  next = await saved("s13");
  const titles = ["Dawn, in fog", "Ivel offers a knife", "The ledger burns"];
  assert.deepEqual(
    next.beats.map((b) => b.title),
    titles,
  );
  assert.equal(next.beats[2].role, "cliffhanger");
  assert.match(next.body, /Start at dawn\. Bring rope\./);
  assert.match(await tab.locator("#s13 .tiptap").innerText(), /Bring rope/);

  // An edit made in the panel afterwards keeps every copy.
  await beat("s13", 0).fill("Dusk");
  await tab.waitForFunction(() => window.file("s13").beats[0].title === "Dusk");
  assert.equal((await saved("s13")).beats.length, 3);
  assert.equal(
    await prep.getByRole("button", { name: /^Carry over/ }).count(),
    0,
  );
  const { conflicts, error } = await tab.evaluate(() => window.state());
  assert.deepEqual(conflicts, {});
  assert.equal(error, null);
  await shot("after");
  assert.deepEqual(failures, []);
  console.log("Beats carry over beside open sessions without losing typing.");
} finally {
  await browser.close();
}
