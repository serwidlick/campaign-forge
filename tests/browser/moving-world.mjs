/* global console, document, process, window */
// A whole world review with only the keyboard, then the clock panel and the
// arrival form, in the real screens over a campaign in memory. Run it by
// hand; set WORLD_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
const failures = [];
try {
  const tab = await browser.newPage({
    viewport: { width: 1100, height: 800 },
  });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/moving-world-fixture.jsx", {});
  await tab.goto("http://127.0.0.1/");
  const shot = (name) =>
    process.env.WORLD_SHOTS &&
    tab.screenshot({ path: path.join(process.env.WORLD_SHOTS, name + ".png") });
  const world = () => tab.evaluate(() => window.world);
  const focused = () =>
    tab.evaluate(() => {
      const el = document.activeElement;
      return (
        el.getAttribute("aria-label") ?? (el.labels?.[0] ?? el).textContent
      ).trim();
    });
  /** Tabs on until the control with this name has the focus, then presses. */
  async function reach(name, key = "Enter") {
    for (let i = 0; i < 60; i++) {
      if ((await focused()) === name) {
        if (key) await tab.keyboard.press(key);
        return;
      }
      await tab.keyboard.press("Tab");
    }
    assert.fail(`Tab never reached ${name}`);
  }
  const status = (text) =>
    tab.getByRole("status").filter({ hasText: text }).waitFor();

  await tab.getByRole("button", { name: "Move date" }).waitFor();
  await reach("Move date");
  assert.equal(await focused(), "1 day");
  await reach("Days", null);
  await tab.keyboard.type("9");
  await tab.getByText("2 clocks and 2 events to review").waitFor();
  await shot("move-date");
  await reach("Move date");
  await tab.getByRole("heading", { name: "World review" }).waitFor();
  assert.equal(await focused(), "World review");
  let now = await world();
  assert.deepEqual(now.campaign.calendar.today, {
    year: 1492,
    month: 1,
    day: 19,
  });
  assert.deepEqual(
    now.campaign.clocks.map((c) => c.value),
    [3, 3, 1],
    "the date alone ticked something",
  );
  assert.equal(now.elements.length, 3);
  await tab.getByText("4 changes to review").waitFor();
  await shot("review");

  // The tunnel fills first, on the 13th. Change it before approving.
  await reach("Edit first");
  await tab.getByLabel("Event name").first().waitFor();
  await shot("edit");
  await reach("Hide details");
  await tab.keyboard.press("Shift+Tab");
  assert.equal(await focused(), "Approve");
  await tab.keyboard.press("Enter");
  await status("Recorded on the timeline.");
  // The next row takes the focus, so the review carries on from there.
  await tab.waitForFunction(() => document.activeElement?.tagName === "LI");
  await reach("Skip");
  await status("Skipped.");
  await tab.waitForFunction(() => document.activeElement?.tagName === "LI");
  await reach("Keep");
  await status("Kept “The Frost Fair”");
  await reach("Reschedule");
  await tab.getByLabel("Month").last().selectOption("2");
  await tab.getByRole("button", { name: "Save new date" }).focus();
  await tab.keyboard.press("Enter");
  await status("Moved “Tax day”");
  await tab.getByText("Nothing is waiting.").waitFor();
  now = await world();
  const [watch, tunnel] = now.campaign.clocks;
  assert.deepEqual([watch.value, watch.through.day], [3, 17]);
  assert.equal(tunnel.value, 6);
  assert.deepEqual(now.campaign.worldReview.through.day, 19);
  assert.equal(now.elements.length, 4);
  const tax = now.elements.find((e) => e.id === "tax");
  assert.deepEqual(
    [tax.when, tax.until],
    [
      { year: 1492, month: 2, day: 18 },
      { year: 1492, month: 2, day: 20 },
    ],
  );

  // By hand, and closing gives the space back.
  await tab.getByText("Tick by hand (1)").click();
  await tab.getByRole("button", { name: "Tick", exact: true }).click();
  await tab.getByRole("button", { name: "Approve" }).click();
  await status("Recorded on the timeline.");
  assert.equal((await world()).campaign.clocks[2].value, 2);
  await tab.getByRole("button", { name: "Close" }).click();

  await tab.evaluate(() => window.show("clocks"));
  await tab
    .getByRole("button", { name: "Fill a segment of Buy the harbour watch" })
    .click();
  await tab.getByText("4 / 6").waitFor();
  await tab.getByRole("button", { name: "Add clock" }).click();
  await tab.getByLabel("Clock name").fill("Raise a fleet");
  await tab.getByLabel("Every … days (optional)").fill("30");
  await shot("clocks");
  await tab.getByRole("button", { name: "Add clock" }).click();
  await tab.getByText("Raise a fleet").waitFor();
  now = await world();
  assert.deepEqual(now.campaign.clocks[3].owner, {
    type: "faction",
    id: "smugglers",
  });
  assert.equal(now.campaign.clocks[3].through.day, 19);

  // Another GM changes a clock while its form is open here.
  const elsewhere = (change) =>
    tab.evaluate((change) => window.elsewhere("rumour", change), change);
  const stored = async () =>
    (await world()).campaign.clocks.find((c) => c.id === "rumour");
  const row = tab.getByRole("listitem", { name: /rumour/ });
  await row.getByRole("button", { name: "Edit" }).click();
  await tab.getByLabel("When it fills (optional)").fill("Everyone knows");
  await elsewhere({ name: "Spread the bad rumour", value: 3 });
  await tab.getByRole("button", { name: "Save clock" }).click();
  await tab.getByLabel("Clock name").waitFor({ state: "detached" });
  let saved = await stored();
  assert.deepEqual(
    [saved.name, saved.value, saved.outcome],
    ["Spread the bad rumour", 3, "Everyone knows"],
  );
  await row.getByRole("button", { name: "Edit" }).click();
  await tab.getByLabel("Clock name").fill("Mine");
  await elsewhere({ name: "Theirs", size: 8 });
  await tab.getByRole("button", { name: "Save clock" }).click();
  await tab.getByText(/It now has the name “Theirs”\./).waitFor();
  assert.equal((await stored()).name, "Theirs");
  assert.equal(
    await tab.getByRole("combobox", { name: "Segments" }).inputValue(),
    "8",
  );
  await shot("clash");
  await tab.getByRole("button", { name: "Save clock" }).click();
  await tab.getByLabel("Clock name").waitFor({ state: "detached" });
  saved = await stored();
  assert.deepEqual([saved.name, saved.size], ["Mine", 8]);

  await tab.evaluate(() => window.show("map"));
  await tab.getByRole("button", { name: "Add arrival event" }).click();
  await tab.getByLabel("Traveller").fill("The caravan");
  await tab.getByText(/after 3 days/).waitFor();
  await shot("arrival");
  await tab.keyboard.press("Enter");
  await status("Added to the timeline.");
  now = await world();
  assert.deepEqual(now.elements.at(-1).when, {
    year: 1492,
    month: 2,
    day: 2,
  });
  assert.deepEqual(failures, []);
  console.log("moving world: ok");
} finally {
  await browser.close();
}
