import { Minus, Plus } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/Button";
import {
  addDays,
  calendarOf,
  compareDates,
  formatWorldDate,
  type Calendar,
} from "@/features/timeline/calendar-model";
import type { Element } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { ClockSegments, EventDraftFields, FIELD, Problem } from "./ClockParts";
import {
  CLOCK_OWNER,
  CLOCK_SIZES,
  MAX_SEGMENTS,
  clockProblem,
  countedThrough,
  draftEvent,
  draftProblem,
  fieldsOf,
  mergeFields,
  readClocks,
  todayOf,
  withClock,
  withFields,
  withNewClock,
  withReset,
  withValue,
  type Clock,
  type ClockFields,
  type EventDraft,
} from "./clock-model";
import { useClocksSupported } from "./use-world-review";
import { editClocks, recordClock } from "./world-actions";

/**
 * A faction's clocks. They are campaign settings linked by the page's id,
 * not part of the page: nothing here touches its file or its editor.
 */
export function ClockPanel({ element }: { element: Element }) {
  const supported = useClocksSupported();
  const campaign = useCampaignStore((s) => s.campaign);
  const calendar = useMemo(() => calendarOf(campaign), [campaign]);
  const { clocks, unreadable } = useMemo(
    () => readClocks(campaign?.clocks),
    [campaign?.clocks],
  );
  const [adding, setAdding] = useState(false);
  if (!supported) return null;
  const own = clocks.filter((c) => c.owner.id === element.id);

  async function add(fields: ClockFields) {
    const today = todayOf(calendar);
    const clock = withFields(
      {
        id: crypto.randomUUID(),
        owner: { type: CLOCK_OWNER, id: element.id },
        value: 0,
      },
      fields,
      today,
    );
    await editClocks((raw) => withNewClock(raw, clock));
    setAdding(false);
  }

  return (
    <section
      aria-label="Clocks"
      className="rounded-lg border border-ink-800 bg-ink-900/60 p-4"
    >
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
          Clocks
        </h3>
        {!adding && (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Plus size={14} /> Add clock
          </Button>
        )}
      </div>
      {!own.length && !adding && (
        <p className="mt-1 text-xs text-ink-500">
          Track what this faction is working towards. Players never see clocks.
        </p>
      )}
      {own.length > 0 && (
        <ul className="mt-2 divide-y divide-ink-800">
          {own.map((clock) => (
            <ClockRow
              key={clock.id}
              clock={clock}
              owner={element}
              calendar={calendar}
              stored={campaign?.calendar}
            />
          ))}
        </ul>
      )}
      {adding && (
        <ClockForm
          calendar={calendar}
          submit="Add clock"
          onSave={add}
          onCancel={() => setAdding(false)}
        />
      )}
      {unreadable > 0 && (
        <p className="mt-2 text-xs text-amber-200">
          {unreadable === 1
            ? "1 clock could not be read."
            : `${unreadable} clocks could not be read.`}{" "}
          Check <code>clocks</code> in campaign.json. Nothing was removed.
        </p>
      )}
    </section>
  );
}

function ClockRow({
  clock,
  owner,
  calendar,
  stored,
}: {
  clock: Clock;
  owner: Element;
  calendar: Calendar;
  /** The calendar as saved, which a recorded event is checked against. */
  stored: unknown;
}) {
  const navigate = useCampaignStore((s) => s.navigate);
  const eventExists = useCampaignStore((s) =>
    s.elements.some((e) => e.id === clock.event),
  );
  const [open, setOpen] = useState<"edit" | "record" | "remove" | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const today = todayOf(calendar);
  const full = clock.value >= clock.size;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const change = (next: Parameters<typeof withClock>[2]) =>
    run(() => editClocks((raw) => withClock(raw, clock, next)));

  async function step(by: 1 | -1) {
    const value = clock.value + by;
    const saved = await change((raw) => withValue(raw, value, today));
    if (!saved) return;
    setDraft(null);
    setOpen(value === clock.size ? "record" : null);
  }

  const written =
    draft ??
    draftEvent(
      { ...clock, value: clock.size },
      owner,
      0,
      clock.completed ?? today,
    );
  const draftIssue = draftProblem(calendar, written);
  const recording = open === "record" && full && !clock.event;

  return (
    <li className="py-3" aria-label={clock.name}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink-100">
          {clock.name}
        </span>
        <button
          type="button"
          disabled={busy || clock.value <= 0}
          onClick={() => void step(-1)}
          aria-label={`Remove a segment from ${clock.name}`}
          className="rounded border border-ink-700 p-1 text-ink-300 hover:bg-ink-800 disabled:opacity-40"
        >
          <Minus size={12} />
        </button>
        <span className="font-mono text-xs text-ink-200" aria-live="polite">
          {clock.value} / {clock.size}
        </span>
        <button
          type="button"
          disabled={busy || full}
          onClick={() => void step(1)}
          aria-label={`Fill a segment of ${clock.name}`}
          className="rounded border border-ink-700 p-1 text-ink-300 hover:bg-ink-800 disabled:opacity-40"
        >
          <Plus size={12} />
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-500">
        <ClockSegments clock={clock} />
        <span>{schedule(clock, calendar)}</span>
      </div>
      {clock.outcome && (
        <p className="mt-1 text-xs text-ink-400">When full: {clock.outcome}</p>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        {full && !clock.event && !recording && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setOpen("record")}
          >
            Record on timeline
          </Button>
        )}
        {clock.event && eventExists && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigate(clock.event!, { pane: true })}
          >
            Open its event
          </Button>
        )}
        {full && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void change((raw) => withReset(raw, today))}
          >
            Reset
          </Button>
        )}
        {open !== "edit" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setOpen("edit")}
          >
            Edit
          </Button>
        )}
        {clock.every !== null && today && !full && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            title="Forget the days counted so far and start the interval at the campaign date"
            onClick={() => void change((raw) => ({ ...raw, through: today }))}
          >
            Count again from today
          </Button>
        )}
        {open === "remove" ? (
          <>
            <Button
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => void change(() => null)}
            >
              Remove this clock for good
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => setOpen("remove")}
          >
            Remove
          </Button>
        )}
      </div>
      {open === "edit" && (
        <ClockForm
          clock={clock}
          calendar={calendar}
          submit="Save clock"
          onSave={async (fields) => {
            await editClocks((raw) =>
              withClock(raw, clock, (entry) =>
                withFields(entry, fields, today),
              ),
            );
            setOpen(null);
          }}
          onCancel={() => setOpen(null)}
        />
      )}
      {recording && (
        <div className="mt-2 rounded-md border border-ink-800 p-3">
          <p className="mb-2 text-xs text-ink-300">
            The clock is full. Write it on the timeline?
          </p>
          <EventDraftFields
            calendar={calendar}
            draft={written}
            onChange={(patch) => setDraft({ ...written, ...patch })}
          />
          {draftIssue && <Problem>{draftIssue}</Problem>}
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              disabled={busy || !!draftIssue}
              onClick={() =>
                void run(async () => {
                  const { pending } = await recordClock(
                    clock,
                    stored,
                    0,
                    written,
                  );
                  if (pending)
                    throw new Error(
                      `The event is not written yet: ${pending} Finish it from the review on the timeline.`,
                    );
                  setOpen(null);
                })
              }
            >
              Record on timeline
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setOpen(null)}
            >
              Not now
            </Button>
          </div>
        </div>
      )}
      {problem && <Problem>{problem}</Problem>}
    </li>
  );
}

function schedule(clock: Clock, calendar: Calendar): string {
  if (clock.value >= clock.size)
    return clock.completed
      ? `Filled on ${formatWorldDate(calendar, clock.completed)}`
      : "Full";
  if (clock.every === null) return "Ticked by hand";
  const interval =
    clock.every === 1 ? "Every day" : `Every ${clock.every} days`;
  const from = countedThrough(calendar, clock);
  const today = todayOf(calendar);
  if (!from) return `${interval} · not counting yet`;
  const next = addDays(calendar, from, clock.every);
  const due = today && compareDates(calendar, next, today) <= 0;
  return `${interval} · next segment ${due ? "was due" : "falls"} on ${formatWorldDate(calendar, next)}`;
}

function ClockForm({
  clock,
  calendar,
  submit,
  onSave,
  onCancel,
}: {
  clock?: Clock;
  calendar: Calendar;
  submit: string;
  onSave: (fields: ClockFields) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(clock?.name ?? "");
  const [size, setSize] = useState(String(clock?.size ?? 6));
  const [custom, setCustom] = useState(
    !!clock && !CLOCK_SIZES.includes(clock.size),
  );
  const [every, setEvery] = useState(clock?.every ? String(clock.every) : "");
  const [outcome, setOutcome] = useState(clock?.outcome ?? "");
  // As it was when the form opened. `clock` follows the campaign, which
  // another GM can change in the meantime.
  const [opened, setOpened] = useState(clock);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const typed: ClockFields = {
      name: name.trim(),
      size: Number(size),
      every: every.trim() ? Number(every) : null,
      outcome: outcome.trim(),
    };
    const { fields, clash } =
      clock && opened
        ? mergeFields(fieldsOf(opened), typed, fieldsOf(clock))
        : { fields: typed, clash: null };
    if (clash) {
      // Show what saving would write, and let the GM decide.
      setOpened(clock);
      setName(fields.name);
      setSize(String(fields.size));
      setCustom(!CLOCK_SIZES.includes(fields.size));
      setEvery(fields.every === null ? "" : String(fields.every));
      setOutcome(fields.outcome);
      setProblem(
        `Someone else changed this clock while you had it open. It now has ${clash}. Save again to use yours instead.`,
      );
      return;
    }
    const issue = clockProblem(fields, clock?.value ?? 0, todayOf(calendar));
    setProblem(issue);
    if (issue) return;
    setBusy(true);
    try {
      await onSave(fields);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      className="mt-2 space-y-2 rounded-md border border-ink-800 p-3"
    >
      <label className="block text-[11px] text-ink-400">
        Clock name
        <input
          autoFocus
          value={name}
          placeholder="Buy the harbour watch"
          onChange={(e) => setName(e.target.value)}
          className={`${FIELD} mt-1 block w-full`}
        />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-[11px] text-ink-400">
          Segments
          <select
            value={custom ? "custom" : size}
            onChange={(e) => {
              setCustom(e.target.value === "custom");
              if (e.target.value !== "custom") setSize(e.target.value);
            }}
            className={`${FIELD} mt-1 block`}
          >
            {CLOCK_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
            <option value="custom">Other…</option>
          </select>
        </label>
        {custom && (
          <label className="text-[11px] text-ink-400">
            How many
            <input
              type="number"
              min={1}
              max={MAX_SEGMENTS}
              value={size}
              onChange={(e) => setSize(e.target.value)}
              className={`${FIELD} mt-1 block w-20`}
            />
          </label>
        )}
        <label className="text-[11px] text-ink-400">
          Every … days (optional)
          <input
            type="number"
            min={1}
            value={every}
            placeholder="By hand"
            onChange={(e) => setEvery(e.target.value)}
            className={`${FIELD} mt-1 block w-28`}
          />
        </label>
      </div>
      <label className="block text-[11px] text-ink-400">
        When it fills (optional)
        <input
          value={outcome}
          placeholder="The harbour watch answers to the Smugglers"
          onChange={(e) => setOutcome(e.target.value)}
          className={`${FIELD} mt-1 block w-full`}
        />
      </label>
      {problem && <Problem>{problem}</Problem>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={busy}>
          {submit}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
