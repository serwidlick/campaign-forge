/* global console, document, process, sessionStorage, localStorage, window */
// Search in the text and the Updated marks in both player clients, with
// their real pages, storage and layout: the app on a phone and on a TV with a
// remote, and the page the host serves to phones. Set SEARCH_SHOTS to a
// folder to keep pictures of them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const page = (id, name, type = "location", version = "1") => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version,
});
const PAGES = [
  page("ash", "Ash Rowan", "character"),
  page("guild", "Salt Guild", "faction", "2"),
  page("lamp", "Lamp Street"),
  page("ledger", "Torn Ledger", "document"),
];
const SEEN = JSON.stringify({
  version: 1,
  read: PAGES.map((e) => e.id),
  seen: Object.fromEntries(PAGES.map((e) => [e.id, "1:1"])),
});
const FOUND = [
  {
    id: "guild",
    type: "faction",
    name: "Salt Guild",
    excerpt: "…the ledger says Ivo sold the lamp oil to (hidden) twice…",
  },
  { id: "lamp", type: "location", name: "Lamp Street", excerpt: "Lamp…" },
  { id: "gone", type: "lore", name: "Withdrawn", excerpt: "lamp" },
];

const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  await tab.addInitScript(
    ([seen, found]) => {
      if (!localStorage.getItem("cf.read.player:tam"))
        localStorage.setItem("cf.read.player:tam", seen);
      window.asked = [];
      window.searchHost = (query) => {
        window.asked.push(query);
        return query.toLowerCase() === "lamp" ? found : [];
      };
    },
    [SEEN, FOUND],
  );
  return tab;
}
const shot = (tab, name) =>
  process.env.SEARCH_SHOTS &&
  tab.screenshot({ path: path.join(process.env.SEARCH_SHOTS, name + ".png") });
const share = (tab, list) => tab.evaluate((list) => window.share(list), list);
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );

async function app(viewport, query) {
  const tab = await open(viewport);
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.share);
  await share(tab, PAGES);
  return tab;
}

async function appOnPhone() {
  const tab = await app({ width: 375, height: 740 }, "?search");
  await tab.getByRole("heading", { name: "Updated since you read it" });
  await tab.getByRole("button", { name: "All 1 updated" }).waitFor();
  await shot(tab, "app-phone-home");
  await tab.getByLabel("Search everything shared").pressSequentially("lamp");
  await tab.getByRole("heading", { name: "What do we know?" }).waitFor();
  const hits = tab.getByRole("list", { name: "Matches in the text" });
  await hits.getByRole("button").first().waitFor();
  // One is listed by its name already, and one is not shared any more.
  assert.equal(await hits.getByRole("button").count(), 1);
  assert.equal(await hits.locator("mark").textContent(), "lamp");
  assert.deepEqual(await tab.evaluate(() => window.asked), ["lamp"]);
  await fits(tab);
  await shot(tab, "app-phone-search");
  await hits.getByRole("button").click();
  await tab.getByText("What the party knows.").waitFor();
  // Back in the list: the same words, the same matches, one mark less.
  await tab.getByRole("button", { name: "What do we know?" }).click();
  await hits.getByRole("button").first().waitFor();
  await tab.getByRole("button", { name: "Clear search" }).click();
  assert.equal(await tab.getByText("Updated").count(), 0);
  await tab.close();

  const old = await app({ width: 375, height: 740 }, "");
  await old.getByLabel("Search names and tags").pressSequentially("lamp");
  await old.getByRole("button", { name: /Lamp Street/ }).waitFor();
  await old.waitForTimeout(600);
  // The turn banner keeps an empty one for screen readers.
  const said = await old.getByRole("status").allTextContents();
  assert.equal(said.join(""), "");
  assert.deepEqual(await old.evaluate(() => window.asked), []);
  await old.close();
}

/** Every new control, reached with a remote's arrows. */
async function appOnTv() {
  const tab = await app({ width: 1280, height: 720 }, "?tv&search");
  const focused = () =>
    tab.evaluate(
      () =>
        document.activeElement.textContent.trim() ||
        document.activeElement.getAttribute("aria-label"),
    );
  async function press(key, until, limit = 12) {
    for (let i = 0; i < limit; i++) {
      await tab.keyboard.press(key);
      if (until.test(await focused())) return;
    }
    assert.fail(`${key} never reached ${until}, only ${await focused()}`);
  }
  await tab.getByRole("button", { name: /What do we know\?/ }).focus();
  await tab.keyboard.press("Enter");
  await tab.keyboard.press("ArrowRight");
  await press("ArrowUp", /^Everything/);
  await press("ArrowDown", /^Updated\s*1$/);
  await tab.keyboard.press("Enter");
  await press("ArrowRight", /Salt Guild/, 1);
  await shot(tab, "app-tv-updated");
  await tab.keyboard.press("Enter");
  await tab.getByRole("button", { name: /^Updated\s*0$/ }).waitFor();
  assert.match(await focused(), /Salt Guild/);
  await press("ArrowLeft", /^(Everything|New|Updated|Factions)/);
  await press("ArrowUp", /^Everything/);
  await tab.keyboard.press("Enter");

  await press("ArrowRight", /Ash Rowan/, 1);
  await press("ArrowUp", /^Note$/, 1);
  await press("ArrowLeft", /Search names and text/, 1);
  await tab.keyboard.type("lamp");
  const hits = tab.getByRole("list", { name: "Matches in the text" });
  await hits.getByRole("button").first().waitFor();
  await press("ArrowDown", /Lamp Street/, 2);
  await press("ArrowDown", /Salt Guild/, 1);
  await shot(tab, "app-tv-search");
  await tab.keyboard.press("Enter");
  await tab.getByText("What the party knows.").waitFor();
  assert.match(await focused(), /Salt Guild/);
  await press("ArrowUp", /Lamp Street/, 1);
  await tab.close();
}

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

async function phonePage(searchV1) {
  const tab = await open({ width: 375, height: 740 });
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    sessionStorage.setItem("cf.playerId", "tam");
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve) => waiting.push(resolve));
    window.share = (upserts, reset = true, removed = []) => {
      const versions = Object.fromEntries(
        upserts.map((e) => [e.id, e.version]),
      );
      const delta = { reset, removed, upserts, versions, scheme: 1 };
      const frame = { version: 1, gm: false, spotlightSeq: 0, delta };
      if (waiting.length) waiting.shift()(frame);
      else queue.push(frame);
    };
  });
  await tab.route("**/*", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: file("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (/^\/(read-marks|text-search)\.js$/.test(pathname))
      return js(file("src/lib" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: {
          name: "The Salt Road",
          liveProtocol: "table.ws.v1",
          ...(searchV1 && { searchV1 }),
        },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname === "/api/search") {
      // The words are in the body, never in the address.
      assert.equal(request.method(), "POST");
      assert.equal(new URL(request.url()).search, "");
      const { query } = request.postDataJSON();
      return route.fulfill({
        json: await tab.evaluate((q) => window.searchHost(q), query),
      });
    }
    const element = PAGES.find((e) => pathname === "/api/elements/" + e.id);
    if (element)
      return route.fulfill({
        json: { ...element, body: "What the party knows." },
      });
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  await share(tab, PAGES);
  return tab;
}

async function browserPage() {
  const tab = await phonePage(true);
  await tab.getByText("1 updated", { exact: true }).waitFor();
  assert.equal(await tab.locator("#list .updated").count(), 1);
  await shot(tab, "page-phone-updated");
  await tab.locator('#filters [data-filter="updated"]').click();
  await tab.locator("#list button").click();
  await tab.getByText("What the party knows.").waitFor();
  await tab.locator("#back").click();
  await tab.getByText("Nothing has changed since you read it.").waitFor();
  await tab.locator('#filters [data-filter=""]').click();
  assert.equal(
    await tab.locator('#filters [data-filter="updated"]').count(),
    0,
  );

  await tab.getByLabel("Search names and text").pressSequentially("lamp");
  const hits = tab.locator("#text-list button");
  await hits.first().waitFor();
  assert.equal(await hits.count(), 1);
  assert.equal(await tab.locator("#text-list mark").textContent(), "lamp");
  assert.equal(await tab.locator("#text-status").textContent(), "In the text");
  await fits(tab);
  await shot(tab, "page-phone-search");
  // Withdrawn while its excerpt is on screen.
  await tab.evaluate(() => window.share([], false, ["guild"]));
  await tab.waitForFunction(() => !document.querySelector("#text-list button"));
  await tab.getByLabel("Search names and text").fill("nonsense");
  await tab.getByText("No names or tags match.").waitFor();
  await tab.getByText("Nothing more in the text.").waitFor();
  await tab.close();

  const old = await phonePage(false);
  await old.getByLabel("Search names and tags").pressSequentially("lamp");
  await old.waitForTimeout(600);
  assert.ok(await old.locator("#text-status").isHidden());
  assert.deepEqual(await old.evaluate(() => window.asked), []);
  await old.close();
}

try {
  await browserPage();
  await appOnPhone();
  await appOnTv();
  assert.deepEqual(failures, []);
  console.log("Search and Updated marks passed in the app and the phone page.");
} finally {
  await browser.close();
}
