import { useEffect, useEffectEvent, useRef, useState } from "react";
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
  updating,
  setError,
}: {
  controller: Controller;
  epoch: string;
  screens: ScreenSummary[];
  disabled: boolean;
  updating: boolean;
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
  const [queued, setQueued] = useState<{
    id: string;
    op: CountdownAction;
    key: string;
    expires: number;
  }>();
  const delivered = useRef<typeof queued>(undefined);
  const unavailable =
    disabled ||
    screens.some(
      (s) =>
        s.failed ||
        s.background ||
        s.pendingPlayback ||
        s.phase !== "connected" ||
        (s.display !== "showing" && s.display !== "sending"),
    );
  const updatingPicture =
    updating ||
    screens.some(
      (s) => s.display === "sending" || s.visualBusy || s.motionFrame,
    );
  // A camera move can advance the frame revision. A new Show, pairing,
  // competing clock command or changed layer must retire this request.
  const clockKey = (id: string) =>
    JSON.stringify([
      epoch,
      screens.map((s) => [
        s.target,
        s.pairingRevision,
        s.presentationId,
        s.countdownSeq,
        s.countdowns?.find((c) => c.id === id),
      ]),
    ]);
  async function send(id: string, op: CountdownAction) {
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
  function apply(id: string, op: CountdownAction, clickedAt: number) {
    if (!updatingPicture) return void send(id, op);
    setQueued({ id, op, key: clockKey(id), expires: clickedAt + 3000 });
  }
  const key = queued && clockKey(queued.id);
  const finish = useEffectEvent((request: NonNullable<typeof queued>) => {
    if (request !== queued || delivered.current === request) return;
    delivered.current = request;
    setQueued(undefined);
    if (
      unavailable ||
      updatingPicture ||
      request.key !== key ||
      performance.now() >= request.expires
    ) {
      setError("Countdown change cancelled. Check the current clock.");
      return;
    }
    void send(request.id, request.op);
  });
  useEffect(() => {
    if (!queued) return;
    const pending = updatingPicture && !unavailable && key === queued.key;
    const timer = window.setTimeout(
      () => finish(queued),
      pending ? Math.max(0, queued.expires - performance.now()) + 1 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [queued, key, updatingPicture, unavailable]);
  return (
    <fieldset
      disabled={unavailable || sending}
      aria-busy={!!queued || sending}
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
              onClick={(e) =>
                apply(clock.id, active ? "pause" : "start", e.timeStamp)
              }
            >
              {queued?.id === clock.id ? "Queued" : label}
            </button>
            <button
              type="button"
              className={choice}
              disabled={!active && ms === clock.durationMs}
              onClick={(e) => apply(clock.id, "reset", e.timeStamp)}
            >
              Reset
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}
