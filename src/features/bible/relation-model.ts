/**
 * Relations between pages: "sister of", "secretly serves".
 *
 * A relation is a row in the `relations` list of one page's frontmatter. It
 * names the other page by ID and holds both wordings, so nothing is written
 * to the target. Everything here is pure and works on the loaded pages.
 *
 * `src-tauri/src/table/share/relations.rs` decides which rows players get by
 * the same reading rules. Change both together.
 */
import { published } from "@/features/map/fog-model";
import { audienceOf } from "@/features/table/players-model";
import type { ElementSummary, TrashedElement } from "@/lib/types";

export const LABEL_CHARS = 80;

/** A page as far as relations care. `Element` and `ElementSummary` fit. */
export type RelationPage = Record<string, unknown> & {
  id: string;
  name: string;
  type: string;
};

export interface Relation {
  /** Place in the page's list, malformed rows included. */
  index: number;
  /** The row as stored, with every key the app does not know. */
  raw: Record<string, unknown>;
  element: string;
  label: string;
  /** How the target relates to the source; null when it was not given. */
  inverse: string | null;
  shared: boolean;
}

export interface RelationList {
  rows: Relation[];
  /** Rows kept on disk that the app cannot read. */
  unreadable: number;
  /** False when `relations` is not a list, so adding a row would lose it. */
  writable: boolean;
}

/** One line of up to 80 characters, or null. */
export function readLabel(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{Cc}\u2028\u2029]/u.test(value))
    return null;
  const text = value.trim();
  return text && [...text].length <= LABEL_CHARS ? text : null;
}

function readRow(raw: unknown, index: number): Relation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const label = readLabel(row.label);
  if (typeof row.element !== "string" || !row.element.trim() || !label)
    return null;
  const blank =
    row.inverse === undefined ||
    row.inverse === null ||
    (typeof row.inverse === "string" &&
      !/\p{Cc}/u.test(row.inverse) &&
      !row.inverse.trim());
  const inverse = blank ? null : readLabel(row.inverse);
  if (!blank && !inverse) return null;
  return {
    index,
    raw: row,
    element: row.element,
    label,
    inverse,
    shared: row.shared === true,
  };
}

export function readRelations(page: Record<string, unknown>): RelationList {
  const value = page.relations;
  if (value === undefined || value === null)
    return { rows: [], unreadable: 0, writable: true };
  if (!Array.isArray(value))
    return { rows: [], unreadable: 1, writable: false };
  const rows = value
    .map(readRow)
    .filter((row): row is Relation => row !== null);
  return { rows, unreadable: value.length - rows.length, writable: true };
}

// ---- Both directions ---------------------------------------------------------

export interface IncomingRelation<P = ElementSummary> {
  source: P;
  relation: Relation;
}

/** Relations other pages have with this one, in the order of `pages`. */
export function incomingRelations<P extends RelationPage>(
  pages: readonly P[],
  id: string,
): IncomingRelation<P>[] {
  return pages.flatMap((source) =>
    source.id === id
      ? []
      : readRelations(source)
          .rows.filter((relation) => relation.element === id)
          .map((relation) => ({ source, relation })),
  );
}

/** "Ivel · sister of · Dara", from whichever end is being read. */
export function sentence(from: string, label: string, to: string): string {
  return `${from} · ${label} · ${to}`;
}

/** What the target page says. Without an inverse, the original direction:
 *  the app never guesses the other wording. */
export function inverseSentence(
  relation: Pick<Relation, "label" | "inverse">,
  source: string,
  target: string,
): string {
  return relation.inverse
    ? sentence(target, relation.inverse, source)
    : sentence(source, relation.label, target);
}

// ---- The other page ----------------------------------------------------------

export type RelationTarget<P = ElementSummary> =
  | { state: "open"; page: P }
  | { state: "deleted"; name: string }
  | { state: "missing" }
  | { state: "self" };

export function relationTarget<P extends RelationPage>(
  relation: Pick<Relation, "element">,
  sourceId: string,
  pages: ReadonlyMap<string, P>,
  trash: readonly Pick<TrashedElement, "id" | "name">[],
): RelationTarget<P> {
  if (relation.element === sourceId) return { state: "self" };
  const page = pages.get(relation.element);
  if (page) return { state: "open", page };
  const deleted = trash.find((item) => item.id === relation.element);
  return deleted
    ? { state: "deleted", name: deleted.name }
    : { state: "missing" };
}

// ---- Sharing -----------------------------------------------------------------

const GM_ONLY = ["secret", "theory"];

/** Pages ordinary sharing refuses, as `gm_only` in `share.rs`. */
function gmOnly(page: RelationPage): boolean {
  return GM_ONLY.some(
    (name) => page.type.trim().toLowerCase() === name || name in page,
  );
}

type Reach = "everyone" | "author" | "nobody" | string[];

/** Who can open a page. The host decides; this only explains its answer. */
function reach(page: RelationPage): Reach {
  const audience = audienceOf(page);
  if (!gmOnly(page) && published(page) && audience !== null)
    return audience.length ? audience : "everyone";
  return page.type === "note" && typeof page.author === "string"
    ? "author"
    : "nobody";
}

/**
 * Why a row the GM shared does not reach everyone, in their words, or null
 * when it does. A row that is not shared needs no reason. `open` is the end
 * the GM is looking at, which the text calls "this page".
 */
export function heldBack(
  relation: Relation,
  source: RelationPage,
  target: RelationTarget<RelationPage>,
  open: "source" | "target" = "source",
): string | null {
  if (!relation.shared) return null;
  const audience = relation.raw.audience;
  if (
    audience !== undefined &&
    !(Array.isArray(audience) && audience.length === 0)
  )
    return "Shared, but limited to named players, which relations do not support. Nobody receives it.";
  if ("fog" in source)
    return "Shared, but players receive no relations from a map with fog of war.";
  if (target.state === "self")
    return "Shared, but a page cannot relate to itself.";
  if (target.state === "deleted")
    return `Shared, but ${target.name} is deleted.`;
  if (target.state === "missing") return "Shared, but its page is missing.";
  const from = reach(source);
  const to = reach(target.page);
  const other = (page: RelationPage) => `${page.name}’s page`;
  const first = open === "source" ? "this page" : other(source);
  const second = open === "target" ? "this page" : other(target.page);
  const ends = [
    [from, first],
    [to, second],
  ] as const;
  const hidden = ends.find(([who]) => who === "nobody");
  if (hidden) return `Shared, but ${hidden[1]} is private.`;
  const note = ends.find(([who]) => who === "author");
  if (note)
    return `Shared, but ${note[1]} is a private note. Only its author can receive this.`;
  if (!Array.isArray(from) && !Array.isArray(to)) return null;
  if (
    Array.isArray(from) &&
    Array.isArray(to) &&
    !from.some((id) => to.includes(id))
  )
    return "Shared, but no player can open both pages.";
  return "Only players who can open both pages receive this.";
}

// ---- Editing -----------------------------------------------------------------

export interface RelationDraft {
  element: string;
  label: string;
  inverse: string;
  shared: boolean;
}

/** What stops the draft from being saved, or null. */
export function draftProblem(
  draft: RelationDraft,
  sourceId: string,
): string | null {
  if (!draft.label.trim()) return "Say how the pages are related.";
  if (
    !readLabel(draft.label) ||
    (draft.inverse.trim() && !readLabel(draft.inverse))
  )
    return `Use one line of up to ${LABEL_CHARS} characters for each wording.`;
  if (!draft.element) return "Choose a page.";
  if (draft.element === sourceId) return "A page cannot relate to itself.";
  return null;
}

/**
 * The page's list with the draft written into it: into `editing`'s row, or
 * as a new one. Other rows and unknown keys are returned as they were. Null
 * when the row being edited is no longer there as it was opened.
 */
export function writeRelation(
  value: unknown,
  draft: RelationDraft,
  editing: Relation | null,
  newId: () => string = () => crypto.randomUUID(),
): unknown[] | null {
  if (value !== undefined && value !== null && !Array.isArray(value))
    return null;
  const rows: unknown[] = [...((value as unknown[] | null | undefined) ?? [])];
  const at = editing ? findRow(rows, editing) : rows.length;
  if (at < 0) return null;
  const row: Record<string, unknown> = { ...editing?.raw };
  const id = row.id;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    rows.some((other, i) => i !== at && rowId(other) === id)
  )
    row.id = newId();
  row.element = draft.element;
  row.label = draft.label.trim();
  if (draft.inverse.trim()) row.inverse = draft.inverse.trim();
  else delete row.inverse;
  if (draft.shared) row.shared = true;
  else delete row.shared;
  rows[at] = row;
  return rows;
}

/** The list without one row, or undefined (no key) after the last one. */
export function removeRelation(
  value: unknown,
  removing: Relation,
): { relations: unknown[] | undefined } | null {
  if (!Array.isArray(value)) return null;
  const at = findRow(value, removing);
  if (at < 0) return null;
  const rows = value.filter((_, i) => i !== at);
  return { relations: rows.length ? rows : undefined };
}

function findRow(rows: readonly unknown[], relation: Relation): number {
  const same = JSON.stringify(relation.raw);
  if (JSON.stringify(rows[relation.index]) === same) return relation.index;
  return rows.findIndex((row) => JSON.stringify(row) === same);
}

function rowId(row: unknown): string | null {
  const id = (row as { id?: unknown } | null)?.id;
  return typeof id === "string" && id.trim() ? id : null;
}

/** Whether these two pages already have a relation that reads the same. */
export function alreadyRelated(
  draft: RelationDraft,
  source: RelationPage,
  target: RelationPage | undefined,
  editing: Relation | null,
): boolean {
  const same = (a: string | null) =>
    a !== null && a.toLowerCase() === draft.label.trim().toLowerCase();
  return (
    readRelations(source).rows.some(
      (row) =>
        row.index !== editing?.index &&
        row.element === draft.element &&
        same(row.label),
    ) ||
    (!!target &&
      readRelations(target).rows.some(
        (row) => row.element === source.id && same(row.inverse),
      ))
  );
}

// ---- Suggested wording -------------------------------------------------------

export interface LabelPair {
  label: string;
  inverse: string;
}

const PAIRS: [string, string][] = [
  ["parent of", "child of"],
  ["serves", "served by"],
  ["member of", "has member"],
  ["owes money to", "is owed money by"],
  ["owns", "owned by"],
];
const SAME_BOTH_WAYS = ["sibling of", "married to", "ally of", "enemy of"];

export const BUILT_IN_PAIRS: readonly LabelPair[] = [
  ...PAIRS.flatMap(([a, b]) => [
    { label: a, inverse: b },
    { label: b, inverse: a },
  ]),
  ...SAME_BOTH_WAYS.map((label) => ({ label, inverse: label })),
];

/**
 * Wordings to offer: the campaign's own first, most used first, then the
 * built-in ones. Each label appears once, with its most used other half.
 */
export function suggestedPairs(
  pages: readonly Record<string, unknown>[],
): LabelPair[] {
  const used = new Map<string, LabelPair & { count: number }>();
  const add = (label: string, inverse: string) => {
    const key = JSON.stringify([label.toLowerCase(), inverse.toLowerCase()]);
    const pair = used.get(key);
    if (pair) pair.count++;
    else used.set(key, { label, inverse, count: 1 });
  };
  for (const page of pages) {
    for (const { label, inverse } of readRelations(page).rows) {
      if (!inverse) continue;
      add(label, inverse);
      if (inverse.toLowerCase() !== label.toLowerCase()) add(inverse, label);
    }
  }
  const ranked = [...used.values()].sort((a, b) => b.count - a.count);
  const seen = new Set<string>();
  return [...ranked, ...BUILT_IN_PAIRS]
    .filter(({ label }) => {
      const key = label.toLowerCase();
      return !seen.has(key) && !!seen.add(key);
    })
    .map(({ label, inverse }) => ({ label, inverse }));
}

/** Whether any page already holds the field, readable or not. */
export function hasRelations(pages: readonly Record<string, unknown>[]) {
  return pages.some((page) => Array.isArray(page.relations));
}

// ---- Two edits of one list ---------------------------------------------------

/**
 * Replays this device's edits on the list as it now is on disk. `base` is the
 * list they started from. Rows are matched by ID, so an edit whose answer was
 * lost is found again instead of added twice, and a row another GM added
 * stays. A row changed on both sides takes this device's wording and sharing
 * together: mixing them could share words nobody ticked.
 */
export function mergeRelations(
  base: unknown,
  mine: unknown,
  theirs: unknown,
): unknown {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  if (same(mine, base) || same(mine, theirs)) return theirs;
  if (same(theirs, base)) return mine;
  const list = (value: unknown) =>
    value === undefined || value === null
      ? []
      : Array.isArray(value)
        ? value
        : null;
  const [was, own, other] = [list(base), list(mine), list(theirs)];
  // A field that is not a list came from outside the app. Leave it alone.
  if (!was || !own || !other) return theirs;
  const wasByKey = keyed(was);
  const ownByKey = keyed(own);
  const otherByKey = keyed(other);
  const rows: unknown[] = [];
  for (const [key, row] of otherByKey) {
    const before = wasByKey.get(key);
    const edit = ownByKey.get(key);
    if (edit === undefined) {
      // Removed here. Keep it if the other side changed it meanwhile.
      if (before === undefined || !same(before, row)) rows.push(row);
    } else if (same(edit, before)) rows.push(row);
    else rows.push(mergeRow(before, edit, row));
  }
  for (const [key, row] of ownByKey) {
    if (otherByKey.has(key)) continue;
    // Added here, or edited here after the other side removed it.
    if (!wasByKey.has(key) || !same(wasByKey.get(key), row)) rows.push(row);
  }
  return rows.length ? rows : undefined;
}

const OWN_KEYS = ["id", "element", "label", "inverse", "shared", "audience"];

function mergeRow(before: unknown, mine: unknown, theirs: unknown): unknown {
  if (!rowId(mine) || !rowId(theirs)) return mine;
  const was = (before ?? {}) as Record<string, unknown>;
  const own = mine as Record<string, unknown>;
  const other = theirs as Record<string, unknown>;
  const row = { ...own };
  for (const key of Object.keys(other)) {
    if (OWN_KEYS.includes(key)) continue;
    if (JSON.stringify(own[key]) === JSON.stringify(was[key]))
      row[key] = other[key];
  }
  return row;
}

/** Rows by ID; one without its own ID is known by its content and place
 *  among equals. */
function keyed(rows: readonly unknown[]): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const row of rows) {
    const name = rowId(row) ?? "?" + JSON.stringify(row);
    let key = name;
    for (let n = 2; out.has(key); n++) key = `${name}#${n}`;
    out.set(key, row);
  }
  return out;
}

// ---- Players -----------------------------------------------------------------

export interface PlayerRelation<P> {
  /** The words, read from the page being looked at. */
  text: string;
  /** Without an inverse the sentence starts with the other page. */
  otherFirst: boolean;
  page: P;
}

/**
 * What a player's app shows on one page: the rows the host sent with it, and
 * those sent with the other pages they can open. Both ends come from the same
 * list, so a withdrawn page takes its relations with it.
 */
export function playerRelations<P extends RelationPage>(
  pages: readonly P[],
  id: string,
): PlayerRelation<P>[] {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const own = byId.get(id);
  if (!own) return [];
  const out: PlayerRelation<P>[] = [];
  for (const row of readRelations(own).rows) {
    const page = byId.get(row.element);
    if (page && page.id !== id)
      out.push({ text: row.label, otherFirst: false, page });
  }
  for (const { source, relation } of incomingRelations(pages, id)) {
    out.push({
      text: relation.inverse ?? relation.label,
      otherFirst: !relation.inverse,
      page: source,
    });
  }
  return out;
}
