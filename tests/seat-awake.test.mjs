import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

globalThis.HTMLElement = class {};
const saved = new Map();
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
};
const { GIVE_UP_MS, keepSeatAwake, table, useKeepScreenOn, useTableStore } =
  await loadModule("/tests/seat-awake-fixture.mjs");

const onAtFirst = useKeepScreenOn.getState().on;
const seat = (patch) => useTableStore.setState(patch);
const PLAYER = { gm: false, playerName: "Tam" };

function phone(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // MainActivity.kt: the screen stays on for either.
  const lock = { display: false, seated: false };
  const sent = [];
  globalThis.window = {
    campaignForgeDisplay: {
      postMessage: (mode) => (lock.display = mode === "display"),
    },
    campaignForgeAwake: {
      postMessage(message) {
        sent.push(message);
        lock.seated = message === "on";
      },
    },
  };
  seat({ session: null, connection: "connected" });
  useKeepScreenOn.getState().set(true);
  const stop = keepSeatAwake();
  t.after(() => {
    stop();
    delete globalThis.window;
  });
  return {
    sent,
    awake: () => lock.display || lock.seated,
    minutes: (n) => t.mock.timers.tick(n * 60_000),
  };
}

test("a phone sleeps as usual until its player says otherwise", (t) => {
  const { sent } = phone(t);
  assert.equal(onAtFirst, false);
  useKeepScreenOn.getState().set(onAtFirst);
  seat({ session: PLAYER });
  assert.deepEqual(sent, ["off"]);
});

test("starts off, on while seated, off after leaving", (t) => {
  const { sent } = phone(t);
  assert.deepEqual(sent, ["off"]);
  seat({ session: PLAYER });
  seat({ session: { ...PLAYER, playerName: "Tamsin" } });
  assert.deepEqual(sent, ["off", "on"]);
  seat({ session: null });
  assert.deepEqual(sent, ["off", "on", "off"]);
});

test("a GM's device is not a seated player", (t) => {
  const { sent } = phone(t);
  seat({ session: { gm: true } });
  assert.deepEqual(sent, ["off"]);
  seat({ session: PLAYER });
  assert.equal(sent.at(-1), "on");
  seat({ session: { gm: true } });
  assert.equal(sent.at(-1), "off");
});

test("gives up five minutes after losing the table", (t) => {
  const { sent, minutes } = phone(t);
  assert.equal(GIVE_UP_MS, 5 * 60_000);
  seat({ session: PLAYER });
  seat({ connection: "reconnecting" });
  minutes(4);
  // Every failed try says "reconnecting" again. That is not a new start.
  seat({ connection: "reconnecting", elements: [] });
  assert.equal(sent.at(-1), "on");
  minutes(1);
  assert.equal(sent.at(-1), "off");
  // The table is back after all.
  seat({ connection: "connected" });
  assert.equal(sent.at(-1), "on");
});

test("a reconnection in time starts the five minutes over", (t) => {
  const { sent, minutes } = phone(t);
  seat({ session: PLAYER });
  seat({ connection: "reconnecting" });
  minutes(4);
  seat({ connection: "connected" });
  minutes(4);
  seat({ connection: "reconnecting" });
  minutes(4);
  assert.deepEqual(sent, ["off", "on"]);
  minutes(1);
  assert.equal(sent.at(-1), "off");
});

test("leaving while disconnected leaves no timer for the next table", (t) => {
  const { sent, minutes } = phone(t);
  seat({ session: PLAYER });
  seat({ connection: "reconnecting" });
  minutes(4);
  seat({ session: null });
  seat({ session: PLAYER, connection: "connected" });
  minutes(10);
  assert.deepEqual(sent, ["off", "on", "off", "on"]);
});

test("the setting is saved and takes effect at once", (t) => {
  const { sent } = phone(t);
  seat({ session: PLAYER });
  useKeepScreenOn.getState().set(false);
  assert.equal(sent.at(-1), "off");
  assert.equal(saved.get("cf.keepScreenOn"), "0");
  seat({ connection: "reconnecting" });
  seat({ connection: "connected" });
  assert.equal(sent.at(-1), "off");
  useKeepScreenOn.getState().set(true);
  assert.equal(sent.at(-1), "on");
});

test("display mode and a seat do not cancel each other", (t) => {
  const { awake } = phone(t);
  window.campaignForgeDisplay.postMessage("display");
  seat({ session: PLAYER });
  seat({ session: null });
  assert.ok(awake(), "leaving a table keeps a display on");
  seat({ session: PLAYER });
  window.campaignForgeDisplay.postMessage("exit");
  assert.ok(awake(), "leaving display mode keeps a player's screen on");
  seat({ session: null });
  assert.ok(!awake());
});

test("without the Android channel nothing breaks", (t) => {
  globalThis.window = {};
  t.after(() => delete globalThis.window);
  const stop = keepSeatAwake();
  seat({ session: PLAYER });
  seat({ session: null });
  stop();
});

test("the host's own switch is saved, and told to a running table", async (t) => {
  t.after(() => seat({ hosting: null, session: null }));
  const calls = [];
  table.setKeepAwake = async (on) => {
    calls.push(on);
    return { awake: { state: on ? "on" : "off", onBattery: false } };
  };
  const { setKeepAwake } = useTableStore.getState();
  assert.equal(useTableStore.getState().keepAwake, true, "on by default");
  await setKeepAwake(false);
  assert.deepEqual(calls, [], "nothing to tell before hosting");
  assert.equal(saved.get("cf.keepAwakeWhileHosting"), "0");
  seat({ hosting: {} });
  await setKeepAwake(true);
  assert.deepEqual(calls, [true]);
  assert.equal(useTableStore.getState().hosting.awake.state, "on");
  // At someone else's table as a GM, theirs is not ours to change.
  seat({ session: { gm: true } });
  await setKeepAwake(false);
  assert.deepEqual(calls, [true]);
});
