import catalogue from "../../../src-tauri/visual-presets.json";
import type { VisualCue } from "@/lib/types";
import { defaultToolColor } from "@/features/table/live-pointer";
import { newLayer, recipeFor } from "./effects/recipes";
import type { Library } from "./model";

type Families = typeof catalogue.families;
export type VisualFamily = keyof Families;
export type VisualKind = {
  [Family in VisualFamily]: keyof Families[Family];
}[VisualFamily];

export const visualSettings = catalogue.settings;
export const defaultWeatherStrength = visualSettings.strength.default;
export const weatherSettingsVersion = visualSettings.weatherSettingsVersion;
export const latestVisualVersion = 8 + visualSettings.recipe.levels;

// Each factory owns its mutable values. Omit strength for legacy weather
// so opening a scene doesn't upgrade it or change display compatibility.
const defaults = {
  focus: () => ({ center: [0.5, 0.5], radius: visualSettings.radius.default }),
  title: () => ({ text: "", placement: "bottom" }),
  edge: () => ({ icon: "bell" }),
  highlight: () => ({ radius: visualSettings.radius.default }),
  card: () => ({ placement: "middle" }),
  weather: () => ({}),
} satisfies Record<VisualFamily, () => Partial<VisualCue>>;

// Keep catalogue order for the editor, and resolve saved IDs independently
// of that order when loading a scene or receiving live updates.
export const visualPresets = (
  Object.keys(catalogue.families) as VisualFamily[]
).flatMap((family) => {
  const entries: Record<
    string,
    { label: string; version: number; flash?: boolean; color?: string }
  > = catalogue.families[family];
  return Object.entries(entries).map(([kind, entry]) => ({
    kind: kind as VisualKind,
    family,
    label: entry.label,
    version: entry.version,
    flash: entry.flash === true,
    color: entry.color ?? defaultToolColor,
    usesSource: family === "card" || family === "highlight",
  }));
});
const byKind = new Map(visualPresets.map((preset) => [preset.kind, preset]));

const startingColors = new Set(visualPresets.map((preset) => preset.color));

export function visualPreset(kind: VisualKind) {
  return byKind.get(kind);
}

export function isWeather(kind: VisualKind) {
  return visualPreset(kind)?.family === "weather";
}

export function effectSlot(kind: VisualKind) {
  if (!isWeather(kind)) return "Foreground";
  return kind === "mist" ? "Mist" : (visualPreset(kind)?.label ?? "Weather");
}

export function replacing(cue: VisualCue, active: VisualCue[]) {
  return active.find(
    (other) =>
      other.id !== cue.id && effectSlot(other.kind) === effectSlot(cue.kind),
  )?.name;
}

// Compare every saved setting, including optional fields added by new effects.
// Rust can omit an unset value or return null. Coordinates are value tuples.
export function sameVisualCue(a: VisualCue, b: VisualCue) {
  return equalSetting(a, b);
}

function equalSetting(a: unknown, b: unknown): boolean {
  if ((a ?? null) === (b ?? null)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => equalSetting(value, b[i]))
    );
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys)
    if (!equalSetting(Reflect.get(a, key), Reflect.get(b, key))) return false;
  return true;
}

export function visualCueVersion({ kind, strength, flash, recipe }: VisualCue) {
  if (kind === "atmosphere" && recipe) return 8 + recipe.version;
  // Unknown cues must stay unavailable without introducing a non-finite
  // scene version that would serialize as null.
  const version = visualPreset(kind)?.version ?? latestVisualVersion + 1;
  return strength === undefined && flash === undefined
    ? version
    : Math.max(weatherSettingsVersion, version);
}

export function editorVisualVersion(library: Library) {
  const version = library.sceneVersion ?? 1;
  if (!library.visualCuesV1 || version < 5) return 0;
  if (!library.visualCuesV2 || version < 6) return 5;
  if (!library.visualCuesV3 || version < weatherSettingsVersion) return 6;
  if (!library.visualCuesV4 || version < 8) return weatherSettingsVersion;
  return Math.min(latestVisualVersion, version, 8 + (library.recipeLevel ?? 0));
}

// Start with the shared settings only. A preset switch must never carry
// private labels into player text or leave a stale map, image or option.
export function changePreset(
  cue: Omit<VisualCue, "kind">,
  kind: VisualKind,
): VisualCue {
  const preset = visualPreset(kind);
  if (!preset) throw new Error("Unknown visual preset.");
  const { id, name, color, durationMs, trackId, cueEvent } = cue;
  return {
    id,
    name,
    ...(cue.groupId && { groupId: cue.groupId }),
    // Water in the usual amber looks like mud. Start each preset in its own
    // colour, but keep one the GM has chosen.
    color: startingColors.has(color) ? preset.color : color,
    durationMs,
    trackId,
    kind,
    cueEvent: preset.usesSource || kind === "atmosphere" ? undefined : cueEvent,
    ...(kind === "atmosphere" && {
      recipe: recipeFor([newLayer("particles")]),
    }),
    ...defaults[preset.family](),
  };
}
