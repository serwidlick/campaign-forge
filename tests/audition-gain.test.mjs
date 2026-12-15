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
