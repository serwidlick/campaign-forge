import { WorldDatePicker } from "@/features/timeline/WorldDatePicker";
import type { Calendar } from "@/features/timeline/calendar-model";

import type { Clock, EventDraft } from "./clock-model";

export const FIELD =
  "rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500";

/** The filled part of a clock, with the segments a review would add. */
export function ClockSegments({
  clock,
  adding = 0,
}: {
  clock: Pick<Clock, "size" | "value">;
  adding?: number;
}) {
  const { size, value } = clock;
  return (
    <span
      role="img"
      aria-label={
        adding
          ? `${value} of ${size} segments, ${value + adding} if approved`
          : `${value} of ${size} segments`
      }
      className="flex h-2.5 w-full max-w-60 gap-px overflow-hidden rounded-sm"
    >
      {Array.from({ length: size }, (_, i) => (
        <span
          key={i}
          className={`min-w-0 flex-1 ${
            i < value
              ? "bg-ember-500"
              : i < value + adding
                ? "bg-ember-500/40"
                : "bg-ink-700"
          }`}
        />
      ))}
    </span>
  );
}

/** The event a decision writes: its name, date and what happened. */
export function EventDraftFields({
  calendar,
  draft,
  onChange,
}: {
  calendar: Calendar;
  draft: EventDraft;
  onChange: (patch: Partial<EventDraft>) => void;
}) {
  return (
    <div className="space-y-2">
      <label className="block text-[11px] text-ink-400">
        Event name
        <input
          value={draft.name}
          onChange={(e) => onChange({ name: e.target.value })}
          className={`${FIELD} mt-1 block w-full`}
        />
      </label>
      <WorldDatePicker
        label="Date"
        calendar={calendar}
        value={draft.when}
        clearable={!calendar.today}
        onChange={(when) => onChange({ when })}
      />
      <label className="block text-[11px] text-ink-400">
        What happened
        <textarea
          value={draft.text}
          rows={3}
          onChange={(e) => onChange({ text: e.target.value })}
          className={`${FIELD} mt-1 block w-full resize-y`}
        />
      </label>
      <p className="text-[11px] text-ink-500">
        The event is private. If you share it later, players see its name and
        date, so check that the name does not give the clock away.
      </p>
    </div>
  );
}

export function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-xs text-red-300">
      {children}
    </p>
  );
}
