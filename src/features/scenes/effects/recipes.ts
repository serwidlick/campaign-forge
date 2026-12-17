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

export const drawingNames: Record<EffectLayer["renderer"], string> = {
  particles: "Particles",
  mist: "Mist",
  vignette: "Vignette",
  artwork: "Artwork",
};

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

// For a single drawing its own tint and the effect colour are one control.
// Keep separate tints in saved effects that contain multiple drawings.
export function effectColour(cue: VisualCue) {
  const drawings = cue.recipe?.layers;
  if (drawings?.length !== 1) return cue.color;
  const [drawing] = drawings;
  if (drawing?.renderer === "artwork") return;
  return drawing?.color ?? cue.color;
}

export function tintEffect(cue: VisualCue, color: string) {
  const drawings = cue.recipe?.layers;
  if (drawings?.length === 1 && drawings[0]?.color)
    return editLayers({ ...cue, color }, [
      { ...drawings[0], color: undefined },
    ]);
  return { ...cue, color };
}

export function recipeProblem(cue: VisualCue) {
  if (cue.kind !== "atmosphere")
    return cue.recipe
      ? "Choose an effect that supports these settings."
      : undefined;
  if (cue.cueEvent) return "Use a manual trigger for this atmosphere.";
  if (!validRecipe(cue.recipe, catalogue.settings, true))
    return "Check the appearance settings and keep at least one part visible.";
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
