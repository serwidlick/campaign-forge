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

  // The Android app, on a phone and on a TV. Its Back is ours between
  // "lobby" and "exit" (MainActivity.kt), and leaves the app otherwise.
  const android = async (platform, viewport) => {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => failures.push(error.message));
    await page.addInitScript(() => {
      window.modes = [];
      window.campaignForgeDisplay = {
        onmessage: null,
        postMessage: (mode) => window.modes.push(mode),
      };
      window.goBack = () => {
        if (window.modes.at(-1) !== "lobby") return "left the app";
        window.campaignForgeDisplay.onmessage();
        return "handled";
      };
    });
    await mount(page, "tests/browser/whats-new-fixture.jsx", {
      "@tauri-apps/api/app": 'export const getVersion = async () => "0.7.4";',
      "@/lib/platform": `export * from "@/lib/../lib/platform";
        export const isMobile = true;
        export const isTv = ${platform === "tv"};`,
    });
    await page.goto("http://127.0.0.1/");
    return {
      page,
      button: page.getByRole("button", { name: "What’s new" }),
      window: page.getByRole("dialog", { name: "What’s new" }),
      shot: (name) =>
        process.env.WHATS_NEW_SHOTS &&
        page.screenshot({
          path: path.join(process.env.WHATS_NEW_SHOTS, name + ".png"),
        }),
    };
  };

  const phone = await android("phone", { width: 375, height: 740 });
  await phone.shot("phone-welcome");
  const target = await phone.button.boundingBox();
  assert.ok(target.height >= 36, "The link is too small to tap");
  await phone.button.click();
  await phone.window.getByText("Installed", { exact: true }).waitFor();
  const wide = await phone.window.evaluate(
    (node) => node.scrollWidth - node.clientWidth,
  );
  assert.equal(wide, 0);
  await phone.shot("phone");
  assert.equal(await phone.page.evaluate(() => window.goBack()), "handled");
  await phone.window.waitFor({ state: "detached" });
  assert.equal(
    await phone.page.evaluate(() => window.goBack()),
    "left the app",
  );

  // With a remote alone: arrows to the button, select, read to the end.
  const tv = await android("tv", { width: 960, height: 540 });
  const focused = () =>
    tv.page.evaluate(() => window.document.activeElement.textContent);
  for (let i = 0; i < 4 && (await focused()) !== "What’s new"; i++)
    await tv.page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "What’s new");
  await tv.shot("tv-welcome");
  await tv.page.keyboard.press("Enter");
  await tv.window.getByText("Installed", { exact: true }).waitFor();
  assert.equal(await tv.window.getByRole("link").count(), 0);
  await tv.shot("tv");
  const left = () =>
    tv.window.evaluate(
      (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
    );
  let presses = 0;
  while ((await left()) > 1) {
    assert.ok(++presses < 120, "The remote cannot reach the end");
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.waitForTimeout(150);
  }
  await tv.shot("tv-end");
  assert.equal(await tv.page.evaluate(() => window.goBack()), "handled");
  await tv.window.waitFor({ state: "detached" });
  assert.equal(await focused(), "What’s new");
  assert.deepEqual(failures, []);
  console.log("What's new: passed");
} finally {
  await browser.close();
}
