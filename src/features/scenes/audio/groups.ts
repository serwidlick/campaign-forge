import {
  itemId,
  maxTracks,
  type AudioGroup,
  type Scene,
  type SceneTrack,
} from "../model";

const names = { playlist: "Music", together: "Ambience", cues: "Cues" };

export function newAudioGroup(
  mode: AudioGroup["mode"],
  name = names[mode],
): AudioGroup {
  return { id: itemId(), name, mode, level: 1, repeat: mode === "playlist" };
}

/** Keep a legacy scene's schedule until the GM explicitly chooses groups.
 * The original loop and timing fields stay on each track when switching modes. */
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

export function addToGroup(
  scene: Scene,
  track: SceneTrack,
  groupId: string,
): Partial<Scene> {
  const group = scene.audioGroups?.find((g) => g.id === groupId);
  if (!group || track.video || (scene.tracks?.length ?? 0) >= maxTracks)
    return {};
  const loop =
    group.mode === "together" && track.kind === "effect" ? true : track.loop;
  return { tracks: [...(scene.tracks ?? []), { ...track, loop, groupId }] };
}

export function moveToGroup(
  scene: Scene,
  trackId: string,
  groupId: string,
): Partial<Scene> {
  const tracks = scene.tracks ?? [];
  const track = tracks.find((t) => t.id === trackId);
  if (
    !track ||
    track.video ||
    track.groupId === groupId ||
    !scene.audioGroups?.some((g) => g.id === groupId)
  )
    return {};
  // Append to the destination even when the source preceded it in the flat list.
  return {
    tracks: [...tracks.filter((t) => t !== track), { ...track, groupId }],
  };
}

export function moveGroupTrack(
  scene: Scene,
  trackId: string,
  direction: -1 | 1,
): Partial<Scene> {
  const tracks = scene.tracks ?? [];
  const index = tracks.findIndex((t) => t.id === trackId);
  const current = tracks[index];
  if (!current?.groupId) return {};
  // Swap just this group's slots so other queues and video stacking stay intact.
  for (let i = index + direction; tracks[i]; i += direction) {
    if (tracks[i]!.groupId !== current.groupId) continue;
    const copy = [...tracks];
    copy[index] = tracks[i]!;
    copy[i] = current;
    return { tracks: copy };
  }
  return {};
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
  let name = group.name;
  for (let index = 2; groups.some((g) => g.name === name); index++) {
    const suffix = " (" + index + ")";
    name =
      Array.from(group.name)
        .slice(0, 160 - suffix.length)
        .join("") + suffix;
  }
  return {
    audioGroups: [...groups, { ...group, id, name }],
    tracks: [
      ...tracks,
      ...added.map((t) => ({ ...t, id: itemId(), groupId: id })),
    ],
  };
}
