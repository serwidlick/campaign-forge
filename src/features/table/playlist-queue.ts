import type { Playback, PlaybackControl, PlaybackGroup } from "@/lib/types";
import { playlistPosition } from "./screen-playback";

type Track = Playback["tracks"][number];

/**
 * The shared queue of a playlist across every targeted copy. Undefined when
 * there is no queue; `mixed` when the copies disagree on order or position.
 */
export function playlistQueue(
  mixes: Playback[],
  send: (control: PlaybackControl) => void,
  group?: PlaybackGroup,
) {
  const mix = mixes[0]!;
  const queues = mixes.map((m) =>
    m.tracks
      .filter((t) => t.playlistStartMs != null && t.groupId === group?.id)
      .sort((a, b) => a.playlistStartMs! - b.playlistStartMs!),
  );
  if (!queues.some((queue) => queue.length)) return;
  const queue = queues[0]!;
  const current = queues.map((entries, i) => {
    const position = playlistPosition(
      mixes[i]!,
      group && mixes[i]!.audioGroups?.find((g) => g.id === group.id),
    );
    return entries.find(
      (track) =>
        position >= track.playlistStartMs! &&
        position < track.playlistStartMs! + track.durationMs,
    )?.id;
  });
  if (
    queues.some(
      (entries, i) =>
        current[i] !== current[0] ||
        entries.length !== queue.length ||
        entries.some(
          (track, n) =>
            track.id !== queue[n]?.id ||
            track.playlistStartMs !== queue[n]?.playlistStartMs,
        ),
    )
  )
    return { mixed: true as const };
  const film =
    !group && mixes.some((m) => m.tracks.some((t) => t.kind === "video"));
  const position = playlistPosition(mix, group);
  const repeat = group ? group.repeat : mix.repeatPlaylist;
  const previous =
    queue
      .filter((t) => t.playlistStartMs! < position && t.id !== current[0])
      .at(-1) ?? (repeat ? queue.at(-1) : undefined);
  const next =
    queue.find((t) => t.playlistStartMs! > position) ??
    (repeat ? queue[0] : undefined);
  const status = next ? "Up next · " + next.name : "Playlist finished";
  function jump(track?: Track) {
    const value = track?.playlistStartMs;
    if (value == null) return;
    send(
      group
        ? { op: "groupSeek", trackId: group.id, value }
        : { op: "seek", value },
    );
  }
  return {
    mixed: false as const,
    queue,
    current: current[0],
    film,
    repeat,
    previous,
    next,
    status,
    jump,
  };
}
