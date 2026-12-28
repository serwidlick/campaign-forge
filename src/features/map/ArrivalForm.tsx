import { CalendarPlus } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import { todayOf } from "@/features/factions/clock-model";
import { FIELD, Problem } from "@/features/factions/ClockParts";
import { WorldDatePicker } from "@/features/timeline/WorldDatePicker";
import {
  calendarOf,
  formatWorldDate,
  type WorldDate,
} from "@/features/timeline/calendar-model";
import { useCampaignStore } from "@/stores/campaign-store";

import {
  addArrival,
  arrivalDate,
  arrivalText,
  travelDays,
  type ArrivalAttempt,
} from "./arrival";
import type { TravelPace } from "./travel-model";

/** Puts a traveller's arrival over this route on the timeline. */
export function ArrivalForm({
  map,
  route,
  distance,
  paces,
}: {
  map: { id: string; name: string };
  route: string;
  /** In the unit the paces use. */
  distance: number;
  paces: TravelPace[];
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const calendar = useMemo(() => calendarOf(campaign), [campaign]);
  const navigate = useCampaignStore((s) => s.navigate);
  const [open, setOpen] = useState(false);
  const [traveller, setTraveller] = useState("");
  const [paceId, setPaceId] = useState("");
  const [chosen, setChosen] = useState<WorldDate | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const attempt = useRef<ArrivalAttempt>({});

  const pace = paces.find((p) => p.id === paceId) ?? paces[0];
  const from = chosen ?? todayOf(calendar);
  const days = pace ? travelDays(distance, pace.perDay) : null;
  const when =
    pace && from ? arrivalDate(calendar, from, distance, pace.perDay) : null;
  const who = traveller.trim().replace(/\s+/g, " ");

  if (!open)
    return (
      <span className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(true);
            setAdded(null);
          }}
        >
          <CalendarPlus size={14} /> Add arrival event
        </Button>
        {added && (
          <span role="status" className="text-xs text-ink-300">
            Added to the timeline.{" "}
            <button
              type="button"
              className="text-ember-300 hover:underline"
              onClick={() => void navigate(added, { pane: true })}
            >
              Open
            </button>
          </span>
        )}
      </span>
    );

  async function add() {
    if (!pace || !from || !when || !who) return;
    setBusy(true);
    setProblem(null);
    try {
      const id = await addArrival(
        {
          name: `${who} arrives (${route.trim().replace(/\s+/g, " ")})`,
          when,
          text: arrivalText(
            map,
            route,
            pace.label || "Travelling",
            formatWorldDate(calendar, from),
          ),
        },
        attempt.current,
      );
      attempt.current = {};
      setAdded(id);
      setTraveller("");
      setOpen(false);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Add arrival event"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
      className="flex w-full flex-wrap items-end gap-3 rounded-md border border-ink-800 p-3"
    >
      <label className="text-[11px] text-ink-400">
        Traveller
        <input
          autoFocus
          value={traveller}
          placeholder="The caravan"
          onChange={(e) => setTraveller(e.target.value)}
          className={`${FIELD} mt-1 block w-44`}
        />
      </label>
      <label className="text-[11px] text-ink-400">
        Pace
        <select
          value={pace?.id ?? ""}
          onChange={(e) => setPaceId(e.target.value)}
          className={`${FIELD} mt-1 block`}
        >
          {paces.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label || "Unnamed pace"}
            </option>
          ))}
        </select>
      </label>
      <WorldDatePicker
        label="Leaves on"
        calendar={calendar}
        value={from}
        clearable={false}
        onChange={setChosen}
      />
      <div aria-live="polite" className="text-xs text-ink-300">
        {when && days !== null
          ? `Arrives ${formatWorldDate(calendar, when)}${
              days === 0
                ? ", the same day"
                : `, after ${days} ${days === 1 ? "day" : "days"}`
            }`
          : from
            ? "This route is too long for that pace."
            : "Choose the day of departure."}
      </div>
      <span className="flex gap-2">
        <Button size="sm" type="submit" disabled={busy || !who || !when}>
          Add event
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </span>
      <p className="w-full text-[11px] text-ink-500">
        A private event. It comes up in the world review once the campaign date
        reaches it.
      </p>
      {problem && <Problem>{problem}</Problem>}
    </form>
  );
}
