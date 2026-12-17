import type { Playback, PlaybackControl, PlaybackGroup } from "@/lib/types";

type Track = Playback["tracks"][number];

function playlistPosition(group: PlaybackGroup) {
  const { positionMs, playlistDurationMs: duration, repeat } = group;
  return repeat && duration ? positionMs % duration : positionMs;
}

/**
 * The shared queue of a playlist across every targeted copy. Undefined when
 * there is no queue; `mixed` when the copies disagree on order or position.
 */
export function playlistQueue(
  mixes: Playback[],
  send: (control: PlaybackControl) => void,
  group: PlaybackGroup,
) {
  if (group.mode !== "playlist") return;
  const copies = mixes.map((m) =>
    m.audioGroups?.find((g) => g.id === group.id && g.mode === "playlist"),
  );
  if (copies.some((copy) => !copy)) return;
  const queues = mixes.map((m) =>
    m.tracks
      .filter((t) => t.playlistStartMs != null && t.groupId === group.id)
      .sort((a, b) => a.playlistStartMs! - b.playlistStartMs!),
  );
  if (!queues.some((queue) => queue.length)) return;
  const queue = queues[0]!;
  const current = queues.map((entries, i) => {
    const position = playlistPosition(copies[i]!);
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
  const position = playlistPosition(copies[0]!);
  const repeat = copies[0]!.repeat;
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
    send({ op: "groupSeek", trackId: group.id, value });
  }
  return {
    mixed: false as const,
    queue,
    current: current[0],
    repeat,
    previous,
    next,
    status,
    jump,
  };
}
