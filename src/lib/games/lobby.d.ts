import type { GameRoom, RosterEntry } from "../types";

/** Whether someone can be asked to join the room you are waiting in. */
export function canInvite(
  entry: RosterEntry,
  room: GameRoom | null | undefined,
  options?: { me?: RosterEntry | null; rules?: unknown },
): boolean;
