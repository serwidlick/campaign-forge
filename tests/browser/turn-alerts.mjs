/* global console, document, getComputedStyle, navigator, sessionStorage, window */
// "You're up" and "you're next" in the page the host serves to phones, under
// its content policy, and in the app. Set TURN_SHOTS to a folder to keep
// pictures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const NAME = "Ash <b>Rowan</b>";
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
  shared("n1", "My clues", "note", {
    author: "Tam",
    body: "The bell rang twice.\n\n".repeat(60),
  }),
  shared("ash", NAME, "character", { role: "pc", sheet: { owner: "Tam" } }),
];
const row = (id, name, extra) => ({ id, name, initiative: null, ...extra });
const fight = (turn, round = 1) =>
  shared("gate", "At the gate", "encounter", {
    version: `${round}.${turn}`,
    status: "running",
    round,
    turn,
    combatants: [
      row("c1", "Goblin"),
      row("c2", "Wolf"),
      row("c3", NAME, { element: "ash" }),
    ],
  });
const calm = {
  pauseEnabled: true,
  pause: null,
  canPause: 3,
  listed: true,
  lines: [],
  veils: [],
};
const first = (turn) => ({
  epoch: 1,
  you: "guest:tam",
  roster: [],
  safety: calm,
  games: { rules: { enabled: true, games: [] }, catalogue: [], rooms: [] },
  delta: { reset: true, removed: [], upserts: [...PAGES, fight(turn)] },
});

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
  await tab.addInitScript(() => {
    window.buzzes = [];
    navigator.vibrate = (pattern) => window.buzzes.push(pattern);
  });
  return tab;
}
const shot = (tab, name) =>
  process.env.TURN_SHOTS &&
  tab.screenshot({ path: path.join(process.env.TURN_SHOTS, name + ".png") });
const frame = (tab, extra) =>
  tab.evaluate((extra) => window.frame(extra), extra);
const play = (tab, turn, round) =>
  frame(tab, {
    delta: { reset: false, removed: [], upserts: [fight(turn, round)] },
  });
const banner = (tab) => tab.locator(".cft-banner");
const says = (tab, text) =>
  tab.locator(".cft-open").getByText(text, { exact: true }).waitFor();
const UP = `You’re up, ${NAME}`;
const NEXT = `You’re next, ${NAME}`;
const TURN = [60, 90, 60];
const buzzes = async (tab) => {
  await tab.waitForTimeout(900);
  return tab.evaluate(() => window.buzzes.splice(0));
};

async function phonePage() {
  const tab = await open({ width: 360, height: 640 });
  await tab.addInitScript(() => {
    sessionStorage.setItem("cf.token", "seat");
    sessionStorage.setItem("cf.name", "Tam");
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
    "connect-src 'self'; base-uri 'self'; form-action 'self'";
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
        export const tableSocket = () =>
          ({ close() {}, next: window.next, send: () => true });`);
    if (pathname === "/api/table")
      return route.fulfill({
        json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
      });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    const page = [...PAGES, fight(2)].find((e) =>
      pathname.endsWith("/" + e.id),
    );
    if (page) return route.fulfill({ json: page });
    const name = "src/lib" + pathname;
    if (
      /^\/[\w/-]+\.(js|css)$/.test(pathname) &&
      existsSync(new URL("../../" + name, import.meta.url))
    )
      return route.fulfill({
        body: file(name),
        contentType: pathname.endsWith("css") ? "text/css" : "text/javascript",
      });
    return route.abort();
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  return tab;
}

async function app(width) {
  const tab = await open({ width, height: 740 });
  await mount(tab, "tests/browser/table-safety-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.sent);
  await tab.evaluate((pages) => (window.pages = pages), [...PAGES, fight(2)]);
  return tab;
}

/** What both clients do. `openNote` opens the player's note for writing;
 *  `inEncounter` waits for the encounter's page. */
async function walk(tab, name, { openNote, inEncounter }) {
  // Sitting down in the middle of a fight says so without a buzz.
  await frame(tab, first(1));
  await says(tab, NEXT);
  assert.deepEqual(await buzzes(tab), []);
  assert.equal(await tab.locator(".cft-slot b").count(), 0, "name as markup");
  await shot(tab, name + "-next");

  // Three rounds, while a note is being written.
  await play(tab, 0, 2);
  await banner(tab).waitFor({ state: "hidden" });
  await openNote();
  const field = tab.getByLabel("Note", { exact: true });
  await field.click();
  const place = async () => {
    const { x, y, width, height } = await field.boundingBox();
    const scroll = await field.evaluate((node) => node.scrollTop);
    return { x, y, width, height, scroll };
  };
  const writing = () =>
    field.evaluate((node) => node === document.activeElement);
  const before = await place();
  for (const round of [2, 3, 4]) {
    for (const [turn, text] of [
      [1, NEXT],
      [2, UP],
      [0, null],
    ]) {
      await play(tab, turn, turn === 0 ? round + 1 : round);
      if (text) await says(tab, text);
      else await banner(tab).waitFor({ state: "hidden" });
      assert.deepEqual(await place(), before, "the banner moved the note");
      assert.ok(await writing(), "the banner took the keyboard");
      assert.deepEqual(
        await buzzes(tab),
        text === UP ? [TURN] : text ? [[25]] : [],
      );
    }
  }
  await field.press("End");
  await field.pressSequentially("x");
  assert.match(await field.inputValue(), /x/);

  // Five quick clicks, ending on this player's turn: one buzz.
  for (const [turn, round] of [
    [1, 5],
    [2, 5],
    [0, 6],
    [1, 6],
    [2, 6],
  ])
    await play(tab, turn, round);
  await says(tab, UP);
  assert.deepEqual(await buzzes(tab), [TURN]);
  await shot(tab, name + "-typing");

  // Announced politely, and never the focus.
  const said = tab.locator(".cft-said");
  assert.equal(await said.getAttribute("role"), "status");
  assert.equal(await said.textContent(), UP);

  // A pause hides it, and nothing buzzes during it or after.
  await frame(tab, { safety: { ...calm, pause: { id: "p1" } } });
  await banner(tab).waitFor({ state: "hidden" });
  await play(tab, 1, 7);
  assert.deepEqual(await buzzes(tab), []);
  await frame(tab, { safety: calm });
  await says(tab, NEXT);
  assert.deepEqual(await buzzes(tab), []);

  // The cross, until the next change; then a tap opens the encounter.
  await tab.getByRole("button", { name: "Hide this alert" }).click();
  await banner(tab).waitFor({ state: "hidden" });
  // A hidden creature: nobody is up, whatever the order starts with.
  await play(tab, null, 7);
  assert.ok(await banner(tab).isHidden());
  await play(tab, 2, 7);
  await says(tab, UP);
  assert.deepEqual(await buzzes(tab), [TURN]);

  // Over the games too.
  await tab.getByRole("button", { name: "Games", exact: true }).click();
  await says(tab, UP);
  await shot(tab, name + "-games");
  await tab.locator(".cft-open").click();
  await inEncounter();
  await says(tab, UP);
  await shot(tab, name + "-up");
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );

  // Buzzing off, then alerts off; both are kept on the device.
  const bell = tab.getByRole("button", { name: "Turn alerts" });
  await bell.click();
  await shot(tab, name + "-settings");
  await tab.getByLabel(/Buzz this device/).uncheck();
  await tab.getByRole("button", { name: "Done" }).click();
  await play(tab, 1, 8);
  await says(tab, NEXT);
  assert.deepEqual(await buzzes(tab), []);
  await bell.click();
  await tab.getByLabel(/Tell me when/).uncheck();
  await banner(tab).waitFor({ state: "hidden" });
  await tab.getByLabel(/Tell me when/).check();
  await tab.getByLabel(/Buzz this device/).check();
  await tab.keyboard.press("Escape");
  await says(tab, NEXT);
  assert.deepEqual(await buzzes(tab), []);

  // Losing the host hides it. Coming back shows the turn without a buzz.
  await tab.evaluate(() => {
    window.buzzes.length = 0;
    window.drop();
  });
  await banner(tab).waitFor({ state: "hidden" });
  await frame(tab, first(2));
  await says(tab, UP);
  await tab.waitForTimeout(900);
  assert.ok(
    !(await tab.evaluate(() => window.buzzes)).some(
      (pattern) => String(pattern) === String(TURN),
    ),
    "reconnecting buzzed for the turn",
  );
  await tab.close();
}

async function onPhonePage() {
  const tab = await phonePage();
  await walk(tab, "page", {
    async openNote() {
      await tab.locator("#list button").filter({ hasText: "My clues" }).click();
      await tab.getByLabel("Note", { exact: true }).waitFor();
    },
    inEncounter: () =>
      tab.locator("#reader h1").getByText("At the gate").waitFor(),
  });
  // Far down a page it stays right under the bar.
  const again = await phonePage();
  await frame(again, first(0));
  await again.locator("#list button").filter({ hasText: "My clues" }).click();
  await again.getByLabel("Note", { exact: true }).waitFor();
  await again.evaluate(() => {
    document.querySelector("#reader").style.minHeight = "3000px";
    window.scrollTo(0, 900);
  });
  await play(again, 2);
  await says(again, UP);
  const { bar, top, covered } = await again.evaluate(() => {
    const node = document.querySelector(".cft-open");
    const { top, left } = node.getBoundingClientRect();
    return {
      bar: document.querySelector("header.bar").getBoundingClientRect().bottom,
      top,
      covered: document.elementFromPoint(left + 20, top + 20) !== node,
    };
  });
  assert.ok(Math.abs(bar - top) <= 2, `banner at ${top}, bar ends at ${bar}`);
  assert.ok(!covered, "something lies over the banner");
  await again.locator("#leave").click();
  assert.equal(await again.locator(".cft-slot, .cft-bell").count(), 0);
  await again.close();
}

async function inApp(width) {
  const tab = await app(width);
  await walk(tab, "app-" + width, {
    async openNote() {
      await tab
        .getByRole("navigation", { name: "Player areas" })
        .getByRole("button", { name: /Known|What do we know/ })
        .click();
      await tab
        .locator("ul > li > button")
        .filter({ hasText: "My clues" })
        .click();
      await tab.getByLabel("Note", { exact: true }).waitFor();
    },
    inEncounter: () =>
      tab.getByRole("heading", { name: "At the gate", level: 2 }).waitFor(),
  });
}

try {
  await Promise.all([onPhonePage(), inApp(375), inApp(1280)]);
  assert.deepEqual(failures, []);
  console.log("Turn alerts: the phone page and the app agree.");
} finally {
  await browser.close();
}
