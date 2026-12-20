/**
 * The pure parts of the plugin menu: the audiences a GM can pick and who
 * each one covers. The rules themselves live in Rust
 * (src-tauri/src/storage/plugins.rs); this only mirrors them for the screen.
 */
import type { PluginAudience, SharedPlugin } from "@/lib/types";

export interface AudienceChoice {
  id: PluginAudience;
  label: string;
  /** What picking it means, said to the GM. */
  hint: string;
}

export const AUDIENCES: readonly AudienceChoice[] = [
  { id: "off", label: "Off", hint: "Nobody has it." },
  {
    id: "everyone",
    label: "Everyone",
    hint: "You and every player at the table have it.",
  },
  {
    id: "gm",
    label: "GM only",
    hint: "Only GMs have it: you and anyone seated as a GM.",
  },
  {
    id: "players",
    label: "Players only",
    hint: "Players at the table have it; you and other GMs do not.",
  },
];

export function audienceHint(audience: PluginAudience): string {
  return AUDIENCES.find((a) => a.id === audience)?.hint ?? "";
}

export function onForGm(audience: PluginAudience): boolean {
  return audience === "everyone" || audience === "gm";
}

export function onForPlayers(audience: PluginAudience): boolean {
  return audience === "everyone" || audience === "players";
}

/**
 * Who a plugin is switched on for, read from the campaign's settings as
 * Rust reads them: only one of the four words under a `plugins` object
 * counts, and anything else is off.
 */
export function audienceIn(
  campaign: Record<string, unknown> | null | undefined,
  id: string,
): PluginAudience {
  const settings = campaign?.plugins;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return "off";
  }
  const word = (settings as Record<string, unknown>)[id];
  return AUDIENCES.find((a) => a.id === word)?.id ?? "off";
}

/**
 * Where a key moves a radio group's choice from `at`, among `count`: the
 * arrows step and wrap, Home and End jump. Null for any other key.
 */
export function radioTarget(
  key: string,
  at: number,
  count: number,
): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (at + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (at - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * The plugin a player has open, if the GM still has it on for them and this
 * version of the app can show it. The GM switching it off closes it.
 */
export function openPlugin(
  shared: readonly SharedPlugin[],
  openId: string | null,
  known: (id: string) => boolean,
): SharedPlugin | null {
  if (openId === null || !known(openId)) return null;
  return shared.find((p) => p.id === openId) ?? null;
}
