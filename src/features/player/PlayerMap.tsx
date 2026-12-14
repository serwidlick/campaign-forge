import type { MapData } from "@/features/map/map-model";
import { useMapView } from "@/features/map/use-map-view";
import { useMapAnnotations } from "@/features/map/leaflet-annotations";
import type { ElementSummary } from "@/lib/types";

const MAP_HEIGHT = 480;

/**
 * Read-only map for players: the image, plus whatever pins, routes and
 * territories were shared. Pan and zoom only; clicking a pin opens what it
 * links to when that is shared too.
 */
export function PlayerMap({
  data,
  elements,
  readAsset,
  onOpen,
  fill = false,
}: {
  fill?: boolean;
  data: MapData;
  elements: ElementSummary[];
  readAsset: (path: string) => Promise<ArrayBuffer>;
  onOpen: (id: string) => void;
}) {
  const view = useMapView(data, { elements, readAsset, scope: "player" });
  const { containerRef } = view;
  useMapAnnotations(data, view, onOpen);

  return (
    <div
      className="relative overflow-hidden rounded-lg border border-ink-800 bg-ink-900/60"
      style={{ height: fill ? "100%" : MAP_HEIGHT }}
    >
      <div ref={containerRef} className="h-full w-full" />
      {!data.image && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-600">
          This map has no image yet.
        </div>
      )}
    </div>
  );
}
