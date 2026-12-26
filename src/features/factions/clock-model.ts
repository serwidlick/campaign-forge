/**
 * Clocks and the world review, worked out from `campaign.json`.
 *
 * `clocks` is a list of segmented clocks, each owned by a page through
 * `owner: { type, id }`. This version only offers them on factions, and
 * keeps any other owner as it is. `worldReview` holds how far events have
 * been reviewed. What is due is never saved: it is the difference between
 * those dates and today, so an interrupted review resumes by itself.
 */
import {
  DEFAULT_CALENDAR,
  addDays,
  clampDate,
  compareDates,
  dayIndex,
  readCalendar,
  readWorldDate,
  type Calendar,
  type WorldDate,
} from "@/features/timeline/calendar-model";
import { PLAYERS_HEADING } from "@/features/player/player-model";
import { elementHref, type ElementSummary } from "@/lib/types";

export const CLOCK_SIZES = [4, 6, 8, 12];
export const MAX_SEGMENTS = 99;
export const MAX_INTERVAL = 100_000;
/** The only kind of page this version offers clocks on. */
export const CLOCK_OWNER = "faction";

const MAX_YEAR = 1_000_000_000;

type Raw = Record<string, unknown>;

export interface Clock {
  id: string;
  owner: { type: string; id: string };
  name: string;
  size: number;
  value: number;
  /** Days between proposed segments; null for a clock ticked by hand. */
  every: number | null;
  /** The date the interval has been counted through. */
  through: WorldDate | null;
  outcome: string;
  /** When it filled, if it has and the campaign had a date. */
  completed: WorldDate | null;
  /** The event that recorded it filling. */
  event: string | null;
  /** The entry as stored, for the check that nobody changed it meanwhile. */
  raw: Raw;
}

export function asObject(v: unknown): Raw | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null;
}

/** Equal as JSON, whatever order the keys came back in. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  const x = asObject(a);
  const y = asObject(b);
  if (!x || !y) return (a ?? null) === (b ?? null);
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].every((k) => sameJson(x[k], y[k]));
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function count(v: unknown, min: number, max: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
    ? v
    : null;
}

/** A whole date near enough to count days exactly. */
function readDate(v: unknown): WorldDate | null {
  const date = readWorldDate(v);
  return date && Math.abs(date.year) <= MAX_YEAR ? date : null;
}

const missing = (v: unknown) => v === undefined || v === null;

function readClock(v: unknown): Clock | null {
  const raw = asObject(v);
  const owner = asObject(raw?.owner);
  if (!raw || !owner) return null;
  const id = text(raw.id);
  const name = text(raw.name);
  const type = text(owner.type);
  const page = text(owner.id);
  const size = count(raw.size, 1, MAX_SEGMENTS);
  const value = size === null ? null : count(raw.value, 0, size);
  const every = count(raw.every, 1, MAX_INTERVAL);
  const through = readDate(raw.through);
  if (!id || !name || !type || !page || size === null || value === null)
    return null;
  if (every === null && !missing(raw.every)) return null;
  if (through === null && !missing(raw.through)) return null;
  return {
    id,
    owner: { type, id: page },
    name,
    size,
    value,
    every,
    through,
    outcome: typeof raw.outcome === "string" ? raw.outcome : "",
    completed: readDate(raw.completed),
    event: text(raw.event),
    raw,
  };
}

export interface ClockList {
  clocks: Clock[];
  /** Entries that could not be read. They stay in the file. */
  unreadable: number;
  /** Clocks on kinds of page this version has no clocks for. */
  foreign: number;
}

export function readClocks(raw: unknown): ClockList {
  if (missing(raw)) return { clocks: [], unreadable: 0, foreign: 0 };
  if (!Array.isArray(raw)) return { clocks: [], unreadable: 1, foreign: 0 };
  const read = raw.map(readClock);
  // Which of two entries with one id a decision is about cannot be told.
  const uses = new Map<unknown, number>();
  for (const entry of raw) {
    const id = asObject(entry)?.id;
    uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const good = read.filter((c): c is Clock => !!c && uses.get(c.id) === 1);
  const clocks = good.filter((c) => c.owner.type === CLOCK_OWNER);
  return {
    clocks,
    unreadable: raw.length - good.length,
    foreign: good.length - clocks.length,
  };
}

// ---- Edits to the stored list -------------------------------------------------
// Each one starts from the stored value and leaves every other entry, and
// every key it does not know, as it is.

const CHANGED =
  "This clock was changed somewhere else. Check it and try again.";

function entries(raw: unknown): unknown[] {
  if (missing(raw)) return [];
  if (!Array.isArray(raw))
    throw new Error(
      "The clocks in campaign.json cannot be read. Repair them there first.",
    );
  return raw;
}

export function withNewClock(raw: unknown, clock: Raw): unknown[] {
  return [...entries(raw), clock];
}

/** Replaces the clock the GM was looking at, or removes it with null. */
export function withClock(
  raw: unknown,
  seen: Clock,
  change: (stored: Raw) => Raw | null,
): unknown[] {
  const list = entries(raw);
  const at = list.findIndex((entry) => asObject(entry)?.id === seen.id);
  if (at < 0 || !sameJson(list[at], seen.raw)) throw new Error(CHANGED);
  const next = change({ ...(list[at] as Raw) });
  return list.flatMap((entry, i) => {
    if (i !== at) return [entry];
    return next ? [next] : [];
  });
}

/** The value corrected by hand. A full clock carries the date it filled. */
export function withValue(
  stored: Raw,
  value: number,
  today: WorldDate | null,
): Raw {
  const next: Raw = { ...stored, value };
  if (value !== stored.size) {
    delete next.completed;
    delete next.event;
  } else if (today) next.completed = today;
  return next;
}

/** Empty again, counting from today. Events it left behind stay. */
export function withReset(stored: Raw, today: WorldDate | null): Raw {
  const next = withValue(stored, 0, today);
  if (!missing(next.every) && today) next.through = today;
  return next;
}

export interface ClockFields {
  name: string;
  size: number;
  every: number | null;
  outcome: string;
}

export function fieldsOf(clock: Clock): ClockFields {
  const { size, every } = clock;
  return {
    name: clock.name.trim(),
    size,
    every,
    outcome: clock.outcome.trim(),
  };
}

/**
 * What a form saves when the clock changed while it was open: what the GM
 * changed in it, and the rest as it is now. `clash` says what somebody else
 * set to something different, or null.
 */
export function mergeFields(
  opened: ClockFields,
  typed: ClockFields,
  now: ClockFields,
): { fields: ClockFields; clash: string | null } {
  const kept = <K extends keyof ClockFields>(key: K) =>
    typed[key] === opened[key] ? now[key] : typed[key];
  const said: Record<keyof ClockFields, string> = {
    name: `the name “${now.name}”`,
    size: `${now.size} segments`,
    every: now.every === null ? "no interval" : `${now.every} days a segment`,
    outcome: now.outcome ? `the outcome “${now.outcome}”` : "no outcome",
  };
  const fields = {
    name: kept("name"),
    size: kept("size"),
    every: kept("every"),
    outcome: kept("outcome"),
  };
  const both = (Object.keys(said) as (keyof ClockFields)[]).filter(
    (key) => now[key] !== opened[key] && now[key] !== fields[key],
  );
  return {
    fields,
    clash: both.length ? both.map((key) => said[key]).join(", ") : null,
  };
}

export function withFields(
  stored: Raw,
  fields: ClockFields,
  today: WorldDate | null,
): Raw {
  const next: Raw = { ...stored, name: fields.name, size: fields.size };
  if (fields.outcome) next.outcome = fields.outcome;
  else delete next.outcome;
  if (fields.every === null) {
    delete next.every;
    delete next.through;
  } else {
    // A new interval counts from today; a changed one keeps its place.
    if ((missing(stored.every) || missing(stored.through)) && today)
      next.through = today;
    next.every = fields.every;
  }
  // A new size can fill the clock, or make room in a full one.
  const value = stored.value as number;
  return value === fields.size && stored.size === fields.size
    ? next
    : withValue(next, Math.min(value, fields.size), today);
}

export function clockProblem(
  fields: ClockFields,
  value: number,
  today: WorldDate | null,
): string | null {
  if (!fields.name.trim()) return "Give the clock a name.";
  if (count(fields.size, 1, MAX_SEGMENTS) === null)
    return `Choose from 1 to ${MAX_SEGMENTS} segments.`;
  if (fields.size < value)
    return `${value} segments are already filled. Remove some first.`;
  if (fields.every !== null) {
    if (count(fields.every, 1, MAX_INTERVAL) === null)
      return "The interval must be a whole number of days, 1 or more.";
    if (!today) return "Set the campaign date first to use an interval.";
  }
  return null;
}

// ---- What is due --------------------------------------------------------------

export interface ClockDue {
  /** Whole intervals that have passed since the counted date. */
  passed: number;
  /** Segments proposed: those, up to what the clock has left. */
  segments: number;
  /** The counted date once decided. Days left over carry on. */
  through: WorldDate;
  /** The date segment 1, 2, 3… of the proposal fell on. */
  dateOf: (segment: number) => WorldDate;
}

/** The counted date, inside the calendar even if its months were shortened. */
export function countedThrough(cal: Calendar, clock: Clock): WorldDate | null {
  return clock.through && clampDate(cal, clock.through);
}

export function todayOf(cal: Calendar): WorldDate | null {
  return cal.today && clampDate(cal, cal.today);
}

export function clockDue(cal: Calendar, clock: Clock): ClockDue | null {
  const today = todayOf(cal);
  const from = countedThrough(cal, clock);
  const { every } = clock;
  if (!today || !from || every === null || clock.value >= clock.size)
    return null;
  const passed = Math.floor(compareDates(cal, today, from) / every);
  if (passed < 1) return null;
  return {
    passed,
    segments: Math.min(passed, clock.size - clock.value),
    through: addDays(cal, from, passed * every),
    dateOf: (segment) => addDays(cal, from, segment * every),
  };
}

export type OwnerState = "live" | "waiting" | "missing";

/** A deleted page, or one that became another kind, keeps its clocks waiting. */
export function ownerState(
  clock: Clock,
  elements: ElementSummary[],
  trash: ElementSummary[],
): OwnerState {
  const page = elements.find((e) => e.id === clock.owner.id);
  if (page) return page.type === clock.owner.type ? "live" : "waiting";
  return trash.some((e) => e.id === clock.owner.id) ? "waiting" : "missing";
}

// ---- The review ---------------------------------------------------------------

export interface PendingEvent {
  event: string;
  name: string;
}

export interface WorldReviewState {
  /** The setting is there but is not an object; nothing may overwrite it. */
  damaged: boolean;
  through: WorldDate | null;
  /** Events already dealt with; `when` only if that holds for one date. */
  seen: { event: string; when: WorldDate | null }[];
  /** An approved event whose page is not written yet. */
  recording: PendingEvent | null;
  /** Something waits there but cannot be read. */
  recordingDamaged: boolean;
}

export function readReview(raw: unknown): WorldReviewState {
  const review = asObject(raw);
  const seen = Array.isArray(review?.seen) ? review.seen : [];
  const waiting = asObject(review?.recording);
  const event = text(waiting?.event);
  const name = text(waiting?.name);
  return {
    damaged: !review && !missing(raw),
    through: readDate(review?.through),
    seen: seen.flatMap((v) => {
      const entry = asObject(v);
      const id = text(entry?.event);
      return id ? [{ event: id, when: readDate(entry?.when) }] : [];
    }),
    recording: event && name ? { event, name } : null,
    recordingDamaged: !missing(review?.recording) && !(event && name),
  };
}

export interface EventDue {
  event: ElementSummary;
  when: WorldDate;
}

/** Events that began after the last review, up to and including today. An
 *  event without a whole date has no place in the calendar and never is. */
export function dueEvents(
  cal: Calendar,
  review: Pick<WorldReviewState, "through" | "seen">,
  elements: ElementSummary[],
): EventDue[] {
  const today = todayOf(cal);
  if (!today || !review.through) return [];
  const from = dayIndex(cal, clampDate(cal, review.through));
  const to = dayIndex(cal, today);
  const seen = new Map(review.seen.map((s) => [s.event, s.when]));
  return elements.flatMap((event) => {
    const when = event.type === "event" ? readDate(event.when) : null;
    if (!when) return [];
    const day = dayIndex(cal, clampDate(cal, when));
    if (day <= from || day > to) return [];
    if (seen.has(event.id)) {
      // Kept as it was. On another date it is news again.
      const kept = seen.get(event.id);
      if (!kept || sameJson(kept, when)) return [];
    }
    return [{ event, when }];
  });
}

export type ReviewRow =
  | { kind: "clock"; key: string; date: WorldDate; clock: Clock; due: ClockDue }
  | ({ kind: "event"; key: string; date: WorldDate } & EventDue);

export interface WorldReviewReport {
  rows: ReviewRow[];
  /** Clocks without an interval that still have room. */
  byHand: Clock[];
  /** Clocks whose page is gone for good. */
  missing: Clock[];
  /** Clocks whose page is deleted for now or has another kind. */
  waiting: number;
  unreadable: number;
  foreign: number;
  review: WorldReviewState;
}

export function reviewWorld(
  campaign: Raw,
  elements: ElementSummary[],
  trash: ElementSummary[],
): WorldReviewReport {
  const cal = readCalendar(campaign);
  const { clocks, unreadable, foreign } = readClocks(campaign.clocks);
  const review = readReview(campaign.worldReview);
  const state = new Map(
    clocks.map((c) => [c.id, ownerState(c, elements, trash)]),
  );
  const live = clocks.filter((c) => state.get(c.id) === "live");
  const rows: ReviewRow[] = [
    ...live.flatMap((clock) => {
      const due = clockDue(cal, clock);
      return due
        ? [
            {
              kind: "clock" as const,
              key: clock.id,
              date: due.dateOf(due.segments),
              clock,
              due,
            },
          ]
        : [];
    }),
    ...dueEvents(cal, review, elements).map((due) => ({
      kind: "event" as const,
      key: due.event.id,
      date: clampDate(cal, due.when),
      ...due,
    })),
  ];
  const nameOf = (row: ReviewRow) =>
    row.kind === "clock" ? row.clock.name : row.event.name;
  rows.sort(
    (a, b) =>
      compareDates(cal, a.date, b.date) || nameOf(a).localeCompare(nameOf(b)),
  );
  return {
    rows,
    byHand: live.filter((c) => c.every === null && c.value < c.size),
    missing: clocks.filter((c) => state.get(c.id) === "missing"),
    waiting: clocks.filter((c) => state.get(c.id) === "waiting").length,
    unreadable,
    foreign,
    review,
  };
}

/** Everything a GM still has to decide or finish. */
export function pendingCount(report: WorldReviewReport): number {
  const { recording, recordingDamaged } = report.review;
  return report.rows.length + (recording || recordingDamaged ? 1 : 0);
}

/**
 * Once no event is due, the review has reached today and `seen` can go.
 * Going back never moves it back. What was kept after that date stays kept.
 */
export function settleReview(
  raw: Raw,
  cal: Calendar,
  elements: ElementSummary[],
): Raw {
  const review = readReview(raw);
  const today = todayOf(cal);
  if (!today || !review.through || dueEvents(cal, review, elements).length)
    return raw;
  const from = clampDate(cal, review.through);
  const through = compareDates(cal, today, from) > 0 ? today : from;
  const after = (date: WorldDate) =>
    compareDates(cal, clampDate(cal, date), through) > 0;
  const next: Raw = { ...raw, through };
  if (Array.isArray(raw.seen)) {
    const seen = raw.seen.filter((v) => {
      const entry = asObject(v);
      const id = text(entry?.event);
      if (!id) return true; // Not ours to judge.
      const when =
        readDate(entry?.when) ??
        readDate(elements.find((e) => e.id === id)?.when);
      return when !== null && after(when);
    });
    if (seen.length) next.seen = seen;
    else delete next.seen;
  }
  return next;
}

/** The event stays as written; settles the review if it was the last one. */
export function withKept(
  raw: unknown,
  row: EventDue,
  cal: Calendar,
  elements: ElementSummary[],
): Raw {
  const review = writableReview(raw);
  const { year, month, day } = row.when;
  const seen = Array.isArray(review.seen) ? review.seen : [];
  const others = seen.filter((v) => asObject(v)?.event !== row.event.id);
  return settleReview(
    {
      ...review,
      seen: [...others, { event: row.event.id, when: { year, month, day } }],
    },
    cal,
    elements,
  );
}

export function writableReview(raw: unknown): Raw {
  if (readReview(raw).damaged)
    throw new Error(
      "worldReview in campaign.json cannot be read. Repair or remove it first.",
    );
  return { ...asObject(raw) };
}

/**
 * The settings to save when the date moves: the date, and where the event
 * review starts from. The first time, that is the date being left, so years
 * of old events never come due. No clock and no page changes.
 */
export function moveDatePatch(
  campaign: Raw,
  elements: ElementSummary[],
  to: WorldDate,
): Raw {
  const cal = readCalendar(campaign);
  const calendar = {
    ...(asObject(campaign.calendar) ?? DEFAULT_CALENDAR),
    today: to,
  };
  const review = readReview(campaign.worldReview);
  if (review.damaged) return { calendar };
  const stored = { ...asObject(campaign.worldReview) };
  const worldReview = settleReview(
    { ...stored, through: review.through ?? todayOf(cal) ?? to },
    { ...cal, today: to },
    elements,
  );
  return { calendar, worldReview };
}

// ---- Events written by a review -------------------------------------------------

export interface EventDraft {
  name: string;
  when: WorldDate | null;
  /** What goes under "What happened". */
  text: string;
}

function linkLabel(name: string): string {
  return name.replace(/\s+/g, " ").replace(/[\\[\]]/g, "\\$&");
}

/** The wording offered for a tick, or for a clock that is already full. */
export function draftEvent(
  clock: Clock,
  owner: { id: string; name: string },
  segments: number,
  when: WorldDate | null,
): EventDraft {
  const to = clock.value + segments;
  const fills = to === clock.size;
  const link = `[${linkLabel(owner.name)}](${elementHref(owner.id)})`;
  const moved = segments
    ? `${clock.name} moved from ${clock.value} to ${to} of ${clock.size}.`
    : `${clock.name} is complete.`;
  const outcome = fills && clock.outcome ? `\n\n${clock.outcome}` : "";
  return {
    name: fills
      ? clock.outcome || `${clock.name}: complete`
      : `${owner.name}: ${clock.name}`,
    when,
    text: `${link}: ${moved}${outcome}`,
  };
}

/** The empty section keeps the rest private if the GM shares the page. */
export function eventBody(textWritten: string): string {
  const written = textWritten.replace(/\r\n?/g, "\n").trim();
  return `## What happened\n\n${written}\n\n## ${PLAYERS_HEADING}\n`;
}

export function draftProblem(cal: Calendar, draft: EventDraft): string | null {
  if (!draft.name.trim()) return "Give the event a name.";
  const today = todayOf(cal);
  if (draft.when && today && compareDates(cal, draft.when, today) > 0)
    return "This records something that has happened. Choose today or earlier.";
  return null;
}

/** The end moves with the start, so the event keeps its length. */
export function rescheduled(
  cal: Calendar,
  event: Raw,
  to: WorldDate,
): { when: Raw; until?: Raw } {
  const when = { ...asObject(event.when), ...to };
  const from = readDate(event.when);
  const until = readDate(event.until);
  if (!from || !until) return { when };
  const days = compareDates(cal, to, from);
  return {
    when,
    until: { ...asObject(event.until), ...addDays(cal, until, days) },
  };
}
