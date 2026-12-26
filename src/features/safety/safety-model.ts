import type { SafetyList, TablePlayer } from "@/lib/types";

/** Limits as Rust checks them (src-tauri/src/storage/safety.rs). */
export const MAX_TEXT = 200;
export const MAX_ENTRIES = 50;

export const LIST_NAMES: Record<SafetyList, string> = {
  lines: "Lines",
  veils: "Veils",
};

export function otherList(list: SafetyList): SafetyList {
  return list === "lines" ? "veils" : "lines";
}

/** People at the table on an app from before the pause button, each once.
 *  Someone who also has an up-to-date device open sees pauses there. */
export function needsUpdate(
  players: readonly TablePlayer[] | undefined,
): string[] {
  const online = (players ?? []).filter((p) => p.online);
  const person = (p: TablePlayer) => p.playerId ?? p.token;
  const current = new Set(online.filter((p) => p.safetyV1).map(person));
  const names = new Map<string, string>();
  for (const p of online) {
    if (!current.has(person(p))) names.set(person(p), p.name);
  }
  return [...names.values()];
}
