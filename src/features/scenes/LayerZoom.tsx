export function LayerZoom({
  zoom,
  change,
  endBurst,
}: {
  zoom: number;
  change: (zoom: number) => void;
  endBurst?: () => void;
}) {
  const label = zoom.toFixed(1) + "×";
  return (
    <label className="flex items-center gap-2">
      Zoom
      <input
        type="range"
        aria-valuetext={label}
        min={1}
        max={8}
        step={0.1}
        className="min-w-0 flex-1 accent-ember-400"
        value={zoom}
        onBlur={endBurst}
        onPointerUp={endBurst}
        onPointerCancel={endBurst}
        onChange={(event) => change(event.currentTarget.valueAsNumber)}
      />
      <span className="tabular-nums" aria-hidden>
        {label}
      </span>
    </label>
  );
}
