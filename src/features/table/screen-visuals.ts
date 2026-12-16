import type {
  ScreenRequest,
  ScreenStatus,
  ScreenSummary,
  VisualCommand,
} from "@/lib/types";
import { visualCueVersion } from "@/features/scenes/model";
import { samePaint } from "./screen-status";
import { watchdog, type ScreenSession } from "./screen-session";

type Send = (input: ScreenRequest) => Promise<ScreenStatus>;
export type VisualChannel = "visual" | "weather";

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
    return now + 3000;
  }
  return { send, deadline, hostNow };
}

export function visualBlock(screens: ScreenSummary[]) {
  for (const s of screens) {
    if (!s.visualCuesV1)
      return `Screen ${s.target} needs a newer display. Choose a supported screen.`;
    if (s.background || s.display === "background")
      return `Bring Screen ${s.target} to the foreground.`;
    if (
      s.display !== "showing" ||
      s.pendingPlayback ||
      s.motionFrame ||
      s.failed ||
      s.visualBusy
    )
      return `Waiting for Screen ${s.target} to confirm the picture.`;
  }
}

/** A mixed audience can still use its original title, focus and edge cues. */
export function visualIssue(
  screens: ScreenSummary[],
  id: string,
  channel: VisualChannel = "visual",
) {
  for (const screen of screens) {
    const cue = screen.visualCues?.find((c) => c.id === id);
    if (!cue) return `This visual is unavailable on Screen ${screen.target}.`;
    if (cue.unavailableVisual)
      return `Screen ${screen.target} · ${cue.unavailableVisual}`;
    if (!screen.visualCuesV2 && visualCueVersion(cue.kind) > 5)
      return `Update Screen ${screen.target} for this effect.`;
    if (channel === "weather") {
      if (cue.kind !== "rain" && cue.kind !== "mist")
        return "Only rain and mist can stay on.";
      if (screen.weatherSeq == null)
        return `Update Screen ${screen.target} to keep weather on.`;
    }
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
    trigger?: { cueId: string; visualOnly?: boolean },
    channel: VisualChannel = "visual",
  ) {
    const { status, uncertain } = state.getState();
    const presentationId = screens[0]?.presentationId;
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
      const weather = channel === "weather";
      const sequence = weather ? "weatherSeq" : "visualSeq";
      if (trigger) {
        const reason =
          visualBlock(screens) ||
          visualIssue(screens, trigger.cueId, channel) ||
          (!weather &&
            !trigger.visualOnly &&
            visualSound(screens, trigger.cueId));
        if (reason) throw new Error(reason);
      }
      const visualTargets = screens.map((s) => {
        const current = status.screens?.find((t) => s.target === t.target);
        const seq = s[sequence];
        if (
          !current ||
          !samePaint(current, s) ||
          s.presentationId !== presentationId ||
          current.presentationId !== presentationId ||
          s.pairingRevision == null ||
          seq == null ||
          current[sequence] !== seq
        )
          throw new Error(
            "The picture or visual changed. Check the screens and try again.",
          );
        return {
          target: s.target,
          revision: s.revision,
          pairingRevision: s.pairingRevision,
          seq,
        };
      });
      const command: VisualCommand = {
        epoch,
        requestId,
        presentationId,
        visualTargets,
        acceptByMs: deadline(epoch),
        ...(weather && { weather: true }),
        ...(trigger
          ? {
              action: "triggerVisual",
              ...trigger,
              ...(weather && { visualOnly: true }),
            }
          : { action: "clearVisual" }),
      };
      await timer.wait(send(command));
    } finally {
      timer.stop();
      // Never advance the picture controller or steal an editor selection.
      void poll();
    }
  };
}
