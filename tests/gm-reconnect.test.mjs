import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const reset = { campaignChanged: true, listChanged: true, elementIds: [] };
const page = (id, version) => ({
  id,
  name: id,
  version,
  body: version,
  links: [],
  tags: [],
});
async function setup() {
  const { store, storage } = await loadModule("/tests/store-fixture.mjs");
  const campaign = { id: "session" };
  const selected = page("a", "old");
  const loaded = { b: page("b", "old"), c: page("c", "same") };
  store.setState({
    campaign,
    selected,
    selectedId: "a",
    paneIds: ["b", "c"],
    loaded,
  });
  storage.getCampaign = async () => campaign;
  storage.listTrash = async () => [];
  storage.listElements = async () => [selected, loaded.b, loaded.c];
  storage.readElement = async (id) => page(id, id === "c" ? "same" : "new");
  return { store, storage };
}

test("reconnect with no changed IDs refreshes open pages and preserves unchanged editors", async () => {
  const { store } = await setup();
  await store.getState().applyDiskChanges(reset);
  const s = store.getState();
  assert.equal(s.selected.body, "new");
  assert.equal(s.loaded.b.body, "new");
  assert.deepEqual(s.revisions, { a: 1, b: 1 });
});

test("reconnect cannot replace typing during the read, failed writes or conflicts", async () => {
  const { store, storage } = await setup();
  store.setState({ conflicts: { b: true }, saveStates: { c: "failed" } });
  const reads = [];
  storage.readElement = async (id) => {
    reads.push(id);
    store.getState().setEditing("a", true);
    return page(id, "new");
  };
  await store.getState().applyDiskChanges(reset);
  assert.deepEqual(reads, ["a"]);
  assert.equal(store.getState().selected.body, "old");
  assert.deepEqual(store.getState().revisions, {});
});

test("the first live delta wins over an overlapping reset in either response order", async () => {
  for (const resetFirst of [true, false]) {
    const { store, storage } = await setup();
    const pending = [Promise.withResolvers(), Promise.withResolvers()];
    const started = [Promise.withResolvers(), Promise.withResolvers()];
    let i = 0;
    storage.readElement = async (id) => {
      if (id !== "a") return page(id, "same");
      started[i].resolve();
      return pending[i++].promise;
    };
    const apply = store.getState().applyDiskChanges;
    const first = apply(reset);
    await started[0].promise;
    const second = apply({
      campaignChanged: false,
      listChanged: false,
      elementIds: ["a"],
    });
    await started[1].promise;
    if (resetFirst) {
      pending[0].resolve(page("a", "v2"));
      await first;
      pending[1].resolve(page("a", "v3"));
    } else {
      pending[1].resolve(page("a", "v3"));
      await second;
      pending[0].resolve(page("a", "v2"));
    }
    await Promise.all([first, second]);
    assert.equal(store.getState().selected.version, "v3");
  }
});
