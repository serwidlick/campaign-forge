import { useMemo, useState } from "react";

import {
  actingNow,
  type Cell,
  type EncounterData,
} from "@/features/encounters/encounter-model";
import { portraitOf } from "@/features/images/portrait-model";
import { readMap } from "@/features/map/map-model";
import {
  ownsCharacter,
  type PlayerSource,
} from "@/features/player/player-model";
import { errorMessage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";

import { BattleMap } from "./BattleMap";
import type { Token } from "./battle-model";

const PARTY = "#5aa9e6";
const OTHER = "#ef6b6b";

/**
 * The battle map as a player sees it: every public combatant's token, live.
 * A player drags their own character's token while it is their turn; the
 * GM's table decides whether the move stands (`table/share/battle.rs`), and
 * the rule here only saves a pointless round trip.
 */
export function PlayerBoard({
  encounterId,
  data,
  board,
  byId,
  source,
}: {
  encounterId: string;
  data: EncounterData;
  /** The `board` the table serves with a shared encounter. */
  board: unknown;
  byId: ReadonlyMap<string, ElementSummary>;
  source: PlayerSource;
}) {
  const map = useMemo(
    () =>
      board && typeof board === "object" && !Array.isArray(board)
        ? (board as Record<string, unknown>)
        : null,
    [board],
  );
  const usable = useMemo(() => {
    const read = map && readMap(map);
    return !!read && !!read.image && !!read.grid && !!read.width;
  }, [map]);

  // A move shows at once and is forgotten as soon as the table answers with
  // a newer encounter, whether it kept the move or not.
  const [sent, setSent] = useState<{
    from: EncounterData;
    moves: Record<string, Cell>;
  } | null>(null);
  const [refused, setRefused] = useState<{
    from: EncounterData;
    message: string;
  } | null>(null);
  const moves = sent?.from === data ? sent.moves : null;
  const moveToken = source.moveToken;

  const tokens = useMemo(() => {
    const acting = actingNow(data);
    return data.combatants.flatMap((c): Token[] => {
      const cell = moves?.[c.id] ?? c.pos;
      if (!cell) return [];
      const page = c.element ? byId.get(c.element) : undefined;
      const mine =
        !!page && ownsCharacter(page, source.playerName, source.playerId);
      return [
        {
          id: c.id,
          name: c.name,
          cell,
          portrait: page ? portraitOf(page) : null,
          color: page?.type === "character" ? PARTY : OTHER,
          down: c.down,
          acting: acting.has(c.id),
          movable: !!moveToken && mine && acting.has(c.id),
        },
      ];
    });
  }, [data, moves, byId, source.playerName, source.playerId, moveToken]);

  if (!map || !usable) return null;
  const myTurn = tokens.some((t) => t.movable);

  return (
    <section>
      <BattleMap
        board={map}
        tokens={tokens}
        readAsset={source.readAsset}
        scope="player"
        onMove={(id, cell) => {
          if (!moveToken) return;
          setRefused(null);
          setSent({ from: data, moves: { ...moves, [id]: cell } });
          moveToken(encounterId, id, cell).catch((err: unknown) => {
            setSent((now) => (now?.from === data ? null : now));
            setRefused({ from: data, message: errorMessage(err) });
          });
        }}
      />
      {refused?.from === data ? (
        <p role="alert" className="mt-1.5 text-xs text-amber-300">
          {refused.message}
        </p>
      ) : (
        myTurn && (
          <p className="mt-1.5 text-xs text-ember-300">
            Your turn: drag your token to move.
          </p>
        )
      )}
    </section>
  );
}
