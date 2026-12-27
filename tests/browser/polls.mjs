/* global document, process */
// One poll through the real table server: the GM's own dialog, two phones
// and a TV. Run by browser_poll_walkthrough in live/tests/polls.rs, which
// passes the table on stdin. Set POLL_SHOTS to a folder to save screenshots.
import assert from "node:assert/strict";
import path from "node:path";
import { text } from "node:stream/consumers";

import { launchBrowser, mount } from "./harness.mjs";
import { screenClient } from "./screen-client.mjs";

const table = JSON.parse(await text(process.stdin));
const { gm, send, status, receipt, connect } = screenClient(table);
const shots = process.env.POLL_SHOTS;
const browser = await launchBrowser();
const errors = [];

async function open(viewport, url) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  if (url) await page.goto(table.origin + url);
  return page;
}
async function shot(page, name) {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(shots, name + ".png") });
}

try {
  const tv = await open({ width: 1280, height: 720 }, "/screen");
  await connect(tv, 1);
  const card = tv.getByRole("region", { name: "Poll" });

  const sit = async (name) => {
    const page = await open({ width: 390, height: 844 }, "/");
    await page.locator("#name").fill(name);
    await page.locator("#code").fill(table.code);
    await page.locator("#join-btn").click();
    await page.locator("#table.active").waitFor();
    return page;
  };
  const mira = await sit("Mira");
  const tobin = await sit("Tobin");

  // The GM's dialog, with only its door to the host replaced.
  const host = await open({ width: 900, height: 720 });
  await host.exposeFunction("gmPoll", async (command) => {
    try {
      return { ok: await gm("table_poll", { ...command }) };
    } catch (error) {
      return { error: error.message };
    }
  });
  await mount(host, "tests/browser/polls-fixture.jsx", {
    "@/lib/tauri": `
      export const errorMessage = (e) => e.message ?? String(e);
      export async function call(command) {
        const { ok, error } = await window.gmPoll(command);
        if (error) throw Error(error);
        return ok;
      }
      export const table = { poll: call };`,
    "@/stores/table-store": `
      import { create } from "zustand";
      import { call } from "@/lib/tauri";
      export const useTableStore = create((set) => ({
        hosting: {},
        refreshHost: async () => set({ hosting: await call({ action: "status" }) }),
      }));`,
  });
  await host.goto("http://127.0.0.1/");
  await host.getByRole("button", { name: "Poll", exact: true }).click();
  const button = (name) => host.getByRole("button", { name, exact: true });
  await host.getByLabel("Question").fill("What should the party do?");
  await host
    .getByRole("textbox", { name: "Answer A" })
    .fill("Be a murder hobo");
  assert.ok(await button("Start poll").isDisabled(), "one answer is no poll");
  await host
    .getByRole("textbox", { name: "Answer B" })
    .fill("Leave the poor merchant alone");
  await button("Add answer").click();
  await host
    .getByRole("textbox", { name: "Answer C" })
    .fill("Steal from the merchant");
  await shot(host, "gm-new");

  // Closing the dialog keeps what was written.
  await button("Close poll").click();
  await host.getByRole("button", { name: "Poll", exact: true }).click();
  assert.equal(
    await host.getByRole("textbox", { name: "Answer C" }).inputValue(),
    "Steal from the merchant",
  );
  await button("Start poll").click();

  // It is on the blank TV and both phones, and the GM is told so.
  await card.getByText("What should the party do?").waitFor();
  await card.getByText("0 of 2 voted").waitFor();
  await host.getByText("Showing on the TV.").waitFor();
  const answer = (page, label) =>
    page.locator(".table-poll .answer", { hasText: label });
  const chosen = async (page, label) => {
    const pressed = page.locator('.table-poll [aria-pressed="true"]');
    await pressed.filter({ hasText: label }).waitFor();
    assert.equal(await pressed.count(), 1);
  };
  await answer(mira, "Steal").click();
  await chosen(mira, "Steal");
  await card.getByText("1 of 2 voted").waitFor();
  await answer(tobin, "Steal").click();
  await answer(mira, "murder hobo").click();
  await chosen(mira, "murder hobo");
  await card.getByText("2 of 2 voted").waitFor();
  const counts = () => card.locator(".votes").allInnerTexts();
  await tv.waitForFunction(
    () => document.querySelector("#question .votes").textContent === "1",
  );
  assert.deepEqual(await counts(), ["1", "0", "1"]);
  await shot(tv, "tv-blank");
  await shot(mira, "phone");

  // Over a handout, which stays up and approved underneath.
  const page = "The merchant bars the door and reaches for a bell.";
  const seen = await send("preview", 1, { message: page });
  await send("show", 1, { message: page, proof: seen.preview.proof }, seen);
  await receipt(1, "showing");
  await answer(tobin, "murder hobo").click();
  await tv.waitForFunction(
    () => document.querySelector("#question .votes").textContent === "2",
  );
  assert.equal((await status(1)).display, "showing");
  await shot(tv, "tv-scene");
  await shot(host, "gm-running");

  // Closing names the winner and takes no more votes.
  await button("Close voting").click();
  await card.getByText("Voting closed").waitFor();
  assert.match(await card.locator(".won").innerText(), /murder hobo/);
  await answer(tobin, "Leave").click({ force: true });
  await chosen(tobin, "murder hobo");
  await shot(tv, "tv-closed");

  // Blank takes it off the TV until the GM shows it again.
  await send("blank", 1);
  await card.waitFor({ state: "hidden" });
  await button("Reopen voting").click();
  await host.getByText("2 of 2 voted").waitFor();
  await tv.waitForTimeout(500);
  assert.ok(await card.isHidden(), "votes do not undo Blank");
  await button("Show on TVs").click();
  await card.waitFor();

  // Ending it clears every screen.
  await button("End poll").click();
  await card.waitFor({ state: "hidden" });
  await mira.locator(".table-poll").waitFor({ state: "detached" });
  await tobin.locator(".table-poll").waitFor({ state: "detached" });
  await host.getByRole("heading", { name: "New poll" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("polls: ok");
} finally {
  await browser.close();
}
