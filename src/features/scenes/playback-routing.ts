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

// The legacy video flag advertises Baseline only. Keep these exact codec
// checks in sync with the host's Capabilities::supports_video.
function supportsVideo(
  caps: ScreenSummary["mediaCapabilities"],
  codec = "avc1.42C028",
) {
  if (!caps || caps.reducedMotion) return false;
  switch (codec) {
    case "avc1.42C028":
      return caps.video;
    case "avc1.4D401F":
      return caps.avcMain31;
    case "avc1.640028":
      return caps.avcHigh40;
    default:
      return false;
  }
}

// The single-screen shortcut must respect the same limits as the routing form.
export function playbackOptions(
  scene: Scene,
  targets: ScreenSummary[],
  route: PlaybackRouting,
  videoCodec?: string,
) {
  const video = visibleVideo(scene);
  const tracks = audioTracks(scene, route.poster);
  const unavailable = targets.flatMap((s) => {
    const caps = s.mediaCapabilities;
    const problems = [];
    if (video && !route.poster && !supportsVideo(caps, videoCodec))
      problems.push(
        caps?.video && !caps.reducedMotion
          ? "choose a still frame or prepare another copy with “Use fast preparation” unticked"
          : "choose a still frame or another screen",
      );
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
  videoCodec?: string,
): PlaybackRouting | undefined {
  const route = {
    poster: previous?.poster ?? false,
    audioTarget: 0,
    tracks: {},
  };
  const { tracks, unavailable } = playbackOptions(
    scene,
    [screen],
    route,
    videoCodec,
  );
  if (unavailable.length) return;
  if (previous && tracks.some((t) => !audible(previous, t.id, screen.target)))
    return;
  return route;
}
