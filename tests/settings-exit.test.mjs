import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";

const {
  calendarOf,
  createSettingWriter,
  flushCampaignSaves,
  invalidCalendarDates,
  storage,
  store,
  travelOf,
} = await loadModule("/tests/settings-exit-fixture.mjs");

const campaign = { id: "world" };
const calendar = { ...calendarOf(campaign), name: "Dawn" };
const travel = structuredClone(travelOf(campaign));
travel.paces[0].label = "Walking";

test.beforeEach(() => {
  store.setState({ campaign, error: null });
});

async function exit() {
  if (!(await flushCampaignSaves())) return false;
  store.getState().closeCampaign();
  return true;
}

for (const [key, draft] of Object.entries({ calendar, travel })) {
  test(`leaving during the ${key} debounce saves the draft before closing`, async (t) => {
    const writer = createSettingWriter(key, campaign);
    t.after(writer.register());
    const writes = [];
    storage.updateCampaign = async ({ extra }) => {
      writes.push(extra);
      return { ...campaign, ...extra };
    };
    writer.queue(draft);
    assert.equal(await exit(), true);
    assert.deepEqual(writes, [{ [key]: draft }]);
  });
}

test("leaving waits for a second settings edit queued behind a slow save after unmount", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const writer = createSettingWriter("calendar", campaign);
  const unmount = writer.register();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const writes = [];
  storage.updateCampaign = async ({ expected, extra }) => {
    writes.push([expected.calendar?.name, extra.calendar.name]);
    await (writes.length === 1 ? first.promise : second.promise);
    return { ...campaign, ...extra };
  };
  writer.queue(calendar);
  t.mock.timers.tick(550);
  await setImmediate();
  assert.deepEqual(writes, [[undefined, "Dawn"]]);
  writer.queue({ ...calendar, name: "Morning" });
  t.mock.timers.tick(550);
  unmount();
  const leaving = exit();
  await setImmediate();
  assert.ok(store.getState().campaign);
  first.resolve();
  await setImmediate();
  assert.deepEqual(writes, [
    [undefined, "Dawn"],
    ["Dawn", "Morning"],
  ]);
  assert.ok(store.getState().campaign);
  second.resolve();
  assert.equal(await leaving, true);
});

for (const action of ["retry", "edit"]) {
  test(`a failed settings save blocks exit until a successful ${action}`, async (t) => {
    const writer = createSettingWriter("calendar", campaign);
    t.after(writer.register());
    storage.getCampaign = async () => campaign;
    const writes = [];
    storage.updateCampaign = async ({ extra }) => {
      writes.push(extra.calendar.name);
      if (writes.length === 1) throw Error("offline");
      return { ...campaign, ...extra };
    };
    writer.queue(calendar);
    assert.equal(await exit(), false);
    assert.ok(store.getState().campaign);
    assert.match(store.getState().error, /offline/);
    if (action === "retry") writer.retry();
    else {
      store.getState().setError("Unrelated error");
      writer.queue({ ...calendar, name: "Morning" });
    }
    assert.equal(await exit(), true);
    assert.equal(
      store.getState().error,
      action === "retry" ? null : "Unrelated error",
    );
    assert.deepEqual(writes, ["Dawn", action === "retry" ? "Dawn" : "Morning"]);
  });
}

test("exit rechecks calendar dates and cancel discards an invalid edit", async (t) => {
  const events = [];
  const writer = createSettingWriter(
    "calendar",
    campaign,
    (draft) => invalidCalendarDates(draft, events).length === 0,
  );
  t.after(writer.register());
  const writes = [];
  storage.updateCampaign = async ({ extra }) => {
    writes.push(extra);
    return { ...campaign, ...extra };
  };
  writer.queue({ ...calendar, months: [{ name: "Dawn", days: 28 }] });
  events.push({ type: "event", when: { year: 1, month: 1, day: 30 } });
  assert.equal(await exit(), false);
  writer.cancel();
  assert.equal(await exit(), true);
  assert.deepEqual(writes, []);
});

test("exit waits for direct settings writes and checks for new edits during the wait", async (t) => {
  const writer = createSettingWriter("travel", campaign);
  t.after(writer.register());
  const host = Promise.withResolvers();
  const writes = [];
  storage.updateCampaign = async ({ extra }) => {
    writes.push(extra);
    await host.promise;
    return { ...campaign, ...extra };
  };
  const saving = store.getState().updateCampaignSettings({ gmName: "Mira" });
  const leaving = exit();
  await setImmediate();
  writer.queue(travel);
  host.resolve();
  assert.equal(await saving, true);
  assert.equal(await leaving, true);
  assert.deepEqual(writes, [{ gmName: "Mira" }, { travel }]);
});

test("a paused calendar can save once a conflicting event is corrected elsewhere", async (t) => {
  const events = [{ type: "event", when: { year: 1, month: 1, day: 30 } }];
  const writer = createSettingWriter(
    "calendar",
    campaign,
    (draft) => invalidCalendarDates(draft, events).length === 0,
  );
  t.after(writer.register());
  const writes = [];
  storage.updateCampaign = async ({ extra }) => {
    writes.push(extra);
    return { ...campaign, ...extra };
  };
  const shorter = { ...calendar, months: [{ name: "Dawn", days: 28 }] };
  writer.queue(shorter);
  assert.equal(await exit(), false);
  assert.deepEqual(writes, []);
  events[0].when.day = 28;
  assert.equal(await exit(), true);
  assert.deepEqual(writes, [{ calendar: shorter }]);
});

for (const action of ["retry", "discard"]) {
  test(`an unmounted panel retains its latest draft for ${action} after a failed write`, async () => {
    const writer = createSettingWriter("calendar", campaign);
    const unmount = writer.register();
    const first = Promise.withResolvers();
    const writes = [];
    storage.getCampaign = async () => campaign;
    storage.updateCampaign = async ({ extra }) => {
      writes.push(extra.calendar.name);
      if (writes.length === 1) return first.promise;
      return { ...campaign, ...extra };
    };
    writer.queue(calendar);
    const writing = writer.flush();
    await setImmediate();
    writer.queue({ ...calendar, name: "Morning" });
    unmount();
    first.reject(Error("offline"));
    assert.equal(await writing, false);
    assert.equal(await exit(), false);
    const [draft] = store.getState().unsavedSettings;
    assert.equal(draft.key, "calendar");
    await store.getState().resolveSetting(draft, action);
    assert.equal(await exit(), true);
    assert.deepEqual(
      writes,
      action === "retry" ? ["Dawn", "Morning"] : ["Dawn"],
    );
  });
}
