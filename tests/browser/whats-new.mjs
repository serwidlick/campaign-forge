/* global console, process, window */
// Reads the changelog from the version line and from an offered update. Set
// WHATS_NEW_SHOTS to a folder to keep pictures.
import assert from "node:assert/strict";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const browser = await launchBrowser();
try {
  const tab = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  tab.setDefaultTimeout(10000);
  const failures = [];
  tab.on("pageerror", (error) => failures.push(error.message));
  await mount(tab, "tests/browser/whats-new-fixture.jsx", {
    "@tauri-apps/api/app": 'export const getVersion = async () => "0.7.4";',
  });
  await tab.goto("http://127.0.0.1/");
  const shot = (name) =>
    process.env.WHATS_NEW_SHOTS &&
    tab.screenshot({
      path: path.join(process.env.WHATS_NEW_SHOTS, name + ".png"),
    });
  const open = tab.getByRole("button", { name: "What’s new" });
  const dialog = tab.getByRole("dialog", { name: "What’s new" });
  const release = (version) =>
    dialog.getByRole("region", { name: "Version " + version, exact: true });

  // Loading the window must not move the line it was opened from.
  let load;
  const held = new Promise((resolve) => (load = resolve));
  await tab.route(/WhatsNew/, async (route) => {
    await held;
    await route.fallback();
  });
  const before = await open.boundingBox();
  await open.click();
  await tab.getByText("Loading…").waitFor();
  assert.deepEqual(await open.boundingBox(), before);
  load();

  // From the version line: every version, with the running one marked.
  await release("0.1.0").waitFor();
  await release("0.7.4").getByText("Installed", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("Installed", { exact: true }).count(), 1);
  assert.equal(await dialog.getByText("Unreleased").count(), 0);
  await shot("changelog");

  // Technical notes stay folded until asked for.
  const technical = release("0.7.4").getByText(/saves are versioned/);
  assert.equal(await technical.isVisible(), false);
  await release("0.7.4").getByText("For developers").click();
  assert.equal(await technical.isVisible(), true);

  // Escape closes it and gives the keyboard back to the link.
  await tab.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(
    await open.evaluate((node) => node === node.ownerDocument.activeElement),
    true,
  );

  // An offered update puts its own notes on top.
  await tab.evaluate(() =>
    window.offer(
      "9.9.9",
      "What’s new in 9.9.9\n\n### New\n\n- Dragons\n\n![x](https://example.com/x.png)",
    ),
  );
  await open.first().click();
  await release("9.9.9").getByText("Ready to install").waitFor();
  assert.match(
    await dialog.getByRole("region").first().innerText(),
    /^9\.9\.9[\s\S]*Dragons/,
  );
  assert.equal(await dialog.getByText("What’s new in 9.9.9").count(), 0);
  assert.equal(await dialog.locator("img").count(), 0);
  await shot("update");
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "detached" });

  // A release without notes offers no link on the strip.
  await tab.evaluate(() => window.offer("9.9.9"));
  await tab.getByText("Campaign Forge 9.9.9 is available").waitFor();
  assert.equal(await open.count(), 1);
  assert.deepEqual(failures, []);
  console.log("What's new: passed");
} finally {
  await browser.close();
}
