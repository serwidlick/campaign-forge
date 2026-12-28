import type { ElementSummary, TableChange } from "./types";

export const SETTLE_MS: number;

export interface TurnAlert {
  kind: "up" | "next";
  /** "You’re up, Bram". */
  text: string;
  /** The encounter to open. */
  encounter: string;
  /** One for each combatant: kind, encounter, round and combatant. */
  keys: string[];
}

export interface TurnPrefs {
  show: boolean;
  /** Every buzz on this device, not only the ones for turns. */
  buzz: boolean;
}

/** Whether a combatant the players can't see is acting. */
export function hiddenTurn(encounter: Record<string, unknown>): boolean;
export function readPrefs(): TurnPrefs;

/** One joined table's turn alerts; see turn-alert.js. */
export class TurnAlerts {
  constructor(options?: {
    buzz?: (kind: "turn" | "next") => void;
    buzzing?: (on: boolean) => void;
  });
  readonly alert: TurnAlert | null;
  readonly prefs: TurnPrefs;
  onChange(listener: () => void): () => void;
  receive(
    frame: Pick<TableChange, "safety" | "delta">,
    elements: readonly ElementSummary[],
    mine: (id: string) => boolean,
  ): void;
  connected(online: boolean): void;
  dismiss(): void;
  setPrefs(change: Partial<TurnPrefs>): void;
  dispose(): void;
}
