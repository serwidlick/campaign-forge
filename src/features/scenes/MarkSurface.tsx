import { useRef, useState, type PointerEvent } from "react";
import { useStore } from "zustand";
import { PlayerMarks } from "@/features/table/PlayerDisplay";
import type { Controller } from "@/features/table/use-playback";
import type { ToolSource } from "@/features/table/screen-session";

type Point = [number, number];

export function MarkSurface({
  controller,
  source = "edit",
  suspended = false,
}: {
  controller: Controller;
  source?: ToolSource;
  suspended?: boolean;
}) {
  const active = useStore(controller.state, (s) =>
    s.activeTool?.source === source ? s.activeTool : undefined,
  );
  const feedback = useStore(controller.toolFeedback, (s) =>
    active && source === "edit" ? s : undefined,
  );
  if (!active) return null;
  const kind = active.tool.kind;
  // Pointer moves in Edit are observed by the canvas so layout gestures
  // can continue under the arrow. Monitor gestures belong to the tool.
  return (
    <>
      {source === "edit" && <PlayerMarks feedback={feedback} />}
      {!active.ready && kind !== "pointer" ? (
        <div className="absolute inset-0 z-20 cursor-wait" />
      ) : (
        kind !== "timer" && (
          <Drawing
            key={kind}
            controller={controller}
            kind={kind}
            hover={source === "edit" && kind === "pointer"}
            suspended={suspended || (source === "monitor" && !active.ready)}
          />
        )
      )}
    </>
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
  hover,
  suspended,
}: {
  controller: Controller;
  kind: "pointer" | "ink" | "ping";
  hover: boolean;
  suspended: boolean;
}) {
  const capture = useRef<number | undefined>(undefined);
  const stroke = useRef<Point[]>([]);
  const [cursor, setCursor] = useState<Point>();
  const keyboardInk = useRef(false);

  function draw(point: Point) {
    const path = stroke.current;
    // Preserve the start of a long stroke within the host's 48-point limit.
    stroke.current = [
      ...(path.length >= 48 ? path.filter((_, i) => i % 2 === 0) : path),
      point,
    ];
    controller.point(point, { kind: "ink", path: stroke.current });
  }

  function cancel() {
    if (capture.current !== undefined || kind === "pointer")
      controller.point(null);
    capture.current = undefined;
  }

  return (
    <div
      tabIndex={0}
      role="group"
      aria-disabled={suspended}
      aria-description="Move with arrow keys. Press Enter to place a mark or start and finish a line."
      className={
        "absolute inset-0 z-20 touch-none cursor-crosshair overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ember-300" +
        (hover ? " pointer-events-none" : "")
      }
      aria-label={
        kind === "ink"
          ? "Draw on screen"
          : kind === "ping"
            ? "Ping screen"
            : "Point at screen"
      }
      onKeyDown={(event) => {
        const place = event.key === "Enter" || event.key === " ";
        if (
          !place &&
          !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
            event.key,
          )
        )
          return;
        event.stopPropagation();
        event.preventDefault();
        if (suspended) return;
        if (capture.current !== undefined || (event.repeat && place)) return;
        const [x, y] = cursor ?? [0.5, 0.5];
        const step = event.shiftKey ? 0.1 : 0.02;
        const next: Point = [
          Math.min(
            1,
            Math.max(
              0,
              x +
                (event.key === "ArrowRight"
                  ? step
                  : event.key === "ArrowLeft"
                    ? -step
                    : 0),
            ),
          ),
          Math.min(
            1,
            Math.max(
              0,
              y +
                (event.key === "ArrowDown"
                  ? step
                  : event.key === "ArrowUp"
                    ? -step
                    : 0),
            ),
          ),
        ];
        setCursor(next);
        if (kind === "pointer") controller.point(next);
        else if (kind === "ping" && place)
          controller.point(next, { kind: "ping" });
        else if (kind === "ink") {
          if (place) {
            keyboardInk.current = !keyboardInk.current;
            stroke.current = [];
          }
          if (keyboardInk.current) draw(next);
        }
      }}
      onBlur={() => {
        if (cursor && kind === "pointer") controller.point(null);
        setCursor(undefined);
        keyboardInk.current = false;
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.stopPropagation();
        if (suspended) return;
        setCursor(undefined);
        keyboardInk.current = false;
        if (kind === "pointer") return controller.point(position(event));
        if (kind === "ping")
          return controller.point(position(event), { kind: "ping" });
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = [];
        capture.current = event.pointerId;
        draw(position(event));
      }}
      onPointerMove={(event) => {
        if (suspended) return;
        if (kind === "pointer" && event.isPrimary)
          controller.point(position(event));
        else if (event.pointerId === capture.current) draw(position(event));
      }}
      onPointerUp={(event) => {
        if (kind === "pointer" && event.pointerType === "touch")
          controller.point(null);
        if (event.pointerId === capture.current) capture.current = undefined;
      }}
      onPointerLeave={() => {
        if (kind === "pointer") controller.point(null);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={() => {
        if (capture.current !== undefined) cancel();
      }}
    >
      {cursor && kind !== "pointer" && (
        <span
          aria-hidden
          className="pointer-events-none absolute size-3 -translate-1/2 rounded-full border-2 border-white ring-1 ring-black"
          style={{ left: cursor[0] * 100 + "%", top: cursor[1] * 100 + "%" }}
        />
      )}
    </div>
  );
}
