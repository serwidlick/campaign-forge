/** How many IDs a record keeps, the newest. */
export const READ_LIMIT: number;
/** Where a person's record is stored; null while nobody is named yet. */
export function readKey(
  playerId: string | null | undefined,
  name: string | null | undefined,
): string | null;
/** The IDs in a stored record, oldest first; null without a readable one. */
export function parseRead(text: string | null): string[] | null;
/** The version each page in a stored record was seen at. */
export function parseSeen(text: string | null): Map<string, string>;
export function serializeRead(
  ids: Iterable<string>,
  seen?: ReadonlyMap<string, string>,
): string;
/** Both lists without repeats, the second list's IDs as the newest. */
export function mergeRead(
  older: Iterable<string>,
  newer: Iterable<string>,
): string[];
/** Whether any listed page was read, so the record belongs to this table. */
export function knowsAny(
  read: ReadonlySet<string>,
  elements: readonly { id: string }[],
): boolean;
/** The listed pages this device has not opened; none while `read` is null. */
export function newPages<T extends { id: string }>(
  elements: readonly T[],
  read: ReadonlySet<string> | null,
  mine: (element: T) => boolean,
): T[];
/** The listed pages that changed since this device opened them, without those
 *  that change with every turn of play; none while `updated` is null. */
export function updatedPages<T extends { id: string }>(
  elements: readonly T[],
  updated: ReadonlySet<string> | null,
  mine: (element: T) => boolean,
): T[];

/** The record of whoever sits at this device, for one stay at a table. */
export class ReadMarks {
  constructor(open?: () => Storage);
  /** The IDs read so far; null while marks are hidden. */
  readonly read: ReadonlySet<string> | null;
  /** The IDs of read pages that changed since; null while marks are hidden. */
  readonly updated: ReadonlySet<string> | null;
  /** Calls back after every change to either; returns how to stop. */
  onChange(listener: () => void): () => void;
  /** Who sits here; no ID and no name means nobody. `joinedAs` is the name
   *  typed to join, where the GM's name for the player differs. */
  seat(
    playerId: string | null | undefined,
    name: string,
    joinedAs?: string,
  ): void;
  /** A change to the listed pages, as the host sent it; before `list`. */
  sent(delta: {
    reset: boolean;
    removed: readonly string[];
    versions?: Record<string, string>;
    scheme?: number;
  }): void;
  /** A complete list from the host, never a partial one. `resumed` when the
   *  same seat had one before a reload. */
  list(elements: readonly { id: string }[], resumed?: boolean): void;
  /** The player was shown these pages, or marked them all as read; `version`
   *  is that of the one page on screen. */
  open(ids: readonly string[], version?: string): void;
}
