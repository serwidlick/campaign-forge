import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

// The app's side of a host restart: the real table store and its sync loop,
// with the host replaced. The table store imports custom elements, and
// offering to resume a table is for the desktop app only.
globalThis.HTMLElement = class {};
globalThis.window = Object.assign(new EventTarget(), {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  __TAURI_INTERNALS__: {
    invoke: async () => null,
    transformCallback: () => 0,
  },
});
// No wait before asking for the seat back.
Math.random = () => 0;
const { table, useCampaignStore, useTableStore, createPlayerSave } =
  await loadModule("/tests/table-recovery-fixture.mjs");
const store = useTableStore;

const info = (run, id = "table") => ({
  name: "The Salt Road",
  version: 1,
  run,
  table: id,
});
const seated = (run, extra = {}) => ({
  address: "192.168.1.20:4310",
  playerName: "Mira",
  playerId: "mira",
  gm: false,
  info: info(run),
  ...extra,
});
const frame = (extra = {}) => ({
  version: 1,
  gm: false,
  spotlight: null,
  spotlightSeq: 0,
  delta: { reset: true, removed: [], upserts: [] },
  ...extra,
});

/** Joins a table, and hands over the socket's frames. */
async function sit(t, session = seated("one")) {
  const waiting = [];
  const calls = { rejoin: 0, left: 0, subscribed: [] };
  table.nextEvent = (subscribe) => {
    calls.subscribed.push(subscribe);
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  table.leave = async () => void calls.left++;
  table.join = async () => session;
  table.hostInfo = async () => info("two");
  table.rejoin = async () => {
    calls.rejoin++;
    return { session: seated("two") };
  };
  await store.getState().join(session.address, session.playerName, "123456");
  assert.equal(store.getState().session?.playerName, "Mira");
  const settle = () => new Promise((done) => setTimeout(done, 20));
  t.after(async () => {
    await store.getState().leave();
    waiting.forEach((w) => w.resolve(frame()));
  });
  return {
    calls,
    async send(next) {
      waiting.shift().resolve(next);
      await settle();
    },
    async fail() {
      waiting.shift().reject("could not reach the table");
      await settle();
    },
    async lose() {
      waiting.shift().reject("TABLE_UNAUTHORIZED");
      await settle();
    },
  };
}

function draft(t) {
  const sent = [];
  const save = createPlayerSave(60_000);
  const stop = save.register();
  t.after(stop);
  save.queue(async () => Boolean(sent.push("half a note")));
  return { save, sent };
}

test("the same person comes back to the same page with their drafts", async (t) => {
  const host = await sit(t);
  await host.send(frame());
  const { seat, chat, theories, readMarks } = store.getState();
  const { save, sent } = draft(t);
  await host.lose();
  const now = store.getState();
  assert.equal(host.calls.rejoin, 1);
  assert.equal(now.session.info.run, "two");
  // The screen's key, and everything on it, are the ones from before.
  assert.equal(now.seat, seat);
  assert.equal(now.chat, chat);
  assert.equal(now.theories, theories);
  assert.equal(now.readMarks, readMarks);
  assert.equal(now.notice, null);
  assert.equal(host.calls.left, 0);
  // The new host is asked for everything from the start.
  assert.deepEqual(host.calls.subscribed, [true, false, true]);
  assert.ok(save.queued());
  assert.equal(await save.flush(), true);
  assert.deepEqual(sent, ["half a note"]);
});

test("somebody else, or another role, starts afresh without the drafts", async (t) => {
  const changes = [
    { playerId: "tam", playerName: "Tam" },
    { playerId: null },
    { playerName: "Mirabel" },
  ];
  for (const change of changes) {
    const host = await sit(t);
    table.rejoin = async () => ({ session: seated("two", change) });
    const { seat, chat } = store.getState();
    const { save, sent } = draft(t);
    await host.lose();
    assert.equal(store.getState().seat, seat + 1);
    assert.notEqual(store.getState().chat, chat);
    assert.ok(!save.queued());
    await save.flush();
    assert.deepEqual(sent, []);
    await store.getState().leave();
  }
});

test("a removed device, another campaign and an older host are never rejoined", async (t) => {
  for (const now of [info("one"), info("two", "other"), { name: "Old" }]) {
    const host = await sit(t);
    table.hostInfo = async () => now;
    await host.lose();
    assert.equal(host.calls.rejoin, 0);
    assert.equal(store.getState().session, null);
    assert.ok(store.getState().notice);
    assert.equal(host.calls.left, 1);
  }
});

test("a refusal fills in the join form and says why", async (t) => {
  const host = await sit(t);
  table.rejoin = async () => ({ refused: "the table is full" });
  await host.lose();
  const { session, lostSeat, notice } = store.getState();
  assert.equal(session, null);
  assert.deepEqual(lostSeat, { address: "192.168.1.20:4310", name: "Mira" });
  assert.match(notice, /the table is full/);
});

test("a table that went down is offered for its own campaign only", async () => {
  const gone = {
    startedAt: "2026-12-27T19:00:00Z",
    lastSeen: "2026-12-27T20:14:00Z",
  };
  table.goneTable = async () => gone;
  useCampaignStore.setState({ campaign: null });
  await store.getState().findGoneTable();
  assert.equal(store.getState().gone, null);
  useCampaignStore.setState({ campaign: { id: "salt" } });
  await store.getState().findGoneTable();
  assert.deepEqual(store.getState().gone, gone);

  // A failure leaves the offer, with the reason.
  table.resumeHosting = async () => {
    throw "no free port";
  };
  assert.equal(await store.getState().resumeHosting(), false);
  assert.equal(store.getState().error, "no free port");
  assert.deepEqual(store.getState().gone, gone);
  table.resumeHosting = async () => ({
    code: "123456",
    players: [],
    roster: [],
  });
  assert.equal(await store.getState().resumeHosting(), true);
  assert.equal(store.getState().hosting.code, "123456");
  assert.equal(store.getState().gone, null);
  store.setState({ hosting: null });

  await store.getState().findGoneTable();
  let forgotten = 0;
  table.forgetGoneTable = async () => void forgotten++;
  await store.getState().forgetGoneTable();
  assert.equal(forgotten, 1);
  assert.equal(store.getState().gone, null);
});

/** Runs the retry waits at once, and moves the clock by hand. */
function fastRetries(t) {
  const { setTimeout: real } = globalThis;
  const { now } = Date;
  let clock = now();
  globalThis.setTimeout = (fn, ms, ...args) =>
    real(fn, ms >= 1000 ? 0 : ms, ...args);
  Date.now = () => clock;
  t.after(() => {
    globalThis.setTimeout = real;
    Date.now = now;
  });
  return (ms) => (clock += ms);
}

test("after three failed tries the app looks for the table elsewhere", async (t) => {
  const pass = fastRetries(t);
  const host = await sit(t);
  const searches = [];
  table.findMoved = () => new Promise((done) => searches.push(done));
  await host.send(frame());
  await host.fail();
  await host.fail();
  assert.equal(searches.length, 0);
  await host.fail();
  assert.equal(searches.length, 1);
  // The old address is still tried, and searches keep their distance.
  await host.fail();
  assert.equal(searches.length, 1);
  searches[0](null);
  pass(15_000);
  await host.fail();
  assert.equal(searches.length, 2);
  assert.equal(store.getState().session.address, "192.168.1.20:4310");

  const { seat, chat } = store.getState();
  searches[1](seated("one", { address: "172.20.10.2:4310" }));
  await host.send(frame());
  const now = store.getState();
  assert.equal(now.session.address, "172.20.10.2:4310");
  assert.equal(now.connection, "connected");
  assert.equal(now.seat, seat);
  assert.equal(now.chat, chat);

  // A frame starts the count again.
  pass(15_000);
  await host.fail();
  await host.fail();
  assert.equal(searches.length, 2);
});

test("a table found after leaving changes nothing", async (t) => {
  fastRetries(t);
  const host = await sit(t);
  let found;
  table.findMoved = () => new Promise((done) => (found = done));
  for (let i = 0; i < 3; i++) await host.fail();
  await store.getState().leave();
  found(seated("one", { address: "172.20.10.2:4310" }));
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(store.getState().session, null);
});
