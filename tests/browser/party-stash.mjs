/* global console, document, process, window */
// Exercise the GM's party stash and a player's list in the app against an
// in-memory host. Set STASH_SHOTS to a folder to also save screenshots there.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const shots = process.env.STASH_SHOTS;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/party-stash-fixture.jsx", {});
  await page.goto("http://127.0.0.1/");
  const shot = (name) =>
    shots && page.screenshot({ path: path.join(shots, name) });
  const gm = page.getByRole("region", { name: "GM view" });
  const player = page.getByRole("region", { name: "Player view" });
  const press = (where, name) =>
    where.getByRole("button", { name, exact: true }).click();
  const last = () => page.evaluate(() => window.log.at(-1));

  // The GM keeps the editor under Players only, unlike other plugins.
  await gm.getByRole("radio", { name: "Players only" }).click();
  await press(gm, "Open Party stash");
  await gm.getByRole("radio", { name: "Everyone" }).click();

  // A private Item page is announced without its title.
  await press(gm, "Add something");
  await gm.getByLabel("Item page").selectOption("ring");
  await gm.getByText("Players will see Unidentified item.").waitFor();
  assert.equal(await gm.getByLabel("Name for the players").inputValue(), "");
  await gm.getByLabel("Quantity").fill("3");
  await shot("gm-add.png");
  await press(gm, "Add");
  await gm.getByText("Prepared", { exact: true }).waitFor();
  assert.equal((await last()).fields.name, null);
  await player.getByText("Nothing here yet.").waitFor();
  await press(gm, "Offer");
  await player.getByText("Unidentified item").waitFor();
  assert.doesNotMatch(await player.innerText(), /Ring of Doom/);

  // A player takes two of three.
  await press(player, "Less Take of Unidentified item");
  await press(player, "Take it");
  await player.getByRole("button", { name: "Claiming…" }).waitFor();
  await player.getByText("Yours: 2").waitFor();
  await gm.getByText("2, taken by Mira for Ash").waitFor();
  await gm.getByText("1 left of 3").waitFor();

  // Undo is refused after a change to the sheet: the way out is shown.
  await page.evaluate(() => (window.failure = "The sheet has changed since."));
  await press(gm, "Undo");
  await gm.getByRole("alert").getByText("The sheet has changed").waitFor();
  await page.evaluate(() => (window.failure = null));
  await press(gm, "Return to stash only");
  await gm.getByText("taken by Mira").waitFor({ state: "detached" });
  assert.equal((await last()).action, "returnOnly");

  // Coins, split evenly: what doesn't divide stays.
  await press(gm, "Add something");
  await gm.getByRole("radio", { name: "Coins" }).check();
  await gm.getByLabel("gp", { exact: true }).fill("25");
  await press(gm, "Add");
  const coins = gm.getByRole("listitem").filter({ hasText: "25 gp" });
  await press(coins, "Give to…");
  await coins.getByRole("checkbox", { name: "Split evenly" }).check();
  await coins.getByText("12 gp each").waitFor();
  await shot("gm-split.png");
  await press(coins, "Split");
  await gm.getByText("1 gp left of 25 gp").waitFor();
  await gm.getByText("12 gp, given to Birch").waitFor();
  const gifts = await page.evaluate(() => window.log.slice(-2));
  assert.deepEqual(
    gifts.map((g) => [g.character, g.coins]),
    [
      ["ash", { gp: 12 }],
      ["birch", { gp: 12 }],
    ],
  );
  assert.notEqual(gifts[0].id, gifts[1].id);

  // Ask me first.
  await gm.getByLabel(/Ask me first/).check();
  await player.getByText("The GM decides who gets what.").waitFor();
  await press(player, "Ask for it");
  await player.getByText("Waiting for the GM: 3").waitFor();
  await press(gm, "Approve");
  await player.getByText("Yours: 3").waitFor();
  await player.getByText("Already claimed").waitFor();

  // An interrupted claim and a conflicted copy.
  await page.evaluate(() => {
    window.file.copies = ["party (conflicted copy).md"];
    Object.assign(window.file.claims.at(-1), {
      state: "writing",
      onSheet: false,
    });
    window.changed({ elementIds: [], stashChanged: true });
  });
  await gm.getByText("The item is not on the sheet now.").waitFor();
  await gm.getByText(/conflicted copy/).waitFor();
  await shot("gm-claims.png");
  await press(gm, "Put back");
  await gm.getByText("Interrupted").waitFor({ state: "detached" });

  // Both halves still fit a phone.
  await page.setViewportSize({ width: 360, height: 900 });
  assert.equal(
    await page.evaluate(() =>
      Array.from(document.querySelectorAll("section li, section form")).some(
        (n) => n.scrollWidth > n.clientWidth + 1,
      ),
    ),
    false,
  );
  await shot("app-360.png");

  // With nothing but a TV remote: arrows, select and back.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    window.file.approval = false;
    document.querySelector('[aria-label="GM view"]').hidden = true;
    window.asTv();
    document.activeElement?.blur();
  });
  const focused = () =>
    page.evaluate(
      () =>
        document.activeElement.ariaLabel || document.activeElement.innerText,
    );
  const walk = async (key, name) => {
    for (let i = 0; i < 12 && (await focused()) !== name; i++)
      await page.keyboard.press(key);
    assert.equal(await focused(), name);
  };
  await walk("ArrowUp", "Back to the table");
  await walk("ArrowDown", "Less Take of Unidentified item");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await walk("ArrowRight", "Ask for it");
  await page.keyboard.press("Enter");
  await player.getByText("Yours: 1").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.backedOut), true);
  await page.evaluate(() => {
    document.querySelector('[aria-label="GM view"]').hidden = false;
  });

  // Off: the editor goes too.
  await gm.getByRole("radio", { name: "Off" }).click();
  await gm.getByText("Ask me first").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Party stash walkthrough passed.");
} finally {
  await browser.close();
}
