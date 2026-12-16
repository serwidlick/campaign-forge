import type {
  EffectDrawing,
  EffectLayer,
  EffectRecipe,
  VisualCue,
} from "@/lib/types";
import type { PublicVisualEffect } from "../../../../src-tauri/web/screen-cues.js";
import { validRecipe } from "../../../../src-tauri/web/screen-recipes.js";
import catalogue from "../../../../src-tauri/visual-presets.json";
import { itemId } from "../scene-id";

export function newLayer(renderer: EffectLayer["renderer"]): EffectLayer {
  const id = itemId();
  const { strength, recipe } = catalogue.settings;
  if (renderer === "particles")
    return {
      id,
      renderer,
      shape: "flake",
      motion: "fall",
      drift: recipe.drift.default,
      density: strength.default,
      size: strength.default,
      speed: strength.default,
    };
  if (renderer === "artwork")
    return { id, renderer, opacity: strength.default };
  return {
    id,
    renderer,
    opacity: strength.default,
    color: renderer === "vignette" ? "#091022" : "#c5d3d9",
  };
}

export function recipeFor(layers: EffectLayer[]): EffectRecipe {
  return {
    version: layers.some((l) => l.renderer === "artwork")
      ? 3
      : layers.length === 1 && layers[0]?.renderer === "particles"
        ? 1
        : 2,
    layers,
  };
}

export function hasArtwork(cue: Pick<VisualCue, "recipe">) {
  return !!cue.recipe?.layers.some((l) => l.renderer === "artwork");
}

export function editLayers(cue: VisualCue, layers: EffectLayer[]): VisualCue {
  const recipe = recipeFor(layers);
  return {
    ...cue,
    recipe,
    sourceId: hasArtwork({ recipe }) ? cue.sourceId : undefined,
  };
}

export function recipeProblem(cue: VisualCue) {
  if (cue.kind !== "atmosphere")
    return cue.recipe ? "Remove the incompatible effect layers." : undefined;
  if (cue.cueEvent) return "Use a manual trigger for this atmosphere.";
  if (!validRecipe(cue.recipe, catalogue.settings, true))
    return "Check the layer settings and keep at least one layer visible.";
  if (hasArtwork(cue) && !cue.sourceId)
    return "Choose an approved transparent PNG.";
}

// Private previews can render ordinary particles without a round trip.
// Only the host may supply a rendition for a visible artwork layer.
export function localAtmosphere(
  cue: VisualCue,
): PublicVisualEffect | undefined {
  if (!cue.recipe || recipeProblem(cue)) return;
  const layers: EffectDrawing[] = [];
  for (const { id, hidden, ...drawing } of cue.recipe.layers) {
    if (!id || hidden) continue;
    if (drawing.renderer === "artwork") return;
    layers.push(drawing);
  }
  const { color, strength, durationMs } = cue;
  return {
    kind: "atmosphere",
    color,
    strength,
    durationMs,
    recipe: { version: cue.recipe.version, layers },
  };
}

export function cloneAppearance(cue: VisualCue): VisualCue {
  return {
    ...cue,
    ...(cue.center && { center: [...cue.center] as [number, number] }),
    ...(cue.recipe && {
      recipe: {
        ...cue.recipe,
        layers: cue.recipe.layers.map((layer) => ({ ...layer })),
      },
    }),
  };
}
