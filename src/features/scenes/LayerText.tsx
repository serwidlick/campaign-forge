import { memo, useMemo } from "react";
import { unit, wrapLayerText } from "./layer-type";

export const LayerText = memo(function LayerText({
  text,
  width,
  height,
  font,
}: {
  text: string;
  width: number;
  height: number;
  font: string;
}) {
  const fit = useMemo(
    () => wrapLayerText(text, width, height, font),
    [text, width, height, font],
  );
  if (!fit)
    return (
      <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#101218] p-2">
        <span className="line-clamp-3 whitespace-pre-wrap break-words">
          {text}
        </span>
        <span className="text-amber-200">
          Enlarge the frame to fit the text
        </span>
      </span>
    );
  const { lines, size } = fit;
  const center = lines.length <= 3;
  const first =
    (height - 1.2 * size * lines.length) / 2 + size * (0.1 + 932 / 1121);
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full bg-[#101218]"
      viewBox={"0 0 " + width + " " + height}
      preserveAspectRatio="none"
    >
      <text
        fill="#f9f9f9"
        fontFamily={font}
        fontSize={size * unit}
        style={{
          whiteSpace: "pre",
          fontKerning: "none",
          fontVariantLigatures: "none",
        }}
        textAnchor={center ? "middle" : "start"}
      >
        {lines.map((line, i) => (
          <tspan key={i} x={center ? width / 2 : 18} y={first + i * size * 1.2}>
            {line}
          </tspan>
        ))}
      </text>
    </svg>
  );
});
