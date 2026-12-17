import type { VisualCue, VisualCueGroup } from "@/lib/types";
import type { ListDrop } from "@/components/use-list-drag";
import { itemId, type Scene } from "./model";
import {
  copyVisualCue,
  cueProblem,
  linkableSounds,
  maxVisualCues,
} from "./visual-cues";

export const maxCueGroups = 12;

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
  ) {
    const suffix = " " + n;
    candidate =
      Array.from(name)
        .slice(0, 160 - suffix.length)
        .join("") + suffix;
  }
  return { id: itemId(), name: candidate, mode };
}

export function addVisualGroup(scene: Scene, template?: VisualCueGroup) {
  const visualCueGroups = [...(scene.visualCueGroups ?? [])];
  if (visualCueGroups.length >= maxCueGroups) return;
  let visualCues = scene.visualCues ?? [];
  if (!visualCueGroups.length && visualCues.length) {
    const first = namedGroup([], "Single cues", "individual");
    visualCueGroups.push(first);
    visualCues = visualCues.map((c) => ({ ...c, groupId: first.id }));
  }
  visualCueGroups.push(
    namedGroup(
      visualCueGroups,
      template?.name.trim() ?? "New group",
      template?.mode ?? "together",
    ),
  );
  return { visualCueGroups, visualCues };
}

// Keep the copy in one scene edit. A saved group is a snapshot, so its
// members never follow subsequent edits to the original scene.
export function copyVisualGroup(scene: Scene, source: Scene, id: string) {
  const group = source.visualCueGroups?.find((g) => g.id === id);
  const rows = members(source, id);
  if (
    !group ||
    !rows.length ||
    rows.length + (scene.visualCues?.length ?? 0) > maxVisualCues
  )
    return;
  const update = addVisualGroup(scene, group);
  if (!update) return;
  const groupId = update.visualCueGroups.at(-1)!.id;
  const visualCues = [...update.visualCues];
  const same = source.id === scene.id;
  const reassign = new Set<string>();
  for (const cue of rows) {
    // The draft may have removed a map or sound since the last save.
    const duplicate = same && !(cue.featureId && cueProblem(cue, scene));
    const copy = copyVisualCue(
      cue,
      duplicate ? "duplicate" : "import",
      visualCues,
      scene,
    );
    if (
      copy.trackId &&
      !linkableSounds(scene).some((track) => track.id === copy.trackId)
    )
      copy.trackId = undefined;
    if (cue.cueEvent) reassign.add("automatic triggers");
    if (cue.trackId && !copy.trackId) reassign.add("linked sounds");
    if (cue.featureId && !copy.featureId) reassign.add("map details");
    visualCues.push({ ...copy, groupId });
  }
  return {
    update: { ...update, visualCues },
    reassign: [...reassign],
  };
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
