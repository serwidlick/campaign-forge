import type { Scene, SceneTrack } from "../model";

export interface AudioTrackTarget {
  groupId?: string;
  /** Omit the anchor to append, including to an empty group. */
  anchorId?: string;
  edge?: "before" | "after";
}

// Only refill the slots participating in this move. Video stacking, other
// groups and their tracks keep their positions.
function placeInSlots(
  scene: Scene,
  slots: readonly SceneTrack[],
  from: number,
  { groupId, anchorId, edge }: AudioTrackTarget,
): Partial<Scene> {
  const track = slots[from];
  if (!track) return {};

  // Resolve the anchor after removal so a downward drag uses the same
  // insertion rule as an upward one. A self-drop has no remaining anchor.
  const ordered = slots.filter((t) => t !== track);
  let to = ordered.length;
  if (anchorId !== undefined) {
    const anchor = ordered.findIndex((t) => t.id === anchorId);
    if (anchor < 0) return {};
    to = edge === "after" ? anchor + 1 : anchor;
  }
  const moved =
    track.groupId === groupId
      ? track
      : {
          ...track,
          groupId,
          ...(track.repeatUntilStopped &&
            !scene.audioGroups?.some(
              (g) => g.id === groupId && g.mode === "cues",
            ) && { repeatUntilStopped: undefined }),
        };
  if (moved === track && from === to) return {};
  ordered.splice(to, 0, moved);
  let index = 0;
  return {
    tracks: scene.tracks?.map((t) =>
      t === slots[index] ? ordered[index++]! : t,
    ),
  };
}

export function placeAudioTrack(
  scene: Scene,
  trackId: string,
  target: AudioTrackTarget,
): Partial<Scene> {
  const groups = scene.audioGroups ?? [];
  const exists = (id?: string) => groups.some((g) => g.id === id);
  if (!exists(target.groupId)) return {};
  const slots = (scene.tracks ?? []).filter(
    (t) =>
      !t.video &&
      (t.groupId === target.groupId || (t.id === trackId && exists(t.groupId))),
  );
  const from = slots.findIndex((t) => t.id === trackId);
  return placeInSlots(scene, slots, from, target);
}

export function stepAudioTrack(
  scene: Scene,
  trackId: string,
  direction: -1 | 1,
  include?: (track: SceneTrack) => boolean,
): Partial<Scene> {
  // Derive the slots here so the caller cannot supply stale track objects
  // or reorder a video along with its neighbouring audio channels.
  const tracks = scene.tracks ?? [];
  const current = tracks.find((t) => t.id === trackId);
  if (!current || current.video) return {};
  const slots = tracks.filter(
    (t) =>
      !t.video && t.groupId === current.groupId && (!include || include(t)),
  );
  const from = slots.indexOf(current);
  const anchor = slots[from + direction];
  if (from < 0 || !anchor) return {};
  return placeInSlots(scene, slots, from, {
    groupId: anchor.groupId,
    anchorId: anchor.id,
    edge: direction === 1 ? "after" : "before",
  });
}
