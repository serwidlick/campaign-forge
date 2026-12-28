/**
 * The party stash as Rust sends it. The `Shared…` types are what players
 * get (src-tauri/src/table/share/stash.rs), the others are the GM's
 * (src-tauri/src/storage/stash.rs).
 */

/** Amounts by the coin's name. */
export type Coins = Record<string, number>;

/** `writing` and `returning` were interrupted between the two files. */
export type ClaimState =
  "asked" | "writing" | "done" | "returning" | "returned" | "refused";

export interface SharedStash {
  /** False once, when the stash closes for someone who had it open. */
  open: boolean;
  /** Taking something waits for the GM. */
  approval?: boolean;
  /** The campaign keeps no sheets: players hold things themselves. */
  held?: boolean;
  entries: SharedStashEntry[];
  /** Which rows of the sheets this person can open came from which page. */
  links?: { character: string; row: string; item: string }[];
}

export interface SharedStashEntry {
  id: string;
  name: string;
  /** What is left, in one of the two. */
  qty?: number;
  coins?: Coins;
  weight?: string;
  notes?: string;
  /** Its Item page, for someone who can open that. */
  item?: string;
  claimedBy?: string[];
  mine?: OwnClaim[];
}

export interface OwnClaim {
  id: string;
  state: ClaimState;
  qty?: number;
  coins?: Coins;
}

/** A player taking something. Never says what it is. */
export interface StashClaimInput {
  id: string;
  entry: string;
  character?: string;
  qty?: number;
  coins?: Coins;
}

export interface StashEntry {
  id: string;
  state: "prepared" | "offered";
  item: string | null;
  name: string | null;
  qty: number | null;
  coins: Coins | null;
  remainingQty: number | null;
  remainingCoins: Coins | null;
  weight: string;
  notes: string;
  gmNotes: string;
  /** What players call it. */
  publicName: string;
  problem: string | null;
}

export interface StashClaim {
  id: string;
  entry: string;
  character: string | null;
  by: string | null;
  byName: string;
  /** Handed over by the GM rather than taken. */
  given: boolean;
  qty: number | null;
  coins: Coins | null;
  row: string | null;
  state: ClaimState;
  at: string;
  /** For an interrupted item: whether its row is on the sheet now. */
  onSheet?: boolean;
}

export interface StashView {
  campaignId: string;
  readOnly: boolean;
  approval: boolean;
  units: string[];
  entries: StashEntry[];
  claims: StashClaim[];
  notes: string;
  problems: string[];
  copies: string[];
}

export type StashFields = Partial<
  Pick<
    StashEntry,
    "state" | "item" | "name" | "qty" | "coins" | "weight" | "notes" | "gmNotes"
  >
>;

export type StashChange =
  | { kind: "add"; id: string; fields: StashFields }
  | {
      kind: "update";
      id: string;
      expected: StashFields;
      fields: StashFields;
    }
  | { kind: "remove"; id: string; expected: StashFields }
  | {
      kind: "settings";
      expected: { approval?: boolean; units?: string[] };
      fields: { approval?: boolean; units?: string[] };
    }
  | { kind: "notes"; expected: string; text: string };

export interface StashGift {
  campaignId: string;
  id: string;
  entry: string;
  character?: string;
  player?: string;
  qty?: number;
  coins?: Coins;
}

export type StashSettlement =
  "approve" | "refuse" | "undo" | "returnOnly" | "finish" | "putBack";
