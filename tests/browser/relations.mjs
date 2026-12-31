/* global console, document, process, sessionStorage, window */
// Relations in a real browser: the GM's editor with only a keyboard, the
// graph with a keyboard, two fingers and a large campaign, and both player
// clients. Set RELATION_SHOTS to a folder to keep pictures of them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const browser = await launchBrowser();
const failures = [];
async function open(viewport, options = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  return tab;
}
const shot = (tab, name) =>
  process.env.RELATION_SHOTS &&
  tab.screenshot({
    path: path.join(process.env.RELATION_SHOTS, name + ".png"),
  });
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );
async function gm(viewport, query = "", options) {
  const tab = await open(viewport, options);
  await mount(tab, "tests/browser/relations-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.ready);
  return tab;
}
const stored = (tab, id) =>
  tab.evaluate((id) => window.files.find((f) => f.id === id).relations, id);

async function editorWithTheKeyboard() {
  const tab = await gm({ width: 1000, height: 800 });
  const section = tab.getByRole("region", { name: "Relations" });
  const press = async (...keys) => {
    for (const key of keys) await tab.keyboard.press(key);
  };
  await section.getByRole("button", { name: "Add relation" }).focus();
  await press("Enter");
  await tab.keyboard.type("serves");
  // The built-in pair fills in the other half.
  assert.equal(
    await tab.getByLabel("Relation read from the other page").inputValue(),
    "served by",
  );
  await tab.keyboard.press("Tab");
  await tab.keyboard.type("dro");
  await tab.getByRole("option", { name: /The Drowned Court/ }).waitFor();
  await press("Enter", "Tab");
  await tab.keyboard.press("Control+A");
  await tab.keyboard.type("secretly served by");
  await section.getByText("The Drowned Court · secretly served by").waitFor();
  await section.getByText(/Update every computer that hosts/).waitFor();
  const box = section.getByRole("checkbox");
  await press("Tab", "Space");
  assert.equal(await box.isChecked(), true);
  await section.getByText(/this page is private/).waitFor();
  await shot(tab, "gm-form");
  // Other words are private again until the box is ticked for them.
  await press("Shift+Tab", "End");
  await tab.keyboard.type("!");
  assert.equal(await box.isChecked(), false);
  assert.equal(await stored(tab, "ivel"), undefined);
  await press("Enter");
  await section.getByText("Private").waitFor();
  assert.match(
    await tab.evaluate(() => document.activeElement.textContent),
    /^\s*Add relation$/,
  );
  const [row] = await stored(tab, "ivel");
  assert.match(row.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(row, {
    id: row.id,
    element: "court",
    label: "serves",
    inverse: "secretly served by!",
  });

  // Escape leaves the row alone, and the warning is for the first one only.
  await section.getByRole("button", { name: /^Edit relation/ }).focus();
  await press("Enter");
  assert.equal(await section.getByText(/Update every computer/).count(), 0);
  await tab.keyboard.type("x");
  await press("Escape");
  assert.match(
    await tab.evaluate(() => document.activeElement.ariaLabel),
    /^Edit relation/,
  );
  assert.deepEqual(await stored(tab, "ivel"), [row]);

  // A change on disk waits for the open form, whose save then conflicts.
  await section.getByRole("button", { name: "Add relation" }).click();
  await tab.keyboard.type("sister of");
  await tab.evaluate(async () => {
    const file = window.files.find((f) => f.id === "ivel");
    file.relations.push({ id: "other", element: "dara", label: "guards" });
    file.version = "50";
    await window.store.getState().applyDiskChanges({
      elementIds: ["ivel"],
      listChanged: true,
      campaignChanged: false,
    });
  });
  assert.equal(
    await tab.getByLabel("Relation", { exact: true }).inputValue(),
    "sister of",
  );
  await tab.getByRole("combobox", { name: "Page", exact: true }).fill("dar");
  await tab.getByRole("option", { name: /Dara/ }).click();
  await section.getByRole("button", { name: "Save" }).click();
  await tab.getByRole("button", { name: "Keep mine" }).click();
  await section.getByText("guards").waitFor();
  assert.deepEqual(
    (await stored(tab, "ivel")).map((r) => r.label),
    ["serves", "guards", "sister of"],
  );
  await shot(tab, "gm-section");

  // The other end reads the inverse and opens the page that owns the row.
  await section
    .getByRole("button", { name: /The Drowned Court/ })
    .first()
    .click();
  await section.getByText("secretly served by!").waitFor();
  await section.getByText(/from Harbourmaster Ivel’s page/).waitFor();
  await section.getByRole("button", { name: "Edit there" }).click();
  await section.getByText("sister of").waitFor();

  // A deleted target keeps its row, by name while it can come back.
  await tab.evaluate(async () => {
    window.trash = [{ id: "court", name: "The Drowned Court", deletedAt: "" }];
    window.files.splice(
      window.files.findIndex((f) => f.id === "court"),
      1,
    );
    const store = window.store.getState();
    await Promise.all([store.refreshElements(), store.refreshTrash()]);
  });
  await section.getByText("The Drowned Court · recently deleted").waitFor();
  await tab.evaluate(async () => {
    window.trash = [];
    await window.store.getState().refreshTrash();
  });
  await section.getByText("Missing page").waitFor();
  await section
    .getByRole("button", { name: "Remove relation: serves Missing page" })
    .click();
  await section.getByRole("button", { name: "Remove for good" }).click();
  await section.getByText("Missing page").waitFor({ state: "detached" });
  assert.equal((await stored(tab, "ivel")).length, 2);
  await tab.setViewportSize({ width: 375, height: 740 });
  await section.scrollIntoViewIfNeeded();
  await fits(tab);
  await shot(tab, "gm-phone");
  await tab.close();
}

async function olderHost() {
  const tab = await gm({ width: 1000, height: 800 }, "?old");
  await tab.getByLabel("Element name").waitFor();
  assert.equal(await tab.getByRole("region", { name: "Relations" }).count(), 0);
  // Rows that are there already can be read, not changed.
  await tab.evaluate(() =>
    window.store.setState((s) => ({
      selected: {
        ...s.selected,
        relations: [{ element: "dara", label: "sister of" }],
      },
    })),
  );
  const section = tab.getByRole("region", { name: "Relations" });
  await section.getByText("sister of").waitFor();
  await section.getByText(/Update Campaign Forge on the computer/).waitFor();
  assert.equal(await section.getByRole("button").count(), 1);
  await tab.close();
}

const RELATED = [
  ["ivel", "dara", "sister of", "sister of"],
  ["ivel", "court", "secretly serves", "secretly served by"],
];
const relate = (tab) =>
  tab.evaluate(async (rows) => {
    for (const [from, element, label, inverse] of rows) {
      const file = window.files.find((f) => f.id === from);
      file.relations = [...(file.relations ?? []), { element, label, inverse }];
    }
    await window.store.getState().refreshElements();
  }, RELATED);

async function graphWithTheKeyboard() {
  const tab = await gm({ width: 1000, height: 700 }, "?graph");
  await relate(tab);
  const graph = tab.getByRole("application");
  const card = tab.getByRole("region", { name: "Page in focus" });
  await tab.waitForTimeout(1500);
  await graph.focus();
  await tab.keyboard.press("ArrowRight");
  // It starts at the best connected page.
  await card.getByText("Harbourmaster Ivel").waitFor();
  await card.getByText("2 connections").waitFor();
  await card.getByText("sister of").waitFor();
  await graph.locator("text", { hasText: "secretly serves" }).waitFor();
  // The mention and the relation share one line, with one arrow.
  assert.equal(await graph.locator("line").count(), 2);
  assert.equal(await graph.locator("path[fill-opacity]").count(), 1);
  assert.match(
    (await graph.locator("line title").allTextContents()).join("|"),
    /Harbourmaster Ivel · secretly serves · The Drowned Court\n@ link/,
  );
  await shot(tab, "graph");
  const reached = new Set();
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    for (let i = 0; i < 2; i++) await tab.keyboard.press(key);
    reached.add(await card.locator(".truncate").textContent());
  }
  assert.ok(reached.size > 1, "The arrows never left the first page");
  await tab.keyboard.press("Escape");
  assert.equal(await card.count(), 0);
  await tab.keyboard.press("ArrowRight");
  await tab.keyboard.press("Enter");
  await tab.waitForFunction(
    () => window.store.getState().selectedId === "ivel",
  );
  // The mention alone is gone with the switch on; both relations stay.
  await tab.evaluate(async () => {
    window.files.find((f) => f.id === "dara").links = ["court"];
    await window.store.getState().refreshElements();
  });
  await tab.getByText("3 nodes · 3 links").waitFor();
  await tab.getByLabel("Relations only").check();
  await tab.getByText("3 nodes · 2 links").waitFor();
  await tab.close();
}

async function graphOnAPhone() {
  const tab = await gm({ width: 375, height: 740 }, "?graph", {
    hasTouch: true,
    isMobile: true,
  });
  await relate(tab);
  await tab.waitForTimeout(2500);
  await tab.getByRole("button", { name: "Fit to view" }).tap();
  const graph = tab.getByRole("application");
  const node = graph.locator("circle").first();
  await node.tap();
  const card = tab.getByRole("region", { name: "Page in focus" });
  await card.getByText("Harbourmaster Ivel").waitFor();
  assert.equal(
    await tab.evaluate(() => window.store.getState().selectedId),
    null,
  );
  await fits(tab);
  await shot(tab, "graph-phone");
  await card.getByRole("button", { name: "Dara" }).tap();
  await card.getByText("Dara").first().waitFor();

  // Two fingers moving apart zoom in, and drag nothing.
  const scale = () =>
    graph
      .locator("svg > g")
      .getAttribute("transform")
      .then((t) => Number(/scale\(([\d.]+)\)/.exec(t)[1]));
  const before = await scale();
  const box = await graph.boundingBox();
  const cdp = await tab.context().newCDPSession(tab);
  const touch = (type, gap) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints:
        gap === null
          ? []
          : [-gap, gap].map((dx, id) => ({
              id,
              x: box.x + box.width / 2 + dx,
              y: box.y + 60,
            })),
    });
  await touch("touchStart", 30);
  for (const gap of [45, 60, 90]) await touch("touchMove", gap);
  await touch("touchEnd", null);
  assert.ok((await scale()) > before * 1.8, `${before} to ${await scale()}`);
  await card.getByRole("button", { name: /^Open/ }).tap();
  await tab.waitForFunction(
    () => window.store.getState().selectedId === "dara",
  );
  await tab.close();
}

async function largeGraph() {
  const tab = await gm({ width: 1200, height: 800 }, "?graph&pages=1500");
  const started = Date.now();
  await tab.getByText(/1500 nodes/).waitFor();
  const settled = () =>
    tab.evaluate(async () => {
      const at = () => document.querySelector("svg g g g")?.outerHTML;
      const now = at();
      await new Promise((resolve) => setTimeout(resolve, 300));
      return at() === now;
    });
  while (!(await settled())) assert.ok(Date.now() - started < 30000);
  const layout = Date.now() - started;
  await tab.getByRole("button", { name: "Fit to view" }).click();
  await tab.getByLabel("Highlight pages").fill("page 1234");
  await tab.keyboard.press("Enter");
  const card = tab.getByRole("region", { name: "Page in focus" });
  await card.getByText("Page 1234").waitFor();
  await tab.getByRole("application").focus();
  const from = Date.now();
  for (let i = 0; i < 10; i++) await tab.keyboard.press("ArrowRight");
  await tab.evaluate(() => new Promise(window.requestAnimationFrame));
  const step = (Date.now() - from) / 10;
  await shot(tab, "graph-large");
  assert.ok(step < 250, `Each arrow took ${step} ms`);
  await tab.close();
  return `1,500 pages settled in ${layout} ms; ${Math.round(step)} ms per arrow`;
}

// ---- Players -----------------------------------------------------------------

const player = (id, name, extra = {}) => ({
  id,
  name,
  type: "character",
  tags: [],
  links: [],
  version: "1",
  ...extra,
});
const IVEL = "11111111-2222-4333-8444-555555555555";
const PAGES = [
  player(IVEL, "Ivel", {
    relations: [
      { element: "dara", label: "sister of", inverse: "brother of" },
      { element: "court", label: "owes money to" },
    ],
  }),
  player("dara", "Dara"),
  player("court", "The Court", { type: "faction" }),
];
const BARE = [player(IVEL, "Ivel"), ...PAGES.slice(1)];

async function playerApp(viewport, query = "") {
  const tab = await open(viewport);
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.share);
  await tab.evaluate((list) => window.share(list), PAGES);
  await tab.getByRole("button", { name: /What do we know\?|Known/ }).click();
  await tab.locator("ul > li > button", { hasText: "Dara" }).click();
  return tab;
}

async function appPlayers() {
  let tab = await playerApp({ width: 375, height: 740 });
  const section = () => tab.getByRole("region", { name: "Relations" });
  assert.equal(await section().locator("li").textContent(), "brother of Ivel");
  await fits(tab);
  await shot(tab, "player-app");
  // Withdrawn on Ivel's page, it leaves Dara's too, still open.
  await tab.evaluate((list) => window.share(list), BARE);
  await section().waitFor({ state: "detached" });
  await tab.close();

  tab = await playerApp({ width: 1280, height: 720 }, "?tv");
  await section().waitFor();
  const focused = () =>
    tab.evaluate(() => document.activeElement.textContent.trim());
  await tab.keyboard.press("ArrowRight");
  for (let i = 0; i < 8 && (await focused()) !== "Ivel"; i++)
    await tab.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Ivel");
  await tab.keyboard.press("Enter");
  await section().getByText("sister of").waitFor();
  assert.equal(await section().locator("li").count(), 2);
  await shot(tab, "player-tv");
  await tab.close();
}

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

async function playerPage() {
  const tab = await open({ width: 375, height: 740 });
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve) => waiting.push(resolve));
    window.share = (upserts, reset = true, removed = []) => {
      const frame = {
        version: 1,
        gm: false,
        spotlightSeq: 0,
        delta: { reset, removed, upserts },
      };
      if (waiting.length) waiting.shift()(frame);
      else queue.push(frame);
    };
  });
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: file("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (pathname === "/read-marks.js") return js(file("src/lib" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    const element = PAGES.find((e) => pathname === "/api/elements/" + e.id);
    if (element) return route.fulfill({ json: { ...element, body: "Known." } });
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  await tab.evaluate((list) => window.share(list), PAGES);
  const section = tab.locator("#reader .relations");
  await tab.locator("#list button", { hasText: "Dara" }).click();
  await section.getByText("brother of").waitFor();
  assert.equal(await section.locator("li").textContent(), "brother of Ivel");
  await fits(tab);
  await shot(tab, "player-page");

  // Only Ivel changes. The open page is not read again, yet both ends follow.
  await tab.evaluate((page) => window.share([page], false), BARE[0]);
  await tab.waitForFunction(
    () => !document.querySelector("#reader .relations").textContent,
  );
  await tab.evaluate((page) => window.share([page], false), PAGES[0]);
  await section.getByRole("link", { name: "Ivel" }).click();
  await section.getByText("owes money to").waitFor();
  assert.equal(await section.locator("li").count(), 2);
  await tab.evaluate(() => window.share([], false, ["court"]));
  await section.getByText("owes money to").waitFor({ state: "detached" });
  await section.getByRole("link", { name: "Dara" }).click();
  await section.getByText("brother of").waitFor();
  await tab.evaluate((id) => window.share([], false, [id]), IVEL);
  await tab.waitForFunction(
    () => !document.querySelector("#reader .relations").textContent,
  );
  // Without the other wording, the sentence keeps its direction.
  await tab.evaluate((list) => window.share(list), PAGES);
  await tab.locator("#back").click();
  await tab.locator("#list button", { hasText: "The Court" }).click();
  await section.getByText("owes money to this page").waitFor();
  await tab.close();
}

try {
  await editorWithTheKeyboard();
  await olderHost();
  await graphWithTheKeyboard();
  await graphOnAPhone();
  const large = await largeGraph();
  await appPlayers();
  await playerPage();
  assert.deepEqual(failures, []);
  console.log("Relations passed for the GM and both player clients. " + large);
} finally {
  await browser.close();
}
