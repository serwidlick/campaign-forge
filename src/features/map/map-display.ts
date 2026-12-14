import styles from "../../../src-tauri/src/table/share/map-style.json";
import type { Point } from "./map-model";

// The host consumes this same palette and stroke specification for PNGs.
// Values are in map CSS pixels. The TV uses two reference pixels per unit.
export const DEFAULT_PIN_COLOR = styles.pin;
// Scene captions use the host's full-HD font metrics, largest first.
export const sceneCaption = styles.caption;
export const ROUTE_COLORS = styles.route.colors;
export const TERRITORY_COLORS = styles.territory.colors;
export type PathKind = "route" | "territory";
export type MapPath = {
  points: Point[];
  color: string;
  // When a public shape crosses the image edge the visible strokes may
  // be disconnected. The fill still uses the complete clipped polygon.
  strokes?: Point[][];
};

export function pathColor(kind: PathKind, index: number) {
  const { colors } = styles[kind];
  return colors[index % colors.length]!;
}

export function mapColor(value: string, fallback: string) {
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  if (/^#[\da-f]{3}$/i.test(value))
    return "#" + [...value.slice(1)].map((c) => c + c).join("");
  return fallback;
}

/** Common drawing instructions for the GM, player and scene canvases. */
export function mapPath(kind: PathKind, path: MapPath, selected = false) {
  const closed = kind === "territory";
  if (path.points.length < (closed ? 3 : 2)) return;
  const style = styles[kind];
  return {
    points: path.points,
    strokes: path.strokes,
    style: {
      color: mapColor(path.color, pathColor(kind, 0)),
      weight: selected ? style.selectedWeight : style.weight,
      opacity: selected ? 1 : style.opacity,
      fill: closed,
      fillOpacity: selected ? style.selectedFillOpacity : style.fillOpacity,
      lineCap: "round",
      lineJoin: "round",
      fillRule: "evenodd",
    } as const,
  };
}
