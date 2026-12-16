import { useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { PublicVisualEffect } from "../../../src-tauri/web/screen-cues.js";
import type { Scene } from "./model";
import {
  defaultWeatherStrength,
  isWeather,
  usesVisualSource,
} from "./visual-cues";

export type TrialEffect = VisualCue | PublicVisualEffect;
type Trial = {
  scene: Scene;
  cue: VisualCue;
  effect?: TrialEffect;
  problem?: string;
};

// Project once for every display size in the preview. An old response must
// not replace another trial, a different draft or a cancelled request.
export function useVisualTrial(scene: Scene, selected?: VisualCue | null) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [trial, setTrial] = useState<Trial>();
  // Keep the running weather effect and its original deadline while the GM
  // adjusts strength. In particular, dragging must not retrigger lightning.
  const adjustingWeather =
    trial &&
    selected &&
    isWeather(selected.kind) &&
    trial.cue.kind === selected.kind &&
    trial.cue.id === selected.id &&
    trial.cue.color === selected.color &&
    trial.cue.flash === selected.flash &&
    trial.cue.durationMs === selected.durationMs &&
    trial.scene.id === scene.id &&
    trial.scene.items === scene.items;
  if (
    trial &&
    !adjustingWeather &&
    (trial.scene !== scene ||
      (selected !== undefined && selected !== trial.cue))
  )
    setTrial(undefined);
  async function start(cue: VisualCue) {
    if (!usesVisualSource(cue.kind)) {
      setTrial({ scene, cue, effect: cue });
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
      setTrial((current) =>
        current === request ? { ...request, effect } : current,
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
    effect: trial?.effect ?? null,
    strength: adjustingWeather
      ? (selected.strength ?? defaultWeatherStrength)
      : undefined,
    problem: trial?.problem,
  };
}

// In Preview, weather has one independent timer per kind beneath the
// foreground. All aspect ratios share the same set of private trials.
export function usePreviewTrials(scene: Scene, live = false) {
  const foreground = useVisualTrial(scene, live ? null : undefined);
  const [playing, setPlaying] = useState<{
    scene: Scene;
    weather: VisualCue[];
  }>();
  if (playing && (live || scene !== playing.scene)) setPlaying(undefined);
  function stopWeather(cue: VisualCue) {
    setPlaying((current) =>
      current && current.weather.includes(cue)
        ? { scene, weather: current.weather.filter((other) => other !== cue) }
        : current,
    );
  }
  function toggle(cue: VisualCue) {
    if (live) return;
    if (!isWeather(cue.kind)) {
      void foreground.start({ ...cue });
      return;
    }
    setPlaying((current) => {
      const active = current?.weather ?? [];
      const weather = active.filter((other) => other.kind !== cue.kind);
      // As on the TV, start a new effect beneath those already playing.
      if (!active.includes(cue)) weather.unshift(cue);
      return { scene, weather };
    });
  }
  return { foreground, toggle, weather: playing?.weather ?? [], stopWeather };
}
