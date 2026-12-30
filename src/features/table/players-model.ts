/**
 * The campaign's players and their paired devices, as stored in
 * `campaign.json` under `players` (see `src-tauri/src/table/players.rs`).
 * Audiences and sheet owners point at a player's stable `id`.
 */
import type { CampaignMeta, PlayerRecord } from "@/lib/types";

export function playersOf(campaign: CampaignMeta | null): PlayerRecord[] {
  const raw = campaign?.players;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    const o = p as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.name !== "string") return [];
    const devices = Array.isArray(o.devices)
      ? o.devices.flatMap((d) => {
          if (!d || typeof d !== "object") return [];
          const x = d as Record<string, unknown>;
          if (typeof x.fingerprint !== "string") return [];
          return [
            {
              fingerprint: x.fingerprint,
              publicKey: typeof x.publicKey === "string" ? x.publicKey : "",
              label: typeof x.label === "string" ? x.label : "",
              addedAt: typeof x.addedAt === "string" ? x.addedAt : "",
              ...(x.playerApp === true && { playerApp: true }),
            },
          ];
        })
      : [];
    return [
      {
        id: o.id,
        name: o.name,
        devices,
        lastSeen: typeof o.lastSeen === "string" ? o.lastSeen : null,
        gm: o.gm === true,
      },
    ];
  });
}

/** Whether the phone app is all this player has. It has no GM view, so they
 *  cannot be made a GM; the host refuses it too. */
export function onlyPlayerApp(player: PlayerRecord): boolean {
  return player.devices.length > 0 && player.devices.every((d) => d.playerApp);
}

export function playerName(players: PlayerRecord[], id: string): string {
  return players.find((p) => p.id === id)?.name ?? "Unknown player";
}

/** Whether this player is a GM anywhere, as the host's `is_gm` has it. */
export function isGm(player: PlayerRecord): boolean {
  return player.gm && !onlyPlayerApp(player);
}

/** The registry with player `id`'s GM standing set to `gm`; the rest as is.
 *  Build it from the campaign as it is now: it replaces the whole list. */
export function withGm(
  players: PlayerRecord[],
  id: string,
  gm: boolean,
): PlayerRecord[] {
  return players.map((p) => (p.id === id ? { ...p, gm } : p));
}

/** The registry with one of player `id`'s devices unpaired; the player
 *  stays. Built from the campaign as it is now, like `withGm`. */
export function withoutDevice(
  players: PlayerRecord[],
  id: string,
  fingerprint: string,
): PlayerRecord[] {
  return players.map((p) =>
    p.id === id
      ? {
          ...p,
          devices: p.devices.filter((d) => d.fingerprint !== fingerprint),
        }
      : p,
  );
}

/** Match visible_to in table/share.rs. An empty list means everyone.
 * A malformed restriction must be repaired before sharing. */
export function audienceOf(element: Record<string, unknown>): string[] | null {
  const ids = element.audience;
  if (ids === undefined) return [];
  if (!Array.isArray(ids)) return null;
  return ids.every(
    (id) =>
      typeof id === "string" &&
      id.length > 0 &&
      !/[\p{White_Space}\p{Cc}]/u.test(id),
  )
    ? ids
    : null;
}

/** "ab12-cd34-…", enough to tell devices apart by eye. */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.split("-").slice(0, 2).join("-") + "…";
}
