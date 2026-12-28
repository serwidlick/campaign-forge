import type { RefObject } from "react";

/**
 * Dragging inside the page, with pointer events only.
 *
 * Never use HTML drag and drop (`draggable`, `onDrop`) for this. On Windows
 * the app's window takes over drops so that files can be dropped on it, and
 * anything else that is dragged never reaches the page. It would work in a
 * browser and on a Mac, and do nothing in the Windows app.
 */

export function scrollPanel(root: HTMLElement) {
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    if (["auto", "scroll"].includes(getComputedStyle(node).overflowY))
      return node;
  }
}

export function visibleArea(panel: HTMLElement) {
  const { left, right, top, bottom } = panel.getBoundingClientRect();
  const sticky = panel.querySelector<HTMLElement>("[data-sort-sticky]");
  return {
    left,
    right,
    bottom,
    top: sticky?.getBoundingClientRect().bottom ?? top,
  };
}

export function scrollAtEdge(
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

interface Carried {
  /** What to lift: a copy of it follows the pointer. */
  row: HTMLElement;
  preview: RefObject<HTMLElement | null>;
  /** Scrolls under the pointer, so what is below it changes. */
  panel?: HTMLElement;
  begin?: () => void;
  /** Called while dragging. True asks for another call on the next frame. */
  move: (x: number, y: number) => boolean;
  /** Called once, with the event only when something was dropped. */
  end: (dropped?: PointerEvent) => void;
}

/**
 * Follow a press on `grip` until it ends. It becomes a drag after a few
 * pixels, so a click stays a click. Escape, a lost pointer and the returned
 * function cancel it.
 */
export function carry(
  event: PointerEvent,
  grip: HTMLElement,
  { row, preview, panel, begin, move: over, end: done }: Carried,
) {
  const pointer = event.pointerId;
  grip.setPointerCapture(pointer);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let frame = 0;
  let point = event;
  let dragging = false;
  let grab: readonly [number, number] | undefined;
  const finish = (dropped?: PointerEvent) => {
    if (listeners.signal.aborted) return;
    listeners.abort();
    cancelAnimationFrame(frame);
    if (grip.hasPointerCapture(pointer)) grip.releasePointerCapture(pointer);
    if (preview.current) {
      preview.current.hidden = true;
      preview.current.firstElementChild?.replaceChildren();
    }
    done(dropped);
  };
  const cancel = () => finish();
  const paint = () => {
    frame = 0;
    if (!grip.isConnected) {
      cancel();
      return;
    }
    const { clientX: x, clientY: y } = point;
    if (preview.current && grab)
      preview.current.style.transform = `translate3d(${x - grab[0]}px, ${y - grab[1]}px, 0)`;
    if (over(x, y)) frame = requestAnimationFrame(paint);
  };
  const queuePaint = () => {
    if (dragging && !frame) frame = requestAnimationFrame(paint);
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    point = e;
    if (dragging) {
      queuePaint();
      return;
    }
    if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 5)
      return;
    dragging = true;
    begin?.();
    // Copy the row before the drag state restyles it as an empty slot.
    if (preview.current)
      grab = lift(preview.current, row, event.clientX, event.clientY);
    paint();
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === pointer)
      finish(dragging && e.type === "pointerup" ? e : undefined);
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
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    },
    { ...options, capture: true },
  );
  return cancel;
}
