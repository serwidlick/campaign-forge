/* global document, sessionStorage, window */
// The turn order of a shared encounter on the page the host serves to
// phones, under its content policy. Set TURN_SHOTS to a folder to keep
// pictures of it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "./harness.mjs";

const origin = "http://127.0.0.1";
const file = (name) =>
  readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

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
const row = (id, name, initiative, extra) => ({
  id,
  name,
  initiative,
  conditions: [],
  down: false,
  ...extra,
});
const HOSTILE = '<img src="x" onerror="window.hacked = true">Imp';
const LONG = "Vessarion" + "nn".repeat(40);
const brill = shared("brill", "Brill", "npc", { body: "Keeps the ferry." });
let fight = shared("fight", "Ferry ambush", "encounter", {
  status: "running",
  round: 2,
  turn: 1,
  combatants: [
    row("c1", "Brill", 18, { element: "brill" }),
    row("c2", HOSTILE, 12, { conditions: ["Prone", "<b>Poisoned</b>"] }),
    // The host drops links to private pages; one it kept but this player
    // has no page for must not turn into a link either.
    row("c3", LONG, 0, { down: true, element: "gone" }),
    row("c4", "Latecomer", null),
  ],
});

const browser = await launchBrowser();
const failures = [];
const tab = await browser.newPage({ viewport: { width: 360, height: 740 } });
tab.setDefaultTimeout(10000);
tab.on("pageerror", (error) => failures.push(error.message));
tab.on("console", (message) => {
  if (/Content Security Policy/.test(message.text()))
    failures.push(message.text());
});
await tab.addInitScript(() => {
  sessionStorage.setItem("cf.token", "seat");
  sessionStorage.setItem("cf.name", "Tam");
  const queue = [];
  const waiting = [];
  window.next = () =>
    queue.length
      ? Promise.resolve(queue.shift())
      : new Promise((resolve) => waiting.push(resolve));
  window.frame = (extra) => {
    const frame = { version: 1, gm: false, spotlightSeq: 0, ...extra };
    if (waiting.length) waiting.shift()(frame);
    else queue.push(frame);
  };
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
  const js = (body) => route.fulfill({ body, contentType: "text/javascript" });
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
        send: () => true });`);
  if (pathname === "/api/table")
    return route.fulfill({
      json: { name: "The Salt Road", liveProtocol: "table.ws.v1" },
    });
  if (pathname === "/api/live/ticket")
    return route.fulfill({ json: { ticket: "t" } });
  if (pathname.startsWith("/api/assets/"))
    return route.fulfill({ body: Buffer.from(PIXEL, "base64") });
  const page = [fight, brill].find((e) => pathname === "/api/elements/" + e.id);
  if (page) return route.fulfill({ json: page });
  if (/^\/[\w/-]+\.(js|css)$/.test(pathname)) {
    const name = "src/lib" + pathname;
    if (existsSync(new URL("../../" + name, import.meta.url)))
      return route.fulfill({
        body: file(name),
        contentType: pathname.endsWith("css") ? "text/css" : "text/javascript",
      });
  }
  return route.abort();
});

const order = tab.locator("#reader .turn-order");
const rows = order.locator("li");
const acting = order.locator('[aria-current="step"]');
const text = (locator) => locator.evaluate((n) => n.textContent);
const shot = (name) =>
  process.env.TURN_SHOTS &&
  tab.screenshot({ path: path.join(process.env.TURN_SHOTS, name + ".png") });
let version = 1;
/** The GM saves the encounter while the player has it open. */
async function saved(change) {
  version += 1;
  fight = { ...fight, ...change, version: String(version) };
  const answered = tab.waitForResponse((r) =>
    r.url().endsWith("/api/elements/fight"),
  );
  await tab.evaluate((delta) => window.frame({ delta }), {
    reset: false,
    removed: [],
    upserts: [fight],
  });
  await (await answered).finished();
}

try {
  await tab.goto(origin);
  await tab.waitForFunction(() => window.frame);
  await tab.evaluate((extra) => window.frame(extra), {
    epoch: 1,
    you: "guest:tam",
    roster: [],
    delta: { reset: true, removed: [], upserts: [fight, brill] },
  });
  const open = () =>
    tab.locator("#list button").filter({ hasText: "Ferry ambush" }).click();
  await open();

  // Without a battle map the order is what the page is for.
  await rows.first().waitFor();
  assert.equal(await tab.locator("#reader .map").count(), 0);
  assert.equal(await text(order.locator("h2")), "Turn order Round 2");
  assert.deepEqual(await rows.locator(".initiative").allTextContents(), [
    "18",
    "12",
    "0",
    "—",
  ]);
  assert.deepEqual(await rows.locator(".name").allTextContents(), [
    "Brill",
    HOSTILE,
    LONG,
    "Latecomer",
  ]);
  assert.deepEqual(await rows.nth(1).locator(".condition").allTextContents(), [
    "Prone",
    "<b>Poisoned</b>",
  ]);
  assert.equal(await order.locator("img, b").count(), 0);
  assert.equal(await acting.count(), 1);
  assert.equal(await text(acting.locator(".name")), HOSTILE);
  assert.equal(await acting.getByText("Turn", { exact: true }).count(), 1);
  assert.equal(await order.getByText("down", { exact: true }).count(), 1);
  assert.equal(await rows.nth(2).getByText("down", { exact: true }).count(), 1);
  assert.ok(
    await tab.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "The page scrolls sideways",
  );
  await shot("turn-order");

  // Only a combatant whose page is shared is a link, and it opens that page.
  assert.deepEqual(await order.locator("a").allTextContents(), ["Brill"]);
  await order.getByRole("link", { name: "Brill" }).click();
  await tab.getByText("Keeps the ferry.").waitFor();
  assert.equal(await order.count(), 0);
  await tab.locator("#back").click();
  await open();
  await rows.first().waitFor();

  // The turn moves on, then to somebody hidden: nobody is marked.
  await saved({ round: 3, turn: 0 });
  await order.getByText("Round 3").waitFor();
  assert.equal(await text(acting.locator(".name")), "Brill");
  await saved({ round: 4, turn: null });
  await order.getByText("Round 4").waitFor();
  assert.equal(await acting.count(), 0);
  assert.equal(await order.getByText("Turn", { exact: true }).count(), 0);
  await shot("hidden-turn");

  // With a battle map the order comes under it.
  await saved({
    round: 5,
    turn: 0,
    board: {
      image: "assets/m.png",
      width: 320,
      height: 200,
      grid: { size: 40 },
    },
  });
  await order.getByText("Round 5").waitFor();
  assert.equal(await tab.locator("#reader .map ~ .turn-order").count(), 1);

  // Nobody acts, and no round is counted, before and after the fight.
  for (const status of ["planned", "done"]) {
    await saved({ status, turn: 0 });
    await tab.waitForFunction(
      () => !document.querySelector('#reader [aria-current="step"]'),
    );
    assert.equal(await rows.count(), 4);
    assert.equal(await text(order.locator("h2")), "Turn order");
    if (status === "planned") {
      await saved({ status: "running" });
      await acting.waitFor();
    }
  }
  await saved({ combatants: [] });
  await order.waitFor({ state: "detached" });

  assert.equal(await tab.evaluate(() => window.hacked), undefined);
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
