import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import { videoProfiles } from "../../../src-tauri/web/video-profiles.js";
import { audioPlaylists } from "./audio/audition-plan";
import { playlistTracks, trackCut } from "./media-model";
import {
  visibleVideos,
  type Library,
  type Scene,
  type SceneTrack,
} from "./model";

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

// The host schedules a playlist before routing individual tracks to screens.
// Keep silent slots (including their delays) in the private mix, but don't
// offer an audition for a playlist that no speaker will receive.
export function auditionScene(scene: Scene, route?: PlaybackRouting): Scene {
  if (!route) return scene;
  const routed = (track: SceneTrack) =>
    route.audioTarget !== 0 || route.tracks[track.id]?.length !== 0;
  const keepSlots = new Set(
    audioPlaylists(scene).flatMap(({ tracks }) =>
      tracks.some(routed) ? tracks : [],
    ),
  );
  const tracks = audioTracks(scene, route.poster).flatMap((track) => {
    if (routed(track)) return [track];
    return keepSlots.has(track) ? [{ ...track, muted: true }] : [];
  });
  return { ...scene, tracks };
}

function supportsVideo(
  caps: ScreenSummary["mediaCapabilities"],
  codec?: string,
) {
  if (!caps || caps.reducedMotion) return false;
  // Converted and legacy copies omit the codec and always use Baseline.
  if (codec === undefined) return caps.video;
  return videoProfiles.some(([flag, id]) => id === codec && caps[flag]);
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
    !scene.audioGroups?.length && scene.audioMode === "repeatPlaylist"
      ? playlistTracks(scene)
      : [];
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
    const receives = (t: SceneTrack) => audible(route, t.id, s.target);
    if (!caps?.audio && tracks.some(receives))
      problems.push("change sound destinations");
    else if (!caps?.audioGroups && tracks.some((t) => t.groupId && receives(t)))
      problems.push(
        "update the screen for audio groups or route grouped tracks to another speaker",
      );
    else if (!caps?.audioPlaylist && repeating.some(receives))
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

export function defaultRoute(poster = false): PlaybackRouting {
  return { poster, audioTarget: 0, tracks: {} };
}

/** Keep picture-only members of a coordinated presentation silent on the
 * next cue. A still scene has no playback group, so use the usual defaults. */
export function quickShowRoute(
  scene: Scene,
  targets: ScreenSummary[],
  library: Library,
) {
  const route = defaultRoute();
  const channels = targets.filter((s) => s.playback).map((s) => s.target);
  if (channels.length && channels.length < targets.length) {
    if (channels.length === 1) route.audioTarget = channels[0]!;
    else {
      for (const track of audioTracks(scene, false))
        route.tracks[track.id] = channels;
    }
  }
  const { unavailable, missingCopy } = playbackOptions(
    scene,
    targets,
    route,
    library,
  );
  if (!unavailable.length && !missingCopy) return route;
}

/** The shortcut must not restore motion or sound the GM left out. */
export function singleScreenRoute(
  scene: Scene,
  screen: ScreenSummary,
  previous?: PlaybackRouting,
  library?: Library,
): PlaybackRouting | undefined {
  const route = defaultRoute(previous?.poster);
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
