/* global console, navigator, process, sessionStorage, window */
// What a host restart looks like: the phone page the host serves, seated
// while the host comes back with the same and with other people in its
// seats, and the GM's offer to resume. Set RETURN_SHOTS to a folder to keep
// pictures.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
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
  return tab;
}
const shot = (tab, name) =>
  process.env.RETURN_SHOTS &&
  tab.screenshot({ path: path.join(process.env.RETURN_SHOTS, name + ".png") });

const NOTE = {
  id: "mine",
  name: "My own note",
  type: "note",
  author: "tam",
  tags: [],
  links: [],
  version: "1",
};

/** What a host with `key` answers to `/api/host-proof`: see proof.rs. */
function prove(key, { table, run }, nonce) {
  const said = `campaign-forge host-proof v1\n${table}\n${run}\n`;
  const message = Buffer.concat([Buffer.from(said), Buffer.from(nonce, "hex")]);
  return {
    ...{ table, run },
    publicKey: Buffer.from(
      key.publicKey.export({ format: "jwk" }).x,
      "base64url",
    ).toString("base64"),
    signature: sign(null, message, key.privateKey).toString("base64"),
  };
}

/** A phone at the table, and the host it is talking to. */
async function phone(joined = { name: "Tam", playerId: "tam" }) {
  const host = {
    run: "one",
    table: "salt",
    seat: "first",
    key: generateKeyPairSync("ed25519"),
    asked: [],
    joins: [],
    saves: [],
  };
  host.answer = () => joined;
  const info = () => ({
    name: "The Salt Road",
    liveProtocol: "table.ws.v1",
    run: host.run,
    table: host.table,
  });
  const tab = await open({ width: 375, height: 740 });
  await tab.addInitScript(() => {
    Math.random = () => 0;
    const queue = [];
    const waiting = [];
    window.next = () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    window.share = (upserts, reset = true, extra = {}) => {
      const frame = {
        ...{ version: 1, gm: false, spotlightSeq: 0 },
        delta: { reset, removed: [], upserts },
        ...extra,
      };
      if (waiting.length) waiting.shift().resolve(frame);
      else queue.push(frame);
    };
    window.drop = () => waiting.shift().reject(Error("offline"));
  });
  await tab.route("**/*", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const js = (body) =>
      route.fulfill({ body, contentType: "text/javascript" });
    const known = request.headers().authorization === "Bearer " + host.seat;
    if (pathname === "/")
      return route.fulfill({
        body: file("src-tauri/web/player.html"),
        contentType: "text/html",
      });
    if (/^\/(marked\.umd|nacl-fast\.min|purify\.min)\.js$/.test(pathname))
      return js(file("src-tauri/web" + pathname));
    if (
      /^\/(read-marks|table-return|turn-(alert|banner)|presence\/haptics)\.js$/.test(
        pathname,
      )
    )
      return js(file("src/lib" + pathname));
    if (pathname === "/real-live.js") return js(file("src/lib/table-live.js"));
    if (pathname === "/table-live.js")
      return js(`export * from "/real-live.js";
        export const tableSocket = () => ({ close() {}, next: window.next });`);
    host.asked.push(pathname);
    if (pathname === "/api/host-proof")
      return route.fulfill({
        json: prove(
          host.key,
          host,
          new URL(request.url()).searchParams.get("nonce"),
        ),
      });
    if (pathname === "/api/table") return route.fulfill({ json: info() });
    if (pathname === "/api/challenge")
      return route.fulfill({ json: { nonce: "n0nce" } });
    if (pathname === "/api/join") {
      const body = request.postDataJSON();
      host.joins.push(body);
      const answer = await host.answer(body);
      if (answer.error)
        return route.fulfill({ status: 403, json: { error: answer.error } });
      return route.fulfill({
        json: { token: host.seat, info: info(), gm: false, ...answer },
      });
    }
    if (pathname.startsWith("/api/") && !known)
      return route.fulfill({ status: 401, json: { error: "join first" } });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname === "/api/elements/mine")
      return route.fulfill({ json: { ...NOTE, body: "Before." } });
    if (pathname === "/api/notes/mine") {
      host.saves.push(request.postData());
      return route.fulfill({ json: { ...NOTE, version: "2" } });
    }
    return route.abort();
  });
  await tab.goto(origin);
  await tab.locator("#name").fill("Tam");
  await tab.locator("#code").fill("123456");
  await tab.locator("#join-btn").click();
  await tab.locator("#join").waitFor({ state: "hidden" });
  await tab.evaluate((list) => window.share(list), [NOTE]);
  await tab.locator("#list button", { hasText: "My own note" }).click();
  await tab.getByLabel("Note", { exact: true }).waitFor();
  host.joins.length = host.asked.length = 0;
  return { tab, host };
}

/** The host goes away and is back, knowing none of its seats. */
async function restart(tab, host, run = "two") {
  host.run = run;
  host.seat = "second";
  await tab.evaluate(() => window.drop());
}

async function sameSeat() {
  const { tab, host } = await phone();
  const note = tab.getByLabel("Note", { exact: true });
  await note.fill("Half a thought about the");
  await restart(tab, host);
  await tab.waitForFunction(
    () => sessionStorage.getItem("cf.token") === "second",
  );
  assert.equal(host.joins.length, 1);
  assert.equal(host.joins[0].rejoin, true);
  assert.equal(host.joins[0].paired, true);
  assert.equal(host.joins[0].rollsV1, true);
  assert.equal(host.joins[0].code, undefined);
  assert.ok(host.joins[0].device.signature);
  await tab.evaluate((list) => window.share(list), [NOTE]);
  await tab.getByText(/Lost the GM/).waitFor({ state: "hidden" });
  assert.equal(await note.inputValue(), "Half a thought about the");
  await shot(tab, "phone-back");
  // The typing goes to the new host: by itself, or with one more change.
  await note.fill("Half a thought about the salt");
  for (let i = 0; i < 50 && !host.saves.some((s) => /salt/.test(s)); i++)
    await tab.waitForTimeout(100);
  assert.ok(host.saves.some((s) => /Half a thought about the salt/.test(s)));
  await tab.close();
}

async function somebodyElse() {
  const { tab, host } = await phone();
  await tab.getByLabel("Note", { exact: true }).fill("Tam's secret");
  host.answer = () => ({ name: "Mira", playerId: "mira" });
  await restart(tab, host);
  await tab.waitForFunction(
    () => sessionStorage.getItem("cf.token") === "second",
  );
  await tab.evaluate((list) => window.share(list), [NOTE]);
  await tab.getByText("· Mira").waitFor();
  assert.equal(await tab.getByLabel("Note", { exact: true }).count(), 0);
  await tab.waitForTimeout(1500);
  assert.ok(!host.saves.some((s) => /secret/.test(s)));
  await tab.close();
}

async function notLetBack() {
  // Taken off the table: the host was never restarted.
  const removed = await phone();
  await restart(removed.tab, removed.host, "one");
  await removed.tab.getByText(/session has ended/).waitFor();
  assert.equal(removed.host.joins.length, 0);
  await removed.tab.close();

  const { tab, host } = await phone();
  host.answer = () => ({ error: "the GM took this device off the table" });
  await restart(tab, host);
  await tab.getByText(/took this device off/).waitFor();
  assert.equal(await tab.locator("#name").inputValue(), "Tam");
  assert.equal(host.joins.length, 1);
  await shot(tab, "phone-refused");
  await tab.close();
}

/** The host hears whether this browser was paired when it lost its seat: also
 *  when the GM paired it after it sat down, and after a reload. */
async function pairedSince() {
  for (const [playerId, reload] of [
    [null, false],
    ["tam", false],
    ["tam", true],
  ]) {
    const { tab, host } = await phone({ name: "Tam", playerId: null });
    if (playerId) {
      await tab.evaluate(
        ([list, playerId]) => window.share(list, true, { playerId }),
        [[NOTE], playerId],
      );
      await tab.waitForTimeout(300);
    }
    host.answer = () => ({
      error: "the GM removed this device from its player",
    });
    if (reload) {
      host.run = "two";
      host.seat = "second";
      await tab.reload();
    } else await restart(tab, host);
    await tab.getByText(/removed this device from its player/).waitFor();
    assert.equal(host.joins.length, 1);
    assert.equal(host.joins[0].paired, Boolean(playerId));
    await tab.close();
  }
}

/** Another computer answers at the address and says it is the same table. It
 *  gets a request for its proof, and nothing about this browser. */
async function impostor() {
  const { tab, host } = await phone();
  host.key = generateKeyPairSync("ed25519");
  await restart(tab, host);
  await tab.getByText(/whether it is the same GM/).waitFor();
  assert.ok(host.asked.includes("/api/host-proof"));
  assert.ok(!host.asked.includes("/api/challenge"));
  assert.equal(host.joins.length, 0);
  await tab.close();
}

/** Coming back twice: the second host is known by the same key. */
async function twice() {
  const { tab, host } = await phone();
  for (const [run, seat] of [
    ["two", "second"],
    ["three", "third"],
  ]) {
    host.run = run;
    host.seat = seat;
    await tab.evaluate(() => window.drop());
    await tab.waitForFunction(
      (seat) => sessionStorage.getItem("cf.token") === seat,
      seat,
    );
    await tab.evaluate((list) => window.share(list), [NOTE]);
    await tab.getByText(/Lost the GM/).waitFor({ state: "hidden" });
  }
  assert.equal(host.joins.length, 2);
  await tab.close();
}

const HERO = {
  ...{ id: "ash", name: "Ash", type: "character", role: "pc" },
  ...{ tags: [], links: [], version: "1", sheet: { owner: "Tam" } },
};
const fight = (turn) => ({
  ...{ id: "gate", name: "At the gate", type: "encounter" },
  ...{ tags: [], links: [], version: String(turn) },
  ...{ status: "running", round: 1, turn },
  combatants: [
    { id: "c1", name: "Goblin", initiative: 9 },
    { id: "c2", name: "Wolf", initiative: 7 },
    { id: "c3", name: "Ash", initiative: 3, element: "ash" },
  ],
});

/** The host restarts just as this player's turn comes up. The alert goes
 *  with the host and is back with it, without a buzz. `lose` has the host
 *  forget the seat and returns what lets it answer again. */
async function midFight(tab, lose) {
  const share = (list, reset) =>
    tab.evaluate(([list, reset]) => window.share(list, reset), [list, reset]);
  const banner = tab.locator(".cft-open");
  await tab.evaluate(() => {
    window.buzzes = [];
    navigator.vibrate = (pattern) => window.buzzes.push(pattern);
  });
  await share([NOTE, HERO, fight(0)], true);
  await share([fight(2)], false);
  await banner.getByText("You’re up, Ash").waitFor();
  const answer = await lose();
  await banner.waitFor({ state: "hidden" });
  // On a slow run the first buzz was due before the host was lost.
  await tab.evaluate(() => (window.buzzes = []));
  await answer();
  await share([NOTE, HERO, fight(2)], true);
  await banner.getByText("You’re up, Ash").waitFor();
  await tab.waitForTimeout(1000);
  assert.deepEqual(await tab.evaluate(() => window.buzzes), []);
  // The next turn is news again.
  await share([fight(1)], false);
  await banner.getByText("You’re next, Ash").waitFor();
  await tab.waitForFunction(() => window.buzzes.length === 1);
  await tab.close();
}

async function phoneFight() {
  const { tab, host } = await phone();
  await midFight(tab, async () => {
    let answer;
    const held = new Promise((done) => (answer = done));
    host.answer = async () => {
      await held;
      return { name: "Tam", playerId: "tam" };
    };
    await restart(tab, host);
    return answer;
  });
}

async function appFight() {
  const tab = await open({ width: 375, height: 740 });
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  await midFight(tab, async () => {
    await tab.evaluate(() => {
      window.held = new Promise((done) => (window.answer = done));
      window.lose();
    });
    return () => tab.evaluate(() => window.answer());
  });
}

/** The app: what is typed while the host is away stays on screen, and goes
 *  out once the table is back. */
async function appDraft() {
  const tab = await open({ width: 375, height: 740 });
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  const share = (list) => tab.evaluate((list) => window.share(list), list);
  await share([NOTE]);
  await tab.getByRole("button", { name: "My notes" }).click();
  await tab.getByRole("button", { name: /My own note/ }).click();
  const note = tab.getByLabel("Note", { exact: true });
  await note.waitFor();
  await tab.evaluate(() => {
    window.away = true;
    window.drop();
  });
  await tab.getByText(/Trying to reconnect/).waitFor();
  await note.fill("Typed while the host was away");
  await tab.getByText("Not saved", { exact: true }).waitFor();
  assert.equal(await note.inputValue(), "Typed while the host was away");
  await tab.evaluate(() => (window.away = false));
  await share([NOTE]);
  await tab.getByText(/At the table as/).waitFor();
  assert.equal(await note.inputValue(), "Typed while the host was away");
  await tab.getByRole("button", { name: "Retry" }).click();
  await tab.waitForFunction(() => window.saved);
  assert.equal(
    await tab.evaluate(() => window.saved.body),
    "Typed while the host was away",
  );
  // Taken away for real, it goes.
  await share([]);
  await tab.getByText("This is no longer shared.").waitFor();
  await tab.close();
}

/** The phone app of a player who is also a GM. It only has the player view,
 *  so the host sends it a player's frames, but a new seat still says GM. The
 *  same person comes back, with their page and what they typed. */
async function phoneOfGm() {
  const tab = await open({ width: 375, height: 740 });
  await mount(tab, "tests/browser/read-marks-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
    "@/lib/platform":
      "export const inTauri = true, isMobile = true, isTv = false;" +
      "export const openExternal = () => {}, pickFile = async () => null;",
  });
  await tab.goto(origin);
  await tab.waitForFunction(() => window.share);
  const share = (list) => tab.evaluate((list) => window.share(list), list);
  await share([NOTE]);
  await tab.getByRole("button", { name: "My notes" }).click();
  await tab.getByRole("button", { name: /My own note/ }).click();
  const note = tab.getByLabel("Note", { exact: true });
  await note.waitFor();
  await tab.evaluate(() => {
    window.away = window.madeGm = true;
    window.held = new Promise((done) => (window.answer = done));
    window.lose();
  });
  await note.fill("Typed while the host was away");
  await tab.getByText("Not saved", { exact: true }).waitFor();
  await tab.evaluate(() => {
    window.away = false;
    window.answer();
  });
  await share([NOTE]);
  await tab.waitForTimeout(1000);
  assert.equal(await note.inputValue(), "Typed while the host was away");
  await tab.close();
}

async function resumeCard() {
  const tab = await open({ width: 1280, height: 720 });
  await mount(tab, "tests/browser/table-return-fixture.jsx", {
    "@/lib/table-games.css?url": 'export default ""',
    "@/lib/table-rolls.css?url": 'export default ""',
    "@/lib/table-safety.css?url": 'export default ""',
  });
  await tab.goto(origin);
  await tab.getByText(/Your table closed unexpectedly at/).waitFor();
  await tab.getByText(/If the game was paused, check with the table/).waitFor();
  await shot(tab, "resume");
  await tab.evaluate(() => (window.fails = true));
  await tab.getByRole("button", { name: "Resume table" }).click();
  await tab.getByRole("alert").getByText("no free port").waitFor();
  assert.ok(!(await tab.evaluate(() => window.resumed)));
  await tab.evaluate(() => (window.fails = false));
  await tab.getByRole("button", { name: "Resume table" }).click();
  await tab.waitForFunction(() => window.resumed);
  assert.equal(await tab.getByText(/closed unexpectedly/).count(), 0);
  assert.equal(await tab.getByText(/join again by hand/).count(), 0);
  // The host lost the key that players know it by, so nobody is promised back.
  await tab.evaluate(() =>
    window.offerAgain({
      lastSeen: new Date().toISOString(),
      playersReturn: false,
    }),
  );
  await tab.getByText(/Players have to join again by hand/).waitFor();
  assert.equal(await tab.getByText(/come back by themselves/).count(), 0);
  await shot(tab, "resume-by-hand");
  await tab.getByRole("button", { name: "Don’t resume" }).click();
  await tab.getByText(/closed unexpectedly/).waitFor({ state: "hidden" });
  await tab.close();
}

try {
  await Promise.all([sameSeat(), somebodyElse(), notLetBack(), phoneFight()]);
  await Promise.all([impostor(), twice(), pairedSince()]);
  // Bundling the app's screens in this process would starve pages loading.
  await resumeCard();
  await appDraft();
  await phoneOfGm();
  await appFight();
  assert.deepEqual(failures, []);
  console.log("Table return: all checks passed");
} finally {
  await browser.close();
}
