import { createContext, useContext } from "react";

import { useStashStore } from "@/stores/stash-store";
import { useCampaignStore } from "@/stores/campaign-store";
import type { SharedStash } from "@/lib/stash-types";

import { itemOfRow } from "./stash-model";

export interface PlayerLinks {
  /** Worked out by the host for this player; never stored on a sheet. */
  links: NonNullable<SharedStash["links"]>;
  /** Shows a page in the player view. */
  open: (id: string) => void;
}

/** What a player view knows about the rows of its sheets. */
export const StashLinks = createContext<PlayerLinks | null>(null);

/**
 * The Item page a sheet's row came from, for whoever is looking. `asGm` is
 * the GM's own editor: only that may use what the GM's stash says.
 */
export function useRowItem(character: string, row: string, asGm: boolean) {
  const player = useContext(StashLinks);
  const kept = useStashStore((s) =>
    asGm ? itemOfRow(s.view, character, row) : null,
  );
  const select = useCampaignStore((s) => s.select);
  if (asGm) return kept ? () => void select(kept) : null;
  const item = player?.links.find(
    (link) => link.character === character && link.row === row,
  )?.item;
  return item && player ? () => player.open(item) : null;
}
