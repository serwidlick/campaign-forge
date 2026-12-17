import { ArrowDown, ArrowUp, Pause, Play, RotateCcw } from "lucide-react";
import {
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "@/components/Button";

import type { Cut, Rect, SceneTrack, VideoSettings } from "./model";
import { clock, backgroundFrame } from "./media-model";
import { FrameAppearance, ImageFit } from "./FrameAppearance";
import { Position } from "./SceneItems";
import { InspectorSection } from "./InspectorSection";
import { choice, icon } from "./scene-style";

const layouts: [string, Rect][] = [
  ["Full", [0, 0, 1, 1]],
  ["Left", [0, 0, 0.5, 1]],
  ["Right", [0.5, 0, 0.5, 1]],
  ["Inset", [0.57, 0.03, 0.4, 0.4]],
];

interface Props {
  track: SceneTrack;
  video: VideoSettings;
  player: RefObject<HTMLVideoElement | null>;
  cut?: Cut;
  children: ReactNode;
  invalid: (bad: boolean) => void;
  update: (patch: Partial<VideoSettings>, merge?: boolean | string) => void;
  finish: () => void;
}

export function VideoOrder({
  track,
  tracks,
  change,
}: {
  track: SceneTrack;
  tracks: SceneTrack[];
  change: (tracks: SceneTrack[]) => void;
}) {
  const videos = tracks.filter((t) => t.video);
  const index = videos.findIndex((t) => t.id === track.id);
  if (videos.length < 2 || index < 0) return null;

  // Swap adjacent video layers in place, leaving any audio rows between
  // them in their original positions.
  function swap(other?: SceneTrack) {
    if (!other) return;
    change(
      tracks.map((t) =>
        t.id === track.id ? other : t.id === other.id ? track : t,
      ),
    );
  }
  return (
    <div className="ml-auto flex">
      <button
        type="button"
        aria-label="Bring video forward"
        title="Bring video forward"
        className={icon}
        disabled={track.video?.locked || index === videos.length - 1}
        onClick={() => swap(videos[index + 1])}
      >
        <ArrowUp size={14} />
      </button>
      <button
        type="button"
        aria-label="Send video backward"
        title="Send video backward"
        className={icon}
        disabled={track.video?.locked || index === 0}
        onClick={() => swap(videos[index - 1])}
      >
        <ArrowDown size={14} />
      </button>
    </div>
  );
}

function setTime(target: HTMLVideoElement, ms: number) {
  target.currentTime = ms / 1000;
}

function Timeline({
  player,
  video,
  cut,
  update,
}: {
  player: Props["player"];
  video: VideoSettings;
  cut: Cut;
  update: Props["update"];
}) {
  const [position, setPosition] = useState(video.posterMs);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const end = Math.max(0, cut.endMs - cut.startMs - 1);
  useLayoutEffect(() => {
    const target = player.current;
    if (!target) return;
    const time = () =>
      setPosition(Math.min(end, Math.round(target.currentTime * 1000)));
    const active = () => setPlaying(!target.paused);
    const fail = () => setFailed(true);
    target.addEventListener("timeupdate", time);
    target.addEventListener("play", active);
    target.addEventListener("pause", active);
    target.addEventListener("error", fail);
    return () => {
      target.removeEventListener("timeupdate", time);
      target.removeEventListener("play", active);
      target.removeEventListener("pause", active);
      target.removeEventListener("error", fail);
      target.pause();
      if (target.readyState >= 1) setTime(target, video.posterMs);
    };
  }, [player, end, video.posterMs]);
  function seek(ms: number) {
    if (player.current) {
      setTime(player.current, ms);
      setPosition(ms);
    }
  }
  function play(fromStart = false) {
    const target = player.current;
    if (!target) return;
    if (!fromStart && !target.paused) {
      target.pause();
      return;
    }
    if (fromStart || position >= end) seek(0);
    void target.play().catch(() => {
      if (player.current === target) setFailed(true);
    });
  }
  return (
    <div className="space-y-1 rounded-md bg-ink-950 px-2 py-1.5">
      <div className="flex items-center justify-between gap-1 text-ink-300">
        <span>Silent preview</span>
        <span className="tabular-nums">{clock(position)}</span>
      </div>
      <input
        aria-label="Video timeline"
        type="range"
        className="w-full accent-ember-400"
        min={0}
        max={end}
        value={position}
        onChange={(e) => seek(e.currentTarget.valueAsNumber)}
      />
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-label={playing ? "Pause video" : "Play video"}
          className={icon}
          onClick={() => play()}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button
          type="button"
          aria-label="Restart video"
          className={icon}
          onClick={() => play(true)}
        >
          <RotateCcw size={14} />
        </button>
        <Button
          size="sm"
          variant="ghost"
          className="border border-ink-700"
          onClick={() => {
            player.current?.pause();
            update({ posterMs: position });
          }}
        >
          Use as poster
        </Button>
      </div>
      <button
        type="button"
        className="text-ember-300 tabular-nums"
        onClick={() => {
          player.current?.pause();
          seek(video.posterMs);
        }}
      >
        Poster · {clock(video.posterMs)}
      </button>
      {failed && (
        <p role="alert" className="text-amber-200">
          Unable to play this video on this device.
        </p>
      )}
    </div>
  );
}

function VideoCrop({
  video,
  update,
  finish,
}: Pick<Props, "video" | "update" | "finish">) {
  const crop = video.crop ?? { x: 0.5, y: 0.5, zoom: 1 };
  return (
    <InspectorSection
      label="Video crop"
      value={video.fit === "cover" ? crop.zoom.toFixed(1) + "×" : "Whole video"}
    >
      <p className="text-ink-400">
        {video.fit === "cover"
          ? "Shift the visible area where the picture extends beyond the frame."
          : "Adjusting the crop switches the video to Fill."}
      </p>
      {(["zoom", "x", "y"] as const).map((key) => {
        const zoom = key === "zoom";
        const label = zoom
          ? "Video zoom"
          : key === "x"
            ? "Horizontal focus"
            : "Vertical focus";
        const value = zoom
          ? crop.zoom.toFixed(1) + "×"
          : Math.round(crop[key] * 100) + "%";
        return (
          <label key={key} className="block space-y-1">
            <span className="flex justify-between">
              {label}
              <span className="tabular-nums text-ink-300">{value}</span>
            </span>
            <input
              type="range"
              aria-label={label}
              aria-valuetext={value}
              min={zoom ? 1 : 0}
              max={zoom ? 8 : 1}
              step={zoom ? 0.1 : 0.01}
              className="w-full accent-ember-400"
              value={crop[key]}
              onChange={(e) =>
                update(
                  {
                    fit: "cover",
                    crop: { ...crop, [key]: e.currentTarget.valueAsNumber },
                  },
                  "video-crop-" + key,
                )
              }
              onPointerUp={finish}
              onPointerCancel={finish}
              onKeyUp={finish}
              onBlur={finish}
            />
          </label>
        );
      })}
      <button
        type="button"
        className="text-ember-300 disabled:text-ink-500"
        disabled={!video.crop}
        onClick={() => update({ crop: null })}
      >
        Reset crop
      </button>
    </InspectorSection>
  );
}

export function VideoInspector({
  track,
  video,
  player,
  cut,
  children,
  update,
  invalid,
  finish,
}: Props) {
  return (
    <fieldset
      className="min-w-0 space-y-2 disabled:opacity-60"
      disabled={video.locked}
    >
      {cut && !video.hidden && (
        <Timeline
          key={cut.id + cut.revision}
          player={player}
          video={video}
          cut={cut}
          update={update}
        />
      )}
      {video.hidden && (
        <p className="text-ink-300">Video and its sound are hidden.</p>
      )}
      <InspectorSection
        label="Playback"
        initiallyOpen
        value={
          video.rate +
          "× · " +
          (track.manual ? "Manual" : "On show") +
          (track.loop ? " · Loop" : "")
        }
      >
        {children}
      </InspectorSection>
      <ImageFit
        value={video.fit}
        onChange={(fit) =>
          update({ fit, crop: fit === "cover" ? video.crop : null })
        }
      />
      <VideoCrop video={video} update={update} finish={finish} />
      <FrameAppearance
        item={backgroundFrame(track, video)}
        change={({ style }) =>
          update({
            border: style?.border === "none" ? undefined : style?.border,
          })
        }
      />
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="accent-ember-400"
          checked={!!video.frameLocked}
          onChange={(e) => update({ frameLocked: e.currentTarget.checked })}
        />
        Lock frame · keep video controls
      </label>
      <fieldset
        disabled={video.frameLocked}
        className="min-w-0 space-y-2 disabled:opacity-60"
      >
        <div
          role="group"
          aria-label="Video layout"
          className="flex flex-wrap gap-1"
        >
          {layouts.map(([name, rect]) => (
            <button
              key={name}
              type="button"
              className={choice}
              aria-pressed={rect.every((v, i) => video.rect[i] === v)}
              onClick={() => update({ rect: [...rect] })}
            >
              {name}
            </button>
          ))}
        </div>
        <Position
          item={backgroundFrame(track, video)}
          change={({ rect }, merge) => {
            if (rect) update({ rect }, merge);
          }}
          invalid={invalid}
          endBurst={finish}
        />
      </fieldset>
    </fieldset>
  );
}
