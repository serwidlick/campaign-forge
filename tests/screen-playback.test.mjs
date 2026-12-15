import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";
import {
  createPlayback,
  trackPosition,
} from "../src-tauri/web/screen-playback.js";
import {
  fragmentAt,
  fragmentQueue,
  openStream,
} from "../src-tauri/web/screen-media-stream.js";

const program = { startMs: 1000, positionMs: 0, delayMs: 30 };
const music = { durationMs: 4500, delayMs: 70, fadeInMs: 500, fadeOutMs: 400 };

test("calibration, trim-relative loops, playback rate and fades share a monotonic timeline", () => {
  const at = (now, track = music) => trackPosition(program, track, now);
  assert.equal(at(1099).waiting, true);
  assert.equal(at(1100).playing, true);
  assert.equal(at(1100).gain, 0);
  assert.equal(at(1350).gain, 0.5);
  assert.equal(at(5400).gain, 0.5);
  assert.equal(at(5600).finished, true);
  const loop = {
    ...music,
    rate: 2,
    loop: true,
    loopStartMs: 400,
    loopEndMs: 1200,
  };
  assert.equal(at(1699, loop).at, 1198);
  assert.equal(at(1700, loop).at, 400);
  assert.equal(at(4500, loop).at, 400);
  assert.equal(at(4500, loop).gain, 1);
  assert.equal(at(1700, { ...loop, offsetMs: 80 }).at, 480);
  assert.equal(at(3150, { ...music, rate: 2 }).gain, 0.5);
});

test("speaker calibration delays the soundtrack without moving the picture", () => {
  const tv = { ...program, delayMs: 500 };
  const film = { ...music, kind: "video", video: { end: "hold" } };
  const soundtrack = { ...music, kind: "soundtrack" };
  assert.equal(trackPosition(tv, film, 1060).waiting, true);
  assert.equal(trackPosition(tv, film, 1200).playing, true);
  assert.equal(trackPosition(tv, soundtrack, 1200).waiting, true);
  assert.equal(trackPosition(tv, film, 2000).at, 930);
  assert.equal(trackPosition(tv, soundtrack, 2000).at, 430);
});

test("playlist slots share exclusive boundaries and repeat after speaker calibration", () => {
  // Calibration exceeds a whole round, so modulo before calibration would
  // either lose the delay or start playing a slot before the first round.
  const tv = { ...program, delayMs: 2000 };
  const slots = [
    { durationMs: 800, delayMs: 100, fadeInMs: 200, fadeOutMs: 100 },
    { durationMs: 600, delayMs: 900 },
    { durationMs: 200, delayMs: 1600 },
  ];
  const cycle = 1800;
  const at = (time, repeat = true) =>
    slots.map((slot) =>
      trackPosition(
        tv,
        repeat ? { ...slot, playlistMs: cycle } : slot,
        tv.startMs + tv.delayMs + time,
      ),
    );
  const active = (cursors) => cursors.flatMap((c, i) => (c.playing ? [i] : []));
  for (const time of [-2000, -1800, -100, -1])
    assert.ok(at(time).every((c) => c.waiting && !c.playing));
  for (const base of [0, cycle, 25 * cycle]) {
    for (const [offset, expected] of [
      [0, []],
      [99, []],
      [100, [0]],
      [899, [0]],
      [900, [1]],
      [1499, [1]],
      [1500, []],
      [1599, []],
      [1600, [2]],
      [1799, [2]],
      [1800, []],
    ]) {
      const t = base + offset;
      assert.deepEqual(active(at(t)), expected, "repeat at " + t);
      assert.deepEqual(
        active(at(t, false)),
        t < cycle ? expected : [],
        "once at " + t,
      );
    }
    assert.equal(at(base + 100)[0].gain, 0);
    assert.equal(at(base + 200)[0].gain, 0.5);
    assert.equal(at(base + 850)[0].gain, 0.5);
    const waiting = at(base + 900)[0];
    assert.ok(waiting.waiting && !waiting.finished && waiting.at === 0);
  }
  assert.ok(at(cycle, false).every((c) => c.finished));
});

test("playlist pause, seeks and speaker changes stay on the selected round", () => {
  const slot = { playlistMs: 5000, delayMs: 3000, durationMs: 2000 };
  const paused = { ...program, positionMs: 18230, paused: true };
  const cursor = trackPosition(paused, slot, 100000);
  assert.equal(cursor.at, 200);
  assert.equal(cursor.playing, false);
  const resume = { ...paused, paused: false, startMs: 101000 };
  assert.equal(trackPosition(resume, slot, 100950).waiting, true);
  assert.equal(trackPosition(resume, slot, 100950).at, 200);
  assert.equal(
    trackPosition({ ...resume, positionMs: 20030 }, slot, 100999).at,
    0,
    "preflight at a cycle boundary must not seek to the previous entry",
  );
  assert.equal(trackPosition(resume, slot, 101000).at, 200);
  assert.equal(trackPosition(resume, slot, 101100).at, 300);
  const seek = (positionMs, delayMs = 30) =>
    trackPosition({ ...resume, positionMs, delayMs }, slot, resume.startMs);
  assert.ok(seek(5029).playing);
  assert.ok(seek(5030).waiting);
  assert.ok(seek(5030, 50).playing);
  assert.equal(seek(3030).at, 0);
  assert.equal(seek(103530).at, 500);
});

test("manual cues stay at the beginning until triggered, then freeze on pause", () => {
  const cue = { ...music, manual: true };
  const waiting = trackPosition(program, cue, 60000);
  assert.equal(waiting.at, 0);
  assert.equal(waiting.playing, false);
  assert.equal(waiting.finished, false);
  const triggered = { ...cue, triggerMs: 66000 };
  assert.equal(trackPosition(program, triggered, 66020).waiting, true);
  assert.equal(trackPosition(program, triggered, 66300).at, 200);
  const paused = { ...program, paused: true, startMs: 66400 };
  assert.equal(trackPosition(paused, triggered, 90000).at, 300);
  const resume = { ...paused, paused: false, startMs: 90600 };
  const adjusted = { ...triggered, triggerMs: 90200 };
  assert.equal(trackPosition(resume, adjusted, 90600).at, 300);
  assert.equal(trackPosition(resume, adjusted, 91000).at, 700);
});

test("cinematics can hold the last sample, restore a poster or hide only the film", () => {
  const at = (end, manual = false) =>
    trackPosition(
      program,
      { ...music, manual, video: { end, posterMs: 900 } },
      60000,
    );
  assert.equal(at("poster").at, 900);
  assert.equal(at("hold", true).at, 900);
  assert.equal(at("hold").at, 4480);
  assert.equal(at("hold").hidden, false);
  assert.equal(at("blank").hidden, true);
  assert.equal(at("blank").playing, false);
});

test("fragment boundaries skip init and choose the keyframe at or before a seek", () => {
  const times = [0, 1003, 2070, 3040];
  assert.deepEqual(
    [-1, 0, 1002, 1003, 2040, 2070, 3300].map((t) => fragmentAt(times, t)),
    [1, 1, 1, 2, 2, 3, 4],
  );
});

test("clock corrections and buffered rewinds keep useful transfers, missing groups take priority", async () => {
  const track = { times: [0, 1000, 2000, 4500, 5500], durationMs: 6500 };
  const requests = [];
  const buffer = new EventTarget();
  buffer.buffered = { length: 0 };
  buffer.appendBuffer = (index) => {
    if (index)
      buffer.buffered = {
        length: 1,
        start: () => 1,
        end: () => track.times[index] / 1000,
      };
    queueMicrotask(() => buffer.dispatchEvent(new Event("updateend")));
  };
  const window = {
    AbortController,
    document: {
      createElement: () => Object.assign(new EventTarget(), { pause() {} }),
    },
    MediaSource: class extends EventTarget {
      addSourceBuffer() {
        return buffer;
      }
    },
    URL: {
      createObjectURL(media) {
        queueMicrotask(() => media.dispatchEvent(new Event("sourceopen")));
        return "blob:test";
      },
    },
  };
  const request = async (index, signal) => {
    requests.push({ index, signal });
    // Complete init and groups 2–3. Hold later requests until cancelled.
    if (index === 1 || index === 4)
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
    return index;
  };
  const stream = openStream(window, track, request, () =>
    assert.fail("stream error"),
  );
  const indices = () => requests.map((r) => r.index);
  stream.seek(1010);
  await setImmediate();
  stream.seek(2010);
  assert.deepEqual(indices(), [0, 2, 3, 4]);
  const fourth = requests.at(-1).signal;
  stream.seek(1985); // 25 ms correction puts group 4 just outside prefetch.
  assert.equal(fourth.aborted, false);
  stream.seek(2050);
  stream.seek(1200, { rate: 2 }); // Resident through 4500 ms, group 4 still useful.
  assert.equal(fourth.aborted, false);
  assert.deepEqual(indices(), [0, 2, 3, 4]);
  stream.seek(850, { rate: 2 }); // Group 1 is missing, even with 4 in range.
  assert.equal(fourth.aborted, true);
  assert.deepEqual(indices(), [0, 2, 3, 4, 1]);
  stream.freeze();
});

test("receivers report each AVC profile independently", () => {
  function report(codec) {
    const button = new EventTarget();
    const receiver = createPlayback({
      document: { getElementById: () => button },
      clearTimeout,
      URL: { createObjectURL() {} },
      MediaSource: {
        isTypeSupported: (mime) => mime === 'video/mp4; codecs="' + codec + '"',
      },
    });
    const result = receiver.report();
    receiver.dispose();
    return result;
  }
  const baseline = report("avc1.42C028");
  assert.equal(baseline.video, true);
  assert.equal(baseline.audioPlaylist, true);
  assert.equal("avcMain31" in baseline, false);
  const main = report("avc1.4D401F");
  assert.equal(main.video, false);
  assert.equal(main.avcMain31, true);
  assert.equal("avcHigh40" in main, false);
  const high = report("avc1.640028");
  assert.equal(high.video, false);
  assert.equal("avcMain31" in high, false);
  assert.equal(high.avcHigh40, true);
  assert.equal(report("avc1.4D4028"), undefined);
});

test("a shorter picture holds without moving the Show clock, audio fades or loop", () => {
  const durationMs = 7_628_615;
  const film = {
    durationMs,
    video: { end: "hold", posterMs: 900 },
    lastSampleMs: 7_628_520,
    mediaEndMs: 7_628_554,
  };
  const audio = { durationMs, lastSampleMs: 7_628_592, fadeOutMs: 100 };
  const at = (positionMs, track) =>
    trackPosition({ positionMs, startMs: 0, paused: true }, track, 8000);
  assert.equal(at(durationMs - 100, film).holdFrame, false);
  const held = at(durationMs - 40, film);
  assert.equal(held.at, film.lastSampleMs);
  assert.equal(held.holdFrame, true);
  assert.equal(held.finished, false);
  assert.equal(at(durationMs - 40, audio).at, durationMs - 40);
  assert.equal(at(durationMs - 10, audio).gain, 0.1);
  assert.equal(at(durationMs, film).finished, true);
  assert.equal(at(durationMs, { ...film, loop: true }).at, 0);
  assert.equal(at(durationMs, { ...audio, loop: true }).at, 0);
  const fast = { ...film, rate: 2, loop: true };
  assert.equal(at((durationMs - 5) / 2, fast).at, film.lastSampleMs);
  assert.equal(at((durationMs + 5) / 2, fast).at, 5);
  assert.equal(
    at(durationMs, { ...audio, lastSampleMs: durationMs + 8 }).at,
    durationMs - 1,
  );
  for (const lastSampleMs of [null, undefined, -1, "0", NaN]) {
    assert.equal(at(durationMs, { ...film, lastSampleMs }).at, durationMs - 20);
  }
});

test("a seek past shorter audio stays silent until the shared clock wraps", () => {
  const audio = {
    durationMs: 10000,
    lastSampleMs: 2006,
    mediaEndMs: 2022,
    loop: true,
  };
  const at = (positionMs) =>
    trackPosition({ positionMs, startMs: 0 }, audio, 0);
  assert.equal(at(2021).audioEnded, false);
  assert.equal(at(2022).audioEnded, true);
  assert.equal(at(8000).audioEnded, true);
  assert.equal(at(8000).finished, false);
  assert.equal(at(10000).audioEnded, false);
  assert.equal(at(10000).at, 0);
});

const fragment = (bytes = Uint8Array.of(9), headers = {}) =>
  new Response(bytes, {
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Screen-Time": "124",
      ...headers,
    },
  });

test("all tracks share three transfers and cancelled callbacks never supply clock samples", async () => {
  const samples = [],
    requests = [];
  const request = fragmentQueue(
    globalThis,
    (action, body, signal, token) =>
      new Promise((resolve) => {
        assert.equal(action, "media");
        assert.equal(token, "paired");
        requests.push({ body, signal, resolve });
      }),
    (host, sent, received) => samples.push({ host, sent, received }),
  );
  const signals = Array.from({ length: 6 }, () => new AbortController());
  const jobs = signals.map(({ signal }, index) =>
    request("paired", { index }, signal),
  );
  const done = Promise.allSettled(jobs);
  assert.equal(requests.length, 3);
  signals[0].abort();
  signals[3].abort();
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve(fragment());
  await setImmediate();
  assert.equal(requests.length, 4);
  assert.equal(requests[3].body.index, 4);
  assert.equal(samples.length, 0);
  for (const job of requests.slice(1)) job.resolve(fragment());
  await setImmediate();
  requests.at(-1).resolve(fragment());
  const results = await done;
  assert.equal(results.filter((r) => r.status === "rejected").length, 2);
  assert.equal(samples.length, 4);
  assert.ok(samples.every((s) => s.host === 124 && s.sent <= s.received));
});

test("invalid, oversized and untimed media cannot advance the receiver clock", async () => {
  for (const response of [
    new Response("{}", { status: 409 }),
    fragment(new Uint8Array()),
    fragment(undefined, { "X-Screen-Time": "-1" }),
    fragment(undefined, { "Content-Type": "image/png" }),
    fragment(undefined, { "Content-Length": "2097153" }),
    fragment(new Uint8Array(2097153)),
  ]) {
    let updates = 0;
    const request = fragmentQueue(
      globalThis,
      async () => response,
      () => updates++,
    );
    await assert.rejects(request("paired", {}, new AbortController().signal));
    assert.equal(updates, 0);
  }
});

test("the installed transport keeps the binary fragment and clock separate from picture headers", async (t) => {
  const [{ screenTransport }, { table }] = await loadModule([
    "/src/features/table/screen-transport.ts",
    "/src/lib/tauri.ts",
  ]);
  const send = screenTransport({ address: "forge.local:8080", endpoints: [] });
  const wire = Uint8Array.of(0, 200, 3, 0, 0, 0, 3, 49, 50, 52, 0, 255);
  const call = t.mock.method(table, "screenRequest", async () => wire.buffer);
  for (const result of [wire.buffer, Array.from(wire)]) {
    call.mock.mockImplementationOnce(async () => result);
    const body = { playbackId: "show", trackId: "voice", index: 2 };
    const response = await send(
      "media",
      body,
      new AbortController().signal,
      "paired",
    );
    assert.equal(
      response.headers.get("Content-Type"),
      "application/octet-stream",
    );
    assert.equal(response.headers.get("X-Screen-Time"), "124");
    assert.equal(response.headers.has("X-Screen-Frame"), false);
    assert.deepEqual(
      new Uint8Array(await response.arrayBuffer()),
      Uint8Array.of(0, 255),
    );
    assert.deepEqual(call.mock.calls.at(-1).arguments.slice(2), [
      "media",
      body,
      "paired",
    ]);
  }
});

test("late commands and pointer traffic cannot resume an expired or interrupted mix", () => {
  let now = 0;
  const elements = { film: {}, allowMedia: new EventTarget() };
  const tasks = new Set();
  const window = {
    document: { getElementById: (id) => elements[id] },
    MediaSource: { isTypeSupported: () => true },
    URL: { createObjectURL() {} },
    performance: { now: () => now },
    setTimeout(fn, ms) {
      const timer = { fn, due: now + ms };
      tasks.add(timer);
      return timer;
    },
    clearTimeout: (id) => tasks.delete(id),
  };
  const receiver = createPlayback(window, () =>
    assert.fail("no fragment should be requested"),
  );
  const active = { ...program, id: "show", seq: 3, tracks: [], stopped: true };
  const sync = (state, current = active) =>
    receiver.sync(
      { state, playback: { nowMs: now, current } },
      "paired",
      now + 15000,
    );
  sync("present");
  receiver.paint({ naturalWidth: 1600, naturalHeight: 900 });
  assert.equal(receiver.report().current.status, "stopped");
  now = 14999;
  sync("pointer");
  now = 15000;
  for (const timer of [...tasks])
    if (timer.due <= now && tasks.delete(timer)) timer.fn();
  assert.equal(receiver.report().current.status, "interrupted");
  sync("present");
  assert.equal(receiver.report().current.status, "interrupted");
  sync("present", { ...active, seq: 2 });
  assert.equal(receiver.report().current.seq, 3);
  sync("present", { ...active, seq: 4 });
  receiver.paint({ naturalWidth: 1600, naturalHeight: 900 });
  assert.equal(receiver.report().current.status, "stopped");
  receiver.sync({ state: "blank" }, "paired", now + 15000);
  assert.equal(receiver.report().current, undefined);
  assert.equal(tasks.size, 0);
  receiver.dispose();
});
