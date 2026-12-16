import { useLayoutEffect, useRef, useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { PublicVisualEffect } from "../../../src-tauri/web/screen-cues.js";
import type { Scene } from "./model";
import { localAtmosphere } from "./effects/recipes";
import {
  defaultWeatherStrength,
  isWeather,
  sameVisualCue,
  visualPreset,
} from "./visual-presets";

export type TrialEffect = VisualCue | PublicVisualEffect;
type Trial = {
  campaignId?: string;
  artVersion?: number;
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
export function useVisualTrial(
  scene: Scene,
  selected?: VisualCue | null,
  artVersion?: number,
) {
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
    (trial.campaignId !== campaignId ||
      trial.artVersion !== artVersion ||
      (!adjustingWeather &&
        (trial.scene !== scene ||
          (selected !== undefined && selected !== trial.cue))))
  )
    setTrial(undefined);
  async function start(cue: VisualCue) {
    const preset = visualPreset(cue.kind);
    if (!preset) return;
    const seq = ++serial.current;
    const local =
      cue.kind === "atmosphere"
        ? localAtmosphere(cue)
        : preset.usesSource
          ? undefined
          : cue;
    if (local) {
      setTrial({
        campaignId,
        artVersion,
        scene,
        cue,
        effect: local,
        seq,
        startMs: Math.floor(performance.now()),
      });
      return;
    }
    const request = { scene, cue, campaignId, artVersion };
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
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [art, setArt] = useState<{
    scene: Scene;
    cue: VisualCue;
    campaignId?: string;
    problem?: string;
  }>();
  const artworkRequest = useRef<symbol | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      artworkRequest.current = undefined;
    },
    [campaignId, live, scene],
  );
  if (art && (live || art.scene !== scene || art.campaignId !== campaignId))
    setArt(undefined);
  const [playing, setPlaying] = useState<{
    scene: Scene;
    seq: number;
    layers: {
      seq: number;
      cue: VisualCue;
      effect: TrialEffect;
      startMs: number;
      endMs: number;
    }[];
  }>();
  if (playing && (live || scene !== playing.scene)) setPlaying(undefined);
  function stopWeather(cue: VisualCue | number) {
    const matches = (layer: { seq: number; cue: VisualCue }) =>
      typeof cue === "number" ? layer.seq === cue : layer.cue === cue;
    setPlaying((current) =>
      current && current.layers.some(matches)
        ? {
            ...current,
            layers: current.layers.filter((layer) => !matches(layer)),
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
    if (cue.kind === "atmosphere") {
      artworkRequest.current = undefined;
      setArt(undefined);
      if (art?.cue === cue && !art.problem) return;
      if (playing?.layers.some((l) => l.cue === cue)) return stopWeather(cue);
      const effect = localAtmosphere(cue);
      if (effect) return startLayer(cue, effect);
      const request = { scene, cue, campaignId };
      const token = Symbol();
      artworkRequest.current = token;
      setArt(request);
      void sceneCommand<{ effect: PublicVisualEffect }>({
        action: "visualPreview",
        campaignId,
        scene,
        cueId: cue.id,
      }).then(
        ({ effect }) => {
          if (artworkRequest.current !== token) return;
          artworkRequest.current = undefined;
          setArt(undefined);
          startLayer(cue, effect);
        },
        (err) =>
          setArt((current) =>
            current === request
              ? { ...request, problem: errorMessage(err) }
              : current,
          ),
      );
      return;
    }
    startLayer(cue, cue);
  }
  function startLayer(cue: VisualCue, effect: TrialEffect) {
    const startMs = Math.floor(performance.now());
    setPlaying((current) => {
      const seq = (current?.seq ?? 0) + 1;
      const active = current?.layers ?? [];
      const layers = active.filter((layer) => layer.cue.kind !== cue.kind);
      if (!active.some((layer) => layer.cue === cue))
        layers.push({
          seq,
          cue,
          effect,
          startMs,
          endMs: startMs + cue.durationMs,
        });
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
    weather: {
      seq: playing?.seq ?? 0,
      layers: layers.map(({ effect, seq, startMs, endMs }) => ({
        cue: effect,
        seq,
        startMs,
        endMs,
      })),
    },
  };
  return { foreground, toggle, weather, stopWeather, visual, art };
}
