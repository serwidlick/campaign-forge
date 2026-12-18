import { useEffect, useState, type CSSProperties } from "react";

// Keep a drag local. Sending an ordered command for each pointer event would
// block an emergency control behind the previous round trips.
export function Slider({
  label,
  value,
  max = 100,
  min = 0,
  step = 1,
  unit = "%",
  hideLabel = false,
  look,
  off = false,
  contents = false,
  commit,
}: {
  label: string;
  value: number | number[];
  max?: number;
  min?: number;
  step?: number;
  unit?: string;
  /** Keep the name for assistive technology when the layout already shows it. */
  hideLabel?: boolean;
  /** The thin Now playing track, at the normal or the small size. */
  look?: "mix" | "small";
  /** Greyed out, as for a muted speaker. */
  off?: boolean;
  /** Let a parent grid place the track and the value. */
  contents?: boolean;
  commit: (n: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<number>();
  // The handle stays where it was let go until playback reports a change,
  // so it does not jump back to the old value for the length of a round trip.
  const [sent, setSent] = useState<{
    n: number;
    from: string;
    pending: boolean;
  }>();
  const current = Array.isArray(value) ? value[0]! : value;
  const mixed = Array.isArray(value) && value.some((v) => v !== current);
  const reported = String(value);
  if (sent && !sent.pending && sent.from !== reported) setSent(undefined);
  // A successful command may precede the next status report. A rejection
  // restores the reported value immediately instead.
  useEffect(() => {
    if (!sent || sent.pending) return;
    const timer = setTimeout(() => setSent(undefined), 2000);
    return () => clearTimeout(timer);
  }, [sent]);
  const local = draft ?? sent?.n;
  const shown = local ?? Math.min(max, Math.round(current / step) * step);
  function finish() {
    if (draft != null && (mixed || draft !== (sent?.n ?? current))) {
      const request = { n: draft, from: reported, pending: true };
      setSent(request);
      // An earlier receipt must not move the handle back between key
      // presses while a later value is still waiting to be sent.
      void commit(draft).then((ok) => {
        setSent((latest) =>
          latest !== request
            ? latest
            : ok
              ? { ...request, pending: false }
              : undefined,
        );
      });
    }
    setDraft(undefined);
  }
  const fill = (100 * (shown - min)) / (max - min || 1);
  const format = (n: number) => (step < 1 ? n.toFixed(2) : n) + unit;
  // Size the readout for both ends of the range and “Mixed”, with room
  // for wider glyphs like %. Grid rows already reserve their own column.
  const width =
    Math.max(format(min).length, format(max).length, "Mixed".length) + 1;
  return (
    <label
      className={
        contents
          ? "contents text-xs"
          : "flex min-w-0 flex-1 items-center text-xs " +
            (look ? "gap-2.5" : "gap-2")
      }
    >
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <input
        aria-label={label}
        aria-valuetext={
          mixed && local == null ? "Mixed across screens" : undefined
        }
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        className={
          look
            ? "mix-range min-w-12 flex-1 " +
              (look === "small" ? "mix-range-sm " : "") +
              (off ? "mix-range-off" : "")
            : "min-w-12 flex-1 accent-ember-400"
        }
        style={look && ({ "--fill": fill + "%" } as CSSProperties)}
        onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
        onPointerCancel={() => setDraft(undefined)}
      />
      <output
        style={contents ? undefined : { width: width + "ch" }}
        className={
          "shrink-0 whitespace-nowrap text-right tabular-nums " +
          (look ? (off ? "text-ink-400" : "text-ink-300") : "")
        }
      >
        {mixed && local == null ? "Mixed" : format(shown)}
      </output>
    </label>
  );
}
