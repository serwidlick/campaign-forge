import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

export interface ListDrop {
  groupId?: string;
  anchorId?: string;
  edge?: "before" | "after";
}

interface Drag {
  id: string;
  target?: ListDrop;
}

// Capture keeps the pointer on the grip, so hit-test the actual destination.
// A group's header doubles as an append target, even with its rows folded.
function destination(
  root: HTMLElement,
  x: number,
  y: number,
): ListDrop | undefined {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !root.contains(hit)) return;
  const groupId =
    hit.closest<HTMLElement>("[data-sort-group]")?.dataset.sortGroup;
  let row = hit.closest<HTMLElement>("[data-sort-row]");
  if (!row && hit.matches("[data-sort-rows]")) {
    // Gaps between rows belong to the insertion point above the next row.
    row =
      Array.from(hit.querySelectorAll<HTMLElement>("[data-sort-row]")).find(
        (el) => el.getBoundingClientRect().bottom >= y,
      ) ?? null;
  }
  if (!row) return groupId ? { groupId } : undefined;
  const bounds = row.getBoundingClientRect();
  return {
    groupId,
    anchorId: row.dataset.sortRow,
    edge: y < bounds.top + bounds.height / 2 ? "before" : "after",
  };
}

function scrollPanel(root: HTMLElement) {
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    if (["auto", "scroll"].includes(getComputedStyle(node).overflowY))
      return node;
  }
}

function visibleArea(panel: HTMLElement) {
  const { left, right, top, bottom } = panel.getBoundingClientRect();
  const sticky = panel.querySelector<HTMLElement>("[data-sort-sticky]");
  return {
    left,
    right,
    bottom,
    top: sticky?.getBoundingClientRect().bottom ?? top,
  };
}

export function focusListRow(row: HTMLElement) {
  const handle = row.querySelector<HTMLButtonElement>("[data-sort-handle]");
  if (!handle) return;
  handle.focus({ preventScroll: true });
  const panel = scrollPanel(row);
  if (!panel) return;
  const { top, bottom } = visibleArea(panel);
  const bounds = row.getBoundingClientRect();
  if (bounds.height > bottom - top) {
    // In a short viewport only the handle may fit below the sticky header.
    const grip = handle.getBoundingClientRect();
    panel.scrollTop += (grip.top + grip.bottom - top - bottom) / 2;
  } else if (bounds.top < top) panel.scrollTop += bounds.top - top - 4;
  else if (bounds.bottom > bottom)
    panel.scrollTop += bounds.bottom - bottom + 4;
}

function scrollAtEdge(
  panel: HTMLElement,
  list: HTMLElement,
  x: number,
  y: number,
) {
  const { left, right, top, bottom } = visibleArea(panel);
  if (x < left || x > right || y < top || y > bottom) return false;
  const edge = Math.min(44, (bottom - top) / 4);
  const distance =
    y < top + edge ? y - top - edge : Math.max(0, y - bottom + edge);
  if (!distance || edge <= 0) return false;
  // A scroll panel can contain other tools after the list. Keep the first
  // and last drop targets under the pointer when it reaches either end.
  const bounds = list.getBoundingClientRect();
  const remaining = distance < 0 ? top - bounds.top : bounds.bottom - bottom;
  if (list !== panel && remaining <= 0) return false;
  const step = Math.ceil((12 * Math.abs(distance)) / edge);
  const previous = panel.scrollTop;
  panel.scrollTop +=
    Math.sign(distance) * (list === panel ? step : Math.min(step, remaining));
  return previous !== panel.scrollTop;
}

/**
 * Pointer sorting for vertical lists. Mark the grip and row with data-sort-handle
 * and data-sort-row. Optional data-sort-group sections accept cross-list drops.
 * Only a completed drop edits the model. A revision change cancels stale drags.
 */
export function useListDrag(
  list: RefObject<HTMLElement | null>,
  revision: unknown,
  disabled: boolean,
  onDrop: (id: string, target: ListDrop) => void,
) {
  const [drag, setDrag] = useState<Drag>();
  const preview = useRef<HTMLDivElement>(null);
  const suppressClick = useRef(false);
  const commit = useEffectEvent(onDrop);

  useLayoutEffect(() => {
    const root = list.current;
    if (!root || disabled) return;
    let cancel: (() => void) | undefined;
    function click(event: MouseEvent) {
      if (suppressClick.current && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
      suppressClick.current = false;
    }
    function start(event: PointerEvent) {
      if (!root || event.button !== 0 || !event.isPrimary || cancel) return;
      suppressClick.current = false;
      const selector =
        event.pointerType === "mouse"
          ? "[data-sort-handle],[data-sort-mouse]"
          : "[data-sort-handle]";
      const grip =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>(selector);
      if (!grip || grip.matches(":disabled")) return;
      const id = grip.closest<HTMLElement>("[data-sort-row]")?.dataset.sortRow;
      if (!id) return;
      const pointer = event.pointerId;
      grip.setPointerCapture(pointer);
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const panel = scrollPanel(root);
      let frame = 0;
      let point = event;
      let dragging = false;
      let previous: Drag | undefined;
      const paint = () => {
        frame = 0;
        if (!grip.isConnected) {
          cancel?.();
          return;
        }
        const { clientX: x, clientY: y } = point;
        const target = destination(root, x, y);
        if (preview.current) {
          const left = Math.max(8, Math.min(x + 12, window.innerWidth - 204));
          const top = y < 56 ? y + 18 : y - 48;
          preview.current.style.transform = `translate3d(${left}px, ${top}px, 0)`;
        }
        if (
          !previous ||
          target?.anchorId !== previous.target?.anchorId ||
          target?.edge !== previous.target?.edge ||
          target?.groupId !== previous.target?.groupId
        ) {
          previous = { id, target };
          setDrag(previous);
        }
        if (panel && scrollAtEdge(panel, root, x, y))
          frame = requestAnimationFrame(paint);
      };
      const queuePaint = () => {
        if (dragging && !frame) frame = requestAnimationFrame(paint);
      };
      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        if (!dragging) {
          if (
            Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5
          )
            return;
          dragging = true;
          suppressClick.current = true;
        }
        point = e;
        queuePaint();
      };
      cancel = () => {
        listeners.abort();
        cancelAnimationFrame(frame);
        if (grip.hasPointerCapture(pointer))
          grip.releasePointerCapture(pointer);
        if (dragging) setDrag(undefined);
        cancel = undefined;
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        const target =
          dragging &&
          e.type === "pointerup" &&
          destination(root, e.clientX, e.clientY);
        cancel?.();
        if (target && target.anchorId !== id) commit(id, target);
      };
      grip.addEventListener("pointermove", move, options);
      grip.addEventListener("pointerup", end, options);
      grip.addEventListener("pointercancel", end, options);
      // If a row unmounts, the browser reports capture loss on the document.
      document.addEventListener("lostpointercapture", end, {
        ...options,
        capture: true,
      });
      panel?.addEventListener("scroll", queuePaint, options);
      window.addEventListener("blur", cancel, options);
      window.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            cancel?.();
          }
        },
        { ...options, capture: true },
      );
    }
    root.addEventListener("pointerdown", start);
    root.addEventListener("click", click, true);
    return () => {
      cancel?.();
      root.removeEventListener("pointerdown", start);
      root.removeEventListener("click", click, true);
    };
  }, [list, revision, disabled]);

  return { drag, preview };
}
