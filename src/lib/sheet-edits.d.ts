export type SheetChange =
  { path: string[]; value: unknown } | { path: string[]; remove: true };
export interface SheetPatch {
  version: 1;
  changes: SheetChange[];
}
export function sheetPatch(base: unknown, next: unknown): SheetPatch;
