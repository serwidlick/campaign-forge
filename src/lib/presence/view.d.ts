import type { RosterEntry } from "../types";

export type ShownPerson = RosterEntry & {
  /** The person holding this device. */
  self?: boolean;
  /** Last known, while the host cannot be reached. */
  stale?: boolean;
};

export function viewRoster(
  roster: readonly RosterEntry[],
  options?: { you?: string | null; offline?: boolean },
): ShownPerson[];
