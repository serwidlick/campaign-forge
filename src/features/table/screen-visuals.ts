import type {
  ScreenRequest,
  ScreenStatus,
  ScreenSummary,
  VisualCommand,
} from "@/lib/types";
import { isWeather, visualPreset } from "@/features/scenes/visual-presets";
import { samePaint } from "./screen-status";
import { watchdog, type ScreenSession } from "./screen-session";

type Send = (input: ScreenRequest) => Promise<ScreenStatus>;
export type VisualTrigger =
  | { cueId: string; visualOnly?: boolean; holdWeather?: boolean }
  | { groupId: string; visualOnly?: boolean; holdWeather?: boolean };
export type VisualAction =
  | VisualTrigger
  | { stopGroupId: string }
  | { stopCueId: string }
  | { stopWeather: true };

export const visualWindow = 3000;

/** Keep the host clock outside React state. Even identical poll replies
 * refresh the sample, without making every still scene render again. */
export function sampleHostClock(request: Send) {
  let issued = 0;
  let sample:
    | { epoch: string; host: number; received: number; order: number }
    | undefined;
  async function send(input: ScreenRequest) {
    const order = ++issued;
    const reply = await request(input);
    if (reply.nowMs === undefined) return reply;
    const { nowMs, ...status } = reply;
    // Only compare host timestamps inside an epoch. An outstanding call
    // can finish after the GM has already connected to a different table.
    if (
      !sample ||
      (sample.epoch === reply.epoch
        ? sample.host < nowMs
        : order > sample.order)
    )
      sample = {
        epoch: reply.epoch,
        host: nowMs,
        received: performance.now(),
        order: Math.max(order, sample?.order ?? 0),
      };
    return status;
  }
  function hostNow(epoch: string, maxAge = Infinity) {
    if (!sample || sample.epoch !== epoch) return;
    const age = performance.now() - sample.received;
    if (age <= maxAge) return sample.host + Math.floor(age);
  }
  function deadline(epoch: string) {
    const now = hostNow(epoch, 5000);
    if (now === undefined)
      throw new Error(
        "Waiting for a fresh screen status. Try again in a moment.",
      );
    return now + visualWindow;
  }
  return { send, deadline, hostNow };
}

/** Keep routine screen transitions separate from problems the GM can fix. */
export function visualAvailability(screens: ScreenSummary[]): {
  warning?: string;
  waiting?: string;
} {
  let waiting: string | undefined;
  for (const s of screens) {
    if (!s.activeVisuals)
      return {
        warning: `Screen ${s.target} needs a newer display. Choose a supported screen.`,
      };
    if (s.background || s.display === "background")
      return { warning: `Bring Screen ${s.target} to the foreground.` };
    if (s.failed || (s.display !== "showing" && s.display !== "sending"))
      return { warning: `Screen ${s.target} could not confirm the picture.` };
    if (
      s.display === "sending" ||
      s.pendingPlayback ||
      s.motionFrame ||
      s.visualBusy
    )
      waiting ??= `Screen ${s.target} must confirm the picture first.`;
  }
  return { waiting };
}

// A normal pan can change the revision while a cue is waiting. Bind the
// click to the actual cue definitions and speaker routes on its original TVs.
export function visualBinding(screens: ScreenSummary[], action: VisualTrigger) {
  return JSON.stringify(
    screens.map((s) => {
      const cues = s.visualCues?.filter((c) =>
        "cueId" in action
          ? c.id === action.cueId
          : c.groupId === action.groupId,
      );
      return [
        s.target,
        s.pairingRevision,
        s.presentationId,
        s.sceneId,
        s.playback?.id,
        !action.visualOnly &&
          cues?.some((c) => c.trackId) &&
          s.playback?.stopped,
        "groupId" in action &&
          s.visualCueGroups?.find((g) => g.id === action.groupId),
        cues,
      ];
    }),
  );
}

export function visualBlock(screens: ScreenSummary[]) {
  const { warning, waiting } = visualAvailability(screens);
  return warning ?? waiting;
}

export function visualIssue(
  screens: ScreenSummary[],
  id: string,
  holdWeather = false,
) {
  for (const screen of screens) {
    const cue = screen.visualCues?.find((c) => c.id === id);
    if (!screen.activeVisuals || !cue || !visualPreset(cue.kind))
      return `This visual is unavailable on Screen ${screen.target}.`;
    if (cue.unavailableVisual)
      return `Screen ${screen.target} · ${cue.unavailableVisual}`;
    if (holdWeather && !isWeather(cue.kind))
      return "Only weather effects can stay on.";
  }
}

/** A silent TV participates in the visual, never in the sound routing. */
export function visualSound(screens: ScreenSummary[], id: string) {
  const links = screens.map((s) => s.visualCues?.find((c) => c.id === id));
  if (!links.some((c) => c?.trackId)) return;
  const unavailable = links.find((c) => c?.unavailableSound)?.unavailableSound;
  if (unavailable) return unavailable;
  if (!links.some((c) => c?.speaker))
    return "No linked speaker on the selected screens.";
}

/** The definition names the owning group even for solo starts. Only the
 * active occurrence says which members Play all can still stop. */
export function playingGroup(screen: ScreenSummary, id: string) {
  return !!screen.activeVisuals?.some((cue) => cue.groupId === id);
}

export function visualGroupIssue(
  screens: ScreenSummary[],
  id: string,
  withSound: boolean,
) {
  const cues = screens[0]?.visualCues?.filter((cue) => cue.groupId === id);
  if (!cues?.length) return "This cue group is unavailable.";
  for (const screen of screens) {
    if (!screen.activeVisuals)
      return `Update Screen ${screen.target} for group playback.`;
    const group = screen.visualCueGroups?.find((g) => g.id === id);
    const members = screen.visualCues?.filter((cue) => cue.groupId === id);
    if (
      group?.mode !== "together" ||
      members?.length !== cues.length ||
      cues.some(
        (cue, i) => members[i]?.id !== cue.id || members[i]?.kind !== cue.kind,
      )
    )
      return `This group is unavailable on Screen ${screen.target}.`;
  }
  for (const cue of cues) {
    const issue = visualIssue(screens, cue.id);
    if (issue) return issue;
    if (!withSound || !cue.trackId) continue;
    const problem = visualSound(screens, cue.id);
    if (problem)
      return problem + " Uncheck Include linked sounds to play visuals only.";
  }
}

export function createVisualControls(
  { state, send, poll }: Pick<ScreenSession, "state" | "send" | "poll">,
  deadline: (epoch: string) => number,
) {
  // A request is tied to the exact revision vector the GM saw. Never
  // substitute a newer Show, even if the chosen cue has the same ID.
  return async function visual(
    epoch: string,
    screens: ScreenSummary[],
    requestId: string,
    action?: VisualAction,
    queuedAt?: number,
  ) {
    const { status, uncertain } = state.getState();
    const presentationId = screens[0]?.presentationId;
    const trigger =
      action && ("cueId" in action || "groupId" in action) ? action : undefined;
    const stop = action && "stopCueId" in action ? action.stopCueId : undefined;
    const stopGroup =
      action && "stopGroupId" in action ? action.stopGroupId : undefined;
    const timer = watchdog(
      "Visual delivery unconfirmed. Check the screens before trying again.",
      4500,
    );
    try {
      if (
        !status ||
        status.epoch !== epoch ||
        !presentationId ||
        (trigger && uncertain)
      )
        throw new Error(
          "Check the playing scene and select its screens again.",
        );
      if (trigger) {
        const reason =
          visualBlock(screens) ||
          ("groupId" in trigger
            ? visualGroupIssue(screens, trigger.groupId, !trigger.visualOnly)
            : visualIssue(screens, trigger.cueId, trigger.holdWeather) ||
              (!trigger.visualOnly && visualSound(screens, trigger.cueId)));
        if (reason) throw new Error(reason);
      }
      const visualTargets = screens.map((s) => {
        const current = status.screens?.find((t) => s.target === t.target);
        const seq = s.visualSeq;
        // Capture the plays the GM saw. A later snapshot may include a
        // restart of the same row, or have already lost a finished member.
        const plays = trigger
          ? undefined
          : s.activeVisuals
              ?.filter((c) => {
                if (stopGroup !== undefined) return c.groupId === stopGroup;
                if (stop !== undefined) return c.id === stop;
                if (action && "stopWeather" in action)
                  return s.visualCues?.some(
                    (cue) => cue.id === c.id && isWeather(cue.kind),
                  );
                return true;
              })
              .map((c) => c.seq);
        if (
          !current ||
          !samePaint(current, s) ||
          s.presentationId !== presentationId ||
          current.presentationId !== presentationId ||
          !s.activeVisuals ||
          !current.activeVisuals ||
          (!trigger &&
            (!plays ||
              (!plays.length &&
                (stop !== undefined || stopGroup !== undefined)) ||
              plays.some(
                (id) => !Number.isSafeInteger(id) || id < 1 || id > seq,
              ))) ||
          s.pairingRevision == null ||
          seq == null ||
          (!plays?.length ? current.visualSeq !== seq : current.visualSeq < seq)
        )
          throw new Error(
            "The picture or visual changed. Check the screens and try again.",
          );
        return {
          target: s.target,
          revision: s.revision,
          pairingRevision: s.pairingRevision,
          seq,
          ...(plays && { plays }),
        };
      });
      // Waiting locally must not extend the host's acceptance window.
      const elapsed =
        queuedAt === undefined ? 0 : Math.ceil(performance.now() - queuedAt);
      if (elapsed >= visualWindow)
        throw new Error("The visual request expired. Try again.");
      const command: VisualCommand = {
        epoch,
        requestId,
        presentationId,
        visualTargets,
        acceptByMs: deadline(epoch) - Math.max(0, elapsed),
        ...(trigger
          ? {
              action: "triggerVisual",
              ...trigger,
            }
          : {
              action: "clearVisual",
              ...(action &&
                "stopWeather" in action && { weather: true as const }),
              ...(stop !== undefined && { cueId: stop }),
              ...(stopGroup !== undefined && { groupId: stopGroup }),
            }),
      };
      await timer.wait(
        send({
          ...command,
          target: visualTargets.length === 1 ? visualTargets[0]!.target : 0,
        }),
      );
    } finally {
      timer.stop();
      // Never advance the picture controller or steal an editor selection.
      void poll();
    }
  };
}
