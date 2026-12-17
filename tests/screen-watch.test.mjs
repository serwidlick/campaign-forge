import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { observeScreen } = await loadModule("/src/lib/screen-watch.ts");
const address = { epoch: "host", target: 1, pairingRevision: 9 };
const frame = (version = 1, patch = {}) => ({
  ...address,
  version,
  nowMs: 5000 + version,
  waitMs: 0,
  output: { state: "present", revision: 1, frame: "first" },
  ...patch,
});

function harness(t) {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const visibility = Object.assign(new EventTarget(), { hidden: false });
  const requests = [],
    updates = [];
  const watch = observeScreen(
    address,
    (input, signal) => {
      const next = Promise.withResolvers();
      requests.push({ ...next, signal, input });
      return next.promise;
    },
    (reply) => updates.push(reply),
    visibility,
  );
  t.after(() => watch.dispose());
  return {
    requests,
    updates,
    watch,
    async reply(value) {
      requests.at(-1).resolve(value);
      await Promise.resolve();
    },
    advance(ms) {
      time += ms;
      t.mock.timers.tick(ms);
    },
    hide(hidden) {
      visibility.hidden = hidden;
      visibility.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

test("one bounded watch, a fresh snapshot after visibility changes and no stale native results", async (t) => {
  const h = harness(t);
  await h.reply(frame());
  h.advance(16);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].input.version, 1);
  h.hide(true);
  assert.ok(h.requests[1].signal.aborted);
  assert.deepEqual(h.updates, [frame(), undefined]);
  h.hide(false);
  assert.equal(h.requests[2].input.version, undefined);
  await h.reply(frame(5));
  h.requests[1].resolve(frame(2));
  await Promise.resolve();
  assert.equal(h.updates.at(-1).version, 5);
  h.advance(16);
  h.watch.dispose();
  assert.ok(h.requests.at(-1).signal.aborted);
  await h.reply(frame(7));
  assert.equal(h.updates.at(-1).version, 5);
});

test("the independent deadline clears the monitor and rejects a delayed or re-paired screen", async (t) => {
  const h = harness(t);
  await h.reply(frame());
  h.advance(16);
  h.advance(6000);
  assert.equal(h.updates.at(-1), undefined);
  assert.ok(h.requests.at(-1).signal.aborted);
  await h.reply(frame(2));
  assert.equal(h.updates.at(-1), undefined);
  h.advance(750);
  assert.equal(h.requests.at(-1).input.version, undefined);
  await h.reply(frame(3, { pairingRevision: 10 }));
  assert.equal(h.updates.at(-1), undefined);
  h.advance(750);
  await h.reply(frame(5));
  h.advance(16);
  await h.reply(frame(4));
  assert.equal(h.updates.at(-1), undefined);
});

test("same-version source revalidation can remove a card or revoke a movie", async (t) => {
  const h = harness(t);
  const { output } = frame();
  const movie = {
    ...output,
    playback: { current: { id: "video", tracks: [] } },
  };
  const withCard = {
    ...movie,
    visual: { seq: 2, layers: [{ seq: 1, cue: { visualSeq: 1 } }, { seq: 2 }] },
  };
  await h.reply(frame(1, { output: withCard }));
  h.advance(16);
  await h.reply(frame(1, { output: withCard }));
  assert.equal(h.updates.length, 1);
  h.advance(16);
  await h.reply(
    frame(1, {
      output: { ...movie, visual: { seq: 2, layers: [{ seq: 2 }] } },
    }),
  );
  assert.equal(h.updates.length, 2);
  assert.deepEqual(h.updates.at(-1).output.visual.layers, [{ seq: 2 }]);
  h.advance(16);
  await h.reply(frame(1, { output: movie }));
  assert.equal(h.updates.length, 3);
  assert.equal(h.updates.at(-1).output.visual, undefined);
  h.advance(16);
  await h.reply(
    frame(1, { output: { ...output, poster: true }, interrupted: true }),
  );
  assert.equal(h.updates.length, 4);
  assert.equal(h.updates.at(-1).output.poster, true);
  h.advance(16);
  assert.equal(h.requests.at(-1).input.playbackId, undefined);
});

test("host time excludes a held long poll and resists a 300 ms asymmetric delay", async (t) => {
  const h = harness(t);
  h.advance(2004);
  await h.reply(frame(1, { nowMs: 7000, waitMs: 2000 }));
  assert.equal(h.watch.now(), 7002);
  h.advance(1);
  h.advance(300);
  await h.reply(frame(2, { nowMs: 7003 }));
  assert.equal(h.watch.now(), 7303);
});

test("a mark update reuses only the current program index, and blank removes it", async (t) => {
  const h = harness(t);
  const output = (times, seq) => ({
    state: "present",
    revision: 1,
    frame: "first",
    pointer: { seq },
    playback: { current: { id: "video", tracks: [{ id: "track", times }] } },
  });
  const times = [0, 2000, 4000];
  await h.reply(frame(1, { output: output(times, 1) }));
  h.advance(16);
  assert.equal(h.requests.at(-1).input.playbackId, "video");
  await h.reply(frame(3, { output: output(undefined, 3) }));
  assert.equal(h.updates.at(-1).output.playback.current.tracks[0].times, times);
  h.advance(16);
  await h.reply(frame(4, { output: { state: "blank", revision: 2 } }));
  h.advance(16);
  assert.equal(h.requests.at(-1).input.playbackId, undefined);
  assert.equal(h.updates.at(-1).output.state, "blank");
});
