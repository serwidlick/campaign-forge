import { boardStyle, turnGrid } from "./turn-board";
import type { TurnBoard } from "./editor-layers";
import { unit } from "./layer-type";
import type { SceneItem } from "./model";

const {
  gap,
  gutter,
  inset,
  radius,
  row,
  heading,
  accent,
  surface,
  ink,
  muted,
  paper,
  titleSpace,
} = boardStyle;

export function TurnOrderLayer({
  board,
  width,
  height,
  font,
  appearance,
}: {
  board: TurnBoard;
  width: number;
  height: number;
  font: string;
  appearance?: SceneItem["style"];
}) {
  const { cellWidth: cell } = board;
  const grid = turnGrid(board, width, height);
  const { size, cols } = grid;
  const top =
    appearance?.placement === "top"
      ? gap * size
      : appearance?.placement === "bottom"
        ? height - (grid.height + gap) * size
        : (height - grid.height * size) / 2;
  const left = (width - grid.width * size) / 2;
  const align = appearance?.align;
  const divider = gutter - 0.3;
  const rule = Math.max(0, (grid.width - titleSpace) / 2 - 2 * inset);
  // SVG text uses the baseline. The host positions text by its top edge.
  const baseline = 932 / 1121 - 0.5;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      fontFamily={font}
      style={{
        whiteSpace: "pre",
        fontKerning: "none",
        fontVariantLigatures: "none",
      }}
    >
      <g
        transform={`translate(${left} ${top}) scale(${size})`}
        textAnchor="middle"
        strokeWidth={0.8 / size}
      >
        <rect width={grid.width} height={heading} rx={radius} fill={surface} />
        <text
          x={grid.width / 2}
          y={heading / 2 + 0.7 * baseline}
          fontSize={unit * 0.7}
          fill={accent}
          stroke={accent}
        >
          TURN ORDER
        </text>
        {[inset, grid.width - inset - rule].map((x, i) => (
          <rect
            key={i}
            x={x}
            y={heading / 2}
            width={rule}
            height={0.025}
            fill={accent}
          />
        ))}
        {board.names.map((name, index) => {
          const active = index === board.current;
          const tag = active ? ink : muted;
          const color = active ? ink : paper;
          const x = (index % cols) * (cell + gap);
          const y = heading + gap + Math.floor(index / cols) * (row + gap);
          return (
            <g key={index} transform={`translate(${x} ${y})`}>
              <rect
                width={cell}
                height={row}
                rx={radius}
                fill={active ? accent : surface}
              />
              <text
                x={divider / 2}
                y={row / 2 + 0.6 * baseline}
                fontSize={unit * 0.6}
                fill={tag}
                stroke={tag}
              >
                {active ? "NOW" : String(index + 1).padStart(2, "0")}
              </text>
              <rect
                x={divider}
                y={row / 2 - 0.37}
                width={0.025}
                height={0.74}
                fill={tag}
              />
              <text
                textAnchor={
                  align === "center"
                    ? "middle"
                    : align === "right"
                      ? "end"
                      : "start"
                }
                x={
                  align === "center"
                    ? (gutter + cell - inset) / 2
                    : align === "right"
                      ? cell - inset
                      : gutter
                }
                y={row / 2 + baseline}
                fontSize={unit}
                fill={color}
                stroke={color}
              >
                {name}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
