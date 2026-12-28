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
    if (!shots) return;
    // Let hover tips and arriving messages settle before the picture.
    await page.mouse.move(1270, 710);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, name) });
  };

  const gm = page.getByRole("region", { name: "GM view" });
  const player = page.getByRole("region", { name: "Player view" });
  // Each plugin is a row of the menu with its own audience switch.
  const row = (plugin) => gm.getByRole("region", { name: plugin, exact: true });
  const audienceOf = (plugin) => (name) =>
    row(plugin).getByRole("radio", { name, exact: true });
  const audience = audienceOf("Dice tray");
  const dice = row("Dice tray");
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
  // Chat was not touched by any of that.
  assert.equal(
    await audienceOf("Chat")("Off").getAttribute("aria-checked"),
    "true",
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

  // The switch is one tab stop. The arrows only move the focus: what a
  // choice does reaches the table at once, so passing one must not make it.
  const focused = () =>
    page.evaluate(() =>
      document.activeElement?.getAttribute("role") === "radio"
        ? document.activeElement.textContent
        : null,
    );
  const chosen = (label) =>
    dice
      .locator('[role="radio"][aria-checked="true"]')
      .getByText(label, { exact: true })
      .waitFor();
  assert.equal(await dice.locator('[role="radio"][tabindex="0"]').count(), 1);
  await audience("Off").click();
  await chosen("Off");
  await playerButton.waitFor({ state: "detached" });
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Everyone");
  await page.waitForTimeout(100);
  await chosen("Off");
  assert.equal(await playerButton.count(), 0);
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "GM only");
  // Focus stays on the group for the length of a slow save, and a second
  // choice during it changes nothing.
  await page.evaluate(() => {
    window.saveDelay = 400;
  });
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "Players only");
  await chosen("GM only");
  assert.equal(await focused(), "Players only");
  await page.keyboard.press("Enter");
  await chosen("Players only");
  await page.keyboard.press("Home");
  assert.equal(await focused(), "Off");
  await page.keyboard.press("Enter");
  await chosen("Off");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), "Players only");
  await page.keyboard.press("Space");
  await chosen("Players only");
  assert.equal(await dice.locator('[role="radio"][tabindex="0"]').count(), 1);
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
  // ---- Chat: the switch for the table's messages --------------------------
  // It lives on the presence bubbles, which float over every screen, so
  // it has no panel to open and no button in the player's banner.
  const chat = audienceOf("Chat");
  const bubbles = page.locator("table-presence");
  const tableBubble = bubbles.getByRole("button", { name: /^Table chat/ });
  const card = bubbles.getByRole("dialog");
  const log = card.getByRole("log");
  const sit = (label) =>
    page
      .getByRole("group", { name: "Whose window" })
      .getByRole("button", { name: label })
      .click();
  const closeCard = async () => {
    await card.getByRole("button", { name: "Close" }).click();
    await card.waitFor({ state: "detached" });
  };
  const say = async (text) => {
    await card.getByRole("textbox").fill(text);
    await card.getByRole("button", { name: "Send" }).click();
    await log.getByText(text).waitFor();
  };
  // Off until the GM switches it on. Nothing looks broken meanwhile: the
  // menu says what off means, there is no Table bubble, and a person's
  // card says chat is off and where the GM changes that.
  assert.equal(await chat("Off").getAttribute("aria-checked"), "true");
  await row("Chat")
    .getByText(/nobody at the table can send or read messages/)
    .waitFor();
  await bubbles.getByRole("button", { name: /^Mira/ }).click();
  await card.getByText(/Chat is off for you.*under Plugins/).waitFor();
  assert.equal(await card.getByRole("textbox").isDisabled(), true);
  assert.equal(await tableBubble.count(), 0);
  await shot("chat-off.png");
  await closeCard();
  await sit("Mira's window");
  await bubbles.getByRole("button", { name: /^Game Master/ }).click();
  await card.getByText("Chat is switched off at this table.").waitFor();
  await closeCard();
  assert.equal(await tableBubble.count(), 0);
  await sit("The GM's window");

  // The GM switches it on for everyone.
  await chat("Everyone").click();
  await row("Chat")
    .getByText(/on the bubbles/)
    .waitFor();
  assert.equal(await gm.getByRole("button", { name: "Open Chat" }).count(), 0);
  assert.equal(await player.getByRole("button", { name: "Chat" }).count(), 0);

  // The GM writes to the table from the Table bubble.
  await tableBubble.click();
  await say("Roll for initiative");
  await shot("chat-gm.png");
  await closeCard();

  // In Mira's window the bubble counts it as unread; she reads and answers.
  await sit("Mira's window");
  await bubbles
    .getByRole("button", { name: /^Table chat.*1 unread message$/ })
    .waitFor();
  await tableBubble.click();
  await log.getByText("Roll for initiative").waitFor();
  await log.getByText("Game Master").waitFor();
  await say("Seventeen");
  await bubbles
    .getByRole("button", { name: /^Table chat, everyone at the table$/ })
    .waitFor();
  await shot("chat-player.png");
  await closeCard();

  // Players only: the GM's window loses the conversation, and its message
  // boxes say why. Mira keeps hers and what was said in it.
  await chat("Players only").click();
  await tableBubble.waitFor();
  await tableBubble.click();
  await log.getByText("Roll for initiative").waitFor();
  await say("Do not tell the GM");
  await closeCard();
  // The GM is not someone she can write to any more.
  await bubbles.getByRole("button", { name: /^Game Master/ }).click();
  await card.getByText("Chat is on for players only.").waitFor();
  assert.equal(await card.getByRole("textbox").isDisabled(), true);
  await closeCard();
  await sit("The GM's window");
  await bubbles.getByRole("button", { name: /^Mira/ }).waitFor();
  await tableBubble.waitFor({ state: "detached" });
  await bubbles.getByRole("button", { name: /^Mira/ }).click();
  await card.getByText(/Chat is off for you/).waitFor();
  assert.equal(await card.getByRole("textbox").isDisabled(), true);
  await closeCard();

  // GM only: the GM has a conversation again, a fresh one with nothing the
  // players said among themselves; Mira has none.
  await chat("GM only").click();
  await tableBubble.click();
  await card.getByText("Say something to everyone at the table.").waitFor();
  assert.equal(await log.getByText("Do not tell the GM").count(), 0);
  assert.equal(await log.getByText("Roll for initiative").count(), 0);
  await closeCard();
  await sit("Mira's window");
  await bubbles.getByRole("button", { name: /^Game Master/ }).waitFor();
  await tableBubble.waitFor({ state: "detached" });

  // Off closes a card that is open; on again brings an empty conversation.
  await chat("Everyone").click();
  await tableBubble.click();
  await card.getByText("Say something to everyone at the table.").waitFor();
  await chat("Off").click();
  await tableBubble.waitFor({ state: "detached" });
  await sit("The GM's window");
  await bubbles.getByRole("button", { name: /^Mira/ }).waitFor();
  await tableBubble.waitFor({ state: "detached" });
  assert.deepEqual(
    await page.evaluate(() =>
      window.writes.filter((w) => w.id === "chat").map((w) => w.audience),
    ),
    ["everyone", "players", "gm", "everyone", "off"],
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
