import {
  ChevronDown,
  MousePointer2,
  Pencil,
  Radio,
  Square,
  Timer,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import type {
  createScreenController,
  LiveTool,
} from "@/features/table/screen-controller";
import { ColorPalette } from "./ColorPalette";
import { Button } from "@/components/Button";
import { field } from "./scene-style";

type Controller = ReturnType<typeof createScreenController>;
const toolButton =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded text-xs font-medium text-ink-200 enabled:hover:bg-ink-700 focus-visible:outline-ember-400 aria-pressed:bg-ember-500/20 aria-pressed:text-ember-300";
const timerWidth = "w-21 @max-[24rem]/scenes:w-13";

// Use the top layer so the footer's scroll area cannot clip either menu.
function ToolMenu({
  label,
  trigger,
  className,
  children,
  disabled,
}: {
  label: string;
  trigger: ReactNode;
  className: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  function position() {
    if (!anchor.current || !panel.current) return;
    const rect = anchor.current.getBoundingClientRect();
    const box = panel.current;
    const width = Math.min(272, window.innerWidth - 16);
    box.style.width = width + "px";
    box.style.left =
      Math.max(
        8,
        Math.min(
          rect.left + (rect.width - width) / 2,
          window.innerWidth - width - 8,
        ),
      ) + "px";
    box.style.bottom = window.innerHeight - rect.top + 8 + "px";
    box.style.maxHeight = Math.max(60, rect.top - 16) + "px";
  }
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        disabled={disabled}
        aria-label={label}
        title={label}
        className={toolButton + " " + className}
        popoverTarget={id}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            panel.current?.matches(":popover-open")
          ) {
            event.preventDefault();
            event.stopPropagation();
            panel.current.hidePopover();
          }
        }}
      >
        {trigger} <ChevronDown size={12} />
      </button>
      <div
        id={id}
        ref={panel}
        inert={disabled}
        popover="auto"
        role="dialog"
        aria-label={label}
        onBeforeToggle={(event) => {
          setOpen(event.newState === "open");
          position();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="fixed inset-auto m-0 overflow-auto overscroll-contain rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-ink-100 shadow-xl"
      >
        {children}
      </div>
    </>
  );
}

function ToolColor({
  controller,
  disabled,
}: {
  controller: Controller;
  disabled: boolean;
}) {
  const color = useStore(controller.state, (s) => s.toolColor);
  function choose(source: HTMLElement, value: string) {
    source.closest<HTMLElement>("[popover]")?.hidePopover();
    controller.setToolColor(value);
  }
  return (
    <ToolMenu
      label="Tool colour"
      disabled={disabled}
      className="w-11"
      trigger={
        <span
          className="size-4 rounded-full border border-white/60 shadow-sm"
          style={{ backgroundColor: color }}
        />
      }
    >
      <div className="mb-3">
        <h3 className="font-semibold">Tool colour</h3>
        <p className="text-xs text-ink-300">
          Shared by the pointer, pings and drawing.
        </p>
      </div>
      <ColorPalette color={color} choose={choose} label="Custom tool colour" />
    </ToolMenu>
  );
}

function Countdown({ start }: { start: (seconds: number) => void }) {
  const [minutes, setMinutes] = useState("1");
  const [seconds, setSeconds] = useState("00");
  const total = Number(minutes) * 60 + Number(seconds);
  const valid =
    [minutes, seconds].every((value) => /^\d{0,2}$/.test(value)) &&
    total >= 1 &&
    total <= 3600 &&
    Number(seconds) < 60;
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) start(total);
      }}
    >
      <h3 className="font-semibold">Start a timer</h3>
      <div className="grid grid-cols-4 gap-1.5">
        {[30, 60, 180, 300].map((s) => (
          <button
            key={s}
            type="button"
            className="h-9 rounded-md bg-ink-800 text-xs font-medium hover:bg-ember-500/20 hover:text-ember-300"
            onClick={() => start(s)}
          >
            {s < 60 ? s + " sec" : s / 60 + " min"}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs text-ink-300">
        <label>
          Minutes
          <input
            type="number"
            inputMode="numeric"
            min="0"
            max="60"
            value={minutes}
            className={field + " mt-1 tabular-nums"}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setMinutes(e.target.value)}
          />
        </label>
        <label>
          Seconds
          <input
            type="number"
            inputMode="numeric"
            min="0"
            max="59"
            value={seconds}
            className={field + " mt-1 tabular-nums"}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setSeconds(e.target.value)}
          />
        </label>
      </div>
      <p
        role={valid ? undefined : "alert"}
        className={valid ? "text-xs text-ink-300" : "text-xs text-amber-300"}
      >
        Choose 1 second to 60 minutes. Seconds go up to 59.
      </p>
      <Button type="submit" className="w-full justify-center" disabled={!valid}>
        Start timer
      </Button>
    </form>
  );
}

export function LiveTools({
  controller,
  label,
  marks = true,
  monitorTarget,
  suspended = false,
}: {
  controller: Controller;
  label: string;
  marks?: boolean;
  monitorTarget?: number;
  suspended?: boolean;
}) {
  const source = monitorTarget === undefined ? "edit" : "monitor";
  const active = useStore(controller.state, (s) =>
    s.activeTool?.source === source ? s.activeTool : undefined,
  );
  const toolText =
    source === "monitor"
      ? "@max-[32rem]/tools:sr-only"
      : "@max-[65rem]:sr-only";
  const bar = useRef<HTMLDivElement>(null);
  const tool = active?.tool;
  const ownsInput = !!active;
  const seconds = active?.seconds ?? 0;
  const choose = (next?: LiveTool) => controller.setTool(next, monitorTarget);
  useLayoutEffect(() => {
    if (!ownsInput) return;
    const stop = () => controller.stopTool(source);
    const cancel = (event: Event) => {
      const group = bar.current;
      if (!group) return;
      const dialog = group.closest("dialog");
      if (event.type === "cancel" && event.target !== dialog) return;
      if (
        event.target instanceof Element &&
        (event.target.closest("dialog") !== dialog ||
          event.target.closest("[data-capture-spot]"))
      )
        return;
      const menu = group.querySelector<HTMLElement>("[popover]:popover-open");
      if (!menu && controller.state.getState().activeTool?.source !== source)
        return;
      event.preventDefault();
      event.stopPropagation();
      if (menu) menu.hidePopover();
      else stop();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel(event);
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("cancel", cancel, true);
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("blur", stop);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("cancel", cancel, true);
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [controller, source, monitorTarget, ownsInput]);

  return (
    <>
      <div
        ref={bar}
        aria-busy={suspended || (active && !active.ready)}
        role="group"
        aria-label="Live table tools"
        className="flex shrink-0 items-center gap-0.5 rounded-lg border border-ink-700 bg-ink-900 px-0.5"
      >
        <button
          type="button"
          className={
            toolButton +
            " w-8 " +
            (source === "monitor"
              ? "@min-[32rem]/tools:w-20"
              : "@min-[65rem]:w-20")
          }
          aria-pressed={tool?.kind === "pointer"}
          aria-label="Show pointer"
          disabled={suspended && tool?.kind !== "pointer"}
          title={"Show your pointer over the scene on " + label}
          onClick={() =>
            choose(tool?.kind === "pointer" ? undefined : { kind: "pointer" })
          }
        >
          <MousePointer2 size={15} />
          <span className={toolText}>
            {tool?.kind === "pointer" ? "Pointer on" : "Pointer"}
          </span>
        </button>
        {marks && (
          <>
            <ToolColor controller={controller} disabled={suspended} />
            <span className="mx-0.5 h-4 w-px bg-ink-700" />
            {(
              [
                ["ping", "Ping", "Stop ping", Radio],
                ["ink", "Draw", "Stop drawing", Pencil],
              ] as const
            ).map(([kind, label, stop, Icon]) => {
              const active = tool?.kind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-label={active ? stop : label}
                  disabled={suspended}
                  aria-pressed={active}
                  title={
                    active
                      ? stop
                      : kind === "ping"
                        ? "Ping a spot"
                        : "Draw briefly"
                  }
                  className={
                    toolButton +
                    " w-8 " +
                    (source === "monitor"
                      ? "@min-[32rem]/tools:w-17"
                      : "@min-[65rem]:w-17")
                  }
                  onClick={() => choose(active ? undefined : { kind })}
                >
                  <Icon size={15} />
                  <span className={toolText}>{label}</span>
                </button>
              );
            })}
            {tool?.kind === "timer" ? (
              <button
                type="button"
                className={toolButton + " tabular-nums " + timerWidth}
                aria-label="Stop timer"
                title="Stop timer"
                aria-pressed="true"
                onClick={() => choose()}
              >
                <Square size={12} fill="currentColor" />
                {Math.floor(seconds / 60)}:
                {String(seconds % 60).padStart(2, "0")}
              </button>
            ) : (
              <ToolMenu
                label="Timer"
                disabled={suspended}
                className={timerWidth}
                trigger={
                  <>
                    <Timer size={15} />{" "}
                    <span className="@max-[24rem]/scenes:sr-only">Timer</span>
                  </>
                }
              >
                <Countdown
                  start={(duration) => {
                    choose({
                      kind: "timer",
                      until: performance.now() + duration * 1000,
                    });
                  }}
                />
              </ToolMenu>
            )}
          </>
        )}
      </div>
      {active && !active.ready && (
        <span role="status" className="sr-only">
          Starting tool…
        </span>
      )}
    </>
  );
}
