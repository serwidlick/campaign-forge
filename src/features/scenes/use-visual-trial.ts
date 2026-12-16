import { useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import type { PublicVisualEffect } from "../../../src-tauri/web/screen-cues.js";
import type { Scene } from "./model";
import { usesVisualSource } from "./visual-cues";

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
  if (
    trial &&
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
    problem: trial?.problem,
  };
}
