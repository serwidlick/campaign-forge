// The GM's browser page coming back to its table after a host restart: what
// it sends, and to whom.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
import { LIVE_PROTOCOL } from "../src/lib/table-live.js";
import { playbackRevision } from "../src-tauri/web/playback-revision.js";

const kept = new Map();
globalThis.localStorage = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => kept.set(key, value),
  removeItem: (key) => kept.delete(key),
};
globalThis.location = { host: "192.168.1.20" };

const host = {};
globalThis.fetch = async (path, init = {}) => {
  const url = new URL(path, "http://192.168.1.20");
  const token = new Headers(init.headers).get("Authorization");
  host.asked.push({ path: url.pathname, token });
  const { run, table } = host;
  const info = { name: "Salt", run, table, playbackRevision };
  info.liveProtocol = LIVE_PROTOCOL;
  if (url.pathname === "/api/table") return Response.json(info);
  if (url.pathname === "/api/challenge")
    return Response.json({ nonce: "n0nce" });
  if (url.pathname === "/api/host-proof") {
    if (!host.key) return new Response("", { status: 404 });
    const said = `campaign-forge host-proof v1\n${table}\n${run}\n`;
    const nonce = Buffer.from(url.searchParams.get("nonce"), "hex");
    const message = Buffer.concat([Buffer.from(said), nonce]);
    const { x } = host.key.publicKey.export({ format: "jwk" });
    return Response.json({
      table,
      run,
      publicKey: Buffer.from(x, "base64url").toString("base64"),
      signature: sign(null, message, host.key.privateKey).toString("base64"),
    });
  }
  if (url.pathname === "/api/join") {
    host.joins.push(JSON.parse(init.body));
    if (host.refuses)
      return Response.json({ error: host.refuses }, { status: 403 });
    if (host.startsAgain) info.run = "later";
    return Response.json({ token: run, info, name: "Ada", gm: true });
  }
  return Response.json(null, { status: token === `Bearer ${run}` ? 200 : 401 });
};

async function seated(key = generateKeyPairSync("ed25519")) {
  kept.clear();
  Object.assign(host, { key, run: "one", table: "salt", startsAgain: false });
  host.refuses = null;
  Object.assign(host, { asked: [], joins: [] });
  const { web } = await loadModule("src/lib/web-table.ts");
  await web.join("Ada");
  host.asked.length = host.joins.length = 0;
  return web;
}

test("a GM's browser page comes back to the same host, twice", async () => {
  const web = await seated();
  for (const run of ["two", "three"]) {
    host.run = run;
    const { session } = await web.rejoin();
    assert.equal(session.info.run, run);
    assert.equal(host.joins.at(-1).rejoin, true);
    assert.equal(host.joins.at(-1).rollsV1, true);
  }
  assert.equal(host.asked[0].path, "/api/host-proof");
  assert.equal(host.asked[0].token, null);
});

test("a GM's browser that is no longer paired is told so", async () => {
  const web = await seated();
  Object.assign(host, { run: "two", refuses: "only for the GM's own devices" });
  assert.deepEqual(await web.rejoin(), { refused: host.refuses });
  assert.equal(host.joins.length, 1);
  assert.equal(host.joins[0].gmOnly, true);
});

test("another computer at the address learns nothing from the return", async () => {
  const web = await seated();
  host.run = "two";
  for (const key of [generateKeyPairSync("ed25519"), null]) {
    host.key = key;
    assert.equal((await web.hostInfo()).run, "two");
    assert.match((await web.rejoin()).refused, /same GM's computer/);
  }
  assert.deepEqual(
    host.asked.map((a) => [a.path, a.token]),
    [
      ["/api/table", null],
      ["/api/host-proof", null],
      ["/api/table", null],
      ["/api/host-proof", null],
    ],
  );
  assert.equal(host.joins.length, 0);
});

test("a seat taken from a host that proved nothing is not asked for again", async () => {
  const web = await seated(null);
  host.run = "two";
  host.key = generateKeyPairSync("ed25519");
  assert.match((await web.rejoin()).refused, /same GM's computer/);
  assert.equal(host.joins.length, 0);
});

test("a host started yet again during the return is tried again", async () => {
  const web = await seated();
  host.run = "two";
  host.startsAgain = true;
  await assert.rejects(web.rejoin(), (e) => /could not reach/.test(String(e)));
  host.startsAgain = false;
  host.run = "three";
  assert.equal((await web.rejoin()).session.info.run, "three");
});

test("a reload tells another computer nothing and keeps the seat", async () => {
  const web = await seated();
  const { key } = host;
  // The page opens afresh, with what the browser has stored.
  const again = async () =>
    (await loadModule("src/lib/web-table.ts")).web.session();
  for (const other of [generateKeyPairSync("ed25519"), null]) {
    host.asked.length = 0;
    host.key = other;
    assert.equal(await again(), null);
    assert.match(await web.hostDoubt(), /same GM's computer/);
    assert.ok(
      host.asked.every((a) => a.path === "/api/host-proof" && !a.token),
    );
  }
  host.key = key;
  assert.equal((await again()).info.run, "one");
  assert.equal(host.joins.length, 0);
});

test("the host is still known once the seat is gone", async () => {
  const web = await seated();
  web.leave();
  assert.equal(await web.hostDoubt(), null);
  host.key = generateKeyPairSync("ed25519");
  assert.match(await web.hostDoubt(), /same GM's computer/);
  // Joining it all the same makes it the one this page knows.
  await web.join("Ada");
  assert.equal(await web.hostDoubt(), null);
});
