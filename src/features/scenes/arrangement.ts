import { transform, type Rect, type SceneItem } from "./model";

export function movable(item: SceneItem) {
  return !item.locked && !item.hidden && !item.frameLocked;
}

export type Guides = { x?: number; y?: number };

function bounds(items: SceneItem[]): Rect {
  const left = Math.min(...items.map((i) => i.rect[0]));
  const top = Math.min(...items.map((i) => i.rect[1]));
  return [
    left,
    top,
    Math.max(...items.map((i) => i.rect[0] + i.rect[2])) - left,
    Math.max(...items.map((i) => i.rect[1] + i.rect[3])) - top,
  ];
}

function anchors(r: Rect, axis: 0 | 1) {
  const extent = axis === 0 ? r[2] : r[3];
  return [r[axis], r[axis] + extent / 2, r[axis] + extent];
}

function snapAxis(
  rect: Rect,
  axis: 0 | 1,
  others: SceneItem[],
  mode: "move" | "resize",
  tolerance: number,
) {
  const guides = [0, 0.5, 1, ...others.flatMap((i) => anchors(i.rect, axis))];
  let best = tolerance;
  let offset = 0;
  let line: number | undefined;
  for (const value of anchors(rect, axis).slice(mode === "resize" ? 2 : 0)) {
    for (const guide of guides) {
      const delta = guide - value;
      if (Math.abs(delta) < best) {
        best = Math.abs(delta);
        offset = delta;
        line = guide;
      }
    }
  }
  return { offset, line };
}

// Always transform from the gesture's original bounding box. Clamping the
// group once avoids shearing at a canvas edge and preserves stacking order.
export function arrangeSelection(
  items: SceneItem[],
  ids: readonly string[],
  mode: "move" | "resize",
  dx: number,
  dy: number,
  tolerance?: [number, number],
) {
  const moving = items.filter((i) => movable(i) && ids.includes(i.id));
  const guides: Guides = {};
  if (!moving.length) return { items, guides };
  const original = bounds(moving);
  const [x, y, w, h] = original;
  let next = transform(original, mode, dx, dy);
  if (tolerance) {
    const others = items.filter((i) => !i.hidden && !moving.includes(i));
    const horizontal = snapAxis(next, 0, others, mode, tolerance[0]);
    const vertical = snapAxis(next, 1, others, mode, tolerance[1]);
    next = transform(next, mode, horizontal.offset, vertical.offset);
    guides.x = horizontal.line;
    guides.y = vertical.line;
  }
  if (mode === "resize") {
    const minW = Math.max(
      ...moving.map((i) => Math.min(w, (0.01 * w) / i.rect[2])),
    );
    const minH = Math.max(
      ...moving.map((i) => Math.min(h, (0.01 * h) / i.rect[3])),
    );
    next[2] = Math.max(minW, next[2]);
    next[3] = Math.max(minH, next[3]);
  }
  for (const axis of [0, 1] as const) {
    const key = axis === 0 ? "x" : "y";
    if (
      !anchors(next, axis).some((a) => Math.abs(a - (guides[key] ?? -1)) < 1e-6)
    )
      guides[key] = undefined;
  }
  const [left, top, width, height] = next;
  const moved = items.map((i) => {
    if (!moving.includes(i)) return i;
    const [a, b, c, d] = i.rect;
    const rect: Rect = [
      left + ((a - x) * width) / w,
      top + ((b - y) * height) / h,
      (c * width) / w,
      (d * height) / h,
    ];
    return rect.every((n, index) => Math.abs(n - i.rect[index]!) < 1e-9)
      ? i
      : { ...i, rect };
  });
  return { items: moved, guides };
}
