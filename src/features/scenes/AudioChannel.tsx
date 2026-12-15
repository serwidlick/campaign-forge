import {
  Bell,
  Film,
  GripVertical,
  Headphones,
  Lock,
  Mic,
  Music2,
  Repeat2,
  Square,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import { trackStart } from "./audio/audition-plan";
import type { useTrackReorder } from "./audio/use-track-reorder";
import { PlaylistPosition } from "./AudioPlayback";
import { channelLabel } from "./channel-label";
import { clock, kinds, trackCut, withTrack } from "./media-model";
import type { AudioGroup, SceneTrack } from "./model";
import { icon } from "./scene-style";
import { MixerRange } from "./track-controls";
import type { TrackProps } from "./TrackInspector";
import type { useAudition } from "./use-audition";

const channels = {
  music: [Music2, "bg-ember-500/15 text-ember-300"],
  ambience: [Waves, "bg-teal-400/15 text-teal-300"],
  video: [Film, "bg-sky-400/15 text-sky-300"],
  dialogue: [Mic, "bg-violet-400/15 text-violet-300"],
  effect: [Bell, "bg-amber-400/15 text-amber-300"],
} as const;

export function AudioChannel({
  editor,
  track,
  inspect,
  preview,
  order,
  group,
  reorder,
}: {
  preview: ReturnType<typeof useAudition>;
  editor: TrackProps["editor"];
  track: SceneTrack;
  inspect: () => void;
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
  const queued = position > 0 && (!group || group.mode === "playlist");
  const [Glyph, colour] = channels[track.kind];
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
  const trigger =
    !group && track.kind === "effect"
      ? "Soundboard"
      : {
          show: "On show",
          turn: "Public turn change",
          manual: group ? "Manual cue" : "Manual",
        }[trackStart(scene, track)];
  return (
    <div
      data-sort-row={track.video ? undefined : track.id}
      data-dragging={reorder.moving === track.id || undefined}
      className={
        "relative flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border p-2 data-dragging:opacity-50 @min-[30rem]/mixer:gap-x-3 @min-[30rem]/mixer:px-3 " +
        (selected
          ? "border-ember-400/70 bg-ember-500/10"
          : "border-ink-800 bg-ink-900 hover:border-ink-600")
      }
    >
      {edge && (
        <span
          aria-hidden="true"
          className={
            "pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-ember-400 " +
            (edge === "before" ? "-top-1.5" : "-bottom-1.5")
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
            " -mx-1 h-9 w-6 touch-none cursor-grab select-none text-ink-400 active:cursor-grabbing"
          }
        >
          <GripVertical size={16} className="shrink-0" />
        </button>
      )}
      {order && position > 0 && (queued || order.length > 1) && (
        <PlaylistPosition
          editor={editor}
          track={track}
          position={position}
          total={order.length}
          numbered={queued}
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
          className={
            icon +
            " size-8 border border-ink-700 aria-pressed:border-ember-400/60"
          }
        >
          {playing ? <Square size={14} /> : <Headphones size={15} />}
        </button>
      )}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={name}
        data-sort-mouse={(!track.video && !reorder.disabled) || undefined}
        onClick={inspect}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-left data-sort-mouse:cursor-grab data-sort-mouse:select-none"
      >
        {!position && (
          <span
            className={
              "hidden size-8 shrink-0 items-center justify-center rounded-md @min-[32rem]/mixer:flex " +
              colour
            }
          >
            <Glyph size={17} />
          </span>
        )}
        <span className="min-w-0 space-y-0.5">
          <span className="block truncate text-sm font-medium" title={name}>
            {name}
          </span>
          <span className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink-300">
            {track.video?.locked && <Lock size={11} aria-label="Locked" />}
            {track.video ? "Video sound" : kinds[track.kind]}
            {cut ? (
              <span className="tabular-nums">
                · {clock(cut.endMs - cut.startMs)}
              </span>
            ) : (
              <span className="text-amber-200">· Check copy</span>
            )}
            {queued && track.muted && (
              <span className="text-amber-200">· Muted, time reserved</span>
            )}
            {!status && !queued && (
              <>
                <span>· {trigger}</span>
                {track.loop && group?.mode !== "cues" && (
                  <Repeat2 size={13} aria-label="Loop" />
                )}
              </>
            )}
          </span>
        </span>
      </button>
      {status ? (
        <span className="text-ink-300">{status}</span>
      ) : (
        <fieldset
          disabled={track.video?.locked}
          className="flex w-full min-w-0 items-center gap-1 disabled:opacity-60 @min-[24rem]/mixer:w-[44%] @min-[24rem]/mixer:max-w-72"
        >
          <div className="min-w-0 flex-1">
            <MixerRange
              label={"Level · " + name}
              hideLabel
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
            className={icon + " size-8"}
            onClick={() =>
              patch(withTrack(scene, { ...track, muted: !track.muted }))
            }
          >
            {track.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
        </fieldset>
      )}
    </div>
  );
}
