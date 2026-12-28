/**
 * "Add arrival event" on a measured route. A journey is not stored: the
 * result is an ordinary private event on the day the traveller arrives.
 */
import { eventBody, sameJson } from "@/features/factions/clock-model";
import {
  addDays,
  type Calendar,
  type WorldDate,
} from "@/features/timeline/calendar-model";
import { errorMessage, storage } from "@/lib/tauri";
import { elementHref, extraOf } from "@/lib/types";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";

/** Far enough for any map, and still exact to count. */
const MAX_DAYS = 10_000_000;

/** Whole days on the road, from the distance itself and not its rounded
 *  text. A trip under a day arrives the day it leaves; any part of a further
 *  day counts as one. */
export function travelDays(distance: number, perDay: number): number | null {
  if (!(distance >= 0) || !(perDay > 0)) return null;
  const days = distance / perDay;
  if (days > MAX_DAYS) return null;
  // Scales are decimal, so an exact three days can come out a hair over.
  return days < 1 ? 0 : Math.ceil(days - 1e-9);
}

export function arrivalDate(
  cal: Calendar,
  from: WorldDate,
  distance: number,
  perDay: number,
): WorldDate | null {
  const days = travelDays(distance, perDay);
  return days === null ? null : addDays(cal, from, days);
}

function linkLabel(name: string): string {
  return name.replace(/\s+/g, " ").replace(/[\\[\]]/g, "\\$&");
}

export function arrivalText(
  map: { id: string; name: string },
  route: string,
  how: string,
  left: string,
): string {
  const link = `[${linkLabel(map.name)}](${elementHref(map.id)})`;
  return `Route: ${linkLabel(route)} on ${link}. ${how}, leaving on ${left}.`;
}

export interface Arrival {
  name: string;
  when: WorldDate;
  text: string;
}

/** One form's attempt, so pressing the button again never adds a second. */
export interface ArrivalAttempt {
  /** Events that were there before, to recognise one whose reply was lost. */
  before?: Set<string>;
  sent?: { name: string; when: WorldDate };
  id?: string;
}

/** Creates the event and returns its id. Safe to call again on failure with
 *  the same `attempt`. */
export async function addArrival(
  arrival: Arrival,
  attempt: ArrivalAttempt,
): Promise<string> {
  const store = useCampaignStore.getState;
  const opened = store().campaign;
  if (!opened) throw new Error("The campaign was closed.");
  const check = () => {
    const { campaign } = store();
    if (campaign?.id !== opened.id || campaign.path !== opened.path)
      throw new Error("The campaign was closed.");
  };
  if (!(await flushCampaignSaves()))
    throw new Error("Save or discard your unsaved changes first.");
  check();
  try {
    if (!attempt.id && attempt.before && attempt.sent) {
      const { before, sent } = attempt;
      const listed = await storage.listElements();
      attempt.id = listed.find(
        (e) =>
          e.type === "event" &&
          !before.has(e.id) &&
          e.name === sent.name &&
          sameJson(e.when, sent.when),
      )?.id;
    }
    if (!attempt.id) {
      attempt.before = new Set(store().elements.map((e) => e.id));
      attempt.sent = { name: arrival.name, when: arrival.when };
      check();
      attempt.id = (
        await storage.createElement("event", arrival.name, {
          when: arrival.when,
        })
      ).id;
    }
    const body = eventBody(arrival.text);
    const page = await storage.readElement(attempt.id);
    check();
    if (page.body.trim() === body.trim()) return attempt.id;
    if (page.body.trim())
      throw new Error("The event was changed somewhere else. Open it there.");
    await storage.saveElement({
      id: page.id,
      name: arrival.name,
      tags: page.tags,
      body,
      extra: { ...extraOf(page), when: arrival.when },
      baseVersion: page.version,
    });
    return attempt.id;
  } catch (err) {
    throw new Error(errorMessage(err), { cause: err });
  } finally {
    await store().refreshElements();
  }
}
