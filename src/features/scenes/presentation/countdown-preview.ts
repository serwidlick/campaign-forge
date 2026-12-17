import type { SceneItem } from "../model";

// Preview never inherits a host deadline, even during an active Show.
export function countdownPreview(items: SceneItem[]) {
  const layers = items
    .filter((item) => item.kind === "countdown" && !item.hidden)
    .map((item) => ({
      rect: item.rect,
      transparent: item.transparent,
      border: item.style?.border,
      align: item.style?.align,
      placement: item.style?.placement,
      remainingMs: (item.durationSeconds ?? 60) * 1000,
    }));
  return layers.length ? { seq: 0, layers } : undefined;
}
