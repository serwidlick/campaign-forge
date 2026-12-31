import { rowId } from "@/lib/row-id";

/**
 * Encounters are ordinary elements (kind `encounter`). The fight itself, its
 * combatants, their order and whose turn it is, lives in frontmatter next to
 * `name` and `tags`; this module is the one place that knows those keys, how
 * to read them defensively, and how a turn advances.
 *
 * A combatant usually stands for a people element (a character, a creature)
 * and keeps a snapshot of its numbers from when it was added. Hit points are
 * tracked here, in the encounter, so the sheet is never rewritten by a fight.
 */
import { modifier, readSheet5e } from "@/features/templates/dnd5e-model";
import { readStatBlock5e } from "@/features/templates/dnd5e-statblock";
import { audienceOf } from "@/features/table/players-model";
import { randomInt } from "@/lib/dice.js";
import {
  characterRoleOf,
  ELEMENT_KINDS,
  type ElementSummary,
} from "@/lib/types";

export type EncounterStatus = "planned" | "running" | "done";

export interface Combatant {
  id: string;
  /** Id of the element this combatant stands for; null for a one-off. */
  element: string | null;
  name: string;
  /** Only explicit consent can put this combatant on a screen. */
  showOnScreen?: boolean;
  /** Optional TV alias. Never rename a combatant or its linked page. */
  screenName?: string;
  /** Optional restrictions preserved on imported or hand-edited rows. */
  hidden?: boolean;
  shared?: boolean;
  audience?: string[];
  initiative: number | null;
  /** Dexterity modifier from the sheet or stat block when it was added. */
  initiativeBonus: number | null;
  hp: number | null;
  hpMax: number | null;
  ac: number | null;
  conditions: string[];
  notes: string;
  /** Out of the fight (dead, fled, unconscious): skipped in the order. */
  down: boolean;
  /** Where its token stands on the battle map; absent while off the board. */
  pos?: Cell;
}

/** A grid cell on the battle map: column, then row, from the top left. */
export type Cell = [col: number, row: number];

/** The map the fight is played on. Its grid decides where tokens can stand. */
export interface Battle {
  /** Id of a map element. */
  map: string;
}

export function shownOnScreen(c: Combatant): boolean {
  if (c.screenName !== undefined && typeof c.screenName !== "string")
    return false;
  return c.showOnScreen === true;
}

/** Hidden or limited to some players, so it never appears on a screen. */
export function restrictedRow(c: Combatant): boolean {
  return (
    (c.hidden !== undefined && c.hidden !== false) ||
    (c.shared !== undefined && c.shared !== true) ||
    audienceOf({ audience: c.audience })?.length !== 0
  );
}

/**
 * Ticks everyone a screen can show. `drafts` are the display names typed but
 * not saved yet, by combatant: a disguise must go out with the tick, never
 * the name it hides.
 */
export function showAllOnScreen(
  data: EncounterData,
  drafts: Readonly<Record<string, string>> = {},
): EncounterData {
  return {
    ...data,
    combatants: data.combatants.map((c) =>
      shownOnScreen(c) || restrictedRow(c)
        ? c
        : {
            ...c,
            showOnScreen: true,
            screenName:
              drafts[c.id] ??
              (typeof c.screenName === "string" ? c.screenName : ""),
          },
    ),
  };
}

/**
 * Whether a name on a screen is the linked page's own, so that its portrait
 * may appear beside it: "Kit" is Kit Vale, "Hooded figure" is a disguise. The
 * host decides (`own_name` in table/share/scene/tokens.rs). This one only
 * tells the GM why a portrait is missing.
 */
export function screenNameMatches(shown: string, page: string): boolean {
  const words = (text: string) =>
    text.toLowerCase().match(/[\p{Alphabetic}\p{N}]+/gu) ?? [];
  const known = new Set(words(page));
  const all = words(shown);
  return (
    all.some((word) => known.has(word)) &&
    all.every((word) => known.has(word) || /^\p{N}+$/u.test(word))
  );
}

export interface EncounterData {
  status: EncounterStatus;
  /** 1-based once running; 0 before the first round. */
  round: number;
  /** Index into `combatants` of whose turn it is. */
  turn: number;
  combatants: Combatant[];
  battle: Battle | null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function asInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Math.round(Number(v));
  }
  return null;
}

function asCell(v: unknown): Cell | undefined {
  if (!Array.isArray(v) || v.length !== 2) return undefined;
  const [col, row] = v as unknown[];
  return Number.isSafeInteger(col) && Number.isSafeInteger(row)
    ? [col as number, row as number]
    : undefined;
}

function asCombatant(v: unknown): Combatant | null {
  if (!v || typeof v !== "object") return null;
  const { pos, ...o } = v as Record<string, unknown>;
  const cell = asCell(pos);
  return {
    ...o,
    ...(cell ? { pos: cell } : {}),
    id: asString(o.id) ?? newCombatantId(),
    element: asString(o.element),
    name: typeof o.name === "string" ? o.name : "",
    initiative: asInt(o.initiative),
    initiativeBonus: asInt(o.initiativeBonus),
    hp: asInt(o.hp),
    hpMax: asInt(o.hpMax),
    ac: asInt(o.ac),
    conditions: Array.isArray(o.conditions)
      ? o.conditions.filter((c): c is string => typeof c === "string")
      : [],
    notes: typeof o.notes === "string" ? o.notes : "",
    down: o.down === true,
  };
}

export function readEncounter(e: Record<string, unknown>): EncounterData {
  const combatants = Array.isArray(e.combatants)
    ? e.combatants.map(asCombatant).filter((c): c is Combatant => c !== null)
    : [];
  const status: EncounterStatus =
    e.status === "running" || e.status === "done" ? e.status : "planned";
  const round = Math.max(0, asInt(e.round) ?? 0);
  const turn = asInt(e.turn) ?? 0;
  const map =
    e.battle && typeof e.battle === "object"
      ? asString((e.battle as Record<string, unknown>).map)
      : null;
  return {
    status,
    round: status === "planned" ? 0 : Math.max(1, round),
    turn:
      combatants.length === 0
        ? 0
        : Math.min(Math.max(0, turn), combatants.length - 1),
    combatants,
    battle: map ? { map } : null,
  };
}

export function newCombatantId(): string {
  return rowId();
}

/** The kinds a combatant can be picked from: the People family. */
export const COMBATANT_KINDS: readonly string[] = ELEMENT_KINDS.filter(
  (k) => k.family === "people",
).map((k) => k.id);

/** People elements matching `query`, best matches first, at most `limit`. */
export function searchPeople(
  elements: ElementSummary[],
  query: string,
  limit = 8,
): ElementSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const people = elements.filter((e) => COMBATANT_KINDS.includes(e.type));
  const scored = people
    .map((e) => {
      const name = e.name.toLowerCase();
      let score = -1;
      if (name === q) score = 3;
      else if (name.startsWith(q)) score = 2;
      else if (name.includes(q)) score = 1;
      else if (e.tags.some((t) => t.toLowerCase().includes(q))) score = 0;
      return { e, score };
    })
    .filter((s) => s.score >= 0)
    .sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
  return scored.slice(0, limit).map((s) => s.e);
}

/**
 * A name no other combatant has: the second goblin becomes "Goblin 2". The
 * first keeps its plain name so a single foe reads naturally.
 */
export function uniqueName(name: string, existing: Combatant[]): string {
  const taken = new Set(existing.map((c) => c.name));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** A combatant for a people element, with its numbers snapshotted. */
export function combatantFrom(
  element: ElementSummary,
  existing: Combatant[],
): Combatant {
  const base: Combatant = {
    id: newCombatantId(),
    element: element.id,
    name: uniqueName(element.name, existing),
    initiative: null,
    initiativeBonus: null,
    hp: null,
    hpMax: null,
    ac: null,
    conditions: [],
    notes: "",
    down: false,
  };
  const sheet =
    element.type === "character" ? readSheet5e(element.sheet) : null;
  if (sheet) {
    return {
      ...base,
      initiativeBonus: modifier(sheet.abilities.dex),
      hp: sheet.hp.current,
      hpMax: sheet.hp.max,
      ac: sheet.ac,
    };
  }
  const sb =
    element.type === "creature" ? readStatBlock5e(element.statblock) : null;
  if (sb) {
    return {
      ...base,
      initiativeBonus: modifier(sb.abilities.dex),
      hp: sb.hp,
      hpMax: sb.hp,
      ac: sb.ac,
    };
  }
  return base;
}

/** A combatant that stands for nothing in the bible: a nameless guard. */
export function customCombatant(
  name: string,
  existing: Combatant[],
): Combatant {
  return {
    id: newCombatantId(),
    element: null,
    name: uniqueName(name.trim(), existing),
    initiative: null,
    initiativeBonus: null,
    hp: null,
    hpMax: null,
    ac: null,
    conditions: [],
    notes: "",
    down: false,
  };
}

function currentId(data: EncounterData): string | null {
  return data.combatants[data.turn]?.id ?? null;
}

/** Points `turn` at `id` again after the list changed, when it is still there. */
function follow(data: EncounterData, id: string | null): EncounterData {
  if (data.combatants.length === 0) return { ...data, turn: 0 };
  const idx = id === null ? -1 : data.combatants.findIndex((c) => c.id === id);
  const turn = idx >= 0 ? idx : Math.min(data.turn, data.combatants.length - 1);
  return { ...data, turn };
}

export function addCombatant(
  data: EncounterData,
  combatant: Combatant,
): EncounterData {
  return follow(
    { ...data, combatants: [...data.combatants, combatant] },
    currentId(data),
  );
}

export function removeCombatant(
  data: EncounterData,
  id: string,
): EncounterData {
  const current = currentId(data);
  const combatants = data.combatants.filter((c) => c.id !== id);
  if (current !== id) return follow({ ...data, combatants }, current);
  if (data.status !== "running" || !combatants.some((c) => !c.down)) {
    return follow({ ...data, combatants }, null);
  }
  // Advance using the original order, then follow the successor across removal.
  const next = nextTurn(data);
  return follow({ ...next, combatants }, currentId(next));
}

export function patchCombatant(
  data: EncounterData,
  id: string,
  patch: Partial<Combatant>,
): EncounterData {
  return {
    ...data,
    combatants: data.combatants.map((c) =>
      c.id === id ? { ...c, ...patch } : c,
    ),
  };
}

/** Puts a token on a cell, or takes it off the board with `null`. */
export function placeToken(
  data: EncounterData,
  id: string,
  cell: Cell | null,
): EncounterData {
  return {
    ...data,
    combatants: data.combatants.map((c) => {
      if (c.id !== id) return c;
      const { pos: _, ...rest } = c;
      return cell ? { ...rest, pos: cell } : rest;
    }),
  };
}

/**
 * Plays the fight on `map`, or on no map with `null`. Cells only mean
 * something on the map they were chosen on, so a change clears the board.
 */
export function setBattleMap(
  data: EncounterData,
  map: string | null,
): EncounterData {
  if ((data.battle?.map ?? null) === map) return data;
  return {
    ...data,
    battle: map ? { map } : null,
    combatants: data.combatants.map(({ pos: _, ...rest }) => rest),
  };
}

/**
 * Everyone who acts now. Combatants with the same initiative as the one whose
 * turn it is share that turn, so they may all move.
 */
export function actingNow(data: EncounterData): Set<string> {
  const acting = new Set<string>();
  if (data.status !== "running") return acting;
  const current = data.combatants[data.turn];
  if (!current) return acting;
  acting.add(current.id);
  if (current.initiative === null) return acting;
  for (const c of data.combatants)
    if (!c.down && c.initiative === current.initiative) acting.add(c.id);
  return acting;
}

/** Moves the combatant at `from` so it sits at `to`; the turn follows it. */
export function moveCombatant(
  data: EncounterData,
  from: number,
  to: number,
): EncounterData {
  const n = data.combatants.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return data;
  const combatants = data.combatants.slice();
  const [item] = combatants.splice(from, 1);
  if (item) combatants.splice(to, 0, item);
  return follow({ ...data, combatants }, currentId(data));
}

/** Highest initiative first; ties go to the better bonus; blanks last. */
export function sortByInitiative(data: EncounterData): EncounterData {
  const combatants = data.combatants
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const ai = a.c.initiative;
      const bi = b.c.initiative;
      if (ai === null && bi === null) return a.i - b.i;
      if (ai === null) return 1;
      if (bi === null) return -1;
      if (bi !== ai) return bi - ai;
      return (
        (b.c.initiativeBonus ?? 0) - (a.c.initiativeBonus ?? 0) || a.i - b.i
      );
    })
    .map(({ c }) => c);
  return follow({ ...data, combatants }, currentId(data));
}

/** Whether a player rolls for this page: a player character, or any
 *  character whose sheet somebody owns. */
function playedBySomeone(page: ElementSummary | undefined): boolean {
  if (page?.type !== "character") return false;
  const sheet = page.sheet as { owner?: unknown } | null | undefined;
  return characterRoleOf(page) === "pc" || asString(sheet?.owner) !== null;
}

/** Rolls initiative for the creatures, NPCs and one-offs that have none.
 *  The order stays: sorting is a step of its own. */
export function rollForTheRest(
  data: EncounterData,
  elements: ElementSummary[],
  d20: () => number = () => randomInt(20) + 1,
): EncounterData {
  const pages = new Map(elements.map((e) => [e.id, e]));
  const blank = (c: Combatant) =>
    c.initiative === null && !playedBySomeone(pages.get(c.element ?? ""));
  if (!data.combatants.some(blank)) return data;
  return {
    ...data,
    combatants: data.combatants.map((c) =>
      blank(c) ? { ...c, initiative: d20() + (c.initiativeBonus ?? 0) } : c,
    ),
  };
}

/** An initiative a player rolled for the combatant `row`, which stood at
 *  `had` when the GM asked. */
export interface InitiativeRoll {
  row: string;
  had: number | null;
  total: number;
}

/** Whether a roll can go in with the others: its row is still there, and
 *  the GM has typed nothing in it since asking. */
export function rollFits(data: EncounterData, roll: InitiativeRoll): boolean {
  const row = data.combatants.find((c) => c.id === roll.row);
  return row !== undefined && row.initiative === roll.had;
}

/** Puts in every roll that fits and sorts, as one edit. */
export function putInRolls(
  data: EncounterData,
  rolls: InitiativeRoll[],
): EncounterData {
  const fitting = rolls.filter((roll) => rollFits(data, roll));
  if (fitting.length === 0) return data;
  return sortByInitiative(
    fitting.reduce(
      (d, { row, total }) => patchCombatant(d, row, { initiative: total }),
      data,
    ),
  );
}

function firstActive(combatants: Combatant[]): number {
  const idx = combatants.findIndex((c) => !c.down);
  return idx < 0 ? 0 : idx;
}

export function startEncounter(data: EncounterData): EncounterData {
  if (data.combatants.length === 0) return data;
  return {
    ...data,
    status: "running",
    round: 1,
    turn: firstActive(data.combatants),
  };
}

export function endEncounter(data: EncounterData): EncounterData {
  return { ...data, status: "done" };
}

/** Back to the plan: round and turn cleared, combatants and their HP kept. */
export function resetEncounter(data: EncounterData): EncounterData {
  return { ...data, status: "planned", round: 0, turn: 0 };
}

/**
 * The next combatant still standing. Passing the end of the list starts a
 * new round. With nobody standing, nothing moves.
 */
export function nextTurn(data: EncounterData): EncounterData {
  const n = data.combatants.length;
  if (data.status !== "running" || n === 0) return data;
  for (let step = 1; step <= n; step++) {
    const at = data.turn + step;
    const idx = at % n;
    if (data.combatants[idx]?.down) continue;
    return { ...data, turn: idx, round: data.round + (at >= n ? 1 : 0) };
  }
  return data;
}

/** The previous combatant still standing; never before round one's start. */
export function prevTurn(data: EncounterData): EncounterData {
  const n = data.combatants.length;
  if (data.status !== "running" || n === 0) return data;
  for (let step = 1; step <= n; step++) {
    const at = data.turn - step;
    const idx = ((at % n) + n) % n;
    if (data.combatants[idx]?.down) continue;
    const wraps = at < 0;
    if (wraps && data.round <= 1) return data;
    return { ...data, turn: idx, round: data.round - (wraps ? 1 : 0) };
  }
  return data;
}

/**
 * Reads what was typed into a hit-point field: "+5" heals, "-7" damages,
 * anything else sets the value; blank clears it.
 */
export function applyHpInput(
  current: number | null,
  text: string,
): number | null {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return current;
  if (t.startsWith("+") || t.startsWith("-"))
    return current === null ? null : Math.round(current + n);
  return Math.round(n);
}

/** One line for lists: "4 combatants · round 3" or "Planned · 2 combatants". */
export function encounterSummary(data: EncounterData): string {
  const count = `${data.combatants.length} combatant${data.combatants.length === 1 ? "" : "s"}`;
  if (data.status === "running") return `Round ${data.round} · ${count}`;
  if (data.status === "done") return `Finished · ${count}`;
  return `Planned · ${count}`;
}
