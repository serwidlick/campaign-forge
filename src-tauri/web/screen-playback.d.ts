/** Subset of the receiver manifest needed to mirror video on the GM host. */
export function trackPosition(
  program: { startMs: number; positionMs: number; paused: boolean },
  track: {
    manual: boolean;
    delayMs: number;
    durationMs: number;
    rate: number;
    loop: boolean;
    loopStartMs?: number | null;
    loopEndMs?: number | null;
    triggerMs: number | null;
    offsetMs: number;
    lastSampleMs?: number;
    video: { end: "hold" | "poster" | "blank"; posterMs: number };
    fadeInMs: number;
    fadeOutMs: number;
  },
  now: number,
): { at: number; playing: boolean; holdFrame: boolean; hidden: boolean };
