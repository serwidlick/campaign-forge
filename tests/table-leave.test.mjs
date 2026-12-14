import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

// The table store imports the game and presence custom elements.
globalThis.HTMLElement = class {};
const {
  afterPlayerSaves,
  createSettingWriter,
  storage,
  table,
  registerEditorFlush,
  useCampaignStore,
  useTableStore,
  createPlayerSave,
} = await loadModule("/tests/table-leave-fixture.mjs");

const leave = useTableStore.getState().leave;

test("remote GM leave keeps the connection until pending settings are saved", async (t) => {
  const campaign = { id: "world" };
  useCampaignStore.setState({ campaign });
  useTableStore.setState({ session: { gm: true } });
  const writer = createSettingWriter("travel", campaign);
  t.after(writer.register());
  const calls = [];
  table.leave = async () => calls.push("leave");
  storage.getCampaign = async () => campaign;
  storage.updateCampaign = async ({ extra }) => {
    calls.push(extra.travel);
    if (calls.length === 1) throw Error("offline");
    return { ...campaign, ...extra };
  };
  writer.queue({ hoursPerDay: 6 });
  await leave();
  assert.ok(useTableStore.getState().session);
  assert.ok(useCampaignStore.getState().campaign);
  writer.retry();
  await leave();
  assert.deepEqual(calls, [{ hoursPerDay: 6 }, { hoursPerDay: 6 }, "leave"]);
  assert.equal(useCampaignStore.getState().campaign, null);
});

test("a remote GM leaving from the banner stays connected until the draft is saved", async (t) => {
  const page = { id: "a", name: "A", body: "before", tags: [], links: [] };
  useCampaignStore.setState({ selectedId: page.id, selected: page });
  useTableStore.setState({ session: { gm: true } });
  let draft = "after";
  const calls = [];
  t.after(
    registerEditorFlush(() => {
      if (draft) {
        void useCampaignStore.getState().saveElement("a", { body: draft });
        draft = null;
      }
    }),
  );
  table.leave = async () => calls.push("leave");
  storage.saveElement = async () => {
    throw Error("offline");
  };
  await leave();
  assert.ok(useTableStore.getState().session);
  assert.equal(useCampaignStore.getState().selected.body, "after");
  assert.deepEqual(calls, []);
  storage.saveElement = async ({ body }) => {
    calls.push(body);
    return { ...page, body };
  };
  await useCampaignStore.getState().saveElement("a", {});
  await leave();
  assert.deepEqual(calls, ["after", "leave"]);
  assert.equal(useCampaignStore.getState().selected, null);
});

test("leaving drains player changes including new edits during an in-flight save", async (t) => {
  useTableStore.setState({ session: { gm: false } });
  const save = createPlayerSave(600);
  t.after(save.register());
  const first = Promise.withResolvers();
  const calls = [];
  table.leave = async () => calls.push("leave");
  save.queue(() => {
    calls.push("first");
    return first.promise;
  });
  const leaving = leave();
  save.queue(async () => {
    calls.push("second");
    return true;
  });
  assert.deepEqual(calls, ["first"]);
  first.resolve(true);
  await leaving;
  assert.deepEqual(calls, ["first", "second", "leave"]);
});

test("a failed player draft blocks leave until explicit retry succeeds or the draft is discarded", async (t) => {
  const save = createPlayerSave(400);
  t.after(save.register());
  const calls = [];
  table.leave = async () => calls.push("leave");
  for (const action of ["retry", "discard"]) {
    useTableStore.setState({ session: { gm: false } });
    calls.length = 0;
    save.queue(async () => calls.push("save") > 1);
    await leave();
    await leave();
    assert.ok(useTableStore.getState().session);
    assert.deepEqual(calls, ["save"]);
    save[action]();
    await leave();
    assert.deepEqual(
      calls,
      action === "retry" ? ["save", "save", "leave"] : ["save", "leave"],
    );
  }
});

test("leaving after switching pages waits for the previous page's save", async () => {
  useTableStore.setState({ session: { gm: false } });
  const save = createPlayerSave(400);
  const unmount = save.register();
  const request = Promise.withResolvers();
  const calls = [];
  table.leave = async () => calls.push("leave");
  save.queue(() => request.promise);
  unmount();
  const leaving = leave();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  request.resolve(true);
  await leaving;
  assert.deepEqual(calls, ["leave"]);
});

test("a failed page switch preserves the editor and blocks a subsequent leave", async (t) => {
  useTableStore.setState({ session: { gm: false } });
  const save = createPlayerSave(600);
  const unmount = save.register();
  t.after(unmount);
  const calls = [];
  table.leave = async () => calls.push("leave");
  save.queue(async () => calls.push("save") > 1);
  const switchPage = () =>
    afterPlayerSaves(() => {
      unmount();
      calls.push("switch");
    });
  assert.equal(await switchPage(), false);
  await leave();
  assert.deepEqual(calls, ["save"]);
  assert.ok(useTableStore.getState().session);
  save.retry();
  assert.equal(await switchPage(), true);
  await leave();
  assert.deepEqual(calls, ["save", "save", "switch", "leave"]);
});

test("a player note must save before deletion so trash keeps the latest body", async (t) => {
  const save = createPlayerSave(600);
  t.after(save.register());
  let body = "previous";
  let trashed;
  const remove = async () => {
    trashed = body;
  };
  save.queue(async () => false);
  assert.equal(await afterPlayerSaves(remove), false);
  assert.equal(trashed, undefined);
  save.queue(async () => {
    body = "newest";
    return true;
  });
  assert.equal(await afterPlayerSaves(remove), true);
  assert.equal(trashed, "newest");
});
