/* global console, document, process, window */
// The bubbles never sit on the phone page's buttons:
// node tests/browser/presence-room.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { launchBrowser } from "./harness.mjs";

const file = (path) => new URL("../../" + path, import.meta.url);
const TYPES = { js: "text/javascript", css: "text/css" };

const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: readFileSync(file("src-tauri/web/player.html"), "utf8"),
      });
    const asset = [file("src/lib" + pathname), file(pathname.slice(1))].find(
      (url) => existsSync(url),
    );
    if (!asset || !/\.(js|css)$/.test(pathname))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: TYPES[pathname.split(".").pop()],
      body: readFileSync(asset, "utf8"),
    });
  });

  /** Seats four people and fills the page's list with full-width buttons. */
  async function sit(width, height, spot) {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1/");
    await page.evaluate((spot) => {
      window.localStorage.clear();
      if (spot)
        window.localStorage.setItem("cf.presence.dock", JSON.stringify(spot));
    }, spot);
    await page.reload();
    await page.evaluate(async () => {
      document.querySelector("#join").classList.remove("active");
      document.querySelector("#table").classList.add("active");
      document.querySelector("#list").innerHTML = Array.from(
        { length: 30 },
        (_, i) => `<li><button class="probe">Page ${i}</button></li>`,
      ).join("");
      const { mountTablePresence } = await import("/table-presence.js");
      const node = mountTablePresence();
      const now = Date.now();
      node.roster = ["GM", "Ada", "Bo", "Cy"].map((name, i) => ({
        key: "k" + i,
        name,
        gm: i === 0,
        state: "active",
        since: now,
      }));
      window.presence = node;
    });
    await page.waitForFunction(
      () => window.presence.shadowRoot.querySelectorAll(".bubble").length >= 4,
    );
    await page.waitForTimeout(500);
  }

  /** The page's buttons that a bubble covers, each scrolled into view. */
  const covered = () =>
    page.evaluate(() => {
      const bubbles = [
        ...window.presence.shadowRoot.querySelectorAll(".bubble"),
      ].map((b) => b.getBoundingClientRect());
      const hit = [];
      for (const button of document.querySelectorAll("#table button")) {
        if (!button.getClientRects().length) continue;
        button.scrollIntoView({ block: "nearest" });
        const r = button.getBoundingClientRect();
        if (
          bubbles.some(
            (b) =>
              b.left < r.right &&
              r.left < b.right &&
              b.top < r.bottom &&
              r.top < b.bottom,
          )
        )
          hit.push(button.textContent.trim());
      }
      window.scrollTo(0, 0);
      return hit;
    });
  const sideways = () =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
  const room = (side) =>
    page.evaluate(
      (side) =>
        document.documentElement.style.getPropertyValue(
          "--table-presence-" + side,
        ),
      side,
    );

  // A phone held upright starts them along the bottom; wider starts left.
  await sit(360, 740);
  assert.notEqual(await room("bottom"), "");
  assert.equal(await room("left"), "");
  if (process.env.SCREENSHOT)
    await page.screenshot({ path: process.env.SCREENSHOT });
  assert.deepEqual(await covered(), []);
  await sit(740, 360);
  assert.notEqual(await room("left"), "");
  assert.deepEqual(await covered(), []);

  for (const side of ["left", "top", "right", "bottom"])
    for (const [width, height] of [
      [320, 640],
      [1024, 700],
    ]) {
      await sit(width, height, { side, t: 0.3 });
      assert.deepEqual(await covered(), [], `${side} at ${width}px`);
      assert.ok((await sideways()) <= 0, `${side} at ${width}px scrolls`);
    }

  // Nobody at the table: the page has its whole width back.
  await page.evaluate(() => (window.presence.roster = []));
  await page.waitForFunction(() => window.presence.hidden);
  for (const side of ["left", "top", "right", "bottom"])
    assert.equal(await room(side), "");
  console.log("presence room: ok");
} finally {
  await browser.close();
}
