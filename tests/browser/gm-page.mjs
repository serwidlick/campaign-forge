/* global console, localStorage, process, setTimeout, window */
// How the app starts: the /gm page in a browser takes its seat back after a
// reload and never asks for a campaign of its own, and the desktop app still
// opens the last campaign. The host is made up. Run it alone with
// `node tests/browser/gm-page.mjs`.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { pathToFileURL } from "node:url";
import { launchBrowser, mount } from "./harness.mjs";

const origin = "http://127.0.0.1";
const CAMPAIGN = {
  id: "harbour",
  name: "The coast",
  path: "/test",
  system: "dnd5e",
};
const NOTE = {
  id: "11111111-2222-3333-4444-555555555555",
  type: "note",
  name: "The lantern",
  tags: [],
  links: [],
  version: "one",
  body: "Light the beacon.",
  extra: {},
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const INFO = {
  name: "The coast",
  version: 1,
  liveProtocol: "table.ws.v1",
  playbackRevision: 3,
};
const NOT_A_GM = "This page is only for the GM's own devices.";
const LISTS = new Set([
  "list_trash",
  "list_conversations",
  "list_shared_elements",
  "list_plugins",
  "list_skipped_files",
  "table_discover",
]);

/** What either Rust side answers to a campaign command. */
function answer(command) {
  if (command === "get_campaign") return CAMPAIGN;
  if (command === "list_elements") return [NOTE];
  if (command === "read_element") return NOTE;
  return LISTS.has(command) ? [] : null;
}

async function open(browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mount(page, "tests/browser/gm-page-fixture.jsx", {});
  return { context, page, errors };
}

const banners = (page) => page.getByText(/only available in the/).count();
const seated = async (page) => {
  await page.getByText(/^GM at the table from this machine/).waitFor();
  await page.getByText("The lantern", { exact: true }).first().waitFor();
  assert.equal(await banners(page), 0);
  assert.equal(await page.getByRole("alert").count(), 0);
};

/** What a host with `key` answers to `/api/host-proof`: see proof.rs. */
function prove(key, { table, run }, nonce) {
  const said = `campaign-forge host-proof v1\n${table}\n${run}\n`;
  const message = Buffer.concat([Buffer.from(said), Buffer.from(nonce, "hex")]);
  const { x } = key.publicKey.export({ format: "jwk" });
  return {
    ...{ table, run },
    publicKey: Buffer.from(x, "base64url").toString("base64"),
    signature: sign(null, message, key.privateKey).toString("base64"),
  };
}

async function inBrowser(browser) {
  const { context, page, errors } = await open(browser);
  // The table: who is seated, and whether this browser is a GM's.
  const table = {
    gm: true,
    up: true,
    seats: new Set(),
    joins: 0,
    key: generateKeyPairSync("ed25519"),
    run: "one",
    told: [],
  };
  await page.route(origin + "/api/**", (route) => {
    if (!table.up) return route.abort();
    const request = route.request();
    const { pathname } = new URL(request.url());
    const refuse = (status, error) =>
      route.fulfill({ status, json: { error } });
    const info = { ...INFO, table: "salt", run: table.run };
    if (pathname === "/api/host-proof")
      return route.fulfill({
        json: prove(
          table.key,
          info,
          new URL(request.url()).searchParams.get("nonce"),
        ),
      });
    if (pathname !== "/api/table" || request.headers().authorization)
      table.told.push(pathname);
    if (pathname === "/api/table") return route.fulfill({ json: info });
    if (pathname === "/api/challenge")
      return route.fulfill({ json: { nonce: "once" } });
    if (pathname === "/api/join") {
      table.joins += 1;
      if (!table.gm) return refuse(403, NOT_A_GM);
      // As the host does: a device's new seat replaces the one it had.
      table.seats.clear();
      const token = "seat-" + table.joins;
      table.seats.add(token);
      return route.fulfill({
        json: {
          token,
          info,
          name: "Dana",
          playerId: "dana",
          recognized: true,
          gm: true,
        },
      });
    }
    const token = request.headers().authorization?.replace("Bearer ", "");
    if (!table.seats.has(token)) return refuse(401, "not joined");
    if (pathname === "/api/elements") return route.fulfill({ json: [] });
    if (pathname === "/api/live/ticket")
      return route.fulfill({ json: { ticket: "t" } });
    if (pathname === "/api/gm/call") {
      if (!table.gm) return refuse(403, "the GM has not made this player a GM");
      return route.fulfill({ json: answer(request.postDataJSON().command) });
    }
    return route.fulfill({ status: 204 });
  });
  await page.addInitScript(() => {
    // A live socket that seats a GM and then stays quiet.
    window.WebSocket = class {
      protocol = "table.ws.v1";
      constructor() {
        window.dropSocket = () => this.onclose?.({ code: 1006 });
        setTimeout(() => this.onopen?.());
      }
      send(data) {
        if (!("ticket" in JSON.parse(data))) return;
        const frame = {
          version: 1,
          gm: true,
          spotlightSeq: 0,
          epoch: 1,
          roster: [],
        };
        setTimeout(() => this.onmessage?.({ data: JSON.stringify(frame) }));
      }
      close() {}
    };
  });
  const stored = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("cf.webSession")));

  await page.goto(origin);
  await seated(page);
  assert.equal(table.joins, 1, "the first visit joins once");

  await page.reload();
  await seated(page);
  assert.equal(table.joins, 1, "a reload keeps the seat");
  assert.equal((await stored()).token, "seat-1");

  // Opened while the host is out of reach: the seat is kept, and the
  // campaign loads once the host answers.
  table.up = false;
  await page.reload();
  await page.getByText(/^Lost the hosting machine/).waitFor();
  table.up = true;
  await seated(page);
  assert.equal(table.joins, 1, "a lost connection keeps the seat");

  // Another computer answers at this address. It learns nothing about this
  // browser, however often the page is opened there.
  const own = table.key;
  table.key = generateKeyPairSync("ed25519");
  const seats = [...table.seats];
  table.seats.clear();
  table.told.length = 0;
  for (let i = 0; i < 2; i++) {
    await page.reload();
    await page.getByText(/same GM's computer/).waitFor();
  }
  assert.deepEqual(table.told, []);
  // Back at the GM's own computer, the seat is still this browser's.
  table.key = own;
  table.seats.add(seats[0]);
  await page.reload();
  await seated(page);
  assert.equal(table.joins, 1, "the seat outlives another computer");

  // The same with the page open: it loses its table and waits, and opening
  // it again does not sign in there either.
  table.key = generateKeyPairSync("ed25519");
  table.run = "elsewhere";
  table.seats.clear();
  await page.evaluate(() => window.dropSocket());
  await page.getByText(/same GM's computer/).waitFor();
  table.told.length = 0;
  await page.reload();
  await page.getByText(/same GM's computer/).waitFor();
  assert.deepEqual(table.told, []);
  assert.equal(table.joins, 1);

  // The GM's own host was restarted and knows nobody: the page sits down
  // again.
  table.key = own;
  table.run = "two";
  await page.reload();
  await seated(page);
  assert.equal(table.joins, 2, "a seat that is gone is replaced");
  assert.equal((await stored()).token, "seat-2");

  // The seat is still there but no longer a GM's. The page says so, and
  // once the GM has put it right nothing is left of the refusal.
  table.gm = false;
  await page.reload();
  await page.getByText(NOT_A_GM).waitFor();
  assert.equal(await banners(page), 0);
  assert.equal(await stored(), null);
  table.gm = true;
  await page.getByRole("button", { name: "Try again" }).click();
  await seated(page);

  assert.deepEqual(errors, []);
  await context.close();
}

async function onDesktop(browser) {
  const { context, page, errors } = await open(browser);
  await page.exposeFunction("answer", answer);
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },
      transformCallback: () => 0,
      unregisterCallback() {},
      invoke: (command) => window.answer(command),
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.goto(origin);
  await page.getByText("The lantern", { exact: true }).first().waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
}

export async function checkGmPage(browser) {
  await Promise.all([inBrowser(browser), onDesktop(browser)]);
  console.log(
    "The GM's browser page keeps its seat over a reload, and the desktop app opens its last campaign",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const browser = await launchBrowser();
  try {
    await checkGmPage(browser);
  } finally {
    await browser.close();
  }
}
