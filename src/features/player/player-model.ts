/**
 * What players are allowed to see.
 *
 * The rules live in Rust (`src-tauri/src/table/share.rs`) and are applied
 * there both for the GM's "preview as player" and for the table server, so
 * the two can never disagree. In short: an element is visible when its
 * frontmatter has `shared: true` or its protected map is published; map pins, routes and territories carry
 * their own `shared` flag. Private body mentions are replaced with (hidden).
 *
 * `PlayerSource` is the seam between the player screen and wherever the data
 * comes from: the GM's own files (preview) or a GM's machine over the network.
 */
import { Lexer, walkTokens, type Token } from "marked";
import { published } from "@/features/map/fog-model";
import type { ReadMarks } from "@/lib/read-marks.js";
import type { TheoryBoard } from "@/lib/theories/board.js";
import { storage, table } from "@/lib/tauri";
import { audienceOf } from "@/features/table/players-model";
import type {
  Element,
  ElementSummary,
  NoteInput,
  PlayerName,
  TextMatch,
} from "@/lib/types";

export interface PlayerSource {
  /** Shared elements only, already sanitised. */
  elements: ElementSummary[];
  /** A shared element with its body, or null when it is not shared. */
  readElement(id: string): Promise<Element | null>;
  /** Raw bytes of a shared map image. */
  readAsset(path: string): Promise<ArrayBuffer>;
  /** The player's table name, when sitting at a table. */
  playerName?: string;
  /** The player's id once the GM has paired them; sheet owners point at it. */
  playerId?: string | null;
  /** The campaign's paired players, for naming a sheet's owner. */
  players?: PlayerName[];
  /** What this device has opened, for the "New" marks. Only at a joined
   *  table: the GM's preview shows no marks and records nothing. */
  readMarks?: ReadMarks;
  /** The shared pages with these words in their text. Absent when the host
   *  is too old to search it. */
  search?(query: string): Promise<TextMatch[]>;
  /** The party's theory board. Only at a joined table. */
  theories?: TheoryBoard;
  /** Saves the sheet of a character this player owns. */
  updateSheet?(
    id: string,
    sheet: unknown,
    baseVersion: string,
  ): Promise<Element>;
  /** Moves this player's own token to a cell of an encounter's battle map. */
  moveToken?(
    encounter: string,
    combatant: string,
    cell: [number, number],
  ): Promise<void>;
  /** Writes a new note, as this player, into the GM's campaign folder. */
  createNote?(input: NoteInput): Promise<Element>;
  /** Changes or shares a note this player wrote. */
  updateNote?(id: string, input: NoteInput): Promise<Element>;
  /** Deletes a note this player wrote. */
  deleteNote?(id: string): Promise<void>;
}

export function isShared(e: Record<string, unknown>): boolean {
  return published(e) && audienceOf(e) !== null;
}

/** The heading that marks the player-facing part of a body. */
export const PLAYERS_HEADING = "Players know";

function decodeHeadingEntities(value: string): string {
  return value
    .replace(/&colon;/g, ":")
    .replace(/&period;/g, ".")
    .replace(/&(?:nbsp|Tab|NewLine);/g, " ")
    .replace(/&#(x[\da-f]+|\d+);/gi, (raw, code: string) => {
      const n = Number.parseInt(
        code.replace(/^x/i, ""),
        /^x/i.test(code) ? 16 : 10,
      );
      return n <= 0x10ffff ? String.fromCodePoint(n) : raw;
    });
}

// This is an editor hint only. Both Preview and actual delivery use the
// host's Markdown parser. Never send a draft to the host to update this hint.
function headingLabel(tokens: Token[] = []): string {
  return decodeHeadingEntities(
    tokens
      .map((part) => {
        switch (part.type) {
          case "text":
          case "escape":
            return part.text;
          case "strong":
          case "em":
            return headingLabel(part.tokens);
          case "br":
            return "\n";
          default:
            return part.raw;
        }
      })
      .join(""),
  ).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

/** Whether a heading's text names the public part. The host decides what
 *  players get: this mirrors `is_players_heading` and `public_heading` in
 *  src-tauri/src/table/share/markdown.rs, and must change with them. */
export function isPlayerHeading(label: string): boolean {
  return /^(?:players know|what (?:the )?players know|player[- ]facing)[:.]*$/.test(
    label.replace(/\p{White_Space}+/gu, " ").trim(),
  );
}

/** Whether a parsed block is the heading that starts the public part. */
export function opensPlayerSection(token: Token): boolean {
  return (
    token.type === "heading" && isPlayerHeading(headingLabel(token.tokens))
  );
}

export function playerSectionStatus(
  body: string,
): "section" | "whole" | "check" {
  // Even malformed or deeply nested Markdown must reach the save queue.
  try {
    return inspectSection(body);
  } catch {
    return "check";
  }
}

// Mirror the host's whole-body safeguard. Setext headings may spread
// the four words in "What the players know" over up to four lines.
function ambiguousMarker(body: string): boolean {
  const preceding: string[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim().replace(/^>+/, "").trimStart();
    if (!line) {
      preceding.length = 0;
      continue;
    }
    if (/^(?:-+|=+)$/.test(line)) {
      for (let i = 0; i < preceding.length; i++) {
        if (isPlayerHeading(preceding.slice(i).join(" "))) return true;
      }
      preceding.length = 0;
      continue;
    }
    const normalized = decodeHeadingEntities(line)
      .replace(/[*_`\\\uFEFF]/g, "")
      .replace(/\p{White_Space}+/gu, " ")
      .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    if (
      line.startsWith("#") &&
      (isPlayerHeading(normalized.replace(/^[# ]+|[# ]+$/g, "")) ||
        line
          .split(/[\u2028\u2029]/)
          .some((part) =>
            isPlayerHeading(
              part
                .replace(/^#+|#+$/g, "")
                .replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
            ),
          ))
    )
      return true;
    if (
      line.startsWith("<") &&
      /players know|player[- ]facing/.test(normalized)
    )
      return true;
    if (preceding.length === 4) preceding.shift();
    preceding.push(normalized);
  }
  return false;
}

function inspectSection(body: string) {
  if (/\r(?!\n)/.test(body)) return "check";
  const tokens = Lexer.lex(body, { gfm: false });
  const top = new Set(tokens);
  let level = 0;
  let closed = false;
  let uncertain = false;
  walkTokens(tokens, (token) => {
    if (token.type === "heading") {
      if (level && !closed && token.depth <= level) {
        if (!top.has(token)) uncertain = true;
        closed = true;
      }
      const label = headingLabel(token.tokens);
      if (isPlayerHeading(label)) {
        if (level || !top.has(token) || token.raw.includes("\uFEFF"))
          uncertain = true;
        level = token.depth;
      } else if (
        label.includes("\n") &&
        (label.split("\n").some(isPlayerHeading) ||
          isPlayerHeading(label.replaceAll("\n", "")))
      ) {
        uncertain = true;
      }
    } else if (level && !closed) {
      if (token.type === "code" && token.codeBlockStyle !== "indented") {
        const fence = /^ *(~{3,}|`{3,})/.exec(token.raw)?.[1];
        const last = token.raw.trimEnd().split("\n").at(-1)?.trim();
        if (fence && !last?.startsWith(fence)) uncertain = true;
      } else if (
        (token.type === "html" ||
          token.type === "code" ||
          token.type === "paragraph") &&
        /^[ \t]*#/m.test(token.raw)
      ) {
        uncertain = true;
      }
    }
  });
  if (uncertain) return "check";
  if (level) return "section";
  return ambiguousMarker(body) ? "check" : "whole";
}

/** The GM's own campaign, seen as a player would see it. */
export function localPreviewSource(
  sharedElements: ElementSummary[],
  as?: PlayerName,
  players: PlayerName[] = [],
  /** False when the GM works at another machine whose app cannot search. */
  canSearch = true,
): PlayerSource {
  return {
    elements: sharedElements,
    readElement: (id) => storage.readSharedElement(id, as?.id),
    readAsset: (path) => storage.readSharedAsset(path, as?.id),
    search: canSearch
      ? (query) => storage.searchSharedElements(query, as?.id)
      : undefined,
    playerName: as?.name,
    playerId: as?.id,
    players,
  };
}

/** A GM's table joined over the network. */
export function remoteSource(
  elements: ElementSummary[],
  playerName: string,
  playerId: string | null = null,
  players: PlayerName[] = [],
  readMarks?: ReadMarks,
  canSearch = false,
  theories?: TheoryBoard,
): PlayerSource {
  return {
    elements,
    readMarks,
    theories,
    readElement: (id) => table.fetchElement(id),
    readAsset: (path) => table.fetchAsset(path),
    search: canSearch ? (query) => table.search(query) : undefined,
    playerName,
    playerId,
    players,
    updateSheet: (id, sheet, baseVersion) =>
      table.updateSheet(id, sheet, baseVersion),
    moveToken: (encounter, combatant, cell) =>
      table.moveToken(encounter, combatant, cell),
    createNote: (input) => table.createNote(input),
    updateNote: (id, input) => table.updateNote(id, input),
    deleteNote: (id) => table.deleteNote(id),
  };
}

/**
 * Whether this player wrote a note: its `author` is their player id, or
 * the table name they joined with before pairing, matched
 * case-insensitively as the Rust rule in `share.rs` does.
 */
export function ownsNote(
  element: Record<string, unknown>,
  playerName: string | undefined,
  playerId?: string | null,
): boolean {
  if (element.type !== "note") return false;
  const author =
    typeof element.author === "string" ? element.author.trim() : "";
  if (author === "") return false;
  if (playerId && author === playerId) return true;
  return (
    !!playerName && author.toLowerCase() === playerName.trim().toLowerCase()
  );
}

/** Who wrote a note, as a name: the name stored with it, else its author. */
export function noteAuthorLabel(
  element: Record<string, unknown>,
  players: PlayerName[],
): string | null {
  const author =
    typeof element.author === "string" ? element.author.trim() : "";
  if (author === "") return null;
  const named = players.find((p) => p.id === author);
  if (named) return named.name;
  const stored =
    typeof element.authorName === "string" ? element.authorName.trim() : "";
  return stored || ownerLabel(author, players);
}

/**
 * How a sheet's owner reads to a player: the paired player's name, the
 * stored text for files that still hold a name, or a neutral phrase when
 * the id is of a player this table has not named.
 */
export function ownerLabel(owner: string, players: PlayerName[]): string {
  const named = players.find((p) => p.id === owner);
  if (named) return named.name;
  return /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(owner) ? "another player" : owner;
}

/**
 * Whether this player may edit a character: the GM named them as owner.
 * Owners are player ids since pairing; files from before hold a table
 * name, matched case-insensitively, as the Rust rule in `share.rs` does.
 */
export function ownsCharacter(
  element: Record<string, unknown>,
  playerName: string | undefined,
  playerId?: string | null,
): boolean {
  if (element.type !== "character") return false;
  const sheet = element.sheet as { owner?: unknown } | undefined;
  const owner = typeof sheet?.owner === "string" ? sheet.owner.trim() : "";
  if (owner === "") return false;
  if (playerId && owner === playerId) return true;
  return (
    !!playerName && owner.toLowerCase() === playerName.trim().toLowerCase()
  );
}
