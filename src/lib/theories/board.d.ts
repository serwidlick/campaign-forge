export const MAX_TEXT: number;
export const MAX_LABEL: number;
export const MAX_POSITION: number;
/** How far apart new cards are put, on a board of 10,000 by 10,000. */
export const CARD_STEP: Readonly<{ x: number; y: number }>;
export const PIN_WARNING: string;
export const BOARD_NOTE: string;
export const AWAY_NOTE: string;

/** A card as the host sends it: a pinned page (`element`) or `text`. */
export interface TheoryCard {
  id: string;
  element?: string;
  text?: string;
  x: number;
  y: number;
  /** Who added it, as a name; empty until the host has answered. */
  by: string;
}

export interface TheoryThread {
  id: string;
  from: string;
  to: string;
  label: string;
  by: string;
}

/** The board as one player may see it, on a live frame or in an answer. */
export interface TheoryFrame {
  view: string;
  rev: number;
  /** Missing until someone starts a board. */
  id?: string;
  readOnly?: boolean;
  cards: TheoryCard[];
  threads: TheoryThread[];
}

export type TheoryEdit =
  | {
      op: "addCard";
      id: string;
      element?: string;
      text?: string;
      x: number;
      y: number;
    }
  | { op: "editCard"; id: string; text: string }
  | { op: "moveCard"; id: string; x: number; y: number }
  | { op: "removeCard"; id: string }
  | { op: "addThread"; id: string; from: string; to: string; label: string }
  | { op: "editThread"; id: string; label: string }
  | { op: "removeThread"; id: string }
  | { op: "restore"; id: string };

/** What the host said: any HTTP status, with the JSON body. */
export interface TheoryAnswer {
  status: number;
  body: { id?: string; board?: TheoryFrame; error?: string } | null;
}

/** `key` stays the same for as long as the row is on this device. */
export type Keyed<T> = T & { key: string };

export interface TheorySnapshot {
  /** The host has the board on for this player. */
  on: boolean;
  /** Null until someone starts one. */
  board: {
    id: string;
    readOnly: boolean;
    cards: Keyed<TheoryCard>[];
    threads: Keyed<TheoryThread>[];
  } | null;
  /** False on a read-only board and while the connection is down. */
  canEdit: boolean;
  connected?: boolean;
  /** Edits are on their way. */
  busy: boolean;
  /** This device's last removal, while it can be put back. */
  undo: { id: string; card: boolean } | null;
  /** Why the last edit did not stick. */
  error: string | null;
}

/** A name for a new row, that nobody could guess. */
export function newId(): string;
/** Free room for a new card, near the middle, or near `at`. */
export function freeSpot(
  cards: readonly { x: number; y: number }[],
  at?: { x: number; y: number },
): { x: number; y: number };
/** The rows after `edit`, as the host will most likely have them. */
export function applyEdit(
  board: { cards: TheoryCard[]; threads: TheoryThread[] },
  edit: TheoryEdit,
): { cards: TheoryCard[]; threads: TheoryThread[] };

/** The players' theory board on this device. */
export class TheoryBoard {
  constructor(options: {
    /** Asks the host; starts a board when both are null. Rejects when there
     *  is no answer. */
    send(board: string | null, edit: TheoryEdit | null): Promise<TheoryAnswer>;
    sleep?(ms: number): Promise<void>;
  });
  readonly snapshot: TheorySnapshot;
  onChange(listener: () => void): () => void;
  dispose(): void;
  /** The live socket opened or went. */
  connected(on: boolean): void;
  /** Every live frame, in order. */
  receive(frame: {
    gm?: boolean;
    plugins?: readonly { id: string }[];
    theories?: TheoryFrame;
    delta?: { reset: boolean };
  }): void;
  clearError(): void;
  /** Starts the party's board, or opens the one somebody else started. */
  start(): boolean;
  /** Adds a written card; returns its key, or null when it cannot. */
  write(text: string, at?: { x: number; y: number }): string | null;
  /** Pins a page; one that is there already gives its card's key. */
  pin(element: string, at?: { x: number; y: number }): string | null;
  edit(id: string, text: string): boolean;
  move(id: string, x: number, y: number): boolean;
  /** Takes a card with its threads, or a thread, off the board. */
  remove(id: string): boolean;
  connect(from: string, to: string, label?: string): string | null;
  label(id: string, label: string): boolean;
  /** Puts back what this device last took off. */
  undo(): boolean;
}
