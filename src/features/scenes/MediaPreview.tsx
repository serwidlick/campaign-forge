import { Headphones, Square } from "lucide-react";
import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { Button } from "@/components/Button";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import { trackCut } from "./media-model";
import { layout, type Library, type Scene, type SceneTrack } from "./model";
import { onAuditionStop, usePrivatePlayer } from "./private-playback";

type Props = { scene: Scene; library: Library };

export function VideoPoster({
  track,
  library,
  playerRef,
}: {
  track: SceneTrack;
  library: Library;
  playerRef?: Ref<HTMLVideoElement | null>;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const player = useRef<HTMLVideoElement | null>(null);
  const cut = trackCut(track, library);
  const video = track.video;
  const poster = video?.posterMs ?? 0;
  const local = canManageMedia();
  const src =
    campaignId && cut && local
      ? sceneCutUrl(campaignId, track.clipId, cut.id, cut.revision, "video")
      : undefined;
  usePrivatePlayer(player, src);
  useImperativeHandle<HTMLVideoElement | null, HTMLVideoElement | null>(
    playerRef,
    () => (src ? player.current : null),
    [src],
  );
  useLayoutEffect(() => {
    if (player.current) player.current.playbackRate = video?.rate ?? 1;
  }, [src, video?.rate]);
  useLayoutEffect(() => {
    const media = player.current;
    if (!media) return;
    const seek = () => {
      media.currentTime = poster / 1000;
    };
    if (media.readyState >= 1) seek();
    media.addEventListener("loadedmetadata", seek);
    return () => media.removeEventListener("loadedmetadata", seek);
  }, [poster, src]);
  if (!src)
    return (
      <span className="text-xs text-ink-300">
        {!local
          ? "Preview video on the campaign computer"
          : "Choose a video prepared for scenes"}
      </span>
    );
  return (
    <video
      key={src}
      ref={player}
      aria-label={"Poster for " + track.name}
      muted
      playsInline
      disableRemotePlayback
      disablePictureInPicture
      preload="metadata"
      className="pointer-events-none absolute inset-0 size-full"
      style={{ objectFit: video?.fit }}
      src={src}
    />
  );
}

// The host's transparent foreground and this local poster share the same
// scene-sized wrapper, even when a display is letterboxed.
export function MediaPreview({ scene, library }: Props) {
  const track = scene.tracks?.find((t) => t.video && !t.video.hidden);
  if (!track?.video) return null;
  return (
    <div
      className="absolute overflow-hidden bg-[#101218]"
      style={layout(track.video.rect)}
    >
      <VideoPoster track={track} library={library} />
    </div>
  );
}

function playable(track: SceneTrack, force: boolean) {
  return (
    (!track.manual || force) &&
    (!track.video || (track.video.audio && !track.video.hidden))
  );
}

// A short-lived local graph is built only after an explicit gesture. Never
// send a private preview command to a screen or reuse a live media element.
function audition(
  campaignId: string,
  scene: Scene,
  library: Library,
  force: boolean,
  finish: (error?: string) => void,
) {
  const context = new AudioContext();
  const nodes = new Map<
    string,
    { player: HTMLAudioElement; balance: StereoPannerNode; volume: GainNode }
  >();
  const timers: number[] = [];
  let active = true;
  let mix = scene;
  let remaining = 0;
  function stop() {
    if (!active) return;
    active = false;
    for (const timer of timers) window.clearTimeout(timer);
    for (const { player } of nodes.values()) {
      player.onended = null;
      player.onerror = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    void context.close();
  }
  function fail() {
    if (!active) return;
    stop();
    finish("Could not play this mix locally. Check the playback copies.");
  }
  function update() {
    for (const t of mix.tracks ?? []) {
      const node = nodes.get(t.id);
      if (!node) continue;
      const { player, volume, balance } = node;
      const time = player.currentTime * 1000;
      if (t.loop && t.loopEndMs != null && time >= t.loopEndMs)
        player.currentTime = (t.loopStartMs ?? 0) / 1000;
      const fadeIn = t.fadeInMs ? Math.min(1, time / t.fadeInMs) : 1;
      const fadeOut =
        t.fadeOutMs && !t.loop && Number.isFinite(player.duration)
          ? Math.max(
              0,
              Math.min(1, (player.duration * 1000 - time) / t.fadeOutMs),
            )
          : 1;
      balance.pan.value = t.pan;
      volume.gain.setTargetAtTime(
        t.muted ? 0 : t.level * (mix.master ?? 1) * fadeIn * fadeOut,
        context.currentTime,
        0.01,
      );
    }
  }
  try {
    void context.resume().catch(fail);
    for (const t of scene.tracks ?? []) {
      if (!playable(t, force)) continue;
      const cut = trackCut(t, library);
      if (!cut) throw Error("Unavailable copy");
      const player = new Audio();
      player.crossOrigin = "anonymous";
      player.disableRemotePlayback = true;
      player.src = sceneCutUrl(
        campaignId,
        t.clipId,
        t.cutId,
        cut.revision,
        "audio",
      );
      player.playbackRate = t.video?.rate ?? 1;
      player.loop = t.loop && !t.loopStartMs && !t.loopEndMs;
      const balance = context.createStereoPanner();
      const volume = context.createGain();
      volume.gain.value = 0;
      nodes.set(t.id, { player, balance, volume });
      context
        .createMediaElementSource(player)
        .connect(balance)
        .connect(volume)
        .connect(context.destination);
      remaining++;
      player.onerror = fail;
      const start = () => {
        if (active) void player.play().catch(fail);
      };
      player.onended = () => {
        if (!active) return;
        if (t.loop) {
          player.currentTime = (t.loopStartMs ?? 0) / 1000;
          start();
        } else if (--remaining === 0) {
          stop();
          finish();
        }
      };
      if (t.delayMs && !force) timers.push(window.setTimeout(start, t.delayMs));
      else start();
    }
    update();
    timers.push(window.setInterval(update, 32));
  } catch (error) {
    stop();
    throw error;
  }
  return {
    stop,
    mix: (next: Scene) => {
      mix = next;
      update();
    },
  };
}

export function Audition({
  scene,
  library,
  track,
}: Props & { track?: SceneTrack }) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [playingKey, setPlayingKey] = useState<string>();
  const [error, setError] = useState("");
  const current = useRef<ReturnType<typeof audition> | undefined>(undefined);
  const mix = useMemo(
    () => (track ? { ...scene, tracks: [track] } : scene),
    [track, scene],
  );
  const channels = mix.tracks?.filter((t) => playable(t, !!track)) ?? [];
  const key = JSON.stringify([
    campaignId,
    scene.id,
    ...channels.map((t) => [
      t.id,
      t.clipId,
      t.cutId,
      t.loop,
      t.loopStartMs,
      t.loopEndMs,
      t.delayMs,
      t.video?.rate,
      trackCut(t, library)?.revision,
    ]),
  ]);
  if (playingKey && playingKey !== key) setPlayingKey(undefined);
  const playing = playingKey === key;
  function stop(message = "") {
    current.current?.stop();
    current.current = undefined;
    setError(message);
    setPlayingKey(undefined);
  }
  useLayoutEffect(() => {
    const unsubscribe = onAuditionStop(() => stop());
    return () => {
      unsubscribe();
      current.current?.stop();
      current.current = undefined;
    };
  }, [key]);
  useLayoutEffect(() => {
    if (current.current) current.current.mix(mix);
  }, [mix]);
  if (!campaignId || !channels.length || !canManageMedia()) return null;
  const missing = channels.some((t) => !trackCut(t, library));
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="border border-ink-700"
        disabled={missing}
        aria-pressed={playing}
        onClick={() => {
          if (playing) return stop();
          window.dispatchEvent(new Event("scene-audition"));
          try {
            current.current = audition(campaignId, mix, library, !!track, stop);
            setPlayingKey(key);
          } catch {
            stop("This device could not start local sound.");
          }
        }}
      >
        {playing ? <Square size={12} /> : <Headphones size={13} />}
        {playing
          ? "Stop audition"
          : track
            ? "Audition track"
            : "Audition mix"}{" "}
        · this device
      </Button>
      {error && (
        <p role="alert" className="text-xs text-amber-200">
          {error}
        </p>
      )}
    </>
  );
}
