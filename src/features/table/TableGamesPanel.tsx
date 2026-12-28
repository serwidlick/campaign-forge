import { ArrowLeft, Dices } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/Button";
import gamesStylesheet from "@/lib/table-games.css?url";
import {
  mountTableGames,
  type TableGames,
  type TableGamesElement,
} from "@/lib/table-games.js";

import { useRemoteBack } from "./use-remote-back";

/**
 * The minigames, over the player view: the self-contained `<table-games>`
 * element (src/lib/games/) fed by the store's controller, which keeps the
 * boards while this panel is closed. Meant to be left the moment the GM
 * is ready: Back is always one tap away, and nothing here is lost by it.
 */
export function TableGamesPanel({
  games,
  onClose,
}: {
  games: TableGames;
  onClose: () => void;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  useRemoteBack(onClose);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const node: TableGamesElement = mountTableGames({
      stylesheet: gamesStylesheet,
      parent,
    });
    games.attach(node);
    return () => {
      games.detach();
      node.remove();
    };
  }, [games]);

  return (
    <div
      data-tv-scope
      className="absolute inset-0 z-20 flex flex-col bg-ink-950"
    >
      <div className="flex items-center gap-3 border-b border-ink-800 bg-ink-900 px-3 py-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft size={13} /> Back to the table
        </Button>
        <span className="flex items-center gap-2 text-sm font-medium text-ink-200">
          <Dices size={15} className="text-ember-400" /> Games
        </span>
        <span className="ml-auto text-xs text-ink-500">
          Drop a game whenever the GM is ready.
        </span>
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-y-auto" />
    </div>
  );
}

/** The Games button for a player's banner: hidden until the GM switches
 *  the games on; a badge counts the games waiting for this player's move. */
export function TableGamesButton({
  enabled,
  turns,
  onClick,
}: {
  enabled: boolean;
  turns: number;
  onClick: () => void;
}) {
  if (!enabled) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      className="relative text-ember-200 hover:bg-ember-500/15"
      title={
        turns > 0
          ? `${turns} game${turns === 1 ? "" : "s"} waiting for your move`
          : "Minigames while the GM gets set up"
      }
    >
      <Dices size={13} /> Games
      {turns > 0 && (
        <span className="ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-ember-400 px-1 text-[11px] font-semibold text-ink-950">
          {turns}
        </span>
      )}
    </Button>
  );
}
