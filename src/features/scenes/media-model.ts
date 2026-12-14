import type { Playback } from "@/lib/types";

import {
  itemId,
  type Clip,
  type Cut,
  type Library,
  type Scene,
  type SceneItem,
  type SceneTrack,
  type VideoSettings,
} from "./model";

export const kinds = {
  music: "Music",
  ambience: "Ambience",
  dialogue: "Dialogue",
  effect: "Effect",
  video: "Video",
};

export function clock(ms: number) {
  const whole = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(whole / 60);
  const hours = Math.floor(minutes / 60);
  const fraction = (ms % 1000).toString().padStart(3, "0").replace(/0+$/, "");
  return (
    (hours ? hours + ":" + two(minutes % 60) : minutes) +
    ":" +
    two(whole % 60) +
    (fraction ? "." + fraction : "")
  );
}

// A fast copy and a converted copy can share the exact same range and
// soundtrack. Distinguish them in the library and the replacement picker.
export function cutLabel(cut: Cut, durationMs?: number) {
  const range = clock(cut.startMs) + " – " + clock(cut.endMs);
  if (!cut.video) return range;
  const label =
    range +
    (cut.audioTrack == null ? " · silent" : " · audio " + (cut.audioTrack + 1));
  if (cut.remuxedVideo && cut.remuxedAudio)
    return label + " · Copied video and audio";
  if (cut.remuxedVideo)
    return (
      label +
      (cut.audioTrack == null
        ? " · Copied video"
        : " · Copied video · converted audio")
    );
  if (cut.remuxedAudio) return label + " · Converted video · copied audio";
  if (cut.startMs === 0 && cut.endMs === durationMs)
    return (
      label +
      (cut.audioTrack == null
        ? " · Converted video"
        : " · Converted video and audio")
    );
  return label;
}

export interface Take {
  clip: Clip;
  cut: Cut;
}

export interface TakeAction {
  video: boolean;
  label: string;
  choose: (take: Take) => void;
}

export function canUseCut(clip: Clip, cut: Cut, video: boolean) {
  return (
    clip.status === "ready" &&
    cut.status === "ready" &&
    cut.approved &&
    (video ? cut.video : cut.audioTrack != null)
  );
}

export function availableTakes(library: Library, video: boolean) {
  return (library.clips ?? []).flatMap((clip) =>
    (clip.cuts ?? [])
      .filter((cut) => canUseCut(clip, cut, video))
      .map((cut) => ({ clip, cut })),
  );
}

export function trackCut(track: SceneTrack, library: Library) {
  const clip = library.clips?.find((c) => c.id === track.clipId);
  if (!clip) return;
  return clip.cuts?.find(
    (c) =>
      c.id === track.cutId &&
      canUseCut(clip, c, !!track.video) &&
      (!track.video?.audio || c.audioTrack != null),
  );
}

export function newTrack(
  { clip, cut }: Take,
  kind: SceneTrack["kind"],
  background = false,
): SceneTrack {
  return {
    id: itemId(),
    name: Array.from(clip.name).slice(0, 160).join(""),
    clipId: clip.id,
    cutId: cut.id,
    kind,
    level: 0.8,
    pan: 0,
    muted: false,
    loop: kind === "music" || kind === "ambience" || background,
    manual: kind === "effect",
    fadeInMs: 0,
    fadeOutMs: 0,
    delayMs: 0,
    ...(kind === "video" && {
      video: {
        rect: [0, 0, 1, 1],
        fit: background ? "cover" : "contain",
        hidden: false,
        locked: false,
        rate: 1,
        posterMs: 0,
        end: "hold",
        audio: !background && cut.audioTrack != null,
      },
    }),
  };
}

export function replaceTake(
  track: SceneTrack,
  { clip, cut }: Take,
): SceneTrack {
  // Never copy trim points, poster times or embedded sound from another file.
  return {
    ...track,
    clipId: clip.id,
    cutId: cut.id,
    name: Array.from(clip.name).slice(0, 160).join(""),
    loopStartMs: null,
    loopEndMs: null,
    ...(track.video && {
      video: { ...track.video, audio: false, posterMs: 0 },
    }),
  };
}

// Reuse the canvas and inspector's geometry tools without storing a synthetic
// layer in the scene or consuming one of its sixteen foreground slots.
export function backgroundFrame(
  track: SceneTrack,
  video: VideoSettings,
): SceneItem {
  return {
    id: track.id,
    sourceId: track.cutId,
    kind: "image",
    fit: video.fit,
    rect: video.rect,
    locked: video.locked,
    hidden: video.hidden,
    transparent: false,
    annotations: false,
  };
}

export function withTrack(scene: Scene, track: SceneTrack) {
  return { tracks: scene.tracks?.map((t) => (t.id === track.id ? track : t)) };
}

type LiveMix = Pick<Playback, "sceneId" | "revision" | "master" | "tracks">;

export function mixMatches(
  scene: Scene,
  disk: Scene | undefined,
  live: LiveMix,
) {
  const matches = (track: Pick<SceneTrack, "id" | "clipId" | "cutId">) =>
    scene.tracks?.some(
      (t) =>
        t.id === track.id &&
        t.clipId === track.clipId &&
        t.cutId === track.cutId,
    );
  return (
    !!scene.id &&
    !!scene.revision &&
    !!disk &&
    scene.id === disk.id &&
    scene.id === live.sceneId &&
    scene.revision === disk.revision &&
    scene.revision === live.revision &&
    // A display may have received only some of the channels. Match the full
    // saved track list first, then verify every channel heard on this display.
    !!disk.tracks?.length &&
    scene.tracks?.length === disk.tracks.length &&
    disk.tracks.every(matches) &&
    live.tracks.every(matches)
  );
}

export function mixChannelLocked(scene: Scene, id: string) {
  return !!scene.tracks?.find((t) => t.id === id)?.video?.locked;
}

export function mixDefaults(
  scene: Scene,
  disk: Scene | undefined,
  live: LiveMix,
  channels: string[],
): Partial<Scene> | undefined {
  if (
    !mixMatches(scene, disk, live) ||
    !channels.length ||
    !channels.every(
      (id) =>
        id === "master" ||
        (live.tracks.some((t) => t.id === id) && !mixChannelLocked(scene, id)),
    )
  )
    return;
  return {
    ...(channels.includes("master") && { master: live.master }),
    tracks: scene.tracks?.map((t) => {
      const track = live.tracks.find((v) => v.id === t.id);
      return track && channels.includes(t.id)
        ? { ...t, level: track.level, pan: track.pan, muted: track.muted }
        : t;
    }),
  };
}
