import { Check, ChevronDown, Pencil, Radio, Square, Timer } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { createScreenController } from "@/features/table/screen-controller";
import { defaultToolColor } from "@/features/table/live-pointer";
import { Button } from "@/components/Button";
import { field } from "./scene-style";

type Controller = ReturnType<typeof createScreenController>;
const toolButton =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded text-xs font-medium text-ink-200 hover:bg-ink-700 focus-visible:outline-ember-400 aria-pressed:bg-ember-500/20 aria-pressed:text-ember-300";

// Use the top layer so the footer's scroll area cannot clip either menu.
function ToolMenu({
  label,
  trigger,
  className,
  children,
}: {
  label: string;
  trigger: ReactNode;
  className: string;
  children: ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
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
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, []);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-label={label}
        title={label}
        className={toolButton + " " + className}
        popoverTarget={id}
      >
        {trigger} <ChevronDown size={12} />
      </button>
      <div
        id={id}
        ref={panel}
        popover="auto"
        role="dialog"
        aria-label={label}
        onBeforeToggle={position}
        onKeyDown={(event) => event.stopPropagation()}
        className="fixed inset-auto m-0 overflow-auto overscroll-contain rounded-xl border border-ink-700 bg-ink-900 p-3 text-sm text-ink-100 shadow-xl"
      >
        {children}
      </div>
    </>
  );
}

const colors = {
  Amber: defaultToolColor,
  Red: "#ff6467",
  Pink: "#ff80bd",
  Violet: "#c084fc",
  Blue: "#60a5fa",
  Cyan: "#22d3ee",
  Green: "#4ade80",
  Yellow: "#fde047",
  White: "#ffffff",
  Charcoal: "#24262c",
};

function ToolColor({ controller }: { controller: Controller }) {
  const color = useStore(controller.state, (s) => s.toolColor);
  function choose(source: HTMLElement, value: string) {
    source.closest<HTMLElement>("[popover]")?.hidePopover();
    controller.setToolColor(value);
  }
  return (
    <ToolMenu
      label="Tool colour"
      className="w-11"
      trigger={
        <span
          className="size-4 rounded-full border border-white/60 shadow-sm"
          style={{ backgroundColor: color }}
        />
      }
    >
      <form
        key={color}
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const hex = String(new FormData(event.currentTarget).get("hex"));
          choose(event.currentTarget, "#" + hex.replace(/^#/, ""));
        }}
      >
        <div>
          <h3 className="font-semibold">Tool colour</h3>
          <p className="text-xs text-ink-300">
            Shared by the pointer, pings and drawing.
          </p>
        </div>
        <div className="grid grid-cols-5 gap-2">
          {Object.entries(colors).map(([name, value]) => (
            <button
              key={name}
              type="button"
              aria-label={name}
              title={name}
              aria-pressed={color.toLowerCase() === value}
              className="mx-auto flex size-8 items-center justify-center rounded-full border border-white/30 aria-pressed:ring-2 aria-pressed:ring-ink-100 aria-pressed:ring-offset-2 aria-pressed:ring-offset-ink-900"
              style={{ backgroundColor: value }}
              onClick={(event) => choose(event.currentTarget, value)}
            >
              {color.toLowerCase() === value && (
                <Check
                  size={16}
                  strokeWidth={3}
                  color={name === "Charcoal" ? "white" : "#111"}
                />
              )}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-ink-300">
          Hex
          <input
            className={field + " font-mono"}
            aria-label="Custom tool colour"
            name="hex"
            type="text"
            defaultValue={color.slice(1)}
            required
            pattern="#?[a-fA-F0-9]{6}"
            maxLength={7}
            title="Use six hex digits, such as FF8040"
          />
          <Button size="sm" type="submit">
            Apply
          </Button>
        </div>
      </form>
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
      {!valid && (
        <p role="alert" className="text-xs text-amber-300">
          Choose 1 second to 60 minutes. Seconds go up to 59.
        </p>
      )}
      <Button type="submit" className="w-full justify-center" disabled={!valid}>
        Start timer
      </Button>
    </form>
  );
}

export function LiveTools({ controller }: { controller: Controller }) {
  const tool = useStore(controller.state, (s) => s.liveEdit?.tool);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!tool) return;
    const stop = () => {
      if (controller.state.getState().liveEdit?.tool === tool)
        controller.setTool();
    };
    const tick = () => {
      if (
        tool.kind !== "timer" ||
        controller.state.getState().liveEdit?.tool !== tool
      )
        return;
      const left = Math.ceil((tool.until - performance.now()) / 1000);
      if (left <= 0 || document.hidden) return stop();
      setSeconds(left);
      controller.point([0.5, 0], { kind: "timer", seconds: left });
    };
    const timer =
      tool.kind === "timer" ? window.setInterval(tick, 500) : undefined;
    tick();
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("blur", stop);
    return () => {
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("blur", stop);
      window.clearInterval(timer);
      stop();
    };
  }, [controller, tool]);

  return (
    <div
      role="group"
      aria-label="Live table tools"
      className="flex shrink-0 items-center gap-0.5 rounded-lg border border-ink-700 bg-ink-900 px-0.5"
    >
      <ToolColor controller={controller} />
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
            aria-pressed={active}
            title={
              active ? stop : kind === "ping" ? "Ping a spot" : "Draw briefly"
            }
            className={toolButton + " w-8 @min-[65rem]:w-17"}
            onClick={() => controller.setTool(active ? undefined : { kind })}
          >
            <Icon size={15} />
            <span className="@max-[65rem]:sr-only">{label}</span>
          </button>
        );
      })}
      {tool?.kind === "timer" ? (
        <button
          type="button"
          className={toolButton + " w-21 tabular-nums"}
          aria-label="Stop timer"
          title="Stop timer"
          aria-pressed="true"
          onClick={() => controller.setTool()}
        >
          <Square size={12} fill="currentColor" />
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
        </button>
      ) : (
        <ToolMenu
          label="Timer"
          className="w-21"
          trigger={
            <>
              <Timer size={15} /> Timer
            </>
          }
        >
          <Countdown
            start={(duration) => {
              setSeconds(duration);
              controller.setTool({
                kind: "timer",
                until: performance.now() + duration * 1000,
              });
            }}
          />
        </ToolMenu>
      )}
    </div>
  );
}
