import { useState } from "react";

// Keep a drag local. Sending an ordered command for each pointer event would
// block an emergency control behind the previous round trips.
export function Slider({
  label,
  value,
  max = 100,
  min = 0,
  step = 1,
  unit = "%",
  commit,
}: {
  label: string;
  value: number | number[];
  max?: number;
  min?: number;
  step?: number;
  unit?: string;
  commit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const current = Array.isArray(value) ? value[0]! : value;
  const mixed = Array.isArray(value) && value.some((v) => v !== current);
  const shown = draft ?? Math.min(max, Math.round(current / step) * step);
  function finish() {
    if (draft != null && (mixed || draft !== current)) commit(draft);
    setDraft(undefined);
  }
  return (
    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span>{label}</span>
      <input
        aria-label={label}
        aria-valuetext={
          mixed && draft == null ? "Mixed across screens" : undefined
        }
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        className="min-w-12 flex-1 accent-ember-400"
        onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
        onPointerCancel={() => setDraft(undefined)}
      />
      <output className="min-w-12 text-right tabular-nums">
        {mixed && draft == null
          ? "Mixed"
          : (step < 1 ? shown.toFixed(2) : shown) + unit}
      </output>
    </label>
  );
}
