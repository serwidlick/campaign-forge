/* global console, window */
// Android's Back in the joined player's window, as the app gets it: a message
// while somebody listens, and otherwise it leaves the app. Set BACK_SHOTS to a
// folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const PAGES = ["Ash Rowan", "Lamp Street"].map((name, i) => ({
  id: "p" + i,
  name,
  type: i ? "location" : "character",
  tags: [],
  links: [],
  version: "1",
}));

const browser = await launchBrowser();
const failures = [];

async function app(viewport, platform) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript(() => {
    window.modes = [];
    window.campaignForgeDisplay = {
      onmessage: null,
      postMessage: (mode) => window.modes.push(mode),
    };
    window.campaignForgeAwake = { postMessage() {} };
    // MainActivity.kt: Back is ours between "lobby" and "exit".
    window.goBack = () => {
      if (window.modes.at(-1) !== "lobby") return "left the app";
      window.campaignForgeDisplay.onmessage();
      return "handled";
    };
  });
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/platform": `export * from "@/lib/../lib/platform";
      export const isMobile = ${platform !== "desktop"};
      export const isTv = ${platform === "tv"};`,
  });
  await tab.goto("http://127.0.0.1/?search");
  await tab.waitForFunction(() => window.share);
  await tab.evaluate((pages) => window.share(pages), PAGES);
  await tab.getByLabel("Search everything shared").waitFor();
  return tab;
}
const back = (tab) => tab.evaluate(() => window.goBack());
const body = (tab) => tab.getByText("What the party knows.");
const atHome = (tab) => tab.getByLabel("Search everything shared").waitFor();

try {
  const phone = await app({ width: 375, height: 740 }, "phone");
  const listed = phone.getByRole("button", { name: /Lamp Street/ });
  await phone
    .getByRole("navigation")
    .getByRole("button", { name: /Known/ })
    .click();
  await listed.click();
  await body(phone).waitFor();
  // The page, its list, Home, and only then out of the app.
  assert.equal(await back(phone), "handled");
  await body(phone).waitFor({ state: "detached" });
  await listed.waitFor();
  assert.equal(await back(phone), "handled");
  await atHome(phone);
  await phone.waitForFunction(() => window.modes.at(-1) === "exit");
  assert.equal(await back(phone), "left the app");

  // So does the gear menu, on Home and over a page.
  const gear = phone.getByRole("button", { name: "Settings for this device" });
  const setting = phone.getByRole("switch", { name: /Keep the screen on/ });
  await gear.click();
  await setting.waitFor();
  assert.equal(await back(phone), "handled");
  await setting.waitFor({ state: "detached" });
  await phone
    .getByRole("navigation")
    .getByRole("button", { name: /Known/ })
    .click();
  await listed.click();
  await body(phone).waitFor();
  await gear.click();
  await setting.waitFor();
  assert.equal(await back(phone), "handled");
  await setting.waitFor({ state: "detached" });
  assert.ok(await body(phone).isVisible(), "the page is still open");
  await back(phone);
  await listed.waitFor();
  await back(phone);
  await atHome(phone);

  // The games lie over a page: they go first, and the page is still there.
  await phone
    .getByRole("navigation")
    .getByRole("button", { name: /Known/ })
    .click();
  await listed.click();
  await body(phone).waitFor();
  await phone.evaluate(() => window.offerGames());
  await phone.getByRole("button", { name: "Games" }).click();
  await phone.getByText("Back to the table").waitFor();
  if (process.env.BACK_SHOTS)
    await phone.screenshot({
      path: path.join(process.env.BACK_SHOTS, "games.png"),
    });
  assert.equal(await back(phone), "handled");
  await phone.getByText("Back to the table").waitFor({ state: "detached" });
  assert.ok(await body(phone).isVisible());
  // On Home, closing the games leaves nothing to go back to.
  await back(phone);
  await listed.waitFor();
  await back(phone);
  await atHome(phone);
  await phone.getByRole("button", { name: "Games" }).click();
  await phone.getByText("Back to the table").waitFor();
  assert.equal(await back(phone), "handled");
  await phone.getByText("Back to the table").waitFor({ state: "detached" });
  assert.equal(await back(phone), "left the app");
  await phone.close();

  // On a TV the list stays beside the page, so Back goes Home at once.
  const tv = await app({ width: 1280, height: 720 }, "tv");
  await tv.getByRole("button", { name: /What do we know\?/ }).click();
  await tv.getByRole("button", { name: /Lamp Street/ }).click();
  await body(tv).waitFor();
  await tv.keyboard.press("Escape");
  await atHome(tv);
  await tv.waitForFunction(() => window.modes.at(-1) === "exit");
  await tv.close();

  // On a computer Escape belongs to whatever has the focus, not to the page.
  const desktop = await app({ width: 1280, height: 720 }, "desktop");
  await desktop.getByRole("button", { name: /What do we know\?/ }).click();
  await desktop.getByRole("button", { name: /Lamp Street/ }).click();
  await body(desktop).waitFor();
  await desktop.keyboard.press("Escape");
  await desktop.waitForTimeout(100);
  assert.ok(await body(desktop).isVisible());
  await desktop.close();
  assert.deepEqual(failures, []);
  console.log("Back passed on a phone and a TV.");
} finally {
  await browser.close();
}
