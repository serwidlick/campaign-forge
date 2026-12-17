import type { VisualCue, VisualCueGroup } from "@/lib/types";
import type { ListDrop } from "@/components/use-list-drag";
import { itemId, type Scene } from "./model";
import { effectSlot, visualSettings } from "./visual-presets";
import { maxVisualCues, nextName } from "./visual-cues";
import { recipeFor, recipeProblem } from "./effects/recipes";

export const maxCueGroups = 12;

export function visualGroupProblem(cues: Pick<VisualCue, "name" | "kind">[]) {
  const slots = new Map<string, string>();
  for (const cue of cues) {
    const slot = effectSlot(cue.kind);
    const previous = slots.get(slot);
    if (previous !== undefined)
      return (
        previous +
        " and " +
        cue.name +
        " share the " +
        slot +
        " slot. Move one or choose Individual."
      );
    slots.set(slot, cue.name);
  }
}

// Before grouping, the original array is an implicit Individual group.
// Neither opening the tab nor reordering that array upgrades a scene.
export function members(scene: Scene, groupId?: string) {
  return (scene.visualCues ?? []).filter((c) => c.groupId === groupId);
}

function namedGroup(
  groups: VisualCueGroup[],
  name: string,
  mode: VisualCueGroup["mode"],
) {
  let candidate = name;
  for (
    let n = 2;
    groups.some((g) => g.name.trim().toLowerCase() === candidate.toLowerCase());
    n++
  )
    candidate = name + " " + n;
  return { id: itemId(), name: candidate, mode };
}

export function addVisualGroup(scene: Scene) {
  const visualCueGroups = [...(scene.visualCueGroups ?? [])];
  if (visualCueGroups.length >= maxCueGroups) return;
  let visualCues = scene.visualCues ?? [];
  if (!visualCueGroups.length && visualCues.length) {
    const first = namedGroup([], "Single cues", "individual");
    visualCueGroups.push(first);
    visualCues = visualCues.map((c) => ({ ...c, groupId: first.id }));
  }
  visualCueGroups.push(namedGroup(visualCueGroups, "New group", "together"));
  return { visualCueGroups, visualCues };
}

export function moveVisualGroup(scene: Scene, id: string, to: number) {
  const groups = [...(scene.visualCueGroups ?? [])];
  const from = groups.findIndex((g) => g.id === id);
  if (from < 0 || to < 0 || to >= groups.length || to === from) return;
  const [group] = groups.splice(from, 1);
  groups.splice(to, 0, group!);
  return {
    visualCueGroups: groups,
    visualCues: groups.flatMap((g) => members(scene, g.id)),
  };
}

// Both moving an existing cue and dropping a new effect use the same
// insertion point. A missing row or group means the drag has gone stale.
export function placeVisualCue(
  scene: Scene,
  entry: string | VisualCue,
  target: ListDrop,
) {
  const cues = scene.visualCues ?? [];
  const groups = scene.visualCueGroups ?? [];
  const adding = typeof entry !== "string";
  const cue = adding ? entry : cues.find((c) => c.id === entry);
  if (
    !cue ||
    (adding &&
      (cues.length >= maxVisualCues || cues.some((c) => c.id === cue.id)))
  )
    return;
  const { groupId, anchorId, edge } = target;
  if (
    groups.length
      ? !groups.some((g) => g.id === groupId)
      : groupId !== undefined
  )
    return;
  const rest = cues.filter((c) => c.id !== cue.id);
  const rows = rest.filter((c) => c.groupId === groupId);
  let at = rows.length;
  if (anchorId !== undefined) {
    const anchor = rows.findIndex((c) => c.id === anchorId);
    if (anchor < 0) return;
    at = anchor + (edge === "after" ? 1 : 0);
  }
  rows.splice(at, 0, cue.groupId === groupId ? cue : { ...cue, groupId });
  const visualCues = groups.length
    ? groups.flatMap((g) =>
        g.id === groupId ? rows : rest.filter((c) => c.groupId === g.id),
      )
    : rows;
  if (!adding && visualCues.every((c, i) => c === cues[i])) return;
  return { visualCues };
}

export function stepVisualCue(scene: Scene, cue: VisualCue, direction: number) {
  const groupId = cue.groupId;
  const rows = members(scene, groupId);
  const next = rows[rows.findIndex((c) => c.id === cue.id) + direction];
  if (next)
    return placeVisualCue(scene, cue.id, {
      groupId,
      anchorId: next.id,
      edge: direction > 0 ? "after" : "before",
    });
}

// Explicit conversion only. Keep the originals, including their links,
// and create one independent, editable recipe with a single deadline.
export function combineAtmospheres(scene: Scene, groupId: string) {
  const groups = scene.visualCueGroups ?? [];
  const cues = scene.visualCues ?? [];
  const sources = members(scene, groupId).filter(
    (c) => c.kind === "atmosphere",
  );
  if (
    !groups.some((g) => g.id === groupId && g.mode === "together") ||
    sources.length < 2
  )
    return;
  const layers = sources.flatMap(
    (c) =>
      c.recipe?.layers.map((l) => ({
        ...l,
        id: itemId(),
        ...(l.renderer !== "artwork" && { color: l.color ?? c.color }),
      })) ?? [],
  );
  if (cues.length >= maxVisualCues)
    return { problem: "Free a cue slot to combine these layers." } as const;
  if (layers.filter((l) => l.renderer === "artwork").length > 1)
    return { problem: "A combined atmosphere can use only one artwork layer." };
  if (layers.length > visualSettings.recipe.maxLayers)
    return {
      problem: "A combined atmosphere can contain up to three layers.",
    } as const;
  const singles = groups.find((g) => g.mode === "individual");
  if (!singles && groups.length >= maxCueGroups)
    return {
      problem: "Make an Individual group to keep the originals.",
    } as const;
  const destination =
    singles ?? namedGroup(groups, "Single cues", "individual");
  const first = sources[0]!;
  const combined: VisualCue = {
    ...first,
    id: itemId(),
    name: nextName(
      cues,
      Array.from(sources.map((c) => c.name).join(" + "))
        .slice(0, 150)
        .join(""),
      true,
    ),
    recipe: recipeFor(layers),
    trackId: undefined,
    sourceId: sources.find((c) => c.sourceId)?.sourceId,
    durationMs: Math.max(...sources.map((c) => c.durationMs)),
  };
  const problem = recipeProblem(combined);
  if (problem) return { problem };
  const visualCueGroups = singles ? groups : [...groups, destination];
  const visualCues = visualCueGroups.flatMap((g) => {
    const rows = members(scene, g.id);
    if (g.id === destination.id)
      return [
        ...rows,
        ...sources.map((c) => ({ ...c, groupId: destination.id })),
      ];
    if (g.id !== groupId) return rows;
    return rows.flatMap((c) =>
      c === first ? [combined] : sources.includes(c) ? [] : [c],
    );
  });
  return { patch: { visualCueGroups, visualCues }, destination, combined };
}
