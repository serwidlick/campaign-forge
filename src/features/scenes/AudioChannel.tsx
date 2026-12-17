import {
  GripVertical,
  Headphones,
  Lock,
  Repeat2,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { trackStart } from "./audio/audition-plan";
import type { useTrackReorder } from "./audio/use-track-reorder";
import { channelLabel } from "./channel-label";
import { clock, trackCut, withTrack } from "./media-model";
import type { AudioGroup, SceneTrack } from "./model";
import { icon } from "./scene-style";
import { MixerRange } from "./track-controls";
import type { TrackProps } from "./TrackInspector";
import type { useAudition } from "./use-audition";

const seconds = (ms: number) => +(ms / 1000).toFixed(1);

export function AudioChannel({
  editor,
  track,
  inspect,
  remove,
  preview,
  order,
  group,
  reorder,
}: {
  preview: ReturnType<typeof useAudition>;
  editor: TrackProps["editor"];
  track: SceneTrack;
  inspect: () => void;
  remove: () => void;
  order?: SceneTrack[];
  group?: AudioGroup;
  reorder: Pick<
    ReturnType<typeof useTrackReorder>,
    "disabled" | "keyDown" | "moving" | "target"
  >;
}) {
  const { scene, library, patch, endBurst } = editor;
  const selected = track === editor.track;
  const cut = trackCut(track, library);
  const position = (order?.indexOf(track) ?? -1) + 1;
  const queued = position > 0 && group?.mode === "playlist";
  const status = track.video?.hidden
    ? "Hidden"
    : track.video && !track.video.audio
      ? "Silent"
      : null;
  const name = channelLabel(scene, track);
  const edge =
    reorder.target?.anchorId === track.id ? reorder.target.edge : undefined;
  const muteLabel = (track.muted ? "Unmute " : "Mute ") + name;
  const playing = preview.playing?.trackId === track.id;
  const auditionLabel =
    (playing ? "Stop audition · " : "Audition track · ") +
    name +
    " · this device";
  const start = trackStart(scene, track);
  const gap = track.loop ? track.loopGapMs : undefined;
  // One short line. A group already says how its tracks play, so a grouped
  // row only mentions what differs from that.
  const notes: { id: string; text: ReactNode }[] = [];
  const note = (id: string, text: ReactNode) => notes.push({ id, text });
  if (track.video) note("type", "Video sound");
  note(
    "length",
    cut ? (
      <span className="tabular-nums">{clock(cut.endMs - cut.startMs)}</span>
    ) : (
      <span className="text-amber-200">Check copy</span>
    ),
  );
  if (queued && track.muted)
    note("muted", <span className="text-amber-200">Muted, time reserved</span>);
  if (!status && !queued) {
    if (!group) note("start", start === "show" ? "On show" : "Manual");
    else if (group.mode === "cues") {
      if (track.repeatUntilStopped) note("repeat", "Repeats until stopped");
      else if (start !== "manual")
        note("start", start === "show" ? "On show" : "Turn change");
    } else if (!track.loop) note("start", "Plays once");
    else if (gap)
      note(
        "gap",
        "every " +
          (gap[0] === gap[1]
            ? seconds(gap[0])
            : seconds(gap[0]) + "–" + seconds(gap[1])) +
          " s",
      );
  }
  return (
    <div
      data-sort-row={track.video ? undefined : track.id}
      data-dragging={reorder.moving === track.id || undefined}
      className={
        "relative flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border px-2 py-0.5 " +
        // The row has been lifted: leave an empty slot where it was.
        (reorder.moving === track.id
          ? "border-dashed border-ink-600 *:invisible"
          : selected
            ? "border-ember-400/70 bg-ember-500/10"
            : "border-ink-800 bg-ink-900 hover:border-ink-600")
      }
    >
      {edge && (
        <span
          aria-hidden="true"
          className={
            "pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-ember-400 " +
            (edge === "before" ? "-top-1" : "-bottom-1")
          }
        />
      )}
      {!track.video && (
        <button
          type="button"
          data-sort-handle
          disabled={reorder.disabled}
          aria-label={"Drag " + name}
          title={
            group
              ? "Drag to move. Use ↑ ↓ to reorder or ← → to change groups."
              : "Drag to move or use ↑ ↓ to reorder."
          }
          onClick={inspect}
          onKeyDown={(event) => reorder.keyDown(event, track)}
          className={
            icon +
            " -mx-1 h-7 w-5 touch-none cursor-grab select-none text-ink-400 active:cursor-grabbing"
          }
        >
          <GripVertical size={15} className="shrink-0" />
        </button>
      )}
      {order && queued && (
        <PlaylistPosition
          track={track}
          position={position}
          total={order.length}
        />
      )}
      {!status && (
        <button
          type="button"
          aria-label={auditionLabel}
          aria-pressed={playing}
          title={
            track.muted
              ? "Unmute to audition this track"
              : !cut
                ? "Check the playback copy in Media"
                : auditionLabel
          }
          disabled={!preview.available || !cut || track.muted}
          onClick={() => (playing ? preview.stop() : preview.start(track))}
          className={icon + " size-7 aria-pressed:text-ember-300"}
        >
          {playing ? <Square size={13} /> : <Headphones size={14} />}
        </button>
      )}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={name}
        data-sort-mouse={(!track.video && !reorder.disabled) || undefined}
        onClick={inspect}
        className="flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded text-left data-sort-mouse:cursor-grab data-sort-mouse:select-none"
      >
        <span className="min-w-0 truncate text-sm font-medium" title={name}>
          {name}
        </span>
        <span className="flex shrink-0 items-center gap-x-1 whitespace-nowrap text-[11px] text-ink-300">
          {track.video?.locked && <Lock size={11} aria-label="Locked" />}
          {notes.map(({ id, text }, i) => (
            <Fragment key={id}>
              {i > 0 && <span aria-hidden="true">·</span>}
              {text}
            </Fragment>
          ))}
          {!group && !status && !queued && track.loop && (
            <Repeat2 size={12} aria-label="Loop" />
          )}
        </span>
      </button>
      {status ? (
        <span className="text-ink-300">{status}</span>
      ) : (
        <fieldset
          disabled={track.video?.locked}
          className="flex w-full min-w-0 items-center gap-1 disabled:opacity-60 @min-[24rem]/mixer:w-[36%] @min-[24rem]/mixer:max-w-64"
        >
          <div className="min-w-0 flex-1">
            <MixerRange
              label={"Level · " + name}
              hideLabel
              compact
              value={track.level}
              change={(level) =>
                patch(withTrack(scene, { ...track, level }), track.id + "level")
              }
              finish={endBurst}
            />
          </div>
          <button
            type="button"
            aria-label={muteLabel}
            aria-pressed={track.muted}
            title={muteLabel}
            className={icon + " size-7"}
            onClick={() =>
              patch(withTrack(scene, { ...track, muted: !track.muted }))
            }
          >
            {track.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          {/* A video's sound is removed with its picture, as in the inspector. */}
          {!track.video && (
            <button
              type="button"
              aria-label={"Remove " + name}
              title={"Remove " + name}
              className={icon + " size-7 hover:text-red-300"}
              onClick={remove}
            >
              <Trash2 size={14} />
            </button>
          )}
        </fieldset>
      )}
    </div>
  );
}

// Order is changed by dragging the row or with the arrow keys on its grip,
// so the position is only a number here.
function PlaylistPosition({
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
