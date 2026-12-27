import { useContext } from "react";
import { InspectorSection } from "./InspectorSection";
import { LayerZoom } from "./LayerZoom";
import type { SceneItem } from "./model";
import { choice } from "./scene-style";
import { SceneChecks } from "./scene-checks";
import { SceneScreens } from "./screen-context";
import type { MapNavigation } from "./use-scene-map";

export function MapControls({
  item,
  interacting,
  endBurst,
  change,
}: {
  item: SceneItem;
  interacting: boolean;
  endBurst?: () => void;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;
}) {
  const view = item.view ?? {
    center: [0.5, 0.5] as [number, number],
    zoom: 1,
  };
  const battle = item.kind === "battle";
  const checks = useContext(SceneChecks);
  const open = useContext(SceneScreens)?.openSource;
  const layout = battle
    ? checks.layouts.find((row) => row.itemId === item.id)
    : undefined;
  const cell = layout?.cellPx;
  const blank = layout?.blankTokens ?? 0;
  const small = cell !== undefined && cell < 2;
  // Use the host's fitted cell size and round up to the next slider step.
  const enlarged = Math.min(
    8,
    small && cell > 0 ? Math.ceil((20 * view.zoom) / cell) / 10 : view.zoom * 2,
  );

  return (
    <InspectorSection
      label={battle ? "Battle map controls" : "Map controls"}
      value={view.zoom.toFixed(1) + "×"}
      notice={
        small
          ? "Small grid"
          : blank
            ? blank + (blank === 1 ? " blank token" : " blank tokens")
            : undefined
      }
    >
      {!battle && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="accent-ember-400"
            checked={!!item.frameLocked}
            onChange={(e) => change({ frameLocked: e.target.checked })}
          />
          <span>Lock frame · keep map controls</span>
        </label>
      )}
      <p className="text-[11px] text-ink-300">
        {battle
          ? interacting
            ? "Drag to pan or use the arrow keys. Move tokens in Encounters."
            : "Choose Interact to pan and zoom. Move tokens in Encounters."
          : interacting
            ? "Double-click a location to open or focus it."
            : "Choose Interact to explore the map."}
      </p>
      {blank > 0 && (
        <div className="space-y-1 text-amber-200">
          <p>
            {blank === 1 ? "One token has" : blank + " tokens have"} no name or
            portrait. Tick <strong>Show on screen</strong> for{" "}
            {blank === 1 ? "it" : "them"} in the encounter’s turn order.
          </p>
          {open && item.sourceId && (
            <button
              type="button"
              className={choice}
              onClick={() => open(item.sourceId!)}
            >
              Open encounter
            </button>
          )}
        </div>
      )}
      {cell !== undefined && (
        <p className={small ? "text-amber-200" : "text-ink-300"}>
          {small && cell.toFixed(2) === "2.00" ? "< 2" : cell.toFixed(2)} px per
          cell
          {small &&
            (view.zoom === 8
              ? " · Enlarge the frame in Arrange."
              : " · Minimum 2 px")}
        </p>
      )}
      <LayerZoom
        zoom={view.zoom}
        change={(zoom) =>
          change({ view: { ...view, zoom } }, "zoom-" + item.id)
        }
        endBurst={endBurst}
      />
      {battle && (
        <div className="flex gap-1">
          <button
            type="button"
            className={choice + " flex-1"}
            disabled={view.zoom >= 8}
            onClick={() => change({ view: { ...view, zoom: enlarged } })}
          >
            Enlarge board
          </button>
          <button
            type="button"
            className={choice}
            disabled={!item.view && item.fit === "contain"}
            onClick={() => change({ view: null, fit: "contain" })}
          >
            Reset
          </button>
        </div>
      )}
    </InspectorSection>
  );
}

export function MapLocations({ navigation }: { navigation: MapNavigation }) {
  if (!navigation.marks.length) return null;
  return (
    <InspectorSection label={`Map locations (${navigation.marks.length})`}>
      <div className="max-h-40 overflow-auto">
        {navigation.marks.map((mark) => (
          <button
            type="button"
            key={mark.key}
            className={choice + " w-full justify-between"}
            onClick={() => navigation.open(mark)}
          >
            <span className="truncate">{mark.label}</span>
            <span className="shrink-0 text-ember-300">{mark.action}</span>
          </button>
        ))}
      </div>
    </InspectorSection>
  );
}
