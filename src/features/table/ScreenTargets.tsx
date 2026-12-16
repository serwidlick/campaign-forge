import { Monitor, PanelsTopLeft, Plus } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useStore } from "zustand";

import { Button } from "@/components/Button";
import type { ScreenSummary } from "@/lib/types";
import type { createScreenController } from "./screen-controller";
import {
  displayLabel,
  maxScreens,
  pairingScreen,
  pendingCue,
  screenAudience,
} from "./screen-status";

type Controller = ReturnType<typeof createScreenController>;

function summary(s: ScreenSummary, compact: boolean) {
  if (s.failed) return "Presentation failed";
  if (s.display === "showing" && s.title)
    return s.title + (s.variant ? " · Live only" : "");
  if (compact && s.lastConfirmed && s.display !== "showing")
    return displayLabel(s) + " · Last confirmed · " + s.lastConfirmed;
  return displayLabel(s);
}

/** Scenes and screen management share the same selection. */
export function ScreenTargets({
  controller,
  disabled,
  connect,
  compact = false,
  children,
}: {
  controller: Controller;
  disabled: boolean;
  connect?: () => void;
  compact?: boolean;
  children?: ReactNode;
}) {
  const { status, uncertain } = useStore(controller.state);
  const list = useRef<HTMLDivElement>(null);
  const target = status?.target;
  useLayoutEffect(() => {
    const rail = list.current;
    const active = rail?.querySelector<HTMLButtonElement>(
      '[aria-pressed="true"]',
    );
    if (!rail || !active) return;
    if (!compact) {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    // Only pan the destination row. scrollIntoView also moves the editor.
    const bounds = rail.getBoundingClientRect();
    const button = active.getBoundingClientRect();
    if (button.left < bounds.left) rail.scrollLeft += button.left - bounds.left;
    else if (button.right > bounds.right)
      rail.scrollLeft += button.right - bounds.right;
  }, [target, compact]);
  if (!status) return null;
  const screens = status.screens ?? [];
  const { screens: connected } = screenAudience(status);
  const waiting = pairingScreen(status);
  const selected = connected.find((s) => s.target === target);
  const row = compact ? connected : screens;
  const unconfirmed = compact ? "Unconfirmed · Retrying…" : "Unconfirmed";
  const description = (s: ScreenSummary) =>
    uncertain
      ? unconfirmed
      : [summary(s, compact), pendingCue(s)].filter(Boolean).join(" · ");
  const paged = (s: ScreenSummary) =>
    compact &&
    !uncertain &&
    !s.failed &&
    s.display === "showing" &&
    s.pages > 1;
  const option = (s: ScreenSummary) =>
    (paged(s) ? "Page " + s.page + "/" + s.pages + " · " : "") + description(s);
  const hint = (s: ScreenSummary) =>
    option(s) + (paged(s) ? " · Turn pages in Manage screens." : "");
  const showAll =
    connected.length > 1 || (target === 0 && connected.length > 0);
  const options = compact && showAll;
  const many = connected.length > 2;
  // Compact is the Scenes bottom bar: one line per destination, details in
  // the tooltip and the accessible description.
  const buttonClass = compact
    ? "flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border border-ink-700 px-3 text-[13px] whitespace-nowrap text-ink-200 transition-colors enabled:hover:bg-ink-800 disabled:opacity-60 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
    : "min-w-0 rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 text-left text-xs transition-colors enabled:hover:border-ink-500 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/10";
  const dot = (s: ScreenSummary) =>
    uncertain || s.failed
      ? "bg-amber-300"
      : s.display === "showing"
        ? "bg-green-400"
        : "bg-ink-500";
  const pairing = () => (connect ? connect() : void controller.connect());
  // Pairing sits right after the destinations it adds to.
  const pair =
    (screens.length < maxScreens || waiting) &&
    (!waiting || compact) &&
    (compact && !waiting && connected.length ? (
      <button
        type="button"
        aria-label="Add screen"
        title="Add screen"
        className="flex size-8 shrink-0 items-center justify-center rounded-[7px] text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40"
        disabled={disabled}
        onClick={pairing}
      >
        <Plus size={15} aria-hidden />
      </button>
    ) : (
      <Button
        size="sm"
        variant={waiting || !connected.length ? "primary" : "ghost"}
        className="shrink-0"
        disabled={disabled}
        onClick={pairing}
      >
        {!waiting && <Plus size={14} aria-hidden />}
        {waiting
          ? waiting.phase === "pending"
            ? "Check phrase"
            : "Finish pairing"
          : connected.length
            ? "Add screen"
            : "Connect a screen"}
      </Button>
    ));
  return (
    <div className="min-w-0 space-y-1">
      <div
        className={
          compact
            ? "flex items-center gap-2"
            : "flex flex-wrap items-center gap-2"
        }
      >
        <div
          className={
            options
              ? "@container/destinations flex min-w-0 flex-1 items-center gap-2"
              : "contents"
          }
        >
          {options && (
            <select
              aria-label="Present to"
              title={
                selected
                  ? hint(selected)
                  : "Select the destination for Preview and Show"
              }
              className={
                "h-8 w-full min-w-0 truncate rounded-[7px] border border-ember-400 bg-ink-950 px-2 text-[13px] text-ember-300 disabled:opacity-60 " +
                (many ? "" : "@min-[31rem]/destinations:hidden")
              }
              disabled={disabled}
              value={selected || target === 0 ? target : ""}
              onChange={(event) =>
                void controller.select(status, Number(event.target.value))
              }
            >
              {!selected && target !== 0 && (
                <option disabled value="">
                  Select a screen
                </option>
              )}
              {connected.map((s) => (
                <option key={s.target} value={s.target}>
                  Screen {s.target} · {option(s)}
                </option>
              ))}
              <option value={0}>
                All screens ·{" "}
                {uncertain ? unconfirmed : connected.length + " connected"}
              </option>
            </select>
          )}
          <div
            ref={list}
            role="group"
            aria-label={compact ? "Destination" : "Screens"}
            className={
              (compact
                ? "flex min-w-0 gap-1.5 overflow-x-auto empty:hidden"
                : "grid w-full grid-cols-2 gap-2 sm:grid-cols-3") +
              (options
                ? many
                  ? " hidden!"
                  : " @max-[31rem]/destinations:hidden"
                : "")
            }
          >
            {row.map((s) => {
              if (compact)
                return (
                  <button
                    type="button"
                    key={s.target}
                    className={buttonClass}
                    title={hint(s)}
                    aria-description={option(s)}
                    aria-pressed={target === s.target}
                    disabled={disabled}
                    onClick={() => {
                      if (target !== s.target)
                        void controller.select(status, s.target);
                    }}
                  >
                    {/* Keep the same footprint when a TV is paged or blanked. */}
                    <span className="flex flex-col items-center leading-[14px] tabular-nums">
                      Screen {s.target}
                      {paged(s) && (
                        <span className="text-[11px] text-ink-300">
                          <span className="sr-only">Page </span>
                          {s.page}/{s.pages}
                        </span>
                      )}
                    </span>
                    <span
                      aria-hidden
                      className={
                        "size-1.5 shrink-0 rounded-full " +
                        (uncertain || s.failed || s.display === "showing"
                          ? dot(s)
                          : "invisible")
                      }
                    />
                  </button>
                );
              return (
                <button
                  type="button"
                  key={s.target}
                  className={buttonClass}
                  title={hint(s)}
                  aria-pressed={target === s.target}
                  disabled={disabled}
                  onClick={() => {
                    if (target !== s.target)
                      void controller.select(status, s.target);
                  }}
                >
                  <span className="flex items-center gap-1.5 font-medium whitespace-nowrap text-ink-100">
                    <Monitor size={14} aria-hidden /> Screen {s.target}
                    <span className="ml-auto flex items-center gap-1 text-[11px] font-normal text-ink-300">
                      {paged(s) && (
                        <span>
                          <span className="sr-only">Page </span>
                          {s.page}/{s.pages}
                        </span>
                      )}
                      <span
                        className={"size-2 shrink-0 rounded-full " + dot(s)}
                      />
                    </span>
                  </span>
                  <span
                    className={
                      "mt-0.5 block truncate " +
                      (uncertain ? "text-amber-200" : "text-ink-300")
                    }
                  >
                    {description(s)}
                  </span>
                </button>
              );
            })}
            {showAll && (
              <button
                type="button"
                aria-pressed={target === 0}
                className={buttonClass}
                title={
                  compact
                    ? uncertain
                      ? unconfirmed
                      : connected.length + " connected"
                    : undefined
                }
                aria-description={
                  compact
                    ? uncertain
                      ? unconfirmed
                      : connected.length + " connected"
                    : undefined
                }
                onClick={() => {
                  if (target !== 0) void controller.select(status, 0);
                }}
                disabled={disabled}
              >
                {compact ? (
                  "All screens"
                ) : (
                  <>
                    <span className="flex items-center gap-1.5 font-medium text-ink-100">
                      <PanelsTopLeft size={14} aria-hidden /> All screens
                    </span>
                    <span className="mt-0.5 block truncate text-ink-300">
                      {connected.length + " connected"}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
          {options && pair}
        </div>
        {!options && pair}
        {children}
      </div>
      {!compact && screens.length === maxScreens && !waiting && (
        <p className="text-xs text-ink-300">
          Disconnect a screen to add another.
        </p>
      )}
      {!compact &&
        selected &&
        selected.display !== "showing" &&
        selected.lastConfirmed && (
          <p className="text-xs text-amber-200">
            Last confirmed · {selected.lastConfirmed}
          </p>
        )}
    </div>
  );
}
