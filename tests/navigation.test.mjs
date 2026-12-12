import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { storage, store, registerEditorFlush } = await loadModule(
  "/tests/navigation-fixture.mjs",
);
const make = (id) => ({
  id,
  name: id,
  body: "old",
  version: "v1",
  tags: [],
  links: [],
});
test("drain drafts while the old main and side editors can still save", async (t) => {
  const writes = [];
  storage.readElement = async (id) => make(id);
  storage.saveElement = async (input) => {
    await Promise.resolve();
    writes.push([input.id, input.body]);
    return { ...make(input.id), ...input, version: "v2" };
  };
  const actions = store.getState();
  await actions.select("a");
  let id = "a";
  const stop = registerEditorFlush(() => {
    if (id) {
      void actions.saveElement(id, { body: "draft" });
      id = null;
    }
  });
  t.after(stop);
  await actions.select("b");
  assert.deepEqual(writes, [["a", "draft"]]);
  await actions.openInPane("c");
  id = "c";
  await actions.closePane("c");
  assert.deepEqual(writes.at(-1), ["c", "draft"]);
  assert.equal(store.getState().loaded.c, undefined);
  storage.saveElement = async () => {
    throw Error("write failed");
  };
  id = "b";
  await actions.select("a");
  assert.equal(store.getState().selected.id, "b");
  assert.equal(store.getState().selected.body, "draft");
  storage.deleteElement = async () => {};
  storage.listElements = storage.listTrash = async () => [];
  storage.restoreElement = async (id) => make(id);
  await actions.deleteElement("b");
  await actions.restoreElement("b");
  await actions.select("a");
  assert.equal(store.getState().selected.id, "a");
});
