import { defaultToolColor } from "@/features/table/live-pointer";
import type { VisualCue } from "@/lib/types";
import { trackStart } from "./audio/audition-plan";
import { itemId, sourceById, type Scene, type Sources } from "./model";

export const maxVisualCues = 12;

export const defaultWeatherStrength = 50;
export const weatherLabels = {
  rain: "Rain",
  mist: "Mist / fog",
  thunder: "Thunder",
} as const;

export function isWeather(
  kind: VisualCue["kind"],
): kind is keyof typeof weatherLabels {
  return Object.hasOwn(weatherLabels, kind);
}

// These presets must be resolved against the current public projection
// before every trial or delivery. They can only be triggered manually.
export function usesVisualSource(kind: VisualCue["kind"]) {
  return kind === "image" || kind === "portrait" || kind === "highlight";
}

// The live buttons normally show only the GM label. Keep generated names
// distinct after a removal or repeated copy without renaming existing cues.
function nextName(existing: VisualCue[], source?: string, keepName = false) {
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
      durationMs: 4000,
    },
    "focus",
  );
}

// Switching presets drops the previous public content. In particular a
// title always starts empty, independent of the private button label.
export function changePreset(
  cue: Omit<VisualCue, "kind">,
  kind: VisualCue["kind"],
): VisualCue {
  const { id, name, color, durationMs, trackId, cueEvent } = cue;
  const common = { id, name, color, durationMs, trackId, cueEvent };
  switch (kind) {
    case "title":
      return { ...common, kind, text: "", placement: "bottom" };
    case "focus":
      return { ...common, kind, center: [0.5, 0.5], radius: 0.12 };
    case "edge":
      return { ...common, kind, icon: "bell" };
    case "image":
    case "portrait":
      return { ...common, kind, cueEvent: undefined, placement: "middle" };
    case "highlight":
      return { ...common, kind, cueEvent: undefined, radius: 0.12 };
    case "rain":
    case "mist":
    case "thunder":
      return { ...common, kind };
  }
}

export function highlightLayers(scene: Scene) {
  return scene.items.filter(
    (layer) => layer.kind === "map" && layer.sourceId && !layer.hidden,
  );
}

export function cueProblem(cue: VisualCue, scene?: Scene, sources?: Sources) {
  if (!cue.name.trim()) return "Give this cue a GM name.";
  if (/\p{Cc}/u.test(cue.name))
    return "Remove control characters from the GM name.";
  if (
    cue.flash !== undefined &&
    (cue.kind !== "thunder" || typeof cue.flash !== "boolean")
  )
    return "Only thunder supports a screen flash.";
  if (
    cue.strength !== undefined &&
    (!isWeather(cue.kind) ||
      !Number.isInteger(cue.strength) ||
      cue.strength < 1 ||
      cue.strength > 100)
  )
    return "Only weather cues support strength. Choose 1–100%.";
  if (cue.kind === "title") {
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
  if (cue.kind === "highlight") {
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

// Reusing a visual elsewhere never sends a source-scene track ID or
// installs an automatic trigger on the destination.
export function copyVisualCue(
  cue: VisualCue,
  mode: "duplicate" | "import" = "duplicate",
  existing: VisualCue[] = [],
  destination?: Scene,
): VisualCue {
  const useSource = mode === "duplicate";
  // Layer IDs belong to one scene. Only keep a feature link when exactly
  // one visible layer in the destination shows the same map.
  const maps =
    !useSource && destination && cue.kind === "highlight"
      ? highlightLayers(destination).filter(
          (item) => item.sourceId === cue.sourceId,
        )
      : [];
  return {
    ...cue,
    ...(!useSource &&
      cue.kind === "highlight" &&
      (maps.length === 1
        ? { layerId: maps[0]!.id }
        : { layerId: undefined, sourceId: undefined, featureId: undefined })),
    id: itemId(),
    name: nextName(existing, cue.name, mode === "import"),
    trackId: useSource ? cue.trackId : undefined,
    cueEvent: undefined,
  };
}
