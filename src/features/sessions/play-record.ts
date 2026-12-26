/**
 * What the campaign's files say about sessions already played: their order,
 * the pages that record each one, and the pages each one mentions. Prep and
 * Loose ends both read sessions through here. Evidence is always an id, so a
 * name typed as plain text counts for nothing.
 */
import { readEncounter } from "@/features/encounters/encounter-model";
import { readJournal } from "@/features/journal/journal-model";
import { idKey } from "@/lib/references";
import type { ElementSummary } from "@/lib/types";

import { readSession, type SessionStatus } from "./session-model";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Ties always fall the same way, whatever order the list arrives in. */
export function byName(a: ElementSummary, b: ElementSummary): number {
  return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
}

/** A session's play date, or null when it is not a plain YYYY-MM-DD. */
export function sessionDate(session: ElementSummary): string | null {
  const { date } = readSession(session);
  return date && ISO_DATE.test(date) ? date : null;
}

/** "#13", or the name of a session without a number. */
export function sessionTag(session: ElementSummary): string {
  const { number } = readSession(session);
  return number === null ? `“${session.name}”` : `#${number}`;
}

export function withStatus(
  elements: ElementSummary[],
  status: SessionStatus,
): ElementSummary[] {
  return elements.filter(
    (e) => e.type === "session" && readSession(e).status === status,
  );
}

export interface PlayOrder {
  /** Played sessions, first to last. */
  sessions: ElementSummary[];
  /** Played sessions with neither a number nor a date, which fit nowhere. */
  unplaced: number;
}

/**
 * Numbered sessions by number, then date, then id. A session without a number
 * goes straight after the last numbered one dated on or before it.
 */
export function playOrder(elements: ElementSummary[]): PlayOrder {
  const played = withStatus(elements, "played").map((session) => ({
    session,
    number: readSession(session).number,
    date: sessionDate(session),
  }));
  type Played = (typeof played)[number];
  const byDate = (a: Played, b: Played) => {
    const ad = a.date ?? "9999";
    const bd = b.date ?? "9999";
    if (ad !== bd) return ad < bd ? -1 : 1;
    return a.session.id < b.session.id ? -1 : 1;
  };
  const numbered = played
    .filter((s) => s.number !== null)
    .sort((a, b) => a.number! - b.number! || byDate(a, b));
  const dated = played
    .filter((s) => s.number === null && s.date !== null)
    .sort(byDate);
  // How many numbered sessions come before each dated one.
  const slots = dated.map((s) =>
    numbered.reduce(
      (slot, n, at) => (n.date !== null && n.date <= s.date! ? at + 1 : slot),
      0,
    ),
  );
  const sessions: ElementSummary[] = [];
  for (let i = 0; i <= numbered.length; i++) {
    dated.forEach((s, at) => {
      if (slots[at] === i) sessions.push(s.session);
    });
    if (numbered[i]) sessions.push(numbered[i]!.session);
  }
  return { sessions, unplaced: played.length - sessions.length };
}

export interface PlayRecord extends PlayOrder {
  /** Positions in `sessions` that mention a page, first to last. */
  mentionsOf: (id: string) => number[];
}

/**
 * A session's record is its own page, its journal entries, the campaign and
 * arc entries written between it and the next one, and the encounters on its
 * beats that were really fought. A page is mentioned when a page in the record
 * links to it, it links to one of them, or it fights in one of those
 * encounters.
 */
export function playRecord(elements: ElementSummary[]): PlayRecord {
  const order = playOrder(elements);
  const byId = new Map(elements.map((e) => [idKey(e.id), e]));
  const positions = new Map(order.sessions.map((s, i) => [idKey(s.id), i]));
  /** Which sessions a page is part of the record of. */
  const records = new Map<string, Set<number>>();
  const mentions = new Map<string, Set<number>>();
  const add = (map: Map<string, Set<number>>, id: string, at: number) => {
    const key = idKey(id);
    const found = map.get(key);
    if (found) found.add(at);
    else map.set(key, new Set([at]));
  };

  // A beat carried over leaves its original behind, unticked, with the same
  // encounter. That fight belongs to the session that ticked it off, or else
  // to the last one that had it.
  const fought = new Map<string, { at: number; done: boolean }>();
  order.sessions.forEach((session, at) => {
    for (const { encounterId, done } of readSession(session).beats) {
      if (!encounterId) continue;
      const key = idKey(encounterId);
      if (done || !fought.get(key)?.done) fought.set(key, { at, done });
    }
  });

  order.sessions.forEach((session, at) => {
    add(records, session.id, at);
    for (const beat of readSession(session).beats) {
      const page = beat.encounterId && byId.get(idKey(beat.encounterId));
      if (!page || page.type !== "encounter") continue;
      const { status, combatants } = readEncounter(page);
      if (!beat.done) {
        const last = fought.get(idKey(page.id));
        if (status === "planned" || last?.done || last?.at !== at) continue;
      }
      add(records, page.id, at);
      for (const c of combatants) if (c.element) add(mentions, c.element, at);
    }
  });

  const dates = order.sessions.map(sessionDate);
  /** The latest session played on or before a day. */
  const playedBy = (day: string) => {
    let best = -1;
    dates.forEach((date, at) => {
      if (date && date <= day && (best < 0 || date >= dates[best]!)) best = at;
    });
    return best;
  };
  for (const entry of elements) {
    if (entry.type !== "journal") continue;
    const { scope, date } = readJournal(entry);
    const at =
      scope.type === "session"
        ? positions.get(idKey(scope.id))
        : date
          ? playedBy(date)
          : undefined;
    if (at !== undefined && at >= 0) add(records, entry.id, at);
  }

  for (const page of elements) {
    const own = records.get(idKey(page.id));
    for (const link of page.links) {
      for (const at of own ?? []) add(mentions, link, at);
      for (const at of records.get(idKey(link)) ?? [])
        add(mentions, page.id, at);
    }
  }
  return {
    ...order,
    mentionsOf: (id) =>
      [...(mentions.get(idKey(id)) ?? [])].sort((a, b) => a - b),
  };
}
