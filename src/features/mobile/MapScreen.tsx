import { ArrowLeft, ChevronDown, X } from "lucide-react";
import { useMemo, useState } from "react";

import { useMapAnnotations } from "@/features/map/leaflet-annotations";
import {
  pinName,
  readMap,
  territoryName,
  type MapData,
  type MarkSelection,
} from "@/features/map/map-model";
import { useMapView } from "@/features/map/use-map-view";
import { kindForPlayers, sharedMaps } from "@/features/player/player-views";
import type { Element, ElementSummary } from "@/lib/types";

import { Connected, PageText, PageWaiting } from "./PageParts";
import { usePhoneApp } from "./phone";
import { Sheet } from "./Sheet";
import { ICON_BUTTON, OVER_PICTURE, SECTION } from "./styles";
import { OverHeader, PageRow, TabHeader, Tile, Tools } from "./ui";
import { usePage } from "./use-page";

/** The Map tab. MobileTable picks the map, and keeps it. */
export function MapTab({ active }: { active: boolean }) {
  const { source, byId, mapId } = usePhoneApp();
  const maps = useMemo(() => sharedMaps(source.elements), [source.elements]);
  const map = mapId ? byId.get(mapId) : undefined;
  if (map)
    return <MapScreen key={map.id} id={map.id} active={active} maps={maps} />;
  return (
    <>
      <TabHeader title="Map" />
      <main className="grid min-h-0 flex-1 place-items-center px-10 text-center text-ink-300">
        <p>No map has been shared.</p>
      </main>
    </>
  );
}

/** One map, edge to edge. `maps` are the others to choose from in the tab. */
export function MapScreen({
  id,
  active,
  maps,
}: {
  id: string;
  active: boolean;
  maps?: ElementSummary[];
}) {
  const { byId } = usePhoneApp();
  const state = usePage(id, active);
  const { page } = state;
  if (page) return <OpenMap page={page} maps={maps} />;
  const name = byId.get(id)?.name ?? "Map";
  return (
    <>
      {maps ? <TabHeader title={name} /> : <OverHeader title={name} />}
      <PageWaiting state={state} />
    </>
  );
}

function OpenMap({ page, maps }: { page: Element; maps?: ElementSummary[] }) {
  const { byId, back, open } = usePhoneApp();
  const data = useMemo(() => readMap(page), [page]);
  const [selection, setSelection] = useState<MarkSelection | null>(null);
  const [listing, setListing] = useState(false);
  const picked = selection && markOf(data, selection, byId);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ink-900">
      <Chart
        // A picture hidden or changed by the GM starts afresh.
        key={data.image}
        data={data}
        selection={picked ? selection : null}
        onPick={setSelection}
      />
      {!data.image && (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-ink-300">
          This map has no image yet.
        </p>
      )}
      <header className="absolute top-[var(--phone-top)] right-3 left-3 z-[1000] flex items-center gap-1">
        {!maps && (
          <button
            type="button"
            aria-label="Back"
            onClick={back}
            className={`${ICON_BUTTON} ${OVER_PICTURE} mr-1`}
          >
            <ArrowLeft size={23} />
          </button>
        )}
        <h1 className="m-0 min-w-0 flex-1 text-base">
          <button
            type="button"
            onClick={() => setListing(true)}
            aria-label={`${page.name}. Its places${maps && maps.length > 1 ? " and other maps" : ""}`}
            className="flex h-12 max-w-full items-center"
          >
            <span
              className={`flex h-10 min-w-0 items-center gap-1.5 rounded-[20px] pr-3 pl-4 text-[15px] font-medium ${OVER_PICTURE}`}
            >
              <span className="truncate">{page.name}</span>
              <ChevronDown size={18} aria-hidden className="shrink-0" />
            </span>
          </button>
        </h1>
        <Tools over />
      </header>
      {picked && (
        <section
          aria-live="polite"
          aria-label="On the map"
          className={`phone-rise absolute inset-x-0 bottom-0 z-[1000] flex items-center gap-3.5 rounded-t-[28px] bg-ink-900 pt-4 pr-2 pl-5 ${
            maps ? "pb-3" : "pb-[calc(var(--phone-bottom)+4px)]"
          }`}
        >
          <Tile element={picked.page ?? { type: "location" }} size={52} />
          <div className="min-w-0 flex-1">
            <h2 className="m-0 font-serif text-xl leading-tight font-semibold [overflow-wrap:anywhere]">
              {picked.name}
            </h2>
            <p className="mt-0.5 text-sm text-ink-300">{picked.about}</p>
          </div>
          {picked.page && (
            <button
              type="button"
              onClick={() => open(picked.page!.id)}
              className="h-12 shrink-0 rounded-3xl bg-ember-500 px-5 text-[15px] font-bold text-ink-950"
            >
              Open
            </button>
          )}
          <button
            type="button"
            aria-label="Close"
            onClick={() => setSelection(null)}
            className={`${ICON_BUTTON} text-ink-300`}
          >
            <X size={20} />
          </button>
        </section>
      )}
      {listing && (
        <Sheet title={page.name} onClose={() => setListing(false)}>
          {(close) => (
            <MapList
              page={page}
              data={data}
              maps={(maps ?? []).filter((m) => m.id !== page.id)}
              onPick={(mark) => close(() => setSelection(mark))}
              onOpen={(id) => close(() => open(id))}
            />
          )}
        </Sheet>
      )}
    </div>
  );
}

/** What a tap on the map found, in words. */
function markOf(
  data: MapData,
  { group, id }: MarkSelection,
  byId: Map<string, ElementSummary>,
) {
  if (group === "routes") {
    const route = data.routes.find((r) => r.id === id);
    return route && { name: route.name || "Route", about: "Route", page: null };
  }
  const mark =
    group === "pins"
      ? data.pins.find((p) => p.id === id)
      : data.territories.find((t) => t.id === id);
  if (!mark) return undefined;
  const page = mark.element ? byId.get(mark.element) : undefined;
  return {
    name: "label" in mark ? pinName(mark, page) : territoryName(mark, page),
    about: page
      ? [kindForPlayers(page.type).label, page.tags.join(", ")]
          .filter(Boolean)
          .join(" · ")
      : group === "pins"
        ? "Marked on the map"
        : "Territory",
    page: page ?? null,
  };
}

function Chart({
  data,
  selection,
  onPick,
}: {
  data: MapData;
  selection: MarkSelection | null;
  onPick: (mark: MarkSelection | null) => void;
}) {
  const { source, open } = usePhoneApp();
  // The picture stays as long as this chart. usePage takes the chart away
  // when the picture may have changed.
  const [readImage] = useState(() => source.readAsset);
  const view = useMapView(data, {
    elements: source.elements,
    readAsset: source.readAsset,
    readImage,
    scope: "player",
  });
  const { containerRef } = view;
  useMapAnnotations(data, view, open, undefined, { selection, pick: onPick });
  return (
    <div
      className="phone-map absolute inset-0"
      style={
        selection
          ? ({ "--map-controls": "128px" } as React.CSSProperties)
          : undefined
      }
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}

/** Everything on the map as a list, what is written about it, and the other
 *  maps. */
function MapList({
  page,
  data,
  maps,
  onPick,
  onOpen,
}: {
  page: Element;
  data: MapData;
  maps: ElementSummary[];
  onPick: (mark: MarkSelection) => void;
  onOpen: (id: string) => void;
}) {
  const { byId } = usePhoneApp();
  const places = [
    ...data.pins.map((p) => ({ group: "pins", id: p.id }) as const),
    ...data.territories.map(
      (t) => ({ group: "territories", id: t.id }) as const,
    ),
  ].flatMap((mark) => {
    const found = markOf(data, mark, byId);
    return found ? [{ mark, ...found }] : [];
  });
  return (
    <div className="flex flex-col gap-5 pt-1">
      {maps.length > 0 && (
        <section>
          <h3 className={SECTION}>Other maps</h3>
          <ul>
            {maps.map((map) => (
              <li key={map.id}>
                <PageRow
                  element={map}
                  sub={map.tags.join(", ")}
                  onOpen={() => onOpen(map.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3 className={SECTION}>On this map</h3>
        {places.length === 0 && (
          <p className="mt-1 text-ink-300">Nothing is marked on it yet.</p>
        )}
        <ul>
          {places.map((place) => (
            <li key={`${place.mark.group}/${place.mark.id}`}>
              <button
                type="button"
                onClick={() => onPick(place.mark)}
                className="flex min-h-14 w-full items-center gap-3.5 py-1.5 text-left"
              >
                <Tile element={place.page ?? { type: "location" }} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium [overflow-wrap:anywhere]">
                    {place.name}
                  </span>
                  <span className="block text-sm text-ink-300">
                    {place.about}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {page.body.trim() && <PageText body={page.body} />}
      <Connected id={page.id} />
    </div>
  );
}
