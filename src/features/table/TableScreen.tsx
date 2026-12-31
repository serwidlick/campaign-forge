import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ErrorBanner } from "@/components/ErrorBanner";
import { PlayerScreen } from "@/features/player/PlayerScreen";
import {
  PlayerPluginButtons,
  PlayerPluginPanel,
} from "@/features/plugins/PlayerPlugins";
import { usePlayerPlugin } from "@/features/plugins/use-player-plugin";
import { useTableRolls } from "@/features/rolls/use-table-rolls";
import { StashLinks } from "@/features/stash/stash-links";
import { remoteSource } from "@/features/player/player-model";
import { readCalendar } from "@/features/timeline/calendar-model";
import { isMobile, isTv } from "@/lib/platform";
import safetyStylesheet from "@/lib/table-safety.css?url";
import { mountTableSafety } from "@/lib/table-safety.js";
import { useTableStore } from "@/stores/table-store";

import { DeviceSettings } from "./DeviceSettings";
import { TableGamesButton, TableGamesPanel } from "./TableGamesPanel";
import { TurnBanner, TurnSettings } from "./TurnAlerts";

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
  const turns = useTableStore((s) => s.turns);
  const plugins = useTableStore((s) => s.plugins);
  const readMarks = useTableStore((s) => s.readMarks);
  const links = useTableStore((s) => s.stash?.links);
  // An Item page opened from the stash or from a row of a sheet.
  const [page, setPage] = useState<{ id: string; nonce: number }>();
  const theories = useTableStore((s) => s.theories);
  // A plugin lies over the player view like the games do. The GM switching
  // it off closes it for good, and so does anything that covers it.
  const {
    plugin,
    open: openPluginById,
    close: closePlugin,
  } = usePlayerPlugin(plugins);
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
      closePlugin();
    }
  }
  // Taking up an invitation from someone's card brings the games up.
  const [showSeen, setShowSeen] = useState(gamesShow);
  if (gamesShow !== showSeen) {
    setShowSeen(gamesShow);
    setPlaying(true);
    // The games cover the plugin; it does not come back when they close.
    closePlugin();
  }
  const showingGames = playing && gamesEnabled && games !== null;

  // Safety and Pause sit above the pages, the games and the plugins, so
  // they are always in reach. The bar shows itself once the host has the
  // safety tools.
  const safety = useTableStore((s) => s.safety);
  const safetyBar = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const parent = safetyBar.current;
    if (!parent || !safety) return;
    const node = mountTableSafety({
      parent,
      stylesheet: safetyStylesheet,
      tv: isTv,
      back: isMobile,
      docked: true,
    });
    safety.attach(node);
    return () => {
      safety.detach();
      node.remove();
    };
  }, [safety]);

  // What the GM asks to have rolled comes up below everything else, in
  // room of its own.
  const rollsBar = useRef<HTMLDivElement | null>(null);
  useTableRolls(rollsBar);

  const source = useMemo(
    () =>
      remoteSource(
        elements,
        session?.playerName ?? "",
        session?.playerId ?? null,
        session?.info.players ?? [],
        readMarks ?? undefined,
        session?.info.searchV1,
        theories ?? undefined,
      ),
    [
      elements,
      session?.playerName,
      session?.playerId,
      session?.info.players,
      session?.info.searchV1,
      readMarks,
      theories,
    ],
  );
  const stashLinks = useMemo(
    () => ({
      links: links ?? [],
      open(id: string) {
        closePlugin();
        setPage((last) => ({ id, nonce: (last?.nonce ?? 0) + 1 }));
      },
    }),
    [links, closePlugin],
  );
  const openEncounter = useCallback(
    (id: string) => {
      setPlaying(false);
      closePlugin();
      setPage((last) => ({ id, nonce: (last?.nonce ?? 0) + 1 }));
    },
    [closePlugin],
  );
  const calendar = useMemo(
    () => readCalendar({ calendar: session?.info.calendar ?? undefined }),
    [session?.info.calendar],
  );

  if (!session) return null;

  // The games and plugins cover the player view, so the banner goes above.
  const covered = showingGames || plugin !== null;
  const turnBanner = turns && (
    <TurnBanner alerts={turns} onOpen={openEncounter} />
  );

  const banner =
    connection === "reconnecting"
      ? `Lost the GM. Trying to reconnect to ${session.address}…`
      : `At the table as ${session.playerName}${session.recognized ? " (paired device)" : ""}. The GM can change what you see at any time.`;

  return (
    <StashLinks.Provider value={stashLinks}>
      <div className="flex h-full flex-col">
        <div ref={safetyBar} className="relative z-[60] shrink-0 bg-ink-900" />
        {covered && turnBanner}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <ErrorBanner />
          <PlayerScreen
            page={page}
            tableCharacterShortcuts
            source={source}
            calendar={calendar}
            title={session.info.name}
            subtitle={session.info.system ?? undefined}
            banner={banner}
            alert={!covered && turnBanner}
            bannerExtra={
              <>
                <PlayerPluginButtons
                  plugins={plugins}
                  onOpen={openPluginById}
                />
                <TableGamesButton
                  enabled={gamesEnabled}
                  turns={gamesTurns}
                  onClick={() => {
                    setPlaying(true);
                    closePlugin();
                  }}
                />
                {turns && <TurnSettings alerts={turns} />}
                <DeviceSettings />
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
            <PlayerPluginPanel plugin={plugin} onClose={closePlugin} />
          )}
        </div>
        {/* Someone writing elsewhere keeps the room the keyboard left. Not
            hidden, or the card could not take the focus. */}
        <div
          ref={rollsBar}
          className="relative z-[60] shrink-0 [html[data-keyboard]_&:not(:focus-within)]:h-0 [html[data-keyboard]_&:not(:focus-within)]:overflow-hidden"
        />
      </div>
    </StashLinks.Provider>
  );
}
