import { ListMusic, Repeat2, SkipBack, SkipForward } from "lucide-react";
import { Button } from "@/components/Button";
import type { Playback, PlaybackControl, PlaybackGroup } from "@/lib/types";

import { playlistPosition } from "./screen-playback";

/** Legacy queues share the movie clock. Named groups seek independently. */
export function PlaylistTransport({
  mixes,
  send,
  group,
}: {
  mixes: Playback[];
  send: (control: PlaybackControl) => void;
  group?: PlaybackGroup;
}) {
  const mix = mixes[0]!;
  const queues = mixes.map((m) =>
    m.tracks
      .filter((t) => t.playlistStartMs != null && t.groupId === group?.id)
      .sort((a, b) => a.playlistStartMs! - b.playlistStartMs!),
  );
  if (!queues.some((queue) => queue.length)) return null;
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
    return (
      <p className="text-xs text-ink-300">
        Select one screen to see its playlist.
      </p>
    );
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
  function jump(track?: Playback["tracks"][number]) {
    const value = track?.playlistStartMs;
    if (value == null) return;
    send(
      group
        ? { op: "groupSeek", trackId: group.id, value }
        : { op: "seek", value },
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <label className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-xs text-ink-300">
        {repeat ? (
          <Repeat2 size={15} aria-label="Repeat" />
        ) : (
          <ListMusic size={15} />
        )}
        {!group && "Playlist"}
        <select
          className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-950 p-2 text-ink-100"
          aria-label={group ? group.name + " playlist track" : "Playlist track"}
          title={
            film
              ? "Use Seek to move the video and playlist together"
              : "Jump to a track"
          }
          value={current[0] ?? ""}
          disabled={film}
          onChange={(e) => jump(queue.find((t) => t.id === e.target.value))}
        >
          {!current[0] && (
            <option value="" disabled>
              {status}
            </option>
          )}
          {queue.map((track, i) => (
            <option key={track.id} value={track.id}>
              {i + 1} · {track.name}
              {track.muted ? " · muted" : ""}
            </option>
          ))}
        </select>
      </label>
      {group && (
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            disabled={!previous}
            aria-label={"Previous track in " + group.name}
            title="Previous track"
            onClick={() => jump(previous)}
          >
            <SkipBack size={14} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!next}
            aria-label={"Next track in " + group.name}
            title="Next track"
            onClick={() => jump(next)}
          >
            <SkipForward size={14} /> Next
          </Button>
        </div>
      )}
    </div>
  );
}
