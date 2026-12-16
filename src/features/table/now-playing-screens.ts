import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import {
  commandStatus,
  lastLiveCopies,
  screenAudience,
  type ScreenSnapshot,
} from "./screen-status";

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

/** Group by the Show, never by a mutable library document. Older hosts
 * stamp only media presentations, leaving their stills to pictureOnly. */
export function presentationChoices(screens: ScreenSummary[], epoch?: string) {
  const pictures = new Map<string, ScreenSummary[]>();
  for (const s of screens) {
    const media = s.playback?.id ?? s.mediaShow;
    const key =
      s.presentationId ??
      (media && JSON.stringify([media, s.playback?.sceneId ?? s.sceneId]));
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
      presentationId: first.presentationId,
      sceneId: playback?.sceneId ?? first.sceneId ?? "",
    };
  }).filter(
    (s) =>
      s.playback ||
      (s.presentationId &&
        s.picture.some((t) => t.sceneId != null || t.visualCues?.length)),
  );
}

// The host stamps a coordinated presentation even on a TV with no local
// channels. A separate showing of the same scene has a different stamp.
export function pictureTargets(
  screens: ScreenSummary[],
  playbackId: string,
  sceneId: string,
) {
  return screens
    .filter((s) =>
      s.playback
        ? s.playback.id === playbackId
        : s.mediaShow === playbackId && s.sceneId === sceneId,
    )
    .map((s) => s.target);
}

export function stillPlaying(
  status: ScreenStatus | null,
  audience: CueAudience,
) {
  const { screens } = screenAudience(status);
  const { playback, sceneId, targets } = audience;
  if (audience.presentationId)
    return matchesTargets(
      screens.filter(
        (s) =>
          s.presentationId === audience.presentationId &&
          s.display === "showing",
      ),
      targets,
    );
  return playback
    ? sameTargets(pictureTargets(screens, playback, sceneId), targets)
    : matchesTargets(
        screens.filter(
          (s) =>
            !s.playback && s.sceneId === sceneId && s.display === "showing",
        ),
        targets,
      );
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
  if (matchesTargets(selected, targets)) return status.target ?? 1;
  if (targets.length === 1)
    return screens.find((s) => s.target === targets[0])?.target;
  if (matchesTargets(screens, targets)) return 0;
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
      s.mediaShow,
      s.playback?.id,
      s.playback?.sceneId,
      s.playback?.revision,
      s.pendingPlayback?.id,
    ]),
    copies.map((s) => s.variant).sort(),
  ]);
  return { key, destination, copies, audience };
}
