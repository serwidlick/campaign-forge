import {
  labels,
  isWidget,
  maxItems,
  newItem,
  numberCountdowns,
  swap,
  transform,
  type Kind,
  type Rect,
  type SceneItem,
} from "./model";

export function emptySlot(item: SceneItem) {
  return (
    !item.hidden &&
    !item.locked &&
    !isWidget(item.kind) &&
    (item.kind === "text" ? !item.text?.trim() : !item.sourceId)
  );
}

function clockFrame(items: SceneItem[]): Rect {
  const clocks = items.filter((i) => i.kind === "countdown" && !i.hidden);
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 6; row++) {
      const x = 0.68 - 0.32 * column,
        y = 0.03 + 0.16 * row;
      if (
        clocks.every(
          ({ rect: [l, t, w, h] }) =>
            x >= l + w || x + 0.28 <= l || y >= t + h || y + 0.14 <= t,
        )
      )
        return [x, y, 0.28, 0.14];
    }
  }
  return [0.68, 0.03, 0.28, 0.14];
}

export interface Placement {
  kind: Kind;
  portrait?: boolean;
  overVideo?: boolean;
  keepFraming?: boolean;
  sourceId?: string;
  text?: string;
  at?: [number, number];
  replace?: SceneItem;
}

// Presets are ordinary frames. Custom adjustments, undo and old templates
// do not depend on a new saved layout mode.
export const frames: Record<"full" | "card" | "side" | "strip", Rect> = {
  full: [0, 0, 1, 1],
  card: [0.2, 0.2, 0.6, 0.6],
  side: [0.66, 0, 0.34, 1],
  strip: [0, 0.75, 1, 0.25],
};

type Result =
  { items: SceneItem[]; item: SceneItem; error?: never } | { error: string };

// Source clicks and drops share the same placement rules. A drop is local
// to its frame. A click uses the uppermost matching empty slot anywhere.
export function placeLayer(
  items: SceneItem[],
  {
    kind,
    sourceId,
    at,
    replace,
    text,
    portrait,
    overVideo,
    keepFraming,
  }: Placement,
): Result {
  if (kind === "text" && !text?.trim())
    return { error: "Enter a caption before adding text." };
  if (replace && (!items.includes(replace) || replace.locked))
    return { error: "The layer changed or is locked. Choose it again." };
  const slots = items.filter((item) => {
    if (!emptySlot(item)) return false;
    if (!at) return true;
    const [x, y, w, h] = item.rect;
    return x <= at[0] && at[0] <= x + w && y <= at[1] && at[1] <= y + h;
  });
  const slot = replace ?? slots.filter((item) => item.kind === kind).at(-1);
  const incompatible =
    replace && emptySlot(replace) && replace.kind !== kind
      ? replace
      : !slot && at
        ? slots.at(-1)
        : undefined;
  if (incompatible)
    return {
      error:
        "This slot needs a " +
        labels[incompatible.kind].toLowerCase() +
        ". Choose a matching slot or drop on free space.",
    };
  if (!slot && items.length >= maxItems)
    return {
      error: "Scenes can hold 16 layers. Fill an empty slot or swap an item.",
    };
  const [x, y] = at ?? [0.5, 0.5];
  const board =
    kind === "initiative" && (items.some((i) => !i.hidden) || overVideo);
  const caption = kind === "text" && overVideo;
  const rect: Rect =
    kind === "countdown"
      ? clockFrame(items)
      : isWidget(kind)
        ? [0.2, 0.35, 0.6, 0.3]
        : caption || (board && portrait)
          ? frames.strip
          : board
            ? frames.side
            : items.length || overVideo
              ? frames.card
              : frames.full;
  // Reserve existing numbers before a swap can add or remove an earlier clock.
  const next = [...numberCountdowns(items)];
  const index = slot ? items.indexOf(slot) : items.length;
  const layer = slot
    ? swap(next[index]!, kind, sourceId)
    : newItem(
        kind,
        sourceId,
        at
          ? transform(
              rect,
              "move",
              x - rect[0] - rect[2] / 2,
              y - rect[1] - rect[3] / 2,
            )
          : [...rect],
      );
  if (!slot && (board || caption)) layer.transparent = true;
  if (slot && emptySlot(slot)) {
    layer.fit = slot.fit;
    layer.annotations = slot.annotations;
  } else if (
    keepFraming &&
    slot?.kind === kind &&
    (kind === "image" || kind === "portrait")
  ) {
    layer.fit = slot.fit;
    layer.view = slot.view;
  }
  if (kind === "text") layer.text = text;
  next[index] = layer;
  const numbered = numberCountdowns(next);
  return { item: numbered[index]!, items: numbered };
}
