import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { storage, store } = await loadModule("/tests/store-fixture.mjs");

test("only changed settings are sent, with the original value and explicit deletion", async () => {
  const initial = {
    id: "world",
    calendar: { days: 30 },
    players: [],
    gmName: "Mira",
  };
  store.setState({ campaign: initial });
  const saved = {
    id: "world",
    calendar: { days: 28 },
    travel: 4,
    players: [{ id: "a" }],
  };
  let request;
  storage.updateCampaign = async (input) => {
    request = input;
    return saved;
  };
  assert.ok(
    await store
      .getState()
      .updateCampaignSettings({ travel: 4, gmName: undefined }),
  );
  assert.deepEqual(request, {
    campaignId: "world",
    expected: { travel: null, gmName: "Mira" },
    extra: { travel: 4, gmName: null },
  });
  assert.deepEqual(store.getState().campaign, saved);
});

test("a stale draft keeps its original base and reloads on a rejected save", async () => {
  const initial = { id: "world", players: [{ id: "a", gm: true }] };
  const latest = { id: "world", players: [{ id: "a", gm: false }] };
  store.setState({ campaign: latest });
  let request;
  storage.updateCampaign = async (input) => {
    request = input;
    throw Error("players changed");
  };
  storage.getCampaign = async () => latest;
  assert.equal(
    await store.getState().updateCampaignSettings({ players: [] }, initial),
    false,
  );
  assert.deepEqual(request.expected.players, initial.players);
  assert.deepEqual(store.getState().campaign, latest);
  assert.match(store.getState().error, /players changed/);
});

test("two quick edits to a setting use the preceding save as their base", async () => {
  let value = 1;
  store.setState({ campaign: { id: "world", travel: value } });
  const writes = [];
  storage.updateCampaign = async ({ expected, extra }) => {
    writes.push([expected.travel, extra.travel]);
    await Promise.resolve();
    value = extra.travel;
    return { id: "world", travel: value };
  };
  const save = store.getState().updateCampaignSettings;
  const first = save({ travel: 2 });
  const second = save({ travel: 3 });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(writes, [
    [1, 2],
    [2, 3],
  ]);
  assert.equal(store.getState().campaign.travel, 3);
});

test("a failed settings request reverts local changes even if the host is offline", async () => {
  const initial = { id: "world", gmName: "Mira" };
  store.setState({ campaign: initial });
  storage.updateCampaign = storage.getCampaign = async () => {
    throw Error("offline");
  };
  const save = store.getState().updateCampaignSettings;
  assert.deepEqual(
    await Promise.all([save({ gmName: null }), save({ travel: 3 })]),
    [false, false],
  );
  assert.deepEqual(store.getState().campaign, initial);
});
