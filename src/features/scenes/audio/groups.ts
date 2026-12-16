import { newTrack, type Take } from "../media-model";
import {
  itemId,
  maxTracks,
  type AudioGroup,
  type Scene,
  type SceneTrack,
} from "../model";
import { placeAudioTrack, stepAudioTrack } from "./track-order";

const names = { playlist: "Music", together: "Ambience", cues: "Cues" };

export function newAudioGroup(
  mode: AudioGroup["mode"],
  name = names[mode],
): AudioGroup {
  return { id: itemId(), name, mode, level: 1, repeat: mode === "playlist" };
}

/** Group a scene saved without groups. Automatic tracks stay together or in
 * their queue; manual tracks and effects become cues, so a manual loop plays
 * once. An empty mix gets three groups. The Audio tab shows this grouping
 * and saves it with the first audio edit (see `pendingAudioGroups`). The
 * original loop and timing fields stay on each track when switching modes. */
export function enableAudioGroups(scene: Scene): Partial<Scene> {
  if (scene.audioGroups?.length) return {};
  const playlist = newAudioGroup("playlist");
  const together = newAudioGroup("together");
  const cues = newAudioGroup("cues");
  const audioGroups = [playlist, together, cues];
  const automatic =
    !scene.audioMode || scene.audioMode === "together" ? together : playlist;
  const assigned = new Set<string>();
  const tracks = scene.tracks?.map((track) => {
    if (track.video) return track;
    const group = track.manual || track.kind === "effect" ? cues : automatic;
    assigned.add(group.id);
    if (group === playlist)
      playlist.repeat = scene.audioMode === "repeatPlaylist";
    return { ...track, groupId: group.id };
  });
  if (assigned.has(together.id)) together.name = "Together";
  if (assigned.has(playlist.id)) playlist.name = "Playlist";
  return {
    audioMode: undefined,
    audioGroups: assigned.size
      ? audioGroups.filter((g) => assigned.has(g.id))
      : audioGroups,
    tracks,
  };
}

/** Manual loops that grouping would turn into one-shot cues. */
export function hasManualLoops(scene: Scene) {
  return !!scene.tracks?.some((t) => !t.video && t.manual && t.loop);
}

/** The Audio tab always shows groups. Opening it must not change a scene
 * saved without them, so the grouping stays pending until an audio edit.
 * Reuse it while the mix is unchanged to keep group ids stable. */
export function pendingAudioGroups() {
  let last: { id: string; tracks?: SceneTrack[]; mode?: string } | undefined;
  let grouping: Partial<Scene> = {};
  return (scene: Scene): Partial<Scene> | undefined => {
    if (scene.audioGroups?.length) return undefined;
    const { id, tracks, audioMode: mode } = scene;
    if (last?.id !== id || last.tracks !== tracks || last.mode !== mode) {
      last = { id, tracks, mode };
      grouping = enableAudioGroups(scene);
    }
    return grouping;
  };
}

/** Save a pending grouping in the same undo step as the edit made in it. */
export function withPendingGroups(
  grouping: Partial<Scene> | undefined,
  change: Partial<Scene>,
): Partial<Scene> {
  return grouping && Object.keys(change).length
    ? { ...grouping, ...change }
    : change;
}

function unusedGroupName(groups: AudioGroup[], base: string) {
  let name = base;
  for (let index = 2; groups.some((g) => g.name === name); index++) {
    const suffix = " (" + index + ")";
    name =
      Array.from(base)
        .slice(0, 160 - suffix.length)
        .join("") + suffix;
  }
  return name;
}

export function addToGroup(
  scene: Scene,
  track: SceneTrack,
  groupId: string | undefined,
): Partial<Scene> {
  const groups = scene.audioGroups ?? [];
  const tracks = scene.tracks ?? [];
  if (!groups.length || track.video || tracks.length >= maxTracks) return {};
  if (!groups.some((group) => group.id === groupId)) return {};
  return { tracks: [...tracks, { ...track, groupId }] };
}

// The saved kind only sets defaults now. A new recording takes the one that
// suits how its group plays.
const usualKinds = {
  playlist: "music",
  together: "ambience",
  cues: "dialogue",
} as const;

export function newAudioTrack(take: Take, group?: AudioGroup) {
  return newTrack(take, group ? usualKinds[group.mode] : "music");
}

export function cueTrackLimit(scene: Scene) {
  if ((scene.tracks?.length ?? 0) >= maxTracks)
    return "Remove a track or video in Audio to add a sound.";
  const groups = scene.audioGroups ?? [];
  if (groups.length >= maxTracks && !groups.some((g) => g.mode === "cues"))
    return "Change a group to Cues in Audio to add a sound.";
}

/** Add a one-shot from a visual cue without changing how the rest of the
 * mix plays. The caller saves the track and the link in one undo step. */
export function addCueTrack(scene: Scene, take: Take) {
  if (cueTrackLimit(scene)) return;
  const tracks = scene.tracks ?? [];
  let groups = scene.audioGroups;
  if (!groups?.length) {
    // Don't migrate a legacy soundtrack (including manual loops) as a side
    // effect of linking a visual. A fresh mix gets the usual starter groups.
    if (tracks.some((t) => !t.video)) {
      const track = newTrack(take, "effect");
      return { id: track.id, patch: { tracks: [...tracks, track] } };
    }
    groups = enableAudioGroups(scene).audioGroups ?? [];
  }
  let group = groups.find((g) => g.mode === "cues");
  if (!group) {
    group = newAudioGroup("cues", unusedGroupName(groups, names.cues));
    groups = [...groups, group];
  }
  const track = newAudioTrack(take, group);
  return {
    id: track.id,
    patch: {
      audioGroups: groups,
      audioMode: undefined,
      tracks: [...tracks, { ...track, groupId: group.id }],
    },
  };
}

/** A clicked recording joins the bottom group, where a new group appears. */
export function lastAudioGroup(scene: Scene) {
  return scene.audioGroups?.at(-1);
}

export function moveToGroup(
  scene: Scene,
  trackId: string,
  groupId: string,
): Partial<Scene> {
  if (scene.tracks?.find((t) => t.id === trackId)?.groupId === groupId)
    return {};
  return placeAudioTrack(scene, trackId, { groupId });
}

export function moveGroupTrack(
  scene: Scene,
  trackId: string,
  direction: -1 | 1,
): Partial<Scene> {
  return stepAudioTrack(scene, trackId, direction, (t) => !!t.groupId);
}

export function copyAudioGroup(
  scene: Scene,
  source: Scene,
  groupId: string,
): Partial<Scene> {
  const group = source.audioGroups?.find((g) => g.id === groupId);
  const groups = scene.audioGroups ?? [];
  const tracks = scene.tracks ?? [];
  const added =
    source.tracks?.filter((t) => t.groupId === groupId && !t.video) ?? [];
  if (
    !group ||
    groups.length >= maxTracks ||
    tracks.length + added.length > maxTracks
  )
    return {};
  const id = itemId();
  const name = unusedGroupName(groups, group.name);
  return {
    audioGroups: [...groups, { ...group, id, name }],
    tracks: [
      ...tracks,
      ...added.map((t) => ({ ...t, id: itemId(), groupId: id })),
    ],
  };
}
