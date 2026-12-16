import type { ScreenStatus } from "@/lib/types";
import {
  commandStatus,
  lastLiveCopies,
  screenAudience,
  type ScreenSnapshot,
} from "./screen-status";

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
 * What a Show would replace. Approval covers only these pairings, pictures,
 * playback and last copies. A spare can disappear on a different screen,
 * even while every targeted screen keeps the same revision.
 */
export function replacementFor(
  { status, preserved }: Pick<ScreenSnapshot, "status" | "preserved">,
  targets: number[],
) {
  if (!status) return;
  const destination = destinationFor(status, targets);
  if (destination === undefined) return;
  const addressed = commandStatus(status, destination);
  if (!addressed) return;
  const audience = screenAudience(addressed).targets.sort(
    (a, b) => a.target - b.target,
  );
  if (
    !sameTargets(
      audience.map((s) => s.target),
      targets,
    )
  )
    return;
  const copies = lastLiveCopies(addressed).filter(
    (s) => s.variant && !preserved.includes(s.variant),
  );
  const key = JSON.stringify([
    status.epoch,
    destination,
    addressed.revision,
    audience.map((s) => [
      s.target,
      s.pairingRevision,
      s.revision,
      s.dimensions,
      s.display,
      s.sceneId,
      s.variant,
      s.playback?.id,
      s.playback?.sceneId,
      s.playback?.revision,
      s.pendingPlayback?.id,
    ]),
    copies.map((s) => s.variant).sort(),
  ]);
  return { key, destination, copies, audience };
}
