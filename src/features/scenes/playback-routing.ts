import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import { videoProfiles } from "../../../src-tauri/web/video-profiles.js";
import { audioPlaylists } from "./audio/audition-plan";
import { trackCut } from "./media-model";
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
  codec: string,
) {
  if (!caps || caps.reducedMotion) return false;
  return videoProfiles.some(([flag, id]) => id === codec && caps[flag]);
}

// The single-screen shortcut must respect the same limits as the routing form.
export function playbackOptions(
  scene: Scene,
  targets: ScreenSummary[],
  route: PlaybackRouting,
  library: Library,
) {
  const videos = visibleVideos(scene);
  const cuts = route.poster ? [] : videos.map((v) => trackCut(v, library));
  const tracks = audioTracks(scene, route.poster);
  const unavailable = targets.flatMap((s) => {
    const caps = s.mediaCapabilities;
    const problems = [];
    if (cuts.some((cut) => !cut?.video))
      problems.push(
        library.clips
          ? "relink the missing or private video on the campaign computer"
          : "video copies unavailable here. Choose a still frame or review on the campaign computer",
      );
    else if (
      cuts.some((cut) => cut?.video && !supportsVideo(caps, cut.videoCodec))
    )
      problems.push(
        caps?.video && !caps.reducedMotion
          ? "choose a still frame or prepare another copy with “Use fast preparation” unticked"
          : "choose a still frame or another screen",
      );
    const receives = (t: SceneTrack) => audible(route, t.id, s.target);
    if (!caps?.audio && tracks.some(receives))
      problems.push("change sound destinations");
    return problems.length
      ? ["Screen " + s.target + " · " + problems.join(" and ")]
      : [];
  });
  // A remote GM may not have the private clip library. Keep the routing
  // form available so they can choose still frames before the host checks.
  const missingCopy = cuts.some((cut) => !cut);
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
  const channels = targets
    .filter((s) => s.playback && s.playback.hasAudio !== false)
    .map((s) => s.target);
  if (channels.length && channels.length < targets.length) {
    if (channels.length === 1) route.audioTarget = channels[0]!;
    else {
      for (const track of audioTracks(scene, false))
        route.tracks[track.id] = channels;
    }
  }
  // A repeat can preserve an exact split mix, including tracks heard on
  // only one of several speakers. Restrict by track ID, never by title.
  if (
    channels.length > 1 &&
    targets.every((s) => !s.playback || s.playback.sceneId === scene.id)
  ) {
    for (const t of audioTracks(scene, false)) {
      const receiving = targets
        .filter((s) =>
          s.playback?.tracks?.some((old) => old.id === t.id && old.hasAudio),
        )
        .map((s) => s.target);
      if (receiving.length && receiving.length < channels.length)
        route.tracks[t.id] = receiving;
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
  previous: PlaybackRouting | undefined,
  library: Library,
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

/** A silent still has no continuing sound route. For a different scene with
 * previously split tracks the GM must review how each new track is routed. */
export function needsRouteReview(
  scene: Scene,
  targets: ScreenSummary[],
  route: PlaybackRouting,
) {
  const tracks = audioTracks(scene, route.poster);
  if (!tracks.length) return false;
  const speakers = targets.filter((s) =>
    tracks.some((t) => audible(route, t.id, s.target)),
  );
  const signatures = new Set<string>();
  for (const { playback, target } of speakers) {
    if (!playback?.hasAudio) return true;
    const ids = playback.tracks.filter((t) => t.hasAudio).map((t) => t.id);
    if (playback.sceneId === scene.id) {
      if (
        tracks.some((t) => audible(route, t.id, target) && !ids.includes(t.id))
      )
        return true;
    } else {
      signatures.add(JSON.stringify(ids.sort()));
    }
  }
  return signatures.size > 1;
}
