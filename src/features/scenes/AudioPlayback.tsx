import { ArrowDown, ArrowUp } from "lucide-react";
import { moveGroupTrack } from "./audio/groups";
import { movePlaylistTrack } from "./media-model";
import type { Scene, SceneTrack } from "./model";
import { choice, icon } from "./scene-style";
import type { TrackProps } from "./TrackInspector";

export function AudioPlayback({
  mode,
  count,
  patch,
}: {
  mode: NonNullable<Scene["audioMode"]>;
  count: number;
  patch: TrackProps["editor"]["patch"];
}) {
  const playlist = mode !== "together";
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div
          role="group"
          aria-label="Audio playback"
          className="inline-flex rounded-lg border border-ink-700 p-0.5"
        >
          <button
            type="button"
            className={choice}
            aria-pressed={!playlist}
            onClick={() => playlist && patch({ audioMode: "together" })}
          >
            Together
          </button>
          <button
            type="button"
            className={choice}
            aria-pressed={playlist}
            onClick={() => !playlist && patch({ audioMode: "playlist" })}
          >
            Playlist
          </button>
        </div>
        {playlist && (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={mode === "repeatPlaylist"}
              onChange={(e) =>
                patch({
                  audioMode: e.target.checked ? "repeatPlaylist" : "playlist",
                })
              }
            />
            Repeat playlist
          </label>
        )}
      </div>
      {playlist && (
        <p className="text-ink-300">
          {!count
            ? "Add music, ambience or dialogue and choose In playlist under Start."
            : mode === "repeatPlaylist"
              ? "Numbered tracks play in order, then the playlist starts again."
              : "Numbered tracks play in order and stop after the last track."}
        </p>
      )}
    </div>
  );
}

export function PlaylistPosition({
  editor: { scene, patch },
  track,
  position,
  total,
  numbered = true,
}: {
  editor: TrackProps["editor"];
  track: SceneTrack;
  position: number;
  total: number;
  numbered?: boolean;
}) {
  const move = track.groupId ? moveGroupTrack : movePlaylistTrack;
  return (
    <div
      role="group"
      aria-label={`${numbered ? "Playlist" : "Group"} position ${position} of ${total} · ${track.name}`}
      className="flex shrink-0 items-center gap-1 text-ember-300"
    >
      {numbered && (
        <span className="min-w-4 text-center font-semibold tabular-nums">
          {position}
        </span>
      )}
      {total > 1 && (
        <div className="flex flex-col">
          <button
            type="button"
            className={icon + " size-6"}
            title="Move up"
            aria-label={`Move ${track.name} up`}
            disabled={position === 1}
            onClick={() => patch(move(scene, track.id, -1))}
          >
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            className={icon + " size-6"}
            title="Move down"
            aria-label={`Move ${track.name} down`}
            disabled={position === total}
            onClick={() => patch(move(scene, track.id, 1))}
          >
            <ArrowDown size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
