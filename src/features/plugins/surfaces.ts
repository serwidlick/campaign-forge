/**
 * What each built-in plugin puts on screen, by plugin id. The list of
 * plugins and who may have them comes from Rust; this is only the UI half.
 * A plugin with no entry here (one from a newer host, say) is simply not
 * shown on this device.
 *
 * To add a plugin: list it in `BUILT_IN` (src-tauri/src/storage/plugins.rs)
 * and give it a surface here. The same surface serves the GM's Plugins
 * screen and the player view, unless it has a `GmSurface` for the former.
 *
 * A plugin that already has its place on screen has no panel to open and
 * says where it is instead (`where`). Chat is one: it lives on the
 * presence bubbles that float over every screen (src/lib/presence/), so
 * it stays within reach while the map or a scene is showing, with its
 * unread counts on the bubbles. The theory board is another: it is an
 * area of the player view, and a button in the GM's sidebar.
 */
import {
  Backpack,
  Dice5,
  Lightbulb,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import { deferredPanel } from "@/components/deferred-panel";

import { DiceTray } from "./DiceTray";

export interface PluginSurface {
  icon: LucideIcon;
  /** The panel it opens in, for a plugin that has one. */
  Surface?: ComponentType;
  /** The GM's own panel, where that is a different one. It prepares what
   *  players get, so it stays open to the GM under Players only. */
  GmSurface?: ComponentType;
  /** Where to find it, for a plugin that is already on screen. */
  where?: string;
  /** What being off means, for a plugin whose absence would be missed. */
  whenOff?: string;
}

const PlayerStash = deferredPanel(() =>
  import("@/features/stash/PlayerStash").then((m) => m.PlayerStash),
);
const StashEditor = deferredPanel(() =>
  import("@/features/stash/StashEditor").then((m) => m.StashEditor),
);

const SURFACES = new Map<string, PluginSurface>([
  ["dice-tray", { icon: Dice5, Surface: DiceTray }],
  [
    "party-stash",
    { icon: Backpack, Surface: PlayerStash, GmSurface: StashEditor },
  ],
  [
    "chat",
    {
      icon: MessagesSquare,
      where:
        "Chat is on the bubbles at the edge of the window while a table is open: Table is the conversation for everyone, and each person's bubble is a private one. Unread messages are counted on the bubbles.",
      whenOff:
        "While chat is off nobody at the table can send or read messages, and the Table bubble is hidden. Tables from before plugins had chat for everyone: choose Everyone to have that back.",
    },
  ],
  [
    "theories",
    {
      icon: Lightbulb,
      where:
        "Players open the board from Theories in their view. Yours is in the sidebar, to read, unless only players have it. Update every computer that hosts this campaign. On an older version, sharing the board’s page shows every pin to everyone.",
      whenOff:
        "While this is off for players nobody can open or change the board. What they wrote stays in the campaign folder.",
    },
  ],
]);

export function surfaceOf(id: string): PluginSurface | null {
  return SURFACES.get(id) ?? null;
}

/** Whether this version of the app has a panel to open for `id`. */
export function hasPanel(id: string): boolean {
  return SURFACES.get(id)?.Surface !== undefined;
}
