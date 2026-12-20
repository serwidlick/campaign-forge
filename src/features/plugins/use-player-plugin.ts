import { useCallback, useState } from "react";

import type { SharedPlugin } from "@/lib/types";

import { openPlugin } from "./plugin-model";
import { hasPanel } from "./surfaces";

/**
 * The plugin a player has open over their view, out of those the GM has on
 * for players. One that stops being available is closed for good: if the GM
 * switches it back on later, the player opens it again themselves.
 */
export function usePlayerPlugin(shared: readonly SharedPlugin[]) {
  const [openId, setOpenId] = useState<string | null>(null);
  // Only a plugin with a panel can be open: chat, which lives on the
  // bubbles, never is.
  const plugin = openPlugin(shared, openId, hasPanel);
  // Forgotten during render, as soon as the list no longer has it, so it
  // cannot come back by itself.
  if (openId !== null && plugin === null) setOpenId(null);
  const close = useCallback(() => setOpenId(null), []);
  return { plugin, open: setOpenId, close };
}
