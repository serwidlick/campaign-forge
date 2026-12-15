import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { activePlaylist, trackCut } from "./media-model";
import type { Library, Scene, SceneTrack } from "./model";
import { onAuditionStop } from "./private-playback";

// A short-lived local graph is built only after an explicit gesture. Never
// send a private preview command to a screen or reuse a live media element.
function audition(
  campaignId: string,
  scene: Scene,
  library: Library,
  solo: boolean,
  finish: (error?: string) => void,
) {
  const context = new AudioContext();
  const nodes = new Map<
    string,
    { player: HTMLAudioElement; balance: StereoPannerNode; volume: GainNode }
  >();
  const timers = new Set<number>();
  const playlist = solo ? [] : activePlaylist(scene);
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
  function schedule(track: SceneTrack) {
    const start = () => {
      if (!active) return;
      const player = nodes.get(track.id)!.player;
      if (player.ended) player.currentTime = 0;
      void player.play().catch(fail);
    };
    if (!track.delayMs || solo) return start();
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      start();
    }, track.delayMs);
    timers.add(timer);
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
      player.onerror = fail;
      const index = playlist.indexOf(t);
      player.onended = () => {
        if (!active) return;
        if (index >= 0) {
          const next =
            playlist[index + 1] ??
            (scene.audioMode === "repeatPlaylist" ? playlist[0] : undefined);
          if (next) return schedule(next);
        }
        if (t.loop) {
          player.currentTime = (t.loopStartMs ?? 0) / 1000;
          void player.play().catch(fail);
        } else if (--remaining === 0) {
          stop();
          finish();
        }
      };
      // Count the entire playlist as one source. Only the end of the
      // previous entry starts the next, even if a decoder was slow.
      if (index <= 0) {
        remaining++;
        schedule(t);
      }
    }
    update();
    timers.add(window.setInterval(update, 32));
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

function preview(scene: Scene, trackId?: string) {
  const playlist = activePlaylist(scene);
  return {
    ...scene,
    tracks: (scene.tracks ?? [])
      .filter(
        (t) =>
          (trackId
            ? t.id === trackId && !t.muted
            : !t.manual && t.kind !== "effect") &&
          (!t.video || (t.video.audio && !t.video.hidden)),
      )
      .map((t) => (playlist.includes(t) && t.loop ? { ...t, loop: false } : t)),
  };
}

// Levels, pan and fades can update in place. Replacing a source or changing
// its timing retires the private player, including any delayed starts.
function playbackKey(
  campaignId: string | undefined,
  mix: Scene,
  library: Library,
) {
  return JSON.stringify([
    campaignId,
    mix.id,
    mix.audioMode ?? "together",
    mix.tracks?.map((t) => [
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
}

// Own one graph for the whole mixer so a track started from any row can
// always be stopped from the toolbar, even when that row is off screen.
export function useAudition(scene: Scene, library: Library, offline = false) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const available = !!campaignId && !offline && canManageMedia();
  const [playing, setPlaying] = useState<{ key: string; trackId?: string }>();
  const [error, setError] = useState("");
  const current = useRef<ReturnType<typeof audition> | undefined>(undefined);
  const mix = useMemo(
    () => preview(scene, playing?.trackId),
    [scene, playing?.trackId],
  );
  if (
    playing &&
    (!available || playing.key !== playbackKey(campaignId, mix, library))
  )
    setPlaying(undefined);

  function stop(message = "") {
    current.current?.stop();
    current.current = undefined;
    setError(message);
    setPlaying(undefined);
  }
  useLayoutEffect(() => {
    const unsubscribe = onAuditionStop(() => stop());
    return () => {
      unsubscribe();
      current.current?.stop();
      current.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    if (playing) current.current?.mix(mix);
    else {
      current.current?.stop();
      current.current = undefined;
    }
  }, [mix, playing]);

  function start(track?: SceneTrack) {
    if (!available) return;
    const next = preview(scene, track?.id);
    if (!next.tracks.length || next.tracks.some((t) => !trackCut(t, library)))
      return;
    window.dispatchEvent(new Event("scene-audition"));
    try {
      current.current = audition(campaignId, next, library, !!track, stop);
      setPlaying({
        key: playbackKey(campaignId, next, library),
        trackId: track?.id,
      });
    } catch {
      stop("This device could not start local sound.");
    }
  }

  return {
    playing,
    error,
    available,
    hasMix: available && mix.tracks.length > 0,
    missing: mix.tracks.some((t) => !trackCut(t, library)),
    start,
    stop,
  };
}
