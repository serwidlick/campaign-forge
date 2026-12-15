import type { Playback } from "@/lib/types";

import {
  clipById,
  cutById,
  itemId,
  videoTracks,
  type AudioGroup,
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

export function audioTrackCount(clip: Clip) {
  // Older clips may only have codec information.
  return (
    clip.audioTracks ??
    Number(clip.extension !== "mp4" || clip.codec.includes("AAC"))
  );
}

export function canPrepareClip(clip: Clip, video: boolean) {
  return (
    clip.status === "ready" &&
    (video ? clip.extension === "mp4" : audioTrackCount(clip) > 0)
  );
}

export function canUseCut(clip: Clip, cut: Cut, video: boolean) {
  return (
    clip.status === "ready" &&
    cut.status === "ready" &&
    cut.approved &&
    (video ? cut.video : cut.audioTrack != null)
  );
}

// The general Media library accepts either kind. A picker needs at least
// one copy that can actually be added to the current track or layer.
export function hasUsableCut(clip: Clip, video?: boolean) {
  return (
    clip.cuts?.some((cut) => canUseCut(clip, cut, video ?? cut.video)) ?? false
  );
}

export function availableTakes(
  library: { clips?: readonly Clip[] },
  video: boolean,
) {
  return (library.clips ?? []).flatMap((clip) =>
    (clip.cuts ?? [])
      .filter((cut) => canUseCut(clip, cut, video))
      .map((cut) => ({ clip, cut })),
  );
}

export function trackCut(track: SceneTrack, library: Library) {
  const clip = clipById(library.clips, track.clipId);
  const cut = cutById(clip?.cuts, track.cutId);
  if (!clip || !cut || !canUseCut(clip, cut, !!track.video)) return;
  if (track.video?.audio && cut.audioTrack == null) return;
  return cut;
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

// A soundtrack follows its video. Manual cues and effects stay on the
// soundboard. Muting a channel doesn't move the rest of the playlist.
export function playlistTracks(scene: Scene) {
  return (scene.tracks ?? []).filter(
    (t) => !t.video && t.kind !== "effect" && !t.manual,
  );
}

export function activePlaylist(scene: Scene) {
  return scene.audioMode === "playlist" || scene.audioMode === "repeatPlaylist"
    ? playlistTracks(scene)
    : [];
}

/** Swap only the eligible slots, keeping video stacking and cue order intact. */
export function movePlaylistTrack(
  scene: Scene,
  trackId: string,
  direction: -1 | 1,
): Partial<Scene> {
  const queue = playlistTracks(scene);
  const index = queue.findIndex((t) => t.id === trackId);
  const current = queue[index];
  const other = queue[index + direction];
  if (!current || !other) return {};
  return {
    tracks: scene.tracks?.map((track) =>
      track === current ? other : track === other ? current : track,
    ),
  };
}

// Leave the first video full-size. Stagger later ones in the corners so a
// newly added video doesn't cover the whole scene or move existing layers.
export function appendTrack(scene: Scene, track: SceneTrack) {
  const tracks = scene.tracks ?? [];
  const count = track.video ? videoTracks(scene).length : 0;
  if (track.video && count) {
    const index = count - 1;
    const inset = 0.03 + Math.floor(index / 4) * 0.04;
    const x = index % 2 ? inset : 0.6 - inset;
    const y = index % 4 < 2 ? inset : 0.6 - inset;
    track = { ...track, video: { ...track.video, rect: [x, y, 0.4, 0.4] } };
  }
  return { tracks: [...tracks, track] };
}

type LiveMix = Pick<
  Playback,
  "sceneId" | "revision" | "master" | "tracks" | "hasAudio" | "audioGroups"
>;

export function mixMatches(
  scene: Scene,
  disk: Scene | undefined,
  live: LiveMix,
) {
  const matches = (
    track: Pick<SceneTrack, "id" | "clipId" | "cutId" | "groupId">,
  ) =>
    scene.tracks?.some(
      (t) =>
        t.id === track.id &&
        t.clipId === track.clipId &&
        t.cutId === track.cutId &&
        t.groupId === track.groupId,
    );
  const matchesGroup = (group: Pick<AudioGroup, "id" | "mode">) =>
    scene.audioGroups?.some((g) => g.id === group.id && g.mode === group.mode);
  const routedGroups = live.audioGroups ?? [];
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
    (scene.audioGroups?.length ?? 0) === (disk.audioGroups?.length ?? 0) &&
    (disk.audioGroups ?? []).every(matchesGroup) &&
    live.tracks.every(
      (track) =>
        matches(track) &&
        (!track.groupId || routedGroups.some((g) => g.id === track.groupId)),
    ) &&
    routedGroups.every(
      (g) =>
        matchesGroup(g) &&
        live.tracks.some((t) => t.groupId === g.id && t.hasAudio !== false),
    )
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
  // Group and channel IDs are unique across a saved scene. Only copy levels
  // for explicitly selected groups, never a paused clock or live cue state.
  const selectedGroups =
    live.audioGroups?.filter((g) => channels.includes(g.id)) ?? [];
  if (
    live.hasAudio === false ||
    !mixMatches(scene, disk, live) ||
    !channels.length ||
    !channels.every(
      (id) =>
        id === "master" ||
        selectedGroups.some(
          (g) => g.id === id && g.level >= 0 && g.level <= 1,
        ) ||
        (live.tracks.some((t) => t.id === id && t.hasAudio !== false) &&
          !mixChannelLocked(scene, id)),
    )
  )
    return;
  return {
    ...(channels.includes("master") && { master: live.master }),
    ...(selectedGroups.length > 0 && {
      audioGroups: scene.audioGroups?.map((g) => {
        const group = selectedGroups.find((v) => v.id === g.id);
        return group ? { ...g, level: group.level } : g;
      }),
    }),
    tracks: scene.tracks?.map((t) => {
      const track = live.tracks.find((v) => v.id === t.id);
      return track && channels.includes(t.id)
        ? { ...t, level: track.level, pan: track.pan, muted: track.muted }
        : t;
    }),
  };
}
