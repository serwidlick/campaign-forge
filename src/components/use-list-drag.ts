import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { carry, scrollAtEdge, scrollPanel, visibleArea } from "./pointer-drag";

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
      const panel = scrollPanel(root);
      let previous: Drag | undefined;
      cancel = carry(event, grip, {
        row,
        preview,
        panel,
        begin: () => {
          suppressClick.current = true;
        },
        move: (x, y) => {
          const target = destination(root, x, y, external);
          if (
            !previous ||
            target?.anchorId !== previous.target?.anchorId ||
            target?.edge !== previous.target?.edge ||
            target?.groupId !== previous.target?.groupId
          ) {
            previous = { id, target, external };
            setDrag(previous);
          }
          return !!panel && scrollAtEdge(panel, root, x, y);
        },
        end: (dropped) => {
          cancel = undefined;
          if (previous) setDrag(undefined);
          const target =
            dropped &&
            destination(root, dropped.clientX, dropped.clientY, external);
          if (target && target.anchorId !== id) commit(id, target, external);
        },
      });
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

/** Where an item of a flat list goes, once it has been taken out of it. */
export function dropIndex(ids: string[], id: string, target: ListDrop) {
  const from = ids.indexOf(id);
  const anchor = target.anchorId ? ids.indexOf(target.anchorId) : -1;
  if (from < 0 || anchor < 0) return -1;
  const to = anchor + (target.edge === "after" ? 1 : 0);
  return from < to ? to - 1 : to;
}
