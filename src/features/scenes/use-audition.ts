import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { canManageMedia } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { audition } from "./audio/audition";
import { activePlaylist, trackCut } from "./media-model";
import type { Library, Scene, SceneTrack } from "./model";
import { onAuditionStop } from "./private-playback";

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
