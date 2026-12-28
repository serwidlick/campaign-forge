import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";

import { carry, scrollAtEdge, scrollPanel } from "./pointer-drag";

/**
 * Drag something out of a list and onto a surface, such as a character onto a
 * map. Mark each thing in the source with `data-drag-source` and its id, and
 * give the returned ref to a DragPreview. The caller decides what the point
 * it was dropped on means. A click on the thing still works as a click.
 *
 * Only a mouse drags: a finger scrolls the list, so offer a click as well.
 */
export function useDragOnto(
  source: RefObject<HTMLElement | null>,
  disabled: boolean,
  onDrop: (id: string, x: number, y: number) => void,
  onDrag?: (id: string | undefined) => void,
) {
  const preview = useRef<HTMLDivElement>(null);
  const drop = useEffectEvent(onDrop);
  const drag = useEffectEvent((id?: string) => onDrag?.(id));

  useLayoutEffect(() => {
    const root = source.current;
    if (!root || disabled) return;
    let cancel: (() => void) | undefined;
    let dragged = false;
    const click = (event: MouseEvent) => {
      if (dragged && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
      dragged = false;
    };
    const start = (event: PointerEvent) => {
      if (event.button !== 0 || event.pointerType !== "mouse" || cancel) return;
      dragged = false;
      const thing =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>("[data-drag-source]");
      const id = thing && thing.dataset.dragSource;
      if (!thing || !id || thing.matches(":disabled")) return;
      const panel = scrollPanel(root);
      cancel = carry(event, thing, {
        row: thing,
        preview,
        panel,
        begin: () => {
          dragged = true;
          drag(id);
        },
        move: (x, y) => !!panel && scrollAtEdge(panel, panel, x, y),
        end: (dropped) => {
          cancel = undefined;
          if (dragged) drag(undefined);
          if (dropped) drop(id, dropped.clientX, dropped.clientY);
        },
      });
    };
    root.addEventListener("pointerdown", start);
    root.addEventListener("click", click, true);
    return () => {
      cancel?.();
      root.removeEventListener("pointerdown", start);
      root.removeEventListener("click", click, true);
    };
  }, [source, disabled]);

  return preview;
}
