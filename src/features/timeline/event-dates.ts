/** What an entry in an event's date fields is allowed to change. */
import {
  compareDates,
  daysInMonth,
  type Calendar,
  type WorldDate,
} from "./calendar-model";

export interface EventDates {
  when?: WorldDate | null;
  until?: WorldDate | null;
}

export type EventDateField = keyof EventDates;

/** `patch` is what to save. With neither key, there is nothing to do. */
export interface EventDateResult {
  patch?: { when?: WorldDate; until?: WorldDate };
  error?: string;
}

/**
 * A whole date picked for one field, or `null` to remove it. `typedYear`
 * says the year was typed, which is taken as written.
 */
export function commitEventDate(
  calendar: Calendar,
  { when, until }: EventDates,
  field: EventDateField,
  next: WorldDate | null,
  typedYear = false,
): EventDateResult {
  if (!next) {
    return {
      // An end date cannot survive without a start date.
      patch:
        field === "when"
          ? { when: undefined, until: undefined }
          : { until: undefined },
    };
  }
  if (field === "until") {
    const end =
      when && !typedYear ? laterEndDate(calendar, when, until, next) : next;
    return when && compareDates(calendar, end, when) < 0
      ? { error: "The end date can't be before the start date." }
      : { patch: { until: end } };
  }
  // A range that is already backwards must stay editable.
  const breaksRange =
    when &&
    until &&
    compareDates(calendar, when, until) <= 0 &&
    compareDates(calendar, next, until) > 0;
  return breaksRange
    ? {
        error:
          "The start date can't be after the end date. Move or remove the end date first.",
      }
    : { patch: { when: next } };
}

/**
 * A day or month picked for the end date that lands before the start. The
 * picker's fields run day, month, year and each pick is saved at once, with
 * the other parts taken from the end date so far, or from the start date.
 * So for an event that starts on 20 November, day 5 and then January would
 * both be refused on the way to 5 January. A pick means the next such date:
 * an earlier day the following month, an earlier month the following year.
 * A date in an earlier year than the start is not moved.
 */
function laterEndDate(
  calendar: Calendar,
  when: WorldDate,
  until: WorldDate | null | undefined,
  next: WorldDate,
): WorldDate {
  // What the picker built on. A date in another year did not come from it.
  const from = until ?? when;
  if (
    next.year !== when.year ||
    next.year !== from.year ||
    compareDates(calendar, next, when) >= 0
  ) {
    return next;
  }
  if (next.month !== from.month) {
    return { ...next, year: next.year + 1 };
  }
  const last = next.month === calendar.months.length;
  const month = last ? 1 : next.month + 1;
  return {
    year: last ? next.year + 1 : next.year,
    month,
    day: Math.min(next.day, daysInMonth(calendar, month)),
  };
}

/**
 * A finished entry in a year field. Call this when the field is left or Enter
 * is pressed, not on each keystroke: "1" on the way to "1492" is not a year
 * anyone meant.
 */
export function commitEventYear(
  calendar: Calendar,
  dates: EventDates,
  field: EventDateField,
  text: string,
  /** The browser could not read the field, and reports it as empty. */
  unreadable = false,
): EventDateResult {
  const year = Number(text);
  if (unreadable || !Number.isInteger(year)) {
    return { error: "Enter the year as a whole number." };
  }
  if (!text.trim()) {
    if (!dates[field]) return {};
    return field === "until"
      ? commitEventDate(calendar, dates, field, null)
      : { error: "Enter a year, or use × to remove the date." };
  }
  const base = dates[field] ??
    dates.when ??
    calendar.today ?? { year: 1, month: 1, day: 1 };
  return commitEventDate(
    calendar,
    dates,
    field,
    {
      ...base,
      year,
      day: Math.min(base.day, daysInMonth(calendar, base.month)),
    },
    true,
  );
}
