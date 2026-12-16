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
  /** The item comes from the source list and is not yet in this one. */
  external?: boolean;
}

// Capture keeps the pointer on the grip, so hit-test the actual destination.
// A group's header doubles as an append target, even with its rows folded.
function destination(
  root: HTMLElement,
  x: number,
  y: number,
  external: boolean,
): ListDrop | undefined {
  const hit = document.elementFromPoint(x, y);
  // A new item dropped on blank space joins the end of an ungrouped list.
  // The blank space may reach past the rows, out to a data-drop-zone.
  const loose = external && !root.querySelector("[data-sort-group]");
  const zone = (loose && root.closest("[data-drop-zone]")) || root;
  if (!hit || !zone.contains(hit)) return;
  if (!root.contains(hit)) return {};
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
  if (!row) return groupId ? { groupId } : loose ? {} : undefined;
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

// Rows are styled by the width of a container around them. Give the lifted
// copy the same container, or it would lay out as if the panel were narrow.
function matchContainer(box: HTMLElement, row: HTMLElement) {
  for (let node = row.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.containerType === "normal") continue;
    box.style.containerType = "inline-size";
    box.style.containerName = style.containerName;
    box.style.width =
      node.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) +
      "px";
    return;
  }
  box.style.containerType = box.style.containerName = "";
  box.style.width = row.getBoundingClientRect().width + "px";
}

// Lift a full-size copy of the row so it follows the pointer from the point
// where it was grabbed. The copy is inert and carries no ids or drag markers.
function lift(box: HTMLElement, row: HTMLElement, x: number, y: number) {
  const plate = box.firstElementChild as HTMLElement | null;
  if (!plate) return;
  const bounds = row.getBoundingClientRect();
  const copy = row.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of node.getAttributeNames())
      if (/^(id|for|name|title|data-(sort|drag)-.*)$/.test(name))
        node.removeAttribute(name);
  }
  copy.style.margin = "0";
  matchContainer(box, row);
  const grab = [x - bounds.left, y - bounds.top] as const;
  plate.style.width = bounds.width + "px";
  plate.style.minHeight = bounds.height + "px";
  plate.style.transformOrigin = grab[0] + "px " + grab[1] + "px";
  plate.replaceChildren(copy);
  delete plate.dataset.lifted;
  box.inert = true;
  box.hidden = false;
  // Start flat on the row, then rise on the next frame.
  requestAnimationFrame(() => {
    if (plate.firstChild === copy) plate.dataset.lifted = "";
  });
  return grab;
}

/**
 * Pointer sorting for vertical lists. Mark the grip and row with data-sort-handle
 * and data-sort-row. Optional data-sort-group sections accept cross-list drops.
 * Only a completed drop edits the model. A revision change cancels stale drags.
 *
 * Items marked data-drag-source in the optional source list can be dragged in
 * with a mouse. Their drop reports `external`, with the marker's value as id.
 *
 * Render the preview as a fixed, hidden box with one empty child: the dragged
 * row is copied into that child at full size while the drag lasts.
 */
export function useListDrag(
  list: RefObject<HTMLElement | null>,
  revision: unknown,
  disabled: boolean,
  onDrop: (id: string, target: ListDrop, external: boolean) => void,
  source?: RefObject<HTMLElement | null>,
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
      const external =
        event.target instanceof Node && !root.contains(event.target);
      // Touch scrolls the source list, so only a mouse drags out of it.
      if (external && event.pointerType !== "mouse") return;
      const selector = external
        ? "[data-drag-source]"
        : event.pointerType === "mouse"
          ? "[data-sort-handle],[data-sort-mouse]"
          : "[data-sort-handle]";
      const grip =
        event.target instanceof Element &&
        event.target.closest<HTMLElement>(selector);
      if (!grip || grip.matches(":disabled")) return;
      const row = external
        ? grip
        : grip.closest<HTMLElement>("[data-sort-row]");
      const id = external ? grip.dataset.dragSource : row?.dataset.sortRow;
      if (!row || !id) return;
      const pointer = event.pointerId;
      grip.setPointerCapture(pointer);
      const listeners = new AbortController();
      const options = { signal: listeners.signal };
      const panel = scrollPanel(root);
      let frame = 0;
      let point = event;
      let dragging = false;
      let grab: readonly [number, number] | undefined;
      let previous: Drag | undefined;
      const paint = () => {
        frame = 0;
        if (!grip.isConnected) {
          cancel?.();
          return;
        }
        const { clientX: x, clientY: y } = point;
        const target = destination(root, x, y, external);
        if (preview.current && grab)
          preview.current.style.transform = `translate3d(${x - grab[0]}px, ${y - grab[1]}px, 0)`;
        if (
          !previous ||
          target?.anchorId !== previous.target?.anchorId ||
          target?.edge !== previous.target?.edge ||
          target?.groupId !== previous.target?.groupId
        ) {
          previous = { id, target, external };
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
          // Copy the row before the drag state restyles it as an empty slot.
          if (preview.current)
            grab = lift(preview.current, row, event.clientX, event.clientY);
          point = e;
          paint();
          return;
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
        if (preview.current) {
          preview.current.hidden = true;
          preview.current.firstElementChild?.replaceChildren();
        }
        cancel = undefined;
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        const target =
          dragging &&
          e.type === "pointerup" &&
          destination(root, e.clientX, e.clientY, external);
        cancel?.();
        if (target && target.anchorId !== id) commit(id, target, external);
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
    const roots = [root, source?.current].filter((node) => !!node);
    for (const node of roots) {
      node.addEventListener("pointerdown", start);
      node.addEventListener("click", click, true);
    }
    return () => {
      cancel?.();
      for (const node of roots) {
        node.removeEventListener("pointerdown", start);
        node.removeEventListener("click", click, true);
      }
    };
  }, [list, source, revision, disabled]);

  return { drag, preview };
}
