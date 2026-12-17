import { defaultToolColor } from "@/features/table/live-pointer";
import type { VisualCue } from "@/lib/types";
import { cloneAppearance, hasArtwork, recipeProblem } from "./effects/recipes";
import { trackStart } from "./audio/audition-plan";
import { itemId, sourceById, type Scene, type Sources } from "./model";
import { changePreset, visualPreset, visualSettings } from "./visual-presets";

export const maxVisualCues = 12;

// The live buttons normally show only the GM label. Keep generated names
// distinct after a removal or repeated copy without renaming existing cues.
export function nextName(
  existing: VisualCue[],
  source?: string,
  keepName = false,
) {
  const taken = new Set(existing.map((cue) => cue.name.trim().toLowerCase()));
  const base = source?.trim();
  if (keepName && source && base && !taken.has(base.toLowerCase()))
    return source;
  for (let i = base ? 1 : existing.length + 1; ; i++) {
    const suffix = i === 1 ? " (copy)" : ` (copy ${i})`;
    const name = base
      ? Array.from(base)
          .slice(0, 160 - suffix.length)
          .join("") + suffix
      : "Cue " + i;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export function newVisualCue(existing: VisualCue[] = []): VisualCue {
  return changePreset(
    {
      id: itemId(),
      name: nextName(existing),
      color: defaultToolColor,
      durationMs: visualSettings.durationMs.default,
    },
    "focus",
  );
}

export function highlightLayers(scene: Scene) {
  return scene.items.filter(
    (layer) => layer.kind === "map" && layer.sourceId && !layer.hidden,
  );
}

export function cueProblem(cue: VisualCue, scene?: Scene, sources?: Sources) {
  const preset = visualPreset(cue.kind);
  if (!preset) return "Update the GM app to use this visual.";
  const problem = recipeProblem(cue);
  if (problem) return problem;
  if (
    hasArtwork(cue) &&
    sources &&
    !sourceById(sources.image, cue.sourceId)?.available
  )
    return "This artwork is unavailable. Choose an approved transparent PNG.";
  if (Array.from(cue.name).length > 160)
    return "Use up to 160 characters for the GM name.";
  if (!cue.name.trim()) return "Give this cue a GM name.";
  if (/\p{Cc}/u.test(cue.name))
    return "Remove control characters from the GM name.";
  if (
    cue.flash !== undefined &&
    (!preset.flash || typeof cue.flash !== "boolean")
  )
    return "Check the screen flash setting for this visual.";
  const { min, max } = visualSettings.strength;
  if (
    cue.strength !== undefined &&
    (preset.family !== "weather" ||
      !Number.isInteger(cue.strength) ||
      cue.strength < min ||
      cue.strength > max)
  )
    return `Only weather cues support strength. Choose ${min}–${max}%.`;
  if (preset.family === "title") {
    const text = cue.text ?? "";
    if (!text.trim()) return "Enter the title players will see.";
    if (
      text.split("\n").length > 2 ||
      /[\p{Cc}\u2028\u2029]/u.test(text.replaceAll("\n", "")) ||
      Array.from(text).length > 100
    )
      return "Use up to 100 characters on one or two lines.";
  }
  if (cue.kind === "image" || cue.kind === "portrait") {
    if (!cue.sourceId)
      return cue.kind === "image"
        ? "Choose an approved picture."
        : "Choose a shared portrait.";
    if (sources && !sourceById(sources[cue.kind], cue.sourceId)?.available)
      return "This card is unavailable. Choose a new source.";
  }
  if (preset.family === "highlight") {
    if (!cue.layerId || !cue.sourceId) return "Choose a visible map layer.";
    if (
      (scene &&
        !highlightLayers(scene).some(
          (layer) =>
            layer.id === cue.layerId && layer.sourceId === cue.sourceId,
        )) ||
      (sources && !sourceById(sources.map, cue.sourceId)?.available)
    )
      return "This map is unavailable. Choose a visible map layer.";
    if (!cue.featureId) return "Choose a shared map detail.";
  }
}

export function linkableSounds(scene: Scene) {
  return (scene.tracks ?? []).filter(
    (track) =>
      !track.video &&
      !track.delayMs &&
      !track.cueEvent &&
      // Cues groups play once even if a Together loop setting is retained.
      // A legacy ungrouped manual track keeps its authored loop instead.
      (!track.loop || !!track.groupId) &&
      trackStart(scene, track) === "manual",
  );
}

// Imports leave group membership, linked tracks and automatic triggers
// behind. The destination chooses its own group.
export function copyVisualCue(
  cue: VisualCue,
  mode: "duplicate" | "import" = "duplicate",
  existing: VisualCue[] = [],
  destination?: Scene,
): VisualCue {
  const useSource = mode === "duplicate";
  const importingHighlight =
    !useSource && visualPreset(cue.kind)?.family === "highlight";
  // Layer IDs belong to one scene. Only keep a feature link when exactly
  // one visible layer in the destination shows the same map.
  const maps =
    importingHighlight && destination
      ? highlightLayers(destination).filter(
          (item) => item.sourceId === cue.sourceId,
        )
      : [];
  return {
    ...cloneAppearance(cue),
    ...(importingHighlight &&
      (maps.length === 1
        ? { layerId: maps[0]!.id }
        : { layerId: undefined, sourceId: undefined, featureId: undefined })),
    id: itemId(),
    name: nextName(existing, cue.name, mode === "import"),
    groupId: useSource ? cue.groupId : destination?.visualCueGroups?.at(-1)?.id,
    trackId: useSource ? cue.trackId : undefined,
    cueEvent: undefined,
  };
}
