/* global console, document, process, sessionStorage */
// Run by the ignored Rust browser_party_stash_walkthrough: the phone page at
// 360 px against a real table and real campaign files. Set STASH_SHOTS to a
// folder to also save screenshots there.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "./harness.mjs";

const { origin, token, guestToken, character } = JSON.parse(
  readFileSync(0, "utf8"),
);
const shots = process.env.STASH_SHOTS;
const browser = await launchBrowser();
const failures = [];
let dropReply = false;
let offline = false;

async function phone(session, name) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => failures.push(error.message));
  await page.addInitScript(
    ([session, name]) => {
      sessionStorage.setItem("cf.token", session);
      sessionStorage.setItem("cf.name", name);
    },
    [session, name],
  );
  await page.route("**/api/stash/claims", async (route) => {
    if (!dropReply) return route.continue();
    dropReply = false;
    // The host has it, the phone never hears.
    assert.equal((await route.fetch()).status(), 200);
    return route.abort("internetdisconnected");
  });
  await page.route("**/sheet", (route) =>
    offline ? route.abort("internetdisconnected") : route.continue(),
  );
  await page.goto(origin);
  await page.getByRole("button", { name: "Party stash" }).click();
  return page;
}

const shot = (page, name) =>
  shots && page.screenshot({ path: path.join(shots, name), fullPage: true });
const entry = (page, name) =>
  page.locator(".stash-entry").filter({ hasText: name });

try {
  const page = await phone(token, "Mira");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await entry(page, "Tarnished ring").waitFor();
  const text = await page.locator("#stash-view").innerText();
  assert.doesNotMatch(text, /Ring of Doom|Smuggler|full moon/);
  await shot(page, "phone-stash.png");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    360,
  );

  // A guest without a character can look but not take.
  const guest = await phone(guestToken, "Guest");
  await guest.getByText("Ask the GM to assign you a character").waitFor();
  assert.equal(await guest.getByRole("button", { name: "Take it" }).count(), 0);

  // The answer to a claim is lost. It counts once, whatever is tapped next.
  const bundle = entry(page, "Unidentified item");
  await bundle.getByRole("spinbutton").fill("5");
  dropReply = true;
  await bundle.getByRole("button", { name: "Take it" }).click();
  await bundle.getByText("15 left").waitFor();
  await bundle.getByText("Yours: 5").waitFor();
  assert.equal(await bundle.getByRole("alert").count(), 0);
  await entry(guest, "Unidentified item")
    .getByText("Claimed by Mira")
    .waitFor();
  await shot(page, "phone-claimed.png");

  // A sheet edit that can't be saved holds a claim back.
  const openSheet = async () => {
    await button("‹ Table").click();
    await page.locator("#list button").filter({ hasText: "Ash" }).click();
    await page.locator("#sheet").waitFor();
  };
  await openSheet();
  offline = true;
  await page.locator('[data-key="hp.current"]').fill("4");
  await button("Retry").waitFor();
  await button("Party stash").click();
  await entry(page, "Tarnished ring")
    .getByRole("button", { name: "Take it" })
    .click();
  await page
    .getByText("Your sheet has changes that aren’t saved yet")
    .waitFor();
  offline = false;

  // The ring arrives from this player's other device meanwhile. The edit is
  // still there, and saving it asks nothing and loses nothing.
  const other = await page.request.post(origin + "/api/stash/claims", {
    headers: { Authorization: "Bearer " + token },
    data: { id: randomUUID(), entry: "00000001", character, qty: 1 },
  });
  assert.equal(other.status(), 200);
  await entry(page, "Tarnished ring").getByText("Already claimed").waitFor();
  await openSheet();
  assert.equal(await page.locator('[data-key="hp.current"]').inputValue(), "4");
  await button("Retry").click();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("#sheet .row-name input")).some(
      (input) => input.value === "Tarnished ring",
    ),
  );
  assert.equal(await button("Discard draft and reload").count(), 0);
  assert.equal(await page.locator('[data-key="hp.current"]').inputValue(), "4");

  // Only the row of an open Item page links to it.
  assert.equal(await button("Open item page").count(), 0);
  await button("Party stash").click();
  await entry(page, "Rope").getByRole("button", { name: "Take it" }).click();
  await entry(page, "Rope").getByText("Yours: 1").waitFor();
  await openSheet();
  await button("Open item page").waitFor();
  assert.equal(await button("Open item page").count(), 1);
  await shot(page, "phone-sheet.png");
  await button("Open item page").click();
  await page
    .locator("#reader h1")
    .filter({ hasText: "Rope" })
    .first()
    .waitFor();
  assert.deepEqual(failures, []);
  console.log("Phone party stash walkthrough passed at 360px.");
} finally {
  await browser.close();
}
