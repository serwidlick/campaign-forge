// A gap makes each pass a separate sound with its own attack and release.
// Continuous loops retain their attack across decoder wraps.
export function fadeGain(track, elapsedMs, remainingMs) {
  const attack = track.fadeInMs ? Math.max(0, elapsedMs) / track.fadeInMs : 1;
  const release =
    track.fadeOutMs && (!track.loop || track.loopGapMs)
      ? Math.max(0, remainingMs) / track.fadeOutMs
      : 1;
  return Math.min(1, attack, release);
}

// All speakers derive the same small repeating pattern from the host seed.
// Reduce by the cycle before looking up a pass so late joins and seeks cost
// the same after hours of playback as they do at the beginning.
export function gapSchedule([min, max], durationMs, seed) {
  let cycle = 0;
  const gaps = Array.from({ length: 32 }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const gap = min + Math.floor((seed / 2 ** 32) * (max - min + 1));
    cycle += durationMs + gap;
    return gap;
  });
  return {
    after(pass) {
      return gaps[pass % gaps.length];
    },
    position(elapsedMs) {
      let phase = elapsedMs % cycle;
      for (const gap of gaps) {
        if (phase < durationMs) return phase;
        phase -= durationMs + gap;
        if (phase < 0) return null;
      }
      return 0;
    },
  };
}
