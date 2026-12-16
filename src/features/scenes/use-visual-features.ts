import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { VisualCue } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { projectionRetryDelay } from "./editor-layers";
import { anyDetails } from "./map-details";
import { sourceById, type Scene, type Sources } from "./model";
import { highlightLayers } from "./visual-cues";
import { visualPreset } from "./visual-presets";

export type VisualFeature = {
  id: string;
  label: string;
  kind: "pin" | "route" | "territory";
};

// Only the host knows which details are public, unambiguous and in view.
// Invalidate a choice immediately when the map view or artwork changes.
export function useVisualFeatures(
  scene: Scene,
  sources: Sources,
  cue: VisualCue | undefined,
  artVersion: number,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const layer =
    cue && visualPreset(cue.kind)?.family === "highlight"
      ? highlightLayers(scene).find(
          (i) => i.id === cue.layerId && i.sourceId === cue.sourceId,
        )
      : undefined;
  const source = layer && sourceById(sources.map, layer.sourceId);
  const layerId =
    layer && source?.available && anyDetails(layer.annotations)
      ? layer.id
      : undefined;
  const { items, canvas } = scene;
  const request = useMemo(
    () =>
      layerId && {
        campaignId,
        layerId,
        items,
        canvas,
        revision: source?.revision,
        artVersion,
      },
    [campaignId, layerId, items, canvas, source?.revision, artVersion],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    features?: VisualFeature[];
    problem?: string;
  }>();
  const list = useEffectEvent(() =>
    sceneCommand<{ features: VisualFeature[] }>({
      action: "visualFeatures",
      campaignId,
      scene,
      layerId,
    }),
  );
  useEffect(() => {
    if (!request) return;
    let active = true;
    async function read(attempt = 0) {
      try {
        const { features } = await list();
        if (active) setResult({ request, features });
      } catch (error) {
        if (!active) return;
        const problem = errorMessage(error);
        const delay = projectionRetryDelay(problem, attempt);
        if (delay)
          timer = window.setTimeout(() => void read(attempt + 1), delay);
        else setResult({ request, problem });
      }
    }
    // A pan can update the draft every frame. Ask once it settles.
    let timer = window.setTimeout(() => void read(), 100);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [request]);

  if (!layer || !source?.available) return {};
  if (!request)
    return { problem: "Enable pins, routes or territories on this layer." };
  if (result?.request !== request) return { loading: true };
  const { features, problem } = result;
  if (!features?.length)
    return {
      problem: problem ?? "No shared details are visible in this map view.",
    };
  if (cue?.featureId && !features.some((f) => f.id === cue.featureId))
    return {
      features,
      problem: "That detail is no longer visible. Choose another.",
    };
  return { features };
}
