import type { ScreenStatus, ScreenSummary } from "@/lib/types";

const soundLabels = {
  unsupported: "Sound unsupported",
  ready: "",
  buffering: "Buffering test…",
  playing: "Playing test",
  blocked: "Sound blocked",
  timedOut: "Test timed out",
  failed: "Sound test failed",
  finished: "Test finished",
  interrupted: "Test interrupted",
};

export function displayLabel(
  status: Pick<ScreenSummary, "phase" | "display" | "soundTest">,
): string {
  if (status.display === "clearing") return "Clear unconfirmed";
  if (status.display === "expired") return "Expired";
  switch (status.phase) {
    case "idle":
      return "Disconnected";
    case "pairing":
      return "Waiting for a screen";
    case "pending":
      return "Check pairing phrase";
    case "closing":
      return "Disconnecting";
    case "connected":
      switch (status.display) {
        case "sending":
          return "Sending…";
        case "background":
          return "In background";
        case "showing":
          return "On screen";
        case "blank": {
          const audio = status.soundTest && soundLabels[status.soundTest];
          return audio ? "Blank · " + audio : "Blank";
        }
        case "mixed":
          return "Different items";
        default:
          return "Screen offline";
      }
  }
}

export const maxScreens = 8;

/** Preparing a new cue leaves the confirmed picture on screen until commit. */
export function pendingCue({ pendingPlayback: next }: ScreenSummary) {
  if (!next) return;
  const state =
    next.status === "ready"
      ? "Ready"
      : next.status === "buffering"
        ? "Buffering"
        : next.status;
  return state + " · " + next.name;
}

export function pairingScreen(status: ScreenStatus) {
  return status.screens?.find(
    (s) => s.phase === "pairing" || s.phase === "pending",
  );
}

export function nextScreen(status: ScreenStatus) {
  const screens = status.screens;
  if (!screens || pairingScreen(status)) return null;
  for (let target = 1; target <= maxScreens; target++) {
    if (!screens.some((s) => s.target === target)) return target;
  }
  return null;
}

export function sameTarget(a: ScreenStatus, b: ScreenStatus) {
  return a.epoch === b.epoch && (a.target ?? 1) === (b.target ?? 1);
}

export function sameRevision(a: ScreenStatus, b: ScreenStatus) {
  return sameTarget(a, b) && a.revision === b.revision;
}

/** Target zero includes all connected TVs. Older hosts default to TV one. */
export function screenAudience(status: ScreenStatus | null) {
  const screens = status?.screens?.filter((s) => s.phase === "connected") ?? [];
  const target = status?.target ?? 1;
  const targets =
    target === 0 ? screens : screens.filter((s) => s.target === target);
  return { screens, targets };
}

// The host stamps every member of a coordinated cut, including receivers
// with no media channels. Only receivers with channels also have playback.
export function committedMediaId(screen: ScreenSummary) {
  return screen.mediaShow ?? screen.playback?.id;
}

export function presentedMediaId(screen: ScreenSummary) {
  return screen.pendingPlayback?.id ?? committedMediaId(screen);
}

/** After buffering, the host advances each member exactly one revision.
 * A playback channel alone is not proof that the picture switched. */
export function committedMediaTargets(
  pending: ScreenSummary[],
  current: ScreenSummary[],
) {
  const proposal = pending[0]?.pendingPlayback?.id;
  if (!proposal) return [];
  return current.filter(
    (screen) =>
      screen.mediaShow === proposal &&
      pending.some(
        (before) =>
          before.pendingPlayback?.id === proposal &&
          samePairing(screen, before) &&
          screen.revision === before.revision + 1,
      ),
  );
}

// Commands in Now playing have their own destination. Use the host's
// revision for that audience without changing the editor's selection.
export function commandStatus(
  status: ScreenStatus,
  target = status.target,
): ScreenStatus | undefined {
  if ((target ?? 1) === (status.target ?? 1)) return status;
  if (target === 0 && status.groupRevision !== undefined) {
    const connected = screenAudience(status).screens;
    if (!connected.length) return;
    // Only the host can identify a common picture. This projection is
    // for addressing commands; editLive checks the common picture itself.
    return {
      ...status,
      target,
      revision: status.groupRevision,
      display: connected.every((s) => s.display === "showing")
        ? "showing"
        : "mixed",
      tableMarks: connected.every((s) => s.tableMarks),
      motionFrame: connected.some((s) => s.motionFrame),
    };
  }
  const screen = status.screens?.find((s) => s.target === target);
  if (screen?.phase !== "connected") return;
  return {
    ...screen,
    epoch: status.epoch,
    ...(status.markOwnership && { markOwnership: true }),
    ...(status.watchScreen && { watchScreen: true }),
    groupRevision: status.groupRevision,
    screens: status.screens,
    expiredTargets: status.expiredTargets,
    phrase: null,
  };
}

export function soundTestRunning(screen: ScreenSummary) {
  return screen.soundTest === "buffering" || screen.soundTest === "playing";
}

/** Group status describes the picture. Check audio on every selected TV. */
export function soundTestSelection(status: ScreenStatus) {
  const { targets } = screenAudience(status);
  if (
    !targets.length ||
    targets.some((s) => !["blank", "clearing", "offline"].includes(s.display))
  )
    return;
  if (targets.some((s) => s.display !== "blank"))
    return { canStart: false, hint: "Waiting for a confirmed blank screen." };
  const running = targets.some(soundTestRunning);
  const hidden = targets.find((s) => s.background);
  if (hidden && !running)
    return {
      canStart: false,
      hint: `Bring Screen ${hidden.target} to the foreground to test sound.`,
    };
  const unsupported = targets.find(
    (s) => !s.soundTest || s.soundTest === "unsupported",
  );
  const blocked = targets.find((s) => s.soundTest === "blocked");
  const stop = status.target === 0 ? "Blank all" : "Blank";
  const canStart = !unsupported && !running;
  if (unsupported && !running)
    return {
      canStart,
      hint: `Screen ${unsupported.target} needs a compatible app or browser.`,
    };
  if (blocked)
    return {
      canStart,
      hint: `During the test, choose Enable sound on Screen ${blocked.target}. ${stop} stops the test.`,
    };
  if (running) return { canStart, hint: `Testing sound. Use ${stop} to stop.` };
  const timedOut = targets.find((s) => s.soundTest === "timedOut");
  if (timedOut)
    return {
      canStart,
      hint: `Screen ${timedOut.target} missed the test. Choose Test sound to try again.`,
    };
  return { canStart, hint: "Plays gentle pulses for 8 seconds." };
}

export function liveRestriction(status: ScreenStatus) {
  const { targets } = screenAudience(status);
  if (targets.some((s) => s.display === "background"))
    return "Bring the screen to the foreground before editing live.";
  if (targets.some((s) => s.pendingPlayback))
    return "Wait for the scene switch or cancel it in Now playing.";
  if (targets.some((s) => s.liveEligibility === "poster"))
    return "First frame only. Use Preview then Show to update this still.";
  if (targets.some((s) => s.liveEligibility === "wholeBody"))
    return "A handout uses its whole body. Use Preview then Show to review every change.";
  if (!targets.length || targets.some((s) => s.liveEligibility !== "ready"))
    return "Update the table host to check which scenes can be edited live.";
}

// Send a disconnect acknowledgement only for a copy the GM was warned about.
export function lastLiveCopies(status: ScreenStatus) {
  const { screens, targets } = screenAudience(status);
  // A duplicate still painting can't supply a recoverable scene. Prefer a
  // confirmed screen for each layout and skip any with a confirmed spare.
  const lost = new Map<string, ScreenSummary>();
  for (const screen of targets) {
    if (!screen.variant) continue;
    if (lost.get(screen.variant)?.display !== "showing")
      lost.set(screen.variant, screen);
  }
  for (const screen of screens) {
    if (
      screen.variant &&
      screen.display === "showing" &&
      !targets.includes(screen)
    )
      lost.delete(screen.variant);
  }
  return [...lost.values()];
}

export type ScreenReceipt = { epoch: string; targets: ScreenSummary[] };

function samePairing(a: ScreenSummary, b: ScreenSummary) {
  return a.target === b.target && a.pairingRevision === b.pairingRevision;
}

export function samePaint(a: ScreenSummary, b: ScreenSummary) {
  return samePairing(a, b) && a.revision === b.revision;
}

// The same unsaved layout can survive on a different TV after a group
// presentation. A receipt from another hosting session never matches.
export function hasLiveCopy(status: ScreenStatus, receipt: ScreenReceipt) {
  return (
    status.epoch === receipt.epoch &&
    !!status.screens?.some(
      (s) =>
        s.phase === "connected" &&
        s.display === "showing" &&
        receipt.targets.some(
          (t) =>
            samePaint(s, t) ||
            (s.target !== t.target && !!s.variant && s.variant === t.variant),
        ),
    )
  );
}

// Dimensions can change without a revision bump, including while the host
// waits for paint. Match by TV so reordering the summaries is harmless.
export function sameDisplays(before: ScreenStatus, after: ScreenStatus) {
  if (!before.screens || !after.screens)
    return before.screens === after.screens;
  const previous = screenAudience(before).targets;
  const current = screenAudience(after).targets;
  return (
    previous.length === current.length &&
    previous.every((a) =>
      current.some(
        (b) =>
          samePairing(a, b) &&
          a.dimensions?.[0] === b.dimensions?.[0] &&
          a.dimensions?.[1] === b.dimensions?.[1],
      ),
    )
  );
}

export interface ScreenSnapshot {
  status: ScreenStatus | null;
  checkPreviousScreen: boolean;
  previousTargets: number[];
  /** Live copies already saved from Scenes or Manage screens. */
  preserved: string[];
}

export function screenSnapshot(
  current: ScreenSnapshot,
  status: ScreenStatus,
): ScreenSnapshot {
  const last = current.status;
  const sameHost = last?.epoch === status.epoch;
  const targets = new Set(
    sameHost && current.checkPreviousScreen ? current.previousTargets : [],
  );
  // Acknowledge a missed clear once, even while controlling another TV.
  // Keep it visible through pairing the next TV until the GM dismisses it.
  for (const target of status.expiredTargets ?? []) {
    if (!sameHost || !last.expiredTargets?.includes(target))
      targets.add(target);
  }
  if (
    !status.expiredTargets &&
    status.phase === "idle" &&
    status.display === "expired" &&
    (!last || !sameRevision(last, status))
  )
    targets.add(status.target ?? 1);
  return {
    status,
    preserved: sameHost
      ? current.preserved.filter((id) =>
          status.screens?.some((s) => s.variant === id),
        )
      : [],
    previousTargets: [...targets],
    checkPreviousScreen: targets.size > 0,
  };
}

// A paint, pairing, resize or expiry can change without a revision bump.
// Compare the small JSON status replies, never the editor's scenes or preview data.
export function sameSnapshot(current: ScreenSnapshot, next: ScreenSnapshot) {
  return (
    current.checkPreviousScreen === next.checkPreviousScreen &&
    JSON.stringify(current.previousTargets) ===
      JSON.stringify(next.previousTargets) &&
    JSON.stringify(current.preserved) === JSON.stringify(next.preserved) &&
    JSON.stringify(current.status) === JSON.stringify(next.status)
  );
}
