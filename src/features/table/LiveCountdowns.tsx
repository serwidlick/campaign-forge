import { useEffect, useState } from "react";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import { choice } from "@/features/scenes/scene-style";
import { errorMessage } from "@/lib/tauri";
import type { CountdownAction, ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import type { Controller } from "./use-playback";

export function LiveCountdowns({
  controller,
  epoch,
  screens,
  disabled,
  setError,
}: {
  controller: Controller;
  epoch: string;
  screens: ScreenSummary[];
  disabled: boolean;
  setError: (message: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(() => controller.hostNow(epoch));
  // Keep controls in number order even when the GM changes paint order.
  const clocks = screens[0]?.countdowns
    ?.slice()
    .sort((a, b) => a.number - b.number);
  const running = clocks?.some(
    (clock) => clock.untilMs != null && (now == null || clock.untilMs > now),
  );
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(controller.hostNow(epoch));
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [controller, epoch, running]);
  async function apply(id: string, op: CountdownAction) {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      await controller.countdown(epoch, screens, id, op);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSending(false);
    }
  }
  const waiting = screens.some(
    (screen) =>
      screen.display !== "showing" ||
      screen.pendingPlayback ||
      screen.visualBusy,
  );
  return (
    <fieldset
      disabled={disabled || sending || waiting}
      aria-busy={waiting}
      className="min-w-0 shrink-0 space-y-1 text-xs"
    >
      <legend className="mb-1 max-w-full truncate font-medium text-ink-300">
        {clocks?.length === 1 ? "Countdown" : "Countdowns"} ·{" "}
        {screenNames(screens.map((s) => s.target))}
      </legend>
      {clocks?.map((clock) => {
        const ms =
          clock.untilMs == null || now == null
            ? clock.remainingMs
            : Math.min(clock.remainingMs, Math.max(0, clock.untilMs - now));
        const active = clock.untilMs != null && ms > 0;
        const label = active
          ? "Pause"
          : !ms
            ? "Restart"
            : ms < clock.durationMs
              ? "Resume"
              : "Start";
        return (
          <div
            role="group"
            aria-label={"Countdown " + clock.number}
            key={clock.id}
            className="flex flex-wrap items-center gap-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1"
          >
            <span className="text-ink-400">{clock.number}.</span>
            <span className="mr-auto font-mono text-base font-bold tabular-nums text-ink-100">
              {countdownText(ms)}
            </span>
            <button
              type="button"
              className={choice + " w-16 justify-center text-ember-300"}
              onClick={() => void apply(clock.id, active ? "pause" : "start")}
            >
              {label}
            </button>
            <button
              type="button"
              className={choice}
              disabled={!active && ms === clock.durationMs}
              onClick={() => void apply(clock.id, "reset")}
            >
              Reset
            </button>
          </div>
        );
      })}
      {waiting && (
        <p role="status" className="sr-only">
          Waiting for the screens to confirm this picture.
        </p>
      )}
    </fieldset>
  );
}
