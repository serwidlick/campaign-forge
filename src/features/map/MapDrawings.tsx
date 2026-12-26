import { createElement, memo } from "react";

import { drawingShape, type MapDrawing } from "./drawing-model";
import type { MapData } from "./map-model";

/** What the GM drew on a map and players may see, as SVG shapes in image
 *  pixels. */
export const DrawingShapes = memo(function DrawingShapes({
  drawings,
}: {
  drawings: readonly MapDrawing[];
}) {
  return drawings
    .filter((drawing) => !drawing.hidden)
    .map((drawing, key) => {
      const { tag, attrs } = drawingShape(drawing);
      // React's names for them: strokeWidth, not stroke-width.
      const props = Object.entries(attrs).map(([name, value]) => [
        name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()),
        value,
      ]);
      return createElement(tag, { key, ...Object.fromEntries(props) });
    });
});

/** The drawings over a map's picture that fills its box and is cropped to
 *  fit (`object-cover`). The box has to be positioned. */
export function MapDrawings({ map }: { map: MapData }) {
  const { width, height, drawings } = map;
  if (!width || !height || !drawings.length) return null;
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      <DrawingShapes drawings={drawings} />
    </svg>
  );
}
