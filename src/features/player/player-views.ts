/**
 * The player view's areas and what each one lists, plus the pure pieces of
 * the Home screen: which shared things are worth a card and in what order.
 * Everything here works on the summaries the player already holds, so the
 * Home screen costs no extra reads except the last session's recap.
 */
import { readSheet5e } from "@/features/templates/dnd5e-model";
import { newPages, updatedPages } from "@/lib/read-marks.js";
import { bySessionNumber } from "@/features/sessions/session-model";
import {
  characterRoleOf,
  kindById,
  type ElementKind,
  type ElementSummary,
} from "@/lib/types";

import { ownsCharacter, ownsNote } from "./player-model";

export type PlayerView =
  "home" | "character" | "map" | "story" | "lore" | "notes" | "theories";

/** Who the player is, for "yours first" ordering and ownership checks. */
export interface Me {
  playerName?: string;
  playerId?: string | null;
}

export interface PlayerViewInfo {
  id: PlayerView;
  label: string;
  /** The label under a phone's tab, where the full one does not fit. */
  short?: string;
  /** Shown in the phone's tab bar; the rest are reached from Home. */
  tab: boolean;
}

export const PLAYER_VIEWS: readonly PlayerViewInfo[] = [
  { id: "home", label: "Home", tab: true },
  {
    id: "character",
    label: "My character",
    short: "Character",
    tab: true,
  },
  { id: "map", label: "Map", tab: true },
  { id: "story", label: "Story", tab: false },
  { id: "lore", label: "What do we know?", short: "Known", tab: true },
  { id: "notes", label: "My notes", tab: true },
  // Only while the GM has the plugin on for players.
  { id: "theories", label: "Theories", tab: false },
];

export const STORY_KINDS: readonly string[] = [
  "session",
  "arc",
  "journal",
  "quest",
  "event",
];

/** A kind as players read it: what the GM keeps as a secret is their clue. */
export function kindForPlayers(id: string): ElementKind {
  const kind = kindById(id);
  return id === "secret" ? { ...kind, label: "Clue", plural: "Clues" } : kind;
}

export interface ClueGroup {
  /** Null for clues without a session this player can see. */
  session: ElementSummary | null;
  clues: ElementSummary[];
}

/**
 * Clues under the session they were learned in, the latest first. The host
 * names the session only when it is shared too; the rest come last, without
 * a guess about when they were found.
 */
export function clueGroups(
  clues: ElementSummary[],
  elements: ElementSummary[],
): ClueGroup[] {
  const groups = new Map<string, ClueGroup>();
  for (const clue of clues) {
    const session =
      elements.find((e) => e.type === "session" && e.id === clue.learnedIn) ??
      null;
    const key = session?.id ?? "";
    const group = groups.get(key) ?? { session, clues: [] };
    group.clues.push(clue);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    a.session && b.session
      ? bySessionNumber(b.session, a.session)
      : Number(!a.session) - Number(!b.session),
  );
}

/** The kinds a view's list may hold; null means every kind, with the kinds sidebar. */
export function kindsOfView(view: PlayerView): readonly string[] | null {
  switch (view) {
    case "character":
      return ["character"];
    case "map":
      return ["map"];
    case "story":
      return STORY_KINDS;
    case "notes":
      return ["note"];
    case "home":
    case "theories":
      return [];
    case "lore":
      return null;
  }
}

/** Whether a view lists this element. Characters: player characters only. */
export function inView(view: PlayerView, e: ElementSummary): boolean {
  switch (view) {
    case "home":
      return false;
    case "lore":
      return true;
    case "character":
      return e.type === "character" && characterRoleOf(e) === "pc";
    default:
      return (kindsOfView(view) ?? []).includes(e.type);
  }
}

/** The view that lists an element, for opening it from somewhere else. */
export function viewForElement(e: ElementSummary): PlayerView {
  if (inView("character", e)) return "character";
  if (e.type === "map") return "map";
  if (e.type === "note") return "notes";
  if (STORY_KINDS.includes(e.type)) return "story";
  return "lore";
}

/** On the phone, which tab stands for a view that has no tab of its own. */
export function tabForView(view: PlayerView): PlayerView {
  return PLAYER_VIEWS.find((v) => v.id === view)?.tab ? view : "lore";
}

/** The character the GM handed to this player, if any. */
export function ownCharacter(
  elements: ElementSummary[],
  me: Me,
): ElementSummary | null {
  return (
    elements.find((e) => ownsCharacter(e, me.playerName, me.playerId)) ?? null
  );
}

/** Shared player characters, the player's own first, then by name. */
export function partyCharacters(
  elements: ElementSummary[],
  me: Me,
): ElementSummary[] {
  return elements
    .filter((e) => inView("character", e))
    .sort((a, b) => {
      const am = ownsCharacter(a, me.playerName, me.playerId) ? 0 : 1;
      const bm = ownsCharacter(b, me.playerName, me.playerId) ? 0 : 1;
      return am - bm || a.name.localeCompare(b.name);
    });
}

/** Shared maps, the most recently changed first. */
export function sharedMaps(elements: ElementSummary[]): ElementSummary[] {
  return elements.filter((e) => e.type === "map").sort(byUpdatedDesc);
}

/**
 * What a view opens on arrival: your own character (else the first of the
 * party), the newest map, and nothing elsewhere so the list is the page.
 */
export function defaultSelection(
  view: PlayerView,
  elements: ElementSummary[],
  me: Me,
): string | null {
  if (view === "character") {
    return (
      ownCharacter(elements, me)?.id ??
      partyCharacters(elements, me)[0]?.id ??
      null
    );
  }
  if (view === "map") return sharedMaps(elements)[0]?.id ?? null;
  return null;
}

export function sharedQuests(elements: ElementSummary[]): ElementSummary[] {
  return elements
    .filter((e) => e.type === "quest")
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The pages this device has not opened yet, by name. The player's own notes
 * and character are never among them; none at all while `read` is null.
 */
export function unreadPages(
  elements: ElementSummary[],
  read: ReadonlySet<string> | null,
  me: Me,
): ElementSummary[] {
  return byName(newPages(elements, read, (e) => isMine(e, me)));
}

/** The pages that changed since this device opened them, by name. Never the
 *  player's own, whoever edited them. */
export function changedPages(
  elements: ElementSummary[],
  updated: ReadonlySet<string> | null,
  me: Me,
): ElementSummary[] {
  return byName(updatedPages(elements, updated, (e) => isMine(e, me)));
}

function isMine(e: ElementSummary, me: Me): boolean {
  return (
    ownsCharacter(e, me.playerName, me.playerId) ||
    ownsNote(e, me.playerName, me.playerId)
  );
}

export function byName(elements: ElementSummary[]): ElementSummary[] {
  return elements.slice().sort((a, b) => a.name.localeCompare(b.name));
}

function byUpdatedDesc(a: ElementSummary, b: ElementSummary): number {
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

/** "Good evening, Priya" by the local clock; just the time of day without a name. */
export function greeting(name: string | undefined, now = new Date()): string {
  const hour = now.getHours();
  const part =
    hour < 5
      ? "evening"
      : hour < 12
        ? "morning"
        : hour < 18
          ? "afternoon"
          : "evening";
  const trimmed = name?.trim();
  return trimmed ? `Good ${part}, ${trimmed}` : `Good ${part}`;
}

/**
 * The first words of a Markdown body as plain text, for a recap card:
 * headings, emphasis and link syntax stripped, cut at a word boundary.
 */
export function snippet(markdown: string, max = 320): string {
  const text = markdown
    .replace(/^#{1,6}\s+[^\n]*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > max / 2 ? space : max).trimEnd()}…`;
}

/** Keep the maximum available for display when current HP is unknown. */
export function hitPoints(
  e: ElementSummary,
): { current: number | null; max: number } | null {
  const sheet = readSheet5e(e.sheet);
  if (!sheet || sheet.hp.max === null) return null;
  return { current: sheet.hp.current, max: sheet.hp.max };
}
