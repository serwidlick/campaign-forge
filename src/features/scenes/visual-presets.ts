import catalogue from "../../../src-tauri/visual-presets.json";
import type { VisualCue } from "@/lib/types";
import { defaultToolColor } from "@/features/table/live-pointer";
import type { Library } from "./model";

type Families = typeof catalogue.families;
export type VisualFamily = keyof Families;
export type VisualKind = {
  [Family in VisualFamily]: keyof Families[Family];
}[VisualFamily];

export const visualSettings = catalogue.settings;
export const defaultWeatherStrength = visualSettings.strength.default;
export const weatherSettingsVersion = visualSettings.weatherSettingsVersion;
export const latestVisualVersion = 8;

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

// Compare every saved setting, including optional fields added by new effects.
// Rust can omit an unset value or return null. Coordinates are value tuples.
export function sameVisualCue(a: VisualCue, b: VisualCue) {
  if (a === b) return true;
  const keys = new Set([
    ...Object.keys(a),
    ...Object.keys(b),
  ] as (keyof VisualCue)[]);
  for (const key of keys) {
    const x = a[key] ?? null;
    const y = b[key] ?? null;
    if (x === y) continue;
    if (
      Array.isArray(x) &&
      Array.isArray(y) &&
      x.length === y.length &&
      x.every((n, i) => n === y[i])
    )
      continue;
    return false;
  }
  return true;
}

export function visualCueVersion({ kind, strength, flash }: VisualCue) {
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
  return library.visualCuesV4 && version >= 8 ? 8 : weatherSettingsVersion;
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
    // Water in the usual amber looks like mud. Start each preset in its own
    // colour, but keep one the GM has chosen.
    color: startingColors.has(color) ? preset.color : color,
    durationMs,
    trackId,
    kind,
    cueEvent: preset.usesSource ? undefined : cueEvent,
    ...defaults[preset.family](),
  };
}
