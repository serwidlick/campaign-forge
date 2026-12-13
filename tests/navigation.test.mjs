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
  let inTrash;
  storage.deleteElement = async () => {
    inTrash = { ...store.getState().selected };
  };
  storage.listElements = storage.listTrash = async () => [];
  storage.restoreElement = async () => inTrash;
  assert.equal(await actions.deleteElement("b"), false);
  assert.equal(inTrash, undefined);
  assert.equal(store.getState().selected.body, "draft");
  storage.saveElement = async (input) => ({ ...input, version: "v3" });
  await actions.saveElement("b", {});
  assert.equal(await actions.deleteElement("b"), true);
  await actions.restoreElement("b");
  assert.equal(store.getState().selected.body, "draft");
  await actions.select("a");
  assert.equal(store.getState().selected.id, "a");
});

test("delete waits for the last draft before moving the saved file to trash", async (t) => {
  const a = store.getState();
  let disk = make("page");
  let trashed;
  store.setState({ selected: disk, selectedId: disk.id });
  let patch = { body: "last edit", tags: ["new"] };
  t.after(
    registerEditorFlush(() => {
      if (!patch) return;
      void a.saveElement("page", patch);
      patch = null;
    }),
  );
  const gate = Promise.withResolvers();
  storage.saveElement = async (input) => {
    await gate.promise;
    disk = { ...disk, ...input, version: "v2" };
    return disk;
  };
  storage.listElements = storage.listTrash = async () => [];
  storage.deleteElement = async () => {
    trashed = disk;
  };
  storage.restoreElement = async () => trashed;
  const removing = a.deleteElement("page");
  await Promise.resolve();
  assert.equal(trashed, undefined);
  gate.resolve();
  assert.equal(await removing, true);
  await a.restoreElement("page");
  assert.equal(store.getState().selected.body, "last edit");
  assert.deepEqual(store.getState().selected.tags, ["new"]);
});
