import { useState } from "react";
import { field } from "./scene-style";

export function MixerRange({
  label,
  value,
  change,
  finish,
  pan = false,
  hideLabel = false,
}: {
  label: string;
  value: number;
  change: (level: number) => void;
  finish: () => void;
  pan?: boolean;
  hideLabel?: boolean;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className="flex items-center gap-2">
      {!hideLabel && <span className="shrink-0">{label}</span>}
      <input
        type="range"
        aria-label={label}
        className="min-w-0 flex-1 accent-ember-400"
        min={pan ? -100 : 0}
        max={100}
        step={1}
        value={percent}
        onChange={(e) => change(e.currentTarget.valueAsNumber / 100)}
        onBlur={finish}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
      <span className="w-10 text-right tabular-nums text-ink-300">
        {pan
          ? percent
            ? (percent < 0 ? "L " : "R ") + Math.abs(percent)
            : "Centre"
          : percent + "%"}
      </span>
    </label>
  );
}

// Retain a partial decimal while typing. On blur, invalid values revert to
// the last valid draft value. A blank control never commits a new zero.
export function Seconds({
  label,
  ms,
  min = 0,
  max = 60_000,
  change,
  finish,
}: {
  label: string;
  ms: number;
  min?: number;
  max?: number;
  change: (ms: number) => void;
  finish: () => void;
}) {
  const [editing, setEditing] = useState<string>();
  const value = editing ?? String(ms / 1000);
  const bad =
    value === "" || Number(value) * 1000 < min || Number(value) * 1000 > max;
  return (
    <label className="block space-y-0.5 text-ink-300">
      <span>{label} (s)</span>
      <input
        type="number"
        aria-label={label + " in seconds"}
        aria-invalid={bad}
        step={0.001}
        min={min / 1000}
        max={max / 1000}
        className={field + " h-7 py-1! aria-invalid:border-amber-300"}
        value={value}
        onBlur={() => {
          setEditing(undefined);
          finish();
        }}
        onChange={(e) => {
          setEditing(e.currentTarget.value);
          const number = Math.round(e.currentTarget.valueAsNumber * 1000);
          if (number >= min && number <= max && number !== ms) change(number);
        }}
      />
      {bad && (
        <span className="block text-amber-300">
          Use {min / 1000}–{max / 1000}.
        </span>
      )}
    </label>
  );
}
