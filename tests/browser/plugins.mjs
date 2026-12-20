/* global document, process, window */
// Exercise the GM plugin menu and the player surfaces against in-memory
// audiences. Set PLUGIN_SHOTS to a folder to also save screenshots there.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const shots = process.env.PLUGIN_SHOTS;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/plugins-fixture.jsx", {});
  await page.goto("http://127.0.0.1/");
  const shot = async (name) => {
    if (shots) await page.screenshot({ path: path.join(shots, name) });
  };

  const gm = page.getByRole("region", { name: "GM view" });
  const player = page.getByRole("region", { name: "Player view" });
  const audience = (name) => gm.getByRole("radio", { name, exact: true });
  const openForGm = gm.getByRole("button", { name: "Open Dice tray" });
  const playerButton = player.getByRole("button", { name: "Dice tray" });

  // Off by default: nobody has it.
  await audience("Off").waitFor();
  assert.equal(await audience("Off").getAttribute("aria-checked"), "true");
  assert.equal(await openForGm.count(), 0);
  assert.equal(await playerButton.count(), 0);

  // GM only: the GM can open it, players hear nothing.
  await audience("GM only").click();
  await openForGm.waitFor();
  assert.equal(await playerButton.count(), 0);

  // Players only: the other way round.
  await audience("Players only").click();
  await playerButton.waitFor();
  assert.equal(await openForGm.count(), 0);

  // Everyone: both, and a roll on one side stays on that side.
  await audience("Everyone").click();
  await openForGm.click();
  await gm.getByRole("button", { name: "d20", exact: true }).click();
  await gm.getByText("on a d20").waitFor();
  await shot("plugins-gm.png");
  await playerButton.click();
  await player.getByText("Pick a die. Only you see the result.").waitFor();
  await player.getByRole("button", { name: "d6", exact: true }).click();
  await player.getByText("on a d6").waitFor();
  assert.equal(await gm.getByText("on a d6").count(), 0);
  await shot("plugins-player.png");

  // Switching it off closes it for the player who had it open.
  await audience("Off").click();
  await playerButton.waitFor({ state: "detached" });
  assert.equal(await player.getByText("Back to the table").count(), 0);
  assert.deepEqual(
    await page.evaluate(() => window.writes.map((w) => w.audience)),
    ["gm", "players", "everyone", "off"],
  );

  // A refused save is shown and leaves the choice where it was.
  await page.evaluate(() => {
    window.failure = "campaign.json could not be written";
  });
  await audience("Everyone").click();
  await gm
    .getByRole("alert")
    .getByText(/could not be written/)
    .waitFor();
  assert.equal(await audience("Off").getAttribute("aria-checked"), "true");
  await page.evaluate(() => {
    window.failure = null;
  });

  // An overlay closed by the GM stays closed when the plugin comes back.
  await audience("Everyone").click();
  await playerButton.click();
  await player.getByText("Back to the table").waitFor();
  await audience("GM only").click();
  await playerButton.waitFor({ state: "detached" });
  await audience("Everyone").click();
  await playerButton.waitFor();
  assert.equal(await player.getByText("Back to the table").count(), 0);

  // The switch is one tab stop, and the arrows move the choice. Focus
  // stays on the group for the length of a slow save.
  const focused = () =>
    page.evaluate(() =>
      document.activeElement?.getAttribute("role") === "radio"
        ? document.activeElement.textContent
        : null,
    );
  assert.equal(await gm.locator('[role="radio"][tabindex="0"]').count(), 1);
  await page.evaluate(() => {
    window.saveDelay = 400;
  });
  await audience("Everyone").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "GM only");
  // A second key during the save changes nothing.
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "GM only");
  await gm
    .locator('[role="radio"][aria-checked="true"]')
    .getByText("GM only")
    .waitFor();
  assert.equal(await focused(), "GM only");
  await page.keyboard.press("ArrowLeft");
  await gm
    .locator('[role="radio"][aria-checked="true"]')
    .getByText("Everyone")
    .waitFor();
  await page.keyboard.press("Home");
  await gm
    .locator('[role="radio"][aria-checked="true"]')
    .getByText("Off")
    .waitFor();
  assert.equal(await focused(), "Off");
  await page.keyboard.press("ArrowLeft");
  await gm
    .locator('[role="radio"][aria-checked="true"]')
    .getByText("Players only")
    .waitFor();
  assert.equal(await gm.locator('[role="radio"][tabindex="0"]').count(), 1);
  await page.evaluate(() => {
    window.saveDelay = 0;
  });

  // A list that could not be read says so, and stops saying so once a
  // later read works.
  await page.evaluate(() => {
    window.listFailure = "campaign.json could not be read";
    window.touchCampaign();
  });
  await gm
    .getByRole("alert")
    .getByText(/could not be read/)
    .waitFor();
  await page.evaluate(() => {
    window.listFailure = null;
    window.touchCampaign();
  });
  await gm.getByRole("alert").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
