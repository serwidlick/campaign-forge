import { useEffect, useId, useState, type ReactNode } from "react";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import type { SceneTarget } from "./use-scene-target";

const tabs = ["Scene", "Visuals", "Sounds"] as const;
type Tab = (typeof tabs)[number];

// Use the host's public roster and clock, even when the operator watches a
// different TV. This readout has no controls and never polls the host.
function RunningStatus({ live }: { live: SceneTarget }) {
  const { controller, status } = live.playback;
  const first = live.target?.picture[0];
  const epoch = status?.epoch;
  const clocks =
    first?.countdowns?.filter(
      (c) => c.untilMs != null || c.remainingMs < c.durationMs,
    ) ?? [];
  const [now, setNow] = useState(() =>
    epoch ? controller.hostNow(epoch) : undefined,
  );
  const ticking = clocks.some(
    (c) => c.untilMs != null && (now == null || now < c.untilMs),
  );
  useEffect(() => {
    if (!epoch || !ticking) return;
    const tick = () => setNow(controller.hostNow(epoch));
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [ticking, controller, epoch]);
  const turns = Object.values(first?.turnRosters ?? {}).flatMap((board) =>
    board.running && board.current != null && board.names[board.current]
      ? ["Turn · " + board.names[board.current]]
      : [],
  );
  if (!turns.length && !clocks.length) return null;
  return (
    <div className="flex max-h-14 shrink-0 flex-wrap gap-x-3 gap-y-1 overflow-auto text-xs tabular-nums text-amber-100">
      {clocks.map((c) => (
        <span key={c.id}>
          Clock {c.number} ·{" "}
          {countdownText(
            c.untilMs == null || now == null
              ? c.remainingMs
              : Math.max(0, Math.min(c.remainingMs, c.untilMs - now)),
          )}
          {c.untilMs == null && c.remainingMs > 0 ? " paused" : ""}
        </span>
      ))}
      {turns.map((turn, index) => (
        <span className="break-words" key={index}>
          {turn}
        </span>
      ))}
    </div>
  );
}

/** Keep inactive tools mounted so a tab change never interrupts delivery,
 * discards a private roll or redirects a visual cue. */
export function PlayingTabs({
  live,
  scene,
  visuals,
  sounds,
  hasControls,
}: {
  live: SceneTarget;
  scene: ReactNode;
  visuals: ReactNode;
  sounds: ReactNode;
  hasControls: boolean;
}) {
  const id = useId();
  const [choice, choose] = useState<Tab>();
  const picture = live.target?.picture ?? [];
  const count =
    picture.find((s) => s.visualCues?.length)?.visualCues?.length ?? 0;
  const soundCount = live.state?.cues.length ?? 0;
  const hasVisuals = count > 0 || picture.some((s) => s.activeVisuals?.length);
  const enabled = (tab: Tab) =>
    tab === "Scene" || (tab === "Visuals" ? hasVisuals : soundCount > 0);
  const selected =
    choice && enabled(choice)
      ? choice
      : hasControls
        ? "Scene"
        : hasVisuals
          ? "Visuals"
          : soundCount
            ? "Sounds"
            : "Scene";
  const panels = { Scene: scene, Visuals: visuals, Sounds: sounds };
  return (
    <>
      {live.target && (
        <div
          role="tablist"
          aria-label="Live controls"
          className="grid shrink-0 grid-cols-3 rounded-lg bg-ink-950 p-1"
          onKeyDown={(e) => {
            const list = tabs.filter(enabled);
            const at = list.indexOf(selected);
            const index =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? list.length - 1
                  : e.key === "ArrowLeft"
                    ? (at + list.length - 1) % list.length
                    : e.key === "ArrowRight"
                      ? (at + 1) % list.length
                      : -1;
            if (index < 0) return;
            e.preventDefault();
            const next = list[index]!;
            choose(next);
            document.getElementById(id + next)?.focus();
          }}
        >
          {tabs.map((tab) => (
            <button
              key={tab}
              role="tab"
              type="button"
              id={id + tab}
              aria-selected={selected === tab}
              aria-controls={id + "panel" + tab}
              tabIndex={selected === tab ? 0 : -1}
              disabled={!enabled(tab)}
              onClick={() => choose(tab)}
              className="min-h-8 rounded-md px-0.5 text-xs font-semibold text-ink-300 enabled:hover:text-ink-100 disabled:text-ink-500 aria-selected:bg-ink-700 aria-selected:text-ember-200"
            >
              {tab}
              {tab !== "Scene" && (
                <span className="ml-1 font-normal tabular-nums">
                  {" "}
                  {tab === "Visuals" ? count : soundCount}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {live.target && <RunningStatus key={live.target.key} live={live} />}
      {tabs.map((tab) => (
        <div
          id={id + "panel" + tab}
          key={tab}
          role="tabpanel"
          aria-labelledby={id + tab}
          hidden={selected !== tab || !live.target}
          className="relative min-h-0 min-w-0 flex-1 @min-[46rem]/now:overflow-y-auto"
        >
          {panels[tab]}
        </div>
      ))}
    </>
  );
}
