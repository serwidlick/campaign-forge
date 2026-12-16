import type { Scene } from "@/features/scenes/model";
import type { ScreenStatus } from "@/lib/types";
import { screenAudience } from "./screen-status";

export const sameTargets = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n) => b.includes(n));

/** "Screen 1", "Screen 1 and 2", "Screen 1, 2 and 3". */
export function screenNames(targets: number[]) {
  const names = targets.map(String);
  return (
    "Screen " +
    (names.length < 2
      ? names.join("")
      : names.slice(0, -1).join(", ") + " and " + names.at(-1))
  );
}

/**
 * The controller selection that addresses exactly these screens: the
 * current one, a single screen or all of them. Scenes presents and edits
 * live on one screen or on every screen, never on a subset.
 */
export function destinationFor(status: ScreenStatus, targets: number[]) {
  const { screens, targets: selected } = screenAudience(status);
  if (
    sameTargets(
      selected.map((s) => s.target),
      targets,
    )
  )
    return status.target ?? 1;
  if (targets.length === 1) return targets[0]!;
  if (
    sameTargets(
      screens.map((s) => s.target),
      targets,
    )
  )
    return 0;
}

/**
 * Live sessions Now playing started, by their origin. Any other live
 * session in this window belongs to the Scenes editor, which Now playing
 * never takes over.
 */
export const nowPlayingSessions = new WeakSet<Scene>();
