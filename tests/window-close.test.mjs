import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement = class {};
const {
  createPlayerSave,
  createSettingSave,
  handleWindowClose,
  registerEditorFlush,
  storage,
  useCampaignStore,
} = await loadModule("/tests/table-leave-fixture.mjs");

function desktop(t) {
  let prompts = 0;
  let cancellations = 0;
  globalThis.window = {};
  globalThis.document = { activeElement: null };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  return {
    close(discard = false) {
      window.confirm = () => {
        prompts++;
        return discard;
      };
      return handleWindowClose({ preventDefault: () => cancellations++ });
    },
    prompts: () => prompts,
    cancellations: () => cancellations,
  };
}

test("desktop close saves a queued player note before the timer fires", async (t) => {
  const win = desktop(t);
  const note = createPlayerSave(600);
  t.after(note.register());
  const write = t.mock.fn(async () => true);
  note.queue(write);
  await win.close();
  assert.equal(write.mock.callCount(), 1);
  assert.equal(note.busy(), false);
  assert.equal(win.prompts(), 0);
  assert.equal(win.cancellations(), 0);
});

test("desktop close waits for an in-flight sheet save and its next edit", async (t) => {
  const win = desktop(t);
  const sheet = createPlayerSave(400);
  t.after(sheet.register());
  const first = Promise.withResolvers();
  const calls = [];
  sheet.queue(() => first.promise);
  sheet.retry();
  const closing = win.close().then(() => calls.push("close"));
  sheet.queue(async () => {
    calls.push("latest");
    return true;
  });
  await setImmediate();
  assert.deepEqual(calls, []);
  first.resolve(true);
  await closing;
  assert.deepEqual(calls, ["latest", "close"]);
  assert.equal(win.prompts(), 0);
  assert.equal(win.cancellations(), 0);
});

test("a failed player save keeps its draft unless the player confirms discard", async (t) => {
  const win = desktop(t);
  const note = createPlayerSave(600);
  t.after(note.register());
  const write = t.mock.fn(async () => false);
  note.queue(write);
  await win.close();
  assert.equal(win.prompts(), 1);
  assert.equal(win.cancellations(), 1);
  assert.equal(note.queued(), true);

  await win.close(true);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(win.prompts(), 2);
  assert.equal(win.cancellations(), 1);
});

test("desktop close lets the GM stay to resolve a page conflict", async (t) => {
  const win = desktop(t);
  useCampaignStore.setState({ paneIds: ["a"], conflicts: { a: true } });
  t.after(() => useCampaignStore.getState().closeCampaign());
  await win.close();
  assert.equal(win.prompts(), 1);
  assert.equal(win.cancellations(), 1);
});

test("desktop close checks pending campaign settings as well as pages", async (t) => {
  const win = desktop(t);
  const settings = createSettingSave();
  t.after(settings.register());
  settings.queue(async () => false);
  await win.close();
  assert.equal(win.prompts(), 1);
  assert.equal(win.cancellations(), 1);
  assert.equal(settings.queued(), true);
});

test("desktop close commits focused GM fields and waits for both queues before one discard prompt", async (t) => {
  const win = desktop(t);
  const page = { id: "a", name: "A", body: "", tags: [], links: [] };
  useCampaignStore.setState({ selectedId: page.id, selected: page });
  t.after(() => useCampaignStore.getState().closeCampaign());
  let draft;
  document.activeElement = new HTMLElement();
  document.activeElement.blur = () => {
    draft = ["fresh"];
  };
  t.after(
    registerEditorFlush(() => {
      if (!draft) return;
      void useCampaignStore.getState().saveElement(page.id, { tags: draft });
      draft = null;
    }),
  );
  const write = Promise.withResolvers();
  t.mock.method(storage, "saveElement", () => write.promise);
  const player = createPlayerSave(400);
  t.after(player.register());
  player.queue(async () => false);
  const closing = win.close();
  await setImmediate();
  assert.deepEqual(storage.saveElement.mock.calls[0].arguments[0].tags, [
    "fresh",
  ]);
  assert.equal(win.prompts(), 0);
  write.reject(new Error("offline"));
  await closing;
  assert.equal(win.prompts(), 1);
  assert.equal(win.cancellations(), 1);
});
