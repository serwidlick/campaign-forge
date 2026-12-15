export function fadeGain(
  track: {
    fadeInMs: number;
    fadeOutMs: number;
    loop: boolean;
    loopGapMs?: [number, number] | null;
  },
  elapsedMs: number,
  remainingMs: number,
): number;

export function gapSchedule(
  range: [number, number],
  durationMs: number,
  seed: number,
): {
  after(pass: number): number;
  position(elapsedMs: number): number | null;
};
