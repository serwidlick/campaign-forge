/**
 * The GM's side of a secret, read from the `secret` field of its page: the
 * title for players, the ways to find it and who has learned it. Rust owns
 * every write (`src-tauri/src/storage/secrets.rs`) and decides what players
 * get (`table/share/secrets.rs`); nothing here grants anything.
 */
import {
  bySessionNumber,
  readSession,
} from "@/features/sessions/session-model";
import { isGm } from "@/features/table/players-model";
import type { ElementSummary, Learners, PlayerRecord } from "@/lib/types";

export const SECRET = "secret";

type Page = Record<string, unknown>;

/** One page the party could learn it from. */
export interface SecretSource {
  id: string;
  element: string;
  note: string;
  /** The witness died, the ledger burned. */
  closed: boolean;
}

export interface LearnedEntry {
  id: string;
  /** Null when the file names nobody we can make out. It covers no one. */
  by: Learners | null;
  session: string | null;
  via: string | null;
  at: string;
  /** Players named here can open it. Otherwise only the GM knows. */
  sent: boolean;
}

export interface SecretRecord {
  title: string;
  sources: SecretSource[];
  learned: LearnedEntry[];
  /** False for a record from a newer version, which stays as it is. */
  readable: boolean;
}

export const isSecret = (e: Page) => e.type === SECRET;

/** A page of any kind that still carries the record stays private. */
export const holdsSecret = (e: Page) => isSecret(e) || e[SECRET] !== undefined;

const object = (v: unknown): Page | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Page) : null;
const text = (v: unknown) => (typeof v === "string" ? v : "");
const rows = (v: unknown): Page[] =>
  Array.isArray(v)
    ? v.map(object).filter((row): row is Page => !!row && !!text(row.id))
    : [];

/** The same rule as `By::read` in Rust: one bad id and it names nobody. */
function readBy(value: unknown): Learners | null {
  if (value === "party") return "party";
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.every(
    (id) =>
      typeof id === "string" && id && !/[\p{White_Space}\p{Cc}]/u.test(id),
  )
    ? value
    : null;
}

export function readSecret(e: Page): SecretRecord {
  const raw = object(e[SECRET]);
  const empty = !raw || Object.keys(raw).length === 0;
  const readable = empty ? e[SECRET] === undefined || !!raw : raw.version === 1;
  if (!raw || !readable)
    return { title: "", sources: [], learned: [], readable };
  return {
    readable,
    title: text(raw.title),
    sources: rows(raw.sources).map((row) => ({
      id: text(row.id),
      element: text(row.element),
      note: text(row.note),
      closed: row.closed === true,
    })),
    learned: rows(raw.learned).map((row) => ({
      id: text(row.id),
      by: readBy(row.by),
      session: text(row.session) || null,
      via: text(row.via) || null,
      at: text(row.at),
      sent: row.sent === true,
    })),
  };
}

export function covers(entry: LearnedEntry, player: string): boolean {
  return entry.by === "party" || !!entry.by?.includes(player);
}

/** Every secret whose record this version can read, by name. */
export function secretsOf(elements: ElementSummary[]): ElementSummary[] {
  return elements
    .filter((e) => isSecret(e) && readSecret(e).readable)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- The three questions of the Secrets view --------------------------------

/** Secrets this player has not learned; for null, that nobody has. */
export function notKnownYet(
  elements: ElementSummary[],
  player: string | null,
): ElementSummary[] {
  return secretsOf(elements).filter(
    (e) =>
      !readSecret(e).learned.some((entry) =>
        player === null ? entry.by !== null : covers(entry, player),
      ),
  );
}

/** Distinct pages, still there and still open, that can give a secret away. */
export function openWays(
  secret: ElementSummary,
  elements: ElementSummary[],
): string[] {
  const pages = new Set(elements.map((e) => e.id));
  return [
    ...new Set(
      readSecret(secret)
        .sources.filter((s) => !s.closed && pages.has(s.element))
        .map((s) => s.element),
    ),
  ];
}

/** Secrets nobody has learned that are one lost page away from never. */
export function fragile(
  elements: ElementSummary[],
): { secret: ElementSummary; ways: string[] }[] {
  return notKnownYet(elements, null)
    .map((secret) => ({ secret, ways: openWays(secret, elements) }))
    .filter(({ ways }) => ways.length < 2)
    .sort((a, b) => a.ways.length - b.ways.length);
}

export interface Discovery {
  secret: ElementSummary;
  entry: LearnedEntry;
}

export interface SessionDiscoveries {
  /** The id in the file; null for entries without a session. */
  id: string | null;
  /** Null when there is no session, or it was deleted. */
  session: ElementSummary | null;
  found: Discovery[];
}

/** Everything learned, the latest session first, then what has none. */
export function learnedBySession(
  elements: ElementSummary[],
): SessionDiscoveries[] {
  const groups = new Map<string | null, SessionDiscoveries>();
  for (const secret of secretsOf(elements)) {
    for (const entry of readSecret(secret).learned) {
      let group = groups.get(entry.session);
      if (!group) {
        const session = elements.find(
          (e) => e.id === entry.session && e.type === "session",
        );
        group = { id: entry.session, session: session ?? null, found: [] };
        groups.set(entry.session, group);
      }
      group.found.push({ secret, entry });
    }
  }
  const rank = (g: SessionDiscoveries) => (g.session ? 0 : g.id ? 1 : 2);
  return [...groups.values()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.session && b.session ? bySessionNumber(b.session, a.session) : 0),
  );
}

/** What was recorded but never sent, one line per secret. */
export function unsentSecrets(
  elements: ElementSummary[],
): { secret: ElementSummary; entries: LearnedEntry[] }[] {
  return secretsOf(elements)
    .map((secret) => ({ secret, entries: unsentEntries(secret) }))
    .filter(({ entries }) => entries.length > 0);
}

export function unsentEntries(secret: Page): LearnedEntry[] {
  return readSecret(secret).learned.filter((e) => !e.sent && e.by !== null);
}

/** Everyone these entries are about, as one request. */
export function peopleOf(entries: LearnedEntry[]): Learners {
  if (entries.some((e) => e.by === "party")) return "party";
  return [...new Set(entries.flatMap((e) => (e.by as string[] | null) ?? []))];
}

// ---- From the pages a secret can be learned from ----------------------------

export interface Reveal {
  secret: ElementSummary;
  source: SecretSource;
}

/** The secrets that can come out through any of these pages. */
export function revealsOf(
  elements: ElementSummary[],
  pages: Iterable<string>,
): Reveal[] {
  const wanted = new Set(pages);
  return secretsOf(elements).flatMap((secret) =>
    readSecret(secret)
      .sources.filter((source) => wanted.has(source.element))
      .map((source) => ({ secret, source })),
  );
}

/** The session play is most likely in: the planned one with the lowest
 *  number. */
export function likelySession(elements: ElementSummary[]): string | null {
  const planned = elements
    .filter((e) => e.type === "session" && readSession(e).status === "planned")
    .sort(bySessionNumber);
  return planned[0]?.id ?? null;
}

// ---- Words -------------------------------------------------------------------

/** The people a secret can be recorded for: the registry without its GMs. */
export function learnersIn(players: PlayerRecord[]): PlayerRecord[] {
  return players.filter((p) => !isGm(p));
}

export function whoLabel(by: Learners | null, players: PlayerRecord[]): string {
  if (by === "party") return "Everyone at the table";
  if (!by) return "Nobody (damaged entry)";
  return by
    .map((id) => players.find((p) => p.id === id)?.name ?? "Unknown player")
    .join(", ");
}

/** "Nobody knows", "Known to Mira", "Everyone knows". */
export function stateLabel(secret: Page, players: PlayerRecord[]): string {
  const { learned, readable } = readSecret(secret);
  if (!readable) return "Written by a newer version";
  const known = learned.filter((entry) => entry.by !== null);
  if (known.length === 0) return "Nobody knows";
  if (known.some((entry) => entry.by === "party")) return "Everyone knows";
  return `Known to ${whoLabel(peopleOf(known), players)}`;
}

/** Whether taking `id` away leaves its people without the page. Null when
 *  it was never sent, so nobody loses anything. */
export function stillCovered(secret: Page, id: string): boolean | null {
  const { learned } = readSecret(secret);
  const entry = learned.find((e) => e.id === id);
  if (!entry?.sent || !entry.by) return null;
  const rest = learned.filter((e) => e.id !== id && e.sent && e.by);
  if (rest.some((e) => e.by === "party")) return true;
  return (
    entry.by !== "party" &&
    entry.by.every((player) => rest.some((e) => covers(e, player)))
  );
}
