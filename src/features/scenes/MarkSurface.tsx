import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useStore } from "zustand";
import { markLifetime, maxPings } from "@/features/table/live-pointer";
import "./live-tools.css";
import type { createScreenController } from "@/features/table/screen-controller";

type Controller = ReturnType<typeof createScreenController>;
type Point = [number, number];
type Ping = { id: number; point: Point; color: string };

// These marks belong to one confirmed picture. Remounting on a new proof
// clears both in-progress strokes and the previous picture's ping timers.
export function MarkSurface({ controller }: { controller: Controller }) {
  const tool = useStore(controller.state, (s) => s.liveEdit?.tool);
  const proof = useStore(controller.state, (s) => s.liveEdit?.proof);
  if (!tool || tool.kind === "timer") return null;
  return (
    <Drawing key={proof + tool.kind} controller={controller} kind={tool.kind} />
  );
}

function position(event: PointerEvent<HTMLDivElement>): Point {
  const box = event.currentTarget.getBoundingClientRect();
  const normal = (n: number) =>
    Math.round(10000 * Math.max(0, Math.min(1, n))) / 10000;
  return [
    normal((event.clientX - box.left) / box.width),
    normal((event.clientY - box.top) / box.height),
  ];
}

function Drawing({
  controller,
  kind,
}: {
  controller: Controller;
  kind: "ink" | "ping";
}) {
  const capture = useRef<number | undefined>(undefined);
  const stroke = useRef<Point[]>([]);
  const [ink, setInk] = useState<{ path: Point[]; color: string }>();
  const [pings, setPings] = useState<Ping[]>([]);
  const serial = useRef(0);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timeout.current), []);

  function draw(event: PointerEvent<HTMLDivElement>) {
    const point = position(event);
    const path = stroke.current;
    // Preserve the start of a long stroke within the host's 48-point limit.
    stroke.current = [
      ...(path.length >= 48 ? path.filter((_, i) => i % 2 === 0) : path),
      point,
    ];
    controller.point(point, { kind: "ink", path: stroke.current });
    setInk({
      path: stroke.current,
      color: controller.state.getState().toolColor,
    });
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => setInk(undefined), markLifetime);
  }

  return (
    <div
      className="absolute inset-0 z-20 touch-none cursor-crosshair overflow-hidden"
      aria-label={kind === "ink" ? "Draw on screen" : "Ping screen"}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.stopPropagation();
        if (kind === "ping") {
          const point = position(event);
          const ping = {
            id: ++serial.current,
            point,
            color: controller.state.getState().toolColor,
          };
          setPings((current) => [...current, ping].slice(-maxPings));
          controller.point(point, { kind: "ping" });
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = [];
        capture.current = event.pointerId;
        draw(event);
      }}
      onPointerMove={(event) => {
        if (event.pointerId === capture.current) draw(event);
      }}
      onPointerCancel={(event) => {
        if (capture.current !== event.pointerId) return;
        controller.point(null);
        capture.current = undefined;
        setInk(undefined);
      }}
      onLostPointerCapture={() => {
        capture.current = undefined;
      }}
    >
      {ink && (
        <svg
          className="pointer-events-none h-full w-full drop-shadow-[0_1px_2px_#000]"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
        >
          <polyline
            fill="none"
            stroke={ink.color}
            strokeWidth={4}
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={ink.path
              .map(([x, y]) => [x * 1000, y * 1000].join(","))
              .join(" ")}
          />
          <circle
            fill={ink.color}
            r={6}
            cx={ink.path.at(-1)![0] * 1000}
            cy={ink.path.at(-1)![1] * 1000}
          />
        </svg>
      )}
      {pings.map((ping) => (
        <PingEffect key={ping.id} ping={ping} update={setPings} />
      ))}
    </div>
  );
}

function PingEffect({
  ping,
  update,
}: {
  ping: Ping;
  update: React.Dispatch<React.SetStateAction<Ping[]>>;
}) {
  useEffect(() => {
    const timeout = setTimeout(
      () => update((current) => current.filter((p) => p.id !== ping.id)),
      markLifetime,
    );
    return () => clearTimeout(timeout);
  }, [ping, update]);
  return (
    <span
      aria-hidden="true"
      className="scene-ping"
      style={{
        left: ping.point[0] * 100 + "%",
        top: ping.point[1] * 100 + "%",
        color: ping.color,
      }}
    />
  );
}
