import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import { playlistTracks, trackCut } from "./media-model";
import { visibleVideos, type Library, type Scene } from "./model";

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
  library?: Library,
) {
  const videos = visibleVideos(scene);
  const cuts = route.poster
    ? []
    : videos.map((v) => library && trackCut(v, library));
  const tracks = audioTracks(scene, route.poster);
  const repeating =
    scene.audioMode === "repeatPlaylist" ? playlistTracks(scene) : [];
  const unavailable = targets.flatMap((s) => {
    const caps = s.mediaCapabilities;
    const problems = [];
    if (cuts.some((cut) => !supportsVideo(caps, cut?.videoCodec)))
      problems.push(
        caps?.video && !caps.reducedMotion
          ? "choose a still frame or prepare another copy with “Use fast preparation” unticked"
          : "choose a still frame or another screen",
      );
    else if (cuts.length > 1 && !caps?.multiVideo)
      problems.push(
        "update the screen for multiple videos or choose still frames",
      );
    if (!caps?.audio && tracks.some((t) => audible(route, t.id, s.target)))
      problems.push("change sound destinations");
    else if (
      !caps?.audioPlaylist &&
      repeating.some((t) => audible(route, t.id, s.target))
    )
      problems.push(
        "update the screen, turn off Repeat playlist or route the playlist to another speaker",
      );
    return problems.length
      ? ["Screen " + s.target + " · " + problems.join(" and ")]
      : [];
  });
  // A remote GM may not have the private clip library. Keep the routing
  // form available so they can choose still frames before the host checks.
  const missingCopy = !!library && cuts.some((cut) => !cut);
  return { videos, tracks, unavailable, missingCopy };
}

/** The shortcut must not restore motion or sound the GM left out. */
export function singleScreenRoute(
  scene: Scene,
  screen: ScreenSummary,
  previous?: PlaybackRouting,
  library?: Library,
): PlaybackRouting | undefined {
  const route = {
    poster: previous?.poster ?? false,
    audioTarget: 0,
    tracks: {},
  };
  const { tracks, unavailable, missingCopy } = playbackOptions(
    scene,
    [screen],
    route,
    library,
  );
  if (unavailable.length || missingCopy) return;
  if (previous && tracks.some((t) => !audible(previous, t.id, screen.target)))
    return;
  return route;
}
