import { workings } from "@/lib/table-rolls.js";
import type { RollCandidate, RollRequest, RollTarget } from "@/lib/types";

/** Names a candidate: someone with two characters is there twice. */
export function candidateKey(c: {
  person: string;
  character: string | null;
}): string {
  return `${c.person} ${c.character ?? ""}`;
}

/** "Ayla (Ana)", or just the person when they have no character. */
export function candidateLabel(c: RollCandidate): string {
  return c.character && c.name !== c.personName
    ? `${c.name} (${c.personName})`
    : c.name;
}

/** Why there is no result, or how it came about. */
export function targetNote(target: RollTarget): string {
  const { result } = target;
  if (result) {
    const how = workings(result);
    return result.typed
      ? "typed"
      : how
        ? `rolled in the app: ${how}`
        : "rolled in the app";
  }
  if (target.gone) return "no longer theirs to roll";
  if (!target.ready) return `${target.name}’s app needs an update`;
  return "waiting";
}

/** Still expected to answer. */
export function isWaiting(target: RollTarget): boolean {
  return !target.result && !target.gone;
}

export interface RowRoll {
  request: string;
  target: RollTarget;
}

/** The unused initiative asked for in this encounter, by combatant row. */
export function rowRolls(
  requests: RollRequest[] | null,
  encounter: string,
): Map<string, RowRoll> {
  const rows = new Map<string, RowRoll>();
  for (const request of requests ?? []) {
    if (request.encounter !== encounter) continue;
    for (const target of request.targets) {
      if (target.row && !target.used)
        rows.set(target.row, { request: request.id, target });
    }
  }
  return rows;
}
