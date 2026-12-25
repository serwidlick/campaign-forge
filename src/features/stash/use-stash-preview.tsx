import { ArrowLeft, Backpack } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { ownsCharacter } from "@/features/player/player-model";
import type { SharedStash } from "@/lib/stash-types";
import { stash as stashApi } from "@/lib/tauri";
import type { ElementSummary, PlayerRecord } from "@/lib/types";
import { useStashStore } from "@/stores/stash-store";

import { StashList } from "./StashList";
import type { PlayerLinks } from "./stash-links";

/**
 * The party stash in the GM's player preview: what the chosen player gets,
 * projected by the same Rust code, with nothing to take.
 */
export function useStashPreview(
  active: boolean,
  player: PlayerRecord | undefined,
  elements: readonly ElementSummary[],
) {
  // Reread whenever the GM's own copy is: both come from the same file.
  const view = useStashStore((s) => (active ? s.view : null));
  const playerId = player?.id ?? null;
  const [shown, setShown] = useState<{
    player: string | null;
    stash: SharedStash | null;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<{ id: string; nonce: number }>();
  useEffect(() => {
    if (!view) return;
    let stale = false;
    stashApi.shared(playerId).then(
      (stash) => {
        if (!stale) setShown({ player: playerId, stash });
      },
      () => {
        if (!stale) setShown(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [view, playerId]);
  // Never one player's view under another's name.
  const stash = view && shown?.player === playerId ? shown.stash : null;
  const links = useMemo<PlayerLinks>(
    () => ({
      links: stash?.links ?? [],
      open(id) {
        setOpen(false);
        setPage((last) => ({ id, nonce: (last?.nonce ?? 0) + 1 }));
      },
    }),
    [stash],
  );
  // Leaving the preview puts the stash away and forgets the page.
  if (!active && (open || page)) {
    setOpen(false);
    setPage(undefined);
  }
  return {
    /** For the sheets inside the preview. */
    links,
    /** The page asked for from the stash or from a sheet. */
    page,
    button: stash && (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        className="text-ember-200 hover:bg-ember-500/15"
      >
        <Backpack size={13} /> Party stash
      </Button>
    ),
    panel: open && stash && (
      <div className="absolute inset-0 z-20 flex flex-col bg-ink-950">
        <div className="flex items-center gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2">
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            <ArrowLeft size={13} /> Back to the preview
          </Button>
          <span className="text-sm text-ink-300">
            Party stash as {player?.name ?? "anyone"} sees it
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto max-w-xl">
            <StashList
              stash={stash}
              characters={
                player
                  ? elements.filter((e) =>
                      ownsCharacter(e, player.name, player.id),
                    )
                  : []
              }
              paired={player !== undefined}
              onOpen={links.open}
            />
          </div>
        </div>
      </div>
    ),
  };
}
