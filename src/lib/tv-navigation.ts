/**
 * D-pad navigation for the TV build. A remote has four arrows, select and
 * back, and nothing on the page starts with focus, so every screen has to
 * be reachable by moving focus to the nearest control in the pressed
 * direction. Screens that move focus themselves keep doing so: this only
 * acts on an arrow nobody else handled.
 */

export type Direction = "up" | "down" | "left" | "right";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const DIRECTIONS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** How much being off to the side costs, against distance straight ahead. */
const SIDEWAYS_COST = 3;

/** A box along the direction of travel: `start` to `end` ahead, `lo` to `hi` across. */
function oriented(box: Box, direction: Direction) {
  switch (direction) {
    case "right":
      return { start: box.left, end: box.right, lo: box.top, hi: box.bottom };
    case "left":
      return { start: -box.right, end: -box.left, lo: box.top, hi: box.bottom };
    case "down":
      return { start: box.top, end: box.bottom, lo: box.left, hi: box.right };
    case "up":
      return { start: -box.bottom, end: -box.top, lo: box.left, hi: box.right };
  }
}

/**
 * How far `to` is from `from` in a direction: the gap straight ahead, and
 * the gap to the side (0 when they line up). Null when `to` is not ahead.
 */
export function distance(
  from: Box,
  to: Box,
  direction: Direction,
): { ahead: number; aside: number } | null {
  const a = oriented(from, direction);
  const b = oriented(to, direction);
  const aMid = (a.start + a.end) / 2;
  const bMid = (b.start + b.end) / 2;
  const aside = b.lo > a.hi ? b.lo - a.hi : a.lo > b.hi ? a.lo - b.hi : 0;
  let ahead: number;
  if (b.start >= a.end - 1) {
    ahead = Math.max(0, b.start - a.end);
  } else if (bMid > aMid + 1 && b.end > a.end + 1) {
    // Overlapping, but reaching further: a neighbour in a tight row. One
    // that is off to the side is above or below, not ahead; one that wraps
    // the focused box is its container.
    if (aside > 0) return null;
    if (b.start <= a.start && b.lo <= a.lo && b.hi >= a.hi) return null;
    ahead = 0;
  } else if (
    bMid > aMid + 1 &&
    b.start >= a.start &&
    b.end <= a.end &&
    b.lo >= a.lo &&
    b.hi <= a.hi
  ) {
    // Inside the focused box, such as a control on a focused map.
    ahead = bMid - aMid;
  } else {
    return null;
  }
  return { ahead, aside };
}

/** The index of the box to move to from `from`, or -1 when nothing lies that way. */
export function nearest(
  from: Box,
  boxes: readonly Box[],
  direction: Direction,
): number {
  const a = oriented(from, direction);
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((box, index) => {
    const d = distance(from, box, direction);
    if (!d) return;
    const b = oriented(box, direction);
    // Among equals, the one that starts where this one does: below a
    // full-width row that is the first button, not the middle one.
    const drift = Math.abs(b.lo - a.lo);
    const score = d.ahead + d.aside * SIDEWAYS_COST + drift * 0.01;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}

const FOCUSABLE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable=""], [contenteditable="true"]';

function controls(scope: ParentNode): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (item) =>
      item.tabIndex >= 0 &&
      !item.matches(":disabled") &&
      !item.closest("[inert], [aria-hidden='true']") &&
      item.getClientRects().length > 0 &&
      getComputedStyle(item).visibility !== "hidden",
  );
}

/** A map whose arrows pan it: `use-map-view.ts` marks it while they do. */
const PANNABLE = ".leaflet-container[data-keyboard-pan]";

/**
 * An open dialog, or a panel lying over the screen, keeps focus to itself.
 * One that is mounted but not showing (a closed popover) does not count:
 * it has nothing to focus, and would leave the arrows with nowhere to go.
 */
export function scopeOf(doc: Document): HTMLElement {
  const layers = Array.from(
    doc.querySelectorAll<HTMLElement>(
      "dialog[open], [role='dialog'], [data-tv-scope]",
    ),
  ).filter(
    (layer) => layer.getClientRects().length > 0 && !layer.closest("[inert]"),
  );
  return layers[layers.length - 1] ?? doc.body;
}

/**
 * Controls that stay in reach while a panel keeps focus to itself: the
 * player's Pause button. An open modal dialog still covers them.
 */
export function alwaysIn(doc: Document, scope: HTMLElement): HTMLElement[] {
  if (scope.matches("dialog[open]")) return [];
  return Array.from(
    doc.querySelectorAll<HTMLElement>("[data-tv-always]"),
  ).filter((area) => !scope.contains(area) && !area.closest("[inert]"));
}

/**
 * Whether the caret in a rich-text field sits at the end the arrow points
 * to, with no text left to move through: the arrow then leaves the field.
 */
function atEdge(item: HTMLElement, direction: Direction): boolean {
  const doc = item.ownerDocument;
  const selection = doc.getSelection();
  if (
    !selection ||
    !selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !item.contains(selection.anchorNode)
  )
    return false;
  const caret = selection.getRangeAt(0);
  const rest = doc.createRange();
  rest.selectNodeContents(item);
  if (direction === "up" || direction === "left")
    rest.setEnd(caret.startContainer, caret.startOffset);
  else rest.setStart(caret.endContainer, caret.endOffset);
  return rest.toString().trim().length === 0;
}

/** Whether the focused control wants this arrow for itself. */
export function keepsArrow(item: HTMLElement, direction: Direction): boolean {
  // A rich-text field moves its caret, and lets go at its first and last
  // character, as a text area does. Otherwise a remote could not leave it.
  if (item.isContentEditable) return !atEdge(item, direction);
  const sideways = direction === "left" || direction === "right";
  if (item instanceof HTMLInputElement && item.type === "range")
    return sideways;
  const area = item instanceof HTMLTextAreaElement;
  if (!area && !(item instanceof HTMLInputElement)) return false;
  let start: number | null;
  let end: number | null;
  try {
    ({ selectionStart: start, selectionEnd: end } = item);
  } catch {
    return false;
  }
  // Checkboxes, number fields and the like have no caret to move.
  if (start === null || end === null) return false;
  if (start !== end) return true;
  if (!area && !sideways) return false;
  return direction === "left" || direction === "up"
    ? start > 0
    : end < item.value.length;
}

export function scroller(from: HTMLElement, down: boolean): HTMLElement | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight + 1) continue;
    const overflow = getComputedStyle(node).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const room = down
      ? node.scrollHeight - node.clientHeight - node.scrollTop
      : node.scrollTop;
    if (room > 1) return node;
  }
  return null;
}

/** Starts D-pad navigation on this page. Returns the function that stops it. */
export function installTvNavigation(view: Window = window): () => void {
  const doc = view.document;
  /** Where focus last was, to pick up from when its control goes away. */
  let last: Box | null = null;
  /** The map the arrows are moving, after select on it. */
  let panning: HTMLElement | null = null;

  function focus(item: HTMLElement) {
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function move(direction: Direction, event: KeyboardEvent) {
    const active = doc.activeElement;
    if (active instanceof HTMLIFrameElement) return;
    const scope = scopeOf(doc);
    const always = alwaysIn(doc, scope);
    const held =
      active instanceof HTMLElement &&
      active !== doc.body &&
      [scope, ...always].some((area) => area.contains(active))
        ? active
        : null;
    if (held && keepsArrow(held, direction)) return;
    const items = [scope, ...always]
      .flatMap((area) => controls(area))
      .filter((item) => item !== held)
      .map((item) => ({ item, box: item.getBoundingClientRect() as Box }));
    const first = items[0];
    if (!first) return;

    if (!held) {
      // Nothing has focus yet, or its control went away: start where focus
      // last was, else on the screen's own choice, else on the first
      // control in view.
      const chosen = scope.querySelector("[data-tv-start]");
      let start =
        items.find(({ item }) => item === chosen) ??
        items.find(({ box }) => box.bottom > 0 && box.right > 0) ??
        first;
      if (last) {
        const from = last;
        const spot = ({ box }: { box: Box }) =>
          Math.hypot(
            (box.left + box.right - from.left - from.right) / 2,
            (box.top + box.bottom - from.top - from.bottom) / 2,
          );
        start = items.reduce((a, b) => (spot(b) < spot(a) ? b : a));
      }
      event.preventDefault();
      focus(start.item);
      return;
    }

    const from = held.getBoundingClientRect();
    const next =
      items[
        nearest(
          from,
          items.map(({ box }) => box),
          direction,
        )
      ];
    const vertical = direction === "up" || direction === "down";
    const page = vertical ? scroller(held, direction === "down") : null;
    if (page) {
      // Read long text a step at a time instead of leaping to a control
      // well out of view: scroll until it is nearly on screen, then focus.
      const seen = page.getBoundingClientRect();
      const reach = page.clientHeight * 0.3;
      const far =
        next &&
        (direction === "down"
          ? next.box.top > seen.bottom + reach
          : next.box.bottom < seen.top - reach);
      if (!next || far) {
        event.preventDefault();
        page.scrollBy({
          top: page.clientHeight * (direction === "down" ? 0.6 : -0.6),
          behavior: "smooth",
        });
        return;
      }
    }
    if (!next) return;
    event.preventDefault();
    focus(next.item);
  }

  function release() {
    panning?.removeAttribute("data-tv-panning");
    panning = null;
  }

  // Leaflet takes the arrows on a focused map to pan it, and stops them
  // there, which would trap a remote on the map. So a focused map is passed
  // over like any control until select is pressed on it; then the arrows
  // pan, and select again lets go. A map whose arrows do not pan is an
  // ordinary control: there is nothing to switch on.
  function onMapKey(event: KeyboardEvent) {
    const active = doc.activeElement;
    if (
      !(active instanceof HTMLElement) ||
      !active.matches(PANNABLE) ||
      event.target !== active
    )
      return;
    if (event.key === "Enter" || (panning && event.key === "Escape")) {
      event.preventDefault();
      event.stopPropagation();
      if (panning) release();
      else {
        panning = active;
        active.setAttribute("data-tv-panning", "");
      }
      return;
    }
    const direction = DIRECTIONS[event.key];
    if (direction && panning !== active) {
      event.stopPropagation();
      move(direction, event);
    }
  }

  function onKey(event: KeyboardEvent) {
    const direction = DIRECTIONS[event.key];
    if (
      !direction ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    // A screen's own handler already moved focus for this press.
    if (doc.activeElement !== event.target) return;
    // The arrows belong to the map being panned, whether or not it took
    // this one.
    if (panning && panning === doc.activeElement) return;
    move(direction, event);
  }

  function onFocus(event: FocusEvent) {
    if (event.target instanceof HTMLElement)
      last = event.target.getBoundingClientRect();
    if (panning && event.target !== panning) release();
  }

  view.addEventListener("keydown", onMapKey, true);
  view.addEventListener("keydown", onKey);
  view.addEventListener("focusin", onFocus);
  return () => {
    release();
    view.removeEventListener("keydown", onMapKey, true);
    view.removeEventListener("keydown", onKey);
    view.removeEventListener("focusin", onFocus);
  };
}
