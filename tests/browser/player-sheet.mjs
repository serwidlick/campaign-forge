/* global console, document, Event, process, sessionStorage, structuredClone, URL, window */
// Run with the ignored Rust browser_player_sheet_walkthrough to exercise
// authenticated sessions, WebSocket deltas and persistence, or use --mock while
// developing the standalone page without a Rust build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchBrowser } from "./harness.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const mock = process.argv.includes("--mock");
const { origin, token, id, name, sheet, spectatorToken } = mock
  ? {
      origin: "http://127.0.0.1",
      token: "owner",
      id: "ash",
      name: "Mira",
      sheet: JSON.parse(read("../fixtures/phone-character.json")),
      spectatorToken: "spectator",
    }
  : JSON.parse(readFileSync(0, "utf8"));

const itemURL = origin + "/api/elements/" + id;
const patchURL = itemURL + "/sheet";
const browser = await launchBrowser();
const failures = [];
const writes = [];
let disconnected = false;
let dropReply = false;

async function phone(session, player) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => failures.push(error.message));
  await page.addInitScript(
    ([session, player]) => {
      sessionStorage.setItem("cf.token", session);
      sessionStorage.setItem("cf.name", player);
    },
    [session, player],
  );
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.url() === patchURL) {
      writes.push({ method: request.method(), patch: request.postDataJSON() });
      if (disconnected) return route.abort("internetdisconnected");
      if (dropReply) {
        dropReply = false;
        if (mock) applyFixture(request.postDataJSON());
        else {
          const accepted = await route.fetch();
          assert.equal(accepted.status(), 200);
        }
        return route.abort("internetdisconnected");
      }
    }
    return mock ? serveFixture(page, route, url) : route.continue();
  });
  await page.goto(origin);
  await openCharacter(page);
  return page;
}

async function openCharacter(page) {
  await page.locator("#list button").filter({ hasText: "Ash Rowan" }).click();
  await page.locator("#reader .facts").waitFor();
}

function section(page, title) {
  return page
    .locator("#sheet details")
    .filter({ has: page.locator("summary", { hasText: title }) });
}

async function inspectOwner(page) {
  const owner = page.locator("#sheet");
  const facts = await page.locator("#reader .facts").innerText();
  assert.match(facts, /Level 3.*Druid 2 \(Circle of the Moon\) \/ Barbarian 1/);
  assert.match(
    await owner.locator(".derived").innerText(),
    /Speed 30 ft\..*Passive Perception 15/s,
  );
  assert.deepEqual(await owner.locator(".scores b").allTextContents(), [
    "12",
    "14",
    "13",
    "10",
    "16",
    "11",
  ]);
  assert.deepEqual(await owner.locator(".scores small").allTextContents(), [
    "+1",
    "+2",
    "+1",
    "+0",
    "+3",
    "+0",
  ]);
  assert.equal(
    await page
      .getByRole("spinbutton", { name: "Current", exact: true })
      .inputValue(),
    "",
  );
  assert.ok(await owner.locator('[data-key="hp.current.plus"]').isDisabled());
  assert.deepEqual(await owner.locator(".tracker output").allTextContents(), [
    "3/3",
    "2/2",
    "2/2",
  ]);
  assert.equal(await owner.locator(".slot-pips button").count(), 3);
  assert.match(await owner.innerText(), /0\/0 remaining/);
  assert.deepEqual(
    await owner
      .locator(".items .row-name input")
      .evaluateAll((inputs) => inputs.map((i) => i.value)),
    sheet.inventory.map((i) => i.name),
  );

  const spells = section(page, "Spells");
  assert.deepEqual(
    await spells.locator(".entry b").allTextContents(),
    sheet.spellcasting.spells.map((s) => s.name),
  );
  assert.match(await spells.innerText(), /Find Familiar.*Preparation unknown/s);
  const actions = section(page, "Attacks and actions");
  const attacks = actions.locator(".roll-line");
  assert.match(
    await attacks.filter({ hasText: "Shillelagh" }).innerText(),
    /1d20 \+5.*1d8\+3/s,
  );
  assert.match(
    await attacks.filter({ hasText: "Quarterstaff" }).innerText(),
    /1d6\+2/,
  );
  assert.match(
    await attacks.filter({ hasText: "Light Crossbow" }).innerText(),
    /1d20 \+3/,
  );
  assert.match(
    await section(page, "What to roll")
      .locator(".roll-line")
      .filter({ hasText: "Ranged weapon" })
      .innerText(),
    /1d20 \+4/,
  );
  const thunder = actions.locator(".entry").filter({ hasText: "Thunderwave" });
  assert.match(
    await thunder.innerText(),
    /Target makes a DC 13 Constitution save/,
  );
  assert.doesNotMatch(await thunder.innerText(), /d20/);
  const healing = actions.locator(".entry").filter({ hasText: "Healing Word" });
  assert.match(await healing.innerText(), /Healing 1d4\+3/);
  assert.doesNotMatch(await healing.innerText(), /d20|damage/i);
  await healing.getByRole("button", { name: "Roll healing" }).click();
  assert.match(await healing.locator("output").innerText(), /^[4-7] HP$/);
  assert.equal(writes.length, 0);

  for (const title of [
    "What to roll",
    "Background and proficiencies",
    "Features and traits",
    "Personality",
  ]) {
    await section(page, title).locator("summary").click();
  }
  const text = await owner.innerText();
  for (const field of [
    sheet.background,
    sheet.alignment,
    sheet.languages,
    ...Object.values(sheet.proficiencies).flat(),
    ...Object.values(sheet.personality),
    ...sheet.features.map((f) => f.name),
  ])
    assert.ok(text.includes(field), field);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    360,
  );
  assert.deepEqual(
    await owner
      .locator(".entry, .scores, .roll-line, .tracker, .items > div")
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.innerText),
      ),
    [],
  );
}

async function editOwner(page) {
  const outputs = () => page.locator(".tracker output").allTextContents();
  const button = (name) => page.getByRole("button", { name, exact: true });
  function response(status = 200) {
    return page
      .waitForResponse(
        (r) => r.url() === patchURL && r.request().method() === "PATCH",
      )
      .then(async (r) => {
        assert.equal(
          r.status(),
          status,
          status === r.status() ? undefined : await r.text(),
        );
        return r;
      });
  }
  const liveRefresh = () =>
    page.waitForResponse((r) => r.url() === itemURL && r.ok());
  const saved = async (label) => {
    const [r] = await Promise.all([
      response(),
      liveRefresh(),
      button(label).click(),
    ]);
    return (await r.json()).sheet;
  };

  disconnected = true;
  await button("Spend Wild Shape").click();
  await button("Retry").waitFor();
  assert.deepEqual(await outputs(), ["3/3", "1/2", "2/2"]);
  disconnected = false;
  const stored = await saved("Retry");
  assert.equal(stored.hp.current, null);
  assert.deepEqual(stored.spellcasting, sheet.spellcasting);
  assert.deepEqual(stored.attacks, sheet.attacks);
  assert.deepEqual(stored.inventory, sheet.inventory);
  assert.deepEqual(stored.custom, sheet.custom);
  assert.deepEqual(
    stored.resources.map((r) => r.used),
    [0, 1, 0],
  );
  assert.equal(await section(page, "What to roll").getAttribute("open"), null);
  assert.ok(
    await section(page, "Personality").locator(".entry").first().isVisible(),
  );

  await page.reload();
  await openCharacter(page);
  assert.deepEqual(await outputs(), ["3/3", "1/2", "2/2"]);
  await saved("Spend Rage");
  await saved("Spend Lucky Points");
  await saved("Level 1 slot 1");
  const afterShort = await saved("Short rest");
  assert.deepEqual(
    afterShort.resources.map((r) => r.used),
    [1, 0, 1],
  );
  assert.equal(afterShort.spellcasting.slots["1"].used, 1);
  const afterLong = await saved("Long rest");
  assert.equal(afterLong.spellcasting.slots["1"].used, 0);
  assert.deepEqual(
    afterLong.resources.map((r) => r.used),
    [1, 0, 0],
  );
  await saved("Restore Lucky Points");

  // Duplicate item names identify different rows. Dropping the second
  // one must preserve the first row's ID and changed quantity.
  await Promise.all([
    response(),
    liveRefresh(),
    page.locator('[data-key="inventory.ff000002.plus"]').click(),
  ]);
  const [inventory] = await Promise.all([
    response(),
    liveRefresh(),
    button("Remove Mess Kit").nth(1).click(),
  ]);
  const kits = (await inventory.json()).sheet.inventory.filter(
    (item) => item.name === "Mess Kit",
  );
  assert.deepEqual(kits, [{ ...sheet.inventory[2], qty: 2 }]);

  const current = page.locator('[data-key="hp.current"]');
  // Simulate a lost reply after the host committed the edit. The stale
  // retry must acknowledge that version without discarding the draft.
  dropReply = true;
  await current.fill("7");
  await button("Retry").waitFor();
  await Promise.all([response(409), button("Retry").click()]);
  await page.locator(".save-state").filter({ hasText: "Saved" }).waitFor();
  assert.equal(await current.inputValue(), "7");
  assert.equal(await button("Discard draft and reload").count(), 0);
  const [hp] = await Promise.all([
    response(),
    liveRefresh(),
    current.fill("0"),
  ]);
  assert.equal((await hp.json()).sheet.hp.current, 0);
  await page.waitForFunction(
    () => document.activeElement?.dataset.key === "hp.current",
  );
  assert.equal(await current.inputValue(), "0");
  assert.deepEqual(writes.at(-1).patch.changes, [
    { path: ["hp", "current"], value: 0 },
  ]);

  // A competing update lands after an offline edit but before its retry.
  disconnected = true;
  await current.fill("4");
  await button("Retry").waitFor();
  disconnected = false;
  const version = (await hp.json()).version;
  const patch = {
    version: 1,
    changes: [
      { path: ["hp", "current"], value: 6 },
      { path: ["spellcasting", "slots", "1"], remove: true },
      { path: ["spellcasting", "slots", "2"], remove: true },
      { path: ["attacks"], value: [] },
      { path: ["actions"], value: [] },
    ],
  };
  const refresh = liveRefresh();
  if (mock) {
    applyFixture(patch);
    await notify(page);
  } else {
    const result = await page.request.patch(patchURL, {
      headers: { Authorization: "Bearer " + token, "X-Base-Version": version },
      data: patch,
    });
    assert.ok(result.ok(), await result.text());
  }
  await refresh;
  await Promise.all([response(409), button("Retry").click()]);
  await page
    .locator(".save-state details")
    .filter({ hasText: "Host · 6" })
    .waitFor();
  await page.locator(".save-state summary").click();
  assert.match(
    await page.locator(".save-state").innerText(),
    /hp\.current.*Yours · 4.*Host · 6/s,
  );
  assert.equal(await current.inputValue(), "4");
  await Promise.all([
    liveRefresh(),
    button("Discard draft and reload").click(),
  ]);
  await page.waitForFunction(
    () => document.querySelector('[data-key="hp.current"]')?.value === "6",
  );
  // A dedicated spell list must survive the removal of every slot and attack.
  assert.equal(await page.locator(".slot-pips").count(), 0);
  assert.equal(await section(page, "Attacks and actions").count(), 0);
  assert.deepEqual(
    await section(page, "Spells").locator(".entry b").allTextContents(),
    sheet.spellcasting.spells.map((s) => s.name),
  );
  assert.ok(writes.every((w) => w.method === "PATCH" && w.patch.version === 1));
}

const fixture = {
  name: "Ash Rowan",
  id,
  type: "character",
  tags: [],
  body: "",
  version: "0",
  sheet: structuredClone(sheet),
};

function applyFixture(patch) {
  for (const { path, value, remove } of patch.changes) {
    const parent = path.slice(0, -1).reduce((v, k) => v[k], fixture.sheet);
    if (remove) delete parent[path.at(-1)];
    else parent[path.at(-1)] = value;
  }
  fixture.version = String(+fixture.version + 1);
}

function notify(page) {
  return page.evaluate(() => window.dispatchEvent(new Event("fixture-delta")));
}

async function serveFixture(page, route, url) {
  const path = url.pathname;
  const js = (body) => route.fulfill({ body, contentType: "text/javascript" });
  if (path === "/")
    return route.fulfill({
      body: read("../../src-tauri/web/player.html"),
      contentType: "text/html",
    });
  if (["/marked.umd.js", "/nacl-fast.min.js", "/purify.min.js"].includes(path))
    return js(read("../../src-tauri/web" + path));
  if (["/sheet-5e.js", "/sheet-edits.js"].includes(path))
    return js(read("../../src/lib" + path));
  if (path === "/api/table")
    return route.fulfill({
      json: { name: "Campaign", liveProtocol: "table.ws.v1" },
    });
  if (path === "/api/live/ticket")
    return route.fulfill({ json: { ticket: "test" } });
  if (path === "/table-live.js")
    return js(`
    export const livePlayerName=n=>n,pairedPlayers=p=>p,applyDelta=(old,delta)=>delta.upserts;
    export function tableSocket() {
      let first=true;
      const frame = {delta:{reset:true,removed:[],upserts:[${JSON.stringify(fixture)}]}};
      return {close(){},next(){
        if(first){first=false;return Promise.resolve(frame);}
        return new Promise(resolve=>window.addEventListener("fixture-delta",()=>resolve(frame),{once:true}));
      }};
    }`);
  if (url.href === itemURL) return route.fulfill({ json: fixture });
  if (url.href === patchURL) {
    if (route.request().headers()["x-base-version"] !== fixture.version)
      return route.fulfill({ status: 409, json: { error: "stale" } });
    applyFixture(route.request().postDataJSON());
    await route.fulfill({ json: fixture });
    return notify(page);
  }
  return route.abort();
}

try {
  const owner = await phone(token, name);
  await inspectOwner(owner);
  const other = await phone(spectatorToken, "Taylor");
  assert.match(
    await other.locator("#reader .facts").innerText(),
    /Druid 2.*Barbarian 1.*— \/ 20/s,
  );
  assert.equal(await other.locator("#sheet").count(), 0);
  assert.doesNotMatch(
    await other.locator("#reader").innerText(),
    /Healing Word|Wild Shape/,
  );
  await other.close();
  await editOwner(owner);
  assert.deepEqual(failures, []);
  console.log("Phone sheet walkthrough passed at 360px.");
} finally {
  await browser.close();
}
