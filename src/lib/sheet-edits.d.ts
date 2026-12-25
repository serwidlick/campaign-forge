export type SheetChange =
  { path: string[]; value: unknown } | { path: string[]; remove: true };
export interface SheetPatch {
  version: 1;
  changes: SheetChange[];
}
export function sheetPatch(base: unknown, next: unknown): SheetPatch;
/** A draft moved onto a newer host copy. */
export interface Rebased<Sheet> {
  /** The host's copy, to diff the next save against. */
  base: Sheet;
  sheet: Sheet;
  /** What both sides changed. `sheet` has the host's value there. */
  conflicts: string[][];
}
export function rebaseDraft<Sheet>(
  base: Sheet,
  draft: Sheet,
  host: Sheet,
): Rebased<Sheet>;
