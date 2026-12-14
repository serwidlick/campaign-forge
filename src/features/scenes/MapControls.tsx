import { InspectorSection } from "./InspectorSection";
import type { SceneItem } from "./model";
import { choice } from "./scene-style";
import type { MapNavigation } from "./use-scene-map";

export function MapControls({
  item,
  modern,
  interacting,
  endBurst,
  change,
}: {
  item: SceneItem;
  modern: boolean;
  interacting: boolean;
  endBurst?: () => void;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;
}) {
  const view = item.view ?? {
    center: [0.5, 0.5] as [number, number],
    zoom: 1,
  };

  return (
    <InspectorSection
      label="Map controls"
      initiallyOpen
      value={view.zoom.toFixed(1) + "×"}
    >
      {modern && (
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
        {interacting
          ? "Double-click a location to open or focus it."
          : "Choose Interact to explore the map."}
      </p>
      <label className="flex items-center gap-2">
        Zoom
        <input
          type="range"
          min={1}
          max={8}
          step={0.1}
          className="min-w-0 flex-1 accent-ember-400"
          value={view.zoom}
          onBlur={endBurst}
          onPointerUp={endBurst}
          onChange={(event) =>
            change(
              {
                view: { ...view, zoom: event.target.valueAsNumber },
              },
              "zoom-" + item.id,
            )
          }
        />
        <span className="tabular-nums">{view.zoom.toFixed(1)}×</span>
      </label>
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
