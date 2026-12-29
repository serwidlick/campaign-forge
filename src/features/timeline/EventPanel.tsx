import { useMemo, useState } from "react";

import type { Element } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { WorldDatePicker } from "./WorldDatePicker";
import {
  calendarOf,
  compareDates,
  formatWorldDate,
  readWorldDate,
  relativeToToday,
} from "./calendar-model";
import {
  commitEventDate,
  commitEventYear,
  type EventDateField,
  type EventDateResult,
} from "./event-dates";

/**
 * Structured part of an event: when it happens in the campaign's calendar,
 * and optionally when it ends. Everything else is the Markdown body.
 */
export function EventPanel({ element }: { element: Element }) {
  const campaign = useCampaignStore((s) => s.campaign);
  const saveElement = useCampaignStore((s) => s.saveElement);
  const calendar = useMemo(() => calendarOf(campaign), [campaign]);

  const when = readWorldDate(element.when);
  const until = readWorldDate(element.until);
  const relative = when ? relativeToToday(calendar, when) : null;
  const spanDays =
    when && until ? compareDates(calendar, until, when) + 1 : null;
  const [refused, setRefused] = useState<{ id: string; error: string }>();
  const error = refused?.id === element.id ? refused.error : null;

  function apply({ patch, error }: EventDateResult) {
    setRefused(error ? { id: element.id, error } : undefined);
    if (patch) void saveElement(element.id, patch);
  }

  const fieldProps = (field: EventDateField) => ({
    calendar,
    onChange: (next: typeof when) =>
      apply(commitEventDate(calendar, { when, until }, field, next)),
    onYearCommit: (text: string, unreadable: boolean) =>
      apply(
        commitEventYear(calendar, { when, until }, field, text, unreadable),
      ),
  });

  return (
    <section className="rounded-lg border border-ink-800 bg-ink-900/60 p-4">
      <div className="flex flex-wrap items-end gap-6">
        {/* The keys: a half-typed year belongs to one page only. */}
        <WorldDatePicker
          key={`${element.id}:when`}
          {...fieldProps("when")}
          label="When"
          value={when}
        />
        {when && (
          <WorldDatePicker
            key={`${element.id}:until`}
            {...fieldProps("until")}
            label="Until (optional)"
            value={until}
            blankBase={when}
          />
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {error}
        </p>
      )}
      {when && (
        <p className="mt-3 text-xs text-ink-400">
          {formatWorldDate(calendar, when, { weekday: true })}
          {until && ` → ${formatWorldDate(calendar, until, { weekday: true })}`}
          {spanDays !== null && spanDays > 1 && (
            <span className="text-ink-500"> · {spanDays} days</span>
          )}
          {relative && <span className="text-ink-500"> · {relative}</span>}
        </p>
      )}
      {!when && (
        <p className="mt-2 text-xs text-ink-600">
          Give this event a date and it appears on the timeline.
        </p>
      )}
    </section>
  );
}
