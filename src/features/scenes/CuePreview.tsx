import { Eye, Square } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { PublicVisualEffect } from "../../../src-tauri/web/screen-cues.js";
import { EffectStill } from "./effects/EffectStill";
import { useEffectBackdrop } from "./effects/use-effect-library";
import { localAtmosphere } from "./effects/recipes";
import type { Scene } from "./model";
import { choice } from "./scene-style";
import type { TrialEffect } from "./use-visual-trial";
import { VisualCueTrial } from "./VisualCueTrial";
import {
  defaultWeatherStrength,
  isWeather,
  visualPreset,
} from "./visual-presets";

export type CueTrial = {
  scene: Scene;
  artVersion: number;
  id: string;
  name: string;
  cues: VisualCue[];
};

async function project(
  campaignId: string | undefined,
  scene: Scene,
  cue: VisualCue,
): Promise<TrialEffect> {
  if (cue.kind === "atmosphere") {
    const local = localAtmosphere(cue);
    if (local) return local;
  } else if (!visualPreset(cue.kind)?.usesSource) return cue;
  const { effect } = await sceneCommand<{ effect: PublicVisualEffect }>({
    action: "visualPreview",
    campaignId,
    scene,
    cueId: cue.id,
  });
  return effect;
}

// Do not start a partial trial while a map feature or artwork is still
// being approved. Mount all layers on the same frame, then expire each once.
export function CuePreview({
  scene,
  artVersion,
  trial,
  stop,
  children,
}: {
  scene: Scene;
  artVersion: number;
  trial?: CueTrial;
  stop: () => void;
  children: ReactNode;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const backdrop = useEffectBackdrop(
    trial?.scene ?? scene,
    campaignId,
    artVersion,
  );
  const [play, setPlay] = useState<{
    trial: CueTrial;
    effects?: { id: string; effect: TrialEffect }[];
    error?: string;
  }>();
  useEffect(() => {
    if (!trial) return;
    let disposed = false;
    // The display prepends each weather layer and appends foreground.
    const ordered = [
      ...trial.cues.filter((c) => isWeather(c.kind)).reverse(),
      ...trial.cues.filter((c) => !isWeather(c.kind)),
    ];
    void Promise.all(
      ordered.map(async (c) => ({
        id: c.id,
        effect: await project(campaignId, trial.scene, c),
      })),
    ).then(
      (effects) => {
        if (!disposed) setPlay({ trial, effects });
      },
      (err) => {
        if (!disposed) setPlay({ trial, error: errorMessage(err) });
      },
    );
    return () => {
      disposed = true;
    };
  }, [trial, campaignId]);
  const current = play?.trial === trial ? play : undefined;
  const ratio = scene.canvas[0] / scene.canvas[1];
  return (
    <div className="space-y-2 bg-ink-900 p-3 pb-1">
      <div className="flex justify-center overflow-hidden rounded-lg border border-ink-700/70 bg-black">
        <div
          aria-label="Cue preview"
          className="relative w-full overflow-hidden"
          style={{
            aspectRatio: String(ratio),
            maxWidth: "calc(25dvh * " + ratio + ")",
          }}
        >
          {backdrop ? (
            <img
              className="absolute size-full object-contain"
              alt=""
              src={"data:image/png;base64," + backdrop}
            />
          ) : (
            <EffectStill />
          )}
          {current?.effects?.map(({ id, effect }) => (
            <VisualCueTrial
              key={id}
              strength={
                isWeather(effect.kind)
                  ? (scene.visualCues?.find((c) => c.id === id)?.strength ??
                    defaultWeatherStrength)
                  : undefined
              }
              cue={effect}
              onFinish={() => {
                // Equal deadlines may expire in one React batch.
                if (
                  current.effects?.every(
                    (c) => c.effect.durationMs <= effect.durationMs,
                  )
                )
                  stop();
                else
                  setPlay((p) =>
                    p?.trial === trial && p
                      ? {
                          ...p,
                          effects: p.effects?.filter((c) => c.id !== id),
                        }
                      : p,
                  );
              }}
            />
          ))}
          {children}
        </div>
      </div>
      <div className="flex min-h-7 items-center gap-2 text-xs text-ink-300">
        <Eye size={14} aria-hidden className="shrink-0" />
        <span className="truncate">
          {trial
            ? trial.name + " · Private & silent"
            : (backdrop ? "Current scene" : "Sample artwork") +
              " · Private preview"}
        </span>
        {trial && (
          <button className={choice + " ml-auto"} onClick={stop}>
            <Square size={12} />
            Stop
          </button>
        )}
      </div>
      {current?.error && (
        <p role="alert" className="text-amber-300">
          {current.error}
        </p>
      )}
    </div>
  );
}
