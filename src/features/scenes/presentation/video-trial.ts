import type { SceneTrack } from "../model";

// Each preview starts with every video on its poster. Both the On Show
// set and a single manual video can be started first. Giving each running
// track its own origin keeps the receiver clock independent of click order.
export function videoTrial<T extends SceneTrack>(
  tracks: T[],
  starts?: ReadonlyMap<string, number>,
) {
  return {
    nowMs: 0,
    current: {
      id: "rehearsal",
      seq: 0,
      positionMs: 0,
      startMs: 0,
      paused: !starts?.size,
      tracks: tracks.map((track) => ({
        ...track,
        manual: true,
        triggerMs: starts?.get(track.id),
      })),
    },
  };
}
