import type { RosterEntry } from "../types";

type Person = Pick<RosterEntry, "role"> &
  Partial<RosterEntry> & { general?: boolean };

/** Whether you may write to `them` under the table's message rules. */
export function mayMessage(
  me: Person | null,
  them: Person | null,
  rules: unknown,
): boolean;
/** "Bo is typing", "Ava and Bo are typing"; "" for nobody. */
export function typingWords(names: string[]): string;
/** Why the rules keep you from writing to `them`, or null. */
export function messagingRefused(
  me: Person | null,
  them: Person | null,
  rules: unknown,
): string | null;
/** Why the message box is off, or null when it is on. */
export function composerBlocked(
  state: unknown,
  me: Person | null,
  them: Person,
): string | null;
