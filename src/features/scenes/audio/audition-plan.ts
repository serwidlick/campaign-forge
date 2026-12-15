import { activePlaylist } from "../media-model";
import type { AudioGroup, Scene, SceneTrack } from "../model";

function groupOf(scene: Scene, track: SceneTrack) {
  return scene.audioGroups?.find((g) => g.id === track.groupId);
}

export function supportsTurnCue(scene: Scene) {
  return (
    scene.items?.filter((item) => item.kind === "initiative" && !item.hidden)
      .length === 1
  );
}

// Moving a recording changes how it starts, without overwriting its defaults.
// Linked video soundtracks and ungrouped scenes still follow their own flags.
// An ungrouped effect from before Track start existed stays on the soundboard.
export function trackStart(
  scene: Scene,
  track: SceneTrack,
): "show" | "turn" | "manual" {
  const group = groupOf(scene, track);
  if (group?.mode === "cues") {
    if (track.cueEvent === "turn" && !supportsTurnCue(scene)) return "manual";
    return track.cueEvent ?? "manual";
  }
  if (group) return "show";
  return track.manual || track.kind === "effect" ? "manual" : "show";
}

interface Queue {
  group?: AudioGroup;
  tracks: SceneTrack[];
  repeat: boolean;
}

/** Keep the authored order for destination labels and silent slot routing. */
export function audioPlaylists(scene: Scene): Queue[] {
  if (!scene.audioGroups?.length) {
    const tracks = activePlaylist(scene);
    return tracks.length
      ? [{ tracks, repeat: scene.audioMode === "repeatPlaylist" }]
      : [];
  }
  const queues: Queue[] = [];
  for (const group of scene.audioGroups) {
    if (group.mode !== "playlist") continue;
    const tracks = scene.tracks?.filter((t) => t.groupId === group.id);
    if (tracks?.length) queues.push({ group, tracks, repeat: !!group.repeat });
  }
  return queues;
}

/** Only automatic Show cues join a mix. Headphones can also audition a
 * manual or turn cue in isolation, without waiting for the event. */
export function auditionMix(scene: Scene, trackId?: string) {
  const legacy = scene.audioGroups?.length ? [] : activePlaylist(scene);
  const tracks = (scene.tracks ?? []).flatMap((track) => {
    if (track.video && (!track.video.audio || track.video.hidden)) return [];
    if (
      trackId
        ? track.id !== trackId || track.muted
        : trackStart(scene, track) !== "show"
    )
      return [];
    const group = groupOf(scene, track);
    const loop =
      track.loop &&
      (group ? group.mode === "together" : !legacy.includes(track));
    const spaced =
      loop &&
      group?.mode === "together" &&
      !track.loopStartMs &&
      track.loopEndMs == null;
    return [
      {
        ...track,
        loop,
        loopGapMs: spaced ? track.loopGapMs : undefined,
        cueEvent: group?.mode === "cues" ? track.cueEvent : undefined,
        level: track.level * (group?.level ?? 1),
      },
    ];
  });
  return { ...scene, tracks };
}

// Shuffle once per audition. A repeat uses that same order and an in-place
// volume edit must never re-roll the queue or change the next recording.
export function playlistSlots(scene: Scene) {
  const slots = new Map<string, { first: boolean; next?: SceneTrack }>();
  for (const { group, tracks, repeat } of audioPlaylists(scene)) {
    if (group?.shuffle) {
      for (let i = tracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tracks[i], tracks[j]] = [tracks[j]!, tracks[i]!];
      }
    }
    tracks.forEach((track, i) =>
      slots.set(track.id, {
        first: i === 0,
        next: tracks[i + 1] ?? (repeat ? tracks[0] : undefined),
      }),
    );
  }
  return slots;
}
