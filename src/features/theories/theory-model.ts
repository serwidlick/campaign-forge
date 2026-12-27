/**
 * The theory board as it goes on screen, for players and for the GM.
 *
 * What a player's device gets is decided in Rust
 * (`src-tauri/src/table/share/theories.rs`). The GM's screen reads the page
 * itself, so it also works with no table open: `readBoard` mirrors the
 * checks in `src-tauri/src/storage/theories.rs`.
 */
import { displayName } from "@/features/sessions/session-model";
import { isShared } from "@/features/player/player-model";
import { kindForPlayers } from "@/features/player/player-views";
import {
  covers,
  holdsSecret,
  readSecret,
} from "@/features/secrets/secret-model";
import { audienceOf } from "@/features/table/players-model";
import {
  MAX_LABEL,
  MAX_POSITION,
  MAX_TEXT,
  type Keyed,
  type TheoryCard,
  type TheoryThread,
} from "@/lib/theories/board.js";
import { kindById, type ElementSummary } from "@/lib/types";

/** The plugin's id, as in `src-tauri/src/storage/plugins.rs`. */
export const THEORIES = "theories";
/** The kind of the page, and the key in it that holds the board. */
export const THEORY_KIND = "theory";

/** Marks a pin some players cannot see, for the GM alone. */
export interface Hidden {
  /** "Only Mira can see this card." */
  note: string;
}

export interface ShownCard extends Keyed<TheoryCard> {
  /** The pinned page. Null on a written card, or when the GM deleted it. */
  page: ElementSummary | null;
  /** What to call it in a list, a button or a sentence. */
  name: string;
  /** "Character", "Written card". */
  what: string;
  hidden?: Hidden;
}

export interface ShownThread extends Keyed<TheoryThread> {
  start: ShownCard;
  end: ShownCard;
}

export interface ShownBoard {
  cards: ShownCard[];
  threads: ShownThread[];
}

interface Rows {
  cards: Keyed<TheoryCard>[];
  threads: Keyed<TheoryThread>[];
}

const NAME_LENGTH = 60;

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const letters = Array.from(line);
  return letters.length <= NAME_LENGTH
    ? line
    : `${letters
        .slice(0, NAME_LENGTH - 1)
        .join("")
        .trimEnd()}…`;
}

/**
 * Cards with the pages they are of. `missing` names a pin whose page is not
 * in `elements`; without it the pin is left out, with its threads: a page
 * can reach a player's device a moment after the board, or leave before it.
 */
export function showBoard(
  rows: Rows,
  elements: readonly ElementSummary[],
  missing?: string,
): ShownBoard {
  const pages = new Map(elements.map((e) => [e.id, e]));
  // Only the GM's board names missing pages. Players read other kind names.
  const kindOf = missing === undefined ? kindForPlayers : kindById;
  const cards = rows.cards.flatMap((card): ShownCard[] => {
    if (card.element === undefined) {
      const text = card.text ?? "";
      return [
        { ...card, page: null, name: shorten(text), what: "Written card" },
      ];
    }
    const page = pages.get(card.element) ?? null;
    if (page)
      return [
        {
          ...card,
          page,
          name: displayName(page),
          what: kindOf(page.type).label,
        },
      ];
    return missing === undefined
      ? []
      : [{ ...card, page, name: missing, what: "Page" }];
  });
  const byId = new Map(cards.map((card) => [card.id, card]));
  const threads = rows.threads.flatMap((thread): ShownThread[] => {
    const start = byId.get(thread.from);
    const end = byId.get(thread.to);
    return start && end ? [{ ...thread, start, end }] : [];
  });
  return { cards, threads };
}

/** A card's threads, each with the card at its other end. */
export function threadsOf(
  board: ShownBoard,
  card: ShownCard,
): { thread: ShownThread; other: ShownCard }[] {
  return board.threads.flatMap((thread) =>
    thread.start.id === card.id
      ? [{ thread, other: thread.end }]
      : thread.end.id === card.id
        ? [{ thread, other: thread.start }]
        : [],
  );
}

/** The cards `card` could be connected to: not itself, nor one it is. */
export function connectable(board: ShownBoard, card: ShownCard): ShownCard[] {
  const taken = new Set(threadsOf(board, card).map(({ other }) => other.id));
  return board.cards.filter((c) => c.id !== card.id && !taken.has(c.id));
}

/** Pages that are not on the board yet and match a search, by name. */
export function pinnable(
  elements: readonly ElementSummary[],
  board: ShownBoard,
  query: string,
): ElementSummary[] {
  const pinned = new Set(board.cards.map((card) => card.element));
  const words = query.trim().toLowerCase();
  return elements
    .filter(
      (e) =>
        !pinned.has(e.id) &&
        (!words ||
          displayName(e).toLowerCase().includes(words) ||
          kindForPlayers(e.type).label.toLowerCase().includes(words)),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Who added a row, once the host has said. */
export function addedBy(row: { by: string }): string {
  return row.by ? `Added by ${row.by}` : "Saving…";
}

// ---- The GM's screen -------------------------------------------------------

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const ROW_ID = /^[A-Za-z0-9_-]{1,64}$/;

function rowId(value: unknown): value is string {
  return typeof value === "string" && ROW_ID.test(value);
}

function isPosition(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= MAX_POSITION
  );
}

function cleanText(value: unknown, max: number, lines: boolean): string | null {
  if (typeof value !== "string") return null;
  const text = value.replaceAll("\r\n", "\n").trim();
  if (Array.from(text).length > max) return null;
  return /\p{Cc}/u.test(lines ? text.replaceAll("\n", "") : text) ? null : text;
}

function rowsIn(
  theory: Record<string, unknown>,
  key: string,
): Record<string, unknown>[] {
  const list = theory[key];
  return (Array.isArray(list) ? list : []).flatMap((entry) => {
    const row = record(entry);
    return row ? [row] : [];
  });
}

/** The rows of a page's board that make sense; null when it holds none. */
export function readBoard(
  element: Record<string, unknown>,
  players: readonly { id: string; name: string }[],
): Rows | null {
  const theory = record(element.theory);
  if (element.type !== THEORY_KIND || !theory) return null;
  const by = (row: Record<string, unknown>) => {
    const author = typeof row.by === "string" ? row.by.trim() : "";
    return (
      players.find((player) => player.id === author)?.name ??
      (author && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(author)
        ? author
        : "someone")
    );
  };
  const ids = new Set<string>();
  const cards = rowsIn(theory, "cards").flatMap((row) => {
    const { id, x, y } = row;
    const pin = Object.hasOwn(row, "element");
    if (!rowId(id) || ids.has(id) || !isPosition(x) || !isPosition(y))
      return [];
    if (pin === Object.hasOwn(row, "text")) return [];
    const content = pin
      ? typeof row.element === "string" && { element: row.element }
      : { text: cleanText(row.text, MAX_TEXT, true) ?? "" };
    if (!content || !Object.values(content)[0]) return [];
    ids.add(id);
    return [{ key: id, id, ...content, x, y, by: by(row) }];
  });
  const threadIds = new Set<string>();
  const threads = rowsIn(theory, "threads").flatMap((row) => {
    const { id, from, to } = row;
    const label = cleanText(row.label ?? "", MAX_LABEL, false);
    if (
      !rowId(id) ||
      threadIds.has(id) ||
      typeof from !== "string" ||
      typeof to !== "string" ||
      from === to ||
      !ids.has(from) ||
      !ids.has(to) ||
      label === null
    )
      return [];
    threadIds.add(id);
    return [{ key: id, id, from, to, label, by: by(row) }];
  });
  return { cards, threads };
}

/** The page the party's board is on: the oldest, should there be several. */
export function partyBoard(
  elements: readonly ElementSummary[],
): ElementSummary | null {
  const key = (e: ElementSummary) => `${e.createdAt ?? ""} ${e.id}`;
  return (
    elements
      .filter(
        (e) => e.type === THEORY_KIND && record(e.theory)?.for === "party",
      )
      .sort((a, b) => (key(a) < key(b) ? -1 : 1))[0] ?? null
  );
}

/** Why players can read a board but not change it, said to the GM. */
export function lockedNote(element: Record<string, unknown>): string | null {
  const theory = record(element.theory);
  if (!theory) return null;
  const lists = ["cards", "threads"].every(
    (key) => theory[key] === undefined || Array.isArray(theory[key]),
  );
  return theory.version === 1 && lists
    ? null
    : "This board was written by another version of the app, or changed by hand. Players can read it but not change it.";
}

/** What the GM is told about a pin that not everyone can see. */
export function hiddenNote(
  page: ElementSummary | null,
  players: readonly { id: string; name: string; gm: boolean }[],
): Hidden | undefined {
  if (!page)
    return { note: "This page was deleted. No player sees this card." };
  const secret = holdsSecret(page) && page.type !== "note";
  const audience = isShared(page) && !secret ? audienceOf(page) : null;
  if (audience?.length === 0) return undefined;
  // Of a secret, whoever was sent it.
  const record = secret ? readSecret(page) : null;
  const sent = record?.title.trim()
    ? record.learned.filter((entry) => entry.sent)
    : [];
  if (sent.some((entry) => entry.by === "party")) return undefined;
  const names = players
    .filter(
      (player) =>
        audience?.includes(player.id) ||
        sent.some((entry) => covers(entry, player.id)) ||
        (page.type === "note" && page.author === player.id),
    )
    .map((player) => player.name);
  // A guest's own note names them; they are in no list of players.
  if (
    page.type === "note" &&
    typeof page.author === "string" &&
    !players.some((player) => player.id === page.author) &&
    typeof page.authorName === "string" &&
    page.authorName.trim()
  )
    names.push(page.authorName.trim());
  return names.length === 0
    ? { note: "No player can see this card." }
    : { note: `Only ${names.join(", ")} can see this card.` };
}
