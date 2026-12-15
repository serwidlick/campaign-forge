import { useState } from "react";
import { field } from "./scene-style";

function validLevel(value: string) {
  const n = Number(value);
  return value !== "" && Number.isInteger(n) && n >= 0 && n <= 100;
}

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
  const balance = percent
    ? (percent < 0 ? "L " : "R ") + Math.abs(percent)
    : "Centre";
  const [entry, setEntry] = useState<string>();
  const bad = entry !== undefined && !validLevel(entry);
  return (
    <div className="flex items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2">
        {!hideLabel && <span className="shrink-0">{label}</span>}
        <input
          type="range"
          aria-label={label}
          aria-valuetext={pan ? balance : percent + "%"}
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
      </label>
      {pan ? (
        <span className="w-10 text-right tabular-nums text-ink-300">
          {balance}
        </span>
      ) : (
        <label
          className={
            "flex h-6 shrink-0 items-center rounded border bg-ink-950 pr-1.5 text-ink-200 " +
            (bad
              ? "border-amber-300"
              : "border-ink-700 hover:border-ink-600 focus-within:border-ember-400")
          }
        >
          <input
            type="number"
            aria-label={label + " percent"}
            aria-invalid={bad}
            title="Enter a level from 0 to 100"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={entry ?? percent}
            className="w-8 appearance-none bg-transparent px-0.5 text-right tabular-nums outline-none [&::-webkit-inner-spin-button]:appearance-none"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const text = e.currentTarget.value;
              setEntry(text);
              if (validLevel(text) && Number(text) !== percent)
                change(Number(text) / 100);
            }}
            onBlur={() => {
              setEntry(undefined);
              finish();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape")
                e.currentTarget.blur();
            }}
          />
          %
        </label>
      )}
    </div>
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
