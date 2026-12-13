import { memo, useMemo, useState } from "react";

import {
  type Annotations,
  type createLayerReader,
  type KindWithSource,
  type Layer,
  useLayer,
  viewport,
} from "./editor-layers";
import type { SceneItem, Source } from "./model";
import { LayerText } from "./LayerText";
import { mapCaptionWidth, unit } from "./layer-type";

interface Frame {
  width: number;
  height: number;
  font: string;
  selectedMark?: string;
  interactive?: boolean;
}

type Appearance = Pick<SceneItem, "view" | "fit" | "annotations">;

// Leave the (potentially thousands of) path vertices in source coordinates.
// Pan and zoom change one SVG transform, without rebuilding a points string.
const MapPaths = memo(function MapPaths({
  annotations,
  selectedMark,
  interactive,
}: {
  annotations: Annotations;
  selectedMark?: string;
  interactive?: boolean;
}) {
  return (
    <>
      {[annotations.territories, annotations.routes].map((paths, index) => {
        const Shape = index ? "polyline" : "polygon";
        return paths.map(({ points, color }, i) => {
          const key = (index ? "route:" : "territory:") + i;
          const vertices = points.map(({ x, y }) => x + "," + y).join(" ");
          return (
            <g
              key={key}
              data-map-mark={interactive ? key : undefined}
              className={
                interactive
                  ? "pointer-events-auto cursor-pointer hover:brightness-125"
                  : undefined
              }
            >
              <Shape
                points={vertices}
                stroke={selectedMark === key ? "#fff" : color}
                fill={index ? "none" : color}
                fillRule="evenodd"
                fillOpacity={selectedMark === key ? 0.4 : 55 / 255}
              />
              {interactive && index === 1 && (
                <polyline
                  points={vertices}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={10}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        });
      })}
    </>
  );
});

function MapCaption({
  label,
  font,
  width,
  x,
  top,
}: Pick<Frame, "font" | "width"> & {
  label: string;
  x: number;
  top: number;
}) {
  const size = useMemo(() => mapCaptionWidth(font, label), [font, label]);
  if (size > width) return null;
  const left = Math.min(width - size, Math.max(0, x - size / 2));
  return (
    <g transform={`translate(${left} ${top})`}>
      <rect width={size} height={32} fill="#101218" fillOpacity={224 / 255} />
      <text x={7} y={24} fill="#f9f9f9" style={{ fontKerning: "none" }}>
        {label}
      </text>
    </g>
  );
}

function Overlays({
  annotations,
  view,
  width,
  height,
  font,
  selectedMark,
  interactive,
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
      fontFamily={font}
      fontSize={24 * unit}
    >
      <g
        transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}
        strokeWidth={4 / view.scale}
      >
        <MapPaths
          annotations={annotations}
          selectedMark={selectedMark}
          interactive={interactive}
        />
      </g>
      {annotations.territories.map((area, i) => {
        if (!area.label || area.x == null || area.y == null) return null;
        const left = x(area.x);
        const top = y(area.y);
        if (left < 0 || left >= width || top < 16 || top + 16 > height)
          return null;
        return (
          <g
            key={i}
            data-map-mark={interactive ? "territory:" + i : undefined}
            className={
              interactive ? "pointer-events-auto cursor-pointer" : undefined
            }
          >
            <MapCaption
              x={left}
              top={top - 16}
              font={font}
              label={area.label}
              width={width}
            />
          </g>
        );
      })}
      {annotations.pins.map((pin, i) => {
        const left = x(pin.x),
          top = y(pin.y);
        if (left < 0 || left >= width || top < 0 || top >= height) return null;
        return (
          <g
            key={i}
            data-map-mark={interactive ? "pin:" + i : undefined}
            className={
              interactive
                ? "pointer-events-auto cursor-pointer hover:brightness-125"
                : undefined
            }
          >
            {interactive && (
              <path
                d={`M${left} ${top}h0.01`}
                fill="none"
                stroke="transparent"
                strokeLinecap="round"
                strokeWidth={20}
                vectorEffect="non-scaling-stroke"
              />
            )}
            <circle
              cx={left}
              cy={top}
              r={9}
              fill={pin.color}
              stroke={selectedMark === "pin:" + i ? "#fff" : "#000"}
              strokeWidth={2.5}
            />
            {pin.label && top + 45 <= height && (
              <MapCaption
                x={left}
                top={top + 13}
                font={font}
                label={pin.label}
                width={width}
              />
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
      className="pointer-events-none absolute inset-0 overflow-hidden"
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
  campaignId,
  kind,
  source,
  fit,
  view,
  annotations,
  ...frame
}: Frame &
  Appearance & {
    reader: ReturnType<typeof createLayerReader>;
    campaignId: string;
    kind: KindWithSource;
    source: Source;
  }) {
  const { key, layer } = useLayer(reader, campaignId, kind, source);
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
      key={key}
      item={{ fit, view, annotations }}
      picture={layer}
      {...frame}
    />
  );
});
