import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement = class {};
const {
  createSettingSave,
  handleWindowClose,
  storage,
  table,
  useCampaignStore: campaign,
  useTableStore: rooms,
} = await loadModule("/tests/table-leave-fixture.mjs");

test.beforeEach(() => {
  globalThis.document = { activeElement: null };
  campaign.setState({ campaign: { id: "a", path: "/world" } });
  rooms.setState({ hosting: null, remindBeforeHosting: false });
});

test.afterEach(() => {
  campaign.getState().closeCampaign();
  delete globalThis.document;
});

test("the browser cannot request a campaign archive", async () => {
  await assert.rejects(storage.backupCampaign(), /computer that holds/);
});

test("only a local desktop GM can open the native backup dialog", async (t) => {
  const invoke = t.mock.fn(async () => null);
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
  });
  const desktop = await loadModule("/src/lib/tauri.ts");
  await desktop.storage.backupCampaign();
  desktop.setRemoteGm(true);
  await assert.rejects(desktop.storage.backupCampaign(), /computer that holds/);
  assert.equal(invoke.mock.callCount(), 1);
  assert.equal(invoke.mock.calls[0].arguments[0], "backup_campaign");
});

test("without reminders, continue and host still starts immediately", async (t) => {
  const host = t.mock.method(table, "startHosting", async () => ({}));
  const save = t.mock.method(storage, "backupCampaign", async () => null);
  await rooms.getState().startHosting();
  assert.equal(host.mock.callCount(), 1);
  assert.equal(host.mock.calls[0].arguments[0], true);
  assert.equal(save.mock.callCount(), 0);
});

test("backup commits the focused field, waits for saves, and protects the in-flight ZIP", async (t) => {
  const writer = createSettingSave();
  t.after(writer.register());
  const write = Promise.withResolvers();
  const archive = Promise.withResolvers();
  const field = new HTMLElement();
  field.blur = () => writer.queue(() => write.promise);
  document.activeElement = field;
  const save = t.mock.method(storage, "backupCampaign", () => archive.promise);
  const running = campaign.getState().backUp();
  await setImmediate();
  assert.equal(save.mock.callCount(), 0);
  write.resolve(true);
  await setImmediate();
  assert.equal(save.mock.callCount(), 1);
  assert.equal(await campaign.getState().backUp(), false);
  const preventDefault = t.mock.fn();
  await handleWindowClose({ preventDefault });
  assert.equal(preventDefault.mock.callCount(), 1);
  archive.resolve("/backups/session.zip");
  assert.equal(await running, true);
  assert.match(campaign.getState().backupNotice, /session\.zip/);
  assert.equal(campaign.getState().backingUp, false);
});

test("continue and host waits for the reminder choice and the saved ZIP", async (t) => {
  const calls = [];
  t.mock.method(storage, "backupCampaign", async () => {
    calls.push("save");
    return "/backups/session.zip";
  });
  t.mock.method(table, "startHosting", async (broadcast) => {
    calls.push({ broadcast });
    return {};
  });
  const { setBackupReminder, startHosting } = rooms.getState();
  setBackupReminder(true);
  await startHosting();
  assert.deepEqual(calls, []);
  await startHosting(false, "save");
  assert.deepEqual(calls, ["save", { broadcast: false }]);
  assert.equal(rooms.getState().hostBusy, false);
});

test("save conflicts, cancellation and archive errors stop hosting until an explicit skip", async (t) => {
  const host = t.mock.method(table, "startHosting", async () => ({}));
  const save = t.mock.method(storage, "backupCampaign", async () => null);
  const { startHosting, setBackupReminder } = rooms.getState();
  setBackupReminder(true);
  campaign.setState({ paneIds: ["note"], conflicts: { note: true } });
  await startHosting(true, "save");
  assert.equal(save.mock.callCount(), 0);
  assert.match(campaign.getState().backupNotice, /unsaved edits/);
  campaign.setState({ conflicts: {} });
  await startHosting(true, "save");
  assert.match(campaign.getState().backupNotice, /cancelled/);
  save.mock.mockImplementation(async () => {
    throw Error("Disk full");
  });
  await startHosting(true, "save");
  assert.match(campaign.getState().backupNotice, /Disk full/);
  assert.equal(host.mock.callCount(), 0);
  await startHosting(true, "skip");
  assert.equal(host.mock.callCount(), 1);
  assert.equal(save.mock.callCount(), 2);
});

test("a pending backup never starts a table for another campaign", async (t) => {
  const host = t.mock.method(table, "startHosting", async () => ({}));
  const save = t.mock.method(storage, "backupCampaign");
  for (const other of [
    { id: "a", path: "/restored" },
    { id: "b", path: "/world" },
  ]) {
    campaign.setState({ campaign: { id: "a", path: "/world" } });
    const archive = Promise.withResolvers();
    save.mock.mockImplementation(() => archive.promise);
    const running = rooms.getState().startHosting(true, "save");
    await setImmediate();
    campaign.setState({ campaign: other });
    archive.resolve("/backups/original.zip");
    await running;
    assert.equal(host.mock.callCount(), 0);
    assert.equal(campaign.getState().backupNotice, null);
  }
});
