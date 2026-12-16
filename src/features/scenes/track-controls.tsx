import { useState } from "react";
import { field } from "./scene-style";

function validLevel(value: string) {
  const n = Number(value);
  return value !== "" && Number.isInteger(n) && n >= 0 && n <= 100;
}

// A typed level for one slider. A wrong entry is flagged and never applied.
export function LevelPercent({
  label,
  value,
  change,
  finish,
}: {
  label: string;
  value: number;
  change: (level: number) => void;
  finish: () => void;
}) {
  const percent = Math.round(value * 100);
  const [entry, setEntry] = useState<string>();
  const bad = entry !== undefined && !validLevel(entry);
  return (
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
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
      %
    </label>
  );
}

// A compact range has no typed level beside it. It shows the value while the
// thumb is held or focused, so a row of them stays one line high.
export function MixerRange({
  label,
  value,
  change,
  finish,
  pan = false,
  hideLabel = false,
  compact = false,
}: {
  label: string;
  value: number;
  change: (level: number) => void;
  finish: () => void;
  pan?: boolean;
  hideLabel?: boolean;
  compact?: boolean;
}) {
  const percent = Math.round(value * 100);
  const balance = percent
    ? (percent < 0 ? "L " : "R ") + Math.abs(percent)
    : "Centre";
  return (
    <div className="flex items-center gap-2">
      <label className="relative flex min-w-0 flex-1 items-center gap-2">
        {!hideLabel && <span className="shrink-0">{label}</span>}
        <input
          type="range"
          aria-label={label}
          aria-valuetext={pan ? balance : percent + "%"}
          title={compact ? percent + "%" : undefined}
          className="peer min-w-0 flex-1 accent-ember-400"
          min={pan ? -100 : 0}
          max={100}
          step={1}
          value={percent}
          onChange={(e) => change(e.currentTarget.valueAsNumber / 100)}
          onBlur={finish}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
        {compact && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-5 right-0 z-10 hidden rounded bg-ink-700 px-1.5 py-0.5 text-[11px] tabular-nums text-ink-100 peer-focus-visible:block peer-active:block"
          >
            {percent}%
          </span>
        )}
      </label>
      {pan ? (
        <span className="w-10 text-right tabular-nums text-ink-300">
          {balance}
        </span>
      ) : (
        !compact && (
          <LevelPercent
            label={label}
            value={value}
            change={change}
            finish={finish}
          />
        )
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
  inline = false,
}: {
  label: string;
  ms: number;
  min?: number;
  max?: number;
  change: (ms: number) => void;
  finish: () => void;
  inline?: boolean;
}) {
  const [editing, setEditing] = useState<string>();
  const value = editing ?? String(ms / 1000);
  const bad =
    value === "" || Number(value) * 1000 < min || Number(value) * 1000 > max;
  return (
    <label
      className={
        inline
          ? "flex shrink-0 items-center gap-2 text-ink-300"
          : "block space-y-0.5 text-ink-300"
      }
    >
      <span className={inline ? "w-16" : "block truncate"}>
        {bad ? (
          <span role="alert" className="text-amber-300" title={label}>
            {min / 1000}–{max / 1000} s
          </span>
        ) : inline ? (
          label
        ) : (
          label + " (s)"
        )}
      </span>
      <input
        type="number"
        aria-label={label + " in seconds"}
        aria-invalid={bad}
        step={0.001}
        min={min / 1000}
        max={max / 1000}
        title={inline ? label + " in seconds" : undefined}
        className={
          field +
          " h-7 py-1! aria-invalid:border-amber-300" +
          (inline ? " w-16!" : "")
        }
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
      {inline && <span aria-hidden="true">s</span>}
    </label>
  );
}
