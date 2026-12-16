import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import type { VisualCue } from "@/lib/types";
import { renderVisualCue } from "../../../src-tauri/web/screen-cues.js";
import type { TrialEffect } from "./use-visual-trial";

type Point = [number, number];

function Effect({ cue, guide = false }: { cue: TrialEffect; guide?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => renderVisualCue(layer.current!, cue, guide || undefined),
    [cue, guide],
  );
  return (
    <div
      ref={layer}
      aria-hidden
      data-visual-trial={cue.kind}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    />
  );
}

/** A local trial uses the same fit and reduced motion as the display. It
 * never issues a screen command, plays audio or mutates the draft. */
export function VisualCueTrial({
  cue,
  onFinish,
}: {
  cue: TrialEffect | null;
  onFinish: () => void;
}) {
  const finish = useEffectEvent(onFinish);
  useLayoutEffect(() => {
    if (!cue) return;
    const id = window.setTimeout(() => finish(), cue.durationMs);
    return () => window.clearTimeout(id);
  }, [cue]);
  return cue && <Effect cue={cue} />;
}

function center(event: PointerEvent<HTMLDivElement>): Point {
  const { left, top, width, height } =
    event.currentTarget.getBoundingClientRect();
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return [
    clamp((event.clientX - left) / width),
    clamp((event.clientY - top) / height),
  ];
}

/** Only placement mode intercepts the canvas. Keep drag feedback local and
 * make a single undoable change when the pointer is released. */
export function PlaceFocus({
  cue,
  onPlace,
}: {
  cue: VisualCue;
  onPlace: (point: Point) => void;
}) {
  const [point, setPoint] = useState<Point>();
  return (
    <div
      className="absolute inset-0 z-20 cursor-crosshair touch-none"
      aria-hidden
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setPoint(center(event));
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          setPoint(center(event));
      }}
      onPointerUp={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        onPlace(center(event));
        setPoint(undefined);
      }}
      onLostPointerCapture={() => setPoint(undefined)}
    >
      <Effect cue={point ? { ...cue, center: point } : cue} guide />
    </div>
  );
}
