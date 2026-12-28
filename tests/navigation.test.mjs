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

function campaign(t, layout = null) {
  const saved = new Map([["cf.layout.game", JSON.stringify(layout)]]);
  globalThis.localStorage = {
    getItem: (key) => saved.get(key),
    setItem: (key, value) => saved.set(key, value),
  };
  t.after(() => {
    delete globalThis.localStorage;
    store.getState().closeCampaign();
  });
  const meta = { id: "game", path: "/game" };
  store.getState().closeCampaign();
  store.setState({ campaign: meta, error: null });
  storage.getCampaign = async () => meta;
  storage.listElements = async () => ["a", "b", "c", "d", "e"].map(make);
  storage.listTrash = async () => [];
  storage.readElement = async (id) => make(id);
  return () => JSON.parse(saved.get("cf.layout.game"));
}

test("a failed main read keeps the main editor, side columns and persisted layout together", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  await a.openInPane("b");
  const before = store.getState();
  storage.readElement = async () => {
    throw Error("offline");
  };
  assert.equal(await a.navigate("b"), "failed");
  const failed = store.getState();
  assert.equal(failed.selectedId, "a");
  assert.equal(failed.mainVisit, before.mainVisit);
  assert.equal(failed.selected, before.selected);
  assert.equal(failed.loaded, before.loaded);
  assert.deepEqual(persisted(), { selectedId: "a", paneIds: ["b"] });
  assert.deepEqual(failed.failedNavigation, {
    id: "b",
    pane: false,
    message: "offline",
  });
  storage.readElement = async () => make("wrong");
  assert.equal(await a.select("b"), "failed");
  assert.equal(store.getState().selectedId, "a");
  storage.readElement = async (id) => make(id);
  assert.equal(await a.select("b"), "main");
  assert.equal(store.getState().mainVisit, before.mainVisit + 1);
  assert.deepEqual(persisted(), { selectedId: "b", paneIds: [] });
  assert.deepEqual(store.getState().loaded, {});
  assert.equal(store.getState().error, null);
});

test("a fourth pane evicts the oldest only after a successful retry", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  assert.equal(await a.openInPane("a"), "main");
  for (const id of ["b", "c", "d"]) await a.openInPane(id);
  const gate = Promise.withResolvers();
  storage.readElement = () => gate.promise;
  const opening = a.openInPane("e");
  await Promise.resolve();
  assert.deepEqual(store.getState().paneIds, ["b", "c", "d"]);
  gate.reject(Error("try again"));
  assert.equal(await opening, "failed");
  const { failedNavigation: retry, paneIds, loaded } = store.getState();
  assert.deepEqual(paneIds, ["b", "c", "d"]);
  assert.deepEqual(Object.keys(loaded), paneIds);
  assert.deepEqual(persisted().paneIds, paneIds);
  assert.equal(retry.pane, true);
  storage.readElement = async (id) => make(id);
  assert.equal(await a.navigate(retry.id, { pane: retry.pane }), "pane");
  assert.deepEqual(store.getState().paneIds, ["c", "d", "e"]);
  assert.deepEqual(Object.keys(store.getState().loaded), persisted().paneIds);
  assert.equal(store.getState().failedNavigation, null);
});

test("late reads and errors cannot displace a newer choice or cross a reopened campaign", async (t) => {
  campaign(t);
  const a = store.getState();
  await a.select("a");
  for (const stale of ["reply", "error", "reopen"]) {
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    storage.readElement = () => {
      started.resolve();
      return gate.promise;
    };
    const opening = a.select("b");
    await started.promise;
    if (stale === "reopen") {
      a.closeCampaign();
      store.setState({
        campaign: a.campaign,
        selected: make("a"),
        selectedId: "a",
      });
    } else {
      storage.readElement = async (id) => ({ ...make(id), body: "new" });
      await a.select("b");
    }
    if (stale === "error") gate.reject(Error("old failure"));
    else gate.resolve(make("b"));
    assert.equal(await opening, "cancelled");
    assert.equal(
      store.getState().selected.body,
      stale === "reopen" ? "old" : "new",
    );
    assert.equal(store.getState().error, null);
  }
});

test("a draft typed during a slow pane read must save before its editor can be evicted", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  for (const id of ["b", "c", "d"]) await a.openInPane(id);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.readElement = () => {
    started.resolve();
    return gate.promise;
  };
  const opening = a.openInPane("e");
  await started.promise;
  storage.saveElement = async () => {
    throw Error("write failed");
  };
  let draft = true;
  t.after(
    registerEditorFlush(() => {
      if (!draft) return;
      draft = false;
      void a.saveElement("b", { body: "last word" });
    }),
  );
  gate.resolve(make("e"));
  assert.equal(await opening, "cancelled");
  assert.equal(store.getState().loaded.b.body, "last word");
  assert.deepEqual(persisted().paneIds, ["b", "c", "d"]);
  assert.equal(store.getState().error, "write failed");
});

test("a newer panel choice cancels a delayed page open without dismissing the panel", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  const visit = store.getState().mainVisit;
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.readElement = () => {
    started.resolve();
    return gate.promise;
  };
  const opening = a.navigate("b");
  await started.promise;
  a.cancelNavigation();
  gate.resolve(make("b"));
  assert.equal(await opening, "cancelled");
  assert.equal(store.getState().mainVisit, visit);
  assert.equal(persisted().selectedId, "a");
});

test("deleting a pane during a read removes only that page, even with a slow list refresh", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  await a.openInPane("b");
  const deleted = Promise.withResolvers();
  const refreshing = Promise.withResolvers();
  const listed = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.deleteElement = () => deleted.promise;
  storage.listElements = () => {
    refreshing.resolve();
    return listed.promise;
  };
  storage.readElement = () => {
    started.resolve();
    return gate.promise;
  };
  const removing = a.deleteElement("b");
  const opening = a.select("c");
  await started.promise;
  deleted.resolve();
  await refreshing.promise;
  assert.deepEqual(persisted().paneIds, []);
  listed.resolve([make("a"), make("c")]);
  await removing;
  gate.resolve(make("c"));
  assert.equal(await opening, "main");
  assert.deepEqual(persisted(), { selectedId: "c", paneIds: [] });
  assert.deepEqual(store.getState().loaded, {});
});

test("a pending read of the deleted page cannot bring it back", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.readElement = () => {
    started.resolve();
    return gate.promise;
  };
  storage.deleteElement = async () => {};
  const opening = a.select("b");
  await started.promise;
  await a.deleteElement("b");
  gate.resolve(make("b"));
  assert.equal(await opening, "cancelled");
  assert.equal(persisted().selectedId, "a");
});

test("closing a side column does not cancel an unrelated main page read", async (t) => {
  const persisted = campaign(t);
  const a = store.getState();
  await a.select("a");
  await a.openInPane("b");
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.readElement = () => {
    started.resolve();
    return gate.promise;
  };
  const opening = a.navigate("c");
  await started.promise;
  await a.closePane("b");
  gate.resolve(make("c"));
  assert.equal(await opening, "main");
  assert.deepEqual(persisted(), { selectedId: "c", paneIds: [] });
});

test("an early manual selection retains saved side columns when restoration finishes", async (t) => {
  const persisted = campaign(t, { selectedId: "a", paneIds: ["b", "c"] });
  const a = store.getState();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  storage.readElement = async (id) => {
    if (id === "b") {
      started.resolve();
      await gate.promise;
    }
    return make(id);
  };
  const restoring = a.restore();
  await started.promise;
  await a.navigate("c");
  await a.openInPane("d");
  gate.resolve();
  await restoring;
  assert.deepEqual(persisted(), { selectedId: "c", paneIds: ["b", "d"] });
  assert.equal(store.getState().loaded.b.id, "b");
  assert.equal(store.getState().loaded.d.id, "d");
  assert.equal(store.getState().loaded.c, undefined);
});

test("only one campaign switch can reach storage at a time", async (t) => {
  campaign(t);
  const a = store.getState();
  const gate = Promise.withResolvers();
  const paths = [];
  storage.openCampaign = async (path) => {
    paths.push(path);
    await gate.promise;
    throw Error("unavailable");
  };
  storage.createCampaign = async (path) => {
    paths.push(path);
    throw Error("unexpected creation");
  };
  const opening = a.openCampaign("/first");
  assert.equal(await a.openCampaign("/second"), false);
  await a.createCampaign("/third", "Third");
  assert.deepEqual(paths, ["/first"]);
  gate.resolve();
  assert.equal(await opening, false);
  assert.equal(store.getState().busy, false);
});

for (const choice of ["panel", "failed", "clear"]) {
  test(`a ${choice} action during startup restores only the intended selection`, async (t) => {
    const persisted = campaign(t, { selectedId: "a", paneIds: ["b"] });
    const a = store.getState();
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    storage.readElement = async (id) => {
      if (id === "b") {
        started.resolve();
        await gate.promise;
      }
      if (id === "c") throw Error("offline");
      return make(id);
    };
    const restoring = a.restore();
    await started.promise;
    if (choice === "panel") a.cancelNavigation();
    else if (choice === "failed") assert.equal(await a.select("c"), "failed");
    else await a.select(null);
    gate.resolve();
    await restoring;
    const expected = choice === "clear" ? null : "a";
    assert.equal(store.getState().selectedId, expected);
    assert.equal(store.getState().mainVisit, a.mainVisit);
    assert.deepEqual(persisted(), { selectedId: expected, paneIds: ["b"] });
    if (choice === "failed")
      assert.equal(store.getState().failedNavigation.id, "c");
  });
}

for (const restoring of [false, true]) {
  test(`reread a changed page during ${restoring ? "layout restoration" : "navigation"}`, async (t) => {
    campaign(t, { selectedId: "b", paneIds: ["c"] });
    const a = store.getState();
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    let reads = 0;
    storage.readElement = async (id) => {
      if (id === "b" && ++reads > 1) return { ...make("b"), version: "v2" };
      if (id === (restoring ? "c" : "b")) {
        started.resolve();
        await gate.promise;
      }
      return make(id);
    };
    const opening = restoring ? a.restore() : a.select("b");
    await started.promise;
    await a.applyDiskChanges({
      elementIds: ["b"],
      versions: { b: "v2" },
      listChanged: false,
      campaignChanged: false,
    });
    gate.resolve();
    await opening;
    assert.equal(store.getState().selected.version, "v2");
    assert.equal(reads, 2);
    if (restoring) assert.equal(store.getState().loaded.c.id, "c");
  });
}

test("restoring a saved layout omits unreadable and duplicate columns without leaving a loading pane", async (t) => {
  campaign(t, { selectedId: "a", paneIds: ["a", "b", "b", "c"] });
  storage.readElement = async (id) => {
    if (id === "b") throw Error("missing");
    return make(id);
  };
  await store.getState().restore();
  const { selected, paneIds, loaded, failedNavigation } = store.getState();
  assert.equal(selected.id, "a");
  assert.deepEqual(paneIds, ["c"]);
  assert.equal(loaded.c.id, "c");
  assert.equal(failedNavigation.id, "b");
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

for (const [opened, main, panes] of [
  ["c", "a", ["b", "c"]],
  ["b", "a", ["b"]],
  ["a", null, ["b", "a"]],
]) {
  test(`a column (${opened}) opened beside a held view during startup survives restoration`, async (t) => {
    const persisted = campaign(t, { selectedId: "a", paneIds: ["b"] });
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    let first = true;
    storage.readElement = async (id) => {
      if (id === "a" && first) {
        first = false;
        started.resolve();
        await gate.promise;
      }
      return make(id);
    };
    const saved = [];
    storage.saveElement = async (input) => {
      saved.push(input.body);
      return { ...make(input.id), ...input, version: "v2" };
    };
    const a = store.getState();
    const restoring = a.restore();
    await started.promise;
    t.after(a.holdMain());
    assert.equal(await a.navigate(opened, { pane: true }), "pane");
    await a.saveElement(opened, { body: "typed" });
    gate.resolve();
    await restoring;
    const { selectedId, paneIds, loaded } = store.getState();
    assert.equal(selectedId, main);
    assert.deepEqual(paneIds, panes);
    assert.deepEqual(Object.keys(loaded).sort(), [...panes].sort());
    assert.equal(loaded[opened].body, "typed");
    await a.saveElement(opened, { body: "and more" });
    assert.deepEqual(saved, ["typed", "and more"]);
    assert.deepEqual(persisted(), { selectedId: main, paneIds: panes });
  });
}
