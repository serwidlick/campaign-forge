import type { Element, ElementSummary } from "@/lib/types";
import {
  nextTurn,
  prevTurn,
  readEncounter,
  startEncounter,
} from "./encounter-model";

const steps = { start: startEncounter, next: nextTurn, previous: prevTurn };
export type TurnAction = keyof typeof steps;

/** List timestamps only distinguish seconds. A second GM can change the
 * roster, sharing or active turn within that same second. */
export function sameTurn(snapshot: ElementSummary, current: Element) {
  return (
    current.type === "encounter" &&
    snapshot.type === current.type &&
    snapshot.id === current.id &&
    snapshot.updatedAt === current.updatedAt &&
    (snapshot.version === undefined || snapshot.version === current.version) &&
    snapshot.status === current.status &&
    snapshot.round === current.round &&
    snapshot.turn === current.turn &&
    snapshot.shared === current.shared &&
    JSON.stringify(snapshot.audience) === JSON.stringify(current.audience) &&
    JSON.stringify(snapshot.combatants) === JSON.stringify(current.combatants)
  );
}

/** Compute exactly the changes a GM can make from Scenes. The encounter
 * editor can repair bad rows, but a shortcut must never silently skip one,
 * clamp an invalid index or turn a finished encounter back into a new one. */
export function sceneTurn(encounter: ElementSummary, action: TurnAction) {
  const { combatants, status, round, turn } = encounter;
  if (
    encounter.type !== "encounter" ||
    !Array.isArray(combatants) ||
    combatants.some(
      (row) =>
        !row ||
        typeof row !== "object" ||
        Array.isArray(row) ||
        ("down" in row && typeof row.down !== "boolean"),
    ) ||
    !combatants.some((row) => !row.down)
  )
    return;

  const data = readEncounter(encounter);
  if (action === "start") {
    if (
      (status !== undefined && status !== "planned") ||
      // Sorting a planned encounter follows the original first combatant.
      // Starting always selects the first standing row in the new order.
      (turn !== undefined && turn !== data.turn) ||
      (round !== undefined && round !== 0)
    )
      return;
  } else if (
    status !== "running" ||
    turn !== data.turn ||
    round !== data.round ||
    !Number.isSafeInteger(round)
  )
    return;

  const next = steps[action](data);
  if (next === data || !Number.isSafeInteger(next.round)) return;
  return { status: next.status, round: next.round, turn: next.turn };
}
