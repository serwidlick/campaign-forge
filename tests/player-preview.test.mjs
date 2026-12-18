import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const path = "assets/portrait.png";
const mira = { id: "mira", name: "Mira" };

test("switching campaigns retires local portraits and PDFs, including pending reads, without revoking a player view", async (t) => {
  const [{ store }, { cachedAssetUrl, releasePlayerAssets }] = await loadModule(
    ["/tests/store-fixture.mjs", "/src/lib/asset-cache.ts"],
  );
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const late = Promise.withResolvers();
  const pdf = "assets/docs/guide.pdf";
  const reader = t.mock.fn(async (asset) =>
    asset === path && store.getState().campaign.path === "/first"
      ? late.promise
      : new TextEncoder().encode(store.getState().campaign.path).buffer,
  );
  const loadPdf = () => cachedAssetUrl("local", pdf, reader, "application/pdf");
  const loadPortrait = () => cachedAssetUrl("local", path, reader);
  store.setState({ campaign: { id: "copy", path: "/first" } });
  const playerReader = async () => new ArrayBuffer(1);
  const player = await cachedAssetUrl("player", path, playerReader);
  const first = await loadPdf();
  assert.equal(await loadPdf(), first);
  assert.equal(reader.mock.calls.length, 1);
  const pending = loadPortrait();
  store.getState().closeCampaign();
  store.setState({ campaign: { id: "copy", path: "/second" } });
  const second = await loadPdf();
  const fresh = await loadPortrait();
  late.resolve(new ArrayBuffer(1));
  await assert.rejects(pending, /campaign changed/);
  assert.notEqual(first, second);
  assert.equal(await (await fetch(second)).text(), "/second");
  assert.equal(await loadPortrait(), fresh);
  assert.deepEqual(
    revoke.mock.calls.map((c) => c.arguments[0]),
    [first],
  );
  store.getState().closeCampaign();
  assert.equal(await cachedAssetUrl("player", path, playerReader), player);
  releasePlayerAssets(playerReader);
});

test("switching preview source revokes the old portrait even if the same path is denied", async (t) => {
  const { cachedAssetUrl } = await loadModule("/src/lib/asset-cache.ts");
  const revoke = t.mock.method(globalThis.URL, "revokeObjectURL");
  const allowed = t.mock.fn(async () => new ArrayBuffer(1));
  const denied = t.mock.fn(async () => {
    throw new Error("not shared");
  });
  const url = await cachedAssetUrl("player", path, allowed);
  assert.equal(await cachedAssetUrl("player", path, allowed), url);
  assert.equal(allowed.mock.calls.length, 1);
  await assert.rejects(cachedAssetUrl("player", path, denied), /not shared/);
  assert.equal(revoke.mock.calls[0].arguments[0], url);
  assert.equal(denied.mock.calls.length, 1);
});

test("a delayed denial from an old preview cannot evict the new viewer's PDF", async () => {
  const { cachedAssetUrl } = await loadModule("/src/lib/asset-cache.ts");
  const { promise, reject } = Promise.withResolvers();
  const pdf = "assets/docs/letter.pdf";
  const before = cachedAssetUrl(
    "player",
    pdf,
    () => promise,
    "application/pdf",
  );
  const allowed = async () => new ArrayBuffer(4);
  const after = await cachedAssetUrl("player", pdf, allowed, "application/pdf");
  reject(new Error("not shared"));
  await assert.rejects(before, /not shared/);
  assert.equal(
    await cachedAssetUrl("player", pdf, allowed, "application/pdf"),
    after,
  );
  globalThis.URL.revokeObjectURL(after);
});

test("native preview requests assets as anyone or as the selected player", async (t) => {
  const invoke = t.mock.fn(async () => new ArrayBuffer(1));
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
  });
  const { localPreviewSource } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  await localPreviewSource([]).readAsset(path);
  await localPreviewSource([], mira).readAsset(path);
  const native = await loadModule("/src/lib/tauri.ts");
  native.setRemoteGm(true);
  await native.storage.readSharedAsset(path, mira.id);
  assert.deepEqual(
    invoke.mock.calls.map((call) => call.arguments.slice(0, 2)),
    [
      ["read_shared_asset", { path, playerId: null, remote: false }],
      ["read_shared_asset", { path, playerId: mira.id, remote: false }],
      ["read_shared_asset", { path, playerId: mira.id, remote: true }],
    ],
  );
});

test("GM browser preview never falls back to the unrestricted asset endpoint", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    globalThis.Response.json({ error: "not shared" }, { status: 404 }),
  );
  const { localPreviewSource } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  await assert.rejects(
    localPreviewSource([], mira).readAsset(path),
    /not shared/,
  );
  assert.equal(fetch.mock.calls.length, 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/api/gm/preview-asset");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { path, playerId: mira.id });
});

test("closing the player view revokes map thumbnails and discards a delayed render before it gets a URL", async (t) => {
  const { cachedAssetUrl, releasePlayerAssets } = await loadModule(
    "/src/lib/asset-cache.ts",
  );
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const pending = Promise.withResolvers();
  const load = async (path) =>
    path.endsWith("/old.png") ? pending.promise : new ArrayBuffer(2);
  const slow = cachedAssetUrl("player", "assets/revealed/old.png", load);
  const previous = await cachedAssetUrl(
    "player",
    "assets/revealed/current.png",
    load,
  );
  releasePlayerAssets(load);
  pending.resolve(new ArrayBuffer(2));
  await assert.rejects(slow, /view changed/);
  assert.deepEqual(
    revoke.mock.calls.map((call) => call.arguments[0]),
    [previous],
  );
  const next = await cachedAssetUrl(
    "player",
    "assets/revealed/current.png",
    load,
  );
  assert.notEqual(next, previous);
  releasePlayerAssets(load);
});
