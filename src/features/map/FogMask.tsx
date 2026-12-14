import { memo } from "react";

// The white part is covered. Keep each reveal separate so overlaps stay
// revealed and even-odd holes remain covered.
export const FogMask = memo(function FogMask({
  id,
  width,
  height,
  paths,
}: {
  id: string;
  width: number;
  height: number;
  paths: string[];
}) {
  return (
    <defs>
      <mask
        id={id}
        maskUnits="userSpaceOnUse"
        x={0}
        y={0}
        width={width}
        height={height}
      >
        <rect width={width} height={height} fill="white" />
        {paths.map((d, i) => (
          <path key={i} d={d} fillRule="evenodd" fill="black" />
        ))}
      </mask>
    </defs>
  );
});
