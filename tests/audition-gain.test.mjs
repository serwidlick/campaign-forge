import assert from "node:assert/strict";
import test from "node:test";
import { trackPosition } from "../src-tauri/web/screen-playback.js";
import { gapSchedule } from "../src-tauri/web/playback-gain.js";
import { loadModule } from "./load-module.mjs";

const { auditionGain } = await loadModule(
  "/src/features/scenes/audio/audition.ts",
);
const { auditionMix } = await loadModule(
  "/src/features/scenes/audio/audition-plan.ts",
);

// Input positions are decoded media time. The receiver starts from transport
// time, so compare both players with independent hand-calculated expectations.
const program = { startMs: 0, positionMs: 0 };
function compare(track, samples) {
  const local = auditionGain(track.durationMs);
  const live = {
    ...track,
    rate: track.video?.rate,
    lastSampleMs: track.durationMs - 1,
    mediaEndMs: track.durationMs,
  };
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
  const track = {
    durationMs: 1000,
    lastSampleMs: 999,
    mediaEndMs: 1000,
    loop: true,
    loopEndMs: 20,
    fadeInMs: 1000,
  };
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
    paused = true;
    starts = [];
    constructor() {
      players.push(this);
    }
    metadata(seconds) {
      this.duration = seconds;
      this.ondurationchange?.();
    }
    async play() {
      this.paused = false;
      this.starts.push(this.currentTime);
    }
    get ended() {
      return this.currentTime >= this.duration && !this.loop;
    }
    end() {
      this.currentTime = this.loop ? 0 : this.duration;
      this.paused = !this.loop;
      if (!this.loop) this.onended();
    }
    pause() {
      this.paused = true;
    }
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
  function playMix(mix, settings, soloId) {
    const finish = t.mock.fn();
    const tracks = settings.map((options, i) => ({
      id: String(i),
      clipId: clip.id,
      cutId: cut.id,
      lowerDuringCues: false,
      delayMs: 0,
      level: 1,
      pan: 0,
      fadeInMs: 10000,
      ...options,
    }));
    const scene = { tracks, ...mix };
    const preview = audition(
      "gm",
      auditionMix(scene, soloId),
      { clips: [clip] },
      !!soloId,
      finish,
    );
    return {
      players: players.splice(0),
      finish,
      stop: preview.stop,
      change: (patch) =>
        preview.mix(auditionMix({ ...scene, ...patch }, soloId)),
    };
  }
  return {
    tick: (ms) => t.mock.timers.tick(ms),
    playMix,
    play: (...settings) =>
      playMix(
        {
          audioGroups: [
            {
              id: "sound",
              mode: settings.length > 1 ? "playlist" : "together",
            },
          ],
        },
        settings.map((t) => (t.video ? t : { ...t, groupId: "sound" })),
      ),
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

test("independent auditions preserve loops, manual cues and per-group levels", async (t) => {
  const { playMix, tick } = await privateMixer(t);
  const music = { id: "music", mode: "playlist", repeat: true, level: 0.5 };
  const sound = { id: "rain", mode: "together", level: 0.3 };
  const cues = { id: "lines", mode: "cues" };
  const audioGroups = [music, sound, cues];
  const tracks = [
    { kind: "music", groupId: music.id, level: 0.8, loop: true },
    { kind: "effect", groupId: sound.id, manual: true, loop: true },
    { kind: "dialogue", groupId: cues.id, manual: false, loop: true },
    { kind: "ambience", groupId: music.id, delayMs: 140, loop: true },
  ];
  const { players, change, finish, stop } = playMix(
    { audioGroups, master: 0.5 },
    tracks,
  );
  assert.equal(players.length, 3, "one-shot dialogue is not automatic");
  const [first, rain, next] = players;
  for (const player of players) player.metadata(10);
  assert.deepEqual(
    players.map((a) => a.starts),
    [[0], [0], []],
  );
  assert.deepEqual(
    players.map((a) => a.loop),
    [false, true, false],
  );
  first.currentTime = rain.currentTime = 5;
  tick(32);
  assert.equal(first.volume, 0.1);
  assert.equal(rain.volume, 0.075);
  change({ audioGroups: [{ ...music, level: 1 }, sound, cues] });
  assert.equal(first.volume, 0.2);
  assert.equal(rain.volume, 0.075);
  first.end();
  tick(139);
  assert.deepEqual(next.starts, []);
  tick(1);
  assert.deepEqual(next.starts, [0]);
  next.end();
  assert.deepEqual(first.starts, [0, 0]);
  assert.deepEqual(rain.starts, [0]);
  assert.equal(finish.mock.callCount(), 0);
  stop();
  const solo = playMix({ audioGroups }, tracks, "2");
  assert.equal(solo.players.length, 1);
  solo.players[0].metadata(10);
  assert.equal(solo.players[0].loop, false);
  solo.players[0].end();
  assert.equal(solo.finish.mock.callCount(), 1);
  const repeat = playMix(
    { audioGroups },
    [{ ...tracks[2], loop: false, repeatUntilStopped: true }],
    "0",
  );
  const [looping] = repeat.players;
  looping.metadata(10);
  assert.equal(looping.loop, true);
  looping.end();
  assert.equal(looping.paused, false);
  assert.equal(repeat.finish.mock.callCount(), 0);
  repeat.stop();
  assert.equal(looping.paused, true);
  assert.ok(
    tracks.every((t) => t.loop),
    "audition preserves authored defaults",
  );
});

test("two private playlists advance and finish independently with one shuffle per audition", async (t) => {
  const { playMix } = await privateMixer(t);
  const rng = t.mock.method(Math, "random", () => 0);
  const audioGroups = [
    { id: "a", mode: "playlist", shuffle: true },
    { id: "b", mode: "playlist" },
  ];
  const tracks = ["a", "b", "a", "b"].map((groupId) => ({ groupId }));
  const { players, finish, change } = playMix({ audioGroups }, tracks);
  const [a1, b1, a2, b2] = players;
  for (const player of players) player.metadata(10);
  assert.deepEqual(
    players.map((a) => a.starts),
    [[], [0], [0], []],
  );
  change({ master: 0.4 });
  assert.equal(rng.mock.callCount(), 1);
  b1.end();
  assert.deepEqual(
    players.map((a) => a.starts),
    [[], [0], [0], [0]],
  );
  b2.end();
  assert.equal(finish.mock.callCount(), 0);
  a2.end();
  assert.deepEqual(a1.starts, [0]);
  a1.end();
  assert.equal(finish.mock.callCount(), 1);
});

test("spaced ambience stays aligned on every speaker through silence, long seeks and group pauses", () => {
  const track = {
    kind: "ambience",
    durationMs: 1000,
    loop: true,
    lastSampleMs: 999,
    mediaEndMs: 1000,
    loopGapMs: [1000, 2700],
    gapSeed: 0,
    delayMs: 150,
    fadeInMs: 200,
    fadeOutMs: 400,
  };
  const tv = { startMs: 100, positionMs: 0, delayMs: 20 };
  const schedule = gapSchedule(
    track.loopGapMs,
    track.durationMs,
    track.gapSeed,
  );
  const gaps = Array.from({ length: 32 }, (_, i) => schedule.after(i));
  assert.ok(gaps.every((gap) => gap >= 1000 && gap <= 2700));
  assert.ok(new Set(gaps).size > 1);
  assert.equal(schedule.after(32), gaps[0]);
  const cycle = gaps.reduce((sum, gap) => sum + 1000 + gap, 0);
  const first = 100 + 150 + 20;
  const second = 1000 + gaps[0];
  for (const pass of [first, first + cycle * 450]) {
    const at = (time) => trackPosition(tv, track, pass + time);
    assert.equal(at(0).gain, 0);
    assert.equal(at(100).gain, 0.5);
    assert.equal(at(800).gain, 0.5);
    for (const offset of [1000, second - 1]) {
      const gap = at(offset);
      assert.ok(gap.waiting && !gap.playing && !gap.finished);
      assert.equal(gap.at, 0);
      assert.equal(gap.gain, 0);
    }
    assert.ok(at(second).playing);
    assert.equal(at(second).gain, 0);
    assert.equal(at(second + 100).gain, 0.5);
    assert.deepEqual(
      at(second + 100),
      trackPosition({ ...tv, delayMs: 120 }, { ...track }, pass + second + 200),
    );
  }
  const held = {
    ...track,
    groupPositionMs: second + 150 + 20 - 1,
    groupPaused: true,
  };
  assert.equal(trackPosition(tv, held, 99999).gain, 0);
  const resumed = {
    ...held,
    groupPaused: false,
    groupFromMs: 99999 - tv.startMs,
  };
  assert.equal(trackPosition(tv, resumed, 99999).waiting, true);
  assert.equal(trackPosition(tv, resumed, 100000).playing, true);
  assert.equal(trackPosition(tv, resumed, 100100).gain, 0.5);
});

test("private effect loops wait for the authored tail and gap, reset fades, and cancel on stop", async (t) => {
  const { playMix, tick } = await privateMixer(t);
  const audioGroups = [{ id: "other", mode: "together" }];
  const loopGapMs = [1000, 2500];
  const gap = gapSchedule(loopGapMs, 10000, 0).after(0);
  t.mock.method(Math, "random", () => 0);
  const {
    players: [sound, rain],
    stop,
  } = playMix({ audioGroups }, [
    {
      groupId: "other",
      kind: "effect",
      loop: true,
      loopGapMs,
      fadeInMs: 1000,
      fadeOutMs: 2000,
    },
    { groupId: "other", kind: "ambience", loop: true },
  ]);
  sound.metadata(9.5);
  rain.metadata(10);
  assert.equal(sound.loop, false);
  assert.equal(rain.loop, true);
  sound.currentTime = 9;
  tick(32);
  assert.equal(sound.volume, 0.5);
  sound.end();
  tick(500 + gap - 1);
  assert.deepEqual(sound.starts, [0]);
  assert.equal(sound.volume, 0);
  tick(1);
  assert.deepEqual(sound.starts, [0, 0]);
  sound.currentTime = 0.4;
  tick(32);
  assert.equal(sound.volume, 0.4);
  assert.deepEqual(rain.starts, [0]);
  sound.end();
  stop();
  tick(3200);
  assert.deepEqual(sound.starts, [0, 0]);
});

test("only automatic Show cues join the private mix and duck while playing", async (t) => {
  const { playMix, tick } = await privateMixer(t);
  const audioGroups = [
    { id: "music", mode: "together" },
    { id: "cues", mode: "cues", duckMusic: true },
  ];
  const tracks = [
    {
      groupId: "music",
      kind: "music",
      lowerDuringCues: true,
      loop: true,
      fadeInMs: 0,
    },
    {
      groupId: "cues",
      kind: "dialogue",
      manual: true,
      loop: true,
      cueEvent: "show",
      delayMs: 200,
      fadeInMs: 0,
    },
    { groupId: "cues", kind: "dialogue", cueEvent: "turn" },
  ];
  const { players, stop } = playMix({ audioGroups }, tracks);
  assert.equal(players.length, 2);
  const [music, line] = players;
  line.metadata(10);
  tick(192);
  assert.equal(music.volume, 1);
  tick(32);
  assert.equal(music.volume, 0.22);
  assert.equal(line.volume, 1);
  assert.equal(line.loop, false);
  line.end();
  tick(32);
  assert.equal(music.volume, 1);
  stop();
  const solo = playMix({ audioGroups }, tracks, "2");
  assert.deepEqual(solo.players[0].starts, [0]);
  solo.stop();
});

test("each track's own setting decides whether a cue lowers it", async (t) => {
  const { playMix, tick } = await privateMixer(t);
  const audioGroups = [
    { id: "loops", mode: "together" },
    { id: "cues", mode: "cues", duckMusic: true },
  ];
  const loop = { groupId: "loops", loop: true, fadeInMs: 0 };
  const tracks = [
    { ...loop, kind: "music", lowerDuringCues: true },
    { ...loop, kind: "music", lowerDuringCues: false },
    { ...loop, kind: "ambience", lowerDuringCues: false },
    { ...loop, kind: "ambience", lowerDuringCues: true },
    { groupId: "cues", kind: "dialogue", cueEvent: "show", fadeInMs: 0 },
  ];
  const { players, stop } = playMix({ audioGroups }, tracks);
  players.at(-1).metadata(10);
  tick(32);
  assert.deepEqual(
    players.map((p) => p.volume),
    [0.22, 1, 1, 0.22, 1],
  );
  stop();
});
