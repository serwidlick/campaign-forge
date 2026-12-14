import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useStore } from "zustand";
import type { createScreenController } from "@/features/table/screen-controller";
import { Button } from "@/components/Button";
import { field } from "./scene-style";

type Controller = ReturnType<typeof createScreenController>;
type Point = [number, number];

// Only the receiver-facing drawing is sent, as bounded relative points.
// It is transient. No new layer, undo entry, campaign write or queued paint.
export function MarkSurface({ controller }: { controller: Controller }) {
  const tool = useStore(controller.state, (s) => s.liveEdit?.tool);
  if (!tool || tool.kind === "timer") return null;
  return <Drawing key={tool.kind} controller={controller} tool={tool} />;
}

function Drawing({
  controller,
  tool,
}: {
  controller: Controller;
  tool: { kind: "ink" | "ping" };
}) {
  const capture = useRef<number | undefined>(undefined);
  const stroke = useRef<Point[]>([]);
  const [points, setPoints] = useState<Point[]>([]);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timeout.current), []);
  const draw = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerId !== capture.current) return;
    const box = event.currentTarget.getBoundingClientRect();
    const normal = (n: number) =>
      Math.round(10000 * Math.max(0, Math.min(1, n))) / 10000;
    const point: Point = [
      normal((event.clientX - box.left) / box.width),
      normal((event.clientY - box.top) / box.height),
    ];
    if (tool.kind === "ink") {
      const path = stroke.current;
      if (path.length >= 48)
        stroke.current = path.filter((_, i) => i % 2 === 0);
      stroke.current = [...stroke.current, point];
      controller.point(point, { kind: "ink", path: stroke.current });
    } else {
      stroke.current = [point];
      controller.point(point, { kind: "ping" });
    }
    setPoints(stroke.current);
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => setPoints([]), 2000);
  };
  return (
    <svg
      className="absolute inset-0 z-20 h-full w-full touch-none cursor-crosshair"
      aria-label={tool.kind === "ink" ? "Draw on screen" : "Ping screen"}
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = [];
        capture.current = event.pointerId;
        draw(event);
      }}
      onPointerMove={(event) => {
        if (tool.kind === "ink") draw(event);
      }}
      onPointerCancel={() => {
        controller.point(null);
        capture.current = undefined;
        setPoints([]);
      }}
      onLostPointerCapture={() => {
        capture.current = undefined;
      }}
    >
      <polyline
        fill="none"
        stroke="#ffbf54"
        strokeWidth={4}
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points
          .map(([x, y]) => [x * 1000, y * 1000].join(","))
          .join(" ")}
      />
      {!!points.length && (
        <circle
          fill="#ffbf54"
          r={9}
          cx={points.at(-1)![0] * 1000}
          cy={points.at(-1)![1] * 1000}
        />
      )}
    </svg>
  );
}

export function LiveTools({ controller }: { controller: Controller }) {
  const tool = useStore(controller.state, (s) => s.liveEdit?.tool);
  const menu = useRef<HTMLSelectElement>(null);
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
  const stopLabel =
    tool?.kind === "timer"
      ? "Stop timer"
      : tool?.kind === "ink"
        ? "Stop drawing"
        : "Stop ping";
  return (
    <div className="flex w-60 shrink-0 items-center justify-end gap-1">
      {tool && (
        <Button
          size="sm"
          variant="ghost"
          className="min-w-0 flex-1 justify-center whitespace-nowrap tabular-nums"
          aria-label={stopLabel}
          onClick={() => {
            controller.setTool();
            menu.current?.focus({ preventScroll: true });
          }}
        >
          {stopLabel}
          {tool.kind === "timer" && " · " + seconds + "s"}
        </Button>
      )}
      <select
        ref={menu}
        aria-label="Live table tools"
        className={field + " h-8.5 max-w-30 shrink-0"}
        value=""
        onChange={(event) => {
          const value = event.target.value;
          if (value === "stop") controller.setTool();
          else if (value === "ping" || value === "ink")
            controller.setTool({ kind: value });
          else if (value) {
            setSeconds(Number(value));
            controller.setTool({
              kind: "timer",
              until: performance.now() + Number(value) * 1000,
            });
          }
        }}
      >
        <option value="">Table tools</option>
        {tool && <option value="stop">{stopLabel}</option>}
        <option value="ping">Ping</option>
        <option value="ink">Draw briefly</option>
        {[30, 60, 180, 300].map((s) => (
          <option value={s} key={s}>
            Start {s < 60 ? s + "s" : s / 60 + " min"} timer
          </option>
        ))}
      </select>
    </div>
  );
}
