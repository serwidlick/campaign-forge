import { readDrawings, type MapDrawing } from "./drawing-model";
import { readFog, type MapFog } from "./fog-model";
import { rowId } from "@/lib/row-id";
import { DEFAULT_PIN_COLOR, mapColor, pathColor } from "./map-display";
export {
  DEFAULT_PIN_COLOR,
  ROUTE_COLORS,
  TERRITORY_COLORS,
} from "./map-display";

/**
 * A map is an element of kind `map`. Its image lives under `assets/maps/` in
 * the campaign folder and its structure lives in frontmatter:
 *
 *   image:  assets/maps/sword-coast.png
 *   width:  4096           (pixels)
 *   height: 3072
 *   fit:    contain        (how the image is framed when opened)
 *   scale:  { pixels: 512, distance: 100, unit: miles }
 *   grid:   { size: 70, offsetX: 0, offsetY: 0, color: "#000000" }   (square cells, in image pixels)
 *   pins:   [{ id, x, y, label, element, shared, icon, color }]   (x, y in image pixels, top-left origin)
 *   routes: [{ id, name, color, points: [{ x, y }], shared }]
 *   territories: [{ id, name, color, element, points: [{ x, y }], shared }]
 *   drawings: [{ id, kind, points, color, width, fill, hidden }]   (see drawing-model.ts)
 *
 * A pin or territory linked to another map nests that map inside this one.
 * `shared` means players may see that item when the map itself is shared.
 */
import type { ElementSummary } from "@/lib/types";

export interface Point {
  x: number;
  y: number;
}

export interface MapPin extends Point {
  id: string;
  label: string;
  /** Linked element id, if any. */
  element: string | null;
  /** Visible to players when the map is shared. */
  shared: boolean;
  /** One of the ids in `pin-icons.tsx`; "dot" is the plain marker. */
  icon: string;
  /** CSS colour of the marker. */
  color: string;
}

export interface MapRoute {
  id: string;
  name: string;
  color: string;
  points: Point[];
  /** Visible to players when the map is shared. */
  shared: boolean;
}

/** A named area: a faction's reach, a kingdom, a forest. Closed polygon. */
export interface MapTerritory {
  id: string;
  name: string;
  color: string;
  /** Linked element id (usually a faction or location), if any. */
  element: string | null;
  points: Point[];
  /** Visible to players when the map is shared. */
  shared: boolean;
}

export interface MapScale {
  /** This many image pixels... */
  pixels: number;
  /** ...span this much distance... */
  distance: number;
  /** ...in this unit (free text: miles, km, leagues). */
  unit: string;
}

/** A square grid drawn over the image, for battle maps. */
export interface MapGrid {
  /** Side of one cell, in image pixels. */
  size: number;
  /** Where the first full cell starts, in image pixels from the top left. */
  offsetX: number;
  offsetY: number;
  /** CSS colour of the lines. */
  color: string;
}

export const DEFAULT_GRID: MapGrid = {
  size: 70,
  offsetX: 0,
  offsetY: 0,
  color: "#000000",
};
export const GRID_COLORS = ["#000000", "#ffffff", "#e69a57", "#5aa9e6"];
/** Smaller cells are a typing mistake, not a battle map. */
export const MIN_GRID_SIZE = 8;
const MAX_GRID_LINES = 1000;

export type FitMode = "contain" | "cover" | "width" | "height" | "actual";

export const FIT_MODES: { id: FitMode; label: string }[] = [
  { id: "contain", label: "Fit" },
  { id: "cover", label: "Fill" },
  { id: "width", label: "Fit width" },
  { id: "height", label: "Fit height" },
  { id: "actual", label: "Actual size" },
];

export interface MapData {
  fog?: MapFog | null;
  image: string | null;
  width: number | null;
  height: number | null;
  fit: FitMode;
  scale: MapScale | null;
  grid: MapGrid | null;
  pins: MapPin[];
  routes: MapRoute[];
  territories: MapTerritory[];
  /** Walls, strokes and shapes drawn on the map, bottom first. */
  drawings: MapDrawing[];
}

/** Marker colours offered in the pin editor. */
export const PIN_COLORS = [
  "#e69a57",
  "#ef6b6b",
  "#5aa9e6",
  "#6fcf8a",
  "#c084fc",
  "#f2c14e",
  "#2dd4bf",
  "#f472b6",
  "#cfd4df",
];

/** Territories are usually a faction's or a realm's; then other maps. */
export const TERRITORY_LINK_KIND_ORDER = [
  "faction",
  "location",
  "map",
  "character",
  "creature",
  "event",
  "quest",
  "lore",
  "item",
  "arc",
  "session",
];

/**
 * Kinds in the order a pin is most likely to link to them. Locations first,
 * then other maps (a pin can open a sub-map), then the rest.
 */
export const PIN_LINK_KIND_ORDER = [
  "location",
  "map",
  "faction",
  "character",
  "creature",
  "item",
  "event",
  "quest",
  "lore",
  "arc",
  "session",
];

// ---- Parsing ----------------------------------------------------------

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function point(v: unknown): Point | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const x = num(o.x);
  const y = num(o.y);
  return x === null || y === null ? null : { x, y };
}

const groups = ["pins", "routes", "territories"] as const;
type MarkGroup = (typeof groups)[number];
export type MarkSelection = { group: MarkGroup; id: string };
export type MarkEdit = {
  [K in MarkGroup]: { group: K } & (
    | { add: MapData[K][number] }
    | { id: string; patch: Partial<Omit<MapData[K][number], "id">> | null }
  );
}[MarkGroup];

// Older files may have no row ID. Keep a stable selection while the row
// is in memory and assign its ID only when that row is actually edited.
const temporaryIds = new WeakMap<object, string>();
function markId(row: Record<string, unknown>) {
  const saved = str(row.id);
  if (saved) return saved;
  let id = temporaryIds.get(row);
  if (!id) {
    id = newId();
    temporaryIds.set(row, id);
  }
  return id;
}

function isRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Never write the display model back to disk. Its fallback names, inferred
// links and filtered vertices could change which marks pass the fog check.
export function editMark(map: Record<string, unknown>, edit: MarkEdit) {
  const { group } = edit;
  const raw = map[group] ?? [];
  if (!Array.isArray(raw)) return null;
  if ("add" in edit) return { [group]: [...raw, edit.add] };
  let index = -1;
  for (const [i, row] of raw.entries()) {
    if (!isRow(row) || markId(row) !== edit.id) continue;
    if (index !== -1) return null; // An ambiguous ID cannot be edited safely.
    index = i;
  }
  if (index === -1) return null;
  const rows = raw.slice();
  if (edit.patch === null) rows.splice(index, 1);
  else rows[index] = { ...rows[index], ...edit.patch, id: edit.id };
  return { [group]: rows };
}

export function mapLinks(map: Record<string, unknown>) {
  const links = new Set<string>();
  for (const group of groups) {
    const rows = map[group];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const link = str(row?.element);
      if (link) links.add(link);
    }
  }
  return [...links];
}

function readPath(
  row: Record<string, unknown>,
  i: number,
  kind: "route" | "territory",
) {
  const fallback =
    kind === "route"
      ? `Route ${i + 1}`
      : str(row.element)
        ? ""
        : `Territory ${i + 1}`;
  return {
    ...row,
    id: markId(row),
    name: str(row.name) ?? fallback,
    color: mapColor(str(row.color) ?? "", pathColor(kind, i)),
    points: Array.isArray(row.points)
      ? row.points.map(point).filter((p): p is Point => !!p)
      : [],
    shared: row.shared === true,
  };
}

/** An offset is only meaningful within one cell. */
function gridOffset(value: number, size: number) {
  return ((value % size) + size) % size;
}

export function readGrid(value: unknown): MapGrid | null {
  if (!isRow(value)) return null;
  const size = num(value.size);
  if (size === null || size < MIN_GRID_SIZE) return null;
  return {
    size,
    offsetX: gridOffset(num(value.offsetX) ?? 0, size),
    offsetY: gridOffset(num(value.offsetY) ?? 0, size),
    color: mapColor(str(value.color) ?? "", DEFAULT_GRID.color),
  };
}

/** Where the grid lines cross the image, or null when there are too many
 * to be a usable grid (a tiny cell size on a huge image). */
export function gridLines(grid: MapGrid, width: number, height: number) {
  if ((width + height) / grid.size > MAX_GRID_LINES) return null;
  const along = (offset: number, length: number) => {
    const out: number[] = [];
    for (let at = offset; at <= length; at += grid.size) out.push(at);
    return out;
  };
  return { xs: along(grid.offsetX, width), ys: along(grid.offsetY, height) };
}

export function readMap(e: Record<string, unknown>): MapData {
  const scaleRaw =
    e.scale && typeof e.scale === "object"
      ? (e.scale as Record<string, unknown>)
      : null;
  const pixels = num(scaleRaw?.pixels);
  const distance = num(scaleRaw?.distance);
  const scale =
    pixels && distance && pixels > 0 && distance > 0
      ? { pixels, distance, unit: str(scaleRaw?.unit) ?? "miles" }
      : null;

  const pins: MapPin[] = Array.isArray(e.pins)
    ? e.pins.flatMap((row) => {
        if (!isRow(row)) return [];
        const pt = point(row);
        if (!pt) return [];
        return [
          {
            ...row,
            ...pt,
            id: markId(row),
            label: typeof row.label === "string" ? row.label : "",
            element: str(row.element),
            shared: row.shared === true,
            icon: str(row.icon) ?? "dot",
            color: mapColor(str(row.color) ?? "", DEFAULT_PIN_COLOR),
          },
        ];
      })
    : [];

  const routes: MapRoute[] = Array.isArray(e.routes)
    ? e.routes.flatMap((row, i) =>
        isRow(row) ? [readPath(row, i, "route")] : [],
      )
    : [];
  const territories: MapTerritory[] = Array.isArray(e.territories)
    ? e.territories.flatMap((row, i) =>
        isRow(row)
          ? [{ ...readPath(row, i, "territory"), element: str(row.element) }]
          : [],
      )
    : [];

  const fit = FIT_MODES.some((m) => m.id === e.fit)
    ? (e.fit as FitMode)
    : "contain";

  return {
    ...("fog" in e ? { fog: readFog(e) } : {}),
    image: str(e.image),
    width: num(e.width),
    height: num(e.height),
    fit,
    scale,
    grid: readGrid(e.grid),
    pins,
    routes,
    territories,
    drawings: readDrawings(e.drawings),
  };
}

export function newId(): string {
  return rowId();
}

export function routeColor(index: number): string {
  return pathColor("route", index);
}

export function territoryColor(index: number): string {
  return pathColor("territory", index);
}

// ---- Geometry ----------------------------------------------------------

export function pixelDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function pathPixelLength(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    if (prev && cur) total += pixelDistance(prev, cur);
  }
  return total;
}

/** Area of a closed polygon in square image pixels (shoelace formula). */
export function polygonPixelArea(points: Point[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a && b) sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export interface RouteSnap {
  /** Nearest point on the route. */
  point: Point;
  /** Distance along the route from its start to `point`, in pixels. */
  along: number;
  /** Index of the segment's first vertex. */
  segment: number;
  /** Straight-line distance from the clicked point, in pixels. */
  offset: number;
}

/** Nearest point on a polyline to `c`, with its position along the line. */
export function snapToRoute(points: Point[], c: Point): RouteSnap | null {
  if (points.length === 0) return null;
  const first = points[0];
  if (!first) return null;
  if (points.length === 1) {
    return {
      point: first,
      along: 0,
      segment: 0,
      offset: pixelDistance(first, c),
    };
  }
  let best: RouteSnap | null = null;
  let cumulative = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t =
      len2 === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / len2),
          );
    const p = { x: a.x + t * dx, y: a.y + t * dy };
    const offset = pixelDistance(p, c);
    if (!best || offset < best.offset) {
      best = {
        point: p,
        along: cumulative + t * Math.sqrt(len2),
        segment: i,
        offset,
      };
    }
    cumulative += Math.sqrt(len2);
  }
  return best;
}

/** The part of a route between two snapped positions, as drawable points. */
export function routeSubPath(
  points: Point[],
  s1: RouteSnap,
  s2: RouteSnap,
): Point[] {
  const [from, to] = s1.along <= s2.along ? [s1, s2] : [s2, s1];
  return [
    from.point,
    ...points.slice(from.segment + 1, to.segment + 1),
    to.point,
  ];
}

// ---- Scale and formatting ---------------------------------------------

export function toDistance(pixels: number, scale: MapScale): number {
  return (pixels / scale.pixels) * scale.distance;
}

/** Square pixels to square map units. */
export function toArea(pixelArea: number, scale: MapScale): number {
  const perPixel = scale.distance / scale.pixels;
  return pixelArea * perPixel * perPixel;
}

export function formatArea(value: number, unit: string): string {
  const rounded =
    value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString()} sq ${unit}`;
}

export function formatDistance(value: number, unit: string): string {
  const rounded =
    value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString()} ${unit}`;
}

/** Leaflet zoom (CRS.Simple, zoom 0 = 1 image px per screen px) for a fit mode. */
export function fitZoom(
  mode: FitMode,
  containerWidth: number,
  containerHeight: number,
  imageWidth: number,
  imageHeight: number,
): number {
  if (imageWidth <= 0 || imageHeight <= 0) return 0;
  const sx = containerWidth / imageWidth;
  const sy = containerHeight / imageHeight;
  const scale =
    mode === "contain"
      ? Math.min(sx, sy)
      : mode === "cover"
        ? Math.max(sx, sy)
        : mode === "width"
          ? sx
          : mode === "height"
            ? sy
            : 1;
  return Math.log2(scale);
}

/** A mark's own caption takes precedence over its linked page name. */
export function pinName(pin: MapPin, linked?: ElementSummary): string {
  return pin.label.trim() ? pin.label : (linked?.name ?? "Unnamed pin");
}

export function territoryName(
  t: MapTerritory,
  linked?: ElementSummary,
): string {
  return t.name.trim() ? t.name : (linked?.name ?? "Unnamed territory");
}

// ---- Nesting -----------------------------------------------------------

export interface SubMapRef {
  /** What on this map leads to the sub-map. */
  via: "pin" | "territory";
  label: string;
  map: ElementSummary;
}

/** Maps reachable from this one through a pin or a territory. */
export function subMapsOf(
  data: MapData,
  pages: ReadonlyMap<string, ElementSummary>,
): SubMapRef[] {
  const out = new Map<string, SubMapRef>();
  function add(id: string | null, caption: string, via: SubMapRef["via"]) {
    if (!id || out.has(id)) return;
    const map = pages.get(id);
    if (map?.type !== "map") return;
    const label = caption.trim() ? caption : map.name;
    out.set(map.id, { via, label, map });
  }
  for (const pin of data.pins) add(pin.element, pin.label, "pin");
  for (const area of data.territories)
    add(area.element, area.name, "territory");
  return [...out.values()];
}

/** Maps that contain this one through a pin or a territory. */
export function parentMapsOf(
  mapId: string,
  elements: ElementSummary[],
): ElementSummary[] {
  return elements.filter((e) => {
    if (e.type !== "map" || e.id === mapId) return false;
    // Finding parent maps does not require parsing routes or fog geometry.
    return (
      (Array.isArray(e.pins) &&
        e.pins.some((p) => p?.element === mapId && !!point(p))) ||
      (Array.isArray(e.territories) &&
        e.territories.some((t) => t?.element === mapId))
    );
  });
}

/** Pulls an image URL out of a browser drag, if there is one. */
export function imageUrlFromDrag(dt: DataTransfer): string | null {
  const uriList = dt.getData("text/uri-list");
  const fromList = uriList
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  if (fromList && /^https?:\/\//i.test(fromList)) return fromList;

  const html = dt.getData("text/html");
  const img = /<img[^>]+src=["']([^"']+)["']/i.exec(html)?.[1];
  if (img && /^https?:\/\//i.test(img)) return img;

  const text = dt.getData("text/plain").trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  return null;
}

export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|webp|gif)$/i.test(path);
}

// Leaflet's simple CRS measures from the bottom left. Stored coordinates
// always use pixels from the top left, independent of the current map zoom.
export function toMapPoint(height: number, point: Point): [number, number] {
  return [height - point.y, point.x];
}
export function fromMapPoint(
  height: number,
  location: { lat: number; lng: number },
): Point {
  return { x: Math.round(location.lng), y: Math.round(height - location.lat) };
}
