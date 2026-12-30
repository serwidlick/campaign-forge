import type { RosterEntry } from "./types";

/** The section-state id the page hands its tools under. */
export const GM_TOOLS: "gm-tools";

/** What this window can do as a GM, handed to the card with
 *  `setSectionState(GM_TOOLS, tools)`. */
export interface GmTools {
  /** This window hosts the table. */
  host: boolean;
  /** This window is a GM's device at someone else's table. */
  remote: boolean;
  /** The campaign's paired players. `playerApp`: the phone app is all they
   *  have, so they cannot be made a GM. */
  players: { id: string; gm: boolean; playerApp?: boolean }[];
  /** Open here and shared: what Show to shows. */
  element: { id: string; name: string } | null;
  /** The host knows roll requests. */
  rolls?: boolean;
}

export type GmTool =
  "show-to" | "ask-roll" | "make-gm" | "revoke-gm" | "remove";

/** A paired player's id from their roster key, or null (host, guests). */
export function playerIdOf(key: string): string | null;

/** Which tools apply to `entry`, in header order. */
export function gmToolsFor(
  entry: (RosterEntry & { self?: boolean; stale?: boolean }) | null,
  tools: GmTools | null,
): GmTool[];

export const GM_ACTION_IDS: Record<GmTool, string>;

/** Adds the GM's actions to the card. Safe to call more than once. */
export function registerGmCardActions(): void;

export interface GmEventBase {
  key: string;
  name: string;
  section: string;
  /** Shows how it went on the card (and announces it). */
  reply: (text: string) => void;
}

export interface GmShowDetail extends GmEventBase {
  element: string | null;
  everyone: boolean;
}

export interface GmSetGmDetail extends GmEventBase {
  playerId: string | null;
  gm: boolean;
}

export interface GmRemoveDetail extends GmEventBase {
  guest: boolean;
}
