/**
 * The rules behind "Loose ends", and what the GM has dismissed from it.
 * Results are worked out from the element list each time and never saved;
 * dismissals and the chosen number of sessions live in `campaign.json` under
 * `looseEnds`.
 */
import { SECRET } from "@/features/secrets/secret-model";
import { THEORY_KIND } from "@/features/theories/theory-model";
import { readClocks } from "@/features/factions/clock-model";
import {
  byName,
  playRecord,
  sessionDate,
} from "@/features/sessions/play-record";
import { readWorldDate } from "@/features/timeline/calendar-model";
import { idKey, referencesOf } from "@/lib/references";
import {
  characterRoleOf,
  elementLabel,
  RANDOM_TABLE_KIND,
  type ElementSummary,
  type SearchHit,
} from "@/lib/types";

export const RULES = ["quiet-quest", "seen-once", "unlinked"] as const;
export type Rule = (typeof RULES)[number];

export const DEFAULT_SESSIONS = 3;
export const MAX_SESSIONS = 10;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---- Settings ---------------------------------------------------------------

export interface Dismissal {
  /** The page's id as an `idKey`. */
  id: string;
  /** What the page was called; only a label, never matched. */
  name: string | null;
  on: string | null;
  /** The last session that mentioned the page then. Unused by `unlinked`. */
  lastSession: string | null;
}

export interface LooseEndsSettings {
  sessions: number;
  dismissed: Record<Rule, Map<string, Dismissal>>;
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asLabel(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** Damage is skipped entry by entry, so it can only show more results. */
export function readLooseEnds(raw: unknown): LooseEndsSettings {
  const settings = asObject(raw);
  const { sessions } = settings;
  const saved = asObject(settings.dismissed);
  const read = (rule: Rule) => {
    const out = new Map<string, Dismissal>();
    for (const [id, value] of Object.entries(asObject(saved[rule]))) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const { name, on, lastSession } = value as Record<string, unknown>;
      // Without a readable last session there is no telling when it ends.
      if (
        rule !== "unlinked" &&
        lastSession !== null &&
        asLabel(lastSession) === null
      )
        continue;
      out.set(idKey(id), {
        id: idKey(id),
        name: asLabel(name),
        on: typeof on === "string" && ISO_DATE.test(on) ? on : null,
        lastSession: asLabel(lastSession),
      });
    }
    return out;
  };
  return {
    sessions:
      Number.isInteger(sessions) &&
      (sessions as number) >= 1 &&
      (sessions as number) <= MAX_SESSIONS
        ? (sessions as number)
        : DEFAULT_SESSIONS,
    dismissed: {
      "quiet-quest": read("quiet-quest"),
      "seen-once": read("seen-once"),
      unlinked: read("unlinked"),
    },
  };
}

// Each edit starts from the raw value and touches one thing in it. Rules and
// keys written by another version of the app stay as they are.

export function withSessions(raw: unknown, sessions: number) {
  return { ...asObject(raw), sessions };
}

function withRule(
  raw: unknown,
  rule: Rule,
  id: string,
  entry: Record<string, unknown> | null,
) {
  const settings = asObject(raw);
  const dismissed = asObject(settings.dismissed);
  const kept = Object.entries(asObject(dismissed[rule])).filter(
    ([key]) => idKey(key) !== idKey(id),
  );
  if (entry) kept.push([id, entry]);
  return {
    ...settings,
    dismissed: { ...dismissed, [rule]: Object.fromEntries(kept) },
  };
}

export function withDismissal(
  raw: unknown,
  result: Pick<LooseEnd, "rule" | "page" | "last">,
  on: string,
) {
  const { rule, page, last } = result;
  return withRule(raw, rule, page.id, {
    name: page.name,
    on,
    ...(rule === "unlinked" ? {} : { lastSession: last?.id ?? null }),
  });
}

export function withoutDismissal(raw: unknown, rule: Rule, id: string) {
  return withRule(raw, rule, id, null);
}

// ---- The rules --------------------------------------------------------------

export interface LooseEnd {
  rule: Rule;
  page: ElementSummary;
  /** The last played session that mentions the page. Null for `unlinked`. */
  last: ElementSummary | null;
  /** How many other pages it links to; only counted for `unlinked`. */
  linksTo: number;
}

export interface DismissedEnd extends Dismissal {
  rule: Rule;
  /** The page, unless it has been deleted. */
  page: ElementSummary | null;
  /** The page has a different last mention now, so it may be listed again. */
  lapsed: boolean;
}

export interface LooseEndsReport {
  /** Played sessions that have a place in the play order. */
  played: number;
  /** Played sessions with neither a number nor a date. */
  unplaced: number;
  /** Enough sessions are played for the two rules that count them. */
  started: boolean;
  /** The oldest recent session when it has no date to compare a page with. */
  undated: ElementSummary | null;
  results: Record<Rule, LooseEnd[]>;
  dismissed: DismissedEnd[];
}

/** The day a page was made, on this computer's calendar like session dates. */
function dayCreated(page: ElementSummary): string | null {
  const at = new Date(page.createdAt);
  if (Number.isNaN(at.getTime())) return null;
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

const OVER = new Set(["complete", "dropped"]);

/** Kinds that are records of their own, which nothing needs to point at.
 *  Links to a secret are never shown to players, and the theory board is
 *  theirs. */
const STAND_ALONE = new Set([
  "arc",
  "session",
  "journal",
  "note",
  RANDOM_TABLE_KIND,
  SECRET,
  THEORY_KIND,
]);

function standsAlone(page: ElementSummary): boolean {
  return (
    STAND_ALONE.has(page.type) ||
    (page.type === "character" && characterRoleOf(page) === "pc") ||
    (page.type === "event" && readWorldDate(page.when) !== null)
  );
}

/**
 * The whole report. `inUse` are the ids saved scenes and the party stash
 * use, when they could be read; `clocks` is the campaign's setting as stored.
 */
export function looseEnds(
  elements: ElementSummary[],
  settings: LooseEndsSettings,
  inUse: Iterable<string> = [],
  clocks: unknown = undefined,
): LooseEndsReport {
  const { sessions, unplaced, mentionsOf } = playRecord(elements);
  const firstRecent = sessions.length - settings.sessions;
  const started = firstRecent >= 0;
  const oldest = started ? sessions[firstRecent]! : null;
  const oldestDate = oldest && sessionDate(oldest);
  const lastMention = (id: string) => mentionsOf(id).at(-1) ?? -1;

  const quiet: ElementSummary[] = [];
  const seenOnce: ElementSummary[] = [];
  if (started) {
    for (const page of elements) {
      if (page.type === "quest") {
        if (typeof page.status === "string" && OVER.has(page.status)) continue;
        if (lastMention(page.id) >= firstRecent) continue;
        const made = dayCreated(page);
        if (oldestDate && made && made >= oldestDate) continue;
        quiet.push(page);
      } else if (page.type === "character" && characterRoleOf(page) === "npc") {
        const mentions = mentionsOf(page.id);
        if (mentions.length === 1 && mentions[0]! < firstRecent)
          seenOnce.push(page);
      }
    }
  }

  const byId = new Map(elements.map((e) => [idKey(e.id), e]));
  const referred = new Set(Array.from(inUse, idKey));
  for (const { owner } of readClocks(clocks).clocks)
    referred.add(idKey(owner.id));
  for (const page of elements) {
    for (const id of referencesOf(page))
      if (id !== idKey(page.id)) referred.add(id);
  }

  const byLastMention = (a: ElementSummary, b: ElementSummary) =>
    lastMention(a.id) - lastMention(b.id) || byName(a, b);
  const mentioned =
    (rule: Rule) =>
    (page: ElementSummary): LooseEnd => ({
      rule,
      page,
      last: sessions[lastMention(page.id)] ?? null,
      linksTo: 0,
    });
  const found: Record<Rule, LooseEnd[]> = {
    "quiet-quest": quiet.sort(byLastMention).map(mentioned("quiet-quest")),
    "seen-once": seenOnce.sort(byLastMention).map(mentioned("seen-once")),
    unlinked: elements
      .filter((e) => !referred.has(idKey(e.id)) && !standsAlone(e))
      .sort(
        (a, b) =>
          elementLabel(a).localeCompare(elementLabel(b)) || byName(a, b),
      )
      .map((page) => ({
        rule: "unlinked",
        page,
        last: null,
        linksTo: new Set(
          page.links
            .map(idKey)
            .filter((id) => id !== idKey(page.id) && byId.has(id)),
        ).size,
      })),
  };

  /** A dismissal holds while the page's last mention is the same one. */
  const holds = (rule: Rule, d: Dismissal) => {
    if (rule === "unlinked") return true;
    const last = sessions[lastMention(d.id)];
    return (
      (last ? idKey(last.id) : null) === (d.lastSession && idKey(d.lastSession))
    );
  };
  const shown = (rule: Rule) =>
    found[rule].filter(({ page }) => {
      const d = settings.dismissed[rule].get(idKey(page.id));
      return !d || !holds(rule, d);
    });

  return {
    played: sessions.length,
    unplaced,
    started,
    undated: oldestDate ? null : oldest,
    results: {
      "quiet-quest": shown("quiet-quest"),
      "seen-once": shown("seen-once"),
      unlinked: shown("unlinked"),
    },
    dismissed: RULES.flatMap((rule) =>
      [...settings.dismissed[rule].values()].map((d) => {
        const page = byId.get(d.id) ?? null;
        return { ...d, rule, page, lapsed: !!page && !holds(rule, d) };
      }),
    ).sort(
      (a, b) =>
        (b.on ?? "").localeCompare(a.on ?? "") ||
        (a.page?.name ?? a.name ?? "").localeCompare(
          b.page?.name ?? b.name ?? "",
        ),
    ),
  };
}

// ---- Names typed without a link --------------------------------------------

/**
 * Hits whose text has the name but no link to the page. A page that links to
 * it is left out: the rules have already counted that one.
 */
export function unlinkedMentions(
  hits: SearchHit[],
  page: ElementSummary,
  elements: ElementSummary[],
): { page: ElementSummary; snippet: string }[] {
  const name = page.name.trim().toLowerCase();
  const byId = new Map(elements.map((e) => [e.id, e]));
  return hits.flatMap((hit) => {
    const found = byId.get(hit.id);
    if (
      !found ||
      idKey(found.id) === idKey(page.id) ||
      found.links.some((id) => idKey(id) === idKey(page.id)) ||
      // The search also matches names and tags; the excerpt shows the text.
      !hit.snippet.toLowerCase().includes(name)
    )
      return [];
    return [{ page: found, snippet: hit.snippet }];
  });
}
