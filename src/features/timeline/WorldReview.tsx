import { ListChecks, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/Button";
import {
  ClockSegments,
  EventDraftFields,
  FIELD,
  Problem,
} from "@/features/factions/ClockParts";
import {
  draftEvent,
  draftProblem,
  pendingCount,
  todayOf,
  withClock,
  type Clock,
  type ClockDue,
  type EventDraft,
  type ReviewRow,
} from "@/features/factions/clock-model";
import { useWorldReview } from "@/features/factions/use-world-review";
import {
  approveClock,
  discardRecording,
  editClocks,
  finishRecording,
  keepEvent,
  recordClock,
  rescheduleEvent,
  skipClock,
  type Decided,
} from "@/features/factions/world-actions";
import type { ElementSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { WorldDatePicker } from "./WorldDatePicker";
import {
  calendarOf,
  compareDates,
  formatWorldDate,
  type Calendar,
  type WorldDate,
} from "./calendar-model";

const PAGE = 50;

/** Saves one decision; true once it is saved. */
type Run = (action: () => Promise<string | void>) => Promise<boolean>;

/**
 * What the new campaign date brings up. The rows are worked out from the
 * files each time, so closing this, or the app, loses nothing: a row leaves
 * only once its decision is saved.
 */
export function WorldReview({ onClose }: { onClose: () => void }) {
  const report = useWorldReview();
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const holdMain = useCampaignStore((s) => s.holdMain);
  const navigate = useCampaignStore((s) => s.navigate);
  const calendar = useMemo(() => calendarOf(campaign), [campaign]);
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [skipping, setSkipping] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // Pages opened from a row go beside the review, not in place of it.
  useEffect(() => holdMain(), [holdMain]);
  useEffect(() => heading.current?.focus(), []);

  if (!report) return null;
  const { rows, byHand, missing, review } = report;
  const today = todayOf(calendar);
  const clockRows = rows.filter((r) => r.kind === "clock");
  const stored = campaign?.calendar;
  const factions = new Map(elements.map((e) => [e.id, e]));

  /** `at` is the row that will go away, whose neighbour takes the focus. */
  const run =
    (at?: number): Run =>
    async (action) => {
      if (busy) return false;
      setBusy(true);
      setProblem(null);
      setStatus("");
      try {
        setStatus((await action()) ?? "");
        // The row, and the button that had the focus, are gone.
        requestAnimationFrame(() => {
          if (
            document.activeElement &&
            document.activeElement !== document.body
          )
            return;
          const next = at === undefined ? null : list.current?.children[at];
          ((next as HTMLElement | undefined) ?? heading.current)?.focus();
        });
        return true;
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setBusy(false);
      }
    };

  function skipRemaining() {
    setSkipping(false);
    void run()(async () => {
      let done = 0;
      try {
        for (const row of clockRows) {
          await skipClock(row.clock, row.due, stored);
          done += 1;
        }
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Skipped ${done} of ${clockRows.length} clocks. ${why}`,
          { cause: err },
        );
      }
      return `Skipped ${countOf(done, "clock")}.`;
    });
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-start gap-3 border-b border-ink-800 px-6 py-4">
        <div className="flex-1">
          <h1
            ref={heading}
            tabIndex={-1}
            className="flex items-center gap-2 font-serif text-2xl font-semibold text-ink-100 outline-none"
          >
            <ListChecks size={20} className="text-ember-400" /> World review
          </h1>
          <p className="mt-1 text-xs text-ink-400">
            {today
              ? `Up to ${formatWorldDate(calendar, today, { weekday: true })}. `
              : "Set a campaign date to bring clocks and events up. "}
            Nothing changes until you decide. Close this at any time and carry
            on later.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>

      <div className="flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-3xl space-y-6">
          <p role="status" className="text-xs text-ink-300">
            {status}
          </p>
          {problem && <Problem>{problem}</Problem>}

          {review.damaged && (
            <Notice>
              <code>worldReview</code> in campaign.json cannot be read, so
              approvals are off and events are not checked. Repair or remove it
              there. Nothing was changed.
            </Notice>
          )}
          {review.recording && (
            <Notice>
              <p>
                “{review.recording.name}” was approved and its clock is ticked,
                but the event is not on the timeline yet.
              </p>
              <Button
                size="sm"
                className="mt-2"
                disabled={busy}
                onClick={() =>
                  void run()(async () =>
                    decidedText(await finishRecording(review.recording!.event)),
                  )
                }
              >
                Finish recording
              </Button>
            </Notice>
          )}
          {review.recordingDamaged && (
            <Notice>
              <p>
                An approved event waits in <code>worldReview.recording</code>{" "}
                but cannot be read. Repair it in campaign.json, or discard it.
                Its clock stays ticked either way.
              </p>
              <Button
                size="sm"
                variant="danger"
                className="mt-2"
                disabled={busy}
                onClick={() =>
                  void run()(async () => {
                    await discardRecording();
                    return "Discarded the unreadable event.";
                  })
                }
              >
                Discard the event
              </Button>
            </Notice>
          )}

          {pendingCount(report) === 0 && (
            <p className="text-sm text-ink-400">Nothing is waiting.</p>
          )}
          {rows.length > 0 && (
            <section aria-label="Due">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h2 className="flex-1 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                  {countOf(rows.length, "change")} to review
                </h2>
                {skipping ? (
                  <>
                    <Button size="sm" disabled={busy} onClick={skipRemaining}>
                      Skip {countOf(clockRows.length, "clock")} without progress
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSkipping(false)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  clockRows.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setSkipping(true)}
                    >
                      Skip remaining clocks
                    </Button>
                  )
                )}
              </div>
              <ul ref={list} className="space-y-3">
                {rows.slice(0, shown).map((row, i) => (
                  <li
                    key={`${row.kind}:${row.key}`}
                    tabIndex={-1}
                    aria-label={
                      row.kind === "clock" ? row.clock.name : row.event.name
                    }
                    className="rounded-lg border border-ink-800 bg-ink-900/60 p-4 outline-none focus:border-ember-500"
                  >
                    {row.kind === "clock" ? (
                      <ClockDecisionRow
                        clock={row.clock}
                        due={row.due}
                        owner={factions.get(row.clock.owner.id)!}
                        calendar={calendar}
                        stored={stored}
                        busy={busy}
                        run={run(i)}
                      />
                    ) : (
                      <EventRow
                        row={row}
                        calendar={calendar}
                        busy={busy}
                        run={run(i)}
                        onOpen={() =>
                          void navigate(row.event.id, { pane: true })
                        }
                      />
                    )}
                  </li>
                ))}
              </ul>
              {rows.length > shown && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2"
                  onClick={() => setShown((n) => n + PAGE)}
                >
                  Show more ({shown} of {rows.length} shown)
                </Button>
              )}
            </section>
          )}

          {byHand.length > 0 && (
            <details>
              <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                Tick by hand ({byHand.length})
              </summary>
              <p className="mt-1 text-xs text-ink-500">
                These have no interval, so the date never brings them up.
              </p>
              <ul className="mt-2 space-y-3">
                {byHand.map((clock) => (
                  <li
                    key={clock.id}
                    aria-label={clock.name}
                    className="rounded-lg border border-ink-800 bg-ink-900/60 p-4"
                  >
                    <ClockDecisionRow
                      clock={clock}
                      due={null}
                      owner={factions.get(clock.owner.id)!}
                      calendar={calendar}
                      stored={stored}
                      busy={busy}
                      run={run()}
                    />
                  </li>
                ))}
              </ul>
            </details>
          )}

          {missing.length > 0 && (
            <section aria-label="Missing faction">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                Missing faction
              </h2>
              <p className="mt-1 text-xs text-ink-500">
                The page these belonged to is gone for good.
              </p>
              <ul className="mt-2 divide-y divide-ink-800">
                {missing.map((clock) => (
                  <MissingRow
                    key={clock.id}
                    clock={clock}
                    busy={busy}
                    run={run()}
                  />
                ))}
              </ul>
            </section>
          )}

          <div className="space-y-1 text-xs text-ink-500">
            {report.waiting > 0 && (
              <p>
                {countOf(report.waiting, "clock")} on a page that is in Recently
                deleted or is no longer a faction. They wait until it is back.
              </p>
            )}
            {report.unreadable > 0 && (
              <p className="text-amber-200">
                {countOf(report.unreadable, "clock")} could not be read. Check{" "}
                <code>clocks</code> in campaign.json. Nothing was removed.
              </p>
            )}
            {report.foreign > 0 && (
              <p>
                {countOf(report.foreign, "clock")} on other kinds of page, which
                this version does not show. They are kept.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function countOf(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

function decidedText({ repeated, pending }: Decided): string {
  if (pending)
    return `The clock is ticked, but its event could not be written: ${pending} Choose Finish recording to try again.`;
  return repeated
    ? "This was already recorded, so nothing was added twice."
    : "Recorded on the timeline.";
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100">
      {children}
    </div>
  );
}

function ClockDecisionRow({
  clock,
  due,
  owner,
  calendar,
  stored,
  busy,
  run,
}: {
  clock: Clock;
  /** Null for a clock ticked by hand. */
  due: ClockDue | null;
  owner: ElementSummary;
  calendar: Calendar;
  stored: unknown;
  busy: boolean;
  run: Run;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number | null>(null);
  const [edits, setEdits] = useState<Partial<EventDraft>>({});
  const max = due ? due.segments : clock.size - clock.value;
  const segments = Math.min(chosen ?? (due ? max : 1), max);
  const fills = clock.value + segments === clock.size;
  const when = due ? due.dateOf(segments) : todayOf(calendar);
  const draft = { ...draftEvent(clock, owner, segments, when), ...edits };
  const issue = draftProblem(calendar, draft);

  async function approve() {
    const saved = await run(async () =>
      decidedText(
        due
          ? await approveClock(clock, due, stored, segments, draft)
          : await recordClock(clock, stored, segments, draft),
      ),
    );
    if (!saved) return;
    // A clock ticked by hand stays listed while it has room.
    setOpen(false);
    setChosen(null);
    setEdits({});
  }

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-sm font-medium text-ink-100">{clock.name}</h3>
        <span className="text-xs text-ink-400">{owner.name}</span>
        {due && fills && (
          <span className="rounded bg-ember-500/20 px-1.5 text-[11px] text-ember-200">
            Fills on {formatWorldDate(calendar, due.dateOf(segments))}
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink-300">
        <ClockSegments clock={clock} adding={due || open ? segments : 0} />
        <span>
          {due || open
            ? `${clock.value} → ${clock.value + segments} of ${clock.size}`
            : `${clock.value} of ${clock.size}`}
        </span>
        {due && (
          <span className="text-ink-500">
            {due.passed === 1
              ? "1 interval passed"
              : `${due.passed} intervals passed`}
          </span>
        )}
      </div>
      {fills && (due || open) && clock.outcome && (
        <p className="mt-1 text-xs text-ink-400">When full: {clock.outcome}</p>
      )}
      {open && (
        <div className="mt-3 space-y-2">
          {max > 1 && (
            <label className="block text-[11px] text-ink-400">
              Segments
              <select
                value={segments}
                onChange={(e) => setChosen(Number(e.target.value))}
                className={`${FIELD} ml-2`}
              >
                {Array.from({ length: max }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <EventDraftFields
            calendar={calendar}
            draft={draft}
            onChange={(patch) => setEdits((e) => ({ ...e, ...patch }))}
          />
        </div>
      )}
      {(due || open) && issue && <Problem>{issue}</Problem>}
      <div className="mt-3 flex flex-wrap gap-2">
        {(due || open) && (
          <Button
            size="sm"
            disabled={busy || !!issue}
            onClick={() => void approve()}
          >
            Approve
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Hide details" : due ? "Edit first" : "Tick"}
        </Button>
        {due && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            title="These days pass without progress"
            onClick={() =>
              void run(async () => {
                await skipClock(clock, due, stored);
                return "Skipped. No progress was made.";
              })
            }
          >
            Skip
          </Button>
        )}
      </div>
    </>
  );
}

function EventRow({
  row,
  calendar,
  busy,
  run,
  onOpen,
}: {
  row: Extract<ReviewRow, { kind: "event" }>;
  calendar: Calendar;
  busy: boolean;
  run: Run;
  onOpen: () => void;
}) {
  const [moving, setMoving] = useState(false);
  const [to, setTo] = useState<WorldDate | null>(null);
  const today = todayOf(calendar);
  const target = to ?? row.date;
  const unmoved = compareDates(calendar, target, row.date) === 0;
  const past = !!today && compareDates(calendar, target, today) <= 0;
  return (
    <>
      <h3 className="text-sm font-medium text-ink-100">{row.event.name}</h3>
      <p className="mt-1 text-xs text-ink-400">
        Began {formatWorldDate(calendar, row.date)}. It is already on the
        timeline.
      </p>
      {moving && (
        <div className="mt-3 space-y-2">
          <WorldDatePicker
            label="New start"
            calendar={calendar}
            value={target}
            clearable={false}
            onChange={setTo}
          />
          <p className="text-[11px] text-ink-500">
            An end date moves with it.
            {past && !unmoved && " That day has passed, so it may stay here."}
          </p>
          <Button
            size="sm"
            disabled={busy || unmoved}
            onClick={() =>
              void run(async () => {
                await rescheduleEvent(row, target);
                return `Moved “${row.event.name}” to ${formatWorldDate(calendar, target)}.`;
              }).then((saved) => saved && setMoving(false))
            }
          >
            Save new date
          </Button>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await keepEvent(row);
              return `Kept “${row.event.name}” as written.`;
            })
          }
        >
          Keep
        </Button>
        <Button size="sm" variant="ghost" onClick={onOpen}>
          Open
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-expanded={moving}
          onClick={() => {
            setMoving((v) => !v);
            setTo(null);
          }}
        >
          {moving ? "Cancel" : "Reschedule"}
        </Button>
      </div>
    </>
  );
}

function MissingRow({
  clock,
  busy,
  run,
}: {
  clock: Clock;
  busy: boolean;
  run: Run;
}) {
  const [sure, setSure] = useState(false);
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm text-ink-200">
      <span className="flex-1">
        {clock.name}{" "}
        <span className="text-xs text-ink-500">
          {clock.value} of {clock.size}
        </span>
      </span>
      <Button
        size="sm"
        variant="danger"
        disabled={busy}
        onClick={() =>
          sure
            ? void run(async () => {
                await editClocks((raw) => withClock(raw, clock, () => null));
                return `Removed “${clock.name}”.`;
              })
            : setSure(true)
        }
      >
        {sure ? "Remove for good" : "Remove"}
      </Button>
      {sure && (
        <Button size="sm" variant="ghost" onClick={() => setSure(false)}>
          Keep it
        </Button>
      )}
    </li>
  );
}
