import { createContext, useContext } from "react";

import type { PlayerSource } from "@/features/player/player-model";
import type { Me } from "@/features/player/player-views";
import type { Calendar } from "@/features/timeline/calendar-model";
import type { Element, ElementSummary } from "@/lib/types";

import type { PhonePresence, PresenceState } from "./phone-presence";
import type { PhoneSafety } from "./use-phone-safety";

export type Tab = "home" | "character" | "map" | "known" | "notes";

/** A screen that lies over the tabs until Back. */
export type Over =
  | { at: "page"; id: string; made?: Element }
  /** The whole sheet, with every field. */
  | { at: "sheet"; id: string }
  | { at: "chat"; person: string }
  | { at: "plugin"; id: string }
  | { at: "games" }
  | { at: "theories" };

/** Which pages "What do we know?" lists: a kind, or one of these. */
export const NEW = "new";
export const UPDATED = "updated";

/** What every phone screen can see and do. */
export interface Phone {
  /** The campaign's name. */
  title: string;
  source: PlayerSource;
  calendar: Calendar;
  me: Me;
  byId: Map<string, ElementSummary>;
  /** The GM as players say it: "Dara", or "the GM"; `start` opens a sentence. */
  gm: { name: string; start: string };
  /** Pages this device has not opened, and those changed since, by name. */
  unread: ElementSummary[];
  changed: ElementSummary[];
  /** Whether this device keeps marks at all. */
  marked: boolean;
  presence: PresenceState;
  port: PhonePresence;
  safety: PhoneSafety | null;
  /** The page the GM is showing now, when it is shared. */
  showing: ElementSummary | null;
  /** The map in the Map tab. */
  mapId: string | null;

  /** Goes to a page, wherever it lives. */
  open: (id: string) => void;
  go: (tab: Tab) => void;
  push: (over: Over) => void;
  back: () => void;
  /** "What do we know?", narrowed to a kind, NEW or UPDATED. */
  list: (filter: string | null) => void;
  /** Gets up from the table, once everything is saved. */
  leaveTable: () => void;
  /** Who is here, and everything else about the table. */
  openTable: () => void;
  /** Says what just happened, with a way to take it back. */
  say: (text: string, undo?: () => void) => void;
  /** A failed save was sorted out: its reminder can go. */
  settled: () => void;
}

export const PhoneContext = createContext<Phone | null>(null);

export function usePhoneApp(): Phone {
  const phone = useContext(PhoneContext);
  if (!phone) throw new Error("Not on the phone's table.");
  return phone;
}
