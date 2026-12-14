import clip, { type MultiPolygon, type Polygon } from "polygon-clipping";
import type { Pixel, Region } from "./fog-model";

export type Operation = "reveal" | "cover";
export type Tool = "brush" | "polygon" | "pan";
export interface FogHistory {
  past: Region[][];
  current: Region[];
  future: Region[][];
}
export const historyOf = (current: Region[]): FogHistory => ({
  past: [],
  current,
  future: [],
});
export const complexityLimit = 2048;

export function change(history: FogHistory, next: Region[]): FogHistory {
  if (JSON.stringify(history.current) === JSON.stringify(next)) return history;
  return {
    past: [...history.past.slice(-39), history.current],
    current: next,
    future: [],
  };
}

export function undo(history: FogHistory): FogHistory {
  const current = history.past.at(-1);
  if (!current) return history;
  return {
    current,
    past: history.past.slice(0, -1),
    future: [history.current, ...history.future],
  };
}

export function redo(history: FogHistory): FogHistory {
  const current = history.future[0];
  if (!current) return history;
  return {
    current,
    past: [...history.past, history.current],
    future: history.future.slice(1),
  };
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function bounded([x, y]: Pixel, width: number, height: number): Pixel {
  return [clamp(x, 0, width), clamp(y, 0, height)];
}

const distance = ([x, y]: Pixel, [u, v]: Pixel) => Math.hypot(x - u, y - v);

/** Adjacent dabs are connected even when a pointer skips many pixels. */
function brush(points: Pixel[], radius: number): MultiPolygon {
  const segments: MultiPolygon = [];
  let last: Pixel | undefined;
  for (const p of points) {
    if (
      last &&
      distance(p, last) < Math.max(0.1, radius / 4) &&
      p !== points.at(-1)
    )
      continue;
    const [x, y] = p;
    if (last) {
      const [a, b] = last;
      const length = distance(p, last);
      if (length === 0) continue;
      const dx = (radius * (b - y)) / length,
        dy = (radius * (x - a)) / length;
      segments.push([
        [
          [a + dx, b + dy],
          [x + dx, y + dy],
          [x - dx, y - dy],
          [a - dx, b - dy],
        ],
      ]);
    }
    const circle = Array.from({ length: 20 }, (_, index): Pixel => {
      const angle = (index * Math.PI) / 10;
      return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
    });
    segments.push([circle]);
    last = p;
  }
  return clip.union(segments);
}

function open(points: Pixel[], width: number, height: number) {
  const first = points[0],
    last = points.at(-1);
  const values =
    first && last && distance(first, last) === 0 ? points.slice(0, -1) : points;
  return values.map((p) => bounded(p, width, height));
}

export function editRegions(
  current: Region[],
  points: Pixel[],
  operation: Operation,
  radius: number | null,
  width: number,
  height: number,
): Region[] {
  if (!points.length || (radius === null && points.length < 3)) return current;
  if (points.length > 1024)
    throw new Error("Use a shorter brush stroke or fewer polygon corners.");
  const map: Polygon = [
    [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
  ];
  const drawn = radius === null ? [[points]] : brush(points, radius);
  const boundedShape = clip.intersection(drawn, map);
  const previous = current.map((region) => [region.outer, ...region.holes]);
  const polygons =
    operation === "reveal"
      ? clip.union(previous, boundedShape)
      : clip.difference(previous, boundedShape);
  let count = 0;
  const result = polygons.map(([outer, ...holes]) => {
    if (!outer) throw new Error("Choose another outline.");
    count +=
      outer.length - 1 + holes.reduce((sum, ring) => sum + ring.length - 1, 0);
    return {
      outer: open(outer, width, height),
      holes: holes.map((ring) => open(ring, width, height)),
    };
  });
  if (count > complexityLimit || result.length > 256)
    throw new Error(
      "The fog outline is too detailed. Simplify it or use a larger brush.",
    );
  return result;
}

export function outline({ outer, holes }: Region) {
  return [outer, ...holes]
    .map((ring) => "M" + ring.map(([x, y]) => x + "," + y).join("L") + "Z")
    .join("");
}
