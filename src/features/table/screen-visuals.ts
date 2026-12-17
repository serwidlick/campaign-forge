import type {
  ScreenRequest,
  ScreenStatus,
  ScreenSummary,
  VisualCommand,
} from "@/lib/types";
import {
  isWeather,
  latestVisualVersion,
  visualCueVersion,
  weatherSettingsVersion,
} from "@/features/scenes/visual-presets";
import { visualGroupProblem } from "@/features/scenes/visual-groups";
import { samePaint } from "./screen-status";
import { watchdog, type ScreenSession } from "./screen-session";

type Send = (input: ScreenRequest) => Promise<ScreenStatus>;
export type VisualChannel = "visual" | "weather";
export type VisualAction =
  | { cueId: string; visualOnly?: boolean; weatherTimed?: boolean }
  | { groupId: string; visualOnly?: boolean; weatherTimed: boolean }
  | { stopGroupId: string }
  | { stopCueId: string };

export function activeWeather(screen: ScreenSummary) {
  return screen.weatherCues ?? (screen.weatherCue ? [screen.weatherCue] : []);
}

/** New screens advertise an empty list even before the first effect.
 * Older ones have one sustained slot and use the foreground for timers. */
export function layeredWeather(screens: ScreenSummary[]) {
  return screens.length > 0 && screens.every((s) => s.weatherCues != null);
}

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

/** Keep routine screen transitions separate from problems the GM can fix. */
export function visualAvailability(screens: ScreenSummary[]): {
  warning?: string;
  waiting?: string;
} {
  let waiting: string | undefined;
  for (const s of screens) {
    if (!s.visualCuesV1)
      return {
        warning: `Screen ${s.target} needs a newer display. Choose a supported screen.`,
      };
    if (s.background || s.display === "background")
      return { warning: `Bring Screen ${s.target} to the foreground.` };
    const reason = `Waiting for Screen ${s.target} to confirm the picture.`;
    if (s.failed || (s.display !== "showing" && s.display !== "sending"))
      return { warning: reason };
    if (
      s.display === "sending" ||
      s.pendingPlayback ||
      s.motionFrame ||
      s.visualBusy
    )
      waiting ??= reason;
  }
  return { waiting };
}

export function visualBlock(screens: ScreenSummary[]) {
  const { warning, waiting } = visualAvailability(screens);
  return warning ?? waiting;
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
    const recipe = cue.recipeLevel ?? cue.recipe?.version;
    if (cue.kind === "atmosphere") {
      if (
        channel !== "weather" ||
        !screen.visualCuesV2 ||
        screen.weatherCues == null ||
        !recipe ||
        recipe > latestVisualVersion - 8 ||
        recipe > (screen.recipeLevel ?? 0)
      )
        return `Update Screen ${screen.target} for this atmosphere or choose a compatible display.`;
    }
    const version = visualCueVersion(cue);
    if (
      version > latestVisualVersion ||
      (!screen.visualCuesV2 && version > 5) ||
      (isWeather(cue.kind) &&
        cue.kind !== "atmosphere" &&
        version > (screen.weatherVersion ?? weatherSettingsVersion))
    )
      return `Update Screen ${screen.target} for this effect.`;
    if (
      isWeather(cue.kind) &&
      screen.weatherCues == null &&
      (version >= weatherSettingsVersion ||
        screens.some((s) => s.weatherCues != null))
    )
      return `Update Screen ${screen.target} for layered weather or select a single screen.`;
    if (channel === "weather") {
      if (!isWeather(cue.kind)) return "Only weather effects can stay on.";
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

/** The definition names the owning group even for solo starts. Only the
 * active occurrence says which members Play all can still stop. */
export function playingGroup(screen: ScreenSummary, id: string) {
  return (
    screen.visualCue?.groupId === id ||
    activeWeather(screen).some((cue) => cue.groupId === id)
  );
}

export function visualGroupIssue(
  screens: ScreenSummary[],
  id: string,
  withSound: boolean,
) {
  const cues = screens[0]?.visualCues?.filter((cue) => cue.groupId === id);
  if (!cues?.length) return "This cue group is unavailable.";
  for (const screen of screens) {
    if (!screen.weatherCues || screen.weatherSeq == null)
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
  const conflict = visualGroupProblem(cues);
  if (conflict) return conflict;
  const tracks = new Set<string>();
  for (const cue of cues) {
    const issue = visualIssue(
      screens,
      cue.id,
      isWeather(cue.kind) ? "weather" : "visual",
    );
    if (issue) return issue;
    if (!withSound || !cue.trackId) continue;
    if (tracks.has(cue.trackId))
      return "Two cues use the same sound. Uncheck Include linked sounds to play the visuals together.";
    tracks.add(cue.trackId);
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
    channel: VisualChannel = "visual",
  ) {
    const { status, uncertain } = state.getState();
    const presentationId = screens[0]?.presentationId;
    const trigger =
      action && ("cueId" in action || "groupId" in action) ? action : undefined;
    const stop = action && "stopCueId" in action ? action.stopCueId : undefined;
    const stopGroup =
      action && "stopGroupId" in action ? action.stopGroupId : undefined;
    const grouped =
      stopGroup !== undefined || !!(trigger && "groupId" in trigger);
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
      if (grouped && weather)
        throw new Error("A cue group controls its own weather layers.");
      if (
        !grouped &&
        (trigger?.weatherTimed || stop !== undefined) &&
        (!weather || !layeredWeather(screens))
      )
        throw new Error("Select screens that support layered weather.");
      const sequence = weather ? "weatherSeq" : "visualSeq";
      if (trigger) {
        const reason =
          visualBlock(screens) ||
          ("groupId" in trigger
            ? visualGroupIssue(screens, trigger.groupId, !trigger.visualOnly)
            : visualIssue(screens, trigger.cueId, channel) ||
              (!trigger.visualOnly && visualSound(screens, trigger.cueId)));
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
          (weather &&
            (s.weatherCues == null) !== (current.weatherCues == null)) ||
          (grouped &&
            (s.weatherSeq == null ||
              s.weatherSeq !== current.weatherSeq ||
              !current.weatherCues ||
              !current.visualCueGroups ||
              (stopGroup !== undefined &&
                (!playingGroup(s, stopGroup) ||
                  !playingGroup(current, stopGroup))))) ||
          (stop !== undefined &&
            !current.weatherCues?.some((c) => c.id === stop)) ||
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
          ...(grouped && { weatherSeq: s.weatherSeq }),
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
            }
          : {
              action: "clearVisual",
              ...(stop !== undefined && { cueId: stop }),
              ...(stopGroup !== undefined && { groupId: stopGroup }),
            }),
      };
      await timer.wait(send(command));
    } finally {
      timer.stop();
      // Never advance the picture controller or steal an editor selection.
      void poll();
    }
  };
}
