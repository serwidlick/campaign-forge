/**
 * The rules behind "Prep next session". Everything is worked out from the
 * element list: frontmatter fields, and the ids each body links to. A name
 * typed into a beat is plain text, so it matches nothing here. No rule reads
 * further than the pages it names, and none of them write.
 */
import { readEncounter } from "@/features/encounters/encounter-model";
import { entriesFor } from "@/features/journal/journal-model";
import { readQuest } from "@/features/quests/quest-model";
import {
  latestPlayedSession,
  readSession,
  type Beat,
  type SessionStatus,
} from "@/features/sessions/session-model";
import { characterRoleOf, type ElementSummary } from "@/lib/types";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Ties always fall the same way, whatever order the list arrives in. */
function byName(a: ElementSummary, b: ElementSummary): number {
  return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1);
}

/** A session's play date, or null when it is not a plain YYYY-MM-DD. */
function dateOf(session: ElementSummary): string | null {
  const { date } = readSession(session);
  return date && ISO_DATE.test(date) ? date : null;
}

/** In play order: numbered first, then dated, then by name. */
function byPlayOrder(a: ElementSummary, b: ElementSummary): number {
  const an = readSession(a).number ?? Infinity;
  const bn = readSession(b).number ?? Infinity;
  if (an !== bn) return an < bn ? -1 : 1;
  const ad = dateOf(a) ?? "9999";
  const bd = dateOf(b) ?? "9999";
  if (ad !== bd) return ad < bd ? -1 : 1;
  return byName(a, b);
}

/** The sessions each menu offers, in play order. */
export function sessionsWithStatus(
  elements: ElementSummary[],
  status: SessionStatus,
): ElementSummary[] {
  return elements
    .filter((e) => e.type === "session" && readSession(e).status === status)
    .sort(byPlayOrder);
}

/**
 * The planned session with the lowest number above the last one's, else the
 * one with the earliest date from today onwards.
 */
export function nextPlannedSession(
  elements: ElementSummary[],
  last: ElementSummary | null,
  today: string,
): ElementSummary | null {
  const planned = sessionsWithStatus(elements, "planned");
  // Before the first session is played, any number is above the last one's.
  const after = last ? readSession(last).number : -Infinity;
  if (after !== null) {
    const numbered = planned.find((e) => {
      const { number } = readSession(e);
      return number !== null && number > after;
    });
    if (numbered) return numbered;
  }
  return (
    planned
      .filter((e) => (dateOf(e) ?? "") >= today)
      .sort(
        (a, b) => dateOf(a)!.localeCompare(dateOf(b)!) || byPlayOrder(a, b),
      )[0] ?? null
  );
}

/** Session ids the GM picked; null follows the rule. */
export interface PrepChoice {
  last: string | null;
  next: string | null;
}

export const AUTO_PREP: PrepChoice = { last: null, next: null };

/** The two sessions the page is about; a choice that is gone falls back. */
export function prepSessions(
  elements: ElementSummary[],
  choice: PrepChoice,
  today: string,
): { last: ElementSummary | null; next: ElementSummary | null } {
  const pick = (id: string | null, status: SessionStatus) =>
    sessionsWithStatus(elements, status).find((e) => e.id === id);
  const last = pick(choice.last, "played") ?? latestPlayedSession(elements);
  const next =
    pick(choice.next, "planned") ?? nextPlannedSession(elements, last, today);
  return { last, next };
}

/** "#13", or the name of a session without a number. */
export function sessionTag(session: ElementSummary): string {
  const { number } = readSession(session);
  return number === null ? `“${session.name}”` : `#${number}`;
}

export function unfinishedBeats(session: ElementSummary | null): Beat[] {
  return session ? readSession(session).beats.filter((b) => !b.done) : [];
}

export function encounterOf(
  elements: ElementSummary[],
  beat: Beat,
): ElementSummary | null {
  return (
    elements.find((e) => e.type === "encounter" && e.id === beat.encounterId) ??
    null
  );
}

function arcOf(
  elements: ElementSummary[],
  session: ElementSummary | null,
): ElementSummary | null {
  const id = session && readSession(session).arc;
  return elements.find((e) => e.type === "arc" && e.id === id) ?? null;
}

export function journalsOf(
  elements: ElementSummary[],
  session: ElementSummary | null,
): ElementSummary[] {
  return session
    ? entriesFor(elements, { type: "session", id: session.id })
    : [];
}

/** How a page is named inside a reason. */
function pageLabel(page: ElementSummary): string {
  switch (page.type) {
    case "session":
      return sessionTag(page);
    case "journal":
      return `the journal entry “${page.name}”`;
    case "arc":
      return `the arc “${page.name}”`;
    case "quest":
      return `the quest “${page.name}”`;
    default:
      return `“${page.name}”`;
  }
}

function listed(items: string[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function linkedFrom(pages: ElementSummary[]): string {
  return `Linked from ${listed(pages.map(pageLabel))}`;
}

function linking(
  pages: (ElementSummary | null)[],
  target: ElementSummary,
): ElementSummary[] {
  return pages.filter(
    (p): p is ElementSummary => p !== null && p.links.includes(target.id),
  );
}

export interface QuestInPlay {
  quest: ElementSummary;
  reason: string;
}

/**
 * Open quests linked from either session, their journal entries or their arcs,
 * by name.
 */
export function questsInPlay(
  elements: ElementSummary[],
  last: ElementSummary | null,
  next: ElementSummary | null,
): QuestInPlay[] {
  const pages = [
    last,
    ...journalsOf(elements, last),
    next,
    ...journalsOf(elements, next),
    ...new Set([arcOf(elements, last), arcOf(elements, next)]),
  ];
  return elements
    .filter((e) => e.type === "quest" && readQuest(e).open)
    .sort(byName)
    .flatMap((quest) => {
      const from = linking(pages, quest);
      return from.length ? [{ quest, reason: linkedFrom(from) }] : [];
    });
}

export interface OpenQuest {
  quest: ElementSummary;
  /** Null when nothing in recent play links to it. */
  reason: string | null;
}

/** Every quest that is not complete or dropped: those in play, then the
 *  rest by name. */
export function openQuests(
  elements: ElementSummary[],
  last: ElementSummary | null,
  next: ElementSummary | null,
): OpenQuest[] {
  const linked = questsInPlay(elements, last, next);
  const ids = new Set(linked.map((q) => q.quest.id));
  const others = elements
    .filter((e) => e.type === "quest" && readQuest(e).open && !ids.has(e.id))
    .sort(byName)
    .map((quest) => ({ quest, reason: null }));
  return [...linked, ...others];
}

export interface CharacterReason {
  /** 1 is the strongest; the numbering is the order reasons are shown in. */
  rule: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
}

export interface LikelyCharacter {
  character: ElementSummary;
  reasons: CharacterReason[];
}

/**
 * NPCs who may appear, each with every reason that holds. Player characters
 * are always at the table, so they are left out.
 */
export function likelyCharacters(
  elements: ElementSummary[],
  last: ElementSummary | null,
  next: ElementSummary | null,
): LikelyCharacter[] {
  // The encounters on a session's unfinished beats, and who fights in them.
  const fights = (session: ElementSummary | null) =>
    [
      ...new Set(unfinishedBeats(session).map((b) => encounterOf(elements, b))),
    ].flatMap((encounter) =>
      encounter
        ? [
            {
              name: `“${encounter.name}”`,
              ids: new Set(
                readEncounter(encounter).combatants.map((c) => c.element),
              ),
            },
          ]
        : [],
    );
  const nextFights = fights(next);
  const lastFights = fights(last);
  const recent = [last, ...journalsOf(elements, last)];
  const quests = questsInPlay(elements, last, next).map((q) => q.quest);
  const nextArc = arcOf(elements, next);

  const reasonsFor = (npc: ElementSummary): CharacterReason[] => {
    const out: CharacterReason[] = [];
    const fighting = (
      rule: 1 | 3,
      list: typeof nextFights,
      session: ElementSummary | null,
      how: string,
    ) => {
      const names = list.filter((f) => f.ids.has(npc.id)).map((f) => f.name);
      if (session && names.length)
        out.push({
          rule,
          text: `In the encounter${names.length > 1 ? "s" : ""} ${listed(names)}, ${how} ${sessionTag(session)}`,
        });
    };
    const linked = (rule: 2 | 4 | 5 | 6, pages: (ElementSummary | null)[]) => {
      const from = linking(pages, npc);
      if (from.length) out.push({ rule, text: linkedFrom(from) });
    };
    fighting(1, nextFights, next, "planned for");
    linked(2, [next]);
    fighting(3, lastFights, last, "unfinished in");
    linked(4, recent);
    linked(5, quests);
    linked(6, [nextArc]);
    return out;
  };

  return elements
    .filter((e) => e.type === "character" && characterRoleOf(e) === "npc")
    .map((character) => ({ character, reasons: reasonsFor(character) }))
    .filter((c) => c.reasons.length > 0)
    .sort(
      (a, b) =>
        a.reasons[0]!.rule - b.reasons[0]!.rule ||
        b.reasons.length - a.reasons.length ||
        byName(a.character, b.character),
    );
}
