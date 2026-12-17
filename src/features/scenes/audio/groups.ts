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
  if (track.video || tracks.length >= maxTracks) return {};
  if (!groups.length && !groupId) {
    const group = newAudioGroup("together");
    return {
      audioGroups: [group],
      tracks: [...tracks, { ...track, groupId: group.id }],
    };
  }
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
  let groups = scene.audioGroups ?? [];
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
