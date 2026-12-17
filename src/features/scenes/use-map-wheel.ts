import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { zoomMap, type Scene, type SceneItem } from "./model";
import { frameSize } from "./editor-layers";

type Update = (item: SceneItem, merge?: boolean) => void;

export function mapAspect(node: HTMLButtonElement, fallback?: number) {
  // In Now Playing the approved image lives in the display iframe, outside
  // its input button. Its dimensions can differ from the saved page's.
  const projected = node.querySelector<HTMLElement>("[data-map-aspect]");
  if (projected) return Number(projected.dataset.mapAspect);
  const image = node.querySelector("img");
  // A projected or downsampled preview can have a different aspect to the
  // approved artwork. Use the same dimensions as the frame renderer.
  const aspect = Number(image?.dataset?.sceneAspect);
  if (Number.isFinite(aspect) && aspect > 0) return aspect;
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
  frame?: { width: number; height: number },
) {
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height) return item;
  return zoomMap(
    item,
    zoom,
    (clientX - rect.left) / rect.width,
    (clientY - rect.top) / rect.height,
    frame ? frame.width / frame.height : rect.width / rect.height,
    mapAspect(node, aspect),
  );
}

// React delegates wheel events passively. Only the selected map should consume
// a scroll, leaving the rest of the editor and browser shortcuts alone.
export function useMapWheel(
  scene: Scene,
  item: SceneItem | undefined,
  aspect: number | undefined,
  update: Update,
) {
  const target = useRef<HTMLButtonElement>(null);
  const last = useRef<{ item: SceneItem; time: number } | null>(null);
  const commit = useEffectEvent(update);

  useLayoutEffect(() => {
    // Only the scene immediately following a wheel edit can extend its undo
    // group. A rename or other layer edit can keep the exact same map object.
    const previous = last.current;
    last.current = null;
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
        const next = zoomAtPointer(
          item,
          zoom,
          node,
          latest,
          aspect,
          frameSize(scene.canvas, item.rect),
        );
        if (next === item) return;
        const time = latest.timeStamp;
        last.current = { item: next, time };
        commit(next, previous?.item === item && time - previous.time < 300);
      });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [scene, item, aspect]);

  return target;
}
