import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue, VisualCueGroup } from "@/lib/types";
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
};

// Every trial uses the same projection. Only the host may resolve cards,
// shared map details and artwork, even for the private GM preview.
export function projectTrial(
  campaignId: string | undefined,
  scene: Scene,
  cue: VisualCue,
): TrialEffect | Promise<TrialEffect> {
  const preset = visualPreset(cue.kind);
  if (!preset) return Promise.reject(new Error("Unknown visual effect."));
  const local =
    cue.kind === "atmosphere"
      ? localAtmosphere(cue)
      : preset.usesSource
        ? undefined
        : cue;
  if (local) return local;
  return sceneCommand<{ effect: PublicVisualEffect }>({
    action: "visualPreview",
    campaignId,
    scene,
    cueId: cue.id,
  }).then(({ effect }) => effect);
}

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
    const request = { scene, cue, campaignId, artVersion };
    try {
      const result = projectTrial(campaignId, scene, cue);
      if (!(result instanceof Promise)) {
        setTrial({ ...request, effect: result });
        return;
      }
      setTrial(request);
      const effect = await result;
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
    playingCue: trial?.effect ? trial.cue : undefined,
    effect: trial?.effect ?? null,
    strength: adjustingWeather
      ? (selected.strength ?? defaultWeatherStrength)
      : undefined,
    problem: trial?.problem,
  };
}

type PreviewEntry = {
  cue: VisualCue;
  seq: number;
  effect: TrialEffect;
  startMs: number;
  endMs: number;
  // Ownership belongs to a play. A solo restart leaves the saved group.
  groupId?: string;
};

type Request = {
  cues: VisualCue[];
  groupId?: string;
};

type Stack = {
  scene: Scene;
  campaignId?: string;
  artVersion?: number;
  seq: number;
  active: PreviewEntry[];
  pending: Request[];
  failures: Map<string, string>;
};

function sameRehearsal(start: Scene, scene: Scene) {
  return (
    start === scene ||
    (start.id === scene.id &&
      start.items === scene.items &&
      start.canvas === scene.canvas &&
      start.tracks === scene.tracks &&
      start.visualCueGroups === scene.visualCueGroups &&
      start.visualCues?.length === scene.visualCues?.length &&
      start.visualCues?.every((cue, i) => {
        const current = scene.visualCues?.[i];
        return (
          cue === current ||
          (!!current && isWeather(cue.kind) && sameWeatherTrial(cue, current))
        );
      }))
  );
}

function includes({ cues }: Request, cue: VisualCue) {
  return cues.some((c) => c.id === cue.id);
}

function withFailure(stack: Stack, cue: VisualCue, message: string) {
  return new Map(stack.failures).set(cue.id, cue.name + " · " + message);
}

// Both rehearsal surfaces share a clock, source checks and ownership rules.
// Only private Preview opts into linked sound, and only on solo starts.
export function usePreviewTrials(
  scene: Scene,
  disabled = false,
  artVersion?: number,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const empty = (seq: number): Stack => ({
    scene,
    campaignId,
    artVersion,
    seq,
    active: [],
    pending: [],
    failures: new Map(),
  });
  const [stack, setStack] = useState(() => empty(0));
  const running = !!(stack.active.length || stack.pending.length);
  if (
    !sameRehearsal(stack.scene, scene) ||
    campaignId !== stack.campaignId ||
    artVersion !== stack.artVersion ||
    (disabled && (running || stack.failures.size))
  )
    setStack(empty(stack.seq + 1));

  // Serialise the members of a request to respect the host render limit.
  // After cancellation, do not ask for any of its remaining sources.
  const preparing = useRef(new Set<Request>());
  useLayoutEffect(() => {
    for (const request of preparing.current)
      if (!stack.pending.includes(request)) preparing.current.delete(request);
  }, [stack.pending]);
  useLayoutEffect(() => {
    const requests = preparing.current;
    return () => requests.clear();
  }, []);

  // One expiry per play, independent of the number of preview aspect ratios.
  useEffect(() => {
    if (!stack.active.length) return;
    const first = Math.min(...stack.active.map((a) => a.endMs));
    const timer = setTimeout(
      () => {
        const due = Math.max(first, performance.now() + 1);
        setStack((s) => ({
          ...s,
          seq: s.seq + 1,
          active: s.active.filter((a) => a.endMs > due),
        }));
      },
      Math.max(1, Math.ceil(first - performance.now())),
    );
    return () => clearTimeout(timer);
  }, [stack.active]);

  function stop(seq: number, message?: string) {
    setStack((s) => {
      const play = s.active.find((a) => a.seq === seq);
      if (!play) return s;
      return {
        ...s,
        seq: s.seq + 1,
        active: s.active.filter((a) => a !== play),
        failures: message ? withFailure(s, play.cue, message) : s.failures,
      };
    });
  }
  function failed(seq: number) {
    stop(seq, "Couldn't draw this effect. Check its settings and try again.");
  }
  async function prepare(request: Request) {
    preparing.current.add(request);
    setStack((s) => {
      const failures = new Map(s.failures);
      for (const cue of request.cues) failures.delete(cue.id);
      return {
        ...s,
        failures,
        pending: [
          ...s.pending.filter(
            (entry) => !entry.cues.some((cue) => includes(request, cue)),
          ),
          request,
        ],
      };
    });
    const effects: { cue: VisualCue; effect: TrialEffect }[] = [];
    for (const cue of request.cues) {
      try {
        const result = projectTrial(campaignId, scene, cue);
        const effect = result instanceof Promise ? await result : result;
        if (!preparing.current.has(request)) return;
        effects.push({ cue, effect });
      } catch (error) {
        setStack((s) =>
          s.pending.includes(request)
            ? {
                ...s,
                pending: s.pending.filter((entry) => entry !== request),
                failures: withFailure(s, cue, errorMessage(error)),
              }
            : s,
        );
        return;
      }
    }
    const startMs = Math.floor(performance.now());
    setStack((s) => {
      if (!s.pending.includes(request)) return s;
      const active = s.active.filter((a) => !includes(request, a.cue));
      let seq = s.seq;
      for (const { cue, effect } of effects)
        active.push({
          cue,
          effect,
          seq: ++seq,
          startMs,
          endMs: startMs + cue.durationMs,
          groupId: request.groupId,
        });
      return {
        ...s,
        seq,
        active,
        pending: s.pending.filter((entry) => entry !== request),
      };
    });
  }
  function playing(cue: VisualCue) {
    return (
      stack.active.some((a) => a.cue.id === cue.id) ||
      stack.pending.some((entry) => includes(entry, cue))
    );
  }
  function playingGroup(group: VisualCueGroup) {
    return (
      stack.active.some((a) => a.groupId === group.id) ||
      stack.pending.some((entry) => entry.groupId === group.id)
    );
  }
  function toggle(cue: VisualCue) {
    if (!playing(cue)) {
      void prepare({ cues: [cue] });
      return;
    }
    const play = stack.active.find((a) => a.cue.id === cue.id);
    if (play) stop(play.seq);
    // An incomplete group must never start with a missing member.
    const request = stack.pending.find((entry) => includes(entry, cue));
    if (request)
      setStack((s) => ({
        ...s,
        pending: s.pending.filter((entry) => entry !== request),
      }));
  }
  function toggleGroup(group: VisualCueGroup) {
    if (group.mode !== "together") return;
    if (!playingGroup(group)) {
      const cues = scene.visualCues?.filter((c) => c.groupId === group.id);
      if (cues?.length) void prepare({ cues, groupId: group.id });
      return;
    }
    setStack((s) => ({
      ...s,
      seq: s.seq + 1,
      active: s.active.filter((a) => a.groupId !== group.id),
      pending: s.pending.filter((entry) => entry.groupId !== group.id),
    }));
  }
  const visual = {
    seq: stack.seq,
    layers: stack.active.map(({ cue, effect, seq, startMs, endMs }) => ({
      cue: isWeather(cue.kind)
        ? {
            ...effect,
            strength:
              scene.visualCues?.find((c) => c.id === cue.id)?.strength ??
              defaultWeatherStrength,
          }
        : effect,
      seq,
      startMs,
      endMs,
    })),
  };
  return {
    ...stack,
    visual,
    running,
    problem: [...stack.failures.values()].join("\n") || undefined,
    playing,
    playingGroup,
    toggle,
    toggleGroup,
    stop,
    failed,
    stopAll: () => setStack((s) => empty(s.seq + 1)),
  };
}

export type PreviewTrials = ReturnType<typeof usePreviewTrials>;
