import {
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { useLayoutEffect, useState, type RefObject } from "react";
import { Button } from "@/components/Button";

import type { Cut, SceneTrack, VideoSettings } from "./model";
import { clock, backgroundFrame } from "./media-model";
import { ImageFit } from "./FrameAppearance";
import { Position } from "./SceneItems";
import { choice, field, icon } from "./scene-style";

interface Props {
  track: SceneTrack;
  video: VideoSettings;
  player: RefObject<HTMLVideoElement | null>;
  cut?: Cut;
  invalid: (bad: boolean) => void;
  update: (patch: Partial<VideoSettings>, merge?: boolean | string) => void;
  finish: () => void;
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
    <div className="space-y-1">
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
        className="text-ember-300"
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

export function VideoInspector({
  track,
  video,
  player,
  cut,
  update,
  invalid,
  finish,
}: Props) {
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={choice}
          disabled={video.locked}
          aria-pressed={video.hidden}
          onClick={() => update({ hidden: !video.hidden })}
        >
          {video.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          {video.hidden ? "Reveal" : "Hide"}
        </button>
        <button
          type="button"
          className={choice}
          aria-pressed={video.locked}
          onClick={() => update({ locked: !video.locked })}
        >
          {video.locked ? <Lock size={14} /> : <LockOpen size={14} />}
          {video.locked ? "Unlock" : "Lock"}
        </button>
      </div>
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
        <div className="grid grid-cols-2 gap-2">
          <label>
            Speed
            <select
              className={field + " mt-1"}
              value={video.rate}
              onChange={(e) => update({ rate: Number(e.target.value) })}
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </label>
          <label>
            At end
            <select
              className={field + " mt-1"}
              value={video.end}
              onChange={(e) =>
                update({ end: e.target.value as VideoSettings["end"] })
              }
            >
              <option value="hold">Hold</option>
              <option value="poster">Poster</option>
              <option value="blank">Blank</option>
            </select>
          </label>
        </div>
        <ImageFit value={video.fit} onChange={(fit) => update({ fit })} />
        <Position
          item={backgroundFrame(track, video)}
          change={({ rect }, merge) => {
            if (rect) update({ rect }, merge);
          }}
          invalid={invalid}
          endBurst={finish}
        />
        {cut?.audioTrack != null && (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={video.audio}
              onChange={(e) => update({ audio: e.target.checked })}
            />
            Include soundtrack
          </label>
        )}
      </fieldset>
    </>
  );
}
