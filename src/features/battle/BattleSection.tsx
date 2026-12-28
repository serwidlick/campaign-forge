import { Grid3x3, Map as MapIcon, X } from "lucide-react";
import { lazy, Suspense, useMemo, useRef } from "react";

import { Button } from "@/components/Button";
import { DragPreview } from "@/components/DragPreview";
import { useDragOnto } from "@/components/use-drag-onto";
import {
  actingNow,
  type Cell,
  type EncounterData,
} from "@/features/encounters/encounter-model";
import { portraitOf } from "@/features/images/portrait-model";
import { readMap } from "@/features/map/map-model";
import { storage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";

import { cellAt, freeCellNear, type Token } from "./battle-model";
import type { BoardHandle } from "./BattleMap";

// The board brings Leaflet with it; an encounter with no map never loads it.
const BattleMap = lazy(() =>
  import("./BattleMap").then((m) => ({ default: m.BattleMap })),
);

const PARTY = "#5aa9e6";
const FOE = "#ef6b6b";
const ONE_OFF = "#cfd4df";

/**
 * The GM's battle board inside an encounter: pick the map the fight is
 * played on, put each combatant's token on it and move them as the fight
 * goes. The GM may move every token at any time.
 */
export function BattleSection({
  data,
  elements,
  onMap,
  onPlace,
  onOpen,
}: {
  data: EncounterData;
  elements: ElementSummary[];
  onMap: (map: string | null) => void;
  onPlace: (id: string, cell: Cell | null) => void;
  onOpen: (id: string, pane: boolean) => void;
}) {
  const pages = useMemo(
    () => new Map(elements.map((page) => [page.id, page])),
    [elements],
  );
  const maps = useMemo(
    () =>
      elements
        .filter((page) => page.type === "map")
        .sort((a, b) => a.name.localeCompare(b.name)),
    [elements],
  );
  const mapId = data.battle?.map ?? null;
  const map = mapId ? pages.get(mapId) : undefined;
  const board = useMemo(
    () => (map?.type === "map" ? readMap(map) : null),
    [map],
  );
  const grid = board?.grid ?? null;

  const tokens = useMemo(() => {
    const acting = actingNow(data);
    return data.combatants.flatMap((c): Token[] => {
      if (!c.pos) return [];
      const page = c.element ? pages.get(c.element) : undefined;
      return [
        {
          id: c.id,
          name: c.name,
          cell: c.pos,
          portrait: page ? portraitOf(page) : null,
          color: !page ? ONE_OFF : page.type === "character" ? PARTY : FOE,
          down: c.down,
          acting: acting.has(c.id),
          movable: true,
        },
      ];
    });
  }, [data, pages]);

  function placeNearCentre(id: string) {
    if (!board || !grid || !board.width || !board.height) return;
    const centre = cellAt(grid, { x: board.width / 2, y: board.height / 2 });
    const cell = freeCellNear(
      grid,
      board.width,
      board.height,
      centre,
      tokens.map((t) => t.cell),
    );
    if (cell) onPlace(id, cell);
  }

  const canPlace = !!board?.image && !!grid;
  const tray = canPlace && data.combatants.length > 0;
  const shown = useRef<BoardHandle>(null);
  const chips = useRef<HTMLUListElement>(null);
  const preview = useDragOnto(chips, !tray, (id, x, y) => {
    const cell = shown.current?.cellAt(x, y);
    if (cell) onPlace(id, cell);
  });

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
          Battle map
        </h2>
        <select
          value={map ? map.id : ""}
          onChange={(e) => onMap(e.target.value || null)}
          aria-label="Battle map"
          title="The map this fight is played on. Changing it takes every token off the board."
          className="rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm text-ink-100 outline-none focus:border-ember-500"
        >
          <option value="">None</option>
          {maps.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {readMap(m).grid ? "" : " (no grid)"}
            </option>
          ))}
        </select>
        {map && (
          <Button
            size="sm"
            variant="ghost"
            onClick={(e) => onOpen(map.id, e.ctrlKey || e.metaKey)}
            title="Open the map to change its image or grid · Ctrl+click opens beside"
          >
            <MapIcon size={14} /> Open map
          </Button>
        )}
      </div>

      {mapId && !map && (
        <p className="mt-2 text-xs text-amber-300">
          The map this encounter was played on is no longer in the campaign.
          Pick another.
        </p>
      )}
      {!mapId && maps.length === 0 && (
        <p className="mt-2 text-xs text-ink-500">
          Create a Map element with your battle map image to play this fight on
          a grid.
        </p>
      )}

      {map && board && (
        <>
          {!canPlace && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-300">
              <Grid3x3 size={13} />
              {board.image
                ? "This map has no grid yet. Open the map and press Grid to set its squares."
                : "This map has no image yet. Open the map and import one."}
            </p>
          )}
          <div className="mt-2">
            <Suspense
              fallback={
                <div role="status" className="p-2 text-xs text-ink-500">
                  Opening the battle map…
                </div>
              }
            >
              <BattleMap
                board={map}
                tokens={tokens}
                readAsset={storage.readAsset}
                scope="local"
                onMove={onPlace}
                ref={shown}
              />
            </Suspense>
          </div>
          {canPlace && !("fog" in map) && data.combatants.length > 0 && (
            <p className="mt-2 text-xs text-ink-400">
              Placed tokens can appear on a TV even when their pages are
              private. Tick <strong>Show on screen</strong> to add the name and
              portrait.
              {data.combatants.some((c) => c.pos && c.element) &&
                " Check older encounters before presenting. Use × to remove any tokens you want to hide."}
            </p>
          )}
          {tray && (
            <ul ref={chips} className="mt-2 flex flex-wrap gap-1.5">
              {data.combatants.map((c) =>
                c.pos ? (
                  <li
                    key={c.id}
                    className="flex items-center gap-1 rounded-full border border-ink-700 bg-ink-800 py-0.5 pl-2.5 pr-1 text-xs text-ink-200"
                  >
                    {c.name}
                    <button
                      type="button"
                      onClick={() => onPlace(c.id, null)}
                      title="Take off the map"
                      aria-label={`Take ${c.name} off the map`}
                      className="rounded-full p-0.5 text-ink-500 hover:bg-ink-700 hover:text-ink-100"
                    >
                      <X size={11} />
                    </button>
                  </li>
                ) : (
                  <li key={c.id}>
                    <button
                      type="button"
                      data-drag-source={c.id}
                      onClick={() => placeNearCentre(c.id)}
                      title="Drag onto the map, or click to place near the middle"
                      className="cursor-grab rounded-full border border-dashed border-ink-600 px-2.5 py-0.5 text-xs text-ink-400 hover:border-ember-500 hover:text-ember-200"
                    >
                      + {c.name}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
          <DragPreview box={preview} />
        </>
      )}
    </div>
  );
}
