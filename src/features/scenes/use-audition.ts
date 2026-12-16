import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { canManageMedia } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { audition } from "./audio/audition";
import { auditionMix } from "./audio/audition-plan";
import { trackCut } from "./media-model";
import type { Library, Scene, SceneTrack } from "./model";
import { onAuditionStop } from "./private-playback";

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
    mix.audioGroups?.map((g) => [g.id, g.mode, g.repeat, g.shuffle]),
    mix.tracks?.map((t) => [
      t.id,
      t.groupId,
      t.clipId,
      t.cutId,
      t.loop,
      t.loopStartMs,
      t.loopEndMs,
      t.loopGapMs,
      t.cueEvent,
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
    () => auditionMix(scene, playing?.trackId),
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

  function start(
    track?: SceneTrack,
    mode: "exclusive" | "layer" = "exclusive",
  ) {
    if (!available) return;
    const next = auditionMix(scene, track?.id);
    if (!next.tracks.length || next.tracks.some((t) => !trackCut(t, library)))
      return;
    // A visual trial can sit alongside other active weather layers. Each
    // still honours a new mix audition, a hidden window and Stop all audio.
    if (mode === "exclusive") window.dispatchEvent(new Event("scene-audition"));
    else current.current?.stop();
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
