/**
 * Copying an unfinished beat into the next session. These rules work on beats
 * as they are stored, so a field this version does not know travels too.
 */
import type { ElementMeta } from "@/lib/types";

import { newBeatId, type Beat } from "./session-model";

type StoredBeat = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const isBeat = (v: unknown): v is StoredBeat => !!v && typeof v === "object";

/** Same title and encounter. */
function sameBeat(a: object, b: object): boolean {
  const x = a as StoredBeat;
  const y = b as StoredBeat;
  return (
    text(x.title) === text(y.title) &&
    text(x.encounterId) === text(y.encounterId)
  );
}

/**
 * Whether the next session already holds this beat. Notes only count when the
 * title and encounter cannot tell it apart from its own neighbours: a second
 * "Fight" must not pass for the first.
 */
export function isCarried(
  beat: object,
  neighbours: readonly unknown[],
  next: readonly unknown[],
): boolean {
  const alike = neighbours.filter((b) => isBeat(b) && sameBeat(b, beat));
  const byNotes = !text((beat as StoredBeat).title) || alike.length > 1;
  return next.some(
    (b) =>
      isBeat(b) &&
      sameBeat(b, beat) &&
      (!byNotes || text(b.notes) === text((beat as StoredBeat).notes)),
  );
}

/** Whether the id a beat was read with is in the file. One without an id is
 *  given a new one on every read. */
function hasStoredId(session: ElementMeta, beat: Beat): boolean {
  return storedBeats(session).some((b) => isBeat(b) && b.id === beat.id);
}

/** Names one beat of a session across reads. */
export function beatKey(session: ElementMeta, beat: Beat): string {
  return JSON.stringify(
    hasStoredId(session, beat)
      ? [session.id, beat.id]
      : [session.id, beat.title, beat.encounterId, beat.notes],
  );
}

/** A session's beats as stored. Throws rather than let an unreadable list be
 *  taken for an empty one and written over. */
export function storedBeats(session: ElementMeta): unknown[] {
  const { beats } = session;
  if (beats === undefined || beats === null) return [];
  if (!Array.isArray(beats))
    throw new Error(`The beats of “${session.name}” can’t be read.`);
  return beats;
}

/**
 * Find in the `latest` copy of a session the beat the GM saw in `seen`, with
 * whatever has been typed into it since. Undefined when it is gone or cannot
 * be told apart from another.
 */
export function findBeat(
  seen: ElementMeta,
  beat: Beat,
  latest: ElementMeta,
): StoredBeat | undefined {
  let found = storedBeats(latest).filter(isBeat);
  if (hasStoredId(seen, beat)) {
    found = found.filter((b) => b.id === beat.id);
    if (found.length < 2) return found[0];
  }
  found = found.filter((b) => sameBeat(b, beat));
  if (found.length < 2) return found[0];
  found = found.filter((b) => text(b.notes) === text(beat.notes));
  return found.find((b) => b.done !== true) ?? found[0];
}

/** `beats` with an unfinished copy of `beat` at the end. A session has one
 *  main encounter and one cliffhanger, so a second becomes an ordinary beat. */
export function withCopy(
  beats: readonly unknown[],
  beat: StoredBeat,
  id: string = newBeatId(),
): unknown[] {
  const { role } = beat;
  const taken =
    (role === "encounter" || role === "cliffhanger") &&
    beats.some((b) => isBeat(b) && b.role === role);
  return [
    ...beats,
    { ...beat, id, done: false, ...(taken ? { role: "beat" } : {}) },
  ];
}

export function hasBeatId(beats: readonly unknown[], id: string): boolean {
  return beats.some((b) => isBeat(b) && b.id === id);
}
