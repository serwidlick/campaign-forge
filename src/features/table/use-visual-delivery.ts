import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { itemId } from "@/features/scenes/model";
import { isWeather } from "@/features/scenes/visual-presets";
import { errorMessage } from "@/lib/tauri";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { samePaint } from "./screen-status";
import {
  visualAvailability,
  visualBinding,
  visualWindow,
  type VisualAction,
  type VisualTrigger,
} from "./screen-visuals";
import type { SceneTarget } from "./use-scene-target";

type Receipt = {
  before: ScreenSummary;
  members: string[];
};
type Request = {
  id: string;
  binding?: string;
  clear: boolean;
  kind: keyof typeof messages;
  targets: number[];
  waiting: Receipt[];
  missing: number[];
};

type Queued = {
  show: string;
  screens: ScreenSummary[];
  binding: string;
  action: VisualTrigger;
  at: number;
};

// A stop takes priority over starts that have not left this dialog. A
// Together group is atomic, so a conflicting stop cancels the whole start.
function interrupted(
  entry: Queued,
  screens: ScreenSummary[],
  stop?: VisualAction,
) {
  return entry.screens.some((s) => {
    if (!screens.some((t) => s.target === t.target)) return false;
    if (!stop) return true;
    const ids = members(s, entry.action);
    if ("stopCueId" in stop) return ids.includes(stop.stopCueId);
    if ("stopGroupId" in stop)
      return (
        "groupId" in entry.action && entry.action.groupId === stop.stopGroupId
      );
    return s.visualCues?.some((c) => ids.includes(c.id) && isWeather(c.kind));
  });
}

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

function members(before: ScreenSummary, action?: VisualAction) {
  const active = before.activeVisuals ?? [];
  if (!action) return active.map((c) => c.id);
  if ("cueId" in action) return [action.cueId];
  if ("stopCueId" in action) return [action.stopCueId];
  if ("groupId" in action)
    return (
      before.visualCues
        ?.filter((c) => c.groupId === action.groupId)
        .map((c) => c.id) ?? []
    );
  if ("stopGroupId" in action)
    return active
      .filter((c) => c.groupId === action.stopGroupId)
      .map((c) => c.id);
  const weather = before.visualCues?.filter((c) => isWeather(c.kind));
  return active
    .filter((c) => weather?.some((w) => w.id === c.id))
    .map((c) => c.id);
}

/** Capture the exact cues on each TV. An earlier expiry or a solo restart
 * can leave different subsets of a group playing across the audience. */
export function visualRequest(
  id: string,
  screens: ScreenSummary[],
  action?: VisualAction,
): Request {
  return {
    id,
    targets: screens.map((s) => s.target),
    waiting: screens.map((before) => ({
      before,
      members: members(before, action),
    })),
    missing: [],
    clear: !action || !("cueId" in action || "groupId" in action),
    kind:
      action && ("groupId" in action || "stopGroupId" in action)
        ? "group"
        : action && "stopWeather" in action
          ? "weather"
          : "visual",
  };
}

// A pan or public turn can carry a play across picture revisions. Require
// evidence of the original request from that same pairing and Show. This
// applies only to receipts, never to authorising a new command.
function sameVisualRequest(
  before: ScreenSummary,
  tv: ScreenSummary,
  id: string,
) {
  if (before.presentationId !== tv.presentationId) return false;
  if (samePaint(before, tv)) return true;
  return (
    tv.keepVisuals &&
    tv.revision > before.revision &&
    tv.target === before.target &&
    before.pairingRevision != null &&
    before.pairingRevision === tv.pairingRevision &&
    !!before.presentationId &&
    (tv.visualResult?.requestId === id ||
      tv.activeVisuals?.some((c) => c.requestId === id) ||
      tv.visualReceipts?.some((c) => c.requestId === id))
  );
}

/** Once a TV reports a member painted, its later expiry cannot undo that
 * receipt. A new picture, pairing or Show cannot confirm the old request. */
export function visualProgress(request: Request, screens: ScreenSummary[]) {
  let awaitingSequence = false;
  const missing = new Set(request.missing);
  const waiting: Receipt[] = [];
  for (const receipt of request.waiting) {
    const { before, members } = receipt;
    const tv = screens.find((s) => s.target === before.target);
    if (!tv?.activeVisuals || !sameVisualRequest(before, tv, request.id)) {
      missing.add(before.target);
      continue;
    }
    const result = tv.visualResult;
    if (result?.requestId === request.id) {
      if (result.state === (request.clear ? "cleared" : "painted")) continue;
      if (result.state === "missed") {
        missing.add(before.target);
        continue;
      }
    }
    // A timed cue may have expired before Stop reached the host.
    if (
      request.clear &&
      !tv.activeVisuals.some(
        (c) =>
          members.includes(c.id) &&
          before.activeVisuals?.some((old) => old.seq === c.seq),
      )
    )
      continue;
    if (tv.visualSeq === before.visualSeq) {
      awaitingSequence = true;
      waiting.push(receipt);
      continue;
    }
    if (request.clear) {
      missing.add(before.target);
      continue;
    }
    // Another cue can take over the last-result field while this request
    // still has live members. Check each outstanding occurrence separately.
    const pending = members.filter((id) => {
      const retired = tv.visualReceipts?.find(
        (c) => c.requestId === request.id && c.id === id,
      );
      if (retired) {
        // Another GM may have stopped a pending play before its first paint.
        if (retired.state !== "painted") missing.add(before.target);
        return false;
      }
      const member = tv.activeVisuals?.find(
        (c) => c.id === id && c.requestId === request.id,
      );
      if (!member && result?.requestId !== request.id) {
        missing.add(before.target);
        return false;
      }
      return !member?.painted;
    });
    if (pending.length)
      waiting.push(
        pending.length === members.length
          ? receipt
          : { before, members: pending },
      );
  }
  return {
    awaitingSequence,
    next:
      waiting.length === request.waiting.length &&
      waiting.every((r, i) => r === request.waiting[i])
        ? request
        : { ...request, waiting, missing: [...missing] },
  };
}

/** A deliberate stop or restart supersedes only those specific cue IDs on
 * the selected screens. Other pending members retain their own deadlines. */
export function addVisualRequest(requests: Request[], request: Request) {
  const pending = requests.flatMap((prior) => {
    const waiting = prior.waiting.flatMap((receipt) => {
      const next = request.waiting.find((r) =>
        sameVisualRequest(receipt.before, r.before, prior.id),
      );
      if (!next) return [receipt];
      const members = receipt.members.filter(
        (id) => !next.members.includes(id),
      );
      return members.length ? [{ ...receipt, members }] : [];
    });
    return waiting.length ? [{ ...prior, waiting }] : [];
  });
  return [...pending, request];
}

export function visualWarning(request: Request, timeout = false) {
  const targets = new Set(request.missing);
  if (timeout)
    for (const { before } of request.waiting) targets.add(before.target);
  const labels = messages[request.kind];
  return targets.size
    ? (request.clear ? labels.unclear : labels.missed) +
        screenNames([...targets]) +
        "."
    : "";
}

/** The GM may change the selected audience or lose one TV while a request
 * is in flight. Keep the delivery report independent of the picker. */
export function useVisualDelivery(live: SceneTarget, switching: boolean) {
  const { controller, status, screens } = live.playback;
  const busy = useStore(controller.state, (s) => s.busy);
  const blocked = switching || live.playback.blocked;
  const show = live.target?.key;
  const [requests, setRequests] = useState<Request[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [sending, setSending] = useState(0);
  const results = requests.map((r) => visualProgress(r, screens));
  if (results.some((r, i) => r.next !== requests[i]))
    setRequests(results.map((r) => r.next));

  const checking = requests.some((r) => r.waiting.length);
  const latest = requests.at(-1);
  const watching = live.target?.picture.some(
    (s) => s.visualCues?.length || s.activeVisuals?.length,
  );
  const interval = checking || queue.length ? 140 : watching ? 400 : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void controller.poll();
    }, interval);
    return () => window.clearInterval(timer);
  }, [controller, interval]);

  const finish = useEffectEvent((id: string) => {
    const request = requests.find((r) => r.id === id);
    if (request?.waiting.length) {
      const warning = visualWarning(request, true);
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

  async function dispatch(
    group: ScreenSummary[],
    action?: VisualAction,
    queuedAt?: number,
  ) {
    if (!status) return;
    setSending((n) => n + 1);
    const id = itemId();
    const request = visualRequest(id, group, action);
    if (action && ("cueId" in action || "groupId" in action))
      request.binding = visualBinding(group, action);
    setRequests((current) => addVisualRequest(current, request));
    try {
      await controller.visual(status.epoch, group, id, action, queuedAt);
    } catch (e) {
      setRequests((current) => current.filter((r) => r.id !== id));
      setErrors((current) => [...current, errorMessage(e)]);
    } finally {
      setSending((n) => n - 1);
    }
  }

  // Serialize starts through the host's sequence receipt, not the paint
  // report. A second button press can arrive while the first is in flight.
  const awaiting = !!sending || results.some((r) => r.awaitingSequence);
  const drain = useEffectEvent(() => {
    const entry = queue[0];
    if (!entry) return;
    function drop(message: string) {
      setQueue((current) => current.filter((q) => q !== entry));
      setErrors((current) => [...current, message]);
    }
    if (blocked || show !== entry.show || !status || busy === "show") {
      setQueue([]);
      return;
    }
    if (performance.now() - entry.at >= visualWindow)
      return drop(
        "Visual cue expired before the screens were ready. Try again.",
      );
    const group = screens.filter((s) =>
      entry.screens.some((t) => t.target === s.target),
    );
    if (visualBinding(group, entry.action) !== entry.binding)
      return drop(
        "The visual cue or its screens changed. Check the cue and try again.",
      );
    const { warning, waiting } = visualAvailability(group);
    if (warning) return drop(warning);
    const latest = controller.state.getState();
    if (waiting || awaiting || latest.busy || latest.status !== status) return;
    setQueue((current) => current.filter((q) => q !== entry));
    void dispatch(group, entry.action, entry.at);
  });
  useLayoutEffect(() => {
    const first = queue[0];
    if (!first) return;
    let active = true;
    queueMicrotask(() => {
      if (active) drain();
    });
    const timer = window.setTimeout(
      () => drain(),
      first.at + visualWindow - performance.now() + 1,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [queue, show, status, blocked, busy, awaiting]);

  // Stop all audio must also retire linked sounds waiting for a redraw.
  useEffect(() => {
    const silence = () =>
      setQueue((current) =>
        current.filter(
          ({ action, screens }) =>
            action.visualOnly ||
            !screens.some((s) =>
              s.visualCues?.some(
                (c) => c.trackId && members(s, action).includes(c.id),
              ),
            ),
        ),
      );
    window.addEventListener("scene-audition", silence);
    return () => window.removeEventListener("scene-audition", silence);
  }, []);

  function send(group: ScreenSummary[], action?: VisualAction) {
    if (!status) return;
    setErrors([]);
    if (!action || !("cueId" in action || "groupId" in action)) {
      setQueue((current) =>
        current.filter((q) => !interrupted(q, group, action)),
      );
      void dispatch(group, action);
      return;
    }
    if (blocked || !show || !group.length) return;
    const binding = visualBinding(group, action);
    if (results.some((r) => r.awaitingSequence && r.next.binding === binding))
      return;
    const at = performance.now();
    setQueue((current) => [
      ...current.filter((q) => q.binding !== binding),
      { show, binding, action, screens: group, at },
    ]);
  }

  return {
    send,
    warning: [...new Set([...errors, ...requests.map((r) => visualWarning(r))])]
      .filter(Boolean)
      .join(" "),
    message:
      !checking && latest
        ? (latest.clear
            ? messages[latest.kind].stopped
            : messages[latest.kind].shown) + screenNames(latest.targets)
        : "",
    dismiss() {
      setQueue([]);
      setErrors([]);
      setRequests((current) => current.filter((r) => r.waiting.length));
    },
  };
}
