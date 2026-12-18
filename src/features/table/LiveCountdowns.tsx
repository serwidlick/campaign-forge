import { useEffect, useEffectEvent, useRef, useState } from "react";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import { choice } from "@/features/scenes/scene-style";
import { errorMessage } from "@/lib/tauri";
import type { CountdownAction, ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { visualWindow } from "./screen-visuals";
import type { Controller } from "./use-playback";

type Pending = {
  id: string;
  op: CountdownAction;
  label: string;
  number: number;
  key: string;
  previous?: string;
  clickedAt: number;
};

// A redraw can advance the picture revision without changing the clock.
// Bind each press to its own layer and the whole Show's sequence vector.
function clockKey(
  epoch: string,
  screens: ScreenSummary[],
  id: string,
  advance = 0,
) {
  return JSON.stringify([
    epoch,
    screens.map((s) => [
      s.target,
      s.pairingRevision,
      s.presentationId,
      s.countdownSeq == null ? null : s.countdownSeq + advance,
      s.countdowns?.find((c) => c.id === id),
    ]),
  ]);
}

function cancelled(queue: Pending[]) {
  return (
    "Countdown change cancelled. Check " +
    queue.map((q) => `Countdown ${q.number} (${q.label})`).join(", ") +
    "."
  );
}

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
  const [queue, setQueue] = useState<Pending[]>([]);
  const dispatched = useRef<Pending>(undefined);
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
  function apply(
    { id, number }: NonNullable<ScreenSummary["countdowns"]>[number],
    op: CountdownAction,
    label: string,
    clickedAt: number,
  ) {
    if (!queue.length) setError("");
    const key = clockKey(epoch, screens, id);
    setQueue((current) =>
      current.some((q) => q.id === id)
        ? current
        : [...current, { id, number, op, label, key, clickedAt }],
    );
  }
  const first = queue[0];
  const key = first && clockKey(epoch, screens, first.id);
  // A Show that is replaced or loses its last clock can unmount this
  // panel before a pending command sees the change.
  const retire = useEffectEvent(() => {
    const unsent = queue.filter((q) => q !== dispatched.current);
    if (unsent.length) setError(cancelled(unsent));
  });
  useEffect(() => () => retire(), []);
  const failed = useEffectEvent((request: Pending, error: unknown) => {
    const rest = queue.slice(1);
    setError(
      `Countdown ${request.number} (${request.label}). ${errorMessage(error)}` +
        (rest.length ? " " + cancelled(rest) : ""),
    );
    setQueue([]);
  });
  const drain = useEffectEvent(async (request: Pending) => {
    if (request !== first || dispatched.current === request) return;
    if (
      unavailable ||
      performance.now() - request.clickedAt >= visualWindow ||
      (key !== request.key && key !== request.previous)
    ) {
      setError(cancelled(queue));
      setQueue([]);
      return;
    }
    if (updatingPicture || key !== request.key) return;
    dispatched.current = request;
    try {
      await controller.countdown(
        epoch,
        screens,
        request.id,
        request.op,
        request.clickedAt,
      );
      // The host increments the shared sequence once on every targeted TV.
      // A poll can lag the receipt, or already show it when a new press arrives.
      setQueue((current) =>
        current.slice(1).map((q) =>
          q.key === clockKey(epoch, screens, q.id)
            ? {
                ...q,
                previous: q.key,
                key: clockKey(epoch, screens, q.id, 1),
              }
            : q,
        ),
      );
    } catch (error) {
      failed(request, error);
    }
  });
  useEffect(() => {
    if (!first) return;
    const waiting =
      !unavailable &&
      ((updatingPicture && key === first.key) || key === first.previous);
    const timer = window.setTimeout(
      () => void drain(first),
      waiting
        ? Math.max(0, first.clickedAt + visualWindow - performance.now()) + 1
        : 0,
    );
    // An in-progress poll may have prevented the post-command status read.
    const poll =
      key === first.previous
        ? window.setInterval(() => void controller.poll(), 150)
        : undefined;
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, [first, key, updatingPicture, unavailable, controller]);
  return (
    <fieldset
      disabled={unavailable}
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
        const pending = queue.find((q) => q.id === clock.id);
        const resetDisabled = !!pending || (!active && ms === clock.durationMs);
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
            <span role="status" className="sr-only">
              {pending && `Countdown ${clock.number}, ${pending.label} pending`}
            </span>
            <button
              type="button"
              className={
                choice +
                " min-w-16 justify-center text-ember-300 aria-disabled:cursor-wait"
              }
              aria-disabled={!!pending}
              onClick={(e) =>
                !pending &&
                apply(clock, active ? "pause" : "start", label, e.timeStamp)
              }
            >
              {pending && pending.op !== "reset"
                ? pending.label + " pending"
                : label}
            </button>
            <button
              type="button"
              className={
                choice +
                (pending?.op === "reset"
                  ? " text-ember-300"
                  : " aria-disabled:opacity-40")
              }
              aria-disabled={resetDisabled}
              onClick={(e) =>
                !resetDisabled && apply(clock, "reset", "Reset", e.timeStamp)
              }
            >
              {pending?.op === "reset" ? "Reset pending" : "Reset"}
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}
