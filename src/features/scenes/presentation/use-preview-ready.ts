import { useEffect, useState } from "react";
import type { ScreenSummary } from "@/lib/types";

// Only the letterboxing depends on the display. Match integer dimensions
// exactly so nearby aspect ratios still get separate previews.
export function aspectRatio([width, height]: [number, number]) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return width / a + "/" + height / a;
}

// An approval belongs to one exact host response. Each distinct receiver
// layout has its own renderer and must finish decoding before Show is safe.
type Paint = { approval: object; ready: Set<string> };

export function usePreviewReady(
  approval: object | null | undefined,
  targets: ScreenSummary[],
) {
  const [paint, setPaint] = useState<Paint>();
  const [armed, setArmed] = useState<Paint>();
  if (paint && paint.approval !== approval) setPaint(undefined);
  if (armed && armed.approval !== approval) setArmed(undefined);
  const complete =
    !!approval &&
    paint?.approval === approval &&
    targets.length > 0 &&
    targets.every(
      (s) => s.dimensions && paint.ready.has(aspectRatio(s.dimensions)),
    );
  useEffect(() => {
    if (!complete) return;
    // The opening tap must never double as consent, even on a fast decode.
    const timer = window.setTimeout(() => setArmed(paint), 450);
    return () => window.clearTimeout(timer);
  }, [complete, paint]);
  function report(ratio: string, ready: boolean) {
    if (!approval) return;
    setPaint((last) => {
      const previous = last?.approval === approval ? last.ready : undefined;
      if (!!previous?.has(ratio) === ready) return last;
      const next = new Set(previous);
      if (ready) next.add(ratio);
      else next.delete(ratio);
      return { approval, ready: next };
    });
  }
  return { ready: complete && armed === paint, report };
}
