/* global console, document, process, sessionStorage, localStorage, window */
// The New marks in both player clients, with their real pages, storage and
// layout: the app at a joined table (a phone, and a TV with a remote) and
// the page the host serves to phones. Set MARKS_SHOTS to a folder to keep
// pictures of them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const page = (id, name, type = "location", extra = {}) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version: "1",
  ...extra,
});
const OLD = [page("ash", "Ash Rowan", "character", { role: "npc" })];
const AWAY = [
  ...OLD,
  page("guild", "Salt Guild", "faction"),
  page("coast", "The Coast", "map"),
  page("ledger", "Torn Ledger", "document"),
  page("mine", "My own note", "note", { author: "tam" }),
];
const READ = JSON.stringify({ version: 1, read: ["ash"] });

const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  return tab;
}
const shot = (tab, name) =>
  process.env.MARKS_SHOTS &&
  tab.screenshot({ path: path.join(process.env.MARKS_SHOTS, name + ".png") });
const share = (tab, list) => tab.evaluate((list) => window.share(list), list);
const stored = (tab) =>
  tab.evaluate(
    () => JSON.parse(localStorage.getItem("cf.read.player:tam"))?.read,
  );
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );

async function app(viewport, query = "") {
  const tab = await open(viewport);
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    // The harness serves one stylesheet, the app's own.
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.addInitScript((read) => {
    if (!localStorage.getItem("cf.read.player:tam"))
      localStorage.setItem("cf.read.player:tam", read);
  }, READ);
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.share);
  await share(tab, AWAY);
  return tab;
}

async function appOnPhone() {
  const tab = await app({ width: 375, height: 740 });
  const tabs = tab.getByRole("navigation", { name: "Player areas" });
  await tab.getByRole("heading", { name: "New to you" }).waitFor();
  await tabs.getByRole("button", { name: /Known.*3\s*new/ }).waitFor();
  await fits(tab);
  await shot(tab, "app-phone-home");
  await tab.getByRole("button", { name: "All 3 new" }).click();
  await tab.getByRole("heading", { name: "What do we know?" }).waitFor();
  const rows = tab.locator("ul > li > button");
  assert.equal(await rows.count(), 3);
  await fits(tab);
  await shot(tab, "app-phone-new");
  await rows.filter({ hasText: "Salt Guild" }).click();
  await tab.getByText("What the party knows.").waitFor();
  await tab.getByRole("button", { name: "What do we know?" }).click();
  assert.equal(await rows.count(), 2);
  assert.deepEqual(await stored(tab), ["ash", "guild"]);

  // The connection drops, and the map with it. It comes back as it was.
  await tab.evaluate(() => window.drop());
  await tab.getByText(/Trying to reconnect/).waitFor();
  assert.equal(await rows.count(), 1);
  await share(tab, AWAY);
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);

  await tab.getByRole("button", { name: "Mark all as read" }).click();
  await tab.getByText(/Nothing new\./).waitFor();
  assert.match(
    await tab.evaluate(() => document.activeElement.textContent),
    /^New\s*0$/,
  );
  await tabs.getByRole("button", { name: "Home" }).click();
  await tab.getByRole("heading", { name: "Shared with you" }).waitFor();
  await tab.close();
}

/** Every new control, reached from the rail with a remote's arrows. */
async function appOnTv() {
  const tab = await app({ width: 1280, height: 720 }, "?tv");
  await tab.getByRole("heading", { name: "New to you" }).waitFor();
  const focused = () =>
    tab.evaluate(() => document.activeElement.textContent.trim());
  async function press(key, until, limit = 12) {
    for (let i = 0; i < limit; i++) {
      await tab.keyboard.press(key);
      if (until.test(await focused())) return;
    }
    assert.fail(`${key} never reached ${until}, only ${await focused()}`);
  }
  await tab.getByRole("button", { name: /What do we know\?/ }).focus();
  await tab.keyboard.press("Enter");
  // Into the kinds, whichever one is level with the rail.
  await tab.keyboard.press("ArrowRight");
  await press("ArrowUp", /^Everything/);
  await press("ArrowDown", /^New\s*3$/, 1);
  await tab.keyboard.press("Enter");
  await shot(tab, "app-tv-new");
  await press("ArrowRight", /Torn Ledger/, 1);
  await press("ArrowUp", /^Mark all as read$/);
  await press("ArrowDown", /Torn Ledger/);
  await press("ArrowDown", /Salt Guild/, 1);
  await press("ArrowDown", /The Coast/, 1);
  // Reading a row must not take it, and the focus, off the list.
  await tab.keyboard.press("Enter");
  await tab.getByText("What the party knows.").waitFor();
  await tab.getByRole("button", { name: /^New\s*2$/ }).waitFor();
  assert.match(await focused(), /The Coast/);
  await press("ArrowUp", /^Mark all as read$/);
  await tab.keyboard.press("Enter");
  await tab.getByRole("button", { name: /^New\s*0$/ }).waitFor();
  assert.match(await focused(), /^New\s*0$/);
  await tab.close();
}

const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");

async function phonePage({
  blocked = false,
  playerId = "tam",
  records = { "cf.read.player:tam": READ },
} = {}) {
  const tab = await open({ width: 375, height: 740 });
  await tab.addInitScript(
    ([records, blocked, playerId]) => {
      sessionStorage.setItem("cf.token", "seat");
      sessionStorage.setItem("cf.name", "Tam");
      if (playerId) sessionStorage.setItem("cf.playerId", playerId);
      if (blocked)
        Object.defineProperty(window, "localStorage", {
          get() {
            throw Error("SecurityError");
          },
        });
      else
        for (const [key, value] of Object.entries(records))
          if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      // Frames the test sends, held until the page asks for them.
      const queue = [];
      const waiting = [];
      window.next = () =>
        queue.length
          ? Promise.resolve(queue.shift())
          : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
      window.share = (upserts, reset = true, extra = {}) => {
        const frame = {
          version: 1,
          gm: false,
          spotlightSeq: 0,
          delta: { reset, removed: [], upserts },
          ...extra,
        };
        if (waiting.length) waiting.shift().resolve(frame);
        else queue.push(frame);
      };
      window.drop = () => waiting.shift().reject(Error("offline"));
    },
    [records, blocked, playerId],
  );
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
    if (/^\/(read-marks|theories\/(board|page))\.js$/.test(pathname))
      return js(file("src/lib" + pathname));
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
    const element = AWAY.find((e) => pathname === "/api/elements/" + e.id);
    if (element)
      return route.fulfill({
        json: { ...element, body: "What the party knows." },
      });
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  return tab;
}

async function browserPage() {
  const tab = await phonePage();
  await share(tab, AWAY);
  const rows = tab.locator("#list button");
  const marked = rows.filter({ has: tab.locator(".new-dot") });
  await tab.getByText("3 new", { exact: true }).waitFor();
  assert.equal(await marked.count(), 3);
  assert.equal(
    await rows.filter({ hasText: "My own note" }).locator(".new-dot").count(),
    0,
  );
  await fits(tab);
  await shot(tab, "page-phone");
  const filter = tab.locator('#filters [data-filter="new"]');
  await filter.focus();
  await tab.keyboard.press("Enter");
  assert.equal(await rows.count(), 3);
  assert.equal(await filter.getAttribute("aria-pressed"), "true");
  assert.equal(
    await tab.evaluate(() => document.activeElement.dataset.filter),
    "new",
  );
  await rows.filter({ hasText: "Salt Guild" }).click();
  await tab.getByText("What the party knows.").waitFor();
  await tab.locator("#back").click();
  assert.equal(await rows.count(), 2);

  await tab.evaluate(() => window.drop());
  await tab.getByText(/Lost the GM/).waitFor();
  assert.equal(await rows.count(), 1);
  await share(tab, AWAY);
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);

  // Sharing one more while seated marks it; the rest clear together.
  await tab.evaluate(
    (e) => window.share([e], false),
    page("dell", "Dell", "location"),
  );
  await tab.getByText("3 new", { exact: true }).waitFor();
  await tab.getByRole("button", { name: "Mark all as read" }).click();
  await tab.getByText(/Nothing new\./).waitFor();
  assert.equal(
    await tab.evaluate(() => document.activeElement.dataset.filter),
    "new",
  );
  assert.deepEqual(
    new Set(await stored(tab)),
    new Set(["ash", "guild", "coast", "ledger", "dell"]),
  );
  await tab.close();

  const without = await phonePage({ blocked: true });
  await share(without, AWAY);
  await without.locator("#list button").first().waitFor();
  assert.equal(await without.locator(".new-dot").count(), 0);
  assert.equal(await without.locator('[data-filter="new"]').count(), 0);
  assert.ok(await without.locator("#mark-read").isHidden());
  await without.close();
}

/** A page that changes under the theory board is not read until the board
 *  is closed. */
async function updateUnderTheBoard() {
  const tab = await phonePage();
  const guild = AWAY[1];
  const send = (version, reset) =>
    tab.evaluate(
      ([list, delta, extra]) =>
        window.share([], false, {
          delta: { ...delta, removed: [], upserts: list },
          ...extra,
        }),
      [
        reset ? AWAY : [{ ...guild, version }],
        { reset, scheme: 1, versions: { guild: version } },
        reset && {
          plugins: [{ id: "theories", name: "Theories" }],
          theories: {
            ...{ view: "seat", rev: 1, id: "board", readOnly: false },
            ...{ cards: [], threads: [] },
          },
        },
      ],
    );
  const seen = () =>
    tab.evaluate(() => localStorage.getItem("cf.read.player:tam"));
  await send("1", true);
  await tab.locator("#list button", { hasText: "Salt Guild" }).click();
  await tab.getByText("What the party knows.").waitFor();
  const before = await seen();
  await tab.locator("#theories-btn").click();
  try {
    guild.version = "2";
    const fetched = tab.waitForResponse(/elements\/guild/);
    await send("2", false);
    await fetched;
    await tab.waitForTimeout(300);
    assert.ok(await tab.locator("#theories-view").isVisible());
    assert.equal(await seen(), before);
    await tab.locator("#theories-back").click();
    await tab.getByText("What the party knows.").waitFor();
    assert.notEqual(await seen(), before);
  } finally {
    guild.version = "1";
  }
  await tab.close();
}

/** First visits, and a guest who becomes a player here or while away. */
async function browserVisits() {
  const rows = (tab) => tab.locator("#list button");
  const dots = (tab) => tab.locator("#list .new-dot");
  const settled = async (tab, count) => {
    await rows(tab)
      .nth(count - 1)
      .waitFor();
    return dots(tab).count();
  };
  const reload = async (tab) => {
    await tab.reload();
    await tab.waitForFunction(() => window.share);
  };

  let tab = await phonePage({ records: {} });
  await share(tab, AWAY);
  assert.equal(await settled(tab, AWAY.length), 0);
  assert.equal((await stored(tab)).length, AWAY.length);
  await tab.close();

  // Nothing shared, then pages while the phone reloads: player and guest.
  for (const playerId of ["tam", null]) {
    tab = await phonePage({ records: {}, playerId });
    await share(tab, []);
    await tab.getByText("The GM has not shared anything yet.").waitFor();
    await tab.locator('#filters [data-filter="new"]').waitFor();
    await reload(tab);
    await share(tab, OLD);
    assert.equal(await settled(tab, 1), 1);
    await tab.close();
  }

  // Paired at the table, with a new name.
  const guest = { "cf.read.guest:Tam": READ };
  tab = await phonePage({ records: guest, playerId: null });
  await share(tab, AWAY.slice(0, 2));
  assert.equal(await settled(tab, 2), 1);
  await tab.evaluate(
    (list) =>
      window.share(list, true, { playerId: "tam", playerName: "Tamsin" }),
    AWAY.slice(0, 3),
  );
  assert.equal(await settled(tab, 3), 2);
  assert.deepEqual(await stored(tab), ["ash"]);
  await tab.close();

  // The GM gives the device to someone else: a first visit of their own.
  tab = await phonePage();
  await share(tab, AWAY);
  assert.equal(await settled(tab, AWAY.length), 3);
  await tab.evaluate(
    (list) => window.share(list, true, { playerId: "ada", playerName: "Ada" }),
    AWAY,
  );
  await tab.getByText("· Ada").waitFor();
  assert.equal(await settled(tab, AWAY.length), 0);
  await tab.close();

  // Paired while away: joins under the typed name, seated under the GM's.
  tab = await phonePage({ records: guest });
  await tab.route("**/api/join", (route) =>
    route.fulfill({
      json: {
        token: "again",
        name: "Tamsin",
        playerId: "tam",
        info: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      },
    }),
  );
  await tab.locator("#leave").click();
  await tab.locator("#name").fill("Tam");
  await tab.locator("#code").fill("123456");
  await tab.locator("#join-btn").click();
  await tab.getByText("Tamsin").waitFor();
  // The first seat's reader takes one frame and drops it.
  await share(tab, []);
  await share(tab, AWAY.slice(0, 2));
  assert.equal(await settled(tab, 2), 1);
  assert.deepEqual(await stored(tab), ["ash"]);
  await tab.close();
}

try {
  await browserPage();
  await browserVisits();
  await updateUnderTheBoard();
  await appOnPhone();
  await appOnTv();
  assert.deepEqual(failures, []);
  console.log("New marks passed in the app and on the phone page at 375px.");
} finally {
  await browser.close();
}
