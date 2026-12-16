import { useRef, useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { PublicVisualEffect } from "../../../src-tauri/web/screen-cues.js";
import type { Scene } from "./model";
import {
  defaultWeatherStrength,
  isWeather,
  sameVisualCue,
  visualPreset,
} from "./visual-presets";

export type TrialEffect = VisualCue | PublicVisualEffect;
type Trial = {
  scene: Scene;
  cue: VisualCue;
  effect?: TrialEffect;
  problem?: string;
  startMs?: number;
  seq?: number;
};

// Labels and trigger rules do not affect the current playback. Strength
// updates in place. Changing the linked sound ends the trial until Try here.
function sameWeatherTrial(started: VisualCue, selected: VisualCue) {
  if (started === selected) return true;
  const { name, cueEvent, strength } = selected;
  return sameVisualCue({ ...started, name, cueEvent, strength }, selected);
}

// Project once for every display size in the preview. An old response must
// not replace another trial, a different draft or a cancelled request.
export function useVisualTrial(scene: Scene, selected?: VisualCue | null) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const serial = useRef(0);
  const [trial, setTrial] = useState<Trial>();
  // Keep the running weather effect and its original deadline while the GM
  // adjusts strength. In particular, dragging must not retrigger lightning.
  const adjustingWeather =
    trial &&
    selected &&
    isWeather(selected.kind) &&
    trial.scene.id === scene.id &&
    trial.scene.items === scene.items &&
    sameWeatherTrial(trial.cue, selected);
  if (
    trial &&
    !adjustingWeather &&
    (trial.scene !== scene ||
      (selected !== undefined && selected !== trial.cue))
  )
    setTrial(undefined);
  async function start(cue: VisualCue) {
    const preset = visualPreset(cue.kind);
    if (!preset) return;
    const seq = ++serial.current;
    if (!preset.usesSource) {
      setTrial({
        scene,
        cue,
        effect: cue,
        seq,
        startMs: Math.floor(performance.now()),
      });
      return;
    }
    const request = { scene, cue };
    setTrial(request);
    try {
      const { effect } = await sceneCommand<{ effect: PublicVisualEffect }>({
        action: "visualPreview",
        campaignId,
        scene,
        cueId: cue.id,
      });
      const startMs = Math.floor(performance.now());
      setTrial((current) =>
        current === request ? { ...request, effect, seq, startMs } : current,
      );
    } catch (error) {
      setTrial((current) =>
        current === request
          ? { ...request, problem: errorMessage(error) }
          : current,
      );
    }
  }
  return {
    start,
    stop: () => setTrial(undefined),
    active: !!trial && !trial.problem,
    startMs: trial?.startMs,
    seq: trial?.seq,
    playingCue: trial?.effect ? trial.cue : undefined,
    effect: trial?.effect ?? null,
    strength: adjustingWeather
      ? (selected.strength ?? defaultWeatherStrength)
      : undefined,
    problem: trial?.problem,
  };
}

// Each activation has one identity and deadline shared across every
// viewport. Local snapshots use the same layer order and clock as a Show.
export function usePreviewTrials(scene: Scene, live = false) {
  const foreground = useVisualTrial(scene, live ? null : undefined);
  const [playing, setPlaying] = useState<{
    scene: Scene;
    seq: number;
    layers: { seq: number; cue: VisualCue; startMs: number; endMs: number }[];
  }>();
  if (playing && (live || scene !== playing.scene)) setPlaying(undefined);
  function stopWeather(cue: VisualCue) {
    setPlaying((current) =>
      current && current.layers.some((layer) => layer.cue === cue)
        ? {
            ...current,
            layers: current.layers.filter((layer) => layer.cue !== cue),
          }
        : current,
    );
  }
  function toggle(cue: VisualCue) {
    if (live) return;
    if (!isWeather(cue.kind)) {
      if (foreground.playingCue?.id === cue.id) foreground.stop();
      else void foreground.start(cue);
      return;
    }
    const startMs = Math.floor(performance.now());
    setPlaying((current) => {
      const seq = (current?.seq ?? 0) + 1;
      const active = current?.layers ?? [];
      const layers = active.filter((layer) => layer.cue.kind !== cue.kind);
      if (!active.some((layer) => layer.cue === cue))
        layers.push({ seq, cue, startMs, endMs: startMs + cue.durationMs });
      return { scene, seq, layers };
    });
  }
  const layers = playing?.layers ?? [];
  const weather = layers.map((layer) => layer.cue).reverse();
  const visual = {
    seq: foreground.seq,
    cue: foreground.effect,
    startMs: foreground.startMs,
    endMs:
      foreground.startMs !== undefined && foreground.effect
        ? foreground.startMs + foreground.effect.durationMs
        : undefined,
    weather: { seq: playing?.seq ?? 0, layers },
  };
  return { foreground, toggle, weather, stopWeather, visual };
}
