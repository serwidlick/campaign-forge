import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { MapPath } from "@/features/map/map-display";
import type { Point } from "@/features/map/map-model";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { DiskChanges } from "@/lib/types";

import { anyDetails, mapAnnotations, type MapAnnotations } from "./map-details";
import {
  cropCenter,
  newItem,
  type Kind,
  type SceneItem,
  type Source,
  type Sources,
} from "./model";

export type Annotations = {
  routes: MapPath[];
  territories: (MapPath &
    Partial<Point & { label: string; caption: string }>)[];
  pins: (Point & {
    label?: string;
    color: string;
    icon?: string;
    linksMap?: boolean;
  })[];
};

// Only the GM layer command returns these counts. The display gets pixels.
export type HiddenMarks = Partial<
  Record<
    "unshared" | "restricted" | "link" | "fog" | "invalid" | "outside",
    Partial<Record<"pin" | "route" | "territory", number>>
  >
>;

export type Picture = {
  data: string;
  mime: "image/jpeg" | "image/png";
  width: number;
  height: number;
  annotations?: Annotations;
  hiddenMarks?: HiddenMarks;
  // Only the GM's selected layer can follow these links. The public picture
  // and the editable scene contain no navigation table.
  navigation?: Record<string, { elementId?: string; label?: string }>;
  annotationError?: string;
};
// Positions are relative to the names approved for this screen. Never join
// these to the GM's combatants by index or parse aliases for a turn marker.
export type TurnBoard = {
  names: string[];
  current: number | null;
  cellWidth: number;
};
type Page = { text: string; wholeBody: boolean } | { board: TurnBoard };
export type Layer =
  Page | (Omit<Picture, "data" | "mime"> & { src: string }) | { error: string };
export type KindWithSource = keyof Sources;

interface Request {
  campaignId: string;
  kind: KindWithSource;
  sourceId: string;
  revision?: string;
  links?: string[];
  annotations?: MapAnnotations;
  compact?: boolean;
}

// Geometry and annotations are applied locally. A shared map used twice in
// different frames needs only one read of the GM-only source projection.
export function layerKey(
  campaignId: string,
  kind: KindWithSource,
  source: Source,
  compact?: boolean,
) {
  return JSON.stringify({
    campaignId,
    kind,
    sourceId: source.id,
    compact: compact || undefined,
    revision: source.revision,
    links: source.links,
  });
}

async function project({
  campaignId,
  kind,
  sourceId,
  annotations,
  compact,
}: Request): Promise<Layer> {
  const item = newItem(kind, sourceId);
  if (compact) item.compact = true;
  if (annotations !== undefined) item.annotations = annotations;
  const layer = await sceneCommand<Picture | Page>({
    action: "layer",
    campaignId,
    item,
  });
  if (kind === "initiative") {
    const board = layer && "board" in layer ? layer.board : undefined;
    if (
      !board ||
      !Array.isArray(board.names) ||
      (!compact && !board.names.length) ||
      (compact && board.names.length > 2) ||
      board.names.length > 24 ||
      !board.names.every((name) => typeof name === "string" && name.trim()) ||
      !Number.isFinite(board.cellWidth) ||
      board.cellWidth <= 0 ||
      (board.current !== null &&
        (!Number.isInteger(board.current) ||
          board.current < 0 ||
          board.current >= board.names.length))
    )
      throw new Error("The host could not provide the turn order board.");
    return { board };
  }
  if (kind === "handout") {
    if (
      !("text" in layer) ||
      typeof layer.text !== "string" ||
      typeof layer.wholeBody !== "boolean"
    )
      throw new Error("The host could not read this handout.");
    return { text: layer.text, wholeBody: layer.wholeBody };
  }
  if (
    !("data" in layer) ||
    !layer.data ||
    !["image/jpeg", "image/png"].includes(layer.mime) ||
    !(layer.width > 0 && layer.height > 0)
  )
    throw new Error("The host could not read this picture.");
  const { data, mime, ...rest } = layer;
  return { ...rest, src: "data:" + mime + ";base64," + data };
}

type Listener = (value?: Layer) => void;
type Entry = {
  request: Request;
  listeners: Set<Listener>;
  result?: Layer;
};

// Share the host's render slots with scene previews and visual projections.
// Permission and missing-source errors always return immediately.
export function projectionRetryDelay(
  message: string,
  attempt: number,
  limit = 3,
) {
  return attempt < limit && message.includes("host is rendering two pictures")
    ? 100 * 2 ** Math.min(attempt, 4)
    : 0;
}

// Only mounted layers keep a projection. Queueing a single read at a time
// leaves the second host renderer available for Show and live editing.
export function createLayerReader(read = project) {
  const entries = new Map<string, Entry>();
  let busy = false;

  async function drain() {
    if (busy) return;
    const pending = [...entries].find(
      ([, entry]) => entry.listeners.size && !entry.result,
    );
    if (!pending) return;
    const [key, entry] = pending;
    busy = true;
    try {
      for (let retry = 0; entries.get(key) === entry; retry++) {
        try {
          entry.result = await read(entry.request);
          break;
        } catch (error) {
          const message = errorMessage(error);
          const delay = projectionRetryDelay(message, retry);
          if (!delay) {
            entry.result = { error: message };
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    } finally {
      busy = false;
    }
    if (entries.get(key) === entry) {
      for (const listener of entry.listeners) listener(entry.result);
    }
    void drain();
  }
  function subscribe(key: string, listener: Listener) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { request: JSON.parse(key) as Request, listeners: new Set() };
      entries.set(key, entry);
    }
    const { listeners, result } = entry;
    listeners.add(listener);
    if (result) listener(result);
    else queueMicrotask(drain);
    return () => {
      listeners.delete(listener);
      // A different scene can reuse the same map in this React commit.
      if (!listeners.size)
        queueMicrotask(() => {
          if (!listeners.size) entries.delete(key);
        });
    };
  }
  function invalidate(changes: DiskChanges) {
    for (const [key, { request, listeners }] of entries) {
      // Links inside handouts and maps also depend on other pages' audiences.
      if (
        !changes.campaignChanged &&
        !changes.listChanged &&
        !changes.elementIds.includes(request.sourceId) &&
        !request.links?.some((link) => changes.elementIds.includes(link))
      )
        continue;
      entries.set(key, { request, listeners });
      for (const listener of listeners) listener();
    }
    void drain();
  }
  return {
    subscribe,
    invalidate,
    peek: (key: string) => entries.get(key)?.result,
  };
}

type Reader = ReturnType<typeof createLayerReader>;

function useProjection(reader: Reader, key: string | undefined) {
  const subscribe = useCallback(
    (notify: () => void) => (key ? reader.subscribe(key, notify) : () => {}),
    [key, reader],
  );
  return useSyncExternalStore(subscribe, () =>
    key ? reader.peek(key) : undefined,
  );
}

// A crowded map can exceed the host's limit for all details together.
// Only then ask for the smaller selection, leaving normal toggles local.
function subsetKey(
  key: string | undefined,
  layer: Layer | undefined,
  setting: MapAnnotations,
) {
  if (
    !key ||
    !layer ||
    !("annotationError" in layer) ||
    !layer.annotationError ||
    (setting.pins && setting.routes && setting.territories) ||
    !anyDetails(setting)
  )
    return;
  return JSON.stringify({
    ...(JSON.parse(key) as Request),
    annotations: setting,
  });
}

export function peekMap(reader: Reader, key: string, setting: MapAnnotations) {
  const base = reader.peek(key);
  const subset = subsetKey(key, base, setting);
  return subset ? reader.peek(subset) : base;
}

function filterDetails(
  layer: Layer | undefined,
  setting: MapAnnotations,
): Layer | undefined {
  if (
    !layer ||
    !("src" in layer) ||
    (setting.pins && setting.routes && setting.territories)
  )
    return layer;
  if (!anyDetails(setting))
    return {
      ...layer,
      annotations: undefined,
      hiddenMarks: undefined,
      annotationError: undefined,
    };
  const { pins, routes, territories } = setting;
  const marks = layer.annotations;
  // Omit entire categories so the host's per-kind link indexes stay valid.
  const annotations = marks && {
    pins: pins ? marks.pins : [],
    routes: routes ? marks.routes : [],
    territories: territories ? marks.territories : [],
  };
  return { ...layer, annotations };
}

// The canvas and its map controls must read the same projection. A geometry
// change doesn't affect the source or require serializing its links again.
export function useLayer(
  reader: Reader,
  campaignId: string | undefined,
  kind: KindWithSource,
  source: Source | undefined,
  setting: MapAnnotations = mapAnnotations(true),
  compact?: boolean,
) {
  const key = useMemo(
    () =>
      campaignId && source?.available
        ? layerKey(campaignId, kind, source, compact)
        : undefined,
    [campaignId, kind, source, compact],
  );
  const base = useProjection(reader, key);
  const subset = useMemo(
    () => subsetKey(key, base, setting),
    [key, base, setting],
  );
  const retry = useProjection(reader, subset);
  const raw = subset ? retry : base;
  const layer = useMemo(
    () => (kind === "map" ? filterDetails(raw, setting) : raw),
    [kind, raw, setting],
  );
  return { key: subset ?? key, layer, raw };
}

// Use the same reference pixel boundaries as the public rasterizer, even
// when the editor canvas is only a few hundred pixels across.
export function frameSize(
  [w, h]: [number, number],
  [x, y, width, height]: SceneItem["rect"],
  minimum = 1,
) {
  const scale = Math.min(1920 / Math.max(w, h), 1080 / Math.min(w, h));
  const horizontal = Math.round(w * scale);
  const vertical = Math.round(h * scale);
  return {
    width: Math.max(
      minimum,
      Math.round((x + width) * horizontal) - Math.round(x * horizontal),
    ),
    height: Math.max(
      minimum,
      Math.round((y + height) * vertical) - Math.round(y * vertical),
    ),
  };
}

// Recompute the visible focus when the frame changes shape. The requested
// point is still saved, so resizing back restores the original crop.
export function viewport(
  item: Pick<SceneItem, "fit" | "view"> & { kind?: Kind },
  w: number,
  h: number,
  picture: Pick<Picture, "width" | "height">,
) {
  const {
    center: [cx, cy],
    zoom,
  } = item.view ?? { center: [0.5, 0.5], zoom: 1 };
  const scale =
    zoom *
    (item.fit === "cover" ? Math.max : Math.min)(
      w / picture.width,
      h / picture.height,
    );
  const width = picture.width * scale,
    height = picture.height * scale;
  const crop = item.kind === "image" || item.kind === "portrait";
  return {
    x: w / 2 - (crop ? cropCenter(cx, w / width) : cx) * width,
    y: h / 2 - (crop ? cropCenter(cy, h / height) : cy) * height,
    width,
    height,
    scale,
  };
}
