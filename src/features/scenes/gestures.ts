import { pan, transform, type Scene, type SceneItem } from "./model";
import { arrangeSelection } from "./arrangement";

export interface Gesture {
  original: SceneItem[];
  group: string[];
  item: SceneItem;
  latest: SceneItem;
  scene: Scene;
  pointer: number;
  mode: "pan" | "move" | "resize";
  x: number;
  y: number;
  bounds: DOMRect;
  canvasBounds: DOMRect;
  dx: number;
  dy: number;
  aspect?: number;
  frame?: number;
}

export const keys: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

// Both input paths can hit a clamped edge. Skip identical positions so they
// don't create undo entries or trigger a new live frame.
export function move(
  item: SceneItem,
  mode: Gesture["mode"],
  dx: number,
  dy: number,
  frameAspect: number,
  aspect?: number,
  previous = item,
) {
  if (mode === "pan") {
    const next = pan(item, dx, dy, frameAspect, aspect);
    if (
      next.view.center.some((n, i) => n !== (previous.view?.center[i] ?? 0.5))
    )
      return next;
  } else {
    const rect = transform(item.rect, mode, dx, dy);
    if (rect.some((n, i) => n !== previous.rect[i])) return { ...item, rect };
  }
}

export function dragFrames(g: Gesture, snap: boolean) {
  const result = arrangeSelection(
    g.original,
    g.group,
    g.mode === "resize" ? "resize" : "move",
    g.dx,
    g.dy,
    snap
      ? [
          Math.min(0.04, 5 / g.bounds.width),
          Math.min(0.04, 5 / g.bounds.height),
        ]
      : undefined,
  );
  const active = result.items.find((i) => i.id === g.item.id);
  if (!active) return;
  const changed = active.rect.some(
    (n, index) => Math.abs(n - g.latest.rect[index]!) > 1e-9,
  );
  return {
    ...result,
    active,
    changed:
      changed ||
      (g.group.length > 1 &&
        result.items.some(
          (item, i) =>
            g.group.includes(item.id) &&
            item.rect.some(
              (n, index) => Math.abs(n - g.scene.items[i]!.rect[index]!) > 1e-9,
            ),
        )),
  };
}
