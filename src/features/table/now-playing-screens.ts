import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { commandStatus, screenAudience } from "./screen-status";

export const sameTargets = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n) => b.includes(n));

export function matchesTargets(screens: ScreenSummary[], targets: number[]) {
  return sameTargets(
    screens.map((s) => s.target),
    targets,
  );
}

export type CueAudience = {
  sceneId: string;
  playback?: string;
  presentationId?: string;
  targets: number[];
};

/** Each Show has one host-assigned identity across all its receivers. */
export function presentationChoices(screens: ScreenSummary[], epoch?: string) {
  const pictures = new Map<string, ScreenSummary[]>();
  for (const s of screens) {
    const key = s.presentationId;
    if (!key) continue;
    const group = pictures.get(key);
    if (group) group.push(s);
    else pictures.set(key, [s]);
  }
  return Array.from(pictures, ([id, picture]) => {
    const group = picture.filter((s) => s.playback);
    const playback = group[0]?.playback;
    const first = picture[0]!;
    const name = playback?.name || first.title || "Untitled scene";
    const targets = picture.map((s) => s.target);
    return {
      key: JSON.stringify([
        epoch,
        id,
        picture.map((s) => [s.target, s.pairingRevision, s.playback?.id]),
      ]),
      label:
        name +
        (targets.length > 1 ? " · Screens " : " · Screen ") +
        targets.join(", "),
      group,
      picture,
      playback,
      targets,
      presentationId: id,
      sceneId: playback?.sceneId ?? first.sceneId ?? "",
    };
  }).filter(
    (s) =>
      s.playback ||
      (s.presentationId &&
        s.picture.some((t) => t.sceneId != null || t.visualCues?.length)),
  );
}

export function stillPlaying(
  status: ScreenStatus | null,
  audience: CueAudience,
) {
  const { screens } = screenAudience(status);
  return (
    !!audience.presentationId &&
    matchesTargets(
      screens.filter(
        (s) =>
          s.presentationId === audience.presentationId &&
          (s.display === "showing" || s.display === "sending"),
      ),
      audience.targets,
    )
  );
}

// Only one exact pending proposal can be superseded. No other screen
// may lose a prepared switch when a GM selects a single TV or a subset.
export function pendingSwitch(status: ScreenStatus, targets: number[]) {
  const screens = screenAudience(status).screens;
  const pending = screens.find((s) => s.target === targets[0])?.pendingPlayback;
  if (!pending?.id) return;
  const group = screens.filter((s) => s.pendingPlayback?.id === pending.id);
  if (
    matchesTargets(group, targets) &&
    group.every((s) => s.pendingPlayback?.sceneId === pending.sceneId)
  )
    return pending;
}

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
  if (!targets.length) return;
  const { screens, targets: selected } = screenAudience(status);
  if (matchesTargets(selected, targets)) return status.target;
  if (targets.length === 1)
    return screens.find((s) => s.target === targets[0])?.target;
  if (matchesTargets(screens, targets)) return 0;
}

/** Pin a Show to the same screens and playback through the host preview.
 * Check clocks and private rolls separately via switchLoss. */
export function showSnapshot(status: ScreenStatus | null, targets: number[]) {
  if (!status) return;
  const destination = destinationFor(status, targets);
  if (destination === undefined) return;
  const addressed = commandStatus(status, destination);
  if (!addressed) return;
  const audience = screenAudience(addressed).targets.sort(
    (a, b) => a.target - b.target,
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
      // A paint receipt alone never changes the host's authorization.
      s.display === "sending" ? "showing" : s.display,
      s.sceneId,
      s.presentationId,
      s.mediaShow,
      s.playback?.id,
      s.playback?.sceneId,
      s.playback?.revision,
      s.playback?.hasAudio,
      s.playback?.tracks
        ?.filter((t) => t.hasAudio)
        .map((t) => t.id)
        .sort(),
      s.pendingPlayback?.id,
    ]),
  ]);
  return { key, destination, audience };
}

/** Recheck immediately before dispatch. A countdown's deadline is stable
 * through ticks. A pause, resume or reset changes its sequence. */
export function switchLoss(
  status: ScreenStatus,
  destination: number,
  pendingRoll?: string,
) {
  const directed = commandStatus(status, destination);
  if (!directed) return;
  const { targets } = screenAudience(directed);
  const key = JSON.stringify([
    targets.map((s) => [
      s.target,
      s.countdownSeq,
      s.countdowns?.map((c) => [
        c.id,
        c.durationMs,
        c.untilMs,
        c.untilMs == null ? c.remainingMs : undefined,
      ]),
    ]),
    pendingRoll,
  ]);
  return { key, pending: !!pendingRoll };
}

export function clocksAtRisk(screens: ScreenSummary[], now?: number | null) {
  return screens.flatMap(
    (s) =>
      s.countdowns
        ?.filter((c) =>
          c.untilMs == null
            ? c.remainingMs > 0 && c.remainingMs < c.durationMs
            : now == null || c.untilMs > now,
        )
        .map((c) => ({ ...c, target: s.target })) ?? [],
  );
}
