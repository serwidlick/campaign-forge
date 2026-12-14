import {
  AudioLines,
  Bell,
  Film,
  Mic,
  Music2,
  Plus,
  Repeat2,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/Button";
import { InspectorSection } from "./InspectorSection";
import { clock, kinds, trackCut, withTrack } from "./media-model";
import { Audition, MediaPreview } from "./MediaPreview";
import { maxTracks, type Scene, type SceneTrack } from "./model";
import { SaveMix } from "./SaveMix";
import { icon, title } from "./scene-style";
import { MixerRange, Seconds } from "./track-controls";
import { TrackInspector, type TrackProps } from "./TrackInspector";

const channels = {
  music: [Music2, "bg-ember-500/15 text-ember-300"],
  ambience: [Waves, "bg-teal-400/15 text-teal-300"],
  video: [Film, "bg-sky-400/15 text-sky-300"],
  dialogue: [Mic, "bg-violet-400/15 text-violet-300"],
  effect: [Bell, "bg-amber-400/15 text-amber-300"],
} as const;

function Channel({
  editor,
  track,
  inspect,
}: {
  editor: TrackProps["editor"];
  track: SceneTrack;
  inspect: () => void;
}) {
  const { scene, library, patch, endBurst } = editor;
  const selected = track === editor.track;
  const cut = trackCut(track, library);
  const [Glyph, colour] = channels[track.kind];
  const status = track.video?.hidden
    ? "Hidden"
    : track.video && !track.video.audio
      ? "Silent"
      : null;
  const muteLabel = (track.muted ? "Unmute " : "Mute ") + track.name;
  const trigger =
    track.kind === "effect"
      ? "Soundboard"
      : track.manual
        ? "Manual"
        : "On show";
  return (
    <div
      className={
        "flex min-w-0 items-center gap-2 rounded-lg border px-2 py-2 @min-[30rem]/mixer:gap-4 @min-[30rem]/mixer:p-3 " +
        (selected
          ? "border-ember-400/70 bg-ember-500/10"
          : "border-ink-800 bg-ink-900 hover:border-ink-600")
      }
    >
      <button
        type="button"
        aria-pressed={selected}
        aria-label={track.name}
        onClick={inspect}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-left"
      >
        <span
          className={
            "hidden size-9 shrink-0 items-center justify-center rounded-md @min-[24rem]/mixer:flex " +
            colour
          }
        >
          <Glyph size={17} />
        </span>
        <span className="min-w-0 space-y-0.5">
          <span
            className="block truncate text-sm font-medium"
            title={track.name}
          >
            {track.name}
          </span>
          <span className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink-300">
            {track.video ? "Video sound" : kinds[track.kind]}
            {cut ? (
              <span className="tabular-nums">
                · {clock(cut.endMs - cut.startMs)}
              </span>
            ) : (
              <span className="text-amber-200">· Check copy</span>
            )}
          </span>
        </span>
      </button>
      <span className="hidden w-23 shrink-0 items-center gap-1 text-ink-300 @min-[32rem]/mixer:flex">
        {track.loop && <Repeat2 size={13} aria-label="Loop" />}
        {trigger}
      </span>
      {status ? (
        <span className="text-ink-300">{status}</span>
      ) : (
        <fieldset
          disabled={track.video?.locked}
          className="flex w-[46%] min-w-0 max-w-64 items-center gap-1 disabled:opacity-60"
        >
          <div className="min-w-0 flex-1">
            <MixerRange
              label={"Level · " + track.name}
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
            className={icon}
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

function MixSettings({ editor }: Pick<TrackProps, "editor">) {
  const { scene, patch, endBurst } = editor;
  const tracks = scene.tracks ?? [];
  return (
    <div className="space-y-2 border-t border-ink-800 pt-3">
      <MixerRange
        label="Master"
        value={scene.master ?? 1}
        change={(master) => patch({ master }, "master")}
        finish={endBurst}
      />
      <InspectorSection
        label="Mix settings"
        value={scene.crossfadeMs ? scene.crossfadeMs / 1000 + "s fade" : "Cut"}
      >
        <Seconds
          label="Crossfade"
          ms={scene.crossfadeMs ?? 0}
          change={(crossfadeMs) => patch({ crossfadeMs }, "crossfade")}
          finish={endBurst}
        />
        {(["music", "ambience", "dialogue", "effect"] as const).map((kind) => {
          const group = tracks.filter((t) => t.kind === kind);
          if (group.length < 2) return null;
          const peak = Math.max(...group.map((t) => t.level));
          return (
            <MixerRange
              key={kind}
              label={kinds[kind]}
              value={peak}
              finish={endBurst}
              change={(value) =>
                patch(
                  {
                    tracks: tracks.map((t) =>
                      t.kind === kind
                        ? {
                            ...t,
                            level: peak ? value * (t.level / peak) : value,
                          }
                        : t,
                    ),
                  },
                  "group-" + kind,
                )
              }
            />
          );
        })}
      </InspectorSection>
    </div>
  );
}

function VideoShortcut({
  editor: { scene, library },
  editVideo,
}: Pick<TrackProps, "editor"> & { editVideo: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  // The compact layout hides this shortcut. Avoid opening a video decoder
  // and seeking to the poster frame while its container has no width.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setVisible(!!entry?.contentRect.width),
    );
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <button
      ref={button}
      type="button"
      onClick={editVideo}
      aria-label="Edit video background"
      title="Edit video background"
      className="relative mx-auto hidden max-w-full overflow-hidden rounded-md bg-ink-950 @min-[56rem]:block"
      style={{
        aspectRatio: scene.canvas.join(" / "),
        width: scene.canvas[0] < scene.canvas[1] ? "5rem" : "100%",
      }}
    >
      {visible && <MediaPreview scene={scene} library={library} />}
    </button>
  );
}

export function AudioWorkspace(
  props: TrackProps & {
    inspector: RefObject<HTMLElement | null>;
    open: (s: Scene) => void;
    media: () => void;
    editVideo: () => void;
  },
) {
  const { editor, pick, open, media, editVideo, inspector } = props;
  const { scene, library, track, offline } = editor;
  const tracks = scene.tracks ?? [];
  const video = tracks.find((t) => t.video && !t.video.hidden);
  const hasPoster = video && trackCut(video, library);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto text-xs @min-[56rem]:flex-row @min-[56rem]:overflow-hidden">
      <div className="@container/mixer flex min-w-0 flex-none flex-col gap-4 p-3 @min-[56rem]:flex-1 @min-[56rem]:overflow-auto @min-[70rem]:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="mr-auto flex items-center gap-2 text-sm font-semibold @max-[25rem]/mixer:sr-only">
            <AudioLines size={17} className="text-ember-300" />
            Scene mix
          </h2>
          {!offline && <Audition scene={scene} library={library} />}
          <Button
            size="sm"
            disabled={offline || tracks.length >= maxTracks}
            onClick={() => pick(false)}
          >
            <Plus size={14} />
            Add track
          </Button>
        </div>
        {tracks.length > 0 ? (
          <fieldset
            disabled={offline}
            className="min-w-0 space-y-3 disabled:opacity-60"
          >
            <div className="flex items-center justify-between gap-2 text-ink-300">
              <span>
                Tracks · {tracks.length} / {maxTracks}
              </span>
              <span>Draft levels</span>
            </div>
            <div className="space-y-2">
              {tracks.map((t) => (
                <Channel
                  key={t.id}
                  track={t}
                  editor={editor}
                  inspect={() => {
                    editor.selectTrack(t.id);
                    inspector.current?.scrollIntoView({ block: "nearest" });
                  }}
                />
              ))}
            </div>
            <MixSettings editor={editor} />
          </fieldset>
        ) : (
          <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
            <Music2 size={26} className="text-ink-400" />
            <h3 className="font-semibold text-sm">No tracks in this scene</h3>
            <p className="text-ink-300">
              Add music, ambience, dialogue or effects from Media. Video
              soundtracks appear here automatically.
            </p>
            <Button
              variant="ghost"
              className="border border-ink-700"
              size="sm"
              disabled={offline}
              onClick={media}
            >
              Open Media
            </Button>
          </div>
        )}
        <SaveMix editor={editor} open={open} />
      </div>
      {track && (
        <aside
          ref={inspector}
          aria-label="Track inspector"
          className="w-full min-w-0 shrink-0 border-t border-ink-800 bg-ink-900 @min-[56rem]:w-56 @min-[56rem]:overflow-auto @min-[56rem]:border-t-0 @min-[56rem]:border-l @min-[56rem]:[scrollbar-gutter:stable] @min-[70rem]:w-64"
        >
          <div className="space-y-3 p-3">
            {hasPoster && !offline && (
              <VideoShortcut editor={editor} editVideo={editVideo} />
            )}
            <div className={title}>Track settings</div>
          </div>
          <TrackInspector
            key={track.id}
            track={track}
            editor={editor}
            pick={pick}
            editVideo={editVideo}
          />
        </aside>
      )}
    </div>
  );
}
