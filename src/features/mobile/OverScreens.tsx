import { useEffect, useRef } from "react";

import { surfaceOf } from "@/features/plugins/surfaces";
import { CharacterSheet5e } from "@/features/templates/CharacterSheet5e";
import { editorPatch } from "@/features/templates/sheet-save";
import { ownsCharacter } from "@/features/player/player-model";
import { PlayerTheories } from "@/features/theories/PlayerTheories";
import gamesStylesheet from "@/lib/table-games.css?url";
import { mountTableGames, type TableGames } from "@/lib/table-games.js";
import type { SharedPlugin } from "@/lib/types";

import { PageWaiting } from "./PageParts";
import { usePhoneApp } from "./phone";
import { OverHeader } from "./ui";
import { usePage } from "./use-page";

/** The minigames: `<table-games>` under the phone's own header. */
export function Games({ games }: { games: TableGames }) {
  const host = useRef<HTMLElement>(null);
  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const node = mountTableGames({ stylesheet: gamesStylesheet, parent });
    games.attach(node);
    return () => {
      games.detach();
      node.remove();
    };
  }, [games]);
  return (
    <>
      <OverHeader title="Games" />
      <main
        ref={host}
        className="min-h-0 flex-1 overflow-y-auto pb-[var(--phone-bottom)]"
      />
    </>
  );
}

export function Plugin({ plugin }: { plugin: SharedPlugin }) {
  const surface = surfaceOf(plugin.id);
  if (!surface?.Surface) return null;
  return (
    <>
      <OverHeader title={plugin.name} />
      <main className="phone-shared min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-[calc(var(--phone-bottom)+16px)]">
        <surface.Surface />
      </main>
    </>
  );
}

export function Theories({ active }: { active: boolean }) {
  const { source, open, back } = usePhoneApp();
  return (
    <>
      <OverHeader title="Theories" />
      <div className="phone-shared relative flex min-h-0 flex-1 flex-col overflow-clip pb-[var(--phone-bottom)]">
        <PlayerTheories
          source={source}
          onOpen={open}
          onBack={back}
          active={active}
        />
      </div>
    </>
  );
}

/** Every field of the sheet, as the desktop app has it. */
export function WholeSheet({ id, active }: { id: string; active: boolean }) {
  const { source, byId } = usePhoneApp();
  const state = usePage(id, active);
  const { page } = state;
  const save = source.updateSheet;
  const mine =
    !!page && ownsCharacter(page, source.playerName, source.playerId);
  return (
    <>
      <OverHeader title={byId.get(id)?.name ?? "Sheet"} sub="The whole sheet" />
      {page ? (
        <main className="phone-shared min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-[calc(var(--phone-bottom)+16px)]">
          {mine && save ? (
            <CharacterSheet5e
              key={page.id}
              element={page}
              onReadLatest={() => source.readElement(page.id)}
              onSave={(sheet, baseVersion, base) =>
                save(page.id, editorPatch(base, sheet), baseVersion)
              }
            />
          ) : (
            <CharacterSheet5e key={page.id} element={page} readOnly />
          )}
        </main>
      ) : (
        <PageWaiting state={state} />
      )}
    </>
  );
}
