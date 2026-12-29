import { useCallback, useEffect, useRef, useState } from "react";

import { CARD_STEP } from "@/lib/theories/board.js";

/** A point on the board, or on the screen. */
export interface Point {
  x: number;
  y: number;
}

/** How the board lies in its window: screen = board × zoom + (x, y). */
export interface View extends Point {
  zoom: number;
}

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2;
/** One press of a zoom button. */
export const ZOOM_STEP = 1.25;
const MARGIN = 24;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function toBoard(view: View, at: Point): Point {
  return { x: (at.x - view.x) / view.zoom, y: (at.y - view.y) / view.zoom };
}

/** Zooms, keeping the board under `at` where it is. */
export function zoomAt(view: View, factor: number, at: Point): View {
  const zoom = clampZoom(view.zoom * factor);
  const held = toBoard(view, at);
  return { zoom, x: at.x - held.x * zoom, y: at.y - held.y * zoom };
}

/** Two fingers from one place to another: zooms and pans at once. */
export function pinch(
  view: View,
  from: readonly [Point, Point],
  to: readonly [Point, Point],
): View {
  const span = ([a, b]: readonly [Point, Point]) =>
    Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  const middle = ([a, b]: readonly [Point, Point]) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  const before = middle(from);
  const after = middle(to);
  const zoomed = zoomAt(view, span(to) / span(from), before);
  return {
    ...zoomed,
    x: zoomed.x + after.x - before.x,
    y: zoomed.y + after.y - before.y,
  };
}

/** Shows every card, no larger than `max`. Cards sit around their point. */
export function fitView(
  cards: readonly Point[],
  size: { width: number; height: number },
  max = 1,
): View {
  const xs = cards.length ? cards.map((c) => c.x) : [5000];
  const ys = cards.length ? cards.map((c) => c.y) : [5000];
  const left = Math.min(...xs) - CARD_STEP.x / 2;
  const right = Math.max(...xs) + CARD_STEP.x / 2;
  const top = Math.min(...ys) - CARD_STEP.y / 2;
  const bottom = Math.max(...ys) + CARD_STEP.y / 2;
  const zoom = clampZoom(
    Math.min(max, size.width / (right - left), size.height / (bottom - top)),
  );
  return {
    zoom,
    x: size.width / 2 - ((left + right) / 2) * zoom,
    y: size.height / 2 - ((top + bottom) / 2) * zoom,
  };
}

/** Moves as little as it takes to have the card at `at` in the window. */
export function reveal(
  view: View,
  at: Point,
  size: { width: number; height: number },
): View {
  const shift = (centre: number, half: number, length: number) => {
    const low = centre - half - MARGIN;
    const high = centre + half + MARGIN;
    if (high - low > length) return length / 2 - centre;
    return low < 0 ? -low : high > length ? length - high : 0;
  };
  const dx = shift(
    at.x * view.zoom + view.x,
    (CARD_STEP.x / 2) * view.zoom,
    size.width,
  );
  const dy = shift(
    at.y * view.zoom + view.y,
    (CARD_STEP.y / 2) * view.zoom,
    size.height,
  );
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view;
}

/**
 * Panning and zooming a board in its window, for this feature alone. The
 * relationship graph has its own; the two could share one later.
 */
export function usePanZoom(cards: readonly Point[], fitZoom: number) {
  const frame = useRef<HTMLDivElement>(null);
  // Null until the window has a size: there is nothing to place cards in.
  const [view, setView] = useState<View | null>(null);
  const latest = useRef(cards);
  useEffect(() => {
    latest.current = cards;
  }, [cards]);

  const size = useCallback(() => {
    const box = frame.current?.getBoundingClientRect();
    return { width: box?.width ?? 0, height: box?.height ?? 0 };
  }, []);
  /** The card to have in view, until something else moves the board. */
  const kept = useRef<Point | null>(null);
  const fit = useCallback(() => {
    kept.current = null;
    const now = size();
    if (now.width > 0 && now.height > 0)
      setView(fitView(latest.current, now, fitZoom));
  }, [size, fitZoom]);
  const change = useCallback((next: (view: View) => View) => {
    kept.current = null;
    setView((v) => v && next(v));
  }, []);
  /** Brings a card into view. A keyboard can leave the board no height at
   *  all, so this looks again when the board has its room back. */
  const keep = useCallback(
    (at: Point) => {
      const now = size();
      change((v) => reveal(v, at, now));
      kept.current = at;
    },
    [size, change],
  );
  const zoom = useCallback(
    (factor: number) => {
      const { width, height } = size();
      change((v) => zoomAt(v, factor, { x: width / 2, y: height / 2 }));
    },
    [size, change],
  );

  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    let height = 0;
    const observer = new ResizeObserver(() => {
      const now = size();
      const at = now.height > height ? kept.current : null;
      height = now.height;
      // Not where a card was that has been moved or removed since.
      const there = latest.current.some((c) => c.x === at?.x && c.y === at.y);
      setView((v) => {
        if (v) return at && there ? reveal(v, at, now) : v;
        if (now.width === 0 || now.height === 0) return v;
        return fitView(latest.current, now, fitZoom);
      });
    });
    observer.observe(node);
    // React listens for the wheel passively, which cannot stop the page.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      const at = { x: event.clientX - box.left, y: event.clientY - box.top };
      const lines = event.deltaMode === 1 ? 16 : 1;
      change((v) => zoomAt(v, Math.exp(-event.deltaY * lines * 0.0015), at));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      node.removeEventListener("wheel", wheel);
    };
  }, [size, change, fitZoom]);

  return { frame, view, change, keep, size, fit, zoom };
}
