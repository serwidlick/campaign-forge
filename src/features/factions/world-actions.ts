/**
 * What the clock panel and the world review save. Every action starts from
 * the campaign as it is now and is refused if the thing the GM decided about
 * is no longer what they were shown, so a second GM, an outside edit or a
 * lost reply never applies a decision twice.
 */
import { calendarOf, type WorldDate } from "@/features/timeline/calendar-model";
import { errorMessage, storage } from "@/lib/tauri";
import {
  RESERVED_ELEMENT_KEYS,
  isConflictError,
  type CampaignMeta,
  type ClockOutcome,
  type ElementSummary,
} from "@/lib/types";
import {
  flushCampaignSaves,
  shownElement,
  useCampaignStore,
} from "@/stores/campaign-store";

import {
  eventBody,
  moveDatePatch,
  readClocks,
  readReview,
  rescheduled,
  sameJson,
  settleReview,
  todayOf,
  withKept,
  writableReview,
  type Clock,
  type ClockDue,
  type EventDraft,
  type EventDue,
} from "./clock-model";

const store = useCampaignStore.getState;

/** How `patch_campaign` refuses a setting that is no longer what we read. */
const REFUSED = "changed elsewhere";
const MOVED_ON =
  "This changed somewhere else. The review shows it as it is now.";
const DATE_CHANGED =
  "The campaign date or calendar changed somewhere else. Check it and try again.";

function sameCampaign(opened: CampaignMeta): CampaignMeta {
  const { campaign } = store();
  if (campaign?.id !== opened.id || campaign.path !== opened.path)
    throw new Error("The campaign was closed.");
  return campaign;
}

function openCampaign(): CampaignMeta {
  const { campaign } = store();
  if (!campaign) throw new Error("The campaign was closed.");
  return campaign;
}

/** Pending edits first, so a decision is made on what is really saved. */
async function settled(): Promise<CampaignMeta> {
  const opened = openCampaign();
  if (!(await flushCampaignSaves()))
    throw new Error("Save or discard your unsaved changes first.");
  return sameCampaign(opened);
}

/** Moves the store's error to whoever asked, who shows it in place. */
function takeError(): string {
  const { error, clearError } = store();
  if (error) clearError();
  return error ?? "The change could not be saved.";
}

const attempts = new Set<Promise<boolean>>();
let retries: Promise<unknown> = Promise.resolve();

/**
 * Applies one edit to a setting. When it was refused because somebody else
 * changed the setting first, the edit is worked out once more on their copy;
 * it throws there if the part it is about is what they changed.
 */
async function editSetting(
  key: "clocks" | "worldReview",
  edit: (raw: unknown, campaign: CampaignMeta) => unknown,
): Promise<void> {
  const opened = openCampaign();
  const apply = async () => {
    const campaign = sameCampaign(opened);
    const next = edit(campaign[key], campaign);
    return (
      sameJson(next, campaign[key]) ||
      store().updateCampaignSettings({ [key]: next })
    );
  };
  const attempt = apply();
  attempts.add(attempt);
  try {
    if (await attempt) return;
  } finally {
    attempts.delete(attempt);
  }
  const problem = takeError();
  if (!problem.includes(REFUSED)) throw new Error(problem);
  const retry = retries.then(async () => {
    // A later edit still being refused would put its older copy back.
    await Promise.allSettled(attempts);
    await store().reloadCampaignMeta();
    if (!(await apply())) throw new Error(takeError());
  });
  retries = retry.catch(() => undefined);
  await retry;
}

export function editClocks(edit: (raw: unknown) => unknown): Promise<void> {
  return editSetting("clocks", edit);
}

/** Shows what a review command left behind, including after a failure. */
async function refresh(event?: string): Promise<void> {
  const { applyDiskChanges } = store();
  await applyDiskChanges({
    elementIds: [],
    listChanged: false,
    campaignChanged: true,
  });
  if (event)
    await applyDiskChanges({
      elementIds: [event],
      listChanged: true,
      campaignChanged: false,
    });
}

/**
 * The id an approval gives its event. It stays the same until the approval is
 * known to be saved, also after the panel is closed, so approving again after
 * a lost reply is recognised as the same approval. A clock that is corrected
 * or reset afterwards can look just as it did before, and approving it then
 * is a new decision.
 */
const eventIds = new Map<string, { of: Clock; id: string }>();

function eventIdFor(campaign: CampaignMeta, clock: Clock): string {
  const key = `${campaign.id}:${clock.id}`;
  const known = eventIds.get(key);
  if (
    known &&
    sameJson(known.of.raw, clock.raw) &&
    !isRecorded(campaign, known.id)
  )
    return known.id;
  const id = crypto.randomUUID();
  eventIds.set(key, { of: clock, id });
  return id;
}

/** Whether the host would take this event for one it already has. */
function isRecorded(campaign: CampaignMeta, event: string): boolean {
  const { elements, trash } = store();
  return (
    [...elements, ...trash].some((e) => e.id === event) ||
    readReview(campaign.worldReview).seen.some((s) => s.event === event)
  );
}

export interface Decided {
  /** The event's id, once its page exists. */
  event: string | null;
  /** Saved by an earlier try, whose wording stands. */
  repeated: boolean;
  /** Why the event still waits, if it does. */
  pending: string | null;
}

function decided(outcome: ClockOutcome): Decided {
  const { event, repeated, pending } = outcome;
  return { event: event?.id ?? null, repeated, pending };
}

async function resolve(
  clock: Clock,
  calendar: unknown,
  value: number,
  through: WorldDate | null,
  draft: EventDraft | null,
): Promise<Decided> {
  const campaign = await settled();
  const now = readClocks(campaign.clocks).clocks.find((c) => c.id === clock.id);
  // The same check runs on the host; this one saves asking in vain.
  if (!sameJson(campaign.calendar, calendar)) throw new Error(DATE_CHANGED);
  if (!now || !sameJson(now.raw, clock.raw)) throw new Error(MOVED_ON);
  const today = todayOf(calendarOf(campaign));
  const event = draft && {
    event: eventIdFor(campaign, clock),
    name: draft.name.trim().replace(/\s+/g, " "),
    ...(draft.when ? { when: draft.when } : {}),
    body: eventBody(draft.text),
  };
  try {
    const outcome = await storage.resolveClock({
      campaignId: campaign.id,
      clock: clock.id,
      expected: clock.raw,
      calendar: campaign.calendar ?? null,
      value,
      ...(through ? { through } : {}),
      ...(value === clock.size && event
        ? { completed: clock.completed ?? draft.when ?? today ?? undefined }
        : {}),
      ...(event ? { event } : {}),
    });
    await refresh(event?.event);
    return decided(outcome);
  } catch (err) {
    // The reply may be all that was lost. Look before saying it failed.
    await refresh(event?.event);
    const latest = store().campaign;
    if (event && latest?.id === campaign.id) {
      const written = store().elements.some((e) => e.id === event.event);
      if (isRecorded(latest, event.event))
        return {
          event: written ? event.event : null,
          repeated: false,
          pending: readReview(latest.worldReview).recording
            ? errorMessage(err)
            : null,
        };
    }
    const message = errorMessage(err);
    throw new Error(isConflictError(message) ? MOVED_ON : message, {
      cause: err,
    });
  }
}

/** Ticks an interval clock and writes its event. */
export function approveClock(
  clock: Clock,
  due: ClockDue,
  calendar: unknown,
  segments: number,
  draft: EventDraft,
): Promise<Decided> {
  return resolve(clock, calendar, clock.value + segments, due.through, draft);
}

/** The days pass without progress, and nothing is written about them. */
export function skipClock(
  clock: Clock,
  due: ClockDue,
  calendar: unknown,
): Promise<Decided> {
  return resolve(clock, calendar, clock.value, due.through, null);
}

/** Ticks a clock by hand with an event, or records that it is full. */
export function recordClock(
  clock: Clock,
  calendar: unknown,
  segments: number,
  draft: EventDraft,
): Promise<Decided> {
  return resolve(clock, calendar, clock.value + segments, null, draft);
}

export async function finishRecording(event: string): Promise<Decided> {
  const campaign = await settled();
  try {
    return decided(await storage.finishRecording(campaign.id, event));
  } finally {
    await refresh(event);
  }
}

/** Gives up an event that can no longer be read. Its tick stays. */
export function discardRecording(): Promise<void> {
  return editSetting("worldReview", (raw) => {
    const review = writableReview(raw);
    if (readReview(raw).recordingDamaged) delete review.recording;
    return review;
  });
}

// ---- Events -------------------------------------------------------------------

function sameEvent(row: EventDue): ElementSummary {
  const now = store().elements.find((e) => e.id === row.event.id);
  if (
    !now ||
    !sameJson(now.when, row.event.when) ||
    !sameJson(now.until, row.event.until)
  )
    throw new Error(MOVED_ON);
  return now;
}

/** The event happened as written. Its page is not touched. */
export async function keepEvent(row: EventDue): Promise<void> {
  await settled();
  await editSetting("worldReview", (raw, campaign) => {
    sameEvent(row);
    return withKept(raw, row, calendarOf(campaign), store().elements);
  });
}

/** Writes new dates with the page's own save and its version check. */
export async function rescheduleEvent(
  row: EventDue,
  to: WorldDate,
): Promise<void> {
  const opened = await settled();
  sameEvent(row);
  const { id } = row.event;
  const cal = calendarOf(opened);
  if (shownElement(store(), id)) {
    // Open in an editor: the save goes through its queue, and a conflict
    // is resolved there like any other.
    const page = shownElement(store(), id)!;
    if (
      !sameJson(page.when, row.event.when) ||
      !sameJson(page.until, row.event.until)
    )
      throw new Error(MOVED_ON);
    await store().saveElement(id, rescheduled(cal, page, to));
    if (store().conflicts[id] || store().saveStates[id] === "failed")
      throw new Error(
        "The new date is on the open page but is not saved yet. Finish saving it there.",
      );
  } else {
    try {
      const page = await storage.readElement(id);
      sameCampaign(opened);
      if (
        page.id !== id ||
        !page.version ||
        !sameJson(page.when, row.event.when) ||
        !sameJson(page.until, row.event.until)
      )
        throw new Error(MOVED_ON);
      await storage.saveElement({
        id,
        name: page.name,
        tags: page.tags,
        body: page.body,
        // Saving replaces every field, so send back all of them, nulls too.
        extra: {
          ...Object.fromEntries(
            Object.entries(page).filter(
              ([key]) => !RESERVED_ELEMENT_KEYS.has(key),
            ),
          ),
          ...rescheduled(cal, page, to),
        },
        baseVersion: page.version,
      });
    } catch (err) {
      await refresh(id);
      const now = store().elements.find((e) => e.id === id);
      // Saved after all when only the reply was lost.
      if (!sameJson(now?.when, rescheduled(cal, row.event, to).when)) {
        const message = errorMessage(err);
        throw new Error(isConflictError(message) ? MOVED_ON : message, {
          cause: err,
        });
      }
    }
    await refresh(id);
  }
  sameCampaign(opened);
  await finishEvents();
}

/** Marks the review as caught up when no event is left in it. */
function finishEvents(): Promise<void> {
  return editSetting("worldReview", (raw, campaign) => {
    const { damaged, through } = readReview(raw);
    return damaged || !through
      ? raw
      : settleReview(
          writableReview(raw),
          calendarOf(campaign),
          store().elements,
        );
  });
}

// ---- The date -----------------------------------------------------------------

/**
 * Saves the new date and nothing else about the world. `seen` is the
 * calendar the GM chose it against: if that changed, "7 days later" would
 * mean another day.
 */
export async function moveDate(to: WorldDate, seen: unknown): Promise<void> {
  const campaign = await settled();
  if (!sameJson(campaign.calendar, seen)) throw new Error(DATE_CHANGED);
  const patch = moveDatePatch(campaign, store().elements, to);
  if (await store().updateCampaignSettings(patch, campaign)) return;
  const problem = takeError();
  await store().reloadCampaignMeta();
  // Saved after all, and only the reply was lost.
  if (sameJson(store().campaign?.calendar, patch.calendar)) return;
  throw new Error(problem.includes(REFUSED) ? DATE_CHANGED : problem);
}
