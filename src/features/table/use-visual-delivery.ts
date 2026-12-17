import { useEffect, useEffectEvent, useRef, useState } from "react";
import { itemId } from "@/features/scenes/model";
import { isWeather } from "@/features/scenes/visual-presets";
import { errorMessage } from "@/lib/tauri";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { samePaint } from "./screen-status";
import {
  activeWeather,
  type VisualAction,
  type VisualChannel,
} from "./screen-visuals";
import type { SceneTarget } from "./use-scene-target";

type Destination = VisualChannel | "group";
type Receipt = {
  before: ScreenSummary;
  channel: VisualChannel;
  members?: string[];
};
type Request = {
  id: string;
  clear: boolean;
  groupId?: string;
  stopGroupId?: string;
  targets: number[];
  waiting: Receipt[];
  missing: number[];
};

const messages = {
  visual: {
    shown: "Shown on ",
    stopped: "Clear sent to ",
    missed: "No paint confirmation from ",
    unclear: "Clear unconfirmed on ",
  },
  weather: {
    shown: "Weather on ",
    stopped: "Stop weather sent to ",
    missed: "No weather confirmation from ",
    unclear: "Weather stop unconfirmed on ",
  },
  group: {
    shown: "Group shown on ",
    stopped: "Group stop sent to ",
    missed: "Group playback unconfirmed on ",
    unclear: "Group stop unconfirmed on ",
  },
};

/** Play all changes only the sequences its members use. After an expiry or
 * solo restart, a group stop can affect a different subset on each TV. */
export function visualRequest(
  id: string,
  screens: ScreenSummary[],
  channel: Destination,
  action?: VisualAction,
): Request {
  const waiting: Receipt[] = [];
  for (const before of screens) {
    if (channel !== "group") {
      waiting.push({ before, channel });
    } else if (action && "groupId" in action) {
      const cues =
        before.visualCues?.filter((cue) => cue.groupId === action.groupId) ??
        [];
      if (cues.some((cue) => !isWeather(cue.kind)))
        waiting.push({ before, channel: "visual" });
      const members = cues
        .filter((cue) => isWeather(cue.kind))
        .map((cue) => cue.id);
      if (members.length) waiting.push({ before, channel: "weather", members });
    } else if (action && "stopGroupId" in action) {
      if (before.visualCue?.groupId === action.stopGroupId)
        waiting.push({ before, channel: "visual" });
      if (
        activeWeather(before).some((cue) => cue.groupId === action.stopGroupId)
      )
        waiting.push({ before, channel: "weather" });
    }
  }
  return {
    id,
    targets: screens.map((s) => s.target),
    waiting,
    missing: [],
    clear: !action || "stopCueId" in action || "stopGroupId" in action,
    ...(action && "groupId" in action && { groupId: action.groupId }),
    ...(action &&
      "stopGroupId" in action && { stopGroupId: action.stopGroupId }),
  };
}

/** Remember each TV and channel's first terminal result, even while a slower
 * peer is waiting. No new picture, pairing or Show can acknowledge an old cue. */
export function visualProgress(request: Request, screens: ScreenSummary[]) {
  let awaitingSequence = false;
  const missing = new Set(request.missing);
  const waiting = request.waiting.filter(({ before, channel, members }) => {
    const sequence = channel === "weather" ? "weatherSeq" : "visualSeq";
    const tv = screens.find((s) => s.target === before.target);
    if (
      tv &&
      samePaint(tv, before) &&
      tv.presentationId === before.presentationId
    ) {
      // Foreground timers can expire before a group stop arrives without
      // advancing their sequence. No remaining member means nothing to stop.
      if (
        request.stopGroupId &&
        (channel === "visual"
          ? tv.visualCue?.groupId !== request.stopGroupId
          : !activeWeather(tv).some(
              (cue) => cue.groupId === request.stopGroupId,
            ))
      )
        return false;
      if (tv[sequence] === before[sequence]) {
        awaitingSequence = true;
        return true;
      }
      const result = channel === "weather" ? tv.weatherResult : tv.visualResult;
      if (result?.requestId === request.id) {
        if (result.state === "pending") return true;
        if (result.state === (request.clear ? "cleared" : "painted"))
          return false;
      } else if (channel === "weather" && !request.clear) {
        // A different layer can take over the latest weather receipt. All
        // members of this request still need their own paint confirmation.
        const layers = tv.weatherCues?.filter(
          (cue) => cue.requestId === request.id,
        );
        if (
          layers?.length &&
          (!members ||
            members.every((id) => layers.some((cue) => cue.id === id)))
        )
          return layers.some((cue) => !cue.painted);
      }
    }
    missing.add(before.target);
    return false;
  });
  return {
    awaitingSequence,
    next:
      waiting.length === request.waiting.length
        ? request
        : { ...request, waiting, missing: [...missing] },
  };
}

/** A second Play all can use entirely different slots or screens. Only an
 * explicit stop of the same group cancels its outstanding receipts there. */
export function addVisualRequest(requests: Request[], request: Request) {
  if (!request.groupId && !request.stopGroupId) return [request];
  const pending = requests.flatMap((prior) => {
    if (!prior.waiting.length) return [];
    if (!request.stopGroupId || request.stopGroupId !== prior.groupId)
      return [prior];
    const waiting = prior.waiting.filter(
      ({ before }) => !request.targets.includes(before.target),
    );
    return waiting.length ? [{ ...prior, waiting }] : [];
  });
  return [...pending, request];
}

export function visualWarning(
  request: Request,
  channel: Destination,
  timeout = false,
) {
  const targets = new Set(request.missing);
  if (timeout)
    for (const { before } of request.waiting) targets.add(before.target);
  const labels = messages[channel];
  return targets.size
    ? (request.clear ? labels.unclear : labels.missed) +
        screenNames([...targets]) +
        "."
    : "";
}

/** The GM may change the selected audience or lose one TV while a request
 * is in flight. Keep the delivery report independent of the picker. */
function useVisualRequest(live: SceneTarget, channel: Destination) {
  const { controller, status, screens } = live.playback;
  const weather = channel === "weather";
  const labels = messages[channel];
  const [requests, setRequests] = useState<Request[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const flight = useRef(false);
  const results = requests.map((r) => visualProgress(r, screens));
  if (results.some((r, i) => r.next !== requests[i]))
    setRequests(results.map((r) => r.next));

  const pending = new Set(
    requests.flatMap((r) => r.waiting.map(({ before }) => before.target)),
  );
  const checking = pending.size > 0;
  const latest = requests.at(-1);

  const finish = useEffectEvent((id: string) => {
    const request = requests.find((r) => r.id === id);
    if (request?.waiting.length) {
      const warning = visualWarning(request, channel, true);
      setErrors((current) => [...current, warning]);
    }
    setRequests((current) => current.filter((r) => r.id !== id));
  });
  // Keep the original deadline through partial confirmations and later
  // requests. Once settled, give each report three seconds on screen.
  const deadlines = useRef(new Map<string, number>());
  useEffect(() => {
    const now = performance.now();
    const active = new Map<string, number>();
    const timers = requests.map(({ id, waiting }) => {
      const key = waiting.length ? "pending/" + id : "report/" + id;
      const until =
        deadlines.current.get(key) ?? now + (waiting.length ? 4500 : 3000);
      active.set(key, until);
      return window.setTimeout(() => finish(id), until - now);
    });
    deadlines.current = active;
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [requests]);

  async function send(group: ScreenSummary[], action?: VisualAction) {
    if (flight.current || !status) return;
    flight.current = true;
    setSending(true);
    setErrors([]);
    const id = itemId();
    const request = visualRequest(id, group, channel, action);
    setRequests((current) => addVisualRequest(current, request));
    try {
      await controller.visual(
        status.epoch,
        group,
        id,
        action,
        weather ? "weather" : "visual",
      );
    } catch (e) {
      setRequests((current) => current.filter((r) => r.id !== id));
      setErrors((current) => [...current, errorMessage(e)]);
    } finally {
      flight.current = false;
      setSending(false);
    }
  }

  return {
    send,
    checking,
    busy: sending || results.some((r) => r.awaitingSequence),
    warning: [
      ...new Set([
        ...errors,
        ...requests.map((r) => visualWarning(r, channel)),
      ]),
    ]
      .filter(Boolean)
      .join(" "),
    message: checking
      ? "Sending to " + screenNames([...pending])
      : latest
        ? (latest.clear ? labels.stopped : labels.shown) +
          screenNames(latest.targets)
        : "",
    dismiss() {
      setErrors([]);
      setRequests((current) => current.filter((r) => r.waiting.length));
    },
  };
}

// The two channels have independent sequences, acknowledgements and flight
// guards. Share one poll loop so an active ambience never doubles the traffic.
export function useVisualDelivery(live: SceneTarget) {
  const { controller } = live.playback;
  const visual = useVisualRequest(live, "visual");
  const weather = useVisualRequest(live, "weather");
  const group = useVisualRequest(live, "group");
  const watching = live.target?.picture.some(
    (s) => s.visualCues?.length || s.visualCue || activeWeather(s).length,
  );
  const interval =
    visual.checking || weather.checking || group.checking
      ? 140
      : watching
        ? 400
        : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void controller.poll();
    }, interval);
    return () => window.clearInterval(timer);
  }, [controller, interval]);
  // Group requests reserve both sequences in one operation. Ordinary
  // foreground and weather requests can still run independently.
  return {
    visual: { ...visual, busy: visual.busy || group.busy },
    weather: { ...weather, busy: weather.busy || group.busy },
    group: { ...group, busy: group.busy || visual.busy || weather.busy },
  };
}
