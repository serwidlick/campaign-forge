import { useEffect, useEffectEvent, useRef, useState } from "react";
import { layout, visibleVideos } from "@/features/scenes/model";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import type { Playback } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { trackPosition } from "../../../src-tauri/web/screen-playback.js";
import type { LivePicture } from "./use-live-picture";

type Video = ReturnType<typeof visibleVideos>[number];
type Timing = NonNullable<Playback["tracks"][number]["videoTiming"]>;
type Program = NonNullable<Playback["videoPreview"]> & { paused: boolean };
type Clock = () => number | undefined;
type DecodeState = "ready" | "failed";

/** Read the same prepared video stream as the receiver. The audio track is
 * separate and never opened here. Polls update the clock, not the decoder. */
function MonitorVideo({
  src,
  track,
  timing,
  durationMs,
  program,
  now,
  report,
}: {
  src: string;
  track: Video;
  timing: Timing;
  durationMs: number;
  program: Program;
  now: Clock;
  report: (state: DecodeState) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const position = useEffectEvent(() => {
    const clock = now();
    if (clock === undefined) return;
    return trackPosition(
      program,
      { ...track, ...timing, durationMs, rate: track.video.rate },
      clock,
    );
  });
  const notify = useEffectEvent(report);
  useEffect(() => {
    const video = player.current!;
    let disposed = false;
    let starting = false;
    let ready = false;
    let lastSeek = -1;
    let nextCorrection = 0;
    function fail() {
      if (disposed) return;
      disposed = true;
      video.pause();
      notify("failed");
    }
    function sync() {
      if (disposed) return;
      const cursor = position();
      if (!cursor || document.hidden) {
        video.pause();
        return;
      }
      video.hidden = cursor.hidden;
      const run = cursor.playing && !cursor.holdFrame;
      if (!run && !video.paused) video.pause();
      if (video.readyState < 1 || video.seeking) return;
      const drift = cursor.at - video.currentTime * 1000;
      // A distant keyframe can take longer to decode than the drift
      // tolerance. Let the decoder play after a seek before correcting
      // again, or every seeked event can immediately start another seek.
      if (
        Math.abs(drift) > (run ? 180 : 25) &&
        (run
          ? !starting && performance.now() >= nextCorrection
          : lastSeek !== cursor.at)
      ) {
        lastSeek = cursor.at;
        video.currentTime = cursor.at / 1000;
        return;
      }
      if (run) lastSeek = -1;
      if (video.readyState < 2 || !video.videoWidth) return;
      if (!ready) {
        ready = true;
        notify("ready");
      }
      if (run && video.paused && !starting) {
        starting = true;
        void video
          .play()
          .catch((error) => {
            if (error.name !== "AbortError") fail();
          })
          .finally(() => {
            starting = false;
          });
      }
    }
    function settled() {
      nextCorrection = performance.now() + 400;
      sync();
    }
    video.muted = true;
    video.defaultPlaybackRate = video.playbackRate = track.video.rate;
    video.addEventListener("loadedmetadata", sync);
    video.addEventListener("loadeddata", sync);
    video.addEventListener("seeked", settled);
    video.addEventListener("error", fail);
    document.addEventListener("visibilitychange", sync);
    const timer = window.setInterval(sync, 100);
    if (video.error) fail();
    else sync();
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      video.removeEventListener("loadedmetadata", sync);
      video.removeEventListener("loadeddata", sync);
      video.removeEventListener("seeked", settled);
      video.removeEventListener("error", fail);
      video.pause();
    };
  }, [src, track.video.rate]);
  return (
    <video
      ref={player}
      src={src}
      muted
      playsInline
      disableRemotePlayback
      disablePictureInPicture
      aria-hidden="true"
      className="pointer-events-none absolute bg-[#101218]"
      style={{ ...layout(track.video.rect), objectFit: track.video.fit }}
    />
  );
}

function videoLayers(
  scene: LivePicture["scene"],
  playback: Playback,
  campaignId: string,
) {
  const layers = [];
  for (const track of visibleVideos(scene)) {
    const voice = playback.tracks.find(
      (v) =>
        v.id === track.id &&
        v.clipId === track.clipId &&
        v.cutId === track.cutId,
    );
    const timing = voice?.videoTiming;
    if (!voice || !timing) return;
    const src = sceneCutUrl(
      campaignId,
      track.clipId,
      track.cutId,
      timing.revision,
      "video",
    );
    layers.push({ track, timing, src, durationMs: voice.durationMs });
  }
  if (layers.length) return layers;
}

function FrameImage({
  src,
  name,
  saved,
  note,
  poster,
}: {
  src: string;
  name: string;
  saved?: boolean;
  note?: string;
  poster?: string;
}) {
  return (
    <>
      {poster && (
        <img
          className="pointer-events-none absolute inset-0 size-full object-contain"
          alt=""
          data-video-poster
          draggable={false}
          src={poster}
        />
      )}
      <img
        className="pointer-events-none absolute inset-0 size-full object-contain"
        alt={"Preview of " + name}
        data-source={saved ? "saved" : "live"}
        draggable={false}
        src={src}
      />
      {note && (
        <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-ink-950/90 px-2 py-1 text-xs text-ink-200">
          {note}
        </span>
      )}
    </>
  );
}

const unavailable = "Video preview unavailable · still frame";

/** The poster replaces only the video backdrop while the decoders start.
 * The interactive foreground stays visible even if a video cannot play. */
function MovingFrame({
  layers,
  program,
  now,
  name,
  poster,
  src,
}: {
  layers: NonNullable<ReturnType<typeof videoLayers>>;
  program: Program;
  now: Clock;
  name: string;
  poster: string;
  src: string;
}) {
  const [decoded, setDecoded] = useState<Record<string, DecodeState>>({});
  if (layers.some((v) => decoded[v.track.id] === "failed"))
    return (
      <FrameImage name={name} src={src} poster={poster} note={unavailable} />
    );
  const ready = layers.every((v) => decoded[v.track.id] === "ready");
  return (
    <>
      {layers.map((layer) => (
        <MonitorVideo
          key={layer.track.id}
          {...layer}
          now={now}
          program={program}
          report={(state) =>
            setDecoded((previous) => ({ ...previous, [layer.track.id]: state }))
          }
        />
      ))}
      <FrameImage name={name} src={src} poster={ready ? undefined : poster} />
    </>
  );
}

export function LiveSceneFrame({
  picture,
  thumbnail,
  name,
  playback,
  now,
}: {
  picture?: LivePicture;
  thumbnail?: string;
  name: string;
  playback?: Playback;
  now: Clock;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  if (!picture) {
    return thumbnail ? (
      <FrameImage
        name={name}
        src={"data:image/png;base64," + thumbnail}
        saved
      />
    ) : (
      <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-ink-400">
        {name}
      </span>
    );
  }
  const { poster, src, scene } = picture;
  if (!poster) return <FrameImage name={name} src={src} />;
  const local = canManageMedia();
  if (local && campaignId && playback?.videoPreview && !playback.interrupted) {
    const layers = videoLayers(scene, playback, campaignId);
    if (layers)
      return (
        <MovingFrame
          key={playback.id}
          layers={layers}
          program={{ ...playback.videoPreview, paused: playback.paused }}
          now={now}
          name={name}
          src={src}
          poster={poster}
        />
      );
  }
  return (
    <FrameImage
      name={name}
      src={src}
      poster={poster}
      note={
        local ? unavailable : "Still frame · video on the campaign computer"
      }
    />
  );
}
