import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";
import videoCases from "./video-profiles.json" with { type: "json" };
import {
  createPlayback,
  cueDucksMusic,
  trackPosition,
} from "../src-tauri/web/screen-playback.js";
import {
  fragmentAt,
  fragmentQueue,
  openStream,
} from "../src-tauri/web/screen-media-stream.js";

const program = { startMs: 1000, positionMs: 0, delayMs: 30 };
function samples(durationMs) {
  return { durationMs, mediaEndMs: durationMs, lastSampleMs: durationMs - 1 };
}
const music = { ...samples(4500), delayMs: 70, fadeInMs: 500, fadeOutMs: 400 };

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
    { ...samples(800), delayMs: 100, fadeInMs: 200, fadeOutMs: 100 },
    { ...samples(600), delayMs: 900 },
    { ...samples(200), delayMs: 1600 },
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
  const slot = { playlistMs: 5000, delayMs: 3000, ...samples(2000) };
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

test("jumping or pausing one group leaves video, loops and triggered dialogue on the scene clock", () => {
  const mix = { startMs: 1000, positionMs: 500, delayMs: 0 };
  const track = {
    ...samples(2000),
    playlistMs: 4000,
    delayMs: 2000,
    groupPositionMs: 2000,
    groupFromMs: 1500,
  };
  const rain = { ...samples(500), loop: true };
  const film = { ...samples(12000), video: { end: "hold" } };
  const line = { ...samples(1000), manual: true, triggerMs: 1750 };
  assert.equal(trackPosition(mix, track, 1999).waiting, true);
  assert.equal(trackPosition(mix, track, 2000).playing, true);
  assert.equal(trackPosition(mix, track, 2100).at, 100);
  assert.equal(trackPosition(mix, rain, 2100).at, 100);
  assert.equal(trackPosition(mix, film, 2100).at, 1600);
  assert.equal(trackPosition(mix, line, 2100).at, 350);
  const held = { ...track, groupPositionMs: 2100, groupPaused: true };
  assert.equal(trackPosition(mix, held, 15000).at, 100);
  assert.equal(trackPosition(mix, held, 15000).playing, false);
  const paused = { ...mix, positionMs: 1600, paused: true };
  assert.equal(trackPosition(paused, track, 15000).at, 100);
  assert.equal(trackPosition(paused, track, 15000).playing, false);
  const resumed = { ...paused, paused: false, startMs: 15000 };
  assert.equal(trackPosition(resumed, track, 15100).at, 200);
  assert.equal(trackPosition(resumed, held, 15100).at, 100);
  assert.equal(trackPosition(resumed, track, 19000).at, 100);
});

test("calibrated jumps never borrow the end of the skipped recording", () => {
  const slot = 10000;
  const target = 2 * slot;
  for (const playlistMs of [undefined, 3 * slot]) {
    for (const delayMs of [0, 1000, 2000]) {
      const tv = { ...program, delayMs };
      const tracks = [0, slot, target].map((start) => ({
        ...samples(slot),
        delayMs: start,
        playlistMs,
        groupFromMs: 1250,
        groupPositionMs: target,
        playlistSeekMs: target,
      }));
      const jump = tv.startMs + 1250;
      const heard = (time) =>
        tracks.flatMap((t, i) => {
          const c = trackPosition(tv, t, jump + time);
          return c.playing ? [[i, c.at]] : [];
        });
      assert.deepEqual(heard(-1), []);
      if (delayMs) assert.deepEqual(heard(0), []);
      assert.deepEqual(heard(delayMs - 1), []);
      assert.deepEqual(heard(delayMs), [[2, 0]]);
      assert.deepEqual(heard(delayMs + 150), [[2, 150]]);
      assert.deepEqual(heard(delayMs + slot), playlistMs ? [[0, 0]] : []);
    }
  }
});

test("playlist seek boundaries survive pause and Show without delaying continuous audio again", () => {
  const tv = { ...program, delayMs: 1000 };
  const entry = { ...samples(10000), delayMs: 10000, playlistSeekMs: 10000 };
  const previous = { ...entry, delayMs: 0 };
  for (const groupFromMs of [0, 5000]) {
    // Continue on a new scene clock, or resume on the original one.
    const at = (position, elapsed, t = entry) =>
      trackPosition(
        tv,
        { ...t, groupFromMs, groupPositionMs: position },
        tv.startMs + groupFromMs + elapsed,
      );
    assert.equal(at(10400, 599, previous).playing, false);
    assert.equal(at(10400, 599).waiting, true);
    assert.equal(at(10400, 600).at, 0);
    assert.equal(at(10400, 600).playing, true);
    assert.equal(at(11700, 0).at, 700);
    assert.equal(at(11700, 0).playing, true);
  }
  // A scene-wide seek has no independent group origin.
  const seeked = { ...tv, positionMs: 10000 };
  assert.equal(trackPosition(seeked, previous, tv.startMs).playing, false);
  assert.equal(trackPosition(seeked, entry, tv.startMs + 1000).playing, true);
});

test("ducking follows audible cues through delay, overlap, mute, pause and stop", () => {
  const cue = {
    manual: true,
    duckMusic: true,
    ...samples(400),
    delayMs: 25,
    triggerMs: 2000,
    level: 1,
  };
  const lowered = (now, ...tracks) =>
    cueDucksMusic({ ...program, tracks }, now);
  assert.equal(lowered(2054, cue), false);
  assert.equal(lowered(2055, cue), true);
  assert.equal(lowered(2455, cue), false);
  assert.equal(lowered(2455, cue, { ...cue, triggerMs: 2200 }), true);
  assert.equal(lowered(2455, cue, { ...cue, triggerMs: null }), false);
  for (const change of [
    { muted: true },
    { level: 0 },
    { duckMusic: false },
    { triggerMs: null },
  ])
    assert.equal(lowered(2100, { ...cue, ...change }), false);
  assert.equal(
    cueDucksMusic(
      { ...program, tracks: [cue], startMs: 2100, paused: true },
      2200,
    ),
    false,
  );
});

test("linked sounds use the visual clock and stop ducking at the exact visual deadline", () => {
  const cue = {
    manual: true,
    ...samples(30000),
    triggerMs: 2000,
    level: 1,
    duckMusic: true,
    visualLinked: true,
    visualEndMs: 5000,
  };
  for (const paused of [true, false]) {
    const mix = { ...program, startMs: 1000, paused, tracks: [cue] };
    assert.equal(trackPosition(mix, cue, 2029).playing, false);
    assert.equal(trackPosition(mix, cue, 2030).playing, true);
    assert.equal(trackPosition(mix, cue, 4999).at, 2969);
    assert.equal(cueDucksMusic(mix, 4999), true);
    assert.equal(trackPosition(mix, cue, 5000).finished, true);
    assert.equal(trackPosition(mix, cue, 5000).playing, false);
    assert.equal(cueDucksMusic(mix, 5000), false);
    const held = { ...cue, visualEndMs: undefined };
    assert.equal(trackPosition(mix, held, 5000).playing, true);
    assert.equal(trackPosition(mix, held, 32030).finished, true);
    assert.equal(trackPosition(mix, music, 5000).playing, !paused);
  }
});

test("manual repeat honours speaker delay, wraps, pause, retrigger and Stop", () => {
  const cue = {
    ...music,
    manual: true,
    ...samples(400),
    triggerMs: 2000,
    loop: true,
    loopStartMs: 80,
    loopEndMs: 320,
    level: 1,
    duckMusic: true,
  };
  const mix = { ...program, tracks: [cue] };
  assert.equal(trackPosition(mix, cue, 2099).waiting, true);
  assert.equal(cueDucksMusic(mix, 2099), false);
  assert.equal(trackPosition(mix, cue, 2100).playing, true);
  for (const wrap of [2420, 2660, 2900, 3140]) {
    assert.equal(trackPosition(mix, cue, wrap - 1).at, 319);
    assert.equal(trackPosition(mix, cue, wrap).at, 80);
    assert.equal(cueDucksMusic(mix, wrap), true);
  }
  const paused = { ...mix, paused: true, startMs: 3200 };
  assert.equal(trackPosition(paused, cue, 9000).at, 140);
  assert.equal(cueDucksMusic(paused, 9000), false);
  const resumed = { ...cue, triggerMs: cue.triggerMs + 5800 };
  assert.equal(trackPosition(mix, resumed, 9000).at, 140);
  const retriggered = { ...cue, triggerMs: 9000 };
  assert.equal(trackPosition(mix, retriggered, 9100).at, 0);
  assert.equal(
    cueDucksMusic({ ...mix, tracks: [{ ...cue, muted: true }] }, 9900),
    false,
  );
  const stopped = { ...cue, triggerMs: null };
  assert.equal(trackPosition(mix, stopped, 9900).playing, false);
  assert.equal(cueDucksMusic({ ...mix, tracks: [stopped] }, 9900), false);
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
      { ...music, manual, lastSampleMs: 4480, video: { end, posterMs: 900 } },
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
  const track = { times: [0, 1000, 2000, 4500, 5500], ...samples(6500) };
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

test("a seek whose group was skipped starts again at the clock", async () => {
  let clock = 2840;
  let player;
  const asked = [];
  const window = {
    AbortController,
    performance: { now: () => clock },
    setTimeout() {},
    clearTimeout() {},
    document: {
      getElementById: () => new EventTarget(),
      createElement() {
        let at = 0;
        player = Object.assign(new EventTarget(), {
          readyState: 0,
          seeking: false,
          paused: true,
          async play() {},
          pause() {},
          removeAttribute() {},
          load() {},
        });
        Object.defineProperty(player, "currentTime", {
          get: () => at,
          set(seconds) {
            at = seconds;
            player.seeking = true;
          },
        });
        return player;
      },
    },
    MediaSource: class extends EventTarget {
      static isTypeSupported() {
        return true;
      }
      addSourceBuffer() {
        return Object.assign(new EventTarget(), {
          buffered: { length: 0 },
          appendBuffer() {
            player.readyState = 1;
            queueMicrotask(() => this.dispatchEvent(new Event("updateend")));
          },
        });
      }
    },
    URL: {
      createObjectURL(source) {
        queueMicrotask(() => source.dispatchEvent(new Event("sourceopen")));
        return "blob:music";
      },
      revokeObjectURL() {},
    },
  };
  // Only the start of the file arrives before the clock moves on.
  const receiver = createPlayback(window, async (_, { index }) => {
    asked.push(index);
    if (index) return new Promise(() => {});
    return fragment(undefined, { "X-Screen-Time": String(clock) });
  });
  const music = {
    id: "music",
    kind: "music",
    mime: 'audio/mp4; codecs="mp4a.40.2"',
    lowerDuringCues: false,
    ...samples(10000),
    times: Array.from({ length: 10 }, (_, second) => second * 1000),
    level: 1,
  };
  const sync = () => {
    const current = {
      id: "show",
      seq: 1,
      startMs: 0,
      positionMs: 0,
      volume: 1,
    };
    const playback = { nowMs: clock, current: { ...current, tracks: [music] } };
    receiver.sync({ state: "present", frame: "a", playback }, "paired", 15000);
  };
  sync();
  receiver.paint({ naturalWidth: 1280, naturalHeight: 720 });
  while (asked.length < 2) await setImmediate();
  sync();
  assert.equal(player.currentTime, 2.84);
  assert.deepEqual(asked, [0, 3]);
  // The picture kept the page busy. Nothing asks for group 3 any more.
  clock = 3080;
  sync();
  await setImmediate();
  assert.deepEqual(asked, [0, 3, 4]);
  assert.equal(player.currentTime, 3.08);
  // Group 4 is still on its way. Another seek would only start again.
  clock = 3400;
  sync();
  assert.equal(player.currentTime, 3.08);
  receiver.dispose();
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
  for (const [codec, flag] of videoCases) {
    const caps = report(codec);
    if (!flag) {
      assert.equal(caps, undefined, codec);
      continue;
    }
    for (const key of ["multiVideo", "audioPlaylist", "audioGroups"])
      assert.ok(!(key in caps));
    assert.equal(caps.video, flag === "video", codec);
    for (const [, other] of videoCases) {
      if (!other || other === "video") continue;
      assert.equal(caps[other], other === flag ? true : undefined, codec);
    }
  }
});

test("a shorter picture holds without moving the Show clock, audio fades or loop", () => {
  const durationMs = 7_628_615;
  const film = {
    durationMs,
    video: { end: "hold", posterMs: 900 },
    lastSampleMs: 7_628_520,
    mediaEndMs: 7_628_554,
  };
  const audio = {
    durationMs,
    mediaEndMs: durationMs,
    lastSampleMs: 7_628_592,
    fadeOutMs: 100,
  };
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
    at(durationMs, {
      ...audio,
      lastSampleMs: durationMs + 8,
      mediaEndMs: durationMs + 20,
    }).at,
    durationMs - 1,
  );
  for (const mediaEndMs of [null, undefined, film.lastSampleMs, NaN]) {
    assert.throws(
      () => at(durationMs, { ...film, mediaEndMs }),
      /sample bounds/,
    );
  }
  for (const lastSampleMs of [null, undefined, -1, "0", NaN]) {
    assert.throws(
      () => at(durationMs, { ...film, lastSampleMs }),
      /sample bounds/,
    );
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

test("a linked fragment retired before the next poll cannot close the mix", async () => {
  const players = [];
  const revoked = [];
  const requests = new Map();
  const window = {
    AbortController,
    performance: { now: () => 124 },
    setTimeout() {},
    clearTimeout() {},
    document: {
      getElementById: () => new EventTarget(),
      createElement() {
        const player = Object.assign(new EventTarget(), {
          readyState: 4,
          currentTime: 0,
          paused: false,
          async play() {},
          pause() {},
          removeAttribute() {},
          load() {},
        });
        players.push(player);
        return player;
      },
    },
    MediaSource: class extends EventTarget {
      static isTypeSupported() {
        return true;
      }
      addSourceBuffer() {
        return Object.assign(new EventTarget(), {
          buffered: { length: 0 },
          appendBuffer() {},
        });
      }
    },
    URL: {
      createObjectURL(source) {
        queueMicrotask(() => source.dispatchEvent(new Event("sourceopen")));
        return "blob:" + players.length;
      },
      revokeObjectURL(url) {
        revoked.push(url);
      },
    },
  };
  const receiver = createPlayback(window, async (_, { trackId }) => {
    if (trackId === "music" || trackId === "sibling") return fragment();
    return new Promise((resolve) => requests.set(trackId, resolve));
  });
  const music = {
    id: "music",
    kind: "music",
    mime: 'audio/mp4; codecs="mp4a.40.2"',
    lowerDuringCues: true,
    ...samples(10000),
    times: [0],
    level: 1,
  };
  const linked = (id) => ({
    ...music,
    kind: "effect",
    id,
    manual: true,
    triggerMs: 0,
    visualLinked: true,
  });
  const keep = [music, linked("sibling")];
  const sync = (seq, extras = []) => {
    const current = {
      id: "show",
      seq,
      startMs: 0,
      positionMs: 0,
      volume: 1,
      tracks: [...keep, ...extras],
    };
    receiver.sync(
      { state: "present", frame: "picture", playback: { nowMs: 124, current } },
      "paired",
      15000,
    );
  };
  sync(1);
  receiver.paint({ naturalWidth: 1280, naturalHeight: 720 });
  await setImmediate();
  sync(1);
  assert.equal(receiver.report().current.status, "playing");
  const wave = { ...linked("wave"), duckMusic: true };
  sync(2, [wave]);
  await setImmediate();
  requests.get("wave")(new Response("{}", { status: 409 }));
  await setImmediate();
  assert.deepEqual(revoked, ["blob:3"]);
  // A delayed snapshot must not retry the missing stream or duck music.
  sync(2, [wave]);
  assert.equal(players.length, 3);
  assert.equal(players[0].volume, 1);
  assert.equal(receiver.report().current.status, "playing");
  assert.deepEqual(receiver.report().current.failedLinks, ["wave"]);
  sync(3);
  assert.equal(receiver.report().current.failedLinks, undefined);
  assert.equal(players.length, 3);
  assert.equal(receiver.report().current.status, "playing");
  // Drain failures in bounded batches as the host removes each voice.
  const batch = ["a", "b", "c"].map(linked);
  sync(4, batch);
  await setImmediate();
  for (const { id } of batch)
    requests.get(id)(new Response("{}", { status: 409 }));
  await setImmediate();
  assert.deepEqual(receiver.report().current.failedLinks, ["a", "b"]);
  sync(5, batch.slice(2));
  assert.deepEqual(receiver.report().current.failedLinks, ["c"]);
  sync(6);
  assert.equal(receiver.report().current.status, "playing");
  assert.equal(revoked.length, 4);
  // A TV may also run out of decoders before a channel has been registered.
  const create = window.document.createElement;
  window.document.createElement = () => {
    throw new Error("Decoder unavailable");
  };
  sync(7, [linked("unavailable")]);
  window.document.createElement = create;
  assert.deepEqual(receiver.report().current.failedLinks, ["unavailable"]);
  assert.equal(receiver.report().current.status, "playing");
  sync(8, [linked("broken")]);
  await setImmediate();
  Object.defineProperty(players.at(-1), "readyState", {
    get() {
      throw new Error("Decoder lost");
    },
  });
  sync(8, [linked("broken")]);
  assert.deepEqual(receiver.report().current.failedLinks, ["broken"]);
  assert.equal(receiver.report().current.status, "playing");
  sync(9);
  // An incomplete repeat poll cannot fall back to a guessed end time
  // or a kind-based ducking choice, even for an already open channel.
  for (const [i, field] of [
    "mediaEndMs",
    "lastSampleMs",
    "lowerDuringCues",
  ].entries()) {
    const id = "incomplete" + i;
    const voice = linked(id);
    sync(10 + i * 2, [voice]);
    sync(11 + i * 2, [{ ...voice, [field]: undefined }]);
    assert.deepEqual(receiver.report().current.failedLinks, [id]);
    assert.equal(receiver.report().current.status, "playing");
  }
  sync(16);
  // A real failure of the bed still reports a failed program.
  players[0].dispatchEvent(new Event("error"));
  assert.equal(receiver.report().current.status, "failed");
  assert.equal(revoked.length, players.length);
  receiver.dispose();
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

  // Timers can run late in a hidden tab. Accept current transport updates,
  // ignore new proposals and never revive a lease that already elapsed.
  window.document.hidden = true;
  receiver.background();
  const renew = (current) =>
    receiver.sync(
      {
        state: "present",
        frame: "scene",
        playback: { nowMs: now, current, pending: { ...active, id: "next" } },
      },
      "paired",
      now + 15000,
    );
  now += 1000;
  renew({ ...active, seq: 5 });
  assert.equal(receiver.report().current.seq, 5);
  assert.equal(receiver.report().pending, undefined);
  now += 15000;
  renew({ ...active, seq: 6 });
  assert.equal(receiver.report().current.status, "interrupted");
  assert.equal(receiver.report().current.seq, 5);
  renew({ ...active, id: "other" });
  assert.equal(receiver.report().current, undefined);
  receiver.sync({ state: "blank" }, "paired", now + 15000);
  assert.equal(receiver.report().current, undefined);
  assert.equal(tasks.size, 0);
  receiver.dispose();
});
