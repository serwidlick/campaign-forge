/* global document, getComputedStyle, sessionStorage */
// The phone page answering a real host. Run by the ignored Rust test
// browser_rolls_walkthrough, which has asked for one roll already.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchBrowser } from "./harness.mjs";

const { origin, token } = JSON.parse(readFileSync(0, "utf8"));
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 740 },
  });
  page.setDefaultTimeout(15000);
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (/Content Security Policy/.test(message.text()))
      failures.push(message.text());
  });
  await page.addInitScript((token) => {
    sessionStorage.setItem("cf.token", token);
    sessionStorage.setItem("cf.name", "Ana");
  }, token);
  await page.goto(origin);
  await page.getByText("Stealth for Ayla · d20 + 3").waitFor();
  const styled = await page.evaluate(
    () =>
      getComputedStyle(document.querySelector("#table > table-rolls")).position,
  );
  assert.equal(styled, "fixed");
  await page.getByRole("button", { name: "Advantage", exact: true }).click();
  await page.getByRole("button", { name: "Roll for me" }).click();
  await page.getByText(/with advantage, keeping \d+, then \+ 3/).waitFor();
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
