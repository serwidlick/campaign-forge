import { useEffect, useEffectEvent, useRef, useState } from "react";
import { itemId } from "@/features/scenes/model";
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

type Request = {
  id: string;
  clear: boolean;
  targets: number[];
  waiting: ScreenSummary[];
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
};

/** Remember each TV's first terminal result, even while a slower peer is
 * waiting. A new picture, pairing or Show cannot acknowledge the old cue. */
function progress(
  request: Request,
  screens: ScreenSummary[],
  channel: VisualChannel,
) {
  let awaitingSequence = false;
  const sequence = channel === "weather" ? "weatherSeq" : "visualSeq";
  const missing = [...request.missing];
  const waiting = request.waiting.filter((before) => {
    const tv = screens.find((s) => s.target === before.target);
    if (
      tv &&
      samePaint(tv, before) &&
      tv.presentationId === before.presentationId
    ) {
      if (tv[sequence] === before[sequence]) {
        awaitingSequence = true;
        return true;
      }
      // Another layer can take over the most recent weather receipt while
      // this one is still painting. Follow the original occurrence only.
      if (channel === "weather" && !request.clear) {
        const layer = tv.weatherCues?.find(
          (cue) => cue.requestId === request.id,
        );
        if (layer) return !layer.painted;
      }
      const result = channel === "weather" ? tv.weatherResult : tv.visualResult;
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
function useVisualRequest(live: SceneTarget, channel: VisualChannel) {
  const { controller, status, screens } = live.playback;
  const weather = channel === "weather";
  const labels = messages[channel];
  const [request, setRequest] = useState<Request>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const flight = useRef(false);
  const result = request && progress(request, screens, channel);
  if (result && result.next !== request) setRequest(result.next);

  const checking = !!request?.waiting.length;

  const finish = useEffectEvent((id: string) => {
    if (request?.id !== id) return;
    if (request.waiting.length) {
      const missing = [
        ...request.missing,
        ...request.waiting.map((s) => s.target),
      ];
      setError(
        (weather ? "Weather" : "Visual") +
          " delivery unconfirmed on " +
          screenNames(missing) +
          ".",
      );
    }
    setRequest(undefined);
  });
  const id = request?.id;
  useEffect(() => {
    if (!id) return;
    const timer = window.setTimeout(() => finish(id), checking ? 4500 : 3000);
    return () => window.clearTimeout(timer);
  }, [id, checking]);

  async function send(group: ScreenSummary[], action?: VisualAction) {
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
      clear: !action || "stopCueId" in action,
    });
    try {
      await controller.visual(status.epoch, group, id, action, channel);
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
    checking,
    busy: sending || !!result?.awaitingSequence,
    warning:
      error ||
      (request?.missing.length
        ? (request.clear ? labels.unclear : labels.missed) +
          screenNames(request.missing) +
          "."
        : ""),
    message: request
      ? (checking
          ? "Sending to "
          : request.clear
            ? labels.stopped
            : labels.shown) + screenNames(request.targets)
      : "",
    dismiss() {
      setError("");
      if (!checking) setRequest(undefined);
    },
  };
}

// The two channels have independent sequences, acknowledgements and flight
// guards. Share one poll loop so an active ambience never doubles the traffic.
export function useVisualDelivery(live: SceneTarget) {
  const { controller } = live.playback;
  const visual = useVisualRequest(live, "visual");
  const weather = useVisualRequest(live, "weather");
  const watching = live.target?.picture.some(
    (s) => s.visualCues?.length || s.visualCue || activeWeather(s).length,
  );
  const interval =
    visual.checking || weather.checking ? 140 : watching ? 400 : 0;
  useEffect(() => {
    if (!interval) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void controller.poll();
    }, interval);
    return () => window.clearInterval(timer);
  }, [controller, interval]);
  return { visual, weather };
}
