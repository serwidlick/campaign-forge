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

const GONE = "no longer theirs to roll";

/** Why there is no result, or how it came about. */
export function targetNote(target: RollTarget): string {
  const { result } = target;
  if (result) {
    const how = workings(result);
    const came = result.typed
      ? "typed"
      : how
        ? `rolled in the app: ${how}`
        : "rolled in the app";
    return target.gone ? `${came}, ${GONE}` : came;
  }
  if (target.gone) return GONE;
  if (!target.ready) return `${target.name}’s app needs an update`;
  return "waiting";
}

/** Still expected to answer. */
export function isWaiting(target: RollTarget): boolean {
  return !target.result && !target.gone;
}

/** Whether asking again would throw something away: an answer not used yet,
 *  or a card the player may be filling in. */
export function isOpen(target: RollTarget): boolean {
  return target.result !== null || isWaiting(target);
}

/** How far a request is. A roll closed without an answer is not "in". */
export function progress(targets: RollTarget[]): string {
  const waiting = targets.filter(isWaiting).length;
  const lost = targets.filter((t) => !t.result && !isWaiting(t)).length;
  const parts = [];
  if (waiting) parts.push(`Waiting for ${waiting} of ${targets.length} rolls.`);
  if (lost)
    parts.push(`${lost} ${lost === 1 ? "roll" : "rolls"} can’t be answered.`);
  return parts.join(" ") || "Every roll is in.";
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
