import { useMemo, useState } from "react";

import { ErrorBanner } from "@/components/ErrorBanner";
import { PlayerScreen } from "@/features/player/PlayerScreen";
import {
  PlayerPluginButtons,
  PlayerPluginPanel,
} from "@/features/plugins/PlayerPlugins";
import { openPlugin } from "@/features/plugins/plugin-model";
import { surfaceOf } from "@/features/plugins/surfaces";
import { remoteSource } from "@/features/player/player-model";
import { readCalendar } from "@/features/timeline/calendar-model";
import { useTableStore } from "@/stores/table-store";

import { TableGamesButton, TableGamesPanel } from "./TableGamesPanel";

/** A player sitting at a GM's table: the player view, fed over the network. */
export function TableScreen() {
  const session = useTableStore((s) => s.session);
  const elements = useTableStore((s) => s.elements);
  const connection = useTableStore((s) => s.connection);
  const spotlight = useTableStore((s) => s.spotlight);
  const leave = useTableStore((s) => s.leave);
  const games = useTableStore((s) => s.games);
  const gamesEnabled = useTableStore((s) => s.gamesEnabled);
  const gamesTurns = useTableStore((s) => s.gamesTurns);
  const gamesShow = useTableStore((s) => s.gamesShow);
  const plugins = useTableStore((s) => s.plugins);
  // A plugin lies over the player view like the games do. It is looked up
  // in what the GM has on for players, so switching it off closes it.
  const [pluginId, setPluginId] = useState<string | null>(null);
  const plugin = openPlugin(plugins, pluginId, (id) => surfaceOf(id) !== null);
  // The games lie over the player view, so what the player had open on
  // the table is still there when they come back. The GM switching the
  // games off hides them; the GM showing something brings the player back
  // to the table (adopted during render, once per spotlight, so it never
  // fights the player's own taps).
  const [playing, setPlaying] = useState(false);
  const [spotlightSeen, setSpotlightSeen] = useState<number | null>(
    spotlight?.seq ?? null,
  );
  if ((spotlight?.seq ?? null) !== spotlightSeen) {
    setSpotlightSeen(spotlight?.seq ?? null);
    if (spotlight) {
      setPlaying(false);
      setPluginId(null);
    }
  }
  // Taking up an invitation from someone's card brings the games up.
  const [showSeen, setShowSeen] = useState(gamesShow);
  if (gamesShow !== showSeen) {
    setShowSeen(gamesShow);
    setPlaying(true);
  }
  const showingGames = playing && gamesEnabled && games !== null;

  const source = useMemo(
    () =>
      remoteSource(
        elements,
        session?.playerName ?? "",
        session?.playerId ?? null,
        session?.info.players ?? [],
      ),
    [elements, session?.playerName, session?.playerId, session?.info.players],
  );
  const calendar = useMemo(
    () => readCalendar({ calendar: session?.info.calendar ?? undefined }),
    [session?.info.calendar],
  );

  if (!session) return null;

  const banner =
    connection === "reconnecting"
      ? `Lost the GM. Trying to reconnect to ${session.address}…`
      : `At the table as ${session.playerName}${session.recognized ? " (paired device)" : ""}. The GM can change what you see at any time.`;

  return (
    <div className="relative flex h-full flex-col">
      <ErrorBanner />
      <PlayerScreen
        tableCharacterShortcuts
        source={source}
        calendar={calendar}
        title={session.info.name}
        subtitle={session.info.system ?? undefined}
        banner={banner}
        bannerExtra={
          <>
            <PlayerPluginButtons plugins={plugins} onOpen={setPluginId} />
            <TableGamesButton
              enabled={gamesEnabled}
              turns={gamesTurns}
              onClick={() => setPlaying(true)}
            />
          </>
        }
        exitLabel="Leave table"
        onExit={() => void leave()}
        focus={
          spotlight ? { id: spotlight.id, nonce: spotlight.seq } : undefined
        }
      />
      {showingGames && (
        <TableGamesPanel games={games} onClose={() => setPlaying(false)} />
      )}
      {plugin && !showingGames && (
        <PlayerPluginPanel plugin={plugin} onClose={() => setPluginId(null)} />
      )}
    </div>
  );
}
