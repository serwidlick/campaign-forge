import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { ScreenSummary } from "@/lib/types";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import { clocksAtRisk } from "./now-playing-screens";
import type { Controller } from "./use-playback";

type Props = { controller: Controller; screens: ScreenSummary[] };

export function ClockLoss({ controller, screens }: Props) {
  const epoch = useStore(controller.state, (s) => s.status?.epoch);
  const [now, setNow] = useState(() =>
    epoch ? controller.hostNow(epoch) : undefined,
  );
  const running = screens.some((s) =>
    s.countdowns?.some((c) => c.untilMs != null),
  );
  useEffect(() => {
    if (!epoch || !running) return;
    const timer = window.setInterval(
      () => setNow(controller.hostNow(epoch)),
      500,
    );
    return () => window.clearInterval(timer);
  }, [epoch, controller, running]);
  const clocks = clocksAtRisk(screens, now);
  if (!clocks.length) return null;
  return (
    <div className="space-y-1 text-xs text-amber-200">
      <p>Showing a new scene resets these clocks.</p>
      {clocks.map((c) => (
        <p className="tabular-nums" key={c.target + "-" + c.id}>
          Screen {c.target} · Countdown {c.number} ·{" "}
          {c.untilMs == null
            ? countdownText(c.remainingMs) + " paused"
            : typeof now === "number"
              ? countdownText(Math.max(0, c.untilMs - now)) + " remaining"
              : "running"}
        </p>
      ))}
    </div>
  );
}
