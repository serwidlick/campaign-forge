import { portraitOf } from "@/features/images/portrait-model";
import { readMap } from "@/features/map/map-model";
import { audienceOf } from "@/features/table/players-model";
import type { ElementSummary, PagedScreenSource } from "@/lib/types";

export type Rect = [number, number, number, number];
export type Kind = "map" | "portrait" | "image" | "handout" | "text";
export type Template = "blank" | "full" | "side" | "split";

export interface SceneItem {
  id: string;
  kind: Kind;
  sourceId?: string | null;
  text?: string | null;
  rect: Rect;
  fit: "contain" | "cover";
  transparent: boolean;
  view?: { center: [number, number]; zoom: number } | null;
  hidden: boolean;
  locked: boolean;
  annotations: boolean;
}

export interface Scene {
  id: string;
  name: string;
  version: number;
  order: number;
  canvas: [number, number];
  items: SceneItem[];
  notes: string;
  revision?: string | null;
}

export interface Media {
  id: string;
  name: string;
  approved: boolean;
  revision: string;
}

export interface Library {
  scenes: Scene[];
  media: Media[];
  warnings?: string[];
}

// randomUUID is unavailable over LAN HTTP. Generate a UUID v4 on either origin.
function itemId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  return Array.from(
    bytes,
    (byte, index) =>
      ([4, 6, 8, 10].includes(index) ? "-" : "") +
      byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const labels: Record<Kind, string> = {
  map: "Map",
  image: "Image",
  portrait: "Portrait",
  handout: "Handout",
  text: "Text",
};
export const maxItems = 16;
export const sourceType = "application/x-campaign-forge-scene-source";

export function newItem(
  kind: Kind,
  sourceId?: string,
  rect: Rect = [0, 0, 1, 1],
): SceneItem {
  return {
    id: itemId(),
    kind,
    sourceId,
    rect,
    fit: "contain",
    transparent: false,
    hidden: false,
    locked: false,
    annotations: kind === "map",
  };
}

export function newScene(
  template: Template = "blank",
  name = "New scene",
  order = 10,
): Scene {
  const items: SceneItem[] = [];
  if (template === "full") items.push(newItem("image"));
  if (template === "side")
    items.push(
      newItem("map", undefined, [0, 0, 0.7, 1]),
      newItem("portrait", undefined, [0.7, 0, 0.3, 1]),
    );
  if (template === "split")
    items.push(
      newItem("image", undefined, [0, 0, 0.5, 1]),
      newItem("image", undefined, [0.5, 0, 0.5, 1]),
    );
  return { id: "", version: 1, name, order, canvas: [16, 9], items, notes: "" };
}

export function duplicate(scene: Scene, order: number): Scene {
  return {
    ...scene,
    id: "",
    revision: null,
    name:
      (Array.from(scene.name).slice(0, 153).join("") || "New scene") +
      " (copy)",
    order,
    items: scene.items.map((item) => ({ ...item, id: itemId() })),
  };
}

export function swap(
  item: SceneItem,
  kind: Kind,
  sourceId?: string,
): SceneItem {
  if (item.locked) return item;
  return {
    ...item,
    kind,
    sourceId,
    fit: "contain",
    view: null,
    annotations:
      kind === "map" &&
      (item.kind !== "map" || !item.sourceId || item.annotations),
    text: null,
  };
}

// Each edit to a frame stays on the canvas. Move preserves dimensions,
// resize preserves the top-left corner. Round away pointer noise.
const clamp = (value: number, max: number, min = 0) =>
  Math.min(max, Math.max(min, Math.round(value * 1e6) / 1e6));
export function transform(
  [x, y, w, h]: Rect,
  mode: "move" | "resize",
  dx: number,
  dy: number,
): Rect {
  return mode === "move"
    ? [clamp(x + dx, 1 - w), clamp(y + dy, 1 - h), w, h]
    : [x, y, clamp(w + dx, 1 - x, 0.01), clamp(h + dy, 1 - y, 0.01)];
}

export function pan(
  item: SceneItem,
  dx: number,
  dy: number,
  frameAspect = 1,
  sourceAspect = frameAspect,
) {
  const {
    center: [x, y],
    zoom,
  } = item.view ?? { center: [0.5, 0.5], zoom: 1 };
  // Convert frame-relative pointer travel to image-relative motion using the
  // same uniform fit or crop as the host, including the letterboxed axis.
  const ratio = frameAspect / sourceAspect;
  const scale =
    zoom * (item.fit === "cover" ? Math.max(ratio, 1) : Math.min(ratio, 1));
  return {
    ...item,
    view: {
      ...item.view,
      center: [clamp(x - (dx * ratio) / scale, 1), clamp(y - dy / scale, 1)],
      zoom,
    },
  } satisfies SceneItem;
}

// Keep the map coordinate under the cursor stationary as the view scales.
// The frame, keyboard and inspector controls zoom about the centre by default.
export function zoomMap(
  item: SceneItem,
  requested: number,
  x = 0.5,
  y = 0.5,
  frameAspect = 1,
  sourceAspect = frameAspect,
): SceneItem {
  const zoom = clamp(requested, 8, 1);
  const current = item.view?.zoom ?? 1;
  if (current === zoom || item.locked || item.kind !== "map") return item;
  const offset = current / zoom - 1;
  const moved = pan(
    item,
    (x - 0.5) * offset,
    (y - 0.5) * offset,
    frameAspect,
    sourceAspect,
  );
  return { ...item, view: { ...moved.view, zoom } };
}

export function moveLayer(items: SceneItem[], index: number, step: 1 | -1) {
  const item = items[index];
  if (!item || item.locked || !items[index + step]) return items;
  const next = [...items];
  next.splice(index, 1);
  next.splice(index + step, 0, item);
  return next;
}

export function playOrder(scenes: Scene[], index: number, step: 1 | -1) {
  const adjacent = scenes[index + step];
  if (!adjacent) return;
  let next = index + 2 * step;
  while (scenes[next]?.order === adjacent.order) next += step;
  const beyond = scenes[next];
  return beyond
    ? (adjacent.order + beyond.order) / 2
    : adjacent.order + step * 10;
}

export interface Source {
  id: string;
  name: string;
  available: boolean;
  revision?: string;
  links?: string[];
  aspect?: number;
}

export type Sources = Record<Exclude<Kind, "text">, Source[]>;

// Advisory for private drafts. Only the host can authorise the rendered pixels.
export function catalog(elements: ElementSummary[], media: Media[]): Sources {
  const sources: Sources = {
    map: [],
    portrait: [],
    handout: [],
    image: media.map(({ id, name, approved, revision }) => ({
      id,
      name,
      available: approved,
      revision,
    })),
  };
  for (const element of elements) {
    const source = {
      id: element.id,
      name: element.name,
      available: element.shared === true && audienceOf(element)?.length === 0,
      revision: element.updatedAt,
    };
    if (
      element.type === "map" &&
      typeof element.image === "string" &&
      element.image
    ) {
      const { pins, territories } = readMap(element);
      sources.map.push({
        ...source,
        links: [...pins, ...territories].flatMap((mark) =>
          mark.element ? [mark.element] : [],
        ),
        revision: JSON.stringify([element.updatedAt, element.image]),
        aspect:
          typeof element.width === "number" &&
          element.width > 0 &&
          typeof element.height === "number" &&
          element.height > 0
            ? element.width / element.height
            : undefined,
      });
    }
    const portrait = portraitOf(element);
    if (portrait)
      sources.portrait.push({
        ...source,
        revision: JSON.stringify([element.updatedAt, portrait]),
      });
    sources.handout.push({ ...source, links: element.links });
  }
  for (const list of Object.values(sources))
    list.sort((a: Source, b: Source) => a.name.localeCompare(b.name));
  return sources;
}

// Pages replace the whole picture. Never flatten several items into a clue
// or include hidden layers, scene metadata or GM notes in a text request.
export function pagedSource(
  scene: Scene,
  sources: Sources,
): PagedScreenSource | undefined {
  const visible = scene.items.filter((item) => !item.hidden);
  const item = visible[0];
  if (visible.length !== 1 || !item) return;
  if (item.kind === "text") {
    const message = item.text?.trim();
    // Match the host's Unicode character count. The host checks plain text.
    if (message && Array.from(message).length <= 2000) return { message };
  } else if (item.kind === "handout") {
    const page = sources.handout.find(
      (s) => s.id === item.sourceId && s.available,
    );
    if (page) return { id: page.id };
  }
}

export function describe(item: SceneItem, sources: Sources) {
  const { kind, sourceId } = item;
  if (kind === "text") {
    const text = item.text?.trim();
    return { label: text || "Text", warning: text ? null : "Add text" };
  }
  const source = sources[kind].find((s) => s.id === sourceId);
  const warning = !sourceId
    ? "Choose a source"
    : !source
      ? "Missing source"
      : !source.available
        ? "Private"
        : null;
  return { label: source?.name ?? labels[kind], warning };
}

export function placeholderAction(item: SceneItem) {
  return item.kind !== "text" && !item.sourceId
    ? "Choose " + labels[item.kind].toLowerCase()
    : null;
}

export function references(scene: Scene, id: string) {
  return scene.items.some(
    (item) => item.kind === "image" && item.sourceId === id,
  );
}

// The folder watcher reports a library change for every scene write, including
// saving a copy of the previous live frame. Only these entries affect this draft.
export function previewRevision(scene: Scene, library: Library) {
  return JSON.stringify([
    scene.id ? library.scenes.find((s) => s.id === scene.id)?.revision : null,
    ...scene.items
      .filter((item) => !item.hidden && item.kind === "image")
      .map((item) => {
        const media = library.media.find((m) => m.id === item.sourceId);
        return media && [media.id, media.revision, media.approved];
      }),
  ]);
}

// Most drag samples replace just one item. Compare the changed fields
// directly so large notes and handouts are never serialized per movement.
function sameLayer(a: SceneItem, b: SceneItem) {
  return (
    a === b ||
    (a.kind === b.kind &&
      a.rect.every((value, i) => value === b.rect[i]) &&
      a.fit === b.fit &&
      a.transparent === b.transparent &&
      a.view?.zoom === b.view?.zoom &&
      a.view?.center[0] === b.view?.center[0] &&
      a.view?.center[1] === b.view?.center[1] &&
      a.annotations === b.annotations &&
      (a.sourceId ?? null) === (b.sourceId ?? null) &&
      (a.text ?? null) === (b.text ?? null))
  );
}

function sameCanvas(a: Scene, b: Scene) {
  return a.canvas[0] === b.canvas[0] && a.canvas[1] === b.canvas[1];
}

// Notes, layer locks, names and invisible items never trigger a live render.
export function samePicture(a: Scene, b: Scene) {
  if (a === b) return true;
  if (!sameCanvas(a, b)) return false;
  const visible = b.items.filter((item) => !item.hidden);
  let index = 0;
  for (const item of a.items) {
    if (item.hidden) continue;
    const other = visible[index++];
    if (!other || !sameLayer(item, other)) return false;
  }
  return index === visible.length;
}

/** Saved layout includes GM-only fields. Rust sends null for absent options. */
export function sameLayout(a: Scene, b?: Scene) {
  if (!b || !a.id || !a.revision || a.id !== b.id || a.revision !== b.revision)
    return false;
  return (
    a === b ||
    (a.version === b.version &&
      a.order === b.order &&
      a.name === b.name &&
      a.notes === b.notes &&
      sameCanvas(a, b) &&
      a.items.length === b.items.length &&
      a.items.every((item, i) => {
        const other = b.items[i]!;
        return (
          item.id === other.id &&
          item.hidden === other.hidden &&
          item.locked === other.locked &&
          sameLayer(item, other)
        );
      }))
  );
}

export function layout(rect: Rect) {
  const [left, top, width, height] = rect.map((v) => v * 100 + "%");
  return { left, top, width, height };
}

export type Draft = {
  scene: Scene;
  saved: Scene | null;
  past: Scene[];
  future: Scene[];
};
export function openDraft(scene: Scene, saved: Scene | null = scene): Draft {
  return { scene, saved, past: [], future: [] };
}

// Coalesce pointer streams. Commits start a new history,
// so an undo can never reinstate an earlier file revision or a duplicate ID.
export function edit(
  draft: Draft,
  patch: Partial<Scene>,
  coalesce = false,
): Draft {
  return {
    ...draft,
    scene: { ...draft.scene, ...patch },
    past:
      coalesce && draft.past.length
        ? draft.past
        : [...draft.past.slice(-79), draft.scene],
    future: [],
  };
}

export function undo(draft: Draft): Draft {
  const scene = draft.past.at(-1);
  return scene
    ? {
        ...draft,
        scene,
        past: draft.past.slice(0, -1),
        future: [...draft.future, draft.scene],
      }
    : draft;
}

export function redo(draft: Draft): Draft {
  const scene = draft.future.at(-1);
  return scene
    ? {
        ...draft,
        scene,
        past: [...draft.past, draft.scene],
        future: draft.future.slice(0, -1),
      }
    : draft;
}
