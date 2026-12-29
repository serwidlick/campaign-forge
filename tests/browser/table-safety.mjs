/* global document, history, process, sessionStorage, window */
// Pause, the agreed list and Ask the table in every client: the page the
// host serves to phones (under its content policy), the app on a phone and
// on a TV with a remote, and the GM's panel and notice. Set SAFETY_SHOTS to
// a folder to keep pictures of them.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const browser = await launchBrowser();
const failures = [];
async function open(viewport) {
  const tab = await browser.newPage({ viewport });
  tab.setDefaultTimeout(10000);
  tab.on("pageerror", (error) => failures.push(error.message));
  tab.on("console", (message) => {
    if (/Content Security Policy/.test(message.text()))
      failures.push(message.text());
  });
  return tab;
}
const shot = (tab, name) =>
  process.env.SAFETY_SHOTS &&
  tab.screenshot({ path: path.join(process.env.SAFETY_SHOTS, name + ".png") });

const calm = {
  pauseEnabled: true,
  pause: null,
  canPause: 3,
  listed: true,
  lines: ["Harm to children"],
  veils: ["Torture <b>x</b>"],
};
const stopped = { ...calm, pause: { id: "p1" } };
const first = {
  epoch: 1,
  you: "guest:tam",
  roster: [],
  delta: { reset: true, removed: [], upserts: [] },
  games: {
    rules: { enabled: true, games: [] },
    catalogue: [],
    rooms: [],
  },
  safetyRound: { open: null },
};
const frame = (tab, extra) =>
  tab.evaluate((extra) => window.frame(extra), extra);
const sent = (tab) => tab.evaluate(() => window.sent);
const focused = (tab) =>
  tab.evaluate(() => document.activeElement.textContent.trim());
const button = (tab, name) => tab.getByRole("button", { name, exact: true });
const dialog = (tab) => tab.locator("dialog.cfs-dialog");
const fits = async (tab) =>
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );

/** The pause arrives before the page has finished closing the dialog the
 *  presser answered: it must stay up, as on everybody else's screen. */
async function pauseAtOnce(tab) {
  await button(tab, "Pause").click();
  await tab.getByText("Pause the game for everyone?").waitFor();
  await tab.evaluate((safety) => {
    [...document.querySelectorAll("dialog.cfs-dialog button")].at(-1).click();
    window.frame({ safety });
  }, stopped);
  await tab.getByText(/Someone asked for a pause/).waitFor();
  await tab.waitForTimeout(400);
  assert.ok(await dialog(tab).isVisible(), "the pause closed by itself");
}

/** What every player's client does, whatever drew it. */
async function pauseWalk(tab, name) {
  await button(tab, "Pause").waitFor();
  await fits(tab);
  await shot(tab, name + "-ready");
  await button(tab, "Pause").click();
  await tab.getByText("Pause the game for everyone?").waitFor();
  assert.equal(await focused(tab), "Pause the game for everyone?");
  await tab.getByText("How private is this?").click();
  await tab.getByText(/can’t be completely anonymous/).waitFor();
  await shot(tab, name + "-confirm");
  assert.deepEqual(await sent(tab), []);
  await tab.keyboard.press("Escape");
  await dialog(tab).waitFor({ state: "hidden" });

  await button(tab, "Pause").click();
  await button(tab, "Pause for everyone").click();
  assert.deepEqual(await sent(tab), [{ t: "safetyPause", epoch: 1 }]);
  assert.ok(await dialog(tab).isHidden());
  await frame(tab, { safety: stopped });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  assert.equal(await focused(tab), "The table is paused.");
  await shot(tab, name + "-paused");
  // Typing on, or Enter by habit, answers nothing.
  await tab.keyboard.press("Enter");
  assert.ok(await dialog(tab).isVisible());
  await button(tab, "Keep reading").click();
  await tab.locator(".cfs-status").getByText("The table is paused.").waitFor();
  await shot(tab, name + "-strip");
  await button(tab, "Show message").click();
  await dialog(tab).waitFor();
  await frame(tab, { safety: calm });
  await dialog(tab).waitFor({ state: "hidden" });
  await tab.getByText(/The GM resumed the game/).waitFor();

  await button(tab, "Safety").click();
  await dialog(tab).getByText("Harm to children").waitFor();
  await dialog(tab).getByText("Torture <b>x</b>").waitFor();
  await shot(tab, name + "-list");
  await button(tab, "Close").click();

  // Nothing comes back: the spoken fallback, and nothing sent again.
  await button(tab, "Pause").click();
  await button(tab, "Pause for everyone").click();
  await tab.getByText(/We can’t tell whether the pause/).waitFor();
  await button(tab, "Close").click();
  assert.equal((await sent(tab)).length, 2);

  // A round, folded away and taken up again with its draft.
  await frame(tab, { safetyRound: { open: "r1" } });
  await tab.getByLabel("Entry 1").fill("Spiders");
  await shot(tab, name + "-ask");
  await frame(tab, { safety: stopped });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  await frame(tab, { safety: calm });
  assert.equal(await tab.getByLabel("Entry 1").inputValue(), "Spiders");
  await button(tab, "Later").click();
  await button(tab, "Answer the GM").click();
  await button(tab, "Send").click();
  const answer = (await sent(tab)).at(-1);
  assert.deepEqual(answer.entries, ["Spiders"]);
  await frame(tab, { safetyAcks: [{ submission: answer.submission }] });
  await tab.getByText(/in random order/).waitFor();
  await button(tab, "Close").click();
  assert.equal(await button(tab, "Answer the GM").count(), 0);

  await frame(tab, { safety: { ...calm, pauseEnabled: false } });
  await tab.getByText(/The GM has turned off the pause button/).waitFor();
  assert.equal(await button(tab, "Pause").count(), 0);
  await fits(tab);
  await frame(tab, { safety: calm });
  await pauseAtOnce(tab);
  await frame(tab, { safety: calm });
  await dialog(tab).waitFor({ state: "hidden" });
}

// Something of each kind to have open when the pause is needed.
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const assets = {
  "assets/coast.png": PIXEL,
  "assets/ledger.pdf": Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),
};
const shared = (id, name, type, extra) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version: "1",
  body: "",
  ...extra,
});
const PAGES = [
  shared("n1", "My clues", "note", { author: "Tam", body: "The bell." }),
  shared("ash", "Ash Rowan", "character", {
    role: "pc",
    sheet: {
      ...JSON.parse(file("tests/fixtures/phone-character.json")),
      owner: "Tam",
    },
  }),
  shared("coast", "The Coast", "map", {
    image: "assets/coast.png",
    width: 1600,
    height: 1200,
  }),
  shared("ledger", "Torn Ledger", "document", { file: "assets/ledger.pdf" }),
];
const withPages = {
  ...first,
  safety: calm,
  delta: { reset: true, removed: [], upserts: PAGES },
};

/** Two taps from wherever the player is to a pause for everyone. */
async function twoTaps(tab, place) {
  const before = (await sent(tab)).filter((c) => c.t === "safetyPause").length;
  // Each click fails if anything lies over its button.
  await button(tab, "Pause").click({ timeout: 3000 });
  await button(tab, "Pause for everyone").click({ timeout: 3000 });
  const after = (await sent(tab)).filter((c) => c.t === "safetyPause").length;
  assert.equal(after, before + 1, `no pause from ${place}`);
  await frame(tab, { safety: stopped });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  await frame(tab, { safety: calm });
  await dialog(tab).waitFor({ state: "hidden" });
}

/** An edit the host hasn't got outlives a pause that comes and goes, and
 *  is saved with whatever is typed next. `refuse` cuts off saving. */
async function draftSurvives(tab, field, typed, more, refuse, saves) {
  await refuse(true);
  await field.fill(typed);
  const active = () =>
    field.evaluate((node) => node === document.activeElement);
  assert.ok(await active());
  await frame(tab, { safety: stopped });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  assert.ok(!(await active()), "the field kept the keyboard");
  // Long enough for the autosave to have been tried, and refused.
  await tab.waitForTimeout(1200);
  assert.equal(await field.inputValue(), typed);
  assert.equal((await saves()).length, 0);
  await frame(tab, { safety: calm });
  await dialog(tab).waitFor({ state: "hidden" });
  assert.equal(await field.inputValue(), typed);
  assert.ok(await active(), "the pause lost the player's place");
  await refuse(false);
  await field.fill(more);
  for (let i = 0; !(await saves()).length && i < 50; i++)
    await tab.waitForTimeout(100);
  const [save] = await saves();
  assert.ok(JSON.stringify(save).includes(JSON.stringify(more).slice(1, -1)));
}

/** The host's side of the phone page's saves. */
const phoneHost = { refuse: false, saves: [] };
function answerPage(route, pathname) {
  const id = pathname.split("/")[3];
  const page = PAGES.find((e) => e.id === id);
  const method = route.request().method();
  if (pathname.startsWith("/api/assets/")) {
    const body = assets[decodeURIComponent(pathname.slice(12))];
    return body && route.fulfill({ body: Buffer.from(body, "base64") });
  }
  if (!page || !/^\/api\/(elements|notes)\//.test(pathname)) return;
  if (method === "GET") return route.fulfill({ json: page });
  if (phoneHost.refuse) return route.abort("internetdisconnected");
  const input = route.request().postDataJSON();
  phoneHost.saves.push({ id, input });
  return route.fulfill({ json: { ...page, ...input, version: "2" } });
}

async function openPhonePage() {
  const tab = await open({ width: 360, height: 740 });
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
    window.sent = [];
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    window.frame = (extra) => {
      const frame = { version: 1, gm: false, spotlightSeq: 0, ...extra };
      if (waiting.length) waiting.shift().resolve(frame);
      else queue.push(frame);
    };
    window.drop = () => waiting.shift().reject(Error("offline"));
  });
  const html = file("src-tauri/web/player.html").replaceAll("\r\n", "\n");
  // The policy the host sends (`page_csp` in server.rs).
  const hashes = (tag) =>
    [...html.matchAll(new RegExp(`<${tag}>([^]*?)</${tag}>`, "g"))]
      .map(
        ([, text]) =>
          ` 'sha256-${createHash("sha256").update(text).digest("base64")}'`,
      )
      .join("");
  const policy =
    `default-src 'self'; script-src 'self'${hashes("script")}; ` +
    `style-src 'self'${hashes("style")}; img-src 'self' blob: data:; ` +
    "connect-src 'self'; frame-src 'self' blob:; object-src 'self' blob:; " +
    "base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
  await tab.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    if (pathname === "/")
      return route.fulfill({
        body: html,
        contentType: "text/html",
        headers: { "Content-Security-Policy": policy },
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next,
          send: (c) => (window.sent.push(c), true) });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (/^\/[\w/-]+\.(js|css)$/.test(pathname)) {
      const name = "src/lib" + pathname;
      if (existsSync(new URL("../../" + name, import.meta.url)))
        return route.fulfill({
          body: file(name),
          contentType: pathname.endsWith("css")
            ? "text/css"
            : "text/javascript",
        });
    }
    return answerPage(route, pathname) ?? route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  return tab;
}

/** The roster bubbles and the theme menu keep clear of the whole bar, with
 *  the row Safety and Pause add to it. */
async function belowTheBar(tab) {
  await tab.locator("header.bar .theme-btn").click();
  const { bar, inset, menu } = await tab.evaluate(() => ({
    bar: document.querySelector("header.bar").getBoundingClientRect().bottom,
    inset: parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--table-presence-inset-top",
      ),
    ),
    menu: document.querySelector("#theme-menu").getBoundingClientRect().top,
  }));
  assert.ok(bar > 60, "the bar has no second row to clear");
  assert.ok(inset >= bar - 1, `bubbles may cover Pause: ${inset} < ${bar}`);
  assert.ok(menu >= bar - 1, `the theme menu covers the bar: ${menu}`);
  await tab.keyboard.press("Escape");
}

async function phonePage() {
  const tab = await openPhonePage();
  // An older host sends no safety frame: no bar.
  await frame(tab, first);
  await tab.locator("#games-btn").waitFor();
  assert.equal(await tab.locator("table-safety").count(), 0);
  await frame(tab, { safety: calm });
  await pauseWalk(tab, "page");
  await belowTheBar(tab);

  // From the games, and with the connection gone.
  await tab.locator("#games-btn").click();
  await button(tab, "Pause").click();
  await tab.getByText("Pause the game for everyone?").waitFor();
  await tab.evaluate(() => window.drop());
  await tab.getByText(/Not connected to the table/).waitFor();
  await button(tab, "Close").click();
  await tab.locator("#leave").click();
  assert.equal(await tab.locator("table-safety").count(), 0);
  await tab.close();
}

/** The phone page has no plugins. It shows a PDF in a tab of the browser's
 *  own, where nothing of the page is in reach; up to there Pause is. */
async function phonePageAnywhere() {
  const tab = await openPhonePage();
  await frame(tab, withPages);
  await button(tab, "Pause").waitFor();
  const openPage = async (name) => {
    if (await tab.locator("#back").isVisible())
      await tab.locator("#back").click();
    await tab.locator("#list button").filter({ hasText: name }).click();
    await tab.locator("#reader h1").getByText(name).waitFor();
  };
  const refuse = async (on) => void (phoneHost.refuse = on);
  const saves = async () => phoneHost.saves;

  await openPage("My clues");
  const note = tab.getByLabel("Note", { exact: true });
  await draftSurvives(tab, note, "Half a th", "Half a thought", refuse, saves);
  await twoTaps(tab, "a note");
  phoneHost.saves = [];
  await openPage("Ash Rowan");
  const hp = tab.locator('[data-key="hp.current"]');
  await draftSurvives(tab, hp, "41", "42", refuse, saves);
  // Far down the sheet, the header is still there.
  await tab.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await twoTaps(tab, "the end of a sheet");
  await openPage("The Coast");
  await tab.locator(".map img").waitFor();
  await twoTaps(tab, "a map");
  await openPage("Torn Ledger");
  await tab.getByText("Open the PDF").waitFor();
  await twoTaps(tab, "a PDF's page");
  await tab.close();
}

async function appAnywhere() {
  for (const width of [375, 1280]) {
    const tab = await app({ width, height: 740 }, "");
    await tab.evaluate(
      ([pages, assets]) => Object.assign(window, { pages, assets }),
      [PAGES, assets],
    );
    await frame(tab, {
      ...withPages,
      plugins: [{ id: "dice-tray", name: "Dice tray" }],
    });
    await button(tab, "Pause").waitFor();
    const reader = tab.getByRole("main", { name: "Shared element reader" });
    const openPage = async (name) => {
      await tab
        .getByRole("navigation", { name: "Player areas" })
        .getByRole("button", { name: /Known|What do we know/ })
        .click();
      await tab.locator("ul > li > button").filter({ hasText: name }).click();
      await reader.getByRole("heading", { name, level: 2 }).waitFor();
    };
    const refuse = (on) => tab.evaluate((on) => (window.refuse = on), on);
    const saves = () => tab.evaluate(() => window.saves);

    await openPage("My clues");
    const note = tab.getByLabel("Note", { exact: true });
    await draftSurvives(
      tab,
      note,
      "Half a th",
      "Half a thought",
      refuse,
      saves,
    );
    await twoTaps(tab, "a note");
    await tab.evaluate(() => (window.saves = []));
    await openPage("Ash Rowan");
    const hp = tab.getByLabel("Current hit points");
    await draftSurvives(tab, hp, "41", "42", refuse, saves);
    await twoTaps(tab, "a sheet");
    await openPage("The Coast");
    await reader.locator(".leaflet-container").waitFor();
    await twoTaps(tab, "a map");
    await openPage("Torn Ledger");
    await reader.locator("iframe").waitFor();
    await twoTaps(tab, "a PDF");
    await tab.getByRole("button", { name: "Full screen" }).click();
    await tab.getByText("Exit full screen").waitFor();
    await twoTaps(tab, "a PDF over the whole window");
    await shot(tab, `app-pdf-${width}`);
    await tab.getByText("Exit full screen").click();
    await button(tab, "Dice tray").click();
    await tab.getByText("Back to the table").waitFor();
    await twoTaps(tab, "a plugin");
    await tab.getByText("Back to the table").waitFor();
    await tab.close();
  }
}

async function app(viewport, query) {
  const tab = await open(viewport);
  await mount(tab, "tests/browser/table-safety-fixture.jsx", {
    // The harness serves one stylesheet, the app's own.
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default "/table-safety.css"',
  });
  await tab.route("**/table-safety.css", (route) =>
    route.fulfill({
      body: file("src/lib/table-safety.css"),
      contentType: "text/css",
    }),
  );
  await tab.goto(origin + "/" + query);
  await tab.waitForFunction(() => window.sent);
  return tab;
}

async function appOnPhone() {
  const tab = await app({ width: 375, height: 740 }, "");
  await frame(tab, { ...first, safety: calm });
  await pauseWalk(tab, "app-phone");
  await tab.close();
}

/** Pause within reach of a remote's arrows, over the games too. */
async function appOnTv() {
  const tab = await app({ width: 1280, height: 720 }, "?tv");
  await frame(tab, { ...first, safety: calm });
  await button(tab, "Pause").waitFor();
  const press = async (key, until, limit = 12) => {
    for (let i = 0; i < limit; i++) {
      await tab.keyboard.press(key);
      if (until.test(await focused(tab))) return;
    }
    assert.fail(`${key} never reached ${until}, only ${await focused(tab)}`);
  };
  await button(tab, "Games").click();
  await tab.getByText("Back to the table").waitFor();
  await button(tab, "Back to the table").focus();
  await press("ArrowUp", /^(Safety|Pause)$/);
  await press("ArrowRight", /^Pause$/, 2);
  await tab.keyboard.press("Enter");
  await tab.getByText("Pause the game for everyone?").waitFor();
  // Enter again, by a heavy thumb, does nothing: the heading has focus.
  await tab.keyboard.press("Enter");
  assert.deepEqual(await sent(tab), []);
  await press("ArrowDown", /How private/, 3);
  await press("ArrowDown", /^(Cancel|Pause for everyone)$/, 3);
  await press("ArrowRight", /^Pause for everyone$/, 2);
  await shot(tab, "app-tv-confirm");
  await tab.keyboard.press("Enter");
  assert.equal((await sent(tab)).length, 1);
  await frame(tab, { safety: stopped });
  await tab.getByText(/Someone asked for a pause/).waitFor();
  await press("ArrowDown", /^Keep reading$/, 2);
  await tab.keyboard.press("Enter");
  await dialog(tab).waitFor({ state: "hidden" });
  // The games are still open, and the arrows still work there.
  await tab.getByText("Back to the table").waitFor();
  await tab.close();
}

const withStash = {
  ...withPages,
  plugins: [{ id: "party-stash", name: "Party stash" }],
  stash: {
    open: true,
    entries: [{ id: "00000001", name: "Tarnished ring", qty: 1 }],
  },
};

const withBoth = {
  ...withStash,
  plugins: [...withStash.plugins, { id: "theories", name: "Theories" }],
  theories: {
    view: "seat",
    rev: 1,
    id: "board",
    readOnly: false,
    cards: [{ id: "c1", text: "The mayor lies", x: 5000, y: 5000, by: "Bo" }],
    threads: [],
  },
};

/** The theory board and the stash take turns, both under Pause. */
async function pauseOverTheories() {
  const page = await openPhonePage();
  await frame(page, withBoth);
  const view = (name) => page.locator(name + "-view");
  await button(page, "Theories").click();
  await view("#theories").getByText("The mayor lies").first().waitFor();
  await twoTaps(page, "the phone page's theories");
  for (const [open, shown, hidden] of [
    ["Party stash", "#stash", "#theories"],
    ["Theories", "#theories", "#stash"],
  ]) {
    await button(page, open).click();
    await view(shown).waitFor();
    assert.ok(await view(hidden).isHidden(), "Two views at once");
    assert.ok(await page.locator("#list-view").isHidden());
  }
  await fits(page);
  await shot(page, "page-theories");
  await page.locator("#theories-back").click();
  await page.locator("#list-view").waitFor();
  assert.ok(await view("#stash").isHidden());
  await page.close();

  for (const [width, query] of [
    [375, ""],
    [1280, "?tv"],
  ]) {
    const tab = await app({ width, height: 740 }, query);
    await tab.evaluate(() => {
      window.campaignForgeDisplay = { postMessage() {}, onmessage: null };
    });
    await frame(tab, withBoth);
    const board = tab.getByRole("region", { name: "Theories" });
    const theories = tab.getByRole("button", { name: /^(Open )?theories$/i });
    // From one to the other, each with its own hold on Android's Back.
    await button(tab, "Party stash").click();
    await tab.getByText("Tarnished ring").waitFor();
    await tab.evaluate(() => window.campaignForgeDisplay.onmessage());
    await theories.first().click();
    await board.waitFor();
    await twoTaps(tab, "the theories");
    await shot(tab, "app-theories-" + width);
    for (const back of [
      () => tab.keyboard.press("Escape"),
      () => tab.evaluate(() => window.campaignForgeDisplay.onmessage()),
    ]) {
      await button(tab, "Pause").click();
      await dialog(tab).waitFor();
      await back();
      await dialog(tab).waitFor({ state: "hidden" });
      await tab.waitForTimeout(200);
      assert.ok(await board.isVisible(), "Back closed the board as well");
      await back();
      await board.waitFor({ state: "detached" });
      await theories.first().click();
      await board.waitFor();
    }
    await tab.close();
  }
}

/** The party stash fills the screen, and Pause stays above it. */
async function pauseOverStash() {
  const page = await openPhonePage();
  await frame(page, withStash);
  await button(page, "Party stash").click();
  await page.getByText("Tarnished ring").waitFor();
  await fits(page);
  await twoTaps(page, "the phone page's stash");
  await shot(page, "page-stash");
  await page.getByText("Tarnished ring").waitFor();
  await page.close();

  for (const [width, query] of [
    [375, ""],
    [1280, "?tv"],
  ]) {
    const tab = await app({ width, height: 740 }, query);
    await tab.evaluate(() => {
      // Android hands Back to the page as a message while this is listening.
      window.campaignForgeDisplay = { postMessage() {}, onmessage: null };
    });
    await frame(tab, withStash);
    await button(tab, "Party stash").click();
    const ring = tab.getByText("Tarnished ring");
    await ring.waitFor();
    await twoTaps(tab, "the stash");
    await shot(tab, "app-stash-" + width);
    for (const back of [
      () => tab.keyboard.press("Escape"),
      () => tab.evaluate(() => window.campaignForgeDisplay.onmessage()),
    ]) {
      await button(tab, "Pause").click();
      await dialog(tab).waitFor();
      await back();
      await dialog(tab).waitFor({ state: "hidden" });
      await tab.waitForTimeout(200);
      assert.ok(await ring.isVisible(), "Back closed the stash as well");
      await back();
      await ring.waitFor({ state: "detached" });
      await button(tab, "Party stash").click();
      await ring.waitFor();
    }
    await tab.close();
  }
}

/** Back closes a dialog, and leaves the page where it was. */
async function backCloses() {
  const tab = await app({ width: 375, height: 740 }, "");
  await frame(tab, { ...first, safety: calm });
  await button(tab, "Pause").waitFor();
  const depth = await tab.evaluate(() => {
    document.querySelector("table-safety").back = true;
    return history.length;
  });
  await button(tab, "Pause").click();
  await tab.getByText("Pause the game for everyone?").waitFor();
  assert.equal(await tab.evaluate(() => history.length), depth + 1);
  await tab.evaluate(() => history.back());
  await dialog(tab).waitFor({ state: "hidden" });
  // Closed by its button, the entry goes too.
  await button(tab, "Pause").click();
  await button(tab, "Cancel").click();
  await tab.waitForFunction(() => !history.state?.cfSafety);
  await pauseAtOnce(tab);
  await tab.evaluate(() => history.back());
  await dialog(tab).waitFor({ state: "hidden" });
  await tab.close();
}

async function gmWindow() {
  const tab = await app({ width: 1280, height: 900 }, "?gm");
  await tab.getByText("Harm to children").waitFor();
  await tab.getByText(/1 entry in campaign.json can’t be read/).waitFor();
  await tab.getByText("Bo’s app needs an update to show pauses.").waitFor();
  await tab.getByLabel("New entry in Veils").fill("Torture");
  await tab.keyboard.press("Enter");
  await tab.locator("li").getByText("Torture").waitFor();
  assert.equal(await tab.getByLabel("New entry in Veils").inputValue(), "");
  // A refusal keeps what was typed.
  await tab.getByLabel("New entry in Lines").fill("refused");
  await tab.keyboard.press("Enter");
  await tab.getByText("That list is full.").waitFor();
  assert.equal(
    await tab.getByLabel("New entry in Lines").inputValue(),
    "refused",
  );
  await button(tab, "Move Harm to children to Veils").click();
  await button(tab, "Move Harm to children to Lines").waitFor();
  await button(tab, "Ask the table").click();
  const host = (over) =>
    tab.evaluate(
      (over) =>
        window.host({
          pause: null,
          canPause: 3,
          round: null,
          review: [],
          ...over,
        }),
      over,
    );
  await host({ round: "r1" });
  await tab.getByText("A round is open.").waitFor();
  await shot(tab, "gm-panel");
  await button(tab, "Close round").click();
  await host({ review: [{ id: "e1", text: "Spiders" }] });
  await tab.getByLabel("Suggested entry").fill("Giant spiders");
  await button(tab, "Add to Lines").click();
  assert.deepEqual((await sent(tab)).at(-1), {
    do: "accept",
    campaignId: "c",
    id: "e1",
    list: "lines",
    text: "Giant spiders",
  });
  await button(tab, "Pause the table").click();
  assert.equal((await sent(tab)).at(-1), "pause");
  await host({ pause: { id: "p1" } });
  await tab.getByText(/Please don’t ask who it was/).waitFor();
  await shot(tab, "gm-paused");
  await button(tab, "Blank all screens").click();
  await tab.waitForFunction(() =>
    window.sent.some((c) => c[0] === "screen" && c[1] === "blank"),
  );
  await tab.getByText(/stays blank until you show something/).waitFor();
  // Nothing plays, so there is nothing to stop; then something does.
  assert.ok(await button(tab, "Stop all audio").isDisabled());
  await tab.evaluate(() => (window.playing = { id: "s1" }));
  await button(tab, "Stop all audio").click();
  await tab.waitForFunction(() =>
    window.sent.some((c) => c[0] === "screen" && c[1] === "stopAudio"),
  );
  const stops = (await sent(tab)).filter((c) => c[1] === "stopAudio");
  assert.deepEqual(
    stops.map((c) => c[2]),
    [{ action: "stopAudio", epoch: "e1", target: 0 }],
  );
  await button(tab, "Keep working").click();
  await button(tab, "Show message").click();
  await button(tab, "Resume").click();
  const calls = await sent(tab);
  assert.ok(calls.some((c) => c[0] === "resume" && c[1] === "p1"));
  await host({});
  await tab.getByText(/Please don’t ask who it was/).waitFor({
    state: "detached",
  });
  await tab.close();
}

try {
  for (const walk of [
    phonePage,
    phonePageAnywhere,
    appOnPhone,
    appAnywhere,
    appOnTv,
    backCloses,
    pauseOverStash,
    pauseOverTheories,
    gmWindow,
  ]) {
    await walk();
    process.stdout.write(walk.name + " passed\n");
  }
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
