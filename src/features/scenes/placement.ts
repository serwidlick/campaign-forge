import {
  labels,
  maxItems,
  newItem,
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
    (item.kind === "text" ? !item.text?.trim() : !item.sourceId)
  );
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
  const rect =
    caption || (board && portrait)
      ? frames.strip
      : board
        ? frames.side
        : items.length || overVideo
          ? frames.card
          : frames.full;
  const layer = slot
    ? swap(slot, kind, sourceId)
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
  return {
    item: layer,
    items: slot
      ? items.map((i) => (i === slot ? layer : i))
      : [...items, layer],
  };
}
