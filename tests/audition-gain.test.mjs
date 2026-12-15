import assert from "node:assert/strict";
import test from "node:test";
import { trackPosition } from "../src-tauri/web/screen-playback.js";
import { loadModule } from "./load-module.mjs";

const { auditionGain } = await loadModule(
  "/src/features/scenes/audio/audition.ts",
);

// Input positions are decoded media time. The receiver starts from transport
// time, so compare both players with independent hand-calculated expectations.
const program = { startMs: 0, positionMs: 0 };
function compare(track, samples) {
  const local = auditionGain(track.durationMs);
  const live = { ...track, rate: track.video?.rate };
  delete live.video;
  for (const [clock, position, gain] of samples) {
    if (track.loopEndMs && position === track.loopStartMs)
      local.restart(track.loopEndMs, track.loopStartMs);
    assert.equal(local.sample(track, position), gain, "audition at " + clock);
    assert.equal(
      trackPosition(program, live, clock).gain,
      gain,
      "TV at " + clock,
    );
  }
}

test("authored fades use playback time at different video speeds", () => {
  for (const rate of [0.5, 1, 2]) {
    compare(
      { durationMs: 10000, video: { rate }, fadeInMs: 2000, fadeOutMs: 1000 },
      [
        [1000, 1000 * rate, 0.5],
        [10000 / rate - 500, 10000 - 500 * rate, 0.5],
      ],
    );
  }
});

test("a custom loop shorter than one mixer tick still completes its fade", () => {
  const track = { durationMs: 1000, loop: true, loopEndMs: 20, fadeInMs: 1000 };
  const local = auditionGain(track.durationMs);
  for (let elapsed = 32; elapsed <= 1024; elapsed += 32) {
    assert.equal(
      local.sample(track, 32),
      trackPosition(program, track, elapsed).gain,
    );
    local.restart(32, 0);
  }
});

test("overlapping fades use the quieter level and repeat on a new playlist entry", () => {
  compare(
    { durationMs: 1000, fadeInMs: 1000, fadeOutMs: 1000, playlistMs: 1000 },
    [
      [500, 500, 0.5],
      [750, 750, 0.25],
      [1000, 0, 0],
      [1250, 250, 0.25],
    ],
  );
});

test("a fade continues across full and partial loops without a dip", () => {
  const track = {
    loop: true,
    durationMs: 1000,
    fadeInMs: 2000,
    fadeOutMs: 1000,
  };
  compare(track, [
    [750, 750, 0.375],
    [1250, 250, 0.625],
    [1750, 750, 0.875],
    [2000, 0, 1],
  ]);
  compare({ ...track, loopStartMs: 250, loopEndMs: 750 }, [
    [500, 500, 0.25],
    [750, 250, 0.375],
    [1000, 500, 0.5],
    [1250, 250, 0.625],
  ]);
});

// Exercise the real private graph and mixer timer. A native loop wraps
// without firing ended, just as it does on an HTMLAudioElement.
async function privateMixer(t) {
  const players = [];
  globalThis.window = {
    __TAURI_INTERNALS__: { convertFileSrc: (path) => path },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.Audio;
    delete globalThis.AudioContext;
  });
  const { audition } = await loadModule(
    "/src/features/scenes/audio/audition.ts",
  );
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  Object.assign(window, { setTimeout, clearTimeout, setInterval });
  globalThis.Audio = class {
    currentTime = 0;
    loop = false;
    starts = [];
    constructor() {
      players.push(this);
    }
    metadata(seconds) {
      this.duration = seconds;
      this.ondurationchange?.();
    }
    async play() {
      this.starts.push(this.currentTime);
    }
    get ended() {
      return this.currentTime >= this.duration && !this.loop;
    }
    end() {
      this.currentTime = this.loop ? 0 : this.duration;
      if (!this.loop) this.onended();
    }
    pause() {}
    removeAttribute() {}
    load() {}
  };
  const connect = (node) => node;
  globalThis.AudioContext = class {
    async resume() {}
    async close() {}
    createStereoPanner() {
      return { connect, pan: {} };
    }
    createGain() {
      const player = players.at(-1);
      return {
        connect,
        gain: { setTargetAtTime: (value) => (player.volume = value) },
      };
    }
    createMediaElementSource() {
      return { connect };
    }
  };
  const cut = {
    id: "cut",
    revision: "checked",
    status: "ready",
    startMs: 500,
    endMs: 10500,
    video: true,
    audioTrack: 0,
    approved: true,
  };
  const clip = { id: "clip", status: "ready", cuts: [cut] };
  return {
    tick: (ms) => t.mock.timers.tick(ms),
    play(...settings) {
      const finish = t.mock.fn();
      const tracks = settings.map((options, i) => ({
        id: String(i),
        clipId: clip.id,
        cutId: cut.id,
        delayMs: 0,
        level: 1,
        pan: 0,
        fadeInMs: 10000,
        ...options,
      }));
      const scene = {
        tracks,
        audioMode: tracks.length > 1 ? "playlist" : "together",
      };
      const preview = audition("gm", scene, { clips: [clip] }, false, finish);
      return { players: players.splice(0), finish, stop: preview.stop };
    },
  };
}

test("a short soundtrack waits for the cut to loop before the fade reaches full volume", async (t) => {
  const { play, tick } = await privateMixer(t);
  const {
    players: [audio],
    stop,
  } = play({ loop: true, video: { rate: 1, audio: true } });
  audio.metadata(2.022);
  assert.equal(audio.loop, false);
  audio.currentTime = 2;
  tick(32);
  assert.equal(audio.volume, 0.2);
  audio.end();
  tick(7977);
  assert.deepEqual(audio.starts, [0]);
  assert.ok(audio.volume < 0.21);
  tick(1);
  assert.deepEqual(audio.starts, [0, 0]);
  assert.equal(audio.volume, 1);
  audio.end();
  stop();
  tick(8000);
  assert.deepEqual(audio.starts, [0, 0]);
});

test("a short soundtrack respects custom loop points and speed on every pass", async (t) => {
  const { play, tick } = await privateMixer(t);
  const {
    players: [audio],
    stop,
  } = play({
    loop: true,
    video: { rate: 2, audio: true },
    loopStartMs: 500,
    loopEndMs: 4000,
  });
  audio.metadata(2.022);
  assert.equal(audio.playbackRate, 2);
  for (const [pass, gain] of [
    [1, 0.2],
    [2, 0.375],
  ]) {
    audio.end();
    tick(988);
    assert.equal(audio.starts.length, pass);
    tick(1);
    assert.equal(audio.starts.length, pass + 1);
    assert.equal(audio.starts.at(-1), 0.5);
    assert.equal(audio.volume, gain);
  }
  stop();
});

test("a full soundtrack keeps native looping and a loop beyond the audio never replays it", async (t) => {
  const { play, tick } = await privateMixer(t);
  const native = play({ loop: true, fadeInMs: 20000 });
  const [full] = native.players;
  full.metadata(10);
  assert.equal(full.loop, true);
  full.currentTime = 9.5;
  tick(32);
  full.end();
  tick(32);
  assert.equal(full.volume, 0.5);
  assert.deepEqual(full.starts, [0]);
  native.stop();

  const {
    players: [short],
    finish,
  } = play({ loop: true, loopStartMs: 3000 });
  short.metadata(2);
  short.end();
  tick(8000);
  assert.deepEqual(short.starts, [0]);
  assert.equal(finish.mock.callCount(), 1);
});

test("a short playlist entry keeps its silent tail before the next track's delay", async (t) => {
  const { play, tick } = await privateMixer(t);
  const {
    players: [first, second],
    stop,
  } = play({ muted: true }, { delayMs: 200 });
  first.metadata(2);
  first.end();
  tick(8000);
  tick(199);
  assert.deepEqual(second.starts, []);
  tick(1);
  assert.deepEqual(second.starts, [0]);
  stop();
});
