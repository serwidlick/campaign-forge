import type { Scene, SceneTrack } from "./model";
import { choice } from "./scene-style";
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
            ? "Add a track and choose In playlist under Start."
            : mode === "repeatPlaylist"
              ? "Numbered tracks play in order, then the playlist starts again."
              : "Numbered tracks play in order and stop after the last track."}
        </p>
      )}
    </div>
  );
}

// Order is changed by dragging the row or with the arrow keys on its grip,
// so the position is only a number here.
export function PlaylistPosition({
  track,
  position,
  total,
}: {
  track: SceneTrack;
  position: number;
  total: number;
}) {
  return (
    <span
      role="group"
      aria-label={`Playlist position ${position} of ${total} · ${track.name}`}
      className="min-w-4 shrink-0 text-center font-semibold tabular-nums text-ember-300"
    >
      {position}
    </span>
  );
}
