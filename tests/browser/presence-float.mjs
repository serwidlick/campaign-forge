/* global console, document, process, window */
// The bubbles float over the page, which never moves for them:
// node tests/browser/presence-float.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { launchBrowser, mount } from "./harness.mjs";

const file = (path) => new URL("../../" + path, import.meta.url);
const TYPES = { js: "text/javascript", css: "text/css" };
const PEOPLE = ["GM", "Ada", "Bo", "Cy"].map((name, i) => ({
  key: i ? "k" + i : "host",
  name,
  gm: i === 0,
  state: "active",
  since: Date.now(),
}));

const browser = await launchBrowser();

/** Serves the scripts and styles the host does, by the same addresses. */
function asset(route) {
  const { pathname } = new URL(route.request().url());
  const found = [file("src/lib" + pathname), file(pathname.slice(1))].find(
    (url) => existsSync(url),
  );
  if (!found || !/\.(js|css)$/.test(pathname))
    return route.fulfill({ status: 404, body: "" });
  return route.fulfill({
    contentType: TYPES[pathname.split(".").pop()],
    body: readFileSync(found, "utf8"),
  });
}

/** The page the host serves to phones, with a long list on it. */
async function playersPage() {
  const page = await browser.newPage();
  await page.route("**/*", asset);
  await page.route("http://127.0.0.1/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: readFileSync(file("src-tauri/web/player.html"), "utf8"),
    }),
  );
  const ready = () =>
    page.evaluate(async () => {
      document.querySelector("#join").classList.remove("active");
      document.querySelector("#table").classList.add("active");
      document.querySelector("#list").innerHTML = Array.from(
        { length: 30 },
        (_, i) => `<li><button>Page ${i}</button></li>`,
      ).join("");
      const { mountTablePresence } = await import("/table-presence.js");
      const node = mountTablePresence();
      window.seat = (roster) => (node.roster = roster);
    });
  return { name: "players", page, ready, root: "#table" };
}

/** The app's window on the hosting GM's side. */
async function gmWindow() {
  const page = await browser.newPage();
  await mount(page, "tests/browser/presence-float-fixture.jsx", {
    // The harness serves one stylesheet, the app's own.
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-presence.css?url": 'export default "/table-presence.css"',
  });
  await page.route(/\/(table-presence|site\/\w+)\.css$/, asset);
  const ready = async () => {
    await page.getByText("The drowned bell").first().waitFor();
    // Unstyled, the window would have no layout to disturb.
    const margin = () => window.getComputedStyle(document.body).margin;
    assert.equal(await page.evaluate(margin), "0px", "the app is styled");
  };
  return { name: "gm", page, ready, root: "#board" };
}

/** Moves the bubbles all round a window: nothing else in it may move. */
async function stays({ name, page, ready, root }, width, height, start) {
  const at = `${name} at ${width}px`;
  await page.setViewportSize({ width, height });
  await page.goto("http://127.0.0.1/");
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await ready();
  await page.waitForTimeout(500);

  const layout = () =>
    page.evaluate((root) => {
      const { scrollWidth, scrollHeight } = document.documentElement;
      return {
        size: [scrollWidth, scrollHeight],
        boxes: [...document.querySelectorAll(`${root}, ${root} *`)]
          .filter((el) => el.localName !== "table-presence")
          .filter((el) => el.getClientRects().length)
          .map((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return `${el.localName} ${x} ${y} ${width} ${height}`;
          }),
      };
    }, root);
  const saved = () =>
    page.evaluate(
      () => JSON.parse(window.localStorage.getItem("cf.presence.dock"))?.side,
    );
  const bubbles = page.locator("table-presence .bubble");

  const before = await layout();
  assert.ok(before.boxes.length > 60, `${at} is showing`);
  await page.evaluate((people) => window.seat(people), PEOPLE);
  await bubbles.nth(3).waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual(await layout(), before, `${at}, people arriving`);
  const first = await bubbles.first().boundingBox();
  if (start === "left") assert.ok(first.x < 60, `${at} starts on the left`);
  else assert.ok(first.y > height - 80, `${at} starts at the bottom`);

  for (const [side, x, y] of [
    ["right", width - 4, height / 2],
    ["top", width / 2, 60],
    ["left", 4, height / 2],
    ["bottom", width / 2, height - 4],
  ]) {
    const box = await bubbles.nth(1).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(width / 2, height / 2, { steps: 4 });
    assert.deepEqual(await layout(), before, `${at}, on the way to ${side}`);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    assert.equal(await saved(), side, at);
    assert.deepEqual(await layout(), before, `${at}, on the ${side}`);
    if (process.env.SCREENSHOT)
      await page.screenshot({
        path: `${process.env.SCREENSHOT}-${name}-${width}-${side}.png`,
      });
  }

  // Behind the eye, back again, and with everyone gone.
  for (const what of ["hidden", "shown"]) {
    await page.locator("table-presence .eye").click();
    await page.waitForTimeout(400);
    assert.deepEqual(await layout(), before, `${at}, ${what}`);
  }
  await page.evaluate(() => window.seat([]));
  await bubbles.first().waitFor({ state: "hidden" });
  assert.deepEqual(await layout(), before, `${at}, nobody at the table`);
}

try {
  const [players, gm] = await Promise.all([playersPage(), gmWindow()]);
  await Promise.all([
    stays(players, 360, 740, "bottom").then(() =>
      stays(players, 1024, 700, "left"),
    ),
    stays(gm, 1280, 800, "left"),
  ]);
  console.log("presence float: ok");
} finally {
  await browser.close();
}
