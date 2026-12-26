import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/Button";
import {
  countedThrough,
  dueEvents,
  moveDatePatch,
  readClocks,
  readReview,
  reviewWorld,
  sameJson,
  todayOf,
} from "@/features/factions/clock-model";
import { FIELD, Problem } from "@/features/factions/ClockParts";
import { moveDate } from "@/features/factions/world-actions";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

import { WorldDatePicker } from "./WorldDatePicker";
import {
  addDays,
  calendarOf,
  compareDates,
  formatWorldDate,
  type WorldDate,
} from "./calendar-model";

/** Past this the arithmetic would no longer be exact. */
const MAX_DAYS = 10_000_000;

/** Moves the campaign date, after saying what that will bring up. */
export function MoveDateDialog({
  onClose,
  onMoved,
}: {
  onClose: () => void;
  /** The date is saved; `due` says whether anything is waiting. */
  onMoved: (due: boolean) => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const trash = useCampaignStore((s) => s.trash);
  const tableOpen = useTableStore((s) => !!s.hosting || !!s.session?.gm);
  const [seen, setSeen] = useState<{ calendar: unknown } | null>(null);
  const [to, setTo] = useState<WorldDate | null>(null);
  const [days, setDays] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A calendar draft saved while this is open would compete for the date.
  useEffect(() => {
    let open = true;
    void flushCampaignSaves().then((saved) => {
      if (!open) return;
      if (saved)
        setSeen({ calendar: useCampaignStore.getState().campaign?.calendar });
      else setProblem("Save or discard your unsaved changes first.");
    });
    return () => {
      open = false;
    };
  }, []);

  const calendar = useMemo(() => calendarOf(campaign), [campaign]);
  const today = todayOf(calendar);
  const outdated = !!seen && !sameJson(seen.calendar, campaign?.calendar);
  const preview = useMemo(() => {
    if (!campaign || !to) return null;
    const next = { ...campaign, ...moveDatePatch(campaign, elements, to) };
    const { rows } = reviewWorld(next, elements, trash);
    const ahead = readClocks(campaign.clocks).clocks.flatMap((clock) => {
      const through = countedThrough(calendar, clock);
      return clock.every !== null &&
        clock.value < clock.size &&
        through &&
        compareDates(calendar, through, to) > 0
        ? [through]
        : [];
    });
    ahead.sort((a, b) => compareDates(calendar, b, a));
    const review = readReview(next.worldReview);
    return {
      clocks: rows.filter((r) => r.kind === "clock").length,
      events: dueEvents({ ...calendar, today: to }, review, elements).length,
      ahead: ahead.length,
      furthest: ahead[0],
    };
  }, [campaign, calendar, elements, trash, to]);

  function choose(next: WorldDate | null, typed = "") {
    setProblem(null);
    setTo(next);
    setDays(typed);
  }

  function chooseDays(typed: string) {
    const n = Number(typed);
    const valid =
      typed.trim() !== "" && Number.isInteger(n) && Math.abs(n) <= MAX_DAYS;
    choose(today && valid ? addDays(calendar, today, n) : null, typed);
  }

  async function save() {
    if (!to || !seen) return;
    setBusy(true);
    setProblem(null);
    try {
      await moveDate(to, seen.calendar);
      onMoved(!!preview && preview.clocks + preview.events > 0);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  const back = !!(today && to && compareDates(calendar, to, today) < 0);
  const same = !!(today && to && compareDates(calendar, to, today) === 0);

  return (
    <SceneDialog title="Move date" close={onClose} emergency={null}>
      <p className="text-xs text-ink-400">
        {today
          ? `Today is ${formatWorldDate(calendar, today, { weekday: true })}.`
          : "This campaign has no date yet. Choose the one it starts on."}
      </p>
      {today && (
        <div className="flex flex-wrap items-end gap-2">
          {[1, 7].map((n, i) => (
            <Button
              key={n}
              size="sm"
              variant="ghost"
              className="border border-ink-700"
              aria-pressed={days === String(n)}
              data-scene-focus={i === 0 || undefined}
              onClick={() => chooseDays(String(n))}
            >
              {n === 1 ? "1 day" : `${n} days`}
            </Button>
          ))}
          <label className="text-[11px] text-ink-400">
            Days
            <input
              type="number"
              value={days}
              placeholder="9"
              onChange={(e) => chooseDays(e.target.value)}
              className={`${FIELD} ml-2 w-24`}
            />
          </label>
        </div>
      )}
      <WorldDatePicker
        label="New date"
        calendar={calendar}
        value={to}
        clearable={false}
        onChange={(next) => choose(next)}
      />
      <div aria-live="polite" className="space-y-1 text-xs text-ink-300">
        {to && !same && preview && (
          <>
            <p className="text-ink-100">
              {formatWorldDate(calendar, to, { weekday: true })}
            </p>
            <p>{dueText(preview.clocks, preview.events)}</p>
            {back && (
              <p>
                Only the date goes back. Clocks and events stay as they are.
              </p>
            )}
            {preview.ahead > 0 && preview.furthest && (
              <p>
                {preview.ahead === 1
                  ? "1 clock is"
                  : `${preview.ahead} clocks are`}{" "}
                already counted through{" "}
                {formatWorldDate(calendar, preview.furthest)}
                {preview.ahead > 1 && " or earlier"}, and will wait until the
                date passes that.
              </p>
            )}
          </>
        )}
        {same && <p>That is already the date.</p>}
      </div>
      {tableOpen && (
        <p className="text-xs text-amber-200">
          The table is open. Players and World date layers will see the new date
          at once, before you review anything.
        </p>
      )}
      {outdated && !busy && (
        <Problem>
          The date or calendar changed somewhere else. Close this and open it
          again.
        </Problem>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={!to || same || !seen || busy || outdated}
          onClick={() => void save()}
        >
          Move date
        </Button>
      </div>
    </SceneDialog>
  );
}

function dueText(clocks: number, events: number): string {
  const parts = [
    clocks && `${clocks} ${clocks === 1 ? "clock" : "clocks"}`,
    events && `${events} ${events === 1 ? "event" : "events"}`,
  ].filter(Boolean);
  return parts.length
    ? `${parts.join(" and ")} to review. Nothing changes until you approve it.`
    : "Nothing comes due.";
}
