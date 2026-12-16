import { useEffect, useEffectEvent, useRef, useState } from "react";
import { itemId } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { samePaint } from "./screen-status";
import type { SceneTarget } from "./use-scene-target";

type Request = {
  id: string;
  clear: boolean;
  targets: number[];
  waiting: ScreenSummary[];
  missing: number[];
};

/** Remember each TV's first terminal result, even while a slower peer is
 * waiting. A new picture, pairing or Show cannot acknowledge the old cue. */
function progress(request: Request, screens: ScreenSummary[]) {
  let awaitingSequence = false;
  const missing = [...request.missing];
  const waiting = request.waiting.filter((before) => {
    const tv = screens.find((s) => s.target === before.target);
    if (
      tv &&
      samePaint(tv, before) &&
      tv.presentationId === before.presentationId
    ) {
      if (tv.visualSeq === before.visualSeq) {
        awaitingSequence = true;
        return true;
      }
      const result = tv.visualResult;
      if (result?.requestId === request.id) {
        if (result.state === "pending") return true;
        if (result.state === (request.clear ? "cleared" : "painted"))
          return false;
      }
    }
    missing.push(before.target);
    return false;
  });
  return {
    awaitingSequence,
    next:
      waiting.length === request.waiting.length
        ? request
        : { ...request, waiting, missing },
  };
}

/** The GM may change the selected audience or lose one TV while a request
 * is in flight. Keep the delivery report independent of the picker. */
export function useVisualDelivery(live: SceneTarget) {
  const { controller, status, screens } = live.playback;
  const [request, setRequest] = useState<Request>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const flight = useRef(false);
  const result = request && progress(request, screens);
  if (result && result.next !== request) setRequest(result.next);

  const checking = !!request?.waiting.length;
  const watching = live.target?.picture.some(
    (s) => s.visualCues?.length || s.visualCue,
  );
  // An automatic cue or another GM's one-second cue may start and end
  // between normal still-picture polls. Only watch while this panel is open.
  const interval = checking ? 140 : watching ? 400 : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void controller.poll();
    }, interval);
    return () => window.clearInterval(timer);
  }, [controller, interval]);

  const finish = useEffectEvent((id: string) => {
    if (request?.id !== id) return;
    if (request.waiting.length) {
      const missing = [
        ...request.missing,
        ...request.waiting.map((s) => s.target),
      ];
      setError("Visual delivery unconfirmed on " + screenNames(missing) + ".");
    }
    setRequest(undefined);
  });
  const id = request?.id;
  useEffect(() => {
    if (!id) return;
    const timer = window.setTimeout(() => finish(id), checking ? 4500 : 3000);
    return () => window.clearTimeout(timer);
  }, [id, checking]);

  async function send(
    group: ScreenSummary[],
    cueId?: string,
    visualOnly?: boolean,
  ) {
    if (flight.current || !status) return;
    flight.current = true;
    setSending(true);
    setError("");
    const id = itemId();
    setRequest({
      id,
      targets: group.map((s) => s.target),
      waiting: group,
      missing: [],
      clear: !cueId,
    });
    try {
      await controller.visual(
        status.epoch,
        group,
        id,
        cueId ? { cueId, visualOnly } : undefined,
      );
    } catch (e) {
      setRequest(undefined);
      setError(errorMessage(e));
    } finally {
      flight.current = false;
      setSending(false);
    }
  }

  return {
    send,
    busy: sending || !!result?.awaitingSequence,
    warning:
      error ||
      (request?.missing.length
        ? (request.clear
            ? "Clear unconfirmed on "
            : "No paint confirmation from ") +
          screenNames(request.missing) +
          "."
        : ""),
    message: request
      ? (checking
          ? "Sending to "
          : request.clear
            ? "Clear sent to "
            : "Shown on ") + screenNames(request.targets)
      : "",
    dismiss() {
      setError("");
      if (!checking) setRequest(undefined);
    },
  };
}
