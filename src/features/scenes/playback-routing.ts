import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import { visibleVideo, type Scene } from "./model";

export function audioTracks(scene: Scene, poster: boolean) {
  return (
    scene.tracks?.filter(
      (t) => !t.video || (t.video.audio && !t.video.hidden && !poster),
    ) ?? []
  );
}

export function audible(route: PlaybackRouting, track: string, target: number) {
  return route.audioTarget
    ? route.audioTarget === target
    : (route.tracks[track]?.includes(target) ?? true);
}

// The single-screen shortcut must respect the same limits as the routing form.
export function playbackOptions(
  scene: Scene,
  targets: ScreenSummary[],
  route: PlaybackRouting,
) {
  const video = visibleVideo(scene);
  const tracks = audioTracks(scene, route.poster);
  const unavailable = targets.flatMap((s) => {
    const caps = s.mediaCapabilities;
    const problems = [];
    if (video && !route.poster && (!caps?.video || caps.reducedMotion))
      problems.push("choose a still frame or another screen");
    if (!caps?.audio && tracks.some((t) => audible(route, t.id, s.target)))
      problems.push("change sound destinations");
    return problems.length
      ? ["Screen " + s.target + " · " + problems.join(" and ")]
      : [];
  });
  return { video, tracks, unavailable };
}

/** The shortcut must not restore motion or sound the GM left out. */
export function singleScreenRoute(
  scene: Scene,
  screen: ScreenSummary,
  previous?: PlaybackRouting,
): PlaybackRouting | undefined {
  const route = {
    poster: previous?.poster ?? false,
    audioTarget: 0,
    tracks: {},
  };
  const { tracks, unavailable } = playbackOptions(scene, [screen], route);
  if (unavailable.length) return;
  if (previous && tracks.some((t) => !audible(previous, t.id, screen.target)))
    return;
  return route;
}
