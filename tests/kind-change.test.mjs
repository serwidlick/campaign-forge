import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const page = {
  id: "x",
  type: "lore",
  name: "Bridge",
  tags: [],
  links: [],
  body: "local",
  version: "v1",
};

test("a stale kind change preserves the draft and blocks the next autosave", async () => {
  const { store, storage } = await loadModule("/tests/store-fixture.mjs");
  store.setState({ selected: page, selectedId: page.id });
  let calls = 0;
  storage.changeElementKind = async (id, kind, version) => {
    calls++;
    assert.deepEqual([id, kind, version], ["x", "location", "v1"]);
    throw new Error("conflict: changed on disk");
  };
  const actions = store.getState();
  await actions.changeElementKind("x", "location");
  assert.equal(store.getState().conflicts.x, true);
  let saved = false;
  storage.saveElement = async () => {
    saved = true;
  };
  await actions.saveElement("x", { body: "new draft" });
  await actions.changeElementKind("x", "location");
  assert.equal(calls, 1);
  assert.equal(saved, false);
  assert.deepEqual(store.getState().selected, { ...page, body: "new draft" });
});

test("a side pane moves after a pending save and passes the new version to its next edit", async () => {
  const { store, storage } = await loadModule("/tests/store-fixture.mjs");
  store.setState({ paneIds: ["x"], loaded: { x: page } });
  const versions = [];
  storage.listElements = async () => [];
  storage.saveElement = async (input) => {
    versions.push(input.baseVersion);
    return {
      ...page,
      ...input,
      version: input.baseVersion === "v1" ? "v2" : "v4",
    };
  };
  storage.changeElementKind = async (_id, type, version) => {
    versions.push(version);
    return {
      ...page,
      type,
      version: "v3",
      path: "elements/location/bridge.md",
    };
  };
  const a = store.getState();
  await Promise.all([
    a.saveElement("x", { body: "new draft" }),
    a.changeElementKind("x", "location"),
    a.saveElement("x", { name: "Bridge renamed" }),
  ]);
  assert.deepEqual(versions, ["v1", "v2", "v3"]);
  assert.equal(store.getState().loaded.x.type, "location");
  assert.equal(store.getState().loaded.x.body, "new draft");
});
