import { useContext, useEffect, useMemo, useState } from "react";

import { ownsCharacter } from "@/features/player/player-model";
import { flushPlayerEditors } from "@/features/player/player-saves";
import { Claims } from "@/lib/party-stash.js";
import type { SharedStash } from "@/lib/stash-types";
import { errorMessage, table } from "@/lib/tauri";
import { useTableStore } from "@/stores/table-store";

import { StashList, type StashActions } from "./StashList";
import { StashLinks } from "./stash-links";

const UNSAVED =
  "Your sheet has changes that aren’t saved yet. Open it and sort them out first.";

/** Kept while the panel is closed: a claim may still be without its answer. */
const claims = new Claims();

/** Notes claims the host has listed since, by entry. */
function answered(stash: SharedStash | null) {
  return claims.note(stash?.entries.flatMap((entry) => entry.mine ?? []) ?? []);
}

/**
 * Sends a player's claims. What the sheet still has to save goes first, so a
 * claim can't land under an edit; if that fails nothing is claimed.
 */
function useStashClaims(): StashActions {
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<StashActions["failed"]>(() => new Map());

  function fail(entry: string, message: string | null) {
    setFailed((before) => {
      const next = new Map(before);
      if (message === null) next.delete(entry);
      else next.set(entry, message);
      return next;
    });
  }

  async function run(entry: string, action: () => Promise<unknown>) {
    if (busy !== null) return false;
    setBusy(entry);
    fail(entry, null);
    try {
      if (!(await flushPlayerEditors())) throw UNSAVED;
      await action();
      return true;
    } catch (err) {
      fail(entry, errorMessage(err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  // An answer that got lost can still arrive with the stash itself, and is
  // no error any more then.
  useEffect(() => {
    answered(useTableStore.getState().stash);
    return useTableStore.subscribe((now, before) => {
      if (now.stash === before.stash) return;
      for (const entry of answered(now.stash).keys()) fail(entry, null);
    });
  }, []);

  return {
    busy,
    failed,
    async take(entry, character, amount) {
      if (!amount) {
        fail(entry.id, "Choose how much first.");
        return false;
      }
      return run(entry.id, () =>
        claims.make(
          entry.id,
          character ? { character, ...amount } : amount,
          (claim) => table.claimStash(claim),
        ),
      );
    },
    giveBack(entry, claim) {
      void run(entry.id, () => table.returnStash(claim.id));
    },
  };
}

/** The party stash in the player view of a joined table. */
export function PlayerStash() {
  const stash = useTableStore((s) => s.stash);
  const session = useTableStore((s) => s.session);
  const elements = useTableStore((s) => s.elements);
  const connected = useTableStore((s) => s.connection === "connected");
  const actions = useStashClaims();
  const pages = useContext(StashLinks);
  const characters = useMemo(
    () =>
      elements.filter((e) =>
        ownsCharacter(e, session?.playerName, session?.playerId),
      ),
    [elements, session?.playerName, session?.playerId],
  );
  if (!stash)
    return (
      <p className="text-sm text-ink-400">
        {connected ? "The party stash isn’t open." : "Waiting for the GM…"}
      </p>
    );
  return (
    <StashList
      stash={stash}
      characters={characters}
      paired={!!session?.playerId}
      actions={actions}
      onOpen={pages?.open}
    />
  );
}
