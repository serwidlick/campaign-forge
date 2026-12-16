import { defaultToolColor } from "@/features/table/live-pointer";
import type { VisualCue } from "@/lib/types";
import { trackStart } from "./audio/audition-plan";
import { itemId, type Scene } from "./model";

export const maxVisualCues = 12;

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
  }
}

export function cueProblem(cue: VisualCue) {
  if (!cue.name.trim()) return "Give this cue a GM name.";
  if (/\p{Cc}/u.test(cue.name))
    return "Remove control characters from the GM name.";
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
): VisualCue {
  const useSource = mode === "duplicate";
  return {
    ...cue,
    id: itemId(),
    name: nextName(existing, cue.name, mode === "import"),
    trackId: useSource ? cue.trackId : undefined,
    cueEvent: undefined,
  };
}
