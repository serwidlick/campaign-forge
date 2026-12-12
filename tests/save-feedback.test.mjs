import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { storage, store } = await loadModule("/tests/store-fixture.mjs");
test("a failed save stays unsaved until a successful retry", async () => {
  const element = {
    id: "a",
    body: "initial",
    name: "A",
    tags: [],
    links: [],
    version: "one",
  };
  store.setState({ selected: element, selectedId: "a" });
  storage.saveElement = async () => {
    throw new Error("disk full");
  };
  await store.getState().saveElement("a", { body: "edit" });
  assert.equal(store.getState().saveStates.a, "failed");
  assert.equal(store.getState().selected.body, "edit");
  store.getState().clearError();
  assert.equal(store.getState().saveStates.a, "failed");
  storage.saveElement = async (input) => {
    assert.equal(input.body, "edit");
    return { ...element, ...input, version: "two" };
  };
  await store.getState().saveElement("a", {});
  assert.equal(store.getState().saveStates.a, undefined);
});
test("a restored page does not inherit failed or conflicted draft status", async () => {
  store.setState({
    saveStates: { a: "failed", b: "failed" },
    conflicts: { a: true, b: true },
  });
  storage.deleteElement = async () => {};
  storage.listElements = storage.listTrash = async () => [];
  storage.restoreElement = async (id) => ({ id });
  await store.getState().deleteElement("a");
  await store.getState().restoreElement("a");
  assert.deepEqual(store.getState().saveStates, { b: "failed" });
  assert.deepEqual(store.getState().conflicts, { b: true });
});
