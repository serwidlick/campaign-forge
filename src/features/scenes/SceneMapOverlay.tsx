import { memo, useMemo, type CSSProperties } from "react";

import {
  mapPath,
  sceneCaption,
  type MapPath,
} from "@/features/map/map-display";
import {
  GLYPH_SIZE,
  GLYPH_STROKE,
  pinIconById,
  pinSize,
} from "@/features/map/pin-icons";
import type { Annotations, Picture, viewport } from "./editor-layers";
import { mapCaptionSizes, unit } from "./layer-type";

interface Props {
  annotations: Annotations;
  navigation?: Picture["navigation"];
  view: ReturnType<typeof viewport>;
  width: number;
  height: number;
  font: string;
  selectedMark?: string;
  interactive?: boolean;
}

// Use two reference pixels per map CSS pixel, matching the full-HD host.
// The scene stays independent of the GM's UI theme.
const ink = "#0e0f13";
const light = "#eceef2";
const captionColor = `rgb(${sceneCaption.color.join(", ")})`;
const clickable = "pointer-events-auto cursor-pointer hover:brightness-125";

function subpath(points: MapPath["points"]) {
  return "M" + points.map(({ x, y }) => x + "," + y).join(" ");
}

// Leave the (potentially thousands of) vertices in source coordinates.
// Pan and zoom only update the parent transform and stroke scale.
const MapPaths = memo(function MapPaths({
  annotations,
  navigation,
  selectedMark,
  interactive,
}: Pick<Props, "annotations" | "navigation" | "selectedMark" | "interactive">) {
  return (
    <>
      {(["territory", "route"] as const).map((kind) => {
        const route = kind === "route";
        const paths = route ? annotations.routes : annotations.territories;
        return paths.map((shape, i) => {
          const key = kind + ":" + i;
          const path = mapPath(kind, shape, selectedMark === key);
          if (!path) return null;
          const { style, strokes, points } = path;
          const ring = style.fill ? subpath(points) + "Z" : undefined;
          const outline = strokes
            ? strokes.map(subpath).join("")
            : (ring ?? subpath(points));
          const tooltip = interactive && route && navigation?.[key]?.label;
          return (
            <g
              key={key}
              data-map-mark={interactive ? key : undefined}
              className={interactive ? clickable : undefined}
            >
              {tooltip && <title>{tooltip}</title>}
              {ring && (
                <path
                  d={ring}
                  fill={style.color}
                  fillRule={style.fillRule}
                  fillOpacity={style.fillOpacity}
                />
              )}
              {outline && (
                <path
                  d={outline}
                  fill="none"
                  stroke={style.color}
                  strokeOpacity={style.opacity}
                  strokeWidth={`calc(var(--map-unit) * ${style.weight})`}
                  strokeLinecap={style.lineCap}
                  strokeLinejoin={style.lineJoin}
                />
              )}
              {interactive && route && (
                <path
                  d={outline}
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
  height,
  x,
  y,
  pinGap,
}: Pick<Props, "font" | "width" | "height"> & {
  label: string;
  x: number;
  y: number;
  pinGap?: number;
}) {
  const territory = pinGap === undefined;
  const sizes = useMemo(
    () => mapCaptionSizes(font, label, territory),
    [font, label, territory],
  );
  const room = territory
    ? 2 * Math.min(y, height - y)
    : Math.max(y, height - y) - pinGap;
  const fit = sizes.find((s) => s.width <= width && s.height <= room);
  if (!fit) return null;
  const { width: size, height: box, fontSize, tracking } = fit;
  const left = Math.min(width - size, Math.max(0, x - size / 2));
  const center = Math.max(14, Math.min(x - left, size - 14));
  const above = !territory && y >= box + pinGap;
  const edge = above ? box : 0;
  const tip = above ? edge + 12 : -12;
  const top = territory ? y - box / 2 : above ? y - pinGap - box : y + pinGap;
  return (
    <g transform={`translate(${left} ${top})`}>
      {!territory && (
        <>
          <rect
            x={1}
            y={1}
            width={size - 2}
            height={box - 2}
            rx={8}
            fill={ink}
            fillOpacity={0.85}
            stroke="#2e333e"
            strokeWidth={2}
          />
          <path
            d={`M${center - 10} ${edge} L${x - left} ${tip} L${center + 10} ${edge}Z`}
            fill="#2e333e"
          />
        </>
      )}
      <text
        x={territory ? 0 : 14}
        y={(box - fontSize) / 2 + fontSize * (932 / 1121)}
        fontSize={fontSize * unit}
        fill={captionColor}
        stroke={territory ? ink : captionColor}
        strokeWidth={territory ? 3 : 0.8}
        fontWeight={territory ? 600 : 400}
        letterSpacing={territory ? tracking : undefined}
        paintOrder="stroke"
        style={{ fontKerning: "none" }}
      >
        {label}
      </text>
    </g>
  );
}

// Translation happens outside this component so panning a busy map doesn't
// rebuild the Lucide paths. Only the host-filtered pin is used for styling.
const Marker = memo(function Marker({
  pin,
  selected,
}: {
  pin: Annotations["pins"][number];
  selected: boolean;
}) {
  const icon = pinIconById(pin.icon ?? "dot");
  const { Icon } = icon;
  const radius = pinSize(icon);
  const ring = selected ? 6 : 4;
  return (
    <>
      <rect
        x={-radius - ring}
        y={-radius - ring}
        width={2 * (radius + ring)}
        height={2 * (radius + ring)}
        rx={pin.linksMap ? 10 + ring : radius + ring}
        fill={selected ? light : pin.color}
        fillOpacity={selected ? 1 : 0.45}
      />
      <rect
        x={2 - radius}
        y={2 - radius}
        width={2 * radius - 4}
        height={2 * radius - 4}
        rx={pin.linksMap ? 8 : radius - 2}
        stroke={ink}
        strokeWidth={4}
        fill={pin.color}
      />
      {Icon && (
        <Icon
          x={-GLYPH_SIZE}
          y={-GLYPH_SIZE}
          size={2 * GLYPH_SIZE}
          color={ink}
          strokeWidth={GLYPH_STROKE}
        />
      )}
    </>
  );
});

export function SceneMapOverlay({
  annotations,
  navigation,
  view,
  width,
  height,
  font,
  selectedMark,
  interactive,
}: Props) {
  const x = (n: number) => view.x + view.scale * n;
  const y = (n: number) => view.y + view.scale * n;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      viewBox={"0 0 " + width + " " + height}
      preserveAspectRatio="none"
      fontFamily={font}
    >
      <g
        transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}
        style={{ "--map-unit": 2 / view.scale + "px" } as CSSProperties}
      >
        <MapPaths
          annotations={annotations}
          navigation={navigation}
          selectedMark={selectedMark}
          interactive={interactive}
        />
      </g>
      {annotations.territories.map((area, i) => {
        if (!area.label || area.x == null || area.y == null) return null;
        const left = x(area.x);
        const top = y(area.y);
        if (left < 0 || left >= width || top < 0 || top >= height) return null;
        return (
          <g
            key={i}
            data-map-mark={interactive ? "territory:" + i : undefined}
            className={interactive ? clickable : undefined}
          >
            <MapCaption
              x={left}
              y={top}
              height={height}
              font={font}
              label={area.caption ?? area.label}
              width={width}
            />
          </g>
        );
      })}
      {annotations.pins.map((pin, i) => {
        const left = x(pin.x),
          top = y(pin.y);
        if (left < 0 || left >= width || top < 0 || top >= height) return null;
        const gap = pinSize(pinIconById(pin.icon ?? "dot")) + 16;
        const key = "pin:" + i;
        return (
          <g
            key={key}
            data-map-mark={interactive ? key : undefined}
            className={interactive ? clickable : undefined}
          >
            <g transform={`translate(${left} ${top})`}>
              {interactive && (
                <path
                  d="M0 0h0.01"
                  fill="none"
                  stroke="transparent"
                  strokeLinecap="round"
                  strokeWidth={20}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              <Marker pin={pin} selected={key === selectedMark} />
            </g>
            {pin.label && (
              <MapCaption
                x={left}
                y={top}
                height={height}
                pinGap={gap}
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
