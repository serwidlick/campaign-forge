import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { zoomMap, type SceneItem } from "./model";

type Update = (item: SceneItem, merge?: boolean) => void;

export function mapAspect(node: HTMLButtonElement, fallback?: number) {
  const image = node.querySelector("img");
  return image?.naturalWidth && image.naturalHeight
    ? image.naturalWidth / image.naturalHeight
    : fallback;
}

export function zoomAtPointer(
  item: SceneItem,
  zoom: number,
  node: HTMLButtonElement,
  { clientX, clientY }: Pick<MouseEvent, "clientX" | "clientY">,
  aspect?: number,
) {
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height) return item;
  return zoomMap(
    item,
    zoom,
    (clientX - rect.left) / rect.width,
    (clientY - rect.top) / rect.height,
    rect.width / rect.height,
    mapAspect(node, aspect),
  );
}

// React delegates wheel events passively. Only the selected map should consume
// a scroll, leaving the rest of the editor and browser shortcuts alone.
export function useMapWheel(
  item: SceneItem | undefined,
  aspect: number | undefined,
  update: Update,
) {
  const target = useRef<HTMLButtonElement>(null);
  const last = useRef<{ item: SceneItem; time: number } | null>(null);
  const commit = useEffectEvent((next: SceneItem, time: number) => {
    const previous = last.current;
    update(
      next,
      !!previous && previous.item === item && time - previous.time < 300,
    );
    last.current = { item: next, time };
  });

  useLayoutEffect(() => {
    const node = target.current;
    if (!item || !node) return;
    let frame: number | undefined;
    let turns = 0;
    let latest: WheelEvent;
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        !event.deltaY ||
        !event.cancelable ||
        node.matches(":disabled")
      )
        return;
      event.preventDefault();
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? node.clientHeight
            : 1;
      turns -= Math.max(-1, Math.min(1, (event.deltaY * unit) / 400));
      latest = event;
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const zoom = (item.view?.zoom ?? 1) * 2 ** turns;
        turns = 0;
        const next = zoomAtPointer(item, zoom, node, latest, aspect);
        if (next !== item) commit(next, latest.timeStamp);
      });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [item, aspect]);

  return target;
}
