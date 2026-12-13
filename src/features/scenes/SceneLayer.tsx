import { memo, useLayoutEffect, useState } from "react";

import {
  type Annotations,
  type createLayerReader,
  type Layer,
  viewport,
} from "./editor-layers";
import type { SceneItem } from "./model";
import { LayerText } from "./LayerText";

interface Frame {
  width: number;
  height: number;
  font: string;
}

type Appearance = Pick<SceneItem, "view" | "fit" | "annotations">;

// Leave the (potentially thousands of) path vertices in source coordinates.
// Pan and zoom change one SVG transform, without rebuilding a points string.
const MapPaths = memo(function MapPaths({
  annotations,
}: {
  annotations: Annotations;
}) {
  return (
    <>
      {[annotations.territories, annotations.routes].map((paths, index) => {
        const Shape = index ? "polyline" : "polygon";
        return paths.map(({ points, color }, i) => (
          <Shape
            key={i}
            points={points.map(({ x, y }) => x + "," + y).join(" ")}
            stroke={color}
            fill={index ? "none" : color}
            fillRule="evenodd"
            fillOpacity={55 / 255}
          />
        ));
      })}
    </>
  );
});

function Overlays({
  annotations,
  view,
  width,
  height,
  font,
}: Frame & {
  annotations: Annotations;
  view: ReturnType<typeof viewport>;
}) {
  const x = (n: number) => view.x + view.scale * n;
  const y = (n: number) => view.y + view.scale * n;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      viewBox={"0 0 " + width + " " + height}
      preserveAspectRatio="none"
    >
      <g
        transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}
        strokeWidth={4 / view.scale}
      >
        <MapPaths annotations={annotations} />
      </g>
      {annotations.pins.map((pin, i) => {
        const left = x(pin.x),
          top = y(pin.y);
        if (left < 0 || left >= width || top < 0 || top >= height) return null;
        return (
          <g key={i}>
            <circle
              cx={left}
              cy={top}
              r={9}
              fill={pin.color}
              stroke="#000"
              strokeWidth={2.5}
            />
            {pin.label && top + 45 <= height && (
              <text
                x={left}
                y={top + 37}
                textAnchor="middle"
                fontFamily={font}
                fontSize={21.4}
                fill="#f9f9f9"
                stroke="#101218"
                strokeWidth={5}
                paintOrder="stroke"
              >
                {pin.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function PictureLayer({
  picture,
  item,
  ...frame
}: Frame & {
  picture: Extract<Layer, { src: string }>;
  item: Appearance;
}) {
  const { width, height } = frame;
  const view = viewport(item, width, height, picture);
  const [failed, setFailed] = useState(false);
  if (failed)
    return <span className="text-amber-200">Picture unavailable</span>;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden bg-[#101218]"
    >
      <img
        alt=""
        draggable={false}
        className="absolute left-0 top-0 max-w-none"
        src={picture.src}
        onError={() => setFailed(true)}
        style={{
          transform: `translate(${(100 * view.x) / view.width}%, ${(100 * view.y) / view.height}%)`,
          width: (view.width / width) * 100 + "%",
          height: (view.height / height) * 100 + "%",
        }}
      />
      {item.annotations && picture.annotations && (
        <Overlays {...frame} annotations={picture.annotations} view={view} />
      )}
      {item.annotations && picture.annotationError && (
        <span className="absolute inset-x-0 bottom-0 bg-ink-950/90 p-1 text-amber-200">
          {picture.annotationError}
        </span>
      )}
    </span>
  );
}

// Remount by source key, never by geometry. The image node and browser
// decode survive all local pan, fit, zoom and resize operations.
export const SceneLayer = memo(function SceneLayer({
  reader,
  sourceKey,
  fit,
  view,
  annotations,
  ...frame
}: Frame &
  Appearance & {
    reader: ReturnType<typeof createLayerReader>;
    sourceKey: string;
  }) {
  const [layer, setLayer] = useState<Layer>();
  useLayoutEffect(
    () => reader.subscribe(sourceKey, setLayer),
    [reader, sourceKey],
  );
  if (!layer)
    return (
      <span role="status" className="text-ink-300">
        Loading…
      </span>
    );
  if ("error" in layer)
    return (
      <span className="line-clamp-3 text-amber-200" title={layer.error}>
        {layer.error}
      </span>
    );
  if ("text" in layer) return <LayerText text={layer.text} {...frame} />;
  return (
    <PictureLayer
      item={{ fit, view, annotations }}
      picture={layer}
      {...frame}
    />
  );
});
