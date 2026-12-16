import { useMemo } from "react";
import { Play, Square } from "lucide-react";
import { Button } from "@/components/Button";
import type { VisualCue } from "@/lib/types";
import type { Scene } from "../model";
import { Effect, PlaceFocus, VisualCueTrial } from "../VisualCueTrial";
import { useVisualTrial } from "../use-visual-trial";
import { visualPreset } from "../visual-presets";
import { localAtmosphere } from "./recipes";
import { swatchesFor } from "./catalogue";
import { EffectStill } from "./EffectStill";

export function EffectPreview({
  cue,
  scene,
  artVersion,
  backdrop,
  ready,
  placing,
  place,
}: {
  cue: VisualCue;
  scene: Scene;
  artVersion: number;
  backdrop?: string;
  ready: boolean;
  placing: boolean;
  place: (center: [number, number]) => void;
}) {
  const trial = useVisualTrial(
    scene,
    ready && !placing ? cue : null,
    artVersion,
  );
  const sample = useMemo(
    () =>
      cue.recipe
        ? localAtmosphere(cue)
        : visualPreset(cue.kind)?.usesSource
          ? undefined
          : cue,
    [cue],
  );
  const actual = !!(backdrop && (placing || trial.effect));
  const ratio = scene.canvas[0] / scene.canvas[1];
  return (
    <div className="z-10 space-y-2 bg-ink-900 [@media(min-height:760px)_and_(min-width:820px)]:sticky [@media(min-height:760px)_and_(min-width:820px)]:-top-4 [@media(min-height:760px)_and_(min-width:820px)]:-mt-4 [@media(min-height:760px)_and_(min-width:820px)]:pt-4 [@media(min-height:760px)_and_(min-width:820px)]:pb-2">
      <div className="relative mx-auto flex h-[clamp(7rem,21dvh,13rem)] items-center justify-center overflow-hidden rounded-lg border border-ink-700/70 bg-black">
        <div
          className="relative overflow-hidden"
          style={{
            aspectRatio: String(ratio),
            width: "100%",
            maxWidth: "calc(clamp(7rem,21dvh,13rem) * " + ratio + ")",
          }}
        >
          {actual ? (
            <img
              alt=""
              className="absolute size-full object-contain"
              src={"data:image/png;base64," + backdrop}
            />
          ) : (
            <EffectStill
              kind={(!sample || !ready) && !trial.effect ? cue.kind : undefined}
              color={cue.color}
              swatches={swatchesFor(cue)}
            />
          )}
          {placing ? (
            <PlaceFocus cue={cue} onPlace={place} />
          ) : trial.effect ? (
            <VisualCueTrial
              cue={trial.effect}
              onFinish={trial.stop}
              strength={trial.strength}
            />
          ) : (
            sample && ready && <Effect cue={sample} guide />
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-ink-400">
          {actual ? "Current scene" : "Sample artwork"} · Private & silent
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-8 shrink-0 border border-ink-600"
          disabled={placing || !ready}
          onClick={() => (trial.active ? trial.stop() : void trial.start(cue))}
        >
          {trial.active ? <Square size={13} /> : <Play size={13} />}
          {trial.active ? "Stop trial" : "Try here"}
        </Button>
      </div>
      {trial.problem && (
        <p className="text-xs text-amber-200" role="alert">
          {trial.problem}
        </p>
      )}
    </div>
  );
}
