import { rowId } from "@/lib/row-id";

/**
 * What a GM draws on a map to build a battle map inside the app: walls,
 * freehand strokes, rooms and terrain. Drawings live in the map's
 * frontmatter, one row per shape, and are part of the map's picture: players
 * who see the map see them, except the rows marked `hidden`
 * (`src-tauri/src/table/share/drawing.rs` decides, and reads the same rows).
 *
 *   drawings:
 *     - id: k3f9
 *       kind: wall            (wall, stroke, rect, ellipse or area)
 *       points: "70,70 350,70 350,280"     (image pixels, top-left origin)
 *       color: "#2b2b2b"
 *       width: 8              (image pixels, so a line scales with the map)
 *       fill: true            (rect, ellipse and area only)
 *       hidden: true          (GM only)
 *
 * Points are one line of text, like an SVG polyline, so a long freehand
 * stroke stays one readable line in the file.
 */

interface Point {
  x: number;
  y: number;
}
interface Grid {
  size: number;
  offsetX: number;
  offsetY: number;
}

export const DRAWING_KINDS = [
  "wall",
  "stroke",
  "rect",
  "ellipse",
  "area",
] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];

export interface MapDrawing {
  id: string;
  kind: DrawingKind;
  /** wall, stroke: the line. rect, ellipse: two opposite corners. area: the outline. */
  points: Point[];
  color: string;
  /** Line width in image pixels. */
  width: number;
  fill: boolean;
  /** Kept from players. */
  hidden: boolean;
}

export const DEFAULT_DRAWING_COLOR = "#2b2b2b";
export const DRAWING_COLORS = [
  "#2b2b2b",
  "#f1ead9",
  "#7a5a3a",
  "#8b8f98",
  "#3f7a4f",
  "#3f7fbf",
  "#c0453a",
  "#d9a441",
];
/** How solid a fill is (`FILL_ALPHA` in drawing.rs is the same, out of 255). */
export const FILL_OPACITY = 0.35;
const DEFAULT_WIDTH = 4;
const MAX_WIDTH = 400;
const MAX_COORDINATE = 1_000_000;

/** A line has no inside to fill. */
export function isClosed(kind: DrawingKind) {
  return kind === "rect" || kind === "ellipse" || kind === "area";
}

function enoughPoints(kind: DrawingKind, count: number) {
  if (kind === "rect" || kind === "ellipse") return count === 2;
  return count >= (kind === "area" ? 3 : 2);
}

// ---- Reading and writing rows ------------------------------------------

// A coordinate as it is written: plain decimal digits with an optional sign
// and fraction. The table reads the very same text (`coordinate` in
// drawing.rs), so the GM never sees a shape that players are not sent.
const COORDINATE = /^-?\d+(\.\d+)?$/;

/** `"70,70 350,70"` as points, or null when any part is not a coordinate. */
export function parsePoints(text: unknown): Point[] | null {
  if (typeof text !== "string") return null;
  const out: Point[] = [];
  // ASCII white space only, as the table splits it.
  for (const pair of text.split(/[ \t\n\f\r]+/)) {
    if (!pair) continue;
    const parts = pair.split(",");
    if (parts.length !== 2 || !parts.every((part) => COORDINATE.test(part)))
      return null;
    const [x, y] = parts.map(Number) as [number, number];
    if (Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE)
      return null;
    out.push({ x, y });
  }
  return out;
}

/** Points as text, to a hundredth of a pixel and never in exponent form. */
export function formatPoints(points: readonly Point[]) {
  const plain = (value: number) => String(Math.round(value * 100) / 100 || 0);
  return points.map((p) => `${plain(p.x)},${plain(p.y)}`).join(" ");
}

function isRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// A row written by hand may have no id. It is still drawn and can still be
// erased: its place in the list stands in for one.
function idOf(row: Record<string, unknown>, index: number) {
  return typeof row.id === "string" && row.id ? row.id : `#${index}`;
}

/** The drawings in a map's frontmatter that can be drawn, in order. */
export function readDrawings(value: unknown): MapDrawing[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row, index): MapDrawing[] => {
    if (!isRow(row)) return [];
    const kind = DRAWING_KINDS.find((k) => k === row.kind);
    const points = parsePoints(row.points);
    if (!kind || !points || !enoughPoints(kind, points.length)) return [];
    const width =
      typeof row.width === "number" && Number.isFinite(row.width)
        ? Math.min(MAX_WIDTH, Math.max(1, row.width))
        : DEFAULT_WIDTH;
    return [
      {
        id: idOf(row, index),
        kind,
        points,
        color:
          typeof row.color === "string" && /^#[\da-f]{6}$/i.test(row.color)
            ? row.color
            : DEFAULT_DRAWING_COLOR,
        width,
        fill: isClosed(kind) && row.fill === true,
        // Like the table: anything but an absent or false flag is hidden.
        hidden: row.hidden !== undefined && row.hidden !== false,
      },
    ];
  });
}

/** The row a drawing is saved as. Flags that are off are left out. */
export function drawingRow(drawing: MapDrawing): Record<string, unknown> {
  return {
    id: drawing.id,
    kind: drawing.kind,
    points: formatPoints(drawing.points),
    color: drawing.color,
    width: drawing.width,
    ...(drawing.fill && isClosed(drawing.kind) ? { fill: true } : {}),
    ...(drawing.hidden ? { hidden: true } : {}),
  };
}

export type DrawingEdit =
  | { add: MapDrawing }
  | { remove: string }
  | { clear: true }
  /** Rows put back where they were, exactly as they were on disk. */
  | { restore: unknown[]; at: number };

/** A `drawings` field that is something other than a list of rows. */
export function drawingsUnreadable(map: Record<string, unknown>) {
  return map.drawings != null && !Array.isArray(map.drawings);
}

/**
 * The frontmatter patch for an edit and the edit that takes it back, or
 * null when it changes nothing. Rows are edited as they are on disk: one the
 * editor cannot draw, or a field it does not know, is kept as written. A
 * field that is not a list is never edited or replaced.
 */
export function editDrawings(
  map: Record<string, unknown>,
  edit: DrawingEdit,
): { drawings: unknown[]; undo: DrawingEdit } | null {
  const raw = map.drawings ?? [];
  if (!Array.isArray(raw)) return null;
  if ("add" in edit)
    return {
      drawings: [...raw, drawingRow(edit.add)],
      undo: { remove: edit.add.id },
    };
  if ("clear" in edit)
    return raw.length ? { drawings: [], undo: { restore: raw, at: 0 } } : null;
  if ("restore" in edit) {
    if (!edit.restore.length) return null;
    const at = Math.min(Math.max(0, edit.at), raw.length);
    return {
      drawings: [...raw.slice(0, at), ...edit.restore, ...raw.slice(at)],
      undo: { clear: true },
    };
  }
  const index = raw.findIndex(
    (row, i) => isRow(row) && idOf(row, i) === edit.remove,
  );
  if (index === -1) return null;
  return {
    drawings: raw.filter((_, i) => i !== index),
    undo: { restore: [raw[index]], at: index },
  };
}

// The most the table sends for one map (MAX_SHAPES and MAX_POINTS in
// drawing.rs). It stops at the first drawing that does not fit.
const MAX_SHARED_SHAPES = 2000;
const MAX_SHARED_POINTS = 40_000;

/**
 * How many of a map's drawings players are sent, out of those meant for
 * them. The two differ only on a map with more than the table carries.
 */
export function playersReceive(drawings: readonly MapDrawing[]) {
  const meant = drawings.filter((drawing) => !drawing.hidden);
  let points = MAX_SHARED_POINTS;
  let sent = 0;
  for (const drawing of meant) {
    if (sent === MAX_SHARED_SHAPES || drawing.points.length > points) break;
    points -= drawing.points.length;
    sent++;
  }
  return { sent, meant: meant.length };
}

export function newDrawingId() {
  return rowId();
}

// ---- Geometry ----------------------------------------------------------

/**
 * The nearest grid corner, edge midpoint or cell centre: half a cell is fine
 * enough for a door or a pillar and coarse enough that walls meet exactly.
 */
export function snapToGrid(grid: Grid, point: Point): Point {
  const half = grid.size / 2;
  const snap = (value: number, offset: number) =>
    Math.round((Math.round((value - offset) / half) * half + offset) * 100) /
    100;
  return { x: snap(point.x, grid.offsetX), y: snap(point.y, grid.offsetY) };
}

function segmentDistance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0
      ? 0
      : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * A freehand stroke with the points that add nothing removed
 * (Ramer-Douglas-Peucker): no point of the original is further than
 * `tolerance` from the result.
 */
export function simplifyStroke(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.slice();
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const spans: [number, number][] = [[0, points.length - 1]];
  while (spans.length) {
    const [from, to] = spans.pop()!;
    let worst = -1;
    let reach = tolerance;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(points[i]!, points[from]!, points[to]!);
      if (d > reach) {
        reach = d;
        worst = i;
      }
    }
    if (worst === -1) continue;
    keep[worst] = true;
    spans.push([from, worst], [worst, to]);
  }
  return points.filter((_, i) => keep[i]);
}

/** Points in a row that are the same place, as one: a double click. */
export function withoutRepeats(points: Point[]): Point[] {
  return points.filter((p, i) => {
    const before = points[i - 1];
    return !before || before.x !== p.x || before.y !== p.y;
  });
}

function box(drawing: MapDrawing) {
  const [a, b] = drawing.points as [Point, Point];
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

function insidePolygon(p: Point, ring: Point[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

/**
 * Whether a click at `p` is on the drawing: within `slack` pixels of its
 * line, or anywhere inside it when it is filled.
 */
export function hitsDrawing(drawing: MapDrawing, p: Point, slack: number) {
  const reach = slack + drawing.width / 2;
  if (drawing.kind === "ellipse") {
    const { x, y, width, height } = box(drawing);
    const rx = width / 2;
    const ry = height / 2;
    const dx = p.x - (x + rx);
    const dy = p.y - (y + ry);
    const within = (grow: number) =>
      rx + grow > 0 &&
      ry + grow > 0 &&
      (dx / (rx + grow)) ** 2 + (dy / (ry + grow)) ** 2 <= 1;
    if (!within(reach)) return false;
    return drawing.fill || !within(-reach);
  }
  let ring = drawing.points;
  if (drawing.kind === "rect") {
    const { x, y, width, height } = box(drawing);
    ring = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
  }
  const closed = isClosed(drawing.kind);
  if (closed && drawing.fill && insidePolygon(p, ring)) return true;
  const last = closed ? ring.length : ring.length - 1;
  for (let i = 0; i < last; i++)
    if (segmentDistance(p, ring[i]!, ring[(i + 1) % ring.length]!) <= reach)
      return true;
  return false;
}

/** The drawing a click lands on. Later drawings are on top. */
export function drawingAt(drawings: MapDrawing[], p: Point, slack: number) {
  for (let i = drawings.length - 1; i >= 0; i--)
    if (hitsDrawing(drawings[i]!, p, slack)) return drawings[i]!;
  return null;
}

/**
 * Squares from one point to another, counting a diagonal step as one: the
 * larger of the columns and rows between their cells.
 */
export function squaresBetween(grid: Grid, a: Point, b: Point) {
  const cell = (value: number, offset: number) =>
    Math.floor((value - offset) / grid.size);
  return Math.max(
    Math.abs(cell(a.x, grid.offsetX) - cell(b.x, grid.offsetX)),
    Math.abs(cell(a.y, grid.offsetY) - cell(b.y, grid.offsetY)),
  );
}

// ---- Drawing instructions ------------------------------------------------

export interface DrawingShape {
  tag: "polyline" | "polygon" | "rect" | "ellipse";
  attrs: Record<string, string | number>;
}

/**
 * How a drawing is put on screen, as one SVG element in image pixels. The
 * GM's editor, the battle board and the player's map all draw from this.
 */
export function drawingShape(drawing: MapDrawing): DrawingShape {
  const style = {
    stroke: drawing.color,
    "stroke-width": drawing.width,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    fill: drawing.fill ? drawing.color : "none",
    "fill-opacity": FILL_OPACITY,
    "fill-rule": "evenodd",
  };
  if (drawing.kind === "rect")
    return { tag: "rect", attrs: { ...box(drawing), ...style } };
  if (drawing.kind === "ellipse") {
    const { x, y, width, height } = box(drawing);
    return {
      tag: "ellipse",
      attrs: {
        cx: x + width / 2,
        cy: y + height / 2,
        rx: width / 2,
        ry: height / 2,
        ...style,
      },
    };
  }
  return {
    tag: drawing.kind === "area" ? "polygon" : "polyline",
    attrs: { points: formatPoints(drawing.points), ...style },
  };
}

// ---- A blank map ---------------------------------------------------------

export const PAPER_COLORS = [
  { id: "parchment", label: "Parchment", color: "#e9dfc6" },
  { id: "stone", label: "Stone", color: "#9a9ca0" },
  { id: "grass", label: "Grass", color: "#6f8f58" },
  { id: "sand", label: "Sand", color: "#d8c08a" },
  { id: "slate", label: "Slate", color: "#2c3038" },
  { id: "white", label: "White", color: "#f7f6f2" },
];
/** The largest picture a fogged map may have, so a blank map can be fogged. */
export const MAX_BLANK_SIDE = 8192;
const MAX_BLANK_PIXELS = 16_777_216;

/** The picture and grid of a blank map, or why it cannot be made. */
export function blankMap(columns: number, rows: number, cell: number) {
  if (![columns, rows, cell].every((n) => Number.isInteger(n) && n > 0))
    return { error: "Use whole numbers above zero." };
  if (cell < 8) return { error: "Squares must be at least 8 px." };
  const width = columns * cell;
  const height = rows * cell;
  if (
    width > MAX_BLANK_SIDE ||
    height > MAX_BLANK_SIDE ||
    width * height > MAX_BLANK_PIXELS
  )
    return {
      error: "That map is too large. Use fewer or smaller squares.",
    };
  return { width, height };
}

/** Grid lines that show on a paper colour: dark on light, light on dark. */
export function gridColorOn(paper: string) {
  const channel = (at: number) => parseInt(paper.slice(at, at + 2), 16);
  const light = 0.299 * channel(1) + 0.587 * channel(3) + 0.114 * channel(5);
  return light > 110 ? "#000000" : "#ffffff";
}

/** A plain picture of one colour, as the base64 of a PNG. */
export function paperPng(width: number, height: number, paper: string) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This window cannot draw a blank map.");
  context.fillStyle = paper;
  context.fillRect(0, 0, width, height);
  const url = canvas.toDataURL("image/png");
  return url.slice(url.indexOf(",") + 1);
}
