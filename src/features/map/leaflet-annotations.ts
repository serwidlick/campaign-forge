import L from "leaflet";
import { useEffect, useEffectEvent } from "react";
import type { useMapView } from "./use-map-view";
import { pinTooltipHtml, portraitOf } from "@/features/images/portrait-model";
import type { ElementSummary } from "@/lib/types";
import { mapPath } from "./map-display";
import {
  pinName,
  territoryName,
  type MarkSelection,
  type MapData,
  type MapPin,
  type MapRoute,
  type MapTerritory,
  type Point,
} from "./map-model";
import { pinMarker } from "./pin-icons";

// Leaflet treats a string as HTML, even when it comes from a map name.
function textLabel(text: string) {
  const label = document.createElement("span");
  label.textContent = text;
  return label;
}

export const TERRITORY_PANE = "mapTerritories";
type Project = (point: Point) => L.LatLngExpression;

// Keep Leaflet's drawing and labels identical across the editor, draft fog
// preview and player view.
function drawRoute(route: MapRoute, project: Project, selected = false) {
  const path = mapPath("route", route, selected);
  if (!path) return;
  return L.polyline(path.points.map(project), path.style).bindTooltip(
    textLabel(route.name),
    {
      sticky: true,
      className: "cf-pin-label",
    },
  );
}

function drawTerritory(
  area: MapTerritory,
  project: Project,
  linked: ElementSummary | undefined,
  selected = false,
) {
  const path = mapPath("territory", area, selected);
  if (!path) return;
  return L.polygon(path.points.map(project), {
    ...path.style,
    pane: TERRITORY_PANE,
  }).bindTooltip(textLabel(territoryName(area, linked)), {
    permanent: true,
    direction: "center",
    className: "cf-territory-label",
  });
}

function drawPin(
  pin: MapPin,
  project: Project,
  linked: ElementSummary | undefined,
  portraits: Record<string, string>,
  {
    selected = false,
    draggable = false,
    interactive = true,
    label = false,
  } = {},
) {
  const portrait = linked && portraitOf(linked);
  const { html, size } = pinMarker(pin, {
    selected,
    linksMap: !!linked && linked.type === "map",
  });
  const icon = L.divIcon({
    className: "",
    html,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
  return L.marker(project(pin), {
    icon,
    draggable,
    interactive,
    keyboard: interactive,
  }).bindTooltip(
    pinTooltipHtml(
      pinName(pin, linked),
      portrait ? portraits[portrait] : undefined,
    ),
    {
      permanent: true,
      direction: "top",
      offset: [0, -(size / 2 + 2)],
      className: "cf-pin-label",
      // Whether the label stands for its pin when pressed.
      interactive: label,
    },
  );
}

type Editor = {
  active: boolean;
  selection: MarkSelection | null;
  select: (mark: MarkSelection) => void;
  movePin: (id: string, point: Point) => void;
};

/** Someone who may look but not change: picking a mark says which it was. */
type Viewer = {
  selection: MarkSelection | null;
  pick: (mark: MarkSelection) => void;
};

// A player can open a shared link. Only the GM can select and move marks.
// Keep separate layer groups so selecting a pin never rebuilds the roads.
export function useMapAnnotations(
  data: MapData,
  {
    layers,
    pages,
    toLatLng,
    fromLatLng,
    pinPortraits,
    imageUrl,
  }: ReturnType<typeof useMapView>,
  open: (id: string) => void,
  editor?: Editor,
  viewer?: Viewer,
) {
  const ready = !!imageUrl && !!data.width && !!data.height;
  const active = editor?.active;
  const label = !!viewer;
  const selection = (editor ?? viewer)?.selection;
  const pinId = selection?.group === "pins" ? selection.id : null;
  const routeId = selection?.group === "routes" ? selection.id : null;
  const areaId = selection?.group === "territories" ? selection.id : null;
  const activate = useEffectEvent(
    (
      event: L.LeafletEvent,
      group: MarkSelection["group"],
      id: string,
      link?: string | null,
    ) => {
      if (!editor) {
        if (event.type !== "click") return;
        if (viewer) {
          // An area's click would go on to the map, which lets go of it.
          L.DomEvent.stopPropagation(event);
          viewer.pick({ group, id });
        } else if (link) open(link);
        return;
      }
      if (!editor.active) return;
      L.DomEvent.stopPropagation(event);
      if (event.type === "click") editor.select({ group, id });
      else if (link) open(link);
    },
  );
  const move = useEffectEvent((id: string, location: L.LatLng) => {
    if (editor?.active) editor.movePin(id, fromLatLng(location));
  });

  useEffect(() => {
    layers.territories.clearLayers();
    if (!ready) return;
    for (const area of data.territories) {
      const page = area.element ? pages.get(area.element) : undefined;
      const poly = drawTerritory(area, toLatLng, page, area.id === areaId);
      if (!poly) continue;
      poly.on("click dblclick", (e) =>
        activate(e, "territories", area.id, area.element),
      );
      poly.addTo(layers.territories);
    }
  }, [layers, ready, data.territories, pages, toLatLng, areaId]);

  useEffect(() => {
    layers.routes.clearLayers();
    if (!ready) return;
    for (const route of data.routes) {
      const line = drawRoute(route, toLatLng, route.id === routeId);
      if (!line) continue;
      line.on("click", (e) => activate(e, "routes", route.id));
      line.addTo(layers.routes);
    }
  }, [layers, ready, data.routes, toLatLng, routeId]);

  useEffect(() => {
    layers.pins.clearLayers();
    if (!ready) return;
    for (const pin of data.pins) {
      const page = pin.element ? pages.get(pin.element) : undefined;
      const marker = drawPin(pin, toLatLng, page, pinPortraits, {
        selected: pin.id === pinId,
        draggable: active === true,
        interactive: active !== false,
        label,
      });
      marker.on("click dblclick", (e) =>
        activate(e, "pins", pin.id, pin.element),
      );
      if (active) marker.on("dragend", () => move(pin.id, marker.getLatLng()));
      marker.addTo(layers.pins);
    }
  }, [
    layers,
    ready,
    data.pins,
    pages,
    toLatLng,
    pinPortraits,
    pinId,
    active,
    label,
  ]);
}
